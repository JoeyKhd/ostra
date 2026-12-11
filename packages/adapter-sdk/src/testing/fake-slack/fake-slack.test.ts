import { createHmac } from "node:crypto";

import { memberIdSchema } from "@ostra/protocol";
import { afterEach, describe, expect, it } from "vitest";

import type { NotificationRecipient } from "../../notification/base.ts";
import { manualClock } from "../memory.ts";
import { signSlackRequest, startFakeSlack } from "./fake-slack.ts";
import type { FakeSlack, FakeSlackOptions } from "./fake-slack.ts";

// The fake Slack Web API and Socket Mode server's own cases (F-057, F-167..F-172; ticket 02):
// auth, user lookup and users.info, DM/channel/thread/ephemeral messaging, edits in place,
// conversations.list/info/replies (internal vs unlisted), views.open with 3s single-use
// trigger_id, agents.sessions.setStatus/rename with free-workspace fallback controls,
// apps.user.connection.requestAuth, apps.connections.open and app-token rotation, loopback
// RFC 6455 Socket Mode (hello, 10-connection cap, envelopes, acks, unacked redelivery,
// disconnect), HTTP HMAC signing, and the authorize page.

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const slack = async (options: FakeSlackOptions = {}): Promise<FakeSlack> => {
  const fake = await startFakeSlack(options);
  closers.push(fake.close);
  return fake;
};

const field = (body: unknown, name: string): unknown => (typeof body === "object" && body !== null ? Reflect.get(body, name) : undefined);

const post = (fake: FakeSlack, method: string, body: Readonly<Record<string, unknown>>, token = fake.token) =>
  fetch(`${fake.apiUrl}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const get = (fake: FakeSlack, method: string, query: Readonly<Record<string, string>>, token = fake.token) =>
  fetch(`${fake.apiUrl}/${method}?${new URLSearchParams(query).toString()}`, { headers: { authorization: `Bearer ${token}` } });

const oauth = (fake: FakeSlack, fields: Readonly<Record<string, string>>) =>
  fetch(`${fake.apiUrl}/oauth.v2.access`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });

const exchange = async (fake: FakeSlack, code: string): Promise<unknown> =>
  (await oauth(fake, { client_id: fake.clientId, client_secret: fake.clientSecret, code, redirect_uri: fake.redirectUrl })).json();

const openSocket = async (fake: FakeSlack, extraQuery = ""): Promise<{ readonly ws: WebSocket; readonly messages: unknown[]; readonly nextMessage: () => Promise<unknown> }> => {
  const opened: unknown = await (await post(fake, "apps.connections.open", {}, fake.appToken)).json();
  const wsUrl = field(opened, "url");
  if (typeof wsUrl !== "string") {
    throw new Error(`apps.connections.open did not return a url: ${JSON.stringify(opened)}`);
  }
  const messages: unknown[] = [];
  const waiters: ((message: unknown) => void)[] = [];
  const ws = new WebSocket(`${wsUrl}${extraQuery}`);
  ws.addEventListener("message", (event) => {
    const raw = typeof event.data === "string" ? event.data : "";
    const parsed: unknown = JSON.parse(raw);
    const waiter = waiters.shift();
    if (waiter !== undefined) {
      waiter(parsed);
    } else {
      messages.push(parsed);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => {
      resolve();
    });
    ws.addEventListener("error", () => {
      reject(new Error("WebSocket failed to connect"));
    });
  });
  closers.push(async () => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
      await new Promise<void>((resolve) => {
        ws.addEventListener("close", () => {
          resolve();
        });
        setTimeout(resolve, 250);
      });
    }
  });
  const nextMessage = (): Promise<unknown> => {
    const queued = messages.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("timed out waiting for WebSocket message"));
      }, 3000);
      waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  };
  return { ws, messages, nextMessage };
};

describe("the fake Slack Web API", () => {
  it("F-057/c8: NotificationRecipient accepts optional slackUserId without breaking callers that omit it", () => {
    const withoutSlack: NotificationRecipient = {
      memberId: memberIdSchema.parse("member-plain"),
      email: "plain@acme.test",
      trackerMention: "@plain",
    };
    const withSlack: NotificationRecipient = {
      memberId: memberIdSchema.parse("member-linked"),
      email: "linked@acme.test",
      trackerMention: null,
      slackUserId: "U0LINKED",
    };
    const withNullSlack: NotificationRecipient = {
      memberId: memberIdSchema.parse("member-unlinked"),
      email: "unlinked@acme.test",
      trackerMention: null,
      slackUserId: null,
    };
    expect(withoutSlack.slackUserId).toBeUndefined();
    expect(withSlack.slackUserId).toBe("U0LINKED");
    expect(withNullSlack.slackUserId).toBeNull();
  });

  it("F-057/c6: a post answers its D channel and ts, and a second post to the same user reuses it", async () => {
    const fake = await slack();
    const sam = fake.addUser({ email: "sam@acme.test", name: "sam" });

    const first: unknown = await (await post(fake, "chat.postMessage", { channel: sam.id, text: "one", mrkdwn: false, unfurl_links: false, unfurl_media: false })).json();
    expect(first).toMatchObject({ ok: true });
    const channel = field(first, "channel");
    const ts = field(first, "ts");
    expect(channel).toEqual(expect.stringMatching(/^D/));
    expect(ts).toEqual(expect.stringMatching(/^\d+\.\d{6}$/));

    const second: unknown = await (await post(fake, "chat.postMessage", { channel: sam.id, text: "two" })).json();
    expect(field(second, "channel")).toBe(channel);
    expect(field(second, "ts")).not.toBe(ts);
    expect(fake.messages()).toMatchObject([
      { channel, ts, text: "one", mrkdwn: false, unfurlLinks: false, unfurlMedia: false, id: `${String(channel)}:${String(ts)}` },
      { channel, text: "two", mrkdwn: true },
    ]);
    expect(fake.messages().map((message) => message.tokenDigest)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(fake.calls().filter((call) => call.method === "chat.postMessage")).toHaveLength(2);
    expect(fake.calls().every((call) => call.tokenDigest !== fake.token)).toBe(true);

    const byDm: unknown = await (await post(fake, "chat.postMessage", { channel, text: "three" })).json();
    expect(field(byDm, "channel")).toBe(channel);
  });

  it("F-057/c6: chat.update edits in place, refuses a U ID for a DM and another bot's message", async () => {
    const fake = await slack();
    const sam = fake.addUser({ email: "sam@acme.test" });
    const posted: unknown = await (await post(fake, "chat.postMessage", { channel: sam.id, text: "before" })).json();
    const channel = field(posted, "channel");
    const ts = field(posted, "ts");

    const edited: unknown = await (await post(fake, "chat.update", { channel, ts, text: "after" })).json();
    expect(edited).toMatchObject({ ok: true, channel, ts });
    expect(fake.messages().map((message) => message.text)).toEqual(["after"]);
    expect(fake.edits()).toMatchObject([{ id: `${String(channel)}:${String(ts)}`, text: "after" }]);

    const userAsChannel: unknown = await (await post(fake, "chat.update", { channel: sam.id, ts, text: "after" })).json();
    expect(userAsChannel).toMatchObject({ ok: false, error: "channel_not_found" });

    const other = fake.seedOtherBotMessage({ channel: String(channel), text: "another bot's" });
    const foreign: unknown = await (await post(fake, "chat.update", { channel, ts: other.ts, text: "mine now" })).json();
    expect(foreign).toMatchObject({ ok: false, error: "cant_update_message" });

    const gone: unknown = await (await post(fake, "chat.update", { channel, ts: "1.000001", text: "gone" })).json();
    expect(gone).toMatchObject({ ok: false, error: "message_not_found" });
  });

  it("F-057/c6: chat.postMessage, chat.update and chat.postEphemeral support channels, threads and blocks", async () => {
    const fake = await slack();
    const sam = fake.addUser({ email: "sam@acme.test" });
    const backend = fake.addChannel({ id: "C0BACKEND", name: "backend" });
    const secret = fake.addChannel({ id: "G0SECRET", name: "secret", isPrivate: true });
    const unjoined = fake.addChannel({ id: "C0OTHER", name: "other", isMember: false });

    const root: unknown = await (
      await post(fake, "chat.postMessage", {
        channel: backend.id,
        text: "Queued",
        thread_ts: "1700000000.000001",
        blocks: [{ type: "section", text: { type: "mrkdwn", text: "*Queued*" } }],
        unfurl_links: false,
        unfurl_media: false,
      })
    ).json();
    expect(root).toMatchObject({ ok: true, channel: backend.id });
    const rootTs = String(field(root, "ts"));
    expect(fake.messages()[0]).toMatchObject({
      channel: backend.id,
      threadTs: "1700000000.000001",
      blocks: [{ type: "section" }],
      unfurlLinks: false,
      unfurlMedia: false,
    });

    const updatedBlocks = [{ type: "section", text: { type: "mrkdwn", text: "*Working*" } }];
    const edited: unknown = await (
      await post(fake, "chat.update", { channel: backend.id, ts: rootTs, text: "Working", blocks: updatedBlocks })
    ).json();
    expect(edited).toMatchObject({ ok: true, channel: backend.id, ts: rootTs, text: "Working" });
    expect(fake.messages()[0]?.blocks).toEqual(updatedBlocks);
    expect(fake.edits()[0]?.blocks).toEqual(updatedBlocks);

    const privPost: unknown = await (await post(fake, "chat.postMessage", { channel: secret.id, text: "private ok" })).json();
    expect(privPost).toMatchObject({ ok: true, channel: secret.id });

    const notIn: unknown = await (await post(fake, "chat.postMessage", { channel: unjoined.id, text: "nope" })).json();
    expect(notIn).toMatchObject({ ok: false, error: "not_in_channel" });

    const eph: unknown = await (
      await post(fake, "chat.postEphemeral", {
        channel: backend.id,
        user: sam.id,
        thread_ts: rootTs,
        text: "Link your Slack account",
        blocks: [{ type: "actions", elements: [] }],
      })
    ).json();
    expect(eph).toMatchObject({ ok: true });
    expect(field(eph, "message_ts")).toEqual(expect.stringMatching(/^\d+\.\d{6}$/));
    expect(fake.ephemerals()).toMatchObject([
      { channel: backend.id, user: sam.id, threadTs: rootTs, text: "Link your Slack account", blocks: [{ type: "actions" }] },
    ]);

    const badEph: unknown = await (await post(fake, "chat.postEphemeral", { channel: backend.id, user: "U0MISSING", text: "nope" })).json();
    expect(badEph).toMatchObject({ ok: false, error: "user_not_in_channel" });
  });

  it("F-057/c5: a known address resolves with confirmation and guest flags; users.info serves GET and POST", async () => {
    const fake = await slack();
    const sam = fake.addUser({ email: "sam@acme.test", name: "sam", displayName: "Sam Dev" });
    const guest = fake.addUser({
      email: "guest@partner.test",
      name: "guest",
      teamId: "T0PARTNER",
      isEmailConfirmed: false,
      isRestricted: true,
      isUltraRestricted: true,
      isStranger: true,
    });

    const known: unknown = await (await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).json();
    expect(known).toMatchObject({
      ok: true,
      user: {
        id: sam.id,
        team_id: fake.team.id,
        name: "sam",
        deleted: false,
        is_bot: false,
        is_email_confirmed: true,
        is_restricted: false,
        is_ultra_restricted: false,
        is_stranger: false,
        profile: { email: "sam@acme.test", display_name: "Sam Dev" },
      },
    });

    const guestInfoGet: unknown = await (await get(fake, "users.info", { user: guest.id })).json();
    expect(guestInfoGet).toMatchObject({
      ok: true,
      user: {
        id: guest.id,
        team_id: "T0PARTNER",
        is_email_confirmed: false,
        is_restricted: true,
        is_ultra_restricted: true,
        is_stranger: true,
        profile: { email: "guest@partner.test" },
      },
    });

    const guestInfoPost: unknown = await (await post(fake, "users.info", { user: guest.id })).json();
    expect(guestInfoPost).toMatchObject({ ok: true, user: { id: guest.id, is_stranger: true } });

    const missingInfo: unknown = await (await get(fake, "users.info", { user: "U0NOPE" })).json();
    expect(missingInfo).toMatchObject({ ok: false, error: "user_not_found" });

    fake.scopes.delete("users:read.email");
    const noEmailInfo: unknown = await (await get(fake, "users.info", { user: sam.id })).json();
    expect(noEmailInfo).toMatchObject({ ok: true, user: { id: sam.id } });
    const userPayload = field(noEmailInfo, "user");
    const profilePayload = field(userPayload, "profile");
    expect(field(profilePayload, "email")).toBeUndefined();

    fake.scopes.add("users:read.email");
    fake.scopes.delete("users:read");
    const noReadInfo: unknown = await (await get(fake, "users.info", { user: sam.id })).json();
    expect(noReadInfo).toMatchObject({ ok: false, error: "missing_scope", needed: "users:read" });
    fake.scopes.add("users:read");

    const unknown: unknown = await (await get(fake, "users.lookupByEmail", { email: "nobody@acme.test" })).json();
    expect(unknown).toMatchObject({ ok: false, error: "users_not_found" });

    fake.deactivateUser("sam@acme.test");
    const deactivated: unknown = await (await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).json();
    expect(deactivated).toMatchObject({ ok: false, error: "account_inactive" });
    const deactivatedInfo: unknown = await (await get(fake, "users.info", { user: sam.id })).json();
    expect(deactivatedInfo).toMatchObject({ ok: true, user: { id: sam.id, deleted: true } });

    fake.removeUser("sam@acme.test");
    const removed: unknown = await (await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).json();
    expect(removed).toMatchObject({ ok: false, error: "users_not_found" });

    fake.scopes.delete("users:read.email");
    const unscoped: unknown = await (await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).json();
    expect(unscoped).toMatchObject({ ok: false, error: "missing_scope" });

    fake.scopes.add("users:read.email");
    fake.setCustomBotUser(true);
    const custom: unknown = await (await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).json();
    expect(custom).toMatchObject({ ok: false, error: "not_allowed_token_type", warning: "custom bot users cannot use this method" });
  });

  it("F-167/c1: apps.connections.open requires Authorization Bearer xapp token, checks connections:write, and supports rotation", async () => {
    const fake = await slack();

    // Body token alone must be refused (Authorization header only per Slack docs).
    const bodyTokenOnly: unknown = await (
      await fetch(`${fake.apiUrl}/apps.connections.open`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: fake.appToken }),
      })
    ).json();
    expect(bodyTokenOnly).toMatchObject({ ok: false, error: "not_authed" });

    // Bot token must be refused.
    const withBotToken: unknown = await (await post(fake, "apps.connections.open", {}, fake.token)).json();
    expect(withBotToken).toMatchObject({ ok: false, error: "not_allowed_token_type" });

    // Wrong app token is invalid_auth.
    const badAppToken: unknown = await (await post(fake, "apps.connections.open", {}, "xapp-wrong")).json();
    expect(badAppToken).toMatchObject({ ok: false, error: "invalid_auth" });

    // Missing connections:write scope.
    fake.appScopes.delete("connections:write");
    const missingScope: unknown = await (await post(fake, "apps.connections.open", {}, fake.appToken)).json();
    expect(missingScope).toMatchObject({ ok: false, error: "missing_scope", needed: "connections:write" });
    fake.appScopes.add("connections:write");

    // 429 rate limit.
    fake.rateLimitNext(4);
    const limited = await post(fake, "apps.connections.open", {}, fake.appToken);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("4");

    // Valid call returns ws://127.0.0.1:<port>/socket?ticket=...
    const opened: unknown = await (await post(fake, "apps.connections.open", {}, fake.appToken)).json();
    expect(opened).toMatchObject({ ok: true });
    expect(field(opened, "url")).toEqual(expect.stringMatching(/^ws:\/\/127\.0\.0\.1:\d+\/socket\?ticket=ticket-/));

    // Expire app token → token_expired; rotate via tooling.tokens.rotate → new app token works; reuse fails.
    fake.expireAppToken();
    const expired: unknown = await (await post(fake, "apps.connections.open", {}, fake.appToken)).json();
    expect(expired).toMatchObject({ ok: false, error: "token_expired" });

    const rotated: unknown = await (
      await fetch(`${fake.apiUrl}/tooling.tokens.rotate`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ refresh_token: fake.appRefreshToken }).toString(),
      })
    ).json();
    expect(rotated).toMatchObject({ ok: true });
    expect(field(rotated, "token")).toEqual(expect.stringMatching(/^xapp-1-fake-/));
    expect(field(rotated, "refresh_token")).toEqual(expect.stringMatching(/^xoxe-1-app-fake-/));
    const newAppToken = String(field(rotated, "token"));
    const nextAppRefresh = String(field(rotated, "refresh_token"));

    const afterRotate: unknown = await (await post(fake, "apps.connections.open", {}, newAppToken)).json();
    expect(afterRotate).toMatchObject({ ok: true });

    const reused: unknown = await (
      await fetch(`${fake.apiUrl}/tooling.tokens.rotate`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ refresh_token: fake.appRefreshToken }).toString(),
      })
    ).json();
    expect(reused).toMatchObject({ ok: false, error: "invalid_refresh_token" });

    // Rotating app-level refresh token also works via oauth.v2.access refresh grant.
    const oauthRotated: unknown = await (
      await oauth(fake, {
        client_id: fake.clientId,
        client_secret: fake.clientSecret,
        grant_type: "refresh_token",
        refresh_token: nextAppRefresh,
      })
    ).json();
    expect(oauthRotated).toMatchObject({ ok: true, token_type: "app" });
    expect(field(oauthRotated, "access_token")).toEqual(expect.stringMatching(/^xapp-1-fake-/));
    const openedViaOauth: unknown = await (await post(fake, "apps.connections.open", {}, String(field(oauthRotated, "access_token")))).json();
    expect(openedViaOauth).toMatchObject({ ok: true });
  });

  it("F-167/c3: Socket Mode WS server sends hello, delivers events/interactive envelopes, tracks acks, redelivers unacked and enforces 10-connection cap", async () => {
    const fake = await slack();

    const first = await openSocket(fake);
    const hello1 = await first.nextMessage();
    expect(hello1).toMatchObject({
      type: "hello",
      num_connections: 1,
      debug_info: { approximate_connection_time: 3600 },
      connection_info: { app_id: fake.appId },
    });

    const second = await openSocket(fake, "&debug_reconnects=true");
    const hello2 = await second.nextMessage();
    expect(hello2).toMatchObject({
      type: "hello",
      num_connections: 2,
      debug_info: { approximate_connection_time: 360 },
    });
    expect(fake.socketConnections()).toHaveLength(2);
    const conn1Id = fake.socketConnections()[0]?.id;
    const conn2Id = fake.socketConnections()[1]?.id;
    expect(conn1Id).toBeDefined();
    expect(conn2Id).toBeDefined();
    if (conn1Id === undefined || conn2Id === undefined) return;

    // Push an events_api envelope with a payload > 126 bytes (exercises 16-bit RFC 6455 frame length) and ack it.
    const longText = `fix ${"a".repeat(250)}`;
    const pushedEvent = fake.pushEvent(
      { event_id: "Ev01", event: { type: "app_mention", text: longText } },
      { connectionId: conn1Id },
    );
    const receivedEvent = await first.nextMessage();
    expect(receivedEvent).toMatchObject({
      envelope_id: pushedEvent.envelopeId,
      type: "events_api",
      payload: { event_id: "Ev01", event: { type: "app_mention", text: longText } },
    });
    expect(fake.unackedEnvelopes()).toHaveLength(1);

    first.ws.send(JSON.stringify({ envelope_id: pushedEvent.envelopeId }));
    const ack = await fake.waitForSocketAck(pushedEvent.envelopeId);
    expect(ack).toMatchObject({ envelopeId: pushedEvent.envelopeId, connectionId: conn1Id });
    expect(fake.unackedEnvelopes()).toHaveLength(0);

    // Already acked envelope is not redelivered.
    expect(fake.redeliverUnacked(pushedEvent.envelopeId)).toMatchObject({ delivered: false });

    // Push an interactive envelope on conn1, leave unacked, then redeliver onto conn2.
    const pushedInteractive = fake.pushInteractive(
      { type: "block_actions", trigger_id: "trig-interactive-1", user: { id: "U0SAM" } },
      { connectionId: conn1Id },
    );
    const initialInteractive = await first.nextMessage();
    expect(initialInteractive).toMatchObject({ envelope_id: pushedInteractive.envelopeId, type: "interactive" });

    const redelivered = fake.redeliverUnacked(pushedInteractive.envelopeId);
    expect(redelivered).toEqual({ delivered: true, connectionId: conn2Id, retryAttempt: 1 });
    const retriedInteractive = await second.nextMessage();
    expect(retriedInteractive).toMatchObject({ envelope_id: pushedInteractive.envelopeId, type: "interactive" });

    second.ws.send(JSON.stringify({ envelope_id: pushedInteractive.envelopeId, payload: { text: "ok" } }));
    const ack2 = await fake.waitForSocketAck(pushedInteractive.envelopeId);
    expect(ack2).toMatchObject({ envelopeId: pushedInteractive.envelopeId, connectionId: conn2Id, payload: { text: "ok" } });

    // Disconnect signals: warning, refresh_requested, link_disabled.
    expect(fake.pushDisconnect("warning", { connectionId: conn1Id })).toBe(true);
    expect(await first.nextMessage()).toMatchObject({ type: "disconnect", reason: "warning" });

    expect(fake.pushDisconnect("refresh_requested", { connectionId: conn1Id })).toBe(true);
    expect(await first.nextMessage()).toMatchObject({ type: "disconnect", reason: "refresh_requested" });

    expect(fake.pushDisconnect("link_disabled", { connectionId: conn2Id, close: true })).toBe(true);
    expect(await second.nextMessage()).toMatchObject({ type: "disconnect", reason: "link_disabled" });

    // Enforce Slack's 10-connection cap per app.
    const capFake = await slack();
    for (let i = 0; i < 10; i += 1) {
      const opened = await openSocket(capFake);
      await opened.nextMessage();
    }
    expect(capFake.socketConnections()).toHaveLength(10);
    await expect(openSocket(capFake)).rejects.toThrow();
    expect(capFake.socketRejectedCount()).toBe(1);
  });

  it("F-167/c4: signSlackRequest produces Slack v0 HMAC-SHA256 signature and timestamp headers", () => {
    const rawBody = JSON.stringify({ type: "url_verification", challenge: "abc123" });
    const secret = "8f742231b10e8888abcd99yyyzzz85a5";
    const ts = 1700000123;
    const headers = signSlackRequest(rawBody, secret, ts);
    const expected = `v0=${createHmac("sha256", secret).update(`v0:${String(ts)}:${rawBody}`).digest("hex")}`;
    expect(headers).toEqual({
      "X-Slack-Signature": expected,
      "X-Slack-Request-Timestamp": String(ts),
    });
    const fromBytes = signSlackRequest(Buffer.from(rawBody, "utf8"), secret, ts);
    expect(fromBytes).toEqual(headers);
  });

  it("F-167/c6, F-171/c3: conversations.list, conversations.info and conversations.replies paginate, filter oldest and support internal vs unlisted caps", async () => {
    const clock = manualClock(1_700_000_000_000);
    const fake = await slack({ clock });
    const sam = fake.addUser({ email: "sam@acme.test" });
    const pub = fake.addChannel({ id: "C0PUB", name: "backend" });
    const priv = fake.addChannel({ id: "G0PRIV", name: "security", isPrivate: true });
    const ext = fake.addChannel({ id: "C0EXT", name: "partner-shared", isExtShared: true });
    fake.addChannel({ id: "C0ARCH", name: "old", isArchived: true });

    const listAll: unknown = await (
      await get(fake, "conversations.list", { types: "public_channel,private_channel", exclude_archived: "true", limit: "2" })
    ).json();
    expect(listAll).toMatchObject({ ok: true });
    const page1 = field(listAll, "channels");
    expect(Array.isArray(page1) ? page1 : []).toHaveLength(2);
    const meta1 = field(listAll, "response_metadata");
    const nextCursor = String(field(meta1, "next_cursor"));
    expect(nextCursor).not.toBe("");

    const listPage2: unknown = await (
      await post(fake, "conversations.list", { types: "public_channel,private_channel", exclude_archived: true, limit: 2, cursor: nextCursor })
    ).json();
    expect(listPage2).toMatchObject({ ok: true, response_metadata: { next_cursor: "" } });
    const page2 = field(listPage2, "channels");
    expect(Array.isArray(page2) ? page2 : []).toHaveLength(1);

    const infoPriv: unknown = await (await get(fake, "conversations.info", { channel: priv.id })).json();
    expect(infoPriv).toMatchObject({ ok: true, channel: { id: priv.id, name: "security", is_private: true, is_ext_shared: false, is_member: true } });

    const infoExt: unknown = await (await post(fake, "conversations.info", { channel: ext.id })).json();
    expect(infoExt).toMatchObject({ ok: true, channel: { id: ext.id, is_ext_shared: true, is_private: false } });

    // Seed 20 messages in a thread to test oldest filtering, pagination, and internal (1000) vs unlisted (15).
    const root = fake.seedThreadMessage({ channel: pub.id, user: sam.id, text: "@ostra fix bug" });
    const seededTs: string[] = [root.ts];
    for (let i = 1; i <= 19; i += 1) {
      clock.advance(1000);
      const reply = fake.seedThreadMessage({ channel: pub.id, user: sam.id, threadTs: root.ts, text: `reply ${String(i)}` });
      seededTs.push(reply.ts);
    }

    // Internal mode returns all 20 in one page (limit cap = 1000).
    const internalRes: unknown = await (await get(fake, "conversations.replies", { channel: pub.id, ts: root.ts })).json();
    const internalMessages = field(internalRes, "messages");
    expect(Array.isArray(internalMessages) ? internalMessages : []).toHaveLength(20);
    expect(field(internalRes, "has_more")).toBe(false);

    // Filter with `oldest` returns strictly newer messages.
    const oldestTs = seededTs[17];
    if (oldestTs === undefined) throw new Error("missing seeded ts");
    const newerRes: unknown = await (await get(fake, "conversations.replies", { channel: pub.id, ts: root.ts, oldest: oldestTs })).json();
    const newerMessages = field(newerRes, "messages");
    expect(Array.isArray(newerMessages) ? newerMessages : []).toHaveLength(2);

    // Unlisted mode caps page size to 15 and paginates the remaining 5.
    fake.setRepliesMode("unlisted");
    const unlisted1: unknown = await (await get(fake, "conversations.replies", { channel: pub.id, ts: root.ts, limit: "100" })).json();
    const unlistedPage1 = field(unlisted1, "messages");
    expect(Array.isArray(unlistedPage1) ? unlistedPage1 : []).toHaveLength(15);
    expect(field(unlisted1, "has_more")).toBe(true);
    const cursor1 = String(field(field(unlisted1, "response_metadata"), "next_cursor"));

    const unlisted2: unknown = await (await post(fake, "conversations.replies", { channel: pub.id, ts: root.ts, cursor: cursor1 })).json();
    const unlistedPage2 = field(unlisted2, "messages");
    expect(Array.isArray(unlistedPage2) ? unlistedPage2 : []).toHaveLength(5);
    expect(field(unlisted2, "has_more")).toBe(false);

    // Unlisted Tier 1 rate limit control returns 429 on second call within window.
    fake.setRepliesMode("unlisted", { enforceTier1RateLimit: true, retryAfterSeconds: 60 });
    expect((await get(fake, "conversations.replies", { channel: pub.id, ts: root.ts })).status).toBe(200);
    const tier1Limited = await get(fake, "conversations.replies", { channel: pub.id, ts: root.ts });
    expect(tier1Limited.status).toBe(429);
    expect(tier1Limited.headers.get("retry-after")).toBe("60");
  });

  it("F-172/c5: views.open validates single-use trigger_id with injectable 3-second TTL and records opened modals", async () => {
    const clock = manualClock(1_700_000_000_000);
    const fake = await slack({ clock });

    const validTrigger = fake.issueTriggerId({ userId: "U0SAM" });
    const modal = { type: "modal", callback_id: "needs_you_answer", title: { type: "plain_text", text: "Answer" }, blocks: [] };
    const opened: unknown = await (await post(fake, "views.open", { trigger_id: validTrigger, view: modal })).json();
    expect(opened).toMatchObject({ ok: true, view: { callback_id: "needs_you_answer" } });
    expect(field(field(opened, "view"), "id")).toEqual(expect.stringMatching(/^V0FAKE/));
    expect(fake.views()).toHaveLength(1);
    expect(fake.views()[0]).toMatchObject({ triggerId: validTrigger, view: modal });

    // Reusing the same trigger_id fails.
    const reused: unknown = await (await post(fake, "views.open", { trigger_id: validTrigger, view: modal })).json();
    expect(reused).toMatchObject({ ok: false, error: "expired_trigger_id" });

    // Advancing clock past 3,000 ms expires a fresh trigger_id.
    const expiringTrigger = fake.issueTriggerId();
    clock.advance(3001);
    const expired: unknown = await (await post(fake, "views.open", { trigger_id: expiringTrigger, view: modal })).json();
    expect(expired).toMatchObject({ ok: false, error: "expired_trigger_id" });

    // A trigger_id pushed via pushInteractive is auto-registered and accepted within 3s.
    const ws = await openSocket(fake);
    await ws.nextMessage();
    fake.pushInteractive({ type: "block_actions", trigger_id: "trig-from-ws", user: { id: "U0SAM" } });
    await ws.nextMessage();
    const fromWs: unknown = await (await post(fake, "views.open", { trigger_id: "trig-from-ws", view: modal })).json();
    expect(fromWs).toMatchObject({ ok: true });
    expect(fake.views()).toHaveLength(2);
  });

  it("F-170/c4, F-170/c5, F-170/c6: agents.sessions.setStatus and rename record state, support free-workspace error switches, and Socket Mode delivers agent_session_stopped", async () => {
    const fake = await slack();
    const ch = fake.addChannel({ id: "C0DEV", name: "dev" });
    const threadTs = "1700000001.000001";

    for (const status of ["processing", "suspended", "active", "closed"] as const) {
      const res: unknown = await (
        await post(fake, "agents.sessions.setStatus", { channel_id: ch.id, thread_ts: threadTs, status })
      ).json();
      expect(res).toMatchObject({ ok: true });
    }
    expect(fake.agentSessionStatuses().map((entry) => entry.status)).toEqual(["processing", "suspended", "active", "closed"]);

    const renamed: unknown = await (
      await post(fake, "agents.sessions.rename", { channel_id: ch.id, thread_ts: threadTs, title: "Fix flaky login test" })
    ).json();
    expect(renamed).toMatchObject({ ok: true });
    expect(fake.agentSessionRenames()).toMatchObject([{ channelId: ch.id, threadTs, title: "Fix flaky login test" }]);

    // Free-workspace / scope / token-type fallback controls.
    for (const errCode of ["feature_disabled", "missing_scope", "not_allowed_token_type"] as const) {
      fake.setAgentSessionsError(errCode);
      expect(
        await (await post(fake, "agents.sessions.setStatus", { channel_id: ch.id, thread_ts: threadTs, status: "processing" })).json(),
      ).toMatchObject({ ok: false, error: errCode });
      expect(
        await (await post(fake, "agents.sessions.rename", { channel_id: ch.id, thread_ts: threadTs, title: "Fallback" })).json(),
      ).toMatchObject({ ok: false, error: errCode });
    }
    fake.setAgentSessionsError(null);
    expect(
      await (await post(fake, "agents.sessions.setStatus", { channel_id: ch.id, thread_ts: threadTs, status: "closed" })).json(),
    ).toMatchObject({ ok: true });

    // agent_session_stopped event over Socket Mode.
    const ws = await openSocket(fake);
    await ws.nextMessage();
    const pushed = fake.pushEvent({
      event_id: "EvStop1",
      event: { type: "agent_session_stopped", channel: ch.id, thread_ts: threadTs, user: "U0SAM" },
    });
    const received = await ws.nextMessage();
    expect(received).toMatchObject({
      envelope_id: pushed.envelopeId,
      type: "events_api",
      payload: { event: { type: "agent_session_stopped", channel: ch.id, thread_ts: threadTs } },
    });
    ws.ws.send(JSON.stringify({ envelope_id: pushed.envelopeId }));
    await fake.waitForSocketAck(pushed.envelopeId);
  });

  it("F-168/c2: apps.user.connection.requestAuth records user_id and auth_url", async () => {
    const fake = await slack();
    const authUrl = "https://ostra.example/account/slack/link?state=signed-once";
    const res: unknown = await (
      await post(fake, "apps.user.connection.requestAuth", { user_id: "U0SAM", auth_url: authUrl, trigger_id: "trig-auth" })
    ).json();
    expect(res).toMatchObject({ ok: true });
    expect(fake.authRequests()).toMatchObject([{ userId: "U0SAM", authUrl, triggerId: "trig-auth" }]);

    const missing: unknown = await (await post(fake, "apps.user.connection.requestAuth", { user_id: "U0SAM" })).json();
    expect(missing).toMatchObject({ ok: false, error: "missing_argument", arg: "auth_url" });
  });

  it("F-057/c7: a 429 answers with the Retry-After given, and the next call succeeds", async () => {
    const fake = await slack();
    const sam = fake.addUser({ email: "sam@acme.test" });

    fake.rateLimitNext(3);
    const limitedLookup = await get(fake, "users.lookupByEmail", { email: "sam@acme.test" });
    expect(limitedLookup.status).toBe(429);
    expect(limitedLookup.headers.get("retry-after")).toBe("3");
    expect(await limitedLookup.json()).toMatchObject({ ok: false, error: "ratelimited" });
    expect((await get(fake, "users.lookupByEmail", { email: "sam@acme.test" })).status).toBe(200);

    fake.rateLimitNext(5);
    const limitedPost = await post(fake, "chat.postMessage", { channel: sam.id, text: "later" });
    expect(limitedPost.status).toBe(429);
    expect(limitedPost.headers.get("retry-after")).toBe("5");
    expect((await post(fake, "chat.postMessage", { channel: sam.id, text: "now" })).status).toBe(200);
    expect(fake.messages().map((message) => message.text)).toEqual(["now"]);
  });

  it("F-057/c7: expireToken answers token_expired; a refresh answers a new token and refresh token, and refuses the old one", async () => {
    const fake = await slack({ scopes: ["chat:write", "users:read.email"] });
    fake.rotate(true);
    const code = fake.issueCode();
    const first: unknown = await exchange(fake, code);
    expect(first).toMatchObject({
      ok: true,
      access_token: fake.token,
      token_type: "bot",
      app_id: fake.appId,
      bot_user_id: fake.bot.userId,
      expires_in: 43_200,
      scope: "chat:write,users:read.email",
      team: { name: fake.team.name, id: fake.team.id },
    });
    const refreshToken = field(first, "refresh_token");
    expect(refreshToken).toEqual(expect.stringMatching(/^xoxe-1-fake-/));

    fake.expireToken();
    const expired: unknown = await (await post(fake, "auth.test", {})).json();
    expect(expired).toMatchObject({ ok: false, error: "token_expired" });

    const refreshed: unknown = await (
      await oauth(fake, { client_id: fake.clientId, client_secret: fake.clientSecret, grant_type: "refresh_token", refresh_token: String(refreshToken) })
    ).json();
    expect(refreshed).toMatchObject({ ok: true, expires_in: 43_200 });
    const accessToken = field(refreshed, "access_token");
    const nextRefresh = field(refreshed, "refresh_token");
    expect(accessToken).not.toBe(fake.token);
    expect(nextRefresh).not.toBe(refreshToken);

    const fresh: unknown = await (await post(fake, "auth.test", {}, String(accessToken))).json();
    expect(fresh).toMatchObject({ ok: true, team: fake.team.name, team_id: fake.team.id, user: fake.bot.name, user_id: fake.bot.userId, bot_id: fake.bot.id });

    const reused: unknown = await (
      await oauth(fake, { client_id: fake.clientId, client_secret: fake.clientSecret, grant_type: "refresh_token", refresh_token: String(refreshToken) })
    ).json();
    expect(reused).toMatchObject({ ok: false, error: "invalid_refresh_token" });
  });

  it("auth.test answers the bot, refuses a bad token and an inactive workspace, and oauth refuses bad inputs", async () => {
    const fake = await slack();
    const good: unknown = await (await post(fake, "auth.test", {})).json();
    expect(good).toMatchObject({ ok: true, team: fake.team.name, team_id: fake.team.id, user: fake.bot.name, user_id: fake.bot.userId, bot_id: fake.bot.id });

    const bad: unknown = await (await post(fake, "auth.test", {}, "xoxb-wrong")).json();
    expect(bad).toMatchObject({ ok: false, error: "invalid_auth" });

    fake.failNext("internal_error");
    const failed: unknown = await (await post(fake, "auth.test", {})).json();
    expect(failed).toMatchObject({ ok: false, error: "internal_error" });
    const recovered: unknown = await (await post(fake, "auth.test", {})).json();
    expect(recovered).toMatchObject({ ok: true });

    fake.deactivateWorkspace();
    const inactive: unknown = await (await post(fake, "auth.test", {})).json();
    expect(inactive).toMatchObject({ ok: false, error: "account_inactive" });

    const other = await slack({ redirectUrl: "https://example.test/api/slack/callback" });
    const badSecret: unknown = await (await oauth(other, { client_id: other.clientId, client_secret: "wrong", code: other.issueCode() })).json();
    expect(badSecret).toMatchObject({ ok: false, error: "bad_client_secret" });
    const badCode: unknown = await (await oauth(other, { client_id: other.clientId, client_secret: other.clientSecret, code: "nope" })).json();
    expect(badCode).toMatchObject({ ok: false, error: "invalid_code" });
    const badRedirect: unknown = await (
      await oauth(other, { client_id: other.clientId, client_secret: other.clientSecret, code: other.issueCode(), redirect_uri: "https://wrong.test/callback" })
    ).json();
    expect(badRedirect).toMatchObject({ ok: false, error: "bad_redirect_uri" });
  });

  it("chat.postMessage refuses an unknown user and a missing scope, and cuts text past 40,000", async () => {
    const fake = await slack();
    const unknown: unknown = await (await post(fake, "chat.postMessage", { channel: "U0UNKNOWN", text: "hello" })).json();
    expect(unknown).toMatchObject({ ok: false, error: "channel_not_found" });

    fake.scopes.delete("chat:write");
    const sam = fake.addUser({ email: "sam@acme.test" });
    const unscoped: unknown = await (await post(fake, "chat.postMessage", { channel: sam.id, text: "hello" })).json();
    expect(unscoped).toMatchObject({ ok: false, error: "missing_scope" });

    fake.scopes.add("chat:write");
    const tooLong: unknown = await (await post(fake, "chat.postMessage", { channel: sam.id, text: "x".repeat(40_001) })).json();
    expect(tooLong).toMatchObject({ ok: false, error: "msg_too_long", warning: "message_truncated" });
    expect(fake.messages()).toEqual([]);
  });

  it("the authorize page checks the client ID, carries the state, redirects with a code, or denies", async () => {
    const fake = await slack({ redirectUrl: "https://panel.test/api/slack/callback" });

    const wrong = await fetch(`${fake.authorizeUrl}?client_id=other&state=abc`);
    expect(wrong.status).toBe(400);

    const consent = await fetch(`${fake.authorizeUrl}?client_id=${fake.clientId}&state=abc&redirect_uri=${encodeURIComponent(fake.redirectUrl)}`, { redirect: "manual" });
    expect(consent.status).toBe(302);
    const location = new URL(consent.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(fake.redirectUrl);
    expect(location.searchParams.get("state")).toBe("abc");
    expect(location.searchParams.get("code")).toEqual(expect.stringMatching(/^code-/));

    const exchanged: unknown = await exchange(fake, location.searchParams.get("code") ?? "");
    expect(exchanged).toMatchObject({ ok: true, token_type: "bot" });
    expect(field(exchanged, "refresh_token")).toBeUndefined();

    fake.denyNextAuthorize();
    const denied = await fetch(`${fake.authorizeUrl}?client_id=${fake.clientId}&state=def`, { redirect: "manual" });
    const deniedTarget = new URL(denied.headers.get("location") ?? "");
    expect(deniedTarget.searchParams.get("error")).toBe("access_denied");
    expect(deniedTarget.searchParams.get("state")).toBe("def");
  });

  it("opens one loopback port and closes it", async () => {
    const fake = await startFakeSlack();
    expect(new URL(fake.url).hostname).toBe("127.0.0.1");
    expect(fake.apiUrl).toBe(`${fake.url}/api`);
    expect(fake.wsUrl).toBe(`ws://127.0.0.1:${new URL(fake.url).port}/socket`);
    await fake.close();
    await expect(fetch(`${fake.apiUrl}/auth.test`, { method: "POST" })).rejects.toThrow();
  });
});
