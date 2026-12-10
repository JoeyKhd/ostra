import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// 2026-12-10 (F-155, F-151): the pull request bar's review summary for each PR, and the two
// disclosures the task page remembers per member. The migration only adds, so an install that
// upgrades keeps every row as it was (AGENTS.md: add first).

let test: TestDatabase;
let fixture: IsolationFixture;

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
});

afterAll(async () => {
  await test.dispose();
});

const migration = "20261210200000_pr_bar";
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "prisma", "migrations");

describe("the pull request bar's schema (2026-12-10)", () => {
  it("F-155/c5: a member's summary and Details start closed, and each member's choice is kept apart", async () => {
    const { admin, member } = fixture.a;
    const before = await test.db.member.findUniqueOrThrow({ where: { id: admin.id }, select: { prSummaryOpen: true, taskDetailsOpen: true } });
    expect(before).toEqual({ prSummaryOpen: false, taskDetailsOpen: false });
    await test.db.member.update({ where: { id: admin.id }, data: { prSummaryOpen: true } });
    const other = await test.db.member.findUniqueOrThrow({ where: { id: member.id }, select: { prSummaryOpen: true, taskDetailsOpen: true } });
    expect(other).toEqual({ prSummaryOpen: false, taskDetailsOpen: false });
  });

  it("F-155/c11: the migration only adds: two enums, nullable summary columns and two booleans with a default", async () => {
    const sql = await readFile(path.join(migrationsDir, migration, "migration.sql"), "utf8");
    const statements = sql
      .split(";")
      .map((statement) => statement.replace(/--[^\n]*\n/g, "").trim())
      .filter((statement) => statement.length > 0);
    for (const statement of statements) {
      expect(statement).toMatch(/^(CREATE TYPE|ALTER TABLE "(member|task_pull_request)" ADD COLUMN)/);
    }
    expect(sql).not.toMatch(/\b(DROP|RENAME)\b/);
    expect(sql).not.toMatch(/ADD COLUMN\s+"\w+" [^,;]*NOT NULL(?! DEFAULT)/);
  });
});
