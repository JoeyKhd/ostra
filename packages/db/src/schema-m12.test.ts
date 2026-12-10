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
import type { IsolationModelName } from "./testing/isolation-models.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// Milestone 12 (F-018, ADR 0062, ticket 01): Claude Code and members' own Claude subscriptions.
// Additive: seven enums, three enum values (a needs-you reason and protocol minor 11's two
// commands), columns that are null or have a default, and five tables.
// It applies over a milestone 11 install, whose every row reads the same after it, with every
// profile paid by a key, every switch on and every subscription reference null. The turns held at a
// usage limit have their own table, since the budget gate reads `held_turn.budgetId` as always set.

const m12Migration = "20261209300000_claude_code";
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
  const name = `ostra_m12_${randomBytes(6).toString("hex")}`;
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

const columnsOf = async (client: pg.Client, table: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).map((row) =>
    String(row["column_name"]),
  );

const enumValues = async (client: pg.Client, name: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT unnest(enum_range(NULL::"${name}"))::text AS value`)).map((row) => String(row["value"]));

/** A row as it was before, read again after: only the columns it had then. */
const narrowed = (rows: readonly Row[], before: readonly Row[]): Row[] =>
  rows.map((row, index) => Object.fromEntries(Object.keys(before[index] ?? {}).map((key) => [key, row[key]])));

/** A milestone 11 world: two members, a project, a profile, a task with a session, a turn and a held turn, a runner, settings. */
const seedMilestone11 = async (client: pg.Client) => {
  const ids = {
    organization: randomUUID(),
    otherOrganization: randomUUID(),
    sam: randomUUID(),
    ana: randomUUID(),
    project: randomUUID(),
    profile: randomUUID(),
    task: randomUUID(),
    session: randomUUID(),
    turn: randomUUID(),
    budget: randomUUID(),
    held: randomUUID(),
    runner: randomUUID(),
  };
  await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Calc', 'calc', now()), ($2, 'Other', 'other', now())`, [ids.organization, ids.otherOrganization]);
  for (const [memberId, name] of [
    [ids.sam, "sam"],
    [ids.ana, "ana"],
  ] as const) {
    const userId = randomUUID();
    await client.query(`INSERT INTO "user" ("id", "name", "email", "username", "updatedAt") VALUES ($1, $2, $3, $2, now())`, [userId, name, `${name}@acme.test`]);
    await client.query(`INSERT INTO "member" ("id", "organizationId", "userId", "createdAt") VALUES ($1, $2, $3, now())`, [memberId, ids.organization, userId]);
  }
  await client.query(`INSERT INTO "project" ("id", "organizationId", "name", "slug", "updatedAt") VALUES ($1, $2, 'Calc', 'calc', now())`, [ids.project, ids.organization]);
  await client.query(`INSERT INTO "agent_profile" ("id", "organizationId", "name", "adapter", "builtIn", "effort", "updatedAt") VALUES ($1, $2, 'OpenCode', 'opencode', true, 'high', now())`, [
    ids.profile,
    ids.organization,
  ]);
  await client.query(`INSERT INTO "organization_setting" ("organizationId", "publicPreviewLinks", "updatedAt") VALUES ($1, true, now())`, [ids.organization]);
  await client.query(
    `INSERT INTO "task" ("id", "organizationId", "projectId", "kind", "source", "title", "prompt", "branchName", "agentProfileId", "creatorMemberId", "updatedAt") VALUES ($1, $2, $3, 'code', 'prompt', 'Add docs', 'Add docs', 'ostra/add-docs', $4, $5, now())`,
    [ids.task, ids.organization, ids.project, ids.profile, ids.sam],
  );
  await client.query(
    `INSERT INTO "session" ("id", "organizationId", "projectId", "taskId", "agentProfileId", "origin", "state", "outcome", "inputTokens", "updatedAt") VALUES ($1, $2, $3, $4, $5, 'new', 'ended', 'with_changes', 1200, now())`,
    [ids.session, ids.organization, ids.project, ids.task, ids.profile],
  );
  await client.query(`INSERT INTO "turn" ("id", "organizationId", "projectId", "taskId", "sessionId", "ordinal", "startSeq", "outputTokens", "spentMicroUsd") VALUES ($1, $2, $3, $4, $5, 1, 1, 900, 4200)`, [
    ids.turn,
    ids.organization,
    ids.project,
    ids.task,
    ids.session,
  ]);
  await client.query(`INSERT INTO "budget" ("id", "organizationId", "projectId", "monthlyMicroUsd", "updatedAt") VALUES ($1, $2, $3, 50000000, now())`, [ids.budget, ids.organization, ids.project]);
  await client.query(`INSERT INTO "held_turn" ("id", "organizationId", "projectId", "taskId", "origin", "budgetId", "pendingMessageSeq") VALUES ($1, $2, $3, $4, 'message', $5, 7)`, [
    ids.held,
    ids.organization,
    ids.project,
    ids.task,
    ids.budget,
  ]);
  await client.query(
    `INSERT INTO "runner" ("id", "organizationId", "kind", "ownerMemberId", "name", "publicKey", "executor", "capacity", "labels", "version", "state", "minor", "updatedAt") VALUES ($1, $2, 'personal', $3, 'laptop', $4, 'host', 1, '{}', '0.11.0', 'online', 10, now())`,
    [ids.runner, ids.organization, ids.sam, randomBytes(32).toString("base64url")],
  );
  return ids;
};

const tables = ["agent_profile", "organization_setting", "task", "session", "turn", "held_turn", "runner", "member", "project"] as const;
const emptySnapshot: Record<(typeof tables)[number], Row[]> = { agent_profile: [], organization_setting: [], task: [], session: [], turn: [], held_turn: [], runner: [], member: [], project: [] };

const snapshot = async (client: pg.Client): Promise<Record<(typeof tables)[number], Row[]>> => {
  const read: Partial<Record<(typeof tables)[number], Row[]>> = {};
  for (const table of tables) {
    read[table] = await rowsOf(client, `SELECT * FROM "${table}" ORDER BY "${table === "organization_setting" ? "organizationId" : "id"}"`);
  }
  return { ...emptySnapshot, ...read };
};

describe("the milestone 12 migration (F-018)", () => {
  it("F-018: the milestone 12 migration adds only: enums, enum values, columns and tables, with no DROP, no backfill and nothing renamed", async () => {
    const names = await migrationNames();
    expect(names).toContain(m12Migration);
    expect(names.indexOf(m12Migration)).toBeGreaterThan(names.indexOf("20261205100000_slack_installation"));
    const sql = (await migrationSql(m12Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bRENAME\b|ALTER COLUMN|DROP COLUMN|DROP TABLE|DROP TYPE|DROP INDEX|DROP CONSTRAINT|\bDELETE FROM\b|\bINSERT INTO\b|UPDATE\s+"/i);
    expect(sql).toContain(`ALTER TYPE "NeedsYouReason" ADD VALUE 'subscription_unavailable'`);
    // Protocol minor 11's two commands, in the outbox's kinds.
    expect(sql).toContain(`ALTER TYPE "CommandKind" ADD VALUE 'agent_prepare'`);
    expect(sql).toContain(`ALTER TYPE "CommandKind" ADD VALUE 'credentials_changed'`);
    for (const table of ["claude_subscription", "claude_subscription_project", "claude_sign_in", "agent_image", "usage_limit_held_turn"]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }
    // A known account once per member; unknown ones (NULL) never collide.
    expect(sql).toContain(`CREATE UNIQUE INDEX "claude_subscription_organizationId_memberId_accountId_key" ON "claude_subscription"("organizationId", "memberId", "accountId")`);
    // The subscription's member by its composite key: another organization's member is refused.
    expect(sql).toContain(`FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE`);
    // A subscription's references from sessions, turns and tasks are set null when it goes.
    for (const table of ["session", "turn"]) {
      expect(sql).toContain(`ALTER TABLE "${table}" ADD CONSTRAINT "${table}_claudeSubscriptionId_fkey" FOREIGN KEY ("claudeSubscriptionId") REFERENCES "claude_subscription"("id") ON DELETE SET NULL`);
    }
    expect(sql).toContain(`FOREIGN KEY ("claudeSubscriptionPinId") REFERENCES "claude_subscription"("id") ON DELETE SET NULL`);
  });

  it("F-018: the milestone 12 migration applies on a fresh database, and the schema then has nothing of it left to migrate", async () => {
    const url = await emptyDatabase();
    await apply(url, await migrationNames());
    await withClient(url, async (client) => {
      expect(await columnsOf(client, "claude_subscription")).toEqual([
        "id",
        "organizationId",
        "memberId",
        "name",
        "position",
        "useFor",
        "tokenSecretRef",
        "method",
        "accountId",
        "accountEmail",
        "plan",
        "connectedAt",
        "expiresAt",
        "endedAt",
        "endedReason",
        "expiryNoticeAt",
        "fiveHourUsed",
        "sevenDayUsed",
        "fiveHourResetAt",
        "sevenDayResetAt",
        "usageStatus",
        "overageInUse",
        "usageAt",
        "limitedUntil",
        "limitWindow",
        "createdAt",
        "updatedAt",
      ]);
      // The one column that holds the token holds a reference: nothing else is named for it.
      const subscription = await columnsOf(client, "claude_subscription");
      expect(subscription.filter((name) => /token|secret/i.test(name))).toEqual(["tokenSecretRef"]);
      expect(await columnsOf(client, "claude_sign_in")).toEqual(["id", "organizationId", "memberId", "authSessionId", "renewsSubscriptionId", "stateHash", "codeVerifierSecretRef", "expiresAt", "usedAt", "createdAt"]);
      expect(await enumValues(client, "ClaudeLimitWindow")).toEqual(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "other"]);
      expect(await enumValues(client, "ClaudeUsageStatus")).toEqual(["allowed", "allowed_warning", "rejected"]);
      expect(await enumValues(client, "AgentPaidBy")).toEqual(["key", "member_subscription"]);
      expect(await enumValues(client, "AgentImageState")).toEqual(["building", "ready", "failed"]);
      expect((await enumValues(client, "NeedsYouReason")).at(-1)).toBe("subscription_unavailable");
      expect((await enumValues(client, "CommandKind")).slice(-2)).toEqual(["agent_prepare", "credentials_changed"]);
    });
    // `prisma migrate diff` from the migrated database to the schema holds nothing of this migration.
    // Its only statements are older partial indexes whose `IN` lists Postgres keeps as
    // `= ANY (ARRAY[...])` (the noise `schema-m11.test.ts` records).
    const diff = await runPrisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], { databaseUrl: url });
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    expect(statements.some((line) => /claude|agent_image|usage_limit|paidBy|agentOptions|memberClaudeSubscriptions|"agents"|limitResetAt|limitWindow|subscriptionModel/i.test(line))).toBe(false);
  }, 120_000);

  it("F-018: the milestone 12 migration over a milestone 11 database: every row reads back, profiles are paid by a key, the switch is on and every reference is null", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m12Migration));
    const ids = await withClient(url, (client) => seedMilestone11(client));
    const before = await withClient(url, (client) => snapshot(client));

    await apply(url, names.filter((name) => name >= m12Migration));

    await withClient(url, async (client) => {
      const after = await snapshot(client);
      for (const table of tables) {
        // A later migration, the library's of 2026-12-10, turns marketplace search on for every
        // organization (ADR 0069, amended; its own test holds it): the one column that doesn't read back.
        const kept = table === "organization_setting" ? before[table].map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "marketplaceSearch"))) : before[table];
        expect(narrowed(after[table], kept), table).toEqual(kept);
      }
      expect(await rowsOf(client, `SELECT "paidBy"::text AS "paidBy", "agentOptions" FROM "agent_profile"`)).toEqual([{ paidBy: "key", agentOptions: {} }]);
      expect(await rowsOf(client, `SELECT "memberClaudeSubscriptions" FROM "organization_setting"`)).toEqual([{ memberClaudeSubscriptions: true }]);
      expect(await rowsOf(client, `SELECT "paidByMemberId", "claudeSubscriptionId", "subscriptionModel" FROM "session"`)).toEqual([{ paidByMemberId: null, claudeSubscriptionId: null, subscriptionModel: null }]);
      expect(await rowsOf(client, `SELECT "claudeSubscriptionId", "claudeSubscriptionName" FROM "turn"`)).toEqual([{ claudeSubscriptionId: null, claudeSubscriptionName: null }]);
      expect(await rowsOf(client, `SELECT "claudeSubscriptionPinId", "limitResetAt", "limitWindow" FROM "task"`)).toEqual([{ claudeSubscriptionPinId: null, limitResetAt: null, limitWindow: null }]);
      expect(await rowsOf(client, `SELECT "agents" FROM "runner"`)).toEqual([{ agents: [] }]);

      const subscription = async (memberId: string, accountId: string | null, position: number): Promise<string> => {
        const id = randomUUID();
        await client.query(
          `INSERT INTO "claude_subscription" ("id", "organizationId", "memberId", "name", "position", "tokenSecretRef", "method", "accountId", "expiresAt", "updatedAt") VALUES ($1, $2, $3, 'Work', $4, $5, 'sign_in', $6, now() + interval '365 days', now())`,
          [id, ids.organization, memberId, position, `builtin:${randomBytes(12).toString("base64url")}`, accountId],
        );
        return id;
      };
      // Two unknown accounts for one member are kept.
      const unknownOne = await subscription(ids.sam, null, 0);
      await subscription(ids.sam, null, 1);
      // A known account twice for one member is refused; once each for two members is kept.
      const account = randomUUID();
      const work = await subscription(ids.sam, account, 2);
      await expect(subscription(ids.sam, account, 3)).rejects.toThrow(/claude_subscription_organizationId_memberId_accountId_key/);
      await subscription(ids.ana, account, 0);
      expect(await rowsOf(client, `SELECT count(*)::int AS n FROM "claude_subscription"`)).toEqual([{ n: 4 }]);
      const fresh = await rowsOf(client, `SELECT "useFor"::text AS "useFor", "endedAt", "limitedUntil", "usageAt" FROM "claude_subscription" WHERE "id" = $1`, [unknownOne]);
      expect(fresh).toEqual([{ useFor: "all_projects", endedAt: null, limitedUntil: null, usageAt: null }]);
      // Another organization's member is refused by the composite key.
      await expect(
        client.query(
          `INSERT INTO "claude_subscription" ("id", "organizationId", "memberId", "name", "position", "tokenSecretRef", "method", "expiresAt", "updatedAt") VALUES ($1, $2, $3, 'X', 0, 'builtin:x', 'pasted', now(), now())`,
          [randomUUID(), ids.otherOrganization, ids.sam],
        ),
      ).rejects.toThrow(/claude_subscription_memberId_organizationId_fkey/);
      // An end is its time and its reason together.
      await expect(client.query(`UPDATE "claude_subscription" SET "endedAt" = now() WHERE "id" = $1`, [work])).rejects.toThrow(/claude_subscription_ended_together/);

      // Work pays the session and the turn, and the task is pinned to it; a chosen project and a
      // Renew's sign-in name it.
      await client.query(`UPDATE "session" SET "paidByMemberId" = $1, "claudeSubscriptionId" = $2, "subscriptionModel" = 'claude-sonnet-5-5' WHERE "id" = $3`, [ids.sam, work, ids.session]);
      await client.query(`UPDATE "turn" SET "claudeSubscriptionId" = $1, "claudeSubscriptionName" = 'Work' WHERE "id" = $2`, [work, ids.turn]);
      await client.query(`UPDATE "task" SET "claudeSubscriptionPinId" = $1, "limitResetAt" = now(), "limitWindow" = 'five_hour' WHERE "id" = $2`, [work, ids.task]);
      await client.query(`UPDATE "claude_subscription" SET "useFor" = 'chosen_projects' WHERE "id" = $1`, [work]);
      await client.query(`INSERT INTO "claude_subscription_project" ("id", "organizationId", "subscriptionId", "projectId") VALUES ($1, $2, $3, $4)`, [randomUUID(), ids.organization, work, ids.project]);
      await client.query(
        `INSERT INTO "claude_sign_in" ("id", "organizationId", "memberId", "authSessionId", "renewsSubscriptionId", "stateHash", "codeVerifierSecretRef", "expiresAt") VALUES ($1, $2, $3, 'auth-1', $4, $5, 'builtin:verifier', now() + interval '10 minutes')`,
        [randomUUID(), ids.organization, ids.sam, work, randomBytes(32).toString("hex")],
      );
      // Disconnecting it deletes the row: the session's, the turn's and the task's references go null,
      // the turn keeps the name it ran under, and its chosen project and sign-in go with it.
      await client.query(`DELETE FROM "claude_subscription" WHERE "id" = $1`, [work]);
      expect(await rowsOf(client, `SELECT "paidByMemberId", "claudeSubscriptionId" FROM "session"`)).toEqual([{ paidByMemberId: ids.sam, claudeSubscriptionId: null }]);
      expect(await rowsOf(client, `SELECT "claudeSubscriptionId", "claudeSubscriptionName" FROM "turn"`)).toEqual([{ claudeSubscriptionId: null, claudeSubscriptionName: "Work" }]);
      expect(await rowsOf(client, `SELECT "claudeSubscriptionPinId", "limitWindow"::text AS "limitWindow" FROM "task"`)).toEqual([{ claudeSubscriptionPinId: null, limitWindow: "five_hour" }]);
      expect(await rowsOf(client, `SELECT count(*)::int AS n FROM "claude_subscription_project"`)).toEqual([{ n: 0 }]);
      expect(await rowsOf(client, `SELECT count(*)::int AS n FROM "claude_sign_in"`)).toEqual([{ n: 0 }]);

      // A turn held at a usage limit has no budget; the budget gate's own rows still need one.
      await client.query(`INSERT INTO "usage_limit_held_turn" ("id", "organizationId", "projectId", "taskId", "origin", "pendingMessageSeq") VALUES ($1, $2, $3, $4, 'message', 9)`, [
        randomUUID(),
        ids.organization,
        ids.project,
        ids.task,
      ]);
      await expect(
        client.query(`INSERT INTO "held_turn" ("id", "organizationId", "projectId", "taskId", "origin") VALUES ($1, $2, $3, $4, 'message')`, [randomUUID(), ids.organization, ids.project, ids.task]),
      ).rejects.toThrow(/budgetId/);
      expect(await rowsOf(client, `SELECT "origin"::text AS "origin", "pendingMessageSeq", "releasedAt" FROM "usage_limit_held_turn"`)).toEqual([{ origin: "message", pendingMessageSeq: 9, releasedAt: null }]);

      // An agent image, once per runner, agent, version and base digest.
      const image = [ids.organization, ids.runner, "claude-code", "0.116.0", `sha256:${"a".repeat(64)}`] as const;
      await client.query(`INSERT INTO "agent_image" ("id", "organizationId", "runnerId", "agent", "agentVersion", "baseDigest") VALUES ($6, $1, $2, $3, $4, $5)`, [...image, randomUUID()]);
      await expect(
        client.query(`INSERT INTO "agent_image" ("id", "organizationId", "runnerId", "agent", "agentVersion", "baseDigest") VALUES ($6, $1, $2, $3, $4, $5)`, [...image, randomUUID()]),
      ).rejects.toThrow(/agent_image_organizationId_agent_agentVersion_baseDigest_ru_key/);
      expect(await rowsOf(client, `SELECT "state"::text AS "state" FROM "agent_image"`)).toEqual([{ state: "building" }]);

      // Removing the member's row takes their subscriptions; a session it paid keeps no member.
      await subscription(ids.sam, randomUUID(), 4);
      await client.query(`DELETE FROM "member" WHERE "id" = $1`, [ids.sam]);
      expect(await rowsOf(client, `SELECT count(*)::int AS n FROM "claude_subscription" WHERE "memberId" = $1`, [ids.sam])).toEqual([{ n: 0 }]);
      expect(await rowsOf(client, `SELECT "paidByMemberId" FROM "session"`)).toEqual([{ paidByMemberId: null }]);
    });
  }, 120_000);
});

describe("the milestone 12 tables in the isolation suite (F-018)", () => {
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

  it("F-018: the generated isolation suite covers the subscriptions, their projects, the sign-ins, agent images and turns held at a limit, built in two organizations", async () => {
    const models: readonly IsolationModelName[] = ["ClaudeSubscription", "ClaudeSubscriptionProject", "ClaudeSignIn", "AgentImage", "UsageLimitHeldTurn"];
    for (const model of models) {
      expect(isolationModelNames()).toContain(model);
    }
    expect(isolationProjectModels.has("ClaudeSubscriptionProject")).toBe(true);
    expect(isolationProjectModels.has("UsageLimitHeldTurn")).toBe(true);
    expect(isolationProjectModels.has("ClaudeSubscription")).toBe(false);
    const { a, b } = fixture;
    const rowsA = await buildIsolationRows(test.db, { organizationId: a.organization.id, memberId: a.admin.id, userId: a.admin.userId }, [a.openProject.id]);
    const rowsB = await buildIsolationRows(test.db, { organizationId: b.organization.id, memberId: b.admin.id, userId: b.admin.userId }, [b.project.id]);
    const subscriptions = [rowsA.get(a.openProject.id)?.get("ClaudeSubscription"), rowsB.get(b.project.id)?.get("ClaudeSubscription")];
    expect(subscriptions.every((value) => value !== undefined)).toBe(true);
    const found = await test.db.claudeSubscription.findMany({ where: { id: { in: subscriptions.map((value) => value ?? "") } }, select: { organizationId: true, tokenSecretRef: true } });
    expect(new Set(found.map((row) => row.organizationId))).toEqual(new Set([a.organization.id, b.organization.id]));
    // The builder writes a reference, as the domain does.
    expect(found.every((row) => /^[a-z][a-z0-9-]*:\S+$/.test(row.tokenSecretRef))).toBe(true);
    for (const model of models) {
      expect(rowsA.get(a.openProject.id)?.get(model), model).toBeDefined();
      expect(rowsB.get(b.project.id)?.get(model), model).toBeDefined();
    }
  });
});
