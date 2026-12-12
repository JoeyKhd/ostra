import type { CodeHostCapabilities } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import { gitShaSchema, taskIdSchema, taskRepoIdSchema } from "@ostra/protocol";
import type { OrganizationId, TaskId } from "@ostra/protocol";
import { z } from "zod";

import { ciEvaluateSingletonSeconds } from "../jobs.ts";
import type { ReviewRounds } from "../lifecycles/task.ts";
import type { JobQueue } from "../ports.ts";

// Where a code task's review loop starts (F-035, F-100, F-184, ADR 0041, ADR 0058): CI runs when
// the code host reads it (`ciResults`) and the task has an open PR; the AI review runs whenever
// the project has it on (`aiReview`), even when the host lacks `reviewComments` or no PR is open yet.

export type ReviewLoopCapabilities = Pick<CodeHostCapabilities, "ciResults"> & { readonly reviewComments?: boolean };

/** The rounds a project's code tasks run, from the project's switch and the code host's CI capability. */
export const reviewRoundsInTx = async (tx: Pick<Tx, "project">, projectId: string, capabilities: ReviewLoopCapabilities): Promise<ReviewRounds> => {
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { aiReview: true } });
  return { ci: capabilities.ciResults, aiReview: project?.aiReview ?? false };
};

/** The rounds off: milestone 5's path, for a caller with no code host to ask. */
export const NO_REVIEW_ROUNDS: ReviewRounds = { ci: false, aiReview: false };

/** A task repo with a PR open, at its current head: what the loop reads. */
export type OpenTaskPr = { readonly taskRepoId: string; readonly repoId: string; readonly prNumber: number; readonly headSha: string; readonly connectionId: string };

/** A task repo eligible for AI review: either an open PR, or a pushed/ahead branch with a recorded head SHA. */
export type ReviewableTaskRepo = {
  readonly taskRepoId: string;
  readonly repoId: string;
  readonly prNumber: number | null;
  readonly headSha: string;
  readonly connectionId: string;
  readonly baseBranch: string;
  readonly branch: string;
};

/** The task's repos eligible for AI review (`pr_open` or pushed/ahead branch with `headSha`). */
export const reviewableTaskReposInTx = async (tx: Pick<Tx, "taskRepo">, taskId: string): Promise<readonly ReviewableTaskRepo[]> => {
  const rows = await tx.taskRepo.findMany({
    where: {
      taskId,
      headSha: { not: null },
      OR: [{ state: "pr_open", prNumber: { not: null } }, { state: "branch_pushed" }, { ahead: true }],
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      repoId: true,
      state: true,
      prNumber: true,
      headSha: true,
      baseBranch: true,
      branchName: true,
      repo: { select: { connectionId: true } },
    },
  });
  return rows.flatMap((row) =>
    row.headSha === null
      ? []
      : [
          {
            taskRepoId: row.id,
            repoId: row.repoId,
            prNumber: row.state === "pr_open" ? row.prNumber : null,
            headSha: row.headSha,
            connectionId: row.repo.connectionId,
            baseBranch: row.baseBranch,
            branch: row.branchName,
          },
        ],
  );
};

/** The task's repos with a PR open and a head. */
export const openTaskPrsInTx = async (tx: Pick<Tx, "taskRepo">, taskId: string): Promise<readonly OpenTaskPr[]> => {
  const rows = await tx.taskRepo.findMany({
    where: { taskId, state: "pr_open", prNumber: { not: null }, headSha: { not: null } },
    orderBy: { createdAt: "asc" },
    select: { id: true, repoId: true, prNumber: true, headSha: true, repo: { select: { connectionId: true } } },
  });
  return rows.flatMap((row) =>
    row.prNumber === null || row.headSha === null ? [] : [{ taskRepoId: row.id, repoId: row.repoId, prNumber: row.prNumber, headSha: row.headSha, connectionId: row.repo.connectionId }],
  );
};

/** One `ci.evaluate` for a task PR's head, after the window that lets check events a moment apart evaluate once. */
export const enqueueCiEvaluationInTx = async (
  jobs: JobQueue,
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly taskRepoId: string; readonly headSha: string; readonly connectionId: string },
): Promise<boolean> => {
  const headSha = gitShaSchema.safeParse(input.headSha);
  if (!headSha.success) {
    return false;
  }
  await jobs.enqueueInTx(
    tx,
    "ci.evaluate",
    { organizationId: input.organizationId, taskRepoId: taskRepoIdSchema.parse(input.taskRepoId), headSha: headSha.data },
    { startAfterMs: ciEvaluateSingletonSeconds * 1000, group: { id: input.connectionId } },
  );
  return true;
};

/** The next review round's number for a code task: one more than its review runs so far. */
export const nextReviewRoundInTx = async (tx: Pick<Tx, "reviewRun">, codeTaskId: string): Promise<number> => (await tx.reviewRun.count({ where: { codeTaskId } })) + 1;

/** Stored heads of a `ReviewRun`, parsed without importing `review.ts` (avoiding circular deps). */
const storedReviewHeadsSchema = z.array(
  z.looseObject({
    repoId: z.string(),
    prNumber: z.number().int().positive().nullable().optional(),
    headSha: z.string(),
  }),
);

/** Whether a review run's recorded heads exactly match the code task's current reviewable repos. */
export const reviewRunCoversRepos = (heads: unknown, reviewables: readonly ReviewableTaskRepo[]): boolean => {
  const parsed = storedReviewHeadsSchema.safeParse(heads);
  if (!parsed.success || parsed.data.length !== reviewables.length) {
    return false;
  }
  return reviewables.every((repo) =>
    parsed.data.some((head) => head.repoId === repo.repoId && head.headSha === repo.headSha && (head.prNumber ?? null) === repo.prNumber),
  );
};

/**
 * What a task that just moved in review owes its loop, in the same transaction: CI read on each
 * open PR's head when it's in "CI running" (and parallel AI review started immediately when the
 * project has `aiReview` enabled), or the AI review started when it's in "AI review".
 * Anything else (waiting for a reviewer, a fixing round) needs nothing here.
 */
export const enterReviewLoopInTx = async (deps: { readonly jobs: JobQueue }, tx: Tx, organizationId: OrganizationId, taskId: TaskId | string): Promise<"ci" | "review" | "none"> => {
  const task = await tx.task.findUnique({
    where: { id: taskId },
    select: { id: true, kind: true, state: true, subState: true, reviewPipelineState: true, project: { select: { aiReview: true } } },
  });
  if (task?.kind !== "code" || task.state !== "in_review") {
    return "none";
  }
  if (task.subState === "ci_running") {
    for (const pr of await openTaskPrsInTx(tx, task.id)) {
      await enqueueCiEvaluationInTx(deps.jobs, tx, { organizationId, taskRepoId: pr.taskRepoId, headSha: pr.headSha, connectionId: pr.connectionId });
    }
    if (task.project.aiReview) {
      const reviewables = await reviewableTaskReposInTx(tx, task.id);
      const latestRun =
        reviewables.length === 0
          ? null
          : await tx.reviewRun.findFirst({
              where: { codeTaskId: task.id, state: { in: ["running", "ready", "submitted", "posted"] } },
              orderBy: { round: "desc" },
              select: { state: true, heads: true },
            });
      const alreadyCovered = latestRun !== null && reviewRunCoversRepos(latestRun.heads, reviewables);
      if (reviewables.length > 0 && !alreadyCovered) {
        await tx.task.update({ where: { id: task.id }, data: { reviewPipelineState: "ai_reviewing" } });
        await deps.jobs.enqueueInTx(tx, "review.start", {
          organizationId,
          codeTaskId: taskIdSchema.parse(task.id),
          round: await nextReviewRoundInTx(tx, task.id),
          parallelWithCi: true,
          expectedHeadShas: reviewables.map((repo) => gitShaSchema.parse(repo.headSha)),
        });
      } else if (task.reviewPipelineState === "fixing") {
        await tx.task.update({ where: { id: task.id }, data: { reviewPipelineState: "awaiting_human" } });
      }
    } else if (task.reviewPipelineState === "fixing") {
      await tx.task.update({ where: { id: task.id }, data: { reviewPipelineState: "awaiting_human" } });
    }
    return "ci";
  }
  if (task.subState === "ai_review") {
    const reviewables = await reviewableTaskReposInTx(tx, task.id);
    const runningRun =
      reviewables.length === 0
        ? null
        : await tx.reviewRun.findFirst({
            where: { codeTaskId: task.id, state: "running" },
            orderBy: { round: "desc" },
            select: { heads: true },
          });
    if (task.reviewPipelineState !== "ai_reviewing") {
      await tx.task.update({ where: { id: task.id }, data: { reviewPipelineState: "ai_reviewing" } });
    }
    if (runningRun !== null && reviewRunCoversRepos(runningRun.heads, reviewables)) {
      return "review";
    }
    await deps.jobs.enqueueInTx(tx, "review.start", { organizationId, codeTaskId: taskIdSchema.parse(task.id), round: await nextReviewRoundInTx(tx, task.id) });
    return "review";
  }
  if (task.subState === "awaiting_human" && task.reviewPipelineState !== "awaiting_human" && task.reviewPipelineState !== "completed") {
    await tx.task.update({ where: { id: task.id }, data: { reviewPipelineState: "awaiting_human" } });
  }
  return "none";
};
