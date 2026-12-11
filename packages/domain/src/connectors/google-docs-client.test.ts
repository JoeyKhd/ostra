import { createGuardedFetch } from "@ostra/adapter-sdk";
import { generateTestGoogleServiceAccountKey, startFakeGoogleDocsServer } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { OutboundDeps } from "../library/outbound.ts";
import {
  appendToGoogleDocTab,
  buildGoogleWebOAuthAuthorizeUrl,
  createGoogleDocument,
  createGoogleDriveComment,
  exchangeGoogleOAuthCode,
  exportGoogleDocMarkdown,
  getGoogleDocument,
  getGoogleDriveFileMetadata,
  GOOGLE_DOCS_SCOPE_READONLY,
  GOOGLE_DOCS_SCOPE_RW,
  GOOGLE_DRIVE_SCOPE_FILE,
  GOOGLE_DRIVE_SCOPE_READONLY,
  googleDocsScopes,
  listGoogleDriveComments,
  mintGoogleServiceAccountToken,
  parseGoogleServiceAccountKey,
  refreshGoogleOAuthToken,
  renderGoogleDocToMarkdown,
  replaceTextInGoogleDocTab,
  revokeGoogleOAuthTokens,
  sanitizeUtf16Text,
  searchGoogleDocs,
  signGoogleServiceAccountJwt,
  utf16CodeUnitLength,
} from "./google-docs-client.ts";
import {
  buildOAuthAuthorizeUrl,
  discoverAuthorizationServerMetadata,
  generateOAuthState,
  generatePkceS256,
  probeMcpOAuthRequirement,
  selectClientRegistration,
  validateOAuthCallback,
} from "./mcp-oauth.ts";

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

const startTracked = async (options?: Parameters<typeof startFakeGoogleDocsServer>[0]) => {
  const server = await startFakeGoogleDocsServer(options);
  openServers.push(server);
  return server;
};

describe("Google Docs REST v1, Drive REST v3 & Auth client (F-177, ADR 0079)", () => {
  it("F-177/c1: validates Service Account JSON, signs RS256 JWT without DWD sub, mints 1h token and runs 3LO Web OAuth with access_type=offline&prompt=consent", async () => {
    const deps = loopbackDeps();
    const sa = await generateTestGoogleServiceAccountKey({
      clientEmail: "docs-bot@acme-proj.iam.gserviceaccount.com",
      projectId: "acme-proj",
    });

    // Reject malformed inputs without leaking private key or raw JSON
    expect(parseGoogleServiceAccountKey("not-json-SECRET_KEY_VALUE")).toEqual({ ok: false, reason: "invalid-json" });
    expect(parseGoogleServiceAccountKey(JSON.stringify({ type: "authorized_user" }))).toEqual({
      ok: false,
      reason: "invalid-schema",
    });
    expect(
      parseGoogleServiceAccountKey(
        JSON.stringify({
          type: "service_account",
          project_id: "p1",
          client_email: "sa@p1.iam.gserviceaccount.com",
          private_key: "NOT_A_VALID_PEM_PRIVATE_KEY",
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid-private-key" });

    const parsedSa = parseGoogleServiceAccountKey(sa.jsonKey);
    expect(parsedSa.ok).toBe(true);
    if (!parsedSa.ok) return;

    const server = await startTracked({
      serviceAccounts: [{ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem }],
      oauthClients: [{ clientId: "gcp-web-client", clientSecret: "gcp-web-secret" }],
    });

    // Inspect RS256 JWT claims: zero `sub` (no Domain-Wide Delegation)
    const jwt = signGoogleServiceAccountJwt(parsedSa.key, {
      scopes: googleDocsScopes(false),
      audience: server.tokenUrl,
    });
    const segments = jwt.split(".");
    expect(segments).toHaveLength(3);
    const payloadJson = z
      .looseObject({ iss: z.string(), aud: z.string(), sub: z.string().optional() })
      .parse(JSON.parse(Buffer.from(segments[1] ?? "", "base64url").toString("utf8")));
    expect(payloadJson.iss).toBe(sa.clientEmail);
    expect(payloadJson.aud).toBe(server.tokenUrl);
    expect(payloadJson.sub).toBeUndefined();

    // Mint 1-hour access token via RS256 JWT bearer exchange
    const minted = await mintGoogleServiceAccountToken(deps, parsedSa.key, {
      scopes: googleDocsScopes(false),
      apiBaseUrlOverride: server.origin,
    });
    expect(minted.ok).toBe(true);
    if (minted.ok) {
      expect(minted.accessToken.startsWith("ya29_sa_")).toBe(true);
      expect(minted.expiresInSeconds).toBe(3600);
    }

    // 3LO Web OAuth: access_type=offline & prompt=consent + PKCE S256 + code exchange + refresh + revoke
    const pkce = generatePkceS256();
    const state = generateOAuthState();
    const redirectUri = "http://localhost:3000/api/oauth/mcp/callback";
    const authUrl = buildGoogleWebOAuthAuthorizeUrl({
      clientId: "gcp-web-client",
      redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: state.state,
      writeEnabled: false,
      apiBaseUrlOverride: server.origin,
    });
    const parsedAuthUrl = new URL(authUrl);
    expect(parsedAuthUrl.searchParams.get("access_type")).toBe("offline");
    expect(parsedAuthUrl.searchParams.get("prompt")).toBe("consent");

    const authResp = await fetch(authUrl, { redirect: "manual" });
    expect(authResp.status).toBe(302);
    const callbackUrl = new URL(authResp.headers.get("location") ?? "");
    const validated = validateOAuthCallback({
      params: callbackUrl.searchParams,
      expectedStateHash: state.stateHash,
      expectedIssuer: server.origin,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const exchanged = await exchangeGoogleOAuthCode(deps, {
      code: validated.code,
      redirectUri,
      codeVerifier: pkce.codeVerifier,
      clientId: "gcp-web-client",
      clientSecret: "gcp-web-secret",
      apiBaseUrlOverride: server.origin,
    });
    expect(exchanged.ok).toBe(true);
    if (!exchanged.ok) return;
    expect(exchanged.refreshToken).not.toBeNull();

    const refreshed = await refreshGoogleOAuthToken(deps, {
      refreshToken: exchanged.refreshToken ?? "",
      clientId: "gcp-web-client",
      clientSecret: "gcp-web-secret",
      apiBaseUrlOverride: server.origin,
    });
    expect(refreshed.ok).toBe(true);

    const revoked = await revokeGoogleOAuthTokens(deps, {
      refreshToken: exchanged.refreshToken,
      accessToken: exchanged.accessToken,
      apiBaseUrlOverride: server.origin,
    });
    expect(revoked).toEqual({ attempted: true, refreshRevoked: true, accessRevoked: true });
  });

  it("F-177/c3: reads multi-tab + nested childTabs Markdown (omitting suggestions), searches Shared Drives with supportsAllDrives, exports Markdown and lists comments with mandatory fields", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({
      documents: [
        {
          documentId: "doc-shared-1",
          title: "Q4 Architecture Plan",
          sharedDrive: true,
          driveId: "0ASharedDriveAcme",
          tabs: [
            {
              tabId: "t.0",
              title: "Overview",
              paragraphs: [
                { text: "System Overview", heading: "HEADING_1" },
                { text: "Read the RFC", linkUrl: "https://example.com/rfc", suggestedText: "UNACCEPTED_SUGGESTION" },
                { text: "First milestone", bullet: true },
                { text: "Second milestone", bullet: true },
              ],
              tables: [
                {
                  rows: [
                    ["Component", "Owner"],
                    ["Core", "Platform"],
                  ],
                },
              ],
              childTabs: [
                {
                  tabId: "t.0.1",
                  title: "Deep Dive",
                  paragraphs: [
                    { text: "Nested Section", heading: "HEADING_2" },
                    { text: "Child tab detail text" },
                  ],
                },
              ],
            },
            {
              tabId: "t.1",
              title: "Rollout",
              paragraphs: [{ text: "Rollout steps", heading: "HEADING_1" }, { text: "Deploy to staging" }],
            },
          ],
        },
      ],
      comments: [
        {
          id: "gc-1",
          fileId: "doc-shared-1",
          authorName: "Grace Hopper",
          authorEmail: "grace@acme.example",
          content: "Please add rollback steps",
          quotedText: "Deploy to staging",
        },
      ],
    });
    const { accessToken } = server.issueTestToken({ scopes: googleDocsScopes(false) });

    // Docs REST v1 getDocument with includeTabsContent=true & PREVIEW_WITHOUT_SUGGESTIONS
    const docRes = await getGoogleDocument(deps, accessToken, {
      documentId: "doc-shared-1",
      apiBaseUrlOverride: server.origin,
    });
    expect(docRes.ok).toBe(true);
    if (!docRes.ok) return;

    const fullMd = renderGoogleDocToMarkdown(docRes.data);
    expect(fullMd.markdown).toContain("## Overview [tab: t.0]");
    expect(fullMd.markdown).toContain("### Deep Dive [tab: t.0.1]");
    expect(fullMd.markdown).toContain("## Rollout [tab: t.1]");
    expect(fullMd.markdown).toContain("# System Overview");
    expect(fullMd.markdown).toContain("[Read the RFC](https://example.com/rfc)");
    expect(fullMd.markdown).toContain("- First milestone\n- Second milestone");
    expect(fullMd.markdown).toContain("| Component | Owner |\n| --- | --- |\n| Core | Platform |");
    expect(fullMd.markdown).toContain("Child tab detail text");
    // Suggestions omitted because suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS
    expect(fullMd.markdown).not.toContain("UNACCEPTED_SUGGESTION");

    // Honoring ?tab=t.0.1 (nested child tab)
    const nestedOnly = renderGoogleDocToMarkdown(docRes.data, { tabId: "t.0.1" });
    expect(nestedOnly.selectedTabFound).toBe(true);
    expect(nestedOnly.selectedTabId).toBe("t.0.1");
    expect(nestedOnly.markdown).toContain("### Deep Dive [tab: t.0.1]");
    expect(nestedOnly.markdown).not.toContain("## Rollout [tab: t.1]");

    // Shared Drive search & metadata (supportsAllDrives=true&includeItemsFromAllDrives=true)
    const searched = await searchGoogleDocs(deps, accessToken, {
      query: "Architecture",
      apiBaseUrlOverride: server.origin,
    });
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.data.files).toHaveLength(1);
      expect(searched.data.files[0]?.driveId).toBe("0ASharedDriveAcme");
    }

    const meta = await getGoogleDriveFileMetadata(deps, accessToken, {
      fileId: "doc-shared-1",
      apiBaseUrlOverride: server.origin,
    });
    expect(meta.ok).toBe(true);
    if (meta.ok) {
      expect(meta.data.id).toBe("doc-shared-1");
      expect(meta.data.driveId).toBe("0ASharedDriveAcme");
    }

    // Optional single-tab files.export?mimeType=text/markdown
    const exported = await exportGoogleDocMarkdown(deps, accessToken, {
      fileId: "doc-shared-1",
      apiBaseUrlOverride: server.origin,
    });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.data).toContain("# System Overview");
    }

    // Drive v3 comments.list with mandatory `fields`
    const comments = await listGoogleDriveComments(deps, accessToken, {
      fileId: "doc-shared-1",
      apiBaseUrlOverride: server.origin,
    });
    expect(comments.ok).toBe(true);
    if (comments.ok) {
      expect(comments.data.comments).toHaveLength(1);
      expect(comments.data.comments[0]?.content).toBe("Please add rollback steps");
      expect(comments.data.comments[0]?.quotedText).toBe("Deploy to staging");
    }

    // Verify exact query params sent to fake server
    const getDocReq = server.requests.find((entry) => entry.pathname === "/v1/documents/doc-shared-1");
    expect(getDocReq?.query["includeTabsContent"]).toBe("true");
    expect(getDocReq?.query["suggestionsViewMode"]).toBe("PREVIEW_WITHOUT_SUGGESTIONS");
    const listFilesReq = server.requests.find((entry) => entry.pathname === "/drive/v3/files");
    expect(listFilesReq?.query["supportsAllDrives"]).toBe("true");
    expect(listFilesReq?.query["includeItemsFromAllDrives"]).toBe("true");
    const commentsReq = server.requests.find((entry) => entry.pathname === "/drive/v3/files/doc-shared-1/comments");
    expect(commentsReq?.query["fields"]).toBeTruthy();
  });

  it("F-177/c4: defaults to read-only scopes and gates write operations (createDocument, appendToTab, replaceTextInTab, createComment) with UTF-16 safety", async () => {
    const deps = loopbackDeps();
    expect(googleDocsScopes(false)).toEqual([GOOGLE_DOCS_SCOPE_READONLY, GOOGLE_DRIVE_SCOPE_READONLY]);
    expect(googleDocsScopes(true)).toEqual([GOOGLE_DOCS_SCOPE_RW, GOOGLE_DRIVE_SCOPE_FILE, GOOGLE_DRIVE_SCOPE_READONLY]);

    // UTF-16 helpers: surrogate pair emoji counts as 2 UTF-16 code units; lone surrogates are replaced
    expect(utf16CodeUnitLength("hi 🚀")).toBe(5);
    expect(sanitizeUtf16Text("valid 🚀 text")).toBe("valid 🚀 text");
    expect(sanitizeUtf16Text(`lone \uD800 high and \uDC00 low`)).toBe("lone \uFFFD high and \uFFFD low");

    const server = await startTracked({
      documents: [
        {
          documentId: "doc-edit-1",
          title: "Working Doc",
          tabs: [{ tabId: "t.0", title: "Main", paragraphs: [{ text: "Status: DRAFT" }] }],
        },
      ],
    });

    // Read-only token is refused on every write endpoint
    const roToken = server.issueTestToken({ scopes: googleDocsScopes(false) }).accessToken;
    expect(await createGoogleDocument(deps, roToken, { title: "New", apiBaseUrlOverride: server.origin })).toEqual({
      ok: false,
      error: { kind: "forbidden", status: 403 },
    });
    expect(
      await appendToGoogleDocTab(deps, roToken, {
        documentId: "doc-edit-1",
        tabId: "t.0",
        text: "Appended line",
        apiBaseUrlOverride: server.origin,
      }),
    ).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });
    expect(
      await createGoogleDriveComment(deps, roToken, {
        fileId: "doc-edit-1",
        content: "Comment",
        apiBaseUrlOverride: server.origin,
      }),
    ).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });

    // Write-scoped token succeeds on create, append, replace, and comment
    const rwToken = server.issueTestToken({ scopes: googleDocsScopes(true) }).accessToken;
    const created = await createGoogleDocument(deps, rwToken, { title: "Design Doc", apiBaseUrlOverride: server.origin });
    expect(created.ok).toBe(true);

    const appended = await appendToGoogleDocTab(deps, rwToken, {
      documentId: "doc-edit-1",
      tabId: "t.0",
      text: "Next step 🚀\n",
      apiBaseUrlOverride: server.origin,
    });
    expect(appended.ok).toBe(true);

    const replaced = await replaceTextInGoogleDocTab(deps, rwToken, {
      documentId: "doc-edit-1",
      tabId: "t.0",
      findText: "DRAFT",
      replaceText: "FINAL",
      apiBaseUrlOverride: server.origin,
    });
    expect(replaced).toEqual({ ok: true, data: { documentId: "doc-edit-1", occurrencesChanged: 1 } });

    const comment = await createGoogleDriveComment(deps, rwToken, {
      fileId: "doc-edit-1",
      content: "Approved",
      apiBaseUrlOverride: server.origin,
    });
    expect(comment.ok).toBe(true);

    const updatedDoc = await getGoogleDocument(deps, rwToken, {
      documentId: "doc-edit-1",
      apiBaseUrlOverride: server.origin,
    });
    expect(updatedDoc.ok).toBe(true);
    if (updatedDoc.ok) {
      const rendered = renderGoogleDocToMarkdown(updatedDoc.data);
      expect(rendered.markdown).toContain("Status: FINAL");
      expect(rendered.markdown).toContain("Next step 🚀");
    }
  });

  it("F-177/c5: detects OAuth on Google hosted /mcp/v1self via RFC 9728 PRM even when unauthenticated tools/list answers HTTP 200", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({
      enableHostedMcp: true,
      oauthClients: [{ clientId: "google-hosted-client", clientSecret: "google-hosted-secret" }],
    });

    const probed = await probeMcpOAuthRequirement(deps, server.hostedMcpUrl);
    expect(probed.kind).toBe("oauth");
    if (probed.kind !== "oauth") return;
    expect(probed.unauthenticatedStatus).toBe(200);
    expect(probed.prm.resource).toBe(server.hostedMcpUrl);

    const as = await discoverAuthorizationServerMetadata(deps, probed.prm.authorization_servers[0] ?? "");
    expect(as.ok).toBe(true);
    if (!as.ok) return;

    const reg = await selectClientRegistration(deps, {
      asMetadata: as.metadata,
      publicUrl: "https://ostra.acme.example",
      preregistered: { clientId: "google-hosted-client", clientSecret: "google-hosted-secret" },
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
      resource: server.hostedMcpUrl,
      scopes: probed.prm.scopes_supported ?? [],
    });
    // Auto-detects Google /o/oauth2/v2/auth and sets offline consent params
    const parsedUrl = new URL(authorizeUrl);
    expect(parsedUrl.searchParams.get("access_type")).toBe("offline");
    expect(parsedUrl.searchParams.get("prompt")).toBe("consent");

    const authResp = await fetch(authorizeUrl, { redirect: "manual" });
    expect(authResp.status).toBe(302);
    const callbackUrl = new URL(authResp.headers.get("location") ?? "");
    const validated = validateOAuthCallback({
      params: callbackUrl.searchParams,
      expectedStateHash: state.stateHash,
      expectedIssuer: as.metadata.issuer,
    });
    expect(validated.ok).toBe(true);
  });

  it("F-177/c6: enforces direct-shared Service Account ACL isolation, SSRF guards, and zero secret/text leakage in errors", async () => {
    const deps = loopbackDeps();
    const saAcme = await generateTestGoogleServiceAccountKey({
      clientEmail: "acme-sa@acme.iam.gserviceaccount.com",
      projectId: "acme",
    });
    const saGlobex = await generateTestGoogleServiceAccountKey({
      clientEmail: "globex-sa@globex.iam.gserviceaccount.com",
      projectId: "globex",
    });

    const server = await startTracked({
      serviceAccounts: [
        { clientEmail: saAcme.clientEmail, publicKeyPem: saAcme.publicKeyPem },
        { clientEmail: saGlobex.clientEmail, publicKeyPem: saGlobex.publicKeyPem },
      ],
      documents: [
        {
          documentId: "doc-acme-secret",
          title: "Acme Confidential",
          allowedPrincipals: [saAcme.clientEmail],
          tabs: [{ tabId: "t.0", title: "Secret", paragraphs: [{ text: "ACME_SECRET_TEXT_DO_NOT_LEAK" }] }],
        },
      ],
    });

    const parsedAcme = parseGoogleServiceAccountKey(saAcme.jsonKey);
    const parsedGlobex = parseGoogleServiceAccountKey(saGlobex.jsonKey);
    expect(parsedAcme.ok && parsedGlobex.ok).toBe(true);
    if (!parsedAcme.ok || !parsedGlobex.ok) return;

    const acmeToken = await mintGoogleServiceAccountToken(deps, parsedAcme.key, {
      scopes: googleDocsScopes(false),
      apiBaseUrlOverride: server.origin,
    });
    const globexToken = await mintGoogleServiceAccountToken(deps, parsedGlobex.key, {
      scopes: googleDocsScopes(false),
      apiBaseUrlOverride: server.origin,
    });
    expect(acmeToken.ok && globexToken.ok).toBe(true);
    if (!acmeToken.ok || !globexToken.ok) return;

    // Acme SA reads its directly shared doc
    const acmeRead = await getGoogleDocument(deps, acmeToken.accessToken, {
      documentId: "doc-acme-secret",
      apiBaseUrlOverride: server.origin,
    });
    expect(acmeRead.ok).toBe(true);

    // Globex SA is refused 403 and neither token, private key, nor doc text appears in error output
    const globexRead = await getGoogleDocument(deps, globexToken.accessToken, {
      documentId: "doc-acme-secret",
      apiBaseUrlOverride: server.origin,
    });
    expect(globexRead).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });
    const serialized = JSON.stringify(globexRead);
    expect(serialized).not.toContain(globexToken.accessToken);
    expect(serialized).not.toContain(saGlobex.privateKeyPem);
    expect(serialized).not.toContain("ACME_SECRET_TEXT_DO_NOT_LEAK");

    // SSRF guard blocks loopback when not allowlisted
    const blocked = await mintGoogleServiceAccountToken(strictPublicDeps(), parsedAcme.key, {
      scopes: googleDocsScopes(false),
      apiBaseUrlOverride: server.origin,
    });
    expect(blocked).toEqual({
      ok: false,
      kind: "unavailable",
      failure: { kind: "unavailable", reason: "private-address" },
    });
  });
});
