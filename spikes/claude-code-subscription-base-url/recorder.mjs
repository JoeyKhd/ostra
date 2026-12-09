// A recording stand-in for Anthropic's Messages API, and a refusing forward proxy for every
// other host. Throwaway spike code (AGENTS.md): no dependency, Node's own `http` only.
//
// It records, for each request: the method, the path and query, the header NAMES, which headers
// carry the placeholder credential (never a value), the `anthropic-beta` values, and the body's
// `model` and `stream` fields. It records no other header value and no body content. The
// placeholder is a made-up string the driver generates, never a real token.
//
// - A request in origin form (`POST /v1/messages`) is a call to the base URL: it gets a canned
//   Messages API answer (SSE when the body asks to stream), so the CLI ends its turn.
// - `CONNECT host:port`, or a request in absolute form for another host, is a call that went to
//   the proxy (`HTTPS_PROXY`, `HTTP_PROXY`): it's recorded with its host and refused with a 403,
//   so nothing leaves the machine.

import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const CANNED_TEXT = "spike reply";

// Strings of the bundled Claude Code 2.1.337 (claude.exe of @anthropic-ai/claude-agent-sdk-win32-x64
// 0.3.337, near byte 307977671 and 307982377): the identity lines a system prompt can start with,
// and the prefix of its attribution block.
const SYSTEM_IDENTITY_LINES = [
  "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
  "You are Claude Code, Anthropic's official CLI for Claude.",
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
];
const ATTRIBUTION_PREFIX = "x-anthropic-billing-header:";

const sse = (model) =>
  [
    ["message_start", { type: "message_start", message: { id: "msg_spike", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: CANNED_TEXT } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }],
    ["message_stop", { type: "message_stop" }],
  ]
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");

const message = (model) => ({
  id: "msg_spike",
  type: "message",
  role: "assistant",
  model,
  content: [{ type: "text", text: CANNED_TEXT }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
});

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
};

/** Which headers carry the placeholder, by name only. */
const placeholderHeaders = (headers, placeholder) =>
  Object.entries(headers)
    .filter(([, value]) => (Array.isArray(value) ? value.join(",") : String(value)).includes(placeholder))
    .map(([name]) => name);

/** How the placeholder sits in a header, without its value: `Bearer <placeholder>` or bare. */
const placeholderShape = (headers, name, placeholder) => {
  const value = String(headers[name]);
  if (value === placeholder) return "exact";
  if (value === `Bearer ${placeholder}`) return "Bearer <placeholder>";
  return "contains";
};

/**
 * Starts the recorder on 127.0.0.1 and an ephemeral port.
 * `placeholders` maps a label (`oauth`, `apiKey`) to the made-up string to look for.
 */
/**
 * Made-up `anthropic-ratelimit-unified-*` headers, in the names and formats the bundled Claude Code
 * reads (claude.exe near bytes 310751076 and 310753494: epoch seconds for resets, a fraction for
 * utilization). `rejected` is the shape of a subscription at its 5-hour limit; `warning` is one
 * close to it. The values are invented: only Claude Code's reading of them is under test.
 */
const unifiedHeaders = (state) => {
  const now = Math.floor(Date.now() / 1000);
  const fiveHourReset = String(now + 2 * 3600);
  const weekReset = String(now + 3 * 86400);
  return {
    "anthropic-ratelimit-unified-status": state === "rejected" ? "rejected" : "allowed_warning",
    "anthropic-ratelimit-unified-reset": fiveHourReset,
    "anthropic-ratelimit-unified-representative-claim": "five_hour",
    "anthropic-ratelimit-unified-fallback": "unavailable",
    "anthropic-ratelimit-unified-5h-status": state === "rejected" ? "rejected" : "allowed_warning",
    "anthropic-ratelimit-unified-5h-utilization": state === "rejected" ? "1.0" : "0.93",
    "anthropic-ratelimit-unified-5h-reset": fiveHourReset,
    "anthropic-ratelimit-unified-7d-status": "allowed",
    "anthropic-ratelimit-unified-7d-utilization": "0.41",
    "anthropic-ratelimit-unified-7d-reset": weekReset,
    "anthropic-ratelimit-unified-overage-status": "rejected",
    "anthropic-ratelimit-unified-overage-disabled-reason": "org_level_disabled",
  };
};

/** `answer`: `ok` (a canned reply), `ok-unified` (the same with a near-limit header set), `limit` (a 429 at the 5-hour limit). */
export const startRecorder = async ({ logFile, placeholders, holdMs = 0, answer = "ok" }) => {
  const record = (entry) => {
    appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  };
  const where = (headers, bodyText, url) =>
    Object.fromEntries(
      Object.entries(placeholders).map(([label, value]) => {
        const names = placeholderHeaders(headers, value);
        return [
          label,
          {
            headers: names.map((name) => ({ name, shape: placeholderShape(headers, name, value) })),
            inUrl: url.includes(value),
            inBody: bodyText.includes(value),
          },
        ];
      }),
    );

  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const bodyText = body.toString("utf8");
    const url = req.url ?? "/";
    const absolute = /^https?:\/\//i.test(url);
    let ownHost = true;
    let host = req.headers.host ?? "";
    if (absolute) {
      const parsed = new URL(url);
      host = parsed.host;
      ownHost = parsed.host === `127.0.0.1:${server.address().port}`;
    }
    const path = absolute ? new URL(url).pathname + new URL(url).search : url;
    let model = null;
    let stream = null;
    let bodyKeys = null;
    let metadataKeys = null;
    let systemBlocks = null;
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed === "object") {
        model = typeof parsed.model === "string" ? parsed.model : null;
        stream = typeof parsed.stream === "boolean" ? parsed.stream : null;
        bodyKeys = Object.keys(parsed).sort();
        metadataKeys = parsed.metadata && typeof parsed.metadata === "object" ? Object.keys(parsed.metadata).sort() : null;
        // The system prompt is Claude Code's own text, not the user's: for each block, only what
        // it starts with, among the identity lines and the attribution block Claude Code writes
        // (the binary's own strings), and for the attribution block its field names, no values.
        const blocks = typeof parsed.system === "string" ? [{ type: "text", text: parsed.system }] : Array.isArray(parsed.system) ? parsed.system : [];
        systemBlocks = blocks.map((block) => {
          const text = typeof block?.text === "string" ? block.text : "";
          const identity = SYSTEM_IDENTITY_LINES.find((line) => text.startsWith(line));
          const attribution = text.startsWith(ATTRIBUTION_PREFIX);
          return {
            chars: text.length,
            cacheControl: block?.cache_control !== undefined,
            startsWith: identity ?? (attribution ? ATTRIBUTION_PREFIX : "other"),
            ...(attribution ? { attributionFields: [...text.matchAll(/(\w+)=/g)].map((m) => m[1]) } : {}),
          };
        });
      }
    } catch {
      // not JSON
    }
    const beta = req.headers["anthropic-beta"];
    const entry = {
      kind: absolute ? (ownHost ? "base-url-via-proxy" : "other-host-via-proxy") : "base-url",
      method: req.method,
      ...(absolute && !ownHost ? { host } : {}),
      path,
      headerNames: Object.keys(req.headers).sort(),
      placeholder: where(req.headers, bodyText, url),
      anthropicBeta: beta === undefined ? null : String(beta).split(",").map((v) => v.trim()),
      bodyBytes: body.length,
      model,
      stream,
      bodyKeys,
      metadataKeys,
      systemBlocks,
    };

    if (absolute && !ownHost) {
      record({ ...entry, answered: 403 });
      res.writeHead(403, { "content-type": "text/plain" }).end("spike proxy: refused");
      return;
    }

    const route = path.split("?")[0];
    if (route === "/api/hello") {
      record({ ...entry, answered: 200 });
      res.writeHead(200).end();
      return;
    }
    if (req.method === "POST" && route === "/v1/messages/count_tokens") {
      record({ ...entry, answered: 200 });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
      return;
    }
    if (req.method === "POST" && route === "/v1/messages") {
      if (answer === "limit") {
        record({ ...entry, answered: 429 });
        const payload = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "spike recorder: made-up subscription limit" } });
        res.writeHead(429, { "content-type": "application/json", "request-id": "req_spike", ...unifiedHeaders("rejected") }).end(payload);
        return;
      }
      record({ ...entry, answered: 200 });
      if (holdMs > 0) await new Promise((r) => setTimeout(r, holdMs));
      const m = model ?? "claude-spike";
      const extra = answer === "ok-unified" ? unifiedHeaders("warning") : {};
      if (stream === true) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...extra });
        res.end(sse(m));
      } else {
        res.writeHead(200, { "content-type": "application/json", ...extra }).end(JSON.stringify(message(m)));
      }
      return;
    }
    record({ ...entry, answered: 404 });
    res
      .writeHead(404, { "content-type": "application/json" })
      .end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "spike recorder: no such route" } }));
  });

  // A forward proxy's tunnel request: record the host it asked for, and refuse it.
  server.on("connect", (req, socket) => {
    record({
      kind: "other-host-via-proxy",
      method: "CONNECT",
      host: req.url,
      headerNames: Object.keys(req.headers).sort(),
      placeholder: where(req.headers, "", req.url ?? ""),
      answered: 403,
    });
    socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
