import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, Agent as HttpAgent } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import type { AddressInfo } from "node:net";
import { createUsageMeter, formatForPath, resolveUsage } from "@ostra/adapter-sdk";
import type { Logger, SubscriptionReading, TokenUsage, WireFormat } from "@ostra/adapter-sdk";
import { RATE_LIMIT_HOLD_DEFAULT_SECONDS, RATE_LIMIT_HOLD_MAX_SECONDS } from "@ostra/protocol";
import type {
  ApiFormat,
  ClaudeSubscriptionId,
  ModelId,
  ProviderId,
  SpendCap,
  SubscriptionLimit,
  SubscriptionUsage,
  TaskCredentials,
  TaskEventOf,
  TaskId,
} from "@ostra/protocol";
import { z } from "zod";
import { createSpendMeter } from "./spend-cap.ts";
import type { SpendUnit } from "./spend-cap.ts";

// The key proxy (ADR 0030, ADR 0042, F-089). The agent holds a fake key and a base URL that points
// here; the real token stays in the runner's process. For each request the proxy checks the fake
// key, strips every client credential header, sets the real one, opens its own connection to the
// provider, and passes the request and the answer through byte for byte, streamed or not, error
// bodies as received. On the way back it reads the usage the endpoint reports, in both API
// formats, and counts every call it carries, title calls and other tool-less calls included. A
// call whose answer reported no usage is estimated, and marked so.
//
// It forwards model calls only (ADR 0030 limits the agent to using the model): a POST to the chat,
// responses or messages route, or a GET of the model list, under the provider's own base path.
// Anything else is refused with a 403, before the real token goes near it.
//
// It logs the task ID, statuses and counts only: never a key, a prompt or an answer.
//
// Milestone 2 (F-068, ticket 25): with the spec's spend cap, every call's usage is priced (or its
// tokens counted) against the cap, from what the task had spent before. Once the cap is reached,
// the next model call is refused in the API's own shape, so the agent stops cleanly; a call already
// streaming finishes and is counted, and a refused call counts as nothing spent.
//
// Milestone 12 (F-018, ADR 0062): Claude Code's paths, and a member's subscription. Claude Code
// posts to `/v1/messages?beta=true`, may ask `/v1/messages/count_tokens` (a call, with no tokens),
// and may send a `HEAD /api/hello` warm-up, which the proxy answers itself and never counts. A
// subscription's token is the model token on the `bearer` scheme, one at a time: `swapModel` puts
// the next one in place for the next request (`credentials.changed`), and a request in flight
// finishes on the one it was sent with. Each reply's headers are read through the agent's adapter
// (`readSubscriptionReply`), naming the subscription of the token that made the request: its
// figures when they change, a 429 as that subscription's limit (never a provider's hold), a 401 or
// 403 as that subscription refused.
//
// Ported from spikes/how-should-the-runner-drive-opencode/src/lib/key-proxy.ts.

export type ModelCredentials = TaskCredentials["model"];

/** Why the provider refused the real token: the task fails at once (F-089). */
export type UpstreamRefusal = { readonly status: 401 | 403; readonly path: string };

/** A rate-limit answer, so the server holds new dispatches on this provider. */
export type RateLimit = {
  readonly status: 429 | 503;
  /** From `Retry-After`, in ms from now, when the provider said. */
  readonly retryAfterMs: number | null;
};

/** Milestone 12 (F-018): reads a reply of a member's subscription's vendor (the agent adapter's `readSubscriptionReply`). */
export type SubscriptionReplyReader = (status: number, headers: Headers) => SubscriptionReading | null;

/** A subscription's refusal of its token: the session moves on to the payer's next one. */
export type SubscriptionRefusal = { readonly subscriptionId: ClaudeSubscriptionId; readonly status: 401 | 403 };

/** How long a subscription's figures wait after the last ones were sent, at least. */
export const SUBSCRIPTION_USAGE_MIN_MS = 1_000;

export type KeyProxyOptions = {
  readonly taskId: TaskId;
  /**
   * The provider and ostra model the calls are counted against, or both `null` when a member's
   * subscription pays (protocol minor 11, F-018): its calls are counted in tokens, never priced.
   */
  readonly providerId: ProviderId | null;
  readonly modelId: ModelId | null;
  /** The real endpoint and token. Held in memory, in this process, only. */
  readonly model: ModelCredentials;
  /** The address to listen on: loopback on `host`, the box network's on `docker`. */
  readonly listenHost: string;
  /** The address the agent reaches the proxy on, when it differs from `listenHost`. */
  readonly advertiseHost?: string;
  readonly port?: number;
  /** How long the fake key is valid. */
  readonly fakeKeyTtlMs: number;
  readonly logger: Logger;
  /** One per model call with usage: the key proxy's count, which spend comes from. */
  readonly onUsage: (event: TaskEventOf<"usage.recorded">) => void;
  readonly onRateLimited?: (limit: RateLimit) => void;
  readonly onUpstreamRefused?: (refusal: UpstreamRefusal) => void;
  /** Minor 1: the task's spend cap, which this proxy enforces (F-068). Absent: no cap (milestone 1). */
  readonly spendCap?: SpendCap;
  /** Called once, when the cap is reached: what the task has spent, in micro-USD or tokens. */
  readonly onSpendCapReached?: (reached: SpendCapReached) => void;
  /** Milestone 12 (F-018): reads a subscription's replies. Absent: they're read as a key's. */
  readonly readSubscriptionReply?: SubscriptionReplyReader;
  /** A subscription's figures changed: once per change, at most once a second per subscription. */
  readonly onSubscriptionUsage?: (subscriptionId: ClaudeSubscriptionId, usage: SubscriptionUsage) => void;
  /** A subscription's 429: the limit its reply names, the turn's limit. Never `onRateLimited`. */
  readonly onSubscriptionLimit?: (subscriptionId: ClaudeSubscriptionId, limit: SubscriptionLimit) => void;
  /** A subscription's token refused (401 or 403). Never `onUpstreamRefused`. */
  readonly onSubscriptionRefused?: (refusal: SubscriptionRefusal) => void;
  readonly now?: () => number;
};

/** The cap was reached: `observed` is what the task had spent then, in `unit`. */
export type SpendCapReached = { readonly observed: number; readonly unit: SpendUnit };

export type KeyProxyTotals = {
  readonly calls: number;
  readonly refused: number;
  readonly usage: TokenUsage;
  readonly estimatedCalls: number;
};

export type KeyProxy = {
  /** The base URL to hand the agent: the proxy's origin plus the provider's base path. */
  readonly baseUrl: string;
  /** The task's fake key: valid here only, until revoked or expired. */
  readonly fakeKey: string;
  readonly totals: () => KeyProxyTotals;
  /**
   * Milestone 12 (F-018, `credentials.changed`): the model token from the next request on. A
   * request in flight finishes on the one it was sent with, and the old one is dropped. `false`,
   * and nothing changes, when the endpoint or its format would.
   */
  readonly swapModel: (model: ModelCredentials) => boolean;
  /** The fake key stops working at once (the session ended). */
  readonly revoke: () => void;
  readonly close: () => Promise<void>;
};

const HOP_BY_HOP: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

/** Every header a client could carry a credential in. All are dropped before the real one is set. */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "cookie",
  "x-goog-api-key",
  "proxy-authorization",
]);

/**
 * The only request headers passed on (the pre-launch security review's credentials F10): what a
 * model call needs, the body's type, what the client accepts, its name, and the Anthropic API's
 * version and beta switches. Everything else stays here: `OpenAI-Organization`, `OpenAI-Project`
 * and `x-goog-user-project` would let the agent choose which project the real key's calls are
 * billed to, and a credential header is set by the proxy alone. `accept-encoding` is set by the
 * proxy too: the meter reads plain bytes, so the provider is asked for an uncompressed answer
 * (spike 1 found every endpoint honours it). Which beta switches an agent may turn on is
 * `open-questions.md`'s to settle; they pass, as OpenCode's Anthropic calls need theirs.
 */
const FORWARDED_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "accept",
  "user-agent",
  "anthropic-version",
  "anthropic-beta",
  // Milestone 12 (F-018): Claude Code's own (`research/spike-claude-code-subscription.md`), so a
  // member's subscription sees each call as Claude Code sent it: its app and session, and the
  // Anthropic SDK's `x-stainless-*` set (its platform, runtime, retry count and timeout). None of
  // them names an organization, a project or who pays.
  "x-app",
  "x-claude-code-session-id",
  "anthropic-dangerous-direct-browser-access",
]);
/** Headers passed by their start: the Anthropic SDK's description of itself. */
const FORWARDED_REQUEST_PREFIXES: readonly string[] = ["x-stainless-"];
const isForwardedRequestHeader = (name: string): boolean => FORWARDED_REQUEST_HEADERS.has(name) || FORWARDED_REQUEST_PREFIXES.some((prefix) => name.startsWith(prefix));
const NOT_FORWARDED: ReadonlySet<string> = new Set([...CREDENTIAL_HEADERS, "accept-encoding"]);

const requestHeadSchema = z.looseObject({ stream: z.boolean().optional() });

/** A fake key with 192 random bits. It carries nothing of the real one. */
export const createFakeKey = (): string => `ostra-fake-${randomBytes(24).toString("base64url")}`;

const presentedKey = (headers: IncomingHttpHeaders): string | undefined => {
  const auth = headers.authorization;
  if (auth !== undefined) {
    const match = /^Bearer\s+(\S+)$/i.exec(auth);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  for (const name of ["x-api-key", "api-key"]) {
    const value = headers[name];
    if (typeof value === "string") {
      return value;
    }
  }
  return undefined;
};

const sameSecret = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** The headers passed on: never a hop-by-hop one or one in `drop`, and, given `only`, none it refuses. */
const forwardHeaders = (headers: IncomingHttpHeaders, drop: ReadonlySet<string>, only?: (name: string) => boolean): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  const connectionTokens = new Set(
    (headers.connection ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token !== ""),
  );
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(lower) || connectionTokens.has(lower) || drop.has(lower) || (only !== undefined && !only(lower))) {
      continue;
    }
    out[lower] = value;
  }
  return out;
};

/** Hard cap on a buffered model request body so an oversized payload can't OOM the proxy. */
export const MAX_MODEL_REQUEST_BYTES = 64 * 1024 * 1024;

type ReadBodyResult = { readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly reason: "too-large" };

const readAll = (request: IncomingMessage, maxBytes: number): Promise<ReadBodyResult> => {
  if (request.readableEnded) {
    return Promise.resolve({ ok: true, body: Buffer.alloc(0) });
  }
  return new Promise<ReadBodyResult>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = (): void => {
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("close", onClose);
    };
    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        cleanup();
        request.resume();
        resolve({ ok: false, reason: "too-large" });
        return;
      }
      chunks.push(buf);
    };
    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      request.off("error", onError);
      resolve({ ok: true, body: Buffer.concat(chunks) });
    };
    const onError = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      request.off("error", onError);
      reject(error);
    };
    const onClose = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      request.off("error", onError);
      if (!request.complete) {
        reject(new Error("request aborted"));
        return;
      }
      resolve({ ok: true, body: Buffer.concat(chunks) });
    };
    request.on("data", onData);
    request.on("end", onEnd);
    request.on("error", onError);
    request.on("close", onClose);
  });
};

/** A 413 in the provider's own shape: the request body exceeded the proxy's hard cap. */
const tooLargeBody = (format: WireFormat | ApiFormat): string =>
  JSON.stringify(
    format === "anthropic-messages"
      ? { type: "error", error: { type: "invalid_request_error", message: "ostra key proxy: request body too large" } }
      : { error: { message: "ostra key proxy: request body too large", type: "invalid_request_error", code: "request_too_large" } },
  );

/** A 401 in the provider's own shape, so the agent's SDK reads it as an auth error. */
const rejectBody = (format: WireFormat | undefined): string =>
  JSON.stringify(
    format === "anthropic-messages"
      ? { type: "error", error: { type: "authentication_error", message: "ostra key proxy: invalid or expired key" } }
      : { error: { message: "ostra key proxy: invalid or expired key", type: "invalid_request_error", code: "invalid_api_key" } },
  );

/** What a refused call says once the task's spend cap is reached. */
export const SPEND_CAP_MESSAGE = "ostra: this task reached its spend cap";

/**
 * A 400 in the provider's own shape: the agent's SDK reads it as a request it mustn't retry (a 429
 * or a 5xx would be retried), so the agent stops cleanly.
 */
const spendCapBody = (format: WireFormat | ApiFormat): string =>
  JSON.stringify(
    format === "anthropic-messages"
      ? { type: "error", error: { type: "invalid_request_error", message: SPEND_CAP_MESSAGE } }
      : { error: { message: SPEND_CAP_MESSAGE, type: "invalid_request_error", code: "spend_cap_reached" } },
  );

/** A 403 in the provider's own shape: the agent's SDK reads it as a refusal, not an outage. */
const forbiddenBody = (format: ApiFormat): string =>
  JSON.stringify(
    format === "anthropic-messages"
      ? { type: "error", error: { type: "permission_error", message: "ostra key proxy: this route isn't available to the agent" } }
      : { error: { message: "ostra key proxy: this route isn't available to the agent", type: "invalid_request_error", code: "route_not_allowed" } },
  );

/** The model calls, below the provider's base path (an optional version segment is allowed for a base that lacks one). */
const MODEL_CALL_ROUTE = /^(?:\/v\d+)?\/(?:chat\/completions|responses|messages)$/;
const MODEL_LIST_ROUTE = /^(?:\/v\d+)?\/models$/;
/** Milestone 12 (F-018): Anthropic's token count, which Claude Code may ask before a call. A call, with no tokens. */
const COUNT_TOKENS_ROUTE = /^(?:\/v\d+)?\/messages\/count_tokens$/;

/** Claude Code's warm-up probe at start (`research/claude-code-acp.md` D3): answered here, never forwarded or counted. */
const isWarmUp = (method: string, path: string, upstreamPath: string): boolean =>
  method === "HEAD" && (path === "/api/hello" || path === `${upstreamPath}/api/hello`);

/**
 * Is this request one the agent may make with the real token? Only the model API: a POST of a
 * model call, or a GET of the model list, exactly under `upstreamPath`.
 */
export const isAllowedRoute = (method: string, path: string, upstreamPath: string): boolean => {
  if (!path.startsWith(`${upstreamPath}/`)) {
    return false;
  }
  const route = path.slice(upstreamPath.length).replace(/\/+$/, "");
  if (method === "POST") {
    return (MODEL_CALL_ROUTE.test(route) && formatForPath(path) !== undefined) || COUNT_TOKENS_ROUTE.test(route);
  }
  return method === "GET" && MODEL_LIST_ROUTE.test(route);
};

/** `Retry-After` as seconds or an HTTP date, in ms from `now`. */
export const parseRetryAfter = (value: string | undefined, now: number): number | null => {
  if (value === undefined || value.trim() === "") {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(Number(trimmed) * 1000);
  }
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
};

/**
 * How long the server holds new dispatches after a rate limit: the provider's `Retry-After` in
 * whole seconds, rounded up, at least one and at most the protocol's cap; a default when the
 * provider didn't say.
 */
export const rateLimitHoldSeconds = (retryAfterMs: number | null): number => {
  if (retryAfterMs === null) {
    return RATE_LIMIT_HOLD_DEFAULT_SECONDS;
  }
  return Math.min(RATE_LIMIT_HOLD_MAX_SECONDS, Math.max(1, Math.ceil(retryAfterMs / 1000)));
};

/** A reply's headers as the Fetch API has them, for the adapter's reader. */
const replyHeaders = (headers: IncomingHttpHeaders): Headers => {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out.append(name, value);
    } else if (value !== undefined) {
      for (const each of value) {
        out.append(name, each);
      }
    }
  }
  return out;
};

/** The real credential's headers, by the provider's auth scheme (ADR 0033). */
const credentialHeaders = (model: ModelCredentials, clientHeaders: IncomingHttpHeaders): OutgoingHttpHeaders => {
  switch (model.authScheme) {
    case "bearer":
      return { authorization: `Bearer ${model.token}` };
    case "x-api-key":
      // Keep the client's own `anthropic-version`: headers pass through unchanged.
      return clientHeaders["anthropic-version"] === undefined
        ? { "x-api-key": model.token, "anthropic-version": "2023-06-01" }
        : { "x-api-key": model.token };
    default:
      return model.authScheme satisfies never;
  }
};

export const startKeyProxy = async (options: KeyProxyOptions): Promise<KeyProxy> => {
  const now = options.now ?? Date.now;
  // The one model token held: each request takes the one in place when it starts (F-018).
  let model: ModelCredentials = options.model;
  const upstream = new URL(options.model.baseUrl);
  const upstreamPath = upstream.pathname.replace(/\/+$/, "");
  const fakeKey = createFakeKey();
  const expiresAt = now() + options.fakeKeyTtlMs;
  const log = options.logger.child({ taskId: options.taskId, component: "key-proxy" });
  const secure = upstream.protocol === "https:";
  // The proxy's own connections to the provider: its own TLS, kept alive across calls.
  const agent = secure ? new HttpsAgent({ keepAlive: true, maxSockets: 16 }) : new HttpAgent({ keepAlive: true, maxSockets: 16 });
  let revoked = false;
  let calls = 0;
  let refused = 0;
  let estimatedCalls = 0;
  let total: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  const meter = options.spendCap === undefined ? undefined : createSpendMeter(options.spendCap);
  let capNotified = false;
  const capReached = (): void => {
    if (meter !== undefined && !capNotified) {
      capNotified = true;
      log.warn("the task reached its spend cap", { unit: meter.unit, observed: meter.spent() });
      options.onSpendCapReached?.({ observed: meter.spent(), unit: meter.unit });
    }
  };

  // ---- a member's subscription (F-018) ----
  type UsageSent = { key: string; at: number; pending: { readonly usage: SubscriptionUsage; readonly key: string } | null; timer: NodeJS.Timeout | null };
  const usageSent = new Map<ClaudeSubscriptionId, UsageSent>();
  const sendUsage = (subscriptionId: ClaudeSubscriptionId, state: UsageSent, usage: SubscriptionUsage, key: string): void => {
    state.key = key;
    state.at = now();
    options.onSubscriptionUsage?.(subscriptionId, usage);
  };
  /** A subscription's figures, sent when they change, at most once a second: a change inside the second waits for it. */
  const reportUsage = (subscriptionId: ClaudeSubscriptionId, usage: SubscriptionUsage): void => {
    const key = JSON.stringify(usage);
    const state = usageSent.get(subscriptionId);
    if (state === undefined) {
      const first: UsageSent = { key, at: now(), pending: null, timer: null };
      usageSent.set(subscriptionId, first);
      sendUsage(subscriptionId, first, usage, key);
      return;
    }
    if (key === state.key) {
      state.pending = null;
      return;
    }
    const wait = state.at + SUBSCRIPTION_USAGE_MIN_MS - now();
    if (wait <= 0 && state.timer === null) {
      sendUsage(subscriptionId, state, usage, key);
      return;
    }
    state.pending = { usage, key };
    if (state.timer === null) {
      state.timer = setTimeout(
        () => {
          state.timer = null;
          const next = state.pending;
          state.pending = null;
          if (next !== null && next.key !== state.key && !revoked) {
            sendUsage(subscriptionId, state, next.usage, next.key);
          }
        },
        Math.max(0, wait),
      );
      state.timer.unref();
    }
  };

  /** A reply to a request sent with a subscription's token: its figures, its limit, its refusal. */
  const readSubscriptionReply = (subscriptionId: ClaudeSubscriptionId, status: number, headers: IncomingHttpHeaders): void => {
    const reading = options.readSubscriptionReply?.(status, replyHeaders(headers)) ?? null;
    const usage = reading?.usage ?? null;
    if (usage !== null) {
      reportUsage(subscriptionId, usage);
    }
    if (status === 429) {
      // A subscription's limit is its own: never a provider's hold. A 429 that names none binds until a reset it didn't say.
      const limit: SubscriptionLimit = reading?.limit ?? { window: "other", resetAt: null };
      log.warn("a subscription reached its usage limit", { subscriptionId, window: limit.window, resetAt: limit.resetAt });
      options.onSubscriptionLimit?.(subscriptionId, limit);
    }
    if (status === 401 || status === 403) {
      log.warn("the subscription's token was refused", { subscriptionId, status });
      options.onSubscriptionRefused?.({ subscriptionId, status });
    }
  };

  const record = (usage: TokenUsage, estimated: boolean): void => {
    total = {
      input: total.input + usage.input,
      output: total.output + usage.output,
      cacheRead: total.cacheRead + usage.cacheRead,
      cacheWrite: total.cacheWrite + usage.cacheWrite,
      reasoning: total.reasoning + usage.reasoning,
    };
    if (estimated) {
      estimatedCalls += 1;
    }
    if (meter?.add(usage) === true) {
      capReached();
    }
    options.onUsage({
      kind: "usage.recorded",
      providerId: options.providerId,
      modelId: options.modelId,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      // Minor 3 (F-137): the part of the output the model spent reasoning, as the endpoint reports
      // it; still counted in `outputTokens`, and priced as output. A minor-2 peer's codec drops it.
      ...(usage.reasoning > 0 ? { reasoningTokens: usage.reasoning } : {}),
      estimated,
    });
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const startedAt = now();
    const incoming = new URL(request.url ?? "/", "http://key-proxy.local");
    // The agent's base URL is the proxy's origin plus the provider's path, so the path passes as is.
    const path = incoming.pathname;
    const format = formatForPath(path);
    const presented = presentedKey(request.headers);
    const keyOk = presented !== undefined && !revoked && now() < expiresAt && sameSecret(presented, fakeKey);
    // Milestone 12 (F-018): Claude Code's warm-up: answered here, never forwarded, never counted.
    if (isWarmUp(request.method ?? "GET", path, upstreamPath)) {
      request.resume();
      response.writeHead(200, { "content-length": "0" }).end();
      return;
    }

    if (!keyOk) {
      request.resume();
      refused += 1;
      const payload = rejectBody(format);
      response.writeHead(401, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      response.end(payload);
      log.warn("key proxy refused a call", {
        reason: presented === undefined ? "no-key" : revoked ? "revoked" : now() >= expiresAt ? "expired" : "wrong-key",
      });
      return;
    }
    if (!isAllowedRoute(request.method ?? "GET", path, upstreamPath)) {
      request.resume();
      refused += 1;
      const payload = forbiddenBody(options.model.apiFormat);
      response.writeHead(403, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      response.end(payload);
      log.warn("key proxy refused a call", { reason: "path-not-allowed" });
      return;
    }
    if (meter?.reached() === true && request.method === "POST") {
      // The cap is reached: this call never reaches the provider, and costs nothing.
      request.resume();
      refused += 1;
      const payload = spendCapBody(format ?? options.model.apiFormat);
      response.writeHead(400, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      response.end(payload);
      log.warn("key proxy refused a call", { reason: "spend-cap" });
      capReached();
      return;
    }
    const read = await readAll(request, MAX_MODEL_REQUEST_BYTES);
    if (!read.ok) {
      refused += 1;
      const payload = tooLargeBody(format ?? options.model.apiFormat);
      response.writeHead(413, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), connection: "close" });
      response.end(payload);
      log.warn("key proxy refused a call", { reason: "body-too-large" });
      return;
    }
    const body = read.body;
    calls += 1;

    let streamedRequest = false;
    if (format !== undefined && body.length > 0) {
      try {
        const head = requestHeadSchema.safeParse(JSON.parse(body.toString("utf8")));
        streamedRequest = head.success && head.data.stream === true;
      } catch {
        // Not JSON: pass it through and let the provider answer.
      }
    }

    // The token in place now: a swap after this point is for the next request (F-018).
    const sentWith = model;
    const headers = forwardHeaders(request.headers, NOT_FORWARDED, isForwardedRequestHeader);
    headers.host = upstream.host;
    headers["accept-encoding"] = "identity";
    headers["content-length"] = String(body.length);
    Object.assign(headers, credentialHeaders(sentWith, request.headers));

    const target = new URL(upstream.origin);
    target.pathname = path;
    target.search = incoming.search;
    const send = secure ? httpsRequest : httpRequest;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      const upstreamRequest = send(target, { method: request.method ?? "GET", headers, agent }, (upstreamResponse) => {
        const status = upstreamResponse.statusCode ?? 502;
        const subscriptionId = sentWith.subscriptionId;
        // F-018: read before the agent sees the reply, so a limit is kept before its turn can end.
        if (subscriptionId !== undefined) {
          readSubscriptionReply(subscriptionId, status, upstreamResponse.headers);
        }
        const streamed = (upstreamResponse.headers["content-type"] ?? "").includes("text/event-stream");
        const meter = format !== undefined && status < 400 ? createUsageMeter(format, streamed) : undefined;
        response.writeHead(status, upstreamResponse.statusMessage ?? "", forwardHeaders(upstreamResponse.headers, new Set()));
        response.flushHeaders();
        let bytesOut = 0;
        upstreamResponse.on("data", (chunk: Buffer) => {
          bytesOut += chunk.length;
          meter?.push(chunk);
          response.write(chunk);
        });
        const finish = (): void => {
          if (meter !== undefined) {
            const metered = resolveUsage(meter.end(), body.length);
            record(metered.usage, metered.estimated);
          }
          if ((status === 401 || status === 403) && subscriptionId === undefined) {
            options.onUpstreamRefused?.({ status, path });
          }
          if ((status === 429 && subscriptionId === undefined) || status === 503) {
            const retryAfter = upstreamResponse.headers["retry-after"];
            options.onRateLimited?.({ status, retryAfterMs: parseRetryAfter(retryAfter, now()) });
          }
          log.info("model call", {
            format: format ?? null,
            status,
            streamed: streamed || streamedRequest,
            bytesOut,
            ms: now() - startedAt,
          });
          done();
        };
        upstreamResponse.on("end", () => {
          response.end();
          finish();
        });
        upstreamResponse.on("error", () => {
          response.destroy();
          finish();
        });
      });
      response.on("close", () => {
        if (!response.writableFinished) {
          // The agent went away mid-answer: stop the provider's answer too.
          upstreamRequest.destroy();
        }
      });
      upstreamRequest.on("error", (error) => {
        if (!response.headersSent) {
          const payload = JSON.stringify({ error: { message: "ostra key proxy: the model provider is unreachable", type: "upstream_error" } });
          response.writeHead(502, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
          response.end(payload);
        } else {
          response.destroy();
        }
        log.warn("model provider unreachable", { error: error.name });
        done();
      });
      upstreamRequest.end(body);
    });
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500).end();
      } else {
        response.destroy();
      }
    });
  });
  server.on("clientError", (_error, socket) => {
    socket.destroy();
  });
  // Long turns stream for minutes: no server-side timeouts.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 60_000;
  server.timeout = 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.listenHost, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const origin = `http://${options.advertiseHost ?? options.listenHost}:${String(port)}`;

  return {
    baseUrl: `${origin}${upstreamPath}`,
    fakeKey,
    totals: () => ({ calls, refused, usage: total, estimatedCalls }),
    swapModel: (next) => {
      if (next.baseUrl !== model.baseUrl || next.apiFormat !== model.apiFormat) {
        log.warn("the new credentials name another model endpoint: kept the one in place");
        return false;
      }
      // The old token is dropped here; a request in flight holds it until it ends.
      model = next;
      log.info("the model token changed", { subscriptionId: next.subscriptionId ?? null });
      return true;
    },
    revoke: () => {
      revoked = true;
    },
    close: async () => {
      revoked = true;
      for (const state of usageSent.values()) {
        if (state.timer !== null) {
          clearTimeout(state.timer);
        }
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      agent.destroy();
    },
  };
};
