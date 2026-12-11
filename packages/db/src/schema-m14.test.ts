import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// Milestone 14's migration (ticket 01, spec section 5.1, ADR 0077): GitHub Issues, complete. The
// ticket cache gains a ticket's type (F-160), every assignee (F-164), its fields (F-159), its
// GitHub Projects' field values (F-165) and when ostra last replied "link your account" on it
// (F-162): six nullable columns and nothing else. Over a milestone 13 database with Linear, Jira and
// GitHub Issues tickets, every row reads back as it was. That the schema and the migrations agree
// is milestone 13's test's diff, which applies every migration to an empty database.

const m14Migration = "20261211100000_github_issues_complete";
const newColumns: readonly string[] = ["typeId", "typeName", "assignees", "fields", "projectFields", "commandReplyAt"];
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
  const name = `ostra_upgrade_m14_${randomBytes(6).toString("hex")}`;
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

/** The IDs a milestone 13 install holds, for writing beside them. */
type MilestoneThirteen = {
  readonly organizationId: string;
  readonly projectId: string;
  readonly boards: { readonly linear: string; readonly jira: string; readonly githubIssues: string };
  readonly connections: { readonly linear: string; readonly jira: string; readonly githubIssues: string };
};

/**
 * A milestone 13 install, written in its own schema: an organization with its GitHub App and the
 * App's installation, a Linear, a Jira and a GitHub Issues connection (through that installation),
 * a board of each, and cached tickets on each with an assignee, labels and a priority, the GitHub
 * issues with their authors.
 */
const seedMilestoneThirteen = async (url: string): Promise<MilestoneThirteen> =>
  withClient(url, async (client) => {
    const organizationId = randomUUID();
    const projectId = randomUUID();
    const [githubId, installationId, linearId, jiraId, issuesId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [organizationId]);
    await client.query(
      `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "slug", "privateKeySecretRef", "webhookSecretSecretRef", "permissions", "ownerLogin", "ownerAccountId", "updatedAt")
       VALUES ($1, $2, 'github', '5821041', 'ostra-test', 'secret:key', 'secret:hook', '{"issues": "write", "contents": "write"}', 'acme', '9001', now())`,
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
    await client.query(
      `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "credentialKind", "codeHostInstallationId", "externalWorkspaceId", "externalWorkspaceKey", "externalWorkspaceName", "name", "accessCheck", "updatedAt")
       VALUES ($1, $2, 'github_issues', '77001', 'active', 'github_installation', $3, '9001', 'acme', 'Acme', 'Acme Issues', '{"subIssues": true, "projectsRest": true}', now())`,
      [issuesId, organizationId, installationId],
    );
    await client.query(`INSERT INTO "project" ("id", "organizationId", "name", "slug", "updatedAt") VALUES ($1, $2, 'Calc', 'calc', now())`, [projectId, organizationId]);
    const statusMap = JSON.stringify({ open: "s-todo", started: "s-doing", inReview: "s-review", done: "s-done" });
    const boards = { linear: randomUUID(), jira: randomUUID(), githubIssues: randomUUID() };
    for (const [boardId, connectionId, externalId, key, validators] of [
      [boards.linear, linearId, "team-1", "CALC", null],
      [boards.jira, jiraId, "10000", "SHOP", null],
      [boards.githubIssues, issuesId, "501", "acme/calculator", JSON.stringify({ "/repos/acme/calculator/issues": 'W/"abc"' })],
    ] as const) {
      await client.query(
        `INSERT INTO "board" ("id", "organizationId", "projectId", "connectionId", "externalId", "name", "key", "statusMap", "pollCursor", "pollValidators", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, now(), $8, now())`,
        [boardId, organizationId, projectId, connectionId, externalId, key, statusMap, validators],
      );
    }
    for (const [boardId, connectionId, prefix, url] of [
      [boards.linear, linearId, "CALC-", "https://linear.app/acme/issue/CALC-"],
      [boards.jira, jiraId, "SHOP-", "https://globex.atlassian.net/browse/SHOP-"],
      [boards.githubIssues, issuesId, "acme/calculator#", "https://github.com/acme/calculator/issues/"],
    ] as const) {
      const github = connectionId === issuesId;
      for (const n of [1, 2]) {
        await client.query(
          `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "description", "statusId", "statusName", "statusCategory", "priority", "labels", "assigneeId", "assigneeName", "authorExternalId", "authorName", "authorOutside", "url", "trackerUpdatedAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'A ticket', 'Its text.', 's-todo', 'Todo', 'open', 2, '["bug"]', 'u-1', 'Ada', $8, $9, $10, $11, now(), now())`,
          [randomUUID(), organizationId, projectId, boardId, connectionId, `${prefix}issue-${String(n)}`, `${prefix}${String(n)}`, github ? "424242" : null, github ? "octocat" : null, github ? n === 2 : null, `${url}${String(n)}`],
        );
      }
    }
    return { organizationId, projectId, boards, connections: { linear: linearId, jira: jiraId, githubIssues: issuesId } };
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

describe("the milestone 14 migration", () => {
  it("F-160/c1, F-159/c1, F-164/c1, F-165/c1, F-162/c4: adds only six nullable columns to the ticket cache, with no default, and nothing copied, rewritten or dropped", async () => {
    const names = await migrationNames();
    expect(names).toContain(m14Migration);
    // After every migration milestone 13 and its fixes made.
    expect(names.indexOf(m14Migration)).toBeGreaterThan(names.indexOf("20261209310000_github_issues"));
    expect(names.indexOf(m14Migration)).toBeGreaterThan(names.indexOf("20261210400000_snapshot_agent"));
    const sql = (await migrationSql(m14Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bDELETE FROM\b|\bINSERT INTO\b|\bUPDATE\s+"|\bCREATE\b|\bALTER TYPE\b/i);
    // One statement, on the ticket cache alone.
    expect([...sql.matchAll(/ALTER TABLE\s+"(\w+)"/g)].map((match) => match[1])).toEqual(["ticket"]);
    const columns = [...sql.matchAll(/ADD COLUMN\s+"(\w+)"\s+([A-Z]+(?:\(\d+\))?)([^,;]*)/g)];
    expect(columns.map((column) => [column[1], column[2]])).toEqual([
      ["typeId", "TEXT"],
      ["typeName", "TEXT"],
      ["assignees", "JSONB"],
      ["fields", "JSONB"],
      ["projectFields", "JSONB"],
      ["commandReplyAt", "TIMESTAMP(3)"],
    ]);
    for (const column of columns) {
      expect(column[3] ?? "", `${column[1] ?? ""} is nullable, without a default`).not.toMatch(/NOT NULL|DEFAULT/i);
    }
  });

  it("F-160/c1, F-159/c1, F-164/c1, F-165/c1, F-162/c4: over a milestone 13 database with Linear, Jira and GitHub Issues tickets, every row reads back unchanged, the new columns start null, and new values insert", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m14Migration));
    const seeded = await seedMilestoneThirteen(url);
    // One query at a time on the one client.
    const read = async (client: pg.Client): Promise<readonly [Row[], Row[], Row[], Row[]]> => [
      await rowsOf(client, `SELECT * FROM "connection" ORDER BY "id"`),
      await rowsOf(client, `SELECT * FROM "code_host_installation" ORDER BY "id"`),
      await rowsOf(client, `SELECT * FROM "board" ORDER BY "id"`),
      await rowsOf(client, `SELECT * FROM "ticket" ORDER BY "id"`),
    ];
    const before = await withClient(url, read);
    expect(before[3]).toHaveLength(6);

    // Milestone 14's migration alone, so a later one's columns don't show here.
    await apply(url, [m14Migration]);

    await withClient(url, async (client) => {
      const [connections, installations, boards, tickets] = await read(client);
      expect(connections).toEqual(before[0]);
      expect(installations).toEqual(before[1]);
      expect(boards).toEqual(before[2]);
      // Every old ticket reads back as it was, with the new columns, each null.
      const without = (rows: readonly Row[]): Row[] => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !newColumns.includes(column))));
      expect(without(tickets)).toEqual(before[3]);
      for (const ticket of tickets) {
        expect(newColumns.map((column) => ticket[column]), String(ticket["key"])).toEqual(newColumns.map(() => null));
      }
      // The columns are there, nullable, with no default.
      const shape = await rowsOf(
        client,
        `SELECT column_name AS "column", data_type AS "type", is_nullable AS "nullable", column_default AS "default"
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ticket' AND column_name = ANY($1) ORDER BY column_name`,
        [[...newColumns]],
      );
      expect(shape).toEqual([
        { column: "assignees", type: "jsonb", nullable: "YES", default: null },
        { column: "commandReplyAt", type: "timestamp without time zone", nullable: "YES", default: null },
        { column: "fields", type: "jsonb", nullable: "YES", default: null },
        { column: "projectFields", type: "jsonb", nullable: "YES", default: null },
        { column: "typeId", type: "text", nullable: "YES", default: null },
        { column: "typeName", type: "text", nullable: "YES", default: null },
      ]);

      // A GitHub issue with a type, every assignee (the first still `assigneeId`), its fields, a
      // Project's fields and a reply's time inserts beside them…
      const assignees = [
        { id: "583231", name: "octocat" },
        { id: "9919", name: "hubot" },
      ];
      const fields = [
        { name: "Priority", type: "single_select", value: "High" },
        { name: "Estimate", type: "number", value: 3 },
        { name: "Due", type: "date", value: "2026-12-24" },
        { name: "Notes", type: "text", value: null, visible: false },
      ];
      const projectFields = [
        { projectNumber: 7, field: "Iteration", value: "Sprint 12" },
        { projectNumber: 7, field: "Status", value: "In progress" },
      ];
      const issueId = randomUUID();
      await client.query(
        `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "url", "assigneeId", "assigneeName", "typeId", "typeName", "assignees", "fields", "projectFields", "commandReplyAt", "trackerUpdatedAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, '9000042', 'acme/calculator#42', 'Typed', 'https://github.com/acme/calculator/issues/42', '583231', 'octocat', 'IT_kwDOABC', 'Bug', $6, $7, $8, '2026-12-11 09:30:00', now(), now())`,
        [issueId, seeded.organizationId, seeded.projectId, seeded.boards.githubIssues, seeded.connections.githubIssues, JSON.stringify(assignees), JSON.stringify(fields), JSON.stringify(projectFields)],
      );
      // …and a Jira ticket with its issue type and its one assignee.
      const jiraId = randomUUID();
      await client.query(
        `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "url", "assigneeId", "assigneeName", "typeId", "typeName", "assignees", "trackerUpdatedAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, '10042', 'SHOP-42', 'Typed', 'https://globex.atlassian.net/browse/SHOP-42', 'acc-1', 'Ada', '10001', 'Story', '[{"id": "acc-1", "name": "Ada"}]', now(), now())`,
        [jiraId, seeded.organizationId, seeded.projectId, seeded.boards.jira, seeded.connections.jira],
      );
      const written = await rowsOf(
        client,
        `SELECT "key", "assigneeId", "typeId", "typeName", "assignees", "fields", "projectFields", "commandReplyAt"::text AS "commandReplyAt" FROM "ticket" WHERE "id" = ANY($1) ORDER BY "key"`,
        [[issueId, jiraId]],
      );
      expect(written).toEqual([
        { key: "SHOP-42", assigneeId: "acc-1", typeId: "10001", typeName: "Story", assignees: [{ id: "acc-1", name: "Ada" }], fields: null, projectFields: null, commandReplyAt: null },
        { key: "acme/calculator#42", assigneeId: "583231", typeId: "IT_kwDOABC", typeName: "Bug", assignees, fields, projectFields, commandReplyAt: "2026-12-11 09:30:00" },
      ]);
      // The old rows are still as they were.
      expect(without(await rowsOf(client, `SELECT * FROM "ticket" WHERE NOT ("id" = ANY($1)) ORDER BY "id"`, [[issueId, jiraId]]))).toEqual(before[3]);
    });
  }, 120_000);
});

describe("the ticket cache's new columns, through Prisma", () => {
  /** A GitHub Issues board in organization A's open project, and a ticket on it with what's given. */
  const githubBoard = async (): Promise<{ readonly boardId: string; readonly connectionId: string }> => {
    const organizationId = fixture.a.organization.id;
    const connection = await test.db.connection.create({
      data: { organizationId, kind: "github_issues", appId: `inst-${randomUUID()}`, state: "active", credentialKind: "github_installation", externalWorkspaceId: randomUUID(), name: "Acme Issues" },
    });
    const board = await test.db.board.create({ data: { organizationId, projectId: fixture.a.openProject.id, connectionId: connection.id, externalId: randomUUID(), name: "acme/calculator", key: "acme/calculator", statusMap: {} } });
    return { boardId: board.id, connectionId: connection.id };
  };
  const ticketOn = (place: { readonly boardId: string; readonly connectionId: string }, n: number) => ({
    organizationId: fixture.a.organization.id,
    projectId: fixture.a.openProject.id,
    boardId: place.boardId,
    connectionId: place.connectionId,
    externalId: String(9_000_000 + n),
    key: `acme/calculator#${String(n)}`,
    title: "An issue",
    url: `https://github.com/acme/calculator/issues/${String(n)}`,
    trackerUpdatedAt: new Date(),
  });

  it("F-160/c1: a ticket's type reads back as written, and a ticket of a tracker without types has none", async () => {
    const place = await githubBoard();
    const typed = await test.db.ticket.create({ data: { ...ticketOn(place, 1), typeId: "IT_kwDOABC", typeName: "Bug" } });
    expect(await test.db.ticket.findUniqueOrThrow({ where: { id: typed.id }, select: { typeId: true, typeName: true } })).toEqual({ typeId: "IT_kwDOABC", typeName: "Bug" });
    const untyped = await test.db.ticket.create({ data: ticketOn(place, 2) });
    expect([untyped.typeId, untyped.typeName]).toEqual([null, null]);
    // An `untyped` event clears it.
    expect(await test.db.ticket.update({ where: { id: typed.id }, data: { typeId: null, typeName: null }, select: { typeId: true, typeName: true } })).toEqual({ typeId: null, typeName: null });
  });

  it("F-164/c1: every assignee, up to GitHub's ten, reads back in the tracker's order, the first still the ticket's assignee", async () => {
    const place = await githubBoard();
    const assignees = Array.from({ length: 10 }, (_, index) => ({ id: String(1000 + index), name: `dev-${String(index)}` }));
    const ticket = await test.db.ticket.create({ data: { ...ticketOn(place, 3), assigneeId: "1000", assigneeName: "dev-0", assignees } });
    const read = await test.db.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { assigneeId: true, assigneeName: true, assignees: true } });
    expect(read).toEqual({ assigneeId: "1000", assigneeName: "dev-0", assignees });
    expect(await test.db.ticket.count({ where: { id: ticket.id, assignees: { array_contains: [{ id: "1009", name: "dev-9" }] } } })).toBe(1);
  });

  it("F-159/c1: a ticket's fields read back as written: text, a number, an ISO date, single and multi selects, and a value the App can't see", async () => {
    const place = await githubBoard();
    const fields = [
      { name: "Priority", type: "single_select", value: "Urgent" },
      { name: "Areas", type: "multi_select", value: ["api", "web"] },
      { name: "Estimate", type: "number", value: 5 },
      { name: "Due", type: "date", value: "2026-12-24" },
      { name: "Customer", type: "text", value: "Globex" },
      { name: "Restricted", type: "text", value: null, visible: false },
    ];
    const ticket = await test.db.ticket.create({ data: { ...ticketOn(place, 4), fields } });
    expect((await test.db.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { fields: true } })).fields).toEqual(fields);
  });

  it("F-165/c1: a ticket's GitHub Project field values read back as written, per Project", async () => {
    const place = await githubBoard();
    const projectFields = [
      { projectNumber: 3, field: "Iteration", value: "Sprint 12" },
      { projectNumber: 3, field: "Status", value: "In progress" },
      { projectNumber: 8, field: "Estimate", value: 8 },
    ];
    const ticket = await test.db.ticket.create({ data: { ...ticketOn(place, 5), projectFields } });
    expect((await test.db.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { projectFields: true } })).projectFields).toEqual(projectFields);
  });

  it("F-162/c4: when ostra replied \"link your account\" on an issue is kept on its cached ticket, null until it replies", async () => {
    const place = await githubBoard();
    const ticket = await test.db.ticket.create({ data: ticketOn(place, 6) });
    expect(ticket.commandReplyAt).toBeNull();
    const repliedAt = new Date("2026-12-11T09:30:00.000Z");
    await test.db.ticket.update({ where: { id: ticket.id }, data: { commandReplyAt: repliedAt } });
    // A later read of the issue that doesn't name it leaves it as it was.
    await test.db.ticket.update({ where: { id: ticket.id }, data: { title: "Renamed", trackerUpdatedAt: new Date() } });
    expect((await test.db.ticket.findUniqueOrThrow({ where: { id: ticket.id }, select: { commandReplyAt: true } })).commandReplyAt).toEqual(repliedAt);
  });
});
