-- Milestone 15 (ticket 01, spec section 5.1, ADR 0078): talking to ostra in Slack (F-057,
-- F-167..F-172). Builds additively on `20261205100000_slack_installation`: relaxes the unused
-- post-v1 single-org uniqueness on `slack_installation` to one installation per `(organizationId,
-- teamId)` (Q396), makes OAuth client credentials optional for Socket Mode token paste, adds
-- Socket Mode / HTTP mode columns and `SlackIdentity.installationId` + `emailConfirmed`, and
-- creates `slack_link`, `slack_link_state`, `slack_project_channel`, `slack_task_thread`,
-- `slack_thread_card` and `slack_inbound_event`. Every existing row reads back unchanged, every
-- secret column holds a `SecretRef`, and `slack_inbound_event` holds no raw message body column.

-- CreateEnum
CREATE TYPE "SlackTransport" AS ENUM ('socket_mode', 'http');

-- CreateEnum
CREATE TYPE "SlackThreadOrigin" AS ENUM ('channel', 'dm');

-- CreateEnum
CREATE TYPE "SlackThreadCardState" AS ENUM ('open', 'answered', 'dismissed');

-- DropIndex
DROP INDEX "slack_installation_organizationId_key";

-- DropIndex
DROP INDEX "slack_identity_organizationId_memberId_key";

-- AlterTable
ALTER TABLE "slack_installation" ADD COLUMN     "transport" "SlackTransport" NOT NULL DEFAULT 'socket_mode',
ADD COLUMN     "appTokenSecretRef" TEXT,
ADD COLUMN     "appTokenRefreshSecretRef" TEXT,
ADD COLUMN     "appTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN     "signingSecretSecretRef" TEXT,
ADD COLUMN     "agentSessionsEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "socketConnectedAt" TIMESTAMP(3),
ADD COLUMN     "socketLastError" TEXT,
ALTER COLUMN "clientId" DROP NOT NULL,
ALTER COLUMN "clientSecretSecretRef" DROP NOT NULL;

-- AlterTable
ALTER TABLE "slack_identity" ADD COLUMN     "installationId" TEXT,
ADD COLUMN     "emailConfirmed" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "slack_link" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "slackUserId" TEXT NOT NULL,
    "slackDisplayName" TEXT,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_link_state" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "slackUserId" TEXT,
    "memberId" TEXT,
    "stateHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_link_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_project_channel" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "slackChannelId" TEXT NOT NULL,
    "channelName" TEXT NOT NULL,
    "isPrivate" BOOLEAN NOT NULL DEFAULT false,
    "privateAccessConfirmedAt" TIMESTAMP(3),
    "privateAccessConfirmedByMemberId" TEXT,
    "boundByMemberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_project_channel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_task_thread" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "slackChannelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "originKind" "SlackThreadOrigin" NOT NULL,
    "statusMessageTs" TEXT,
    "lastStatusUpdatedAt" TIMESTAMP(3),
    "lastCaughtUpTs" TEXT,
    "agentSessionStatus" TEXT,
    "agentSessionHeartbeatAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_task_thread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_thread_card" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskThreadId" TEXT NOT NULL,
    "needsYouItemId" TEXT NOT NULL,
    "slackChannelId" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,
    "state" "SlackThreadCardState" NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_thread_card_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_inbound_event" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "deliveryKey" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "slack_inbound_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "slack_installation_organizationId_idx" ON "slack_installation"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_installation_id_organizationId_key" ON "slack_installation"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_installation_organization_team_unique" ON "slack_installation"("organizationId", "teamId") WHERE ("teamId" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "slack_identity_org_installation_member_unique" ON "slack_identity"("organizationId", "installationId", "memberId") WHERE ("installationId" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "slack_identity_org_member_legacy_unique" ON "slack_identity"("organizationId", "memberId") WHERE ("installationId" IS NULL);

-- CreateIndex
CREATE INDEX "slack_link_organizationId_memberId_idx" ON "slack_link"("organizationId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_link_installationId_slackUserId_key" ON "slack_link"("installationId", "slackUserId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_link_installationId_memberId_key" ON "slack_link"("installationId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_link_state_stateHash_key" ON "slack_link_state"("stateHash");

-- CreateIndex
CREATE INDEX "slack_link_state_organizationId_installationId_idx" ON "slack_link_state"("organizationId", "installationId");

-- CreateIndex
CREATE INDEX "slack_link_state_expiresAt_idx" ON "slack_link_state"("expiresAt");

-- CreateIndex
CREATE INDEX "slack_project_channel_organizationId_projectId_idx" ON "slack_project_channel"("organizationId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_project_channel_installationId_slackChannelId_key" ON "slack_project_channel"("installationId", "slackChannelId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_task_thread_taskId_key" ON "slack_task_thread"("taskId");

-- CreateIndex
CREATE INDEX "slack_task_thread_organizationId_installationId_idx" ON "slack_task_thread"("organizationId", "installationId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_task_thread_id_projectId_key" ON "slack_task_thread"("id", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_task_thread_taskId_projectId_key" ON "slack_task_thread"("taskId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_task_thread_installationId_slackChannelId_threadTs_key" ON "slack_task_thread"("installationId", "slackChannelId", "threadTs");

-- CreateIndex
CREATE INDEX "slack_thread_card_organizationId_needsYouItemId_idx" ON "slack_thread_card"("organizationId", "needsYouItemId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_thread_card_taskThreadId_needsYouItemId_key" ON "slack_thread_card"("taskThreadId", "needsYouItemId");

-- CreateIndex
CREATE INDEX "slack_inbound_event_organizationId_receivedAt_idx" ON "slack_inbound_event"("organizationId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "slack_inbound_event_installationId_deliveryKey_key" ON "slack_inbound_event"("installationId", "deliveryKey");

-- AddForeignKey
ALTER TABLE "slack_identity" ADD CONSTRAINT "slack_identity_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link" ADD CONSTRAINT "slack_link_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link" ADD CONSTRAINT "slack_link_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link" ADD CONSTRAINT "slack_link_memberId_organizationId_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link_state" ADD CONSTRAINT "slack_link_state_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link_state" ADD CONSTRAINT "slack_link_state_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_link_state" ADD CONSTRAINT "slack_link_state_memberId_organizationId_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_project_channel" ADD CONSTRAINT "slack_project_channel_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_project_channel" ADD CONSTRAINT "slack_project_channel_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_project_channel" ADD CONSTRAINT "slack_project_channel_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_task_thread" ADD CONSTRAINT "slack_task_thread_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_task_thread" ADD CONSTRAINT "slack_task_thread_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_task_thread" ADD CONSTRAINT "slack_task_thread_taskId_projectId_fkey" FOREIGN KEY ("taskId", "projectId") REFERENCES "task"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_task_thread" ADD CONSTRAINT "slack_task_thread_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_thread_card" ADD CONSTRAINT "slack_thread_card_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_thread_card" ADD CONSTRAINT "slack_thread_card_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_thread_card" ADD CONSTRAINT "slack_thread_card_taskThreadId_projectId_fkey" FOREIGN KEY ("taskThreadId", "projectId") REFERENCES "slack_task_thread"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_thread_card" ADD CONSTRAINT "slack_thread_card_needsYouItemId_projectId_fkey" FOREIGN KEY ("needsYouItemId", "projectId") REFERENCES "needs_you_item"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_inbound_event" ADD CONSTRAINT "slack_inbound_event_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slack_inbound_event" ADD CONSTRAINT "slack_inbound_event_installationId_organizationId_fkey" FOREIGN KEY ("installationId", "organizationId") REFERENCES "slack_installation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
