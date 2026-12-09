-- Milestone 13 (ticket 09, F-154): a repo board's visibility on GitHub, as its connection listed it, for
-- the Inbox's and a ticket's "who's outside" line. Additive only: one nullable column.

-- AlterTable
ALTER TABLE "board" ADD COLUMN     "visibility" TEXT;
