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

// 2026-12-10 (F-145, F-146; ADR 0069 amended; the maintainer: "marketplace should be on by default,
// and one should be able to install whatever he wants"): an organization's library installs from
// any source and searches the marketplace by default, on a fresh install and on every organization
// that existed before the migration (v1 is unreleased, so no team's install had chosen either).

let test: TestDatabase;
let fixture: IsolationFixture;

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
});

afterAll(async () => {
  await test.dispose();
});

const migration = "20261210300000_library_any_source";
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

describe("the library installs from any source and searches by default (2026-12-10)", () => {
  it("F-145/c6, F-146/c3: an organization's settings made on a fresh install have any source and search on", async () => {
    const setting = await test.db.organizationSetting.create({
      data: { organizationId: fixture.a.organization.id },
      select: { librarySourceRule: true, marketplaceSearch: true },
    });
    expect(setting).toEqual({ librarySourceRule: "any", marketplaceSearch: true });
    // The rule takes only its two values.
    await expect(test.db.$executeRawUnsafe(`UPDATE "organization_setting" SET "librarySourceRule" = 'everything' WHERE "organizationId" = $1`, fixture.a.organization.id)).rejects.toThrow(/invalid input value for enum/);
  });

  describe("upgrading a database from before the change", () => {
    const serverUrl = inject("ostraDbServerUrl");
    const name = `ostra_upgrade_any_source_${randomBytes(6).toString("hex")}`;
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    const upgradeUrl = url.toString();

    afterAll(async () => {
      await withClient(serverUrl, (client) => client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`));
    });

    it("F-145/c6, F-146/c3: an organization that existed before the migration installs from any source and has search on, its list kept", async () => {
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
        // Two organizations as the release before left them: search off (the old default) and on, each with a source on its list.
        await client.query(`
          INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ('org-off', 'Off', 'off', now()), ('org-on', 'On', 'on', now());
          INSERT INTO "organization_setting" ("organizationId", "updatedAt") VALUES ('org-off', now());
          INSERT INTO "organization_setting" ("organizationId", "marketplaceSearch", "updatedAt") VALUES ('org-on', true, now());
          INSERT INTO "library_source" (id, "organizationId", kind, value) VALUES ('src-1', 'org-off', 'registry', 'https://api.mcp.github.com'), ('src-2', 'org-on', 'github_owner', 'acme');
        `);
        expect(await rowsOf(client, `SELECT "organizationId", "marketplaceSearch" FROM "organization_setting" ORDER BY "organizationId"`)).toEqual([
          { organizationId: "org-off", marketplaceSearch: false },
          { organizationId: "org-on", marketplaceSearch: true },
        ]);
        await client.query(await migrationSql(migration));
      });

      await withClient(upgradeUrl, async (client) => {
        expect(await rowsOf(client, `SELECT "organizationId", "marketplaceSearch", "librarySourceRule" FROM "organization_setting" ORDER BY "organizationId"`)).toEqual([
          { organizationId: "org-off", marketplaceSearch: true, librarySourceRule: "any" },
          { organizationId: "org-on", marketplaceSearch: true, librarySourceRule: "any" },
        ]);
        // The list stays, for an admin who picks "Only your list".
        expect(await rowsOf(client, `SELECT id FROM "library_source" ORDER BY id`)).toEqual([{ id: "src-1" }, { id: "src-2" }]);
        await client.query(`INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ('org-new', 'New', 'new', now())`);
        await client.query(`INSERT INTO "organization_setting" ("organizationId", "updatedAt") VALUES ('org-new', now())`);
        expect(await rowsOf(client, `SELECT "marketplaceSearch", "librarySourceRule" FROM "organization_setting" WHERE "organizationId" = 'org-new'`)).toEqual([{ marketplaceSearch: true, librarySourceRule: "any" }]);
      });
    });
  });
});
