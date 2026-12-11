-- AlterEnum
ALTER TYPE "ReviewRunState" ADD VALUE 'ready';

-- AlterEnum
ALTER TYPE "TaskSubState" ADD VALUE 'awaiting_human';

-- CreateEnum
CREATE TYPE "AgentProfileRole" AS ENUM ('coding', 'review', 'refine');

-- CreateEnum
CREATE TYPE "ReviewPipelineState" AS ENUM ('none', 'ai_reviewing', 'awaiting_human', 'fixing', 'completed');

-- CreateEnum
CREATE TYPE "FindingDisposition" AS ENUM ('open', 'fix', 'dismissed');

-- CreateEnum
CREATE TYPE "ReviewMessageAuthor" AS ENUM ('member', 'review_ai', 'system');

-- AlterTable
ALTER TABLE "agent_profile" ADD COLUMN "role" "AgentProfileRole" NOT NULL DEFAULT 'coding';

-- Backfill existing agent profile roles deterministically
UPDATE "agent_profile" SET "role" = 'review' WHERE "builtInKind" = 'review';
UPDATE "agent_profile" SET "role" = 'refine' WHERE "builtInKind" = 'refine';
UPDATE "agent_profile" ap SET "role" = 'review'
  WHERE ap."builtIn" = false AND ap."role" = 'coding'
    AND EXISTS (SELECT 1 FROM "project" p WHERE p."defaultReviewProfileId" = ap."id")
    AND NOT EXISTS (SELECT 1 FROM "project" p WHERE p."defaultCodeProfileId" = ap."id" OR p."defaultRefineProfileId" = ap."id");
UPDATE "agent_profile" ap SET "role" = 'refine'
  WHERE ap."builtIn" = false AND ap."role" = 'coding'
    AND EXISTS (SELECT 1 FROM "project" p WHERE p."defaultRefineProfileId" = ap."id")
    AND NOT EXISTS (SELECT 1 FROM "project" p WHERE p."defaultCodeProfileId" = ap."id" OR p."defaultReviewProfileId" = ap."id");

-- AlterTable
ALTER TABLE "finding"
  ADD COLUMN "addressedInRound" INTEGER,
  ADD COLUMN "disposition" "FindingDisposition" NOT NULL DEFAULT 'open',
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "task"
  ADD COLUMN "reviewCompletedAt" TIMESTAMP(3),
  ADD COLUMN "reviewCompletedByMemberId" TEXT,
  ADD COLUMN "reviewPipelineState" "ReviewPipelineState" NOT NULL DEFAULT 'none';

-- CreateTable
CREATE TABLE "review_message" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "codeTaskId" TEXT NOT NULL,
    "reviewRunId" TEXT,
    "authorKind" "ReviewMessageAuthor" NOT NULL,
    "memberId" TEXT,
    "clientMessageId" TEXT,
    "findingId" TEXT,
    "body" TEXT NOT NULL,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "finding_id_projectId_key" ON "finding"("id", "projectId");

-- CreateIndex
CREATE INDEX "task_projectId_reviewPipelineState_idx" ON "task"("projectId", "reviewPipelineState");

-- CreateIndex
CREATE INDEX "review_message_codeTaskId_createdAt_idx" ON "review_message"("codeTaskId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "review_message_codeTaskId_clientMessageId_key" ON "review_message"("codeTaskId", "clientMessageId");

-- AddForeignKey
ALTER TABLE "review_message" ADD CONSTRAINT "review_message_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_message" ADD CONSTRAINT "review_message_codeTaskId_projectId_fkey" FOREIGN KEY ("codeTaskId", "projectId") REFERENCES "task"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_message" ADD CONSTRAINT "review_message_reviewRunId_projectId_fkey" FOREIGN KEY ("reviewRunId", "projectId") REFERENCES "review_run"("id", "projectId") ON DELETE SET NULL ("reviewRunId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_message" ADD CONSTRAINT "review_message_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_message" ADD CONSTRAINT "review_message_findingId_projectId_fkey" FOREIGN KEY ("findingId", "projectId") REFERENCES "finding"("id", "projectId") ON DELETE SET NULL ("findingId") ON UPDATE CASCADE;
