import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

import { createLogger, secretRefSchema } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import {
  generateTestGoogleServiceAccountKey,
  startFakeGoogleDocsServer,
  startFakeNotionServer,
  startFakeOAuthMcpServer,
} from "@ostra/adapter-sdk/testing";
import type { FakeGoogleDocsServer, FakeNotionServer, FakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  connectorAuditActions,
  listMcpTools,
  MCP_CIMD_PATH,
  postgresAuditLog,
  postgresChangeNotices,
  systemClock,
} from "@ostra/domain";
import type { Clock } from "@ostra/domain";
import {
  PROTOCOL_MINOR,
  runnerHeaders,
  runnerPaths,
  taskIdSchema,
  taskMcpRefreshResponseSchema,
} from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { handleTaskEndpoint } from "../dispatch/endpoints.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { accessToken, registerPersonal, startGateway } from "../testing/harness.ts";
import type { GatewayHarness, RegisteredRunner } from "../testing/harness.ts";
import { seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";
import { createConnectorOAuthBroker, handleCimdEndpoint, PROACTIVE_REFRESH_THRESHOLD_MS, WELL_KNOWN_CIMD_PATH } from "./oauth-broker.ts";
import type { ConnectorOAuthBroker, OAuthBrokerDeps } from "./oauth-broker.ts";

// Ticket 06 (F-174, F-175/c3, F-176/c1, F-176/c3, F-177/c1, F-177/c5, F-179/c1, F-179/c4):
// Core OAuth 2.1 broker, CIMD endpoint, RFC 9728 probe on HTTP 200 tools/list, Q402 registration
// waterfall, PKCE S256 + RFC 8707 resource + strict RFC 9207 iss, serialized Postgres FOR UPDATE
// refresh lock for Notion's 1-step rotating tokens, runner /mcp/:name/refresh endpoint with ADR
// 0065 project isolation and 403 insufficient_scope step-up, RFC 7009 revocation, client_credentials,
// Google Docs 3LO + direct-shared Service Account RS256 JWT (zero DWD), and zero-secret log/audit proof.

const SERVER_VERSION = "9.9.9-test";

/** Loopback-only `fetch` for in-process fake HTTP servers in tests. */
const loopbackFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

/** Follows the fake AS's `/authorize` redirect (`302 Location`) without auto-fetching the callback URL. */
const followAuthorizeRedirect = async (authorizeUrl: string): Promise<URLSearchParams> => {
  const res = await globalThis.fetch(authorizeUrl, { redirect: "manual" });
  expect(res.status).toBe(302);
  const location = res.headers.get("location");
  expect(location).not.toBeNull();
  return new URL(location ?? "").searchParams;
};

let testDb: TestDatabase;
let fixture: IsolationFixture;
let world: World;
let secretStore: FakeSecretStore;
let codeHost: FakeCodeHost;
let modelProvider: FakeModelProvider;
let harness: GatewayHarness;
let runner: RegisteredRunner;
let oauthServer: FakeOAuthMcpServer;
let notionServer: FakeNotionServer;
let googleServer: FakeGoogleDocsServer;

let nowMs = Date.now();
const clock: Clock = { now: () => nowMs };
const capturedLogs: LogRecord[] = [];
const knownSecrets = new Set<string>();

const logger = createLogger((record) => {
  capturedLogs.push(record);
});

const makeBroker = (overrides: Partial<OAuthBrokerDeps> = {}): ConnectorOAuthBroker =>
  createConnectorOAuthBroker({
    db: testDb.db,
    secretStore,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
    clock,
    logger,
    fetch: loopbackFetch,
    publicUrl: "http://localhost:3000",
    serverVersion: SERVER_VERSION,
    notionApiUrl: notionServer.origin,
    googleApiUrl: googleServer.origin,
    ...overrides,
  });

/** Seeds a leased task on the given project so we can hit `/runner/v1/tasks/:taskId/mcp/:name/refresh`. */
const seedLeasedTask = async (projectId: string): Promise<{ readonly taskId: ReturnType<typeof taskIdSchema.parse>; readonly leaseEpoch: number }> => {
  const task = await testDb.db.task.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      kind: "code",
      source: "prompt",
      prompt: "Run connector refresh check",
      title: "Connector refresh test task",
      branchName: `ostra/test-${randomBytes(4).toString("hex")}`,
      state: "running",
      leaseEpoch: 1,
      creatorMemberId: fixture.a.admin.id,
      agentProfileId: world.profileId,
    },
    select: { id: true },
  });
  const box = await testDb.db.box.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      taskId: task.id,
      runnerId: runner.runnerId,
      executor: "host",
      state: "ready",
    },
    select: { id: true },
  });
  await testDb.db.session.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      taskId: task.id,
      boxId: box.id,
      agentProfileId: world.profileId,
      origin: "new",
      state: "running",
    },
  });
  await testDb.db.lease.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      taskId: task.id,
      runnerId: runner.runnerId,
      boxId: box.id,
      epoch: 1,
      state: "active",
    },
  });
  return { taskId: taskIdSchema.parse(task.id), leaseEpoch: 1 };
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  secretStore = new FakeSecretStore();
  codeHost = new FakeCodeHost();
  modelProvider = new FakeModelProvider();
  world = await seedWorld(testDb.db, { codeHost, secretStore }, fixture.a.organization.id, fixture.a.openProject.id);

  oauthServer = await startFakeOAuthMcpServer({
    preregisteredClients: [
      {
        clientId: "prereg-client-1",
        clientSecret: "prereg-secret-xyz-999",
        allowClientCredentials: true,
      },
    ],
    rotatingRefreshTokens: true,
    revocationSupported: true,
    clientCredentialsEnabled: true,
    accessTokenTtlSeconds: 600,
  });
  knownSecrets.add("prereg-secret-xyz-999");

  notionServer = await startFakeNotionServer({
    workspaceId: "ws-acme-001",
    workspaceName: "Acme Docs Workspace",
    botId: "bot-acme-001",
    botName: "Ostra Acme Bot",
  });

  googleServer = await startFakeGoogleDocsServer({
    oauthClients: [
      {
        clientId: "google-web-client-1",
        clientSecret: "google-web-secret-abc-888",
      },
    ],
    enableHostedMcp: true,
    documents: [
      {
        documentId: "doc-shared-1",
        title: "Shared Architecture Doc",
        sharedDrive: true,
        driveId: "drive-acme-1",
        tabs: [{ tabId: "t.0", title: "Overview", paragraphs: [{ text: "Architecture overview" }] }],
      },
    ],
  });
  knownSecrets.add("google-web-secret-abc-888");

  const broker = makeBroker();
  const signingKey = randomBytes(32);
  harness = await startGateway(testDb.db, testDb.url, {}, (gw) => [
    handleTaskEndpoint({
      db: testDb.db,
      tokens: gw.context.tokens,
      taskTokens: gw.context.taskTokens,
      adapters: { codeHost, secretStore, modelProvider },
      audit: postgresAuditLog,
      clock: systemClock,
      signingKey,
      logger,
      oauthBroker: broker,
    }),
  ]);
  runner = await registerPersonal(harness, testDb.db, fixture.a.admin);
});

afterAll(async () => {
  await harness.stop();
  await oauthServer.close();
  await notionServer.close();
  await googleServer.close();
  await testDb.dispose();
});

describe("Ticket 06: Core OAuth 2.1 broker, distributed refresh lock and revocation", () => {
  it("F-174/c1: listMcpTools detects RFC 9728 PRM even when unauthenticated tools/list returns HTTP 200", async () => {
    const http200Server = await startFakeOAuthMcpServer({ unauthenticatedToolsList200: true });
    try {
      const unauth = await listMcpTools({ fetch: loopbackFetch, serverVersion: SERVER_VERSION }, http200Server.mcpUrl, {});
      expect(unauth).toEqual({ kind: "oauth" });

      // Authenticated call still lists full tool descriptors cleanly.
      const grant = http200Server.issueTestGrant();
      knownSecrets.add(grant.accessToken);
      knownSecrets.add(grant.refreshToken);
      const authed = await listMcpTools(
        { fetch: loopbackFetch, serverVersion: SERVER_VERSION },
        http200Server.mcpUrl,
        { Authorization: `Bearer ${grant.accessToken}` },
      );
      expect(authed.kind).toBe("tools");
      if (authed.kind === "tools") {
        expect(authed.names.length).toBeGreaterThan(0);
        expect(authed.tools.length).toBe(authed.names.length);
      }
    } finally {
      await http200Server.close();
    }
  });

  it("F-174/c3: registration waterfall selects pre-registered, public HTTPS CIMD, persisted DCR per issuer, and manual fallback", async () => {
    // 1. CIMD endpoint serves 200 JSON on public HTTPS and 404 on localhost.
    const cimdPublicHandler = handleCimdEndpoint({ publicUrl: "https://ostra.acme.example" });
    const cimdLocalHandler = handleCimdEndpoint({ publicUrl: "http://localhost:3000" });
    const srv = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      void (async () => {
        if (url.searchParams.get("mode") === "local") {
          await cimdLocalHandler(req, res, url);
        } else {
          await cimdPublicHandler(req, res, url);
        }
      })();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("expected tcp address");
    }
    const port = addr.port;
    try {
      const publicRes = await globalThis.fetch(`http://127.0.0.1:${String(port)}${MCP_CIMD_PATH}`);
      expect(publicRes.status).toBe(200);
      const doc = z.looseObject({ client_id: z.string(), token_endpoint_auth_method: z.string() }).parse(await publicRes.json());
      expect(doc.client_id).toBe(`https://ostra.acme.example${MCP_CIMD_PATH}`);
      expect(doc.token_endpoint_auth_method).toBe("none");

      const wellKnownRes = await globalThis.fetch(`http://127.0.0.1:${String(port)}${WELL_KNOWN_CIMD_PATH}`);
      expect(wellKnownRes.status).toBe(200);

      const localRes = await globalThis.fetch(`http://127.0.0.1:${String(port)}${MCP_CIMD_PATH}?mode=local`);
      expect(localRes.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => {
        srv.close(() => {
          resolve();
        });
      });
    }

    // 2. Priority #1: pre-registered client wins over CIMD/DCR.
    const publicBroker = makeBroker({ publicUrl: "https://ostra.acme.example" });
    const preregStart = await publicBroker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "waterfall-prereg",
      remoteUrl: oauthServer.mcpUrl,
      preregistered: { clientId: "prereg-client-1", clientSecret: "prereg-secret-xyz-999" },
    });
    expect(preregStart.ok).toBe(true);
    if (preregStart.ok) {
      expect(preregStart.registrationMode).toBe("preregistered");
      expect(preregStart.clientId).toBe("prereg-client-1");
    }

    // 3. Priority #2: public HTTPS CIMD wins over DCR when server advertises CIMD.
    const cimdStart = await publicBroker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "waterfall-cimd",
      remoteUrl: oauthServer.mcpUrl,
    });
    expect(cimdStart.ok).toBe(true);
    if (cimdStart.ok) {
      expect(cimdStart.registrationMode).toBe("cimd");
      expect(cimdStart.clientId).toBe(`https://ostra.acme.example${MCP_CIMD_PATH}`);
    }

    // 4. Priority #3: DCR on localhost, persisted per (organizationId, issuer) so second start reuses client_id.
    const localBroker = makeBroker({ publicUrl: "http://localhost:3000" });
    const dcrCountBefore = oauthServer.dcrRegistrations.length;
    const dcr1 = await localBroker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "waterfall-dcr-1",
      remoteUrl: oauthServer.mcpUrl,
    });
    expect(dcr1.ok).toBe(true);
    expect(oauthServer.dcrRegistrations.length).toBe(dcrCountBefore + 1);

    const dcr2 = await localBroker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "waterfall-dcr-2",
      remoteUrl: oauthServer.mcpUrl,
    });
    expect(dcr2.ok).toBe(true);
    // Reused persisted DCR registration without registering a second client.
    expect(oauthServer.dcrRegistrations.length).toBe(dcrCountBefore + 1);
    if (dcr1.ok && dcr2.ok) {
      expect(dcr2.clientId).toBe(dcr1.clientId);
    }

    // 5. Priority #4: DCR refused -> manual-required with callbackUrl and issuer.
    const noDcrServer = await startFakeOAuthMcpServer({ dcrMode: "refuse-403", cimdSupported: false });
    try {
      const manual = await localBroker.startOAuth({
        organizationId: fixture.a.organization.id,
        memberId: fixture.a.admin.id,
        name: "waterfall-manual",
        remoteUrl: noDcrServer.mcpUrl,
      });
      expect(manual.ok).toBe(false);
      if (!manual.ok) {
        expect(manual.kind).toBe("manual-required");
        if (manual.kind === "manual-required") {
          expect(manual.needsManualCredentials).toBe(true);
          expect(manual.callbackUrl).toBe("http://localhost:3000/api/oauth/mcp/callback");
          expect(manual.issuer).toBe(noDcrServer.issuer);
        }
      }
    } finally {
      await noDcrServer.close();
    }
  });

  it("F-174/c4: Auth Code + PKCE S256 + RFC 8707 resource + strict RFC 9207 iss + SecretRef-only storage", async () => {
    const broker = makeBroker();
    const started = await broker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "oauth-pkce-mcp",
      remoteUrl: oauthServer.mcpUrl,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const authUrl = new URL(started.authorizeUrl);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("resource")).toBe(oauthServer.resource);

    const callbackParams = await followAuthorizeRedirect(started.authorizeUrl);
    const code = callbackParams.get("code") ?? "";
    knownSecrets.add(code);
    knownSecrets.add(started.state);

    // Reject wrong member / cross-org callback.
    const wrongMember = await broker.completeOAuth({
      organizationId: fixture.b.organization.id,
      memberId: fixture.b.admin.id,
      params: callbackParams,
    });
    expect(wrongMember.ok).toBe(false);
    if (!wrongMember.ok) expect(wrongMember.kind).toBe("forbidden");

    // Reject RFC 9207 `iss` mismatch (even trailing slash difference).
    const badIssParams = new URLSearchParams(callbackParams);
    badIssParams.set("iss", `${oauthServer.issuer}/`);
    const badIss = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: badIssParams,
    });
    expect(badIss.ok).toBe(false);
    if (!badIss.ok) expect(badIss.kind).toBe("issuer-mismatch");

    // Valid callback succeeds and computes initial toolListHash.
    const completed = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: callbackParams,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;
    expect(completed.toolNames.length).toBeGreaterThan(0);
    expect(completed.toolListHash).toMatch(/^[0-9a-f]{64}$/);

    // Replay of the same single-use attempt is refused.
    const replay = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: callbackParams,
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.kind).toBe("attempt-consumed");

    // Tokens stored strictly as SecretRefs (never plaintext in DB).
    const grantRow = await testDb.db.oAuthGrant.findUniqueOrThrow({ where: { id: completed.grantId } });
    expect(secretRefSchema.safeParse(grantRow.accessTokenSecretRef).success).toBe(true);
    expect(secretRefSchema.safeParse(grantRow.refreshTokenSecretRef).success).toBe(true);
    const storedAccess = await secretStore.get(fixture.a.organization.id, secretRefSchema.parse(grantRow.accessTokenSecretRef));
    const storedRefresh = await secretStore.get(fixture.a.organization.id, secretRefSchema.parse(grantRow.refreshTokenSecretRef));
    expect(storedAccess.ok).toBe(true);
    expect(storedRefresh.ok).toBe(true);
    if (storedAccess.ok) {
      knownSecrets.add(storedAccess.value);
      expect(grantRow.accessTokenSecretRef).not.toContain(storedAccess.value);
    }
    if (storedRefresh.ok) {
      knownSecrets.add(storedRefresh.value);
      expect(grantRow.refreshTokenSecretRef).not.toContain(storedRefresh.value);
    }
  });

  it("F-176/c1 & F-176/c3 & F-174/c5: Notion OAuth connects with workspace identity and serializes concurrent 1-step rotating refreshes", async () => {
    const broker = makeBroker();
    const started = await broker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "notion-acme-rotating",
      gallerySlug: "notion",
      projectScope: "selected",
      projectIds: [fixture.a.openProject.id],
      everyProfile: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const callbackParams = await followAuthorizeRedirect(started.authorizeUrl);
    const completed = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: callbackParams,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    // F-176/c3: tools listed and workspace/bot identity persisted in externalIdentity.
    expect(completed.toolNames).toContain("notion-fetch");
    expect(completed.externalIdentity?.workspaceId).toBe("ws-acme-001");
    expect(completed.externalIdentity?.workspaceName).toBe("Acme Docs Workspace");
    expect(completed.externalIdentity?.botId).toBe("bot-acme-001");

    // Advance clock into proactive refresh window and launch TWO simultaneous refreshes from
    // TWO independent broker instances (simulating two core replicas sharing Postgres) against
    // Notion's 1-step rotating token server.
    nowMs += 3500 * 1000;
    const replica1 = makeBroker();
    const replica2 = makeBroker();
    const refreshesBefore = notionServer.getRefreshCount();
    const [first, second] = await Promise.all([
      replica1.getValidAccessToken(fixture.a.organization.id, completed.itemId),
      replica2.getValidAccessToken(fixture.a.organization.id, completed.itemId),
    ]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      knownSecrets.add(first.accessToken);
      knownSecrets.add(second.accessToken);
      // Both replicas receive the exact same freshly rotated access token.
      expect(first.accessToken).toBe(second.accessToken);
    }
    // Exactly ONE token refresh hit the fake Notion server, and ZERO retired refresh tokens were replayed.
    expect(notionServer.getRefreshCount() - refreshesBefore).toBe(1);
    expect(notionServer.getRetiredReplayCount()).toBe(0);

    // Also test two simultaneous forced 401 refreshes on one broker instance (single-flight coalesced).
    const forcedBefore = notionServer.getRefreshCount();
    const [f1, f2] = await Promise.all([
      broker.getValidAccessToken(fixture.a.organization.id, completed.itemId, { forceRefresh: true }),
      broker.getValidAccessToken(fixture.a.organization.id, completed.itemId, { forceRefresh: true }),
    ]);
    expect(f1.ok).toBe(true);
    expect(f2.ok).toBe(true);
    if (f1.ok && f2.ok) {
      knownSecrets.add(f1.accessToken);
      expect(f1.accessToken).toBe(f2.accessToken);
    }
    expect(notionServer.getRefreshCount() - forcedBefore).toBe(1);
    expect(notionServer.getRetiredReplayCount()).toBe(0);

    // Grant remains healthy and usable for another subsequent refresh.
    const third = await broker.getValidAccessToken(fixture.a.organization.id, completed.itemId, { forceRefresh: true });
    expect(third.ok).toBe(true);
    if (third.ok) knownSecrets.add(third.accessToken);
    expect(notionServer.getRetiredReplayCount()).toBe(0);
  });

  it("F-174/c6 & F-175/c3 & F-174/c5: runner /mcp/:name/refresh refreshes allowed connectors, records 403 insufficient_scope union, and refuses cross-project access", async () => {
    const broker = makeBroker();
    // Connect a connector scoped ONLY to openProject (Client A).
    const started = await broker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "client-a-oauth-mcp",
      remoteUrl: oauthServer.mcpUrl,
      projectScope: "selected",
      projectIds: [fixture.a.openProject.id],
      everyProfile: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const callbackParams = await followAuthorizeRedirect(started.authorizeUrl);
    const completed = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: callbackParams,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    const runnerBearer = (await accessToken(harness, runner)).accessToken;
    const taskAllowed = await seedLeasedTask(fixture.a.openProject.id);
    const taskDisallowed = await seedLeasedTask(fixture.a.restrictedProject.id);

    // F-174/c6: allowed project task refreshes cleanly via core endpoint (no refresh token returned).
    const okRes = await globalThis.fetch(`${harness.url}${runnerPaths.taskMcpRefresh(taskAllowed.taskId, "client-a-oauth-mcp")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runnerBearer}`,
        "content-type": "application/json",
        [runnerHeaders.minor]: String(PROTOCOL_MINOR),
      },
      body: JSON.stringify({ leaseEpoch: taskAllowed.leaseEpoch }),
    });
    expect(okRes.status).toBe(200);
    const okBody = taskMcpRefreshResponseSchema.parse(await okRes.json());
    expect(okBody.headers["Authorization"]).toMatch(/^Bearer /);
    expect(JSON.stringify(okBody)).not.toContain("refresh_token");
    knownSecrets.add((okBody.headers["Authorization"] ?? "").replace(/^Bearer /, ""));

    // Stale lease epoch returns 409 stale-lease.
    const staleRes = await globalThis.fetch(`${harness.url}${runnerPaths.taskMcpRefresh(taskAllowed.taskId, "client-a-oauth-mcp")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runnerBearer}`,
        "content-type": "application/json",
        [runnerHeaders.minor]: String(PROTOCOL_MINOR),
      },
      body: JSON.stringify({ leaseEpoch: 99 }),
    });
    expect(staleRes.status).toBe(409);

    // F-175/c3: Client B task requesting Client A's connector is refused 403 `connector-not-allowed` + audited.
    const deniedRes = await globalThis.fetch(`${harness.url}${runnerPaths.taskMcpRefresh(taskDisallowed.taskId, "client-a-oauth-mcp")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runnerBearer}`,
        "content-type": "application/json",
        [runnerHeaders.minor]: String(PROTOCOL_MINOR),
      },
      body: JSON.stringify({ leaseEpoch: taskDisallowed.leaseEpoch }),
    });
    expect(deniedRes.status).toBe(403);
    const deniedBody = z.object({ error: z.object({ code: z.string() }) }).parse(await deniedRes.json());
    expect(deniedBody.error.code).toBe("connector-not-allowed");

    const refusedAudit = await testDb.db.auditEntry.findFirst({
      where: {
        organizationId: fixture.a.organization.id,
        action: connectorAuditActions.credentialsRefused,
        entityId: completed.itemId,
      },
    });
    expect(refusedAudit).not.toBeNull();

    // F-174/c5: reporting 403 insufficient_scope records union on OAuthGrant.scopesNeeded and returns 503 needs-reauth.
    const scopeRes = await globalThis.fetch(`${harness.url}${runnerPaths.taskMcpRefresh(taskAllowed.taskId, "client-a-oauth-mcp")}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runnerBearer}`,
        "content-type": "application/json",
        [runnerHeaders.minor]: String(PROTOCOL_MINOR),
      },
      body: JSON.stringify({ leaseEpoch: taskAllowed.leaseEpoch, requiredScopes: ["mcp:admin", "mcp:write"] }),
    });
    expect(scopeRes.status).toBe(503);
    const scopeBody = z.object({ error: z.object({ code: z.string() }) }).parse(await scopeRes.json());
    expect(scopeBody.error.code).toBe("needs-reauth");

    const updatedGrant = await testDb.db.oAuthGrant.findUniqueOrThrow({ where: { id: completed.grantId } });
    expect(updatedGrant.scopesNeeded).toContain("mcp:admin");
    expect(updatedGrant.scopesNeeded).toContain("mcp:write");
    expect(updatedGrant.scopesNeeded).toContain("mcp:read");
  });

  it("F-174/c7: disconnectConnector revokes tokens via RFC 7009, deletes SecretRefs and audits disconnect", async () => {
    const broker = makeBroker();
    const started = await broker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "revoke-me-mcp",
      remoteUrl: oauthServer.mcpUrl,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const callbackParams = await followAuthorizeRedirect(started.authorizeUrl);
    const completed = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: callbackParams,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    const grantBefore = await testDb.db.oAuthGrant.findUniqueOrThrow({ where: { id: completed.grantId } });
    const revocationsBefore = oauthServer.revokedTokens.length;

    const disconnected = await broker.disconnect({
      organizationId: fixture.a.organization.id,
      itemId: completed.itemId,
      byMemberId: fixture.a.admin.id,
    });
    expect(disconnected.ok).toBe(true);
    if (disconnected.ok) {
      expect(disconnected.revoked).toBe(true);
      expect(disconnected.secretsDeleted).toBeGreaterThanOrEqual(2);
    }

    // Both refresh_token and access_token were posted to RFC 7009 revocation_endpoint.
    const newRevocations = oauthServer.revokedTokens.slice(revocationsBefore);
    expect(newRevocations.map((r) => r.tokenTypeHint)).toEqual(["refresh_token", "access_token"]);

    // SecretRefs were purged from SecretStoreAdapter.
    const accessAfter = await secretStore.get(fixture.a.organization.id, secretRefSchema.parse(grantBefore.accessTokenSecretRef));
    expect(accessAfter.ok).toBe(false);
    const refreshAfter = await secretStore.get(fixture.a.organization.id, secretRefSchema.parse(grantBefore.refreshTokenSecretRef));
    expect(refreshAfter.ok).toBe(false);

    // Item marked disconnected and audited.
    const itemAfter = await testDb.db.libraryItem.findUniqueOrThrow({ where: { id: completed.itemId } });
    expect(itemAfter.healthState).toBe("disconnected");
    expect(itemAfter.removedAt).not.toBeNull();
    const auditRow = await testDb.db.auditEntry.findFirst({
      where: { organizationId: fixture.a.organization.id, action: connectorAuditActions.disconnected, entityId: completed.itemId },
    });
    expect(auditRow).not.toBeNull();
  });

  it("F-174/c8: client_credentials connects non-interactively and re-mints when expired", async () => {
    const broker = makeBroker();
    const connected = await broker.connectClientCredentials({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "svc-client-creds",
      remoteUrl: oauthServer.mcpUrl,
      tokenEndpoint: `${oauthServer.origin}/token`,
      issuer: oauthServer.issuer,
      clientId: "prereg-client-1",
      clientSecret: "prereg-secret-xyz-999",
      scopes: ["mcp:read"],
    });
    expect(connected.ok).toBe(true);
    if (!connected.ok) return;
    expect(connected.toolNames.length).toBeGreaterThan(0);

    // Advance clock past expiry so getValidAccessToken re-mints transparently via client_credentials.
    nowMs += 700 * 1000;
    const reminted = await broker.getValidAccessToken(fixture.a.organization.id, connected.itemId);
    expect(reminted.ok).toBe(true);
    if (reminted.ok) {
      knownSecrets.add(reminted.accessToken);
      expect(reminted.refreshed).toBe(true);
    }
  });

  it("F-177/c1 & F-177/c5: Google Docs 3LO Web OAuth, direct-shared Service Account RS256 JWT (zero DWD), and hosted Google MCP v1self", async () => {
    const broker = makeBroker();

    // 1. Direct-shared Service Account JSON key (zero DWD, RS256 JWT verified cryptographically by fake-google-docs-server).
    const sa = await generateTestGoogleServiceAccountKey({
      clientEmail: "ostra-docs@acme-proj.iam.gserviceaccount.com",
      projectId: "acme-proj",
    });
    knownSecrets.add(sa.privateKeyPem);
    googleServer.registerServiceAccount({ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem });

    const saConn = await broker.connectGoogleServiceAccount({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "gdocs-sa-acme",
      serviceAccountJson: sa.jsonKey,
      projectScope: "selected",
      projectIds: [fixture.a.openProject.id],
      everyProfile: true,
    });
    expect(saConn.ok).toBe(true);
    if (!saConn.ok) return;
    expect(saConn.serviceAccountEmail).toBe(sa.clientEmail);
    expect(saConn.toolNames).toEqual(["google_docs_search", "google_docs_read", "google_docs_list_comments"]);

    // On-demand RS256 token minting succeeds without DWD.
    const minted = await broker.getValidAccessToken(fixture.a.organization.id, saConn.itemId);
    expect(minted.ok).toBe(true);
    if (minted.ok) knownSecrets.add(minted.accessToken);

    // 2. Google Docs 3LO Web OAuth (`access_type=offline&prompt=consent`).
    const gStart = await broker.startOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      name: "gdocs-3lo-acme",
      gallerySlug: "google-docs",
      preregistered: { clientId: "google-web-client-1", clientSecret: "google-web-secret-abc-888" },
    });
    expect(gStart.ok).toBe(true);
    if (!gStart.ok) return;
    const gAuthUrl = new URL(gStart.authorizeUrl);
    expect(gAuthUrl.searchParams.get("access_type")).toBe("offline");
    expect(gAuthUrl.searchParams.get("prompt")).toBe("consent");

    const gParams = await followAuthorizeRedirect(gStart.authorizeUrl);
    const gDone = await broker.completeOAuth({
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.admin.id,
      params: gParams,
    });
    expect(gDone.ok).toBe(true);
    if (gDone.ok) {
      expect(gDone.toolNames).toEqual(["google_docs_search", "google_docs_read", "google_docs_list_comments"]);
    }

    // 3. F-177/c5: generic broker detects Google hosted `*mcp.googleapis.com/mcp/v1self` despite HTTP 200 unauthenticated tools/list.
    const hostedProbe = await listMcpTools({ fetch: loopbackFetch, serverVersion: SERVER_VERSION }, googleServer.hostedMcpUrl, {});
    expect(hostedProbe).toEqual({ kind: "oauth" });
  });

  it("F-179/c1: proactive refresh (< 5 min) renews token; terminal invalid_grant clears tokens, marks needs_reauth, raises org-admin attention, and never retry-loops", async () => {
    const broker = makeBroker();
    const dedicatedServer = await startFakeOAuthMcpServer({
      accessTokenTtlSeconds: 600,
      rotatingRefreshTokens: true,
    });
    try {
      const started = await broker.startOAuth({
        organizationId: fixture.a.organization.id,
        memberId: fixture.a.admin.id,
        name: "health-reauth-mcp",
        remoteUrl: dedicatedServer.mcpUrl,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      const params = await followAuthorizeRedirect(started.authorizeUrl);
      const completed = await broker.completeOAuth({
        organizationId: fixture.a.organization.id,
        memberId: fixture.a.admin.id,
        params,
      });
      expect(completed.ok).toBe(true);
      if (!completed.ok) return;

      // Advance clock to within < 5 minutes of expiry (proactive refresh threshold).
      nowMs += 600 * 1000 - (PROACTIVE_REFRESH_THRESHOLD_MS - 30_000);
      const proactive = await broker.getValidAccessToken(fixture.a.organization.id, completed.itemId);
      expect(proactive.ok).toBe(true);
      if (proactive.ok) {
        knownSecrets.add(proactive.accessToken);
        expect(proactive.refreshed).toBe(true);
      }

      // Now revoke all grants on the remote AS so refresh returns `invalid_grant`.
      dedicatedServer.revokeAllGrants();
      const tokenReqsBefore = dedicatedServer.tokenRequests.length;
      const failed = await broker.getValidAccessToken(fixture.a.organization.id, completed.itemId, { forceRefresh: true });
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.error).toBe("needs-reauth");
      expect(dedicatedServer.tokenRequests.length).toBe(tokenReqsBefore + 1);

      // Item moved to `needs_reauth`, token refs cleared, org-admin attention raised, audit logged.
      const item = await testDb.db.libraryItem.findUniqueOrThrow({ where: { id: completed.itemId } });
      expect(item.healthState).toBe("needs_reauth");
      expect(item.lastErrorCode).toBe("invalid_grant");

      const grant = await testDb.db.oAuthGrant.findUniqueOrThrow({ where: { id: completed.grantId } });
      expect(grant.accessTokenSecretRef).toBe("");
      expect(grant.refreshTokenSecretRef).toBeNull();

      const attention = await broker.listAdminAttention(fixture.a.organization.id);
      const itemAttention = attention.find((entry) => entry.itemId === completed.itemId);
      expect(itemAttention).toMatchObject({ audience: "organization_admins", healthState: "needs_reauth" });

      const failedAudit = await testDb.db.auditEntry.findFirst({
        where: { organizationId: fixture.a.organization.id, action: connectorAuditActions.refreshFailed, entityId: completed.itemId },
      });
      expect(failedAudit).not.toBeNull();

      // Subsequent call NEVER retry-loops against the token endpoint!
      const secondAttempt = await broker.getValidAccessToken(fixture.a.organization.id, completed.itemId, { forceRefresh: true });
      expect(secondAttempt.ok).toBe(false);
      expect(dedicatedServer.tokenRequests.length).toBe(tokenReqsBefore + 1);
    } finally {
      await dedicatedServer.close();
    }
  });

  it("F-179/c4: zero tokens, verifiers, client secrets, or private keys appear in any log line or audit row", async () => {
    expect(knownSecrets.size).toBeGreaterThan(0);
    const serializedLogs = JSON.stringify(capturedLogs);
    const auditRows = await testDb.db.auditEntry.findMany({
      where: { organizationId: fixture.a.organization.id },
      select: { action: true, entity: true, entityId: true, data: true },
    });
    const serializedAudits = JSON.stringify(auditRows);

    for (const secret of knownSecrets) {
      if (secret.length < 8) continue;
      expect(serializedLogs).not.toContain(secret);
      expect(serializedAudits).not.toContain(secret);
    }
    expect(serializedLogs).not.toContain("BEGIN PRIVATE KEY");
    expect(serializedAudits).not.toContain("BEGIN PRIVATE KEY");
  });
});
