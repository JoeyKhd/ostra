import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { repoRoot } from "@ostra/db/dev";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  memberIdSchema,
  needsYouItemIdSchema,
  organizationIdSchema,
  projectIdSchema,
  questionIdSchema,
  slackLinkIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { MemberId, OrganizationId, ProjectId, SlackInstallationId } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberScope, ProjectAccessInfo } from "./access.ts";
import { auditActions, isAuditAction } from "./audit/actions.ts";
import {
  slackHistoryRepliesEnabled,
  slackStateOf,
  transitionSlackInstallation,
} from "./lifecycles/m15-slack.ts";
import {
  channelsFor,
  choiceLocked,
  defaultChoice,
  deliveryKey,
  editableChannels,
  notificationChannels,
  notificationKinds,
} from "./notifications/choices.ts";
import { renderSlackDm } from "./notifications/slack.ts";
import type { JobQueue } from "./ports.ts";
import { postgresAuditLog, postgresChangeNotices } from "./postgres-ports.ts";
import {
  decodeSlackMarkup,
  decideSlackMessage,
  encodeSlackActionPayload,
  parseSlackAnswerModalMetadata,
  parseSlackCommand,
  parseSlackNeedsYouActionPayload,
  parseSlackProjectPickPayload,
  SLACK_BLOCK_VALUE_MAX_CHARS,
} from "./slack/commands.ts";
import type { SlackAccessibleProject } from "./slack/commands.ts";
import { FakeSecretStore } from "./testing/fake-adapters.ts";
import { createFakeSlackConnectKit } from "./testing/slack-connect.ts";
import { saveNotificationPreferences } from "./use-cases/notification-settings.ts";
import { fanOutNotification, skipWords } from "./use-cases/notifications.ts";
import {
  bindSlackChannel,
  listProjectSlackChannels,
  unbindSlackChannel,
} from "./use-cases/slack-channels.ts";
import {
  completeSlackOAuthInstall,
  connectSlackSocketMode,
  disableSlackAgentSessions,
  disconnectSlackInstallation,
  recheckSlackInstallation,
  refreshSlackTokens,
  SLACK_OAUTH_STATE_TTL_MS,
  startSlackOAuthInstall,
} from "./use-cases/slack-installation.ts";
import type { SlackInstallationDeps } from "./use-cases/slack-installation.ts";
import {
  confirmSlackLink,
  createSlackLinkState,
  matchSlackIdentityForDm,
  resolveSlackActor,
  SLACK_LINK_STATE_TTL_MS,
  unlinkSlackAccount,
} from "./use-cases/slack-links.ts";

// Milestone 15, ticket 04 (F-057, F-167..F-172, ADR 0078): domain tests on real Postgres +
// FakeSecretStore + FakeSlackConnectKit + pure rules for Slack installations, verified links,
// confirmed-email DM fallback, project channels, markup decoding, commands, routing decisions,
// opaque action payload codecs, F-057 choices, DM rendering and editable-channel fan-out.

let test: TestDatabase;
let fixture: IsolationFixture;
let orgA: OrganizationId;
let orgB: OrganizationId;
let openProjectA: ProjectId;
let restrictedProjectA: ProjectId;
let openProjectB: ProjectId;
let adminA: MemberScope;
let memberA: MemberScope;
let insiderA: MemberScope;
let adminB: MemberScope;

let nowMs = Date.parse("2026-12-11T12:00:00Z");
const clock = { now: () => nowMs };

let store = new FakeSecretStore();
let fake = createFakeSlackConnectKit();
const enqueued: { readonly job: string; readonly payload: unknown }[] = [];
const jobs: JobQueue = {
  enqueueInTx: (_tx, job, payload) => {
    enqueued.push({ job, payload });
    return Promise.resolve();
  },
};

const installDeps = (): SlackInstallationDeps => ({
  db: test.db,
  slack: fake.kit,
  adapters: { secretStore: store },
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
});

const linkDeps = () => ({
  db: test.db,
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
});

const channelDeps = () => ({
  db: test.db,
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
});

const notifyDeps = () => ({
  db: test.db,
  jobs,
  notices: postgresChangeNotices,
  clock,
});

const seedValidSocketInstall = async (
  scope: MemberScope,
  input: {
    readonly teamId: string;
    readonly teamName: string;
    readonly botToken: string;
    readonly appToken: string;
    readonly botUserId?: string;
    readonly scopes?: readonly string[];
    readonly refreshToken?: string;
    readonly tokenExpiresAt?: number;
    readonly appTokenRefresh?: string;
    readonly appTokenExpiresAt?: number;
    readonly clientId?: string;
    readonly clientSecret?: string;
  },
): Promise<SlackInstallationId> => {
  fake.botToken(input.botToken, {
    kind: "ok",
    teamId: input.teamId,
    teamName: input.teamName,
    botUserId: input.botUserId ?? `U_BOT_${input.teamId}`,
    ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
  });
  fake.appToken(input.appToken, { kind: "ok" });
  const connected = await connectSlackSocketMode(installDeps(), scope, {
    botToken: input.botToken,
    appToken: input.appToken,
    ...(input.refreshToken === undefined ? {} : { refreshToken: input.refreshToken }),
    ...(input.tokenExpiresAt === undefined ? {} : { tokenExpiresAt: input.tokenExpiresAt }),
    ...(input.appTokenRefresh === undefined ? {} : { appTokenRefresh: input.appTokenRefresh }),
    ...(input.appTokenExpiresAt === undefined ? {} : { appTokenExpiresAt: input.appTokenExpiresAt }),
    ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
    ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
  });
  expect(connected.ok).toBe(true);
  if (!connected.ok) {
    throw new Error(`failed to seed install: ${connected.error}`);
  }
  return connected.installationId;
};

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
  orgA = organizationIdSchema.parse(fixture.a.organization.id);
  orgB = organizationIdSchema.parse(fixture.b.organization.id);
  openProjectA = projectIdSchema.parse(fixture.a.openProject.id);
  restrictedProjectA = projectIdSchema.parse(fixture.a.restrictedProject.id);
  openProjectB = projectIdSchema.parse(fixture.b.project.id);
  adminA = {
    organizationId: orgA,
    memberId: memberIdSchema.parse(fixture.a.admin.id),
    role: "admin",
    projectRoles: new Map(),
  };
  memberA = {
    organizationId: orgA,
    memberId: memberIdSchema.parse(fixture.a.member.id),
    role: "member",
    projectRoles: new Map(),
  };
  insiderA = {
    organizationId: orgA,
    memberId: memberIdSchema.parse(fixture.a.insider.id),
    role: "member",
    projectRoles: new Map([[restrictedProjectA, "member"]]),
  };
  adminB = {
    organizationId: orgB,
    memberId: memberIdSchema.parse(fixture.b.admin.id),
    role: "admin",
    projectRoles: new Map(),
  };
}, 120_000);

afterAll(async () => {
  await test.dispose();
});

beforeEach(async () => {
  nowMs = Date.parse("2026-12-11T12:00:00Z");
  store = new FakeSecretStore();
  fake = createFakeSlackConnectKit();
  enqueued.length = 0;
  await test.db.slackThreadCard.deleteMany({});
  await test.db.slackTaskThread.deleteMany({});
  await test.db.slackProjectChannel.deleteMany({});
  await test.db.slackLinkState.deleteMany({});
  await test.db.slackLink.deleteMany({});
  await test.db.slackIdentity.deleteMany({});
  await test.db.slackInboundEvent.deleteMany({});
  await test.db.slackInstallation.deleteMany({});
  await test.db.notificationDelivery.deleteMany({});
  await test.db.notification.deleteMany({});
  await test.db.notificationPreference.deleteMany({});
  await test.db.needsYouItem.deleteMany({});
  await test.db.task.deleteMany({});
});

// ---------- F-057 & F-167/c2: installations, secrets, refresh, disconnect, lifecycle ----------

describe("Slack installations, multi-workspace, secrets and token rotation (F-057, F-167/c2)", () => {
  it("F-057/c1: connects via Socket Mode and OAuth v2, reads back workspace/bot/scopes before saving, and validates lifecycle states", async () => {
    // Non-admin is refused before any API call.
    const denied = await connectSlackSocketMode(installDeps(), memberA, {
      botToken: "xoxb-secret-member-try",
      appToken: "xapp-secret-member-try",
    });
    expect(denied).toMatchObject({ ok: false, error: "forbidden" });
    expect(fake.calls).toHaveLength(0);

    // Refused bot token stores nothing in secret store or DB.
    fake.botToken("xoxb-bad-token", { kind: "refused", code: "invalid_auth" });
    const badBot = await connectSlackSocketMode(installDeps(), adminA, {
      botToken: "xoxb-bad-token",
      appToken: "xapp-unused-token",
    });
    expect(badBot).toMatchObject({ ok: false, error: "bot-token-refused", code: "invalid_auth" });
    expect(store.entries.size).toBe(0);

    // Refused app token stores nothing either.
    fake.botToken("xoxb-good-socket", {
      kind: "ok",
      teamId: "T_ACME",
      teamName: "Acme Corp",
      botUserId: "U_BOT_ACME",
      scopes: ["chat:write", "app_mentions:read", "assistant:write"],
    });
    fake.appToken("xapp-bad-socket", { kind: "refused", code: "missing_scope" });
    const badApp = await connectSlackSocketMode(installDeps(), adminA, {
      botToken: "xoxb-good-socket",
      appToken: "xapp-bad-socket",
    });
    expect(badApp).toMatchObject({ ok: false, error: "app-token-refused", code: "missing_scope" });
    expect(store.entries.size).toBe(0);

    // Valid Socket Mode install succeeds and reads back workspace, bot and scopes.
    fake.appToken("xapp-good-socket", { kind: "ok" });
    const socketOk = await connectSlackSocketMode(installDeps(), adminA, {
      botToken: "xoxb-good-socket",
      appToken: "xapp-good-socket",
    });
    expect(socketOk).toMatchObject({
      ok: true,
      teamId: "T_ACME",
      teamName: "Acme Corp",
      botUserId: "U_BOT_ACME",
      transport: "socket_mode",
      scopes: ["chat:write", "app_mentions:read", "assistant:write"],
    });

    // HTTP OAuth v2 install: requires signing secret, stores only SHA-256 state hash, enforces 10-min TTL.
    const missingSign = await startSlackOAuthInstall(installDeps(), adminA, {
      clientId: "111.222",
      clientSecret: "oauth-client-secret-value",
      redirectUri: "https://ostra.example.com/api/slack/oauth/callback",
      transport: "http",
    });
    expect(missingSign).toMatchObject({ ok: false, error: "invalid-input" });

    const started = await startSlackOAuthInstall(installDeps(), adminA, {
      clientId: "111.222",
      clientSecret: "oauth-client-secret-value",
      signingSecret: "slack-signing-secret-value",
      redirectUri: "https://ostra.example.com/api/slack/oauth/callback",
      transport: "http",
    });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error("expected OAuth start");
    const pendingRow = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: started.installationId } });
    expect(pendingRow.state).toBe("pending");
    expect(pendingRow.oauthStateHash).not.toBe(started.state);
    expect(slackStateOf(pendingRow)).toEqual({ state: "pending", transport: "http" });

    // Wrong state is refused.
    const wrongState = await completeSlackOAuthInstall(installDeps(), adminA, {
      installationId: started.installationId,
      code: "code-1",
      state: "wrong-state-nonce",
      redirectUri: "https://ostra.example.com/api/slack/oauth/callback",
    });
    expect(wrongState).toMatchObject({ ok: false, error: "invalid-state" });

    // Expired state (>10 min) is refused.
    nowMs += SLACK_OAUTH_STATE_TTL_MS + 1;
    const expired = await completeSlackOAuthInstall(installDeps(), adminA, {
      installationId: started.installationId,
      code: "code-1",
      state: started.state,
      redirectUri: "https://ostra.example.com/api/slack/oauth/callback",
    });
    expect(expired).toMatchObject({ ok: false, error: "state-expired" });

    // Within TTL: OAuth exchange activates a second workspace in HTTP mode.
    nowMs -= SLACK_OAUTH_STATE_TTL_MS;
    fake.oauthCode("code-valid-http", {
      kind: "ok",
      clientId: "111.222",
      clientSecret: "oauth-client-secret-value",
      accessToken: "xoxb-http-workspace",
      refreshToken: "xoxe-1-http-refresh",
      expiresAt: nowMs + 12 * 3600_000,
      teamId: "T_CLIENT_HTTP",
      teamName: "Client HTTP",
      botUserId: "U_BOT_HTTP",
    });
    const completed = await completeSlackOAuthInstall(installDeps(), adminA, {
      installationId: started.installationId,
      code: "code-valid-http",
      state: started.state,
      redirectUri: "https://ostra.example.com/api/slack/oauth/callback",
    });
    expect(completed).toMatchObject({
      ok: true,
      teamId: "T_CLIENT_HTTP",
      teamName: "Client HTTP",
      transport: "http",
    });

    // Recheck detects refused token -> failed, then valid token -> active again.
    fake.botToken("xoxb-http-workspace", { kind: "refused", code: "token_revoked" });
    const failedCheck = await recheckSlackInstallation(installDeps(), adminA, { installationId: started.installationId });
    expect(failedCheck).toMatchObject({ ok: true, state: "failed" });
    const failedRow = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: started.installationId } });
    expect(slackStateOf(failedRow)).toMatchObject({ state: "failed", teamId: "T_CLIENT_HTTP" });

    fake.botToken("xoxb-http-workspace", {
      kind: "ok",
      teamId: "T_CLIENT_HTTP",
      teamName: "Client HTTP Renamed",
      botUserId: "U_BOT_HTTP",
    });
    const recovered = await recheckSlackInstallation(installDeps(), adminA, { installationId: started.installationId });
    expect(recovered).toMatchObject({ ok: true, state: "active", teamName: "Client HTTP Renamed" });

    // Exhaustive lifecycle transition checks.
    const pendingState = { state: "pending" as const, transport: "socket_mode" as const };
    expect(transitionSlackInstallation(pendingState, { type: "fail", reason: "nope" }).ok).toBe(false);
    const activeMoved = transitionSlackInstallation(pendingState, {
      type: "activate",
      teamId: "T1",
      teamName: "One",
      agentSessionsEnabled: true,
    });
    expect(activeMoved.ok).toBe(true);
    if (activeMoved.ok) {
      const revoked = transitionSlackInstallation(activeMoved.state, { type: "revoke", at: nowMs });
      expect(revoked.ok).toBe(true);
      if (revoked.ok) {
        expect(transitionSlackInstallation(revoked.state, { type: "activate", teamId: "T1", teamName: "One", agentSessionsEnabled: true }).ok).toBe(false);
      }
    }
  });

  it("F-057/c2: stores secrets only as SecretRefs, leaks none in rows/errors/audit, and disconnect deletes every secret", async () => {
    const botSecret = "xoxb-super-secret-bot-token-9999";
    const appSecret = "xapp-super-secret-app-token-9999";
    const refreshSecret = "xoxe-super-secret-bot-refresh-9999";
    const appRefreshSecret = "xoxe-super-secret-app-refresh-9999";
    const clientSecret = "super-secret-client-secret-9999";

    const installationId = await seedValidSocketInstall(adminA, {
      teamId: "T_SECRETS",
      teamName: "Vault Workspace",
      botToken: botSecret,
      appToken: appSecret,
      refreshToken: refreshSecret,
      appTokenRefresh: appRefreshSecret,
      clientId: "cid-1",
      clientSecret,
    });

    // None of the raw secret values appear anywhere in the DB row or audit entries.
    const row = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    const audits = await test.db.auditEntry.findMany({ where: { organizationId: orgA } });
    const dumped = JSON.stringify({ row, audits });
    for (const secret of [botSecret, appSecret, refreshSecret, appRefreshSecret, clientSecret]) {
      expect(dumped).not.toContain(secret);
    }
    expect(store.entries.size).toBe(5);

    // Disconnect deletes every stored secret, clears refs, frees teamId and keeps teamName.
    const disconnected = await disconnectSlackInstallation(installDeps(), adminA, { installationId });
    expect(disconnected).toEqual({ ok: true, installationId, deletedSecrets: 5 });
    expect(store.entries.size).toBe(0);

    const revokedRow = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    expect(slackStateOf(revokedRow)).toMatchObject({ state: "revoked", teamName: "Vault Workspace" });
    expect(revokedRow.teamId).toBeNull();
    expect(revokedRow.botTokenSecretRef).toBeNull();
    expect(revokedRow.appTokenSecretRef).toBeNull();
    expect(revokedRow.refreshTokenSecretRef).toBeNull();
    expect(revokedRow.appTokenRefreshSecretRef).toBeNull();
    expect(revokedRow.clientSecretSecretRef).toBeNull();

    // Disconnecting again is refused as already-revoked.
    expect(await disconnectSlackInstallation(installDeps(), adminA, { installationId })).toMatchObject({
      ok: false,
      error: "already-revoked",
    });
  });

  it("F-167/c2: allows multiple workspaces per organization, refuses duplicate (organizationId, teamId), and allows reconnect after disconnect", async () => {
    const firstId = await seedValidSocketInstall(adminA, {
      teamId: "T_AGENCY_1",
      teamName: "Agency Main",
      botToken: "xoxb-agency-1-token",
      appToken: "xapp-agency-1-token",
    });
    const secondId = await seedValidSocketInstall(adminA, {
      teamId: "T_CLIENT_2",
      teamName: "Client Two",
      botToken: "xoxb-client-2-token",
      appToken: "xapp-client-2-token",
    });
    expect(firstId).not.toBe(secondId);

    // Duplicate workspace in the same org is refused, naming the existing installation, storing no secret.
    const secretsBefore = store.entries.size;
    fake.botToken("xoxb-agency-1-dup", { kind: "ok", teamId: "T_AGENCY_1", teamName: "Agency Main", botUserId: "U_BOT" });
    fake.appToken("xapp-agency-1-dup", { kind: "ok" });
    const dup = await connectSlackSocketMode(installDeps(), adminA, {
      botToken: "xoxb-agency-1-dup",
      appToken: "xapp-agency-1-dup",
    });
    expect(dup).toMatchObject({
      ok: false,
      error: "workspace-taken",
      holder: { installationId: firstId, teamName: "Agency Main" },
    });
    expect(store.entries.size).toBe(secretsBefore);

    // Organization B can connect the same Slack workspace independently.
    const orgBId = await seedValidSocketInstall(adminB, {
      teamId: "T_AGENCY_1",
      teamName: "Agency Main",
      botToken: "xoxb-agency-1-orgb",
      appToken: "xapp-agency-1-orgb",
    });
    expect(orgBId).not.toBe(firstId);

    // After disconnecting Agency Main in org A, org A can reconnect T_AGENCY_1 cleanly.
    await disconnectSlackInstallation(installDeps(), adminA, { installationId: firstId });
    const reconnected = await seedValidSocketInstall(adminA, {
      teamId: "T_AGENCY_1",
      teamName: "Agency Main Reconnected",
      botToken: "xoxb-agency-1-new",
      appToken: "xapp-agency-1-new",
    });
    expect(reconnected).not.toBe(firstId);
  });

  it("F-057/c7: refreshes expiring rotating bot and app-level tokens, deletes old secrets, and marks failed on refusal", async () => {
    const installationId = await seedValidSocketInstall(adminA, {
      teamId: "T_ROTATE",
      teamName: "Rotating Workspace",
      botToken: "xoxb-old-bot-token",
      appToken: "xapp-old-app-token",
      refreshToken: "xoxe-old-bot-refresh",
      tokenExpiresAt: nowMs + 5 * 60_000, // within 10-min default window
      appTokenRefresh: "xoxe-old-app-refresh",
      appTokenExpiresAt: nowMs + 4 * 60_000, // within 10-min default window
      clientId: "cid-rotate",
      clientSecret: "csec-rotate-secret",
    });

    fake.botRefresh("xoxe-old-bot-refresh", {
      kind: "ok",
      clientId: "cid-rotate",
      clientSecret: "csec-rotate-secret",
      nextAccessToken: "xoxb-new-bot-token",
      nextRefreshToken: "xoxe-new-bot-refresh",
      nextExpiresAt: nowMs + 12 * 3600_000,
      teamId: "T_ROTATE",
      teamName: "Rotating Workspace",
      botUserId: "U_BOT_T_ROTATE",
    });
    fake.appRefresh("xoxe-old-app-refresh", {
      kind: "ok",
      nextAppToken: "xapp-new-app-token",
      nextRefreshToken: "xoxe-new-app-refresh",
      nextExpiresAt: nowMs + 12 * 3600_000,
    });

    const refreshed = await refreshSlackTokens(installDeps(), {
      organizationId: orgA,
      installationId,
    });
    expect(refreshed).toEqual({ ok: true, installationId, botRefreshed: true, appRefreshed: true });
    // Old tokens are gone from secret store; new tokens are stored.
    expect(store.values()).toContain("xoxb-new-bot-token");
    expect(store.values()).toContain("xoxe-new-bot-refresh");
    expect(store.values()).toContain("xapp-new-app-token");
    expect(store.values()).toContain("xoxe-new-app-refresh");
    expect(store.values()).not.toContain("xoxb-old-bot-token");
    expect(store.values()).not.toContain("xoxe-old-bot-refresh");
    expect(store.values()).not.toContain("xapp-old-app-token");
    expect(store.values()).not.toContain("xoxe-old-app-refresh");

    // Outside window: no-op unless forced (`token_expired`).
    const noop = await refreshSlackTokens(installDeps(), { organizationId: orgA, installationId });
    expect(noop).toEqual({ ok: true, installationId, botRefreshed: false, appRefreshed: false });

    // Forced refresh refused by Slack -> marks installation `failed` and audits `slack.failed`.
    fake.botRefresh("xoxe-new-bot-refresh", { kind: "refused", code: "token_revoked" });
    const refused = await refreshSlackTokens(installDeps(), {
      organizationId: orgA,
      installationId,
      target: "bot",
      force: true,
    });
    expect(refused).toMatchObject({ ok: false, error: "refused" });
    const row = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    expect(row.state).toBe("failed");
    expect(row.lastError).toBe("bot-token-refresh-refused:token_revoked");
    const failedAudit = await test.db.auditEntry.findFirst({
      where: { organizationId: orgA, action: "slack.failed", entityId: installationId },
    });
    expect(failedAudit).not.toBeNull();
  });

  it("F-170/c1: disables agent sessions on free-workspace errors and detects optional history scopes", async () => {
    const installationId = await seedValidSocketInstall(adminA, {
      teamId: "T_FREE",
      teamName: "Free Workspace",
      botToken: "xoxb-free-bot",
      appToken: "xapp-free-app",
      scopes: ["chat:write", "app_mentions:read", "assistant:write", "channels:history"],
    });
    expect(slackHistoryRepliesEnabled(["chat:write", "channels:history"])).toBe(true);
    expect(slackHistoryRepliesEnabled(["chat:write", "groups:history"])).toBe(true);
    expect(slackHistoryRepliesEnabled(["chat:write", "app_mentions:read"])).toBe(false);

    const first = await disableSlackAgentSessions(installDeps(), {
      organizationId: orgA,
      installationId,
      reason: "feature_disabled",
    });
    expect(first).toEqual({ ok: true, installationId, changed: true });
    const second = await disableSlackAgentSessions(installDeps(), {
      organizationId: orgA,
      installationId,
      reason: "feature_disabled",
    });
    expect(second).toEqual({ ok: true, installationId, changed: false });
    const row = await test.db.slackInstallation.findUniqueOrThrow({ where: { id: installationId } });
    expect(row.agentSessionsEnabled).toBe(false);
  });
});

// ---------- F-057/c3, c4, c6, c8 & F-172/c2, c4: choices, DM renderer, fan-out & edits ----------

describe("F-057 notification choices, metadata-only DMs, fan-out and editableChannels (F-057/c3..c8, F-172/c2, c4)", () => {
  it("F-057/c3: widens notificationChannels with slack off by default and keeps panel locked on", async () => {
    expect(notificationChannels).toEqual(["panel", "tracker", "email", "slack"]);
    for (const kind of notificationKinds) {
      expect(defaultChoice(kind, "slack")).toBe(false);
      expect(defaultChoice(kind, "panel")).toBe(true);
    }
    expect(choiceLocked("panel")).toBe(true);
    expect(choiceLocked("slack")).toBe(false);

    // Off when slackOn is false even if member opted in.
    const optedIn = [{ kind: "approval" as const, channel: "slack" as const, enabled: true }];
    expect(channelsFor({ kind: "approval", choices: optedIn, taskHasTicket: false, emailOn: false, memberHasEmail: false, slackOn: false })).toEqual([
      "panel",
    ]);
    expect(channelsFor({ kind: "approval", choices: optedIn, taskHasTicket: false, emailOn: false, memberHasEmail: false, slackOn: true })).toEqual([
      "panel",
      "slack",
    ]);

    // Saving preferences persists slack opt-in and refuses turning off panel.
    const saved = await saveNotificationPreferences(notifyDeps(), memberA, {
      choices: [{ kind: "approval", channel: "slack", enabled: true }],
    });
    expect(saved).toEqual({ ok: true, saved: 1 });
    const refused = await saveNotificationPreferences(notifyDeps(), memberA, {
      choices: [{ kind: "approval", channel: "panel", enabled: false }],
    });
    expect(refused).toMatchObject({ ok: false, error: "panel-is-always-on" });
  });

  it("F-057/c4, F-172/c2: renders strictly metadata-only plain-text DMs with mrkdwn & unfurls off and never leaks raw commands", () => {
    const rawSecretCommand = "psql postgres://user:TOP_SECRET_PASS@db.internal/prod -c 'DROP TABLE users'";
    const dm = renderSlackDm({
      detail: { kind: "approval", subject: { kind: "command", value: rawSecretCommand } },
      organizationName: "Acme Corp",
      projectName: "calculator",
      task: { title: "Fix login redirect", key: "CALC-42", url: "https://ostra.example.com/tasks/t1" },
      publicUrl: "https://ostra.example.com",
    });
    expect(dm.mrkdwn).toBe(false);
    expect(dm.unfurlLinks).toBe(false);
    expect(dm.unfurlMedia).toBe(false);
    expect(dm.text).toContain("An approval is waiting");
    expect(dm.text).toContain("Acme Corp");
    expect(dm.text).toContain("calculator");
    expect(dm.text).toContain("CALC-42");
    expect(dm.text).toContain("Fix login redirect");
    expect(dm.text).toContain("https://ostra.example.com/tasks/t1");
    expect(dm.text).not.toContain("TOP_SECRET_PASS");
    expect(dm.text).not.toContain("psql");

    // In-place edited state when answered.
    const edited = renderSlackDm({
      detail: { kind: "approval", subject: { kind: "command", value: rawSecretCommand } },
      organizationName: "Acme Corp",
      projectName: "calculator",
      task: { title: "Fix login redirect", key: "CALC-42", url: "https://ostra.example.com/tasks/t1" },
      publicUrl: "https://ostra.example.com",
      state: { kind: "answered", byName: "Sam Rivera", atTime: "14:07" },
    });
    expect(edited.text).toContain("Answered by Sam Rivera at 14:07.");
    expect(edited.text).not.toContain("TOP_SECRET_PASS");

    // Test DM works with null project/task.
    const testDm = renderSlackDm({
      detail: { kind: "test" },
      organizationName: "Acme Corp",
      projectName: null,
      task: null,
      publicUrl: "https://ostra.example.com/",
    });
    expect(testDm.text).toContain("Slack notifications work");
    expect(testDm.text).toContain("https://ostra.example.com");
  });

  it("F-057/c6, F-172/c4: editableChannels matches every shipped external NotificationAdapter with edits:true, and closeNotificationsInTx edits both tracker and slack", async () => {
    expect(editableChannels).toEqual(["tracker", "slack"]);
    // Verify against every shipped NotificationAdapter under packages/adapters/.
    const adaptersDir = path.join(repoRoot, "packages", "adapters");
    const entries = await readdir(adaptersDir, { withFileTypes: true });
    const discoveredEditable: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const srcDir = path.join(adaptersDir, entry.name, "src");
      const files = await readdir(srcDir).catch((): readonly string[] => []);
      for (const file of files) {
        if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
        const source = await readFile(path.join(srcDir, file), "utf8");
        if (!source.includes("extends NotificationAdapter")) continue;
        const capMatch = /channels:\s*\["([a-z]+)"\]\s*,\s*edits:\s*([^}\n]+)/.exec(source);
        if (capMatch?.[1] === undefined || capMatch[2] === undefined) continue;
        const channel = capMatch[1];
        const editsExpr = capMatch[2].trim();
        if (channel !== "panel" && editsExpr !== "false") {
          discoveredEditable.push(channel);
        }
      }
    }
    expect([...discoveredEditable].sort()).toEqual([...editableChannels].sort());

    // Fan-out with no active Slack installation writes NO slack delivery (F-057/c8).
    await saveNotificationPreferences(notifyDeps(), memberA, {
      choices: [{ kind: "approval", channel: "slack", enabled: true }],
    });
    const task1 = await test.db.task.create({
      data: {
        organizationId: orgA,
        projectId: openProjectA,
        kind: "code",
        source: "prompt",
        title: "Fix flaky login",
        prompt: "Fix it",
        branchName: "ostra/fix-flaky",
        state: "needs_you",
        needsYouReason: "approval",
        driverMemberId: memberA.memberId,
      },
      select: { id: true },
    });
    const item1 = await test.db.needsYouItem.create({
      data: {
        organizationId: orgA,
        projectId: openProjectA,
        taskId: task1.id,
        reason: "approval",
        audience: "driver",
        state: "open",
      },
      select: { id: true },
    });
    await fanOutNotification(notifyDeps(), { organizationId: orgA, itemId: needsYouItemIdSchema.parse(item1.id), change: "created" });
    const deliveriesNoSlack = await test.db.notificationDelivery.findMany({ where: { organizationId: orgA } });
    expect(deliveriesNoSlack.some((d) => d.channel === "slack")).toBe(false);

    // Now connect an active Slack installation and fan out a second item.
    await seedValidSocketInstall(adminA, {
      teamId: "T_FANOUT",
      teamName: "Fanout Workspace",
      botToken: "xoxb-fanout-bot",
      appToken: "xapp-fanout-app",
    });
    const item2 = await test.db.needsYouItem.create({
      data: {
        organizationId: orgA,
        projectId: openProjectA,
        taskId: task1.id,
        reason: "approval",
        audience: "driver",
        state: "open",
      },
      select: { id: true },
    });
    const createdFanOut = await fanOutNotification(notifyDeps(), {
      organizationId: orgA,
      itemId: needsYouItemIdSchema.parse(item2.id),
      change: "created",
    });
    expect(createdFanOut.ok).toBe(true);
    const notif2 = await test.db.notification.findFirstOrThrow({
      where: { needsYouItemId: item2.id, memberId: memberA.memberId },
    });
    const slackCreated = await test.db.notificationDelivery.findFirst({
      where: { notificationId: notif2.id, channel: "slack" },
    });
    expect(slackCreated).not.toBeNull();
    expect(slackCreated?.adapter).toBe("slack");
    expect(slackCreated?.idempotencyKey).toBe(
      deliveryKey({ itemId: item2.id, change: "created", memberId: memberA.memberId, channel: "slack" }),
    );

    // Simulate both a sent tracker delivery and a sent slack DM delivery, then answer the item.
    await test.db.notificationDelivery.update({
      where: { id: slackCreated?.id ?? "" },
      data: { state: "sent", providerMessageId: "slack:D123:1700000.0001", sentAt: new Date(nowMs) },
    });
    await test.db.notificationDelivery.create({
      data: {
        organizationId: orgA,
        notificationId: notif2.id,
        channel: "tracker",
        adapter: "tracker",
        state: "sent",
        providerMessageId: "comment-999",
        sentAt: new Date(nowMs),
        idempotencyKey: deliveryKey({ itemId: item2.id, change: "created", memberId: memberA.memberId, channel: "tracker" }),
        dueAt: new Date(nowMs),
      },
    });

    const closed = await fanOutNotification(notifyDeps(), {
      organizationId: orgA,
      itemId: needsYouItemIdSchema.parse(item2.id),
      change: "answered",
    });
    expect(closed).toEqual({ ok: true, notifications: 1, deliveries: 2 });

    const editDeliveries = await test.db.notificationDelivery.findMany({
      where: { notificationId: notif2.id, idempotencyKey: { contains: ":answered:" } },
      orderBy: { channel: "asc" },
    });
    expect(editDeliveries.map((d) => ({ channel: d.channel, adapter: d.adapter, providerMessageId: d.providerMessageId }))).toEqual([
      { channel: "tracker", adapter: "tracker", providerMessageId: "comment-999" },
      { channel: "slack", adapter: "slack", providerMessageId: "slack:D123:1700000.0001" },
    ]);

    // Skip words include the two Slack reasons.
    expect(skipWords("slack-off")).toBe("Slack is off.");
    expect(skipWords("no-slack-account")).toBe("The member has no Slack account.");
  });
});

// ---------- F-168 & F-057/c5: verified links, hand-off, unlink, email fallback & isolation ----------

describe("Verified Slack links, email DM fallback and isolation (F-168/c1..c6, F-057/c5, c8)", () => {
  it("F-168/c1, c2, c3, c4, c6: links via standardized auth & panel hand-off, unlinks immediately, ignores bots/outsiders, never uses email for actions, and isolates orgs", async () => {
    const installA = await seedValidSocketInstall(adminA, {
      teamId: "T_LINK_A",
      teamName: "Org A Slack",
      botToken: "xoxb-link-a",
      appToken: "xapp-link-a",
    });
    const installB = await seedValidSocketInstall(adminB, {
      teamId: "T_LINK_B",
      teamName: "Org B Slack",
      botToken: "xoxb-link-b",
      appToken: "xapp-link-b",
    });

    // Cached confirmed-email SlackIdentity NEVER authorizes inbound actions (F-168/c1, Q398).
    await test.db.slackIdentity.create({
      data: {
        organizationId: orgA,
        installationId: installA,
        memberId: memberA.memberId,
        slackUserId: "U_EMAIL_ONLY",
        slackTeamId: "T_LINK_A",
        matchedEmail: "member@a.test",
        emailConfirmed: true,
        checkedAt: new Date(nowMs),
      },
    });
    expect(
      await resolveSlackActor(test.db, {
        organizationId: orgA,
        installationId: installA,
        installationTeamId: "T_LINK_A",
        slackUserId: "U_EMAIL_ONLY",
      }),
    ).toEqual({ kind: "unlinked" });

    // Bots and Slack Connect outsiders are ignored (F-168/c4).
    expect(
      await resolveSlackActor(test.db, {
        organizationId: orgA,
        installationId: installA,
        installationTeamId: "T_LINK_A",
        slackUserId: "U_BOT_1",
        isBot: true,
      }),
    ).toEqual({ kind: "ignored", reason: "bot" });
    expect(
      await resolveSlackActor(test.db, {
        organizationId: orgA,
        installationId: installA,
        installationTeamId: "T_LINK_A",
        slackUserId: "U_STRANGER",
        isStranger: true,
      }),
    ).toEqual({ kind: "ignored", reason: "outsider" });
    expect(
      await resolveSlackActor(test.db, {
        organizationId: orgA,
        installationId: installA,
        installationTeamId: "T_LINK_A",
        slackUserId: "U_FOREIGN",
        userTeamId: "T_OTHER_WORKSPACE",
      }),
    ).toEqual({ kind: "ignored", reason: "outsider" });

    // Standardized app auth (`user_connection`): 10-min single-use SHA-256 state (F-168/c2).
    const createdState = await createSlackLinkState(linkDeps(), {
      kind: "slack",
      organizationId: orgA,
      installationId: installA,
      slackUserId: "U_MEMBER_A",
    });
    expect(createdState.ok).toBe(true);
    if (!createdState.ok) throw new Error("expected link state");
    const storedState = await test.db.slackLinkState.findUniqueOrThrow({ where: { id: createdState.stateId } });
    expect(storedState.stateHash).not.toBe(createdState.state);

    // Cross-org confirmation is invisible (not-found, F-168/c6).
    expect(await confirmSlackLink(linkDeps(), adminB, { state: createdState.state })).toMatchObject({
      ok: false,
      error: "not-found",
    });

    // Expired state is refused.
    nowMs += SLACK_LINK_STATE_TTL_MS + 1;
    expect(await confirmSlackLink(linkDeps(), memberA, { state: createdState.state })).toMatchObject({
      ok: false,
      error: "expired",
    });

    // Within TTL: confirmation succeeds and replay is refused (`already-used`).
    nowMs -= SLACK_LINK_STATE_TTL_MS;
    const confirmed = await confirmSlackLink(linkDeps(), memberA, {
      state: createdState.state,
      slackDisplayName: "Sam Member",
    });
    expect(confirmed).toMatchObject({ ok: true, installationId: installA, slackUserId: "U_MEMBER_A" });
    expect(await confirmSlackLink(linkDeps(), memberA, { state: createdState.state })).toMatchObject({
      ok: false,
      error: "already-used",
    });

    // Another member cannot hijack U_MEMBER_A.
    const hijackState = await createSlackLinkState(linkDeps(), {
      kind: "slack",
      organizationId: orgA,
      installationId: installA,
      slackUserId: "U_MEMBER_A",
    });
    if (!hijackState.ok) throw new Error("expected state");
    expect(await confirmSlackLink(linkDeps(), adminA, { state: hijackState.state })).toMatchObject({
      ok: false,
      error: "already-linked",
    });

    // Linked actor resolves in org A, never in org B (F-168/c1, c6).
    const resolvedA = await resolveSlackActor(test.db, {
      organizationId: orgA,
      installationId: installA,
      installationTeamId: "T_LINK_A",
      slackUserId: "U_MEMBER_A",
    });
    expect(resolvedA).toMatchObject({ kind: "linked", memberId: memberA.memberId });
    const resolvedB = await resolveSlackActor(test.db, {
      organizationId: orgB,
      installationId: installB,
      installationTeamId: "T_LINK_B",
      slackUserId: "U_MEMBER_A",
    });
    expect(resolvedB).toEqual({ kind: "unlinked" });

    // Panel-initiated hand-off (`Account › Slack`, F-168/c3): bound to its requesting member.
    const panelState = await createSlackLinkState(linkDeps(), {
      kind: "panel",
      scope: insiderA,
      installationId: installA,
    });
    if (!panelState.ok) throw new Error("expected panel state");
    expect(
      await confirmSlackLink(linkDeps(), adminA, { state: panelState.state, slackUserId: "U_INSIDER" }),
    ).toMatchObject({ ok: false, error: "wrong-member" });
    expect(
      await confirmSlackLink(linkDeps(), insiderA, { state: panelState.state, slackUserId: "U_INSIDER" }),
    ).toMatchObject({ ok: true, slackUserId: "U_INSIDER" });

    // Unlink immediately blocks further actions (F-168/c3).
    expect(await unlinkSlackAccount(linkDeps(), memberA, { installationId: installA })).toEqual({
      ok: true,
      installationId: installA,
      unlinked: true,
    });
    expect(
      await resolveSlackActor(test.db, {
        organizationId: orgA,
        installationId: installA,
        installationTeamId: "T_LINK_A",
        slackUserId: "U_MEMBER_A",
      }),
    ).toEqual({ kind: "unlinked" });
  });

  it("F-057/c5: matchSlackIdentityForDm prefers verified SlackLink, then confirmed-email fallback, rejecting unconfirmed/guest/stranger/bot users", async () => {
    const installId = await seedValidSocketInstall(adminA, {
      teamId: "T_DM",
      teamName: "DM Workspace",
      botToken: "xoxb-dm-bot",
      appToken: "xapp-dm-app",
    });

    // 1. Verified link wins over email lookup.
    const st = await createSlackLinkState(linkDeps(), {
      kind: "slack",
      organizationId: orgA,
      installationId: installId,
      slackUserId: "U_LINKED_ADMIN",
    });
    if (!st.ok) throw new Error("expected state");
    await confirmSlackLink(linkDeps(), adminA, { state: st.state });
    const viaLink = await matchSlackIdentityForDm(
      { db: test.db, slack: fake.kit, clock },
      {
        organizationId: orgA,
        installationId: installId,
        installationTeamId: "T_DM",
        memberId: adminA.memberId,
        email: "admin@a.test",
        botToken: "xoxb-dm-bot",
      },
    );
    expect(viaLink).toEqual({ ok: true, slackUserId: "U_LINKED_ADMIN", source: "link" });

    // 2. Confirmed email fallback caches in SlackIdentity.
    fake.user({
      email: "sam@acme.test",
      slackUserId: "U_SAM_CONFIRMED",
      teamId: "T_DM",
      isEmailConfirmed: true,
    });
    const viaLookup = await matchSlackIdentityForDm(
      { db: test.db, slack: fake.kit, clock },
      {
        organizationId: orgA,
        installationId: installId,
        installationTeamId: "T_DM",
        memberId: memberA.memberId,
        email: "sam@acme.test",
        botToken: "xoxb-dm-bot",
      },
    );
    expect(viaLookup).toEqual({ ok: true, slackUserId: "U_SAM_CONFIRMED", source: "email-lookup" });

    // Second call hits the cache without calling Slack again.
    const callsBefore = fake.calls.length;
    const viaCache = await matchSlackIdentityForDm(
      { db: test.db, slack: fake.kit, clock },
      {
        organizationId: orgA,
        installationId: installId,
        installationTeamId: "T_DM",
        memberId: memberA.memberId,
        email: "sam@acme.test",
        botToken: "xoxb-dm-bot",
      },
    );
    expect(viaCache).toEqual({ ok: true, slackUserId: "U_SAM_CONFIRMED", source: "cached-email" });
    expect(fake.calls.length).toBe(callsBefore);

    // 3. Unconfirmed email, guest/restricted, ultra-restricted, stranger, bot and missing user all skip `no-slack-account`.
    const rejectedCases = [
      { email: "unconfirmed@acme.test", slackUserId: "U_1", isEmailConfirmed: false },
      { email: "guest@acme.test", slackUserId: "U_2", isEmailConfirmed: true, isRestricted: true },
      { email: "single@acme.test", slackUserId: "U_3", isEmailConfirmed: true, isUltraRestricted: true },
      { email: "stranger@acme.test", slackUserId: "U_4", isEmailConfirmed: true, isStranger: true },
      { email: "bot@acme.test", slackUserId: "U_5", isEmailConfirmed: true, isBot: true },
      { email: "deleted@acme.test", slackUserId: "U_6", isEmailConfirmed: true, deleted: true },
    ] as const;
    for (const c of rejectedCases) {
      fake.user({ ...c, teamId: "T_DM" });
      const res = await matchSlackIdentityForDm(
        { db: test.db, slack: fake.kit, clock },
        {
          organizationId: orgA,
          installationId: installId,
          installationTeamId: "T_DM",
          memberId: insiderA.memberId,
          email: c.email,
          botToken: "xoxb-dm-bot",
        },
      );
      expect(res, c.email).toEqual({ ok: false, reason: "no-slack-account" });
    }
  });
});

// ---------- F-169/c1, c3: project channel bindings & private channel gate ----------

describe("Project Slack channels and private-channel restricted-project gate (F-169/c1, c3)", () => {
  it("F-169/c1, c3: binds/unbinds channels without deleting tasks, refuses private channels on open projects, and requires confirmation on restricted projects", async () => {
    const installA = await seedValidSocketInstall(adminA, {
      teamId: "T_CH",
      teamName: "Channels Workspace",
      botToken: "xoxb-ch-bot",
      appToken: "xapp-ch-app",
    });

    // Non-admin member cannot bind.
    expect(
      await bindSlackChannel(channelDeps(), memberA, {
        projectId: openProjectA,
        installationId: installA,
        slackChannelId: "C100",
        channelName: "backend",
        isPrivate: false,
      }),
    ).toMatchObject({ ok: false, error: "forbidden" });

    // Cross-org admin gets not-found (F-057/c8).
    expect(
      await bindSlackChannel(channelDeps(), adminB, {
        projectId: openProjectA,
        installationId: installA,
        slackChannelId: "C100",
        channelName: "backend",
        isPrivate: false,
      }),
    ).toMatchObject({ ok: false, error: "not-found" });

    // Private channel on an OPEN project is strictly refused (Q399, F-169/c3).
    expect(
      await bindSlackChannel(channelDeps(), adminA, {
        projectId: openProjectA,
        installationId: installA,
        slackChannelId: "G200",
        channelName: "secret-ops",
        isPrivate: true,
        confirmPrivateAccess: true,
      }),
    ).toMatchObject({ ok: false, error: "private-channel-requires-restricted-project" });

    // Private channel on a RESTRICTED project without explicit confirmation is refused (Q399).
    expect(
      await bindSlackChannel(channelDeps(), adminA, {
        projectId: restrictedProjectA,
        installationId: installA,
        slackChannelId: "G200",
        channelName: "secret-ops",
        isPrivate: true,
      }),
    ).toMatchObject({ ok: false, error: "private-access-confirmation-required" });

    // Private channel on a RESTRICTED project WITH confirmation succeeds and records confirmer.
    const privateBound = await bindSlackChannel(channelDeps(), adminA, {
      projectId: restrictedProjectA,
      installationId: installA,
      slackChannelId: "G200",
      channelName: "secret-ops",
      isPrivate: true,
      confirmPrivateAccess: true,
    });
    expect(privateBound).toMatchObject({ ok: true, slackChannelId: "G200", isPrivate: true });
    const privateRow = await test.db.slackProjectChannel.findUniqueOrThrow({
      where: { installationId_slackChannelId: { installationId: installA, slackChannelId: "G200" } },
    });
    expect(privateRow.privateAccessConfirmedAt).not.toBeNull();
    expect(privateRow.privateAccessConfirmedByMemberId).toBe(adminA.memberId);

    // Public channel on open project succeeds; binding same channel to a second project is refused.
    const publicBound = await bindSlackChannel(channelDeps(), adminA, {
      projectId: openProjectA,
      installationId: installA,
      slackChannelId: "C100",
      channelName: "backend",
      isPrivate: false,
    });
    expect(publicBound.ok).toBe(true);
    if (!publicBound.ok) throw new Error("expected public bound");

    expect(
      await bindSlackChannel(channelDeps(), adminA, {
        projectId: restrictedProjectA,
        installationId: installA,
        slackChannelId: "C100",
        channelName: "backend",
        isPrivate: false,
      }),
    ).toMatchObject({ ok: false, error: "channel-already-bound" });

    // List works for project reader, hides restricted project from non-member.
    const listedOpen = await listProjectSlackChannels(test.db, memberA, openProjectA);
    expect(listedOpen).toMatchObject({ ok: true, channels: [{ slackChannelId: "C100", channelName: "backend" }] });
    expect(await listProjectSlackChannels(test.db, memberA, restrictedProjectA)).toMatchObject({
      ok: false,
      error: "not-found",
    });

    // Seed a task + SlackTaskThread in #backend, then unbind: task & thread survive untouched (F-169/c1).
    const task = await test.db.task.create({
      data: {
        organizationId: orgA,
        projectId: openProjectA,
        kind: "code",
        source: "prompt",
        title: "Keep me on unbind",
        prompt: "Keep me",
        branchName: "ostra/keep-me",
        state: "running",
      },
      select: { id: true },
    });
    await test.db.slackTaskThread.create({
      data: {
        organizationId: orgA,
        projectId: openProjectA,
        taskId: task.id,
        installationId: installA,
        slackChannelId: "C100",
        threadTs: "1700000.0001",
        originKind: "channel",
      },
    });

    const unbound = await unbindSlackChannel(channelDeps(), adminA, {
      projectId: openProjectA,
      channelId: publicBound.channelId,
    });
    expect(unbound).toEqual({ ok: true, channelId: publicBound.channelId, unbound: true });
    expect(await test.db.task.findUnique({ where: { id: task.id } })).not.toBeNull();
    expect(await test.db.slackTaskThread.findUnique({ where: { taskId: task.id } })).not.toBeNull();

    // Org B cannot list or bind org A's installation.
    expect(
      await bindSlackChannel(channelDeps(), adminB, {
        projectId: openProjectB,
        installationId: installA,
        slackChannelId: "C999",
        channelName: "cross",
        isPrivate: false,
      }),
    ).toMatchObject({ ok: false, error: "installation-not-found" });
  });
});

// ---------- F-169/c2, c4, c5; F-168/c5; F-171/c1, c5; F-172/c2: pure commands, markup, routing & codecs ----------

describe("Pure Slack markup decoding, command parsing, routing decisions and opaque action codecs", () => {
  const pOrg = organizationIdSchema.parse(randomUUID());
  const pOrgOther = organizationIdSchema.parse(randomUUID());
  const pCalcId = projectIdSchema.parse(randomUUID());
  const pWebId = projectIdSchema.parse(randomUUID());
  const pSecretId = projectIdSchema.parse(randomUUID());
  const mSamId: MemberId = memberIdSchema.parse(randomUUID());
  const mOtherId: MemberId = memberIdSchema.parse(randomUUID());
  const tLiveId = taskIdSchema.parse(randomUUID());
  const q1Id = questionIdSchema.parse(randomUUID());

  const samScope: MemberScope = {
    organizationId: pOrg,
    memberId: mSamId,
    role: "member",
    projectRoles: new Map([[pSecretId, "member"]]),
  };
  const outsiderProjectScope: MemberScope = {
    organizationId: pOrg,
    memberId: mOtherId,
    role: "member",
    projectRoles: new Map(),
  };

  const openCalc: SlackAccessibleProject = { id: pCalcId, organizationId: pOrg, access: "open", name: "Calculator", slug: "calculator" };
  const openWeb: SlackAccessibleProject = { id: pWebId, organizationId: pOrg, access: "open", name: "Web App", slug: "web" };
  const restrictedSecret: SlackAccessibleProject = { id: pSecretId, organizationId: pOrg, access: "restricted", name: "Secret Ops", slug: "secret-ops" };
  const otherOrgProj: SlackAccessibleProject = { id: projectIdSchema.parse(randomUUID()), organizationId: pOrgOther, access: "open", name: "Elsewhere", slug: "elsewhere" };

  const activeInstall = { state: "active" as const, botUserId: "U_OSTRA_BOT" };
  const linkedSam = { kind: "linked" as const, linkId: slackLinkIdSchema.parse("lnk1"), memberId: mSamId, scope: samScope };
  const linkedOther = { kind: "linked" as const, linkId: slackLinkIdSchema.parse("lnk2"), memberId: mOtherId, scope: outsiderProjectScope };

  it("F-169/c5: decodes Slack markup to plain text, preserves shell metacharacters and code fences, and runs in linear time on 64 KiB input", () => {
    const raw =
      "<@U_OSTRA_BOT> fix <https://evil.test/x?a=1&amp;b=2|click here> in <#C123|backend> for <@U999|sam> <!here> &lt;script&gt; $(rm -rf /) `id`";
    const decoded = decodeSlackMarkup(raw);
    expect(decoded).toBe(
      "@U_OSTRA_BOT fix click here (https://evil.test/x?a=1&b=2) in #backend for @sam @here <script> $(rm -rf /) `id`",
    );

    const parsed = parseSlackCommand(decoded, { botUserId: "U_OSTRA_BOT" });
    expect(parsed.explicitMention).toBe(true);
    expect(parsed.verb).toBe("code");
    expect(parsed.prompt).toContain("$(rm -rf /)");
    expect(parsed.prompt).toContain("`id`");
    expect(parsed.prompt).toContain("<script>");

    // Code fences hide `@ostra` and `/ostra` invocations.
    const fenced = "Here is an example:\n```\n@ostra do not run this\n```\nAnd nothing else.";
    expect(parseSlackCommand(fenced).explicitMention).toBe(false);

    // 64 KiB payload parses quickly in linear time without throwing.
    const huge = `@ostra ${"<https://a.test|x> &amp; ".repeat(2700)}`;
    expect(huge.length).toBeGreaterThan(64 * 1024);
    const start = Date.now();
    const decodedHuge = decodeSlackMarkup(huge);
    const parsedHuge = parseSlackCommand(decodedHuge);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(parsedHuge.explicitMention).toBe(true);
    expect(parsedHuge.prompt.length).toBeGreaterThan(10_000);
  });

  it("F-169/c2, F-168/c5: routes @ostra and @ostra refine in bound channels, unbound channel once, and unlinked user to one Connect prompt", () => {
    // Code task starter.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C1", kind: "channel" },
        thread: null,
        project: openCalc,
        liveTask: null,
        rawText: "<@U_OSTRA_BOT> fix the flaky login test",
      }),
    ).toEqual({ kind: "start-code", projectId: pCalcId, memberId: mSamId, prompt: "fix the flaky login test" });

    // Refine starter via `/ostra refine`.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C1", kind: "channel" },
        thread: null,
        project: openCalc,
        liveTask: null,
        rawText: "/ostra refine split checkout into subtasks",
      }),
    ).toEqual({ kind: "start-refine", projectId: pCalcId, memberId: mSamId, prompt: "split checkout into subtasks" });

    // Unbound channel prompts once, then ignores.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C_UNBOUND", kind: "channel" },
        thread: null,
        project: null,
        liveTask: null,
        rawText: "@ostra hello",
      }),
    ).toEqual({ kind: "prompt-bind", slackChannelId: "C_UNBOUND" });
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C_UNBOUND", kind: "channel" },
        thread: null,
        project: null,
        liveTask: null,
        rawText: "@ostra hello again",
        alreadyPromptedBind: true,
      }),
    ).toEqual({ kind: "ignore", reason: "already-prompted-bind" });

    // Unlinked member gets at most one Connect prompt; unmentioned channel chatter is ignored (F-168/c5).
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: { kind: "unlinked" },
        slackUserId: "U_NEW",
        channel: { id: "C1", kind: "channel" },
        thread: null,
        project: openCalc,
        liveTask: null,
        rawText: "just chatting in the channel",
      }),
    ).toEqual({ kind: "ignore", reason: "unrelated-channel-message" });
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: { kind: "unlinked" },
        slackUserId: "U_NEW",
        channel: { id: "C1", kind: "channel" },
        thread: null,
        project: openCalc,
        liveTask: null,
        rawText: "@ostra fix it",
      }),
    ).toEqual({ kind: "prompt-connect", slackUserId: "U_NEW" });
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: { kind: "unlinked" },
        slackUserId: "U_NEW",
        channel: { id: "C1", kind: "channel" },
        thread: null,
        project: openCalc,
        liveTask: null,
        rawText: "@ostra fix it again",
        alreadyPromptedConnect: true,
      }),
    ).toEqual({ kind: "ignore", reason: "already-prompted-connect" });
  });

  it("F-169/c4: DM starter starts immediately when 1 project or prefixed ([slug] / in <project>:), else picks with last project first", () => {
    // 1 accessible project -> starts immediately.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "D1", kind: "dm" },
        thread: null,
        project: null,
        liveTask: null,
        accessibleProjects: [openCalc, otherOrgProj],
        rawText: "fix the rounding bug",
      }),
    ).toEqual({ kind: "start-code", projectId: pCalcId, memberId: mSamId, prompt: "fix the rounding bug" });

    // Explicit `[slug]` prefix starts immediately even with multiple projects.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "D1", kind: "dm" },
        thread: null,
        project: null,
        liveTask: null,
        accessibleProjects: [openCalc, openWeb, restrictedSecret],
        rawText: "[web] refine tighten hero spacing",
      }),
    ).toEqual({ kind: "start-refine", projectId: pWebId, memberId: mSamId, prompt: "tighten hero spacing" });

    // Explicit `in <project>:` prefix starts immediately.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "D1", kind: "dm" },
        thread: null,
        project: null,
        liveTask: null,
        accessibleProjects: [openCalc, openWeb],
        rawText: "in Calculator: add unit tests",
      }),
    ).toEqual({ kind: "start-code", projectId: pCalcId, memberId: mSamId, prompt: "add unit tests" });

    // Multiple projects with no prefix -> picker with last-used project first, hiding restricted projects user can't open.
    const picked = decideSlackMessage({
      installation: activeInstall,
      actor: linkedOther,
      slackUserId: "U_OTHER",
      channel: { id: "D2", kind: "dm" },
      thread: null,
      project: null,
      liveTask: null,
      accessibleProjects: [openCalc, openWeb, restrictedSecret, otherOrgProj],
      lastProjectId: pWebId,
      rawText: "add dark mode",
    });
    expect(picked).toEqual({
      kind: "pick-project",
      memberId: mOtherId,
      prompt: "add dark mode",
      taskKind: "code",
      candidates: [
        { projectId: pWebId, name: "Web App", slug: "web", lastUsed: true },
        { projectId: pCalcId, name: "Calculator", slug: "calculator", lastUsed: false },
      ],
    });
  });

  it("F-171/c1, c5: steers running tasks (default, interrupt, takeover), answers open questions, reopens finished tasks, and blocks unauthorized replies", () => {
    const thread = { threadTs: "1700000.0001" };

    // Driver reply steers with default mode.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "running", driverMemberId: mSamId },
        rawText: "use vitest instead of jest",
      }),
    ).toEqual({
      kind: "steer",
      taskId: tLiveId,
      memberId: mSamId,
      prompt: "use vitest instead of jest",
      mode: "default",
      needsTakeover: false,
    });

    // `stop:` / `interrupt:` forces interrupt mode; another project member sets needsTakeover: true.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedOther,
        slackUserId: "U_OTHER",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "running", driverMemberId: mSamId },
        rawText: "interrupt: revert that migration first",
      }),
    ).toEqual({
      kind: "steer",
      taskId: tLiveId,
      memberId: mOtherId,
      prompt: "revert that migration first",
      mode: "interrupt",
      needsTakeover: true,
    });

    // Driver reply when an open question exists answers the question.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "needs_you", driverMemberId: mSamId },
        openQuestion: { questionId: q1Id },
        rawText: "Return 403 for forbidden resources",
      }),
    ).toEqual({
      kind: "answer-question",
      taskId: tLiveId,
      questionId: q1Id,
      memberId: mSamId,
      answer: "Return 403 for forbidden resources",
    });

    // Reply on a merged/stopped/done task reopens it.
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedSam,
        slackUserId: "U_SAM",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "merged", driverMemberId: mSamId },
        rawText: "please also handle null tokens",
      }),
    ).toEqual({
      kind: "reopen",
      taskId: tLiveId,
      memberId: mSamId,
      prompt: "please also handle null tokens",
    });

    // F-171/c5: non-member on restricted project, bots, outsiders, and unlinked users never steer or reopen.
    const restrictedProject: ProjectAccessInfo = { id: pSecretId, organizationId: pOrg, access: "restricted" };
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: linkedOther,
        slackUserId: "U_OTHER",
        channel: { id: "G2", kind: "channel" },
        thread,
        project: restrictedProject,
        liveTask: { id: tLiveId, state: "running", driverMemberId: mSamId },
        rawText: "steer anyway",
      }),
    ).toEqual({ kind: "ignore", reason: "no-project-access" });
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: { kind: "ignored", reason: "bot" },
        slackUserId: "U_BOT",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "merged", driverMemberId: mSamId },
        rawText: "bot echo",
      }),
    ).toEqual({ kind: "ignore", reason: "bot" });
    expect(
      decideSlackMessage({
        installation: activeInstall,
        actor: { kind: "ignored", reason: "outsider" },
        slackUserId: "U_OUT",
        channel: { id: "C1", kind: "channel" },
        thread,
        project: openCalc,
        liveTask: { id: tLiveId, state: "running", driverMemberId: mSamId },
        rawText: "outsider prompt",
      }),
    ).toEqual({ kind: "ignore", reason: "outsider" });
  });

  it("F-172/c2: opaque action payload Zod codecs round-trip IDs strictly, reject extra/secret fields and oversized values, and audit actions are registered", () => {
    const itemId = needsYouItemIdSchema.parse("ny_8k2p");
    const encoded = encodeSlackActionPayload({ item: itemId, act: "approve" });
    expect(encoded).toBe('{"item":"ny_8k2p","act":"approve"}');
    expect(parseSlackNeedsYouActionPayload(encoded)).toEqual({ ok: true, value: { item: itemId, act: "approve" } });

    // Unknown or secret-carrying fields are strictly rejected.
    expect(parseSlackNeedsYouActionPayload('{"item":"ny_8k2p","act":"approve","token":"xoxb-leak"}')).toEqual({ ok: false });
    expect(parseSlackNeedsYouActionPayload("x".repeat(SLACK_BLOCK_VALUE_MAX_CHARS + 1))).toEqual({ ok: false });

    const pickEncoded = encodeSlackActionPayload({
      kind: "pick_project",
      projectId: pCalcId,
      taskKind: "code",
      draftKey: "1700000.0001",
    });
    expect(parseSlackProjectPickPayload(pickEncoded)).toEqual({
      ok: true,
      value: { kind: "pick_project", projectId: pCalcId, taskKind: "code", draftKey: "1700000.0001" },
    });

    const modalEncoded = encodeSlackActionPayload({ item: itemId, taskId: tLiveId, questionId: q1Id });
    expect(parseSlackAnswerModalMetadata(modalEncoded)).toEqual({
      ok: true,
      value: { item: itemId, taskId: tLiveId, questionId: q1Id },
    });

    // All 10 Slack audit actions are registered on existing entity kinds.
    const expectedActions = [
      ["slack.installed", "connection"],
      ["slack.token-refreshed", "connection"],
      ["slack.failed", "connection"],
      ["slack.disconnected", "connection"],
      ["slack.linked", "member"],
      ["slack.unlinked", "member"],
      ["slack.channel-bound", "project"],
      ["slack.channel-unbound", "project"],
      ["slack.command", "project"],
      ["slack.ignored-external", "connection"],
    ] as const;
    for (const [action, entity] of expectedActions) {
      expect(isAuditAction(action), action).toBe(true);
      expect(auditActions[action]).toBe(entity);
    }
  });
});
