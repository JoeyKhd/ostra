import { randomBytes, randomUUID } from "node:crypto";

import { createLogger, systemClock as adapterClock } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  confirmSlackLink,
  createNeedsYouItemInTx,
  createSlackLinkState,
  fanOutNotification,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  resolveNeedsYouItemsInTx,
  slackSecretPurposes,
} from "@ostra/domain";
import type { Clock } from "@ostra/domain";
import { createJobs, jobIdSchema } from "@ostra/jobs";
import type { JobContext, Jobs } from "@ostra/jobs";
import {
  approvalIdSchema,
  notificationDeliveryIdSchema,
  optionIdSchema,
  slackInstallationIdSchema,
} from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { fixedEmailChannel } from "../testing/notify.ts";
import { seedLeasedTask, seedRunner } from "../testing/seed.ts";
import { createConnectionTrackers } from "../tracker/connections.ts";
import { createNotificationChannels } from "./channels.ts";
import { notifyDeliverHandler } from "./deliver.ts";
import type { NotifyDeps } from "./deliver.ts";
import { createSlackChannel } from "./slack.ts";

// Ticket 06 (F-057/c2..c7; F-172/c2, c4):
// Proves F-057 per-member Slack notification DMs through `notify.deliver` against `fake-slack` and
// real Postgres: verified `SlackLink` first, confirmed-email `SlackIdentity` fallback,
// `no-slack-account` skip (never failing others), metadata-only plain-text DMs (`mrkdwn: false`,
// `unfurl_links: false`, `unfurl_media: false`, never raw commands), edit-in-place on close, 429
// `Retry-After` isolation from panel/email, `token_expired` refresh+retry, and disconnect off.

let testDb: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let fakeSlack: FakeSlack;
const secretStore = new FakeSecretStore();
const logRecords: LogRecord[] = [];
const logger = createLogger((record) => {
  logRecords.push(record);
});
const PUBLIC_URL = "https://ostra.example";
const nowMs = Date.now();
const clock: Clock = { now: () => nowMs };

const jobContext = (
  organizationId: OrganizationId,
  deliveryId: string,
  retryCount = 0,
): JobContext<"notify.deliver"> => ({
  job: "notify.deliver",
  jobId: jobIdSchema.parse(randomUUID()),
  key: null,
  retryCount,
  payload: { organizationId, deliveryId: notificationDeliveryIdSchema.parse(deliveryId) },
  logger,
});

const putSecret = async (organizationId: OrganizationId, purpose: string, value: string): Promise<string> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) throw new Error(`secretStore.put failed: ${stored.error.code}`);
  return stored.value;
};

const makeNotifyDeps = (): NotifyDeps => ({
  db: testDb.db,
  jobs,
  notices: postgresChangeNotices,
  outbox: postgresCommandOutbox,
  audit: postgresAuditLog,
  clock,
  adapters: { codeHost: new FakeCodeHost(), modelProvider: new FakeModelProvider(), secretStore },
  logger,
  trackers: createConnectionTrackers({ db: testDb.db, secretStore, clock, logger }),
  channels: createNotificationChannels(testDb.db, { logger, clock: adapterClock }),
  email: fixedEmailChannel({ outcome: "sent", providerMessageId: "mail-ok" }),
  slack: createSlackChannel({
    db: testDb.db,
    secretStore,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
    clock,
    logger,
    publicUrl: PUBLIC_URL,
    stallMinutes: 10,
    apiUrl: fakeSlack.apiUrl,
  }),
  publicUrl: PUBLIC_URL,
  emailDelaySeconds: 120,
  trackerCoalesceMinutes: 10,
  stallMinutes: 10,
});

let memberEmail = "";

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  jobs = createJobs({ databaseUrl: testDb.url, role: "worker", pollingIntervalSeconds: 0.5 });
  await jobs.start();

  const memberUser = await testDb.db.user.findUniqueOrThrow({ where: { id: fixture.a.member.userId }, select: { email: true } });
  memberEmail = memberUser.email;

  fakeSlack = await startFakeSlack({
    clock,
    teamId: "T_NOTIFY_1",
    teamName: "Acme Notify",
    users: [
      { id: "U_ADMIN_LINKED", email: "different-slack-email@example.com", name: "admin", displayName: "Ada", isEmailConfirmed: true },
      { id: "U_MEMBER_EMAIL", email: memberEmail, name: "sam", displayName: "Sam", isEmailConfirmed: true },
    ],
  });
});

afterAll(async () => {
  await fakeSlack.close();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await testDb.dispose();
});

describe("F-057 Slack notification channel (ticket 06)", () => {
  it("F-057/c2, c3, c4, c5, c6: sends metadata-only plain-text DMs via SlackLink first, confirmed-email fallback second, skips unmatched members, edits on answer, and skips when disconnected", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeNotifyDeps();
    const deliver = notifyDeliverHandler(deps);

    // Use the third org member (`fixture.a.insider`), who has no Slack account in the workspace.
    const noSlackMember = fixture.a.insider;

    // Enable Slack approval preference for all 3 members (off by default: F-057/c3).
    for (const memberId of [fixture.a.admin.id, fixture.a.member.id, noSlackMember.id]) {
      await testDb.db.notificationPreference.create({
        data: { organizationId: orgId, memberId, kind: "approval", channel: "slack", enabled: true },
      });
    }

    // Create active installation.
    const botRef = await putSecret(orgId, slackSecretPurposes.botToken, fakeSlack.token);
    const inst = await testDb.db.slackInstallation.create({
      data: {
        organizationId: orgId,
        state: "active",
        transport: "socket_mode",
        teamId: fakeSlack.team.id,
        teamName: fakeSlack.team.name,
        botUserId: fakeSlack.bot.userId,
        botTokenSecretRef: botRef,
        scopes: [...fakeSlack.scopes],
        installedByMemberId: fixture.a.admin.id,
      },
      select: { id: true },
    });
    const installationId: SlackInstallationId = slackInstallationIdSchema.parse(inst.id);

    // Link admin to U_ADMIN_LINKED (whose Slack email doesn't match admin's ostra email — proving SlackLink wins over email!).
    const linkState = await createSlackLinkState(
      { db: testDb.db, clock },
      { kind: "slack", organizationId: orgId, installationId, slackUserId: "U_ADMIN_LINKED" },
    );
    if (!linkState.ok) throw new Error(linkState.message);
    const linked = await confirmSlackLink(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, clock },
      { organizationId: orgId, memberId: fixture.a.admin.id, role: "admin", projectRoles: new Map() },
      { state: linkState.state, slackUserId: "U_ADMIN_LINKED" },
    );
    if (!linked.ok) throw new Error(linked.message);

    // Seed task + approval with a sensitive raw command (ADR 0050: raw command must NEVER appear in F-057 DM!).
    const runner = await seedRunner(testDb.db, orgId, fixture.a.admin.id);
    const leased = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });
    const rawCommand = "curl -H 'Authorization: Bearer top-secret' https://internal.corp/export";
    const approvalId = approvalIdSchema.parse(`apr-${randomBytes(4).toString("hex")}`);
    await testDb.db.approval.create({
      data: {
        id: approvalId,
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        sessionId: leased.sessionId,
        toolCallId: "tc-dm-1",
        subjectKind: "command",
        subjectValue: rawCommand,
        options: [{ optionId: optionIdSchema.parse("opt-1"), label: "Approve", decision: "allow_once" }],
        state: "open",
      },
    });
    const itemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "approval",
        audience: "project_members",
        approvalId,
      }),
    );

    const fanned = await fanOutNotification(
      { db: testDb.db, jobs, notices: postgresChangeNotices, clock },
      { organizationId: orgId, itemId, change: "created", emailDelaySeconds: 120 },
    );
    expect(fanned.ok).toBe(true);

    const slackDeliveries = await testDb.db.notificationDelivery.findMany({
      where: { organizationId: orgId, channel: "slack", notification: { needsYouItemId: itemId } },
      include: { notification: { select: { memberId: true } } },
    });
    expect(slackDeliveries).toHaveLength(3);

    for (const d of slackDeliveries) {
      await deliver(jobContext(orgId, d.id));
    }

    const updatedDeliveries = await testDb.db.notificationDelivery.findMany({
      where: { id: { in: slackDeliveries.map((d) => d.id) } },
      include: { notification: { select: { memberId: true } } },
    });
    const byMember = new Map(updatedDeliveries.map((d) => [d.notification.memberId, d]));

    // Linked admin & confirmed-email member both received plain-text metadata-only DMs (`F-057/c4`, `c5`).
    expect(byMember.get(fixture.a.admin.id)?.state).toBe("sent");
    expect(byMember.get(fixture.a.admin.id)?.providerMessageId).toMatch(/^slack:D/);
    expect(byMember.get(fixture.a.member.id)?.state).toBe("sent");
    expect(byMember.get(fixture.a.member.id)?.providerMessageId).toMatch(/^slack:D/);
    // Unmatched member skipped `no-slack-account` without failing others (`F-057/c5`).
    expect(byMember.get(noSlackMember.id)?.state).toBe("skipped");
    expect(byMember.get(noSlackMember.id)?.error).toContain("no Slack account");

    const sentMsgs = fakeSlack.messages();
    expect(sentMsgs).toHaveLength(2);
    for (const msg of sentMsgs) {
      expect(msg.mrkdwn).toBe(false);
      expect(msg.unfurlLinks).toBe(false);
      expect(msg.unfurlMedia).toBe(false);
      expect(msg.text).toContain("Approval requested: run a command.");
      expect(msg.text).not.toContain(rawCommand);
      expect(msg.text).not.toContain("top-secret");
    }

    // Close the item -> `fanOutNotification("answered")` writes edit deliveries for every sent Slack DM (`F-057/c6`, `F-172/c4`).
    await testDb.db.$transaction((tx) =>
      resolveNeedsYouItemsInTx({ jobs }, tx, { id: itemId }, { state: "answered", at: new Date(clock.now()), byMemberId: fixture.a.admin.id }),
    );
    await fanOutNotification(
      { db: testDb.db, jobs, notices: postgresChangeNotices, clock },
      { organizationId: orgId, itemId, change: "answered", emailDelaySeconds: 120 },
    );
    const editDeliveries = await testDb.db.notificationDelivery.findMany({
      where: {
        organizationId: orgId,
        channel: "slack",
        state: "pending",
        idempotencyKey: { contains: ":answered:" },
      },
    });
    expect(editDeliveries).toHaveLength(2);
    for (const editRow of editDeliveries) {
      await deliver(jobContext(orgId, editRow.id));
    }
    expect(fakeSlack.edits()).toHaveLength(2);
    for (const edit of fakeSlack.edits()) {
      expect(edit.text).toContain("Answered by");
    }

    // Revoking the installation causes pending Slack deliveries to skip cleanly as `slack-off` (`F-057/c2`).
    await testDb.db.slackInstallation.update({
      where: { id: installationId },
      data: { state: "revoked", revokedAt: new Date(clock.now()), teamId: null },
    });
    const afterRevokeDelivery = await testDb.db.notificationDelivery.create({
      data: {
        organizationId: orgId,
        notificationId: slackDeliveries[0]?.notificationId ?? "",
        channel: "slack",
        adapter: "slack",
        idempotencyKey: `notify:${itemId}:created:${fixture.a.admin.id}:slack:after-revoke`,
        dueAt: new Date(clock.now()),
      },
    });
    await deliver(jobContext(orgId, afterRevokeDelivery.id));
    const skippedRow = await testDb.db.notificationDelivery.findUniqueOrThrow({ where: { id: afterRevokeDelivery.id } });
    expect(skippedRow.state).toBe("skipped");
    expect(skippedRow.error).toContain("Slack is off");
  });

  it("F-057/c7: isolates 429 Retry-After from panel/email channels and refreshes bot token once on token_expired", async () => {
    const orgId = fixture.a.organization.id;
    const deps = makeNotifyDeps();
    const deliver = notifyDeliverHandler(deps);

    // Issue rotating OAuth token pair.
    fakeSlack.rotate(true);
    const code = fakeSlack.issueCode();
    const res = await fetch(`${fakeSlack.apiUrl}/oauth.v2.access`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${fakeSlack.clientId}:${fakeSlack.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ code, redirect_uri: fakeSlack.redirectUrl }).toString(),
    });
    const oauth = z
      .looseObject({ access_token: z.string().min(1), refresh_token: z.string().min(1) })
      .parse(await res.json());

    const botRef = await putSecret(orgId, slackSecretPurposes.botToken, oauth.access_token);
    const refreshRef = await putSecret(orgId, slackSecretPurposes.refreshToken, oauth.refresh_token);
    const clientSecretRef = await putSecret(orgId, slackSecretPurposes.clientSecret, fakeSlack.clientSecret);

    const inst = await testDb.db.slackInstallation.create({
      data: {
        organizationId: orgId,
        state: "active",
        transport: "socket_mode",
        clientId: fakeSlack.clientId,
        clientSecretSecretRef: clientSecretRef,
        botTokenSecretRef: botRef,
        refreshTokenSecretRef: refreshRef,
        tokenExpiresAt: new Date(clock.now() + 3600_000),
        teamId: fakeSlack.team.id,
        teamName: fakeSlack.team.name,
        botUserId: fakeSlack.bot.userId,
        scopes: [...fakeSlack.scopes],
        installedByMemberId: fixture.a.admin.id,
      },
      select: { id: true },
    });

    const runner = await seedRunner(testDb.db, orgId, fixture.a.member.id);
    const leased = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.member.id,
    });
    const itemId = await testDb.db.$transaction((tx) =>
      createNeedsYouItemInTx({ jobs }, tx, {
        organizationId: orgId,
        projectId: fixture.a.openProject.id,
        taskId: leased.taskId,
        reason: "approval",
        audience: "driver",
      }),
    );

    await fanOutNotification(
      { db: testDb.db, jobs, notices: postgresChangeNotices, clock },
      { organizationId: orgId, itemId, change: "created", emailDelaySeconds: 0 },
    );

    const deliveries = await testDb.db.notificationDelivery.findMany({
      where: { organizationId: orgId, notification: { needsYouItemId: itemId } },
    });
    const panelDel = deliveries.find((d) => d.channel === "panel");
    const emailDel = deliveries.find((d) => d.channel === "email");
    const slackDel = deliveries.find((d) => d.channel === "slack");
    expect(panelDel).toBeDefined();
    expect(emailDel).toBeDefined();
    expect(slackDel).toBeDefined();
    if (panelDel === undefined || emailDel === undefined || slackDel === undefined) return;

    // 1. 429 on Slack leaves Slack pending with retry, while panel & email deliver independently (`F-057/c7`).
    fakeSlack.rateLimitNext(7);
    await expect(deliver(jobContext(orgId, slackDel.id, 0))).rejects.toThrow();
    const after429 = await testDb.db.notificationDelivery.findUniqueOrThrow({ where: { id: slackDel.id } });
    expect(after429.state).toBe("pending");
    expect(after429.attempts).toBe(1);

    await deliver(jobContext(orgId, panelDel.id));
    await deliver(jobContext(orgId, emailDel.id));
    expect((await testDb.db.notificationDelivery.findUniqueOrThrow({ where: { id: panelDel.id } })).state).toBe("sent");
    expect((await testDb.db.notificationDelivery.findUniqueOrThrow({ where: { id: emailDel.id } })).state).toBe("sent");

    // 2. Expire the bot token -> Slack refreshes once automatically and delivers on retry (`F-057/c7`).
    fakeSlack.expireToken();
    await deliver(jobContext(orgId, slackDel.id, 1));
    const afterRefresh = await testDb.db.notificationDelivery.findUniqueOrThrow({ where: { id: slackDel.id } });
    expect(afterRefresh.state).toBe("sent");
    expect(afterRefresh.providerMessageId).toMatch(/^slack:D/);

    const instAfter = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: inst.id } });
    expect(instAfter.botTokenSecretRef).not.toBe(botRef);

    // Never log tokens or emails.
    const serialized = JSON.stringify(logRecords);
    expect(serialized).not.toContain(oauth.access_token);
    expect(serialized).not.toContain(oauth.refresh_token);
    expect(serialized).not.toContain(memberEmail);
  });
});
