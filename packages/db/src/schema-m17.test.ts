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

// Milestone 17 (ticket 01, spec section 5.1, ADR 0080): Google Meet meeting notes, project-scoped
// sources, task/ticket context links and idempotent draft tickets (F-180..F-183).
// Additive only: two enum values (`MessageFileOrigin.meeting`, `TaskSource.meeting_note`), five
// new enums, nullable/defaulted columns on `project`, `task` and `refine_draft`, and five
// project-scoped tables (`meeting_source`, `meeting_note`, `meeting_note_ticket_link`,
// `meeting_note_task_link`, `meeting_draft_ticket`).

const m17Migration = "20261211400000_google_meet_notes";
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

const enumValues = async (client: pg.Client, name: string): Promise<readonly string[]> =>
  (await rowsOf(client, `SELECT unnest(enum_range(NULL::"${name}"))::text AS value`)).map((row) => String(row["value"]));

const serverUrl = (): string => inject("ostraDbServerUrl");
const created: string[] = [];

const emptyDatabase = async (): Promise<string> => {
  const name = `ostra_upgrade_m17_${randomBytes(6).toString("hex")}`;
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

describe("the milestone 17 Google Meet notes migration", () => {
  it("F-180/c1, F-180/c4: additive only, comes after m16, and has zero prisma migrate diff drift", async () => {
    const names = await migrationNames();
    expect(names).toContain(m17Migration);
    expect(names.indexOf(m17Migration)).toBeGreaterThan(names.indexOf("20261211300000_connectors_and_oauth"));
    const sql = (await migrationSql(m17Migration)).replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bDELETE FROM\b|\bINSERT INTO\b|\bUPDATE\s+"/i);
    expect(sql).toContain(`ALTER TYPE "MessageFileOrigin" ADD VALUE 'meeting'`);
    expect(sql).toContain(`ALTER TYPE "TaskSource" ADD VALUE 'meeting_note'`);
    for (const table of ["meeting_source", "meeting_note", "meeting_note_ticket_link", "meeting_note_task_link", "meeting_draft_ticket"]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }

    const url = await emptyDatabase();
    await apply(url, names);

    await withClient(url, async (client) => {
      expect(await enumValues(client, "MessageFileOrigin")).toEqual(["member", "ticket", "linked_doc", "meeting"]);
      expect(await enumValues(client, "TaskSource")).toEqual(["prompt", "ticket", "meeting_note"]);
      expect(await enumValues(client, "MeetingSourceKind")).toEqual(["drive_folder", "meet_space"]);
      expect(await enumValues(client, "MeetingNoteSourceKind")).toEqual(["gemini_notes", "transcript", "pasted_doc"]);
      expect(await enumValues(client, "MeetingAttendanceTrust")).toEqual(["internal_only", "outside_attendees", "unknown"]);
      expect(await enumValues(client, "MeetingLinkSource")).toEqual(["auto", "manual", "draft_created"]);
      expect(await enumValues(client, "MeetingTaskAttachVia")).toEqual(["ticket_start", "manual", "refine_source"]);
    });

    // Zero schema drift vs prisma/schema.prisma for all M17 tables, columns, enums and indexes.
    const diff = await runPrisma(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"], { databaseUrl: url });
    expect(diff.ok, diff.output).toBe(true);
    const statements = diff.output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^(CREATE|DROP|ALTER)\b/.test(line));
    expect(
      statements.some((line) =>
        /meeting_source|meeting_note|meeting_draft_ticket|MeetingSourceKind|MeetingNoteSourceKind|MeetingAttendanceTrust|MeetingLinkSource|MeetingTaskAttachVia|meetingAutoRefine|meetingNoteId|proposedTickets/.test(
          line,
        ),
      ),
    ).toBe(false);
  }, 120_000);

  it("F-180/c4, F-183/c5: over a pre-m17 database, existing projects, tasks, tickets and refine drafts read back unchanged, defaults apply cleanly, and partial unique indexes hold", async () => {
    const names = await migrationNames();
    const url = await emptyDatabase();
    await apply(url, names.filter((name) => name < m17Migration));

    const organizationId = randomUUID();
    const projectId = randomUUID();
    const connectionId = randomUUID();
    const boardId = randomUUID();
    const ticketId = randomUUID();
    const taskId = randomUUID();
    const draftId = randomUUID();

    await withClient(url, async (client) => {
      await client.query(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES ($1, 'Acme', 'acme', now())`, [organizationId]);
      await client.query(`INSERT INTO "project" ("id", "organizationId", "name", "slug", "updatedAt") VALUES ($1, $2, 'Calc', 'calc', now())`, [projectId, organizationId]);
      await client.query(
        `INSERT INTO "connection" ("id", "organizationId", "kind", "appId", "state", "name", "updatedAt") VALUES ($1, $2, 'linear', 'lin-1', 'active', 'Linear', now())`,
        [connectionId, organizationId],
      );
      await client.query(
        `INSERT INTO "board" ("id", "organizationId", "projectId", "connectionId", "externalId", "name", "key", "statusMap", "updatedAt")
         VALUES ($1, $2, $3, $4, 'team-1', 'Eng', 'ENG', '{}', now())`,
        [boardId, organizationId, projectId, connectionId],
      );
      await client.query(
        `INSERT INTO "ticket" ("id", "organizationId", "projectId", "boardId", "connectionId", "externalId", "key", "title", "url", "trackerUpdatedAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 'ext-42', 'ENG-42', 'Existing ticket', 'https://linear.app/acme/issue/ENG-42', now(), now())`,
        [ticketId, organizationId, projectId, boardId, connectionId],
      );
      await client.query(
        `INSERT INTO "task" ("id", "organizationId", "projectId", "kind", "source", "title", "prompt", "branchName", "updatedAt")
         VALUES ($1, $2, $3, 'refine', 'prompt', 'Refine existing', 'Check the flow', 'ostra/refine-1', now())`,
        [taskId, organizationId, projectId],
      );
      await client.query(
        `INSERT INTO "refine_draft" ("id", "organizationId", "projectId", "taskId", "version", "description", "source")
         VALUES ($1, $2, $3, $4, 1, 'Existing draft', 'agent')`,
        [draftId, organizationId, projectId, taskId],
      );
    });

    const beforeProject = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "project" WHERE "id" = $1`, [projectId]));
    const beforeTask = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "task" WHERE "id" = $1`, [taskId]));
    const beforeTicket = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "ticket" WHERE "id" = $1`, [ticketId]));
    const beforeDraft = await withClient(url, (client) => rowsOf(client, `SELECT * FROM "refine_draft" WHERE "id" = $1`, [draftId]));

    await apply(url, [m17Migration]);

    await withClient(url, async (client) => {
      const afterProject = (await rowsOf(client, `SELECT * FROM "project" WHERE "id" = $1`, [projectId]))[0];
      const origProject = beforeProject[0];
      expect(afterProject).toBeDefined();
      if (afterProject !== undefined && origProject !== undefined) {
        for (const [k, v] of Object.entries(origProject)) expect(afterProject[k], `project.${k}`).toEqual(v);
        expect(afterProject["meetingAutoRefine"]).toBe(false);
        expect(afterProject["meetingDefaultBoardId"]).toBeNull();
        expect(afterProject["meetingRefineProfileId"]).toBeNull();
      }

      const afterTask = (await rowsOf(client, `SELECT * FROM "task" WHERE "id" = $1`, [taskId]))[0];
      const origTask = beforeTask[0];
      expect(afterTask).toBeDefined();
      if (afterTask !== undefined && origTask !== undefined) {
        for (const [k, v] of Object.entries(origTask)) expect(afterTask[k], `task.${k}`).toEqual(v);
        expect(afterTask["meetingNoteId"]).toBeNull();
      }

      expect(await rowsOf(client, `SELECT * FROM "ticket" WHERE "id" = $1`, [ticketId])).toEqual(beforeTicket);

      const afterDraft = (await rowsOf(client, `SELECT * FROM "refine_draft" WHERE "id" = $1`, [draftId]))[0];
      const origDraft = beforeDraft[0];
      expect(afterDraft).toBeDefined();
      if (afterDraft !== undefined && origDraft !== undefined) {
        for (const [k, v] of Object.entries(origDraft)) expect(afterDraft[k], `refine_draft.${k}`).toEqual(v);
        expect(afterDraft["proposedTickets"]).toBeNull();
      }

      // Partial unique index on (projectId, googleDocId) WHERE googleDocId IS NOT NULL.
      const note1 = randomUUID();
      await client.query(
        `INSERT INTO "meeting_note" ("id", "organizationId", "projectId", "googleDocId", "sourceKind", "title", "updatedAt")
         VALUES ($1, $2, $3, 'doc-abc', 'gemini_notes', 'Weekly sync', now())`,
        [note1, organizationId, projectId],
      );
      await expect(
        client.query(
          `INSERT INTO "meeting_note" ("id", "organizationId", "projectId", "googleDocId", "sourceKind", "title", "updatedAt")
           VALUES ($1, $2, $3, 'doc-abc', 'gemini_notes', 'Duplicate doc', now())`,
          [randomUUID(), organizationId, projectId],
        ),
      ).rejects.toThrow(/meeting_note_project_doc_unique/);

      // Partial unique index on (projectId, conferenceRecordName) WHERE conferenceRecordName IS NOT NULL AND googleDocId IS NULL.
      await client.query(
        `INSERT INTO "meeting_note" ("id", "organizationId", "projectId", "conferenceRecordName", "sourceKind", "title", "updatedAt")
         VALUES ($1, $2, $3, 'conferenceRecords/conf-1', 'transcript', 'Transcript only', now())`,
        [randomUUID(), organizationId, projectId],
      );
      await expect(
        client.query(
          `INSERT INTO "meeting_note" ("id", "organizationId", "projectId", "conferenceRecordName", "sourceKind", "title", "updatedAt")
           VALUES ($1, $2, $3, 'conferenceRecords/conf-1', 'transcript', 'Duplicate transcript', now())`,
          [randomUUID(), organizationId, projectId],
        ),
      ).rejects.toThrow(/meeting_note_project_conference_unique/);

      // Unique (meetingNoteId, draftItemKey) on meeting_draft_ticket for idempotent multi-ticket creation.
      await client.query(
        `INSERT INTO "meeting_draft_ticket" ("id", "organizationId", "projectId", "meetingNoteId", "refineTaskId", "draftId", "draftItemKey", "boardId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 'fix-retry-loop', $7, now())`,
        [randomUUID(), organizationId, projectId, note1, taskId, draftId, boardId],
      );
      await expect(
        client.query(
          `INSERT INTO "meeting_draft_ticket" ("id", "organizationId", "projectId", "meetingNoteId", "refineTaskId", "draftId", "draftItemKey", "boardId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, 'fix-retry-loop', $7, now())`,
          [randomUUID(), organizationId, projectId, note1, taskId, draftId, boardId],
        ),
      ).rejects.toThrow(/meeting_draft_ticket_meetingNoteId_draftItemKey_key/);
    });
  }, 120_000);
});

describe("milestone 17 meeting notes FTS, isolation and composite FKs through Prisma", () => {
  const newGoogleConnector = (organizationId: string, memberId: string) =>
    test.db.libraryItem.create({
      data: {
        organizationId,
        kind: "mcp_server",
        name: `google-docs-${randomBytes(3).toString("hex")}`,
        sourceKind: "gallery",
        source: { kind: "gallery", slug: "google-docs" },
        gallerySlug: "google-docs",
        installedByMemberId: memberId,
      },
    });

  it("F-181/c4, F-180/c5: generated english + simple FTS indexes rank MeetingNote matches while keeping MemoryNote completely separate, and blob/source deletes preserve the note", async () => {
    const { a } = fixture;
    const connector = await newGoogleConnector(a.organization.id, a.admin.id);
    const source = await test.db.meetingSource.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        googleConnectionId: connector.id,
        kind: "meet_space",
        externalId: `abc-${randomBytes(2).toString("hex")}-xyz`,
        label: "Backend standup",
      },
    });
    const snapshotBlob = await test.db.blob.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        store: "postgres",
        key: `meeting-snap-${randomUUID()}`,
        purpose: "meeting_note_snapshot",
        contentType: "text/markdown",
        size: 64,
        sha256: "a".repeat(64),
      },
    });
    const transcriptBlob = await test.db.blob.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        store: "postgres",
        key: `meeting-tx-${randomUUID()}`,
        purpose: "meeting_transcript",
        contentType: "text/markdown",
        size: 128,
        sha256: "b".repeat(64),
      },
    });
    const note = await test.db.meetingNote.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        meetingSourceId: source.id,
        googleDocId: `doc-fts-${randomUUID()}`,
        sourceKind: "gemini_notes",
        title: "Checkout throttling retrospective",
        attendanceTrust: "internal_only",
        participants: [{ kind: "signedinUser", displayName: "Ana", email: "ana@acme.test", external: false }],
        decisions: [{ text: "Keep retry backoff capped at 30s", status: "Aligned" }],
        actionItems: [{ text: "Fix ENG-429 rate-limiter jitter", assigneeName: "Ana", assigneeEmail: "ana@acme.test" }],
        quickNotesMarkdown: "Discussed ENG-429 rate-limiting retries during checkout bursts.",
        fullNotesMarkdown: "Agreed on exponential backoff and jitter.",
        snapshotBlobId: snapshotBlob.id,
        transcriptBlobId: transcriptBlob.id,
      },
    });

    // English FTS (`searchVector`) matches stemmed words ("throttle" -> "throttling") and weights title A.
    const englishHits = await test.db.$queryRaw<readonly { readonly id: string }[]>`
      SELECT "id" FROM "meeting_note"
      WHERE "projectId" = ${a.openProject.id} AND "searchVector" @@ websearch_to_tsquery('english', 'throttle checkout')`;
    expect(englishHits.map((r) => r.id)).toContain(note.id);

    // Simple FTS (`vector`) matches exact ticket identifiers ("ENG-429").
    const simpleHits = await test.db.$queryRaw<readonly { readonly id: string }[]>`
      SELECT "id" FROM "meeting_note"
      WHERE "projectId" = ${a.openProject.id} AND "vector" @@ plainto_tsquery('simple', 'ENG-429')`;
    expect(simpleHits.map((r) => r.id)).toContain(note.id);

    // MemoryNote stays completely separate: zero rows inserted into memory_note.
    expect(await test.db.memoryNote.count({ where: { organizationId: a.organization.id } })).toBe(0);

    // Deleting the MeetingSource or Blobs clears their references via column-specific ON DELETE SET NULL without deleting the MeetingNote.
    await test.db.meetingSource.delete({ where: { id: source.id } });
    await test.db.blob.delete({ where: { id: snapshotBlob.id } });
    await test.db.blob.delete({ where: { id: transcriptBlob.id } });
    const kept = await test.db.meetingNote.findUniqueOrThrow({
      where: { id: note.id },
      select: { projectId: true, meetingSourceId: true, snapshotBlobId: true, transcriptBlobId: true },
    });
    expect(kept).toEqual({ projectId: a.openProject.id, meetingSourceId: null, snapshotBlobId: null, transcriptBlobId: null });
  });

  it("F-180/c1, F-182/c1, F-182/c6, F-183/c5: composite FKs prevent cross-organization and cross-project references across all five meeting tables", async () => {
    const { a, b } = fixture;
    const connA = await newGoogleConnector(a.organization.id, a.admin.id);
    const connB = await newGoogleConnector(b.organization.id, b.admin.id);

    // MeetingSource refuses cross-org project or cross-org Google connection.
    await expect(
      test.db.meetingSource.create({
        data: {
          organizationId: a.organization.id,
          projectId: b.project.id,
          googleConnectionId: connA.id,
          kind: "drive_folder",
          externalId: "folder-cross-1",
          label: "Cross",
        },
      }),
    ).rejects.toThrow(/meeting_source_projectId_organizationId_fkey/);
    await expect(
      test.db.meetingSource.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.openProject.id,
          googleConnectionId: connB.id,
          kind: "drive_folder",
          externalId: "folder-cross-2",
          label: "Cross",
        },
      }),
    ).rejects.toThrow(/meeting_source_googleConnectionId_organizationId_fkey/);

    // MeetingNote in openProject cannot be linked to a task or ticket in restrictedProject (same org, different project).
    const noteOpen = await test.db.meetingNote.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.openProject.id,
        googleDocId: `doc-iso-${randomUUID()}`,
        sourceKind: "pasted_doc",
        title: "Open project note",
      },
    });
    const taskRestricted = await test.db.task.create({
      data: {
        organizationId: a.organization.id,
        projectId: a.restrictedProject.id,
        kind: "refine",
        source: "meeting_note",
        title: "Restricted refine",
        branchName: `ostra/${randomBytes(4).toString("hex")}-res`,
      },
    });
    await expect(
      test.db.meetingNoteTaskLink.create({
        data: {
          organizationId: a.organization.id,
          projectId: a.restrictedProject.id,
          meetingNoteId: noteOpen.id,
          taskId: taskRestricted.id,
          attachedVia: "manual",
        },
      }),
    ).rejects.toThrow(/meeting_note_task_link_meetingNoteId_projectId_fkey/);
    await expect(
      test.db.task.update({
        where: { id: taskRestricted.id },
        data: { meetingNoteId: noteOpen.id },
      }),
    ).rejects.toThrow(/task_meetingNoteId_projectId_fkey/);

    // All five models are listed as project-scoped in the isolation suite and build cleanly across org A (open & restricted) and org B.
    const models = ["MeetingSource", "MeetingNote", "MeetingNoteTicketLink", "MeetingNoteTaskLink", "MeetingDraftTicket"] as const;
    for (const model of models) {
      expect(isolationModelNames()).toContain(model);
      expect(isolationProjectModels.has(model), model).toBe(true);
    }
    const rowsA = await buildIsolationRows(test.db, { organizationId: a.organization.id, memberId: a.admin.id, userId: a.admin.userId }, [a.openProject.id, a.restrictedProject.id]);
    const rowsB = await buildIsolationRows(test.db, { organizationId: b.organization.id, memberId: b.admin.id, userId: b.admin.userId }, [b.project.id]);
    for (const model of models) {
      expect(rowsA.get(a.openProject.id)?.get(model), `A-open:${model}`).toBeDefined();
      expect(rowsA.get(a.restrictedProject.id)?.get(model), `A-restricted:${model}`).toBeDefined();
      expect(rowsB.get(b.project.id)?.get(model), `B:${model}`).toBeDefined();
    }
  });
});
