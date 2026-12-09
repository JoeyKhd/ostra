import type { Logger } from "@ostra/adapter-sdk";
import type { mapTask, Session, Tx } from "@ostra/db";

import { sessionFromColumns, sessionToColumns, taskFromColumns, taskToColumns } from "../lifecycles/mapping.ts";
import { transitionSession } from "../lifecycles/session.ts";
import type { SessionInput } from "../lifecycles/session.ts";
import { transitionTask } from "../lifecycles/task.ts";
import type { TaskInput } from "../lifecycles/task.ts";
import type { ChangeNotices, JobQueue } from "../ports.ts";
import { recordTicketProgressInTx } from "../tickets/ticket-writes.ts";
import { momentOfMove, recordAgentSessionMomentInTx } from "../linear/agent-session-moments.ts";
import { endReviewRoundInTx, leavesAiReview, roundEndOf } from "../review-loop/review-over.ts";
import { closeItemsOfEndedTaskInTx, createNeedsYouItemInTx, isEndedTaskState, resolveNeedsYouItemsInTx } from "./needs-you-items.ts";

// Moving a task or a session by its lifecycle's transition, in the caller's transaction: the row is
// written only when the transition allows the input. A refusal is an expected answer (a late event,
// a stale click): it's logged with IDs only and changes nothing (ticket 25).

export type MoveDeps = {
  readonly tx: Tx;
  readonly notices: ChangeNotices;
  readonly logger?: Logger;
};

/** A task's move also owes the fan-out of the items it closes. */
export type TaskMoveDeps = MoveDeps & { readonly jobs: JobQueue };

/** A task row as `mapTask` gives it, so its IDs are branded. */
type TaskRow = Pick<
  ReturnType<typeof mapTask>,
  "id" | "organizationId" | "projectId" | "kind" | "state" | "subState" | "needsYouReason" | "stoppedReason"
>;

/**
 * Applies `input` to the task; `true` when it moved. A change notice goes with every move, and a
 * move that ends the task (stopped, merged, done) dismisses its open needs-you items: an item never
 * outlives its reason.
 */
export const moveTaskInTx = async (deps: TaskMoveDeps, task: TaskRow, input: TaskInput): Promise<boolean> => {
  const current = taskFromColumns(task);
  if (!current.ok) {
    deps.logger?.error("task.unreadable", { taskId: task.id, reason: current.reason });
    return false;
  }
  const moved = transitionTask(current.value, input);
  if (!moved.ok) {
    deps.logger?.info("task.transition-refused", { taskId: task.id, input: input.type, state: task.state });
    return false;
  }
  const columns = taskToColumns(moved.state);
  const updated = await deps.tx.task.update({
    where: { id: task.id },
    data: {
      state: columns.state,
      subState: columns.subState,
      needsYouReason: columns.needsYouReason,
      stoppedReason: columns.stoppedReason,
    },
    select: { ticketId: true },
  });
  // A refine task writes nothing to its ticket until a member acts on its draft (F-099).
  if (updated.ticketId !== null && task.kind !== "refine") {
    // A ticket task's progress comment shows every move (F-031): its edit commits with the move.
    await recordTicketProgressInTx(deps.tx, task.id, columns.state);
  }
  if (isEndedTaskState(columns.state)) {
    await closeItemsOfEndedTaskInTx(deps, deps.tx, task.id, { at: new Date(), byMemberId: null });
  } else {
    await followReviewerWaitInTx(deps, task, columns);
  }
  // The review loop's 2026-12-09 bug 4: a code task that leaves its AI review ends that review round.
  if (leavesAiReview(task, columns)) {
    await endReviewRoundInTx(deps, task.id, roundEndOf(input), Date.now());
  }
  // Milestone 6 (F-012, ticket 13): a task Linear started tells its agent session, in this move's transaction.
  await tellAgentSessionOfMoveInTx(deps, task, columns);
  await deps.notices.emitInTx(deps.tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    entity: "task",
    entityId: task.id,
  });
  return true;
};

/**
 * Milestone 6 (F-102, F-036, ADR 0058): a code task that starts waiting for a reviewer writes its
 * needs-you item (`waiting_for_reviewer`, for its matched reviewers, or its driver when nobody is
 * matched), in the move's transaction; one that stops waiting dismisses it, so the item never
 * outlives its reason.
 */
const followReviewerWaitInTx = async (deps: TaskMoveDeps, task: TaskRow, columns: ReturnType<typeof taskToColumns>): Promise<void> => {
  const waitsNow = columns.state === "in_review" && columns.subState === "waiting_for_reviewer";
  const waitedBefore = task.state === "in_review" && task.subState === "waiting_for_reviewer";
  if (waitsNow === waitedBefore || task.kind !== "code") {
    return;
  }
  if (waitsNow) {
    await createNeedsYouItemInTx(deps, deps.tx, { organizationId: task.organizationId, projectId: task.projectId, taskId: task.id, reason: "waiting_for_reviewer", audience: "reviewer" });
    return;
  }
  await resolveNeedsYouItemsInTx(deps, deps.tx, { taskId: task.id, reason: "waiting_for_reviewer" }, { state: "dismissed", at: new Date(), byMemberId: null });
};

/** The move's moment in the task's open Linear agent session, if it has one (ADR 0057). */
const tellAgentSessionOfMoveInTx = async (deps: TaskMoveDeps, task: TaskRow, columns: ReturnType<typeof taskToColumns>): Promise<void> => {
  const open = await deps.tx.agentSession.count({ where: { taskId: task.id, state: { not: "ended" } } });
  if (open === 0) {
    return;
  }
  const [turns, pullRequests] = await Promise.all([
    deps.tx.session.count({ where: { taskId: task.id } }),
    deps.tx.taskPullRequest.count({ where: { taskRepo: { taskId: task.id } } }),
  ]);
  const told = momentOfMove(task.state, columns, { turns, pullRequests });
  if (told === null) {
    return;
  }
  await recordAgentSessionMomentInTx(deps, deps.tx, { organizationId: task.organizationId, taskId: task.id, moment: told.moment, key: told.key, final: told.final, at: Date.now() });
};

type SessionRow = Pick<Session, "id" | "taskId" | "state" | "outcome">;

/** Applies `input` to the session; `true` when it moved. */
export const moveSessionInTx = async (deps: MoveDeps, session: SessionRow, input: SessionInput): Promise<boolean> => {
  const current = sessionFromColumns(session);
  if (!current.ok) {
    deps.logger?.error("session.unreadable", { sessionId: session.id, reason: current.reason });
    return false;
  }
  const moved = transitionSession(current.value, input);
  if (!moved.ok) {
    deps.logger?.info("session.transition-refused", { sessionId: session.id, input: input.type, state: session.state });
    return false;
  }
  const columns = sessionToColumns(moved.state);
  const ending = columns.state === "ended" || columns.state === "stopped" || columns.state === "crashed";
  await deps.tx.session.update({
    where: { id: session.id },
    data: { state: columns.state, outcome: columns.outcome, ...(ending ? { endedAt: new Date() } : {}) },
  });
  return true;
};
