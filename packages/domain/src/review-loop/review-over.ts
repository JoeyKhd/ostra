import type { Logger } from "@ostra/adapter-sdk";
import { mapTask } from "@ostra/db";
import type { DbEnum, Tx } from "@ostra/db";
import { leaseEpochSchema, organizationIdSchema, projectIdSchema, runnerIdSchema, runnerLimits, sessionIdSchema, taskIdSchema } from "@ostra/protocol";
import type { TaskId } from "@ostra/protocol";

import type { TaskInput } from "../lifecycles/task.ts";
import type { ChangeNotices, CommandOutbox, JobQueue } from "../ports.ts";
import { postgresCommandOutbox } from "../postgres-outbox.ts";
import { moveSessionInTx, moveTaskInTx } from "../use-cases/moves.ts";

// The end of an AI review round (the review loop's 2026-12-09 bugs 4 and 5, suspicions S2 and S3;
// ADR 0058 amended). Nothing ended a review when its code task left "AI review": a member's message,
// a stop, a merge, a close, a "changes requested" or a head that moved left the review task
// reviewing, spending tokens, its run `running`, a queued one dispatched later onto a PR that may
// have merged, and the next review counted as a rerun. A review task that rested kept its box and
// lease warm for its runner's idle minutes, and a new round left the old box running until its
// lease's fence caught it.
//
// Now, whenever a code task leaves `in_review/ai_review` (`moveTaskInTx`, and a stop's own write):
// - its `running` runs are void (`failed`), with why: a moved head, or the task left its review;
// - its review task rests (`round_over`, done), its open items dismissed with it;
// - its review task's live session is stopped: a `stop` to the runner holding its lease, or the
//   session stopped in Postgres when no runner has it; a held dispatch is let go.
// A `submitted` run may still post: it reviewed a real head, and its post finishes the review task.

/** What ends a round: a moved head (its review of the new head is a rerun) or anything else. */
export type RoundEnd = Extract<DbEnum.ReviewRunEndReason, "head_moved" | "left_review">;

export type ReviewOverDeps = {
  readonly tx: Tx;
  readonly notices: ChangeNotices;
  readonly jobs: JobQueue;
  readonly logger?: Logger | undefined;
  /** The outbox a runner's `stop` goes through; Postgres's own when the caller has none. */
  readonly outbox?: CommandOutbox;
};

const GOING_SESSION_STATES = ["starting", "running", "waiting", "idle"] as const;

/** Whether a move takes a code task out of its AI review (including a parallel review running during `ci_running`). */
export const leavesAiReview = (
  from: { readonly kind: DbEnum.TaskKind; readonly state: DbEnum.TaskState; readonly subState: DbEnum.TaskSubState | null },
  to: { readonly state: DbEnum.TaskState; readonly subState: DbEnum.TaskSubState | null },
): boolean => {
  if (from.kind !== "code" || from.state !== "in_review") {
    return false;
  }
  if (from.subState === "ai_review") {
    return !(to.state === "in_review" && to.subState === "ai_review");
  }
  if (from.subState === "ci_running") {
    return !(to.state === "in_review" && (to.subState === "ci_running" || to.subState === "ai_review"));
  }
  return false;
};

/** The round's end a code task's move is: a moved head, or anything else. */
export const roundEndOf = (input: TaskInput): RoundEnd => (input.type === "head_moved" ? "head_moved" : "left_review");

/** Whether a `stop` for the session went out already: a second would only be refused. */
const stopSentInTx = async (tx: Tx, taskId: string, sessionId: string): Promise<boolean> => {
  const where = { taskId, kind: "stop" as const, body: { path: ["sessionId"], equals: sessionId } };
  const [runner, sidecar] = await Promise.all([tx.command.count({ where }), tx.sidecarCommand.count({ where })]);
  return runner + sidecar > 0;
};

/**
 * Stops a review task's live session, in the caller's transaction: a `stop` for the runner holding
 * its lease, which ends the agent and its box; with no runner holding one (never dispatched), the
 * session stopped here, unless `leasedOnly` (a caller that stops them itself). Its held dispatches
 * are let go. Returns how many sessions it stopped.
 */
export const stopReviewSessionsInTx = async (
  deps: Pick<ReviewOverDeps, "notices" | "logger" | "outbox">,
  tx: Tx,
  reviewTaskId: string,
  now: number,
  options: { readonly leasedOnly?: boolean } = {},
): Promise<number> => {
  const task = await tx.task.findUniqueOrThrow({ where: { id: reviewTaskId }, select: { id: true, organizationId: true, projectId: true } });
  const organizationId = organizationIdSchema.parse(task.organizationId);
  const taskId = taskIdSchema.parse(task.id);
  const [lease, sessions] = await Promise.all([
    tx.lease.findFirst({ where: { taskId, state: "active" }, select: { runnerId: true, epoch: true, boxId: true } }),
    tx.session.findMany({ where: { taskId, state: { in: [...GOING_SESSION_STATES] } }, orderBy: { startedAt: "desc" } }),
  ]);
  await tx.heldTurn.updateMany({ where: { taskId, releasedAt: null }, data: { releasedAt: new Date(now) } });
  let stopped = 0;
  for (const session of sessions) {
    if (await stopSentInTx(tx, taskId, session.id)) {
      continue;
    }
    if (lease !== null && (session.boxId === null || session.boxId === lease.boxId)) {
      // The runner ends the agent; its `session.ended` releases the lease and the box.
      await (deps.outbox ?? postgresCommandOutbox).enqueueInTx(tx, organizationId, runnerIdSchema.parse(lease.runnerId), {
        kind: "stop",
        body: { taskId, sessionId: sessionIdSchema.parse(session.id), leaseEpoch: leaseEpochSchema.parse(lease.epoch), reason: "requested" },
        notAfter: now + runnerLimits.graceMs,
        task: { taskId, projectId: projectIdSchema.parse(task.projectId) },
      });
    } else if (options.leasedOnly === true) {
      continue;
    } else {
      // No runner has it: nothing ends it but this.
      await moveSessionInTx({ tx, notices: deps.notices, ...(deps.logger === undefined ? {} : { logger: deps.logger }) }, session, { type: "stop" });
    }
    stopped += 1;
  }
  return stopped;
};

/**
 * The code task left its AI review, in the caller's transaction and the code task's lock: its
 * running runs are void, and its review task rests with its session stopped, unless a run of it
 * was handed in and waits for its post.
 */
export const endReviewRoundInTx = async (deps: ReviewOverDeps, codeTaskId: TaskId, end: RoundEnd, now: number): Promise<void> => {
  const { tx } = deps;
  const voided = await tx.reviewRun.updateMany({ where: { codeTaskId, state: "running" }, data: { state: "failed", endReason: end } });
  if (voided.count > 0) {
    const codeRow = await tx.task.findUnique({ where: { id: codeTaskId }, select: { reviewPipelineState: true } });
    if (codeRow?.reviewPipelineState === "ai_reviewing") {
      const hasPriorReady = (await tx.reviewRun.count({ where: { codeTaskId, state: { in: ["ready", "posted"] } } })) > 0;
      await tx.task.update({ where: { id: codeTaskId }, data: { reviewPipelineState: hasPriorReady ? "awaiting_human" : "none" } });
    }
  }
  const review = await tx.task.findFirst({ where: { reviewOfTaskId: codeTaskId, kind: "review" }, orderBy: { createdAt: "asc" } });
  if (review === null) {
    return;
  }
  const latest = await tx.reviewRun.findFirst({ where: { reviewTaskId: review.id }, orderBy: { round: "desc" }, select: { state: true } });
  if (latest?.state === "submitted" && review.state !== "done" && review.state !== "stopped") {
    // Handed in: its post finishes it, and the review task rests then.
    deps.logger?.info("review.over", { codeTaskId, reviewTaskId: review.id, end, voided: voided.count, rested: false });
    return;
  }
  const { rested, stopped } = await restReviewTaskInTx(deps, review.id, now);
  deps.logger?.info("review.over", { codeTaskId, reviewTaskId: review.id, end, voided: voided.count, rested, stopped });
};

/**
 * A review task whose round is over rests, in the caller's transaction (its code task's lock taken
 * first): queued, preparing, running or waiting for a person, it's done with its items closed and
 * its session stopped; already done, its box goes once no turn of it runs.
 */
export const restReviewTaskInTx = async (deps: ReviewOverDeps, reviewTaskId: string, now: number): Promise<{ readonly rested: boolean; readonly stopped: number }> => {
  const { tx } = deps;
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${reviewTaskId} FOR UPDATE`;
  const review = await tx.task.findUniqueOrThrow({ where: { id: reviewTaskId } });
  if (review.state === "done" || review.state === "stopped") {
    return { rested: false, stopped: await releaseRestedReviewInTx(deps, tx, review.id, now) };
  }
  const rested = await moveTaskInTx(
    { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) },
    mapTask(review),
    { type: "round_over" },
  );
  return { rested, stopped: await stopReviewSessionsInTx(deps, tx, review.id, now) };
};

/**
 * A review task that rested as done with its session still going (its round posted, or nothing
 * left to hand in) lets its box go at once (S2): its session is stopped unless a turn of it still
 * runs, whose end comes back here. A member's message after it reopens it on a fresh box.
 */
export const releaseRestedReviewInTx = async (deps: Pick<ReviewOverDeps, "notices" | "logger" | "outbox">, tx: Tx, reviewTaskId: string, now: number): Promise<number> => {
  const task = await tx.task.findUnique({ where: { id: reviewTaskId }, select: { kind: true, state: true } });
  if (task?.kind !== "review" || task.state !== "done") {
    return 0;
  }
  const turning = await tx.session.count({ where: { taskId: reviewTaskId, state: { in: ["running", "waiting"] } } });
  if (turning > 0) {
    return 0;
  }
  return stopReviewSessionsInTx(deps, tx, reviewTaskId, now);
};
