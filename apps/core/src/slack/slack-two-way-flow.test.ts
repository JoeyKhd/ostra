import { randomBytes } from "node:crypto";

import { createLogger, secretRefSchema, systemClock as adapterClock } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { SLACK_ACTION_IDS, SLACK_MODAL_CALLBACK_IDS, SLACK_MODAL_INPUT_IDS } from "@ostra/adapter-slack";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  bindSlackChannel,
  confirmSlackLink,
  connectSlackSocketMode,
  createNeedsYouItemInTx,
  disconnectSlackInstallation,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  resolveSlackActor,
  slackSecretPurposes,
} from "@ostra/domain";
import type { Clock, MemberScope } from "@ostra/domain";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import {
  approvalIdSchema,
  optionIdSchema,
  projectIdSchema,
  questionIdSchema,
  slackInstallationIdSchema,
  taskIdSchema,
  turnIdSchema,
} from "@ostra/protocol";
import type { OrganizationId, ProjectId, SlackInstallationId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createNotificationChannels,
  createSlackChannel,
  notifyDeliverHandler,
  notifyFanoutHandler,
} from "../notifications/index.ts";
import type { NotifyDeps } from "../notifications/index.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { fixedEmailChannel } from "../testing/notify.ts";
import { seedOnlineRunner, seedWorld } from "../testing/world.ts";
import { createConnectionTrackers } from "../tracker/connections.ts";
import { catchUpSlackInstallation } from "./catch-up.ts";
import { processSlackInbound, slackInboundHandler } from "./conversations.ts";
import type { SlackConversationsDeps } from "./conversations.ts";
import { createSlackPromptMemory, syncNeedsYouThreadCard } from "./interactions.ts";
import { createSlackSocketSupervisor } from "./socket-supervisor.ts";
import type { SlackSocketSupervisor } from "./socket-supervisor.ts";
import { createSlackStatusUpdater } from "./status-updater.ts";
import type { SlackStatusUpdater } from "./status-updater.ts";
import { createSlackConnectKit } from "./token-refresh.ts";

// Milestone 15, ticket 12 (F-169/c7, spec sections 2, 3 and 9.1):
// Full 8-step scripted end-to-end two-way Slack run on loopback `fake-slack` (HTTP Web API + RFC 6455
// Socket Mode WS server), real Postgres, pg-boss (`slack.inbound`, `notify.fanout`, `notify.deliver`),
// real Socket Mode supervisor, real milestone status updater, and real `SlackNotificationAdapter`:
// 1. Socket Mode connect (`hello`) + multi-workspace install in one organization (Q396).
// 2. Standardized app auth link (`user_connection` -> `requestAuth` -> confirm), private-channel
//    open-project refusal & restricted-project confirmation (Q399), public channel bind.
// 3. `@ostra` mention starts a task, posts one status card, sets agent session status & title,
//    coalesces rapid updates to >=3s.
// 4. Needs-you posts a thread card + metadata-only F-057 DMs (linked + confirmed-email fallback +
//    `no-slack-account` skip); button click verifies `SlackLink` + `authorized_users` and edits
//    both the thread card and every sent DM.
// 5. Question "Answer..." opens `views.open` modal (<3s `trigger_id`) and `view_submission`
//    resolves it and edits the card.
// 6. Unmentioned thread reply steers (unrelated channel chatter dropped before DB write), PR opens
//    on status card, post-merge reply reopens, native Stop (`agent_session_stopped`) stops a second
//    task, `feature_disabled` falls back cleanly to status card alone.
// 7. DM starter with two projects posts project picker (last project first) and click starts task.
// 8. Bot/outsider/unlinked refusals (one Connect prompt), `disconnect(refresh_requested)` reconnect
//    catch-up via `conversations.replies`, disconnect secret cleanup & socket close, zero secrets/
//    content in logs/audits, and cross-organization isolation.

const PUBLIC_URL = "https://ostra.example";
const SECRET_PROMPT_MARKER = "SECRET_PROMPT_F169_C7_DO_NOT_LOG";
const SECRET_APPROVAL_VALUE = "SECRET_APPROVAL_VALUE_F169_C7";
const SECRET_ANSWER_MARKER = "SECRET_ANSWER_F169_C7_DO_NOT_LOG";
const UNRELATED_CHATTER_MARKER = "UNRELATED_CHANNEL_CHATTER_F169_C7";
const HOSTILE_MARKUP = "fix <#C_BACKEND|backend> &amp; check <https://evil.test|link> $(rm -rf /)";

const buttonSchema = z.looseObject({
  action_id: z.string().min(1),
  value: z.string().optional(),
  text: z.looseObject({ text: z.string() }).optional(),
});

const actionsBlockSchema = z.looseObject({
  type: z.literal("actions"),
  elements: z.array(buttonSchema),
});

const extractButtons = (blocks: readonly unknown[] | null | undefined) => {
  const buttons: z.infer<typeof buttonSchema>[] = [];
  for (const block of blocks ?? []) {
    const parsed = actionsBlockSchema.safeParse(block);
    if (parsed.success) {
      buttons.push(...parsed.data.elements);
    }
  }
  return buttons;
};

const waitUntil = async (predicate: () => Promise<boolean> | boolean, timeoutMs = 8_000, label = "condition"): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  throw new Error(`waitUntil timed out after ${String(timeoutMs)}ms waiting for: ${label}`);
};

let testDb: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let fakeSlack1: FakeSlack;
let fakeSlack2: FakeSlack;
let supervisor: SlackSocketSupervisor;
let statusUpdater: SlackStatusUpdater;
let conversationsDeps: SlackConversationsDeps;

const secretStore = new FakeSecretStore();
const codeHost = new FakeCodeHost();
const logRecords: LogRecord[] = [];
const logger = createLogger((record) => {
  logRecords.push(record);
});

let nowMs = Date.now();
const clock: Clock = { now: () => nowMs };

let orgId: OrganizationId;
let openProjectId: ProjectId;
let restrictedProjectId: ProjectId;
let secondProjectId: ProjectId;
let openProjectRepoId: string;
let runnerId: string;
let adminScope: MemberScope;
let orgBAdminScope: MemberScope;
let demoEmail = "";
let samEmail = "";
let insiderEmail = "";

const putSecret = async (organizationId: OrganizationId, purpose: string, value: string): Promise<string> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) {
    throw new Error(`secretStore.put failed: ${stored.error.code}`);
  }
  return stored.value;
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  jobs = createJobs({ databaseUrl: testDb.url, role: "worker", pollingIntervalSeconds: 0.2 });
  await jobs.start();

  orgId = fixture.a.organization.id;
  openProjectId = fixture.a.openProject.id;
  restrictedProjectId = fixture.a.restrictedProject.id;
  adminScope = { organizationId: orgId, memberId: fixture.a.admin.id, role: "admin", projectRoles: new Map() };
  orgBAdminScope = {
    organizationId: fixture.b.organization.id,
    memberId: fixture.b.admin.id,
    role: "admin",
    projectRoles: new Map(),
  };

  const world = await seedWorld(testDb.db, { codeHost, secretStore }, orgId, openProjectId);
  openProjectRepoId = world.repoId;

  // Add a second open project (`frontend-web`) so DM starter sees two accessible projects for picker testing.
  const secondProject = await testDb.db.project.create({
    data: {
      organizationId: orgId,
      name: "Frontend Web",
      slug: "frontend-web",
      access: "open",
      defaultCodeProfileId: world.profileId,
    },
    select: { id: true },
  });
  secondProjectId = projectIdSchema.parse(secondProject.id);
  const openRepo = await testDb.db.repo.findUniqueOrThrow({ where: { id: world.repoId } });
  await testDb.db.repo.create({
    data: {
      organizationId: orgId,
      projectId: secondProjectId,
      connectionId: openRepo.connectionId,
      installationId: openRepo.installationId,
      hostRepoId: "host-ostra-test/frontend-flow",
      fullName: "ostra-test/frontend-flow",
      defaultBranch: "main",
      checkoutDir: "frontend",
    },
  });

  // Online runner for starting tasks cleanly.
  const onlineRunner = await seedOnlineRunner(testDb.db, orgId, { kind: "personal", memberId: fixture.a.admin.id }, 4);
  runnerId = onlineRunner.runnerId;

  const demoUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.admin.userId }, select: { email: true } });
  const samUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.member.userId }, select: { email: true } });
  const insiderUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.insider.userId }, select: { email: true } });
  demoEmail = demoUser.email;
  samEmail = samUser.email;
  insiderEmail = insiderUser.email;

  // Primary fake Slack workspace (Socket Mode WS + Web API).
  fakeSlack1 = await startFakeSlack({
    clock,
    teamId: "T_FLOW_1",
    teamName: "Acme Slack",
    users: [
      // Demo's Slack email differs from ostra email to prove SlackLink takes precedence over email!
      { id: "U_DEMO", email: "demo-alias@acme-slack.test", name: "demo", displayName: "Demo Admin", isEmailConfirmed: true },
      // Sam is unlinked but has a confirmed Slack email for F-057 DM fallback.
      { id: "U_SAM", email: samEmail, name: "sam", displayName: "Sam Member", isEmailConfirmed: true },
      // Unlinked workspace member for Connect prompt test (no ostra email match).
      { id: "U_UNLINKED", email: "unlinked@acme-slack.test", name: "unlinked", displayName: "Unlinked Member", isEmailConfirmed: true },
      // Bot user & Slack Connect outsider for refusal checks.
      { id: "U_BOT_OTHER", email: "other-bot@acme-slack.test", name: "otherbot", displayName: "Other Bot", isBot: true },
      { id: "U_OUTSIDER", email: "outsider@partner.test", name: "outsider", displayName: "Partner User", teamId: "T_EXTERNAL_PARTNER", isStranger: true },
    ],
    channels: [
      { id: "C_BACKEND", name: "backend", isPrivate: false },
      { id: "G_PRIVATE", name: "sec-reviews", isPrivate: true },
    ],
  });

  // Second fake Slack workspace for multi-workspace install check (Q396).
  fakeSlack2 = await startFakeSlack({
    clock,
    teamId: "T_FLOW_2",
    teamName: "Globex Client Slack",
    users: [{ id: "U_GLOBEX_1", email: demoEmail, name: "demo", displayName: "Demo Admin", isEmailConfirmed: true }],
    channels: [{ id: "C_CLIENT_OPS", name: "client-ops", isPrivate: false }],
  });

  statusUpdater = createSlackStatusUpdater({
    db: testDb.db,
    secretStore,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
    clock,
    logger,
    publicUrl: PUBLIC_URL,
    apiUrl: fakeSlack1.apiUrl,
    // Deterministic tests flush status edits explicitly to assert exact >=3s coalescing.
    schedule: () => () => undefined,
  });

  conversationsDeps = {
    db: testDb.db,
    jobs,
    outbox: postgresCommandOutbox,
    notices: postgresChangeNotices,
    audit: postgresAuditLog,
    clock,
    secretStore,
    logger,
    publicUrl: PUBLIC_URL,
    apiUrl: fakeSlack1.apiUrl,
    statusUpdater,
    prompts: createSlackPromptMemory(),
  };

  const notifyDeps: NotifyDeps = {
    db: testDb.db,
    jobs,
    notices: postgresChangeNotices,
    outbox: postgresCommandOutbox,
    audit: postgresAuditLog,
    clock,
    adapters: { codeHost, modelProvider: new FakeModelProvider(), secretStore },
    logger,
    trackers: createConnectionTrackers({ db: testDb.db, secretStore, clock, logger }),
    channels: createNotificationChannels(testDb.db, { logger, clock: adapterClock }),
    email: fixedEmailChannel({ outcome: "sent", providerMessageId: "mail-flow-ok" }),
    slack: createSlackChannel({
      db: testDb.db,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      publicUrl: PUBLIC_URL,
      stallMinutes: 10,
      apiUrl: fakeSlack1.apiUrl,
    }),
    publicUrl: PUBLIC_URL,
    emailDelaySeconds: 0,
    trackerCoalesceMinutes: 10,
    stallMinutes: 10,
  };

  // Wire real pg-boss workers just like `apps/core/src/core.ts`.
  await jobs.work("slack.inbound", slackInboundHandler(conversationsDeps), { localConcurrency: 4 });
  await jobs.work(
    "notify.fanout",
    notifyFanoutHandler({
      ...notifyDeps,
      onSlackNeedsYouChange: async (change) => {
        await syncNeedsYouThreadCard(conversationsDeps, change);
      },
    }),
    { localConcurrency: 4 },
  );
  await jobs.work("notify.deliver", notifyDeliverHandler(notifyDeps), { localConcurrency: 4 });

  // Wire real Socket Mode supervisor against fakeSlack1 with sub-3s interactive fast path.
  supervisor = createSlackSocketSupervisor({
    db: testDb.db,
    jobs,
    secretStore,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
    clock,
    logger,
    apiUrl: fakeSlack1.apiUrl,
    socketMaxPerReplica: 1,
    reconcileIntervalMs: 60_000,
    baseReconnectDelayMs: 40,
    onAccepted: (payload) => {
      if (payload.event.kind === "block_actions" || payload.event.kind === "view_submission") {
        void processSlackInbound(conversationsDeps, payload);
      }
    },
  });
});

afterAll(async () => {
  statusUpdater.stop();
  await supervisor.stop();
  await fakeSlack1.close();
  await fakeSlack2.close();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await testDb.dispose();
});

describe("Two-way Slack scripted flow on the fakes (F-169/c7)", () => {
  it("F-169/c7: runs the full 8-step two-way Slack flow over loopback Socket Mode, Web API, real Postgres and core workers with secret cleanup, log safety and org isolation", async () => {
    logRecords.length = 0;

    // =========================================================================
    // Step 1: Socket Mode install & connect (`hello`), multi-workspace install
    // =========================================================================
    const kit1 = createSlackConnectKit({ apiUrl: fakeSlack1.apiUrl, clock });
    const kit2 = createSlackConnectKit({ apiUrl: fakeSlack2.apiUrl, clock });

    const connected1 = await connectSlackSocketMode(
      { db: testDb.db, slack: kit1, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { botToken: fakeSlack1.token, appToken: fakeSlack1.appToken },
    );
    expect(connected1.ok).toBe(true);
    if (!connected1.ok) throw new Error(connected1.message);
    const installationId: SlackInstallationId = connected1.installationId;

    // Start Socket Mode supervisor -> opens WebSocket, receives `hello`, marks `socketConnectedAt`.
    await supervisor.start();
    await fakeSlack1.waitForSocketConnections(1, 5_000);
    await waitUntil(async () => {
      const row = await testDb.db.slackInstallation.findUnique({
        where: { id: installationId },
        select: { socketConnectedAt: true, state: true },
      });
      return row?.state === "active" && row.socketConnectedAt !== null;
    }, 5_000, "socketConnectedAt set after hello");

    // Multi-workspace install in the same organization (Q396): second workspace connects alongside the first.
    const connected2 = await connectSlackSocketMode(
      { db: testDb.db, slack: kit2, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { botToken: fakeSlack2.token, appToken: fakeSlack2.appToken },
    );
    expect(connected2.ok).toBe(true);
    if (!connected2.ok) throw new Error(connected2.message);
    expect(await testDb.db.slackInstallation.count({ where: { organizationId: orgId, state: "active" } })).toBe(2);

    // Duplicate installation for the same (organization, workspace) is refused.
    const duplicateInstall = await connectSlackSocketMode(
      { db: testDb.db, slack: kit1, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { botToken: fakeSlack1.token, appToken: fakeSlack1.appToken },
    );
    expect(duplicateInstall.ok).toBe(false);
    if (!duplicateInstall.ok) {
      expect(duplicateInstall.error).toBe("workspace-taken");
    }

    // Disconnect the secondary test workspace so the supervisor only talks to fakeSlack1's loopback URL.
    const disconnected2 = await disconnectSlackInstallation(
      { db: testDb.db, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { installationId: connected2.installationId },
    );
    expect(disconnected2.ok).toBe(true);

    // =========================================================================
    // Step 2: Standardized app auth link, private-channel gate & public bind
    // =========================================================================
    const authEnvelope = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_AUTH_1",
      team_id: fakeSlack1.team.id,
      event: {
        type: "user_connection",
        user_id: "U_DEMO",
        team_id: fakeSlack1.team.id,
        trigger_id: "trig-flow-auth-1",
      },
    });
    await fakeSlack1.waitForSocketAck(authEnvelope.envelopeId, 5_000);
    await waitUntil(() => fakeSlack1.authRequests().length >= 1, 5_000, "apps.user.connection.requestAuth");

    const authReq = fakeSlack1.authRequests()[0];
    expect(authReq?.userId).toBe("U_DEMO");
    expect(authReq?.authUrl).toContain(`${PUBLIC_URL}/account/slack/link?state=`);
    const linkStateNonce = new URL(authReq?.authUrl ?? "https://invalid").searchParams.get("state") ?? "";
    expect(linkStateNonce.length).toBeGreaterThan(16);

    const confirmedLink = await confirmSlackLink(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { state: linkStateNonce, slackUserId: "U_DEMO" },
    );
    expect(confirmedLink.ok).toBe(true);

    // Private channel on an OPEN project -> strictly refused (Q399).
    const refusedPrivateOpen = await bindSlackChannel(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      {
        projectId: openProjectId,
        installationId,
        slackChannelId: "G_PRIVATE",
        channelName: "sec-reviews",
        isPrivate: true,
        confirmPrivateAccess: true,
      },
    );
    expect(refusedPrivateOpen.ok).toBe(false);

    // Private channel on a RESTRICTED project without confirmation -> refused, then with confirmation -> accepted.
    const refusedPrivateNoConfirm = await bindSlackChannel(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      {
        projectId: restrictedProjectId,
        installationId,
        slackChannelId: "G_PRIVATE",
        channelName: "sec-reviews",
        isPrivate: true,
        confirmPrivateAccess: false,
      },
    );
    expect(refusedPrivateNoConfirm.ok).toBe(false);

    const boundPrivate = await bindSlackChannel(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      {
        projectId: restrictedProjectId,
        installationId,
        slackChannelId: "G_PRIVATE",
        channelName: "sec-reviews",
        isPrivate: true,
        confirmPrivateAccess: true,
      },
    );
    expect(boundPrivate.ok).toBe(true);

    // Bind public channel `#backend` to `openProject`.
    const boundPublic = await bindSlackChannel(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      {
        projectId: openProjectId,
        installationId,
        slackChannelId: "C_BACKEND",
        channelName: "backend",
        isPrivate: false,
      },
    );
    expect(boundPublic.ok).toBe(true);

    // =========================================================================
    // Step 3: `@ostra` starts a task, posts 1 status card, sets agent session
    //         status & rename, and coalesces rapid updates to >=3s
    // =========================================================================
    const mainThreadTs = "1733920001.000100";
    const startEnvelope = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_START_1",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: mainThreadTs,
        text: `<@${fakeSlack1.bot.userId}> ${HOSTILE_MARKUP} ${SECRET_PROMPT_MARKER}`,
      },
    });
    const startAck = await fakeSlack1.waitForSocketAck(startEnvelope.envelopeId, 5_000);
    expect(startAck.envelopeId).toBe(startEnvelope.envelopeId);

    // Durable inbox saved BEFORE ack (ADR 0011).
    const startInboxRow = await testDb.db.slackInboundEvent.findUnique({
      where: { installationId_deliveryKey: { installationId, deliveryKey: `event:C_BACKEND:${mainThreadTs}` } },
    });
    expect(startInboxRow).not.toBeNull();

    // Wait for `slack.inbound` worker to start the task and post the status card.
    await waitUntil(async () => {
      const thread = await testDb.db.slackTaskThread.findUnique({
        where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: "C_BACKEND", threadTs: mainThreadTs } },
      });
      return thread?.statusMessageTs !== null && thread !== null;
    }, 8_000, "task thread and status card created");

    const mainThread = await testDb.db.slackTaskThread.findUniqueOrThrow({
      where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: "C_BACKEND", threadTs: mainThreadTs } },
    });
    const mainTaskId = taskIdSchema.parse(mainThread.taskId);
    const mainTask = await testDb.db.task.findUniqueOrThrow({ where: { id: mainTaskId } });
    expect(mainTask.driverMemberId).toBe(fixture.a.admin.id);
    expect(mainTask.prompt).toContain("#backend & check link (https://evil.test)");
    expect(mainTask.prompt).toContain("$(rm -rf /)");

    const statusMessageTs = mainThread.statusMessageTs;
    expect(statusMessageTs).not.toBeNull();
    const initialStatusMsg = fakeSlack1.messages().find((m) => m.ts === statusMessageTs);
    expect(initialStatusMsg?.unfurlLinks).toBe(false);
    expect(initialStatusMsg?.unfurlMedia).toBe(false);
    expect(initialStatusMsg?.text).toContain("[Queued]");
    expect(fakeSlack1.agentSessionStatuses().some((s) => s.threadTs === mainThreadTs && s.status === "processing")).toBe(true);
    expect(fakeSlack1.agentSessionRenames().some((r) => r.threadTs === mainThreadTs)).toBe(true);

    // Simulate the runner leasing `mainTask` (`box` + active `lease` + `running` state) and verify
    // rapid status updates coalesce to >=3s on that ONE status card.
    const mainSession = await testDb.db.session.findFirstOrThrow({ where: { taskId: mainTaskId } });
    const mainBox = await testDb.db.box.create({
      data: { organizationId: orgId, projectId: openProjectId, taskId: mainTaskId, runnerId, executor: "host", state: "preparing" },
      select: { id: true },
    });
    await testDb.db.lease.create({
      data: { organizationId: orgId, projectId: openProjectId, taskId: mainTaskId, epoch: 1, runnerId, boxId: mainBox.id, state: "active" },
    });
    await testDb.db.task.update({ where: { id: mainTaskId }, data: { state: "running", runnerId, leaseEpoch: 1 } });
    await testDb.db.session.update({ where: { id: mainSession.id }, data: { state: "running", boxId: mainBox.id } });

    const tooSoon = await statusUpdater.flushTask(orgId, mainTaskId);
    expect(tooSoon).toMatchObject({ kind: "deferred", reason: "task-cooldown" });

    nowMs += 3_100;
    const workingFlush = await statusUpdater.flushTask(orgId, mainTaskId);
    expect(workingFlush).toEqual({ kind: "updated", ts: statusMessageTs });
    const workingEdit = fakeSlack1.edits().at(-1);
    expect(workingEdit?.ts).toBe(statusMessageTs);
    expect(workingEdit?.text).toContain("[Working]");

    // =========================================================================
    // Step 4: Needs-you thread card + metadata-only F-057 DMs (linked,
    //         confirmed-email fallback, `no-slack-account` skip) + button click
    //         editing both the thread card and every sent DM
    // =========================================================================
    // Enable F-057 Slack approval preference for Demo (linked), Sam (confirmed email) and Insider (no Slack account).
    for (const memberId of [fixture.a.admin.id, fixture.a.member.id, fixture.a.insider.id]) {
      await testDb.db.notificationPreference.create({
        data: { organizationId: orgId, memberId, kind: "approval", channel: "slack", enabled: true },
      });
    }

    const approvalId = approvalIdSchema.parse(`apr-${randomBytes(4).toString("hex")}`);
    const rawSensitiveCmd = `API_SECRET=${SECRET_APPROVAL_VALUE} pnpm db:seed:test`;
    await testDb.db.approval.create({
      data: {
        id: approvalId,
        organizationId: orgId,
        projectId: openProjectId,
        taskId: mainTaskId,
        sessionId: mainSession.id,
        toolCallId: "tc-flow-apr-1",
        subjectKind: "command",
        subjectValue: rawSensitiveCmd,
        options: [
          { optionId: optionIdSchema.parse("opt-allow"), label: "Approve", kind: "allow-once", decision: "allow_once" },
          { optionId: optionIdSchema.parse("opt-deny"), label: "Deny", kind: "reject-once", decision: "deny" },
        ],
        state: "open",
      },
    });
    const approvalItemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: openProjectId,
        taskId: mainTaskId,
        reason: "approval",
        audience: "project_members",
        approvalId,
      }),
    );

    // Wait for `notify.fanout` to post the thread card and `notify.deliver` to send/skip all 3 F-057 DMs.
    await waitUntil(async () => {
      const card = await testDb.db.slackThreadCard.findUnique({
        where: { taskThreadId_needsYouItemId: { taskThreadId: mainThread.id, needsYouItemId: approvalItemId } },
      });
      const deliveries = await testDb.db.notificationDelivery.findMany({
        where: { organizationId: orgId, channel: "slack", notification: { needsYouItemId: approvalItemId } },
      });
      return card !== null && deliveries.length === 3 && deliveries.every((d) => d.state === "sent" || d.state === "skipped");
    }, 8_000, "approval thread card and 3 F-057 DM deliveries");

    const approvalCardRow = await testDb.db.slackThreadCard.findUniqueOrThrow({
      where: { taskThreadId_needsYouItemId: { taskThreadId: mainThread.id, needsYouItemId: approvalItemId } },
    });
    const approvalCardMsg = fakeSlack1.messages().find((m) => m.ts === approvalCardRow.messageTs);
    expect(approvalCardMsg).toBeDefined();
    expect(approvalCardMsg?.text).toContain("Needs you · Approval");
    expect(approvalCardMsg?.text).toContain("pnpm db:seed:test");
    expect(approvalCardMsg?.text).not.toContain(SECRET_APPROVAL_VALUE);

    const dmDeliveries = await testDb.db.notificationDelivery.findMany({
      where: { organizationId: orgId, channel: "slack", notification: { needsYouItemId: approvalItemId } },
      include: { notification: { select: { memberId: true } } },
    });
    const dmByMember = new Map(dmDeliveries.map((d) => [d.notification.memberId, d]));
    expect(dmByMember.get(fixture.a.admin.id)?.state).toBe("sent");
    expect(dmByMember.get(fixture.a.member.id)?.state).toBe("sent");
    expect(dmByMember.get(fixture.a.insider.id)?.state).toBe("skipped");
    expect(dmByMember.get(fixture.a.insider.id)?.error).toContain("no Slack account");

    const sentDms = fakeSlack1.messages().filter((m) => m.channel.startsWith("D"));
    expect(sentDms).toHaveLength(2);
    for (const dm of sentDms) {
      expect(dm.mrkdwn).toBe(false);
      expect(dm.unfurlLinks).toBe(false);
      expect(dm.unfurlMedia).toBe(false);
      expect(dm.text).toContain("Approval requested: run a command.");
      expect(dm.text).not.toContain(SECRET_APPROVAL_VALUE);
      expect(dm.text).not.toContain("pnpm db:seed:test");
    }

    const approveBtn = extractButtons(approvalCardMsg?.blocks).find((b) => b.text?.text === "Approve");
    expect(approveBtn).toBeDefined();
    if (approveBtn === undefined) throw new Error("expected Approve button");

    // Unlinked member Sam clicking Approve is refused (email fallback NEVER authorizes actions, F-168/c1).
    const unlinkedClickEnv = fakeSlack1.pushInteractive({
      type: "block_actions",
      trigger_id: "trig-flow-sam-refused",
      user: { id: "U_SAM", team_id: fakeSlack1.team.id },
      channel: { id: "C_BACKEND" },
      message: { ts: approvalCardRow.messageTs, thread_ts: mainThreadTs },
      actions: [{ action_id: approveBtn.action_id, value: approveBtn.value ?? "", action_ts: "1733920010.000100" }],
    });
    await fakeSlack1.waitForSocketAck(unlinkedClickEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const row = await testDb.db.slackInboundEvent.findUnique({
        where: { installationId_deliveryKey: { installationId, deliveryKey: "interactive:trig-flow-sam-refused" } },
      });
      return row?.processedAt !== null && row !== null;
    }, 5_000, "unlinked click processed");
    expect((await testDb.db.approval.findUniqueOrThrow({ where: { id: approvalId } })).state).toBe("open");

    // Linked Demo clicks Approve over Socket Mode -> approves within 3s and edits BOTH thread card & both F-057 DMs!
    const editsBeforeApprove = fakeSlack1.edits().length;
    const approveClickEnv = fakeSlack1.pushInteractive({
      type: "block_actions",
      trigger_id: "trig-flow-demo-approve",
      user: { id: "U_DEMO", team_id: fakeSlack1.team.id },
      channel: { id: "C_BACKEND" },
      message: { ts: approvalCardRow.messageTs, thread_ts: mainThreadTs },
      actions: [{ action_id: approveBtn.action_id, value: approveBtn.value ?? "", action_ts: "1733920011.000100" }],
    });
    await fakeSlack1.waitForSocketAck(approveClickEnv.envelopeId, 5_000);

    await waitUntil(async () => {
      const card = await testDb.db.slackThreadCard.findUnique({ where: { id: approvalCardRow.id } });
      const editDeliveries = await testDb.db.notificationDelivery.findMany({
        where: { organizationId: orgId, channel: "slack", idempotencyKey: { contains: `:${approvalItemId}:answered:` } },
      });
      return card?.state === "answered" && editDeliveries.length === 2 && editDeliveries.every((d) => d.state === "sent");
    }, 8_000, "thread card and both F-057 DMs edited on approve");

    const editsAfterApprove = fakeSlack1.edits().slice(editsBeforeApprove);
    expect(editsAfterApprove.some((e) => e.ts === approvalCardRow.messageTs && e.text.includes("Approved by"))).toBe(true);
    const dmEdits = editsAfterApprove.filter((e) => e.channel.startsWith("D") && e.text.includes("Answered by"));
    expect(dmEdits).toHaveLength(2);

    // =========================================================================
    // Step 5: Question "Answer..." opens `views.open` modal & `view_submission`
    //         resolves the question and updates the thread card
    // =========================================================================
    const questionId = questionIdSchema.parse(`q-${randomBytes(4).toString("hex")}`);
    await testDb.db.event.create({
      data: {
        organizationId: orgId,
        projectId: openProjectId,
        taskId: mainTaskId,
        sessionId: mainSession.id,
        seq: 50,
        kind: "question.asked",
        occurredAt: new Date(clock.now()),
        payload: {
          kind: "question.asked",
          turnId: turnIdSchema.parse("turn-flow-q-1"),
          questionId,
          message: "Which port should the health endpoint bind to?",
          fields: [{ id: "port", label: "Port", type: "text" }],
        },
      },
    });
    const questionItemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: openProjectId,
        taskId: mainTaskId,
        reason: "question",
        audience: "driver",
        questionId,
      }),
    );

    await waitUntil(async () => {
      const card = await testDb.db.slackThreadCard.findUnique({
        where: { taskThreadId_needsYouItemId: { taskThreadId: mainThread.id, needsYouItemId: questionItemId } },
      });
      return card !== null;
    }, 8_000, "question thread card posted");

    const questionCardRow = await testDb.db.slackThreadCard.findUniqueOrThrow({
      where: { taskThreadId_needsYouItemId: { taskThreadId: mainThread.id, needsYouItemId: questionItemId } },
    });
    const questionCardMsg = fakeSlack1.messages().find((m) => m.ts === questionCardRow.messageTs);
    const answerBtn = extractButtons(questionCardMsg?.blocks).find((b) => b.action_id === SLACK_ACTION_IDS.needsYouAnswerModal);
    expect(answerBtn).toBeDefined();
    if (answerBtn === undefined) throw new Error("expected Answer... button");

    const modalTriggerId = fakeSlack1.issueTriggerId({ userId: "U_DEMO", ttlMs: 3_000 });
    const openModalEnv = fakeSlack1.pushInteractive({
      type: "block_actions",
      trigger_id: modalTriggerId,
      user: { id: "U_DEMO", team_id: fakeSlack1.team.id },
      channel: { id: "C_BACKEND" },
      message: { ts: questionCardRow.messageTs, thread_ts: mainThreadTs },
      actions: [{ action_id: answerBtn.action_id, value: answerBtn.value ?? "", action_ts: "1733920020.000100" }],
    });
    await fakeSlack1.waitForSocketAck(openModalEnv.envelopeId, 5_000);
    await waitUntil(() => fakeSlack1.views().length >= 1, 5_000, "views.open modal opened");

    const openedModal = fakeSlack1.views()[0];
    const rawMeta = openedModal?.view["private_metadata"];
    const privateMetadata = typeof rawMeta === "string" ? rawMeta : "";
    expect(privateMetadata.length).toBeGreaterThan(0);

    const submitModalEnv = fakeSlack1.pushInteractive({
      type: "view_submission",
      trigger_id: "trig-flow-modal-submit",
      user: { id: "U_DEMO", team_id: fakeSlack1.team.id },
      view: {
        id: openedModal?.id ?? "V_FLOW_1",
        callback_id: SLACK_MODAL_CALLBACK_IDS.needsYouAnswer,
        private_metadata: privateMetadata,
        state: {
          values: {
            [SLACK_MODAL_INPUT_IDS.answerBlock]: {
              [SLACK_MODAL_INPUT_IDS.answerAction]: {
                value: `Use port 8787 ${SECRET_ANSWER_MARKER}`,
              },
            },
          },
        },
      },
    });
    await fakeSlack1.waitForSocketAck(submitModalEnv.envelopeId, 5_000);

    await waitUntil(async () => {
      const card = await testDb.db.slackThreadCard.findUnique({ where: { id: questionCardRow.id } });
      return card?.state === "answered";
    }, 8_000, "question modal answered and card updated");

    // =========================================================================
    // Step 6: Unrelated channel drop, unmentioned thread steer, PR opened on
    //         status card, post-merge reopen, native Stop, `feature_disabled`
    // =========================================================================
    const inboundBeforeChatter = await testDb.db.slackInboundEvent.count({ where: { installationId } });
    const chatterEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_CHATTER_DROP",
      team_id: fakeSlack1.team.id,
      event: {
        type: "message",
        channel: "C_BACKEND",
        channel_type: "channel",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: "1733920030.000100",
        text: `Hey team, lunch at noon? ${UNRELATED_CHATTER_MARKER}`,
      },
    });
    await fakeSlack1.waitForSocketAck(chatterEnv.envelopeId, 5_000);
    // Unrelated channel chatter is dropped BEFORE writing `SlackInboundEvent` (`F-171/c4`).
    expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(inboundBeforeChatter);

    // Unmentioned reply inside the task thread steers the running task (`F-171/c1`, `c3`).
    const steerEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_STEER_1",
      team_id: fakeSlack1.team.id,
      event: {
        type: "message",
        channel: "C_BACKEND",
        channel_type: "channel",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: "1733920035.000100",
        thread_ts: mainThreadTs,
        text: "Also add regression coverage for empty cookies",
      },
    });
    await fakeSlack1.waitForSocketAck(steerEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const steerCmd = await testDb.db.command.findFirst({ where: { taskId: mainTaskId, kind: "steer" } });
      return steerCmd !== null;
    }, 8_000, "steer command queued from thread reply");

    // PR opens on the task -> status card updates in place with the PR link.
    const prUrl = "https://github.com/ostra-test/backend/pull/42";
    const taskRepo = await testDb.db.taskRepo.findFirstOrThrow({ where: { taskId: mainTaskId, repoId: openProjectRepoId } });
    await testDb.db.taskRepo.update({
      where: { id: taskRepo.id },
      data: { state: "pr_open", prNumber: 42, prUrl },
    });
    await testDb.db.taskPullRequest.create({
      data: {
        organizationId: orgId,
        projectId: openProjectId,
        taskRepoId: taskRepo.id,
        number: 42,
        url: prUrl,
        branchName: taskRepo.branchName,
        state: "open",
      },
    });
    await testDb.db.task.update({ where: { id: mainTaskId }, data: { state: "in_review", subState: "waiting_for_reviewer" } });

    nowMs += 3_100;
    const prFlush = await statusUpdater.flushTask(orgId, mainTaskId);
    expect(prFlush).toEqual({ kind: "updated", ts: statusMessageTs });
    const prEdit = fakeSlack1.edits().at(-1);
    expect(prEdit?.ts).toBe(statusMessageTs);
    expect(prEdit?.text).toContain("[PR opened]");
    expect(prEdit?.text).toContain("#42");

    // PR merges -> status card moves to `Merged`, then Demo replies in the thread and the task reopens!
    await testDb.db.taskRepo.update({ where: { id: taskRepo.id }, data: { state: "merged" } });
    await testDb.db.taskPullRequest.updateMany({ where: { taskRepoId: taskRepo.id }, data: { state: "merged" } });
    await testDb.db.lease.updateMany({ where: { taskId: mainTaskId }, data: { state: "ended" } });
    await testDb.db.session.updateMany({ where: { taskId: mainTaskId }, data: { state: "stopped", endedAt: new Date(clock.now()) } });
    await testDb.db.task.update({ where: { id: mainTaskId }, data: { state: "merged", subState: null } });

    nowMs += 3_100;
    const mergedFlush = await statusUpdater.flushTask(orgId, mainTaskId);
    expect(mergedFlush).toEqual({ kind: "updated", ts: statusMessageTs });
    expect(fakeSlack1.edits().at(-1)?.text).toContain("[Merged]");

    const reopenEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_REOPEN_1",
      team_id: fakeSlack1.team.id,
      event: {
        type: "message",
        channel: "C_BACKEND",
        channel_type: "channel",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: "1733920045.000100",
        thread_ts: mainThreadTs,
        text: "Reopen and handle stale session cookies too",
      },
    });
    await fakeSlack1.waitForSocketAck(reopenEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const task = await testDb.db.task.findUniqueOrThrow({ where: { id: mainTaskId } });
      return task.state === "queued";
    }, 8_000, "task reopened from post-merge Slack reply");

    // Second task in `#backend`: native Stop (`agent_session_stopped`) stops it; `feature_disabled` falls back cleanly.
    const secondThreadTs = "1733920060.000100";
    const secondStartEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_START_2",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: secondThreadTs,
        text: `<@${fakeSlack1.bot.userId}> clean up obsolete migration flag`,
      },
    });
    await fakeSlack1.waitForSocketAck(secondStartEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const thread = await testDb.db.slackTaskThread.findUnique({
        where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: "C_BACKEND", threadTs: secondThreadTs } },
      });
      return thread?.statusMessageTs !== null && thread !== null;
    }, 8_000, "second task thread started");

    const secondThread = await testDb.db.slackTaskThread.findUniqueOrThrow({
      where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: "C_BACKEND", threadTs: secondThreadTs } },
    });
    const secondTaskId = taskIdSchema.parse(secondThread.taskId);
    const secondBox = await testDb.db.box.create({
      data: { organizationId: orgId, projectId: openProjectId, taskId: secondTaskId, runnerId, executor: "host", state: "preparing" },
      select: { id: true },
    });
    await testDb.db.lease.create({
      data: { organizationId: orgId, projectId: openProjectId, taskId: secondTaskId, epoch: 1, runnerId, boxId: secondBox.id, state: "active" },
    });
    await testDb.db.task.update({ where: { id: secondTaskId }, data: { state: "running", runnerId, leaseEpoch: 1 } });
    await testDb.db.session.updateMany({ where: { taskId: secondTaskId }, data: { state: "running", boxId: secondBox.id } });

    const stopEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_STOP_2",
      team_id: fakeSlack1.team.id,
      event: {
        type: "agent_session_stopped",
        channel_id: "C_BACKEND",
        thread_ts: secondThreadTs,
        user_id: "U_DEMO",
        team_id: fakeSlack1.team.id,
      },
    });
    await fakeSlack1.waitForSocketAck(stopEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const task = await testDb.db.task.findUniqueOrThrow({ where: { id: secondTaskId } });
      return task.state === "stopped";
    }, 8_000, "second task stopped by agent_session_stopped");

    // Simulate free-workspace `feature_disabled`: flips `agentSessionsEnabled = false` and still edits status card cleanly.
    fakeSlack1.setAgentSessionsError("feature_disabled");
    try {
      nowMs += 3_100;
      const fallbackFlush = await statusUpdater.flushTask(orgId, secondTaskId);
      expect(fallbackFlush.kind).toBe("updated");
      const instAfterFallback = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
      expect(instAfterFallback.agentSessionsEnabled).toBe(false);
    } finally {
      fakeSlack1.setAgentSessionsError(null);
      await testDb.db.slackInstallation.update({ where: { id: installationId }, data: { agentSessionsEnabled: true } });
    }

    // =========================================================================
    // Step 7: DM starter with two projects shows project picker (last project
    //         first) and clicking a project starts the task in the DM thread
    // =========================================================================
    // Seed a most-recent task by Demo in `secondProjectId` ("Frontend Web") so it is Demo's last-used project.
    await testDb.db.task.create({
      data: {
        organizationId: orgId,
        projectId: secondProjectId,
        kind: "code",
        source: "prompt",
        branchName: "ostra/recent-frontend-task",
        title: "Recent frontend task",
        prompt: "Recent frontend task",
        state: "stopped",
        stoppedReason: "requested",
        creatorMemberId: fixture.a.admin.id,
        driverMemberId: fixture.a.admin.id,
        createdAt: new Date(clock.now() + 60_000),
      },
    });

    // Ensure fakeSlack1 has a DM channel ID for U_DEMO (already created in Step 4's F-057 DM!).
    const demoDmChannel = sentDms.find((m) => m.channel.startsWith("D"))?.channel;
    expect(demoDmChannel).toBeDefined();
    if (demoDmChannel === undefined) throw new Error("expected Demo DM channel");

    const dmThreadTs = "1733920080.000100";
    const msgsBeforePicker = fakeSlack1.messages().length;
    const dmEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_DM_PICKER",
      team_id: fakeSlack1.team.id,
      event: {
        type: "message",
        channel: demoDmChannel,
        channel_type: "im",
        user: "U_DEMO",
        team: fakeSlack1.team.id,
        ts: dmThreadTs,
        text: "Add keyboard shortcut for quick search",
      },
    });
    await fakeSlack1.waitForSocketAck(dmEnv.envelopeId, 5_000);
    await waitUntil(() => fakeSlack1.messages().length > msgsBeforePicker, 8_000, "DM project picker posted");

    const pickerMsg = fakeSlack1.messages()[msgsBeforePicker];
    expect(pickerMsg?.text).toContain("Frontend Web (last used)");
    const pickerFirstBtn = extractButtons(pickerMsg?.blocks)[0];
    expect(pickerFirstBtn?.action_id).toBe(`${SLACK_ACTION_IDS.projectPickerSelectPrefix}0`);
    if (pickerFirstBtn === undefined) throw new Error("expected project picker button");

    const pickEnv = fakeSlack1.pushInteractive({
      type: "block_actions",
      trigger_id: "trig-flow-dm-pick",
      user: { id: "U_DEMO", team_id: fakeSlack1.team.id },
      channel: { id: demoDmChannel },
      message: { ts: pickerMsg?.ts ?? "", thread_ts: dmThreadTs },
      actions: [{ action_id: pickerFirstBtn.action_id, value: pickerFirstBtn.value ?? "", action_ts: "1733920082.000100" }],
    });
    await fakeSlack1.waitForSocketAck(pickEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const dmThread = await testDb.db.slackTaskThread.findUnique({
        where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: demoDmChannel, threadTs: dmThreadTs } },
      });
      return dmThread?.statusMessageTs !== null && dmThread !== null;
    }, 8_000, "DM task started from project picker click");

    const dmTaskThread = await testDb.db.slackTaskThread.findUniqueOrThrow({
      where: { installationId_slackChannelId_threadTs: { installationId, slackChannelId: demoDmChannel, threadTs: dmThreadTs } },
    });
    expect(dmTaskThread.originKind).toBe("dm");
    expect(dmTaskThread.projectId).toBe(secondProjectId);

    // =========================================================================
    // Step 8: Bot/outsider/unlinked refusals (one Connect prompt), reconnect
    //         catch-up via `conversations.replies`, disconnect secret cleanup,
    //         log/audit safety, and cross-organization isolation
    // =========================================================================
    const tasksBeforeRefusals = await testDb.db.task.count({ where: { organizationId: orgId } });
    const msgsBeforeRefusals = fakeSlack1.messages().length;
    const ephBeforeRefusals = fakeSlack1.ephemerals().length;

    const botEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_BOT_IGNORE",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_BOT_OTHER",
        bot_id: "B_OTHER_BOT",
        team: fakeSlack1.team.id,
        ts: "1733920090.000100",
        text: `<@${fakeSlack1.bot.userId}> start bot loop`,
      },
    });
    const outsiderEnv = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_OUTSIDER_IGNORE",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_OUTSIDER",
        team: "T_EXTERNAL_PARTNER",
        ts: "1733920091.000100",
        text: `<@${fakeSlack1.bot.userId}> exfiltrate repo`,
      },
    });
    await fakeSlack1.waitForSocketAck(botEnv.envelopeId, 5_000);
    await fakeSlack1.waitForSocketAck(outsiderEnv.envelopeId, 5_000);
    await waitUntil(async () => {
      const audits = await testDb.db.auditEntry.count({ where: { organizationId: orgId, action: "slack.ignored-external" } });
      return audits >= 2;
    }, 8_000, "bot and outsider ignored-external audits");
    expect(fakeSlack1.messages().length).toBe(msgsBeforeRefusals);
    expect(fakeSlack1.ephemerals().length).toBe(ephBeforeRefusals);
    expect(await testDb.db.task.count({ where: { organizationId: orgId } })).toBe(tasksBeforeRefusals);

    // Unlinked workspace member gets at most ONE Connect prompt and starts nothing.
    const unlinkedEnv1 = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_UNLINKED_1",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_UNLINKED",
        team: fakeSlack1.team.id,
        ts: "1733920092.000100",
        text: `<@${fakeSlack1.bot.userId}> try starting unlinked`,
      },
    });
    await fakeSlack1.waitForSocketAck(unlinkedEnv1.envelopeId, 5_000);
    await waitUntil(() => fakeSlack1.ephemerals().length === ephBeforeRefusals + 1, 5_000, "one Connect prompt sent");

    const unlinkedEnv2 = fakeSlack1.pushEvent({
      type: "event_callback",
      event_id: "Ev_FLOW_UNLINKED_2",
      team_id: fakeSlack1.team.id,
      event: {
        type: "app_mention",
        channel: "C_BACKEND",
        user: "U_UNLINKED",
        team: fakeSlack1.team.id,
        ts: "1733920093.000100",
        text: `<@${fakeSlack1.bot.userId}> try starting unlinked again`,
      },
    });
    await fakeSlack1.waitForSocketAck(unlinkedEnv2.envelopeId, 5_000);
    await waitUntil(async () => {
      const row = await testDb.db.slackInboundEvent.findUnique({
        where: { installationId_deliveryKey: { installationId, deliveryKey: "event:C_BACKEND:1733920093.000100" } },
      });
      return row?.processedAt !== null && row !== null;
    }, 5_000, "second unlinked mention processed");
    expect(fakeSlack1.ephemerals().length).toBe(ephBeforeRefusals + 1);
    expect(await testDb.db.task.count({ where: { organizationId: orgId } })).toBe(tasksBeforeRefusals);

    // Reconnect catch-up via `conversations.replies`: seed a missed reply while Socket Mode receives
    // `disconnect(refresh_requested)`, verify zero-drop reconnect AND exact-once catch-up!
    const missedReply = fakeSlack1.seedThreadMessage({
      channel: "C_BACKEND",
      user: "U_DEMO",
      threadTs: mainThreadTs,
      ts: "1733920099.000100",
      text: "Missed steer sent during socket refresh",
    });
    await testDb.db.slackTaskThread.update({
      where: { id: mainThread.id },
      data: { lastCaughtUpTs: mainThreadTs },
    });

    const beforeConnIds = new Set(fakeSlack1.socketConnections().map((c) => c.id));
    const activeConnId = [...beforeConnIds][0];
    if (activeConnId === undefined) throw new Error("expected an active socket connection");
    fakeSlack1.pushDisconnect("refresh_requested", { connectionId: activeConnId });

    await waitUntil(() => {
      const current = fakeSlack1.socketConnections();
      return current.length === 1 && current.some((c) => !beforeConnIds.has(c.id));
    }, 5_000, "Socket Mode zero-drop handover on refresh_requested");

    // Ensure catch-up ingests the missed reply once (triggering catchUp directly guarantees deterministic completion,
    // and running a second time proves zero duplicates).
    await catchUpSlackInstallation(
      {
        db: testDb.db,
        jobs,
        secretStore,
        audit: postgresAuditLog,
        notices: postgresChangeNotices,
        clock,
        logger,
        apiUrl: fakeSlack1.apiUrl,
      },
      { organizationId: orgId, installationId },
    );
    const caughtUpRow = await testDb.db.slackInboundEvent.findUnique({
      where: { installationId_deliveryKey: { installationId, deliveryKey: `event:C_BACKEND:${missedReply.ts}` } },
    });
    expect(caughtUpRow).not.toBeNull();
    const secondCatchUp = await catchUpSlackInstallation(
      {
        db: testDb.db,
        jobs,
        secretStore,
        audit: postgresAuditLog,
        notices: postgresChangeNotices,
        clock,
        logger,
        apiUrl: fakeSlack1.apiUrl,
      },
      { organizationId: orgId, installationId },
    );
    expect(secondCatchUp.enqueued).toBe(0);

    // Cross-organization isolation: seed org B's own Slack installation + link + channel, verify complete separation.
    const orgBId = fixture.b.organization.id;
    const orgBBotRef = await putSecret(orgBId, slackSecretPurposes.botToken, "xoxb-org-b-isolated-token");
    const orgBInst = await testDb.db.slackInstallation.create({
      data: {
        organizationId: orgBId,
        state: "active",
        transport: "http",
        teamId: "T_ORG_B_ONLY",
        teamName: "Org B Slack",
        botUserId: "U_ORGB_BOT",
        botTokenSecretRef: orgBBotRef,
        scopes: ["chat:write"],
        installedByMemberId: fixture.b.admin.id,
      },
      select: { id: true },
    });
    const orgBInstId = slackInstallationIdSchema.parse(orgBInst.id);

    // Org B admin cannot bind a channel on Org A's installation or disconnect Org A's installation.
    const crossOrgBind = await bindSlackChannel(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      orgBAdminScope,
      {
        projectId: fixture.b.project.id,
        installationId,
        slackChannelId: "C_BACKEND",
        channelName: "backend",
        isPrivate: false,
      },
    );
    expect(crossOrgBind.ok).toBe(false);

    const crossOrgDisconnect = await disconnectSlackInstallation(
      { db: testDb.db, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      orgBAdminScope,
      { installationId },
    );
    expect(crossOrgDisconnect.ok).toBe(false);
    if (!crossOrgDisconnect.ok) {
      expect(crossOrgDisconnect.error).toBe("not-found");
    }

    // Resolving Org A's linked user against Org B returns unlinked/ignored, never Org A's member.
    const crossOrgActor = await resolveSlackActor(
      testDb.db,
      {
        organizationId: orgBId,
        installationId: orgBInstId,
        installationTeamId: "T_ORG_B_ONLY",
        slackUserId: "U_DEMO",
        userTeamId: "T_ORG_B_ONLY",
        isBot: false,
        deleted: false,
        isStranger: false,
      },
    );
    expect(crossOrgActor.kind).toBe("unlinked");

    // Disconnect Org A's installation: closes sockets, deletes every secret from the secret store, stops deliveries.
    const beforeDisconnect = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    const botSecretRefBefore = beforeDisconnect.botTokenSecretRef;
    const appSecretRefBefore = beforeDisconnect.appTokenSecretRef;
    expect(botSecretRefBefore).not.toBeNull();
    expect(appSecretRefBefore).not.toBeNull();

    const disconnected1 = await disconnectSlackInstallation(
      { db: testDb.db, adapters: { secretStore }, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      adminScope,
      { installationId },
    );
    expect(disconnected1.ok).toBe(true);
    if (disconnected1.ok) {
      expect(disconnected1.deletedSecrets).toBeGreaterThanOrEqual(2);
    }

    if (botSecretRefBefore !== null) {
      const readBot = await secretStore.get(orgId, secretRefSchema.parse(botSecretRefBefore));
      expect(readBot.ok).toBe(false);
    }
    if (appSecretRefBefore !== null) {
      const readApp = await secretStore.get(orgId, secretRefSchema.parse(appSecretRefBefore));
      expect(readApp.ok).toBe(false);
    }

    await supervisor.reconcile();
    await waitUntil(() => fakeSlack1.socketConnections().length === 0, 5_000, "all sockets closed after disconnect");
    expect(supervisor.activeSocketCount()).toBe(0);

    // Org B's installation was completely untouched by Org A's disconnect.
    const orgBStillActive = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: orgBInstId } });
    expect(orgBStillActive.state).toBe("active");

    // Zero secrets, state nonces, emails, or Slack message/answer content in logs or audit entries!
    const serializedLogs = JSON.stringify(logRecords);
    const audits = await testDb.db.auditEntry.findMany({ where: { organizationId: orgId } });
    const serializedAudits = JSON.stringify(audits);
    for (const forbidden of [
      fakeSlack1.token,
      fakeSlack1.appToken,
      fakeSlack2.token,
      fakeSlack2.appToken,
      linkStateNonce,
      SECRET_PROMPT_MARKER,
      SECRET_APPROVAL_VALUE,
      SECRET_ANSWER_MARKER,
      UNRELATED_CHATTER_MARKER,
      demoEmail,
      samEmail,
      insiderEmail,
    ]) {
      expect(serializedLogs).not.toContain(forbidden);
      expect(serializedAudits).not.toContain(forbidden);
    }
    expect(serializedLogs).not.toContain("ticket=");
  }, 45_000);
});
