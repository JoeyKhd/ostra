-- Milestone 13 (ticket 01, spec section 5.1, ADR 0076): GitHub Issues as a tracker, through a
-- linked installation of the organization's own GitHub App. Additive only: two enum values,
-- nullable columns, one unique index and one foreign key. Nothing is copied, rewritten or dropped.
-- The per-site index (`connection_one_site_per_organization`) already holds a `github_issues` row
-- to one per GitHub account among those not revoked.

-- AlterEnum
ALTER TYPE "ConnectionKind" ADD VALUE 'github_issues';

-- AlterEnum
ALTER TYPE "ConnectionCredential" ADD VALUE 'github_installation';

-- AlterTable: the last poll's ETags per request, no content and no token.
ALTER TABLE "board" ADD COLUMN     "pollValidators" JSONB;

-- AlterTable: the installation a GitHub Issues connection reads through.
ALTER TABLE "connection" ADD COLUMN     "codeHostInstallationId" TEXT;

-- AlterTable: the ticket's author, and what the tracker says of their access.
ALTER TABLE "ticket" ADD COLUMN     "authorExternalId" TEXT,
ADD COLUMN     "authorName" TEXT,
ADD COLUMN     "authorOutside" BOOLEAN;

-- CreateIndex: the target of the connection's composite key to its installation.
CREATE UNIQUE INDEX "code_host_installation_id_organizationId_key" ON "code_host_installation"("id", "organizationId");

-- AddForeignKey: an installation is marked removed, never deleted, so the key restricts.
ALTER TABLE "connection" ADD CONSTRAINT "connection_codeHostInstallationId_organizationId_fkey" FOREIGN KEY ("codeHostInstallationId", "organizationId") REFERENCES "code_host_installation"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
