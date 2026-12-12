import type { Db, DbEnum } from "@ostra/db";
import {
  catalogEntry,
  dispatchWaitFromDb,
  followUpOf,
  modelNameOfColumns,
  modelNameText,
  offeredSubscriptionModel,
  openTaskPrsInTx,
  reviewHeadsSchema,
  reviewProfileInTx,
  reviewableTaskReposInTx,
} from "@ostra/domain";
import type { DispatchWaitCode, ReviewHead } from "@ostra/domain";
import { readAgentMessage } from "@ostra/domain/agent-message";
import { memberIdSchema, reviewRunIdSchema, taskEventSchema, taskIdSchema } from "@ostra/protocol";
import type { MemberId, OrganizationId, ReviewRunId, TaskId } from "@ostra/protocol";

// A follow-up and its code task on the task page (2026-11-21; F-100, F-147, ADR 0059 amended): a
// review task says which task and PRs it reviews, and how its newest round went; a code task says
// how its AI review is doing. Words are the panel's; these are states, counts and links.

/**
 * A prompt task's short ID: the last 8 hex digits, as in its branch name (`branchNameFor`). A
 * UUIDv7's first 8 are its timestamp, the same for every task made within about a minute.
 */
export const shortKeyOf = (id: string): string => id.replaceAll("-", "").slice(-8);

/** A review run as the panel reads it: its round, its state, and once handed in its counts. */
export type ReviewRunView = { readonly round: number; readonly state: DbEnum.ReviewRunState; readonly blocking: number; readonly nits: number };

/** The code task a review task reviews: its key, title and PRs, and the review's newest round. */
export type ReviewOfView = {
  readonly taskId: TaskId;
  readonly key: string;
  readonly title: string;
  readonly prs: readonly { readonly repo: string; readonly number: number; readonly url: string }[];
  readonly run: ReviewRunView | null;
};

/**
 * A code task's AI review: its review task's state, and the newest round's. While it's queued,
 * why it waits (`Task.dispatchWait`'s code), so a review the budget holds never reads as waiting
 * for a runner (the review loop's 2026-12-09 bug 9); `null` with no recorded reason.
 *
 * 2026-12-09 (F-100, app-targets/ai-review-optional): AI review is optional, and a member asks for
 * one on the task's page, so a code task with an open PR has this view before its first review
 * (`taskId`, `state` and `run` `null`: `No AI review of PR #483 yet.`). With it: the open PRs'
 * numbers, who asked for the newest round (`null`: automatic), the pushes since it, and what a
 * press starts (the review profile and its model, by name, for the button's tooltip).
 */
export type AiReviewView = {
  /** The review task, `null` before the task's first review. */
  readonly taskId: TaskId | null;
  readonly state: DbEnum.TaskState | null;
  readonly run: ReviewRunView | null;
  readonly waits: DispatchWaitCode | null;
  /** The task's open PRs, oldest first, by number. */
  readonly prs: readonly number[];
  /** The member who asked for the newest round on the task's page; `null` for an automatic one. */
  readonly askedBy: { readonly memberId: MemberId; readonly name: string } | null;
  /** How many times a PR's head moved since the newest round read it (`1 push since`); `0` without a round. */
  readonly pushesSince: number;
  /** The profile a review runs on, and its model, by name; `null` with no profile to run on. */
  readonly profile: { readonly name: string; readonly model: string | null } | null;
};

/**
 * Milestone 10 (F-151/c7, ticket 08; the targets' choice 10, `s3.md`): a review task's figures, for
 * its status line (`round 2 of 3: nothing blocking, 1 nit`), its Result group and its top bar
 * (`Open the code task`, `PR #483`, `Open the review`). From its newest review run, the round
 * limit and the code task it reviews. Counts and links only, never the review's text.
 */
export type ReviewFiguresView = {
  /**
   * Which review this is, of how many, as the round's first message names them (`round 2 of 3`).
   * `limit` is `null` for a review a member asked for (2026-12-09): `round 2` alone.
   */
  readonly round: number;
  readonly limit: number | null;
  /** The newest run's state: `running` until it's handed in, then `submitted` and `posted`, or `failed`. */
  readonly state: DbEnum.ReviewRunState;
  /** The findings it handed in, blocking and nits; both `0` before the hand-in. */
  readonly blocking: number;
  readonly nits: number;
  /** The review ostra posted on the PR, on the code host; `null` before it posts. */
  readonly url: string | null;
  readonly codeTask: { readonly id: TaskId; readonly key: string; readonly title: string };
  /** The PR it reviews: the run's first head's, else the code task's first; `null` with neither. */
  readonly prNumber: number | null;
};

const runSelect = { id: true, round: true, state: true, blocking: true, nits: true, heads: true, createdAt: true, askedByMemberId: true } as const;

/**
 * The pushes since a round read the PRs: each head a branch of theirs was pushed to after it (the
 * agent's `git.pushed`), once; at least one when a PR's head isn't the round's (a person pushed on
 * the code host, which ostra records only as the head).
 */
const pushesSinceOf = async (
  db: Db,
  organizationId: OrganizationId,
  codeTaskId: string,
  run: { readonly heads: unknown; readonly createdAt: Date },
  open: readonly { readonly repoId: string; readonly headSha: string }[],
): Promise<number> => {
  const heads: readonly ReviewHead[] = reviewHeadsSchema.safeParse(run.heads).data ?? [];
  const read = new Set(heads.map((head) => head.headSha));
  const pushed = (
    await db.event.findMany({ where: { taskId: codeTaskId, organizationId, kind: "git.pushed", createdAt: { gt: run.createdAt } }, select: { payload: true } })
  ).flatMap((row) => {
    const event = taskEventSchema.safeParse(row.payload);
    return event.success && event.data.kind === "git.pushed" && event.data.ref === `refs/heads/${event.data.branch}` && !read.has(event.data.headSha) ? [event.data.headSha] : [];
  });
  const count = new Set(pushed).size;
  const moved = open.some((pr) => heads.some((head) => head.repoId === pr.repoId && head.headSha !== pr.headSha));
  return moved ? Math.max(count, 1) : count;
};

/** A run as the follow-up views show it, without the columns only the figures read. */
const runViewOf = (run: ReviewRunView | null): ReviewRunView | null => (run === null ? null : { round: run.round, state: run.state, blocking: run.blocking, nits: run.nits });

/**
 * The round and its limit as the review's first message names them: read back from the review
 * task's prompt, which each round rewrites (`reviewPrompt`), so the status line says what ostra's
 * outlined bubble says. A prompt that doesn't read as a review's falls back to the run's round, of
 * the first review and one per review round the cap allows (`OSTRA_REVIEW_ROUNDS`), never below it.
 */
const roundOf = (prompt: string | null, run: { readonly round: number }, reviewRounds: number): { readonly round: number; readonly limit: number | null } => {
  const message = prompt === null ? null : readAgentMessage({ text: prompt, intent: undefined });
  return message?.kind === "ai-review" ? { round: message.round.number, limit: message.round.of } : { round: run.round, limit: Math.max(reviewRounds + 1, run.round) };
};

/** `reviewOf` and `review` for a review task, `aiReview` for a code task with one; `null` otherwise. */
export const loadFollowUp = async (
  db: Db,
  organizationId: OrganizationId,
  task: { readonly id: string; readonly kind: DbEnum.TaskKind; readonly reviewOfTaskId: string | null; readonly prompt: string | null },
  limits: { readonly reviewRounds: number },
): Promise<{ readonly reviewOf: ReviewOfView | null; readonly aiReview: AiReviewView | null; readonly review: ReviewFiguresView | null }> => {
  const parentId = followUpOf(task);
  if (parentId !== null) {
    const [code, run] = await Promise.all([
      db.task.findFirst({
        where: { id: parentId, organizationId },
        select: {
          id: true,
          ticketKey: true,
          title: true,
          repos: { where: { prNumber: { not: null }, prUrl: { not: null } }, orderBy: { createdAt: "asc" }, select: { prNumber: true, prUrl: true, repo: { select: { fullName: true } } } },
        },
      }),
      db.reviewRun.findFirst({ where: { organizationId, reviewTaskId: task.id }, orderBy: { round: "desc" }, select: runSelect }),
    ]);
    const prs = code === null ? [] : code.repos.flatMap((repo) => (repo.prNumber === null || repo.prUrl === null ? [] : [{ repo: repo.repo.fullName, number: repo.prNumber, url: repo.prUrl }]));
    const reviewOf = code === null ? null : { taskId: taskIdSchema.parse(code.id), key: code.ticketKey ?? shortKeyOf(code.id), title: code.title, prs, run: runViewOf(run) };
    if (reviewOf === null || run === null) {
      return { reviewOf, aiReview: null, review: null };
    }
    const [head] = reviewHeadsSchema.safeParse(run.heads).data ?? [];
    // The review's address on the code host, as ostra posted it: the review task's own
    // `review.posted` for this run, on the reviewed PR's repo, else the first one posted.
    const posted = (
      await db.event.findMany({
        where: { taskId: task.id, organizationId, kind: "review.posted", payload: { path: ["reviewRunId"], equals: run.id } },
        orderBy: { seq: "asc" },
        select: { payload: true },
      })
    ).flatMap((row) => {
      const event = taskEventSchema.safeParse(row.payload);
      return event.success && event.data.kind === "review.posted" ? [event.data] : [];
    });
    const url = (posted.find((one) => one.repoId === head?.repoId) ?? posted[0])?.url ?? null;
    return {
      reviewOf,
      aiReview: null,
      review: {
        ...roundOf(task.prompt, run, limits.reviewRounds),
        state: run.state,
        blocking: run.blocking,
        nits: run.nits,
        url,
        codeTask: { id: reviewOf.taskId, key: reviewOf.key, title: reviewOf.title },
        prNumber: head?.prNumber ?? prs[0]?.number ?? null,
      },
    };
  }
  if (task.kind !== "code") {
    return { reviewOf: null, aiReview: null, review: null };
  }
  const [review, open, reviewable] = await Promise.all([
    db.task.findFirst({ where: { organizationId, reviewOfTaskId: task.id, kind: "review" }, orderBy: { createdAt: "asc" }, select: { id: true, state: true, dispatchWait: true } }),
    openTaskPrsInTx(db, task.id),
    reviewableTaskReposInTx(db, task.id),
  ]);
  if (review === null && open.length === 0 && reviewable.length === 0) {
    return { reviewOf: null, aiReview: null, review: null };
  }
  const run = await db.reviewRun.findFirst({ where: { organizationId, codeTaskId: task.id }, orderBy: { round: "desc" }, select: runSelect });
  const waits = review?.state === "queued" ? (dispatchWaitFromDb(review.dispatchWait)?.code ?? null) : null;
  const askedBy = run?.askedByMemberId ?? null;
  const currentHeads = reviewable.map((repo) => ({ repoId: repo.repoId, headSha: repo.headSha }));
  const [asker, pushesSince, profile] = await Promise.all([
    askedBy === null ? null : db.member.findFirst({ where: { id: askedBy, organizationId }, select: { id: true, user: { select: { name: true } } } }),
    run === null ? 0 : pushesSinceOf(db, organizationId, task.id, run, currentHeads),
    profileOf(db, organizationId, task),
  ]);
  return {
    reviewOf: null,
    aiReview: {
      taskId: review === null ? null : taskIdSchema.parse(review.id),
      state: review?.state ?? null,
      run: runViewOf(run),
      waits,
      prs: open.map((pr) => pr.prNumber),
      askedBy: asker === null ? null : { memberId: memberIdSchema.parse(asker.id), name: asker.user.name },
      pushesSince,
      profile,
    },
    review: null,
  };
};

export type ReviewPipelineSummaryView = {
  readonly state: DbEnum.ReviewPipelineState;
  readonly activeRunId: ReviewRunId | null;
  readonly latestRound: number | null;
  readonly openBlocking: number;
  readonly openNits: number;
  readonly unreadOrPending: boolean;
  readonly reviewTaskId: TaskId | null;
  readonly pendingInterventionsCount: number;
};

/** Compact review-pipeline badge & state summary for `tasks.get` (F-184, ADR 0081). */
export const loadReviewPipelineSummary = async (
  db: Db,
  organizationId: OrganizationId,
  task: { readonly id: string; readonly kind: DbEnum.TaskKind; readonly reviewPipelineState: DbEnum.ReviewPipelineState },
  reviewTaskId: TaskId | null,
): Promise<ReviewPipelineSummaryView | null> => {
  if (task.kind !== "code") return null;
  const [runs, openFindings, openApprovals, openQuestions, activeHeldTurns] = await Promise.all([
    db.reviewRun.findMany({
      where: { organizationId, codeTaskId: task.id },
      orderBy: { round: "desc" },
      select: { id: true, round: true, state: true },
    }),
    db.finding.findMany({
      where: { organizationId, reviewRun: { codeTaskId: task.id }, state: "open" },
      select: { severity: true },
    }),
    reviewTaskId === null ? Promise.resolve(0) : db.approval.count({ where: { organizationId, taskId: reviewTaskId, state: "open" } }),
    reviewTaskId === null ? Promise.resolve(0) : db.needsYouItem.count({ where: { organizationId, taskId: reviewTaskId, state: "open", reason: "question" } }),
    reviewTaskId === null ? Promise.resolve(0) : db.heldTurn.count({ where: { organizationId, taskId: reviewTaskId, releasedAt: null } }),
  ]);
  const state = task.reviewPipelineState;
  const activeRun = runs.find((run) => run.state === "running") ?? null;
  const latestRun = runs[0] ?? null;
  const openBlocking = openFindings.filter((finding) => finding.severity === "blocking").length;
  const openNits = openFindings.filter((finding) => finding.severity === "nit").length;
  const pendingInterventionsCount = openApprovals + openQuestions + activeHeldTurns;
  const unreadOrPending = state === "awaiting_human" || pendingInterventionsCount > 0 || (openBlocking > 0 && state !== "completed");
  return {
    state,
    activeRunId: activeRun === null ? null : reviewRunIdSchema.parse(activeRun.id),
    latestRound: latestRun?.round ?? null,
    openBlocking,
    openNits,
    unreadOrPending,
    reviewTaskId,
    pendingInterventionsCount,
  };
};

/** The profile a review of the code task runs on now (`review.start`'s), and its model, by name. */
const profileOf = async (db: Db, organizationId: OrganizationId, task: { readonly id: string }): Promise<AiReviewView["profile"]> => {
  const code = await db.task.findFirst({ where: { id: task.id, organizationId }, select: { agentProfileId: true, project: { select: { organizationId: true, defaultReviewProfileId: true } } } });
  if (code === null) return null;
  const profileId = await reviewProfileInTx(db, code.project, code.agentProfileId);
  if (profileId === null) return null;
  const profile = await db.agentProfile.findFirst({
    where: { id: profileId, organizationId },
    select: { name: true, adapter: true, paidBy: true, modelCatalogId: true, modelCustomName: true, model: { select: { displayName: true, endpointModelId: true } } },
  });
  if (profile === null) return null;
  const model = ((): string | null => {
    if (profile.model !== null) {
      return profile.model.displayName ?? profile.model.endpointModelId;
    }
    const modelName = modelNameOfColumns(profile);
    if (profile.paidBy === "member_subscription") {
      const entry = catalogEntry(profile.adapter);
      return entry === null ? null : (offeredSubscriptionModel(entry, modelName)?.displayName ?? null);
    }
    return modelName === null ? null : modelNameText(modelName);
  })();
  return { name: profile.name, model };
};
