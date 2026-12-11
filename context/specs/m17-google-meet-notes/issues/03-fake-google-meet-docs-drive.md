# 03: Fake Google Meet, Docs and Drive server

Status: done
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

- [x] Fake self-tests prove `includeTabsContent=true` vs omitted behavior, Drive shortcut resolution, `STARTED` → `ENDED` → `FILE_GENERATED` transitions, 30-day expiry `404`s, `participants` variants and fault injection (`F-180/c5`, `F-181/c1`, `F-181/c2`, `F-181/c6`).
- [x] Package typecheck, lint and tests pass.
- [ ] Committed as `✅ add fake Google Meet, Docs and Drive server`.

## Comments

- 2026-12-11: Extended Milestone 16's loopback Google fake (`packages/adapter-sdk/src/testing/fake-google-docs-server.ts`) with Meet REST v2 (`conferenceRecords` with EBNF `filter`, descending `startTime`, pagination, 30-day `expireTime` virtual clock & explicit expiry switch; `smartNotes` `STARTED` → `ENDED` → `FILE_GENERATED` transitions; `transcripts` and paginated `transcripts.entries`; `participants` supporting `signedinUser`, `anonymousUser`, `phoneUser`), Drive v3 (`'FOLDER_ID' in parents and trashed = false`, `"Google Meet/<subfolder>"`, `application/vnd.google-apps.shortcut` with `shortcutDetails.targetId`/`targetMimeType`, `changes/startPageToken` and `changes` cursor progression), Docs v1 (`Person` smart chips with `personProperties.name`/`email`, `RichLink`, `includeTabsContent=true` vs omitted single-tab `body`, `deleted`/`forbidden` handling), OAuth scope enforcement & Service Account Meet v2 rejection, fault injection (`403`/`404`/`429` with `Retry-After`/malformed payloads), unknown vendor field injection, and reusable fixtures (`fake-google-meet.ts`, `fake-google-meet-fixtures.ts`), exported from `packages/adapter-sdk/src/testing/index.ts`.
  - Tests: `packages/adapter-sdk/src/testing/fake-google-meet-server.test.ts` (`F-181/c1`, `F-180/c4`, `F-180/c5`, `F-181/c2`, `F-181/c3`, `F-181/c6`) and `packages/adapter-sdk/src/testing/fake-google-docs-server.test.ts` (`F-177/c6`) — all 10 tests pass; `@ostra/adapter-sdk` typecheck, lint (`--max-warnings 0`), and `pnpm check:licenses` pass. Left unstaged in worktree for lead commit.
