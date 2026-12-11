import type { Tx } from "@ostra/db";
import { organizationIdSchema, projectIdSchema, taskEventSchema, taskIdSchema } from "@ostra/protocol";

import { handInMoveDeps, stallWithoutHandInInTx } from "../use-cases/hand-in-rests.ts";
import type { HandInEnd, HandInSettled, HandInTaskRow, SettleHandInDeps } from "../use-cases/hand-in-rests.ts";
import { moveTaskInTx } from "../use-cases/moves.ts";

// The stuck AI review & conversational review turns (F-100, F-184):
// - A run `submitted` (posting): runs on; post makes it done.
// - A conversational turn on an active `ready` or `posted` run (`replyToReview`): if the agent
//   replied without calling `submit_review`, its final agent message is captured idempotently into
//   `ReviewMessage` (`authorKind: "review_ai"`), and the review task rests as `done` so its box and
//   runner slot are freed immediately (`releaseRestedReviewInTx` stops the idle session).
// - A `running` round whose code task left `ai_review`: rests as `done`.
// - A `running` round still waiting for its review: waits across a warm turn, or raises `stalled`
//   on session end (which recovers `codeTask.reviewPipelineState` in `moves.ts`).

/** The words of the item a round's review that never came raises. Never the agent's own words. */
export const REVIEW_NOT_HANDED_IN = "The review's session ended before it handed in its review. Carry on to finish it.";

/** Latest top-level agent message (with its event seq for idempotent ReviewMessage capture). */
const latestReplyMessageInTx = async (
  tx: Tx,
  taskId: string,
): Promise<{ readonly sessionId: string; readonly seq: number; readonly text: string } | null> => {
  const session = await tx.session.findFirst({
    where: { taskId },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (session === null) {
    return null;
  }
  const rows = await tx.event.findMany({
    where: { taskId, sessionId: session.id, kind: "agent.message" },
    orderBy: { seq: "desc" },
    take: 50,
    select: { seq: true, payload: true },
  });
  for (const row of rows) {
    const parsed = taskEventSchema.safeParse(row.payload);
    if (parsed.success && parsed.data.kind === "agent.message" && parsed.data.subagentId === undefined && parsed.data.text.trim() !== "") {
      return { sessionId: session.id, seq: row.seq, text: parsed.data.text };
    }
  }
  return null;
};

/**
 * Settles a running review task after its turn's save or its session's end, in the caller's
 * transaction and the task's lock. `null` for any other task, or one not running.
 */
export const settleReviewTaskInTx = async (deps: SettleHandInDeps, tx: Tx, task: HandInTaskRow, ended: HandInEnd): Promise<HandInSettled | null> => {
  if (task.kind !== "review" || task.state !== "running") {
    return null;
  }
  const run = await tx.reviewRun.findFirst({
    where: { reviewTaskId: task.id },
    orderBy: { round: "desc" },
    select: { id: true, state: true, codeTaskId: true, organizationId: true, projectId: true },
  });
  if (run?.state === "submitted") {
    return "running";
  }
  if (run !== null && (run.state === "ready" || run.state === "posted")) {
    const reply = await latestReplyMessageInTx(tx, task.id);
    if (reply !== null) {
      const clientMessageId = `turn:${reply.sessionId}:${String(reply.seq)}`;
      const existing = await tx.reviewMessage.findFirst({
        where: { codeTaskId: run.codeTaskId, clientMessageId },
        select: { id: true },
      });
      if (existing === null) {
        await tx.reviewMessage.create({
          data: {
            organizationId: run.organizationId,
            projectId: run.projectId,
            codeTaskId: run.codeTaskId,
            reviewRunId: run.id,
            authorKind: "review_ai",
            memberId: null,
            body: reply.text,
            clientMessageId,
          },
        });
        await deps.notices.emitInTx(tx, {
          organizationId: organizationIdSchema.parse(run.organizationId),
          projectId: projectIdSchema.parse(run.projectId),
          entity: "task",
          entityId: taskIdSchema.parse(run.codeTaskId),
        });
      }
    }
    const moved = await moveTaskInTx(handInMoveDeps(deps, tx), task, { type: "nothing_to_hand_in" });
    deps.logger?.info("review.reply-settled", { reviewTaskId: task.id, reviewRunId: run.id, ended, moved, capturedReply: reply !== null });
    return "done";
  }
  const code = run === null ? null : await tx.task.findUnique({ where: { id: run.codeTaskId }, select: { state: true, subState: true } });
  const roundWaits = run?.state === "running" && code?.state === "in_review" && code.subState === "ai_review";
  if (!roundWaits) {
    const moved = await moveTaskInTx(handInMoveDeps(deps, tx), task, { type: "nothing_to_hand_in" });
    deps.logger?.info("review.rests", { reviewTaskId: task.id, reviewRunId: run?.id ?? null, runState: run?.state ?? null, ended, moved });
    return "done";
  }
  if (ended === "turn") {
    return "running";
  }
  const moved = await stallWithoutHandInInTx(deps, tx, task, REVIEW_NOT_HANDED_IN);
  deps.logger?.info("review.not-handed-in", { reviewTaskId: task.id, reviewRunId: run.id, moved });
  return "needs-you";
};
