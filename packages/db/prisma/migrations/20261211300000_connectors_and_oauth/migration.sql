-- Milestone 16 (ticket 01, spec section 5.1, ADR 0079): Connectors gallery, OAuth broker for
-- remote MCP servers, team/per-client project scoping, and linked docs (F-173..F-179).
-- Additive only: two enum values, four enums, nullable/defaulted columns on `library_item` and
-- `message_file`, and four new tables (`library_item_project`, `oauth_client_registration`,
-- `oauth_grant`, `oauth_attempt`), each carrying `organizationId` and composite FKs. No existing
-- row is rewritten, and nothing is dropped or renamed. Every secret/token column holds a
-- `SecretRef`, never plaintext.

-- AlterEnum
ALTER TYPE "LibraryItemSourceKind" ADD VALUE 'gallery';

-- AlterEnum
ALTER TYPE "MessageFileOrigin" ADD VALUE 'linked_doc';

-- CreateEnum
CREATE TYPE "ConnectorProjectScope" AS ENUM ('all', 'selected');

-- CreateEnum
CREATE TYPE "ConnectorHealthState" AS ENUM ('active', 'needs_reauth', 'tools_changed', 'disconnected');

-- CreateEnum
CREATE TYPE "OAuthClientRegistrationMode" AS ENUM ('preregistered', 'cimd', 'dcr');

-- CreateEnum
CREATE TYPE "OAuthApplicationType" AS ENUM ('native', 'web');

-- AlterTable
ALTER TABLE "library_item" ADD COLUMN     "gallerySlug" TEXT,
ADD COLUMN     "projectScope" "ConnectorProjectScope" NOT NULL DEFAULT 'all',
ADD COLUMN     "healthState" "ConnectorHealthState" NOT NULL DEFAULT 'active',
ADD COLUMN     "writeEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "externalIdentity" JSONB,
ADD COLUMN     "toolListHash" TEXT,
ADD COLUMN     "pendingToolNames" JSONB,
ADD COLUMN     "pendingToolListHash" TEXT,
ADD COLUMN     "lastHealthCheckAt" TIMESTAMP(3),
ADD COLUMN     "lastErrorCode" TEXT;

-- AlterTable
ALTER TABLE "message_file" ADD COLUMN     "sourceConnectorId" TEXT,
ADD COLUMN     "docUrlHash" TEXT,
ADD COLUMN     "docTitle" TEXT,
ADD COLUMN     "docTruncated" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "library_item_project" (
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "addedByMemberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "library_item_project_pkey" PRIMARY KEY ("itemId","projectId")
);

-- CreateTable
CREATE TABLE "oauth_client_registration" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretRef" TEXT,
    "registrationMode" "OAuthClientRegistrationMode" NOT NULL,
    "applicationType" "OAuthApplicationType" NOT NULL,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_client_registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_grant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "authorizationEndpoint" TEXT NOT NULL,
    "tokenEndpoint" TEXT NOT NULL,
    "revocationEndpoint" TEXT,
    "clientRegistrationId" TEXT NOT NULL,
    "accessTokenSecretRef" TEXT NOT NULL,
    "refreshTokenSecretRef" TEXT,
    "scopesGranted" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scopesNeeded" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "refreshLockUntil" TIMESTAMP(3),
    "authorizedByMemberId" TEXT NOT NULL,
    "authorizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRefreshedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_attempt" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT,
    "memberId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "codeVerifierSecretRef" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "scopesRequested" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pendingConfig" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "library_item_organizationId_gallerySlug_idx" ON "library_item"("organizationId", "gallerySlug");

-- CreateIndex
CREATE INDEX "library_item_project_organizationId_projectId_idx" ON "library_item_project"("organizationId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_client_registration_id_organizationId_key" ON "oauth_client_registration"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_client_registration_organizationId_issuer_registratio_key" ON "oauth_client_registration"("organizationId", "issuer", "registrationMode");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_grant_itemId_key" ON "oauth_grant"("itemId");

-- CreateIndex
CREATE INDEX "oauth_grant_organizationId_expiresAt_idx" ON "oauth_grant"("organizationId", "expiresAt");

-- CreateIndex
CREATE INDEX "oauth_grant_clientRegistrationId_idx" ON "oauth_grant"("clientRegistrationId");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_grant_itemId_organizationId_key" ON "oauth_grant"("itemId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_attempt_stateHash_key" ON "oauth_attempt"("stateHash");

-- CreateIndex
CREATE INDEX "oauth_attempt_organizationId_expiresAt_idx" ON "oauth_attempt"("organizationId", "expiresAt");

-- CreateIndex
CREATE INDEX "oauth_attempt_organizationId_memberId_idx" ON "oauth_attempt"("organizationId", "memberId");

-- AddForeignKey
ALTER TABLE "message_file" ADD CONSTRAINT "message_file_sourceConnectorId_organizationId_fkey" FOREIGN KEY ("sourceConnectorId", "organizationId") REFERENCES "library_item"("id", "organizationId") ON DELETE SET NULL ("sourceConnectorId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_item_project" ADD CONSTRAINT "library_item_project_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_item_project" ADD CONSTRAINT "library_item_project_itemId_organizationId_fkey" FOREIGN KEY ("itemId", "organizationId") REFERENCES "library_item"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "library_item_project" ADD CONSTRAINT "library_item_project_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_client_registration" ADD CONSTRAINT "oauth_client_registration_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_itemId_organizationId_fkey" FOREIGN KEY ("itemId", "organizationId") REFERENCES "library_item"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_clientRegistrationId_organizationId_fkey" FOREIGN KEY ("clientRegistrationId", "organizationId") REFERENCES "oauth_client_registration"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_attempt" ADD CONSTRAINT "oauth_attempt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_attempt" ADD CONSTRAINT "oauth_attempt_itemId_organizationId_fkey" FOREIGN KEY ("itemId", "organizationId") REFERENCES "library_item"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_attempt" ADD CONSTRAINT "oauth_attempt_memberId_organizationId_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
