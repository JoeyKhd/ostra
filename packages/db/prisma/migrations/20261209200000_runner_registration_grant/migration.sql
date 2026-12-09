-- The pre-launch security review's L-2: a personal runner's device sign-in leaves a one-time
-- registration grant, never a login session. Additive (AGENTS.md: add first): one table, nothing
-- dropped or renamed. An older release never reads it. A runner that got a login session from an
-- older release, and hasn't registered with it yet, is refused and signs in again.

-- CreateTable
CREATE TABLE "runner_registration_grant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "runner_registration_grant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "runner_registration_grant_tokenHash_key" ON "runner_registration_grant"("tokenHash");

-- CreateIndex
CREATE INDEX "runner_registration_grant_organizationId_idx" ON "runner_registration_grant"("organizationId");

-- CreateIndex
CREATE INDEX "runner_registration_grant_userId_idx" ON "runner_registration_grant"("userId");

-- AddForeignKey
ALTER TABLE "runner_registration_grant" ADD CONSTRAINT "runner_registration_grant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "runner_registration_grant" ADD CONSTRAINT "runner_registration_grant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
