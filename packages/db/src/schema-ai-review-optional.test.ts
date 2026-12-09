import { randomBytes } from "node:crypto";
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

// 2026-12-09 (F-100, ADR 0058 amended; the maintainer: "make it optional"): automatic AI review is
// off by default, on a fresh install and on every project that existed before the migration (v1 is
// unreleased, app-targets/ai-review-optional's choice 9), and a review run records who asked for it.

let test: TestDatabase;
let fixture: IsolationFixture;

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
});

afterAll(async () => {
  await test.dispose();
});

const migration = "20261209120000_ai_review_optional";
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "prisma", "migrations");
const migrationSql = (name: string): Promise<string> => readFile(path.join(migrationsDir, name, "migration.sql"), "utf8");

const withClient = async <T,>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
};

const rowsOf = async (client: pg.Client, sql: string): Promise<unknown> => (await client.query(sql)).rows;

describe("automatic AI review is off by default (2026-12-09)", () => {
  it("F-100/c5: a project made on a fresh install has automatic AI review off", async () => {
    const project = await test.db.project.create({
      data: { organizationId: fixture.a.organization.id, name: "Fresh", slug: `fresh-${randomBytes(4).toString("hex")}` },
      select: { aiReview: true },
    });
    expect(project.aiReview).toBe(false);
  });

  describe("upgrading a database from before the change", () => {
    const serverUrl = inject("ostraDbServerUrl");
    const name = `ostra_upgrade_ai_review_${randomBytes(6).toString("hex")}`;
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    const upgradeUrl = url.toString();

    afterAll(async () => {
      await withClient(serverUrl, (client) => client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`));
    });

    it("F-100/c5: a project that existed before the migration has automatic AI review off too, and its review runs asked by nobody", async () => {
      await withClient(serverUrl, (client) => client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`));
      const all = (await readdir(migrationsDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      expect(all).toContain(migration);
      await withClient(upgradeUrl, async (client) => {
        for (const earlier of all.filter((entry) => entry < migration)) {
          await client.query(await migrationSql(earlier));
        }
        // Two projects as the release before left them: automatic review on (the old default) and off.
        await client.query(`
          INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ('org-1', 'Demo', 'demo', now());
          INSERT INTO "project" (id, "organizationId", name, slug, "updatedAt") VALUES ('proj-on', 'org-1', 'On', 'on', now());
          INSERT INTO "project" (id, "organizationId", name, slug, "aiReview", "updatedAt") VALUES ('proj-off', 'org-1', 'Off', 'off', false, now());
          INSERT INTO "task" (id, "organizationId", "projectId", kind, source, title, "branchName", state, prompt, "createdAt", "updatedAt")
            VALUES ('task-1', 'org-1', 'proj-on', 'code', 'prompt', 'A prompt', 'ostra/a-prompt', 'queued', 'Add a CONTRIBUTING.md', now(), now());
          INSERT INTO "review_run" (id, "organizationId", "projectId", "codeTaskId", round, "updatedAt") VALUES ('run-1', 'org-1', 'proj-on', 'task-1', 1, now());
        `);
        expect(await rowsOf(client, `SELECT id, "aiReview" FROM "project" ORDER BY id`)).toEqual([
          { id: "proj-off", aiReview: false },
          { id: "proj-on", aiReview: true },
        ]);
        await client.query(await migrationSql(migration));
      });

      await withClient(upgradeUrl, async (client) => {
        expect(await rowsOf(client, `SELECT id, "aiReview" FROM "project" ORDER BY id`)).toEqual([
          { id: "proj-off", aiReview: false },
          { id: "proj-on", aiReview: false },
        ]);
        await client.query(`INSERT INTO "project" (id, "organizationId", name, slug, "updatedAt") VALUES ('proj-new', 'org-1', 'New', 'new', now())`);
        expect(await rowsOf(client, `SELECT "aiReview" FROM "project" WHERE id = 'proj-new'`)).toEqual([{ aiReview: false }]);
        expect(await rowsOf(client, `SELECT "askedByMemberId" FROM "review_run" WHERE id = 'run-1'`)).toEqual([{ askedByMemberId: null }]);
      });
    });
  });
});
