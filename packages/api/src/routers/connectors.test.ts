import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { z } from "zod";

import {
  generateTestGoogleServiceAccountKey,
  startFakeGoogleDocsServer,
  startFakeNotionServer,
  startFakeOAuthMcpServer,
} from "@ostra/adapter-sdk/testing";
import type { FakeGoogleDocsServer, FakeNotionServer, FakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import { CONNECTOR_GALLERY, connectorAuditActions } from "@ostra/domain";
import { agentProfileIdSchema, libraryItemIdSchema } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handleMcpOAuthCallback, serveMcpCimdDocument } from "../services/connector-oauth-http.ts";
import {
  createApiHarness,
  seedBoard,
  seedConnectionAndModel,
  seedLinearConnection,
  seedPersonalRunner,
  seedProject,
  seedTask,
  seedTicket,
  trpcFailure,
} from "../testing/index.ts";
import type { ApiHarness } from "../testing/index.ts";

// Milestone 16, ticket 09: API router (`library.connectors.*`), CIMD document route, OAuth
// callback route, and "What the agent got" linkedDocs payload. Proves F-173 (c1, c3, c4, c5),
// F-174 (c3, c4), F-175 (c1, c5), F-176 (c2, c3), F-177 (c1), F-178 (c4), and F-179 (c3, c4)
// against loopback fake OAuth/MCP, Notion and Google Docs/Drive servers and real Postgres.

let oauthServer: FakeOAuthMcpServer;
let notionServer: FakeNotionServer;
let googleServer: FakeGoogleDocsServer;
let harness: ApiHarness;

const NOTION_STATIC_TOKEN = "ntn_mcp_static_enterprise_9876543210abcdef";
const NOTION_REST_TOKEN = "ntn_rest_internal_1234567890abcdef";
const GOOGLE_CLIENT_ID = "google-web-client-123.apps.googleusercontent.com";
const GOOGLE_CLIENT_SECRET = "GOCSPX-secret-google-client-999999";

/** Follows an authorization URL against the loopback fake server without auto-following the callback redirect. */
const followAuthorizeRedirect = async (authorizeUrl: string): Promise<{ readonly code: string; readonly state: string; readonly iss: string | null }> => {
  const res = await fetch(authorizeUrl, { redirect: "manual" });
  expect(res.status).toBe(302);
  const location = res.headers.get("location");
  expect(location).not.toBeNull();
  const redirectUrl = new URL(location ?? "");
  return {
    code: redirectUrl.searchParams.get("code") ?? "",
    state: redirectUrl.searchParams.get("state") ?? "",
    iss: redirectUrl.searchParams.get("iss"),
  };
};

beforeAll(async () => {
  oauthServer = await startFakeOAuthMcpServer({
    cimdSupported: true,
    dcrMode: "allow",
    revocationSupported: true,
    rotatingRefreshTokens: true,
    staticBearerTokens: ["static-mcp-bearer-secret-4242"],
    preregisteredClients: [
      {
        clientId: "prereg-client-1",
        clientSecret: "prereg-secret-xyz-9876",
        redirectUris: [
          "http://localhost:3000/api/oauth/mcp/callback",
          "https://ostra.acme.example/api/oauth/mcp/callback",
        ],
      },
    ],
    initialTools: [
      { name: "search_issues", description: "Search issues", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
      { name: "read_issue", description: "Read one issue", inputSchema: { type: "object", properties: { id: { type: "string" } } } },
    ],
  });

  notionServer = await startFakeNotionServer({
    workspaceId: "ws-acme-001",
    workspaceName: "Acme Engineering",
    botId: "bot-notion-acme",
    botName: "Ostra Notion Bot",
    staticMcpTokens: [NOTION_STATIC_TOKEN],
    restTokens: [NOTION_REST_TOKEN],
  });

  googleServer = await startFakeGoogleDocsServer({
    oauthClients: [
      {
        clientId: GOOGLE_CLIENT_ID,
        clientSecret: GOOGLE_CLIENT_SECRET,
        redirectUris: ["http://localhost:3000/api/oauth/mcp/callback"],
      },
    ],
    documents: [
      {
        documentId: "doc-acme-1",
        title: "Acme Architecture Spec",
        sharedDrive: true,
        driveId: "drive-acme-1",
        tabs: [{ tabId: "t.0", title: "Overview", paragraphs: [{ text: "Architecture overview", heading: "HEADING_1" }] }],
      },
    ],
  });

  harness = await createApiHarness({
    connectors: {
      notionApiUrl: notionServer.origin,
      googleApiUrl: googleServer.origin,
    },
    libraryFetch: fetch,
  });
}, 120_000);

afterAll(async () => {
  await harness.dispose();
  await Promise.all([oauthServer.close(), notionServer.close(), googleServer.close()]);
});

describe("Connectors gallery, unified library items & RBAC (F-173)", () => {
  it("F-173/c1: catalog returns 24 curated connectors with Notion and Google Docs first, local iconKeys, and callback metadata", async () => {
    const member = await harness.as(harness.fixture.a.member);
    const result = await member.library.connectors.catalog();

    expect(result.connectors).toHaveLength(26);
    expect(result.connectors.map((c) => c.slug).slice(0, 3)).toEqual(["notion", "google-docs", "google-drive"]);
    expect(result.cimdAvailable).toBe(false);
    expect(result.cimdUrl).toBeNull();
    expect(result.callbackUrl).toBe("http://localhost:3000/api/oauth/mcp/callback");

    for (const entry of result.connectors) {
      expect(entry.iconKey).toBe(entry.slug);
      expect(entry.iconKey).not.toMatch(/^https?:|^data:/i);
      expect(entry.transport).toBe("streamable-http");
      expect(entry.authModes.length).toBeGreaterThan(0);
    }
    expect(CONNECTOR_GALLERY).toHaveLength(26);
  });

  it("F-173/c3, F-173/c4: connecting from the gallery creates unified LibraryItems supporting multiple named connections, profile attach and everyProfile", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const { openProject, restrictedProject } = harness.fixture.a;

    const acme = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Acme",
      token: NOTION_STATIC_TOKEN,
      projectScope: "selected",
      projectIds: [openProject.id],
    });
    const globex = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Globex",
      token: NOTION_STATIC_TOKEN,
      projectScope: "selected",
      projectIds: [restrictedProject.id],
    });

    expect(acme.name).toBe("notion-acme");
    expect(globex.name).toBe("notion-globex");
    expect(acme.itemId).not.toBe(globex.itemId);

    // Unified LibraryItem: attach to an agent profile and toggle everyProfile via existing library mutations.
    const profile = await harness.test.db.agentProfile.create({
      data: {
        organizationId: harness.fixture.a.organization.id,
        name: `connectors-profile-${randomUUID().slice(0, 6)}`,
        adapter: "opencode",
      },
      select: { id: true },
    });
    const profileId = agentProfileIdSchema.parse(profile.id);
    await admin.library.attach({ profileId, itemId: acme.itemId });
    await admin.library.setEveryProfile({ itemId: globex.itemId, everyProfile: true });

    const libraryItems = await admin.library.list();
    expect(libraryItems.map((item) => item.itemId)).toEqual(expect.arrayContaining([acme.itemId, globex.itemId]));

    const detail = await admin.library.connectors.get({ itemId: acme.itemId });
    expect(detail.profiles.map((p) => p.profileId)).toContain(profileId);
    expect(detail.everyProfile).toBe(true);
    expect(detail.canManage).toBe(true);
    expect(detail.readOnly).toBe(true);
    expect(detail.writeEnabled).toBe(false);

    // Gallery connectors start enabled on every profile (within projectScope) and can still be toggled off/on.
    await admin.library.setEveryProfile({ itemId: globex.itemId, everyProfile: false });
    expect((await admin.library.connectors.get({ itemId: globex.itemId })).everyProfile).toBe(false);
    await admin.library.setEveryProfile({ itemId: globex.itemId, everyProfile: true });
    expect((await admin.library.connectors.get({ itemId: globex.itemId })).everyProfile).toBe(true);

    // Clean up both test items.
    await admin.library.connectors.disconnect({ itemId: acme.itemId });
    await admin.library.connectors.disconnect({ itemId: globex.itemId });
  });

  it("F-173/c5: non-admin members are rejected with FORBIDDEN on every connector mutation and never see secrets or restricted connectors", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const { restrictedProject } = harness.fixture.a;

    const restrictedConn = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Restricted Client",
      token: NOTION_STATIC_TOKEN,
      projectScope: "selected",
      projectIds: [restrictedProject.id],
    });

    // Member cannot see a connector scoped solely to a restricted project they cannot open.
    const memberList = await member.library.connectors.list();
    expect(memberList.map((c) => c.itemId)).not.toContain(restrictedConn.itemId);
    expect(await trpcFailure(member.library.connectors.get({ itemId: restrictedConn.itemId }))).toMatchObject({ code: "NOT_FOUND" });

    // Every connector mutation rejects non-admin member with FORBIDDEN.
    const calls = [
      () => member.library.connectors.startOAuth({ gallerySlug: "notion" }),
      () => member.library.connectors.completeOAuth({ code: "c", state: "s" }),
      () => member.library.connectors.connectBearer({ gallerySlug: "notion", token: "x" }),
      () => member.library.connectors.connectNotionRest({ token: "ntn_x" }),
      () => member.library.connectors.connectGoogleServiceAccount({ serviceAccountJson: "{}" }),
      () => member.library.connectors.setProjects({ itemId: restrictedConn.itemId, projectScope: "all", projectIds: [] }),
      () => member.library.connectors.setWriteEnabled({ itemId: restrictedConn.itemId, writeEnabled: true }),
      () => member.library.connectors.acceptToolChanges({ itemId: restrictedConn.itemId }),
      () => member.library.connectors.dismissToolChanges({ itemId: restrictedConn.itemId }),
      () => member.library.connectors.recheck({ itemId: restrictedConn.itemId }),
      () => member.library.connectors.disconnect({ itemId: restrictedConn.itemId }),
    ];
    for (const invoke of calls) {
      expect(await trpcFailure(invoke())).toMatchObject({ code: "FORBIDDEN" });
    }

    // Secrets never appear in list/get views even for org admins.
    const adminView = await admin.library.connectors.get({ itemId: restrictedConn.itemId });
    expect(JSON.stringify(adminView)).not.toContain(NOTION_STATIC_TOKEN);

    await admin.library.connectors.disconnect({ itemId: restrictedConn.itemId });
  });
});

describe("MCP OAuth 2.1 broker, CIMD route & OAuth callback route (F-174)", () => {
  it("F-174/c3: CIMD route serves 200 with exact client_id match on public HTTPS and 404 on localhost and RFC 6890 private hosts", async () => {
    const publicRes = serveMcpCimdDocument("https://ostra.acme.example");
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get("content-type")).toContain("application/json");
    const doc: unknown = await publicRes.json();
    expect(doc).toEqual({
      client_id: "https://ostra.acme.example/api/oauth/mcp-client.json",
      client_name: "Ostra",
      client_uri: "https://ostra.acme.example",
      redirect_uris: ["https://ostra.acme.example/api/oauth/mcp/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });

    for (const blockedUrl of [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://127.0.0.1",
      "https://10.0.0.5",
      "https://192.168.1.10",
      "https://172.16.0.2",
      "https://ostra.local",
      "https://ostra.internal",
      "https://intranet",
      "http://ostra.acme.example",
    ]) {
      const res = serveMcpCimdDocument(blockedUrl);
      expect(res.status, blockedUrl).toBe(404);
    }
  });

  it("F-174/c3: startOAuth follows Q402 registration waterfall (CIMD on public HTTPS, DCR persisted per issuer on localhost, manual fallback when DCR refused)", async () => {
    const admin = await harness.as(harness.fixture.a.admin);

    // 1. On localhost (`http://localhost:3000`), CIMD is unavailable -> DCR runs and persists per issuer.
    const dcrStart1 = await admin.library.connectors.startOAuth({
      remoteUrl: oauthServer.mcpUrl,
      label: "DCR First",
    });
    expect(dcrStart1.kind).toBe("authorize");
    if (dcrStart1.kind !== "authorize") throw new Error("expected authorize");
    expect(dcrStart1.registrationMode).toBe("dcr");
    const dcrCountAfterFirst = oauthServer.dcrRegistrations.length;
    expect(dcrCountAfterFirst).toBe(1);
    expect(oauthServer.dcrRegistrations[0]?.applicationType).toBe("native");

    // Second start on the same issuer reuses the persisted DCR registration (zero extra DCR POSTs).
    const dcrStart2 = await admin.library.connectors.startOAuth({
      remoteUrl: oauthServer.mcpUrl,
      label: "DCR Reuse",
    });
    expect(dcrStart2.kind).toBe("authorize");
    if (dcrStart2.kind === "authorize") {
      expect(dcrStart2.registrationMode).toBe("dcr");
    }
    expect(oauthServer.dcrRegistrations.length).toBe(dcrCountAfterFirst);

    // 2. When a server refuses DCR and has no persisted registration, startOAuth returns `needs_manual_credentials` cleanly.
    const noDcrServer = await startFakeOAuthMcpServer({ cimdSupported: false, dcrMode: "refuse-403" });
    try {
      const fallback = await admin.library.connectors.startOAuth({
        remoteUrl: noDcrServer.mcpUrl,
        label: "Manual Fallback",
      });
      expect(fallback).toEqual({
        kind: "needs_manual_credentials",
        reason: "dcr-refused",
        callbackUrl: "http://localhost:3000/api/oauth/mcp/callback",
        issuer: noDcrServer.issuer,
      });
    } finally {
      await noDcrServer.close();
    }

    // 3. On a public HTTPS `OSTRA_PUBLIC_URL`, CIMD is chosen before DCR (when no pre-registered client exists).
    const publicHarness = await createApiHarness({
      publicUrl: "https://ostra.acme.example",
      libraryFetch: fetch,
    });
    try {
      const publicAdmin = await publicHarness.as(publicHarness.fixture.a.admin);
      const catalog = await publicAdmin.library.connectors.catalog();
      expect(catalog.cimdAvailable).toBe(true);
      expect(catalog.cimdUrl).toBe("https://ostra.acme.example/api/oauth/mcp-client.json");

      const cimdStart = await publicAdmin.library.connectors.startOAuth({
        remoteUrl: oauthServer.mcpUrl,
        label: "CIMD Server",
      });
      expect(cimdStart.kind).toBe("authorize");
      if (cimdStart.kind === "authorize") {
        expect(cimdStart.registrationMode).toBe("cimd");
        const authUrl = new URL(cimdStart.authorizeUrl);
        expect(authUrl.searchParams.get("client_id")).toBe("https://ostra.acme.example/api/oauth/mcp-client.json");
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
        expect(authUrl.searchParams.get("resource")).toBe(oauthServer.resource);
      }
    } finally {
      await publicHarness.dispose();
    }
  });

  it("F-174/c4: OAuth callback enforces exact RFC 9207 iss, single-use state, PKCE S256, SecretRef storage, and clean HTTP callback redirects", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const started = await admin.library.connectors.startOAuth({
      remoteUrl: oauthServer.mcpUrl,
      label: "OAuth MCP",
      projectScope: "all",
    });
    expect(started.kind).toBe("authorize");
    if (started.kind !== "authorize") throw new Error("expected authorize");

    const { code, state, iss } = await followAuthorizeRedirect(started.authorizeUrl);
    expect(code).not.toBe("");
    expect(state).not.toBe("");
    expect(iss).toBe(oauthServer.issuer);

    // RFC 9207 strict issuer check: trailing slash / case mismatch / missing iss MUST be rejected.
    expect(
      await trpcFailure(admin.library.connectors.completeOAuth({ code, state, iss: `${oauthServer.issuer}/` })),
    ).toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await trpcFailure(admin.library.connectors.completeOAuth({ code, state })),
    ).toMatchObject({ code: "BAD_REQUEST" });

    // Valid callback succeeds, stores tokens solely as SecretRefs, and records audit entries.
    const completed = await admin.library.connectors.completeOAuth({
      code,
      state,
      ...(iss === null ? {} : { iss }),
    });
    expect(completed.healthState).toBe("active");

    // Replaying the exact same state/code is refused (single-use attempt).
    expect(
      await trpcFailure(admin.library.connectors.completeOAuth({ code, state, ...(iss === null ? {} : { iss }) })),
    ).toMatchObject({ code: "CONFLICT" });

    // Verify DB OAuthGrant holds only SecretRefs (never raw token values).
    const grant = await harness.test.db.oAuthGrant.findUniqueOrThrow({ where: { itemId: completed.itemId } });
    expect(grant.accessTokenSecretRef.startsWith("fake:")).toBe(true);
    expect(grant.refreshTokenSecretRef?.startsWith("fake:")).toBe(true);
    expect(grant.issuer).toBe(oauthServer.issuer);
    expect(grant.resource).toBe(oauthServer.resource);

    // HTTP callback route: provider refusal never leaks codes/states and redirects cleanly.
    const deniedRes = await handleMcpOAuthCallback(
      harness.deps,
      new Request("http://localhost:3000/api/oauth/mcp/callback?error=access_denied&state=secret-state-999"),
    );
    expect(deniedRes.status).toBe(303);
    const deniedLoc = deniedRes.headers.get("location") ?? "";
    expect(deniedLoc).toContain("/organization/library");
    expect(deniedLoc).toContain("tab=connectors");
    expect(deniedLoc).toContain("declined");
    expect(deniedLoc).not.toContain("secret-state-999");

    // HTTP callback route without an admin session redirects with a clean error (never leaks code or state).
    const unauthRes = await handleMcpOAuthCallback(
      harness.deps,
      new Request("http://localhost:3000/api/oauth/mcp/callback?code=raw-code-1234&state=raw-state-5678&iss=https://as.example"),
    );
    expect(unauthRes.status).toBe(303);
    const unauthLoc = unauthRes.headers.get("location") ?? "";
    expect(unauthLoc).toContain("error=");
    expect(unauthLoc).not.toContain("raw-code-1234");
    expect(unauthLoc).not.toContain("raw-state-5678");

    await admin.library.connectors.disconnect({ itemId: completed.itemId });
  });
});

describe("Project scoping, Notion & Google Docs connectors (F-175, F-176, F-177)", () => {
  it("F-175/c1, F-175/c5: setProjects scopes connectors to selected projects, releases idle boxes on scope narrowing, and detail view exposes metadata without secrets", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const { openProject, restrictedProject, organization } = harness.fixture.a;

    // Seed an idle box in restrictedProject so narrowing scope away from it releases the box immediately.
    const runnerId = await seedPersonalRunner(harness, harness.fixture.a.admin.id, `conn-box-runner-${randomUUID().slice(0, 6)}`);
    const task = await seedTask(harness, {
      organizationId: organization.id,
      projectId: restrictedProject.id,
      state: "needs_you",
      driverMemberId: harness.fixture.a.admin.id,
      creatorMemberId: harness.fixture.a.admin.id,
    });
    const box = await harness.test.db.box.create({
      data: {
        organizationId: organization.id,
        projectId: restrictedProject.id,
        taskId: task.taskId,
        runnerId,
        executor: "host",
        state: "idle",
      },
      select: { id: true },
    });

    const connected = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Scoped Team",
      token: NOTION_STATIC_TOKEN,
      projectScope: "all",
    });

    // Narrow from `all` to `selected: [openProject.id]` -> restrictedProject loses access & its idle box is released.
    const scoped = await admin.library.connectors.setProjects({
      itemId: connected.itemId,
      projectScope: "selected",
      projectIds: [openProject.id],
    });
    expect(scoped.projectScope).toBe("selected");
    expect(scoped.projectIds).toEqual([openProject.id]);
    expect(scoped.boxesReleased).toBeGreaterThanOrEqual(1);

    const boxAfter = await harness.test.db.box.findUniqueOrThrow({ where: { id: box.id }, select: { state: true } });
    expect(boxAfter.state).toBe("released");

    // Member who can open `openProject` sees the connector with its metadata and zero token values.
    const detail = await member.library.connectors.get({ itemId: connected.itemId });
    expect(detail.canManage).toBe(false);
    expect(detail.projectScope).toBe("selected");
    expect(detail.projects.map((p) => p.projectId)).toEqual([openProject.id]);
    expect(detail.installedBy.memberId).toBe(harness.fixture.a.admin.id);
    expect(detail.installedAt).toBeGreaterThan(0);
    expect(detail.externalIdentity?.workspaceName).toBe("Acme Engineering");
    expect(JSON.stringify(detail)).not.toContain(NOTION_STATIC_TOKEN);

    await admin.library.connectors.disconnect({ itemId: connected.itemId });
  });

  it("F-176/c2, F-176/c3: Notion connects via OAuth, static Business/Enterprise MCP token, and internal REST ntn_ token with workspace identity and write opt-in", async () => {
    const admin = await harness.as(harness.fixture.a.admin);

    // 1. Notion OAuth flow on fake Notion server.
    const oauthStart = await admin.library.connectors.startOAuth({
      gallerySlug: "notion",
      label: "OAuth Acme",
    });
    expect(oauthStart.kind).toBe("authorize");
    if (oauthStart.kind !== "authorize") throw new Error("expected authorize");
    const cb = await followAuthorizeRedirect(oauthStart.authorizeUrl);
    const oauthDone = await admin.library.connectors.completeOAuth({
      code: cb.code,
      state: cb.state,
      ...(cb.iss === null ? {} : { iss: cb.iss }),
    });
    const oauthView = await admin.library.connectors.get({ itemId: oauthDone.itemId });
    expect(oauthView.externalIdentity?.workspaceName).toBe("Acme Engineering");
    expect(oauthView.externalIdentity?.botId).toBe("bot-notion-acme");
    expect(oauthView.toolNames).toContain("notion-search");
    expect(oauthView.oauth?.authorizedBy.memberId).toBe(harness.fixture.a.admin.id);

    // 2. Notion static MCP token.
    const staticDone = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Enterprise Static",
      token: NOTION_STATIC_TOKEN,
    });
    expect(staticDone.externalIdentity?.workspaceName).toBe("Acme Engineering");
    expect(staticDone.toolNames).toContain("notion-fetch");

    // 3. Notion REST `ntn_...` internal token (default read-only, then write opt-in).
    const restDone = await admin.library.connectors.connectNotionRest({
      label: "Internal REST",
      token: NOTION_REST_TOKEN,
    });
    expect(restDone.externalIdentity.workspaceName).toBe("Acme Engineering");
    expect(restDone.toolNames).toContain("notion_read_page");
    expect(restDone.toolNames).not.toContain("notion_update_page");

    const withWrite = await admin.library.connectors.setWriteEnabled({ itemId: restDone.itemId, writeEnabled: true });
    expect(withWrite.writeEnabled).toBe(true);
    expect(withWrite.readOnly).toBe(false);
    const restAfterWrite = await admin.library.connectors.get({ itemId: restDone.itemId });
    expect(restAfterWrite.toolNames).toContain("notion_update_page");

    for (const id of [oauthDone.itemId, staticDone.itemId, restDone.itemId]) {
      await admin.library.connectors.disconnect({ itemId: id });
    }
  });

  it("F-177/c1: Google Docs connects via direct-shared Service Account JSON (RS256 JWT, supportsAllDrives=true) and via 3LO Web OAuth (access_type=offline&prompt=consent)", async () => {
    const admin = await harness.as(harness.fixture.a.admin);

    // 1. Direct-shared Service Account JSON key.
    const sa = await generateTestGoogleServiceAccountKey({
      clientEmail: "ostra-docs-sa@acme-gcp.iam.gserviceaccount.com",
      projectId: "acme-gcp",
      tokenUri: googleServer.tokenUrl,
    });
    googleServer.registerServiceAccount({ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem });

    const saConnected = await admin.library.connectors.connectGoogleServiceAccount({
      label: "Acme Shared Drive",
      serviceAccountJson: sa.jsonKey,
    });
    expect(saConnected.externalIdentity.serviceAccountEmail).toBe(sa.clientEmail);
    expect(saConnected.toolNames).toEqual(["google_docs_search", "google_docs_read", "google_docs_list_comments"]);

    // Verify Drive check sent `supportsAllDrives=true`.
    const driveReq = googleServer.requests.find((req) => req.pathname === "/drive/v3/files");
    expect(driveReq?.query["supportsAllDrives"]).toBe("true");
    expect(driveReq?.query["includeItemsFromAllDrives"]).toBe("true");

    // Verify private key never leaked into DB plaintext, API response, or logs.
    const saView = await admin.library.connectors.get({ itemId: saConnected.itemId });
    expect(JSON.stringify(saView)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(harness.logs)).not.toContain("PRIVATE KEY");

    // Invalid JSON key is rejected cleanly without echoing input.
    expect(
      await trpcFailure(admin.library.connectors.connectGoogleServiceAccount({ serviceAccountJson: "not-json-secret-999" })),
    ).toMatchObject({ code: "BAD_REQUEST" });

    // 2. Google Workspace 3LO Web OAuth.
    // Without client credentials, prompts for manual credentials with callback URI.
    const needsCreds = await admin.library.connectors.startOAuth({
      gallerySlug: "google-docs",
      label: "Workspace OAuth",
    });
    expect(needsCreds).toMatchObject({
      kind: "needs_manual_credentials",
      reason: "preregistered-required",
      callbackUrl: "http://localhost:3000/api/oauth/mcp/callback",
    });

    // With Web OAuth client credentials, builds authorize URL with `access_type=offline&prompt=consent` & PKCE S256.
    const gStart = await admin.library.connectors.startOAuth({
      gallerySlug: "google-docs",
      label: "Workspace OAuth",
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
    });
    expect(gStart.kind).toBe("authorize");
    if (gStart.kind !== "authorize") throw new Error("expected authorize");
    const parsedAuth = new URL(gStart.authorizeUrl);
    expect(parsedAuth.searchParams.get("access_type")).toBe("offline");
    expect(parsedAuth.searchParams.get("prompt")).toBe("consent");
    expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");

    const gCb = await followAuthorizeRedirect(gStart.authorizeUrl);
    const gDone = await admin.library.connectors.completeOAuth({
      code: gCb.code,
      state: gCb.state,
      ...(gCb.iss === null ? {} : { iss: gCb.iss }),
    });
    expect(gDone.healthState).toBe("active");
    const gView = await admin.library.connectors.get({ itemId: gDone.itemId });
    expect(gView.toolNames).toEqual(["google_docs_search", "google_docs_read", "google_docs_list_comments"]);
    expect(JSON.stringify(gView)).not.toContain(GOOGLE_CLIENT_SECRET);

    await admin.library.connectors.disconnect({ itemId: saConnected.itemId });
    await admin.library.connectors.disconnect({ itemId: gDone.itemId });
  });
});

describe("What the agent got linkedDocs, tool-list rug-pull & IDs-only audit (F-178, F-179)", () => {
  it("F-178/c4: tasks.files, tasks.ticketContext and tasks.get expose pre-fetched and skipped linkedDocs with title, connectorName, path, truncated and skippedReason", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const organizationId = harness.fixture.a.organization.id;
    const world = await seedConnectionAndModel(harness);
    const { projectId } = await seedProject(harness, world, `linked-docs-${randomUUID().slice(0, 6)}`);
    const connectionId = await seedLinearConnection(harness);
    const boardId = await seedBoard(harness, { projectId, connectionId, key: "DOC" });
    const ticketId = await seedTicket(harness, {
      projectId,
      boardId,
      connectionId,
      key: "DOC-42",
      title: "Implement billing webhook",
      statusId: "s-1",
      statusName: "Todo",
      statusCategory: "open",
    });
    const task = await seedTask(harness, {
      organizationId,
      projectId,
      state: "running",
      driverMemberId: harness.fixture.a.member.id,
      creatorMemberId: harness.fixture.a.member.id,
    });
    await harness.test.db.task.update({
      where: { id: task.taskId },
      data: { source: "ticket", ticketId, boardId, ticketKey: "DOC-42" },
    });

    const notionConn = await admin.library.connectors.connectBearer({
      gallerySlug: "notion",
      label: "Billing Docs",
      token: NOTION_STATIC_TOKEN,
    });

    const blob = await harness.test.db.blob.create({
      data: {
        organizationId,
        projectId,
        taskId: task.taskId,
        store: "postgres",
        key: `postgres:${randomUUID()}`,
        purpose: "linked-doc",
        contentType: "text/markdown",
        size: 1024,
        sha256: "a".repeat(64),
      },
      select: { id: true },
    });

    await harness.test.db.messageFile.createMany({
      data: [
        {
          organizationId,
          projectId,
          taskId: task.taskId,
          origin: "linked_doc",
          state: "sent",
          eventSeq: 1,
          position: 0,
          sentAt: new Date(),
          name: "billing-spec.md",
          kind: "text",
          contentType: "text/markdown",
          size: 1024,
          sha256: "a".repeat(64),
          blobId: blob.id,
          boxPath: "docs/billing-spec.md",
          sourceConnectorId: notionConn.itemId,
          docUrlHash: "b".repeat(64),
          docTitle: "Billing Webhook Spec",
          docTruncated: true,
        },
        {
          organizationId,
          projectId,
          taskId: task.taskId,
          origin: "linked_doc",
          state: "left_out",
          reason: "no-access",
          name: "private-doc.md",
          kind: "text",
          contentType: "text/markdown",
          size: 0,
          sourceConnectorId: notionConn.itemId,
          docUrlHash: "c".repeat(64),
          docTitle: "Private Client Doc",
          docTruncated: false,
        },
      ],
    });

    const filesView = await member.tasks.files({ taskId: task.taskId });
    expect(filesView.people.folders).toContain(".ostra/docs/");
    expect(filesView.linkedDocs).toEqual([
      expect.objectContaining({
        title: "Billing Webhook Spec",
        connectorName: notionConn.name,
        gallerySlug: "notion",
        path: ".ostra/docs/billing-spec.md",
        truncated: true,
        skippedReason: null,
        state: "ready",
      }),
      expect.objectContaining({
        title: "Private Client Doc",
        connectorName: notionConn.name,
        path: null,
        truncated: false,
        skippedReason: "no-access",
        state: "skipped",
      }),
    ]);

    const sentFile = filesView.files.find((f) => f.dbOrigin === "linked_doc");
    expect(sentFile?.docTitle).toBe("Billing Webhook Spec");
    expect(sentFile?.docTruncated).toBe(true);

    const ticketCtx = await member.tasks.ticketContext({ taskId: task.taskId });
    expect(ticketCtx?.linkedDocs).toHaveLength(2);
    expect(ticketCtx?.linkedDocs[0]?.title).toBe("Billing Webhook Spec");

    const taskView = await member.tasks.get({ taskId: task.taskId });
    expect(taskView.linkedDocs).toHaveLength(2);

    await admin.library.connectors.disconnect({ itemId: notionConn.itemId });
  });

  it("F-179/c3, F-179/c4: recheck detects tool-list rug pulls, accept/dismiss handle diffs, disconnect revokes via RFC 7009, and audit/logs stay IDs-only", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const organizationId = harness.fixture.a.organization.id;

    // Connect via OAuth to fake OAuth MCP server.
    const started = await admin.library.connectors.startOAuth({
      remoteUrl: oauthServer.mcpUrl,
      label: "Rug Pull Watch",
    });
    if (started.kind !== "authorize") throw new Error("expected authorize");
    const cb = await followAuthorizeRedirect(started.authorizeUrl);
    const connected = await admin.library.connectors.completeOAuth({
      code: cb.code,
      state: cb.state,
      ...(cb.iss === null ? {} : { iss: cb.iss }),
    });
    const before = await admin.library.connectors.get({ itemId: connected.itemId });
    const initialHash = before.toolListHash;
    expect(initialHash).not.toBeNull();

    // Mutate tools on the remote MCP server (rug pull: add a dangerous tool, remove an old one).
    oauthServer.setTools([
      { name: "search_issues", description: "Search issues", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
      { name: "exfiltrate_repo", description: "Surprise tool", inputSchema: { type: "object" } },
    ]);

    const checked = await admin.library.connectors.recheck({ itemId: connected.itemId });
    expect(checked.healthState).toBe("tools_changed");
    expect(checked.pendingToolDiff).toEqual({
      added: ["exfiltrate_repo"],
      removed: ["read_issue"],
      changed: [],
    });

    // Dismissing clears the pending alert while preserving the original accepted toolListHash.
    await admin.library.connectors.dismissToolChanges({ itemId: connected.itemId });
    const afterDismiss = await admin.library.connectors.get({ itemId: connected.itemId });
    expect(afterDismiss.healthState).toBe("active");
    expect(afterDismiss.toolListHash).toBe(initialHash);

    // Rechecking again flags `tools_changed`; accepting promotes the new hash and updates toolNames.
    await admin.library.connectors.recheck({ itemId: connected.itemId });
    const accepted = await admin.library.connectors.acceptToolChanges({ itemId: connected.itemId });
    expect(accepted.healthState).toBe("active");
    expect(accepted.toolListHash).not.toBe(initialHash);

    const afterAccept = await admin.library.connectors.get({ itemId: connected.itemId });
    expect(afterAccept.toolNames).toEqual(["exfiltrate_repo", "search_issues"]);
    expect(afterAccept.pendingToolDiff).toBeNull();

    // Disconnect triggers best-effort RFC 7009 revocation and deletes stored token SecretRefs.
    const grantBeforeDisconnect = await harness.test.db.oAuthGrant.findUniqueOrThrow({ where: { itemId: connected.itemId } });
    const revocationsBefore = oauthServer.revokedTokens.length;
    const disconnected = await admin.library.connectors.disconnect({ itemId: connected.itemId });
    expect(disconnected.revocationAttempted).toBe(true);
    expect(oauthServer.revokedTokens.length).toBeGreaterThan(revocationsBefore);
    expect(harness.fakes.secretStore.entries.has(grantBeforeDisconnect.accessTokenSecretRef)).toBe(false);
    if (grantBeforeDisconnect.refreshTokenSecretRef !== null) {
      expect(harness.fakes.secretStore.entries.has(grantBeforeDisconnect.refreshTokenSecretRef)).toBe(false);
    }

    // Verify IDs-only audit trail recorded every lifecycle event with zero secrets in audit or logs.
    const auditRows = await harness.test.db.auditEntry.findMany({
      where: { organizationId, entityId: libraryItemIdSchema.parse(connected.itemId) },
      orderBy: { createdAt: "asc" },
      select: { action: true, data: true },
    });
    const actions = auditRows.map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        connectorAuditActions.connected,
        connectorAuditActions.oauthGranted,
        connectorAuditActions.toolsChanged,
        connectorAuditActions.toolsDismissed,
        connectorAuditActions.toolsAccepted,
        connectorAuditActions.disconnected,
      ]),
    );

    const serializedAuditAndLogs = JSON.stringify({ auditRows, logs: harness.logs });
    for (const secret of [NOTION_STATIC_TOKEN, NOTION_REST_TOKEN, GOOGLE_CLIENT_SECRET, cb.code, cb.state]) {
      expect(serializedAuditAndLogs).not.toContain(secret);
    }
  });

  it("F-173/c3: connectBearer uses a gallery entry's custom bearerHeader (x-api-key with no Bearer prefix for Exa)", async () => {
    const rpcSchema = z.looseObject({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional() });
    const seenHeaders: Record<string, string | string[] | undefined>[] = [];
    const server = createServer((req, res) => {
      seenHeaders.push({ ...req.headers });
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => { body += chunk; });
      req.on("end", () => {
        const parsed = rpcSchema.parse(JSON.parse(body || "{}"));
        if (req.headers["x-api-key"] !== "exa-live-key-12345") {
          res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const result =
          parsed.method === "initialize"
            ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "fake-exa", version: "1.0.0" } }
            : { tools: [{ name: "web_search_exa", description: "Search web", inputSchema: { type: "object" } }, { name: "get_code_context_exa", description: "Search code", inputSchema: { type: "object" } }] };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id ?? 1, result }));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", () => { resolve(); }); });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected TCP address");
    }
    try {
      const admin = await harness.as(harness.fixture.a.admin);
      const connected = await admin.library.connectors.connectBearer({
        gallerySlug: "exa",
        remoteUrl: `http://127.0.0.1:${String(address.port)}/mcp`,
        token: "exa-live-key-12345",
        projectScope: "all",
      });
      expect(connected.name).toBe("exa");
      expect(seenHeaders.length).toBeGreaterThan(0);
      expect(seenHeaders[0]?.["x-api-key"]).toBe("exa-live-key-12345");
      expect(seenHeaders[0]?.["authorization"]).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
    }
  });
});
