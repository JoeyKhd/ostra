import { createGuardedFetch } from "@ostra/adapter-sdk";
import { startFakeNotionServer } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import type { OutboundDeps } from "../library/outbound.ts";
import {
  buildOAuthAuthorizeUrl,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  exchangeAuthorizationCode,
  generateOAuthState,
  generatePkceS256,
  refreshOAuthToken,
  selectClientRegistration,
  validateOAuthCallback,
} from "./mcp-oauth.ts";
import {
  NOTION_API_VERSION,
  notionMcpFetchPage,
  notionMcpGetComments,
  notionMcpGetSelf,
  notionMcpSearch,
  notionRestCreateComment,
  notionRestCreatePage,
  notionRestGetMe,
  notionRestGetPageMarkdown,
  notionRestListComments,
  notionRestQueryDataSource,
  notionRestSearch,
  notionRestUpdatePageMarkdown,
  parseNotionMcpToolError,
  parseNotionOAuthIdentity,
} from "./notion-client.ts";

const loopbackDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: ["127.0.0.1"], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const strictPublicDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: [], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const openServers: { readonly close: () => Promise<void> }[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
});

const startTracked = async (options?: Parameters<typeof startFakeNotionServer>[0]) => {
  const server = await startFakeNotionServer(options);
  openServers.push(server);
  return server;
};

const PAGE_ID = "11111111-2222-3333-4444-555555555555";
const SECRET_PAGE_ID = "99999999-2222-3333-4444-555555555555";

describe("Notion MCP & REST 2026-03-11 client (F-176, ADR 0079)", () => {
  it("F-176/c1: completes Notion MCP OAuth 2.1 (PRM -> AS -> DCR -> PKCE S256 -> RFC 8707 resource -> rotating refresh)", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({
      workspaceId: "ws-acme",
      workspaceName: "Acme Docs",
      botId: "bot-acme",
      pages: [{ id: PAGE_ID, title: "Architecture Spec", markdown: "# Architecture\n\nDetails." }],
    });

    const prm = await discoverProtectedResourceMetadata(deps, server.mcpUrl);
    expect(prm.ok).toBe(true);
    if (!prm.ok) return;

    const as = await discoverAuthorizationServerMetadata(deps, prm.metadata.authorization_servers[0] ?? "");
    expect(as.ok).toBe(true);
    if (!as.ok) return;

    const reg = await selectClientRegistration(deps, {
      asMetadata: as.metadata,
      publicUrl: "http://localhost:3000",
    });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    const pkce = generatePkceS256();
    const state = generateOAuthState();
    const authorizeUrl = buildOAuthAuthorizeUrl({
      authorizationEndpoint: as.metadata.authorization_endpoint,
      clientId: reg.clientId,
      redirectUri: reg.redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: state.state,
      resource: server.mcpUrl,
    });

    const authResp = await fetch(authorizeUrl, { redirect: "manual" });
    expect(authResp.status).toBe(302);
    const callbackUrl = new URL(authResp.headers.get("location") ?? "");
    const validated = validateOAuthCallback({
      params: callbackUrl.searchParams,
      expectedStateHash: state.stateHash,
      expectedIssuer: server.issuer,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const exchanged = await exchangeAuthorizationCode(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      code: validated.code,
      redirectUri: reg.redirectUri,
      codeVerifier: pkce.codeVerifier,
      clientId: reg.clientId,
      resource: server.mcpUrl,
    });
    expect(exchanged.ok).toBe(true);
    if (!exchanged.ok) return;

    // Fetch via MCP with OAuth access token
    const fetched = await notionMcpFetchPage(deps, exchanged.accessToken, PAGE_ID, { mcpUrl: server.mcpUrl });
    expect(fetched.ok).toBe(true);
    if (fetched.ok) {
      expect(fetched.data.title).toBe("Architecture Spec");
      expect(fetched.data.markdown).toContain("# Architecture");
    }

    // Rotate 1-step refresh token; replaying retired refresh token triggers invalid_grant
    const firstRefresh = exchanged.refreshToken ?? "";
    const rotated = await refreshOAuthToken(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      refreshToken: firstRefresh,
      clientId: reg.clientId,
      resource: server.mcpUrl,
    });
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.refreshToken).not.toBe(firstRefresh);

    const replay = await refreshOAuthToken(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      refreshToken: firstRefresh,
      clientId: reg.clientId,
      resource: server.mcpUrl,
    });
    expect(replay).toMatchObject({ ok: false, kind: "oauth-error", errorCode: "invalid_grant", isInvalidGrant: true });
    expect(server.getRetiredReplayCount()).toBe(1);
  });

  it("F-176/c2: supports Business/Enterprise static MCP tokens and internal REST tokens (Notion-Version 2026-03-11, markdown_version v2)", async () => {
    const deps = loopbackDeps();
    const staticMcpToken = "ntn_mcp_static_business_token";
    const restToken = "ntn_internal_rest_token";
    const server = await startTracked({
      staticMcpTokens: [staticMcpToken],
      restTokens: [restToken],
      pages: [{ id: PAGE_ID, title: "Release Checklist", markdown: "# Release\n\n- Run checks" }],
      comments: [{ id: "c-1", pageId: PAGE_ID, author: "Ada", text: "Looks good" }],
      dataSources: { "ds-roadmap": [{ id: "row-1", title: "Ship M16" }] },
    });

    // Static MCP token works on hosted MCP, rejected on REST
    const mcpSearch = await notionMcpSearch(deps, staticMcpToken, "Release", { mcpUrl: server.mcpUrl });
    expect(mcpSearch.ok).toBe(true);
    if (mcpSearch.ok) {
      expect(mcpSearch.data).toHaveLength(1);
      expect(mcpSearch.data[0]?.title).toBe("Release Checklist");
    }
    const mcpComments = await notionMcpGetComments(deps, staticMcpToken, PAGE_ID, { mcpUrl: server.mcpUrl });
    expect(mcpComments.ok).toBe(true);
    if (mcpComments.ok) {
      expect(mcpComments.data[0]?.text).toBe("Looks good");
    }
    const staticOnRest = await notionRestGetMe(deps, staticMcpToken, { restBaseUrl: server.restBaseUrl });
    expect(staticOnRest).toEqual({ ok: false, error: { kind: "unauthorized", status: 401 } });

    // Internal REST token works on /v1/* with Notion-Version 2026-03-11 & markdown_version=v2, rejected on /mcp
    const restOnMcp = await notionMcpGetSelf(deps, restToken, { mcpUrl: server.mcpUrl });
    expect(restOnMcp).toEqual({ ok: false, error: { kind: "unauthorized", status: 401 } });

    const pageMd = await notionRestGetPageMarkdown(deps, restToken, PAGE_ID, { restBaseUrl: server.restBaseUrl });
    expect(pageMd.ok).toBe(true);
    if (pageMd.ok) {
      expect(pageMd.data.markdown).toContain("Run checks");
    }

    const patched = await notionRestUpdatePageMarkdown(deps, restToken, {
      pageId: PAGE_ID,
      markdown: "- Verify logs",
      mode: "append",
      restBaseUrl: server.restBaseUrl,
    });
    expect(patched.ok).toBe(true);
    if (patched.ok) {
      expect(patched.data.markdown).toContain("Run checks");
      expect(patched.data.markdown).toContain("Verify logs");
    }

    const search = await notionRestSearch(deps, restToken, { query: "Release", restBaseUrl: server.restBaseUrl });
    expect(search.ok).toBe(true);
    if (search.ok) {
      expect(search.data[0]?.title).toBe("Release Checklist");
    }

    const comments = await notionRestListComments(deps, restToken, { blockId: PAGE_ID, restBaseUrl: server.restBaseUrl });
    expect(comments.ok).toBe(true);
    if (comments.ok) {
      expect(comments.data[0]?.text).toBe("Looks good");
    }

    const createdComment = await notionRestCreateComment(deps, restToken, {
      pageId: PAGE_ID,
      text: "Ready to ship",
      restBaseUrl: server.restBaseUrl,
    });
    expect(createdComment.ok).toBe(true);
    if (createdComment.ok) {
      expect(createdComment.data.text).toBe("Ready to ship");
    }

    const createdPage = await notionRestCreatePage(deps, restToken, {
      title: "Postmortem",
      markdown: "# Summary",
      restBaseUrl: server.restBaseUrl,
    });
    expect(createdPage.ok).toBe(true);
    if (createdPage.ok) {
      expect(createdPage.data.title).toBe("Postmortem");
    }

    const queried = await notionRestQueryDataSource(deps, restToken, {
      dataSourceId: "ds-roadmap",
      restBaseUrl: server.restBaseUrl,
    });
    expect(queried.ok).toBe(true);
    if (queried.ok) {
      expect(queried.data.results[0]?.title).toBe("Ship M16");
    }

    // Verify every REST call sent Notion-Version: 2026-03-11
    const restRequests = server.requests.filter((entry) => entry.pathname.startsWith("/v1/"));
    expect(restRequests.length).toBeGreaterThan(0);
    for (const req of restRequests) {
      expect(req.headers["notion-version"]).toBe(NOTION_API_VERSION);
    }
  });

  it("F-176/c3: parses workspace and bot identity from OAuth exchange fields, notion-get-self, and REST /v1/users/me", async () => {
    const deps = loopbackDeps();
    const staticMcpToken = "ntn_mcp_id_token";
    const restToken = "ntn_rest_id_token";
    const server = await startTracked({
      workspaceId: "ws-globex",
      workspaceName: "Globex Engineering",
      botId: "bot-globex-1",
      botName: "Ostra Globex Bot",
      staticMcpTokens: [staticMcpToken],
      restTokens: [restToken],
    });

    // 1. Initial OAuth exchange identity fields
    const fromExchange = parseNotionOAuthIdentity({
      workspace_id: "ws-globex",
      workspace_name: "Globex Engineering",
      bot_id: "bot-globex-1",
    });
    expect(fromExchange).toEqual({
      workspaceId: "ws-globex",
      workspaceName: "Globex Engineering",
      botId: "bot-globex-1",
      botName: null,
    });
    expect(parseNotionOAuthIdentity({})).toBeNull();

    // 2. Hosted MCP notion-get-self
    const fromMcp = await notionMcpGetSelf(deps, staticMcpToken, { mcpUrl: server.mcpUrl });
    expect(fromMcp).toEqual({
      ok: true,
      data: {
        workspaceId: "ws-globex",
        workspaceName: "Globex Engineering",
        botId: "bot-globex-1",
        botName: "Ostra Globex Bot",
      },
    });

    // 3. REST GET /v1/users/me
    const fromRest = await notionRestGetMe(deps, restToken, { restBaseUrl: server.restBaseUrl });
    expect(fromRest).toEqual({
      ok: true,
      data: {
        workspaceId: "ws-globex",
        workspaceName: "Globex Engineering",
        botId: "bot-globex-1",
        botName: "Ostra Globex Bot",
      },
    });
  });

  it("F-176/c5: handles notion-fetch truncation/unknown blocks, MCP rate_limited structuredContent, REST 429 Retry-After, 403/404 and SSRF without leaking secrets or text", async () => {
    const deps = loopbackDeps();
    const staticMcpToken = "ntn_mcp_secret_token_do_not_leak";
    const restToken = "ntn_rest_secret_token_do_not_leak";
    const server = await startTracked({
      staticMcpTokens: [staticMcpToken],
      restTokens: [restToken],
      pages: [
        {
          id: PAGE_ID,
          title: "Huge Doc",
          markdown: "# Truncated content",
          truncated: true,
          unknownBlockIds: ["blk-1", "blk-2"],
        },
        {
          id: SECRET_PAGE_ID,
          title: "Private Doc",
          markdown: "TOP_SECRET_BODY_DO_NOT_LEAK",
          forbidden: true,
        },
      ],
    });

    // Truncated + unknown_block_ids preserved on MCP and REST
    const mcpTruncated = await notionMcpFetchPage(deps, staticMcpToken, PAGE_ID, { mcpUrl: server.mcpUrl });
    expect(mcpTruncated.ok).toBe(true);
    if (mcpTruncated.ok) {
      expect(mcpTruncated.data.truncated).toBe(true);
      expect(mcpTruncated.data.unknownBlockIds).toEqual(["blk-1", "blk-2"]);
    }

    const restTruncated = await notionRestGetPageMarkdown(deps, restToken, PAGE_ID, { restBaseUrl: server.restBaseUrl });
    expect(restTruncated.ok).toBe(true);
    if (restTruncated.ok) {
      expect(restTruncated.data.truncated).toBe(true);
      expect(restTruncated.data.unknownBlockIds).toEqual(["blk-1", "blk-2"]);
    }

    // MCP structuredContent rate_limited error
    server.setNextMcpRateLimit(12);
    const mcpRateLimited = await notionMcpFetchPage(deps, staticMcpToken, PAGE_ID, { mcpUrl: server.mcpUrl });
    expect(mcpRateLimited).toEqual({ ok: false, error: { kind: "rate-limited", retryAfterSeconds: 12 } });
    expect(
      parseNotionMcpToolError({
        isError: true,
        structuredContent: { code: "rate_limited", retry_after: 5 },
      }),
    ).toEqual({ kind: "rate-limited", retryAfterSeconds: 5 });

    // REST 429 Retry-After
    server.setNextRestRateLimit(7);
    const restRateLimited = await notionRestGetPageMarkdown(deps, restToken, PAGE_ID, { restBaseUrl: server.restBaseUrl });
    expect(restRateLimited).toEqual({ ok: false, error: { kind: "rate-limited", retryAfterSeconds: 7 } });

    // Forbidden & Not Found (zero tokens or doc text in failure payloads)
    const mcpForbidden = await notionMcpFetchPage(deps, staticMcpToken, SECRET_PAGE_ID, { mcpUrl: server.mcpUrl });
    expect(mcpForbidden).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });
    const restForbidden = await notionRestGetPageMarkdown(deps, restToken, SECRET_PAGE_ID, { restBaseUrl: server.restBaseUrl });
    expect(restForbidden).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });
    const restMissing = await notionRestGetPageMarkdown(deps, restToken, "00000000-0000-0000-0000-000000000000", {
      restBaseUrl: server.restBaseUrl,
    });
    expect(restMissing).toEqual({ ok: false, error: { kind: "not-found", status: 404 } });

    const serializedErrors = JSON.stringify([mcpRateLimited, restRateLimited, mcpForbidden, restForbidden, restMissing]);
    expect(serializedErrors).not.toContain(staticMcpToken);
    expect(serializedErrors).not.toContain(restToken);
    expect(serializedErrors).not.toContain("TOP_SECRET_BODY_DO_NOT_LEAK");

    // SSRF guard blocks loopback when not allowlisted
    const blocked = await notionRestGetMe(strictPublicDeps(), restToken, { restBaseUrl: server.restBaseUrl });
    expect(blocked).toEqual({
      ok: false,
      error: { kind: "unavailable", failure: { kind: "unavailable", reason: "private-address" } },
    });
  });
});
