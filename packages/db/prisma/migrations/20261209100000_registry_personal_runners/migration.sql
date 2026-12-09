-- The pre-launch security review's M-1: the organization's registry pull credential goes to a
-- personal runner only when an admin allows it. Additive (AGENTS.md: add first): one column with a
-- default, nothing dropped or renamed. An older release never reads it. Every existing registry
-- starts with it off, so personal runners start with the full setup until an admin turns it on.

-- AlterTable
ALTER TABLE "registry" ADD COLUMN "allowOnPersonalRunners" BOOLEAN NOT NULL DEFAULT false;
