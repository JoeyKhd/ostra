-- F-155 and F-151 (2026-12-10): the pull request bar's review summary for each PR, and the two
-- disclosures the task page remembers per member. Additive only: two enums, nullable columns and
-- booleans with a default.

-- CreateEnum
CREATE TYPE "PrReviewDecision" AS ENUM ('approved', 'changes_requested', 'review_required');

-- CreateEnum
CREATE TYPE "PrMergeState" AS ENUM ('clean', 'unstable', 'blocked', 'behind', 'conflicts', 'draft', 'unknown');

-- AlterTable
ALTER TABLE "member" ADD COLUMN     "prSummaryOpen" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "taskDetailsOpen" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "task_pull_request" ADD COLUMN     "mergeState" "PrMergeState",
ADD COLUMN     "requiredApprovals" INTEGER,
ADD COLUMN     "reviewDecision" "PrReviewDecision",
ADD COLUMN     "summaryReadAt" TIMESTAMP(3),
ADD COLUMN     "unresolvedThreads" INTEGER;
