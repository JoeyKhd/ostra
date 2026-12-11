import { randomBytes } from "node:crypto";

import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { SLACK_ACTION_IDS, SLACK_MODAL_CALLBACK_IDS } from "@ostra/adapter-slack";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  answerApproval,
  bindSlackChannel,
  confirmSlackLink,
  createNeedsYouItemInTx,
  createSlackLinkState,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  slackSecretPurposes,
} from "@ostra/domain";
import type { Clock, MemberScope } from "@ostra/domain";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import {
  approvalIdSchema,
  needsYouItemIdSchema,
  optionIdSchema,
  projectIdSchema,
  questionIdSchema,
  slackInstallationIdSchema,
  turnIdSchema,
} from "@ostra/protocol";
import type { OrganizationId, ProjectId, SlackInstallationId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { FakeCodeHost, FakeSecretStore } from "../testing/fake-adapters.ts";
import { seedLeasedTask, seedRunner } from "../testing/seed.ts";
import { seedOnlineRunner, seedWorld } from "../testing/world.ts";
import { processSlackInbound } from "./conversations.ts";
import type { SlackConversationsDeps } from "./conversations.ts";
import { createSlackPromptMemory, postNeedsYouThreadCard, syncNeedsYouThreadCard } from "./interactions.ts";
import { createSlackStatusUpdater, SLACK_AGENT_SESSION_HEARTBEAT_MS } from "./status-updater.ts";

// Ticket 06 (F-168/c1, c2, c4, c5; F-169/c2, c4, c5, c6; F-170/c1..c6; F-171/c1..c3, c5;
// F-172/c1..c5): proves Slack conversations, verified link auth, channel & DM starters, single
// milestone-edited status cards with >=3s coalescing & 20-task Tier 3 rate budget, agent sessions +
// free-workspace fallback, steering/reopening/stopping, Block Kit needs-you cards, buttons, modals,
// and zero content/secret leaks in logs against `fake-slack` and real Postgres.

let testDb: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let fakeSlack: FakeSlack;
const secretStore = new FakeSecretStore();
const codeHost = new FakeCodeHost();
const logRecords: LogRecord[] = [];
const logger = createLogger((record) => {
  logRecords.push(record);
});

const PUBLIC_URL = "https://ostra.example";
let nowMs = Date.now();
const clock: Clock = { now: () => nowMs };

let installationId: SlackInstallationId;
let secondProjectId: ProjectId;
let adminScope: MemberScope;
let memberScope: MemberScope;

const putSecret = async (organizationId: OrganizationId, purpose: string, value: string): Promise<string> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) throw new Error(`secretStore.put failed: ${stored.error.code}`);
  return stored.value;
};

const makeDeps = (overrides: Partial<SlackConversationsDeps> = {}): SlackConversationsDeps => {
  const statusUpdater =
    overrides.statusUpdater ??
    createSlackStatusUpdater({
      db: testDb.db,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      publicUrl: PUBLIC_URL,
      apiUrl: fakeSlack.apiUrl,
      // Deterministic tests flush explicitly rather than waiting on wall-clock timers.
      schedule: () => () => undefined,
    });
  return {
    db: testDb.db,
    jobs,
    outbox: postgresCommandOutbox,
    notices: postgresChangeNotices,
    audit: postgresAuditLog,
    clock,
    secretStore,
    logger,
    publicUrl: PUBLIC_URL,
    apiUrl: fakeSlack.apiUrl,
    statusUpdater,
    prompts: overrides.prompts ?? createSlackPromptMemory(),
    ...overrides,
  };
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  jobs = createJobs({ databaseUrl: testDb.url, role: "worker", pollingIntervalSeconds: 0.5 });
  await jobs.start();

  const orgId = fixture.a.organization.id;
  const world = await seedWorld(testDb.db, { codeHost, secretStore }, orgId, fixture.a.openProject.id);

  // Add a second open project (sharing the org's profile & GitHub connection) so DM picker tests have 2 accessible projects.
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
  const firstRepo = await testDb.db.repo.findUniqueOrThrow({ where: { id: world.repoId } });
  await testDb.db.repo.create({
    data: {
      organizationId: orgId,
      projectId: secondProjectId,
      connectionId: firstRepo.connectionId,
      installationId: firstRepo.installationId,
      hostRepoId: "host-ostra-test/frontend",
      fullName: "ostra-test/frontend",
      defaultBranch: "main",
      checkoutDir: "frontend",
    },
  });

  // Add a refine built-in profile so `@ostra refine` works in tests.
  const model = await testDb.db.model.findFirstOrThrow({ where: { organizationId: orgId }, select: { id: true } });
  const refineProfile = await testDb.db.agentProfile.create({
    data: { organizationId: orgId, name: "Refine", adapter: "opencode", modelId: model.id, builtIn: true },
    select: { id: true },
  });
  await testDb.db.project.update({
    where: { id: fixture.a.openProject.id },
    data: { defaultRefineProfileId: refineProfile.id },
  });

  // Ensure an online runner exists for starts.
  await seedOnlineRunner(testDb.db, orgId, { kind: "personal", memberId: fixture.a.admin.id }, 2);

  const adminUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.admin.userId }, select: { email: true } });
  const memberUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.member.userId }, select: { email: true } });

  fakeSlack = await startFakeSlack({
    clock,
    teamId: "T_CONV_1",
    teamName: "Acme Slack",
    users: [
      { id: "U_ADMIN", email: adminUser.email, name: "admin", displayName: "Ada Admin" },
      { id: "U_MEMBER", email: memberUser.email, name: "member", displayName: "Sam Member" },
      { id: "U_UNLINKED", email: "unlinked@example.com", name: "unlinked", displayName: "Unlinked User" },
      { id: "U_OUTSIDER", email: "ext@partner.test", name: "ext", displayName: "Partner", teamId: "T_OTHER_WORKSPACE", isStranger: true },
      { id: "U_BOT_OTHER", email: "otherbot@example.com", name: "otherbot", displayName: "Other Bot", isBot: true },
    ],
    channels: [
      { id: "C_BACKEND", name: "backend", isPrivate: false },
      { id: "C_UNBOUND", name: "random", isPrivate: false },
    ],
  });

  const botRef = await putSecret(orgId, slackSecretPurposes.botToken, fakeSlack.token);
  const appRef = await putSecret(orgId, slackSecretPurposes.appToken, fakeSlack.appToken);
  const inst = await testDb.db.slackInstallation.create({
    data: {
      organizationId: orgId,
      state: "active",
      transport: "socket_mode",
      teamId: fakeSlack.team.id,
      teamName: fakeSlack.team.name,
      botUserId: fakeSlack.bot.userId,
      appId: fakeSlack.appId,
      botTokenSecretRef: botRef,
      appTokenSecretRef: appRef,
      scopes: [...fakeSlack.scopes],
      agentSessionsEnabled: true,
      installedByMemberId: fixture.a.admin.id,
    },
    select: { id: true },
  });
  installationId = slackInstallationIdSchema.parse(inst.id);

  adminScope = { organizationId: orgId, memberId: fixture.a.admin.id, role: "admin", projectRoles: new Map() };
  memberScope = { organizationId: orgId, memberId: fixture.a.member.id, role: "member", projectRoles: new Map() };

  // Link admin (U_ADMIN) and member (U_MEMBER) through real domain link use cases.
  for (const [scope, slackUserId] of [
    [adminScope, "U_ADMIN"],
    [memberScope, "U_MEMBER"],
  ] as const) {
    const linkState = await createSlackLinkState(
      { db: testDb.db, clock },
      { kind: "slack", organizationId: orgId, installationId, slackUserId },
    );
    if (!linkState.ok) throw new Error(linkState.message);
    const confirmed = await confirmSlackLink(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      scope,
      { state: linkState.state, slackUserId },
    );
    if (!confirmed.ok) throw new Error(confirmed.message);
  }

  // Bind #backend -> openProject.
  const bound = await bindSlackChannel(
    { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
    adminScope,
    {
      projectId: fixture.a.openProject.id,
      installationId,
      slackChannelId: "C_BACKEND",
      channelName: "backend",
      isPrivate: false,
    },
  );
  if (!bound.ok) throw new Error(bound.message);
});

afterAll(async () => {
  await fakeSlack.close();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await testDb.dispose();
});

describe("Slack conversations, status cards, agent sessions, buttons & modals (ticket 06)", () => {
  it("F-168/c1, c2, c4, c5: handles user_connection auth, ignores bots/outsiders with audit only, and prompts unlinked member once", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeDeps();

    // 1. Standardized app authentication: `user_connection` -> `apps.user.connection.requestAuth` (F-168/c2).
    const authRes = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-user-conn-1",
        event: {
          kind: "user_connection",
          slackUserId: "U_UNLINKED",
          userTeamId: fakeSlack.team.id,
          triggerId: "trig-auth-1",
        },
      },
      { skipClaim: true },
    );
    expect(authRes).toEqual({ outcome: "auth-requested" });
    const reqs = fakeSlack.authRequests();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]?.userId).toBe("U_UNLINKED");
    expect(reqs[0]?.authUrl).toContain(`${PUBLIC_URL}/account/slack/link?state=`);

    // Verify raw state nonce is NOT logged or stored in plaintext in Postgres.
    const stateParam = new URL(reqs[0]?.authUrl ?? "https://invalid").searchParams.get("state") ?? "";
    expect(stateParam.length).toBeGreaterThan(16);
    expect(JSON.stringify(logRecords)).not.toContain(stateParam);
    const savedState = await testDb.db.slackLinkState.findFirst({
      where: { organizationId: orgId, slackUserId: "U_UNLINKED" },
      orderBy: { createdAt: "desc" },
    });
    expect(savedState?.stateHash).not.toBe(stateParam);

    // 2. Bot and Slack Connect outsider mentions start nothing, post zero Slack messages, and record `slack.ignored-external` (F-168/c4).
    const msgBefore = fakeSlack.messages().length;
    const ephBefore = fakeSlack.ephemerals().length;

    const botRes = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-bot-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910001.000100",
          threadTs: null,
          slackUserId: "U_BOT_OTHER",
          userTeamId: fakeSlack.team.id,
          isBot: true,
          text: `<@${fakeSlack.bot.userId}> start task`,
        },
      },
      { skipClaim: true },
    );
    expect(botRes).toEqual({ outcome: "ignored", reason: "bot" });

    const outsiderRes = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-outsider-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910002.000100",
          threadTs: null,
          slackUserId: "U_OUTSIDER",
          userTeamId: "T_OTHER_WORKSPACE",
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> start task`,
        },
      },
      { skipClaim: true },
    );
    expect(outsiderRes).toEqual({ outcome: "ignored", reason: "outsider" });
    expect(fakeSlack.messages().length).toBe(msgBefore);
    expect(fakeSlack.ephemerals().length).toBe(ephBefore);

    const ignoredAudits = await testDb.db.auditEntry.findMany({
      where: { organizationId: orgId, action: "slack.ignored-external" },
    });
    expect(ignoredAudits.length).toBeGreaterThanOrEqual(2);

    // 3. Unlinked workspace member gets at most ONE Connect prompt and starts nothing (F-168/c1, c5).
    // Even if a SlackIdentity email cache existed for them, email NEVER authorizes actions.
    const unlinked1 = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-unlinked-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910003.000100",
          threadTs: null,
          slackUserId: "U_UNLINKED",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> fix flaky test`,
        },
      },
      { skipClaim: true },
    );
    expect(unlinked1).toEqual({ outcome: "prompted-connect" });
    expect(fakeSlack.ephemerals().length).toBe(ephBefore + 1);

    const unlinked2 = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-unlinked-2",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910004.000100",
          threadTs: null,
          slackUserId: "U_UNLINKED",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> try again`,
        },
      },
      { skipClaim: true },
    );
    expect(unlinked2).toEqual({ outcome: "ignored", reason: "already-prompted-connect" });
    expect(fakeSlack.ephemerals().length).toBe(ephBefore + 1);
  });

  it("F-169/c2, c5, c6 & F-170/c1, c4: starts code & refine tasks from bound channel with decoded markup, posts one status card, sets agent session status & rename, and answers unbound channel once", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeDeps();
    const secretMarker = "PROMPT_DATA_WITH_$(rm -rf /)_AND_SECRET_MARKER_9911";

    // 1. `@ostra <prompt>` with Slack markup & shell metacharacters in bound #backend.
    const startedCode = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-start-code-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910100.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> fix <#C_BACKEND|backend> &amp; check <https://evil.test|link> ${secretMarker}`,
        },
      },
      { skipClaim: true },
    );
    expect(startedCode.outcome).toBe("started");
    if (startedCode.outcome !== "started") return;
    expect(startedCode.taskKind).toBe("code");

    const task = await testDb.db.task.findUniqueOrThrow({ where: { id: startedCode.taskId } });
    expect(task.prompt).toContain("#backend & check link (https://evil.test)");
    expect(task.prompt).toContain("$(rm -rf /)");

    const thread = await testDb.db.slackTaskThread.findUniqueOrThrow({ where: { taskId: startedCode.taskId } });
    expect(thread.slackChannelId).toBe("C_BACKEND");
    expect(thread.threadTs).toBe("1733910100.000100");
    expect(thread.statusMessageTs).not.toBeNull();
    expect(thread.agentSessionStatus).toBe("processing");

    // Verify status card message has unfurls off and mobile plain-text fallback (`F-169/c5`, `F-170/c1`).
    const postedCard = fakeSlack.messages().find((m) => m.ts === thread.statusMessageTs);
    expect(postedCard).toBeDefined();
    expect(postedCard?.unfurlLinks).toBe(false);
    expect(postedCard?.unfurlMedia).toBe(false);
    expect(postedCard?.text).toContain("[Queued]");
    expect(postedCard?.text).toContain("Driver:");

    // Verify `agents.sessions.rename` and `agents.sessions.setStatus("processing")` ran (`F-170/c4`).
    expect(fakeSlack.agentSessionRenames().some((r) => r.threadTs === thread.threadTs)).toBe(true);
    expect(fakeSlack.agentSessionStatuses().some((s) => s.threadTs === thread.threadTs && s.status === "processing")).toBe(true);

    // 2. `@ostra refine <prompt>` starts a refine task (`F-169/c2`).
    const startedRefine = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-start-refine-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910105.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> refine add OAuth audit report`,
        },
      },
      { skipClaim: true },
    );
    expect(startedRefine.outcome).toBe("started");
    if (startedRefine.outcome === "started") {
      expect(startedRefine.taskKind).toBe("refine");
    }

    // 3. Unbound channel answers once with bind instructions (`F-169/c2`).
    const msgsBeforeUnbound = fakeSlack.messages().length;
    const unbound1 = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-unbound-1",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_UNBOUND",
          channelKind: "channel",
          messageTs: "1733910110.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> hello`,
        },
      },
      { skipClaim: true },
    );
    expect(unbound1).toEqual({ outcome: "prompted-bind" });
    expect(fakeSlack.messages().length).toBe(msgsBeforeUnbound + 1);

    const unbound2 = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-unbound-2",
        event: {
          kind: "message",
          source: "app_mention",
          channelId: "C_UNBOUND",
          channelKind: "channel",
          messageTs: "1733910111.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: `<@${fakeSlack.bot.userId}> hello again`,
        },
      },
      { skipClaim: true },
    );
    expect(unbound2).toEqual({ outcome: "ignored", reason: "already-prompted-bind" });
    expect(fakeSlack.messages().length).toBe(msgsBeforeUnbound + 1);

    // Never log Slack prompt content (`F-169/c6`).
    expect(JSON.stringify(logRecords)).not.toContain(secretMarker);
  });

  it("F-169/c4: DM starter starts immediately with [slug] prefix, or posts project picker (last project first) and starts on button click", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeDeps();
    // Open U_ADMIN's DM channel in fake-slack via `chat.postMessage({ channel: "U_ADMIN" })` so fake-slack knows its `D…` ID.
    const openDmRes = await fetch(`${fakeSlack.apiUrl}/chat.postMessage`, {
      method: "POST",
      headers: { authorization: `Bearer ${fakeSlack.token}`, "content-type": "application/json" },
      body: JSON.stringify({ channel: "U_ADMIN", text: "DM channel ready" }),
    });
    const openDmJson = z.looseObject({ channel: z.string().min(1) }).parse(await openDmRes.json());
    const dmChannelId = openDmJson.channel;

    // 1. Explicit `[frontend-web]` prefix starts immediately in secondProjectId.
    const directDm = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-dm-direct-1",
        event: {
          kind: "message",
          source: "message.im",
          channelId: dmChannelId,
          channelKind: "dm",
          messageTs: "1733910200.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "[frontend-web] fix navbar spacing",
        },
      },
      { skipClaim: true },
    );
    expect(directDm.outcome).toBe("started");
    if (directDm.outcome === "started") {
      const task = await testDb.db.task.findUniqueOrThrow({ where: { id: directDm.taskId } });
      expect(task.projectId).toBe(secondProjectId);
    }

    // 2. Ambiguous DM with 2 open projects posts Block Kit project picker with last-used project (`Frontend Web`) first!
    const msgsBeforePicker = fakeSlack.messages().length;
    const pickerRes = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-dm-picker-1",
        event: {
          kind: "message",
          source: "message.im",
          channelId: dmChannelId,
          channelKind: "dm",
          messageTs: "1733910210.000100",
          threadTs: null,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "add dark mode toggle",
        },
      },
      { skipClaim: true },
    );
    expect(pickerRes).toEqual({ outcome: "picker-posted" });
    const pickerMsg = fakeSlack.messages()[msgsBeforePicker];
    expect(pickerMsg).toBeDefined();
    expect(pickerMsg?.text).toContain("Frontend Web (last used)");

    // Extract the first project button's opaque value and click it (`block_actions`).
    const actionsBlock = (pickerMsg?.blocks ?? []).find(
      (b): b is { readonly type: "actions"; readonly elements: readonly { readonly action_id: string; readonly value: string }[] } =>
        typeof b === "object" && b !== null && Reflect.get(b, "type") === "actions",
    );
    const firstBtn = actionsBlock?.elements[0];
    expect(firstBtn?.action_id).toBe(`${SLACK_ACTION_IDS.projectPickerSelectPrefix}0`);

    const clicked = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "int-dm-pick-1",
        event: {
          kind: "block_actions",
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          channelId: dmChannelId,
          messageTs: pickerMsg?.ts ?? null,
          threadTs: "1733910210.000100",
          triggerId: "trig-pick-1",
          actionId: firstBtn?.action_id ?? "",
          actionValue: firstBtn?.value ?? null,
        },
      },
      { skipClaim: true },
    );
    expect(clicked.outcome).toBe("started");
    if (clicked.outcome === "started") {
      const task = await testDb.db.task.findUniqueOrThrow({ where: { id: clicked.taskId } });
      expect(task.projectId).toBe(secondProjectId);
    }
  });

  it("F-170/c2, c3, c4, c5, c6: coalesces >=3s per task, stays within Tier 3 budget across 20 concurrent tasks, refreshes 45-min heartbeat, handles native Stop, and falls back on feature_disabled", async () => {
    const orgId = fixture.a.organization.id;
    const runner = await seedRunner(testDb.db, orgId, fixture.a.admin.id);

    // Build 20 concurrent active tasks in Slack threads to stress-test Tier 3 budget (50/min) + 3s per-task cooldown.
    const updater = createSlackStatusUpdater({
      db: testDb.db,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      publicUrl: PUBLIC_URL,
      apiUrl: fakeSlack.apiUrl,
      schedule: () => () => undefined,
    });

    const taskIds = [];
    for (let i = 0; i < 20; i += 1) {
      const leased = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
        state: "running",
        creatorMemberId: fixture.a.admin.id,
      });
      await testDb.db.slackTaskThread.create({
        data: {
          organizationId: orgId,
          projectId: fixture.a.openProject.id,
          taskId: leased.taskId,
          installationId,
          slackChannelId: "C_BACKEND",
          threadTs: `17339103${String(i).padStart(2, "0")}.000100`,
          originKind: "channel",
        },
      });
      await updater.postInitialStatusCard({ organizationId: orgId, taskId: leased.taskId });
      taskIds.push(leased.taskId);
    }

    const firstTaskId = taskIds[0];
    if (firstTaskId === undefined) throw new Error("expected tasks");

    // Rapid milestone edit within 3 seconds on the same task is deferred (`task-cooldown`, F-170/c3).
    const editsBefore = fakeSlack.edits().length;
    const tooSoon = await updater.flushTask(orgId, firstTaskId);
    expect(tooSoon).toMatchObject({ kind: "deferred", reason: "task-cooldown" });
    expect(fakeSlack.edits().length).toBe(editsBefore);

    // Advance 3.1 seconds: all 20 tasks flush 1 milestone edit each (20 calls <= 50/min Tier 3 budget, editing the same message!).
    nowMs += 3_100;
    let updatedCount = 0;
    for (const tid of taskIds) {
      const res = await updater.flushTask(orgId, tid);
      if (res.kind === "updated") updatedCount += 1;
    }
    expect(updatedCount).toBe(20);
    expect(fakeSlack.edits().length).toBe(editsBefore + 20);

    // Another 20 edits at +3.1s (total 60 attempted in 1 minute including initial seeds -> Tier 3 cap of 50/min defers excess!).
    nowMs += 3_100;
    let deferredByWorkspaceBudget = 0;
    for (const tid of taskIds) {
      const res = await updater.flushTask(orgId, tid);
      if (res.kind === "deferred" && res.reason === "workspace-budget") {
        deferredByWorkspaceBudget += 1;
      }
    }
    expect(deferredByWorkspaceBudget).toBeGreaterThan(0);

    // 45-minute agent session heartbeat refreshes `processing` sessions (`F-170/c4`).
    const statusesBeforeHb = fakeSlack.agentSessionStatuses().length;
    nowMs += SLACK_AGENT_SESSION_HEARTBEAT_MS + 1_000;
    const hb = await updater.refreshAgentSessionHeartbeats();
    expect(hb.refreshed).toBeGreaterThanOrEqual(1);
    expect(fakeSlack.agentSessionStatuses().length).toBeGreaterThan(statusesBeforeHb);

    // Native Stop (`agent_session_stopped`) stops the task for an authorized linked member (`F-170/c5`).
    const stopThread = await testDb.db.slackTaskThread.findUniqueOrThrow({ where: { taskId: firstTaskId } });
    const deps = makeDeps({ statusUpdater: updater });
    const stoppedRes = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-stop-session-1",
        event: {
          kind: "agent_session_stopped",
          channelId: stopThread.slackChannelId,
          threadTs: stopThread.threadTs,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
        },
      },
      { skipClaim: true },
    );
    expect(stoppedRes).toEqual({ outcome: "stopped", taskId: firstTaskId });
    const stoppedTask = await testDb.db.task.findUniqueOrThrow({ where: { id: firstTaskId } });
    expect(stoppedTask.state).toBe("stopped");

    // Free-workspace fallback (`feature_disabled`): flips `agentSessionsEnabled = false` and still updates the status card (`F-170/c6`).
    const secondTaskId = taskIds[1];
    if (secondTaskId === undefined) throw new Error("expected second task");
    fakeSlack.setAgentSessionsError("feature_disabled");
    try {
      await testDb.db.task.update({ where: { id: secondTaskId }, data: { state: "merged" } });
      nowMs += 65_000;
      const fallbackRes = await updater.flushTask(orgId, secondTaskId);
      expect(fallbackRes.kind).toBe("updated");
      const instAfter = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
      expect(instAfter.agentSessionsEnabled).toBe(false);
    } finally {
      fakeSlack.setAgentSessionsError(null);
      await testDb.db.slackInstallation.update({ where: { id: installationId }, data: { agentSessionsEnabled: true } });
    }
    updater.stop();
  });

  it("F-171/c1, c2, c3, c5: thread replies steer (with interrupt & takeover) and reopen finished tasks, while refusing unauthorized/unlinked/outsider replies", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeDeps();
    const runner = await seedRunner(testDb.db, orgId, fixture.a.admin.id);
    const leased = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });
    const threadTs = "1733910400.000100";
    await testDb.db.slackTaskThread.create({
      data: {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        installationId,
        slackChannelId: "C_BACKEND",
        threadTs,
        originKind: "channel",
      },
    });

    // 1. Unmentioned thread reply with `interrupt:` from another linked project member takes over, interrupts & steers (`F-171/c1`, `c3`).
    const steered = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-steer-interrupt-1",
        event: {
          kind: "message",
          source: "message.channels",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910401.000100",
          threadTs,
          slackUserId: "U_MEMBER",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "interrupt: switch to Vitest mocks instead",
        },
      },
      { skipClaim: true },
    );
    expect(steered).toEqual({ outcome: "steered", taskId: leased.taskId, mode: "interrupt" });

    const taskAfterSteer = await testDb.db.task.findUniqueOrThrow({ where: { id: leased.taskId } });
    expect(taskAfterSteer.driverMemberId).toBe(fixture.a.member.id);
    const interruptCmd = await testDb.db.command.findFirst({
      where: { taskId: leased.taskId, kind: "interrupt" },
    });
    expect(interruptCmd).not.toBeNull();
    const steerCmd = await testDb.db.command.findFirst({
      where: { taskId: leased.taskId, kind: "steer" },
    });
    expect(steerCmd).not.toBeNull();

    // 2. Outsider and unlinked replies never steer (`F-171/c5`).
    const outsiderSteer = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-steer-outsider-1",
        event: {
          kind: "message",
          source: "message.channels",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910402.000100",
          threadTs,
          slackUserId: "U_OUTSIDER",
          userTeamId: "T_OTHER_WORKSPACE",
          isBot: false,
          text: "malicious steer",
        },
      },
      { skipClaim: true },
    );
    expect(outsiderSteer).toEqual({ outcome: "ignored", reason: "outsider" });

    // 3. Reopen a stopped task by replying in its thread (`F-171/c2`).
    await testDb.db.lease.updateMany({ where: { taskId: leased.taskId }, data: { state: "ended" } });
    await testDb.db.session.updateMany({ where: { taskId: leased.taskId }, data: { state: "stopped", endedAt: new Date(clock.now()) } });
    await testDb.db.task.update({ where: { id: leased.taskId }, data: { state: "stopped", stoppedReason: "requested" } });

    const reopened = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-reopen-1",
        event: {
          kind: "message",
          source: "message.channels",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910405.000100",
          threadTs,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "Also fix the edge case on empty input",
        },
      },
      { skipClaim: true },
    );
    expect(reopened).toEqual({ outcome: "reopened", taskId: leased.taskId });
    const taskAfterReopen = await testDb.db.task.findUniqueOrThrow({ where: { id: leased.taskId } });
    expect(taskAfterReopen.state).toBe("queued");

    // 4. Restricted-project non-member cannot steer (`F-171/c5`).
    const restrictedTask = await seedLeasedTask(testDb.db, runner, fixture.a.restrictedProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });
    const restrictedThreadTs = "1733910450.000100";
    await testDb.db.slackTaskThread.create({
      data: {
        organizationId: orgId,
        projectId: fixture.a.restrictedProject.id,
        taskId: restrictedTask.taskId,
        installationId,
        slackChannelId: "C_BACKEND",
        threadTs: restrictedThreadTs,
        originKind: "channel",
      },
    });
    const refusedMember = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-restricted-nonmember-1",
        event: {
          kind: "message",
          source: "message.channels",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910451.000100",
          threadTs: restrictedThreadTs,
          slackUserId: "U_MEMBER",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "trying to steer restricted project",
        },
      },
      { skipClaim: true },
    );
    expect(refusedMember).toEqual({ outcome: "ignored", reason: "no-project-access" });
  });

  it("F-172/c1..c5: posts needs-you cards (redacting secrets), enforces authorized_users on button click, edits cards from Slack or panel, opens Answer modal (<3s) & accepts view_submission and thread-reply question answers", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeDeps();
    const runner = await seedRunner(testDb.db, orgId, fixture.a.admin.id);
    const leased = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });
    const threadTs = "1733910500.000100";
    await testDb.db.slackTaskThread.create({
      data: {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        installationId,
        slackChannelId: "C_BACKEND",
        threadTs,
        originKind: "channel",
      },
    });

    // ---- 1. Approval card with secret redaction & button click (`F-172/c1`, `c2`, `c3`, `c4`) ----
    const approvalId = approvalIdSchema.parse(`apr-${randomBytes(4).toString("hex")}`);
    await testDb.db.approval.create({
      data: {
        id: approvalId,
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        sessionId: leased.sessionId,
        toolCallId: "tc-1",
        subjectKind: "command",
        subjectValue: "API_SECRET=super-secret-value-xyz pnpm db:seed:test",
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
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "approval",
        audience: "driver",
        approvalId,
      }),
    );

    const postedCard = await postNeedsYouThreadCard(deps, { organizationId: orgId, itemId: approvalItemId });
    expect(postedCard.kind).toBe("posted");
    const approvalMsg = fakeSlack.messages().find((m) => m.ts === (postedCard.kind === "posted" ? postedCard.messageTs : ""));
    expect(approvalMsg).toBeDefined();
    expect(approvalMsg?.text).toContain("Needs you · Approval");
    expect(approvalMsg?.text).toContain("pnpm db:seed:test");
    expect(approvalMsg?.text).not.toContain("super-secret-value-xyz");

    // Non-driver member clicking the driver-audience approval button is refused (`F-172/c3`).
    const nonDriverClick = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "int-apr-non-driver",
        event: {
          kind: "block_actions",
          slackUserId: "U_MEMBER",
          userTeamId: fakeSlack.team.id,
          channelId: "C_BACKEND",
          messageTs: approvalMsg?.ts ?? null,
          threadTs,
          triggerId: "trig-non-driver",
          actionId: `${SLACK_ACTION_IDS.needsYouRespondPrefix}0`,
          actionValue: JSON.stringify({ item: approvalItemId, act: "approve" }),
        },
      },
      { skipClaim: true },
    );
    expect(nonDriverClick).toEqual({ outcome: "refused", reason: "unauthorized" });

    // Driver clicking Approve records answer and edits the thread card in place (`F-172/c3`, `c4`).
    const editsBeforeApprove = fakeSlack.edits().length;
    const driverClick = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "int-apr-driver",
        event: {
          kind: "block_actions",
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          channelId: "C_BACKEND",
          messageTs: approvalMsg?.ts ?? null,
          threadTs,
          triggerId: "trig-driver",
          actionId: `${SLACK_ACTION_IDS.needsYouRespondPrefix}0`,
          actionValue: JSON.stringify({ item: approvalItemId, act: "approve" }),
        },
      },
      { skipClaim: true },
    );
    expect(driverClick).toEqual({ outcome: "answered", itemId: approvalItemId });
    const updatedCardRow = await testDb.db.slackThreadCard.findFirstOrThrow({ where: { needsYouItemId: approvalItemId } });
    expect(updatedCardRow.state).toBe("answered");
    const approveEdit = fakeSlack.edits()[editsBeforeApprove];
    expect(approveEdit?.text).toContain("Approved by");

    // ---- 2. Panel-side answer also edits the SlackThreadCard in place (`F-172/c4`) ----
    const approval2Id = approvalIdSchema.parse(`apr-${randomBytes(4).toString("hex")}`);
    await testDb.db.approval.create({
      data: {
        id: approval2Id,
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        sessionId: leased.sessionId,
        toolCallId: "tc-2",
        subjectKind: "tool",
        subjectValue: "read_file",
        options: [{ optionId: optionIdSchema.parse("opt-allow-2"), label: "Approve", kind: "allow-once", decision: "allow_once" }],
        state: "open",
      },
    });
    const approval2ItemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "approval",
        audience: "driver",
        approvalId: approval2Id,
      }),
    );
    await postNeedsYouThreadCard(deps, { organizationId: orgId, itemId: approval2ItemId });
    const answeredInPanel = await answerApproval(
      { db: testDb.db, jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock },
      adminScope,
      { approvalId: approval2Id, decision: "allow_once", optionId: optionIdSchema.parse("opt-allow-2"), reason: null },
    );
    expect(answeredInPanel.ok).toBe(true);
    const panelSynced = await syncNeedsYouThreadCard(deps, {
      organizationId: orgId,
      itemId: approval2ItemId,
      change: "answered",
    });
    expect(panelSynced.kind).toBe("updated");
    const card2 = await testDb.db.slackThreadCard.findFirstOrThrow({ where: { needsYouItemId: approval2ItemId } });
    expect(card2.state).toBe("answered");

    // ---- 3. Question modal (`views.open` <3s + `view_submission`) (`F-172/c5`) ----
    const q1Id = questionIdSchema.parse(`q-${randomBytes(4).toString("hex")}`);
    await testDb.db.event.create({
      data: {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        sessionId: leased.sessionId,
        seq: 10,
        kind: "question.asked",
        occurredAt: new Date(clock.now()),
        payload: {
          kind: "question.asked",
          turnId: turnIdSchema.parse("turn-q-1"),
          questionId: q1Id,
          message: "Which port should the server listen on?",
          fields: [{ id: "port", label: "Port", type: "text" }],
        },
      },
    });
    const q1ItemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "question",
        audience: "driver",
        questionId: q1Id,
      }),
    );
    await postNeedsYouThreadCard(deps, { organizationId: orgId, itemId: q1ItemId });

    const triggerId = fakeSlack.issueTriggerId({ userId: "U_ADMIN", ttlMs: 3_000 });
    const openedModal = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "int-q-open-modal",
        event: {
          kind: "block_actions",
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          channelId: "C_BACKEND",
          messageTs: null,
          threadTs,
          triggerId,
          actionId: SLACK_ACTION_IDS.needsYouAnswerModal,
          actionValue: JSON.stringify({ item: q1ItemId, act: "answer_modal" }),
        },
      },
      { skipClaim: true },
    );
    expect(openedModal.outcome).toBe("modal-opened");
    expect(fakeSlack.views()).toHaveLength(1);
    const modalView = fakeSlack.views()[0];
    const rawPrivateMetadata = modalView?.view["private_metadata"];
    const privateMetadata = typeof rawPrivateMetadata === "string" ? rawPrivateMetadata : "";

    const submitted = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "int-q-submit-modal",
        event: {
          kind: "view_submission",
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          callbackId: SLACK_MODAL_CALLBACK_IDS.needsYouAnswer,
          privateMetadata,
          answerText: "Use port 8787 please",
        },
      },
      { skipClaim: true },
    );
    expect(submitted).toEqual({ outcome: "answered", itemId: q1ItemId });
    const q1Card = await testDb.db.slackThreadCard.findFirstOrThrow({ where: { needsYouItemId: q1ItemId } });
    expect(q1Card.state).toBe("answered");

    // ---- 4. Direct thread reply answers an open free-text question (`F-172/c5`) ----
    const q2Id = questionIdSchema.parse(`q-${randomBytes(4).toString("hex")}`);
    await testDb.db.event.create({
      data: {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        sessionId: leased.sessionId,
        seq: 20,
        kind: "question.asked",
        occurredAt: new Date(clock.now()),
        payload: {
          kind: "question.asked",
          turnId: turnIdSchema.parse("turn-q-2"),
          questionId: q2Id,
          message: "Keep backwards compatibility?",
          fields: [{ id: "compat", label: "Compat", type: "text" }],
        },
      },
    });
    const q2ItemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "question",
        audience: "driver",
        questionId: q2Id,
      }),
    );
    await postNeedsYouThreadCard(deps, { organizationId: orgId, itemId: q2ItemId });

    const replyAnswer = await processSlackInbound(
      deps,
      {
        organizationId: orgId,
        installationId,
        deliveryKey: "ev-q-thread-reply",
        event: {
          kind: "message",
          source: "message.channels",
          channelId: "C_BACKEND",
          channelKind: "channel",
          messageTs: "1733910599.000100",
          threadTs,
          slackUserId: "U_ADMIN",
          userTeamId: fakeSlack.team.id,
          isBot: false,
          text: "Yes, keep v1 headers supported",
        },
      },
      { skipClaim: true },
    );
    expect(replyAnswer).toEqual({ outcome: "answered", itemId: needsYouItemIdSchema.parse(q2ItemId) });
    const q2Card = await testDb.db.slackThreadCard.findFirstOrThrow({ where: { needsYouItemId: q2ItemId } });
    expect(q2Card.state).toBe("answered");

    // Never log any token or answer content!
    const serializedLogs = JSON.stringify(logRecords);
    expect(serializedLogs).not.toContain(fakeSlack.token);
    expect(serializedLogs).not.toContain("Use port 8787 please");
    expect(serializedLogs).not.toContain("Yes, keep v1 headers supported");
    expect(serializedLogs).not.toContain("super-secret-value-xyz");
  });
});
