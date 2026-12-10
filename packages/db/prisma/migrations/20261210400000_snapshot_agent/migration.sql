-- 2026-12-10 (F-018, ADR 0062; milestone 12's ticket 10, the lead's word on adapter parity): a
-- project's snapshot is also built on the image of an agent the base image doesn't bundle (Claude
-- Code) when the project's profiles use it, so its boxes start from a snapshot as OpenCode's do. A
-- snapshot names the agent it's built on and that agent's version, and a box starts only from one of
-- its task's agent, at the version its runner has ready.
--
-- Additive: two nullable columns and an index. Every existing snapshot reads as the base image's
-- (`agent` null), as it was built; an older release never reads them.

-- AlterTable
ALTER TABLE "snapshot" ADD COLUMN     "agent" TEXT,
ADD COLUMN     "agentVersion" TEXT;

-- CreateIndex
CREATE INDEX "snapshot_projectId_agent_state_idx" ON "snapshot"("projectId", "agent", "state");
