-- Milestone 12 (F-018, ADR 0062, spec section 5.1, ticket 01): Claude Code, and members' own Claude
-- subscriptions. Additive (AGENTS.md: add first): seven enums, three enum values (a needs-you
-- reason and protocol minor 11's two commands), nullable columns or
-- columns with a default, and five tables. Nothing is copied, rewritten or dropped: every profile
-- starts `key` with no options, every organization's switch reads on, every session's, turn's
-- and task's subscription is null (Automatic), and every runner reports no agents. An older release
-- reads every existing row as it was. A subscription's token is only ever a `SecretRef`.
--
-- The turns held at a usage limit get a table of their own, `usage_limit_held_turn`, in
-- `held_turn`'s shape without a budget: the budget gate's code reads `held_turn.budgetId` as
-- always set (ticket 01's comments).

-- CreateEnum
CREATE TYPE "ClaudeConnectMethod" AS ENUM ('sign_in', 'pasted');

-- CreateEnum
CREATE TYPE "ClaudeSubscriptionScope" AS ENUM ('all_projects', 'chosen_projects');

-- CreateEnum
CREATE TYPE "ClaudeTokenEnd" AS ENUM ('expired', 'refused');

-- CreateEnum
CREATE TYPE "ClaudeUsageStatus" AS ENUM ('allowed', 'allowed_warning', 'rejected');

-- CreateEnum
CREATE TYPE "ClaudeLimitWindow" AS ENUM ('five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'other');

-- CreateEnum
CREATE TYPE "AgentPaidBy" AS ENUM ('key', 'member_subscription');

-- CreateEnum
CREATE TYPE "AgentImageState" AS ENUM ('building', 'ready', 'failed');

-- AlterEnum
ALTER TYPE "NeedsYouReason" ADD VALUE 'subscription_unavailable';

-- AlterEnum
ALTER TYPE "CommandKind" ADD VALUE 'agent_prepare';
ALTER TYPE "CommandKind" ADD VALUE 'credentials_changed';

-- AlterTable
ALTER TABLE "agent_profile" ADD COLUMN     "agentOptions" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "paidBy" "AgentPaidBy" NOT NULL DEFAULT 'key';

-- AlterTable
ALTER TABLE "organization_setting" ADD COLUMN     "memberClaudeSubscriptions" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "runner" ADD COLUMN     "agents" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "session" ADD COLUMN     "claudeSubscriptionId" TEXT,
ADD COLUMN     "paidByMemberId" TEXT,
ADD COLUMN     "subscriptionModel" TEXT;

-- AlterTable
ALTER TABLE "task" ADD COLUMN     "claudeSubscriptionPinId" TEXT,
ADD COLUMN     "limitResetAt" TIMESTAMP(3),
ADD COLUMN     "limitWindow" "ClaudeLimitWindow";

-- AlterTable
ALTER TABLE "turn" ADD COLUMN     "claudeSubscriptionId" TEXT,
ADD COLUMN     "claudeSubscriptionName" TEXT;

-- CreateTable
CREATE TABLE "claude_subscription" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "useFor" "ClaudeSubscriptionScope" NOT NULL DEFAULT 'all_projects',
    "tokenSecretRef" TEXT NOT NULL,
    "method" "ClaudeConnectMethod" NOT NULL,
    "accountId" TEXT,
    "accountEmail" TEXT,
    "plan" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endedReason" "ClaudeTokenEnd",
    "expiryNoticeAt" TIMESTAMP(3),
    "fiveHourUsed" DOUBLE PRECISION,
    "sevenDayUsed" DOUBLE PRECISION,
    "fiveHourResetAt" TIMESTAMP(3),
    "sevenDayResetAt" TIMESTAMP(3),
    "usageStatus" "ClaudeUsageStatus",
    "overageInUse" BOOLEAN,
    "usageAt" TIMESTAMP(3),
    "limitedUntil" TIMESTAMP(3),
    "limitWindow" "ClaudeLimitWindow",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claude_subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claude_subscription_project" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claude_subscription_project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claude_sign_in" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "authSessionId" TEXT NOT NULL,
    "renewsSubscriptionId" TEXT,
    "stateHash" TEXT NOT NULL,
    "codeVerifierSecretRef" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claude_sign_in_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_image" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "runnerId" TEXT,
    "poolId" TEXT,
    "registryId" TEXT,
    "agent" TEXT NOT NULL,
    "agentVersion" TEXT NOT NULL,
    "baseDigest" TEXT NOT NULL,
    "imageRef" TEXT,
    "digest" TEXT,
    "state" "AgentImageState" NOT NULL DEFAULT 'building',
    "failure" TEXT,
    "builtAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_image_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_limit_held_turn" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "origin" "HeldTurnOrigin" NOT NULL,
    "pendingMessageSeq" INTEGER,
    "heldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "usage_limit_held_turn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "claude_subscription_organizationId_memberId_position_idx" ON "claude_subscription"("organizationId", "memberId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "claude_subscription_organizationId_memberId_accountId_key" ON "claude_subscription"("organizationId", "memberId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "claude_subscription_id_organizationId_key" ON "claude_subscription"("id", "organizationId");

-- CreateIndex
CREATE INDEX "claude_subscription_project_projectId_idx" ON "claude_subscription_project"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "claude_subscription_project_subscriptionId_projectId_key" ON "claude_subscription_project"("subscriptionId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "claude_sign_in_stateHash_key" ON "claude_sign_in"("stateHash");

-- CreateIndex
CREATE INDEX "claude_sign_in_organizationId_memberId_idx" ON "claude_sign_in"("organizationId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_image_organizationId_agent_agentVersion_baseDigest_ru_key" ON "agent_image"("organizationId", "agent", "agentVersion", "baseDigest", "runnerId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_image_organizationId_agent_agentVersion_baseDigest_re_key" ON "agent_image"("organizationId", "agent", "agentVersion", "baseDigest", "registryId");

-- CreateIndex
CREATE INDEX "usage_limit_held_turn_taskId_releasedAt_heldAt_idx" ON "usage_limit_held_turn"("taskId", "releasedAt", "heldAt");

-- AddForeignKey
ALTER TABLE "task" ADD CONSTRAINT "task_claudeSubscriptionPinId_fkey" FOREIGN KEY ("claudeSubscriptionPinId") REFERENCES "claude_subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_paidByMemberId_fkey" FOREIGN KEY ("paidByMemberId") REFERENCES "member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_claudeSubscriptionId_fkey" FOREIGN KEY ("claudeSubscriptionId") REFERENCES "claude_subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "turn" ADD CONSTRAINT "turn_claudeSubscriptionId_fkey" FOREIGN KEY ("claudeSubscriptionId") REFERENCES "claude_subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_subscription" ADD CONSTRAINT "claude_subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_subscription" ADD CONSTRAINT "claude_subscription_memberId_organizationId_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_subscription_project" ADD CONSTRAINT "claude_subscription_project_subscriptionId_organizationId_fkey" FOREIGN KEY ("subscriptionId", "organizationId") REFERENCES "claude_subscription"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_subscription_project" ADD CONSTRAINT "claude_subscription_project_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_sign_in" ADD CONSTRAINT "claude_sign_in_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_sign_in" ADD CONSTRAINT "claude_sign_in_memberId_organizationId_fkey" FOREIGN KEY ("memberId", "organizationId") REFERENCES "member"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claude_sign_in" ADD CONSTRAINT "claude_sign_in_renewsSubscriptionId_organizationId_fkey" FOREIGN KEY ("renewsSubscriptionId", "organizationId") REFERENCES "claude_subscription"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_image" ADD CONSTRAINT "agent_image_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_image" ADD CONSTRAINT "agent_image_runnerId_organizationId_fkey" FOREIGN KEY ("runnerId", "organizationId") REFERENCES "runner"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_image" ADD CONSTRAINT "agent_image_poolId_organizationId_fkey" FOREIGN KEY ("poolId", "organizationId") REFERENCES "runner_pool"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_image" ADD CONSTRAINT "agent_image_registryId_organizationId_fkey" FOREIGN KEY ("registryId", "organizationId") REFERENCES "registry"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_limit_held_turn" ADD CONSTRAINT "usage_limit_held_turn_projectId_organizationId_fkey" FOREIGN KEY ("projectId", "organizationId") REFERENCES "project"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_limit_held_turn" ADD CONSTRAINT "usage_limit_held_turn_taskId_projectId_fkey" FOREIGN KEY ("taskId", "projectId") REFERENCES "task"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ostra: a subscription's end is its time and its reason together.
ALTER TABLE "claude_subscription" ADD CONSTRAINT "claude_subscription_ended_together" CHECK (("endedAt" IS NULL) = ("endedReason" IS NULL));

-- ostra: a member's order starts at 0.
ALTER TABLE "claude_subscription" ADD CONSTRAINT "claude_subscription_position_not_negative" CHECK ("position" >= 0);
