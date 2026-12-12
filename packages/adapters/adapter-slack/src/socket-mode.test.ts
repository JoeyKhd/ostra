import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { memoryAdapterContext, startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack, FakeSlackOptions } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { createSlackSocketClient, slackRefreshAppToken } from "./index.ts";
import type { SlackSocketAckDecision, SlackSocketEnvelope, SlackSocketState } from "./index.ts";

// Socket Mode client tests against `fake-slack`'s loopback RFC 6455 WS server
// (M15 ticket 03; F-057/c2, F-167/c1, F-167/c3).

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const start = async (options: FakeSlackOptions = {}): Promise<FakeSlack> => {
  const api = await startFakeSlack(options);
  closers.push(api.close);
  return api;
};

const waitUntil = async (predicate: () => boolean, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 15);
    });
  }
  throw new Error("timed out waiting for condition");
};

describe("createSlackSocketClient", () => {
  it("F-167/c1: connects over built-in WebSocket via apps.connections.open with zero external Slack SDK dependencies", async () => {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
    const rawPkg = await readFile(pkgPath, "utf8");
    const parsedPkg: unknown = JSON.parse(rawPkg);
    expect(parsedPkg).toMatchObject({
      license: "Apache-2.0",
      dependencies: {
        "@ostra/adapter-sdk": "workspace:*",
        "@ostra/protocol": "workspace:*",
      },
    });
    expect(rawPkg).not.toContain("@slack/");

    const api = await start();
    const states: SlackSocketState[] = [];
    const client = createSlackSocketClient({
      apiUrl: api.apiUrl,
      appToken: api.appToken,
      debugReconnects: true,
      onEnvelope: () => ({ ack: true }),
      onStateChange: (state) => {
        states.push(state);
      },
    });
    closers.push(client.stop);

    await client.start();
    expect(client.state()).toEqual({
      status: "connected",
      numConnections: 1,
      approximateConnectionTimeSeconds: 360,
      appId: api.appId,
    });
    expect(states[0]).toEqual({ status: "connecting" });
    expect(api.socketConnections()).toHaveLength(1);
    expect(api.socketConnections()[0]?.debugReconnects).toBe(true);
  });

  it("F-167/c3: acks envelope_id ONLY after onEnvelope resolves { ack: true }, and leaves rejected/false envelopes unacked", async () => {
    const api = await start();
    const received: SlackSocketEnvelope[] = [];
    const gate = Promise.withResolvers<SlackSocketAckDecision>();

    const client = createSlackSocketClient({
      apiUrl: api.apiUrl,
      appToken: api.appToken,
      onEnvelope: async (envelope) => {
        received.push(envelope);
        const mode = envelope.payload["mode"];
        if (mode === "deferred") {
          return gate.promise;
        }
        if (mode === "decline") {
          return { ack: false };
        }
        if (mode === "throw") {
          throw new Error("simulated DB failure before ack");
        }
        return { ack: true, payload: { ok: true } };
      },
    });
    closers.push(client.stop);
    await client.start();

    // Deferred envelope must NOT be acked until callback resolves `{ ack: true }` (ADR 0011).
    const deferred = api.pushEvent({ mode: "deferred", event_id: "EvDeferred", event: { type: "app_mention" } });
    await waitUntil(() => received.some((e) => e.envelopeId === deferred.envelopeId));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 40);
    });
    expect(api.socketAcks().some((a) => a.envelopeId === deferred.envelopeId)).toBe(false);
    expect(api.unackedEnvelopes().some((e) => e.envelopeId === deferred.envelopeId)).toBe(true);

    gate.resolve({ ack: true });
    const deferredAck = await api.waitForSocketAck(deferred.envelopeId);
    expect(deferredAck.envelopeId).toBe(deferred.envelopeId);

    // Interactive envelope with response payload.
    const interactive = api.pushInteractive({ mode: "ok", type: "block_actions", trigger_id: "trig-1" });
    const interactiveAck = await api.waitForSocketAck(interactive.envelopeId);
    expect(interactiveAck.payload).toEqual({ ok: true });

    // Callback returning `{ ack: false }` or throwing must NOT send an ack.
    const declined = api.pushEvent({ mode: "decline", event_id: "EvDecline" });
    const failed = api.pushEvent({ mode: "throw", event_id: "EvThrow" });
    await waitUntil(() => received.some((e) => e.envelopeId === failed.envelopeId));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(api.socketAcks().some((a) => a.envelopeId === declined.envelopeId)).toBe(false);
    expect(api.socketAcks().some((a) => a.envelopeId === failed.envelopeId)).toBe(false);
    expect(api.unackedEnvelopes().map((e) => e.envelopeId)).toEqual(
      expect.arrayContaining([declined.envelopeId, failed.envelopeId]),
    );
  });

  it("F-167/c3: performs zero-drop handover on disconnect(warning) and disconnect(refresh_requested), and halts on link_disabled", async () => {
    const api = await start();
    const signals: string[] = [];
    const seenEvents: string[] = [];
    const client = createSlackSocketClient({
      apiUrl: api.apiUrl,
      appToken: api.appToken,
      onEnvelope: (envelope) => {
        seenEvents.push(envelope.envelopeId);
        return { ack: true };
      },
      onDisconnectSignal: (reason) => {
        signals.push(reason);
      },
    });
    closers.push(client.stop);
    await client.start();

    const firstConnId = api.socketConnections()[0]?.id;
    expect(firstConnId).toBeDefined();
    if (firstConnId === undefined) return;

    // `warning` opens a replacement socket and closes the old one cleanly.
    expect(api.pushDisconnect("warning", { connectionId: firstConnId })).toBe(true);
    await waitUntil(() => {
      const conns = api.socketConnections();
      return conns.length === 1 && conns[0]?.id !== firstConnId;
    });
    const secondConnId = api.socketConnections()[0]?.id;
    expect(secondConnId).toBeDefined();
    expect(secondConnId).not.toBe(firstConnId);
    if (secondConnId === undefined) return;

    // Events still flow seamlessly on the replacement socket.
    const afterWarning = api.pushEvent({ event_id: "EvAfterWarning" });
    await api.waitForSocketAck(afterWarning.envelopeId);
    expect(seenEvents).toContain(afterWarning.envelopeId);

    // `refresh_requested` also hands over to a third socket cleanly.
    expect(api.pushDisconnect("refresh_requested", { connectionId: secondConnId })).toBe(true);
    await waitUntil(() => {
      const conns = api.socketConnections();
      return conns.length === 1 && conns[0]?.id !== secondConnId;
    });
    const thirdConnId = api.socketConnections()[0]?.id;
    expect(thirdConnId).toBeDefined();
    expect(thirdConnId).not.toBe(secondConnId);
    if (thirdConnId === undefined) return;

    // `link_disabled` closes the socket and stops reconnecting permanently.
    expect(api.pushDisconnect("link_disabled", { connectionId: thirdConnId })).toBe(true);
    await waitUntil(() => client.state().status === "link_disabled" && api.socketConnections().length === 0);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 80);
    });
    expect(client.state()).toEqual({ status: "link_disabled", reason: "link_disabled" });
    expect(api.socketConnections()).toHaveLength(0);
    expect(signals).toEqual(["warning", "refresh_requested", "link_disabled"]);
  });

  it("F-167/c3, F-057/c2: reconnects with backoff + jitter on unexpected close, rotates app token on reconnect, and never logs secrets or bodies", async () => {
    const api = await start();
    const context = memoryAdapterContext();
    const reconnectDelays: number[] = [];
    const secretMessageBody = "SECRET_PROMPT_DO_NOT_LOG_xyz987";

    let currentAppToken = api.appToken;
    const client = createSlackSocketClient({
      apiUrl: api.apiUrl,
      appToken: () => currentAppToken,
      baseReconnectDelayMs: 25,
      maxReconnectDelayMs: 200,
      random: () => 0.5, // deterministic jitter factor 0.75
      logger: context.logger,
      onEnvelope: () => ({ ack: true }),
      onStateChange: (state) => {
        if (state.status === "reconnecting") {
          reconnectDelays.push(state.delayMs);
        }
      },
    });
    closers.push(client.stop);
    await client.start();

    const pushed = api.pushEvent({ event_id: "EvSecretBody", event: { type: "message", text: secretMessageBody } });
    await api.waitForSocketAck(pushed.envelopeId);

    const connId = api.socketConnections()[0]?.id;
    expect(connId).toBeDefined();
    if (connId === undefined) return;

    // Expire and rotate the app-level token, then inject a 429 on the first reconnect attempt
    // and force an unexpected server close so backoff reconnect runs and recovers cleanly.
    api.expireAppToken();
    const rotated = await slackRefreshAppToken({ apiUrl: api.apiUrl, refreshToken: api.appRefreshToken });
    if (!rotated.ok) throw new Error(rotated.error.message);
    currentAppToken = rotated.value.appToken;
    api.rateLimitNext(0);

    api.closeSocketConnection(connId, 1006);
    await waitUntil(
      () => api.socketConnections().length === 1 && api.socketConnections()[0]?.id !== connId && client.state().status === "connected",
    );
    expect(client.state().status).toBe("connected");
    expect(reconnectDelays.length).toBeGreaterThanOrEqual(1);

    await client.stop();
    expect(client.state()).toEqual({ status: "stopped" });

    // Audit every log record: zero appTokens, zero ticket query strings, zero message bodies.
    const serializedLogs = JSON.stringify(context.logger.records);
    expect(context.logger.records.length).toBeGreaterThan(0);
    expect(serializedLogs).not.toContain(api.appToken);
    expect(serializedLogs).not.toContain(currentAppToken);
    expect(serializedLogs).not.toContain("ticket=");
    expect(serializedLogs).not.toContain(secretMessageBody);
  });
});
