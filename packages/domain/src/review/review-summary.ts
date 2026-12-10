import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { projectIdSchema, repoIdSchema, taskIdSchema } from "@ostra/protocol";
import type { OrganizationId } from "@ostra/protocol";

import type { ChangeNotices, Clock, ServerAdapters } from "../ports.ts";
import { repoAccessFor } from "../use-cases/repo-access.ts";

// F-155 (2026-12-10): a task PR's review summary, as the pull request bar reads it: the code host's
// review decision, whether it can merge the PR and why not, the approvals the base branch's rules
// require, and the unresolved review threads. Read through the optional `reviewSummary` capability
// on the webhooks ostra already takes (`review.evaluate` after a `pull_request_review`, and
// `reviewers.refresh` after a `pull_request`), and kept on the PR's row. A failed read changes
// nothing: the bar shows what it knew, and the next webhook reads it again. Logs carry IDs and codes.

export type ReviewSummaryDeps = {
  readonly db: Db;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly adapters: Pick<ServerAdapters, "codeHost" | "secretStore">;
  readonly logger?: Logger | undefined;
};

export type RefreshReviewSummaryOutcome = "refreshed" | "unchanged" | "unsupported" | "not-found" | "failed";

export const refreshReviewSummary = async (
  deps: ReviewSummaryDeps,
  input: { readonly organizationId: OrganizationId; readonly taskRepoId: string; readonly prNumber: number },
): Promise<RefreshReviewSummaryOutcome> => {
  const { db } = deps;
  const { codeHost } = deps.adapters;
  if (!codeHost.capabilities.reviewSummary) {
    return "unsupported";
  }
  const pull = await db.taskPullRequest.findFirst({
    where: { taskRepoId: input.taskRepoId, number: input.prNumber, organizationId: input.organizationId },
    select: { id: true, projectId: true, reviewDecision: true, mergeState: true, requiredApprovals: true, unresolvedThreads: true, taskRepo: { select: { taskId: true, repoId: true } } },
  });
  if (pull === null) {
    return "not-found";
  }
  const access = await repoAccessFor(db, deps.adapters.secretStore, input.organizationId, repoIdSchema.parse(pull.taskRepo.repoId));
  if (!access.ok) {
    deps.logger?.warn("review.summary-unread", { taskRepoId: input.taskRepoId, prNumber: input.prNumber, reason: "no-access" });
    return "failed";
  }
  const read = await codeHost.readReviewSummary(access.access, input.prNumber);
  if (!read.ok) {
    deps.logger?.warn("review.summary-unread", { taskRepoId: input.taskRepoId, prNumber: input.prNumber, code: read.error.code });
    return "failed";
  }
  const summary = read.value;
  const same =
    pull.reviewDecision === summary.decision &&
    pull.mergeState === summary.merge &&
    pull.requiredApprovals === summary.requiredApprovals &&
    pull.unresolvedThreads === summary.unresolvedThreads;
  const projectId = projectIdSchema.parse(pull.projectId);
  const taskId = taskIdSchema.parse(pull.taskRepo.taskId);
  await db.$transaction(async (tx) => {
    await tx.taskPullRequest.update({
      where: { id: pull.id },
      data: {
        reviewDecision: summary.decision,
        mergeState: summary.merge,
        requiredApprovals: summary.requiredApprovals,
        unresolvedThreads: summary.unresolvedThreads,
        summaryReadAt: new Date(deps.clock.now()),
      },
    });
    if (!same) {
      await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId, entity: "task", entityId: taskId });
    }
  });
  deps.logger?.info("review.summary-read", { taskId, taskRepoId: input.taskRepoId, prNumber: input.prNumber, decision: summary.decision, merge: summary.merge, changed: !same });
  return same ? "unchanged" : "refreshed";
};
