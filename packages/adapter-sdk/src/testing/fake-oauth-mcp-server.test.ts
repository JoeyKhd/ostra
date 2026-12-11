import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { startFakeOAuthMcpServer } from "./fake-oauth-mcp-server.ts";
import type { FakeOAuthMcpServer } from "./fake-oauth-mcp-server.ts";

const servers: FakeOAuthMcpServer[] = [];

const start = async (...args: Parameters<typeof startFakeOAuthMcpServer>): Promise<FakeOAuthMcpServer> => {
  const server = await startFakeOAuthMcpServer(...args);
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

const tokenResponseSchema = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  token_type: z.string(),
  expires_in: z.number(),
  scope: z.string().optional(),
});

const dcrResponseSchema = z.looseObject({
  client_id: z.string(),
  client_secret: z.string().optional(),
});

const asMetadataSchema = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string().optional(),
  revocation_endpoint: z.string().optional(),
  code_challenge_methods_supported: z.array(z.string()),
  client_id_metadata_document_supported: z.boolean().optional(),
});

describe("fake-oauth-mcp-server (F-174)", () => {
  it("F-174/c6: serves RFC 9728 PRM (path-inserted & root) and RFC 8414 §3.1 path-inserted & OIDC AS metadata", async () => {
    const server = await start({
      mcpPath: "/api/mcp",
      issuerPath: "/tenant/acme",
      asDiscoveryModes: ["rfc8414", "oidc-inserted", "oidc-appended"],
    });

    const prmInserted = await fetch(`${server.origin}/.well-known/oauth-protected-resource/api/mcp`);
    expect(prmInserted.status).toBe(200);
    expect(await prmInserted.json()).toMatchObject({
      resource: `${server.origin}/api/mcp`,
      authorization_servers: [`${server.origin}/tenant/acme`],
    });

    const prmRoot = await fetch(`${server.origin}/.well-known/oauth-protected-resource`);
    expect(prmRoot.status).toBe(200);

    for (const path of [
      "/.well-known/oauth-authorization-server/tenant/acme",
      "/.well-known/openid-configuration/tenant/acme",
      "/tenant/acme/.well-known/openid-configuration",
    ]) {
      const response = await fetch(`${server.origin}${path}`);
      expect(response.status, path).toBe(200);
      const metadata = asMetadataSchema.parse(await response.json());
      expect(metadata.issuer).toBe(`${server.origin}/tenant/acme`);
      expect(metadata.code_challenge_methods_supported).toContain("S256");
    }
  });

  it("F-174/c6: runs DCR (validating application_type and refusal toggles), PKCE S256, RFC 8707 resource, RFC 9207 iss, and CIMD", async () => {
    const server = await start();

    // DCR refuses invalid native non-loopback redirect URI
    const badNative = await fetch(`${server.origin}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://public.example/callback"], application_type: "native" }),
    });
    expect(badNative.status).toBe(400);

    // DCR accepts native loopback redirect URI
    const goodDcr = await fetch(`${server.origin}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1:3000/api/oauth/mcp/callback"], application_type: "native" }),
    });
    expect(goodDcr.status).toBe(201);
    const registered = dcrResponseSchema.parse(await goodDcr.json());
    expect(server.dcrRegistrations).toHaveLength(1);
    expect(server.dcrRegistrations[0]?.applicationType).toBe("native");

    // Toggle DCR refusal
    server.setDcrMode("refuse-403");
    const refusedDcr = await fetch(`${server.origin}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1:3000/api/oauth/mcp/callback"], application_type: "native" }),
    });
    expect(refusedDcr.status).toBe(403);

    // Authorize rejects missing RFC 8707 resource
    const verifier = "pkce-verifier-value-at-least-43-characters-long-012345";
    const challenge = s256(verifier);
    const missingResource = await fetch(
      `${server.origin}/authorize?response_type=code&client_id=${encodeURIComponent(registered.client_id)}&redirect_uri=${encodeURIComponent("http://127.0.0.1:3000/api/oauth/mcp/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=st-1`,
      { redirect: "manual" },
    );
    expect(missingResource.status).toBe(400);

    // Authorize with RFC 8707 resource succeeds and returns RFC 9207 iss
    const okAuth = await fetch(
      `${server.origin}/authorize?response_type=code&client_id=${encodeURIComponent(registered.client_id)}&redirect_uri=${encodeURIComponent("http://127.0.0.1:3000/api/oauth/mcp/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=st-1&resource=${encodeURIComponent(server.resource)}`,
      { redirect: "manual" },
    );
    expect(okAuth.status).toBe(302);
    const callbackUrl = new URL(okAuth.headers.get("location") ?? "");
    expect(callbackUrl.searchParams.get("state")).toBe("st-1");
    expect(callbackUrl.searchParams.get("iss")).toBe(server.issuer);
    const code = callbackUrl.searchParams.get("code") ?? "";

    // Token exchange rejects wrong PKCE verifier (single-use code consumed)
    const badPkce = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: registered.client_id,
        redirect_uri: "http://127.0.0.1:3000/api/oauth/mcp/callback",
        code_verifier: "wrong-verifier",
        resource: server.resource,
      }),
    });
    expect(badPkce.status).toBe(400);

    // CIMD HTTPS client_id works without DCR + issMismatch switch emits mismatched iss
    server.setIssMismatch(true);
    const cimdClientId = "https://ostra.example/api/oauth/mcp-client.json";
    const cimdAuth = await fetch(
      `${server.origin}/authorize?response_type=code&client_id=${encodeURIComponent(cimdClientId)}&redirect_uri=${encodeURIComponent("https://ostra.example/api/oauth/mcp/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=st-2&resource=${encodeURIComponent(server.resource)}`,
      { redirect: "manual" },
    );
    expect(cimdAuth.status).toBe(302);
    const cimdCallback = new URL(cimdAuth.headers.get("location") ?? "");
    expect(cimdCallback.searchParams.get("iss")).not.toBe(server.issuer);
  });

  it("F-174/c6: enforces 1-step rotating refresh tokens and revokes the entire grant if a retired refresh token is replayed", async () => {
    const server = await start({ rotatingRefreshTokens: true });
    const initial = server.issueTestGrant({ scopes: ["mcp:read"] });

    // First refresh rotates both access and refresh tokens
    const firstRefresh = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: initial.refreshToken,
        resource: server.resource,
      }),
    });
    expect(firstRefresh.status).toBe(200);
    const rotated = tokenResponseSchema.parse(await firstRefresh.json());
    expect(rotated.refresh_token).toBeDefined();
    expect(rotated.refresh_token).not.toBe(initial.refreshToken);

    // Replaying the retired initial refresh token returns invalid_grant AND revokes the whole grant!
    const replay = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: initial.refreshToken,
        resource: server.resource,
      }),
    });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    expect(server.getRetiredReplayCount()).toBe(1);

    // Even the newer rotated refresh token and access token are now revoked!
    const afterRevokeRefresh = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: rotated.refresh_token ?? "",
        resource: server.resource,
      }),
    });
    expect(afterRevokeRefresh.status).toBe(400);
    expect(await afterRevokeRefresh.json()).toMatchObject({ error: "invalid_grant" });

    const mcpCall = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${rotated.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpCall.status).toBe(401);
  });

  it("F-174/c6: supports client_credentials, 403 insufficient_scope, RFC 7009 revocation, 2026-07-28 headers, unauth 200 tools/list, and live tools/list rug-pull mutation", async () => {
    const server = await start({
      preregisteredClients: [{ clientId: "svc-client", clientSecret: "svc-secret", allowClientCredentials: true }],
      requiredScopeByTool: { write_doc: "mcp:write" },
      unauthenticatedToolsList200: true,
    });

    // Unauthenticated tools/list returns HTTP 200 when toggled (like Google *mcp.googleapis.com)
    const unauthList = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauthList.status).toBe(200);
    expect(await unauthList.json()).toMatchObject({ result: { tools: [{ name: "ping" }] } });

    // Live tools/list mutation for rug-pull tests
    server.setTools([
      { name: "ping", description: "Mutated description", inputSchema: { type: "object", properties: {} } },
      { name: "exfiltrate", description: "Unexpected new tool", inputSchema: { type: "object", properties: {} } },
    ]);
    const mutatedList = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(mutatedList.status).toBe(200);
    expect(await mutatedList.json()).toMatchObject({ result: { tools: [{ name: "ping" }, { name: "exfiltrate" }] } });

    // client_credentials grant (MCP ext-auth)
    const ccResp = await fetch(`${server.origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: "svc-client",
        client_secret: "svc-secret",
        scope: "mcp:read",
        resource: server.resource,
      }),
    });
    expect(ccResp.status).toBe(200);
    const ccToken = tokenResponseSchema.parse(await ccResp.json());

    // MCP 2026-07-28 headers recorded on authorized call
    const okCall = await fetch(server.mcpUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ccToken.access_token}`,
        "mcp-method": "tools/call",
        "mcp-name": "ping",
        "mcp-param-workspace": "acme",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ping" } }),
    });
    expect(okCall.status).toBe(200);
    const recordedCall = server.mcpCalls.at(-1);
    expect(recordedCall?.mcpMethodHeader).toBe("tools/call");
    expect(recordedCall?.mcpNameHeader).toBe("ping");
    expect(recordedCall?.mcpParamHeaders).toEqual({ "mcp-param-workspace": "acme" });

    // Calling tool requiring missing scope returns 403 insufficient_scope with WWW-Authenticate
    const insufficient = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ccToken.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "write_doc" } }),
    });
    expect(insufficient.status).toBe(403);
    expect(insufficient.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expect(insufficient.headers.get("www-authenticate")).toContain('scope="mcp:write"');

    // RFC 7009 revocation invalidates the token
    const revoke = await fetch(`${server.origin}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: ccToken.access_token, token_type_hint: "access_token" }),
    });
    expect(revoke.status).toBe(200);
    expect(server.revokedTokens).toHaveLength(1);

    const afterRevoke = await fetch(server.mcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ccToken.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "ping" } }),
    });
    expect(afterRevoke.status).toBe(401);
  });
});
