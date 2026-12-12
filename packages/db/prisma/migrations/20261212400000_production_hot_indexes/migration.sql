-- Production hot-query indexes across review, task, turn, event, command, meeting and Slack tables.
-- Additive (plus widening `slack_task_thread`'s `(organizationId, installationId)` index to include
-- `updatedAt`, creating the wider index before dropping the narrower prefix index).

-- CreateIndex
CREATE INDEX IF NOT EXISTS "finding_taskRepoId_createdAt_idx" ON "finding"("taskRepoId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "command_task_id_idx" ON "command"("taskId") WHERE ("taskId" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "task_review_of_task_id_idx" ON "task"("reviewOfTaskId") WHERE ("reviewOfTaskId" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "task_meeting_note_id_idx" ON "task"("meetingNoteId") WHERE ("meetingNoteId" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "review_run_review_task_id_idx" ON "review_run"("reviewTaskId") WHERE ("reviewTaskId" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "turn_organizationId_startedAt_idx" ON "turn"("organizationId", "startedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "turn_claude_subscription_started_at_idx" ON "turn"("claudeSubscriptionId", "startedAt") WHERE ("claudeSubscriptionId" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "event_taskId_kind_seq_idx" ON "event"("taskId", "kind", "seq");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "meeting_note_organizationId_projectId_createdAt_id_idx" ON "meeting_note"("organizationId", "projectId", "createdAt", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "meeting_note_project_conference_idx" ON "meeting_note"("projectId", "conferenceRecordName") WHERE ("conferenceRecordName" IS NOT NULL);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "meeting_source_googleConnectionId_idx" ON "meeting_source"("googleConnectionId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "meeting_source_enabled_createdAt_idx" ON "meeting_source"("enabled", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "slack_task_thread_organizationId_installationId_updatedAt_idx" ON "slack_task_thread"("organizationId", "installationId", "updatedAt");

-- DropIndex
DROP INDEX IF EXISTS "slack_task_thread_organizationId_installationId_idx";

-- CreateIndex
CREATE INDEX IF NOT EXISTS "slack_task_thread_processing_heartbeat_idx" ON "slack_task_thread"("agentSessionHeartbeatAt") WHERE ("agentSessionStatus" = 'processing');
