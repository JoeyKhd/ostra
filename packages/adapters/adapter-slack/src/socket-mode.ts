import { silentLogger } from "@ostra/adapter-sdk";
import type { Clock, Logger } from "@ostra/adapter-sdk";
import { z } from "zod";

import { slackOpenConnection } from "./client.ts";

// Slack Socket Mode client on Node's built-in `WebSocket` and `fetch` (F-167/c1, F-167/c3,
// ADR 0078 §1, Q395, spec section 5.3). Zero external dependencies.
//
// Lifecycle:
// 1. Calls `apps.connections.open` (`Authorization: Bearer xapp-…` header only) to get a one-time
//    WebSocket ticket URL, then opens Node's global `WebSocket`.
// 2. Waits for `hello`, then dispatches `events_api` and `interactive` envelopes to `onEnvelope`.
// 3. Sends `{ envelope_id }` acknowledgement ONLY after `onEnvelope` resolves `{ ack: true }`
//    (ADR 0011: durable inbox saved before ack).
// 4. On `disconnect` with `warning` or `refresh_requested`, opens a replacement connection until
//    it receives `hello` before closing the old socket (zero-drop handover).
// 5. On `disconnect` with `link_disabled`, closes cleanly and stops reconnecting.
// 6. On unexpected close or failed open, reconnects with exponential backoff + jitter (honouring
//    429 `Retry-After` when present).
//
// Never logs `appToken`, the WebSocket ticket URL, or envelope payloads/message bodies.

const DEFAULT_BASE_RECONNECT_MS = 1000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;
const DEFAULT_HELLO_TIMEOUT_MS = 10_000;

export type SlackSocketDisconnectReason = "warning" | "refresh_requested" | "link_disabled";

export type SlackSocketEnvelope =
  | {
      readonly kind: "events_api";
      readonly envelopeId: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly acceptsResponsePayload: boolean;
      readonly retryAttempt: number | null;
      readonly retryReason: string | null;
    }
  | {
      readonly kind: "interactive";
      readonly envelopeId: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly acceptsResponsePayload: boolean;
      readonly retryAttempt: number | null;
      readonly retryReason: string | null;
    };

export type SlackSocketAckDecision =
  | { readonly ack: true; readonly payload?: Readonly<Record<string, unknown>> }
  | { readonly ack: false };

export type SlackSocketState =
  | { readonly status: "idle" }
  | { readonly status: "connecting" }
  | {
      readonly status: "connected";
      readonly numConnections: number;
      readonly approximateConnectionTimeSeconds: number | null;
      readonly appId: string | null;
    }
  | { readonly status: "reconnecting"; readonly attempt: number; readonly delayMs: number; readonly reason: string }
  | { readonly status: "link_disabled"; readonly reason: "link_disabled" }
  | { readonly status: "stopped" };

export type SlackSocketClientOptions = {
  /** Slack Web API root. Default `https://slack.com/api`; tests point it at `fake-slack`. */
  readonly apiUrl?: string;
  /** Static app-level token (`xapp-…`) or async supplier for rotating tokens. Never logged. */
  readonly appToken: string | (() => string | Promise<string>);
  /** Invoked for every `events_api` / `interactive` envelope. Ack is sent only on `{ ack: true }`. */
  readonly onEnvelope: (envelope: SlackSocketEnvelope) => Promise<SlackSocketAckDecision> | SlackSocketAckDecision;
  /** Optional observer for connection state transitions. */
  readonly onStateChange?: (state: SlackSocketState) => void;
  /** Optional observer for Slack `disconnect` control frames. */
  readonly onDisconnectSignal?: (reason: SlackSocketDisconnectReason) => void;
  readonly clock?: Clock;
  readonly logger?: Logger;
  /** Appends `&debug_reconnects=true` to the WebSocket URL for shorter test lifetimes. */
  readonly debugReconnects?: boolean;
  /** Timeout for `apps.connections.open` HTTP call in ms. */
  readonly timeoutMs?: number;
  /** Base delay for exponential reconnect backoff in ms. Default `1000`. */
  readonly baseReconnectDelayMs?: number;
  /** Maximum reconnect backoff delay in ms. Default `30_000`. */
  readonly maxReconnectDelayMs?: number;
  /** Timeout waiting for Slack's `hello` frame after WebSocket open in ms. Default `10_000`. */
  readonly helloTimeoutMs?: number;
  /** Injectable `[0, 1)` RNG for deterministic jitter in tests. */
  readonly random?: () => number;
  /** Injectable timer scheduler returning a cancel function. */
  readonly schedule?: (fn: () => void, delayMs: number) => () => void;
};

export type SlackSocketClient = {
  /** Starts the Socket Mode connection and resolves once the first connection attempt finishes. */
  readonly start: () => Promise<void>;
  /** Stops reconnecting and closes all open sockets cleanly. Idempotent. */
  readonly stop: () => Promise<void>;
  /** Returns the current connection state. */
  readonly state: () => SlackSocketState;
};

const frameBaseSchema = z.looseObject({
  type: z.string(),
});

const helloFrameSchema = z.looseObject({
  type: z.literal("hello"),
  num_connections: z.number().optional(),
  debug_info: z
    .looseObject({
      approximate_connection_time: z.number().optional(),
    })
    .optional(),
  connection_info: z
    .looseObject({
      app_id: z.string().optional(),
    })
    .optional(),
});

const disconnectFrameSchema = z.looseObject({
  type: z.literal("disconnect"),
  reason: z.string().optional(),
});

const envelopeFrameSchema = z.looseObject({
  type: z.enum(["events_api", "interactive"]),
  envelope_id: z.string().min(1),
  payload: z.looseObject({}),
  accepts_response_payload: z.boolean().optional(),
  retry_attempt: z.number().optional(),
  retry_reason: z.string().optional(),
});

type SocketSlot = {
  readonly ws: WebSocket;
  retired: boolean;
  helloReceived: boolean;
};

type ConnectOutcome =
  | { readonly ok: true; readonly slot: SocketSlot }
  | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number };

const defaultSchedule = (fn: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(fn, delayMs);
  return () => {
    clearTimeout(timer);
  };
};

const parseDisconnectReason = (raw: string | undefined): SlackSocketDisconnectReason => {
  if (raw === "warning") return "warning";
  if (raw === "link_disabled") return "link_disabled";
  return "refresh_requested";
};

const appendDebugReconnects = (rawUrl: string): string => {
  const parsed = new URL(rawUrl);
  parsed.searchParams.set("debug_reconnects", "true");
  return parsed.toString();
};

const waitSocketClose = (ws: WebSocket, timeoutMs = 400): Promise<void> => {
  if (ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    ws.addEventListener("close", finish, { once: true });
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, "client_closing");
      }
    } catch {
      finish();
    }
  });
};

/**
 * Creates a Slack Socket Mode client running on Node's built-in `WebSocket` and `fetch`.
 */
export const createSlackSocketClient = (options: SlackSocketClientOptions): SlackSocketClient => {
  const logger = options.logger ?? silentLogger;
  const baseDelayMs = Math.max(1, options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_MS);
  const maxDelayMs = Math.max(baseDelayMs, options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_MS);
  const helloTimeoutMs = Math.max(50, options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS);
  const random = options.random ?? Math.random;
  const schedule = options.schedule ?? defaultSchedule;

  let currentState: SlackSocketState = { status: "idle" };
  let activeSlot: SocketSlot | null = null;
  const openSlots = new Set<SocketSlot>();
  let cancelReconnect: (() => void) | null = null;
  let reconnectAttempt = 0;
  let handoverInFlight = false;
  let stopped = false;
  let disabled = false;

  const isHalted = (): boolean => stopped || disabled;

  const setState = (next: SlackSocketState): void => {
    currentState = next;
    options.onStateChange?.(next);
  };

  const resolveAppToken = async (): Promise<string> =>
    typeof options.appToken === "function" ? options.appToken() : options.appToken;

  const clearReconnectTimer = (): void => {
    if (cancelReconnect !== null) {
      const cancel = cancelReconnect;
      cancelReconnect = null;
      cancel();
    }
  };

  const computeBackoffMs = (attempt: number, retryAfterMs?: number): number => {
    const exponent = Math.min(attempt - 1, 20);
    const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
    const clampedRandom = Math.max(0, Math.min(0.999999, random()));
    const jittered = Math.max(1, Math.round(exponential * (0.5 + 0.5 * clampedRandom)));
    return retryAfterMs === undefined ? jittered : Math.max(jittered, retryAfterMs);
  };

  const scheduleReconnect = (reason: string, retryAfterMs?: number): void => {
    if (isHalted()) return;
    clearReconnectTimer();
    reconnectAttempt += 1;
    const delayMs = computeBackoffMs(reconnectAttempt, retryAfterMs);
    logger.warn("slack.socket.reconnecting", { attempt: reconnectAttempt, delayMs, reason });
    setState({ status: "reconnecting", attempt: reconnectAttempt, delayMs, reason });
    cancelReconnect = schedule(() => {
      cancelReconnect = null;
      void connectAndActivate();
    }, delayMs);
  };

  const dispatchEnvelope = (slot: SocketSlot, envelope: SlackSocketEnvelope): void => {
    void (async () => {
      let decision: SlackSocketAckDecision;
      try {
        decision = await options.onEnvelope(envelope);
      } catch {
        logger.warn("slack.socket.envelope_failed", { kind: envelope.kind, envelopeId: envelope.envelopeId });
        return;
      }
      if (!decision.ack) {
        return;
      }
      if (slot.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const ackFrame =
        decision.payload !== undefined
          ? { envelope_id: envelope.envelopeId, payload: decision.payload }
          : { envelope_id: envelope.envelopeId };
      try {
        slot.ws.send(JSON.stringify(ackFrame));
      } catch {
        logger.warn("slack.socket.ack_send_failed", { kind: envelope.kind, envelopeId: envelope.envelopeId });
      }
    })();
  };

  const handleLinkDisabled = (): void => {
    if (disabled) return;
    disabled = true;
    clearReconnectTimer();
    logger.warn("slack.socket.link_disabled", { reason: "link_disabled" });
    setState({ status: "link_disabled", reason: "link_disabled" });
    for (const slot of [...openSlots]) {
      slot.retired = true;
      void waitSocketClose(slot.ws);
    }
    activeSlot = null;
  };

  const performHandover = (previousSlot: SocketSlot, reason: "warning" | "refresh_requested"): void => {
    if (isHalted() || handoverInFlight) return;
    handoverInFlight = true;
    void (async () => {
      try {
        const outcome = await openSlot();
        if (isHalted()) {
          if (outcome.ok) {
            outcome.slot.retired = true;
            void waitSocketClose(outcome.slot.ws);
          }
          return;
        }
        if (outcome.ok) {
          // Promote replacement before closing the old socket: zero-drop handover.
          activeSlot = outcome.slot;
          reconnectAttempt = 0;
          if (!previousSlot.retired) {
            previousSlot.retired = true;
            void waitSocketClose(previousSlot.ws);
          }
          return;
        }
        // Handover attempt failed: if the previous socket is already gone, fall back to backoff reconnect.
        if (activeSlot === null || previousSlot.ws.readyState !== WebSocket.OPEN) {
          activeSlot = null;
          scheduleReconnect(outcome.reason, outcome.retryAfterMs);
        } else {
          // Previous socket is still open; retry handover with backoff.
          scheduleReconnect(reason, outcome.retryAfterMs);
        }
      } finally {
        handoverInFlight = false;
      }
    })();
  };

  const openSlot = async (): Promise<ConnectOutcome> => {
    let appToken: string;
    try {
      appToken = await resolveAppToken();
    } catch {
      logger.warn("slack.socket.open_failed", { code: "token_provider_error" });
      return { ok: false, reason: "token_provider_error" };
    }
    if (isHalted()) {
      return { ok: false, reason: "stopped" };
    }
    const opened = await slackOpenConnection({
      appToken,
      ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    if (!opened.ok) {
      logger.warn("slack.socket.open_failed", { code: opened.error.code });
      return {
        ok: false,
        reason: opened.slackError ?? opened.error.code,
        ...(opened.error.retryAfterMs === undefined ? {} : { retryAfterMs: opened.error.retryAfterMs }),
      };
    }
    if (isHalted()) {
      return { ok: false, reason: "stopped" };
    }
    const wsUrl = options.debugReconnects === true ? appendDebugReconnects(opened.value.url) : opened.value.url;
    const ws = new WebSocket(wsUrl);
    const slot: SocketSlot = { ws, retired: false, helloReceived: false };
    openSlots.add(slot);

    return new Promise<ConnectOutcome>((resolve) => {
      let settled = false;
      const settle = (outcome: ConnectOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(helloTimer);
        resolve(outcome);
      };

      const helloTimer = setTimeout(() => {
        slot.retired = true;
        openSlots.delete(slot);
        void waitSocketClose(ws);
        settle({ ok: false, reason: "hello_timeout" });
      }, helloTimeoutMs);

      ws.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(event.data);
        } catch {
          return;
        }
        const base = frameBaseSchema.safeParse(parsedJson);
        if (!base.success) return;

        if (base.data.type === "hello") {
          const hello = helloFrameSchema.safeParse(parsedJson);
          if (!hello.success) return;
          slot.helloReceived = true;
          const connectedState: SlackSocketState = {
            status: "connected",
            numConnections: hello.data.num_connections ?? 1,
            approximateConnectionTimeSeconds: hello.data.debug_info?.approximate_connection_time ?? null,
            appId: hello.data.connection_info?.app_id ?? null,
          };
          logger.info("slack.socket.connected", {
            numConnections: connectedState.numConnections,
            approximateConnectionTimeSeconds: connectedState.approximateConnectionTimeSeconds,
            appId: connectedState.appId,
          });
          setState(connectedState);
          settle({ ok: true, slot });
          return;
        }

        if (base.data.type === "disconnect") {
          const disconnect = disconnectFrameSchema.safeParse(parsedJson);
          if (!disconnect.success) return;
          const reason = parseDisconnectReason(disconnect.data.reason);
          logger.info("slack.socket.disconnect_signal", { reason });
          options.onDisconnectSignal?.(reason);
          if (reason === "link_disabled") {
            handleLinkDisabled();
            settle({ ok: false, reason: "link_disabled" });
            return;
          }
          performHandover(slot, reason);
          return;
        }

        if (base.data.type === "events_api" || base.data.type === "interactive") {
          const frame = envelopeFrameSchema.safeParse(parsedJson);
          if (!frame.success) return;
          const envelope: SlackSocketEnvelope = {
            kind: frame.data.type,
            envelopeId: frame.data.envelope_id,
            payload: frame.data.payload,
            acceptsResponsePayload: frame.data.accepts_response_payload ?? false,
            retryAttempt: frame.data.retry_attempt ?? null,
            retryReason: frame.data.retry_reason ?? null,
          };
          dispatchEnvelope(slot, envelope);
        }
      });

      ws.addEventListener("error", () => {
        if (!settled) {
          openSlots.delete(slot);
          settle({ ok: false, reason: "socket_error" });
        }
      });

      ws.addEventListener("close", () => {
        openSlots.delete(slot);
        if (!settled) {
          settle({ ok: false, reason: "socket_closed_before_hello" });
          return;
        }
        if (isHalted() || slot.retired) {
          return;
        }
        if (activeSlot === slot) {
          activeSlot = null;
          if (!handoverInFlight) {
            scheduleReconnect("socket_closed");
          }
        }
      });
    });
  };

  const connectAndActivate = async (): Promise<void> => {
    if (isHalted()) return;
    if (activeSlot === null) {
      setState({ status: "connecting" });
    }
    const outcome = await openSlot();
    if (isHalted()) {
      if (outcome.ok) {
        outcome.slot.retired = true;
        void waitSocketClose(outcome.slot.ws);
      }
      return;
    }
    if (outcome.ok) {
      const previous = activeSlot;
      activeSlot = outcome.slot;
      reconnectAttempt = 0;
      if (previous !== null && previous !== outcome.slot) {
        previous.retired = true;
        void waitSocketClose(previous.ws);
      }
      return;
    }
    scheduleReconnect(outcome.reason, outcome.retryAfterMs);
  };

  return {
    start: async () => {
      if (isHalted()) return;
      await connectAndActivate();
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      clearReconnectTimer();
      const slots = [...openSlots];
      for (const slot of slots) {
        slot.retired = true;
      }
      activeSlot = null;
      await Promise.all(slots.map((slot) => waitSocketClose(slot.ws)));
      openSlots.clear();
      logger.info("slack.socket.stopped", {});
      setState({ status: "stopped" });
    },
    state: () => currentState,
  };
};
