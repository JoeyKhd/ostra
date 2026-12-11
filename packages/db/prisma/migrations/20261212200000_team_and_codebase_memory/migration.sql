-- ADR 0082 (F-185..F-188): Team & Codebase Memory v2
-- Additive enum values, scope/path/tag/stakeholder/superseding/expiry columns, updated CHECK
-- constraints (using scope::text to avoid PostgreSQL 55P04 in the same transaction as ADD VALUE),
-- and the shared `repo_memory_map` table.

ALTER TYPE "MemoryKind" ADD VALUE IF NOT EXISTS 'architecture';
ALTER TYPE "MemoryScope" ADD VALUE IF NOT EXISTS 'repo';
ALTER TYPE "ProposalRelation" ADD VALUE IF NOT EXISTS 'supersedes';

ALTER TABLE "memory_note"
  ADD COLUMN "repoId" TEXT,
  ADD COLUMN "paths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "stakeholder" TEXT,
  ADD COLUMN "supersedesNoteId" TEXT,
  ADD COLUMN "supersededByNoteId" TEXT,
  ADD COLUMN "supersededAt" TIMESTAMP(3),
  ADD COLUMN "verifiedCommitSha" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3);

ALTER TABLE "memory_note_version"
  ADD COLUMN "paths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "stakeholder" TEXT;

ALTER TABLE "memory_proposal"
  ADD COLUMN "repoId" TEXT,
  ADD COLUMN "recommendedScope" "MemoryScope",
  ADD COLUMN "recommendedRepoId" TEXT,
  ADD COLUMN "routingReason" TEXT,
  ADD COLUMN "paths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "stakeholder" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3);

-- Update scope-vs-project/repo CHECK constraints using `scope::text` so the new `'repo'` enum value
-- can be checked cleanly in the same migration transaction without PostgreSQL 55P04.
ALTER TABLE "memory_note" DROP CONSTRAINT IF EXISTS "memory_note_scope_matches_project";
ALTER TABLE "memory_note" ADD CONSTRAINT "memory_note_scope_matches_project"
  CHECK (
    (scope::text = 'organization' AND "projectId" IS NULL AND "repoId" IS NULL)
    OR (scope::text = 'project' AND "projectId" IS NOT NULL AND "repoId" IS NULL)
    OR (scope::text = 'repo' AND "projectId" IS NOT NULL AND "repoId" IS NOT NULL)
  );

ALTER TABLE "memory_proposal" DROP CONSTRAINT IF EXISTS "memory_proposal_scope_matches_project";
ALTER TABLE "memory_proposal" ADD CONSTRAINT "memory_proposal_scope_matches_project"
  CHECK (
    (scope::text = 'organization' AND "projectId" IS NULL AND "repoId" IS NULL)
    OR (scope::text = 'project' AND "projectId" IS NOT NULL AND "repoId" IS NULL)
    OR (scope::text = 'repo' AND "projectId" IS NOT NULL AND "repoId" IS NOT NULL)
  );

CREATE INDEX "memory_note_organizationId_projectId_repoId_status_idx"
  ON "memory_note"("organizationId", "projectId", "repoId", "status");

CREATE TABLE "repo_memory_map" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "repoId" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "architecture" TEXT NOT NULL,
  "commands" TEXT NOT NULL DEFAULT '',
  "keyPaths" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "analyzedSha" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "verified" BOOLEAN NOT NULL DEFAULT false,
  "sourceTaskId" TEXT,
  "updatedByMemberId" TEXT,
  "lastReadAt" TIMESTAMP(3),
  "readCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "repo_memory_map_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repo_memory_map_version_positive" CHECK ("version" >= 1),
  CONSTRAINT "repo_memory_map_read_count_nonnegative" CHECK ("readCount" >= 0)
);

CREATE UNIQUE INDEX "repo_memory_map_organizationId_projectId_repoId_key"
  ON "repo_memory_map"("organizationId", "projectId", "repoId");

CREATE INDEX "repo_memory_map_organizationId_projectId_idx"
  ON "repo_memory_map"("organizationId", "projectId");

ALTER TABLE "repo_memory_map"
  ADD CONSTRAINT "repo_memory_map_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "repo_memory_map"
  ADD CONSTRAINT "repo_memory_map_projectId_organizationId_fkey"
  FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
