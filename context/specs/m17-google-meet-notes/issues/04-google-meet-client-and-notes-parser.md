# 04: Google Meet REST v2 client, folder/shortcut poller and multi-tab reader bridge

Status: done
Builder: adapters
Blocked by: 03, Milestone 16's Google OAuth broker and multi-tab Docs reader
Features: F-180 (c1, c2, c4, c5), F-181 (c1, c2, c3, c6)
Packages: `packages/adapters/adapter-google` (or Milestone 16's Google adapter package), `packages/adapter-sdk`
Spec: `../spec.md`, section 5.3; ADR 0080

## What to build

Build the typed Google Meet REST `v2` client and Drive folder/shortcut poller on top of Milestone 16's Google OAuth broker and multi-tab Docs reader, using **zero new dependencies** (Node `fetch` + tolerant Zod boundary schemas):

- **Scopes:** add `https://www.googleapis.com/auth/meetings.space.readonly` (and optional `https://www.googleapis.com/auth/calendar.events.readonly`) to Milestone 16's Google connection scope definitions beside `documents.readonly` and `drive.readonly`, keeping `Internal` Workspace OAuth app compatibility (zero CASA assessment, `§4`).
- **Meet REST `v2` client:**
  - `listConferenceRecords({ filter, pageSize, pageToken })`
  - `listSmartNotes(conferenceRecordName)` and `getSmartNote(name)`
  - `listTranscripts(conferenceRecordName)` and `listTranscriptEntries(transcriptName)` (paginated)
  - `listParticipants(conferenceRecordName)` (paginated, preserving `signedinUser`, `anonymousUser`, `phoneUser`)
  - Rate budget tracking (600 read requests/min/user, `§2`) and `429` `Retry-After` handling; graceful typed errors for `403` (unshared / missing scope) and `404` (deleted / 30-day expired).
- **Drive folder & shortcut reader:**
  - `listFolderMeetDocs(folderId)` querying `'FOLDER_ID' in parents and trashed = false` and resolving `application/vnd.google-apps.shortcut` entries whose `targetMimeType` is `application/vnd.google-apps.document` (handling broken/unshared targets gracefully without failing the whole folder).
  - `getChangesStartPageToken()` and `listDriveChanges(pageToken)` for incremental folder polling.
- **Multi-tab Docs reader bridge:** extend Milestone 16's `documents.get?includeTabsContent=true` reader so `Person` (`personProperties.name`, `personProperties.email`) and `RichLink` elements are preserved in the returned AST alongside `revisionId` and every tab/child tab.
- **Zero content in logs:** errors and debug logs carry resource IDs, status codes and counts only — never tokens, titles, transcripts or emails.

## Done when

- [x] Contract and unit tests against ticket 03's fake server prove: `includeTabsContent=true` is always sent and reads both tabs + `PersonProperties.email` + `RichLink` (`F-181/c1`, `F-181/c6`); transcript-only conferences fetch `transcripts` and `transcripts.entries` (`F-181/c2`); `participants` returns all three identity kinds (`F-181/c3`); Drive shortcuts resolve to target Docs (`F-180/c2`); `403`/`404`/`429` and unknown vendor fields are handled cleanly (`F-180/c5`).
- [x] Package checks pass, `pnpm check:licenses` passes, zero new dependencies added.
- [ ] Committed as `✨ add Google Meet v2 client and Drive folder poller`.

## Comments

- 2026-12-11: Implemented Milestone 17 Ticket 04 on top of Milestone 16's Google client (`packages/domain/src/connectors/google-docs-client.ts`) with zero new npm dependencies:
  - Extended `google-docs-client.ts` with `GOOGLE_MEET_SCOPE_SPACE_READONLY`, `GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY`, `GOOGLE_MEET_API_BASE` (`meetBaseUrl` on `GoogleEndpoints`), `googleMeetScopes`, optional `includeMeet`/`includeCalendar` on `googleDocsScopes` & `buildGoogleWebOAuthAuthorizeUrl`, and typed `person` (`personProperties.name`/`email`) + `richLink` (`richLinkProperties.title`/`uri`/`mimeType`) elements in the multi-tab Docs AST & Markdown renderer.
  - Added `packages/domain/src/connectors/google-meet-client.ts`: Meet REST v2 client (`listConferenceRecords`, `getConferenceRecord`, `listSmartNotes`, `getSmartNote`, `listTranscripts`, `getTranscript`, `listTranscriptEntries`, `listAllTranscriptEntries`, `listParticipants`, `listAllParticipants`), EBNF filter builder (`buildMeetConferenceFilter`), `normalizeMeetCode` / `extractGoogleDocIdFromInput`, 30-day expiry helpers (`isConferenceRecordExpired`, `isGoogleMeetNotFoundOrExpired`), 600 req/min sliding-window + `429 Retry-After` rate budget (`createGoogleMeetRateBudget`), and Drive v3 folder/shortcut/changes helpers (`listDriveFolderItems`, `listFolderMeetDocs` with `Google Meet/<subfolder>` & graceful broken/unshared shortcut handling, `getChangesStartPageToken`, `listDriveChanges`), all using `supportsAllDrives=true&includeItemsFromAllDrives=true` and `z.looseObject` vendor schemas.
  - Added `packages/domain/src/connectors/google-meet-notes-parser.ts`: Gemini two-tab notes parser (`parseGeminiMeetingNotesDoc`, `readMeetingDocument` bridge over `documents.get?includeTabsContent=true`) extracting `Quick notes`, `Full notes`, recursive `childTabs`, `Summary`, `Decisions` with statuses (`aligned`/`needs_further_discussion`/`disagreed`/`shelved`), `Next steps` with `PersonProperties.email`, `Details`, `RichLink`s (with `linkedDocId`), deterministic `Outside attendees` attendance trust detection (`classifyMeetAttendanceTrust`), and speaker-attributed transcript Markdown formatting (`formatTranscriptEntriesMarkdown`); exported both modules from `packages/domain/src/index.ts`.
  - Tests: `packages/domain/src/connectors/google-meet-client.test.ts` (`F-180/c1`, `F-180/c2`, `F-180/c4`, `F-180/c5`, `F-181/c1`, `F-181/c2`, `F-181/c3`, `F-181/c6`, 8 tests) and `packages/domain/src/connectors/google-docs-client.test.ts` (`F-177/c1`, `F-177/c3`, `F-177/c4`, `F-177/c5`, `F-177/c6`, 5 tests) — 13/13 passing; `@ostra/domain` typecheck, lint (`--max-warnings 0`), and `pnpm check:licenses` pass. Left unstaged in worktree for lead commit.
