-- Milestone 14 (ticket 01, spec section 5.1, ADR 0077): GitHub Issues, complete. The ticket cache
-- gains a ticket's type (F-160), every assignee (F-164; `assigneeId` stays the first), its fields
-- (F-159), its GitHub Projects' field values (F-165) and when ostra last replied "link your
-- account" on it (F-162). Additive only: nullable columns, no default. No row is rewritten, and
-- nothing is dropped or renamed. Board settings and automation filters are JSON the domain
-- parses, so they need no column.

-- AlterTable
ALTER TABLE "ticket" ADD COLUMN     "typeId" TEXT,
ADD COLUMN     "typeName" TEXT,
ADD COLUMN     "assignees" JSONB,
ADD COLUMN     "fields" JSONB,
ADD COLUMN     "projectFields" JSONB,
ADD COLUMN     "commandReplyAt" TIMESTAMP(3);
