import { randomUUID } from "node:crypto";

import type { CreateReviewError, DiffFileLines, Logger, ReviewLineComment } from "@ostra/adapter-sdk";
import { agentProfileRoleToDb, mapTask } from "@ostra/db";
import type { Db, DbEnum, Tx } from "@ostra/db";
import {
  clientMessageIdSchema,
  findingIdSchema,
  gitShaSchema,
  httpUrlSchema,
  leaseEpochSchema,
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  repoIdSchema,
  reviewRunIdSchema,
  runnerLimits,
  sessionIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { Finding, FindingId, MemberId, MemoryKind, OrganizationId, RepoId, ReviewRequestBody, ReviewRunId, TaskId } from "@ostra/protocol";
import { z } from "zod";

import type { MemberScope } from "../access.ts";
import { subscriptionStartInTx } from "../claude/start.ts";
import { proposeRememberThis } from "../memory/notes.ts";
import type { NotesDeps } from "../memory/notes.ts";
import { rememberThis } from "../memory/remember-this.ts";
import type { Ports, ServerAdapters } from "../ports.ts";
import { reviewPrompt } from "../prompts/m6.ts";
import type { PullRequestForReview } from "../prompts/m6.ts";
import { checkBudget, holdTurnInTx, sessionModelIdInTx } from "../use-cases/budgets.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
import { moveSessionInTx, moveTaskInTx } from "../use-cases/moves.ts";
import { ensureBuiltInKindProfilesInTx } from "../use-cases/refine-drafts.ts";
import { repoAccessFor } from "../use-cases/repo-access.ts";
import { appendServerEvent } from "../use-cases/server-events.ts";
import { closeItemsOfEndedTaskInTx, setNeedsYouSummaryInTx } from "../use-cases/needs-you-items.ts";
import { endSessionTimersInTx } from "../use-cases/sessions-m2.ts";
import type { SessionTimers } from "../use-cases/sessions-m2.ts";
import { enterReviewLoopInTx, reviewRoundsInTx, reviewableTaskReposInTx } from "./loop.ts";
import { placeFindings, REVIEW_FINDINGS_MAX, reviewBody } from "./place-findings.ts";
import { releaseRestedReviewInTx, restReviewTaskInTx, stopReviewSessionsInTx } from "./review-over.ts";
import { acceptedCriteriaOfTicketInTx } from "./review-settings.ts";
import { countReviewRerun, DEFAULT_ROUND_LIMITS, reviewRerunAllowed } from "./rounds.ts";
import type { RoundLimits } from "./rounds.ts";
import { automaticMessageMemberInTx, reviewRerunCappedInTx, roundCountersInTx } from "./start-round.ts";

// The AI review (F-100, F-111, ADR 0028 amended, ADR 0058, Q223; milestone 6's ticket 17). Each
// code task has one review task (`reviewOfTaskId`), made at its first review and reopened per
// round on every open PR's current head, read-only, on the project's review profile, in its own
// box. Its agent hands in typed findings through `submit_review`; core stores them, then posts one
// comment-type review per PR (`review.post`): each finding on a line of the PR's diff as a line
// comment, the rest in the review's body. Then blocking findings start a findings round (ticket
// 18), none moves the code task to "waiting for a reviewer". A finding's text, the summary and
// the review's body are untrusted: never logged, never in an event.

/** The tools a review task's sidecar serves: the review and the memory tools (ADR 0044). */
export const REVIEW_TASK_TOOLS = ["review", "memory"] as const;

/** A review task's branch name: its code task's, with a suffix, as two tasks never share one. */
export const reviewBranchName = (codeBranch: string): string => `${codeBranch}--review`.slice(0, 240);

/** A review run's heads, as `ReviewRun.heads` keeps them (`prNumber` is null/absent on PR-less branch reviews). */
export const reviewHeadSchema = z.object({
  repoId: repoIdSchema,
  prNumber: z.number().int().positive().nullable().optional(),
  baseSha: gitShaSchema,
  headSha: gitShaSchema,
});
export const reviewHeadsSchema = z.array(reviewHeadSchema);
export type ReviewHead = z.infer<typeof reviewHeadSchema>;

export type ReviewDeps = Pick<Ports, "jobs" | "outbox" | "notices" | "audit" | "clock"> & {
  readonly db: Db;
  readonly adapters: Pick<ServerAdapters, "codeHost" | "secretStore">;
  readonly timers?: SessionTimers;
  readonly logger?: Logger;
  /** `OSTRA_REVIEW_ROUNDS` and the rest, which a review rerun counts toward; the working values without it. */
  readonly limits?: RoundLimits;
};

// ---------- review.start ----------

/**
 * Whether the review about to start runs again what the loop's last one never posted (ADR 0058 as
 * amended 2026-11-21): a head moved under it, or a new round took its place. A round that ended as
 * its code task left the review (a person acted, a stop, a merge) or whose post was refused isn't
 * one: the next review is the first of a loop (the review loop's 2026-12-09 bug 4).
 */
const isRerunOf = (previous: { readonly state: DbEnum.ReviewRunState; readonly endReason: DbEnum.ReviewRunEndReason | null }): boolean =>
  previous.state !== "posted" && previous.endReason !== "left_review" && previous.endReason !== "post_failed";

export type StartReviewResult = UseCaseResult<
  { readonly reviewRunId: ReviewRunId; readonly reviewTaskId: TaskId; readonly created: boolean; readonly held: boolean },
  "not-found" | "ai-review-off" | "already-started" | "not-in-review" | "round-cap" | "head-moved" | "start-failed"
>;

/**
 * How a `review.start` or `review.post` job runs (the review loop's 2026-12-09 bug 2): on its
 * queue's last try, a failure the queue would retry ends the round instead of dead-lettering it.
 */
export type ReviewJobTry = { readonly lastTry?: boolean };

/**
 * Whether a code host's refusal would come back the same on a retry: a credential or a permission
 * refused, a PR or commit gone, a review it can't take (a line not in the diff, a body too long, a
 * closed PR's conflict). A rate limit, an outage or an unreadable answer may pass.
 */
const refusalLasts = (code: CreateReviewError["code"]): boolean => {
  switch (code) {
    case "unauthorized":
    case "forbidden":
    case "not-found":
    case "invalid-input":
    case "conflict":
    case "unsupported":
    case "line-outside-diff":
      return true;
    case "rate-limited":
    case "unavailable":
    case "invalid-response":
    case "aborted":
      return false;
    default:
      return code satisfies never;
  }
};

/**
 * The code task, still in its AI review, leaves `ai_review` cleanly when a review cannot start or
 * post: back to `awaiting_human` if an earlier ready/posted run stands, else on to `waiting_for_reviewer`.
 * In the code task's lock.
 */
const onWithoutReviewInTx = async (deps: ReviewDeps, tx: Tx, codeTaskId: string, summary: string): Promise<boolean> => {
  const codeRow = await tx.task.findUniqueOrThrow({ where: { id: codeTaskId } });
  const code = mapTask(codeRow);
  const inParallelCi = code.kind === "code" && code.state === "in_review" && code.subState === "ci_running" && codeRow.reviewPipelineState === "ai_reviewing";
  if (code.kind !== "code" || code.state !== "in_review" || (code.subState !== "ai_review" && !inParallelCi)) {
    return false;
  }
  const hasPriorReadyRun = (await tx.reviewRun.count({ where: { codeTaskId: code.id, state: { in: ["ready", "posted"] } } })) > 0;
  const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };
  if (!inParallelCi) {
    await moveTaskInTx(moveDeps, code, { type: "ai_review_failed", hasPriorReadyRun });
  }
  await tx.task.update({
    where: { id: code.id },
    data: { reviewPipelineState: hasPriorReadyRun ? "awaiting_human" : "none" },
  });
  await tx.reviewMessage.create({
    data: {
      organizationId: code.organizationId,
      projectId: code.projectId,
      codeTaskId: code.id,
      reviewRunId: null,
      authorKind: "system",
      memberId: null,
      body: summary,
    },
  });
  if (!inParallelCi && !hasPriorReadyRun) {
    const item = await tx.needsYouItem.findFirst({ where: { taskId: code.id, reason: "waiting_for_reviewer", state: "open" }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (item !== null) {
      await setNeedsYouSummaryInTx(tx, item.id, summary);
    }
  }
  if (inParallelCi) {
    await deps.notices.emitInTx(tx, {
      organizationId: organizationIdSchema.parse(code.organizationId),
      projectId: projectIdSchema.parse(code.projectId),
      entity: "task",
      entityId: code.id,
    });
  }
  return true;
};

/** The profile a review runs on: the project's default for reviews (role `"review"`), or the built-in Review profile. Never falls back to a coding profile. */
export const reviewProfileInTx: (
  tx: Pick<Tx, "agentProfile">,
  project: { readonly organizationId: string; readonly defaultReviewProfileId: string | null },
  codeProfileId?: string | null,
) => Promise<string | null> = async (tx, project) => {
  if (project.defaultReviewProfileId !== null) {
    const chosen = await tx.agentProfile.findFirst({
      where: {
        id: project.defaultReviewProfileId,
        organizationId: project.organizationId,
        archivedAt: null,
        role: agentProfileRoleToDb.review,
      },
      select: { id: true },
    });
    if (chosen !== null) {
      return chosen.id;
    }
  }
  const builtIn = await tx.agentProfile.findFirst({
    where: {
      organizationId: project.organizationId,
      builtInKind: "review",
      role: agentProfileRoleToDb.review,
      archivedAt: null,
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return builtIn?.id ?? null;
};

/**
 * The acceptance criteria the review reads (F-100): the ticket's refine draft a member applied,
 * newest first, else `null`, and the ticket's own text, which the prompt holds, says them.
 */
const acceptedCriteriaInTx = async (tx: Tx, ticketId: string | null): Promise<string | null> => {
  // The review screen reads the same list (ticket 28): `acceptedCriteriaOfTicketInTx`.
  const criteria = await acceptedCriteriaOfTicketInTx(tx, ticketId);
  return criteria === null ? null : criteria.map((line) => `- ${line}`).join("\n");
};

/**
 * What `review.start` starts: the code task's round, and for a review a member asked for on the
 * task's page (2026-12-09, F-100) who asked. An asked-for review runs whatever the project's
 * automatic review switch says, isn't a rerun of the last one, names no round limit and is
 * credited to the member who asked; everything else is an automatic round's (one path).
 */
export type StartReviewInput = {
  readonly organizationId: OrganizationId;
  readonly codeTaskId: TaskId;
  readonly round: number;
  readonly askedBy?: MemberId | undefined;
  readonly parallelWithCi?: boolean | undefined;
  readonly expectedHeadShas?: readonly string[] | undefined;
};

/**
 * `review.start`: the code task's review round on its open PRs' heads. The bases are read from the
 * code host first (a compare's merge base), then one transaction makes or reopens the review task,
 * its session and the review run, and sends its dispatch through the budget gate as an automatic
 * round: a closed gate holds it, and the release dispatches it.
 */
export const startReview = async (deps: ReviewDeps, input: StartReviewInput, options: ReviewJobTry = {}): Promise<StartReviewResult> => {
  const { db } = deps;
  const code = await db.task.findFirst({ where: { id: input.codeTaskId, organizationId: input.organizationId }, select: { id: true, kind: true, projectId: true } });
  if (code?.kind !== "code") {
    return { ok: false, error: "not-found", message: "no such code task" };
  }
  // A round that can't start (the code host refuses as it would on every retry, or the queue's
  // last try failed) sends the code task on to its reviewers, never leaves it in its AI review (bug 2).
  const cantStart = async (why: string, lasting: boolean): Promise<StartReviewResult> => {
    if (!lasting && options.lastTry !== true) {
      throw new Error(`review.start: ${why}`);
    }
    const moved = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${code.id} FOR UPDATE`;
      const started = await tx.reviewRun.findUnique({ where: { codeTaskId_round: { codeTaskId: code.id, round: input.round } }, select: { id: true } });
      return started === null && (await onWithoutReviewInTx(deps, tx, code.id, `ostra couldn't start the AI review: ${why}. The PR goes on to its reviewers without it.`));
    });
    deps.logger?.warn("review.start-failed", { codeTaskId: code.id, round: input.round, moved });
    return { ok: false, error: "start-failed", message: `ostra couldn't start the AI review: ${why}` };
  };
  // The review loop's 2026-12-09 bug 3: the PRs are read outside the transaction, so a head that
  // moved meanwhile is read again rather than reviewed stale.
  for (let attempt = 1; attempt <= HEAD_READS; attempt += 1) {
    const read = await readReviewHeads(deps, input.organizationId, code.id);
    if (!read.ok) {
      return cantStart(read.why, read.lasting);
    }
    const started = await db.$transaction((tx) => startReviewInTx(deps, tx, input, read.heads, read.pullRequests), { timeout: 20_000 });
    if (started.ok || started.error !== "head-moved") {
      return started;
    }
    deps.logger?.info("review.start-head-moved", { codeTaskId: code.id, round: input.round, attempt });
  }
  return cantStart("the PRs' heads kept moving while the review read them", false);
};

/** How many times `review.start` reads PRs whose heads move under it before the queue retries it. */
const HEAD_READS = 3;

/** Each reviewable repo (open PR or pushed/ahead branch) of the code task at its head, compared to base on the code host. */
const readReviewHeads = async (
  deps: ReviewDeps,
  organizationId: OrganizationId,
  codeTaskId: string,
): Promise<
  | { readonly ok: true; readonly heads: readonly ReviewHead[]; readonly pullRequests: readonly PullRequestForReview[] }
  | { readonly ok: false; readonly why: string; readonly lasting: boolean }
> => {
  const { db } = deps;
  const heads: ReviewHead[] = [];
  const pullRequests: PullRequestForReview[] = [];
  for (const repo of await reviewableTaskReposInTx(db, codeTaskId)) {
    const repoId = repoIdSchema.parse(repo.repoId);
    const taskRepo = await db.taskRepo.findUniqueOrThrow({ where: { id: repo.taskRepoId }, select: { branchName: true, baseBranch: true, prUrl: true, repo: { select: { fullName: true } } } });
    const access = await repoAccessFor(db, deps.adapters.secretStore, organizationId, repoId);
    if (!access.ok) {
      return { ok: false, why: access.reason, lasting: false };
    }
    const compared = await deps.adapters.codeHost.compare(access.access, taskRepo.baseBranch, repo.headSha);
    if (!compared.ok) {
      return { ok: false, why: `the code host couldn't compare the change (${compared.error.code})`, lasting: refusalLasts(compared.error.code) };
    }
    const baseSha = gitShaSchema.safeParse(compared.value.mergeBase);
    if (!baseSha.success) {
      return { ok: false, why: "the code host gave no merge base for the change", lasting: false };
    }
    const headSha = gitShaSchema.parse(repo.headSha);
    heads.push({ repoId, prNumber: repo.prNumber, baseSha: baseSha.data, headSha });
    const files = compared.value.files;
    pullRequests.push({
      repo: taskRepo.repo.fullName,
      number: repo.prNumber,
      url: repo.prNumber !== null && httpUrlSchema.safeParse(taskRepo.prUrl).success ? (taskRepo.prUrl ?? "") : null,
      branch: taskRepo.branchName,
      baseSha: baseSha.data,
      headSha,
      files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    });
  }
  return { ok: true, heads, pullRequests };
};

/** Whether the heads read are the code task's reviewable repos at their heads now. */
const sameHeads = (
  read: readonly ReviewHead[],
  now: readonly { readonly repoId: string; readonly prNumber: number | null; readonly headSha: string }[],
): boolean =>
  read.length === now.length &&
  now.every((repo) => read.some((head) => head.repoId === repo.repoId && (head.prNumber ?? null) === repo.prNumber && head.headSha === repo.headSha));

const startReviewInTx = async (
  deps: ReviewDeps,
  tx: Tx,
  input: StartReviewInput,
  heads: readonly ReviewHead[],
  pullRequests: readonly PullRequestForReview[],
): Promise<StartReviewResult> => {
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${input.codeTaskId} FOR UPDATE`;
  const code = mapTask(await tx.task.findUniqueOrThrow({ where: { id: input.codeTaskId } }));
  const allowedSubState = code.subState === "ai_review" || (code.subState === "ci_running" && input.parallelWithCi === true);
  if (code.state !== "in_review" || !allowedSubState) {
    return { ok: false, error: "not-in-review", message: "the code task isn't waiting for its AI review" };
  }
  if (
    input.expectedHeadShas !== undefined &&
    (heads.length !== input.expectedHeadShas.length || heads.some((head, index) => head.headSha !== input.expectedHeadShas?.[index]))
  ) {
    return { ok: false, error: "not-in-review", message: "the code task's heads moved before the parallel AI review started" };
  }
  const organizationId = organizationIdSchema.parse(code.organizationId);
  const projectId = projectIdSchema.parse(code.projectId);
  const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };
  const rounds = await reviewRoundsInTx(tx, projectId, deps.adapters.codeHost.capabilities);
  // A member's ask runs even when the project's automatic AI review switch is off.
  const asked = input.askedBy !== undefined;
  if (!(asked || rounds.aiReview)) {
    // Switched off since: the task goes on cleanly.
    const priorReady = (await tx.reviewRun.count({ where: { codeTaskId: code.id, state: { in: ["ready", "posted"] } } })) > 0;
    if (code.subState === "ai_review") {
      await moveTaskInTx(moveDeps, code, { type: "ai_review_failed", hasPriorReadyRun: priorReady });
    }
    await tx.task.update({ where: { id: code.id }, data: { reviewPipelineState: priorReady ? "awaiting_human" : "none" } });
    return { ok: false, error: "ai-review-off", message: "the project's AI review is off" };
  }
  if ((await tx.reviewRun.findUnique({ where: { codeTaskId_round: { codeTaskId: code.id, round: input.round } }, select: { id: true } })) !== null) {
    return { ok: false, error: "already-started", message: "this review round was started already" };
  }
  if (!sameHeads(heads, await reviewableTaskReposInTx(tx, code.id))) {
    return { ok: false, error: "head-moved", message: "a branch or PR head moved while the review read it" };
  }
  if (heads.length === 0) {
    return { ok: false, error: "not-in-review", message: "the code task has no reviewable branch or PR" };
  }
  // ADR 0058 as amended 2026-11-21 (the maintainer's "all yes"): a review run again because the last
  // run never posted (a head moved under it) is one of the task's review rounds. Past their cap, the
  // new head gets no automatic review, and the task needs its driver, as at any round cap.
  const limits = deps.limits ?? DEFAULT_ROUND_LIMITS;
  const previous = asked ? null : await tx.reviewRun.findFirst({ where: { codeTaskId: code.id }, orderBy: { round: "desc" }, select: { state: true, endReason: true } });
  if (previous !== null && isRerunOf(previous)) {
    const counters = await roundCountersInTx(tx, code.id);
    if (reviewRerunAllowed(counters, limits).kind === "capped") {
      await reviewRerunCappedInTx(deps, tx, code, limits);
      deps.logger?.info("review.capped", { codeTaskId: code.id, round: input.round, reviewRounds: counters.reviewRounds, limit: limits.reviewRounds });
      return { ok: false, error: "round-cap", message: "the AI review has run its review rounds since a person last acted" };
    }
    await tx.task.update({ where: { id: code.id }, data: { ...countReviewRerun(counters) } });
  }
  const now = deps.clock.now();
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { organizationId: true, defaultReviewProfileId: true } });
  const ticket = code.ticketId === null ? null : await tx.ticket.findUnique({ where: { id: code.ticketId }, select: { key: true, title: true, description: true } });
  // Which review this is since a person last acted: the first, then one per findings round or
  // rerun (each counted above, or by its round), of the most the review rounds' cap lets run. An
  // asked-for review is the code task's round, with no limit: the cap is automatic review's.
  const reviewRounds = (await roundCountersInTx(tx, code.id)).reviewRounds;
  const prompt = reviewPrompt({
    ticket: ticket === null ? { key: "", title: code.title, description: code.prompt } : { key: ticket.key, title: ticket.title, description: ticket.description },
    acceptanceCriteria: await acceptedCriteriaInTx(tx, code.ticketId),
    pullRequests,
    round: asked ? { number: input.round, of: null } : { number: reviewRounds + 1, of: Math.max(limits.reviewRounds, reviewRounds) + 1 },
  });

  // The one review task: made the first time, reopened every round after, each round on the
  // project's review profile as it is then (the review loop's 2026-12-09 bug 8).
  let review = await tx.task.findFirst({ where: { reviewOfTaskId: code.id, kind: "review" }, orderBy: { createdAt: "asc" } });
  const created = review === null;
  const profileId = (await reviewProfileInTx(tx, project, code.agentProfileId)) ?? (await ensureBuiltInKindProfilesInTx(tx, organizationId)).review;
  const payer =
    input.askedBy ??
    (code.driverMemberId !== null
      ? memberIdSchema.parse(code.driverMemberId)
      : code.creatorMemberId !== null
        ? memberIdSchema.parse(code.creatorMemberId)
        : null);
  const subscription = await subscriptionStartInTx(tx, {
    organizationId,
    projectId,
    profileId,
    payer,
    pinId: null,
    now,
  });
  if (!subscription.ok) {
    await onWithoutReviewInTx(deps, tx, code.id, `ostra couldn't start the AI review: ${subscription.message}`);
    return { ok: false, error: "not-in-review", message: subscription.message };
  }
  if (review === null) {
    review = await tx.task.create({
      data: {
        organizationId,
        projectId,
        kind: "review",
        source: "prompt",
        title: `Review: ${code.title}`.slice(0, 200),
        prompt,
        branchName: reviewBranchName(code.branchName),
        state: "queued",
        reviewOfTaskId: code.id,
        origin: "pr_review",
        driverMemberId: code.driverMemberId,
        creatorMemberId: code.creatorMemberId ?? subscription.paid?.payer ?? null,
        agentProfileId: profileId,
        effort: code.effort,
      },
    });
  } else {
    // Void earlier running/submitted runs first so reopening reviewTask never looks like a failure.
    await tx.reviewRun.updateMany({ where: { reviewTaskId: review.id, state: { in: ["running", "submitted"] } }, data: { state: "failed", endReason: "superseded" } });
    // Reopened: the old session and its grant end, so the round runs in a box of its own again. The
    // runner holding the old box is told to stop it (suspicion S3), not left to its lease's fence.
    const reviewTask = mapTask(review);
    const sessions = await tx.session.findMany({ where: { taskId: review.id, state: { in: ["starting", "running", "waiting", "idle"] } } });
    await stopReviewSessionsInTx(deps, tx, review.id, now, { leasedOnly: true });
    for (const old of sessions) {
      await moveSessionInTx(moveDeps, old, { type: "stop" });
      await endSessionTimersInTx(deps, tx, { organizationId, taskId: reviewTask.id, sessionId: sessionIdSchema.parse(old.id) });
    }
    await tx.lease.updateMany({ where: { taskId: review.id, state: "active" }, data: { state: "ended", endedAt: new Date(now), endReason: "superseded" } });
    // Its earlier round's items (a stalled review, a question) mean nothing to this one (bug 5).
    await closeItemsOfEndedTaskInTx(deps, tx, review.id, { at: new Date(now), byMemberId: null });
    const reopened = await moveTaskInTx(moveDeps, reviewTask, { type: "reopen" });
    if (!reopened && reviewTask.state !== "queued") {
      // Still running an earlier round (it never handed in): that round is void, and this one starts over.
      await moveTaskInTx(moveDeps, reviewTask, { type: "stop", reason: "requested" });
      await moveTaskInTx(moveDeps, mapTask(await tx.task.findUniqueOrThrow({ where: { id: review.id } })), { type: "reopen" });
    }
    review = await tx.task.update({
      where: { id: review.id },
      data: {
        prompt,
        queuedAt: null,
        agentProfileId: profileId,
        effort: code.effort,
        creatorMemberId: review.creatorMemberId ?? code.creatorMemberId ?? subscription.paid?.payer ?? null,
      },
    });
  }
  await tx.task.update({ where: { id: code.id }, data: { reviewPipelineState: "ai_reviewing" } });
  const reviewTaskId = taskIdSchema.parse(review.id);
  // The review task's repos: the code task's reviewable repos, each at its head.
  for (const head of heads) {
    const codeRepo = await tx.taskRepo.findFirstOrThrow({ where: { taskId: code.id, repoId: head.repoId }, select: { baseBranch: true } });
    await tx.taskRepo.upsert({
      where: { taskId_repoId: { taskId: reviewTaskId, repoId: head.repoId } },
      create: { organizationId, projectId, taskId: reviewTaskId, repoId: head.repoId, branchName: review.branchName, baseBranch: codeRepo.baseBranch, headSha: head.headSha },
      update: { headSha: head.headSha },
    });
  }
  const session = await tx.session.create({
    data: {
      organizationId,
      projectId,
      taskId: reviewTaskId,
      agentProfileId: review.agentProfileId,
      origin: "new",
      state: "starting",
      ...(subscription.paid === null
        ? {}
        : {
            paidByMemberId: subscription.paid.payer,
            claudeSubscriptionId: subscription.paid.subscriptionId,
            subscriptionModel: subscription.paid.model,
          }),
    },
    select: { id: true },
  });
  const sessionId = sessionIdSchema.parse(session.id);
  // The round's first message, credited as every automatic message is: a code task nobody drives
  // (one Linear or an automation started) still gets it, so a resumed box reads the round's prompt.
  // An asked-for review's is the asking member's, while they're still active.
  const asker = input.askedBy === undefined ? null : await tx.member.findFirst({ where: { id: input.askedBy, organizationId, state: "active" }, select: { id: true } });
  const memberId = asker === null ? await automaticMessageMemberInTx(tx, code) : memberIdSchema.parse(asker.id);
  if (memberId !== null) {
    await appendServerEvent(tx, {
      organizationId,
      projectId,
      taskId: reviewTaskId,
      sessionId,
      at: now,
      event: { kind: "user.message", memberId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: prompt.slice(0, runnerLimits.steerTextMaxChars), delivery: "immediate" },
    });
  }
  const run = await tx.reviewRun.create({
    data: { organizationId, projectId, codeTaskId: code.id, reviewTaskId, round: input.round, heads: heads.map((head) => ({ ...head })), state: "running", askedByMemberId: input.askedBy ?? null },
    select: { id: true },
  });
  const reviewRunId = reviewRunIdSchema.parse(run.id);

  // The dispatch, through the budget gate as an automatic round; the review task's own spend cap
  // holds in its spec. The review task's turns aren't the coding agent's automatic turns (Q224).
  const gate = await checkBudget(tx, {
    organizationId,
    projectId,
    modelId: await sessionModelIdInTx(tx, organizationId, { agentProfileId: review.agentProfileId }),
    origin: "automatic-round",
    now,
    payment: { taskId: reviewTaskId, profileId: review.agentProfileId },
  });
  const leaseEpoch = leaseEpochSchema.parse(review.leaseEpoch + 1);
  if (gate.kind === "held") {
    await holdTurnInTx(deps, tx, { organizationId, projectId, taskId: reviewTaskId, sessionId, held: gate, pendingMessageSeq: null, now, queued: true });
  } else {
    await deps.jobs.enqueueInTx(tx, "task.dispatch", { organizationId, taskId: reviewTaskId, sessionId, leaseEpoch });
  }
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: reviewTaskId });
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: code.id });
  deps.logger?.info("review.started", { codeTaskId: code.id, reviewTaskId, reviewRunId, round: input.round, repos: heads.length, created, held: gate.kind === "held", asked });
  return { ok: true, reviewRunId, reviewTaskId, created, held: gate.kind === "held" };
};

// ---------- POST /runner/v1/tasks/:taskId/review ----------

export type SubmitReviewResult = UseCaseResult<
  {
    readonly reviewRunId: ReviewRunId;
    /**
     * Milestone 10 (F-151): the round's review was handed in before and its code task is still at
     * the run's heads, so this hand-in changed nothing and the first one stands.
     */
    readonly already?: true;
    /** F-184: `submit_review` updated the active review run during human-AI discussion (`revision: true`). */
    readonly revised?: true;
  },
  "wrong-kind" | "invalid" | "limit-reached" | "not-in-review"
>;

const NOT_IN_REVIEW = { ok: false, error: "not-in-review", message: "This review round is over: nothing waits for a review now." } as const;

/** Whether each of the run's repos is still the code task's, at the head the run reviewed. */
const atRunHeadsInTx = async (tx: Tx, codeTaskId: string, heads: readonly ReviewHead[]): Promise<boolean> => {
  if (heads.length === 0) {
    return false;
  }
  const rows = await tx.taskRepo.findMany({
    where: { taskId: codeTaskId, repoId: { in: heads.map((head) => head.repoId) } },
    select: { repoId: true, state: true, headSha: true, prNumber: true },
  });
  return heads.every((head) =>
    rows.some(
      (row) =>
        row.repoId === head.repoId &&
        row.headSha === head.headSha &&
        (row.state === "pr_open" ? row.prNumber : null) === (head.prNumber ?? null),
    ),
  );
};

/**
 * The `submit_review` tool's endpoint (F-100, F-184): a review task's findings, in the review
 * task's lock.
 * - Initial round (`run.state === "running"` and `code.subState === "ai_review"`): writes findings
 *   (`blocking` default `disposition = "fix"`, `nit` default `"open"`), moves `ReviewRun.state =
 *   "ready"`, appends a `review_ai` `ReviewMessage`, moves `codeTask` to `in_review/awaiting_human`
 *   with `reviewPipelineState = "awaiting_human"`, and rests `reviewTask` (`done` + immediate box
 *   release). Never auto-posts to GitHub or auto-enqueues `round.start`.
 * - Conversational revision (`run.state === "ready" | "posted" | "submitted"` with `revision: true`):
 *   reconciles findings in place while preserving human dispositions on matching findings (within
 *   `FOUND_AGAIN_LINES`), marks omitted earlier open findings `resolved`, adds newly reported ones,
 *   updates summary/counts, appends a `review_ai` `ReviewMessage`, and settles cleanly.
 * - Repeat hand-in without `revision: true` returns `already: true` idempotently.
 */
export const submitReview = async (
  deps: Pick<Ports, "jobs" | "notices" | "clock"> & { readonly tx: Tx; readonly findingsMax?: number; readonly logger?: Logger | undefined },
  input: { readonly organizationId: OrganizationId; readonly reviewTaskId: TaskId; readonly review: ReviewRequestBody },
): Promise<SubmitReviewResult> => {
  const { tx } = deps;
  const peek = await tx.task.findFirst({
    where: { id: input.reviewTaskId, organizationId: input.organizationId },
    select: { id: true, kind: true, reviewOfTaskId: true },
  });
  if (peek?.kind !== "review" || peek.reviewOfTaskId === null) {
    return { ok: false, error: "wrong-kind", message: "Only a review task hands in a review." };
  }
  // Always lock codeTask BEFORE reviewTask to match replyToReview / sendReviewFixes / completeReview and avoid deadlocks.
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${peek.reviewOfTaskId} FOR UPDATE`;
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${peek.id} FOR UPDATE`;
  const taskRow = await tx.task.findFirst({ where: { id: input.reviewTaskId, organizationId: input.organizationId } });
  if (taskRow?.kind !== "review" || taskRow.reviewOfTaskId === null) {
    return { ok: false, error: "wrong-kind", message: "Only a review task hands in a review." };
  }
  const run = await tx.reviewRun.findFirst({
    where: { reviewTaskId: taskRow.id },
    orderBy: { round: "desc" },
    select: { id: true, round: true, state: true, heads: true, codeTaskId: true, blocking: true, nits: true, askedByMemberId: true },
  });
  const codeRow = run === null ? null : await tx.task.findUnique({ where: { id: run.codeTaskId } });
  if (run === null || codeRow?.state !== "in_review") {
    return NOT_IN_REVIEW;
  }
  const handedIn = run.state === "ready" || run.state === "submitted" || run.state === "posted";
  const revision = input.review.revision === true;
  if (!handedIn && (run.state !== "running" || (codeRow.subState !== "ai_review" && codeRow.subState !== "ci_running"))) {
    return NOT_IN_REVIEW;
  }
  const heads = reviewHeadsSchema.safeParse(run.heads);
  if ((handedIn || codeRow.subState === "ci_running") && !(heads.success && (await atRunHeadsInTx(tx, run.codeTaskId, heads.data)))) {
    return NOT_IN_REVIEW;
  }
  const max = Math.min(deps.findingsMax ?? REVIEW_FINDINGS_MAX, REVIEW_FINDINGS_MAX);
  if (input.review.findings.length > max) {
    return { ok: false, error: "limit-reached", message: `A review has at most ${String(max)} findings: keep the ones that matter most.` };
  }
  const repos = new Set(heads.success ? heads.data.map((head) => head.repoId) : []);
  if (input.review.findings.some((finding) => !repos.has(finding.repoId))) {
    return { ok: false, error: "invalid", message: "Each finding names one of the reviewed repositories." };
  }
  const organizationId = organizationIdSchema.parse(input.organizationId);
  const projectId = projectIdSchema.parse(taskRow.projectId);
  const reviewRunId = reviewRunIdSchema.parse(run.id);
  const reviewTaskId = taskIdSchema.parse(taskRow.id);
  const codeTaskId = taskIdSchema.parse(run.codeTaskId);
  const now = deps.clock.now();

  if (handedIn && !revision) {
    // A repeat: the round's review stands as first handed in, and only the review task's log hears of it.
    const session = await tx.session.findFirst({ where: { taskId: taskRow.id }, orderBy: { startedAt: "desc" }, select: { id: true } });
    if (session !== null) {
      await appendServerEvent(tx, {
        organizationId,
        projectId,
        taskId: reviewTaskId,
        sessionId: sessionIdSchema.parse(session.id),
        at: now,
        event: { kind: "review.submitted", reviewRunId, blocking: run.blocking, nits: run.nits, repeat: true },
      });
    }
    await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: reviewTaskId });
    deps.logger?.info("review.submitted", { reviewTaskId, reviewRunId, blocking: run.blocking, nits: run.nits, repeat: true });
    return { ok: true, reviewRunId, already: true };
  }

  const taskRepos = await tx.taskRepo.findMany({ where: { taskId: codeTaskId, repoId: { in: [...repos] } }, select: { id: true, repoId: true } });
  const repoOf = new Map(taskRepos.map((row) => [row.repoId, row.id]));
  const blocking = input.review.findings.filter((finding) => finding.severity === "blocking").length;
  const nits = input.review.findings.length - blocking;
  // Milestone 8 (F-121, ticket 15): a finding's screenshots, checked against the review task's own
  // attachments; an ID that isn't one of them is left off the finding, which is kept.
  const named = [...new Set(input.review.findings.flatMap((finding) => finding.attachmentIds ?? []))];
  const known =
    named.length === 0
      ? new Set<string>()
      : new Set((await tx.taskAttachment.findMany({ where: { taskId: taskRow.id, organizationId, attachmentId: { in: named } }, select: { attachmentId: true } })).map((row) => row.attachmentId));
  const attachmentsOf = (ids: readonly string[] | undefined): string[] => [...new Set(ids ?? [])].filter((id) => known.has(id)).slice(0, runnerLimits.findingAttachmentsMax);
  const dropped = named.filter((id) => !known.has(id)).length;
  if (dropped > 0) {
    deps.logger?.info("review.attachments-dropped", { reviewTaskId: taskRow.id, dropped });
  }

  const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };

  if (handedIn && revision) {
    const existing = await tx.finding.findMany({
      where: { reviewRunId: run.id, state: "open" },
      select: { id: true, taskRepoId: true, path: true, line: true, side: true, title: true, disposition: true, addressedInRound: true },
    });
    const matchedIds = new Set<string>();

    let targetReviewRunId = reviewRunId;
    if (run.state === "posted") {
      // Preserve the posted ReviewRun intact on GitHub and create a fresh ready ReviewRun for the revised round.
      const maxRound = (await tx.reviewRun.aggregate({ where: { codeTaskId }, _max: { round: true } }))._max.round ?? run.round;
      const createdRun = await tx.reviewRun.create({
        data: {
          organizationId,
          projectId,
          codeTaskId,
          reviewTaskId,
          round: maxRound + 1,
          heads: heads.success ? heads.data.map((head) => ({ ...head })) : [],
          state: "ready",
          askedByMemberId: run.askedByMemberId,
          summary: input.review.summary,
          blocking,
          nits,
        },
        select: { id: true },
      });
      targetReviewRunId = reviewRunIdSchema.parse(createdRun.id);
      for (const finding of input.review.findings) {
        const taskRepoId = repoOf.get(finding.repoId);
        if (taskRepoId === undefined) continue;
        const match = existing.find(
          (one) =>
            !matchedIds.has(one.id) &&
            one.taskRepoId === taskRepoId &&
            one.path === finding.path &&
            one.side === finding.side &&
            titleKey(one.title) === titleKey(finding.title) &&
            Math.abs(one.line - finding.line) <= FOUND_AGAIN_LINES,
        );
        if (match !== undefined) {
          matchedIds.add(match.id);
          await tx.finding.update({
            where: { id: match.id },
            data: { state: "superseded", resolvedInRunId: targetReviewRunId },
          });
        }
        await tx.finding.create({
          data: {
            organizationId,
            projectId,
            reviewRunId: targetReviewRunId,
            taskRepoId,
            path: finding.path,
            line: finding.line,
            side: finding.side,
            severity: finding.severity,
            disposition: match !== undefined ? match.disposition : finding.severity === "blocking" ? "fix" : "open",
            addressedInRound: match?.addressedInRound ?? null,
            title: finding.title,
            body: finding.body,
            suggestion: finding.suggestion,
            attachmentIds: attachmentsOf(finding.attachmentIds),
          },
        });
      }
      const omittedIds = existing.filter((one) => !matchedIds.has(one.id)).map((one) => one.id);
      if (omittedIds.length > 0) {
        await tx.finding.updateMany({ where: { id: { in: omittedIds } }, data: { state: "resolved", resolvedInRunId: targetReviewRunId } });
      }
    } else {
      for (const finding of input.review.findings) {
        const taskRepoId = repoOf.get(finding.repoId);
        if (taskRepoId === undefined) continue;
        const match = existing.find(
          (one) =>
            !matchedIds.has(one.id) &&
            one.taskRepoId === taskRepoId &&
            one.path === finding.path &&
            one.side === finding.side &&
            titleKey(one.title) === titleKey(finding.title) &&
            Math.abs(one.line - finding.line) <= FOUND_AGAIN_LINES,
        );
        if (match !== undefined) {
          matchedIds.add(match.id);
          await tx.finding.update({
            where: { id: match.id },
            data: {
              line: finding.line,
              severity: finding.severity,
              title: finding.title,
              body: finding.body,
              suggestion: finding.suggestion,
              attachmentIds: attachmentsOf(finding.attachmentIds),
            },
          });
        } else {
          await tx.finding.create({
            data: {
              organizationId,
              projectId,
              reviewRunId: run.id,
              taskRepoId,
              path: finding.path,
              line: finding.line,
              side: finding.side,
              severity: finding.severity,
              disposition: finding.severity === "blocking" ? "fix" : "open",
              title: finding.title,
              body: finding.body,
              suggestion: finding.suggestion,
              attachmentIds: attachmentsOf(finding.attachmentIds),
            },
          });
        }
      }
      const omittedIds = existing.filter((one) => !matchedIds.has(one.id)).map((one) => one.id);
      if (omittedIds.length > 0) {
        await tx.finding.updateMany({ where: { id: { in: omittedIds } }, data: { state: "resolved", resolvedInRunId: run.id } });
      }
      await tx.reviewRun.update({ where: { id: run.id }, data: { state: "ready", summary: input.review.summary, blocking, nits } });
    }

    await tx.reviewMessage.create({
      data: {
        organizationId,
        projectId,
        codeTaskId,
        reviewRunId: targetReviewRunId,
        authorKind: "review_ai",
        memberId: null,
        body: input.review.summary,
        clientMessageId: `revision:${targetReviewRunId}:${randomUUID()}`,
      },
    });
    if (codeRow.subState !== "awaiting_human" && codeRow.subState !== "ci_running") {
      const moved = await moveTaskInTx(moveDeps, mapTask(codeRow), { type: codeRow.subState === "ai_review" ? "ai_review_ready" : "review_reopened" });
      if (!moved && codeRow.reviewPipelineState === "completed") {
        await moveTaskInTx(moveDeps, mapTask(codeRow), { type: "review_reopened" });
      }
    }
    await tx.task.update({
      where: { id: codeTaskId },
      data: { reviewPipelineState: "awaiting_human", reviewCompletedAt: null, reviewCompletedByMemberId: null },
    });
    if (taskRow.state === "running") {
      await moveTaskInTx(moveDeps, mapTask(taskRow), { type: "findings_posted" });
      await releaseRestedReviewInTx(deps, tx, taskRow.id, now);
    }
    for (const tid of [taskRow.id, codeTaskId]) {
      const session = await tx.session.findFirst({ where: { taskId: tid }, orderBy: { startedAt: "desc" }, select: { id: true } });
      if (session !== null) {
        await appendServerEvent(tx, {
          organizationId,
          projectId,
          taskId: taskIdSchema.parse(tid),
          sessionId: sessionIdSchema.parse(session.id),
          at: now,
          event: { kind: "review.submitted", reviewRunId: targetReviewRunId, blocking, nits },
        });
      }
      await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: taskIdSchema.parse(tid) });
    }
    deps.logger?.info("review.revised", { reviewTaskId: taskRow.id, reviewRunId: targetReviewRunId, blocking, nits });
    return { ok: true, reviewRunId: targetReviewRunId, revised: true };
  }

  await tx.finding.createMany({
    data: input.review.findings.flatMap((finding) => {
      const taskRepoId = repoOf.get(finding.repoId);
      return taskRepoId === undefined
        ? []
        : [
            {
              organizationId,
              projectId,
              reviewRunId: run.id,
              taskRepoId,
              path: finding.path,
              line: finding.line,
              side: finding.side,
              severity: finding.severity,
              disposition: finding.severity === "blocking" ? ("fix" as const) : ("open" as const),
              title: finding.title,
              body: finding.body,
              suggestion: finding.suggestion,
              attachmentIds: attachmentsOf(finding.attachmentIds),
            },
          ];
    }),
  });
  // Settle earlier rounds' open findings against this new run.
  const earlierOpen = await tx.finding.findMany({
    where: { state: "open", reviewRun: { codeTaskId, round: { lt: run.round } } },
    select: { id: true, taskRepoId: true, path: true, line: true, side: true, title: true },
  });
  for (const earlier of earlierOpen) {
    const again = input.review.findings.some((incoming) => {
      const taskRepoId = repoOf.get(incoming.repoId);
      return (
        taskRepoId === earlier.taskRepoId &&
        incoming.path === earlier.path &&
        incoming.side === earlier.side &&
        titleKey(incoming.title) === titleKey(earlier.title) &&
        Math.abs(incoming.line - earlier.line) <= FOUND_AGAIN_LINES
      );
    });
    await tx.finding.update({
      where: { id: earlier.id },
      data: { state: again ? "superseded" : "resolved", resolvedInRunId: run.id },
    });
  }

  await tx.reviewRun.update({ where: { id: run.id }, data: { state: "ready", summary: input.review.summary, blocking, nits } });
  await tx.reviewMessage.create({
    data: {
      organizationId,
      projectId,
      codeTaskId,
      reviewRunId: run.id,
      authorKind: "review_ai",
      memberId: null,
      body: input.review.summary,
      clientMessageId: `submit:${reviewRunId}`,
    },
  });
  if (codeRow.subState !== "ci_running") {
    await moveTaskInTx(moveDeps, mapTask(codeRow), { type: "ai_review_ready" });
  }
  await tx.task.update({
    where: { id: codeTaskId },
    data: { reviewPipelineState: "awaiting_human", reviewCompletedAt: null, reviewCompletedByMemberId: null },
  });
  for (const tid of [taskRow.id, codeTaskId]) {
    const session = await tx.session.findFirst({ where: { taskId: tid }, orderBy: { startedAt: "desc" }, select: { id: true } });
    if (session !== null) {
      await appendServerEvent(tx, {
        organizationId,
        projectId,
        taskId: taskIdSchema.parse(tid),
        sessionId: sessionIdSchema.parse(session.id),
        at: now,
        event: { kind: "review.submitted", reviewRunId, blocking, nits },
      });
    }
    await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: taskIdSchema.parse(tid) });
  }
  await moveTaskInTx(moveDeps, mapTask(taskRow), { type: "findings_posted" });
  await releaseRestedReviewInTx(deps, tx, taskRow.id, now);
  deps.logger?.info("review.submitted", { reviewTaskId: taskRow.id, reviewRunId, blocking, nits });
  return { ok: true, reviewRunId };
};

// ---------- review.post ----------

export type PostReviewResult = UseCaseResult<
  { readonly url: string; readonly lineComments: number; readonly inBody: number; readonly done: boolean },
  "not-found" | "already-posted" | "head-moved" | "post-failed"
>;

const findingOf = (row: { readonly path: string; readonly line: number; readonly side: "new" | "old"; readonly severity: "blocking" | "nit"; readonly title: string; readonly body: string; readonly suggestion: string | null }, repoId: RepoId): Finding => ({
  repoId,
  path: row.path,
  line: row.line,
  side: row.side,
  severity: row.severity,
  title: row.title,
  body: row.body,
  suggestion: row.suggestion,
});

/**
 * `review.post`: one comment-type review for one PR of a review run, at the reviewed head. A 422
 * on one line comment (its line left the diff) moves it into the body and tries once more; a
 * review refused again with line comments goes once more with every finding in its body. When
 * the run's every PR has its review, the run is posted, the review task is done, earlier runs'
 * findings are marked, and the code task moves: blocking findings ask for a findings round,
 * none sends it on to its reviewer. A post that can't succeed ends the round (`failPostInTx`).
 */
export const postReview = async (
  deps: ReviewDeps,
  input: { readonly organizationId: OrganizationId; readonly reviewRunId: ReviewRunId; readonly repoId: RepoId },
  options: ReviewJobTry = {},
): Promise<PostReviewResult> => {
  const { db } = deps;
  const run = await db.reviewRun.findFirst({ where: { id: input.reviewRunId, organizationId: input.organizationId } });
  if (run === null || (run.state !== "ready" && run.state !== "submitted" && run.state !== "posted")) {
    return { ok: false, error: "not-found", message: "no ready or submitted review run" };
  }
  const head = reviewHeadsSchema.safeParse(run.heads).data?.find((one) => one.repoId === input.repoId);
  const taskRepo = await db.taskRepo.findFirst({ where: { taskId: run.codeTaskId, repoId: input.repoId }, select: { id: true, headSha: true, prNumber: true } });
  if (head === undefined || taskRepo === null || head.prNumber === null || head.prNumber === undefined) {
    return { ok: false, error: "not-found", message: "the run has no open PR for this repo" };
  }
  const prNumber = head.prNumber;
  const rows = await db.finding.findMany({ where: { reviewRunId: run.id, taskRepoId: taskRepo.id }, orderBy: { createdAt: "asc" } });
  const postedBefore = await db.event.count({
    where: { taskId: run.codeTaskId, kind: "review.posted", AND: [{ payload: { path: ["reviewRunId"], equals: run.id } }, { payload: { path: ["repoId"], equals: input.repoId } }] },
  });
  if (postedBefore > 0 || rows.some((row) => row.postedAs !== null)) {
    return { ok: false, error: "already-posted", message: "this PR's review was posted" };
  }
  if (taskRepo.headSha !== head.headSha) {
    // A person pushed while the review read the old head: the run is void, as
    // `failReviewOnHeadMoveInTx` leaves it, and its code task follows the new head's CI (bug 3).
    await db.$transaction((tx) => voidRunOnHeadMoveInTx(deps, tx, run.id));
    return { ok: false, error: "head-moved", message: "the PR's head moved since the review" };
  }
  // A failure the queue retries, or the round's end when a retry would fail the same or this was
  // the queue's last try (the review loop's 2026-12-09 bug 2).
  const cantPost = async (why: string, lasting: boolean): Promise<PostReviewResult> => {
    if (!lasting && options.lastTry !== true) {
      throw new Error(`review.post: ${why}`);
    }
    await db.$transaction((tx) => failPostInTx(deps, tx, run.id, why));
    return { ok: false, error: "post-failed", message: `ostra couldn't post the AI review: ${why}` };
  };
  const access = await repoAccessFor(db, deps.adapters.secretStore, input.organizationId, input.repoId);
  if (!access.ok) {
    return cantPost(access.reason, false);
  }
  const { codeHost } = deps.adapters;
  const lines = await codeHost.diffLines(access.access, prNumber);
  if (!lines.ok) {
    return cantPost(`the code host couldn't read the PR's diff (${lines.error.code})`, refusalLasts(lines.error.code));
  }
  const findings = rows.map((row) => findingOf(row, input.repoId));
  const placed = placeFindings(findings, lines.value);
  let comments: (ReviewLineComment & { readonly findingIndex: number })[] = [...placed.lineComments];
  let inBody = [...placed.inBody];
  const post = () =>
    codeHost.createReview(access.access, prNumber, {
      commitId: head.headSha,
      body: reviewBody({ summary: run.summary ?? "", findings, inBody }),
      event: "COMMENT",
      comments: comments.map((comment) => ({ path: comment.path, line: comment.line, side: comment.side, body: comment.body })),
    });
  let posted = await post();
  if (!posted.ok && posted.error.code === "line-outside-diff") {
    // GitHub refused one line comment: that finding goes in the body, and the review once more.
    const refusedIndex = posted.error.commentIndex;
    const refused = comments[refusedIndex];
    if (refused !== undefined) {
      comments = comments.filter((_, index) => index !== refusedIndex);
      inBody = [...inBody, refused.findingIndex].sort((a, b) => a - b);
    }
    posted = await post();
  }
  if (!posted.ok && comments.length > 0 && refusalLasts(posted.error.code)) {
    // Refused again with its line comments (a diff read at another head than the review's, say):
    // every finding in the body, and the review once more.
    comments = [];
    inBody = findings.map((_, index) => index);
    posted = await post();
  }
  if (!posted.ok) {
    return cantPost(`the code host refused the review (${posted.error.code})`, refusalLasts(posted.error.code));
  }
  const url = posted.value.url;
  const onLine = new Set(comments.map((comment) => comment.findingIndex));
  const done = await db.$transaction(async (tx) => {
    // The code task's lock first, as every writer of a run's state takes it (a moved head, a new
    // round, the task leaving its review), then the run as it is now: a run voided while this post
    // was in flight stays void (the review loop's 2026-12-09 bug 7).
    await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${run.codeTaskId} FOR UPDATE`;
    const current = await tx.reviewRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } });
    for (const [index, row] of rows.entries()) {
      await tx.finding.update({ where: { id: row.id }, data: { postedAs: onLine.has(index) ? "line_comment" : "review_body" } });
    }
    const organizationId = organizationIdSchema.parse(input.organizationId);
    const projectId = projectIdSchema.parse(run.projectId);
    const reviewRunId = reviewRunIdSchema.parse(run.id);
    const prUrl = httpUrlSchema.safeParse(url);
    for (const taskId of [run.codeTaskId, run.reviewTaskId]) {
      if (taskId === null) continue;
      const session = await tx.session.findFirst({ where: { taskId }, orderBy: { startedAt: "desc" }, select: { id: true } });
      if (session !== null && prUrl.success) {
        await appendServerEvent(tx, {
          organizationId,
          projectId,
          taskId: taskIdSchema.parse(taskId),
          sessionId: sessionIdSchema.parse(session.id),
          at: deps.clock.now(),
          event: { kind: "review.posted", reviewRunId, repoId: input.repoId, prNumber, url: prUrl.data },
        });
      }
    }
    if (current.state !== "submitted" && current.state !== "ready") {
      // On the PR, as the events say; the run, its review task and its code task stay as they are.
      deps.logger?.info("review.posted-after-void", { reviewRunId: run.id, repoId: input.repoId, state: current.state });
      return false;
    }
    await settleEarlierFindingsInTx(tx, { id: run.id, codeTaskId: run.codeTaskId, round: run.round }, taskRepo.id, lines.value);
    return finishRunIfPostedInTx(deps, tx, run.id, input.repoId);
  });
  deps.logger?.info("review.posted", { reviewRunId: run.id, repoId: input.repoId, prNumber, lineComments: comments.length, inBody: inBody.length, done });
  return { ok: true, url, lineComments: comments.length, inBody: inBody.length, done };
};

/**
 * A review whose post can't succeed: its run ends `failed` (`post_failed`), its review task rests,
 * and its code task, still in its AI review, goes on to its reviewers, their item saying why (bug
 * 2). A run voided or posted meanwhile is left as it is. In the code task's lock.
 */
const failPostInTx = async (deps: ReviewDeps, tx: Tx, reviewRunId: string, why: string): Promise<void> => {
  const run = await tx.reviewRun.findUniqueOrThrow({ where: { id: reviewRunId }, select: { codeTaskId: true, reviewTaskId: true, round: true } });
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${run.codeTaskId} FOR UPDATE`;
  const ended = await tx.reviewRun.updateMany({ where: { id: reviewRunId, state: "submitted" }, data: { state: "failed", endReason: "post_failed" } });
  if (ended.count === 0) {
    return;
  }
  if (run.reviewTaskId !== null) {
    await restReviewTaskInTx({ tx, notices: deps.notices, jobs: deps.jobs, outbox: deps.outbox, ...(deps.logger === undefined ? {} : { logger: deps.logger }) }, run.reviewTaskId, deps.clock.now());
  }
  const moved = await onWithoutReviewInTx(deps, tx, run.codeTaskId, `ostra couldn't post round ${String(run.round)}'s AI review: ${why}. The PR goes on to its reviewers without it.`);
  deps.logger?.warn("review.post-failed", { reviewRunId, codeTaskId: run.codeTaskId, moved });
};

/** How many lines apart a later round's finding may be and still be the same one (bug 6). */
const FOUND_AGAIN_LINES = 10;

/** A finding's title as two rounds compare it: its case and spacing aside. */
const titleKey = (title: string): string => title.trim().replace(/\s+/gu, " ").toLowerCase();

/**
 * One repo's earlier open findings, once this run's review of that repo is on its PR, judged
 * against that repo's own diff at the reviewed head (the review loop's 2026-12-09 bug 6): one this
 * run reported again (the same file, side and title, at most `FOUND_AGAIN_LINES` away) is
 * superseded by the new copy, which stays open; one whose line left the diff is outdated; any
 * other wasn't reported again, and is resolved by this run.
 */
const settleEarlierFindingsInTx = async (
  tx: Tx,
  run: { readonly id: string; readonly codeTaskId: string; readonly round: number },
  taskRepoId: string,
  diff: readonly DiffFileLines[],
): Promise<void> => {
  const current = await tx.finding.findMany({ where: { reviewRunId: run.id, taskRepoId }, select: { path: true, line: true, side: true, title: true } });
  const earlier = await tx.finding.findMany({
    where: { state: "open", taskRepoId, reviewRun: { codeTaskId: run.codeTaskId, round: { lt: run.round } } },
    select: { id: true, path: true, line: true, side: true, title: true },
  });
  const files = new Map(diff.map((file) => [file.path, file]));
  for (const finding of earlier) {
    const again = current.some(
      (one) => one.path === finding.path && one.side === finding.side && titleKey(one.title) === titleKey(finding.title) && Math.abs(one.line - finding.line) <= FOUND_AGAIN_LINES,
    );
    const file = files.get(finding.path);
    const ranges = file === undefined ? [] : finding.side === "new" ? file.new : file.old;
    const inDiff = ranges.some((range) => finding.line >= range.start && finding.line <= range.end);
    const state = again ? "superseded" : inDiff ? "resolved" : "outdated";
    await tx.finding.update({ where: { id: finding.id }, data: { state, resolvedInRunId: run.id } });
  }
};

/**
 * When every repo of the run has its review: the run is posted, the review task done, and the
 * code task moves on. Each repo's earlier findings were settled by its own post.
 */
const finishRunIfPostedInTx = async (deps: ReviewDeps, tx: Tx, reviewRunId: string, repoId: RepoId): Promise<boolean> => {
  const run = await tx.reviewRun.findUniqueOrThrow({ where: { id: reviewRunId } });
  const heads = reviewHeadsSchema.safeParse(run.heads).data ?? [];
  const posted = await tx.event.findMany({ where: { taskId: run.codeTaskId, kind: "review.posted", payload: { path: ["reviewRunId"], equals: run.id } }, select: { payload: true } });
  const postedRepos = new Set(posted.flatMap((event) => {
    const parsed = z.looseObject({ repoId: z.string() }).safeParse(event.payload);
    return parsed.success ? [parsed.data.repoId] : [];
  }));
  postedRepos.add(repoId);
  const prHeads = heads.filter((head) => head.prNumber !== null && head.prNumber !== undefined);
  if (!prHeads.every((head) => postedRepos.has(head.repoId)) || (run.state !== "submitted" && run.state !== "ready")) {
    return false;
  }
  const wasSubmitted = run.state === "submitted";
  const now = deps.clock.now();
  await tx.reviewRun.update({ where: { id: run.id }, data: { state: "posted", postedAt: new Date(now) } });
  const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };
  if (run.reviewTaskId !== null) {
    const reviewTask = await tx.task.findUniqueOrThrow({ where: { id: run.reviewTaskId } });
    if (reviewTask.state === "running") {
      await moveTaskInTx(moveDeps, mapTask(reviewTask), { type: "findings_posted" });
      await releaseRestedReviewInTx(deps, tx, run.reviewTaskId, now);
    }
  }
  if (!wasSubmitted) {
    // Explicit publish from "ready" leaves codeTask's separated review pipeline state intact.
    await deps.notices.emitInTx(tx, {
      organizationId: organizationIdSchema.parse(run.organizationId),
      projectId: projectIdSchema.parse(run.projectId),
      entity: "task",
      entityId: taskIdSchema.parse(run.codeTaskId),
    });
    return true;
  }
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${run.codeTaskId} FOR UPDATE`;
  const code = mapTask(await tx.task.findUniqueOrThrow({ where: { id: run.codeTaskId } }));
  const organizationId = organizationIdSchema.parse(run.organizationId);
  if (run.blocking > 0) {
    await deps.jobs.enqueueInTx(tx, "round.start", { organizationId, taskId: code.id, kind: "findings", causeRef: run.id });
  } else {
    await moveTaskInTx(moveDeps, code, { type: "ai_review_done", blocking: false, capReached: false });
  }
  return true;
};

// ---------- a head that moves during the review ----------

/**
 * A submitted run whose PR's head moved under it without voiding it (its review read the PR while
 * a head was recorded): void now, in the code task's lock. A code task still in its AI review goes
 * back to "CI running" on the new heads and evaluates their CI again; out of it, the review task
 * waiting for this post rests.
 */
const voidRunOnHeadMoveInTx = async (deps: ReviewDeps, tx: Tx, reviewRunId: string): Promise<void> => {
  const run = await tx.reviewRun.findUniqueOrThrow({ where: { id: reviewRunId }, select: { codeTaskId: true, reviewTaskId: true, organizationId: true } });
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${run.codeTaskId} FOR UPDATE`;
  const voided = await tx.reviewRun.updateMany({ where: { id: reviewRunId, state: "submitted" }, data: { state: "failed", endReason: "head_moved" } });
  if (voided.count === 0) {
    return;
  }
  const code = mapTask(await tx.task.findUniqueOrThrow({ where: { id: run.codeTaskId } }));
  const moveDeps = { tx, notices: deps.notices, jobs: deps.jobs, outbox: deps.outbox, ...(deps.logger === undefined ? {} : { logger: deps.logger }) };
  if (code.kind === "code" && code.state === "in_review" && code.subState === "ai_review") {
    const rounds = await reviewRoundsInTx(tx, code.projectId, deps.adapters.codeHost.capabilities);
    await moveTaskInTx(moveDeps, code, { type: "head_moved", rounds });
    await enterReviewLoopInTx(deps, tx, organizationIdSchema.parse(run.organizationId), code.id);
  } else if (run.reviewTaskId !== null) {
    await restReviewTaskInTx(moveDeps, run.reviewTaskId, deps.clock.now());
  }
  deps.logger?.info("review.head-moved", { taskId: code.id, reviewRunId, at: "post" });
};

/**
 * A PR's head moved (a person pushed) while the code task's AI review read the old one: the
 * running or submitted run is void (`failed`), and the code task goes back to "CI running" on the
 * new head, whose `ci.evaluate` the caller sends. With no run yet (`review.start` still reading the
 * PR), the review about to start is of the old head: the code task goes back all the same, so CI
 * on the new head is waited for (bug 3). In the task's lock, in the caller's transaction.
 */
export const failReviewOnHeadMoveInTx = async (
  deps: Pick<ReviewDeps, "jobs" | "notices" | "adapters" | "logger">,
  tx: Tx,
  input: { readonly taskId: TaskId; readonly repoId: RepoId; readonly headSha: string },
): Promise<boolean> => {
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${input.taskId} FOR UPDATE`;
  const codeRow = await tx.task.findUniqueOrThrow({ where: { id: input.taskId } });
  const code = mapTask(codeRow);
  if (code.kind !== "code" || code.state !== "in_review" || (code.subState !== "ai_review" && code.subState !== "ci_running")) {
    return false;
  }
  const runs = await tx.reviewRun.findMany({ where: { codeTaskId: code.id, state: { in: ["running", "submitted"] } }, select: { id: true, heads: true, reviewTaskId: true } });
  const atNewHead = runs.some((run) => (reviewHeadsSchema.safeParse(run.heads).data ?? []).some((head) => head.repoId === input.repoId && head.headSha === input.headSha));
  if (atNewHead) {
    return false;
  }
  const moved = runs.filter((run) => (reviewHeadsSchema.safeParse(run.heads).data ?? []).some((head) => head.repoId === input.repoId && head.headSha !== input.headSha));
  if (code.subState === "ci_running") {
    if (moved.length === 0) {
      return false;
    }
    await tx.reviewRun.updateMany({ where: { id: { in: moved.map((run) => run.id) } }, data: { state: "failed", endReason: "head_moved" } });
    const reviewTaskId = moved.find((run) => run.reviewTaskId !== null)?.reviewTaskId ?? null;
    if (reviewTaskId !== null) {
      await restReviewTaskInTx({ tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) }, reviewTaskId, Date.now());
    }
    if (codeRow.reviewPipelineState === "ai_reviewing") {
      const hasPriorReady = (await tx.reviewRun.count({ where: { codeTaskId: code.id, state: { in: ["ready", "posted"] } } })) > 0;
      await tx.task.update({ where: { id: code.id }, data: { reviewPipelineState: hasPriorReady ? "awaiting_human" : "none" } });
    }
    deps.logger?.info("review.head-moved", { taskId: code.id, repoId: input.repoId, failedRuns: moved.length });
    return true;
  }
  await tx.reviewRun.updateMany({ where: { id: { in: moved.map((run) => run.id) } }, data: { state: "failed", endReason: "head_moved" } });
  const rounds = await reviewRoundsInTx(tx, code.projectId, deps.adapters.codeHost.capabilities);
  await moveTaskInTx({ tx, notices: deps.notices, jobs: deps.jobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) }, code, { type: "head_moved", rounds });
  deps.logger?.info("review.head-moved", { taskId: code.id, repoId: input.repoId, failedRuns: moved.length });
  return true;
};

// ---------- "Remember this" on a finding (F-111) ----------

export type RememberFindingResult = UseCaseResult<{ readonly proposalId: string }, "forbidden" | "not-found" | "secret-found" | "invalid-input">;

/** "Remember this" on a finding: milestone 4's proposal path, with the finding as its source (`ai_finding`). */
export const rememberFinding = async (
  deps: NotesDeps,
  scope: MemberScope,
  input: { readonly findingId: FindingId; readonly kind?: MemoryKind; readonly title?: string; readonly body?: string },
): Promise<RememberFindingResult> => {
  const finding = await deps.db.finding.findFirst({
    where: { id: input.findingId, organizationId: scope.organizationId },
    select: { id: true, projectId: true, title: true, body: true, reviewRun: { select: { codeTaskId: true } } },
  });
  if (finding === null) {
    return { ok: false, error: "not-found", message: "No such finding" };
  }
  const taskId = taskIdSchema.parse(finding.reviewRun.codeTaskId);
  const draft = rememberThis({
    source: { kind: "ai_finding", findingId: findingIdSchema.parse(finding.id), body: `${finding.title}\n\n${finding.body}` },
    projectId: projectIdSchema.parse(finding.projectId),
    taskId,
    memberId: scope.memberId,
  });
  if ("error" in draft) {
    return { ok: false, error: "invalid-input", message: "The finding has no text to remember" };
  }
  const result = await proposeRememberThis(deps, scope, {
    taskId,
    source: { kind: "ai_finding", findingId: findingIdSchema.parse(finding.id), body: finding.body },
    title: input.title ?? draft.title,
    body: input.body ?? draft.body,
    kind: input.kind ?? draft.kind,
  });
  if (!result.ok) {
    return result.error === "secret-found" ? { ok: false, error: "secret-found", message: result.message } : { ok: false, error: result.error, message: result.message };
  }
  return { ok: true, proposalId: result.proposalId };
};
