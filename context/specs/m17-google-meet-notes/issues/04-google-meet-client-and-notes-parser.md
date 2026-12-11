# 04: Google Meet REST v2 client, folder/shortcut poller and multi-tab reader bridge

Status: ready-for-agent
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

- [ ] Contract and unit tests against ticket 03's fake server prove: `includeTabsContent=true` is always sent and reads both tabs + `PersonProperties.email` + `RichLink` (`F-181/c1`, `F-181/c6`); transcript-only conferences fetch `transcripts` and `transcripts.entries` (`F-181/c2`); `participants` returns all three identity kinds (`F-181/c3`); Drive shortcuts resolve to target Docs (`F-180/c2`); `403`/`404`/`429` and unknown vendor fields are handled cleanly (`F-180/c5`).
- [ ] Whole-repo checks pass, `pnpm check:licenses` passes, zero new dependencies added.
- [ ] Committed as `✨ add Google Meet v2 client and Drive folder poller`.

## Comments
