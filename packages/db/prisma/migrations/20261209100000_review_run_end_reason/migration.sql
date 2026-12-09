-- 2026-12-09 (the review loop's fixes, ADR 0058 amended): why a review run ended without posting,
-- so a review that runs again counts as a rerun only when the last one never posted for a reason of
-- its own (a moved head, a refused post), never when a person acted. Additive (AGENTS.md: add
-- first): one enum and one nullable column, nothing backfilled, dropped or renamed. An older release
-- never reads the column.

-- CreateEnum
CREATE TYPE "ReviewRunEndReason" AS ENUM ('head_moved', 'left_review', 'superseded', 'post_failed');

-- AlterTable
ALTER TABLE "review_run" ADD COLUMN     "endReason" "ReviewRunEndReason";
