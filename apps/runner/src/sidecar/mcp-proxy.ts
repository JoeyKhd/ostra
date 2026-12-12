import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import type { Logger } from "@ostra/adapter-sdk";
import type { EpochMs, TaskId, TaskMcpRefreshRefusalCode } from "@ostra/protocol";

// The sidecar's MCP proxy (ticket 29, ADR 0030, ADR 0049; extended milestone 16, F-174, ADR 0079):
// the profile's HTTP MCP servers (external remote servers and core's built-in Docs/Notion REST
// endpoints), as the agent reaches them. Beside the key proxy, on loopback on `host` and on the box
// network on `docker`, it answers at `/<random>/mcp/<name>` only, for each server the spec names,
// and forwards streamable HTTP (a POST, and the SSE stream of its replies, a GET, and a session's
// DELETE) to the server's real URL with the headers from the task's credentials. The agent sees
// only the proxy's address: never the server's URL, never its headers.
//
// Minor 12 (F-174, ADR 0079): forwards MCP 2026-07-28 non-credential headers (`mcp-method`,
// `mcp-name`, `mcp-param-*`) while stripping all agent credentials; buffers small JSON-RPC request
// bodies (up to 1 MiB) on `refreshable` routes for a single serialized refresh via core on upstream
// `401` (or proactively within 60 s of `expiresAt`); and reports `403 insufficient_scope`
// challenges to core without blocking the `403` to the agent. Requests, headers, tokens and replies
// are never logged; lines carry server names, statuses, codes and byte counts only.

export type McpProxyRoute = {
  /** The server's name in the profile. */
  readonly name: string;
  /** Its path on the proxy, from the spec (`/mcp/<name>`). */
  readonly proxyPath: string;
  /** The server's real URL and headers, from the credentials. Never logged. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Minor 12 (F-174, ADR 0079): whether the proxy may refresh headers via core on 401 or near `expiresAt`. */
  readonly refreshable?: boolean;
  /** Minor 12 (F-174, ADR 0079): when the current access token expires, in ms since the epoch. */
  readonly expiresAt?: EpochMs;
};

/** What `refreshRoute` returns: fresh headers (never a refresh token), or why core refused. */
export type McpRouteRefreshResult =
  | {
      readonly ok: true;
      readonly headers: Readonly<Record<string, string>>;
      readonly expiresAt?: EpochMs;
    }
  | {
      readonly ok: false;
      readonly code: TaskMcpRefreshRefusalCode | "unavailable";
    };

export type McpProxyOptions = {
  readonly taskId: TaskId;
  readonly routes: readonly McpProxyRoute[];
  readonly listenHost: string;
  readonly advertiseHost?: string;
  readonly port?: number;
  readonly logger: Logger;
  /**
   * Minor 12 (F-174, ADR 0079): asks core (`POST /runner/v1/tasks/:taskId/mcp/:name/refresh`) for
   * fresh access-token headers for one `refreshable` route. Never logs headers or tokens.
   */
  readonly refreshRoute?: (name: string) => Promise<McpRouteRefreshResult>;
  /**
   * Minor 12 (F-174/c5, ADR 0079): best-effort, non-blocking notification when an upstream `403`
   * carries `WWW-Authenticate` with `error="insufficient_scope"` and required scopes.
   */
  readonly onScopeChallenge?: (name: string, requiredScopes: readonly string[]) => Promise<void> | void;
  /** Clock for proactive refresh checks (`expiresAt - now() <= 60 s`). Default: `Date.now`. */
  readonly now?: () => number;
};

export type McpProxy = {
  /** The address the agent reaches a server at, by its spec's proxy path. */
  readonly urlFor: (proxyPath: string) => string;
  readonly close: () => Promise<void>;
};

/** The methods of streamable HTTP: a message, the reply stream, the session's end. */
const METHODS: ReadonlySet<string> = new Set(["POST", "GET", "DELETE"]);

/**
 * The agent's headers that go on: what streamable HTTP (`2025-*` and `2026-07-28`) reads.
 * Everything else stays, its own credentials (`authorization`, `cookie`, `x-api-key`) first.
 */
const FORWARDED_REQUEST_HEADERS: readonly string[] = [
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "mcp-method",
  "mcp-name",
];

/** MCP `2026-07-28` parameter headers (`Mcp-Param-*`). Never matches `authorization` or `cookie`. */
const MCP_PARAM_HEADER = /^mcp-param-[a-z0-9-]+$/i;

/** The server's headers that come back. Excludes `www-authenticate` so upstream URLs and OAuth challenges stay out of the box. */
const FORWARDED_RESPONSE_HEADERS: readonly string[] = ["content-type", "mcp-session-id", "cache-control"];

/** How close to `expiresAt` a `refreshable` route refreshes proactively before forwarding. */
const PROACTIVE_REFRESH_WINDOW_MS = 60_000;

/** Max request body buffered in memory for a single `401` retry on a `refreshable` route (1 MiB). */
const REFRESH_BODY_MAX_BYTES = 1_048_576;

/** Max scopes forwarded in a single `insufficient_scope` report (matching `taskMcpRefreshRequestSchema`). */
const SCOPE_CHALLENGE_MAX_SCOPES = 64;
const SCOPE_CHALLENGE_MAX_CHARS = 256;

const pick = (headers: IncomingHttpHeaders, names: readonly string[]): OutgoingHttpHeaders => {
  const out: OutgoingHttpHeaders = {};
  for (const name of names) {
    const value = headers[name];
    if (value !== undefined) {
      out[name] = value;
    }
  }
  return out;
};

const pickRequestHeaders = (headers: IncomingHttpHeaders): OutgoingHttpHeaders => {
  const out = pick(headers, FORWARDED_REQUEST_HEADERS);
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && MCP_PARAM_HEADER.test(name)) {
      out[name.toLowerCase()] = value;
    }
  }
  return out;
};

/**
 * Parses an RFC 6750 `WWW-Authenticate` header for `error="insufficient_scope"` and its `scope`
 * list. Returns the deduplicated scopes (at least one) when both are present, else `null`.
 */
export const parseInsufficientScopeHeader = (raw: string | readonly string[] | undefined): readonly string[] | null => {
  if (raw === undefined) {
    return null;
  }
  const values = typeof raw === "string" ? [raw] : raw;
  const scopes: string[] = [];
  const seen = new Set<string>();
  let matchedError = false;
  for (const header of values) {
    // Only consider Bearer challenges carrying error="insufficient_scope" (or unquoted token).
    if (!/\bBearer\b/i.test(header)) {
      continue;
    }
    const errorMatch = /(?:^|[\s,])error\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(header);
    const errorValue = errorMatch?.[1] ?? errorMatch?.[2];
    if (errorValue !== "insufficient_scope") {
      continue;
    }
    matchedError = true;
    const scopeMatch = /(?:^|[\s,])scope\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(header);
    const scopeValue = scopeMatch?.[1] ?? scopeMatch?.[2] ?? "";
    for (const part of scopeValue.split(/\s+/)) {
      const trimmed = part.trim();
      if (trimmed.length > 0 && trimmed.length <= SCOPE_CHALLENGE_MAX_CHARS && !seen.has(trimmed)) {
        seen.add(trimmed);
        scopes.push(trimmed);
        if (scopes.length >= SCOPE_CHALLENGE_MAX_SCOPES) {
          break;
        }
      }
    }
  }
  return matchedError && scopes.length > 0 ? scopes : null;
};

type BufferedBody =
  | { readonly kind: "buffered"; readonly body: Buffer }
  | { readonly kind: "overflow"; readonly prefix: Buffer }
  | { readonly kind: "aborted" };

/** Buffers up to `maxBytes` of an incoming request body; switches to streaming on overflow without losing bytes. */
const bufferRequestBody = (incoming: IncomingMessage, maxBytes: number): Promise<BufferedBody> =>
  new Promise<BufferedBody>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = (): void => {
      incoming.off("data", onData);
      incoming.off("end", onEnd);
      incoming.off("error", onError);
      incoming.off("close", onClose);
    };

    const finish = (result: BufferedBody): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (total > maxBytes) {
        incoming.pause();
        finish({ kind: "overflow", prefix: Buffer.concat(chunks) });
      }
    };

    const onEnd = (): void => {
      finish({ kind: "buffered", body: Buffer.concat(chunks) });
    };

    const onError = (): void => {
      finish({ kind: "aborted" });
    };

    const onClose = (): void => {
      if (!incoming.complete) {
        finish({ kind: "aborted" });
      }
    };

    incoming.on("data", onData);
    incoming.on("end", onEnd);
    incoming.on("error", onError);
    incoming.on("close", onClose);
  });

type RouteState = {
  readonly route: McpProxyRoute;
  headers: Readonly<Record<string, string>>;
  expiresAt: EpochMs | undefined;
  generation: number;
  inFlight: Promise<McpRouteRefreshResult> | null;
};

const refreshRefusalOf = (code: TaskMcpRefreshRefusalCode | "unavailable"): { readonly status: number; readonly error: string; readonly message: string } => {
  switch (code) {
    case "connector-not-allowed":
      return { status: 403, error: "connector-not-allowed", message: "this MCP connector is not allowed for this project" };
    case "needs-reauth":
      return { status: 503, error: "needs-reauth", message: "this MCP connector requires re-authorization" };
    case "stale-lease":
      return { status: 409, error: "stale-lease", message: "the task lease is no longer active" };
    case "unavailable":
      return { status: 502, error: "refresh-unavailable", message: "couldn't refresh the MCP connector credentials" };
    default:
      return code satisfies never;
  }
};

export const startMcpProxy = async (options: McpProxyOptions): Promise<McpProxy> => {
  const log = options.logger.child({ taskId: options.taskId, component: "mcp-proxy" });
  const now = options.now ?? Date.now;
  // The random part: only the agent's config holds it, so another process on the machine can't
  // guess a server's address (as the key proxy's fake key).
  const prefix = `/${randomBytes(16).toString("hex")}`;
  const routes = new Map<string, RouteState>(
    options.routes.map((route) => [
      `${prefix}${route.proxyPath}`,
      {
        route,
        headers: { ...route.headers },
        expiresAt: route.expiresAt,
        generation: 0,
        inFlight: null,
      },
    ]),
  );

  const refuse = (response: ServerResponse, status: number): void => {
    const body = status === 400 ? "bad request" : status === 404 ? "not found" : "method not allowed";
    response.writeHead(status, { "content-type": "text/plain" }).end(body);
  };

  const refuseRefresh = (response: ServerResponse, code: TaskMcpRefreshRefusalCode | "unavailable"): number => {
    const { status, error, message } = refreshRefusalOf(code);
    if (!response.headersSent && !response.destroyed && !response.writableEnded) {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error, message }));
    }
    return status;
  };

  /**
   * Serializes refreshes per route so concurrent 401s (or staggered 401s against the same stale
   * token generation) share one call to core and never replay a retired rotating refresh token.
   */
  const refreshState = (state: RouteState, seenGeneration: number): Promise<McpRouteRefreshResult> => {
    const refreshRoute = options.refreshRoute;
    if (state.route.refreshable !== true || refreshRoute === undefined) {
      return Promise.resolve({ ok: false, code: "unavailable" });
    }
    if (state.generation !== seenGeneration) {
      return Promise.resolve({
        ok: true,
        headers: state.headers,
        ...(state.expiresAt === undefined ? {} : { expiresAt: state.expiresAt }),
      });
    }
    if (state.inFlight !== null) {
      return state.inFlight;
    }
    const run = (async (): Promise<McpRouteRefreshResult> => {
      let result: McpRouteRefreshResult;
      try {
        result = await refreshRoute(state.route.name);
      } catch {
        result = { ok: false, code: "unavailable" };
      }
      if (result.ok) {
        state.headers = { ...result.headers };
        state.expiresAt = result.expiresAt;
        state.generation += 1;
        log.info("mcp token refreshed", { server: state.route.name });
      } else {
        log.warn("mcp token refresh refused", { server: state.route.name, code: result.code });
      }
      return result;
    })().finally(() => {
      state.inFlight = null;
    });
    state.inFlight = run;
    return run;
  };

  const reportScopeChallenge = (state: RouteState, answer: IncomingMessage): void => {
    if (answer.statusCode !== 403 || options.onScopeChallenge === undefined) {
      return;
    }
    const scopes = parseInsufficientScopeHeader(answer.headers["www-authenticate"]);
    if (scopes === null) {
      return;
    }
    log.warn("mcp insufficient scope", { server: state.route.name, scopes: scopes.length });
    const notify = options.onScopeChallenge;
    void Promise.resolve()
      .then(() => notify(state.route.name, scopes))
      .catch(() => {
        log.warn("mcp scope challenge report failed", { server: state.route.name });
      });
  };

  const buildUpstreamHeaders = (incoming: IncomingMessage, state: RouteState, target: URL): OutgoingHttpHeaders => {
    const headers: OutgoingHttpHeaders = { ...pickRequestHeaders(incoming.headers), host: target.host };
    for (const [name, value] of Object.entries(state.headers)) {
      headers[name.toLowerCase()] = value;
    }
    return headers;
  };

  const pipeAnswer = (
    incoming: IncomingMessage,
    response: ServerResponse,
    state: RouteState,
    answer: IncomingMessage,
    sentBytes: () => number,
  ): void => {
    const status = answer.statusCode ?? 502;
    reportScopeChallenge(state, answer);
    let received = 0;
    response.writeHead(status, pick(answer.headers, FORWARDED_RESPONSE_HEADERS));
    // An SSE reply goes out as it comes, never buffered.
    response.flushHeaders();
    answer.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    answer.pipe(response);
    answer.on("end", () => {
      log.info("mcp call", { server: state.route.name, method: incoming.method ?? null, status, requestBytes: sentBytes(), replyBytes: received });
    });
    answer.on("error", () => {
      response.destroy();
    });
  };

  const forwardStreaming = (incoming: IncomingMessage, response: ServerResponse, state: RouteState, prefixBytes: Buffer | null): void => {
    const target = new URL(state.route.url);
    const secure = target.protocol === "https:";
    const headers = buildUpstreamHeaders(incoming, state, target);
    let sent = prefixBytes?.length ?? 0;
    const send = secure ? httpsRequest : httpRequest;
    const onAnswer = (answer: IncomingMessage): void => {
      pipeAnswer(incoming, response, state, answer, () => sent);
    };
    // Node refuses a header it can't send (a control character) by throwing here: the call fails with
    // a 502, and the runner, with every task on it, goes on.
    let outgoing: ClientRequest;
    try {
      outgoing = send(target, { method: incoming.method ?? "POST", headers }, onAnswer);
    } catch (error) {
      log.warn("an MCP server couldn't be reached", { server: state.route.name, error: error instanceof Error ? error.name : "unknown" });
      incoming.resume();
      response.writeHead(502, { "content-type": "text/plain" }).end("the MCP server couldn't be reached");
      return;
    }
    outgoing.on("error", (error) => {
      log.warn("an MCP server couldn't be reached", { server: state.route.name, error: error.name });
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "text/plain" }).end("the MCP server couldn't be reached");
      } else {
        response.destroy();
      }
    });
    // The agent hung up (a reply stream it closed): the server's stream goes too.
    response.on("close", () => {
      if (!response.writableEnded) {
        outgoing.destroy();
      }
    });
    incoming.on("data", (chunk: Buffer) => {
      sent += chunk.length;
    });
    if (prefixBytes !== null && prefixBytes.length > 0) {
      outgoing.write(prefixBytes);
    }
    incoming.pipe(outgoing);
  };

  const forwardRefreshable = async (incoming: IncomingMessage, response: ServerResponse, state: RouteState): Promise<void> => {
    let closed = false;
    const isClosed = (): boolean => closed;
    let currentOutgoing: ClientRequest | undefined;
    response.on("close", () => {
      if (!response.writableEnded) {
        closed = true;
        currentOutgoing?.destroy();
      }
    });

    const buffered = await bufferRequestBody(incoming, REFRESH_BODY_MAX_BYTES);
    if (isClosed() || buffered.kind === "aborted") {
      return;
    }

    // Proactive refresh when within 60 s of `expiresAt`.
    if (state.expiresAt !== undefined && state.expiresAt - now() <= PROACTIVE_REFRESH_WINDOW_MS) {
      const refreshed = await refreshState(state, state.generation);
      if (isClosed()) {
        return;
      }
      if (!refreshed.ok) {
        const mustRefuse =
          refreshed.code === "connector-not-allowed" ||
          refreshed.code === "needs-reauth" ||
          refreshed.code === "stale-lease" ||
          state.expiresAt <= now();
        if (mustRefuse) {
          const status = refuseRefresh(response, refreshed.code);
          const requestBytes = buffered.kind === "buffered" ? buffered.body.length : buffered.prefix.length;
          log.info("mcp call", { server: state.route.name, method: incoming.method ?? null, status, requestBytes, replyBytes: 0 });
          if (buffered.kind === "overflow") {
            incoming.resume();
          }
          return;
        }
      }
    }

    if (buffered.kind === "overflow") {
      forwardStreaming(incoming, response, state, buffered.prefix);
      return;
    }

    const body = buffered.body;
    const target = new URL(state.route.url);
    const secure = target.protocol === "https:";
    const send = secure ? httpsRequest : httpRequest;

    const attempt = (canRetry: boolean): void => {
      if (isClosed()) {
        return;
      }
      const seenGeneration = state.generation;
      const headers = buildUpstreamHeaders(incoming, state, target);
      if (body.length > 0) {
        headers["content-length"] = String(body.length);
      }

      const onAnswer = (answer: IncomingMessage): void => {
        if (isClosed()) {
          answer.resume();
          return;
        }
        const status = answer.statusCode ?? 502;
        if (status === 401 && canRetry) {
          // Discard the 401 response body, refresh once serialized per route, and retry once.
          answer.resume();
          void (async () => {
            const refreshed = await refreshState(state, seenGeneration);
            if (isClosed()) {
              return;
            }
            if (!refreshed.ok) {
              const refusedStatus = refuseRefresh(response, refreshed.code);
              log.info("mcp call", { server: state.route.name, method: incoming.method ?? null, status: refusedStatus, requestBytes: body.length, replyBytes: 0 });
              return;
            }
            attempt(false);
          })();
          return;
        }
        pipeAnswer(incoming, response, state, answer, () => body.length);
      };

      let outgoing: ClientRequest;
      try {
        outgoing = send(target, { method: incoming.method ?? "POST", headers }, onAnswer);
      } catch (error) {
        log.warn("an MCP server couldn't be reached", { server: state.route.name, error: error instanceof Error ? error.name : "unknown" });
        if (!response.headersSent) {
          response.writeHead(502, { "content-type": "text/plain" }).end("the MCP server couldn't be reached");
        }
        return;
      }
      currentOutgoing = outgoing;
      outgoing.on("error", (error) => {
        if (isClosed()) {
          return;
        }
        log.warn("an MCP server couldn't be reached", { server: state.route.name, error: error.name });
        if (!response.headersSent) {
          response.writeHead(502, { "content-type": "text/plain" }).end("the MCP server couldn't be reached");
        } else {
          response.destroy();
        }
      });
      if (body.length > 0) {
        outgoing.end(body);
      } else {
        outgoing.end();
      }
    };

    attempt(true);
  };

  const server = createServer((incoming, response) => {
    let pathname: string;
    try {
      pathname = new URL(incoming.url ?? "/", "http://mcp-proxy.local").pathname;
    } catch {
      incoming.resume();
      refuse(response, 400);
      return;
    }
    const state = routes.get(pathname);
    if (state === undefined) {
      // Any other path: nothing about which exist, and nothing logged of what was asked.
      log.warn("mcp proxy refused a path", { status: 404 });
      refuse(response, 404);
      return;
    }
    if (!METHODS.has(incoming.method ?? "")) {
      refuse(response, 405);
      return;
    }
    if (state.route.refreshable === true && options.refreshRoute !== undefined) {
      void forwardRefreshable(incoming, response, state);
      return;
    }
    forwardStreaming(incoming, response, state, null);
  });
  server.on("clientError", (_error, socket) => {
    socket.destroy();
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.timeout = 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.listenHost, () => {
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const origin = `http://${options.advertiseHost ?? options.listenHost}:${String(port)}`;
  log.info("mcp proxy listening", { servers: routes.size });

  return {
    urlFor: (proxyPath) => `${origin}${prefix}${proxyPath}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};
