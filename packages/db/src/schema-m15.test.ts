import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  slackInstallationIdSchema,
  slackLinkIdSchema,
  slackProjectChannelIdSchema,
  slackTaskThreadIdSchema,
} from "@ostra/protocol";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { runPrisma } from "./dev/prisma-cli.ts";
import { seedIsolationFixture } from "./testing/isolation.ts";
import type { IsolationFixture } from "./testing/isolation.ts";
import { createTestDatabase } from "./testing/test-database.ts";
import type { TestDatabase } from "./testing/test-database.ts";
import "./testing/provided-context.ts";

// Milestone 15 (ticket 01, spec section 5.1, ADR 0078): two-way Slack schema.
// Builds additively on `20261205100000_slack_installation`: relaxes `slack_installation` to one
// installation per `(organizationId, teamId)` (Q396), makes OAuth client credentials nullable for
// Socket Mode token paste, adds `SlackIdentity.installationId` + `emailConfirmed`, and adds
// `SlackLink`, `SlackLinkState`, `SlackProjectChannel`, `SlackTaskThread`, `SlackThreadCard` and
// `SlackInboundEvent`.

const m15Migration = "20261211200000_slack_two_way";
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
  const name = `ostra_upgrade_m15_${randomBytes(6).toString("hex")}`;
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

describe("the milestone 15 Slack migration", () => {
  it("F-057/c1, F-057/c2, F-167/c2, F-167/c5: comes after m14, drops no table or column, keeps every secret a SecretRef and stores no raw message body on SlackInboundEvent", async () => {
    const names = await migrationNames();
    expect(names).toContain(m15Migration);
    expect(names.indexOf(m15Migration)).toBeGreaterThan(names.indexOf("20261211100000_github_issues_complete"));
    const sql = (await migrationSql(m15Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|DROP TYPE|\bRENAME\b|\bDELETE FROM\b|\bINSERT INTO\b|\bUPDATE\s+"/i);
    expect(sql).toContain(`CREATE TYPE "SlackTransport" AS ENUM ('socket_mode', 'http')`);
    for (const table of ["slack_link", "slack_link_state", "slack_project_channel", "slack_task_thread", "slack_thread_card", "slack_inbound_event"]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }
    // `prisma migrate diff` over all migrations has zero statements for Slack tables, enums or indexes.
    const url = await emptyDatabase();
    await apply(url, names);
    const diff = await runPrisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], { databaseUrl: url });
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    expect(statements.some((line) => /slack_|SlackTransport|SlackThreadOrigin|SlackThreadCardState|SlackInstallState/.test(line))).toBe(false);

    // `slack_inbound_event` holds no raw message body / payload column (spec section 5.1, §8).
    await withClient(url, async (client) => {
      const cols = await columnsOf(client, "slack_inbound_event");
      expect(cols).toEqual(["id", "organizationId", "installationId", "deliveryKey", "eventType", "receivedAt", "processedAt", "error"]);
      expect(cols.some((col) => /body|payload|text|message|content/i.test(col))).toBe(false);
    });
  }, 120_000);

  it("F-167/c2, F-057/c1, F-057/c3: over a pre-m15 database with an existing SlackInstallation and SlackIdentity, existing rows read back unchanged, two workspaces insert for one org, and duplicate (organizationId, teamId) fails", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m15Migration));

    const organizationId = randomUUID();
    const userId = randomUUID();
    const memberId = randomUUID();
    const existingInstallId = randomUUID();
    const existingIdentityId = randomUUID();

    await withClient(url, async (client) => {
      await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [organizationId]);
      await client.query(`INSERT INTO "user" ("id", "name", "email", "username", "updatedAt") VALUES ($1, 'Demo', 'demo@acme.test', 'demo', now())`, [userId]);
      await client.query(`INSERT INTO "member" ("id", "organizationId", "userId", "createdAt") VALUES ($1, $2, $3, now())`, [memberId, organizationId, userId]);
      await client.query(
        `INSERT INTO "slack_installation" ("id", "organizationId", "state", "clientId", "clientSecretSecretRef", "botTokenSecretRef", "teamId", "teamName", "botUserId", "appId", "scopes", "installedByMemberId", "updatedAt")
         VALUES ($1, $2, 'active', 'client-old', 'builtin:cs-old', 'builtin:bot-old', 'T_ACME', 'Acme HQ', 'U_BOT', 'A_OLD', ARRAY['chat:write'], $3, now())`,
        [existingInstallId, organizationId, memberId],
      );
      await client.query(
        `INSERT INTO "slack_identity" ("id", "organizationId", "memberId", "slackUserId", "slackTeamId", "matchedEmail", "checkedAt", "updatedAt")
         VALUES ($1, $2, $3, 'U_DEMO', 'T_ACME', 'demo@acme.test', now(), now())`,
        [existingIdentityId, organizationId, memberId],
      );
    });

    const beforeInstall = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "slack_installation" WHERE "id" = $1`, [existingInstallId]));
    const beforeIdentity = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "slack_identity" WHERE "id" = $1`, [existingIdentityId]));

    await apply(url, [m15Migration]);

    await withClient(url, async (client) => {
      const afterInstall = await rowsOf(client, `SELECT * FROM "slack_installation" WHERE "id" = $1`, [existingInstallId]);
      const afterIdentity = await rowsOf(client, `SELECT * FROM "slack_identity" WHERE "id" = $1`, [existingIdentityId]);

      const firstInstall = afterInstall[0];
      const origInstall = beforeInstall[0];
      expect(firstInstall).toBeDefined();
      expect(origInstall).toBeDefined();
      if (firstInstall !== undefined && origInstall !== undefined) {
        for (const [key, value] of Object.entries(origInstall)) {
          expect(firstInstall[key], `slack_installation.${key}`).toEqual(value);
        }
        expect(firstInstall["transport"]).toBe("socket_mode");
        expect(firstInstall["agentSessionsEnabled"]).toBe(true);
        expect(firstInstall["appTokenSecretRef"]).toBeNull();
        expect(firstInstall["signingSecretSecretRef"]).toBeNull();
      }

      const firstIdentity = afterIdentity[0];
      const origIdentity = beforeIdentity[0];
      expect(firstIdentity).toBeDefined();
      expect(origIdentity).toBeDefined();
      if (firstIdentity !== undefined && origIdentity !== undefined) {
        for (const [key, value] of Object.entries(origIdentity)) {
          expect(firstIdentity[key], `slack_identity.${key}`).toEqual(value);
        }
        expect(firstIdentity["installationId"]).toBeNull();
        expect(firstIdentity["emailConfirmed"]).toBe(true);
      }

      // Second workspace inserts in the same organization via Socket Mode (no OAuth clientId/clientSecret).
      const secondInstallId = randomUUID();
      await client.query(
        `INSERT INTO "slack_installation" ("id", "organizationId", "state", "transport", "botTokenSecretRef", "appTokenSecretRef", "teamId", "teamName", "installedByMemberId", "updatedAt")
         VALUES ($1, $2, 'active', 'socket_mode', 'builtin:bot-client', 'builtin:app-client', 'T_CLIENT', 'Client Corp', $3, now())`,
        [secondInstallId, organizationId, memberId],
      );
      expect(await rowsOf(client, `SELECT count(*)::int AS n FROM "slack_installation" WHERE "organizationId" = $1`, [organizationId])).toEqual([{ n: 2 }]);

      // Duplicate (organizationId, teamId) is refused by the partial unique index.
      await expect(
        client.query(
          `INSERT INTO "slack_installation" ("id", "organizationId", "state", "teamId", "installedByMemberId", "updatedAt")
           VALUES ($1, $2, 'active', 'T_ACME', $3, now())`,
          [randomUUID(), organizationId, memberId],
        ),
      ).rejects.toThrow(/slack_installation_organization_team_unique/);

      // Multiple pending installs with NULL teamId are permitted in the same organization.
      await client.query(
        `INSERT INTO "slack_installation" ("id", "organizationId", "state", "teamId", "installedByMemberId", "updatedAt")
         VALUES ($1, $2, 'pending', NULL, $3, now()), ($4, $2, 'pending', NULL, $3, now())`,
        [randomUUID(), organizationId, memberId, randomUUID()],
      );
    });
  }, 120_000);
});

describe("milestone 15 Slack tables, composite FKs and constraints through Prisma", () => {
  const newInstall = (organizationId: string, installedByMemberId: string, teamId: string) =>
    test.db.slackInstallation.create({
      data: {
        organizationId,
        state: "active",
        transport: "socket_mode",
        botTokenSecretRef: `builtin:bot-${randomUUID()}`,
        appTokenSecretRef: `builtin:app-${randomUUID()}`,
        teamId,
        teamName: `Workspace ${teamId}`,
        installedByMemberId,
      },
    });

  const newTask = (organizationId: string, projectId: string, memberId: string) =>
    test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Slack task",
        prompt: "Fix the test",
        branchName: `ostra/${randomBytes(4).toString("hex")}-slack`,
        creatorMemberId: memberId,
        driverMemberId: memberId,
      },
    });

  it("F-168/c1, F-168/c6: SlackLink and SlackLinkState enforce unique bindings, single-use stateHash, and composite cross-org FKs", async () => {
    const { a, b } = fixture;
    const installA = await newInstall(a.organization.id, a.admin.id, `T_LINK_A_${randomBytes(3).toString("hex")}`);
    const installB = await newInstall(b.organization.id, b.admin.id, `T_LINK_B_${randomBytes(3).toString("hex")}`);

    const link = await test.db.slackLink.create({
      data: {
        organizationId: a.organization.id,
        installationId: installA.id,
        memberId: a.member.id,
        slackUserId: "U_MEMBER_A",
        slackDisplayName: "Member A",
      },
    });
    expect(slackInstallationIdSchema.parse(installA.id)).toBe(installA.id);
    expect(slackLinkIdSchema.parse(link.id)).toBe(link.id);

    // Duplicate (installationId, slackUserId) or (installationId, memberId) is rejected.
    await expect(
      test.db.slackLink.create({
        data: { organizationId: a.organization.id, installationId: installA.id, memberId: a.admin.id, slackUserId: "U_MEMBER_A" },
      }),
    ).rejects.toThrow(/slack_link_installationId_slackUserId_key/);
    await expect(
      test.db.slackLink.create({
        data: { organizationId: a.organization.id, installationId: installA.id, memberId: a.member.id, slackUserId: "U_OTHER" },
      }),
    ).rejects.toThrow(/slack_link_installationId_memberId_key/);

    // Cross-org installation or member is refused by composite FKs.
    await expect(
      test.db.slackLink.create({
        data: { organizationId: a.organization.id, installationId: installB.id, memberId: a.admin.id, slackUserId: "U_CROSS_1" },
      }),
    ).rejects.toThrow(/slack_link_installationId_organizationId_fkey/);
    await expect(
      test.db.slackLink.create({
        data: { organizationId: a.organization.id, installationId: installA.id, memberId: b.admin.id, slackUserId: "U_CROSS_2" },
      }),
    ).rejects.toThrow(/slack_link_memberId_organizationId_fkey/);

    // SlackLinkState enforces unique stateHash and composite FKs.
    const stateHash = randomBytes(32).toString("hex");
    await test.db.slackLinkState.create({
      data: {
        organizationId: a.organization.id,
        installationId: installA.id,
        slackUserId: "U_CONNECT",
        stateHash,
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    await expect(
      test.db.slackLinkState.create({
        data: {
          organizationId: a.organization.id,
          installationId: installA.id,
          memberId: a.admin.id,
          stateHash,
          expiresAt: new Date(Date.now() + 600_000),
        },
      }),
    ).rejects.toThrow(/slack_link_state_stateHash_key/);
    await expect(
      test.db.slackLinkState.create({
        data: {
          organizationId: a.organization.id,
          installationId: installA.id,
          memberId: b.admin.id,
          stateHash: randomBytes(32).toString("hex"),
          expiresAt: new Date(Date.now() + 600_000),
        },
      }),
    ).rejects.toThrow(/slack_link_state_memberId_organizationId_fkey/);
  });

  it("F-169/c1, F-169/c3: SlackProjectChannel enforces unique (installationId, slackChannelId), private-channel confirmation fields, and cross-org composite FKs", async () => {
    const { a, b } = fixture;
    const installA = await newInstall(a.organization.id, a.admin.id, `T_CHAN_A_${randomBytes(3).toString("hex")}`);
    const installB = await newInstall(b.organization.id, b.admin.id, `T_CHAN_B_${randomBytes(3).toString("hex")}`);

    const confirmedAt = new Date("2026-12-11T12:00:00.000Z");
    const bound = await test.db.slackProjectChannel.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.restrictedProject.id,
        installationId: installA.id,
        slackChannelId: "G_PRIVATE_1",
        channelName: "sec-ops",
        isPrivate: true,
        privateAccessConfirmedAt: confirmedAt,
        privateAccessConfirmedByMemberId: a.admin.id,
        boundByMemberId: a.admin.id,
      },
    });
    expect(slackProjectChannelIdSchema.parse(bound.id)).toBe(bound.id);
    expect(bound).toMatchObject({ isPrivate: true, privateAccessConfirmedAt: confirmedAt, privateAccessConfirmedByMemberId: a.admin.id });

    // Duplicate (installationId, slackChannelId) is refused.
    await expect(
      test.db.slackProjectChannel.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          installationId: installA.id,
          slackChannelId: "G_PRIVATE_1",
          channelName: "sec-ops",
          boundByMemberId: a.admin.id,
        },
      }),
    ).rejects.toThrow(/slack_project_channel_installationId_slackChannelId_key/);

    // Cross-org project or installation is refused by composite FKs.
    await expect(
      test.db.slackProjectChannel.create({
        data: {
          organizationId: a.organization.id,
          projectId: b.project.id,
          installationId: installA.id,
          slackChannelId: "C_CROSS_1",
          channelName: "cross",
          boundByMemberId: a.admin.id,
        },
      }),
    ).rejects.toThrow(/slack_project_channel_projectId_organizationId_fkey/);
    await expect(
      test.db.slackProjectChannel.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          installationId: installB.id,
          slackChannelId: "C_CROSS_2",
          channelName: "cross",
          boundByMemberId: a.admin.id,
        },
      }),
    ).rejects.toThrow(/slack_project_channel_installationId_organizationId_fkey/);
  });

  it("F-170/c1, F-167/c5: SlackTaskThread, SlackThreadCard and SlackInboundEvent enforce unique keys and cross-project/cross-org composite FKs", async () => {
    const { a, b } = fixture;
    const installA = await newInstall(a.organization.id, a.admin.id, `T_THR_A_${randomBytes(3).toString("hex")}`);
    const installB = await newInstall(b.organization.id, b.admin.id, `T_THR_B_${randomBytes(3).toString("hex")}`);
    const taskOpen = await newTask(a.organization.id, a.openProject.id, a.member.id);
    const taskRestricted = await newTask(a.organization.id, a.restrictedProject.id, a.admin.id);

    const thread = await test.db.slackTaskThread.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        taskId: taskOpen.id,
        installationId: installA.id,
        slackChannelId: "C_BACKEND",
        threadTs: "1733890000.000100",
        originKind: "channel",
        statusMessageTs: "1733890001.000200",
      },
    });
    expect(slackTaskThreadIdSchema.parse(thread.id)).toBe(thread.id);

    // Cross-project task is refused by `(taskId, projectId)` FK.
    await expect(
      test.db.slackTaskThread.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          taskId: taskRestricted.id,
          installationId: installA.id,
          slackChannelId: "C_BACKEND",
          threadTs: "1733890000.000200",
          originKind: "channel",
        },
      }),
    ).rejects.toThrow(/slack_task_thread_taskId_projectId_fkey/);

    // Cross-org installation is refused.
    await expect(
      test.db.slackTaskThread.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.restrictedProject.id,
          taskId: taskRestricted.id,
          installationId: installB.id,
          slackChannelId: "C_BACKEND",
          threadTs: "1733890000.000300",
          originKind: "dm",
        },
      }),
    ).rejects.toThrow(/slack_task_thread_installationId_organizationId_fkey/);

    // Duplicate (installationId, slackChannelId, threadTs) is refused.
    await expect(
      test.db.slackTaskThread.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.restrictedProject.id,
          taskId: taskRestricted.id,
          installationId: installA.id,
          slackChannelId: "C_BACKEND",
          threadTs: "1733890000.000100",
          originKind: "channel",
        },
      }),
    ).rejects.toThrow(/slack_task_thread_installationId_slackChannelId_threadTs_key/);

    // SlackThreadCard links to both SlackTaskThread and NeedsYouItem within the same project.
    const itemOpen = await test.db.needsYouItem.create({
      data: { organizationId: a.organization.id, projectId: a.openProject.id, taskId: taskOpen.id, reason: "question", audience: "driver" },
    });
    const itemRestricted = await test.db.needsYouItem.create({
      data: { organizationId: a.organization.id, projectId: a.restrictedProject.id, taskId: taskRestricted.id, reason: "question", audience: "driver" },
    });
    const card = await test.db.slackThreadCard.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        taskThreadId: thread.id,
        needsYouItemId: itemOpen.id,
        slackChannelId: "C_BACKEND",
        messageTs: "1733890010.000500",
      },
    });
    expect(card.state).toBe("open");

    // Duplicate (taskThreadId, needsYouItemId) is refused.
    await expect(
      test.db.slackThreadCard.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          taskThreadId: thread.id,
          needsYouItemId: itemOpen.id,
          slackChannelId: "C_BACKEND",
          messageTs: "1733890011.000600",
        },
      }),
    ).rejects.toThrow(/slack_thread_card_taskThreadId_needsYouItemId_key/);

    // Cross-project needsYouItem is refused by composite FK `(needsYouItemId, projectId)`.
    await expect(
      test.db.slackThreadCard.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          taskThreadId: thread.id,
          needsYouItemId: itemRestricted.id,
          slackChannelId: "C_BACKEND",
          messageTs: "1733890012.000700",
        },
      }),
    ).rejects.toThrow(/slack_thread_card_needsYouItemId_projectId_fkey/);

    // SlackInboundEvent rejects duplicate `(installationId, deliveryKey)` and cross-org installation.
    await test.db.slackInboundEvent.create({
      data: { organizationId: a.organization.id, installationId: installA.id, deliveryKey: "Ev0123456789", eventType: "app_mention" },
    });
    await expect(
      test.db.slackInboundEvent.create({
        data: { organizationId: a.organization.id, installationId: installA.id, deliveryKey: "Ev0123456789", eventType: "app_mention" },
      }),
    ).rejects.toThrow(/slack_inbound_event_installationId_deliveryKey_key/);
    await expect(
      test.db.slackInboundEvent.create({
        data: { organizationId: a.organization.id, installationId: installB.id, deliveryKey: "Ev9999999999", eventType: "app_mention" },
      }),
    ).rejects.toThrow(/slack_inbound_event_installationId_organizationId_fkey/);
  });
});
