import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";

// A fake Anthropic API behind the key proxy (milestone 12's ticket 07, spec section 8), as Claude
// Code calls it: `POST /v1/messages?beta=true` streamed or not, `POST /v1/messages/count_tokens`,
// `GET /v1/models` and `HEAD /api/hello`. It records each request's method, path, query, header
// names, a hash of its body, and which header held which credential. A credential is named by the
// marker the test gave its token ("work", "personal", "key"), or `unknown`, never by its value.
// No header's value is kept but `anthropic-beta`. A reply is scripted: the unified rate-limit
// headers of a member's subscription, a 429 at a limit with or without its reset, or a 401 or 403.
// Test only.

/** Which header carried a credential, and whose token it was. */
export type FakeAnthropicCredential = {
  readonly header: "authorization" | "x-api-key" | null;
  /** The marker of the token the test registered, `unknown` for any other, `null` with none. */
  readonly marker: string | null;
};

export type FakeAnthropicRequest = {
  readonly method: string;
  readonly path: string;
  /** The query, as sent: `?beta=true` on Claude Code's messages. */
  readonly query: string;
  /** Every header's name, lower-case and sorted. */
  readonly headerNames: readonly string[];
  readonly credential: FakeAnthropicCredential;
  /** The one value kept: the beta switches the agent turned on. */
  readonly anthropicBeta: string | null;
  /** The body's SHA-256, so a test checks it passed byte for byte without keeping it. */
  readonly bodySha256: string;
  readonly status: number;
};

/** The unified rate-limit headers' values, by their name after `anthropic-ratelimit-unified-`. */
export type UnifiedHeaders = Readonly<Record<string, string>>;

/** How the next model call is answered. */
export type FakeAnthropicReply =
  | { readonly kind: "ok"; readonly unified?: UnifiedHeaders }
  /** A 429 at a subscription's limit: the window's claim, and its reset in Unix seconds unless `null`. */
  | { readonly kind: "limit"; readonly window: "five_hour" | "seven_day"; readonly resetSeconds: number | null }
  /** A 429 a key's provider answers: `Retry-After` only. */
  | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number }
  | { readonly kind: "refused"; readonly status: 401 | 403 };

export type FakeAnthropicOptions = {
  /** The tokens it takes, by the marker a test names them by. */
  readonly tokens: Readonly<Record<string, string>>;
  /** What each answered model call reports using. */
  readonly usage?: { readonly input: number; readonly output: number };
  readonly models?: readonly string[];
};

export type FakeAnthropic = {
  /** The API's origin: Claude Code's `ANTHROPIC_BASE_URL`, and a subscription's model base URL. */
  readonly baseUrl: string;
  readonly requests: () => readonly FakeAnthropicRequest[];
  /** Queues the answers of the next model calls, in order; once they're used, calls are answered `ok`. */
  readonly script: (...replies: readonly FakeAnthropicReply[]) => void;
  readonly close: () => Promise<void>;
};

const UNIFIED = "anthropic-ratelimit-unified-";

const messagesHeadSchema = z.looseObject({ stream: z.boolean().optional(), model: z.string().optional() });

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks);
};

const single = (value: string | readonly string[] | undefined): string | null => (typeof value === "string" ? value : (value?.[0] ?? null));

const credentialOf = (headers: IncomingHttpHeaders, tokens: Readonly<Record<string, string>>): FakeAnthropicCredential => {
  const markerOf = (token: string): string => Object.entries(tokens).find(([, value]) => value === token)?.[0] ?? "unknown";
  const authorization = single(headers.authorization);
  if (authorization !== null) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    return { header: "authorization", marker: bearer === undefined ? "unknown" : markerOf(bearer) };
  }
  const apiKey = single(headers["x-api-key"]);
  return apiKey === null ? { header: null, marker: null } : { header: "x-api-key", marker: markerOf(apiKey) };
};

const unifiedHeaders = (values: UnifiedHeaders): Record<string, string> => Object.fromEntries(Object.entries(values).map(([name, value]) => [`${UNIFIED}${name}`, value]));

const errorBody = (type: string, message: string): string => JSON.stringify({ type: "error", error: { type, message } });

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export const startFakeAnthropic = async (options: FakeAnthropicOptions): Promise<FakeAnthropic> => {
  const recorded: FakeAnthropicRequest[] = [];
  const queue: FakeAnthropicReply[] = [];
  const usage = options.usage ?? { input: 12, output: 7 };

  const answerMessages = (response: ServerResponse, body: Buffer): number => {
    const reply = queue.shift() ?? { kind: "ok" };
    switch (reply.kind) {
      case "refused": {
        const payload = errorBody(reply.status === 401 ? "authentication_error" : "permission_error", "the fake API refused this token");
        response.writeHead(reply.status, { "content-type": "application/json" }).end(payload);
        return reply.status;
      }
      case "rate-limited": {
        response.writeHead(429, { "content-type": "application/json", "retry-after": String(reply.retryAfterSeconds) }).end(errorBody("rate_limit_error", "rate limited"));
        return 429;
      }
      case "limit": {
        const prefix = reply.window === "five_hour" ? "5h" : "7d";
        const headers = unifiedHeaders({
          status: "rejected",
          [`${prefix}-utilization`]: "1",
          "representative-claim": reply.window,
          ...(reply.resetSeconds === null ? {} : { [`${prefix}-reset`]: String(reply.resetSeconds), reset: String(reply.resetSeconds) }),
        });
        response.writeHead(429, { "content-type": "application/json", ...headers }).end(errorBody("rate_limit_error", "the subscription is at its usage limit"));
        return 429;
      }
      case "ok":
        break;
      default:
        return reply satisfies never;
    }
    let head: z.infer<typeof messagesHeadSchema> = {};
    try {
      const parsed = messagesHeadSchema.safeParse(JSON.parse(body.toString("utf8")));
      head = parsed.success ? parsed.data : {};
    } catch {
      head = {};
    }
    const model = head.model ?? "claude-sonnet-5-5";
    const extra = unifiedHeaders(reply.unified ?? {});
    if (head.stream === true) {
      response.writeHead(200, { "content-type": "text/event-stream", ...extra });
      response.write(sse("message_start", { type: "message_start", message: { id: "msg_fake", type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: usage.input, output_tokens: 1 } } }));
      response.write(sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
      response.write(sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }));
      response.write(sse("content_block_stop", { type: "content_block_stop", index: 0 }));
      response.write(sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output } }));
      response.end(sse("message_stop", { type: "message_stop" }));
      return 200;
    }
    response.writeHead(200, { "content-type": "application/json", ...extra }).end(
      JSON.stringify({
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: usage.input, output_tokens: usage.output },
      }),
    );
    return 200;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://fake-anthropic.invalid");
    const method = request.method ?? "GET";
    const body = await readBody(request);
    const credential = credentialOf(request.headers, options.tokens);
    let status: number;
    if (credential.marker === null || credential.marker === "unknown") {
      status = 401;
      response.writeHead(401, { "content-type": "application/json" }).end(errorBody("authentication_error", "invalid credential"));
    } else if (method === "HEAD" && url.pathname === "/api/hello") {
      status = 200;
      response.writeHead(200).end();
    } else if (method === "POST" && url.pathname === "/v1/messages") {
      status = answerMessages(response, body);
    } else if (method === "POST" && url.pathname === "/v1/messages/count_tokens") {
      status = 200;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: usage.input }));
    } else if (method === "GET" && url.pathname === "/v1/models") {
      status = 200;
      const data = (options.models ?? ["claude-sonnet-5-5"]).map((id) => ({ type: "model", id, display_name: id, created_at: "2026-12-01T00:00:00Z" }));
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null }));
    } else {
      status = 404;
      response.writeHead(404, { "content-type": "application/json" }).end(errorBody("not_found_error", "no such route"));
    }
    recorded.push({
      method,
      path: url.pathname,
      query: url.search,
      headerNames: Object.keys(request.headers).map((name) => name.toLowerCase()).sort(),
      credential,
      anthropicBeta: single(request.headers["anthropic-beta"]),
      bodySha256: createHash("sha256").update(body).digest("hex"),
      status,
    });
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
      else response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    requests: () => [...recorded],
    script: (...replies) => {
      queue.push(...replies);
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
};
