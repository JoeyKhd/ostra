import { randomBytes } from "node:crypto";

import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import {
  generateTestGoogleServiceAccountKey,
  GOOGLE_SCOPE_DOCS_RW,
  GOOGLE_SCOPE_DRIVE_RW,
  NOTION_REQUIRED_VERSION,
  startFakeGoogleDocsServer,
  startFakeNotionServer,
  startFakeOAuthMcpServer,
} from "@ostra/adapter-sdk/testing";
import type { FakeGoogleDocsServer, FakeNotionServer, FakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  connectorAuditActions,
  issueTaskCredentials,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  systemClock,
} from "@ostra/domain";
import type { Clock, JobQueue } from "@ostra/domain";
import {
  agentProfileIdSchema,
  boxIdSchema,
  leaseEpochSchema,
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  PROTOCOL_MINOR,
  runnerHeaders,
  runnerPaths,
  taskIdSchema,
} from "@ostra/protocol";
import type { LibraryItemId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { handleTaskEndpoint, mcpTokenFor } from "../dispatch/endpoints.ts";
import { profileSpecParts } from "../dispatch/profile-spec.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { registerPersonal, startGateway } from "../testing/harness.ts";
import type { GatewayHarness, RegisteredRunner } from "../testing/harness.ts";
import { seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";
import { handleBuiltinMcpEndpoint } from "./builtin-mcp.ts";
import { createConnectorOAuthBroker } from "./oauth-broker.ts";
import type { ConnectorOAuthBroker } from "./oauth-broker.ts";
import { releaseConnectorBoxes, setConnectorProjects, setConnectorWriteEnabled } from "./project-scope.ts";

// Ticket 07 (F-175/c2, F-175/c3, F-175/c4, F-176/c2, F-176/c4, F-176/c5, F-177/c2, F-177/c3,
// F-177/c4, F-177/c6, F-179/c2, F-179/c4):
// Built-in Google Docs & Notion REST Streamable HTTP MCP endpoints in core, Q404 read-only default
// + explicit write opt-in, ADR 0065 three-point project isolation (dispatch, credentials, built-in
// MCP & box release on scope narrowing), and zero-secret / zero-content log and audit invariants.

const SERVER_VERSION = "9.9.9-test";
const loopbackFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

const followAuthorizeRedirect = async (authorizeUrl: string): Promise<URLSearchParams> => {
  const res = await globalThis.fetch(authorizeUrl, { redirect: "manual" });
  expect(res.status).toBe(302);
  const location = res.headers.get("location");
  expect(location).not.toBeNull();
  return new URL(location ?? "").searchParams;
};

const jsonRpcSuccessSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.looseObject({}),
});

const toolListResultSchema = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
});

const toolCallResultSchema = z.looseObject({
  content: z.array(z.looseObject({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});

let testDb: TestDatabase;
let fixture: IsolationFixture;
let world: World;
let secretStore: FakeSecretStore;
let codeHost: FakeCodeHost;
let modelProvider: FakeModelProvider;
let harness: GatewayHarness;
let runner: RegisteredRunner;
let signingKey: Buffer;
let oauthServer: FakeOAuthMcpServer;
let notionServer: FakeNotionServer;
let googleServer: FakeGoogleDocsServer;
let broker: ConnectorOAuthBroker;
let clientAProjectId: ProjectId;
let clientBProjectId: ProjectId;
let worldModelId: string;

const nowMs = Date.UTC(2026, 11, 11, 14, 0, 0);
const clock: Clock = { now: () => nowMs };
const capturedLogs: LogRecord[] = [];
const knownSecrets = new Set<string>();
const sensitiveDocStrings = new Set<string>([
  "SECRET_ALPHA_ARCHITECTURE_SPEC_BODY",
  "SECRET_BRAVO_CLIENT_ROADMAP_BODY",
  "SECRET_GOOGLE_NESTED_TAB_PROSE",
  "SECRET_GOOGLE_COMMENT_BODY_TEXT",
]);

const logger = createLogger((record) => {
  capturedLogs.push(record);
});

const enqueuedJobs: { readonly name: string; readonly payload: unknown; readonly startAfterMs?: number }[] = [];
const stubJobs: JobQueue = {
  enqueueInTx: (_tx, name, payload, options) => {
    enqueuedJobs.push({
      name,
      payload,
      ...(options?.startAfterMs === undefined ? {} : { startAfterMs: options.startAfterMs }),
    });
    return Promise.resolve();
  },
};

const rpcPost = async (
  url: string,
  mcpToken: string,
  body: Readonly<Record<string, unknown>>,
): Promise<{ readonly status: number; readonly json: unknown }> => {
  const res = await globalThis.fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${mcpToken}`,
      "content-type": "application/json",
      [runnerHeaders.minor]: String(PROTOCOL_MINOR),
    },
    body: JSON.stringify(body),
  });
  const json: unknown = await res.json();
  return { status: res.status, json };
};

const seedLeasedTask = async (
  projectId: ProjectId,
  options: { readonly kind?: "code" | "refine" | "review"; readonly sessionState?: "running" | "idle"; readonly boxState?: "ready" | "idle" } = {},
) => {
  const task = await testDb.db.task.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      kind: options.kind ?? "code",
      source: "prompt",
      prompt: "Execute built-in connector verification",
      title: "Connector isolation test task",
      branchName: `ostra/iso-${randomBytes(4).toString("hex")}`,
      state: "running",
      leaseEpoch: 1,
      creatorMemberId: fixture.a.admin.id,
      agentProfileId: world.profileId,
    },
    select: { id: true, organizationId: true, projectId: true, planState: true, kind: true },
  });
  const box = await testDb.db.box.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      taskId: task.id,
      runnerId: runner.runnerId,
      executor: "host",
      state: options.boxState ?? "ready",
    },
    select: { id: true },
  });
  const session = await testDb.db.session.create({
    data: {
      organizationId: fixture.a.organization.id,
      projectId,
      taskId: task.id,
      boxId: box.id,
      agentProfileId: world.profileId,
      providerId: world.providerId,
      modelId: worldModelId,
      origin: "new",
      state: options.sessionState ?? "running",
      startedAt: new Date(nowMs),
    },
    select: { id: true },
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
  const taskId = taskIdSchema.parse(task.id);
  const leaseEpoch = leaseEpochSchema.parse(1);
  const mcpToken = mcpTokenFor(signingKey)(taskId, leaseEpoch);
  return {
    task,
    taskId,
    leaseEpoch,
    boxId: boxIdSchema.parse(box.id),
    sessionId: session.id,
    mcpToken,
  };
};

const attachToProfile = async (itemId: LibraryItemId): Promise<void> => {
  await testDb.db.agentProfileLibraryItem.create({
    data: {
      organizationId: fixture.a.organization.id,
      itemId,
      profileId: world.profileId,
      attachedByMemberId: fixture.a.admin.id,
      attachedAt: new Date(nowMs),
    },
  });
};

const issueCreds = (taskId: ReturnType<typeof taskIdSchema.parse>, leaseEpoch: ReturnType<typeof leaseEpochSchema.parse>) =>
  testDb.db.$transaction((tx) =>
    issueTaskCredentials(
      {
        tx,
        adapters: { codeHost, secretStore, modelProvider },
        audit: postgresAuditLog,
        clock: systemClock,
        mcpToken: mcpTokenFor(signingKey),
        connectors: {
          builtinBaseUrl: harness.url,
          getValidAccessToken: (orgId, itemId) => broker.getValidAccessToken(orgId, itemId),
        },
      },
      {
        taskId,
        runnerId: runner.runnerId,
        leaseEpoch,
      },
    ),
  );

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  secretStore = new FakeSecretStore();
  codeHost = new FakeCodeHost();
  modelProvider = new FakeModelProvider();
  world = await seedWorld(testDb.db, { codeHost, secretStore }, fixture.a.organization.id, fixture.a.openProject.id);
  const seededProfile = await testDb.db.agentProfile.findUniqueOrThrow({ where: { id: world.profileId }, select: { modelId: true } });
  worldModelId = seededProfile.modelId ?? "";

  clientAProjectId = projectIdSchema.parse(fixture.a.openProject.id);
  const projectB = await testDb.db.project.create({
    data: { organizationId: fixture.a.organization.id, slug: "client-bravo", name: "Client Bravo" },
    select: { id: true },
  });
  clientBProjectId = projectIdSchema.parse(projectB.id);

  oauthServer = await startFakeOAuthMcpServer({
    cimdSupported: true,
  });
  notionServer = await startFakeNotionServer({
    staticMcpTokens: ["ntn_static_mcp_client_a_secret_999"],
    restTokens: ["ntn_rest_client_a_secret_888", "ntn_rest_client_b_secret_777"],
    pages: [
      {
        id: "11111111-1111-1111-1111-111111111111",
        title: "Alpha Architecture Spec",
        markdown: "# Alpha Architecture\n\nSECRET_ALPHA_ARCHITECTURE_SPEC_BODY",
      },
      {
        id: "22222222-2222-2222-2222-222222222222",
        title: "Bravo Client Roadmap",
        markdown: "# Bravo Roadmap\n\nSECRET_BRAVO_CLIENT_ROADMAP_BODY",
      },
    ],
    comments: [
      {
        id: "ncmt_1",
        pageId: "11111111-1111-1111-1111-111111111111",
        author: "Alice",
        text: "Verify Notion REST v2 markdown fetch",
      },
    ],
    dataSources: {
      ds_alpha_1: [{ id: "row_1", title: "Ship Milestone 16", properties: { Status: "In Progress" } }],
    },
  });
  googleServer = await startFakeGoogleDocsServer({
    oauthClients: [{ clientId: "google-web-client-id", clientSecret: "google-web-client-secret-top" }],
    documents: [
      {
        documentId: "doc_shared_multi_tab",
        title: "Shared Drive Spec",
        sharedDrive: true,
        driveId: "drive_shared_1",
        tabs: [
          {
            tabId: "t.0",
            title: "Overview",
            paragraphs: [
              { text: "System Overview", heading: "HEADING_1" },
              { text: "Accepted spec prose", suggestedText: "UNACCEPTED_SUGGESTION_MUST_NOT_APPEAR" },
            ],
            childTabs: [
              {
                tabId: "t.child1",
                title: "Deep Dive",
                paragraphs: [{ text: "SECRET_GOOGLE_NESTED_TAB_PROSE" }],
              },
            ],
          },
          {
            tabId: "t.2",
            title: "Rollout",
            paragraphs: [{ text: "Rollout checklist item", bullet: true }],
          },
        ],
      },
    ],
    comments: [
      {
        id: "gcmt_1",
        fileId: "doc_shared_multi_tab",
        authorName: "Bob",
        authorEmail: "bob@acme.example",
        content: "SECRET_GOOGLE_COMMENT_BODY_TEXT",
        quotedText: "Accepted spec prose",
      },
    ],
  });

  knownSecrets.add("ntn_static_mcp_client_a_secret_999");
  knownSecrets.add("ntn_rest_client_a_secret_888");
  knownSecrets.add("ntn_rest_client_b_secret_777");
  knownSecrets.add("google-web-client-secret-top");

  signingKey = randomBytes(32);
  broker = createConnectorOAuthBroker({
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
  });

  harness = await startGateway(
    testDb.db,
    testDb.url,
    { signingKey },
    (gw) => [
      handleBuiltinMcpEndpoint({
        db: testDb.db,
        secretStore,
        oauthBroker: broker,
        audit: postgresAuditLog,
        signingKey,
        logger,
        fetch: loopbackFetch,
        serverVersion: SERVER_VERSION,
        googleApiUrl: googleServer.origin,
        notionApiUrl: notionServer.origin,
      }),
      handleTaskEndpoint({
        db: testDb.db,
        tokens: gw.context.tokens,
        taskTokens: gw.context.taskTokens,
        adapters: { codeHost, modelProvider, secretStore },
        audit: postgresAuditLog,
        clock: systemClock,
        signingKey,
        logger,
        oauthBroker: broker,
        builtinMcpBaseUrl: "http://core.internal:4000",
      }),
    ],
  );
  runner = await registerPersonal(harness, testDb.db, fixture.a.admin);
});

afterAll(async () => {
  await harness.stop();
  await oauthServer.close();
  await notionServer.close();
  await googleServer.close();
  await testDb.dispose();
});

describe("Ticket 07: Built-in Google Docs & Notion REST MCP endpoints + ADR 0065 isolation", () => {
  let notionStaticItemId: LibraryItemId;
  let notionRestItemId: LibraryItemId;
  let googleSaItemId: LibraryItemId;
  let googleOAuthItemId: LibraryItemId;
  let clientBOAuthItemId: LibraryItemId;

  it("F-177/c2 & F-177/c3: built-in google-docs MCP authenticates via mcpToken, reads Shared Drive multi-tab docs & comments via direct-shared Service Account RS256 without exposing Google tokens", async () => {
    const sa = await generateTestGoogleServiceAccountKey({ clientEmail: "docs-sa@ostra-test.iam.gserviceaccount.com" });
    knownSecrets.add(sa.privateKeyPem);
    knownSecrets.add(sa.jsonKey);
    googleServer.registerServiceAccount({ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem });

    // Seed a direct-shared doc allowed for this Service Account AND an unshared doc forbidden for it.
    googleServer.upsertDocument({
      documentId: "doc_sa_direct_shared",
      title: "SA Direct Shared Doc",
      sharedDrive: true,
      driveId: "drive_sa_1",
      allowedPrincipals: [sa.clientEmail],
      tabs: [
        {
          tabId: "t.main",
          title: "Main Tab",
          paragraphs: [
            { text: "SA Architecture", heading: "HEADING_1" },
            { text: "Visible text", suggestedText: "HIDDEN_SUGGESTION" },
          ],
          childTabs: [
            {
              tabId: "t.sub",
              title: "Nested Child Tab",
              paragraphs: [{ text: "SECRET_GOOGLE_NESTED_TAB_PROSE" }],
            },
          ],
        },
      ],
    });
    googleServer.upsertDocument({
      documentId: "doc_sa_unshared",
      title: "Unshared Doc",
      allowedPrincipals: ["other-user@acme.example"],
      tabs: [{ tabId: "t.0", title: "Private", paragraphs: [{ text: "Denied" }] }],
    });

    const connected = await broker.connectGoogleServiceAccount({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "google-docs-sa",
      serviceAccountJson: sa.jsonKey,
      projectScope: "selected",
      projectIds: [clientAProjectId],
    });
    expect(connected.ok).toBe(true);
    if (!connected.ok) return;
    googleSaItemId = connected.itemId;
    await attachToProfile(googleSaItemId);

    const leased = await seedLeasedTask(clientAProjectId);

    // Credentials issuance delivers the built-in MCP URL + task mcpToken, NEVER Google's token or SA key.
    const creds = await issueCreds(leased.taskId, leased.leaseEpoch);
    expect(creds.ok).toBe(true);
    if (!creds.ok) return;
    const gdocsCred = (creds.credentials.mcpServers ?? []).find((s) => s.name === "google-docs-sa");
    expect(gdocsCred).toBeDefined();
    expect(gdocsCred?.url).toBe(`${harness.url}${runnerPaths.taskBuiltinMcp(leased.taskId, "google-docs-sa")}`);
    expect(gdocsCred?.headers["Authorization"]).toBe(`Bearer ${leased.mcpToken}`);
    expect(JSON.stringify(creds.credentials)).not.toContain(sa.privateKeyPem);

    const endpointUrl = gdocsCred?.url ?? "";

    // Unauthenticated call is rejected with 401.
    const unauth = await globalThis.fetch(endpointUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize" }),
    });
    expect(unauth.status).toBe(401);

    // `initialize` + `tools/list` exposes ONLY the 3 read-only tools by default (Q404).
    const initRes = await rpcPost(endpointUrl, leased.mcpToken, { jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(initRes.status).toBe(200);
    const listRes = await rpcPost(endpointUrl, leased.mcpToken, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listRes.status).toBe(200);
    const listed = toolListResultSchema.parse(jsonRpcSuccessSchema.parse(listRes.json).result);
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "google_docs_list_comments",
      "google_docs_read",
      "google_docs_search",
    ]);

    // `google_docs_search` queries Shared Drives (`supportsAllDrives=true&includeItemsFromAllDrives=true`).
    const searchRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "google_docs_search", arguments: { query: "SA Direct" } },
    });
    expect(searchRes.status).toBe(200);
    const searchCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(searchRes.json).result);
    expect(searchCall.isError).toBeUndefined();
    expect(searchCall.content[0]?.text).toContain("doc_sa_direct_shared");
    const driveListReq = googleServer.requests.find((r) => r.pathname === "/drive/v3/files");
    expect(driveListReq?.query["supportsAllDrives"]).toBe("true");
    expect(driveListReq?.query["includeItemsFromAllDrives"]).toBe("true");

    // `google_docs_read` returns deterministic multi-tab Markdown (including childTabs, excluding unaccepted suggestions).
    const readRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "google_docs_read", arguments: { documentId: "doc_sa_direct_shared" } },
    });
    const readCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(readRes.json).result);
    expect(readCall.isError).toBeUndefined();
    expect(readCall.content[0]?.text).toContain("Main Tab");
    expect(readCall.content[0]?.text).toContain("Nested Child Tab");
    expect(readCall.content[0]?.text).toContain("SECRET_GOOGLE_NESTED_TAB_PROSE");
    expect(readCall.content[0]?.text).not.toContain("HIDDEN_SUGGESTION");
    const docGetReq = googleServer.requests.find((r) => r.pathname === "/v1/documents/doc_sa_direct_shared");
    expect(docGetReq?.query["includeTabsContent"]).toBe("true");
    expect(docGetReq?.query["suggestionsViewMode"]).toBe("PREVIEW_WITHOUT_SUGGESTIONS");

    // Unshared document returns structured 403 forbidden error.
    const unsharedRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "google_docs_read", arguments: { documentId: "doc_sa_unshared" } },
    });
    const unsharedCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(unsharedRes.json).result);
    expect(unsharedCall.isError).toBe(true);
    expect(unsharedCall.structuredContent?.["error"]).toBe("forbidden");
  });

  it("F-177/c4 & F-177/c6: Google Docs 3LO OAuth works via built-in MCP, refuses write tools when read-only, and enables create/append/replace/comment on explicit write opt-in", async () => {
    const start = await broker.startOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "google-docs-oauth",
      gallerySlug: "google-docs",
      preregistered: { clientId: "google-web-client-id", clientSecret: "google-web-client-secret-top" },
      extraScopes: [GOOGLE_SCOPE_DOCS_RW, GOOGLE_SCOPE_DRIVE_RW],
      projectScope: "selected",
      projectIds: [clientAProjectId],
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const params = await followAuthorizeRedirect(start.authorizeUrl);
    const done = await broker.completeOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      params,
    });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    googleOAuthItemId = done.itemId;
    await attachToProfile(googleOAuthItemId);

    const leased = await seedLeasedTask(clientAProjectId);
    const endpointUrl = `${harness.url}${runnerPaths.taskBuiltinMcp(leased.taskId, "google-docs-oauth")}`;

    // Read comments (verifying mandatory `fields` parameter on Drive v3 comments.list).
    const commentsRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "google_docs_list_comments", arguments: { documentId: "doc_shared_multi_tab" } },
    });
    const commentsCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(commentsRes.json).result);
    expect(commentsCall.isError).toBeUndefined();
    expect(commentsCall.content[0]?.text).toContain("SECRET_GOOGLE_COMMENT_BODY_TEXT");
    const commentsReq = googleServer.requests.find((r) => r.pathname === "/drive/v3/files/doc_shared_multi_tab/comments");
    expect(commentsReq?.query["fields"]).toBeTruthy();

    // Write tool refused while `writeEnabled === false` (Q404 default).
    const refusedWrite = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "google_docs_create", arguments: { title: "Blocked Draft" } },
    });
    const refusedCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(refusedWrite.json).result);
    expect(refusedCall.isError).toBe(true);
    expect(refusedCall.structuredContent?.["error"]).toBe("write-disabled");

    // Admin opts into write tools -> now all 7 tools appear and create/append/replace/comment succeed.
    const toggled = await setConnectorWriteEnabled(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, logger },
      {
        organizationId: organizationIdSchema.parse(fixture.a.organization.id),
        itemId: googleOAuthItemId,
        byMemberId: memberIdSchema.parse(fixture.a.admin.id),
        writeEnabled: true,
      },
    );
    expect(toggled.ok).toBe(true);

    const listAfter = await rpcPost(endpointUrl, leased.mcpToken, { jsonrpc: "2.0", id: 12, method: "tools/list" });
    const listedAfter = toolListResultSchema.parse(jsonRpcSuccessSchema.parse(listAfter.json).result);
    expect(listedAfter.tools.map((t) => t.name)).toContain("google_docs_create");
    expect(listedAfter.tools.map((t) => t.name)).toContain("google_docs_append_to_tab");
    expect(listedAfter.tools.map((t) => t.name)).toContain("google_docs_replace_text");
    expect(listedAfter.tools.map((t) => t.name)).toContain("google_docs_add_comment");

    const createRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "google_docs_create", arguments: { title: "M16 Runbook", initialText: "Step 1: boot" } },
    });
    const createCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(createRes.json).result);
    expect(createCall.isError).toBeUndefined();
    const rawCreatedDocId = createCall.structuredContent?.["documentId"];
    const createdDocId = typeof rawCreatedDocId === "string" ? rawCreatedDocId : "";
    expect(createdDocId.length).toBeGreaterThan(0);

    const appendRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "google_docs_append_to_tab", arguments: { documentId: createdDocId, text: "\nStep 2: verify" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(appendRes.json).result).isError).toBeUndefined();

    const replaceRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: { name: "google_docs_replace_text", arguments: { documentId: createdDocId, find: "boot", replaceWith: "start" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(replaceRes.json).result).isError).toBeUndefined();

    const addCommentRes = await rpcPost(endpointUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: { name: "google_docs_add_comment", arguments: { documentId: createdDocId, content: "Looks ready" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(addCommentRes.json).result).isError).toBeUndefined();

    // Even with writeEnabled=true, refine/review tasks stay strictly read-only.
    const reviewTask = await seedLeasedTask(clientAProjectId, { kind: "review" });
    const reviewUrl = `${harness.url}${runnerPaths.taskBuiltinMcp(reviewTask.taskId, "google-docs-oauth")}`;
    const reviewWrite = await rpcPost(reviewUrl, reviewTask.mcpToken, {
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: { name: "google_docs_create", arguments: { title: "Review Cannot Write" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(reviewWrite.json).result).structuredContent?.["error"]).toBe("write-disabled");
  });

  it("F-176/c2, F-176/c4 & F-176/c5: Notion static MCP token & built-in notion-rest (2026-03-11, v2 markdown) enforce read-only default, write opt-in, and 429 Retry-After handling", async () => {
    const staticConnected = await broker.connectStaticBearer({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "notion-static-a",
      gallerySlug: "notion",
      remoteUrl: notionServer.mcpUrl,
      token: "ntn_static_mcp_client_a_secret_999",
      projectScope: "selected",
      projectIds: [clientAProjectId],
    });
    expect(staticConnected.ok).toBe(true);
    if (!staticConnected.ok) return;
    notionStaticItemId = staticConnected.itemId;
    await attachToProfile(notionStaticItemId);

    const restConnected = await broker.connectNotionRest({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "notion-rest-a",
      token: "ntn_rest_client_a_secret_888",
      projectScope: "selected",
      projectIds: [clientAProjectId],
    });
    expect(restConnected.ok).toBe(true);
    if (!restConnected.ok) return;
    notionRestItemId = restConnected.itemId;
    await attachToProfile(notionRestItemId);

    const leased = await seedLeasedTask(clientAProjectId);
    const creds = await issueCreds(leased.taskId, leased.leaseEpoch);
    expect(creds.ok).toBe(true);
    if (!creds.ok) return;

    // Static MCP connector sends hosted Notion MCP URL + static Bearer header; built-in notion-rest NEVER sends `ntn_rest_...` to runner.
    const staticCred = (creds.credentials.mcpServers ?? []).find((s) => s.name === "notion-static-a");
    expect(staticCred?.url).toBe(notionServer.mcpUrl);
    expect(staticCred?.headers["Authorization"]).toBe("Bearer ntn_static_mcp_client_a_secret_999");

    const restCred = (creds.credentials.mcpServers ?? []).find((s) => s.name === "notion-rest-a");
    expect(restCred?.url).toBe(`${harness.url}${runnerPaths.taskBuiltinMcp(leased.taskId, "notion-rest-a")}`);
    expect(restCred?.headers["Authorization"]).toBe(`Bearer ${leased.mcpToken}`);
    expect(JSON.stringify(creds.credentials)).not.toContain("ntn_rest_client_a_secret_888");

    const restUrl = restCred?.url ?? "";
    const listRes = await rpcPost(restUrl, leased.mcpToken, { jsonrpc: "2.0", id: 20, method: "tools/list" });
    const listed = toolListResultSchema.parse(jsonRpcSuccessSchema.parse(listRes.json).result);
    expect(listed.tools.map((t) => t.name).sort()).toEqual([
      "notion_fetch",
      "notion_get_comments",
      "notion_query_data_source",
      "notion_search",
    ]);

    // Read tools work and send `Notion-Version: 2026-03-11` + `markdown_version=v2`.
    const fetchRes = await rpcPost(restUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "notion_fetch", arguments: { pageId: "11111111-1111-1111-1111-111111111111" } },
    });
    const fetchCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(fetchRes.json).result);
    expect(fetchCall.isError).toBeUndefined();
    expect(fetchCall.content[0]?.text).toContain("SECRET_ALPHA_ARCHITECTURE_SPEC_BODY");
    const mdReq = notionServer.requests.find((r) => r.pathname === "/v1/pages/11111111-1111-1111-1111-111111111111/markdown");
    expect(mdReq?.headers["notion-version"]).toBe(NOTION_REQUIRED_VERSION);

    const dsRes = await rpcPost(restUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "notion_query_data_source", arguments: { dataSourceId: "ds_alpha_1" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(dsRes.json).result).content[0]?.text).toContain("Ship Milestone 16");

    // Write tool refused while read-only.
    const refusedWrite = await rpcPost(restUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "notion_create_page", arguments: { title: "Blocked Page" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(refusedWrite.json).result).structuredContent?.["error"]).toBe("write-disabled");

    // 429 Retry-After returns structured `rate-limited` tool error with retryAfterSeconds (F-176/c5).
    notionServer.setNextRestRateLimit(12);
    const rateLimited = await rpcPost(restUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 24,
      method: "tools/call",
      params: { name: "notion_search", arguments: { query: "Alpha" } },
    });
    const rlCall = toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(rateLimited.json).result);
    expect(rlCall.isError).toBe(true);
    expect(rlCall.structuredContent?.["error"]).toBe("rate-limited");
    expect(rlCall.structuredContent?.["retryAfterSeconds"]).toBe(12);

    // Enable write tools -> create page & comment succeed.
    const enabled = await setConnectorWriteEnabled(
      { db: testDb.db, audit: postgresAuditLog, notices: postgresChangeNotices, logger },
      {
        organizationId: organizationIdSchema.parse(fixture.a.organization.id),
        itemId: notionRestItemId,
        byMemberId: memberIdSchema.parse(fixture.a.admin.id),
        writeEnabled: true,
      },
    );
    expect(enabled.ok).toBe(true);

    const createdPage = await rpcPost(restUrl, leased.mcpToken, {
      jsonrpc: "2.0",
      id: 25,
      method: "tools/call",
      params: { name: "notion_create_page", arguments: { title: "M16 Spec Note", markdown: "# Notes\nCreated via MCP" } },
    });
    expect(toolCallResultSchema.parse(jsonRpcSuccessSchema.parse(createdPage.json).result).isError).toBeUndefined();
  });

  it("F-175/c2, F-175/c3 & F-179/c2: Cross-client isolation prevents Client A from receiving Client B's connectors at dispatch, credentials, and built-in MCP, while needs_reauth never blocks dispatch", async () => {
    // Connect a Client B-only OAuth MCP connector and a Client B-only Notion REST connector.
    const startB = await broker.startOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "client-b-oauth-mcp",
      remoteUrl: oauthServer.mcpUrl,
      projectScope: "selected",
      projectIds: [clientBProjectId],
    });
    expect(startB.ok).toBe(true);
    if (!startB.ok) return;
    const paramsB = await followAuthorizeRedirect(startB.authorizeUrl);
    const doneB = await broker.completeOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      params: paramsB,
    });
    expect(doneB.ok).toBe(true);
    if (!doneB.ok) return;
    clientBOAuthItemId = doneB.itemId;
    await attachToProfile(clientBOAuthItemId);

    const restB = await broker.connectNotionRest({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "notion-rest-b",
      token: "ntn_rest_client_b_secret_777",
      projectScope: "selected",
      projectIds: [clientBProjectId],
    });
    expect(restB.ok).toBe(true);
    if (!restB.ok) return;
    await attachToProfile(restB.itemId);

    // Put a third Client A connector into `needs_reauth` and verify it never blocks dispatch or credentials (F-179/c2).
    const brokenStart = await broker.startOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "broken-reauth-mcp",
      remoteUrl: oauthServer.mcpUrl,
      projectScope: "selected",
      projectIds: [clientAProjectId],
    });
    expect(brokenStart.ok).toBe(true);
    if (!brokenStart.ok) return;
    const brokenParams = await followAuthorizeRedirect(brokenStart.authorizeUrl);
    const brokenDone = await broker.completeOAuth({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      params: brokenParams,
    });
    expect(brokenDone.ok).toBe(true);
    if (!brokenDone.ok) return;
    await attachToProfile(brokenDone.itemId);
    await testDb.db.libraryItem.update({
      where: { id: brokenDone.itemId },
      data: { healthState: "needs_reauth", lastErrorCode: "invalid_grant" },
    });

    const taskA = await seedLeasedTask(clientAProjectId);
    const profileRow = await testDb.db.agentProfile.findUniqueOrThrow({
      where: { id: world.profileId },
      select: { id: true, approvalRules: true, planFirst: true, mcpServers: true },
    });

    // 1. Dispatch (`profileSpecParts`): Client A gets ONLY Client A's active connectors; Client B's and `needs_reauth` are omitted non-blockingly.
    const specA = await profileSpecParts({ db: testDb.db, logger }, taskA.task, { id: taskA.sessionId }, profileRow);
    expect(specA.ok).toBe(true);
    if (!specA.ok) return;
    const specANames = specA.parts.mcpServers.map((s) => s.name);
    expect(specANames).toContain("google-docs-sa");
    expect(specANames).toContain("notion-rest-a");
    expect(specANames).not.toContain("client-b-oauth-mcp");
    expect(specANames).not.toContain("notion-rest-b");
    expect(specANames).not.toContain("broken-reauth-mcp");

    // 2. Credentials issuance (`issueTaskCredentials`): Client A never receives Client B's tokens/URLs, and `needs_reauth` doesn't fail issuance.
    const credsA = await issueCreds(taskA.taskId, taskA.leaseEpoch);
    expect(credsA.ok).toBe(true);
    if (!credsA.ok) return;
    const credANames = (credsA.credentials.mcpServers ?? []).map((s) => s.name);
    expect(credANames).not.toContain("client-b-oauth-mcp");
    expect(credANames).not.toContain("notion-rest-b");
    expect(credANames).not.toContain("broken-reauth-mcp");
    expect(JSON.stringify(credsA.credentials)).not.toContain("ntn_rest_client_b_secret_777");

    // Client B's task gets Client B's OAuth MCP (`refreshable: true` + `expiresAt`) and NEVER Client A's connectors!
    const taskB = await seedLeasedTask(clientBProjectId);
    const credsB = await issueCreds(taskB.taskId, taskB.leaseEpoch);
    expect(credsB.ok).toBe(true);
    if (!credsB.ok) return;
    const clientBOAuthCred = (credsB.credentials.mcpServers ?? []).find((s) => s.name === "client-b-oauth-mcp");
    expect(clientBOAuthCred).toBeDefined();
    expect(clientBOAuthCred?.refreshable).toBe(true);
    expect(typeof clientBOAuthCred?.expiresAt).toBe("number");
    const credBNames = (credsB.credentials.mcpServers ?? []).map((s) => s.name);
    expect(credBNames).not.toContain("google-docs-sa");
    expect(credBNames).not.toContain("notion-static-a");
    expect(credBNames).not.toContain("notion-rest-a");
    expect(JSON.stringify(credsB.credentials)).not.toContain("ntn_static_mcp_client_a_secret_999");

    // 3. Built-in MCP endpoint: Client A calling Client B's `notion-rest-b` is refused with `403 connector-not-allowed` + audit entry.
    const crossClientCall = await rpcPost(
      `${harness.url}${runnerPaths.taskBuiltinMcp(taskA.taskId, "notion-rest-b")}`,
      taskA.mcpToken,
      { jsonrpc: "2.0", id: 30, method: "tools/list" },
    );
    expect(crossClientCall.status).toBe(403);
    expect(JSON.stringify(crossClientCall.json)).toContain("connector-not-allowed");

    const refusedAudits = await testDb.db.auditEntry.findMany({
      where: {
        organizationId: fixture.a.organization.id,
        action: connectorAuditActions.credentialsRefused,
        entityId: restB.itemId,
      },
    });
    expect(refusedAudits.length).toBeGreaterThanOrEqual(1);
  });

  it("F-175/c4: Narrowing connector scope releases idle boxes of removed project immediately and releases running turns' boxes after their turn finishes", async () => {
    // Create a fresh `all`-scope connector attached to the profile.
    const sharedRest = await broker.connectNotionRest({
      organizationId: organizationIdSchema.parse(fixture.a.organization.id),
      memberId: memberIdSchema.parse(fixture.a.admin.id),
      name: "notion-shared-narrow",
      token: "ntn_rest_client_a_secret_888",
      projectScope: "all",
    });
    expect(sharedRest.ok).toBe(true);
    if (!sharedRest.ok) return;
    await attachToProfile(sharedRest.itemId);

    // Seed an IDLE box and a RUNNING-turn box on Client B.
    const idleTaskB = await seedLeasedTask(clientBProjectId, { sessionState: "idle", boxState: "idle" });
    const runningTaskB = await seedLeasedTask(clientBProjectId, { sessionState: "running", boxState: "ready" });

    enqueuedJobs.length = 0;
    const scopeResult = await setConnectorProjects(
      {
        db: testDb.db,
        outbox: postgresCommandOutbox,
        jobs: stubJobs,
        notices: postgresChangeNotices,
        audit: postgresAuditLog,
        clock,
        logger,
      },
      {
        organizationId: organizationIdSchema.parse(fixture.a.organization.id),
        itemId: sharedRest.itemId,
        byMemberId: memberIdSchema.parse(fixture.a.admin.id),
        projectScope: "selected",
        projectIds: [clientAProjectId],
      },
    );
    expect(scopeResult.ok).toBe(true);
    if (!scopeResult.ok) return;
    expect(scopeResult.projectsLosingAccess).toContain(clientBProjectId);
    expect(scopeResult.boxesReleased).toBeGreaterThanOrEqual(1);
    expect(scopeResult.boxesWaiting).toBeGreaterThanOrEqual(1);

    // Idle box was released immediately; running box is still ready (finishes its turn cleanly) and retry job was queued.
    const idleBoxAfter = await testDb.db.box.findUniqueOrThrow({ where: { id: idleTaskB.boxId }, select: { state: true } });
    const runningBoxMidTurn = await testDb.db.box.findUniqueOrThrow({ where: { id: runningTaskB.boxId }, select: { state: true } });
    expect(idleBoxAfter.state).toBe("released");
    expect(runningBoxMidTurn.state).toBe("ready");
    expect(enqueuedJobs.some((j) => j.name === "providers.release-boxes")).toBe(true);

    // Once the running turn finishes (`session.state = "idle"`), the follow-up pass releases it immediately.
    await testDb.db.session.update({ where: { id: runningTaskB.sessionId }, data: { state: "idle" } });
    const followUp = await releaseConnectorBoxes(
      {
        db: testDb.db,
        outbox: postgresCommandOutbox,
        jobs: stubJobs,
        notices: postgresChangeNotices,
        clock,
        logger,
      },
      {
        organizationId: organizationIdSchema.parse(fixture.a.organization.id),
        projectId: clientBProjectId,
        itemId: sharedRest.itemId,
      },
    );
    expect(followUp.released).toBeGreaterThanOrEqual(1);
    const runningBoxAfter = await testDb.db.box.findUniqueOrThrow({ where: { id: runningTaskB.boxId }, select: { state: true } });
    expect(runningBoxAfter.state).toBe("released");

    // Verify `library.connector_scope_changed` audit was written.
    const scopeAudits = await testDb.db.auditEntry.findMany({
      where: {
        organizationId: fixture.a.organization.id,
        action: connectorAuditActions.scopeChanged,
        entityId: sharedRest.itemId,
      },
    });
    expect(scopeAudits.length).toBe(1);
  });

  it("F-179/c4: Zero tokens, private keys, client secrets, or document contents appear in any log line or audit entry", async () => {
    const serializedLogs = JSON.stringify(capturedLogs);
    const auditEntries = await testDb.db.auditEntry.findMany({
      where: { organizationId: fixture.a.organization.id },
      select: { action: true, data: true },
    });
    const serializedAudits = JSON.stringify(auditEntries);

    for (const secret of knownSecrets) {
      expect(serializedLogs).not.toContain(secret);
      expect(serializedAudits).not.toContain(secret);
    }
    for (const docText of sensitiveDocStrings) {
      expect(serializedLogs).not.toContain(docText);
      expect(serializedAudits).not.toContain(docText);
    }
    // Also sanity-check profileLibraryOf still knows our attached profile.
    expect(agentProfileIdSchema.safeParse(world.profileId).success).toBe(true);
    expect(googleOAuthItemId).toBeTruthy();
    expect(notionStaticItemId).toBeTruthy();
  });
});
