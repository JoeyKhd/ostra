import type { CodeHostCapabilities, Logger } from "@ostra/adapter-sdk";
import { mapTask } from "@ostra/db";
import type { Db, DbEnum, Tx } from "@ostra/db";
import { organizationIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import type { TaskId } from "@ostra/protocol";

import { subscriptionStartInTx } from "../claude/start.ts";
import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { Ports, ServerAdapters } from "../ports.ts";
import { checkBudget, sessionModelIdInTx } from "../use-cases/budgets.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
import { moveTaskInTx } from "../use-cases/moves.ts";
import { resolveNeedsYouItemsInTx } from "../use-cases/needs-you-items.ts";
import { ensureBuiltInKindProfilesInTx } from "../use-cases/refine-drafts.ts";
import { combinedCiVerdictInTx } from "./evaluate-ci.ts";
import { nextReviewRoundInTx, openTaskPrsInTx, reviewableTaskReposInTx } from "./loop.ts";
import { reviewProfileInTx } from "./review.ts";
import { recordPersonActionInTx } from "./rounds.ts";

// An AI review a member asks for (2026-12-09, F-100, ADR 0058 amended; the maintainer: "make it
// optional"; app-targets/ai-review-optional). Automatic review is off by default, and any member
// who can drive a code task asks for a review of its open PRs on the task's page, with Review with
// AI or Review again, whatever the project's switch says. The ask is a person acting: the round
// counts start again, the task is in its AI review again, and `review.start` runs it as it runs an
// automatic round, with who asked (one path). Its blocking findings go back to the agent as one
// findings round; with automatic review off, nothing reviews the fix by itself.

/** Why an AI review can't be asked for now: the panel's refusal words key on it. */
export type AiReviewAskRefusal =
  /** The code host can't take a comment-type review (`reviewComments`, an optional capability). */
  | "unsupported"
  /** No PR is open on the task (merged, closed, or none yet). */
  | "no-open-pr"
  /** The task is stopped or done. */
  | "not-in-review"
  /** The task waits on a person for something else (a question, an approval, a crash). */
  | "needs-you"
  /** CI on a PR's head hasn't finished. */
  | "ci-running"
  /** The agent is taking a turn, or about to. */
  | "agent-working"
  /** A review of the task is already queued or running. */
  | "already-reviewing";

/** What the ask reads of the task: its state, and whether the review loop is anywhere it can start from. */
export type AiReviewAskFacts = {
  readonly reviewComments?: boolean;
  readonly state: DbEnum.TaskState;
  readonly subState: DbEnum.TaskSubState | null;
  readonly needsYouReason: DbEnum.NeedsYouReason | null;
  /** Number of reviewable repos (open PRs or pushed/ahead branches with a head commit). */
  readonly openPrs: number;
  /** Every open PR's head has its CI verdict (always, when no PRs are open or CI results aren't read). */
  readonly ciDone: boolean;
  /** The newest review run is running or submitted (posting). */
  readonly reviewActive: boolean;
};

export type AiReviewAskOptions = {
  /** Separated Review tab allows running AI review immediately while GitHub CI checks are still pending/running. */
  readonly allowWhileCiRunning?: boolean;
};

/**
 * Whether a member may ask for an AI review now: the task has at least one reviewable repo
 * (open PR or pushed/ahead branch), CI on open PR heads has finished (unless `allowWhileCiRunning`
 * is set), the coding agent isn't taking a turn, and no review run is queued/running. Works
 * regardless of `reviewComments`. `null`: it may.
 */
export const aiReviewAskRefusal = (facts: AiReviewAskFacts, options?: AiReviewAskOptions): AiReviewAskRefusal | null => {
  const allowWhileCiRunning = options?.allowWhileCiRunning === true;
  switch (facts.state) {
    case "in_review":
      switch (facts.subState) {
        case "waiting_for_reviewer":
        case "awaiting_human":
          break;
        case "ai_review":
          return "already-reviewing";
        case "ci_running":
          if (allowWhileCiRunning) break;
          return "ci-running";
        case "fixing_ci":
        case "fixing_findings":
          return "agent-working";
        case null:
          return "not-in-review";
        default:
          return facts.subState satisfies never;
      }
      break;
    case "needs_you":
      if (facts.needsYouReason !== "round_cap") return "needs-you";
      break;
    case "awaiting_approval":
    case "queued":
    case "preparing":
    case "running":
      return "agent-working";
    case "merged":
      return "no-open-pr";
    case "stopped":
    case "done":
      return "not-in-review";
    default:
      return facts.state satisfies never;
  }
  if (facts.openPrs === 0) return "no-open-pr";
  if (!facts.ciDone && !allowWhileCiRunning) return "ci-running";
  if (facts.reviewActive) return "already-reviewing";
  return null;
};

/** The facts `aiReviewAskRefusal` reads, for a code task, in the caller's transaction (or on `db`). */
export const aiReviewAskFactsInTx = async (
  tx: Pick<Tx, "taskRepo" | "ciRun" | "reviewRun">,
  capabilities: Pick<CodeHostCapabilities, "ciResults"> & { readonly reviewComments?: boolean },
  task: { readonly id: string; readonly state: DbEnum.TaskState; readonly subState: DbEnum.TaskSubState | null; readonly needsYouReason: DbEnum.NeedsYouReason | null },
): Promise<AiReviewAskFacts> => {
  const [reviewable, openPrsOnly, newest] = await Promise.all([
    reviewableTaskReposInTx(tx, task.id),
    openTaskPrsInTx(tx, task.id),
    tx.reviewRun.findFirst({ where: { codeTaskId: task.id }, orderBy: { round: "desc" }, select: { state: true } }),
  ]);
  const ciDone = !capabilities.ciResults || openPrsOnly.length === 0 || (await combinedCiVerdictInTx(tx, task.id)) !== null;
  return {
    ...(capabilities.reviewComments === undefined ? {} : { reviewComments: capabilities.reviewComments }),
    state: task.state,
    subState: task.subState,
    needsYouReason: task.needsYouReason,
    openPrs: reviewable.length,
    ciDone,
    reviewActive: newest?.state === "running" || newest?.state === "submitted",
  };
};

/** The words of a refusal, for a person: never content. The panel has its own. */
const refusalMessage = (refusal: AiReviewAskRefusal | "budget-reached"): string => {
  switch (refusal) {
    case "unsupported":
      return "The code host can't take an AI review.";
    case "no-open-pr":
      return "The task has no open pull request to review.";
    case "not-in-review":
      return "The task isn't in review.";
    case "needs-you":
      return "The task is waiting on a person: answer it first.";
    case "ci-running":
      return "CI is still running on the pull request's head.";
    case "agent-working":
      return "The agent is working on the task.";
    case "already-reviewing":
      return "An AI review of the task is already waiting or running.";
    case "budget-reached":
      return "The budget is reached, so the review can't start.";
    default:
      return refusal satisfies never;
  }
};

export type RequestAiReviewDeps = Pick<Ports, "jobs" | "notices" | "clock"> & {
  readonly db: Db;
  readonly adapters: Pick<ServerAdapters, "codeHost">;
  readonly logger?: Logger;
};

export type RequestAiReviewResult = UseCaseResult<{ readonly round: number }, "not-found" | AiReviewAskRefusal | "budget-reached">;

/**
 * `tasks.requestReview` (2026-12-09, F-100): a member who can drive the code task asks for an AI
 * review of its open PRs. In the task's lock: the rules above, then the budget gate an automatic
 * round's dispatch meets (a closed gate refuses, so a press never leaves a review held); then the
 * round counts start again (a person acted), a round limit's item is dismissed, the task moves into
 * its AI review, and `review.start` gets the round and who asked. Taking over isn't needed: the
 * driver stays the driver.
 */
export const requestAiReview = (
  deps: RequestAiReviewDeps,
  scope: MemberScope,
  input: { readonly taskId: TaskId; readonly allowWhileCiRunning?: boolean },
): Promise<RequestAiReviewResult> =>
  deps.db.$transaction(
    async (tx): Promise<RequestAiReviewResult> => {
      const found = await tx.task.findFirst({ where: { id: input.taskId, organizationId: scope.organizationId }, select: { id: true, kind: true, projectId: true, project: { select: { access: true } } } });
      if (found?.kind !== "code" || !requireProjectAccess(scope, { id: projectIdSchema.parse(found.projectId), organizationId: scope.organizationId, access: found.project.access }, "read").ok) {
        return { ok: false, error: "not-found", message: "No such task" };
      }
      await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${found.id} FOR UPDATE`;
      const code = mapTask(await tx.task.findUniqueOrThrow({ where: { id: found.id } }));
      const refuse = (refusal: AiReviewAskRefusal | "budget-reached"): RequestAiReviewResult => ({ ok: false, error: refusal, message: refusalMessage(refusal) });
      const refusal = aiReviewAskRefusal(
        await aiReviewAskFactsInTx(tx, deps.adapters.codeHost.capabilities, code),
        input.allowWhileCiRunning === true ? { allowWhileCiRunning: true } : undefined,
      );
      if (refusal !== null) {
        return refuse(refusal);
      }
      const organizationId = organizationIdSchema.parse(code.organizationId);
      const projectId = projectIdSchema.parse(code.projectId);
      const now = deps.clock.now();
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { organizationId: true, defaultReviewProfileId: true } });
      const profileId = (await reviewProfileInTx(tx, project, code.agentProfileId)) ?? (await ensureBuiltInKindProfilesInTx(tx, organizationId)).review;
      const subscription = await subscriptionStartInTx(tx, {
        organizationId,
        projectId,
        profileId,
        payer: scope.memberId,
        pinId: null,
        now,
      });
      if (!subscription.ok) {
        return { ok: false, error: "unsupported", message: subscription.message };
      }
      const gate = await checkBudget(tx, { organizationId, projectId, modelId: await sessionModelIdInTx(tx, organizationId, { agentProfileId: profileId }), origin: "automatic-round", now, payment: { taskId: taskIdSchema.parse(code.id), profileId } });
      if (gate.kind === "held") {
        return refuse("budget-reached");
      }
      await recordPersonActionInTx(tx, code.id, new Date(now));
      if (code.state === "needs_you") {
        await resolveNeedsYouItemsInTx(deps, tx, { taskId: code.id, reason: "round_cap" }, { state: "dismissed", at: new Date(now), byMemberId: scope.memberId });
      }
      const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };
      if (!(await moveTaskInTx(moveDeps, code, { type: "review_requested" }))) {
        return refuse("not-in-review");
      }
      await tx.task.update({ where: { id: code.id }, data: { reviewPipelineState: "ai_reviewing" } });
      const round = await nextReviewRoundInTx(tx, code.id);
      await deps.jobs.enqueueInTx(tx, "review.start", { organizationId, codeTaskId: taskIdSchema.parse(code.id), round, askedBy: scope.memberId });
      await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: code.id });
      deps.logger?.info("review.requested", { codeTaskId: code.id, memberId: scope.memberId, round });
      return { ok: true, round };
    },
    { timeout: 20_000 },
  );
