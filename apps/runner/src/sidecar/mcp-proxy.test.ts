import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { startFakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import type { FakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import {
  epochMsSchema,
  leaseEpochSchema,
  PROTOCOL_MINOR,
  runnerHeaders,
  runnerPaths,
  taskIdSchema,
  taskMcpRefreshRequestSchema,
} from "@ostra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runnerServerLink } from "../task-host/server-link.ts";
import { startTokenMcpServer } from "../testing/token-mcp-server.ts";
import type { TokenMcpServer } from "../testing/token-mcp-server.ts";
import { parseInsufficientScopeHeader, startMcpProxy } from "./mcp-proxy.ts";
import type { McpProxy } from "./mcp-proxy.ts";

// Ticket 29 (F-021, ADR 0030): the sidecar's MCP proxy adds a server's headers from the
// credentials, so the agent never holds them, answers only its own random paths, and streams the
// server's reply stream as it comes.
// Milestone 16 (ticket 05, F-174, ADR 0079): forwards MCP 2026-07-28 headers (`Mcp-Method`,
// `Mcp-Name`, `Mcp-Param-*`) while stripping agent credentials, refreshes expired access tokens
// once per route via core on `401` (or proactively within 60 s of `expiresAt`) serialized across
// concurrent callers, reports `403 insufficient_scope`, and routes built-in MCP endpoints.

const TOKEN = "mcp-server-token-0b1c2d3e4f";

let upstream: TokenMcpServer | undefined;
let oauthUpstream: FakeOAuthMcpServer | undefined;
let proxy: McpProxy | undefined;
const extraServers: Server[] = [];

afterEach(async () => {
  await proxy?.close();
  await upstream?.close();
  await oauthUpstream?.close();
  for (const server of extraServers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  }
  proxy = undefined;
  upstream = undefined;
  oauthUpstream = undefined;
});

const startServer = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  extraServers.push(server);
  const address: AddressInfo | string | null = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return `http://127.0.0.1:${String(port)}`;
};

const readBody = async (incoming: AsyncIterable<Buffer | string>): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
};

const start = async (): Promise<{ readonly upstream: TokenMcpServer; readonly proxy: McpProxy; readonly logs: LogRecord[] }> => {
  upstream = await startTokenMcpServer({ token: TOKEN, tool: "lookup" });
  const logs: LogRecord[] = [];
  proxy = await startMcpProxy({
    taskId: taskIdSchema.parse("0196f1a0-m3-mcp-proxy"),
    routes: [{ name: "docs", proxyPath: "/mcp/docs", url: upstream.urlFor("docs"), headers: { Authorization: `Bearer ${TOKEN}` } }],
    listenHost: "127.0.0.1",
    logger: createLogger((record) => logs.push(record)),
  });
  return { upstream, proxy, logs };
};

const rpc = (id: number, method: string, params: Record<string, unknown> = {}): string => JSON.stringify({ jsonrpc: "2.0", id, method, params });

const post = (url: string, body: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body });

describe("the sidecar's MCP proxy (F-021)", () => {
  it("F-021/c4: the server refuses a call without its token, and takes the same call through the proxy, which adds it", async () => {
    const { upstream: server, proxy: mcp, logs } = await start();
    const call = rpc(1, "tools/call", { name: "lookup", arguments: {} });
    const direct = await post(server.urlFor("docs"), call);
    expect(direct.status).toBe(401);
    // The agent's own authorization header is never what reaches the server: the credentials' is.
    const through = await post(mcp.urlFor("/mcp/docs"), call, { authorization: "Bearer the-agents-own-guess" });
    expect(through.status).toBe(200);
    expect(through.headers.get("mcp-session-id")).toBe("session-docs");
    expect(await through.json()).toMatchObject({ result: { content: [{ text: "docs ran lookup with its token" }] } });
    expect(server.calls).toEqual(["docs/lookup"]);
    expect(server.requests.map((request) => request.authorized)).toEqual([false, true]);
    // The proxy's address holds no credential, and its log line names the server, the status and the bytes only.
    expect(mcp.urlFor("/mcp/docs")).not.toContain(TOKEN);
    expect(mcp.urlFor("/mcp/docs")).not.toContain(server.urlFor("docs"));
    const line = logs.find((record) => record.message === "mcp call");
    expect(line?.fields).toMatchObject({ server: "docs", status: 200 });
    expect(line?.fields["requestBytes"]).toBe(Buffer.byteLength(call));
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
    expect(JSON.stringify(logs)).not.toContain("tools/call");
    // The server's real address is a credential too (it can carry a key): no log line holds it.
    expect(JSON.stringify(logs)).not.toContain(server.urlFor("docs"));
    expect(JSON.stringify(logs)).not.toContain(new URL(server.urlFor("docs")).host);
  });

  it("F-021/c4: the reply stream (SSE) comes through as it's sent, not when it ends", async () => {
    const { proxy: mcp } = await start();
    const answer = await fetch(mcp.urlFor("/mcp/docs"), { headers: { accept: "text/event-stream" } });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/event-stream");
    const reader = answer.body?.getReader();
    const startedAt = Date.now();
    const first = await reader?.read();
    const firstAt = Date.now() - startedAt;
    expect(Buffer.from(first?.value ?? new Uint8Array()).toString("utf8")).toContain('{"first":true}');
    // The second event comes 300 ms after the first: the first was never held back for it.
    expect(firstAt).toBeLessThan(250);
    let rest = "";
    for (let chunk = await reader?.read(); chunk !== undefined && !chunk.done; chunk = await reader?.read()) {
      rest += Buffer.from(chunk.value).toString("utf8");
    }
    expect(rest).toContain('{"second":true}');
  });

  it("F-021/c4: any other path or method is refused, and nothing reaches a server", async () => {
    const { upstream: server, proxy: mcp } = await start();
    const base = mcp.urlFor("/mcp/docs");
    const prefix = base.slice(0, base.length - "/mcp/docs".length);
    const origin = new URL(base).origin;
    const body = rpc(1, "tools/list");
    expect((await post(`${prefix}/mcp/other`, body)).status).toBe(404);
    expect((await post(`${origin}/mcp/docs`, body)).status).toBe(404);
    expect((await post(`${origin}/0000000000000000/mcp/docs`, body)).status).toBe(404);
    expect((await post(`${base}/extra`, body)).status).toBe(404);
    expect((await fetch(base, { method: "PUT", body })).status).toBe(405);
    expect(server.requests).toEqual([]);
  });

  it("F-021/c4: a header value Node refuses (a line break) answers 502 and the process goes on", async () => {
    upstream = await startTokenMcpServer({ token: TOKEN, tool: "lookup" });
    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId: taskIdSchema.parse("0196f1a0-m3-mcp-proxy"),
      routes: [
        { name: "dirty", proxyPath: "/mcp/dirty", url: upstream.urlFor("docs"), headers: { Authorization: `Bearer ${TOKEN}\nx-injected: 1` } },
        { name: "docs", proxyPath: "/mcp/docs", url: upstream.urlFor("docs"), headers: { Authorization: `Bearer ${TOKEN}` } },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
    });
    const dirty = await post(proxy.urlFor("/mcp/dirty"), rpc(1, "tools/list"));
    expect(dirty.status).toBe(502);
    expect(logs.find((record) => record.message === "an MCP server couldn't be reached")?.fields).toMatchObject({ server: "dirty" });
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
    // Nothing reached the server for it, and the proxy still answers the next server's call.
    expect(upstream.requests).toEqual([]);
    expect((await post(proxy.urlFor("/mcp/docs"), rpc(2, "tools/call", { name: "lookup", arguments: {} }))).status).toBe(200);
  });

  it("F-021/c4: a server that can't be reached answers 502, and the proxy goes on", async () => {
    const { upstream: server, proxy: mcp, logs } = await start();
    const real = server.urlFor("docs");
    await server.close();
    upstream = undefined;
    expect((await post(mcp.urlFor("/mcp/docs"), rpc(1, "tools/list"))).status).toBe(502);
    // The failure is logged by the server's name: never its address, which only the credentials hold.
    expect(logs.find((record) => record.message === "an MCP server couldn't be reached")?.fields).toMatchObject({ server: "docs" });
    expect(JSON.stringify(logs)).not.toContain(real);
    expect(JSON.stringify(logs)).not.toContain(new URL(real).host);
  });
});

describe("MCP 2026-07-28 headers, mid-session 401 refresh and scope challenges (F-174)", () => {
  it("F-174/c6: forwards Mcp-Method, Mcp-Name and Mcp-Param-* while stripping agent Authorization, Cookie and X-Api-Key", async () => {
    const staticToken = "notion-static-token-9f8e7d6c";
    oauthUpstream = await startFakeOAuthMcpServer({
      staticBearerTokens: [staticToken],
      require2026Headers: true,
    });
    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId: taskIdSchema.parse("0196f1a0-m16-headers"),
      routes: [
        {
          name: "notion-acme",
          proxyPath: "/mcp/notion-acme",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${staticToken}` },
        },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
    });

    const call = rpc(1, "tools/call", { name: "search", arguments: { query: "roadmap" } });
    const response = await post(proxy.urlFor("/mcp/notion-acme"), call, {
      "mcp-protocol-version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "search",
      "Mcp-Param-Workspace-Id": "ws-42",
      "Mcp-Param-Page": "p-99",
      // Must be stripped: agent credentials and malformed param header.
      Authorization: "Bearer agent-spoofed-token",
      Cookie: "session=agent-secret-cookie",
      "X-Api-Key": "agent-spoofed-api-key",
      "Mcp-Param-": "empty-suffix-ignored",
      "Mcp-Param-bad_name": "underscore-ignored",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { content: [{ text: "ok:search" }] } });
    expect(oauthUpstream.mcpCalls).toHaveLength(1);
    const recorded = oauthUpstream.mcpCalls[0];
    expect(recorded?.authorized).toBe(true);
    expect(recorded?.mcpMethodHeader).toBe("tools/call");
    expect(recorded?.mcpNameHeader).toBe("search");
    expect(recorded?.mcpParamHeaders).toEqual({
      "mcp-param-workspace-id": "ws-42",
      "mcp-param-page": "p-99",
    });
    expect(recorded?.headers["authorization"]).toBe(`Bearer ${staticToken}`);
    expect(recorded?.headers["cookie"]).toBeUndefined();
    expect(recorded?.headers["x-api-key"]).toBeUndefined();
    expect(recorded?.headers["mcp-param-"]).toBeUndefined();
    expect(recorded?.headers["mcp-param-bad_name"]).toBeUndefined();

    // Logs contain server name, status and bytes only — never tokens, cookies, headers or payloads.
    const serializedLogs = JSON.stringify(logs);
    for (const forbidden of [staticToken, "agent-spoofed-token", "agent-secret-cookie", "agent-spoofed-api-key", "ws-42", "roadmap", "tools/call"]) {
      expect(serializedLogs, forbidden).not.toContain(forbidden);
    }
  });

  it("F-174/c6: upstream 401 triggers one serialized refresh from core via runnerPaths.taskMcpRefresh and succeeds on retry; two concurrent 401s share one refresh", async () => {
    oauthUpstream = await startFakeOAuthMcpServer({
      rotatingRefreshTokens: true,
      require2026Headers: true,
    });
    const grant = oauthUpstream.issueTestGrant({ scopes: ["mcp:read"], ttlSeconds: 3600 });
    // Expire the initial access token so the first upstream calls answer 401.
    oauthUpstream.expireAccessTokens();

    const taskId = taskIdSchema.parse("0196f1a0-m16-refresh");
    const leaseEpoch = leaseEpochSchema.parse(3);
    const taskToken = "ostra-task-secret-sidecar-token";
    let currentRefreshToken = grant.refreshToken;
    let refreshCalls = 0;
    const seenRefreshRequests: { readonly path: string; readonly bearer: string | undefined; readonly minor: string | undefined; readonly body: unknown }[] = [];

    // Minimal fake core refresh endpoint implementing POST /runner/v1/tasks/:taskId/mcp/:name/refresh.
    const fakeCoreUrl = await startServer(
      createServer((req, res) => {
        void (async () => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          const raw = await readBody(req);
          const parsedBody = taskMcpRefreshRequestSchema.safeParse(JSON.parse(raw));
          const minorHeader = req.headers[runnerHeaders.minor];
          seenRefreshRequests.push({
            path: url.pathname,
            bearer: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
            minor: typeof minorHeader === "string" ? minorHeader : undefined,
            body: parsedBody.success ? parsedBody.data : null,
          });
          if (req.method !== "POST" || url.pathname !== runnerPaths.taskMcpRefresh(taskId, "notion-acme") || !parsedBody.success) {
            res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "not-found", message: "not found" } }));
            return;
          }
          refreshCalls += 1;
          // Slight delay so both concurrent 401 calls overlap while one refresh is in flight.
          await new Promise((resolve) => setTimeout(resolve, 40));
          // Core exchanges the rotating refresh token at the upstream AS (refresh token stays in core).
          const tokenUrl = `${oauthUpstream?.origin ?? ""}/token`;
          const tokenRes = await fetch(tokenUrl, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "refresh_token",
              refresh_token: currentRefreshToken,
              resource: oauthUpstream?.resource ?? "",
            }),
          });
          const tokenJson = z
            .looseObject({
              access_token: z.string(),
              refresh_token: z.string().optional(),
              expires_in: z.number().optional(),
            })
            .parse(await tokenRes.json());
          if (tokenJson.refresh_token !== undefined) {
            currentRefreshToken = tokenJson.refresh_token;
          }
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              headers: { Authorization: `Bearer ${tokenJson.access_token}` },
              expiresAt: Date.now() + (tokenJson.expires_in ?? 3600) * 1000,
            }),
          );
        })();
      }),
    );

    const link = runnerServerLink({
      serverUrl: fakeCoreUrl,
      tokens: {
        get: () => Promise.resolve({ ok: true, token: taskToken, expiresAt: Date.now() + 60_000 }),
        invalidate: () => undefined,
      },
      connection: {
        openSession: () => {
          throw new Error("unused");
        },
        statusChanged: () => undefined,
      },
    });

    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId,
      routes: [
        {
          name: "notion-acme",
          proxyPath: "/mcp/notion-acme",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${grant.accessToken}` },
          refreshable: true,
          expiresAt: epochMsSchema.parse(Date.now() + 3_600_000),
        },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
      refreshRoute: async (name) => {
        const refreshed = await link.refreshMcp(taskId, name, { leaseEpoch });
        if (!refreshed.ok) {
          return { ok: false, code: refreshed.code };
        }
        return {
          ok: true,
          headers: refreshed.value.headers,
          ...(refreshed.value.expiresAt === undefined ? {} : { expiresAt: refreshed.value.expiresAt }),
        };
      },
    });

    // Fire two concurrent tool calls against the expired access token.
    const headers2026 = { "mcp-protocol-version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "search" };
    const [first, second] = await Promise.all([
      post(proxy.urlFor("/mcp/notion-acme"), rpc(1, "tools/call", { name: "search", arguments: { q: "one" } }), headers2026),
      post(proxy.urlFor("/mcp/notion-acme"), rpc(2, "tools/call", { name: "search", arguments: { q: "two" } }), headers2026),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toMatchObject({ id: 1, result: { content: [{ text: "ok:search" }] } });
    expect(await second.json()).toMatchObject({ id: 2, result: { content: [{ text: "ok:search" }] } });

    // Both concurrent 401s shared a single refresh call; zero retired-token replays.
    expect(refreshCalls).toBe(1);
    expect(oauthUpstream.getRetiredReplayCount()).toBe(0);
    expect(seenRefreshRequests).toEqual([
      {
        path: runnerPaths.taskMcpRefresh(taskId, "notion-acme"),
        bearer: `Bearer ${taskToken}`,
        minor: String(PROTOCOL_MINOR),
        body: { leaseEpoch },
      },
    ]);

    // Subsequent call uses the updated in-memory token without another refresh.
    const third = await post(proxy.urlFor("/mcp/notion-acme"), rpc(3, "tools/call", { name: "search", arguments: {} }), headers2026);
    expect(third.status).toBe(200);
    expect(refreshCalls).toBe(1);

    // Refresh token, access tokens, and task token never enter logs.
    const serializedLogs = JSON.stringify(logs);
    for (const secret of [grant.accessToken, grant.refreshToken, currentRefreshToken, taskToken]) {
      expect(serializedLogs, secret).not.toContain(secret);
    }
  });

  it("F-174/c6: retries at most once on persistent 401, refreshes proactively within 60 s of expiresAt, and refuses cleanly on needs-reauth / connector-not-allowed", async () => {
    oauthUpstream = await startFakeOAuthMcpServer();
    const expiredGrant = oauthUpstream.issueTestGrant({ scopes: ["mcp:read"], ttlSeconds: 3600 });
    const freshGrant = oauthUpstream.issueTestGrant({ scopes: ["mcp:read"], ttlSeconds: 3600 });
    oauthUpstream.expireAccessTokens();
    const stillValid = oauthUpstream.issueTestGrant({ scopes: ["mcp:read"], ttlSeconds: 3600 });

    const taskId = taskIdSchema.parse("0196f1a0-m16-edge");
    const fixedNow = 1_900_000_000_000;
    const refreshCounts = new Map<string, number>();
    const bump = (name: string): number => {
      const next = (refreshCounts.get(name) ?? 0) + 1;
      refreshCounts.set(name, next);
      return next;
    };

    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId,
      now: () => fixedNow,
      routes: [
        {
          name: "always-401",
          proxyPath: "/mcp/always-401",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${expiredGrant.accessToken}` },
          refreshable: true,
          expiresAt: epochMsSchema.parse(fixedNow + 3_600_000),
        },
        {
          name: "proactive",
          proxyPath: "/mcp/proactive",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${expiredGrant.accessToken}` },
          refreshable: true,
          // 30 seconds until expiry -> within 60 s window -> refreshes proactively before calling upstream.
          expiresAt: epochMsSchema.parse(fixedNow + 30_000),
        },
        {
          name: "reauth-needed",
          proxyPath: "/mcp/reauth-needed",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${expiredGrant.accessToken}` },
          refreshable: true,
          expiresAt: epochMsSchema.parse(fixedNow + 3_600_000),
        },
        {
          name: "disallowed",
          proxyPath: "/mcp/disallowed",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${expiredGrant.accessToken}` },
          refreshable: true,
          expiresAt: epochMsSchema.parse(fixedNow + 3_600_000),
        },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
      refreshRoute: (name) => {
        bump(name);
        if (name === "always-401") {
          return Promise.resolve({ ok: true, headers: { Authorization: `Bearer ${freshGrant.accessToken}` }, expiresAt: epochMsSchema.parse(fixedNow + 3_600_000) });
        }
        if (name === "proactive") {
          return Promise.resolve({ ok: true, headers: { Authorization: `Bearer ${stillValid.accessToken}` }, expiresAt: epochMsSchema.parse(fixedNow + 3_600_000) });
        }
        if (name === "reauth-needed") {
          return Promise.resolve({ ok: false, code: "needs-reauth" });
        }
        return Promise.resolve({ ok: false, code: "connector-not-allowed" });
      },
    });

    // Persistent 401: refreshes once, retries once, then returns 401 without looping.
    const persistent = await post(proxy.urlFor("/mcp/always-401"), rpc(1, "tools/list"));
    expect(persistent.status).toBe(401);
    expect(persistent.headers.get("www-authenticate")).toBeNull();
    expect(refreshCounts.get("always-401")).toBe(1);

    // Proactive refresh: refreshes before calling upstream so upstream sees zero 401s for this call.
    const callsBeforeProactive = oauthUpstream.mcpCalls.length;
    const proactive = await post(proxy.urlFor("/mcp/proactive"), rpc(2, "tools/list"));
    expect(proactive.status).toBe(200);
    expect(refreshCounts.get("proactive")).toBe(1);
    expect(oauthUpstream.mcpCalls.slice(callsBeforeProactive).map((call) => call.status)).toEqual([200]);

    // Clean refusals on needs-reauth (503) and connector-not-allowed (403).
    const reauth = await post(proxy.urlFor("/mcp/reauth-needed"), rpc(3, "tools/list"));
    expect(reauth.status).toBe(503);
    expect(await reauth.json()).toMatchObject({ error: "needs-reauth" });

    const disallowed = await post(proxy.urlFor("/mcp/disallowed"), rpc(4, "tools/list"));
    expect(disallowed.status).toBe(403);
    expect(await disallowed.json()).toMatchObject({ error: "connector-not-allowed" });
  });

  it("F-174/c5: upstream 403 insufficient_scope forwards 403 to the agent without WWW-Authenticate and reports required scopes non-blockingly", async () => {
    oauthUpstream = await startFakeOAuthMcpServer({
      requiredScopeByTool: { write_doc: "mcp:write" },
    });
    const grant = oauthUpstream.issueTestGrant({ scopes: ["mcp:read"], ttlSeconds: 3600 });
    const reported: { readonly name: string; readonly scopes: readonly string[] }[] = [];
    let notifyResolve: (() => void) | undefined;
    const notified = new Promise<void>((resolve) => {
      notifyResolve = resolve;
    });

    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId: taskIdSchema.parse("0196f1a0-m16-scope"),
      routes: [
        {
          name: "notion-acme",
          proxyPath: "/mcp/notion-acme",
          url: oauthUpstream.mcpUrl,
          headers: { Authorization: `Bearer ${grant.accessToken}` },
          refreshable: true,
        },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
      refreshRoute: () => Promise.resolve({ ok: false, code: "unavailable" }),
      onScopeChallenge: (name, scopes) => {
        reported.push({ name, scopes });
        notifyResolve?.();
        // Even if the report rejects, the agent's 403 must still succeed cleanly.
        return Promise.reject(new Error("transient core error"));
      },
    });

    const response = await post(proxy.urlFor("/mcp/notion-acme"), rpc(1, "tools/call", { name: "write_doc", arguments: {} }));
    expect(response.status).toBe(403);
    // Upstream WWW-Authenticate (carrying resource_metadata URL) is stripped from the agent response.
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(await response.json()).toMatchObject({ error: "insufficient_scope", scope: "mcp:write" });
    await notified;
    expect(reported).toEqual([{ name: "notion-acme", scopes: ["mcp:write"] }]);

    // Direct parser checks for quoted, unquoted, multi-scope, and non-matching headers.
    expect(parseInsufficientScopeHeader('Bearer realm="mcp", error="insufficient_scope", scope="docs:read docs:write docs:read"')).toEqual(["docs:read", "docs:write"]);
    expect(parseInsufficientScopeHeader("Bearer error=insufficient_scope, scope=mcp:write")).toEqual(["mcp:write"]);
    expect(parseInsufficientScopeHeader('Bearer error="invalid_token"')).toBeNull();
    expect(parseInsufficientScopeHeader(undefined)).toBeNull();

    expect(JSON.stringify(logs)).not.toContain(grant.accessToken);
  });

  it("F-174/c6: routes core built-in MCP endpoints (runnerPaths.taskBuiltinMcp) with task mcpToken and MCP 2026-07-28 headers", async () => {
    const taskId = taskIdSchema.parse("0196f1a0-m16-builtin");
    const mcpToken = "ostra-mcp-builtin-token-abc123";
    const received: { readonly path: string; readonly auth: string | undefined; readonly methodHeader: string | undefined; readonly nameHeader: string | undefined }[] = [];

    const coreUrl = await startServer(
      createServer((req, res) => {
        void (async () => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          await readBody(req);
          received.push({
            path: url.pathname,
            auth: req.headers.authorization,
            methodHeader: typeof req.headers["mcp-method"] === "string" ? req.headers["mcp-method"] : undefined,
            nameHeader: typeof req.headers["mcp-name"] === "string" ? req.headers["mcp-name"] : undefined,
          });
          if (req.headers.authorization !== `Bearer ${mcpToken}`) {
            res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `builtin:${url.pathname}` }] } }),
          );
        })();
      }),
    );

    const googleDocsPath = runnerPaths.taskBuiltinMcp(taskId, "google-docs");
    const logs: LogRecord[] = [];
    proxy = await startMcpProxy({
      taskId,
      routes: [
        {
          name: "google-docs",
          proxyPath: "/mcp/google-docs",
          url: `${coreUrl}${googleDocsPath}`,
          headers: { Authorization: `Bearer ${mcpToken}` },
        },
      ],
      listenHost: "127.0.0.1",
      logger: createLogger((record) => logs.push(record)),
    });

    const response = await post(
      proxy.urlFor("/mcp/google-docs"),
      rpc(1, "tools/call", { name: "google_docs_read", arguments: { documentId: "doc-1" } }),
      {
        "Mcp-Method": "tools/call",
        "Mcp-Name": "google_docs_read",
        Authorization: "Bearer agent-cannot-override",
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { content: [{ text: `builtin:${googleDocsPath}` }] } });
    expect(received).toEqual([
      {
        path: googleDocsPath,
        auth: `Bearer ${mcpToken}`,
        methodHeader: "tools/call",
        nameHeader: "google_docs_read",
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain(mcpToken);
    expect(JSON.stringify(logs)).not.toContain(coreUrl);
  });
});
