import { createSign } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  generateTestGoogleServiceAccountKey,
  GOOGLE_SCOPE_DOCS_READONLY,
  GOOGLE_SCOPE_DRIVE_READONLY,
  startFakeGoogleMeetServer,
} from "./fake-google-docs-server.ts";
import type { FakeGoogleMeetServer } from "./fake-google-docs-server.ts";
import {
  FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS,
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_MIME_FOLDER,
  GOOGLE_MIME_SHORTCUT,
  GOOGLE_SCOPE_MEET_READONLY,
} from "./fake-google-meet.ts";
import {
  createGeminiMeetingNotesDocFixture,
  createGoogleMeetFolderFixture,
  createMeetConferenceFixture,
} from "./fake-google-meet-fixtures.ts";

const servers: FakeGoogleMeetServer[] = [];

const start = async (...args: Parameters<typeof startFakeGoogleMeetServer>): Promise<FakeGoogleMeetServer> => {
  const server = await startFakeGoogleMeetServer(...args);
  servers.push(server);
  return server;
};

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
});

const signRs256Jwt = (payload: Readonly<Record<string, unknown>>, privateKeyPem: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  signer.end();
  const signature = signer.sign(privateKeyPem).toString("base64url");
  return `${header}.${body}.${signature}`;
};

const conferenceListSchema = z.looseObject({
  conferenceRecords: z.array(
    z.looseObject({
      name: z.string(),
      startTime: z.string(),
      endTime: z.string().optional(),
      expireTime: z.string(),
      space: z.string(),
    }),
  ),
  nextPageToken: z.string().optional(),
});

const smartNoteSchema = z.looseObject({
  name: z.string(),
  state: z.string(),
  docsDestination: z
    .looseObject({
      document: z.string(),
      exportUri: z.string(),
    })
    .optional(),
});

const smartNotesListSchema = z.looseObject({
  smartNotes: z.array(smartNoteSchema),
  nextPageToken: z.string().optional(),
});

const transcriptListSchema = z.looseObject({
  transcripts: z.array(
    z.looseObject({
      name: z.string(),
      state: z.string(),
      docsDestination: z
        .looseObject({
          document: z.string(),
          exportUri: z.string(),
        })
        .optional(),
    }),
  ),
  nextPageToken: z.string().optional(),
});

const transcriptEntriesListSchema = z.looseObject({
  transcriptEntries: z.array(
    z.looseObject({
      name: z.string(),
      participant: z.string(),
      text: z.string(),
      languageCode: z.string(),
      startTime: z.string(),
      endTime: z.string().optional(),
    }),
  ),
  nextPageToken: z.string().optional(),
});

const participantsListSchema = z.looseObject({
  participants: z.array(
    z.looseObject({
      name: z.string(),
      signedinUser: z.looseObject({ user: z.string(), displayName: z.string() }).optional(),
      anonymousUser: z.looseObject({ displayName: z.string() }).optional(),
      phoneUser: z.looseObject({ displayName: z.string() }).optional(),
    }),
  ),
  nextPageToken: z.string().optional(),
});

const driveFilesListSchema = z.looseObject({
  files: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      mimeType: z.string(),
      parents: z.array(z.string()).optional(),
      trashed: z.boolean().optional(),
      shortcutDetails: z
        .looseObject({
          targetId: z.string(),
          targetMimeType: z.string(),
        })
        .optional(),
    }),
  ),
  nextPageToken: z.string().optional(),
});

const driveChangesListSchema = z.looseObject({
  kind: z.literal("drive#changeList"),
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
  changes: z.array(
    z.looseObject({
      fileId: z.string(),
      removed: z.boolean(),
      file: z.looseObject({ id: z.string(), name: z.string() }).optional(),
    }),
  ),
});

describe("fake-google-meet-docs-drive server (M17-03)", () => {
  it("F-181/c1: returns only Quick notes in body when includeTabsContent is omitted, and full Quick notes + Full notes + childTabs + PersonProperties.email + RichLink + revisionId when includeTabsContent=true", async () => {
    const geminiDoc = createGeminiMeetingNotesDocFixture({
      documentId: "doc-gemini-tabs",
      revisionId: "rev-42",
      ticketKey: "ENG-42",
      transcriptDocId: "doc-transcript-42",
    });
    const server = await start({ documents: [geminiDoc] });
    const { accessToken } = server.issueTestToken({ scopes: [GOOGLE_SCOPE_DOCS_READONLY] });

    // Omitting includeTabsContent=true returns legacy body containing ONLY Quick notes and dropping Full notes
    const omittedResp = await fetch(`${server.origin}/v1/documents/doc-gemini-tabs`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(omittedResp.status).toBe(200);
    const omittedPayload = z
      .looseObject({
        documentId: z.string(),
        revisionId: z.string(),
        body: z.unknown(),
        tabs: z.unknown().optional(),
      })
      .parse(await omittedResp.json());
    expect(omittedPayload.documentId).toBe("doc-gemini-tabs");
    expect(omittedPayload.revisionId).toBe("rev-42");
    expect(omittedPayload.tabs).toBeUndefined();
    const omittedJson = JSON.stringify(omittedPayload.body);
    expect(omittedJson).toContain("ana@acme.example");
    expect(omittedJson).not.toContain("[Aligned]");
    expect(omittedJson).not.toContain("richLinkProperties");

    // Passing includeTabsContent=true returns Quick notes + Full notes + nested childTabs + Person + RichLink
    const fullResp = await fetch(`${server.origin}/v1/documents/doc-gemini-tabs?includeTabsContent=true`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(fullResp.status).toBe(200);
    const fullPayload = z
      .looseObject({
        documentId: z.string(),
        revisionId: z.string(),
        body: z.unknown().optional(),
        tabs: z.array(
          z.looseObject({
            tabProperties: z.looseObject({ tabId: z.string(), title: z.string() }),
            documentTab: z.looseObject({ body: z.unknown() }),
            childTabs: z
              .array(
                z.looseObject({
                  tabProperties: z.looseObject({ tabId: z.string(), title: z.string(), nestingLevel: z.number() }),
                }),
              )
              .optional(),
          }),
        ),
      })
      .parse(await fullResp.json());

    expect(fullPayload.body).toBeUndefined();
    expect(fullPayload.revisionId).toBe("rev-42");
    expect(fullPayload.tabs.map((tab) => tab.tabProperties.title)).toEqual(["Quick notes", "Full notes"]);
    expect(fullPayload.tabs[1]?.childTabs?.[0]?.tabProperties).toMatchObject({
      tabId: "t.full.appendix",
      title: "Attachments",
      nestingLevel: 1,
    });

    const fullJson = JSON.stringify(fullPayload.tabs[1]);
    expect(fullJson).toContain("[Aligned]");
    expect(fullJson).toContain("[Needs further discussions]");
    expect(fullJson).toContain("[Disagreed]");
    expect(fullJson).toContain("[Shelved]");
    expect(fullJson).toContain('"email":"ana@acme.example"');
    expect(fullJson).toContain('"name":"Ana Silva"');
    expect(fullJson).toContain('"email":"ben@acme.example"');
    expect(fullJson).toContain('"uri":"https://docs.google.com/document/d/doc-transcript-42/edit"');
    expect(fullJson).toContain('"richLinkProperties"');
  });

  it("F-180/c4: filters conferenceRecords with EBNF filter in descending startTime order with pagination and transitions smartNotes STARTED -> ENDED -> FILE_GENERATED", async () => {
    const server = await start({
      conferenceRecords: [
        createMeetConferenceFixture({
          id: "conf-old",
          spaceName: "spaces/space-alpha",
          meetingCode: "abc-defg-hij",
          startTime: "2026-12-08T10:00:00.000Z",
          endTime: "2026-12-08T10:30:00.000Z",
          smartNoteId: "sn-old",
          smartNoteState: "FILE_GENERATED",
          smartNoteDocId: "doc-old",
        }),
        createMeetConferenceFixture({
          id: "conf-new",
          spaceName: "spaces/space-alpha",
          meetingCode: "abc-defg-hij",
          startTime: "2026-12-10T14:00:00.000Z",
          endTime: "2026-12-10T14:45:00.000Z",
          smartNoteId: "sn-live",
          smartNoteState: "STARTED",
        }),
        {
          id: "conf-ongoing",
          spaceName: "spaces/space-beta",
          meetingCode: "xyz-mnop-qrs",
          startTime: "2026-12-11T09:00:00.000Z",
        },
      ],
    });
    const { accessToken } = server.issueTestToken({ scopes: [GOOGLE_SCOPE_MEET_READONLY] });

    // Descending order + pageSize/pageToken pagination
    const page1Resp = await fetch(`${server.origin}/v2/conferenceRecords?pageSize=2`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(page1Resp.status).toBe(200);
    const page1 = conferenceListSchema.parse(await page1Resp.json());
    expect(page1.conferenceRecords.map((r) => r.name)).toEqual([
      "conferenceRecords/conf-ongoing",
      "conferenceRecords/conf-new",
    ]);
    expect(page1.nextPageToken).toBeDefined();

    const page2Resp = await fetch(
      `${server.origin}/v2/conferenceRecords?pageSize=2&pageToken=${encodeURIComponent(page1.nextPageToken ?? "")}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    const page2 = conferenceListSchema.parse(await page2Resp.json());
    expect(page2.conferenceRecords.map((r) => r.name)).toEqual(["conferenceRecords/conf-old"]);
    expect(page2.nextPageToken).toBeUndefined();

    // EBNF filter on space.meeting_code AND start_time
    const filteredResp = await fetch(
      `${server.origin}/v2/conferenceRecords?filter=${encodeURIComponent('space.meeting_code = "abc-defg-hij" AND start_time >= "2026-12-09T00:00:00.000Z"')}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(filteredResp.status).toBe(200);
    const filtered = conferenceListSchema.parse(await filteredResp.json());
    expect(filtered.conferenceRecords.map((r) => r.name)).toEqual(["conferenceRecords/conf-new"]);

    // EBNF filter on end_time IS NULL (ongoing conferences)
    const ongoingResp = await fetch(
      `${server.origin}/v2/conferenceRecords?filter=${encodeURIComponent("end_time IS NULL")}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(ongoingResp.status).toBe(200);
    const ongoing = conferenceListSchema.parse(await ongoingResp.json());
    expect(ongoing.conferenceRecords.map((r) => r.name)).toEqual(["conferenceRecords/conf-ongoing"]);

    // Invalid EBNF filter returns 400
    const badFilter = await fetch(
      `${server.origin}/v2/conferenceRecords?filter=${encodeURIComponent('unknown_field = "x"')}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(badFilter.status).toBe(400);

    // smartNotes state transitions: STARTED -> ENDED -> FILE_GENERATED
    const startedResp = await fetch(`${server.origin}/v2/conferenceRecords/conf-new/smartNotes`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(startedResp.status).toBe(200);
    const startedList = smartNotesListSchema.parse(await startedResp.json());
    expect(startedList.smartNotes[0]).toMatchObject({
      name: "conferenceRecords/conf-new/smartNotes/sn-live",
      state: "STARTED",
    });
    expect(startedList.smartNotes[0]?.docsDestination).toBeUndefined();

    server.setSmartNoteState("conf-new", "sn-live", { state: "ENDED", endTime: "2026-12-10T14:46:00.000Z" });
    const endedResp = await fetch(`${server.origin}/v2/conferenceRecords/conf-new/smartNotes/sn-live`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(endedResp.status).toBe(200);
    const endedNote = smartNoteSchema.parse(await endedResp.json());
    expect(endedNote.state).toBe("ENDED");
    expect(endedNote.docsDestination).toBeUndefined();

    server.setSmartNoteState("conf-new", "sn-live", {
      state: "FILE_GENERATED",
      docsDestination: { document: "doc-generated-1" },
    });
    const generatedResp = await fetch(`${server.origin}/v2/conferenceRecords/conf-new/smartNotes/sn-live`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(generatedResp.status).toBe(200);
    const generatedNote = smartNoteSchema.parse(await generatedResp.json());
    expect(generatedNote.state).toBe("FILE_GENERATED");
    expect(generatedNote.docsDestination).toEqual({
      document: "doc-generated-1",
      exportUri: "https://docs.google.com/document/d/doc-generated-1/view",
    });
  });

  it("F-180/c5: simulates 30-day expireTime deletion returning 404 on expired conferenceRecords and all sub-resources while exported Docs survive", async () => {
    const geminiDoc = createGeminiMeetingNotesDocFixture({ documentId: "doc-survives-30d" });
    const conf = createMeetConferenceFixture({
      id: "conf-expiring",
      startTime: "2026-12-01T10:00:00.000Z",
      endTime: "2026-12-01T11:00:00.000Z",
      smartNoteDocId: "doc-survives-30d",
    });
    const server = await start({
      documents: [geminiDoc],
      conferenceRecords: [conf],
      now: "2026-12-10T12:00:00.000Z",
    });
    const { accessToken } = server.issueTestToken({
      scopes: [GOOGLE_SCOPE_MEET_READONLY, GOOGLE_SCOPE_DOCS_READONLY],
    });

    // Day 9: conference and all sub-resources exist
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/smartNotes`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/transcripts`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/transcripts/tr-1/entries`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/participants`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);

    // Advance virtual clock past 30-day expireTime (2026-12-31T11:00:00Z)
    server.advanceTimeByDays(25);

    // Omitted from list, and 404 on conference and every sub-resource
    const listAfter = conferenceListSchema.parse(
      await (await fetch(`${server.origin}/v2/conferenceRecords`, { headers: { authorization: `Bearer ${accessToken}` } })).json(),
    );
    expect(listAfter.conferenceRecords).toEqual([]);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/smartNotes`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/smartNotes/sn-1`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/transcripts`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/transcripts/tr-1/entries`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring/participants`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);

    // Exported Google Doc survives past Meet's 30-day API expiry
    const docAfter = await fetch(`${server.origin}/v1/documents/doc-survives-30d?includeTabsContent=true`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(docAfter.status).toBe(200);

    // Explicit expireConference toggle works independently of clock
    server.setEnforceExpireTime(false);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(200);
    server.expireConference("conf-expiring", true);
    expect((await fetch(`${server.origin}/v2/conferenceRecords/conf-expiring`, { headers: { authorization: `Bearer ${accessToken}` } })).status).toBe(404);
  });

  it("F-181/c2: serves transcript-only conferences with transcripts state transitions and paginated TranscriptEntry utterances", async () => {
    const conf = createMeetConferenceFixture({
      id: "conf-transcript-only",
      includeSmartNote: false,
      transcriptId: "tr-main",
      transcriptState: "ENDED",
      transcriptDocId: "doc-transcript-only",
    });
    const server = await start({ conferenceRecords: [conf] });
    const { accessToken } = server.issueTestToken({ scopes: [GOOGLE_SCOPE_MEET_READONLY] });

    // No smartNotes exist on Enterprise Starter / short calls
    const smartNotes = smartNotesListSchema.parse(
      await (
        await fetch(`${server.origin}/v2/conferenceRecords/conf-transcript-only/smartNotes`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).json(),
    );
    expect(smartNotes.smartNotes).toEqual([]);

    // Transcript transitions ENDED -> FILE_GENERATED
    const before = transcriptListSchema.parse(
      await (
        await fetch(`${server.origin}/v2/conferenceRecords/conf-transcript-only/transcripts`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).json(),
    );
    expect(before.transcripts[0]?.state).toBe("ENDED");
    expect(before.transcripts[0]?.docsDestination).toBeUndefined();

    server.setTranscriptState("conf-transcript-only", "tr-main", {
      state: "FILE_GENERATED",
      docsDestination: { document: "doc-transcript-only" },
    });
    const after = transcriptListSchema.parse(
      await (
        await fetch(`${server.origin}/v2/conferenceRecords/conf-transcript-only/transcripts`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).json(),
    );
    expect(after.transcripts[0]?.state).toBe("FILE_GENERATED");
    expect(after.transcripts[0]?.docsDestination?.document).toBe("doc-transcript-only");

    // Paginated TranscriptEntry records ordered by startTime ascending
    const entriesPage1 = transcriptEntriesListSchema.parse(
      await (
        await fetch(`${server.origin}/v2/conferenceRecords/conf-transcript-only/transcripts/tr-main/entries?pageSize=2`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).json(),
    );
    expect(entriesPage1.transcriptEntries).toHaveLength(2);
    expect(entriesPage1.transcriptEntries[0]).toMatchObject({
      name: "conferenceRecords/conf-transcript-only/transcripts/tr-main/entries/e-1",
      participant: "conferenceRecords/conf-transcript-only/participants/p-ana",
      languageCode: "en-US",
      startTime: "2026-12-10T10:03:00.000Z",
      endTime: "2026-12-10T10:03:12.000Z",
    });
    expect(entriesPage1.nextPageToken).toBeDefined();

    const entriesPage2 = transcriptEntriesListSchema.parse(
      await (
        await fetch(
          `${server.origin}/v2/conferenceRecords/conf-transcript-only/transcripts/tr-main/entries?pageSize=2&pageToken=${encodeURIComponent(entriesPage1.nextPageToken ?? "")}`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        )
      ).json(),
    );
    expect(entriesPage2.transcriptEntries).toHaveLength(1);
    expect(entriesPage2.transcriptEntries[0]?.name).toBe(
      "conferenceRecords/conf-transcript-only/transcripts/tr-main/entries/e-3",
    );
    expect(entriesPage2.nextPageToken).toBeUndefined();
  });

  it("F-181/c3: serves conferenceRecords.participants with signedinUser, anonymousUser and phoneUser variants", async () => {
    const conf = createMeetConferenceFixture({
      id: "conf-outside",
      outsideAttendees: true,
    });
    const server = await start({ conferenceRecords: [conf] });
    const { accessToken } = server.issueTestToken({ scopes: [GOOGLE_SCOPE_MEET_READONLY] });

    const page1 = participantsListSchema.parse(
      await (
        await fetch(`${server.origin}/v2/conferenceRecords/conf-outside/participants?pageSize=2`, {
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).json(),
    );
    expect(page1.participants).toHaveLength(2);
    expect(page1.participants[0]?.signedinUser).toEqual({ user: "users/1001", displayName: "Ana Silva" });
    expect(page1.participants[1]?.signedinUser).toEqual({ user: "users/1002", displayName: "Ben Chen" });
    expect(page1.nextPageToken).toBeDefined();

    const page2 = participantsListSchema.parse(
      await (
        await fetch(
          `${server.origin}/v2/conferenceRecords/conf-outside/participants?pageSize=2&pageToken=${encodeURIComponent(page1.nextPageToken ?? "")}`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        )
      ).json(),
    );
    expect(page2.participants).toHaveLength(2);
    expect(page2.participants[0]?.anonymousUser).toEqual({ displayName: "External Contractor" });
    expect(page2.participants[1]?.phoneUser).toEqual({ displayName: "+1 415-***-8899" });
    expect(page2.nextPageToken).toBeUndefined();
  });

  it("F-181/c6: lists Google Meet/<subfolder> and resolves Drive v3 shortcuts with shortcutDetails.targetId and advances Drive changes cursors", async () => {
    const folderFixture = createGoogleMeetFolderFixture({ sharedDrive: true, driveId: "0ASharedMeet" });
    const server = await start({
      documents: [folderFixture.notesDoc],
      driveFiles: folderFixture.driveFiles,
    });
    const { accessToken } = server.issueTestToken({
      scopes: [GOOGLE_SCOPE_DRIVE_READONLY, GOOGLE_SCOPE_DOCS_READONLY],
    });

    // Listing subfolders inside "Google Meet" root folder
    const subfoldersResp = await fetch(
      `${server.origin}/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&q=${encodeURIComponent(`'${folderFixture.rootFolderId}' in parents and trashed = false`)}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(subfoldersResp.status).toBe(200);
    const subfolders = driveFilesListSchema.parse(await subfoldersResp.json());
    expect(subfolders.files).toHaveLength(1);
    expect(subfolders.files[0]).toMatchObject({
      id: folderFixture.subfolderId,
      mimeType: GOOGLE_MIME_FOLDER,
    });

    // Listing project folder filters out trashed shortcut and returns active shortcut carrying shortcutDetails.targetId
    const projectFilesResp = await fetch(
      `${server.origin}/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&q=${encodeURIComponent(`'${folderFixture.projectFolderId}' in parents and trashed = false`)}`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    expect(projectFilesResp.status).toBe(200);
    const projectFiles = driveFilesListSchema.parse(await projectFilesResp.json());
    const shortcut = projectFiles.files.find((item) => item.mimeType === GOOGLE_MIME_SHORTCUT);
    expect(shortcut).toMatchObject({
      id: folderFixture.shortcutId,
      shortcutDetails: {
        targetId: folderFixture.notesDoc.documentId,
        targetMimeType: GOOGLE_MIME_DOCUMENT,
      },
    });
    expect(projectFiles.files.some((item) => item.id === "shortcut-trashed-1")).toBe(false);

    // Resolving shortcut target via Docs v1 includeTabsContent=true
    const targetDocId = shortcut?.shortcutDetails?.targetId ?? "";
    const targetDocResp = await fetch(`${server.origin}/v1/documents/${targetDocId}?includeTabsContent=true`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(targetDocResp.status).toBe(200);

    // Drive changes/startPageToken and cursor progression across pagination, upsert and delete
    const startTokenResp = await fetch(`${server.origin}/drive/v3/changes/startPageToken`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(startTokenResp.status).toBe(200);
    const { startPageToken } = z.looseObject({ startPageToken: z.string() }).parse(await startTokenResp.json());
    expect(startPageToken).toBe("1");

    server.upsertDocument(
      createGeminiMeetingNotesDocFixture({
        documentId: "doc-new-change-1",
        parents: [folderFixture.projectFolderId],
      }),
    );
    server.deleteDocument("doc-new-change-1");

    const changesPage1 = driveChangesListSchema.parse(
      await (
        await fetch(
          `${server.origin}/drive/v3/changes?pageToken=${encodeURIComponent(startPageToken)}&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        )
      ).json(),
    );
    expect(changesPage1.changes).toHaveLength(1);
    expect(changesPage1.changes[0]).toMatchObject({ fileId: "doc-new-change-1", removed: false });
    expect(changesPage1.nextPageToken).toBe("2");
    expect(changesPage1.newStartPageToken).toBeUndefined();

    const changesPage2 = driveChangesListSchema.parse(
      await (
        await fetch(
          `${server.origin}/drive/v3/changes?pageToken=${encodeURIComponent(changesPage1.nextPageToken ?? "")}&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        )
      ).json(),
    );
    expect(changesPage2.changes).toHaveLength(1);
    expect(changesPage2.changes[0]).toMatchObject({ fileId: "doc-new-change-1", removed: true });
    expect(changesPage2.nextPageToken).toBeUndefined();
    expect(changesPage2.newStartPageToken).toBe("3");

    // Re-polling with newStartPageToken returns zero changes until another write happens
    const caughtUp = driveChangesListSchema.parse(
      await (
        await fetch(
          `${server.origin}/drive/v3/changes?pageToken=${encodeURIComponent(changesPage2.newStartPageToken ?? "")}`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        )
      ).json(),
    );
    expect(caughtUp.changes).toEqual([]);
    expect(caughtUp.newStartPageToken).toBe("3");
  });

  it("F-181/c6: enforces OAuth scopes per endpoint, rejects plain Service Account tokens on Meet v2, and supports fault injection (403, 404, 429 Retry-After, malformed payload) and unknown vendor fields", async () => {
    const sa = await generateTestGoogleServiceAccountKey({ clientEmail: "drive-only@acme.iam.gserviceaccount.com" });
    const server = await start({
      serviceAccounts: [{ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem }],
      documents: [
        createGeminiMeetingNotesDocFixture({ documentId: "doc-ok" }),
        createGeminiMeetingNotesDocFixture({ documentId: "doc-unshared", forbidden: true }),
        createGeminiMeetingNotesDocFixture({ documentId: "doc-deleted", deleted: true }),
      ],
      conferenceRecords: [createMeetConferenceFixture({ id: "conf-1" })],
      injectUnknownVendorFields: true,
    });

    // Scope enforcement: Docs-only token rejected on Meet & Drive; Meet-only rejected on Docs & Drive
    const docsOnlyToken = server.issueTestToken({ scopes: [GOOGLE_SCOPE_DOCS_READONLY] }).accessToken;
    const meetOnlyToken = server.issueTestToken({ scopes: [GOOGLE_SCOPE_MEET_READONLY] }).accessToken;
    const fullToken = server.issueTestToken({
      scopes: [GOOGLE_SCOPE_MEET_READONLY, GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY],
    }).accessToken;

    expect((await fetch(`${server.origin}/v2/conferenceRecords`, { headers: { authorization: `Bearer ${docsOnlyToken}` } })).status).toBe(403);
    expect((await fetch(`${server.origin}/drive/v3/changes/startPageToken`, { headers: { authorization: `Bearer ${docsOnlyToken}` } })).status).toBe(403);
    expect((await fetch(`${server.origin}/v1/documents/doc-ok?includeTabsContent=true`, { headers: { authorization: `Bearer ${meetOnlyToken}` } })).status).toBe(403);
    expect((await fetch(`${server.origin}/drive/v3/files`, { headers: { authorization: `Bearer ${meetOnlyToken}` } })).status).toBe(403);

    // Plain Service Account JWT (without DWD) is rejected on Meet v2 (403) even with meetings.space.readonly
    const now = Math.floor(Date.now() / 1000);
    const saJwt = signRs256Jwt(
      {
        iss: sa.clientEmail,
        aud: server.tokenUrl,
        scope: `${GOOGLE_SCOPE_MEET_READONLY} ${GOOGLE_SCOPE_DOCS_READONLY}`,
        iat: now,
        exp: now + 3600,
      },
      sa.privateKeyPem,
    );
    const saTokenResp = await fetch(server.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: saJwt }),
    });
    const { access_token: saAccessToken } = z.looseObject({ access_token: z.string() }).parse(await saTokenResp.json());
    expect((await fetch(`${server.origin}/v2/conferenceRecords`, { headers: { authorization: `Bearer ${saAccessToken}` } })).status).toBe(403);
    expect((await fetch(`${server.origin}/v1/documents/doc-ok?includeTabsContent=true`, { headers: { authorization: `Bearer ${saAccessToken}` } })).status).toBe(200);

    // Unshared Doc -> 403, deleted Doc -> 404
    expect((await fetch(`${server.origin}/v1/documents/doc-unshared?includeTabsContent=true`, { headers: { authorization: `Bearer ${fullToken}` } })).status).toBe(403);
    expect((await fetch(`${server.origin}/v1/documents/doc-deleted?includeTabsContent=true`, { headers: { authorization: `Bearer ${fullToken}` } })).status).toBe(404);

    // Unknown extra vendor fields attached to Meet, Docs and Drive payloads
    const meetWithExtras = z.looseObject({}).parse(
      await (await fetch(`${server.origin}/v2/conferenceRecords`, { headers: { authorization: `Bearer ${fullToken}` } })).json(),
    );
    expect(meetWithExtras["xGoogleVendorFutureFlag"]).toBe(FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS["xGoogleVendorFutureFlag"]);
    const docWithExtras = z.looseObject({}).parse(
      await (await fetch(`${server.origin}/v1/documents/doc-ok?includeTabsContent=true`, { headers: { authorization: `Bearer ${fullToken}` } })).json(),
    );
    expect(docWithExtras["xGoogleVendorFutureFlag"]).toBe(true);

    // Injectable 429 with Retry-After recovers on retry after `times: 1`
    server.injectFault({
      method: "GET",
      pathMatch: "/v2/conferenceRecords",
      status: 429,
      retryAfter: "7",
      times: 1,
    });
    const rateLimited = await fetch(`${server.origin}/v2/conferenceRecords`, {
      headers: { authorization: `Bearer ${fullToken}` },
    });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get("retry-after")).toBe("7");

    const recovered = await fetch(`${server.origin}/v2/conferenceRecords`, {
      headers: { authorization: `Bearer ${fullToken}` },
    });
    expect(recovered.status).toBe(200);

    // Injectable malformed vendor payload
    server.injectFault({
      method: "GET",
      pathMatch: /^\/v1\/documents\/doc-ok$/,
      status: 200,
      rawBody: "{not-valid-json",
      times: 1,
    });
    const malformed = await fetch(`${server.origin}/v1/documents/doc-ok?includeTabsContent=true`, {
      headers: { authorization: `Bearer ${fullToken}` },
    });
    expect(malformed.status).toBe(200);
    expect(await malformed.text()).toBe("{not-valid-json");
  });
});
