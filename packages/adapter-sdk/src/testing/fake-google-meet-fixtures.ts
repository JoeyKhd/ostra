// Milestone 17 (ticket 03, ADR 0080): reusable Gemini two-tab Google Docs, Drive "Google Meet"
// folder + shortcut, and Meet conferenceRecord fixtures for adapter, core, API, flow and e2e tests.

import type { FakeGoogleDoc, FakeGoogleDocTab } from "./fake-google-docs-server.ts";
import {
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_MIME_FOLDER,
  GOOGLE_MIME_SHORTCUT,
  GOOGLE_MIME_VID,
} from "./fake-google-meet.ts";
import type {
  FakeGoogleDriveFile,
  FakeMeetArtifactState,
  FakeMeetConferenceRecord,
  FakeMeetParticipant,
  FakeMeetTranscriptEntry,
} from "./fake-google-meet.ts";

export type GeminiMeetingNotesDocFixtureOptions = {
  readonly documentId?: string;
  readonly title?: string;
  readonly revisionId?: string;
  readonly parents?: readonly string[];
  readonly ticketKey?: string;
  readonly transcriptDocId?: string;
  readonly includeChildTab?: boolean;
  readonly sharedDrive?: boolean;
  readonly driveId?: string;
  readonly forbidden?: boolean;
  readonly deleted?: boolean;
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

/**
 * Builds a realistic Gemini "Take notes for me" two-tab Google Doc (`Quick notes` + `Full notes`,
 * `Summary`, `Decisions` with statuses, `Next steps` carrying `@Person` smart chips with
 * `PersonProperties.email`, `Details` with a `RichLink` to the transcript Doc, and optional nested
 * `childTabs`).
 */
export const createGeminiMeetingNotesDocFixture = (
  options: GeminiMeetingNotesDocFixtureOptions = {},
): FakeGoogleDoc => {
  const documentId = options.documentId ?? "gdoc-gemini-notes-1";
  const title = options.title ?? "Sprint Planning - Notes by Gemini";
  const revisionId = options.revisionId ?? "rev-gemini-1";
  const ticketKey = options.ticketKey ?? "ENG-42";
  const transcriptDocId = options.transcriptDocId ?? "gdoc-transcript-1";
  const includeChildTab = options.includeChildTab ?? true;

  const fullNotesChildTabs: readonly FakeGoogleDocTab[] = includeChildTab
    ? [
        {
          tabId: "t.full.appendix",
          title: "Attachments",
          paragraphs: [
            {
              text: "Companion transcript:",
              richLink: {
                title: "Sprint Planning - Transcript",
                uri: `https://docs.google.com/document/d/${transcriptDocId}/edit`,
                mimeType: GOOGLE_MIME_DOCUMENT,
              },
            },
          ],
        },
      ]
    : [];

  return {
    documentId,
    title,
    revisionId,
    ...(options.parents === undefined ? {} : { parents: options.parents }),
    ...(options.sharedDrive === undefined ? {} : { sharedDrive: options.sharedDrive }),
    ...(options.driveId === undefined ? {} : { driveId: options.driveId }),
    ...(options.forbidden === undefined ? {} : { forbidden: options.forbidden }),
    ...(options.deleted === undefined ? {} : { deleted: options.deleted }),
    ...(options.extraFields === undefined ? {} : { extraFields: options.extraFields }),
    tabs: [
      {
        tabId: "t.quick",
        title: "Quick notes",
        paragraphs: [
          { text: "Summary", heading: "HEADING_2" },
          {
            text: `Team aligned on zero-Pub/Sub polling for ${ticketKey} and reviewed rollout risks.`,
          },
          { text: "Next steps", heading: "HEADING_2" },
          {
            text: "",
            bullet: true,
            elements: [
              { kind: "person", person: { name: "Ana Silva", email: "ana@acme.example" } },
              { kind: "text", text: ` to implement cursor backoff for ${ticketKey} by Friday.` },
            ],
          },
          {
            text: "",
            bullet: true,
            elements: [
              { kind: "person", person: { name: "Ben Chen", email: "ben@acme.example" } },
              { kind: "text", text: " to verify Drive shortcut resolution on Shared Drives." },
            ],
          },
        ],
      },
      {
        tabId: "t.full",
        title: "Full notes",
        paragraphs: [
          { text: "Summary", heading: "HEADING_2" },
          {
            text: `Detailed architecture review covering ${ticketKey}: polling linked Drive folders and recurring Meet spaces without Cloud Pub/Sub.`,
          },
          { text: "Decisions", heading: "HEADING_2" },
          {
            text: "[Aligned] Keep Google OAuth tokens exclusively in core's secret store and never inject them into runner boxes.",
            bullet: true,
          },
          {
            text: "[Needs further discussions] Confirm whether optional Calendar event attachments should sync on v1.1.",
            bullet: true,
          },
          {
            text: "[Disagreed] Rejected blind ingestion of a member's entire Google Meet root folder.",
            bullet: true,
          },
          {
            text: "[Shelved] Postponed Workspace Events Cloud Pub/Sub subscriptions until an install asks for sub-minute push.",
            bullet: true,
          },
          { text: "Next steps", heading: "HEADING_2" },
          {
            text: "",
            bullet: true,
            elements: [
              { kind: "person", person: { name: "Ana Silva", email: "ana@acme.example" } },
              { kind: "text", text: ` to add exponential backoff retries on ${ticketKey} when smartNotes state is ENDED.` },
            ],
          },
          {
            text: "",
            bullet: true,
            elements: [
              { kind: "person", person: { name: "Ben Chen", email: "ben@acme.example" } },
              { kind: "text", text: " to add Drive shortcut target resolution and handle 403/404 per Doc." },
            ],
          },
          { text: "Details", heading: "HEADING_2" },
          {
            text: "Full speaker-attributed utterances are linked in the transcript document below.",
          },
          {
            text: "",
            elements: [
              { kind: "text", text: "Transcript link: " },
              {
                kind: "richLink",
                richLink: {
                  title: "Sprint Planning - Transcript",
                  uri: `https://docs.google.com/document/d/${transcriptDocId}/edit`,
                  mimeType: GOOGLE_MIME_DOCUMENT,
                },
              },
            ],
          },
        ],
        ...(fullNotesChildTabs.length > 0 ? { childTabs: fullNotesChildTabs } : {}),
      },
    ],
  };
};

export type GoogleMeetFolderFixtureOptions = {
  readonly rootFolderId?: string;
  readonly subfolderId?: string;
  readonly subfolderName?: string;
  readonly projectFolderId?: string;
  readonly notesDocId?: string;
  readonly shortcutId?: string;
  readonly includeVidFile?: boolean;
  readonly includeTrashedShortcut?: boolean;
  readonly sharedDrive?: boolean;
  readonly driveId?: string;
};

export type GoogleMeetFolderFixture = {
  readonly rootFolderId: string;
  readonly subfolderId: string;
  readonly projectFolderId: string;
  readonly notesDoc: FakeGoogleDoc;
  readonly driveFiles: readonly FakeGoogleDriveFile[];
  readonly shortcutId: string;
};

/**
 * Builds the September 2026 `"Google Meet/<subfolder>"` Drive layout alongside a project-linked
 * folder containing an `application/vnd.google-apps.shortcut` pointing to the Gemini notes Doc
 * (`shortcutDetails.targetId` / `targetMimeType`), plus optional `.vid` and trashed artifacts.
 */
export const createGoogleMeetFolderFixture = (
  options: GoogleMeetFolderFixtureOptions = {},
): GoogleMeetFolderFixture => {
  const rootFolderId = options.rootFolderId ?? "folder-google-meet-root";
  const subfolderId = options.subfolderId ?? "folder-google-meet-sprint-planning";
  const subfolderName = options.subfolderName ?? "Sprint Planning (2026-12-10)";
  const projectFolderId = options.projectFolderId ?? "folder-project-a-meetings";
  const notesDocId = options.notesDocId ?? "gdoc-gemini-notes-1";
  const shortcutId = options.shortcutId ?? "shortcut-gemini-notes-1";
  const sharedDrive = options.sharedDrive ?? false;
  const driveId = options.driveId;

  const sharedProps = {
    ...(sharedDrive ? { sharedDrive: true } : {}),
    ...(driveId === undefined ? {} : { driveId }),
  };

  const notesDoc = createGeminiMeetingNotesDocFixture({
    documentId: notesDocId,
    parents: [subfolderId],
    ...sharedProps,
  });

  const driveFiles: FakeGoogleDriveFile[] = [
    {
      id: rootFolderId,
      name: "Google Meet",
      mimeType: GOOGLE_MIME_FOLDER,
      ...sharedProps,
    },
    {
      id: subfolderId,
      name: subfolderName,
      mimeType: GOOGLE_MIME_FOLDER,
      parents: [rootFolderId],
      ...sharedProps,
    },
    {
      id: projectFolderId,
      name: "Project A Meetings",
      mimeType: GOOGLE_MIME_FOLDER,
      ...sharedProps,
    },
    {
      id: shortcutId,
      name: `${notesDoc.title} (shortcut)`,
      mimeType: GOOGLE_MIME_SHORTCUT,
      parents: [projectFolderId],
      shortcutDetails: {
        targetId: notesDocId,
        targetMimeType: GOOGLE_MIME_DOCUMENT,
      },
      modifiedTime: "2026-12-10T11:05:00.000Z",
      ...sharedProps,
    },
  ];

  if (options.includeVidFile ?? true) {
    driveFiles.push({
      id: "vid-overview-1",
      name: "Sprint Planning - Vids Overview",
      mimeType: GOOGLE_MIME_VID,
      parents: [subfolderId, projectFolderId],
      modifiedTime: "2026-12-10T11:06:00.000Z",
      ...sharedProps,
    });
  }

  if (options.includeTrashedShortcut ?? true) {
    driveFiles.push({
      id: "shortcut-trashed-1",
      name: "Old Meeting Notes (trashed)",
      mimeType: GOOGLE_MIME_SHORTCUT,
      parents: [projectFolderId],
      trashed: true,
      shortcutDetails: {
        targetId: notesDocId,
        targetMimeType: GOOGLE_MIME_DOCUMENT,
      },
      modifiedTime: "2026-12-01T10:00:00.000Z",
      ...sharedProps,
    });
  }

  return {
    rootFolderId,
    subfolderId,
    projectFolderId,
    notesDoc,
    driveFiles,
    shortcutId,
  };
};

export type MeetConferenceFixtureOptions = {
  readonly id?: string;
  readonly spaceName?: string;
  readonly meetingCode?: string;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly expireTime?: string;
  readonly expired?: boolean;
  readonly smartNoteId?: string;
  readonly smartNoteState?: FakeMeetArtifactState;
  readonly smartNoteDocId?: string;
  readonly includeSmartNote?: boolean;
  readonly transcriptId?: string;
  readonly transcriptState?: FakeMeetArtifactState;
  readonly transcriptDocId?: string;
  readonly outsideAttendees?: boolean;
  readonly entries?: readonly FakeMeetTranscriptEntry[];
  readonly participants?: readonly FakeMeetParticipant[];
};

/**
 * Builds a realistic `FakeMeetConferenceRecord` with `smartNotes`, `transcripts` + paginated
 * `entries`, and `participants` (internal `signedinUser` by default, or adding `anonymousUser`
 * and `phoneUser` when `outsideAttendees: true`).
 */
export const createMeetConferenceFixture = (
  options: MeetConferenceFixtureOptions = {},
): FakeMeetConferenceRecord => {
  const id = options.id ?? "conf-sprint-1";
  const spaceName = options.spaceName ?? "spaces/space-sprint-1";
  const meetingCode = options.meetingCode ?? "abc-defg-hij";
  const startTime = options.startTime ?? "2026-12-10T10:00:00.000Z";
  const endTime = options.endTime ?? "2026-12-10T10:45:00.000Z";
  const includeSmartNote = options.includeSmartNote ?? true;
  const smartNoteId = options.smartNoteId ?? "sn-1";
  const smartNoteState = options.smartNoteState ?? "FILE_GENERATED";
  const smartNoteDocId = options.smartNoteDocId ?? "gdoc-gemini-notes-1";
  const transcriptId = options.transcriptId ?? "tr-1";
  const transcriptState = options.transcriptState ?? "FILE_GENERATED";
  const transcriptDocId = options.transcriptDocId ?? "gdoc-transcript-1";

  const defaultParticipants: FakeMeetParticipant[] = [
    {
      id: "p-ana",
      identity: { kind: "signedinUser", user: "users/1001", displayName: "Ana Silva" },
      earliestStartTime: "2026-12-10T10:00:05.000Z",
      latestEndTime: "2026-12-10T10:44:50.000Z",
    },
    {
      id: "p-ben",
      identity: { kind: "signedinUser", user: "users/1002", displayName: "Ben Chen" },
      earliestStartTime: "2026-12-10T10:01:00.000Z",
      latestEndTime: "2026-12-10T10:45:00.000Z",
    },
  ];

  if (options.outsideAttendees === true) {
    defaultParticipants.push(
      {
        id: "p-guest",
        identity: { kind: "anonymousUser", displayName: "External Contractor" },
        earliestStartTime: "2026-12-10T10:02:15.000Z",
        latestEndTime: "2026-12-10T10:40:00.000Z",
      },
      {
        id: "p-phone",
        identity: { kind: "phoneUser", displayName: "+1 415-***-8899" },
        earliestStartTime: "2026-12-10T10:05:00.000Z",
        latestEndTime: "2026-12-10T10:35:00.000Z",
      },
    );
  }

  const defaultEntries: readonly FakeMeetTranscriptEntry[] = [
    {
      id: "e-1",
      participant: "p-ana",
      text: "Let us finalize ENG-42 polling backoff before Friday.",
      languageCode: "en-US",
      startTime: "2026-12-10T10:03:00.000Z",
      endTime: "2026-12-10T10:03:12.000Z",
    },
    {
      id: "e-2",
      participant: "p-ben",
      text: "Sounds good, I will make sure Drive shortcuts resolve cleanly on Shared Drives.",
      languageCode: "en-US",
      startTime: "2026-12-10T10:04:00.000Z",
      endTime: "2026-12-10T10:04:18.000Z",
    },
    {
      id: "e-3",
      participant: "p-ana",
      text: "Agreed, and remember tokens never enter the runner box.",
      languageCode: "en-US",
      startTime: "2026-12-10T10:05:10.000Z",
      endTime: "2026-12-10T10:05:25.000Z",
    },
  ];

  return {
    id,
    spaceName,
    meetingCode,
    startTime,
    endTime,
    ...(options.expireTime === undefined ? {} : { expireTime: options.expireTime }),
    ...(options.expired === undefined ? {} : { expired: options.expired }),
    smartNotes: includeSmartNote
      ? [
          {
            id: smartNoteId,
            state: smartNoteState,
            startTime,
            endTime,
            ...(smartNoteState === "FILE_GENERATED" ? { docsDestination: { document: smartNoteDocId } } : {}),
          },
        ]
      : [],
    transcripts: [
      {
        id: transcriptId,
        state: transcriptState,
        startTime,
        endTime,
        ...(transcriptState === "FILE_GENERATED" ? { docsDestination: { document: transcriptDocId } } : {}),
        entries: options.entries ?? defaultEntries,
      },
    ],
    participants: options.participants ?? defaultParticipants,
  };
};
