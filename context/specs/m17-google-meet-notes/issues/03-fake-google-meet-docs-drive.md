# 03: Fake Google Meet, Docs and Drive server

Status: ready-for-agent
Builder: adapters
Blocked by: Milestone 16's fake Google API harness
Features: F-180 (c4, c5), F-181 (c1, c2, c3, c6)
Packages: `packages/adapter-sdk` (or Milestone 16's Google test harness package)
Spec: `../spec.md`, sections 5.3 and 8; ADR 0080

## What to build

Extend Milestone 16's in-process HTTP fake Google server so every Google Meet, Docs and Drive test (adapter, core, API, flow test, browser specs) runs offline with zero external network calls:

- **Meet REST `v2`:**
  - `GET /v2/conferenceRecords` with EBNF `filter` (`space.meeting_code`, `start_time`), descending order, `pageSize`/`pageToken`, and a switch to simulate 30-day `expireTime` deletion (returning `404` on expired conference records and their sub-resources).
  - `GET /v2/conferenceRecords/{id}/smartNotes` and `/{smartNote}` supporting state transitions `STARTED` → `ENDED` → `FILE_GENERATED` and `docsDestination.document`.
  - `GET /v2/conferenceRecords/{id}/transcripts`, `/{transcript}`, and `.../entries` (paginated `TranscriptEntry` with `participant`, `text`, `languageCode`, `startTime`, `endTime`).
  - `GET /v2/conferenceRecords/{id}/participants` supporting `signedinUser`, `anonymousUser` and `phoneUser`.
- **Drive `v3`:**
  - `GET /drive/v3/files` (folder parent query `'FOLDER_ID' in parents and trashed = false`), including `application/vnd.google-apps.shortcut` files carrying `shortcutDetails.targetId` and `targetMimeType`.
  - `GET /drive/v3/changes/startPageToken` and `GET /drive/v3/changes` with cursor progression.
- **Docs `v1`:**
  - `GET /v1/documents/{id}` returning **only** the first tab (`Quick notes`) in `body` when `includeTabsContent=true` is omitted, and returning full `tabs[]` (`Quick notes` + `Full notes` + nested `childTabs`, `Person` elements with `personProperties.name`/`email`, `RichLink` elements, `revisionId`) when `includeTabsContent=true` is passed (`research/google-meet-meeting-notes.md` §1).
- **Fault injection & scope checks:**
  - Validate required OAuth scopes per endpoint; injectable `403` (unshared Doc), `404` (deleted Doc), `429` with `Retry-After`, and unknown extra vendor fields.

## Done when

- [ ] Fake self-tests prove `includeTabsContent=true` vs omitted behavior, Drive shortcut resolution, `STARTED` → `ENDED` → `FILE_GENERATED` transitions, 30-day expiry `404`s, `participants` variants and fault injection (`F-180/c5`, `F-181/c1`, `F-181/c2`, `F-181/c6`).
- [ ] Package typecheck, lint and tests pass.
- [ ] Committed as `✅ add fake Google Meet, Docs and Drive server`.

## Comments
