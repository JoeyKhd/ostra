-- Milestone 17 (ticket 01, spec section 5.1, ADR 0080): Google Meet meeting notes, project-scoped
-- sources, task/ticket context links and idempotent draft ticket records (F-180..F-183).
-- Additive only: two enum values (`MessageFileOrigin.meeting`, `TaskSource.meeting_note`; note
-- `Blob.purpose` is already a `TEXT` column so `meeting_note_snapshot` and `meeting_transcript`
-- need no enum change), five new enums, nullable/defaulted columns on `project`, `task` and
-- `refine_draft`, and five project-scoped tables (`meeting_source`, `meeting_note`,
-- `meeting_note_ticket_link`, `meeting_note_task_link`, `meeting_draft_ticket`). No existing row
-- is rewritten, and nothing is dropped or renamed.

-- AlterEnum
ALTER TYPE "MessageFileOrigin" ADD VALUE 'meeting';

-- AlterEnum
ALTER TYPE "TaskSource" ADD VALUE 'meeting_note';

-- CreateEnum
CREATE TYPE "MeetingSourceKind" AS ENUM ('drive_folder', 'meet_space');

-- CreateEnum
CREATE TYPE "MeetingNoteSourceKind" AS ENUM ('gemini_notes', 'transcript', 'pasted_doc');

-- CreateEnum
CREATE TYPE "MeetingAttendanceTrust" AS ENUM ('internal_only', 'outside_attendees', 'unknown');

-- CreateEnum
CREATE TYPE "MeetingLinkSource" AS ENUM ('auto', 'manual', 'draft_created');

-- CreateEnum
CREATE TYPE "MeetingTaskAttachVia" AS ENUM ('ticket_start', 'manual', 'refine_source');

-- AlterTable
ALTER TABLE "project" ADD COLUMN     "meetingAutoRefine" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "meetingDefaultBoardId" TEXT,
ADD COLUMN     "meetingRefineProfileId" TEXT;

-- AlterTable
ALTER TABLE "task" ADD COLUMN     "meetingNoteId" TEXT;

-- AlterTable
ALTER TABLE "refine_draft" ADD COLUMN     "proposedTickets" JSONB;

-- CreateTable
CREATE TABLE "meeting_source" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "googleConnectionId" TEXT NOT NULL,
    "kind" "MeetingSourceKind" NOT NULL,
    "externalId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "drivePageToken" TEXT,
    "lastPolledAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_note" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "meetingSourceId" TEXT,
    "googleDocId" TEXT,
    "googleDocUrl" TEXT,
    "googleDocRevisionId" TEXT,
    "conferenceRecordName" TEXT,
    "smartNoteName" TEXT,
    "meetingCode" TEXT,
    "sourceKind" "MeetingNoteSourceKind" NOT NULL,
    "title" TEXT NOT NULL,
    "meetingStartedAt" TIMESTAMP(3),
    "meetingEndedAt" TIMESTAMP(3),
    "attendanceTrust" "MeetingAttendanceTrust" NOT NULL DEFAULT 'unknown',
    "participants" JSONB NOT NULL DEFAULT '[]',
    "decisions" JSONB NOT NULL DEFAULT '[]',
    "actionItems" JSONB NOT NULL DEFAULT '[]',
    "quickNotesMarkdown" TEXT,
    "fullNotesMarkdown" TEXT,
    "snapshotBlobId" TEXT,
    "transcriptBlobId" TEXT,
    "vector" tsvector GENERATED ALWAYS AS (to_tsvector('simple', (("title" || ' ') || COALESCE("quickNotesMarkdown", '') || ' ' || COALESCE("fullNotesMarkdown", '')))) STORED,
    "searchVector" tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english', "title"), 'A') || setweight(to_tsvector('english', (COALESCE("quickNotesMarkdown", '') || ' ' || COALESCE("fullNotesMarkdown", ''))), 'B'))) STORED,
    "autoRefineTriggeredAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_note_ticket_link" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "meetingNoteId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "linkSource" "MeetingLinkSource" NOT NULL,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meeting_note_ticket_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_note_task_link" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "meetingNoteId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "attachedVia" "MeetingTaskAttachVia" NOT NULL,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meeting_note_task_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_draft_ticket" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "meetingNoteId" TEXT NOT NULL,
    "refineTaskId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "draftItemKey" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "externalTicketId" TEXT,
    "ticketKey" TEXT,
    "ticketUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_draft_ticket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "meeting_source_organizationId_projectId_idx" ON "meeting_source"("organizationId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_source_id_projectId_key" ON "meeting_source"("id", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_source_projectId_kind_externalId_key" ON "meeting_source"("projectId", "kind", "externalId");

-- CreateIndex
CREATE INDEX "meeting_note_organizationId_projectId_meetingStartedAt_idx" ON "meeting_note"("organizationId", "projectId", "meetingStartedAt");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_note_id_projectId_key" ON "meeting_note"("id", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_note_project_doc_unique" ON "meeting_note"("projectId", "googleDocId") WHERE ("googleDocId" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "meeting_note_project_conference_unique" ON "meeting_note"("projectId", "conferenceRecordName") WHERE ("conferenceRecordName" IS NOT NULL AND "googleDocId" IS NULL);

-- CreateIndex
CREATE INDEX "meeting_note_vector_idx" ON "meeting_note" USING GIN ("vector");

-- CreateIndex
CREATE INDEX "meeting_note_search_vector_idx" ON "meeting_note" USING GIN ("searchVector");

-- CreateIndex
CREATE INDEX "meeting_note_ticket_link_organizationId_projectId_ticketId_idx" ON "meeting_note_ticket_link"("organizationId", "projectId", "ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_note_ticket_link_meetingNoteId_ticketId_key" ON "meeting_note_ticket_link"("meetingNoteId", "ticketId");

-- CreateIndex
CREATE INDEX "meeting_note_task_link_organizationId_projectId_taskId_idx" ON "meeting_note_task_link"("organizationId", "projectId", "taskId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_note_task_link_meetingNoteId_taskId_key" ON "meeting_note_task_link"("meetingNoteId", "taskId");

-- CreateIndex
CREATE INDEX "meeting_draft_ticket_organizationId_projectId_refineTaskId_idx" ON "meeting_draft_ticket"("organizationId", "projectId", "refineTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_draft_ticket_meetingNoteId_draftItemKey_key" ON "meeting_draft_ticket"("meetingNoteId", "draftItemKey");

-- AddForeignKey
ALTER TABLE "task" ADD CONSTRAINT "task_meetingNoteId_projectId_fkey" FOREIGN KEY ("meetingNoteId", "projectId") REFERENCES "meeting_note"("id", "projectId") ON DELETE SET NULL ("meetingNoteId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_source" ADD CONSTRAINT "meeting_source_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_source" ADD CONSTRAINT "meeting_source_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_source" ADD CONSTRAINT "meeting_source_googleConnectionId_organizationId_fkey" FOREIGN KEY ("googleConnectionId", "organizationId") REFERENCES "library_item"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_meetingSourceId_projectId_fkey" FOREIGN KEY ("meetingSourceId", "projectId") REFERENCES "meeting_source"("id", "projectId") ON DELETE SET NULL ("meetingSourceId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_snapshotBlobId_organizationId_fkey" FOREIGN KEY ("snapshotBlobId", "organizationId") REFERENCES "blob"("id", "organizationId") ON DELETE SET NULL ("snapshotBlobId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note" ADD CONSTRAINT "meeting_note_transcriptBlobId_organizationId_fkey" FOREIGN KEY ("transcriptBlobId", "organizationId") REFERENCES "blob"("id", "organizationId") ON DELETE SET NULL ("transcriptBlobId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_ticket_link" ADD CONSTRAINT "meeting_note_ticket_link_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_ticket_link" ADD CONSTRAINT "meeting_note_ticket_link_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_ticket_link" ADD CONSTRAINT "meeting_note_ticket_link_meetingNoteId_projectId_fkey" FOREIGN KEY ("meetingNoteId", "projectId") REFERENCES "meeting_note"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_ticket_link" ADD CONSTRAINT "meeting_note_ticket_link_ticketId_projectId_fkey" FOREIGN KEY ("ticketId", "projectId") REFERENCES "ticket"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_task_link" ADD CONSTRAINT "meeting_note_task_link_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_task_link" ADD CONSTRAINT "meeting_note_task_link_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_task_link" ADD CONSTRAINT "meeting_note_task_link_meetingNoteId_projectId_fkey" FOREIGN KEY ("meetingNoteId", "projectId") REFERENCES "meeting_note"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_note_task_link" ADD CONSTRAINT "meeting_note_task_link_taskId_projectId_fkey" FOREIGN KEY ("taskId", "projectId") REFERENCES "task"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_meetingNoteId_projectId_fkey" FOREIGN KEY ("meetingNoteId", "projectId") REFERENCES "meeting_note"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_refineTaskId_projectId_fkey" FOREIGN KEY ("refineTaskId", "projectId") REFERENCES "task"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_draftId_projectId_fkey" FOREIGN KEY ("draftId", "projectId") REFERENCES "refine_draft"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_draft_ticket" ADD CONSTRAINT "meeting_draft_ticket_boardId_projectId_fkey" FOREIGN KEY ("boardId", "projectId") REFERENCES "board"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
