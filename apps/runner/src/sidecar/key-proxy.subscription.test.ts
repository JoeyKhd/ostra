import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readClaudeSubscriptionReply } from "@ostra/adapter-claude-code";
import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { claudeSubscriptionIdSchema, taskIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, SpendCap, SubscriptionLimit, SubscriptionUsage, TaskEventOf } from "@ostra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeAnthropic } from "../testing/fake-anthropic.ts";
import type { FakeAnthropic } from "../testing/fake-anthropic.ts";
import { SUBSCRIPTION_USAGE_MIN_MS, startKeyProxy } from "./key-proxy.ts";
import type { KeyProxy, ModelCredentials, RateLimit, SpendCapReached, SubscriptionRefusal, UpstreamRefusal } from "./key-proxy.ts";

// Milestone 12's ticket 07 at the key proxy: a member's Claude subscription on the `bearer` scheme,
// the token swapped on `credentials.changed`, each reply read for the subscription's figures, its
// limit and its refusal, and Claude Code's own paths. Against the fake Anthropic API, which names
// each credential by the marker of the test token it was, never by its value.

const WORK_TOKEN = "sk-ant-oat01-work-subscription-token-0123456789";
const PERSONAL_TOKEN = "sk-ant-oat01-personal-subscription-token-9876543210";
const KEY_TOKEN = "sk-ant-api03-a-providers-key-for-the-key-session";
const OAUTH_BETA = "oauth-2025-04-20,claude-code-20250219";
const taskId = taskIdSchema.parse("task-kp-subscription");
const work = claudeSubscriptionIdSchema.parse("0196f1a0-0000-7000-8000-0000000000a1");
const personal = claudeSubscriptionIdSchema.parse("0196f1a0-0000-7000-8000-0000000000a2");

type Harness = {
  readonly proxy: KeyProxy;
  readonly usage: TaskEventOf<"usage.recorded">[];
  readonly logs: LogRecord[];
  readonly figures: { readonly subscriptionId: ClaudeSubscriptionId; readonly usage: SubscriptionUsage }[];
  readonly limits: { readonly subscriptionId: ClaudeSubscriptionId; readonly limit: SubscriptionLimit }[];
  readonly subscriptionRefusals: SubscriptionRefusal[];
  readonly rateLimits: RateLimit[];
  readonly refusals: UpstreamRefusal[];
  readonly capReached: SpendCapReached[];
};

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close();
  }
});

const subscriptionModel = (baseUrl: string, token: string, subscriptionId: ClaudeSubscriptionId): ModelCredentials => ({
  baseUrl,
  apiFormat: "anthropic-messages",
  authScheme: "bearer",
  token,
  subscriptionId,
});

const startProxy = async (model: ModelCredentials, extra: { readonly now?: () => number; readonly spendCap?: SpendCap } = {}): Promise<Harness> => {
  const harness: Omit<Harness, "proxy"> = {
    usage: [],
    logs: [],
    figures: [],
    limits: [],
    subscriptionRefusals: [],
    rateLimits: [],
    refusals: [],
    capReached: [],
  };
  const proxy = await startKeyProxy({
    taskId,
    providerId: null,
    modelId: null,
    model,
    listenHost: "127.0.0.1",
    fakeKeyTtlMs: 60_000,
    logger: createLogger((record) => harness.logs.push(record)),
    onUsage: (event) => harness.usage.push(event),
    onRateLimited: (limit) => harness.rateLimits.push(limit),
    onUpstreamRefused: (refusal) => harness.refusals.push(refusal),
    onSpendCapReached: (reached) => harness.capReached.push(reached),
    readSubscriptionReply: readClaudeSubscriptionReply,
    onSubscriptionUsage: (subscriptionId, usage) => harness.figures.push({ subscriptionId, usage }),
    onSubscriptionLimit: (subscriptionId, limit) => harness.limits.push({ subscriptionId, limit }),
    onSubscriptionRefused: (refusal) => harness.subscriptionRefusals.push(refusal),
    ...(extra.now === undefined ? {} : { now: extra.now }),
    ...(extra.spendCap === undefined ? {} : { spendCap: extra.spendCap }),
  });
  closers.push(proxy.close);
  return { proxy, ...harness };
};

const fakeApi = async (): Promise<FakeAnthropic> => {
  const api = await startFakeAnthropic({ tokens: { work: WORK_TOKEN, personal: PERSONAL_TOKEN, key: KEY_TOKEN } });
  closers.push(api.close);
  return api;
};

const messagesBody = (stream: boolean, text = "Say hello in a few words."): string =>
  JSON.stringify({ model: "claude-sonnet-5-5", stream, max_tokens: 256, messages: [{ role: "user", content: text }] });

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A call as Claude Code makes it on a subscription: the placeholder as a bearer, the OAuth beta, `?beta=true`. */
const claudeCall = async (
  proxy: KeyProxy,
  body: string,
  options: { readonly path?: string; readonly method?: string; readonly placeholder?: string } = {},
): Promise<{ readonly status: number; readonly text: string }> => {
  const method = options.method ?? "POST";
  const response = await fetch(`${proxy.baseUrl}${options.path ?? "/v1/messages?beta=true"}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${options.placeholder ?? proxy.fakeKey}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": OAUTH_BETA,
      "user-agent": "claude-cli/2.1.337 (external, sdk-ts)",
    },
    ...(method === "GET" || method === "HEAD" ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
};

const unified = (fiveHour: string, fiveHourReset: number, sevenDay: string, sevenDayReset: number): Readonly<Record<string, string>> => ({
  status: "allowed",
  "5h-utilization": fiveHour,
  "5h-reset": String(fiveHourReset),
  "7d-utilization": sevenDay,
  "7d-reset": String(sevenDayReset),
  "overage-status": "rejected",
});

/** Every value a test must never find: the subscriptions' tokens. */
const leaks = (harness: Harness, ...texts: readonly string[]): readonly string[] => {
  const seen = JSON.stringify([harness.logs, harness.usage, harness.figures, harness.limits, harness.subscriptionRefusals, texts]);
  return [WORK_TOKEN, PERSONAL_TOKEN].filter((token) => seen.includes(token));
};

describe("F-018: the key proxy on a member's subscription", () => {
  it("F-018/c8: on a subscription session the fake API sees the token in use as Authorization: Bearer, and after credentials.changed the next request carries the other subscription's token and the old one is in no later request, the agent's placeholder nowhere, anthropic-beta and the body byte for byte as the agent sent them", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    const first = messagesBody(false, "the first call");
    const answer = await claudeCall(harness.proxy, first);
    expect(answer.status).toBe(200);

    expect(harness.proxy.swapModel(subscriptionModel(api.baseUrl, PERSONAL_TOKEN, personal))).toBe(true);
    const second = messagesBody(true, "the second call");
    const third = messagesBody(false, "the third call");
    expect((await claudeCall(harness.proxy, second)).status).toBe(200);
    expect((await claudeCall(harness.proxy, third)).status).toBe(200);

    const requests = api.requests();
    expect(requests.map((request) => request.credential)).toEqual([
      { header: "authorization", marker: "work" },
      { header: "authorization", marker: "personal" },
      { header: "authorization", marker: "personal" },
    ]);
    // The placeholder is no token the API knows: it would read `unknown`.
    expect(requests.every((request) => request.credential.marker !== "unknown")).toBe(true);
    for (const request of requests) {
      expect(request.path).toBe("/v1/messages");
      expect(request.query).toBe("?beta=true");
      expect(request.anthropicBeta).toBe(OAUTH_BETA);
      expect(request.headerNames).toEqual(expect.arrayContaining(["anthropic-version", "anthropic-beta", "user-agent", "authorization"]));
      expect(request.headerNames).not.toContain("x-api-key");
    }
    expect(requests.map((request) => request.bodySha256)).toEqual([sha256(first), sha256(second), sha256(third)]);
    expect(leaks(harness, answer.text)).toEqual([]);
  });

  it("F-018/c8: passes Claude Code's own request headers, so a subscription's call reaches the API as Claude Code sent it, and still nothing that names who pays", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    const response = await fetch(`${harness.proxy.baseUrl}/v1/messages?beta=true`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${harness.proxy.fakeKey}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": OAUTH_BETA,
        "user-agent": "claude-cli/2.1.337 (external, sdk-ts)",
        "x-app": "cli",
        "x-claude-code-session-id": "4f1c2b9e-session",
        "x-stainless-os": "Linux",
        "x-stainless-retry-count": "0",
        "anthropic-dangerous-direct-browser-access": "true",
        "anthropic-organization": "someone-else",
        "x-anything": "else",
      },
      body: messagesBody(false),
    });
    expect(response.status).toBe(200);
    await response.text();
    const [seen] = api.requests();
    expect(seen?.headerNames.filter((name) => !["connection", "content-length", "host", "accept-encoding"].includes(name))).toEqual([
      "accept",
      "anthropic-beta",
      "anthropic-dangerous-direct-browser-access",
      "anthropic-version",
      "authorization",
      "content-type",
      "user-agent",
      "x-app",
      "x-claude-code-session-id",
      "x-stainless-os",
      "x-stainless-retry-count",
    ]);
  });

  it("F-018/c8: a request in flight finishes on the token it was sent with, and its reply names that token's subscription", async () => {
    // A raw upstream that holds its first answer until the test lets it go.
    const seen: string[] = [];
    let release: (() => void) | undefined;
    const upstream = createServer((request: IncomingMessage, response: ServerResponse) => {
      seen.push(request.headers.authorization === `Bearer ${WORK_TOKEN}` ? "work" : request.headers.authorization === `Bearer ${PERSONAL_TOKEN}` ? "personal" : "other");
      request.resume();
      const answer = (): void => {
        response
          .writeHead(429, {
            "content-type": "application/json",
            "anthropic-ratelimit-unified-status": "rejected",
            "anthropic-ratelimit-unified-5h-utilization": "1",
            "anthropic-ratelimit-unified-5h-reset": "1900000000",
            "anthropic-ratelimit-unified-representative-claim": "five_hour",
          })
          .end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "limit" } }));
      };
      if (seen.length === 1) {
        release = answer;
      } else {
        answer();
      }
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          upstream.closeAllConnections();
          upstream.close(() => {
            resolve();
          });
        }),
    );
    const address: AddressInfo | string | null = upstream.address();
    const baseUrl = `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}`;
    const harness = await startProxy(subscriptionModel(baseUrl, WORK_TOKEN, work));

    const inFlight = claudeCall(harness.proxy, messagesBody(false));
    await expect.poll(() => seen.length).toBe(1);
    expect(harness.proxy.swapModel(subscriptionModel(baseUrl, PERSONAL_TOKEN, personal))).toBe(true);
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(429);
    release?.();
    expect((await inFlight).status).toBe(429);

    expect(seen).toEqual(["work", "personal"]);
    // Each 429 is the limit of the subscription whose token made the request.
    expect(harness.limits.map((item) => item.subscriptionId).sort()).toEqual([work, personal].sort());
  });

  it("F-018/c8: the placeholder is refused for another task", async () => {
    const api = await fakeApi();
    const mine = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    const another = await startProxy(subscriptionModel(api.baseUrl, PERSONAL_TOKEN, personal));
    const answer = await claudeCall(another.proxy, messagesBody(false), { placeholder: mine.proxy.fakeKey });
    expect(answer.status).toBe(401);
    expect(api.requests()).toEqual([]);
  });

  it("keeps the token in place when the new credentials name another endpoint", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    expect(harness.proxy.swapModel(subscriptionModel("https://elsewhere.invalid", PERSONAL_TOKEN, personal))).toBe(false);
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(200);
    expect(api.requests().map((request) => request.credential.marker)).toEqual(["work"]);
  });

  it("F-018/c11: scripted headers become subscription.usage with the request's subscriptionId, the 5-hour and weekly figures, the status and overage, once per change", async () => {
    const api = await fakeApi();
    let clock = 1_000_000;
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work), { now: () => clock });
    api.script(
      { kind: "ok", unified: unified("0.42", 1_900_000_000, "0.18", 1_900_400_000) },
      { kind: "ok", unified: unified("0.42", 1_900_000_000, "0.18", 1_900_400_000) },
      { kind: "ok", unified: { ...unified("0.43", 1_900_000_000, "0.18", 1_900_400_000), "overage-status": "allowed" } },
    );
    await claudeCall(harness.proxy, messagesBody(true));
    clock += SUBSCRIPTION_USAGE_MIN_MS * 2;
    await claudeCall(harness.proxy, messagesBody(false));
    expect(harness.figures).toHaveLength(1);
    clock += SUBSCRIPTION_USAGE_MIN_MS * 2;
    await claudeCall(harness.proxy, messagesBody(false));

    expect(harness.figures).toEqual([
      {
        subscriptionId: work,
        usage: {
          fiveHour: { used: 0.42, resetAt: 1_900_000_000_000 },
          sevenDay: { used: 0.18, resetAt: 1_900_400_000_000 },
          status: "allowed",
          overageInUse: false,
        },
      },
      {
        subscriptionId: work,
        usage: {
          fiveHour: { used: 0.43, resetAt: 1_900_000_000_000 },
          sevenDay: { used: 0.18, resetAt: 1_900_400_000_000 },
          status: "allowed",
          overageInUse: true,
        },
      },
    ]);
  });

  it("F-018/c11: sends a subscription's figures at most once a second: a change inside the second waits for its end, and only the last one goes", async () => {
    const api = await fakeApi();
    let clock = 1_000_000;
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work), { now: () => clock });
    api.script(
      { kind: "ok", unified: unified("0.10", 1_900_000_000, "0.05", 1_900_400_000) },
      { kind: "ok", unified: unified("0.11", 1_900_000_000, "0.05", 1_900_400_000) },
      { kind: "ok", unified: unified("0.12", 1_900_000_000, "0.05", 1_900_400_000) },
    );
    await claudeCall(harness.proxy, messagesBody(false));
    clock += 100;
    await claudeCall(harness.proxy, messagesBody(false));
    clock += 100;
    await claudeCall(harness.proxy, messagesBody(false));
    expect(harness.figures.map((item) => item.usage.fiveHour?.used)).toEqual([0.1]);
    clock += SUBSCRIPTION_USAGE_MIN_MS;
    await expect.poll(() => harness.figures.map((item) => item.usage.fiveHour?.used), { timeout: 5_000 }).toEqual([0.1, 0.12]);
  });

  it("F-018/c12: a 429 at the 5-hour limit is the subscription's limit with the reset from -reset, passed to the agent, and never a provider's hold", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    api.script({ kind: "limit", window: "five_hour", resetSeconds: 1_900_000_000 });
    const answer = await claudeCall(harness.proxy, messagesBody(true));
    expect(answer.status).toBe(429);
    expect(answer.text).toContain("rate_limit_error");
    expect(harness.limits).toEqual([{ subscriptionId: work, limit: { window: "five_hour", resetAt: 1_900_000_000_000 } }]);
    expect(harness.rateLimits).toEqual([]);
    expect(harness.refusals).toEqual([]);
    expect(harness.figures.at(-1)?.usage.status).toBe("rejected");
  });

  it("F-018/c12: a 429 without a reset sends resetAt null", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    api.script({ kind: "limit", window: "seven_day", resetSeconds: null });
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(429);
    expect(harness.limits).toEqual([{ subscriptionId: work, limit: { window: "seven_day", resetAt: null } }]);
    expect(harness.rateLimits).toEqual([]);
  });

  it("F-018/c12: a key session's 429 still holds its provider, and reads no subscription", async () => {
    const api = await fakeApi();
    const harness = await startProxy({ baseUrl: api.baseUrl, apiFormat: "anthropic-messages", authScheme: "x-api-key", token: KEY_TOKEN });
    api.script({ kind: "rate-limited", retryAfterSeconds: 7 });
    const response = await fetch(`${harness.proxy.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": harness.proxy.fakeKey, "anthropic-version": "2023-06-01" },
      body: messagesBody(false),
    });
    expect(response.status).toBe(429);
    await response.text();
    expect(api.requests().map((request) => request.credential)).toEqual([{ header: "x-api-key", marker: "key" }]);
    expect(harness.rateLimits).toEqual([{ status: 429, retryAfterMs: 7_000 }]);
    expect(harness.limits).toEqual([]);
    expect(harness.figures).toEqual([]);
  });

  it("F-018: a 401 on a subscription is that subscription refused, never the task's failed token", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    api.script({ kind: "refused", status: 401 });
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(401);
    expect(harness.subscriptionRefusals).toEqual([{ subscriptionId: work, status: 401 }]);
    expect(harness.refusals).toEqual([]);
  });

  it("F-018: the spend cap counts a subscription session's tokens, as an unpriced model's", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work), { spendCap: { capTokens: 30, spentTokens: 0 } });
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(200);
    expect((await claudeCall(harness.proxy, messagesBody(false))).status).toBe(200);
    const refused = await claudeCall(harness.proxy, messagesBody(false));
    expect(refused.status).toBe(400);
    expect(harness.capReached).toEqual([{ observed: 38, unit: "tokens" }]);
    expect(api.requests()).toHaveLength(2);
  });
});

describe("F-089: Claude Code's paths at the key proxy", () => {
  it("F-089: each Claude Code path reaches the fake with the real key and the agent's headers; count_tokens and models carry no tokens; HEAD /api/hello isn't recorded; a streamed beta reply's usage is counted to the token", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));

    const hello = await fetch(`${harness.proxy.baseUrl}/api/hello`, { method: "HEAD", headers: { authorization: `Bearer ${harness.proxy.fakeKey}` } });
    expect(hello.status).toBe(200);
    expect((await claudeCall(harness.proxy, messagesBody(false), { path: "/v1/messages/count_tokens?beta=true" })).status).toBe(200);
    expect((await claudeCall(harness.proxy, "", { path: "/v1/models?limit=1000", method: "GET" })).status).toBe(200);
    const streamed = await claudeCall(harness.proxy, messagesBody(true));
    expect(streamed.status).toBe(200);
    expect(streamed.text).toContain("event: message_stop");

    const requests = api.requests();
    expect(requests.map((request) => `${request.method} ${request.path}${request.query}`)).toEqual([
      "POST /v1/messages/count_tokens?beta=true",
      "GET /v1/models?limit=1000",
      "POST /v1/messages?beta=true",
    ]);
    for (const request of requests) {
      expect(request.credential).toEqual({ header: "authorization", marker: "work" });
      expect(request.anthropicBeta).toBe(OAUTH_BETA);
      expect(request.headerNames).toEqual(expect.arrayContaining(["anthropic-version", "anthropic-beta", "user-agent"]));
    }
    // The warm-up isn't a call; the count and the model list are, with no tokens and no estimate.
    expect(harness.proxy.totals().calls).toBe(3);
    expect(harness.proxy.totals().estimatedCalls).toBe(0);
    expect(harness.usage).toEqual([
      {
        kind: "usage.recorded",
        providerId: null,
        modelId: null,
        inputTokens: 12,
        outputTokens: 7,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimated: false,
      },
    ]);
  });

  it("F-089: Claude Code's paths are the only new ones: anything else under them is refused before the token goes near it", async () => {
    const api = await fakeApi();
    const harness = await startProxy(subscriptionModel(api.baseUrl, WORK_TOKEN, work));
    for (const [method, path] of [
      ["POST", "/v1/messages/batches"],
      ["GET", "/api/hello"],
      ["POST", "/api/oauth/usage"],
      ["GET", "/v1/messages/count_tokens"],
    ] as const) {
      expect((await claudeCall(harness.proxy, method === "GET" ? "" : messagesBody(false), { path, method })).status).toBe(403);
    }
    expect(api.requests()).toEqual([]);
  });
});
