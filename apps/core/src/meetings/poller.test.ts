import { createLogger, systemClock as adapterClock } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import {
  createGeminiMeetingNotesDocFixture,
  createGoogleMeetFolderFixture,
  createMeetConferenceFixture,
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_MIME_SHORTCUT,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_DRIVE_READONLY,
  GOOGLE_SCOPE_MEET_READONLY,
  startFakeGoogleMeetServer,
} from "@ostra/adapter-sdk/testing";
import type { FakeGoogleMeetServer } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import { postgresAuditLog } from "@ostra/domain";
import type { Clock, EnqueueOptions, JobName, JobPayload, JobQueue } from "@ostra/domain";
import {
  blobIdSchema,
  libraryItemIdSchema,
  meetingSourceIdSchema,
  organizationIdSchema,
  projectIdSchema,
} from "@ostra/protocol";
import type { LibraryItemId, MeetingNoteId, OrganizationId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createBlobService } from "../blobs/blob-service.ts";
import type { BlobService } from "../blobs/blob-service.ts";
import { FakeSecretStore } from "../testing/fake-adapters.ts";
import {
  importMeetingByUrl,
  importRecentConference,
  listRecentConferences,
} from "./ingest.ts";
import {
  clampMeetingsPollMinutes,
  disconnectGoogleMeetingConnection,
  MEETING_CONFERENCE_BACKOFF_SECONDS,
  meetingsPollCron,
  nextConferenceBackoffDelayMs,
  pollAllMeetingSources,
  pollMeetingSource,
  removeMeetingSource,
  runPollConference,
} from "./poller.ts";
import type { MeetingPollerDeps } from "./poller.ts";

// Milestone 17, Ticket 06 (F-180/c2..c7, F-181/c2..c4, F-182/c1, F-183/c2):
// Integration tests against real Postgres + `startFakeGoogleMeetServer` proving zero-Pub/Sub
// polling, folder + shortcut sync, recurring Meet space polling + STARTED/ENDED exponential backoff,
// pre-30-day participant & transcript snapshotting surviving conference 404, 403/404 graceful
// handling, manual paste + recent picker, Outside attendees classification, MemoryNote isolation,
// deterministic ticket-key linking with zero duplicates, auto-refine safety gate, disconnect &
// fresh-install zero-call behavior, and IDs-only audit/logging.

let testDb: TestDatabase;
let fixture: IsolationFixture;
let blobs: BlobService;
const secretStore = new FakeSecretStore();
const logRecords: LogRecord[] = [];
const logger = createLogger((record) => {
  logRecords.push(record);
});

let currentTimeMs = Date.parse("2026-12-10T11:00:00.000Z");
const clock: Clock = { now: () => currentTimeMs };

type RecordedJob = {
  readonly job: JobName;
  readonly payload: unknown;
  readonly options: EnqueueOptions | undefined;
};

const recordedJobs: RecordedJob[] = [];
const fakeJobQueue: JobQueue = {
  enqueueInTx: <N extends JobName>(
    _tx: unknown,
    job: N,
    payload: JobPayload<N>,
    options?: EnqueueOptions,
  ): Promise<void> => {
    recordedJobs.push({ job, payload, options });
    return Promise.resolve();
  },
};

const servers: FakeGoogleMeetServer[] = [];

const startFake = async (
  ...args: Parameters<typeof startFakeGoogleMeetServer>
): Promise<FakeGoogleMeetServer> => {
  const server = await startFakeGoogleMeetServer(...args);
  servers.push(server);
  return server;
};

const putSecret = async (organizationId: OrganizationId, purpose: string, value: string): Promise<string> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) {
    throw new Error(`secretStore.put failed: ${stored.error.code}`);
  }
  return stored.value;
};

const seedGoogleConnection = async (
  organizationId: OrganizationId,
  server: FakeGoogleMeetServer,
  options: {
    readonly name: string;
    readonly projectScope?: "all" | "selected";
    readonly projectIds?: readonly ProjectId[];
    readonly workspaceDomain?: string;
    readonly healthState?: "active" | "disconnected" | "needs_reauth";
  },
): Promise<LibraryItemId> => {
  const tokens = server.issueTestToken({
    scopes: [GOOGLE_SCOPE_MEET_READONLY, GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY],
    principal: `sync@${options.workspaceDomain ?? "acme.example"}`,
  });
  const accessRef = await putSecret(organizationId, "mcp.oauth.access-token", tokens.accessToken);
  const refreshRef = await putSecret(organizationId, "mcp.oauth.refresh-token", tokens.refreshToken);

  const clientReg = await testDb.db.oAuthClientRegistration.upsert({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId,
        issuer: server.origin,
        registrationMode: "preregistered",
      },
    },
    create: {
      organizationId,
      issuer: server.origin,
      clientId: "google-meet-test-client",
      registrationMode: "preregistered",
      applicationType: "web",
    },
    update: {},
    select: { id: true },
  });

  const item = await testDb.db.libraryItem.create({
    data: {
      organizationId,
      kind: "mcp_server",
      name: options.name,
      sourceKind: "well_known",
      source: { kind: "google-meet-test" },
      gallerySlug: "google-docs",
      projectScope: options.projectScope ?? "all",
      healthState: options.healthState ?? "active",
      externalIdentity: {
        workspaceDomain: options.workspaceDomain ?? "acme.example",
        accountEmail: `sync@${options.workspaceDomain ?? "acme.example"}`,
      },
      installedByMemberId: fixture.a.admin.id,
    },
    select: { id: true },
  });

  for (const projectId of options.projectIds ?? []) {
    await testDb.db.libraryItemProject.create({
      data: {
        organizationId,
        itemId: item.id,
        projectId,
        addedByMemberId: fixture.a.admin.id,
      },
    });
  }

  await testDb.db.oAuthGrant.create({
    data: {
      organizationId,
      itemId: item.id,
      issuer: server.origin,
      resource: server.origin,
      authorizationEndpoint: server.authUrl,
      tokenEndpoint: server.tokenUrl,
      clientRegistrationId: clientReg.id,
      accessTokenSecretRef: accessRef,
      refreshTokenSecretRef: refreshRef,
      scopesGranted: [GOOGLE_SCOPE_MEET_READONLY, GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY],
      expiresAt: new Date(currentTimeMs + 3_600_000),
      authorizedByMemberId: fixture.a.admin.id,
    },
  });

  return libraryItemIdSchema.parse(item.id);
};

const makePollerDeps = (
  server: FakeGoogleMeetServer,
  extra: Partial<MeetingPollerDeps> = {},
): MeetingPollerDeps => ({
  db: testDb.db,
  jobs: fakeJobQueue,
  secretStore,
  blobs,
  audit: postgresAuditLog,
  clock,
  logger,
  outbound: { fetch: globalThis.fetch, serverVersion: "0.0.0-test" },
  apiBaseUrlOverride: server.origin,
  ...extra,
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  fixture = await seedIsolationFixture(testDb.db);
  blobs = createBlobService({
    db: testDb.db,
    settings: { kind: "postgres", maxBytes: 16 * 1024 * 1024 },
    context: { logger, clock: adapterClock },
  });
}, 60_000);

afterAll(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
  await testDb.dispose();
});

beforeEach(async () => {
  recordedJobs.length = 0;
  logRecords.length = 0;
  currentTimeMs = Date.parse("2026-12-10T11:00:00.000Z");
  await testDb.db.meetingDraftTicket.deleteMany({});
  await testDb.db.meetingNoteTaskLink.deleteMany({});
  await testDb.db.meetingNoteTicketLink.deleteMany({});
  await testDb.db.meetingNote.deleteMany({});
  await testDb.db.meetingSource.deleteMany({});
  await testDb.db.auditEntry.deleteMany({ where: { action: { startsWith: "meeting." } } });
  await testDb.db.project.updateMany({
    data: { meetingAutoRefine: false },
  });
});

describe("Milestone 17 Ticket 06: Google Meet zero-Pub/Sub polling, ingestion, snapshots & ticket linking", () => {
  it("F-180/c6: fresh install with no MeetingSource makes zero outbound requests and clamps OSTRA_MEETINGS_POLL_MINUTES", async () => {
    expect(clampMeetingsPollMinutes(undefined)).toBe(5);
    expect(clampMeetingsPollMinutes(0)).toBe(1);
    expect(clampMeetingsPollMinutes(120)).toBe(60);
    expect(meetingsPollCron(5)).toBe("*/5 * * * *");
    expect(meetingsPollCron(1)).toBe("* * * * *");
    expect(meetingsPollCron(60)).toBe("0 * * * *");

    const server = await startFake();
    const deps = makePollerDeps(server);
    const summary = await pollAllMeetingSources(deps);

    expect(summary.sourcesFound).toBe(0);
    expect(summary.results).toEqual([]);
    expect(server.requests.length).toBe(0);
  });

  it("F-180/c2: Drive folder + shortcut sync resolves Google Meet/<subfolder> and shortcuts, tracks drivePageToken, and isolates projects", async () => {
    const folderFixture = createGoogleMeetFolderFixture({
      notesDocId: "gdoc-folder-sync-1",
      shortcutId: "shortcut-folder-sync-1",
      includeVidFile: true,
      includeTrashedShortcut: true,
    });
    const server = await startFake({
      documents: [folderFixture.notesDoc],
      driveFiles: folderFixture.driveFiles,
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectA = projectIdSchema.parse(fixture.a.openProject.id);
    const projectB = await testDb.db.project.create({
      data: { organizationId: orgId, name: "Client B Isolated", slug: "client-b-isolated" },
      select: { id: true },
    });

    const googleConnId = await seedGoogleConnection(orgId, server, {
      name: "Google Workspace Folder Sync",
      projectScope: "selected",
      projectIds: [projectA],
    });

    const source = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId: projectA,
        googleConnectionId: googleConnId,
        kind: "drive_folder",
        externalId: folderFixture.projectFolderId,
        label: "Project A Meetings",
      },
    });

    const deps = makePollerDeps(server);
    const first = await pollAllMeetingSources(deps);
    expect(first.sourcesFound).toBe(1);
    expect(first.results[0]?.status).toBe("ok");
    expect(first.results[0]?.ingestedCount).toBe(1);

    // Must have sent includeTabsContent=true to read both Quick notes and Full notes.
    const docReq = server.requests.find((r) => r.pathname === "/v1/documents/gdoc-folder-sync-1");
    expect(docReq?.query["includeTabsContent"]).toBe("true");

    const notesA = await testDb.db.meetingNote.findMany({ where: { projectId: projectA } });
    const notesB = await testDb.db.meetingNote.findMany({ where: { projectId: projectB.id } });
    expect(notesA).toHaveLength(1);
    expect(notesB).toHaveLength(0);
    expect(notesA[0]?.googleDocId).toBe("gdoc-folder-sync-1");
    expect(notesA[0]?.quickNotesMarkdown).toContain("zero-Pub/Sub");
    expect(notesA[0]?.fullNotesMarkdown).toContain("without Cloud Pub/Sub");
    expect(notesA[0]?.snapshotBlobId).not.toBeNull();

    // drivePageToken saved for incremental changes.list polling.
    const updatedSource = await testDb.db.meetingSource.findUniqueOrThrow({ where: { id: source.id } });
    expect(updatedSource.drivePageToken).not.toBeNull();

    // Add a second doc via Drive shortcut into Project A's folder; incremental changes.list picks it up.
    const secondDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-folder-sync-2",
      title: "Retro - Notes by Gemini",
      revisionId: "rev-2-initial",
    });
    server.upsertDocument(secondDoc);
    server.upsertDriveFile({
      id: "shortcut-folder-sync-2",
      name: "Retro shortcut",
      mimeType: GOOGLE_MIME_SHORTCUT,
      parents: [folderFixture.projectFolderId],
      shortcutDetails: { targetId: secondDoc.documentId, targetMimeType: GOOGLE_MIME_DOCUMENT },
    });

    const second = await pollAllMeetingSources(deps);
    expect(second.results[0]?.status).toBe("ok");
    expect(second.results[0]?.ingestedCount).toBe(1);
    expect(server.requests.some((r) => r.pathname === "/drive/v3/changes")).toBe(true);

    const allNotesA = await testDb.db.meetingNote.findMany({ where: { projectId: projectA } });
    expect(allNotesA).toHaveLength(2);
  });

  it("F-180/c4: recurring Meet space polling schedules bounded exponential backoff on STARTED/ENDED until FILE_GENERATED and skips unchanged revisions", async () => {
    expect(MEETING_CONFERENCE_BACKOFF_SECONDS).toEqual([120, 300, 600, 1200, 2400]);
    expect(nextConferenceBackoffDelayMs(0, 0, 0)).toBe(120_000);
    expect(nextConferenceBackoffDelayMs(1, 0, 120_000)).toBe(300_000);
    expect(nextConferenceBackoffDelayMs(4, 0, 7_000_000)).toBeNull();

    const doc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-space-1",
      revisionId: "rev-v1",
      ticketKey: "ENG-42",
    });
    const conf = createMeetConferenceFixture({
      id: "conf-backoff-1",
      meetingCode: "abc-defg-hij",
      smartNoteId: "sn-backoff-1",
      smartNoteState: "ENDED",
      smartNoteDocId: doc.documentId,
      transcriptId: "tr-backoff-1",
      transcriptState: "FILE_GENERATED",
    });

    const server = await startFake({
      documents: [doc],
      conferenceRecords: [conf],
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);
    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Meet Space Poll" });

    const source = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "abc-defg-hij",
        label: "Weekly Sprint",
      },
    });
    const sourceId = meetingSourceIdSchema.parse(source.id);

    const deps = makePollerDeps(server);
    const firstPoll = await pollMeetingSource(deps, sourceId);
    expect(firstPoll.status).toBe("ok");
    expect(firstPoll.ingestedCount).toBe(0);
    expect(firstPoll.pendingScheduledCount).toBe(1);
    expect(recordedJobs).toHaveLength(1);
    expect(recordedJobs[0]?.job).toBe("meetings.poll-conference");
    expect(recordedJobs[0]?.options?.startAfterMs).toBe(120_000);

    // Run backoff attempt 0 while still ENDED -> schedules attempt 1 at 300s.
    currentTimeMs += 120_000;
    const retry0 = await runPollConference(deps, {
      organizationId: orgId,
      projectId,
      sourceId,
      conferenceRecordName: "conferenceRecords/conf-backoff-1",
      attempt: 0,
      startedAtMs: currentTimeMs - 120_000,
    });
    expect(retry0).toEqual({ status: "requeued", nextAttempt: 1 });
    expect(recordedJobs[1]?.options?.startAfterMs).toBe(300_000);

    // Transition smartNote to FILE_GENERATED -> backoff poll ingests the note cleanly!
    server.setSmartNoteState("conf-backoff-1", "sn-backoff-1", {
      state: "FILE_GENERATED",
      docsDestination: { document: doc.documentId },
    });
    currentTimeMs += 300_000;
    const retry1 = await runPollConference(deps, {
      organizationId: orgId,
      projectId,
      sourceId,
      conferenceRecordName: "conferenceRecords/conf-backoff-1",
      attempt: 1,
      startedAtMs: currentTimeMs - 420_000,
    });
    expect(retry1.status).toBe("ingested");

    // Re-poll with unchanged revisionId -> unchanged, zero duplicate rows.
    const unchangedPoll = await pollMeetingSource(deps, sourceId);
    expect(unchangedPoll.ingestedCount).toBe(0);
    expect(unchangedPoll.unchangedCount).toBe(1);
    expect(await testDb.db.meetingNote.count({ where: { projectId } })).toBe(1);

    // Bump revisionId -> note updates in place.
    server.upsertDocument(
      createGeminiMeetingNotesDocFixture({
        documentId: "gdoc-space-1",
        title: "Sprint Planning - Updated Notes",
        revisionId: "rev-v2",
      }),
    );
    const updatedPoll = await pollMeetingSource(deps, sourceId);
    expect(updatedPoll.ingestedCount).toBe(1);
    const note = await testDb.db.meetingNote.findFirstOrThrow({ where: { projectId, googleDocId: "gdoc-space-1" } });
    expect(note.googleDocRevisionId).toBe("rev-v2");
    expect(note.title).toBe("Sprint Planning - Updated Notes");
  });

  it("F-180/c3: manual URL paste (including non-conference Docs) and recent meetings picker import", async () => {
    const nonConferenceDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-zoom-manual-1",
      title: "In-person Design Review",
      revisionId: "rev-manual-1",
    });
    const confDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-recent-conf-1",
      title: "Architecture Sync",
      revisionId: "rev-recent-1",
    });
    const conf = createMeetConferenceFixture({
      id: "conf-recent-1",
      meetingCode: "xyz-abcd-efg",
      startTime: "2026-12-09T14:00:00.000Z",
      endTime: "2026-12-09T14:30:00.000Z",
      smartNoteDocId: confDoc.documentId,
    });
    const server = await startFake({
      documents: [nonConferenceDoc, confDoc],
      conferenceRecords: [conf],
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);
    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Manual & Picker" });
    const deps = makePollerDeps(server);

    // 1. Pasted non-conference Google Docs URL -> attendanceTrust: "unknown", sourceKind: "pasted_doc".
    const pasted = await importMeetingByUrl(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      urlOrCode: `https://docs.google.com/document/d/${nonConferenceDoc.documentId}/edit`,
    });
    expect(pasted.ok).toBe(true);
    if (pasted.ok) {
      expect(pasted.result.sourceKind).toBe("pasted_doc");
      expect(pasted.result.attendanceTrust).toBe("unknown");
    }

    // 2. Recent meetings picker lists without importing.
    const recent = await listRecentConferences(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      days: 30,
    });
    expect(recent.ok).toBe(true);
    if (recent.ok) {
      expect(recent.conferences.map((c) => c.id)).toContain("conf-recent-1");
    }
    expect(await testDb.db.meetingNote.count({ where: { projectId } })).toBe(1);

    // 3. Importing selected recent conference ingests it as gemini_notes.
    const picked = await importRecentConference(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      conferenceRecordName: "conferenceRecords/conf-recent-1",
    });
    expect(picked.ok).toBe(true);
    if (picked.ok) {
      expect(picked.result.sourceKind).toBe("gemini_notes");
      expect(picked.result.attendanceTrust).toBe("internal_only");
    }
    expect(await testDb.db.meetingNote.count({ where: { projectId } })).toBe(2);
  });

  it("F-180/c5 & F-181/c2: pre-30-day participant & transcript snapshots survive conference 404, transcript fallback works, and 403/404 are handled gracefully", async () => {
    const doc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-snapshot-1",
      revisionId: "rev-snap-1",
    });
    const forbiddenDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-forbidden-403",
      forbidden: true,
    });
    const deletedDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-deleted-404",
      deleted: true,
    });
    const confWithNotes = createMeetConferenceFixture({
      id: "conf-snap-1",
      meetingCode: "aaa-bbbb-ccc",
      smartNoteDocId: doc.documentId,
      transcriptDocId: "gdoc-transcript-1",
    });
    const confTranscriptOnly = createMeetConferenceFixture({
      id: "conf-transcript-only",
      meetingCode: "ddd-eeee-fff",
      includeSmartNote: false,
      transcriptId: "tr-only-1",
      transcriptState: "FILE_GENERATED",
      // No transcript Doc -> exercises pure transcripts.entries fallback!
      transcriptDocId: "gdoc-nonexistent-transcript",
    });

    const server = await startFake({
      documents: [doc, forbiddenDoc, deletedDoc],
      conferenceRecords: [confWithNotes, confTranscriptOnly],
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);
    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Snapshot Test" });
    const deps = makePollerDeps(server);

    const space1 = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "aaa-bbbb-ccc",
        label: "Snap Call",
      },
    });
    const space2 = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "ddd-eeee-fff",
        label: "Transcript Only Call",
      },
    });

    const polled1 = await pollMeetingSource(deps, meetingSourceIdSchema.parse(space1.id));
    expect(polled1.status).toBe("ok");
    expect(polled1.ingestedCount).toBe(1);

    const polled2 = await pollMeetingSource(deps, meetingSourceIdSchema.parse(space2.id));
    expect(polled2.status).toBe("ok");
    expect(polled2.ingestedCount).toBe(1);

    // Expire conference records (30-day Meet API expiry -> 404).
    server.expireConference("conf-snap-1", true);
    server.expireConference("conf-transcript-only", true);

    // Snapshotted participants and transcript blobs remain fully readable!
    const snapNote = await testDb.db.meetingNote.findFirstOrThrow({
      where: { projectId, googleDocId: doc.documentId },
    });
    expect(Array.isArray(snapNote.participants)).toBe(true);
    expect(Array.isArray(snapNote.participants) ? snapNote.participants.length : 0).toBeGreaterThanOrEqual(2);
    expect(snapNote.transcriptBlobId).not.toBeNull();
    expect(snapNote.snapshotBlobId).not.toBeNull();

    const transcriptBlob = await blobs.read(orgId, blobIdSchema.parse(snapNote.transcriptBlobId));
    expect(transcriptBlob.ok).toBe(true);
    if (transcriptBlob.ok) {
      const text = new TextDecoder().decode(transcriptBlob.value.bytes);
      expect(text).toContain("Ana Silva");
      expect(text).toContain("ENG-42");
    }

    const fallbackNote = await testDb.db.meetingNote.findFirstOrThrow({
      where: { projectId, conferenceRecordName: "conferenceRecords/conf-transcript-only" },
    });
    expect(fallbackNote.sourceKind).toBe("transcript");
    expect(fallbackNote.googleDocId).toBeNull();
    expect(fallbackNote.transcriptBlobId).not.toBeNull();

    // Graceful 403 and 404 handling without crashing.
    const res403 = await importMeetingByUrl(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      urlOrCode: `https://docs.google.com/document/d/${forbiddenDoc.documentId}/edit`,
    });
    expect(res403.ok).toBe(false);
    if (!res403.ok) {
      expect(res403.status).toBe(403);
    }

    const res404 = await importMeetingByUrl(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      urlOrCode: `https://docs.google.com/document/d/${deletedDoc.documentId}/edit`,
    });
    expect(res404.ok).toBe(false);
    if (!res404.ok) {
      expect(res404.status).toBe(404);
    }
  });

  it("F-181/c3, F-181/c4, F-183/c2: classifies Outside attendees, keeps MemoryNote untouched, triggers auto-refine at most once and blocks Outside attendees", async () => {
    const internalDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-internal-1",
      title: "Internal Sync",
      revisionId: "rev-int-1",
    });
    const externalDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-external-1",
      title: "Customer Sync",
      revisionId: "rev-ext-1",
    });
    const internalConf = createMeetConferenceFixture({
      id: "conf-internal-1",
      meetingCode: "int-ernl-one",
      smartNoteDocId: internalDoc.documentId,
      outsideAttendees: false,
    });
    const externalConf = createMeetConferenceFixture({
      id: "conf-external-1",
      meetingCode: "ext-ernl-two",
      smartNoteDocId: externalDoc.documentId,
      outsideAttendees: true,
    });
    const server = await startFake({
      documents: [internalDoc, externalDoc],
      conferenceRecords: [internalConf, externalConf],
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);
    await testDb.db.project.update({
      where: { id: projectId },
      data: { meetingAutoRefine: true },
    });

    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Auto-Refine Test" });
    const triggeredNoteIds: MeetingNoteId[] = [];
    const deps = makePollerDeps(server, {
      onAutoRefine: ({ meetingNoteId }) => {
        triggeredNoteIds.push(meetingNoteId);
        return Promise.resolve();
      },
    });

    const srcInternal = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "int-ernl-one",
        label: "Internal",
      },
    });
    const srcExternal = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "ext-ernl-two",
        label: "External",
      },
    });

    const memoryBefore = await testDb.db.memoryNote.count({ where: { organizationId: orgId } });

    await pollAllMeetingSources(deps);

    // Internal note triggered auto-refine once; external note was classified outside_attendees and skipped!
    const internalNote = await testDb.db.meetingNote.findFirstOrThrow({
      where: { projectId, googleDocId: internalDoc.documentId },
    });
    const externalNote = await testDb.db.meetingNote.findFirstOrThrow({
      where: { projectId, googleDocId: externalDoc.documentId },
    });

    expect(internalNote.attendanceTrust).toBe("internal_only");
    expect(internalNote.autoRefineTriggeredAt).not.toBeNull();
    expect(externalNote.attendanceTrust).toBe("outside_attendees");
    expect(externalNote.autoRefineTriggeredAt).toBeNull();
    expect(triggeredNoteIds).toEqual([internalNote.id]);

    // Revision update on internal note must NOT trigger a second auto-refine.
    server.upsertDocument(
      createGeminiMeetingNotesDocFixture({
        documentId: "gdoc-internal-1",
        title: "Internal Sync v2",
        revisionId: "rev-int-2",
      }),
    );
    await pollMeetingSource(deps, meetingSourceIdSchema.parse(srcInternal.id));
    expect(triggeredNoteIds).toHaveLength(1);

    // Audit recorded `meeting.auto_refine_skipped` for the external note.
    const skippedAudit = await testDb.db.auditEntry.findFirst({
      where: { organizationId: orgId, action: "meeting.auto_refine_skipped" },
    });
    expect(skippedAudit).not.toBeNull();

    // MemoryNote table completely untouched (F-181/c4).
    const memoryAfter = await testDb.db.memoryNote.count({ where: { organizationId: orgId } });
    expect(memoryAfter).toBe(memoryBefore);

    // Keep linter happy with unused srcExternal reference check.
    expect(srcExternal.id).toBeTruthy();
  });

  it("F-182/c1: deterministic ticket-key linking attaches matched tickets across Linear/Jira/GitHub with zero duplicates on re-poll", async () => {
    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);

    // Seed Linear, Jira, and GitHub Issues connections, boards, and cached tickets.
    const linearConn = await testDb.db.connection.create({
      data: { organizationId: orgId, kind: "linear", appId: "lin-app-1", name: "Linear Test" },
    });
    const jiraConn = await testDb.db.connection.create({
      data: {
        organizationId: orgId,
        kind: "jira",
        appId: "jira-cloud-1",
        name: "Jira Test",
        externalWorkspaceKey: "acme.atlassian.net",
      },
    });
    const ghConn = await testDb.db.connection.create({
      data: { organizationId: orgId, kind: "github_issues", appId: "gh-inst-1", name: "GitHub Issues Test" },
    });

    const linearBoard = await testDb.db.board.create({
      data: {
        organizationId: orgId,
        projectId,
        connectionId: linearConn.id,
        externalId: "team-eng",
        name: "Engineering",
        key: "ENG",
        statusMap: {},
      },
    });
    const jiraBoard = await testDb.db.board.create({
      data: {
        organizationId: orgId,
        projectId,
        connectionId: jiraConn.id,
        externalId: "10001",
        name: "Platform",
        key: "PLAT",
        statusMap: {},
      },
    });
    const ghBoard = await testDb.db.board.create({
      data: {
        organizationId: orgId,
        projectId,
        connectionId: ghConn.id,
        externalId: "acme/app",
        name: "acme/app",
        key: "acme/app",
        statusMap: {},
      },
    });

    const tLinear = await testDb.db.ticket.create({
      data: {
        organizationId: orgId,
        projectId,
        boardId: linearBoard.id,
        connectionId: linearConn.id,
        externalId: "lin-42",
        key: "ENG-42",
        title: "Polling backoff",
        url: "https://linear.app/acme/issue/ENG-42",
        trackerUpdatedAt: new Date(currentTimeMs),
      },
    });
    const tJira = await testDb.db.ticket.create({
      data: {
        organizationId: orgId,
        projectId,
        boardId: jiraBoard.id,
        connectionId: jiraConn.id,
        externalId: "jira-7",
        key: "PLAT-7",
        title: "Shortcut sync",
        url: "https://acme.atlassian.net/browse/PLAT-7",
        trackerUpdatedAt: new Date(currentTimeMs),
      },
    });
    const tGh = await testDb.db.ticket.create({
      data: {
        organizationId: orgId,
        projectId,
        boardId: ghBoard.id,
        connectionId: ghConn.id,
        externalId: "19",
        key: "acme/app#19",
        title: "Meeting notes badge",
        url: "https://github.com/acme/app/issues/19",
        trackerUpdatedAt: new Date(currentTimeMs),
      },
    });

    const server = await startFake({
      documents: [
        {
          documentId: "gdoc-ticket-links-1",
          title: "Tri-Tracker Triage ENG-42",
          revisionId: "rev-links-1",
          tabs: [
            {
              tabId: "t.quick",
              title: "Quick notes",
              paragraphs: [
                { text: "Summary", heading: "HEADING_2" },
                { text: "Reviewed ENG-42, PLAT-7, and #19 (also mentioned as acme/app#19 and ENG-42 again)." },
              ],
            },
          ],
        },
      ],
    });

    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Ticket Linking" });
    const deps = makePollerDeps(server);

    const first = await importMeetingByUrl(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      urlOrCode: "https://docs.google.com/document/d/gdoc-ticket-links-1/edit",
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(new Set(first.result.linkedTicketIds)).toEqual(new Set([tLinear.id, tJira.id, tGh.id]));
    }

    // Re-import (even after a revision bump) produces zero duplicate MeetingNoteTicketLink rows.
    server.upsertDocument({
      documentId: "gdoc-ticket-links-1",
      title: "Tri-Tracker Triage ENG-42",
      revisionId: "rev-links-2",
      tabs: [
        {
          tabId: "t.quick",
          title: "Quick notes",
          paragraphs: [
            { text: "Summary", heading: "HEADING_2" },
            { text: "Reviewed ENG-42, PLAT-7, and acme/app#19." },
          ],
        },
      ],
    });
    await importMeetingByUrl(deps, {
      organizationId: orgId,
      projectId,
      googleConnectionId: googleConnId,
      urlOrCode: "https://docs.google.com/document/d/gdoc-ticket-links-1/edit",
    });

    const links = await testDb.db.meetingNoteTicketLink.findMany({ where: { projectId } });
    expect(links).toHaveLength(3);
    expect(links.every((l) => l.linkSource === "auto")).toBe(true);
  });

  it("F-180/c6 & F-180/c7: disconnect/remove stops polling while preserving notes, and audit & log entries carry zero meeting content or emails", async () => {
    const secretMarkerTitle = "SUPER_SECRET_BOARD_TITLE_9991";
    const secretMarkerBody = "CONFIDENTIAL_MERGER_DETAILS_8882";
    const secretEmail = "ceo-private@acme.example";

    const doc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-audit-log-1",
      title: secretMarkerTitle,
      revisionId: "rev-audit-1",
    });
    const conf = createMeetConferenceFixture({
      id: "conf-audit-1",
      meetingCode: "sec-retc-all",
      smartNoteDocId: doc.documentId,
      entries: [
        {
          id: "e-secret",
          participant: "p-ana",
          text: `${secretMarkerBody} email ${secretEmail}`,
          startTime: "2026-12-10T10:03:00.000Z",
        },
      ],
    });

    const server = await startFake({
      documents: [doc],
      conferenceRecords: [conf],
    });

    const orgId = organizationIdSchema.parse(fixture.a.organization.id);
    const projectId = projectIdSchema.parse(fixture.a.openProject.id);
    const googleConnId = await seedGoogleConnection(orgId, server, { name: "Google Disconnect & Audit" });
    const deps = makePollerDeps(server);

    const source = await testDb.db.meetingSource.create({
      data: {
        organizationId: orgId,
        projectId,
        googleConnectionId: googleConnId,
        kind: "meet_space",
        externalId: "sec-retc-all",
        label: "Executive Call",
      },
    });
    const sourceId = meetingSourceIdSchema.parse(source.id);

    await pollAllMeetingSources(deps);
    expect(await testDb.db.meetingNote.count({ where: { projectId } })).toBe(1);

    // Disconnect halts future polls while preserving already-ingested MeetingNote rows.
    const reqsBeforeDisconnect = server.requests.length;
    const disc = await disconnectGoogleMeetingConnection(deps, {
      organizationId: orgId,
      googleConnectionId: googleConnId,
    });
    expect(disc.sourcesDisabled).toBe(1);

    const afterDisconnect = await pollAllMeetingSources(deps);
    expect(afterDisconnect.sourcesFound).toBe(0);
    expect(server.requests.length).toBe(reqsBeforeDisconnect);
    expect(await testDb.db.meetingNote.count({ where: { projectId } })).toBe(1);

    // Removing the MeetingSource also preserves the MeetingNote (`meetingSourceId` becomes null).
    const removed = await removeMeetingSource(deps, {
      organizationId: orgId,
      projectId,
      sourceId,
    });
    expect(removed.removed).toBe(true);
    const preserved = await testDb.db.meetingNote.findFirstOrThrow({ where: { projectId } });
    expect(preserved.meetingSourceId).toBeNull();

    // Verify audit entries and every single log record contain ZERO meeting titles, bodies, transcripts, or emails!
    const audits = await testDb.db.auditEntry.findMany({
      where: { organizationId: orgId, action: { startsWith: "meeting." } },
    });
    expect(audits.some((a) => a.action === "meeting.note_imported")).toBe(true);
    expect(audits.some((a) => a.action === "meeting.source_removed")).toBe(true);

    const auditSerialized = JSON.stringify(audits);
    const logsSerialized = JSON.stringify(logRecords);
    for (const forbidden of [secretMarkerTitle, secretMarkerBody, secretEmail, "ana@acme.example", "ben@acme.example"]) {
      expect(auditSerialized).not.toContain(forbidden);
      expect(logsSerialized).not.toContain(forbidden);
    }
  });
});
