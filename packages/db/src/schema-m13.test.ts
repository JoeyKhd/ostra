import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { runPrisma } from "./dev/prisma-cli.ts";
import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// Milestone 13's migration (ticket 01, spec section 5.1, ADR 0076): GitHub Issues as a tracker. It
// adds two enum values, nullable columns on the connection, the board and the ticket cache, one
// unique index and one foreign key, and nothing else. Over a milestone 11 database with Linear,
// Jira and GitHub connections, boards and cached tickets, every row reads back as it was, and the
// per-site index holds a GitHub Issues connection to one per GitHub account.

const m13Migration = "20261209310000_github_issues";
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

const serverUrl = (): string => inject("ostraDbServerUrl");
const created: string[] = [];

const emptyDatabase = async (): Promise<string> => {
  const name = `ostra_upgrade_m13_${randomBytes(6).toString("hex")}`;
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

const enumValues = async (client: pg.Client, name: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT unnest(enum_range(NULL::"${name}"))::text AS value`)).map((row) => String(row["value"]));

/** The IDs a milestone 11 install holds, for reading them back. */
type MilestoneEleven = {
  readonly organizationId: string;
  readonly githubId: string;
  readonly installationId: string;
  readonly linearId: string;
  readonly jiraId: string;
  readonly projectId: string;
};

/**
 * A milestone 11 install, written in its own schema: an organization with its GitHub App and the
 * App's own installation linked, a Linear and a Jira connection, a board of each with cached
 * tickets, and a repo.
 */
const seedMilestoneEleven = async (url: string): Promise<MilestoneEleven> =>
  withClient(url, async (client) => {
    const organizationId = randomUUID();
    const projectId = randomUUID();
    const [githubId, linearId, jiraId, installationId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [organizationId]);
    await client.query(
      `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "slug", "privateKeySecretRef", "webhookSecretSecretRef", "permissions", "ownerLogin", "ownerAccountId", "updatedAt")
       VALUES ($1, $2, 'github', '5821041', 'ostra-test', 'secret:key', 'secret:hook', '{"issues": "read", "contents": "write"}', 'acme', '9001', now())`,
      [githubId, organizationId],
    );
    await client.query(
      `INSERT INTO "code_host_installation" ("id", "organizationId", "connectionId", "installationId", "accountId", "accountLogin", "accountKind", "updatedAt")
       VALUES ($1, $2, $3, '77001', '9001', 'acme', 'organization', now())`,
      [installationId, organizationId, githubId],
    );
    await client.query(
      `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "credentialKind", "externalWorkspaceId", "externalWorkspaceKey", "externalWorkspaceName", "name", "updatedAt")
       VALUES ($1, $2, 'linear', 'client-acme', 'active', 'app_oauth', 'ws-acme', 'acme', 'Acme', 'Acme Linear', now())`,
      [linearId, organizationId],
    );
    await client.query(
      `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "credentialKind", "externalWorkspaceId", "externalWorkspaceKey", "name", "accountEmail", "updatedAt")
       VALUES ($1, $2, 'jira', 'cloud-globex', 'active', 'service_account_token', 'cloud-globex', 'globex.atlassian.net', 'Globex Jira', 'ostra@serviceaccount.atlassian.com', now())`,
      [jiraId, organizationId],
    );
    await client.query(`INSERT INTO "project" ("id", "organizationId", "name", "slug", "updatedAt") VALUES ($1, $2, 'Calc', 'calc', now())`, [projectId, organizationId]);
    const statusMap = JSON.stringify({ open: "s-todo", started: "s-doing", inReview: "s-review", done: "s-done" });
    for (const [connectionId, externalId, key] of [
      [linearId, "team-1", "CALC"],
      [jiraId, "10000", "SHOP"],
    ] as const) {
      const boardId = randomUUID();
      await client.query(
        `INSERT INTO "board" ("id", "organizationId", "projectId", "connectionId", "externalId", "name", "key", "statusMap", "pollCursor", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, now(), now())`,
        [boardId, organizationId, projectId, connectionId, externalId, key, statusMap],
      );
      for (const n of [1, 2]) {
        await client.query(
          `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "url", "assigneeId", "assigneeName", "trackerUpdatedAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'A ticket', 'https://tracker.example/x', 'u-1', 'Ada', now(), now())`,
          [randomUUID(), organizationId, projectId, boardId, connectionId, `${key}-issue-${String(n)}`, `${key}-${String(n)}`],
        );
      }
    }
    await client.query(
      `INSERT INTO "repo" ("id", "organizationId", "projectId", "connectionId", "installationId", "fullName", "hostRepoId", "defaultBranch", "checkoutDir", "updatedAt")
       VALUES ($1, $2, $3, $4, '77001', 'acme/calculator', '501', 'main', 'calculator', now())`,
      [randomUUID(), organizationId, projectId, githubId],
    );
    return { organizationId, githubId, installationId, linearId, jiraId, projectId };
  });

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

describe("the milestone 13 migration", () => {
  it("F-154/c1: adds only: two enum values, nullable columns, one index and one foreign key, with nothing copied, rewritten or dropped", async () => {
    const names = await migrationNames();
    expect(names).toContain(m13Migration);
    expect(names.indexOf(m13Migration)).toBeGreaterThan(names.indexOf("20261205100000_slack_installation"));
    const sql = (await migrationSql(m13Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bDELETE FROM\b|\bINSERT INTO\b|\bUPDATE\s+"/i);
    expect(sql).toContain(`ALTER TYPE "ConnectionKind" ADD VALUE 'github_issues'`);
    expect(sql).toContain(`ALTER TYPE "ConnectionCredential" ADD VALUE 'github_installation'`);
    // Every new column is nullable, with no default to backfill.
    for (const column of [...sql.matchAll(/ADD COLUMN\s+"(\w+)"\s+([A-Z]+)([^,;]*)/g)]) {
      expect(column[3] ?? "", `${column[1] ?? ""} is nullable, without a default`).not.toMatch(/NOT NULL|DEFAULT/i);
    }
  });

  it("F-154/c8: a board's visibility comes after the milestone's migration, as one nullable column", async () => {
    const visibility = "20261210000000_board_visibility";
    const names = await migrationNames();
    expect(names.indexOf(visibility)).toBeGreaterThan(names.indexOf(m13Migration));
    const sql = (await migrationSql(visibility)).replace(/--.*$/gm, "");
    expect(sql.trim()).toBe(`ALTER TABLE "board" ADD COLUMN     "visibility" TEXT;`);
  });

  it("applies on an empty database, and the schema then has nothing of milestone 13 left to migrate", async () => {
    const url = await emptyDatabase();
    await apply(url, await migrationNames());
    // The only statements `migrate diff` holds re-create three older partial indexes whose `IN`
    // lists Postgres keeps as `= ANY (ARRAY[...])`: noise from milestones 1 to 6, as milestone 11's test says.
    const diff = await runPrisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], { databaseUrl: url });
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    const indexes = new Set(statements.map((line) => /INDEX "([^"]+)"/.exec(line)?.[1] ?? line));
    expect([...indexes].sort()).toEqual(["event_turn_boundary", "session_one_active_per_task", "task_one_active_code_task_per_ticket"]);
  }, 120_000);

  it("F-154/c1: over a milestone 11 database every row reads back unchanged, the new values insert, the new columns start null, and one GitHub account holds one GitHub Issues connection", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m13Migration));
    const seeded = await seedMilestoneEleven(url);
    const read = (client: pg.Client) =>
      Promise.all([
        rowsOf(client, `SELECT * FROM "connection" ORDER BY "id"`),
        rowsOf(client, `SELECT * FROM "code_host_installation" ORDER BY "id"`),
        rowsOf(client, `SELECT * FROM "board" ORDER BY "id"`),
        rowsOf(client, `SELECT * FROM "ticket" ORDER BY "id"`),
        rowsOf(client, `SELECT * FROM "repo" ORDER BY "id"`),
      ]);
    const before = await withClient(url, read);

    await apply(url, names.filter((name) => name >= m13Migration));

    await withClient(url, async (client) => {
      const after = await read(client);
      // Every old row reads back as it was, with the new columns, each null.
      const [connections, installations, boards, tickets, repos] = after;
      const without = (rows: readonly Row[], columns: readonly string[]): Row[] =>
        rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !columns.includes(column))));
      expect(without(connections, ["codeHostInstallationId"])).toEqual(before[0]);
      expect(installations).toEqual(before[1]);
      expect(without(boards, ["pollValidators", "visibility"])).toEqual(before[2]);
      // Milestone 14's columns come with the later migrations applied here (its own test checks them).
      expect(without(tickets, ["authorExternalId", "authorName", "authorOutside", "typeId", "typeName", "assignees", "fields", "projectFields", "commandReplyAt"])).toEqual(before[3]);
      expect(repos).toEqual(before[4]);
      expect(connections.map((row) => row["codeHostInstallationId"])).toEqual(connections.map(() => null));
      expect(boards.map((row) => [row["pollValidators"], row["visibility"]])).toEqual(boards.map(() => [null, null]));
      expect(tickets.map((row) => [row["authorExternalId"], row["authorName"], row["authorOutside"]])).toEqual(tickets.map(() => [null, null, null]));
      expect(await enumValues(client, "ConnectionKind")).toEqual(["github", "linear", "jira", "github_issues"]);
      expect(await enumValues(client, "ConnectionCredential")).toContain("github_installation");

      // A GitHub Issues connection on the App's installation inserts, naming it, with no secret.
      const issuesId = randomUUID();
      const insertIssues = (id: string, appId: string) =>
        client.query(
          `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "credentialKind", "codeHostInstallationId", "externalWorkspaceId", "externalWorkspaceKey", "name", "updatedAt")
           VALUES ($1, $2, 'github_issues', $3, 'active', 'github_installation', $4, '9001', 'acme', 'Acme Issues', now())`,
          [id, seeded.organizationId, appId, seeded.installationId],
        );
      await insertIssues(issuesId, "77001");
      const board = randomUUID();
      await client.query(
        `INSERT INTO "board" ("id", "organizationId", "projectId", "connectionId", "externalId", "name", "key", "statusMap", "pollValidators", "updatedAt")
         VALUES ($1, $2, $3, $4, '501', 'acme/calculator', 'acme/calculator', '{}', '{"/repos/acme/calculator/issues?since=x": "W/\\"etag\\""}', now())`,
        [board, seeded.organizationId, seeded.projectId, issuesId],
      );
      await client.query(
        `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "url", "authorExternalId", "authorName", "authorOutside", "trackerUpdatedAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, '9000042', 'acme/calculator#42', 'From outside', 'https://github.com/acme/calculator/issues/42', '424242', 'stranger', true, now(), now())`,
        [randomUUID(), seeded.organizationId, seeded.projectId, board, issuesId],
      );
      // A second GitHub Issues connection to the same account is refused while the first isn't revoked…
      await expect(insertIssues(randomUUID(), "77002")).rejects.toThrow(/connection_one_site_per_organization/);
      await client.query(`UPDATE "connection" SET "state" = 'failed' WHERE "id" = $1`, [issuesId]);
      await expect(insertIssues(randomUUID(), "77002")).rejects.toThrow(/connection_one_site_per_organization/);
      // …and allowed once it is, the revoked row giving its app ID back.
      await client.query(`UPDATE "connection" SET "state" = 'revoked', "appId" = 'revoked:' || "id" WHERE "id" = $1`, [issuesId]);
      await insertIssues(randomUUID(), "77001");
      // The installation it reads through can't be deleted from under it, even with no repo on it.
      await client.query(`DELETE FROM "repo" WHERE "organizationId" = $1`, [seeded.organizationId]);
      await expect(client.query(`DELETE FROM "code_host_installation" WHERE "id" = $1`, [seeded.installationId])).rejects.toThrow(/connection_codeHostInstallationId_organizationId_fkey/);
      // Nor can it name another organization's installation.
      const otherOrganization = randomUUID();
      await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Globex', 'globex', now())`, [otherOrganization]);
      await expect(
        client.query(
          `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "credentialKind", "codeHostInstallationId", "externalWorkspaceId", "name", "updatedAt")
           VALUES ($1, $2, 'github_issues', '77001', 'active', 'github_installation', $3, '9001', 'Acme Issues', now())`,
          [randomUUID(), otherOrganization, seeded.installationId],
        ),
      ).rejects.toThrow(/connection_codeHostInstallationId_organizationId_fkey/);
    });
  }, 120_000);
});

describe("GitHub Issues' columns, through Prisma", () => {
  it("F-154/c1: a GitHub Issues connection, its board's validators and a ticket's author read back as written, with no secret column set", async () => {
    const organizationId = fixture.a.organization.id;
    const github = await test.db.connection.create({ data: { organizationId, kind: "github", appId: `gh-${randomUUID()}`, slug: "ostra-test" } });
    const installation = await test.db.codeHostInstallation.create({
      data: { organizationId, connectionId: github.id, installationId: "88001", accountId: `acct-${randomUUID()}`, accountLogin: "acme", accountKind: "organization" },
    });
    const issues = await test.db.connection.create({
      data: {
        organizationId,
        kind: "github_issues",
        appId: installation.installationId,
        state: "active",
        credentialKind: "github_installation",
        codeHostInstallationId: installation.id,
        externalWorkspaceId: installation.accountId,
        externalWorkspaceKey: "acme",
        name: "Acme Issues",
        accessCheck: { subIssues: true, projectsRest: false },
      },
      include: { codeHostInstallation: true },
    });
    expect(issues.codeHostInstallation?.installationId).toBe("88001");
    expect([issues.privateKeySecretRef, issues.webhookSecretSecretRef, issues.clientSecretSecretRef, issues.accessTokenSecretRef, issues.refreshTokenSecretRef]).toEqual([null, null, null, null, null]);
    const board = await test.db.board.create({
      data: { organizationId, projectId: fixture.a.openProject.id, connectionId: issues.id, externalId: "501", name: "acme/calculator", key: "acme/calculator", statusMap: {}, pollValidators: { "/repos/acme/calculator/issues": 'W/"abc"' } },
    });
    expect(board.pollValidators).toEqual({ "/repos/acme/calculator/issues": 'W/"abc"' });
    const ticket = await test.db.ticket.create({
      data: {
        organizationId,
        projectId: fixture.a.openProject.id,
        boardId: board.id,
        connectionId: issues.id,
        externalId: "9000042",
        key: "acme/calculator#42",
        title: "From outside",
        url: "https://github.com/acme/calculator/issues/42",
        trackerUpdatedAt: new Date(),
        authorExternalId: "424242",
        authorName: "stranger",
        authorOutside: true,
      },
    });
    expect(ticket).toMatchObject({ authorExternalId: "424242", authorName: "stranger", authorOutside: true });
    // The installation's connections, by the named relation.
    expect((await test.db.codeHostInstallation.findUniqueOrThrow({ where: { id: installation.id }, include: { issuesConnections: true } })).issuesConnections.map((row) => row.id)).toEqual([issues.id]);
  });
});
