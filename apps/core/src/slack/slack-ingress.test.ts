import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { signSlackRequest, startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  parseServerSettings,
  postgresAuditLog,
  postgresChangeNotices,
  slackSecretPurposes,
} from "@ostra/domain";
import type { Clock, JobPayload } from "@ostra/domain";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import { organizationIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { createCoreServer } from "../server.ts";
import { FakeSecretStore } from "../testing/fake-adapters.ts";
import { seedLeasedTask, seedRunner } from "../testing/seed.ts";
import { createSlackWebhookHandler } from "../webhooks/slack.ts";
import { catchUpSlackInstallation } from "./catch-up.ts";
import { ingestSlackEnvelope } from "./ingest.ts";
import { createSlackSocketSupervisor } from "./socket-supervisor.ts";
import { runSlackTokenCheck } from "./token-refresh.ts";

// Ticket 05 (F-057/c7, F-167/c1, c3, c4, c5, c6; F-171/c3, c4):
// Proves Socket Mode supervisor, HTTP signed Events/Interactivity endpoints, durable `SlackInboundEvent`
// inbox before ack, non-task channel message fast-drop, reconnect `conversations.replies` catch-up,
// and rotating bot/app token refresh against `fake-slack` and real Postgres.

let testDb: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let fakeSlack: FakeSlack;
const secretStore = new FakeSecretStore();
const logRecords: LogRecord[] = [];
const logger = createLogger((record) => {
  logRecords.push(record);
});

const nowMs = Date.now();
const clock: Clock = { now: () => nowMs };

const waitUntil = async (predicate: () => Promise<boolean> | boolean, timeoutMs = 4_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`waitUntil timed out after ${String(timeoutMs)}ms`);
};

const putSecretOrThrow = async (organizationId: OrganizationId, purpose: string, value: string): Promise<string> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) {
    throw new Error(`secretStore.put failed: ${stored.error.code}`);
  }
  return stored.value;
};

const createActiveInstallation = async (
  organizationId: OrganizationId,
  options: {
    readonly transport?: "socket_mode" | "http";
    readonly teamId: string;
    readonly teamName?: string;
    readonly botToken?: string;
    readonly appToken?: string;
    readonly signingSecret?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly refreshToken?: string;
    readonly tokenExpiresAt?: Date;
    readonly appTokenRefresh?: string;
    readonly appTokenExpiresAt?: Date;
  },
): Promise<SlackInstallationId> => {
  const botRef = await putSecretOrThrow(organizationId, slackSecretPurposes.botToken, options.botToken ?? fakeSlack.token);
  const appRef =
    options.transport === "http"
      ? null
      : await putSecretOrThrow(organizationId, slackSecretPurposes.appToken, options.appToken ?? fakeSlack.appToken);
  const signingRef =
    options.signingSecret === undefined
      ? null
      : await putSecretOrThrow(organizationId, slackSecretPurposes.signingSecret, options.signingSecret);
  const clientSecretRef =
    options.clientSecret === undefined
      ? null
      : await putSecretOrThrow(organizationId, slackSecretPurposes.clientSecret, options.clientSecret);
  const refreshRef =
    options.refreshToken === undefined
      ? null
      : await putSecretOrThrow(organizationId, slackSecretPurposes.refreshToken, options.refreshToken);
  const appRefreshRef =
    options.appTokenRefresh === undefined
      ? null
      : await putSecretOrThrow(organizationId, slackSecretPurposes.appTokenRefresh, options.appTokenRefresh);

  const row = await testDb.db.slackInstallation.create({
    data: {
      organizationId,
      state: "active",
      transport: options.transport ?? "socket_mode",
      teamId: options.teamId,
      teamName: options.teamName ?? fakeSlack.team.name,
      botUserId: fakeSlack.bot.userId,
      appId: fakeSlack.appId,
      clientId: options.clientId ?? null,
      clientSecretSecretRef: clientSecretRef,
      botTokenSecretRef: botRef,
      refreshTokenSecretRef: refreshRef,
      tokenExpiresAt: options.tokenExpiresAt ?? null,
      appTokenSecretRef: appRef,
      appTokenRefreshSecretRef: appRefreshRef,
      appTokenExpiresAt: options.appTokenExpiresAt ?? null,
      signingSecretSecretRef: signingRef,
      scopes: [...fakeSlack.scopes],
      installedByMemberId: fixture.a.admin.id,
    },
    select: { id: true },
  });
  return slackInstallationIdSchema.parse(row.id);
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  jobs = createJobs({ databaseUrl: testDb.url, role: "worker", pollingIntervalSeconds: 0.2 });
  await jobs.start();
  fakeSlack = await startFakeSlack({
    clock,
    users: [
      { id: "U_DEMO_1", email: "demo@example.com", name: "demo", displayName: "Demo" },
      { id: "U_SAM_1", email: "sam@example.com", name: "sam", displayName: "Sam" },
    ],
    channels: [
      { id: "C_BACKEND", name: "backend", isPrivate: false },
      { id: "G_PRIVATE", name: "secret-eng", isPrivate: true },
    ],
  });
});

afterAll(async () => {
  await fakeSlack.close();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await testDb.dispose();
});

describe("Slack settings, Socket Mode supervisor, HTTP mode, inbox and catch-up (ticket 05)", () => {
  it("F-167/c1: parses Slack settings with defaults and opens zero sockets when no Slack installation exists", async () => {
    const parsed = parseServerSettings({});
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect({
        apiUrl: parsed.settings.slackApiUrl,
        tokenRefreshMinutes: parsed.settings.slackTokenRefreshMinutes,
        socketMaxPerReplica: parsed.settings.slackSocketMaxPerReplica,
      }).toEqual({
        apiUrl: "https://slack.com/api",
        tokenRefreshMinutes: 10,
        socketMaxPerReplica: 2,
      });
    }

    const supervisor = createSlackSocketSupervisor({
      db: testDb.db,
      jobs,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      apiUrl: fakeSlack.apiUrl,
      socketMaxPerReplica: 2,
      reconcileIntervalMs: 60_000,
    });
    await supervisor.start();
    try {
      expect(supervisor.activeSocketCount()).toBe(0);
      expect(fakeSlack.socketConnections()).toHaveLength(0);
    } finally {
      await supervisor.stop();
    }
  });

  it("F-167/c3: opens <=2 sockets per replica, performs zero-drop reconnect handover on refresh_requested, and closes sockets on revoke", async () => {
    const organizationId = fixture.a.organization.id;
    const installationId = await createActiveInstallation(organizationId, {
      transport: "socket_mode",
      teamId: "T_SOCK_1",
    });

    const supervisor = createSlackSocketSupervisor({
      db: testDb.db,
      jobs,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      apiUrl: fakeSlack.apiUrl,
      socketMaxPerReplica: 2,
      reconcileIntervalMs: 60_000,
      baseReconnectDelayMs: 50,
    });

    await supervisor.start();
    try {
      await fakeSlack.waitForSocketConnections(2, 4_000);
      expect(supervisor.activeSocketCount()).toBe(2);

      // `socketConnectedAt` is updated once `hello` completes.
      await waitUntil(async () => {
        const row = await testDb.db.slackInstallation.findUnique({ where: { id: installationId }, select: { socketConnectedAt: true } });
        return row?.socketConnectedAt !== null;
      });

      const beforeIds = new Set(fakeSlack.socketConnections().map((conn) => conn.id));
      expect(beforeIds.size).toBe(2);

      // Trigger Slack's `disconnect(refresh_requested)` on one connection: zero-drop handover opens a new slot before closing the old one.
      const firstId = [...beforeIds][0];
      if (firstId === undefined) {
        throw new Error("expected at least one socket connection");
      }
      fakeSlack.pushDisconnect("refresh_requested", { connectionId: firstId });

      await waitUntil(() => {
        const current = fakeSlack.socketConnections();
        return current.length === 2 && current.some((conn) => !beforeIds.has(conn.id));
      });

      // Revoking the installation closes every socket immediately on reconcile.
      await testDb.db.slackInstallation.update({
        where: { id: installationId },
        data: { state: "revoked", revokedAt: new Date(clock.now()), teamId: null },
      });
      await supervisor.reconcile();

      await waitUntil(() => fakeSlack.socketConnections().length === 0);
      expect(supervisor.activeSocketCount()).toBe(0);
    } finally {
      await supervisor.stop();
    }
  });

  it("F-167/c5: saves SlackInboundEvent and enqueues slack.inbound BEFORE acking envelope_id, and deduplicates redeliveries", async () => {
    const organizationId = fixture.a.organization.id;
    const installationId = await createActiveInstallation(organizationId, {
      transport: "socket_mode",
      teamId: "T_SOCK_DEDUPE",
    });

    const receivedPayloads: JobPayload<"slack.inbound">[] = [];
    const supervisor = createSlackSocketSupervisor({
      db: testDb.db,
      jobs,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      apiUrl: fakeSlack.apiUrl,
      socketMaxPerReplica: 1,
      reconcileIntervalMs: 60_000,
      onAccepted: (payload) => {
        receivedPayloads.push(payload);
      },
    });

    await supervisor.start();
    try {
      await fakeSlack.waitForSocketConnections(1, 4_000);

      const secretPromptText = "SUPER_SECRET_SLACK_BODY_DO_NOT_LOG_12345";
      const eventPayload = {
        type: "event_callback",
        event_id: "Ev_DEDUPE_1",
        event: {
          type: "app_mention",
          user: "U_DEMO_1",
          channel: "C_BACKEND",
          ts: "1733900001.000100",
          text: `<@${fakeSlack.bot.userId}> ${secretPromptText}`,
        },
      };

      const pushed1 = fakeSlack.pushEvent(eventPayload);
      await fakeSlack.waitForSocketAck(pushed1.envelopeId, 4_000);

      // Immediately after ack: row MUST already exist in Postgres (ADR 0011).
      const rowsAfterFirst = await testDb.db.slackInboundEvent.findMany({
        where: { installationId, deliveryKey: "event:C_BACKEND:1733900001.000100" },
      });
      expect(rowsAfterFirst).toHaveLength(1);
      expect(rowsAfterFirst[0]?.eventType).toBe("app_mention");
      expect(receivedPayloads).toHaveLength(1);

      // Duplicate delivery (same event / same channel+ts) acks cleanly as a no-op with zero second row/job.
      const pushed2 = fakeSlack.pushEvent(eventPayload);
      await fakeSlack.waitForSocketAck(pushed2.envelopeId, 4_000);

      const rowsAfterSecond = await testDb.db.slackInboundEvent.findMany({
        where: { installationId, deliveryKey: "event:C_BACKEND:1733900001.000100" },
      });
      expect(rowsAfterSecond).toHaveLength(1);
      expect(receivedPayloads).toHaveLength(1);

      // Never log tokens, WebSocket URLs or Slack message text.
      const serializedLogs = JSON.stringify(logRecords);
      expect(serializedLogs).not.toContain(secretPromptText);
      expect(serializedLogs).not.toContain(fakeSlack.token);
      expect(serializedLogs).not.toContain(fakeSlack.appToken);
      expect(serializedLogs).not.toContain("ticket=");
    } finally {
      await supervisor.stop();
      await testDb.db.slackInstallation.update({
        where: { id: installationId },
        data: { state: "revoked", revokedAt: new Date(clock.now()), teamId: null },
      });
    }
  });

  it("F-171/c3 & F-171/c4: fast-drops non-task channel history messages with zero DB writes, and accepts replies inside known SlackTaskThreads", async () => {
    const organizationId = fixture.a.organization.id;
    const installationId = await createActiveInstallation(organizationId, {
      transport: "http",
      teamId: "T_FAST_DROP",
    });

    const runner = await seedRunner(testDb.db, organizationId, fixture.a.admin.id);
    const task = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });
    const threadTs = "1733900100.000100";
    await testDb.db.slackTaskThread.create({
      data: {
        organizationId,
        projectId: fixture.a.openProject.id,
        taskId: task.taskId,
        installationId,
        slackChannelId: "C_BACKEND",
        threadTs,
        originKind: "channel",
      },
    });

    const countBefore = await testDb.db.slackInboundEvent.count({ where: { installationId } });
    expect(countBefore).toBe(0);

    // 1. Top-level channel chatter (`message.channels` without thread_ts): dropped before any DB write.
    const topLevelDrop = await ingestSlackEnvelope(
      { db: testDb.db, jobs, logger },
      {
        organizationId,
        installationId,
        kind: "events_api",
        payload: {
          type: "event_callback",
          event_id: "Ev_CHATTER_1",
          event: {
            type: "message",
            channel: "C_BACKEND",
            channel_type: "channel",
            user: "U_DEMO_1",
            ts: "1733900101.000100",
            text: "UNRELATED_CHANNEL_CHATTER_NEVER_STORED",
          },
        },
      },
    );
    expect(topLevelDrop).toMatchObject({ outcome: "dropped", ack: true });

    // 2. Reply in a different (non-task) thread in a private channel (`message.groups`): dropped before any DB write.
    const otherThreadDrop = await ingestSlackEnvelope(
      { db: testDb.db, jobs, logger },
      {
        organizationId,
        installationId,
        kind: "events_api",
        payload: {
          type: "event_callback",
          event_id: "Ev_CHATTER_2",
          event: {
            type: "message",
            channel: "G_PRIVATE",
            channel_type: "group",
            user: "U_DEMO_1",
            ts: "1733900102.000200",
            thread_ts: "1733900102.000100",
            text: "UNRELATED_PRIVATE_THREAD_NEVER_STORED",
          },
        },
      },
    );
    expect(otherThreadDrop).toMatchObject({ outcome: "dropped", ack: true });
    expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(0);

    // 3. Unmentioned reply inside the known `SlackTaskThread`: accepted (F-171/c3).
    const acceptedReply = await ingestSlackEnvelope(
      { db: testDb.db, jobs, logger },
      {
        organizationId,
        installationId,
        kind: "events_api",
        payload: {
          type: "event_callback",
          event_id: "Ev_THREAD_REPLY_1",
          event: {
            type: "message",
            channel: "C_BACKEND",
            channel_type: "channel",
            user: "U_DEMO_1",
            ts: "1733900105.000100",
            thread_ts: threadTs,
            text: "Also update the unit tests",
          },
        },
      },
    );
    expect(acceptedReply.outcome).toBe("accepted");
    expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(1);

    // 4. DM (`message.im`) without `@ostra`: accepted (F-171/c3).
    const acceptedDm = await ingestSlackEnvelope(
      { db: testDb.db, jobs, logger },
      {
        organizationId,
        installationId,
        kind: "events_api",
        payload: {
          type: "event_callback",
          event_id: "Ev_DM_1",
          event: {
            type: "message",
            channel: "D_DIRECT_1",
            channel_type: "im",
            user: "U_DEMO_1",
            ts: "1733900106.000100",
            text: "Fix the flaky login test",
          },
        },
      },
    );
    expect(acceptedDm.outcome).toBe("accepted");
    expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(2);

    const serializedLogs = JSON.stringify(logRecords);
    expect(serializedLogs).not.toContain("UNRELATED_CHANNEL_CHATTER_NEVER_STORED");
    expect(serializedLogs).not.toContain("UNRELATED_PRIVATE_THREAD_NEVER_STORED");
    expect(serializedLogs).not.toContain("Also update the unit tests");
  });

  it("F-167/c4: HTTP mode verifies HMAC-SHA256 & 5-minute replay window, answers url_verification, and ingests signed events & interactivity", async () => {
    const organizationId = fixture.a.organization.id;
    const signingSecret = "slack-http-signing-secret-test-value";
    const installationId = await createActiveInstallation(organizationId, {
      transport: "http",
      teamId: "T_HTTP_MODE",
      signingSecret,
    });

    const webhooks = createSlackWebhookHandler({
      db: testDb.db,
      jobs,
      secretStore,
      clock,
      logger,
    });
    const server = createCoreServer({
      routes: [webhooks.handle],
      upgrade: (_req, socket) => {
        socket.destroy();
      },
      logger,
    });
    const port = await server.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const nowSec = Math.floor(clock.now() / 1000);

    try {
      // 1. url_verification with valid signature -> 200 { challenge }
      const challengeBody = JSON.stringify({ type: "url_verification", challenge: "challenge-xyz-99" });
      const challengeRes = await fetch(`${baseUrl}/webhooks/slack/${installationId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signSlackRequest(challengeBody, signingSecret, nowSec) },
        body: challengeBody,
      });
      expect(challengeRes.status).toBe(200);
      expect(await challengeRes.json()).toEqual({ challenge: "challenge-xyz-99" });

      // 2. Bad signature -> 401 and zero DB writes.
      const eventBody = JSON.stringify({
        type: "event_callback",
        event_id: "Ev_HTTP_1",
        event: {
          type: "app_mention",
          user: "U_DEMO_1",
          channel: "C_BACKEND",
          ts: "1733900201.000100",
          text: "<@U0FAKEBOT> fix bug",
        },
      });
      const badSigRes = await fetch(`${baseUrl}/webhooks/slack/${installationId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signSlackRequest(eventBody, "wrong-secret", nowSec) },
        body: eventBody,
      });
      expect(badSigRes.status).toBe(401);

      // 3. Stale timestamp (>5 minutes old) -> 401 and zero DB writes.
      const staleRes = await fetch(`${baseUrl}/webhooks/slack/${installationId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signSlackRequest(eventBody, signingSecret, nowSec - 301) },
        body: eventBody,
      });
      expect(staleRes.status).toBe(401);
      expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(0);

      // 4. Valid signed event -> 200 and saved in SlackInboundEvent.
      const goodRes = await fetch(`${baseUrl}/webhooks/slack/${installationId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json", ...signSlackRequest(eventBody, signingSecret, nowSec) },
        body: eventBody,
      });
      expect(goodRes.status).toBe(200);
      expect(await testDb.db.slackInboundEvent.count({ where: { installationId } })).toBe(1);

      // 5. Signed form-encoded interactivity payload -> 200 and saved with interactive deliveryKey.
      const interactivePayload = JSON.stringify({
        type: "block_actions",
        trigger_id: "trig-http-1",
        user: { id: "U_DEMO_1", team_id: "T_HTTP_MODE" },
        channel: { id: "C_BACKEND" },
        message: { ts: "1733900201.000200", thread_ts: "1733900201.000100" },
        actions: [{ action_id: "ostra:needs_you:respond:0", action_ts: "1733900202.000100", value: "{\"item\":\"ny-1\",\"act\":\"approve\"}" }],
      });
      const formBody = new URLSearchParams({ payload: interactivePayload }).toString();
      const interactiveRes = await fetch(`${baseUrl}/webhooks/slack/${installationId}/interactivity`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...signSlackRequest(formBody, signingSecret, nowSec) },
        body: formBody,
      });
      expect(interactiveRes.status).toBe(200);
      const savedInteractive = await testDb.db.slackInboundEvent.findUnique({
        where: { installationId_deliveryKey: { installationId, deliveryKey: "interactive:trig-http-1" } },
      });
      expect(savedInteractive?.eventType).toBe("block_actions");

      // Never log the signing secret.
      expect(JSON.stringify(logRecords)).not.toContain(signingSecret);
    } finally {
      await server.close();
    }
  });

  it("F-167/c6: reconnect catch-up fetches missed replies via conversations.replies without duplicating live-ingested or bot messages", async () => {
    const organizationId = fixture.a.organization.id;
    const installationId = await createActiveInstallation(organizationId, {
      transport: "socket_mode",
      teamId: "T_CATCH_UP",
    });

    const runner = await seedRunner(testDb.db, organizationId, fixture.a.admin.id);
    const task = await seedLeasedTask(testDb.db, runner, fixture.a.openProject.id, {
      state: "running",
      creatorMemberId: fixture.a.admin.id,
    });

    // Seed thread parent, one live-ingested reply, one bot status message, and one missed reply during drop.
    const parent = fakeSlack.seedThreadMessage({
      channel: "C_BACKEND",
      user: "U_DEMO_1",
      text: "<@U0FAKEBOT> fix flaky test",
      ts: "1733900300.000001",
    });
    fakeSlack.seedThreadMessage({
      channel: "C_BACKEND",
      user: fakeSlack.bot.userId,
      botId: fakeSlack.bot.id,
      threadTs: parent.ts,
      text: "Working on it",
      ts: "1733900301.000001",
    });
    const alreadySeen = fakeSlack.seedThreadMessage({
      channel: "C_BACKEND",
      user: "U_DEMO_1",
      threadTs: parent.ts,
      text: "First steer before drop",
      ts: "1733900302.000001",
    });
    const missed = fakeSlack.seedThreadMessage({
      channel: "C_BACKEND",
      user: "U_DEMO_1",
      threadTs: parent.ts,
      text: "Second steer missed during disconnect",
      ts: "1733900305.000001",
    });

    await testDb.db.slackTaskThread.create({
      data: {
        organizationId,
        projectId: fixture.a.openProject.id,
        taskId: task.taskId,
        installationId,
        slackChannelId: "C_BACKEND",
        threadTs: parent.ts,
        originKind: "channel",
        lastCaughtUpTs: parent.ts,
      },
    });

    // Mark the first reply as already ingested live.
    await testDb.db.slackInboundEvent.create({
      data: {
        organizationId,
        installationId,
        deliveryKey: `event:C_BACKEND:${alreadySeen.ts}`,
        eventType: "message.channels",
      },
    });

    // Run reconnect catch-up: enqueues only the missed reply, skips bot & already-ingested reply.
    const firstPass = await catchUpSlackInstallation(
      {
        db: testDb.db,
        jobs,
        secretStore,
        audit: postgresAuditLog,
        notices: postgresChangeNotices,
        clock,
        logger,
        apiUrl: fakeSlack.apiUrl,
      },
      { organizationId, installationId },
    );
    expect(firstPass).toEqual({ threadsChecked: 1, enqueued: 1, duplicates: 1 });

    const missedRow = await testDb.db.slackInboundEvent.findUnique({
      where: { installationId_deliveryKey: { installationId, deliveryKey: `event:C_BACKEND:${missed.ts}` } },
    });
    expect(missedRow).not.toBeNull();

    // Running catch-up a second time enqueues zero duplicates.
    const secondPass = await catchUpSlackInstallation(
      {
        db: testDb.db,
        jobs,
        secretStore,
        audit: postgresAuditLog,
        notices: postgresChangeNotices,
        clock,
        logger,
        apiUrl: fakeSlack.apiUrl,
      },
      { organizationId, installationId },
    );
    expect(secondPass.enqueued).toBe(0);

    await testDb.db.slackInstallation.update({
      where: { id: installationId },
      data: { state: "revoked", revokedAt: new Date(clock.now()), teamId: null },
    });
  });

  it("F-057/c7: slack.token-check refreshes rotating bot and app-level tokens within OSTRA_SLACK_TOKEN_REFRESH_MINUTES", async () => {
    const organizationId = organizationIdSchema.parse(fixture.a.organization.id);
    // Issue a rotating OAuth bot token + refresh token from fake-slack.
    fakeSlack.rotate(true);
    const code = fakeSlack.issueCode();
    const exchangeRes = await fetch(`${fakeSlack.apiUrl}/oauth.v2.access`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${fakeSlack.clientId}:${fakeSlack.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ code, redirect_uri: fakeSlack.redirectUrl }).toString(),
    });
    const oauthData = z
      .looseObject({ access_token: z.string().min(1), refresh_token: z.string().min(1) })
      .parse(await exchangeRes.json());
    const appRefresh = fakeSlack.issueAppRefreshToken();

    const installationId = await createActiveInstallation(organizationId, {
      transport: "socket_mode",
      teamId: "T_ROTATE_1",
      botToken: oauthData.access_token,
      refreshToken: oauthData.refresh_token,
      clientId: fakeSlack.clientId,
      clientSecret: fakeSlack.clientSecret,
      // Expires in 5 minutes -> inside default 10-minute refresh window.
      tokenExpiresAt: new Date(clock.now() + 5 * 60_000),
      appToken: fakeSlack.appToken,
      appTokenRefresh: appRefresh,
      appTokenExpiresAt: new Date(clock.now() + 5 * 60_000),
    });

    const beforeRow = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    const summary = await runSlackTokenCheck({
      db: testDb.db,
      secretStore,
      audit: postgresAuditLog,
      notices: postgresChangeNotices,
      clock,
      logger,
      apiUrl: fakeSlack.apiUrl,
      tokenRefreshMinutes: 10,
    });
    expect(summary).toEqual({ checked: 1, refreshed: 1, failed: 0 });

    const afterRow = await testDb.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    expect(afterRow.botTokenSecretRef).not.toBe(beforeRow.botTokenSecretRef);
    expect(afterRow.refreshTokenSecretRef).not.toBe(beforeRow.refreshTokenSecretRef);
    expect(afterRow.appTokenSecretRef).not.toBe(beforeRow.appTokenSecretRef);
    expect(afterRow.appTokenRefreshSecretRef).not.toBe(beforeRow.appTokenRefreshSecretRef);
    expect(afterRow.state).toBe("active");

    // Never log any token or refresh token.
    const serializedLogs = JSON.stringify(logRecords);
    expect(serializedLogs).not.toContain(oauthData.access_token);
    expect(serializedLogs).not.toContain(oauthData.refresh_token);
    expect(serializedLogs).not.toContain(appRefresh);
  });
});
