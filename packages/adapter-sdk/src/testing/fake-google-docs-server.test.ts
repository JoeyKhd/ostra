import { createHash, createSign } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  generateTestGoogleServiceAccountKey,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_DOCS_RW,
  GOOGLE_SCOPE_DRIVE_READONLY,
  GOOGLE_SCOPE_DRIVE_RW,
  startFakeGoogleDocsServer,
} from "./fake-google-docs-server.ts";
import type { FakeGoogleDocsServer } from "./fake-google-docs-server.ts";

const servers: FakeGoogleDocsServer[] = [];

const start = async (...args: Parameters<typeof startFakeGoogleDocsServer>): Promise<FakeGoogleDocsServer> => {
  const server = await startFakeGoogleDocsServer(...args);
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

const signRs256Jwt = (payload: Readonly<Record<string, unknown>>, privateKeyPem: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  signer.end();
  const signature = signer.sign(privateKeyPem).toString("base64url");
  return `${header}.${body}.${signature}`;
};

const tokenResponseSchema = z.looseObject({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  expires_in: z.number(),
});

describe("fake-google-docs-server (F-177/c6)", () => {
  it("F-177/c6: verifies RS256 Service Account JWT signatures cryptographically and rejects Domain-Wide Delegation (sub) or tampered signatures", async () => {
    const sa = await generateTestGoogleServiceAccountKey({ clientEmail: "docs-sa@acme.iam.gserviceaccount.com" });
    const otherSa = await generateTestGoogleServiceAccountKey({ clientEmail: "other@acme.iam.gserviceaccount.com" });
    const server = await start({
      serviceAccounts: [{ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem }],
    });

    const now = Math.floor(Date.now() / 1000);
    // Rejects Domain-Wide Delegation (`sub`)
    const dwdJwt = signRs256Jwt(
      {
        iss: sa.clientEmail,
        sub: "ceo@acme.example",
        aud: server.tokenUrl,
        scope: `${GOOGLE_SCOPE_DOCS_READONLY} ${GOOGLE_SCOPE_DRIVE_READONLY}`,
        iat: now,
        exp: now + 3600,
      },
      sa.privateKeyPem,
    );
    const dwdResp = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: dwdJwt }),
    });
    expect(dwdResp.status).toBe(400);
    expect(await dwdResp.json()).toMatchObject({ error: "unauthorized_client" });

    // Rejects signature signed with the wrong RSA private key
    const wrongKeyJwt = signRs256Jwt(
      {
        iss: sa.clientEmail,
        aud: server.tokenUrl,
        scope: GOOGLE_SCOPE_DOCS_READONLY,
        iat: now,
        exp: now + 3600,
      },
      otherSa.privateKeyPem,
    );
    const wrongKeyResp = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: wrongKeyJwt }),
    });
    expect(wrongKeyResp.status).toBe(400);

    // Valid RS256 Service Account JWT mints a 1-hour access token
    const validJwt = signRs256Jwt(
      {
        iss: sa.clientEmail,
        aud: server.tokenUrl,
        scope: `${GOOGLE_SCOPE_DOCS_READONLY} ${GOOGLE_SCOPE_DRIVE_READONLY}`,
        iat: now,
        exp: now + 3600,
      },
      sa.privateKeyPem,
    );
    const okResp = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: validJwt }),
    });
    expect(okResp.status).toBe(200);
    const minted = tokenResponseSchema.parse(await okResp.json());
    expect(minted.access_token).toMatch(/^ya29_sa_/);
    expect(minted.expires_in).toBe(3600);
  });

  it("F-177/c6: enforces access_type=offline and prompt=consent on 3LO Web OAuth and supports refresh", async () => {
    const server = await start({
      oauthClients: [{ clientId: "gcp-web-client", clientSecret: "gcp-web-secret" }],
    });
    const verifier = "google-3lo-pkce-verifier-with-plenty-of-entropy-0123456";
    const challenge = s256(verifier);

    // Missing access_type=offline & prompt=consent is rejected
    const missingOffline = await fetch(
      `${server.authUrl}?response_type=code&client_id=gcp-web-client&redirect_uri=${encodeURIComponent("http://127.0.0.1:3000/api/oauth/mcp/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=g1&scope=${encodeURIComponent(GOOGLE_SCOPE_DOCS_READONLY)}`,
      { redirect: "manual" },
    );
    expect(missingOffline.status).toBe(400);

    // With access_type=offline&prompt=consent succeeds
    const okAuth = await fetch(
      `${server.authUrl}?response_type=code&client_id=gcp-web-client&redirect_uri=${encodeURIComponent("http://127.0.0.1:3000/api/oauth/mcp/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=g1&scope=${encodeURIComponent(GOOGLE_SCOPE_DOCS_READONLY)}&access_type=offline&prompt=consent`,
      { redirect: "manual" },
    );
    expect(okAuth.status).toBe(302);
    const code = new URL(okAuth.headers.get("location") ?? "").searchParams.get("code") ?? "";

    const exchange = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "gcp-web-client",
        client_secret: "gcp-web-secret",
        redirect_uri: "http://127.0.0.1:3000/api/oauth/mcp/callback",
        code_verifier: verifier,
      }),
    });
    expect(exchange.status).toBe(200);
    const tokens = tokenResponseSchema.parse(await exchange.json());
    expect(tokens.refresh_token).toBeDefined();

    const refreshed = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token ?? "",
        client_id: "gcp-web-client",
        client_secret: "gcp-web-secret",
      }),
    });
    expect(refreshed.status).toBe(200);
  });

  it("F-177/c6: serves Docs v1 multi-tab + childTabs + suggestionsViewMode, Shared Drive supportsAllDrives enforcement, mandatory comments fields, write scope gating, and hosted /mcp/v1self HTTP 200 tools/list", async () => {
    const server = await start({
      documents: [
        {
          documentId: "doc-shared-1",
          title: "Q4 Architecture Spec",
          sharedDrive: true,
          driveId: "0ASharedAcme",
          tabs: [
            {
              tabId: "t.0",
              title: "Overview",
              paragraphs: [
                { text: "Architecture Overview", heading: "HEADING_1" },
                { text: "Keep tokens in core.", suggestedText: "UNACCEPTED SUGGESTION" },
              ],
              childTabs: [
                {
                  tabId: "t.child1",
                  title: "Security Notes",
                  paragraphs: [{ text: "No secrets in boxes.", bullet: true }],
                },
              ],
            },
            {
              tabId: "t.1",
              title: "Rollout Plan",
              paragraphs: [{ text: "Phase 1" }],
            },
          ],
        },
      ],
      comments: [
        {
          id: "cm-1",
          fileId: "doc-shared-1",
          authorName: "Morgan",
          authorEmail: "morgan@acme.example",
          content: "Confirm tab 2 dates",
        },
      ],
    });

    const roToken = server.issueTestToken({ scopes: [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY] }).accessToken;
    const rwToken = server.issueTestToken({ scopes: [GOOGLE_SCOPE_DOCS_RW, GOOGLE_SCOPE_DRIVE_RW] }).accessToken;

    // Docs v1 with includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS returns nested childTabs and omits suggested text
    const multiTab = await fetch(
      `${server.origin}/v1/documents/doc-shared-1?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`,
      { headers: { authorization: `Bearer ${roToken}` } },
    );
    expect(multiTab.status).toBe(200);
    const docPayload = await multiTab.json();
    expect(docPayload).toMatchObject({
      documentId: "doc-shared-1",
      tabs: [
        {
          tabProperties: { tabId: "t.0", title: "Overview" },
          childTabs: [{ tabProperties: { tabId: "t.child1", title: "Security Notes", nestingLevel: 1 } }],
        },
        { tabProperties: { tabId: "t.1", title: "Rollout Plan" } },
      ],
    });
    expect(JSON.stringify(docPayload)).not.toContain("UNACCEPTED SUGGESTION");

    // Omitting includeTabsContent returns legacy single body without tabs
    const legacy = await fetch(`${server.origin}/v1/documents/doc-shared-1`, { headers: { authorization: `Bearer ${roToken}` } });
    expect(legacy.status).toBe(200);
    const legacyPayload = z.looseObject({ body: z.unknown(), tabs: z.unknown().optional() }).parse(await legacy.json());
    expect(legacyPayload.tabs).toBeUndefined();

    // Shared Drive enforcement on Drive v3 files.get and files.list
    const missingFlagGet = await fetch(`${server.origin}/drive/v3/files/doc-shared-1`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(missingFlagGet.status).toBe(404);

    const withFlagGet = await fetch(`${server.origin}/drive/v3/files/doc-shared-1?supportsAllDrives=true`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(withFlagGet.status).toBe(200);
    expect(await withFlagGet.json()).toMatchObject({ id: "doc-shared-1", driveId: "0ASharedAcme" });

    const listWithoutShared = await fetch(`${server.origin}/drive/v3/files`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(await listWithoutShared.json()).toEqual({ files: [] });

    const listWithShared = await fetch(`${server.origin}/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(await listWithShared.json()).toMatchObject({ files: [{ id: "doc-shared-1" }] });

    // files.export?mimeType=text/markdown
    const exported = await fetch(`${server.origin}/drive/v3/files/doc-shared-1/export?mimeType=text/markdown&supportsAllDrives=true`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain("# Architecture Overview");

    // Mandatory `fields` on Drive v3 comments.list
    const commentsNoFields = await fetch(`${server.origin}/drive/v3/files/doc-shared-1/comments`, {
      headers: { authorization: `Bearer ${roToken}` },
    });
    expect(commentsNoFields.status).toBe(400);

    const commentsWithFields = await fetch(
      `${server.origin}/drive/v3/files/doc-shared-1/comments?fields=comments(id,author,content,resolved)`,
      { headers: { authorization: `Bearer ${roToken}` } },
    );
    expect(commentsWithFields.status).toBe(200);
    expect(await commentsWithFields.json()).toMatchObject({ comments: [{ id: "cm-1", content: "Confirm tab 2 dates" }] });

    // Read-only scope blocked on batchUpdate; read-write scope succeeds
    const roWrite = await fetch(`${server.origin}/v1/documents/doc-shared-1:batchUpdate`, {
      method: "POST",
      headers: { authorization: `Bearer ${roToken}`, "content-type": "application/json" },
      body: JSON.stringify({ requests: [{ insertText: { text: "New line\n", endOfSegmentLocation: { tabId: "t.1" } } }] }),
    });
    expect(roWrite.status).toBe(403);

    const rwWrite = await fetch(`${server.origin}/v1/documents/doc-shared-1:batchUpdate`, {
      method: "POST",
      headers: { authorization: `Bearer ${rwToken}`, "content-type": "application/json" },
      body: JSON.stringify({ requests: [{ insertText: { text: "Phase 2\n", endOfSegmentLocation: { tabId: "t.1" } } }] }),
    });
    expect(rwWrite.status).toBe(200);

    // Hosted *mcp.googleapis.com/mcp/v1self returns HTTP 200 on unauthenticated tools/list, 401 on unauthenticated tools/call, and exposes RFC 9728 PRM
    const hostedList = await fetch(server.hostedMcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(hostedList.status).toBe(200);

    const hostedCall = await fetch(server.hostedMcpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_doc", arguments: { documentId: "doc-shared-1" } } }),
    });
    expect(hostedCall.status).toBe(401);
    expect(hostedCall.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp/v1self");

    const hostedPrm = await fetch(`${server.origin}/.well-known/oauth-protected-resource/mcp/v1self`);
    expect(hostedPrm.status).toBe(200);
    expect(await hostedPrm.json()).toMatchObject({ resource: server.hostedMcpUrl, authorization_servers: [server.origin] });
  });
});
