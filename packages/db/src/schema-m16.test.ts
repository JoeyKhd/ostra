import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { runPrisma } from "./dev/prisma-cli.ts";
import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { buildIsolationRows, isolationModelNames, isolationProjectModels } from "./testing/isolation-models.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// Milestone 16 (ticket 01, spec section 5.1, ADR 0079): Connectors gallery, OAuth broker for
// remote MCP servers, team/per-client project scoping, and linked docs (F-173..F-179).
// Additive only: two enum values, four enums, columns on `library_item` and `message_file`, and
// four new tables (`library_item_project`, `oauth_client_registration`, `oauth_grant`,
// `oauth_attempt`). No existing row is rewritten, nothing is dropped or renamed, and zero
// plaintext token or secret columns exist anywhere in the new models.

const m16Migration = "20261211300000_connectors_and_oauth";
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "prisma", "migrations");
const migrationSql = (name: string): Promise<string> => readFile(path.join(migrationsDir, name, "migration.sql"), "utf8");
const migrationNames = async (): Promise<string[]> =>
  (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

const withClient = async <T,>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

type Row = Record<string, unknown>;
const rowsOf = async (client: pg.Client, sql: string, values: readonly unknown[] = []): Promise<Row[]> => (await client.query<Row>(sql, [...values])).rows;

const columnsOf = async (client: pg.Client, table: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).map((row) =>
    String(row["column_name"]),
  );

const enumValues = async (client: pg.Client, name: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT unnest(enum_range(NULL::"${name}"))::text AS value`)).map((row) => String(row["value"]));

const serverUrl = (): string => inject("ostraDbServerUrl");
const created: string[] = [];

const emptyDatabase = async (): Promise<string> => {
  const name = `ostra_upgrade_m16_${randomBytes(6).toString("hex")}`;
  await withClient(serverUrl(), (client) => client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`));
  created.push(name);
  const url = new URL(serverUrl());
  url.pathname = `/${name}`;
  return url.toString();
};

const apply = async (url: string, names: readonly string[]): Promise<void> => {
  await withClient(url, async (client) => {
    for (const name of names) {
      await client.query(await migrationSql(name));
    }
  });
};

let test: TestDatabase;
let fixture: IsolationFixture;

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
}, 120_000);

afterAll(async () => {
  await test.dispose();
  for (const name of created) {
    await withClient(serverUrl(), (client) => client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`));
  }
});

describe("the milestone 16 connectors & OAuth migration", () => {
  it("F-173/c3, F-174/c3, F-179/c1: additive only, comes after m15, has zero prisma migrate diff drift, and has zero plaintext token or secret columns", async () => {
    const names = await migrationNames();
    expect(names).toContain(m16Migration);
    expect(names.indexOf(m16Migration)).toBeGreaterThan(names.indexOf("20261211200000_slack_two_way"));
    const sql = (await migrationSql(m16Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bDELETE FROM\b|\bINSERT INTO\b|\bUPDATE\s+"/i);
    expect(sql).toContain(`ALTER TYPE "LibraryItemSourceKind" ADD VALUE 'gallery'`);
    expect(sql).toContain(`ALTER TYPE "MessageFileOrigin" ADD VALUE 'linked_doc'`);
    for (const table of ["library_item_project", "oauth_client_registration", "oauth_grant", "oauth_attempt"]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }

    const url = await emptyDatabase();
    await apply(url, names);

    // Zero schema drift vs prisma/schema.prisma for all M16 objects.
    const diff = await runPrisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], { databaseUrl: url });
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    expect(
      statements.some((line) =>
        /library_item_project|oauth_client_registration|oauth_grant|oauth_attempt|ConnectorProjectScope|ConnectorHealthState|OAuthClientRegistrationMode|OAuthApplicationType|gallerySlug|sourceConnectorId/.test(
          line,
        ),
      ),
    ).toBe(false);

    // Zero plaintext token or secret columns anywhere in the new models: only *SecretRef (plus `tokenEndpoint`).
    await withClient(url, async (client) => {
      expect(await enumValues(client, "LibraryItemSourceKind")).toEqual(["github", "well_known", "registry", "gallery"]);
      expect(await enumValues(client, "MessageFileOrigin")).toEqual(expect.arrayContaining(["member", "ticket", "linked_doc"]));
      expect(await enumValues(client, "ConnectorProjectScope")).toEqual(["all", "selected"]);
      expect(await enumValues(client, "ConnectorHealthState")).toEqual(["active", "needs_reauth", "tools_changed", "disconnected"]);

      const regCols = await columnsOf(client, "oauth_client_registration");
      expect(regCols.filter((c) => /token|secret/i.test(c))).toEqual(["clientSecretRef"]);

      const grantCols = await columnsOf(client, "oauth_grant");
      expect(grantCols.filter((c) => /token|secret/i.test(c)).sort()).toEqual(["accessTokenSecretRef", "refreshTokenSecretRef", "tokenEndpoint"]);

      const attemptCols = await columnsOf(client, "oauth_attempt");
      expect(attemptCols.filter((c) => /token|secret|verifier/i.test(c))).toEqual(["codeVerifierSecretRef"]);

      const projectCols = await columnsOf(client, "library_item_project");
      expect(projectCols.filter((c) => /token|secret/i.test(c))).toEqual([]);
    });
  }, 120_000);

  it("F-173/c3, F-173/c4, F-175/c1: over a pre-m16 database with existing LibraryItem and MessageFile rows, existing rows read back unchanged and multiple named gallery items of the same gallerySlug insert cleanly", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m16Migration));

    const organizationId = randomUUID();
    const projectId = randomUUID();
    const userId = randomUUID();
    const memberId = randomUUID();
    const existingItemId = randomUUID();
    const existingFileId = randomUUID();

    await withClient(url, async (client) => {
      await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [organizationId]);
      await client.query(`INSERT INTO "project" ("id", "organizationId", "name", "slug", "updatedAt") VALUES ($1, $2, 'Calc', 'calc', now())`, [projectId, organizationId]);
      await client.query(`INSERT INTO "user" ("id", "name", "email", "username", "updatedAt") VALUES ($1, 'Admin', 'admin@acme.test', 'admin', now())`, [userId]);
      await client.query(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, 'admin', now())`, [memberId, organizationId, userId]);
      await client.query(
        `INSERT INTO "library_item" ("id", "organizationId", "kind", "name", "sourceKind", "source", "installedByMemberId", "updatedAt")
         VALUES ($1, $2, 'mcp_server', 'existing-mcp', 'registry', '{"kind":"registry","url":"https://mcp.example.test"}', $3, now())`,
        [existingItemId, organizationId, memberId],
      );
      await client.query(
        `INSERT INTO "message_file" ("id", "organizationId", "projectId", "memberId", "origin", "state", "name", "kind", "contentType", "size")
         VALUES ($1, $2, $3, $4, 'member', 'uploaded', 'spec.md', 'text', 'text/markdown', 128)`,
        [existingFileId, organizationId, projectId, memberId],
      );
    });

    const beforeItem = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "library_item" WHERE "id" = $1`, [existingItemId]));
    const beforeFile = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "message_file" WHERE "id" = $1`, [existingFileId]));

    await apply(url, [m16Migration]);

    await withClient(url, async (client) => {
      const afterItem = await rowsOf(client, `SELECT * FROM "library_item" WHERE "id" = $1`, [existingItemId]);
      const afterFile = await rowsOf(client, `SELECT * FROM "message_file" WHERE "id" = $1`, [existingFileId]);

      const itemRow = afterItem[0];
      const origItem = beforeItem[0];
      expect(itemRow).toBeDefined();
      expect(origItem).toBeDefined();
      if (itemRow !== undefined && origItem !== undefined) {
        for (const [key, value] of Object.entries(origItem)) {
          expect(itemRow[key], `library_item.${key}`).toEqual(value);
        }
        expect(itemRow["gallerySlug"]).toBeNull();
        expect(itemRow["projectScope"]).toBe("all");
        expect(itemRow["healthState"]).toBe("active");
        expect(itemRow["writeEnabled"]).toBe(false);
        expect(itemRow["externalIdentity"]).toBeNull();
        expect(itemRow["toolListHash"]).toBeNull();
        expect(itemRow["pendingToolNames"]).toBeNull();
        expect(itemRow["pendingToolListHash"]).toBeNull();
        expect(itemRow["lastHealthCheckAt"]).toBeNull();
        expect(itemRow["lastErrorCode"]).toBeNull();
      }

      const fileRow = afterFile[0];
      const origFile = beforeFile[0];
      expect(fileRow).toBeDefined();
      expect(origFile).toBeDefined();
      if (fileRow !== undefined && origFile !== undefined) {
        for (const [key, value] of Object.entries(origFile)) {
          expect(fileRow[key], `message_file.${key}`).toEqual(value);
        }
        expect(fileRow["sourceConnectorId"]).toBeNull();
        expect(fileRow["docUrlHash"]).toBeNull();
        expect(fileRow["docTitle"]).toBeNull();
        expect(fileRow["docTruncated"]).toBe(false);
      }

      // Multiple named gallery items with the same gallerySlug insert cleanly in one organization.
      const notionAcme = randomUUID();
      const notionGlobex = randomUUID();
      await client.query(
        `INSERT INTO "library_item" ("id", "organizationId", "kind", "name", "sourceKind", "source", "gallerySlug", "projectScope", "writeEnabled", "installedByMemberId", "updatedAt")
         VALUES
           ($1, $3, 'mcp_server', 'notion-acme', 'gallery', '{"kind":"gallery","slug":"notion"}', 'notion', 'selected', false, $4, now()),
           ($2, $3, 'mcp_server', 'notion-globex', 'gallery', '{"kind":"gallery","slug":"notion"}', 'notion', 'selected', false, $4, now())`,
        [notionAcme, notionGlobex, organizationId, memberId],
      );
      expect(
        await rowsOf(client, `SELECT "name", "gallerySlug", "projectScope"::text AS "projectScope" FROM "library_item" WHERE "gallerySlug" = 'notion' ORDER BY "name"`),
      ).toEqual([
        { name: "notion-acme", gallerySlug: "notion", projectScope: "selected" },
        { name: "notion-globex", gallerySlug: "notion", projectScope: "selected" },
      ]);
    });
  }, 120_000);
});

describe("milestone 16 connectors, OAuth, project scoping & linked docs through Prisma", () => {
  const newConnector = (organizationId: string, memberId: string, name: string, gallerySlug = "notion") =>
    test.db.libraryItem.create({
      data: {
        organizationId,
        kind: "mcp_server",
        name,
        sourceKind: "gallery",
        source: { kind: "gallery", slug: gallerySlug },
        gallerySlug,
        projectScope: "selected",
        readOnly: true,
        writeEnabled: false,
        externalIdentity: { workspaceName: `${name} workspace` },
        toolListHash: randomBytes(32).toString("hex"),
        installedByMemberId: memberId,
      },
    });

  it("F-174/c3, F-174/c4, F-175/c1, F-179/c1, F-179/c3: enforces composite cross-org FKs, unique issuer registrations, single grant per item, and tool-list rug-pull fields", async () => {
    const { a, b } = fixture;
    const itemA = await newConnector(a.organization.id, a.admin.id, `notion-a-${randomBytes(3).toString("hex")}`);
    const itemB = await newConnector(b.organization.id, b.admin.id, `notion-b-${randomBytes(3).toString("hex")}`);

    // LibraryItemProject: valid binding succeeds; cross-org item or project fails.
    await test.db.libraryItemProject.create({
      data: { organizationId: a.organization.id, itemId: itemA.id, projectId: a.openProject.id, addedByMemberId: a.admin.id },
    });
    await expect(
      test.db.libraryItemProject.create({
        data: { organizationId: a.organization.id, itemId: itemB.id, projectId: a.openProject.id, addedByMemberId: a.admin.id },
      }),
    ).rejects.toThrow(/library_item_project_itemId_organizationId_fkey/);
    await expect(
      test.db.libraryItemProject.create({
        data: { organizationId: a.organization.id, itemId: itemA.id, projectId: b.project.id, addedByMemberId: a.admin.id },
      }),
    ).rejects.toThrow(/library_item_project_projectId_organizationId_fkey/);

    // OAuthClientRegistration: unique per (organizationId, issuer, registrationMode).
    const issuer = `https://mcp-auth-${randomBytes(3).toString("hex")}.example.test`;
    const regA = await test.db.oAuthClientRegistration.create({
      data: { organizationId: a.organization.id, issuer, clientId: "client-a", clientSecretRef: "builtin:cs-a", registrationMode: "dcr", applicationType: "web" },
    });
    const regB = await test.db.oAuthClientRegistration.create({
      data: { organizationId: b.organization.id, issuer, clientId: "client-b", registrationMode: "dcr", applicationType: "web" },
    });
    await expect(
      test.db.oAuthClientRegistration.create({
        data: { organizationId: a.organization.id, issuer, clientId: "client-dup", registrationMode: "dcr", applicationType: "web" },
      }),
    ).rejects.toThrow(/oauth_client_registration_organizationId_issuer_registratio_key/);

    // OAuthGrant: valid grant succeeds; cross-org clientRegistration or item fails; deleting referenced registration is restricted.
    const grantA = await test.db.oAuthGrant.create({
      data: {
        organizationId: a.organization.id,
        itemId: itemA.id,
        issuer,
        resource: "https://mcp.notion.com/mcp",
        authorizationEndpoint: `${issuer}/authorize`,
        tokenEndpoint: `${issuer}/token`,
        revocationEndpoint: `${issuer}/revoke`,
        clientRegistrationId: regA.id,
        accessTokenSecretRef: "builtin:at-a",
        refreshTokenSecretRef: "builtin:rt-a",
        scopesGranted: ["read"],
        scopesNeeded: [],
        authorizedByMemberId: a.admin.id,
      },
    });
    expect(grantA.itemId).toBe(itemA.id);
    await expect(test.db.oAuthClientRegistration.delete({ where: { id: regA.id } })).rejects.toThrow(/oauth_grant_clientRegistrationId_organizationId_fkey/);
    await expect(
      test.db.oAuthGrant.create({
        data: {
          organizationId: a.organization.id,
          itemId: itemB.id,
          issuer,
          resource: "https://mcp.notion.com/mcp",
          authorizationEndpoint: `${issuer}/authorize`,
          tokenEndpoint: `${issuer}/token`,
          clientRegistrationId: regA.id,
          accessTokenSecretRef: "builtin:at-x",
          authorizedByMemberId: a.admin.id,
        },
      }),
    ).rejects.toThrow(/oauth_grant_itemId_organizationId_fkey/);
    const itemA2 = await newConnector(a.organization.id, a.admin.id, `notion-a2-${randomBytes(3).toString("hex")}`);
    await expect(
      test.db.oAuthGrant.create({
        data: {
          organizationId: a.organization.id,
          itemId: itemA2.id,
          issuer,
          resource: "https://mcp.notion.com/mcp",
          authorizationEndpoint: `${issuer}/authorize`,
          tokenEndpoint: `${issuer}/token`,
          clientRegistrationId: regB.id,
          accessTokenSecretRef: "builtin:at-cross",
          authorizedByMemberId: a.admin.id,
        },
      }),
    ).rejects.toThrow(/oauth_grant_clientRegistrationId_organizationId_fkey/);

    // OAuthAttempt: enforces unique stateHash and cross-org member/item composite FKs.
    const stateHash = randomBytes(32).toString("hex");
    await test.db.oAuthAttempt.create({
      data: {
        organizationId: a.organization.id,
        itemId: itemA.id,
        memberId: a.admin.id,
        stateHash,
        codeVerifierSecretRef: "builtin:pkce-a",
        issuer,
        resource: "https://mcp.notion.com/mcp",
        redirectUri: "https://ostra.example.test/api/oauth/mcp/callback",
        scopesRequested: ["read"],
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    await expect(
      test.db.oAuthAttempt.create({
        data: {
          organizationId: a.organization.id,
          memberId: a.admin.id,
          stateHash,
          codeVerifierSecretRef: "builtin:pkce-dup",
          issuer,
          resource: "https://mcp.notion.com/mcp",
          redirectUri: "https://ostra.example.test/api/oauth/mcp/callback",
          expiresAt: new Date(Date.now() + 600_000),
        },
      }),
    ).rejects.toThrow(/oauth_attempt_stateHash_key/);
    await expect(
      test.db.oAuthAttempt.create({
        data: {
          organizationId: a.organization.id,
          memberId: b.admin.id,
          stateHash: randomBytes(32).toString("hex"),
          codeVerifierSecretRef: "builtin:pkce-cross",
          issuer,
          resource: "https://mcp.notion.com/mcp",
          redirectUri: "https://ostra.example.test/api/oauth/mcp/callback",
          expiresAt: new Date(Date.now() + 600_000),
        },
      }),
    ).rejects.toThrow(/oauth_attempt_memberId_organizationId_fkey/);

    // Tool-list rug-pull and health transitions round-trip cleanly on LibraryItem.
    const pendingHash = randomBytes(32).toString("hex");
    const updated = await test.db.libraryItem.update({
      where: { id: itemA.id },
      data: {
        healthState: "tools_changed",
        pendingToolNames: { added: ["notion-delete-page"], removed: [], changed: [] },
        pendingToolListHash: pendingHash,
        lastHealthCheckAt: new Date("2026-12-11T12:00:00.000Z"),
        lastErrorCode: null,
      },
    });
    expect(updated).toMatchObject({ healthState: "tools_changed", pendingToolListHash: pendingHash });
  });

  it("F-178/c3: MessageFile stores linked_doc metadata with composite FK to LibraryItem that sets sourceConnectorId null on delete without touching organizationId", async () => {
    const { a, b } = fixture;
    const itemA = await newConnector(a.organization.id, a.admin.id, `gdocs-a-${randomBytes(3).toString("hex")}`, "google-docs");
    const itemB = await newConnector(b.organization.id, b.admin.id, `gdocs-b-${randomBytes(3).toString("hex")}`, "google-docs");
    const task = await test.db.task.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        kind: "code",
        source: "prompt",
        title: "Read linked doc",
        prompt: "Check the doc",
        branchName: `ostra/${randomBytes(4).toString("hex")}-doc`,
      },
    });

    // Cross-org sourceConnectorId is refused.
    await expect(
      test.db.messageFile.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          taskId: task.id,
          origin: "linked_doc",
          state: "sent",
          eventSeq: 1,
          position: 0,
          sentAt: new Date(),
          name: "design-spec.md",
          boxPath: "docs/design-spec.md",
          kind: "text",
          contentType: "text/markdown",
          size: 4096,
          sourceConnectorId: itemB.id,
          docUrlHash: randomBytes(32).toString("hex"),
          docTitle: "Design spec",
          docTruncated: true,
        },
      }),
    ).rejects.toThrow(/message_file_sourceConnectorId_organizationId_fkey/);

    const doc = await test.db.messageFile.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        taskId: task.id,
        origin: "linked_doc",
        state: "sent",
        eventSeq: 1,
        position: 0,
        sentAt: new Date(),
        name: "design-spec.md",
        boxPath: "docs/design-spec.md",
        kind: "text",
        contentType: "text/markdown",
        size: 4096,
        sourceConnectorId: itemA.id,
        docUrlHash: randomBytes(32).toString("hex"),
        docTitle: "Design spec",
        docTruncated: true,
      },
    });
    expect(doc).toMatchObject({ origin: "linked_doc", sourceConnectorId: itemA.id, docTitle: "Design spec", docTruncated: true });

    // Deleting the connector clears sourceConnectorId via column-specific ON DELETE SET NULL without failing NOT NULL on organizationId.
    await test.db.libraryItem.delete({ where: { id: itemA.id } });
    const afterDelete = await test.db.messageFile.findUniqueOrThrow({ where: { id: doc.id }, select: { organizationId: true, sourceConnectorId: true } });
    expect(afterDelete).toEqual({ organizationId: a.organization.id, sourceConnectorId: null });
  });

  it("F-175/c1: isolation suite covers LibraryItemProject, OAuthClientRegistration, OAuthGrant, and OAuthAttempt across two organizations", async () => {
    const models = ["LibraryItemProject", "OAuthClientRegistration", "OAuthGrant", "OAuthAttempt"] as const;
    for (const model of models) {
      expect(isolationModelNames()).toContain(model);
    }
    expect(isolationProjectModels.has("LibraryItemProject")).toBe(true);
    expect(isolationProjectModels.has("OAuthClientRegistration")).toBe(false);
    expect(isolationProjectModels.has("OAuthGrant")).toBe(false);
    expect(isolationProjectModels.has("OAuthAttempt")).toBe(false);

    const { a, b } = fixture;
    const rowsA = await buildIsolationRows(test.db, { organizationId: a.organization.id, memberId: a.admin.id, userId: a.admin.userId }, [a.openProject.id, a.restrictedProject.id]);
    const rowsB = await buildIsolationRows(test.db, { organizationId: b.organization.id, memberId: b.admin.id, userId: b.admin.userId }, [b.project.id]);
    for (const model of models) {
      expect(rowsA.get(a.openProject.id)?.get(model), `A-open:${model}`).toBeDefined();
      expect(rowsA.get(a.restrictedProject.id)?.get(model), `A-restricted:${model}`).toBeDefined();
      expect(rowsB.get(b.project.id)?.get(model), `B:${model}`).toBeDefined();
    }
  });
});
