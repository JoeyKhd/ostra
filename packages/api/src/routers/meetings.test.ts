import { randomUUID } from "node:crypto";

import {
  createGeminiMeetingNotesDocFixture,
  GOOGLE_MIME_FOLDER,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_DRIVE_READONLY,
  GOOGLE_SCOPE_MEET_READONLY,
  startFakeGoogleMeetServer,
} from "@ostra/adapter-sdk/testing";
import type { FakeGoogleMeetServer } from "@ostra/adapter-sdk/testing";
import { mapMember } from "@ostra/db";
import type { SeededMember } from "@ostra/db/testing";
import { saveDraft } from "@ostra/domain";
import {
  agentProfileIdSchema,
  boardIdSchema,
  connectionIdSchema,
  draftItemKeySchema,
  libraryItemIdSchema,
  meetingNoteIdSchema,
  organizationIdSchema,
  projectIdSchema,
  taskIdSchema,
  ticketIdSchema,
} from "@ostra/protocol";
import type { BoardId, ConnectionId, LibraryItemId, OrganizationId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createApiHarness,
  seedBoard,
  seedConnectionAndModel,
  seedLinearConnection,
  seedProject,
  seedTask,
  seedTicket,
  trpcFailure,
} from "../testing/index.ts";
import type { ApiHarness } from "../testing/index.ts";

let fakeGoogle: FakeGoogleMeetServer;
let harness: ApiHarness;
let world: Awaited<ReturnType<typeof seedConnectionAndModel>>;

let unique = 0;
const label = (prefix: string): string => {
  unique += 1;
  return `${prefix}-${String(unique)}-${randomUUID().slice(0, 6)}`;
};

const seedMember = async (
  organizationId: OrganizationId,
  options: { readonly role?: "admin" | "member"; readonly email?: string; readonly name?: string; readonly githubLogin?: string | null } = {},
): Promise<SeededMember> => {
  const slug = label("person");
  const user = await harness.test.db.user.create({
    data: {
      id: randomUUID(),
      name: options.name ?? slug,
      email: options.email ?? `${slug}@acme.example`,
      username: slug,
      ...(options.githubLogin === undefined ? {} : { githubLogin: options.githubLogin }),
    },
  });
  return mapMember(
    await harness.test.db.member.create({
      data: {
        id: randomUUID(),
        organizationId,
        userId: user.id,
        role: options.role ?? "member",
        createdAt: new Date(),
      },
    }),
  );
};

const seedGoogleWorkspaceConnection = async (options: {
  readonly organizationId: OrganizationId;
  readonly installedByMemberId: string;
  readonly projectScope: "all" | "selected";
  readonly projectIds?: readonly ProjectId[];
  readonly workspaceDomain?: string;
  readonly scopes?: readonly string[];
}): Promise<{ readonly connectionId: LibraryItemId; readonly accessToken: string; readonly refreshToken: string }> => {
  const token = fakeGoogle.issueTestToken({
    principal: `notes-bot@${options.workspaceDomain ?? "acme.example"}`,
    scopes: options.scopes ?? [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY, GOOGLE_SCOPE_MEET_READONLY],
  });
  const savedAccess = await harness.fakes.secretStore.put(
    { organizationId: options.organizationId, purpose: "oauth_access_token" },
    token.accessToken,
  );
  if (!savedAccess.ok) throw new Error("failed to store test access token");
  const savedRefresh = await harness.fakes.secretStore.put(
    { organizationId: options.organizationId, purpose: "oauth_refresh_token" },
    token.refreshToken,
  );
  if (!savedRefresh.ok) throw new Error("failed to store test refresh token");

  const item = await harness.test.db.libraryItem.create({
    data: {
      organizationId: options.organizationId,
      kind: "mcp_server",
      name: label("Google Workspace"),
      sourceKind: "registry",
      source: { kind: "registry", name: "google-docs" },
      installedByMemberId: options.installedByMemberId,
      gallerySlug: "google-docs",
      projectScope: options.projectScope,
      healthState: "active",
      externalIdentity: {
        workspaceDomain: options.workspaceDomain ?? "acme.example",
        accountEmail: `notes-bot@${options.workspaceDomain ?? "acme.example"}`,
      },
    },
  });

  if (options.projectScope === "selected" && options.projectIds !== undefined && options.projectIds.length > 0) {
    await harness.test.db.libraryItemProject.createMany({
      data: options.projectIds.map((projectId) => ({
        organizationId: options.organizationId,
        itemId: item.id,
        projectId,
        addedByMemberId: options.installedByMemberId,
      })),
    });
  }

  const reg = await harness.test.db.oAuthClientRegistration.upsert({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId: options.organizationId,
        issuer: fakeGoogle.origin,
        registrationMode: "preregistered",
      },
    },
    update: {},
    create: {
      organizationId: options.organizationId,
      issuer: fakeGoogle.origin,
      clientId: "test-google-client",
      registrationMode: "preregistered",
      applicationType: "web",
    },
  });

  await harness.test.db.oAuthGrant.create({
    data: {
      organizationId: options.organizationId,
      itemId: item.id,
      issuer: fakeGoogle.origin,
      resource: fakeGoogle.origin,
      authorizationEndpoint: fakeGoogle.authUrl,
      tokenEndpoint: fakeGoogle.tokenUrl,
      clientRegistrationId: reg.id,
      accessTokenSecretRef: savedAccess.value,
      refreshTokenSecretRef: savedRefresh.value,
      scopesGranted: [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY, GOOGLE_SCOPE_MEET_READONLY],
      authorizedByMemberId: options.installedByMemberId,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  return {
    connectionId: libraryItemIdSchema.parse(item.id),
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
  };
};

const seedBoardsAcrossTrackers = async (
  organizationId: OrganizationId,
  projectId: ProjectId,
): Promise<{
  readonly linearConnectionId: ConnectionId;
  readonly linearBoardId: BoardId;
  readonly jiraConnectionId: ConnectionId;
  readonly jiraBoardId: BoardId;
  readonly githubConnectionId: ConnectionId;
  readonly githubBoardId: BoardId;
}> => {
  const existingLinear = await harness.test.db.connection.findFirst({
    where: { organizationId, kind: "linear", state: "active" },
    select: { id: true },
  });
  const linearConnectionId =
    existingLinear !== null
      ? connectionIdSchema.parse(existingLinear.id)
      : await seedLinearConnection(harness, { organizationId });
  const linearBoardId = await seedBoard(harness, {
    projectId,
    connectionId: linearConnectionId,
    externalId: `team-${randomUUID().slice(0, 8)}`,
    key: "ENG",
    organizationId,
  });

  const jiraConn = await harness.test.db.connection.create({
    data: {
      organizationId,
      kind: "jira",
      name: label("Jira"),
      appId: `jira-${randomUUID()}`,
      externalWorkspaceId: randomUUID(),
      state: "active",
      webhookMode: "polling",
    },
  });
  const jiraBoard = await harness.test.db.board.create({
    data: {
      organizationId,
      projectId,
      connectionId: jiraConn.id,
      externalId: `jira-board-${randomUUID().slice(0, 6)}`,
      name: "Jira Ops",
      key: "OPS",
      statusMap: {},
    },
  });

  const ghConn = await harness.test.db.connection.create({
    data: {
      organizationId,
      kind: "github_issues",
      name: label("GitHub Issues"),
      appId: `gh-${randomUUID()}`,
      externalWorkspaceId: randomUUID(),
      state: "active",
      webhookMode: "webhooks",
    },
  });
  const ghBoard = await harness.test.db.board.create({
    data: {
      organizationId,
      projectId,
      connectionId: ghConn.id,
      externalId: "acme/web",
      name: "acme/web",
      key: "acme/web",
      statusMap: {},
    },
  });

  return {
    linearConnectionId,
    linearBoardId,
    jiraConnectionId: connectionIdSchema.parse(jiraConn.id),
    jiraBoardId: boardIdSchema.parse(jiraBoard.id),
    githubConnectionId: connectionIdSchema.parse(ghConn.id),
    githubBoardId: boardIdSchema.parse(ghBoard.id),
  };
};

beforeAll(async () => {
  fakeGoogle = await startFakeGoogleMeetServer({
    oauthClients: [{ clientId: "test-google-client", clientSecret: "test-google-secret" }],
    injectUnknownVendorFields: true,
    driveFiles: [
      {
        id: "folder-meet-notes-1",
        name: "Project Meet Notes",
        mimeType: GOOGLE_MIME_FOLDER,
      },
      {
        id: "file-not-a-folder-1",
        name: "Regular Doc",
        mimeType: "application/vnd.google-apps.document",
      },
    ],
    documents: [
      createGeminiMeetingNotesDocFixture({
        documentId: "gdoc-gemini-eng42",
        title: "Sprint Planning - Notes by Gemini",
        ticketKey: "ENG-42",
        parents: ["folder-meet-notes-1"],
      }),
      {
        documentId: "gdoc-inperson-plain",
        title: "In-Person Architecture Sync",
        revisionId: "rev-plain-1",
        tabs: [
          {
            tabId: "t.main",
            title: "Notes",
            paragraphs: [
              { text: "Summary", heading: "HEADING_2" },
              { text: "In-person whiteboard review for ENG-42 migration timeline." },
            ],
          },
        ],
      },
    ],
    conferenceRecords: [
      {
        id: "conf-internal-1",
        spaceName: "spaces/space-standup",
        meetingCode: "abc-defg-hij",
        startTime: "2026-12-10T10:00:00.000Z",
        endTime: "2026-12-10T10:30:00.000Z",
        participants: [
          { id: "p1", identity: { kind: "signedinUser", user: "users/ana", displayName: "Ana Silva" } },
          { id: "p2", identity: { kind: "signedinUser", user: "users/ben", displayName: "Ben Chen" } },
        ],
        smartNotes: [
          {
            id: "sn1",
            state: "FILE_GENERATED",
            docsDestination: {
              document: "gdoc-gemini-eng42",
              exportUri: "https://docs.google.com/document/d/gdoc-gemini-eng42/edit",
            },
          },
        ],
        transcripts: [
          {
            id: "tr1",
            state: "FILE_GENERATED",
            entries: [
              {
                id: "e1",
                participant: "p1",
                text: "Let's wrap up ENG-42 before Friday.",
                startTime: "2026-12-10T10:05:00.000Z",
              },
              {
                id: "e2",
                participant: "p2",
                text: "Agreed, I will verify the shortcut resolution.",
                startTime: "2026-12-10T10:06:00.000Z",
              },
            ],
          },
        ],
      },
      {
        id: "conf-outside-1",
        spaceName: "spaces/space-customer",
        meetingCode: "xyz-abcd-efg",
        startTime: "2026-12-10T14:00:00.000Z",
        endTime: "2026-12-10T14:45:00.000Z",
        participants: [
          { id: "p1", identity: { kind: "signedinUser", user: "users/ana", displayName: "Ana Silva" } },
          { id: "p2", identity: { kind: "anonymousUser", displayName: "External Guest" } },
        ],
        transcripts: [
          {
            id: "tr-out-1",
            state: "FILE_GENERATED",
            entries: [
              {
                id: "eo1",
                participant: "p2",
                text: "Customer requested custom webhook retries.",
                startTime: "2026-12-10T14:10:00.000Z",
              },
            ],
          },
        ],
      },
    ],
  });

  harness = await createApiHarness({ googleApiUrl: fakeGoogle.origin });
  world = await seedConnectionAndModel(harness);
}, 120_000);

afterAll(async () => {
  await harness.dispose();
  await fakeGoogle.close();
});

describe("Google Meet sources & project settings (F-180)", () => {
  it("F-180/c1, F-180/c2, F-180/c6, F-180/c7: project admin adds/polls/removes sources & updates settings, enforces ADR 0065 project scope & RBAC, preserves notes on removal, and keeps logs/audit IDs-only", async () => {
    const orgId = harness.fixture.a.organization.id;
    const { projectId } = await seedProject(harness, world, label("meet-sources"));
    const { projectId: otherProjectId } = await seedProject(harness, world, label("meet-other"));
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const boards = await seedBoardsAcrossTrackers(orgId, projectId);

    // Selected-scope Google connection granted ONLY to `otherProjectId` must be refused on `projectId`.
    const scopedConn = await seedGoogleWorkspaceConnection({
      organizationId: orgId,
      installedByMemberId: harness.fixture.a.admin.id,
      projectScope: "selected",
      projectIds: [otherProjectId],
    });
    expect(
      await trpcFailure(
        admin.meetings.sources.add({
          projectId,
          googleConnectionId: scopedConn.connectionId,
          kind: "drive_folder",
          externalIdOrUrl: "https://drive.google.com/drive/folders/folder-meet-notes-1",
          label: "Scoped Folder",
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });

    // Org-wide Google connection allowed on `projectId`.
    const googleConn = await seedGoogleWorkspaceConnection({
      organizationId: orgId,
      installedByMemberId: harness.fixture.a.admin.id,
      projectScope: "all",
    });

    // Project member cannot list, add, poll, remove sources, or update meeting settings.
    expect(await trpcFailure(member.meetings.sources.list({ projectId }))).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await trpcFailure(
        member.meetings.sources.add({
          projectId,
          googleConnectionId: googleConn.connectionId,
          kind: "drive_folder",
          externalIdOrUrl: "https://drive.google.com/drive/folders/folder-meet-notes-1",
          label: "Blocked",
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await trpcFailure(
        member.meetings.settings.update({
          projectId,
          meetingAutoRefine: true,
          meetingDefaultBoardId: boards.linearBoardId,
          meetingRefineProfileId: null,
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });

    // Non-folder Drive link is rejected with BAD_REQUEST.
    expect(
      await trpcFailure(
        admin.meetings.sources.add({
          projectId,
          googleConnectionId: googleConn.connectionId,
          kind: "drive_folder",
          externalIdOrUrl: "https://drive.google.com/drive/folders/file-not-a-folder-1",
          label: "Not a folder",
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST" });

    // Admin adds a Drive folder source (URL normalized + startPageToken captured) and a Meet space source.
    harness.fakes.jobs.clear();
    const folderSource = await admin.meetings.sources.add({
      projectId,
      googleConnectionId: googleConn.connectionId,
      kind: "drive_folder",
      externalIdOrUrl: "https://drive.google.com/drive/u/0/folders/folder-meet-notes-1?usp=sharing",
      label: "Sprint Meet Folder",
    });
    expect(folderSource.externalId).toBe("folder-meet-notes-1");

    const spaceSource = await admin.meetings.sources.add({
      projectId,
      googleConnectionId: googleConn.connectionId,
      kind: "meet_space",
      externalIdOrUrl: "https://meet.google.com/ABC-DEFG-HIJ?authuser=0",
      label: "Weekly Standup",
    });
    expect(spaceSource.externalId).toBe("abc-defg-hij");

    // Duplicate source is refused with CONFLICT.
    expect(
      await trpcFailure(
        admin.meetings.sources.add({
          projectId,
          googleConnectionId: googleConn.connectionId,
          kind: "meet_space",
          externalIdOrUrl: "abc-defg-hij",
          label: "Dup",
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });

    const listed = await admin.meetings.sources.list({ projectId });
    expect(listed.sources).toHaveLength(2);
    const savedFolder = await harness.test.db.meetingSource.findUniqueOrThrow({ where: { id: folderSource.sourceId } });
    expect(savedFolder.drivePageToken).not.toBeNull();

    // `pollNow` enqueues `meetings.poll-sources` with IDs only.
    const pollResult = await admin.meetings.sources.pollNow({ projectId, sourceId: folderSource.sourceId });
    expect(pollResult.queued).toBe(true);
    const pollJob = harness.fakes.jobs.jobs.find((entry) => entry.job === "meetings.poll-sources");
    expect(pollJob).toBeDefined();
    expect(pollJob?.payload).toEqual({
      organizationId: orgId,
      projectId,
      sourceId: folderSource.sourceId,
    });

    // Admin updates project meeting settings (`meetingAutoRefine`, default board, refine profile).
    const profile = await harness.test.db.agentProfile.findFirstOrThrow({
      where: { organizationId: orgId, builtIn: true },
      select: { id: true },
    });
    const profileId = agentProfileIdSchema.parse(profile.id);
    const updatedSettings = await admin.meetings.settings.update({
      projectId,
      meetingAutoRefine: true,
      meetingDefaultBoardId: boards.linearBoardId,
      meetingRefineProfileId: profileId,
    });
    expect(updatedSettings).toMatchObject({
      meetingAutoRefine: true,
      meetingDefaultBoardId: boards.linearBoardId,
      meetingRefineProfileId: profileId,
    });
    const readSettings = await member.meetings.settings.get({ projectId });
    expect(readSettings).toMatchObject({
      meetingAutoRefine: true,
      meetingDefaultBoardId: boards.linearBoardId,
      meetingRefineProfileId: profileId,
      pollIntervalMinutes: 5,
    });

    // Seed a note linked to `folderSource`, then remove `folderSource` -> note MUST be preserved (F-180/c6).
    const preservedNote = await harness.test.db.meetingNote.create({
      data: {
        organizationId: orgId,
        projectId,
        meetingSourceId: folderSource.sourceId,
        googleDocId: "gdoc-preserved-1",
        sourceKind: "gemini_notes",
        title: "Preserved Note After Source Removal",
      },
    });
    const removed = await admin.meetings.sources.remove({ projectId, sourceId: folderSource.sourceId });
    expect(removed.removed).toBe(true);
    expect(await harness.test.db.meetingSource.findUnique({ where: { id: folderSource.sourceId } })).toBeNull();
    const stillHere = await harness.test.db.meetingNote.findUnique({ where: { id: preservedNote.id } });
    expect(stillHere).not.toBeNull();
    expect(stillHere?.meetingSourceId).toBeNull();

    // F-180/c7: audit entries and logs carry IDs/counts only — zero tokens, titles, note text, or emails.
    const auditRows = await harness.test.db.auditEntry.findMany({
      where: { organizationId: orgId, projectId, action: { in: ["meeting.source_added", "meeting.source_removed"] } },
    });
    expect(auditRows.map((row) => row.action).sort()).toEqual(["meeting.source_added", "meeting.source_added", "meeting.source_removed"]);
    const serializedAudit = JSON.stringify(auditRows);
    const serializedLogs = JSON.stringify(harness.logs);
    for (const secretOrContent of [googleConn.accessToken, googleConn.refreshToken, "Sprint Meet Folder", "Preserved Note After Source Removal", "notes-bot@acme.example"]) {
      expect(serializedAudit).not.toContain(secretOrContent);
      expect(serializedLogs).not.toContain(secretOrContent);
    }
  });
});

describe("Manual import, recent conference picker, and context links (F-180, F-182)", () => {
  it("F-180/c3, F-180/c7, F-182/c2, F-182/c6: member pastes Doc URL / Meet code, browses listRecent without importing, imports only checked conferences, attaches to tickets/tasks, and blocks restricted/cross-org access", async () => {
    const orgId = harness.fixture.a.organization.id;
    const { projectId } = await seedProject(harness, world, label("meet-import"));
    const admin = await harness.as(harness.fixture.a.admin);
    await admin.projects.setAccess({ projectId, access: "restricted" });
    const insider = await seedMember(orgId, { name: "Insider Member", email: "insider-import@acme.example" });
    const outsider = await seedMember(orgId, { name: "Outsider", email: "outsider-import@acme.example" });
    await admin.projects.setMember({ projectId, memberId: insider.id, role: "member" });

    const asInsider = await harness.as(insider);
    const asOutsider = await harness.as(outsider);
    const asOrgB = await harness.as(harness.fixture.b.admin);

    const googleConn = await seedGoogleWorkspaceConnection({
      organizationId: orgId,
      installedByMemberId: harness.fixture.a.admin.id,
      projectScope: "all",
    });

    const boards = await seedBoardsAcrossTrackers(orgId, projectId);
    const ticketId = await seedTicket(harness, {
      projectId,
      boardId: boards.linearBoardId,
      connectionId: boards.linearConnectionId,
      key: "ENG-42",
      title: "Zero-Pub/Sub Meet polling",
    });
    const secondTicketId = await seedTicket(harness, {
      projectId,
      boardId: boards.jiraBoardId,
      connectionId: boards.jiraConnectionId,
      key: "OPS-7",
      title: "Verify Drive shortcut permissions",
    });

    // 1. `listRecent` returns recent conferences WITHOUT importing any MeetingNote rows.
    const recent = await asInsider.meetings.notes.listRecent({ projectId, googleConnectionId: googleConn.connectionId });
    expect(recent.conferences.map((c) => c.conferenceRecordName).sort()).toEqual([
      "conferenceRecords/conf-internal-1",
      "conferenceRecords/conf-outside-1",
    ]);
    expect(await harness.test.db.meetingNote.count({ where: { projectId } })).toBe(0);

    // 2. `importRecent` imports ONLY the checked conference (`conf-outside-1`), classifying `outside_attendees` & snapshotting transcript.
    const importedRecent = await asInsider.meetings.notes.importRecent({
      projectId,
      googleConnectionId: googleConn.connectionId,
      conferenceRecordNames: ["conferenceRecords/conf-outside-1"],
    });
    expect(importedRecent.failed).toEqual([]);
    expect(importedRecent.imported).toHaveLength(1);
    const firstImported = importedRecent.imported[0];
    expect(firstImported).toBeDefined();
    if (firstImported === undefined) throw new Error("expected imported conference");
    expect(firstImported.attendanceTrust).toBe("outside_attendees");
    expect(firstImported.sourceKind).toBe("transcript");
    expect(await harness.test.db.meetingNote.count({ where: { projectId } })).toBe(1);

    const outsideDetail = await asInsider.meetings.notes.get({
      projectId,
      meetingNoteId: firstImported.meetingNoteId,
    });
    expect(outsideDetail.attendanceTrust).toBe("outside_attendees");
    expect(outsideDetail.transcript.available).toBe(true);
    expect(outsideDetail.transcript.markdown).toContain("Customer requested custom webhook retries.");

    // 3. `importByUrl` with pasted in-person plain Google Doc URL (`sourceKind: "pasted_doc"`) auto-links `ENG-42`.
    const pasted = await asInsider.meetings.notes.importByUrl({
      projectId,
      googleConnectionId: googleConn.connectionId,
      urlOrMeetCode: "https://docs.google.com/document/d/gdoc-inperson-plain/edit",
    });
    expect(pasted.created).toBe(true);
    expect(pasted.sourceKind).toBe("pasted_doc");
    expect(pasted.linkedTicketsCount).toBe(1);

    // 4. `importByUrl` with Meet code imports `conf-internal-1` with Gemini notes + transcript + `internal_only` + auto-link `ENG-42`.
    const byCode = await asInsider.meetings.notes.importByUrl({
      projectId,
      googleConnectionId: googleConn.connectionId,
      urlOrMeetCode: "abc-defg-hij",
    });
    expect(byCode.created).toBe(true);
    expect(byCode.sourceKind).toBe("gemini_notes");
    expect(byCode.attendanceTrust).toBe("internal_only");
    expect(byCode.linkedTicketsCount).toBe(1);

    const geminiDetail = await asInsider.meetings.notes.get({ projectId, meetingNoteId: byCode.meetingNoteId });
    expect(geminiDetail.decisions.length).toBeGreaterThan(0);
    expect(geminiDetail.actionItems.length).toBeGreaterThan(0);
    expect(geminiDetail.transcript.markdown).toContain("Let's wrap up ENG-42 before Friday.");

    // Search filter finds the note by title / text.
    const searched = await asInsider.meetings.notes.list({ projectId, query: "ENG-42" });
    expect(searched.notes.map((n) => n.id)).toContain(byCode.meetingNoteId);

    // 5. Attach / detach to ticket & task, and verify `inbox.get`, `tickets.parent`, `tasks.get`, `tasks.ticketContext`, `tasks.files`.
    await asInsider.meetings.notes.attachToTicket({
      projectId,
      meetingNoteId: byCode.meetingNoteId,
      ticketId: secondTicketId,
    });
    const inboxDetail = await asInsider.inbox.get({ projectId, ticketId: secondTicketId });
    expect(inboxDetail.meetingNotes.map((n) => n.id)).toContain(byCode.meetingNoteId);

    const parentView = await asInsider.tickets.parent({ ticketId: secondTicketId });
    expect(parentView.meetingNotes.map((n) => n.id)).toContain(byCode.meetingNoteId);

    const task = await seedTask(harness, {
      organizationId: orgId,
      projectId,
      creatorMemberId: insider.id,
      driverMemberId: insider.id,
    });
    await harness.test.db.task.update({
      where: { id: task.taskId },
      data: { ticketId, boardId: boards.linearBoardId, ticketKey: "ENG-42" },
    });
    await asInsider.meetings.notes.attachToTask({
      projectId,
      meetingNoteId: pasted.meetingNoteId,
      taskId: task.taskId,
    });
    // Also attach a `MessageFile` with `origin: "meeting"` to verify `tasks.files` surfaces `"meeting"` origin & `.ostra/meetings/`.
    await harness.test.db.messageFile.create({
      data: {
        organizationId: orgId,
        projectId,
        taskId: task.taskId,
        origin: "meeting",
        state: "sent",
        eventSeq: 1,
        position: 0,
        sentAt: new Date(),
        name: "sprint-planning.md",
        kind: "text",
        contentType: "text/markdown",
        size: 128,
        sha256: "a".repeat(64),
        boxPath: "meetings/sprint-planning.md",
        asImage: false,
        textState: "none",
      },
    });

    const taskView = await asInsider.tasks.get({ taskId: task.taskId });
    expect(taskView.meetingNotes.map((n) => n.id)).toEqual(expect.arrayContaining([pasted.meetingNoteId, byCode.meetingNoteId]));

    const ticketCtx = await asInsider.tasks.ticketContext({ taskId: task.taskId });
    expect(ticketCtx?.meetingNotes.map((n) => n.id)).toEqual(expect.arrayContaining([pasted.meetingNoteId, byCode.meetingNoteId]));

    const taskFiles = await asInsider.tasks.files({ taskId: task.taskId });
    expect(taskFiles.files).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "sprint-planning.md", origin: "meeting" })]),
    );
    expect(taskFiles.people.folders).toContain(".ostra/meetings/");

    await asInsider.meetings.notes.detachFromTicket({
      projectId,
      meetingNoteId: byCode.meetingNoteId,
      ticketId: secondTicketId,
    });
    expect((await asInsider.inbox.get({ projectId, ticketId: secondTicketId })).meetingNotes).toEqual([]);

    await asInsider.meetings.notes.detachFromTask({
      projectId,
      meetingNoteId: pasted.meetingNoteId,
      taskId: task.taskId,
    });

    // 6. F-182/c6: Restricted outsider & cross-org callers get NOT_FOUND everywhere; cross-project attach gets NOT_FOUND.
    for (const caller of [asOutsider, asOrgB]) {
      expect(await trpcFailure(caller.meetings.notes.list({ projectId }))).toMatchObject({ code: "NOT_FOUND" });
      expect(await trpcFailure(caller.meetings.notes.get({ projectId, meetingNoteId: byCode.meetingNoteId }))).toMatchObject({ code: "NOT_FOUND" });
      expect(await trpcFailure(caller.meetings.notes.listRecent({ projectId }))).toMatchObject({ code: "NOT_FOUND" });
      expect(
        await trpcFailure(
          caller.meetings.notes.attachToTicket({
            projectId,
            meetingNoteId: byCode.meetingNoteId,
            ticketId: secondTicketId,
          }),
        ),
      ).toMatchObject({ code: "NOT_FOUND" });
    }

    // Audit entries for import/link/unlink contain ZERO tokens or note text (F-180/c7).
    const audits = await harness.test.db.auditEntry.findMany({
      where: {
        organizationId: orgId,
        projectId,
        action: { in: ["meeting.note_imported", "meeting.note_linked", "meeting.note_unlinked"] },
      },
    });
    expect(audits.length).toBeGreaterThanOrEqual(4);
    const auditBlob = JSON.stringify(audits);
    for (const sensitive of [
      googleConn.accessToken,
      "Sprint Planning - Notes by Gemini",
      "Customer requested custom webhook retries.",
      "ana@acme.example",
    ]) {
      expect(auditBlob).not.toContain(sensitive);
    }
  });
});

describe("Meeting refine tasks, memory proposals, and multi-ticket drafts (F-183)", () => {
  it("F-183/c1, F-183/c4, F-183/c5: startRefine stages .ostra/meetings/<slug>.md, proposeDecisionMemory guards aligned decisions, meetingDraft pre-matches assignees, and applyMeetingDraft validates boards across trackers & skips already-created items idempotently", async () => {
    const orgId = harness.fixture.a.organization.id;
    const { projectId } = await seedProject(harness, world, label("meet-refine"));
    const ana = await seedMember(orgId, { name: "Ana Silva", email: "ana@acme.example", githubLogin: "anasilva" });
    const admin = await harness.as(harness.fixture.a.admin);
    const asAna = await harness.as(ana);
    const boards = await seedBoardsAcrossTrackers(orgId, projectId);

    const googleConn = await seedGoogleWorkspaceConnection({
      organizationId: orgId,
      installedByMemberId: harness.fixture.a.admin.id,
      projectScope: "all",
    });

    const imported = await asAna.meetings.notes.importByUrl({
      projectId,
      googleConnectionId: googleConn.connectionId,
      urlOrMeetCode: "abc-defg-hij",
    });
    const noteId = imported.meetingNoteId;

    // 1. F-183/c1: `startRefine` creates a read-only `refine` task (`source: "meeting_note"`) with `.ostra/meetings/<slug>.md`.
    const started = await asAna.meetings.notes.startRefine({ projectId, meetingNoteId: noteId });
    expect(started.meetingFilePath).toMatch(/^\.ostra\/meetings\/.+\.md$/);

    const refineTaskRow = await harness.test.db.task.findUniqueOrThrow({ where: { id: started.taskId } });
    expect(refineTaskRow.kind).toBe("refine");
    expect(refineTaskRow.source).toBe("meeting_note");
    expect(refineTaskRow.meetingNoteId).toBe(noteId);

    const stagedFiles = await asAna.tasks.files({ taskId: started.taskId });
    expect(stagedFiles.files).toHaveLength(1);
    expect(stagedFiles.files[0]?.origin).toBe("meeting");
    expect(stagedFiles.people.folders).toContain(".ostra/meetings/");

    // 2. F-183/c1: `proposeDecisionMemory` creates a `MemoryProposal` for an `aligned` decision (never a `MemoryNote`),
    //    and refuses non-aligned decisions.
    const noteDetail = await asAna.meetings.notes.get({ projectId, meetingNoteId: noteId });
    const alignedIndex = noteDetail.decisions.findIndex((d) => d.status === "aligned");
    expect(alignedIndex).toBeGreaterThanOrEqual(0);
    const nonAlignedIndex = noteDetail.decisions.findIndex((d) => d.status !== "aligned");
    if (nonAlignedIndex >= 0) {
      expect(
        await trpcFailure(
          asAna.meetings.notes.proposeDecisionMemory({
            projectId,
            meetingNoteId: noteId,
            decisionIndex: nonAlignedIndex,
          }),
        ),
      ).toMatchObject({ code: "PRECONDITION_FAILED" });
    }

    const memNotesBefore = await harness.test.db.memoryNote.count({ where: { projectId } });
    const proposed = await asAna.meetings.notes.proposeDecisionMemory({
      projectId,
      meetingNoteId: noteId,
      decisionIndex: alignedIndex,
    });
    expect(proposed.kind).toBe("decision");
    expect(await harness.test.db.memoryNote.count({ where: { projectId } })).toBe(memNotesBefore);

    const proposalRow = await harness.test.db.memoryProposal.findUniqueOrThrow({ where: { id: proposed.proposalId } });
    expect(proposalRow.kind).toBe("decision");
    expect(proposalRow.scope).toBe("project");
    expect(proposalRow.state).toBe("proposed");
    expect(proposalRow.sourceRef).toBe(`meeting:${noteId}#decision-${String(alignedIndex)}`);

    // 3. F-183/c4: Save a multi-ticket RefineDraft and verify `refine.meetingDraft` pre-matches `ana@acme.example`
    //    and returns boards across Linear, Jira, and GitHub Issues.
    const key1 = draftItemKeySchema.parse("item-cursor-backoff");
    const key2 = draftItemKeySchema.parse("item-shortcut-check");
    const key3 = draftItemKeySchema.parse("item-skipped-doc");
    await harness.test.db.$transaction((tx) =>
      saveDraft(
        { tx, ...harness.deps.ports },
        {
          organizationId: orgId,
          taskId: started.taskId,
          draft: {
            description: "Three candidate follow-up tickets from Sprint Planning.",
            acceptanceCriteria: [],
            edgeCases: [],
            openQuestions: [],
            subTickets: [],
            proposedTickets: [
              {
                draftItemKey: key1,
                title: "Implement cursor backoff for Drive polling",
                description: "Back off cleanly on HTTP 429.",
                acceptanceCriteria: ["Honors Retry-After header"],
                edgeCases: [],
                openQuestions: [],
                sourceActionItem: "Ana Silva to implement cursor backoff for ENG-42 by Friday.",
                priority: 2,
                suggestedAssigneeEmail: "ANA@acme.example",
              },
              {
                draftItemKey: key2,
                title: "Verify Drive shortcut resolution on Shared Drives",
                description: "Check supportsAllDrives=true.",
                acceptanceCriteria: ["Shortcut resolves target Doc"],
                edgeCases: [],
                openQuestions: [],
                sourceActionItem: "Ben Chen to verify Drive shortcut resolution on Shared Drives.",
                priority: 3,
                suggestedAssigneeEmail: "ana@acme.example",
              },
              {
                draftItemKey: key3,
                title: "Unchecked optional cleanup",
                description: "Leave unchecked on apply.",
                acceptanceCriteria: [],
                edgeCases: [],
                openQuestions: [],
                sourceActionItem: "Optional cleanup discussed in meeting.",
                priority: 4,
                suggestedAssigneeEmail: null,
              },
            ],
          },
        },
      ),
    );

    const meetingDraft = await asAna.refine.meetingDraft({ taskId: started.taskId });
    expect(meetingDraft.meetingNote?.id).toBe(noteId);
    expect(meetingDraft.boards.map((b) => b.trackerKind).sort()).toEqual(["github_issues", "jira", "linear"]);
    expect(meetingDraft.draft).not.toBeNull();
    if (meetingDraft.draft === null) throw new Error("expected draft");
    expect(meetingDraft.draft.items).toHaveLength(3);
    expect(meetingDraft.draft.items[0]?.preMatchedAssignee).toMatchObject({
      memberId: ana.id,
      email: "ana@acme.example",
      githubLogin: "anasilva",
    });

    // Also confirm `drafts.get` surfaces `meetingNote` and `proposedTickets`.
    const draftView = await asAna.drafts.get({ taskId: started.taskId, version: null });
    expect(draftView.meetingNote?.id).toBe(noteId);
    expect(draftView.draft?.fields.proposedTickets).toHaveLength(3);

    // 4. F-183/c5: `refine.applyMeetingDraft` validates boards across trackers, persists member edits,
    //    skips unselected items, enqueues `draft.apply-meeting` (IDs only), and is idempotent on retry.
    const foreignProject = await seedProject(harness, world, label("foreign-proj"));
    const foreignBoardId = await seedBoard(harness, {
      projectId: foreignProject.projectId,
      connectionId: boards.linearConnectionId,
      externalId: `team-foreign-${randomUUID().slice(0, 8)}`,
      key: "FOR",
      organizationId: orgId,
    });
    expect(
      await trpcFailure(
        asAna.refine.applyMeetingDraft({
          taskId: started.taskId,
          draftId: meetingDraft.draft.draftId,
          items: [
            {
              draftItemKey: key1,
              selected: true,
              boardId: foreignBoardId,
              title: "Invalid foreign board",
              description: "Should fail",
              acceptanceCriteria: [],
              priority: 2,
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "BAD_REQUEST" });

    harness.fakes.jobs.clear();
    const applied1 = await asAna.refine.applyMeetingDraft({
      taskId: started.taskId,
      draftId: meetingDraft.draft.draftId,
      items: [
        {
          draftItemKey: key1,
          selected: true,
          boardId: boards.linearBoardId,
          title: "Implement cursor backoff (edited)",
          description: "Back off cleanly on HTTP 429.",
          acceptanceCriteria: ["Honors Retry-After header"],
          priority: 2,
          assigneeMemberId: ana.id,
        },
        {
          draftItemKey: key2,
          selected: true,
          boardId: boards.githubBoardId,
          title: "Verify Drive shortcut resolution on Shared Drives",
          description: "Check supportsAllDrives=true.",
          acceptanceCriteria: ["Shortcut resolves target Doc"],
          priority: 3,
          assigneeMemberId: ana.id,
        },
        {
          draftItemKey: key3,
          selected: false,
          boardId: boards.jiraBoardId,
          title: "Unchecked optional cleanup",
          description: "Leave unchecked on apply.",
          acceptanceCriteria: [],
          priority: 4,
        },
      ],
    });

    expect(applied1.enqueued).toBe(true);
    expect(applied1.toCreate).toHaveLength(2);
    expect(applied1.skippedAlreadyCreated).toEqual([]);
    expect(applied1.skippedUnselected).toEqual([key3]);

    const applyJobs1 = harness.fakes.jobs.jobs.filter((j) => j.job === "draft.apply-meeting");
    expect(applyJobs1).toHaveLength(1);
    expect(applyJobs1[0]?.payload).toMatchObject({
      organizationId: orgId,
      projectId,
      taskId: started.taskId,
      meetingNoteId: noteId,
      draftId: applied1.draftId,
    });
    // No ticket content or emails in job payload!
    expect(JSON.stringify(applyJobs1[0]?.payload)).not.toContain("Implement cursor backoff");
    expect(JSON.stringify(applyJobs1[0]?.payload)).not.toContain("ana@acme.example");

    // Simulate item 1 already created on tracker, item 2 still pending -> retry creates ONLY item 2 (idempotent).
    await harness.test.db.meetingDraftTicket.update({
      where: { meetingNoteId_draftItemKey: { meetingNoteId: noteId, draftItemKey: key1 } },
      data: {
        externalTicketId: "lin-ext-101",
        ticketKey: "ENG-101",
        ticketUrl: "https://linear.app/acme/issue/ENG-101",
      },
    });

    harness.fakes.jobs.clear();
    const applied2 = await asAna.refine.applyMeetingDraft({
      taskId: started.taskId,
      draftId: applied1.draftId,
      items: [
        {
          draftItemKey: key1,
          selected: true,
          boardId: boards.linearBoardId,
          title: "Implement cursor backoff (edited)",
          description: "Back off cleanly on HTTP 429.",
          acceptanceCriteria: ["Honors Retry-After header"],
          priority: 2,
          assigneeMemberId: ana.id,
        },
        {
          draftItemKey: key2,
          selected: true,
          boardId: boards.jiraBoardId,
          title: "Verify Drive shortcut resolution on Shared Drives",
          description: "Check supportsAllDrives=true.",
          acceptanceCriteria: ["Shortcut resolves target Doc"],
          priority: 3,
          assigneeMemberId: ana.id,
        },
      ],
    });

    expect(applied2.enqueued).toBe(true);
    expect(applied2.toCreate.map((item) => item.draftItemKey)).toEqual([key2]);
    expect(applied2.skippedAlreadyCreated).toEqual([
      expect.objectContaining({ draftItemKey: key1, ticketKey: "ENG-101" }),
    ]);
    const applyJobs2 = harness.fakes.jobs.jobs.filter((j) => j.job === "draft.apply-meeting");
    expect(applyJobs2).toHaveLength(1);

    // Once item 2 is also marked created, double-clicking Apply enqueues nothing and creates nothing twice.
    await harness.test.db.meetingDraftTicket.update({
      where: { meetingNoteId_draftItemKey: { meetingNoteId: noteId, draftItemKey: key2 } },
      data: {
        externalTicketId: "jira-ext-202",
        ticketKey: "OPS-202",
        ticketUrl: "https://acme.atlassian.net/browse/OPS-202",
      },
    });
    harness.fakes.jobs.clear();
    const applied3 = await asAna.refine.applyMeetingDraft({
      taskId: started.taskId,
      draftId: applied2.draftId,
      items: [
        {
          draftItemKey: key1,
          selected: true,
          boardId: boards.linearBoardId,
          title: "Implement cursor backoff (edited)",
          description: "Back off cleanly on HTTP 429.",
          acceptanceCriteria: ["Honors Retry-After header"],
          priority: 2,
          assigneeMemberId: ana.id,
        },
        {
          draftItemKey: key2,
          selected: true,
          boardId: boards.jiraBoardId,
          title: "Verify Drive shortcut resolution on Shared Drives",
          description: "Check supportsAllDrives=true.",
          acceptanceCriteria: ["Shortcut resolves target Doc"],
          priority: 3,
          assigneeMemberId: ana.id,
        },
      ],
    });
    expect(applied3.enqueued).toBe(false);
    expect(applied3.toCreate).toEqual([]);
    expect(applied3.skippedAlreadyCreated).toHaveLength(2);
    expect(harness.fakes.jobs.jobs.filter((j) => j.job === "draft.apply-meeting")).toHaveLength(0);

    // Verify `refine.meetingDraft` reports both created tickets with keys & URLs.
    const afterDraft = await asAna.refine.meetingDraft({ taskId: started.taskId });
    expect(afterDraft.draft?.items.find((item) => item.draftItemKey === key1)?.createdTicket).toMatchObject({
      ticketKey: "ENG-101",
    });
    expect(afterDraft.draft?.items.find((item) => item.draftItemKey === key2)?.createdTicket).toMatchObject({
      ticketKey: "OPS-202",
    });

    // Sanity checks on branded schemas.
    expect((await admin.meetings.notes.get({ projectId, meetingNoteId: noteId })).id).toBe(noteId);
    expect(meetingNoteIdSchema.parse(noteId)).toBe(noteId);
    expect(organizationIdSchema.parse(orgId)).toBe(orgId);
    expect(projectIdSchema.parse(projectId)).toBe(projectId);
    expect(taskIdSchema.parse(started.taskId)).toBe(started.taskId);
    expect(ticketIdSchema.safeParse(randomUUID()).success).toBe(true);
  });
});
