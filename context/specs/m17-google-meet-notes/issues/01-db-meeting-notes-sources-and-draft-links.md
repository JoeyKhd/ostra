# 01: DB: meeting sources, meeting notes, links and draft tickets

Status: ready-for-agent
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

- [ ] Migration test runs over the prior database: existing projects, tasks, tickets and refine drafts read back unchanged, defaults apply cleanly, and partial unique indexes enforce `(projectId, googleDocId)` and `(meetingNoteId, draftItemKey)` (`F-180/c4`, `F-183/c5`).
- [ ] Schema-generated two-organization isolation test and a two-project restricted-project isolation test cover all five new tables (`F-180/c1`, `F-182/c6`).
- [ ] Full-text search index over `MeetingNote` verifies `MemoryNote` stays separate (`F-181/c4`).
- [ ] Whole-repo checks pass.
- [ ] Committed as `✨ add Google Meet meeting notes tables`.

## Comments
