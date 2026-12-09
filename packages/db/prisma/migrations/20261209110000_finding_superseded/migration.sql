-- 2026-12-09 (the review loop's fixes, bug 6; F-102): a finding a later round of the AI review
-- reported again (the same file, side and title, a few lines away at most) is `superseded` by the
-- newer copy, which stays open, so one problem is never counted twice nor called resolved.
-- Additive (AGENTS.md: add first).

-- AlterEnum
ALTER TYPE "FindingState" ADD VALUE 'superseded';
