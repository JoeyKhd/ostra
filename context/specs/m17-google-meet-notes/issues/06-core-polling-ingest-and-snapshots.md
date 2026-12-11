# 06: Core: zero-Pub/Sub polling, ingestion, 30-day snapshots and ticket linking

Status: done
Builder: core
Blocked by: 01, 04, 05
Features: F-180 (c1, c2, c3, c4, c5, c6, c7), F-181 (c2, c3, c4), F-182 (c1), F-183 (c2)
Packages: `apps/core`, `packages/jobs`
Spec: `../spec.md`, section 5.5; ADR 0080

## What to build

Build the zero-Pub/Sub `pg-boss` polling and ingestion pipeline under `apps/core/src/meetings/`:

- **Config:** read optional `OSTRA_MEETINGS_POLL_MINUTES` (default `5`, clamped `1..60`); when no `MeetingSource` exists, polling is a no-op making zero outbound requests.
- **Polling jobs (`poller.ts`):**
  - `meetings.poll-sources`: scheduled every `OSTRA_MEETINGS_POLL_MINUTES`, iterates enabled `MeetingSource` rows whose M16 Google connection is active (never polling disconnected/failed connections).
    - For `drive_folder`: uses `listDriveChanges` (with stored `drivePageToken`, falling back to `listFolderMeetDocs` on initial sync or expired token), resolves shortcuts, and enqueues ingestion per Google Doc.
    - For `meet_space`: calls `listConferenceRecords({ filter: 'space.meeting_code = "..."' })`, checks `listSmartNotes` and `listTranscripts`; when an ended conference's artifact is `STARTED` or `ENDED`, enqueues `meetings.poll-conference` with bounded exponential backoff (2m, 5m, 10m, 20m, 40m up to 2h, `§6`) until `FILE_GENERATED`.
  - `meetings.poll-conference`: checks one conference record until artifacts reach `FILE_GENERATED` or the 2-hour window expires.
- **Unified idempotent ingestion (`ingest.ts`):**
  - Shared by folder poll, space poll, manual pasted Doc URL/Meet code import, and recent-meetings picker (`importMeetingByUrl`, `importRecentConference`).
  - Fetches Doc via `documents.get?includeTabsContent=true`; if no `smartNotes` Doc exists, falls back to `transcripts` / `transcripts.entries` (`sourceKind: "transcript"`).
  - Snapshots `conferenceRecords.participants` and `transcripts.entries` into `MeetingNote.participants` and `BlobStore` (`purpose: meeting_transcript`) before Google's 30-day expiry (`§2`, Q411), plus stores the canonical fenced Markdown snapshot in `BlobStore` (`purpose: meeting_note_snapshot`) for `.ostra/meetings/`.
  - Upserts `MeetingNote` keyed by `(projectId, googleDocId)` (or `(projectId, conferenceRecordName)` for entries-only fallback), skipping rewrite when `googleDocRevisionId` is unchanged.
  - Never inserts into `MemoryNote` (ADR 0044).
  - Runs `extractLinkedTicketKeys` against the project's attached boards and upserts `MeetingNoteTicketLink` (`linkSource: "auto"`) with zero duplicates.
  - Evaluates `canAutoRefineMeeting`: when allowed, sets `autoRefineTriggeredAt` atomically and enqueues meeting refine start; when skipped due to `Outside attendees`, records `meeting.auto_refine_skipped` audit entry (never starting unattended).
  - Handles `403` (host restricted Doc) and `404` (deleted Doc / expired conference) cleanly on the note/source without crashing the poll job.
  - Disconnect hook: disconnecting a Google connection or removing a `MeetingSource` halts future polls while preserving already-ingested `MeetingNote` rows.
  - Logs IDs, counts and status codes only — never Doc titles, note bodies, transcripts or emails.

## Done when

- [ ] Integration tests against Postgres + ticket 03's fake server prove: folder + shortcut sync and recurring Meet code polling (`F-180/c2`, `F-180/c4`); `STARTED`/`ENDED` backoff until `FILE_GENERATED` (`F-180/c4`); manual URL paste (including non-conference Docs) and recent picker import (`F-180/c3`); pre-30-day snapshot surviving subsequent conference `404` (`F-180/c5`, `F-181/c2`); `403`/`404` graceful handling (`F-180/c5`); disconnect stops polling while keeping stored notes and fresh install makes zero calls (`F-180/c6`); `Outside attendees` classification (`F-181/c3`); `MemoryNote` untouched (`F-181/c4`); deterministic ticket linking with zero duplicates (`F-182/c1`); auto-refine triggers at most once and skips `Outside attendees` (`F-183/c2`); audit entries & zero content in logs (`F-180/c7`).
- [ ] Whole-repo checks pass.
- [ ] Committed as `✨ add zero-Pub/Sub Google Meet polling and ingestion`.

## Comments

- 2026-12-11: Implemented zero-Pub/Sub `pg-boss` Google Meet polling (`meetings.poll-sources`, `meetings.poll-conference`), Drive folder/subfolder/shortcut + incremental `changes.list` sync, bounded exponential backoff (`2m..40m` up to `2h`), unified idempotent ingestion with pre-30-day participant & transcript snapshotting (`meeting_transcript`, `meeting_note_snapshot`), deterministic ticket-key linking, `Outside attendees` classification & auto-refine safety gate, manual URL/code paste & recent picker, disconnect/removal preservation, and keyed Postgres integration tests (`apps/core/src/meetings/poller.test.ts`).
