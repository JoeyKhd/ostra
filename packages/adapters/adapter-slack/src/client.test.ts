import { manualClock, startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack, FakeSlackOptions } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  SLACK_TIER3_UPDATES_PER_MINUTE,
  createSlackUpdateRateBudget,
  isSlackAgentSessionUnsupportedError,
  renderAnswerModal,
  slackBudgetKey,
  slackChannelInfo,
  slackListChannels,
  slackLookupByEmail,
  slackOpenConnection,
  slackOpenView,
  slackPostEphemeral,
  slackPostMessage,
  slackRefreshAppToken,
  slackRenameAgentSession,
  slackRequestUserAuth,
  slackSetAgentSessionStatus,
  slackThreadReplies,
  slackUpdateMessage,
  slackUserInfo,
} from "./index.ts";

// Two-way Slack Web API client tests against `fake-slack` (M15 ticket 03; F-057, F-167..F-172).

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const start = async (options: FakeSlackOptions = {}): Promise<FakeSlack> => {
  const api = await startFakeSlack(options);
  closers.push(api.close);
  return api;
};

describe("Slack two-way Web API client", () => {
  it("F-167/c1: slackOpenConnection uses Authorization header only, validates connections:write and returns ws URL", async () => {
    const api = await start();

    const opened = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: api.appToken });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.value.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/socket\?ticket=ticket-/);

    // Passing a bot token instead of an app-level token is refused without leaking the token.
    const wrongType = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: api.token });
    expect(wrongType).toMatchObject({
      ok: false,
      slackError: "not_allowed_token_type",
      error: { code: "unsupported" },
    });
    expect(JSON.stringify(wrongType)).not.toContain(api.token);

    // Missing `connections:write` scope is forbidden.
    api.appScopes.delete("connections:write");
    const missing = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: api.appToken });
    expect(missing).toMatchObject({
      ok: false,
      slackError: "missing_scope",
      error: { code: "forbidden" },
    });
    expect(JSON.stringify(missing)).not.toContain(api.appToken);
    api.appScopes.add("connections:write");

    // 429 rate limit carries Retry-After.
    api.rateLimitNext(4);
    const limited = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: api.appToken });
    expect(limited).toMatchObject({
      ok: false,
      error: { code: "rate-limited", retryAfterMs: 4000 },
    });
  });

  it("F-057/c2, F-057/c7: slackRefreshAppToken rotates via tooling.tokens.rotate and oauth.v2.access without leaking secrets", async () => {
    const api = await start();
    api.expireAppToken();
    const expired = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: api.appToken });
    expect(expired).toMatchObject({ ok: false, slackError: "token_expired", error: { code: "unauthorized" } });

    const rotated = await slackRefreshAppToken({ apiUrl: api.apiUrl, refreshToken: api.appRefreshToken });
    if (!rotated.ok) throw new Error(rotated.error.message);
    expect(rotated.value.appToken).toMatch(/^xapp-1-fake-/);
    expect(rotated.value.refreshToken).toMatch(/^xoxe-1-app-fake-/);
    expect(rotated.value.expiresInSeconds).toBe(43_200);
    expect(rotated.value.teamId).toBe(api.team.id);

    const openedAfterRotate = await slackOpenConnection({ apiUrl: api.apiUrl, appToken: rotated.value.appToken });
    expect(openedAfterRotate.ok).toBe(true);

    // Reusing the spent refresh token fails without leaking it.
    const reused = await slackRefreshAppToken({ apiUrl: api.apiUrl, refreshToken: api.appRefreshToken });
    expect(reused).toMatchObject({ ok: false, slackError: "invalid_refresh_token" });
    expect(JSON.stringify(reused)).not.toContain(api.appRefreshToken);

    // Also rotates through oauth.v2.access when OAuth client credentials are provided.
    const nextRefresh = rotated.value.refreshToken;
    if (nextRefresh === null) throw new Error("expected next app refresh token");
    const oauthRotated = await slackRefreshAppToken({
      apiUrl: api.apiUrl,
      clientId: api.clientId,
      clientSecret: api.clientSecret,
      refreshToken: nextRefresh,
    });
    if (!oauthRotated.ok) throw new Error(oauthRotated.error.message);
    expect(oauthRotated.value.appToken).toMatch(/^xapp-1-fake-/);
    expect(await slackOpenConnection({ apiUrl: api.apiUrl, appToken: oauthRotated.value.appToken })).toMatchObject({ ok: true });
  });

  it("F-168/c4: slackUserInfo and slackLookupByEmail surface isEmailConfirmed, guest, bot and Slack Connect outsider flags", async () => {
    const api = await start();
    const member = api.addUser({ email: "sam@acme.test", name: "sam", displayName: "Sam Rivera" });
    const outsider = api.addUser({
      email: "ext@partner.test",
      name: "ext",
      teamId: "T0PARTNER",
      isEmailConfirmed: false,
      isRestricted: true,
      isUltraRestricted: true,
      isStranger: true,
    });
    const bot = api.addUser({ email: "helper@acme.test", name: "helper-bot", isBot: true });

    const infoMember = await slackUserInfo({ apiUrl: api.apiUrl, token: api.token, userId: member.id });
    expect(infoMember).toMatchObject({
      ok: true,
      value: {
        id: member.id,
        teamId: api.team.id,
        displayName: "Sam Rivera",
        email: "sam@acme.test",
        isEmailConfirmed: true,
        isRestricted: false,
        isUltraRestricted: false,
        isStranger: false,
        isBot: false,
        deleted: false,
      },
    });

    const infoOutsider = await slackUserInfo({ apiUrl: api.apiUrl, token: api.token, userId: outsider.id });
    expect(infoOutsider).toMatchObject({
      ok: true,
      value: {
        id: outsider.id,
        teamId: "T0PARTNER",
        isEmailConfirmed: false,
        isRestricted: true,
        isUltraRestricted: true,
        isStranger: true,
      },
    });

    const lookupOutsider = await slackLookupByEmail({ apiUrl: api.apiUrl, token: api.token, email: "ext@partner.test" });
    expect(lookupOutsider).toMatchObject({
      ok: true,
      value: { isEmailConfirmed: false, isRestricted: true, isUltraRestricted: true, isStranger: true },
    });

    const infoBot = await slackUserInfo({ apiUrl: api.apiUrl, token: api.token, userId: bot.id });
    expect(infoBot).toMatchObject({ ok: true, value: { id: bot.id, isBot: true } });

    const missing = await slackUserInfo({ apiUrl: api.apiUrl, token: api.token, userId: "U0MISSING" });
    expect(missing).toMatchObject({ ok: false, slackError: "user_not_found", error: { code: "not-found" } });
  });

  it("F-171/c3: slackListChannels, slackChannelInfo and slackThreadReplies paginate, filter oldest and handle unlisted caps", async () => {
    const clock = manualClock(1_700_000_000_000);
    const api = await start({ clock });
    const sam = api.addUser({ email: "sam@acme.test" });
    const pub = api.addChannel({ id: "C0BACKEND", name: "backend" });
    const priv = api.addChannel({ id: "G0SEC", name: "security", isPrivate: true });
    const ext = api.addChannel({ id: "C0EXT", name: "partner", isExtShared: true });
    api.addChannel({ id: "C0OLD", name: "archived", isArchived: true });

    const page1 = await slackListChannels({ apiUrl: api.apiUrl, token: api.token, limit: 2, excludeArchived: true });
    if (!page1.ok) throw new Error(page1.error.message);
    expect(page1.value.channels).toHaveLength(2);
    expect(page1.value.nextCursor).not.toBeNull();

    const page2 = await slackListChannels({
      apiUrl: api.apiUrl,
      token: api.token,
      limit: 2,
      excludeArchived: true,
      cursor: page1.value.nextCursor ?? "",
    });
    if (!page2.ok) throw new Error(page2.error.message);
    expect(page2.value.channels).toHaveLength(1);
    expect(page2.value.nextCursor).toBeNull();

    const privInfo = await slackChannelInfo({ apiUrl: api.apiUrl, token: api.token, channel: priv.id });
    expect(privInfo).toMatchObject({
      ok: true,
      value: { id: priv.id, name: "security", isPrivate: true, isExtShared: false, isMember: true },
    });

    const extInfo = await slackChannelInfo({ apiUrl: api.apiUrl, token: api.token, channel: ext.id });
    expect(extInfo).toMatchObject({ ok: true, value: { id: ext.id, isExtShared: true, isPrivate: false } });

    const root = api.seedThreadMessage({ channel: pub.id, user: sam.id, text: "@ostra fix tests" });
    const timestamps = [root.ts];
    for (let i = 1; i <= 18; i += 1) {
      clock.advance(1000);
      const reply = api.seedThreadMessage({ channel: pub.id, user: sam.id, threadTs: root.ts, text: `follow-up ${String(i)}` });
      timestamps.push(reply.ts);
    }

    const allInternal = await slackThreadReplies({ apiUrl: api.apiUrl, token: api.token, channel: pub.id, ts: root.ts });
    if (!allInternal.ok) throw new Error(allInternal.error.message);
    expect(allInternal.value.messages).toHaveLength(19);
    expect(allInternal.value.hasMore).toBe(false);

    const oldest = timestamps[16];
    if (oldest === undefined) throw new Error("missing timestamp");
    const caughtUp = await slackThreadReplies({
      apiUrl: api.apiUrl,
      token: api.token,
      channel: pub.id,
      ts: root.ts,
      oldest,
    });
    if (!caughtUp.ok) throw new Error(caughtUp.error.message);
    expect(caughtUp.value.messages.map((m) => m.text)).toEqual(["follow-up 17", "follow-up 18"]);

    api.setRepliesMode("unlisted");
    const unlisted1 = await slackThreadReplies({ apiUrl: api.apiUrl, token: api.token, channel: pub.id, ts: root.ts, limit: 100 });
    if (!unlisted1.ok) throw new Error(unlisted1.error.message);
    expect(unlisted1.value.messages).toHaveLength(15);
    expect(unlisted1.value.hasMore).toBe(true);
    expect(unlisted1.value.nextCursor).not.toBeNull();

    const unlisted2 = await slackThreadReplies({
      apiUrl: api.apiUrl,
      token: api.token,
      channel: pub.id,
      ts: root.ts,
      cursor: unlisted1.value.nextCursor ?? "",
    });
    if (!unlisted2.ok) throw new Error(unlisted2.error.message);
    expect(unlisted2.value.messages).toHaveLength(4);
    expect(unlisted2.value.hasMore).toBe(false);
  });

  it("F-057/c6, F-169/c5: slackPostMessage, slackUpdateMessage and slackPostEphemeral support channels, threads, blocks and unfurls off", async () => {
    const api = await start();
    const sam = api.addUser({ email: "sam@acme.test" });
    const ch = api.addChannel({ id: "C0DEV", name: "dev" });

    const posted = await slackPostMessage(
      { apiUrl: api.apiUrl, token: api.token },
      {
        channel: ch.id,
        threadTs: "1700000000.000001",
        text: "Queued: Fix login test",
        blocks: [{ type: "section", text: { type: "mrkdwn", text: "*Queued*" } }],
      },
    );
    if (!posted.ok) throw new Error(posted.error.message);
    expect(api.messages()[0]).toMatchObject({
      channel: ch.id,
      threadTs: "1700000000.000001",
      mrkdwn: false,
      unfurlLinks: false,
      unfurlMedia: false,
    });

    const updated = await slackUpdateMessage(
      { apiUrl: api.apiUrl, token: api.token },
      {
        channel: ch.id,
        ts: posted.value.ts,
        text: "Working: Fix login test",
        blocks: [{ type: "section", text: { type: "mrkdwn", text: "*Working*" } }],
      },
    );
    expect(updated).toEqual({ ok: true, value: { channel: ch.id, ts: posted.value.ts } });
    expect(api.edits()).toHaveLength(1);

    const eph = await slackPostEphemeral(
      { apiUrl: api.apiUrl, token: api.token },
      {
        channel: ch.id,
        user: sam.id,
        threadTs: posted.value.ts,
        text: "Link your Slack account",
      },
    );
    expect(eph.ok).toBe(true);
    expect(api.ephemerals()).toMatchObject([{ channel: ch.id, user: sam.id, threadTs: posted.value.ts }]);
  });

  it("F-170/c4, F-170/c6: slackSetAgentSessionStatus and slackRenameAgentSession record sessions and detect free-workspace fallback errors", async () => {
    const api = await start();
    const ch = api.addChannel({ id: "C0DEV", name: "dev" });
    const threadTs = "1700000000.000010";

    for (const status of ["processing", "suspended", "active", "closed"] as const) {
      const res = await slackSetAgentSessionStatus({ apiUrl: api.apiUrl, token: api.token }, { channelId: ch.id, threadTs, status });
      expect(res).toEqual({ ok: true, value: undefined });
    }
    expect(api.agentSessionStatuses().map((s) => s.status)).toEqual(["processing", "suspended", "active", "closed"]);

    const renamed = await slackRenameAgentSession(
      { apiUrl: api.apiUrl, token: api.token },
      { channelId: ch.id, threadTs, title: "Fix flaky login test" },
    );
    expect(renamed).toEqual({ ok: true, value: undefined });
    expect(api.agentSessionRenames()).toMatchObject([{ channelId: ch.id, threadTs, title: "Fix flaky login test" }]);

    for (const code of ["feature_disabled", "missing_scope", "not_allowed_token_type"] as const) {
      api.setAgentSessionsError(code);
      const statusErr = await slackSetAgentSessionStatus(
        { apiUrl: api.apiUrl, token: api.token },
        { channelId: ch.id, threadTs, status: "processing" },
      );
      expect(statusErr.ok).toBe(false);
      if (!statusErr.ok) {
        expect(statusErr.slackError).toBe(code);
        expect(isSlackAgentSessionUnsupportedError(statusErr.slackError)).toBe(true);
      }

      const renameErr = await slackRenameAgentSession(
        { apiUrl: api.apiUrl, token: api.token },
        { channelId: ch.id, threadTs, title: "Fallback" },
      );
      expect(renameErr.ok).toBe(false);
      if (!renameErr.ok) {
        expect(renameErr.slackError).toBe(code);
        expect(isSlackAgentSessionUnsupportedError(renameErr.slackError)).toBe(true);
      }
    }

    expect(isSlackAgentSessionUnsupportedError("internal_error")).toBe(false);
    expect(isSlackAgentSessionUnsupportedError(null)).toBe(false);
  });

  it("F-168/c2: slackRequestUserAuth calls apps.user.connection.requestAuth and never leaks auth_url state on error", async () => {
    const api = await start();
    const stateSecret = "single-use-secret-state-998877";
    const authUrl = `https://ostra.example/account/slack/link?state=${stateSecret}`;

    const sent = await slackRequestUserAuth(
      { apiUrl: api.apiUrl, token: api.token },
      { userId: "U0SAM", authUrl, triggerId: "trig-connect-1" },
    );
    expect(sent).toEqual({ ok: true, value: undefined });
    expect(api.authRequests()).toMatchObject([{ userId: "U0SAM", authUrl, triggerId: "trig-connect-1" }]);

    api.failNext("internal_error");
    const failed = await slackRequestUserAuth({ apiUrl: api.apiUrl, token: api.token }, { userId: "U0SAM", authUrl });
    expect(failed).toMatchObject({ ok: false, slackError: "internal_error", error: { code: "unavailable" } });
    expect(JSON.stringify(failed)).not.toContain(stateSecret);
    expect(JSON.stringify(failed)).not.toContain(api.token);
  });

  it("F-172/c5: slackOpenView opens a modal within 3s trigger_id TTL and reports expired_trigger_id when stale or reused", async () => {
    const clock = manualClock(1_700_000_000_000);
    const api = await start({ clock });
    const view = renderAnswerModal({
      needsYouItemId: "ny_42",
      taskTitle: "Fix auth redirect",
      question: "Should unauthorized requests return 401 or 403?",
    });

    const triggerId = api.issueTriggerId({ userId: "U0SAM" });
    const opened = await slackOpenView({ apiUrl: api.apiUrl, token: api.token }, { triggerId, view });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.value.viewId).toMatch(/^V0FAKE/);
    }
    expect(api.views()).toHaveLength(1);

    // Reusing the trigger_id fails.
    const reused = await slackOpenView({ apiUrl: api.apiUrl, token: api.token }, { triggerId, view });
    expect(reused).toMatchObject({ ok: false, slackError: "expired_trigger_id", error: { code: "conflict" } });

    // Expired past 3 seconds fails.
    const staleTrigger = api.issueTriggerId({ userId: "U0SAM" });
    clock.advance(3001);
    const expired = await slackOpenView({ apiUrl: api.apiUrl, token: api.token }, { triggerId: staleTrigger, view });
    expect(expired).toMatchObject({ ok: false, slackError: "expired_trigger_id", error: { code: "conflict" } });
  });

  it("F-170/c3: per-workspace Tier 3 chat.update rate budget caps 20 active tasks at 50/min, enforces 3s per-task cooldown and isolates 429 Retry-After per workspace", () => {
    const clock = manualClock(1_700_000_000_000);
    const budget = createSlackUpdateRateBudget({ clock });
    const ws1 = slackBudgetKey("xoxb-workspace-one-secret");
    const ws2 = slackBudgetKey("xoxb-workspace-two-secret");

    expect(ws1).not.toContain("xoxb-workspace-one-secret");
    expect(ws1).not.toBe(ws2);

    // Per-task 3-second cooldown prevents rapid back-to-back updates on the same task.
    expect(budget.consume(ws1, "task-0")).toEqual({ go: true });
    expect(budget.consume(ws1, "task-0")).toEqual({ go: false, waitMs: 3000, reason: "task-cooldown" });
    clock.advance(2999);
    expect(budget.check(ws1, "task-0")).toEqual({ go: false, waitMs: 1, reason: "task-cooldown" });
    clock.advance(1);
    expect(budget.consume(ws1, "task-0")).toEqual({ go: true });

    // Simulate 20 concurrent active tasks attempting updates every 3 seconds across a minute:
    // total updates in any 60-second window must never exceed SLACK_TIER3_UPDATES_PER_MINUTE (50).
    let accepted = 2; // 2 already consumed above
    let throttledByWorkspace = 0;
    for (let tick = 1; tick <= 15; tick += 1) {
      clock.advance(3000);
      for (let t = 0; t < 20; t += 1) {
        const decision = budget.consume(ws1, `task-${String(t)}`);
        if (decision.go) {
          accepted += 1;
        } else if (decision.reason === "workspace-budget") {
          throttledByWorkspace += 1;
        }
      }
    }
    expect(accepted).toBe(SLACK_TIER3_UPDATES_PER_MINUTE);
    expect(throttledByWorkspace).toBeGreaterThan(0);
    expect(budget.stats(ws1)).toMatchObject({ usedInWindow: 50, remaining: 0 });

    // A 429 Retry-After blocks ws1 without affecting ws2.
    budget.recordRateLimit(ws1, 12_000);
    expect(budget.check(ws1, "task-fresh")).toEqual({ go: false, waitMs: 12_000, reason: "retry-after" });
    expect(budget.consume(ws2, "task-other-ws")).toEqual({ go: true });

    // Once the 60s sliding window and Retry-After elapse, ws1 recovers cleanly.
    clock.advance(60_000);
    expect(budget.stats(ws1)).toEqual({ usedInWindow: 0, remaining: 50, retryAfterMs: 0 });
    expect(budget.consume(ws1, "task-0")).toEqual({ go: true });
  });
});
