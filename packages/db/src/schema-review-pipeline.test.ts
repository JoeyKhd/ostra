import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { runPrisma } from "./dev/prisma-cli.ts";
import { mapAgentProfile, mapReviewMessage, mapTask } from "./mappers.ts";
import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { buildIsolationRows, isolationModelNames, isolationProjectModels } from "./testing/isolation-models.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// F-184 (ADR 0081): separated review pipeline & explicit agent profile roles.
// Additive only: two enum values (`ReviewRunState.ready`, `TaskSubState.awaiting_human`), four
// new enums (`AgentProfileRole`, `ReviewPipelineState`, `FindingDisposition`, `ReviewMessageAuthor`),
// additive columns on `agent_profile`, `task` and `finding`, and project-scoped `review_message`.

const migrationName = "20261212300000_review_pipeline_and_profile_roles";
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
const rowsOf = async (client: pg.Client, sql: string, values: readonly unknown[] = []): Promise<Row[]> =>
  (await client.query<Row>(sql, [...values])).rows;

const enumValues = async (client: pg.Client, name: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT unnest(enum_range(NULL::"${name}"))::text AS value`)).map((row) => String(row["value"]));

const serverUrl = (): string => inject("ostraDbServerUrl");
const created: string[] = [];

const emptyDatabase = async (): Promise<string> => {
  const name = `ostra_upgrade_review_pipe_${randomBytes(6).toString("hex")}`;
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

describe("the review pipeline & agent profile role migration (F-184)", () => {
  it("F-184/c1, F-184/c3: additive only, comes after m17, and has zero prisma migrate diff drift", async () => {
    const names = await migrationNames();
    expect(names).toContain(migrationName);
    expect(names.indexOf(migrationName)).toBeGreaterThan(names.indexOf("20261211400000_google_meet_notes"));
    const sql = (await migrationSql(migrationName)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bDELETE FROM\b|\bINSERT INTO\b/i);
    expect(sql).toContain(`ALTER TYPE "ReviewRunState" ADD VALUE 'ready'`);
    expect(sql).toContain(`ALTER TYPE "TaskSubState" ADD VALUE 'awaiting_human'`);
    expect(sql).toContain(`CREATE TABLE "review_message"`);

    const url = await emptyDatabase();
    await apply(url, names);

    await withClient(url, async (client) => {
      expect(await enumValues(client, "ReviewRunState")).toEqual(["running", "submitted", "posted", "failed", "ready"]);
      expect(await enumValues(client, "TaskSubState")).toEqual([
        "ci_running",
        "fixing_ci",
        "ai_review",
        "fixing_findings",
        "waiting_for_reviewer",
        "awaiting_human",
      ]);
      expect(await enumValues(client, "AgentProfileRole")).toEqual(["coding", "review", "refine"]);
      expect(await enumValues(client, "ReviewPipelineState")).toEqual([
        "none",
        "ai_reviewing",
        "awaiting_human",
        "fixing",
        "completed",
      ]);
      expect(await enumValues(client, "FindingDisposition")).toEqual(["open", "fix", "dismissed"]);
      expect(await enumValues(client, "ReviewMessageAuthor")).toEqual(["member", "review_ai", "system"]);
    });

    const diff = await runPrisma(
      ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"],
      { databaseUrl: url },
    );
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    expect(
      statements.some((line) =>
        /review_message|AgentProfileRole|ReviewPipelineState|FindingDisposition|ReviewMessageAuthor|reviewPipelineState|reviewCompletedAt|reviewCompletedByMemberId|addressedInRound|disposition|awaiting_human|'ready'|role/.test(
          line,
        ),
      ),
    ).toBe(false);
  }, 120_000);

  it("F-184/c1: over a pre-upgrade DB, agent_profile roles backfill deterministically and task/finding defaults apply cleanly", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(
      url,
      names.filter((name) => name < migrationName),
    );

    const orgId = randomUUID();
    const projectId = randomUUID();
    const builtInCodeId = randomUUID();
    const builtInReviewId = randomUUID();
    const builtInRefineId = randomUUID();
    const customReviewOnlyId = randomUUID();
    const customRefineOnlyId = randomUUID();
    const customSharedId = randomUUID();
    const taskId = randomUUID();
    const reviewRunId = randomUUID();
    const repoId = randomUUID();
    const taskRepoId = randomUUID();
    const findingId = randomUUID();

    await withClient(url, async (client) => {
      await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [orgId]);
      await client.query(
        `INSERT INTO "agent_profile" ("id", "organizationId", "name", "adapter", "instructions", "builtIn", "builtInKind", "updatedAt")
         VALUES
           ($1, $7, 'OpenCode', 'opencode', '', true, NULL, now()),
           ($2, $7, 'Review', 'opencode', '', true, 'review', now()),
           ($3, $7, 'Refine', 'opencode', '', true, 'refine', now()),
           ($4, $7, 'Custom Reviewer', 'opencode', '', false, NULL, now()),
           ($5, $7, 'Custom Refiner', 'opencode', '', false, NULL, now()),
           ($6, $7, 'Shared Custom', 'opencode', '', false, NULL, now())`,
        [builtInCodeId, builtInReviewId, builtInRefineId, customReviewOnlyId, customRefineOnlyId, customSharedId, orgId],
      );
      await client.query(
        `INSERT INTO "project" ("id", "organizationId", "name", "slug", "defaultCodeProfileId", "defaultReviewProfileId", "defaultRefineProfileId", "updatedAt")
         VALUES
           ($1, $2, 'One', 'one', $3, $4, $5, now()),
           ($6, $2, 'Two', 'two', $7, $7, $5, now())`,
        [projectId, orgId, builtInCodeId, customReviewOnlyId, customRefineOnlyId, randomUUID(), customSharedId],
      );
      const connId = randomUUID();
      await client.query(
        `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "name", "updatedAt")
         VALUES ($1, $2, 'github', 'gh-1', 'active', 'GitHub', now())`,
        [connId, orgId],
      );
      await client.query(
        `INSERT INTO "code_host_installation" ("id", "organizationId", "connectionId", "installationId", "accountLogin", "accountKind", "updatedAt")
         VALUES ($1, $2, $3, 'inst-1', 'acme', 'organization', now())`,
        [randomUUID(), orgId, connId],
      );
      await client.query(
        `INSERT INTO "repo" ("id", "organizationId", "projectId", "connectionId", "installationId", "hostRepoId", "fullName", "defaultBranch", "checkoutDir", "updatedAt")
         VALUES ($1, $2, $3, $4, 'inst-1', 'ext-r1', 'acme/app', 'main', 'app', now())`,
        [repoId, orgId, projectId, connId],
      );
      await client.query(
        `INSERT INTO "task" ("id", "organizationId", "projectId", "kind", "source", "title", "prompt", "branchName", "updatedAt")
         VALUES ($1, $2, $3, 'code', 'prompt', 'Existing code task', 'Build it', 'ostra/code-1', now())`,
        [taskId, orgId, projectId],
      );
      await client.query(
        `INSERT INTO "task_repo" ("id", "organizationId", "projectId", "taskId", "repoId", "branchName", "baseBranch", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 'ostra/code-1', 'main', now())`,
        [taskRepoId, orgId, projectId, taskId, repoId],
      );
      await client.query(
        `INSERT INTO "review_run" ("id", "organizationId", "projectId", "codeTaskId", "round", "state", "updatedAt")
         VALUES ($1, $2, $3, $4, 1, 'submitted', now())`,
        [reviewRunId, orgId, projectId, taskId],
      );
      await client.query(
        `INSERT INTO "finding" ("id", "organizationId", "projectId", "reviewRunId", "taskRepoId", "path", "line", "side", "severity", "title", "body")
         VALUES ($1, $2, $3, $4, $5, 'src/a.ts', 10, 'new', 'blocking', 'Bug', 'Fix me')`,
        [findingId, orgId, projectId, reviewRunId, taskRepoId],
      );
    });

    await apply(url, [migrationName]);

    await withClient(url, async (client) => {
      const profiles = await rowsOf(client, `SELECT "id", "role"::text AS role FROM "agent_profile" WHERE "organizationId" = $1`, [orgId]);
      const byId = new Map(profiles.map((r) => [String(r["id"]), String(r["role"])]));
      expect(byId.get(builtInCodeId)).toBe("coding");
      expect(byId.get(builtInReviewId)).toBe("review");
      expect(byId.get(builtInRefineId)).toBe("refine");
      expect(byId.get(customReviewOnlyId)).toBe("review");
      expect(byId.get(customRefineOnlyId)).toBe("refine");
      expect(byId.get(customSharedId)).toBe("coding");

      const tasks = await rowsOf(
        client,
        `SELECT "reviewPipelineState"::text AS pipeline, "reviewCompletedAt", "reviewCompletedByMemberId" FROM "task" WHERE "id" = $1`,
        [taskId],
      );
      expect(tasks).toEqual([{ pipeline: "none", reviewCompletedAt: null, reviewCompletedByMemberId: null }]);

      const findings = await rowsOf(
        client,
        `SELECT "disposition"::text AS disposition, "addressedInRound", "updatedAt" FROM "finding" WHERE "id" = $1`,
        [findingId],
      );
      expect(findings[0]?.["disposition"]).toBe("open");
      expect(findings[0]?.["addressedInRound"]).toBeNull();
      expect(findings[0]?.["updatedAt"]).not.toBeNull();
    });
  }, 120_000);
});

describe("ReviewMessage isolation, composite FKs and mappers through Prisma", () => {
  it("F-184/c4: builds ReviewMessage per project in isolationModelList, enforces idempotency, and sets only deleted FKs null", async () => {
    expect(isolationModelNames()).toContain("ReviewMessage");
    expect(isolationProjectModels.has("ReviewMessage")).toBe(true);

    const rows = await buildIsolationRows(test.db, {
      organizationId: fixture.a.organization.id,
      memberId: fixture.a.member.id,
      userId: fixture.a.member.userId,
    }, [fixture.a.openProject.id]);
    const aRows = rows.get(fixture.a.openProject.id);
    expect(aRows?.get("ReviewMessage")).toBeDefined();

    const profile = await test.db.agentProfile.create({
      data: {
        organizationId: fixture.a.organization.id,
        name: `reviewer-${randomBytes(3).toString("hex")}`,
        adapter: "opencode",
        role: "review",
      },
    });
    expect(mapAgentProfile(profile).role).toBe("review");

    const codeTask = await test.db.task.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        kind: "code",
        source: "prompt",
        title: "Task with review pipeline",
        prompt: "Build feature",
        branchName: `ostra/pipe-${randomBytes(3).toString("hex")}`,
        state: "in_review",
        subState: "awaiting_human",
        reviewPipelineState: "awaiting_human",
      },
    });
    expect(mapTask(codeTask).reviewPipelineState).toBe("awaiting_human");

    const conn = await test.db.connection.create({
      data: {
        organizationId: fixture.a.organization.id,
        kind: "github",
        appId: `app-${randomBytes(3).toString("hex")}`,
        slug: `app-${randomBytes(3).toString("hex")}`,
      },
    });
    await test.db.codeHostInstallation.create({
      data: {
        organizationId: fixture.a.organization.id,
        connectionId: conn.id,
        installationId: "1",
        accountLogin: "acme",
        accountKind: "organization",
      },
    });
    const repo = await test.db.repo.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        connectionId: conn.id,
        installationId: "1",
        hostRepoId: `ext-${randomBytes(3).toString("hex")}`,
        fullName: `acme/repo-${randomBytes(3).toString("hex")}`,
        defaultBranch: "main",
        checkoutDir: `repo-${randomBytes(3).toString("hex")}`,
      },
    });
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        taskId: codeTask.id,
        repoId: repo.id,
        branchName: codeTask.branchName,
        baseBranch: "main",
      },
    });
    const run = await test.db.reviewRun.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        codeTaskId: codeTask.id,
        round: 1,
        state: "ready",
        summary: "Looks mostly good.",
      },
    });
    const finding = await test.db.finding.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        reviewRunId: run.id,
        taskRepoId: taskRepo.id,
        path: "src/index.ts",
        line: 5,
        side: "new",
        severity: "blocking",
        title: "Missing guard",
        body: "Check null case.",
        disposition: "fix",
        addressedInRound: 1,
      },
    });

    const msg = await test.db.reviewMessage.create({
      data: {
        organizationId: fixture.a.organization.id,
        projectId: fixture.a.openProject.id,
        codeTaskId: codeTask.id,
        reviewRunId: run.id,
        authorKind: "member",
        memberId: fixture.a.member.id,
        clientMessageId: "c-1",
        findingId: finding.id,
        body: "Can we simplify this guard?",
      },
    });
    expect(mapReviewMessage(msg).codeTaskId).toBe(codeTask.id);

    // Duplicate (codeTaskId, clientMessageId) is rejected.
    await expect(
      test.db.reviewMessage.create({
        data: {
          organizationId: fixture.a.organization.id,
          projectId: fixture.a.openProject.id,
          codeTaskId: codeTask.id,
          authorKind: "member",
          clientMessageId: "c-1",
          body: "Duplicate",
        },
      }),
    ).rejects.toThrow(/review_message_codeTaskId_clientMessageId_key/);

    // Deleting the finding nulls only findingId via composite FK ON DELETE SET NULL ("findingId").
    await test.db.finding.delete({ where: { id: finding.id } });
    const afterFindingDelete = await test.db.reviewMessage.findUniqueOrThrow({ where: { id: msg.id } });
    expect(afterFindingDelete.findingId).toBeNull();
    expect(afterFindingDelete.projectId).toBe(fixture.a.openProject.id);
    expect(afterFindingDelete.reviewRunId).toBe(run.id);

    // Deleting the reviewRun nulls only reviewRunId via composite FK ON DELETE SET NULL ("reviewRunId").
    await test.db.reviewRun.delete({ where: { id: run.id } });
    const afterRunDelete = await test.db.reviewMessage.findUniqueOrThrow({ where: { id: msg.id } });
    expect(afterRunDelete.reviewRunId).toBeNull();
    expect(afterRunDelete.projectId).toBe(fixture.a.openProject.id);
  });
});
