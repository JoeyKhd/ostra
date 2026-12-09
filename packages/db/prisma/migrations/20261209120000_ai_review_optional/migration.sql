-- 2026-12-09 (F-100, ADR 0058 amended; the maintainer: "make it optional"): automatic AI review is
-- opt-in. A project admin turns it on in the project's Review settings; while it's off, a review
-- runs only when a member who can drive the task asks for one on the task's page.
--
-- The column keeps its name and gains a default of false. Every existing project is turned off too
-- (app-targets/ai-review-optional, choice 9): v1 isn't released, so no team's install changes, and
-- the only projects are the test workspaces'. A project admin turns it on where it's wanted.
--
-- A review run records who asked for it: one nullable column, nothing dropped or renamed (AGENTS.md:
-- add first). An older release never reads it.

-- AlterTable
ALTER TABLE "project" ALTER COLUMN "aiReview" SET DEFAULT false;

-- Not released yet: every project's automatic review is off, as a new project's is.
UPDATE "project" SET "aiReview" = false WHERE "aiReview" = true;

-- AlterTable
ALTER TABLE "review_run" ADD COLUMN     "askedByMemberId" TEXT;
