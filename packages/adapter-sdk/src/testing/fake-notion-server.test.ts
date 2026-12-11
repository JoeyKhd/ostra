import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { NOTION_REQUIRED_VERSION, startFakeNotionServer } from "./fake-notion-server.ts";
import type { FakeNotionServer } from "./fake-notion-server.ts";

const servers: FakeNotionServer[] = [];

const start = async (...args: Parameters<typeof startFakeNotionServer>): Promise<FakeNotionServer> => {
  const server = await startFakeNotionServer(...args);
  servers.push(server);
  return server;
};

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
});

const s256 = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");

const tokenSchema = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string(),
  workspace_id: z.string().optional(),
  workspace_name: z.string().optional(),
  bot_id: z.string().optional(),
});

const rpcResultSchema = z.looseObject({
  result: z.looseObject({
    isError: z.boolean().optional(),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
  }),
});

describe("fake-notion-server (F-176/c5)", () => {
  it("F-176/c5: supports hosted Notion MCP OAuth + DCR + PKCE S256 + 1-step rotating refresh replay revocation and static MCP tokens while rejecting REST tokens at /mcp", async () => {
    const pageId = "1234567890abcdef1234567890abcdef";
    const server = await start({
      workspaceId: "ws-acme",
      workspaceName: "Acme Corp",
      botId: "bot-acme",
      staticMcpTokens: ["ntn_mcp_enterprise_token"],
      restTokens: ["ntn_rest_internal_token"],
      pages: [
        {
          id: pageId,
          title: "Architecture RFC",
          markdown: "# Architecture RFC\n\nUse OAuth 2.1.",
          truncated: true,
          unknownBlockIds: ["blk-1"],
        },
      ],
      comments: [{ id: "c-1", pageId, author: "Sam", text: "Looks solid" }],
    });

    // REST token rejected at hosted /mcp (matching Notion docs §2.1)
    const restAtMcp = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer ntn_rest_internal_token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(restAtMcp.status).toBe(401);
    expect(restAtMcp.headers.get("www-authenticate")).toContain(server.prmUrl);

    // Static Business/Enterprise MCP token works on /mcp
    const selfCall = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer ntn_mcp_enterprise_token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "notion-get-self" } }),
    });
    expect(selfCall.status).toBe(200);
    expect(rpcResultSchema.parse(await selfCall.json()).result.structuredContent).toMatchObject({
      workspace_id: "ws-acme",
      workspace_name: "Acme Corp",
      bot_id: "bot-acme",
    });

    // notion-fetch returns truncated & unknown_block_ids
    const fetchCall = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer ntn_mcp_enterprise_token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "notion-fetch", arguments: { id: pageId } } }),
    });
    expect(fetchCall.status).toBe(200);
    expect(rpcResultSchema.parse(await fetchCall.json()).result.structuredContent).toMatchObject({
      title: "Architecture RFC",
      truncated: true,
      unknown_block_ids: ["blk-1"],
    });

    // Rate-limited MCP tool error
    server.setNextMcpRateLimit(15);
    const limited = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer ntn_mcp_enterprise_token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "notion-search", arguments: { query: "RFC" } } }),
    });
    expect(limited.status).toBe(200);
    expect(rpcResultSchema.parse(await limited.json()).result).toMatchObject({
      isError: true,
      structuredContent: { code: "rate_limited", retry_after: 15 },
    });

    // Full OAuth + DCR + PKCE S256 + 1-step rotating refresh replay revocation
    const dcr = await fetch(`${server.origin}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1:3000/api/oauth/mcp/callback"], application_type: "native" }),
    });
    expect(dcr.status).toBe(201);
    const { client_id: clientId } = z.looseObject({ client_id: z.string() }).parse(await dcr.json());

    const verifier = "notion-pkce-verifier-value-with-enough-entropy-0123456";
    const auth = await fetch(
      `${server.origin}/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent("http://127.0.0.1:3000/api/oauth/mcp/callback")}&code_challenge=${s256(verifier)}&code_challenge_method=S256&state=s1&resource=${encodeURIComponent(server.mcpUrl)}`,
      { redirect: "manual" },
    );
    expect(auth.status).toBe(302);
    const code = new URL(auth.headers.get("location") ?? "").searchParams.get("code") ?? "";

    const exchange = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: "http://127.0.0.1:3000/api/oauth/mcp/callback",
        code_verifier: verifier,
        resource: server.mcpUrl,
      }),
    });
    expect(exchange.status).toBe(200);
    const initial = tokenSchema.parse(await exchange.json());
    expect(initial.workspace_name).toBe("Acme Corp");
    expect(initial.bot_id).toBe("bot-acme");

    const rotatedResp = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: initial.refresh_token }),
    });
    expect(rotatedResp.status).toBe(200);
    const rotated = tokenSchema.parse(await rotatedResp.json());

    // Replaying the retired token revokes the whole grant
    const replay = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: initial.refresh_token }),
    });
    expect(replay.status).toBe(400);
    expect(server.getRetiredReplayCount()).toBe(1);

    const revokedMcp = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${rotated.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" }),
    });
    expect(revokedMcp.status).toBe(401);
  });

  it("F-176/c5: enforces Notion-Version: 2026-03-11, markdown_version=v2 on GET/PATCH markdown, and 429 Retry-After on Notion REST API", async () => {
    const pageId = "abcdef12-3456-7890-abcd-ef1234567890";
    const server = await start({
      staticMcpTokens: ["ntn_mcp_only"],
      restTokens: ["ntn_rest_secret"],
      pages: [{ id: pageId, title: "Runbook", markdown: "# Runbook\n\nStep 1" }],
      comments: [{ id: "c-1", pageId, author: "Alex", text: "Check step 2" }],
      dataSources: { "ds-1": [{ id: "row-1", title: "Incident 42" }] },
    });

    const restHeaders = {
      authorization: "Bearer ntn_rest_secret",
      "notion-version": NOTION_REQUIRED_VERSION,
      "content-type": "application/json",
    };

    // Static MCP token rejected on REST API
    const mcpOnRest = await fetch(`${server.restBaseUrl}/v1/users/me`, {
      headers: { authorization: "Bearer ntn_mcp_only", "notion-version": NOTION_REQUIRED_VERSION },
    });
    expect(mcpOnRest.status).toBe(401);

    // Missing or wrong Notion-Version rejected
    const missingVersion = await fetch(`${server.restBaseUrl}/v1/users/me`, {
      headers: { authorization: "Bearer ntn_rest_secret" },
    });
    expect(missingVersion.status).toBe(400);

    // GET markdown requires markdown_version=v2
    const missingMdVersion = await fetch(`${server.restBaseUrl}/v1/pages/${pageId}/markdown`, { headers: restHeaders });
    expect(missingMdVersion.status).toBe(400);

    const getMd = await fetch(`${server.restBaseUrl}/v1/pages/${pageId}/markdown?markdown_version=v2`, { headers: restHeaders });
    expect(getMd.status).toBe(200);
    expect(await getMd.json()).toMatchObject({ object: "page_markdown", id: pageId, markdown: "# Runbook\n\nStep 1" });

    // PATCH markdown updates content when markdown_version=v2 is supplied
    const patchMd = await fetch(`${server.restBaseUrl}/v1/pages/${pageId}/markdown?markdown_version=v2`, {
      method: "PATCH",
      headers: restHeaders,
      body: JSON.stringify({ markdown: "# Runbook\n\nStep 1 & 2" }),
    });
    expect(patchMd.status).toBe(200);
    expect(await patchMd.json()).toMatchObject({ markdown: "# Runbook\n\nStep 1 & 2" });

    // Search, comments, data source query, users/me
    const search = await fetch(`${server.restBaseUrl}/v1/search`, {
      method: "POST",
      headers: restHeaders,
      body: JSON.stringify({ query: "Runbook" }),
    });
    expect(search.status).toBe(200);
    expect(await search.json()).toMatchObject({ results: [{ id: pageId }] });

    const comments = await fetch(`${server.restBaseUrl}/v1/comments?block_id=${pageId}`, { headers: restHeaders });
    expect(comments.status).toBe(200);
    expect(await comments.json()).toMatchObject({ results: [{ id: "c-1" }] });

    const ds = await fetch(`${server.restBaseUrl}/v1/data_sources/ds-1/query`, { method: "POST", headers: restHeaders, body: "{}" });
    expect(ds.status).toBe(200);
    expect(await ds.json()).toMatchObject({ results: [{ id: "row-1" }] });

    const me = await fetch(`${server.restBaseUrl}/v1/users/me`, { headers: restHeaders });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ type: "bot", bot: { workspace_name: "Acme Workspace" } });

    // 429 Retry-After
    server.setNextRestRateLimit(7);
    const rateLimited = await fetch(`${server.restBaseUrl}/v1/users/me`, { headers: restHeaders });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get("retry-after")).toBe("7");
  });
});
