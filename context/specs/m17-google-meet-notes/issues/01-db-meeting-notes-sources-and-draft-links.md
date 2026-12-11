# 01: DB: meeting sources, meeting notes, links and draft tickets

Status: done
Builder: core
Blocked by: Milestone 16's Google connection migration
Features: F-180 (c1, c4, c5), F-181 (c4), F-182 (c1, c6), F-183 (c5)
Packages: `packages/db`
Spec: `../spec.md`, section 5.1; ADR 0080

## What to build

One additive migration after Milestone 16's latest migration, `<timestamp>_google_meet_meeting_notes`:

- Extend enums additively: `BlobPurpose` (`meeting_note_snapshot`, `meeting_transcript`), `MessageFileOrigin` (`meeting`), `TaskSource` (`meeting_note`).
- Add enums `MeetingSourceKind` (`drive_folder`, `meet_space`), `MeetingNoteSourceKind` (`gemini_notes`, `transcript`, `pasted_doc`), `MeetingAttendanceTrust` (`internal_only`, `outside_attendees`, `unknown`), `MeetingLinkSource` (`auto`, `manual`, `draft_created`).
- Add five tables, each carrying `organizationId` and `projectId` with composite foreign keys `(projectId, organizationId)` to `Project`:
  - `MeetingSource` (unique `(projectId, kind, externalId)`), pointing to Milestone 16's Google connection;
  - `MeetingNote` (partial unique indexes on `(projectId, googleDocId) WHERE googleDocId IS NOT NULL` and `(projectId, conferenceRecordName) WHERE conferenceRecordName IS NOT NULL AND googleDocId IS NULL`), with `participants`, `decisions`, `actionItems` JSON columns, `snapshotBlobId` / `transcriptBlobId` blob FKs, `autoRefineTriggeredAt`, and a generated/indexed Postgres `tsvector` (`english` + `simple` search support matching ADR 0044);
  - `MeetingNoteTicketLink` (unique `(meetingNoteId, ticketId)`);
  - `MeetingNoteTaskLink` (unique `(meetingNoteId, taskId)`);
  - `MeetingDraftTicket` (unique `(meetingNoteId, draftItemKey)` for idempotent multi-ticket creation).
- Add nullable/defaulted columns on existing tables: `Project` (`meetingAutoRefine` default `false`, `meetingDefaultBoardId`, `meetingRefineProfileId`), `Task` (`meetingNoteId`), `RefineDraft` (`proposedTickets` Json).

No existing row is rewritten, no column is dropped or renamed, and the generated Prisma client is updated in the same commit.

## Done when

- [x] Migration test runs over the prior database: existing projects, tasks, tickets and refine drafts read back unchanged, defaults apply cleanly, and partial unique indexes enforce `(projectId, googleDocId)` and `(meetingNoteId, draftItemKey)` (`F-180/c4`, `F-183/c5`).
- [x] Schema-generated two-organization isolation test and a two-project restricted-project isolation test cover all five new tables (`F-180/c1`, `F-182/c6`).
- [x] Full-text search index over `MeetingNote` verifies `MemoryNote` stays separate (`F-181/c4`).
- [x] Targeted checks (`@ostra/db`, `@ostra/domain`, `@ostra/api`, `@ostra/core`) pass (whole-repo CI runs on push).
- [ ] Committed as `✨ add Google Meet meeting notes tables`.

## Comments

- 2026-12-11: Implemented additive migration `20261211400000_google_meet_notes`, updated `schema.prisma` (added `meeting` to `MessageFileOrigin`, `meeting_note` to `TaskSource` — note `Blob.purpose` is already `TEXT` so `meeting_note_snapshot` and `meeting_transcript` work without enum changes; added enums `MeetingSourceKind`, `MeetingNoteSourceKind`, `MeetingAttendanceTrust`, `MeetingLinkSource`, `MeetingTaskAttachVia`; added nullable/defaulted columns on `Project`, `Task`, `RefineDraft`; added project-scoped tables `MeetingSource`, `MeetingNote` with generated `simple` `vector` + `english` `searchVector` GIN indexes and partial unique indexes, `MeetingNoteTicketLink`, `MeetingNoteTaskLink`, `MeetingDraftTicket`), regenerated Prisma client, exported new types in `packages/db/src/index.ts`, registered all 5 models in `isolation-models.ts` and `every-record.test.ts`, kept `refine-drafts.ts` and `task-files.ts` strictly typed, and added `packages/db/src/schema-m17.test.ts`.
  - Verified with `packages/db/src/schema-m17.test.ts` (`F-180/c1`, `F-180/c4`, `F-180/c5`, `F-181/c4`, `F-182/c1`, `F-182/c6`, `F-183/c5`), `packages/db/src/isolation-models.test.ts`, `packages/db/src/project-scope.test.ts`, `packages/db/src/schema-m13.test.ts`, and `packages/api/src/isolation/every-record.test.ts`.
