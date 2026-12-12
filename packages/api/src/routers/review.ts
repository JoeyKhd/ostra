import {
  acceptedCriteriaOfTicketInTx,
  agentDisplayName,
  aiReviewAskFactsInTx,
  aiReviewAskRefusal,
  CI_FAILING_CONCLUSIONS,
  ciLogEntriesSchema,
  ciLogFileName,
  completeReview,
  diffCommentsForMember,
  ensureBuiltInKindProfilesInTx,
  isFailingCheck,
  isHeadsStale,
  latestCheckRunsInTx,
  profilesForMember,
  publishReviewToGithub,
  recordPersonActionInTx,
  rememberFinding,
  reopenReviewPipeline,
  replyToReview,
  requestAiReview,
  reviewHeadsSchema,
  reviewProfileInTx,
  roundKindFromDb,
  sendCiFixes,
  sendReviewFixes,
  setAiReview,
  setFindingDisposition,
  taskDiffs,
} from "@ostra/domain";
import type { MemberScope } from "@ostra/domain";
import {
  blobIdSchema,
  clientMessageIdSchema,
  findingIdSchema,
  memberIdSchema,
  memoryKindSchema,
  projectIdSchema,
  repoIdSchema,
  reviewMessageIdSchema,
  reviewRunIdSchema,
  runnerLimits,
  taskIdSchema,
  taskRepoIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type { FindingId, MemberId, OrganizationId } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { Context } from "../trpc/context.ts";
import { loadProjectAccess, memberProcedure, projectProcedure, router, taskProcedure, unwrap } from "../trpc/init.ts";
import { loadAgentProfileView } from "./agent-profile-view.ts";
import { initialsOf, startModelName } from "./agent-profiles.ts";
import { diffFileViews } from "./diff.ts";
import { attachmentViewsOf } from "./task-attachments.ts";
import { loadApprovalsAndPlan } from "./task-m3.ts";

// F-102, F-100, F-101, F-035, F-105, F-111 (milestone 6's ticket 28; spec section 4): the review
// screen of a code task, its rounds, and a project's "Review" settings.
//
// - `review.screen`: per PR, its diff (milestone 3's compare, cached by head) with its files, the
//   findings of every review run on it with their state, its CI and its reviewers; the ticket with
//   its acceptance criteria (the applied refine draft's, else the ticket's text); the round line.
// - `review.fixThis`: a finding becomes the member's draft line comment on its line (milestone 3),
//   so "Send to agent" sends it with the rest as one prompt. `review.rememberFinding`: a memory
//   proposal from the finding (ticket 17's `rememberFinding`).
// - `tasks.rounds`: each round with its cause and its state, a held one with its reason.
// - `projects.reviewSettings` and `projects.setAiReview`: the switch is a project admin's; the
//   round limits are the install's, shown here and changed nowhere in the panel.
//
// Findings, reviews and logs hold the repo's code and people's words: they go to members of the
// project and never to a log line. Nothing here approves or merges a PR.

const taskInput = z.strictObject({ taskId: taskIdSchema });

type MemberContext = Context & { readonly scope: MemberScope };

const nameMap = async (ctx: Context, organizationId: OrganizationId, ids: readonly (string | null)[]): Promise<ReadonlyMap<string, string>> => {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) {
    return new Map();
  }
  const rows = await ctx.deps.db.member.findMany({ where: { organizationId, id: { in: wanted } }, select: { id: true, user: { select: { name: true } } } });
  return new Map(rows.map((row) => [row.id, row.user.name]));
};

const person = (names: ReadonlyMap<string, string>, id: string | null): { readonly memberId: MemberId; readonly name: string } | null =>
  id === null ? null : { memberId: memberIdSchema.parse(id), name: names.get(id) ?? "A former member" };

/** A CI run's checks as `ci.evaluate` stores them: the name, the conclusion and the check's ID. */
const storedChecksSchema = z.array(z.looseObject({ name: z.string(), conclusion: z.string().nullable().optional() }));

const checksOf = (stored: unknown): readonly { readonly name: string; readonly conclusion: string | null }[] => {
  const parsed = storedChecksSchema.safeParse(stored);
  return parsed.success ? parsed.data.map((check) => ({ name: check.name, conclusion: check.conclusion ?? null })) : [];
};

/** A finding's attachments as the review stored them (a JSON array of the runner's IDs); one that doesn't read names none. */
const findingAttachmentIdsSchema = z.array(z.string()).max(runnerLimits.findingAttachmentsMax).catch([]);

/** The round limits as the install sets them: the panel shows them and changes none. */
const limitsOf = (ctx: Context) => ctx.deps.settings.team.roundLimits;

/** A finding inside a project the member may open, with its code task and the head it was found on; else `NOT_FOUND`. */
const loadFinding = async (ctx: MemberContext, findingId: FindingId) => {
  const finding = await ctx.deps.db.finding.findFirst({
    where: { id: findingId, organizationId: ctx.scope.organizationId },
    select: {
      id: true,
      projectId: true,
      taskRepoId: true,
      path: true,
      line: true,
      side: true,
      title: true,
      body: true,
      suggestion: true,
      reviewRun: { select: { codeTaskId: true, heads: true } },
      taskRepo: { select: { repoId: true } },
    },
  });
  if (finding === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such finding" });
  }
  try {
    await loadProjectAccess(ctx.deps.db, ctx.scope, projectIdSchema.parse(finding.projectId), "read");
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND") {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such finding" });
    }
    throw error;
  }
  return finding;
};

/** Helper for finding-level checks before disposition/remember actions. */

export const reviewRouter = router({
  /** The review screen of a code task: its PRs, their findings, CI and reviewers, the ticket, the round line. */
  screen: taskProcedure("read", taskInput).query(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;
    const task = await db.task.findFirst({
      where: { id: input.taskId, organizationId },
      select: { id: true, kind: true, title: true, state: true, subState: true, ticketId: true, ciRounds: true, reviewRounds: true, automaticTurns: true, project: { select: { aiReview: true } } },
    });
    if (task?.kind !== "code") {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such code task" });
    }
    const [repos, diffsResult, runs, ticket, criteria] = await Promise.all([
      db.taskRepo.findMany({
        where: { taskId: task.id, organizationId, prNumber: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { id: true, repoId: true, prNumber: true, prUrl: true, prTitle: true, headSha: true, state: true, branchName: true, baseBranch: true, repo: { select: { fullName: true } } },
      }),
      taskDiffs({ db, jobs: ports.jobs }, ctx.scope, { taskId: ctx.task.taskId }),
      db.reviewRun.findMany({ where: { organizationId, codeTaskId: task.id }, orderBy: { round: "asc" }, select: { id: true, round: true, state: true, summary: true, blocking: true, nits: true, postedAt: true, heads: true } }),
      task.ticketId === null ? Promise.resolve(null) : db.ticket.findFirst({ where: { id: task.ticketId, organizationId }, select: { key: true, title: true, url: true, description: true } }),
      acceptedCriteriaOfTicketInTx(db, task.ticketId),
    ]);
    const diffs = unwrap(diffsResult, { "not-found": "NOT_FOUND" });
    const repoIds = repos.map((repo) => repo.id);
    const [ciRuns, findings, reviewers] = await Promise.all([
      repoIds.length === 0
        ? Promise.resolve([])
        : db.ciRun.findMany({ where: { organizationId, taskRepoId: { in: repoIds } }, select: { taskRepoId: true, headSha: true, state: true, checks: true, firstSeenAt: true, completedAt: true } }),
      repoIds.length === 0
        ? Promise.resolve([])
        : db.finding.findMany({
            where: { organizationId, taskRepoId: { in: repoIds } },
            orderBy: [{ createdAt: "asc" }],
            select: {
              id: true,
              taskRepoId: true,
              path: true,
              line: true,
              side: true,
              severity: true,
              title: true,
              body: true,
              suggestion: true,
              postedAs: true,
              state: true,
              resolvedInRunId: true,
              attachmentIds: true,
              reviewRun: { select: { id: true, round: true, state: true, reviewTaskId: true } },
            },
          }),
      repoIds.length === 0
        ? Promise.resolve([])
        : db.taskReviewer.findMany({
            where: { organizationId, taskRepoId: { in: repoIds } },
            orderBy: [{ updatedAt: "asc" }],
            select: { taskRepoId: true, githubUserId: true, login: true, teamSlug: true, memberId: true, source: true, lastReviewState: true },
          }),
    ]);
    // Milestone 8 (F-121, ticket 16): each finding's screenshots, the review task's own, in the same project.
    const attachmentIdsOf = (finding: { readonly attachmentIds: unknown }): readonly string[] => findingAttachmentIdsSchema.parse(finding.attachmentIds);
    const reviewTaskIds = [...new Set(findings.flatMap((finding) => (finding.reviewRun.reviewTaskId === null || attachmentIdsOf(finding).length === 0 ? [] : [taskIdSchema.parse(finding.reviewRun.reviewTaskId)])))];
    const [names, findingAttachments] = await Promise.all([
      nameMap(ctx, organizationId, reviewers.map((reviewer) => reviewer.memberId)),
      attachmentViewsOf(db, organizationId, reviewTaskIds, [...new Set(findings.flatMap(attachmentIdsOf))]),
    ]);
    const attachmentsOfFinding = (finding: { readonly attachmentIds: unknown; readonly reviewRun: { readonly reviewTaskId: string | null } }) =>
      attachmentIdsOf(finding).flatMap((id) => findingAttachments.filter((attachment) => attachment.taskId === finding.reviewRun.reviewTaskId && attachment.attachmentId === id));
    const limits = limitsOf(ctx);
    return {
      taskId: ctx.task.taskId,
      title: task.title,
      state: task.state,
      subState: task.subState,
      /**
       * Whether the screen shows the AI review's part: the project's automatic review is on, or a
       * review ran on the task (one a member asked for, 2026-12-09, shows as any round's does).
       */
      aiReview: task.project.aiReview || runs.length > 0,
      ticket:
        ticket === null
          ? null
          : {
              key: ticketKeySchema.parse(ticket.key),
              title: ticket.title,
              url: ticket.url,
              /** The applied refine draft's criteria; `null` when none was applied, and the ticket's text holds them. */
              acceptanceCriteria: criteria,
              criteriaFrom: criteria === null ? ("ticket" as const) : ("draft" as const),
              description: ticket.description,
            },
      /** The round line: the sub-state, each kind's rounds used of its limit, the automatic turns since a person acted. */
      rounds: {
        subState: task.subState,
        ci: { used: task.ciRounds, limit: limits.ciRounds },
        review: { used: task.reviewRounds, limit: limits.reviewRounds },
        automaticTurns: { used: task.automaticTurns, limit: limits.automaticTurns },
      },
      reviewRuns: runs.map((run) => ({
        reviewRunId: reviewRunIdSchema.parse(run.id),
        round: run.round,
        state: run.state,
        summary: run.summary,
        blocking: run.blocking,
        nits: run.nits,
        postedAt: run.postedAt?.getTime() ?? null,
        /** Ticket 41: the head of each repo it reviews, so a running review says which head it's on. */
        heads: (reviewHeadsSchema.safeParse(run.heads).data ?? []).map((head) => ({ repoId: head.repoId, headSha: head.headSha })),
      })),
      prs: repos.map((repo) => {
        const entry = diffs.repos.find((candidate) => candidate.taskRepoId === repo.id);
        const diff = entry?.state === "ready" ? entry.diff : null;
        const files = diffFileViews(diff);
        const prFindings = findings.filter((finding) => finding.taskRepoId === repo.id);
        const ci = ciRuns.find((run) => run.taskRepoId === repo.id && run.headSha === repo.headSha) ?? null;
        return {
          taskRepoId: taskRepoIdSchema.parse(repo.id),
          repoId: repoIdSchema.parse(repo.repoId),
          repo: repo.repo.fullName,
          prNumber: repo.prNumber,
          prUrl: repo.prUrl,
          prTitle: repo.prTitle,
          branch: repo.branchName,
          base: repo.baseBranch,
          headSha: repo.headSha,
          state: repo.state,
          ci: ci === null ? null : { state: ci.state, checks: checksOf(ci.checks), completedAt: ci.completedAt?.getTime() ?? null },
          /** `ready`, `loading` (the head's diff is being fetched) or `no-head`. */
          diffState: entry?.state ?? "no-head",
          hostUrl: diff?.hostUrl ?? null,
          /** The changed files in path order, each with its open findings' count: the screen's file tree. */
          fileTree: [...files]
            .sort((one, other) => one.path.localeCompare(other.path))
            .map((file) => ({ path: file.path, status: file.status, additions: file.additions, deletions: file.deletions, openFindings: prFindings.filter((finding) => finding.path === file.path && finding.state === "open").length })),
          files,
          findings: prFindings.map((finding) => ({
            findingId: findingIdSchema.parse(finding.id),
            reviewRunId: reviewRunIdSchema.parse(finding.reviewRun.id),
            round: finding.reviewRun.round,
            path: finding.path,
            line: finding.line,
            side: finding.side,
            severity: finding.severity,
            title: finding.title,
            body: finding.body,
            suggestion: finding.suggestion,
            /** Where the review put it: a line comment, or the review's body (off the diff). */
            postedAs: finding.postedAs,
            state: finding.state,
            /**
             * Ticket 41: the round of the review run that found it resolved (`Resolved in round {n}`),
             * or reported it again (2026-12-09, F-102: `Found again in round {n}`).
             */
            resolvedInRound: finding.state === "resolved" || finding.state === "superseded" ? (runs.find((run) => run.id === finding.resolvedInRunId)?.round ?? null) : null,
            /** Milestone 8 (F-121): the review task's screenshots or recordings that show it, in the order it named them. */
            attachments: attachmentsOfFinding(finding),
          })),
          reviewers: reviewers
            .filter((reviewer) => reviewer.taskRepoId === repo.id)
            .map((reviewer) => ({
              login: reviewer.login,
              team: reviewer.teamSlug,
              /** The member the GitHub user is linked to; `null` for a team or an unlinked user. */
              member: person(names, reviewer.memberId),
              source: reviewer.source,
              state: reviewer.lastReviewState,
            })),
        };
      }),
    };
  }),

  /**
   * "Fix this": marks any open finding (inline diff or off-diff) with `disposition = "fix"` in Postgres
   * so "Send fixes" batches it back to the coding agent (F-184, ADR 0081).
   */
  fixThis: memberProcedure.input(z.strictObject({ findingId: findingIdSchema })).mutation(async ({ ctx, input }) => {
    const finding = await loadFinding(ctx, input.findingId);
    const taskId = taskIdSchema.parse(finding.reviewRun.codeTaskId);
    const result = await setFindingDisposition({ db: ctx.deps.db, notices: ctx.deps.ports.notices }, ctx.scope, {
      findingId: input.findingId,
      disposition: "fix",
    });
    const updated = unwrap(result, { "not-found": "NOT_FOUND", "not-open": "CONFLICT" });
    await ctx.deps.db.$transaction((tx) => recordPersonActionInTx(tx, taskId, new Date(ctx.deps.ports.clock.now())));
    return { findingId: updated.findingId, taskId, disposition: updated.disposition };
  }),

  /** "Remember this" on a finding: a memory proposal sourced by the finding, for the project's admins to decide. */
  rememberFinding: memberProcedure
    .input(z.strictObject({ findingId: findingIdSchema, kind: memoryKindSchema.optional(), title: z.string().trim().min(1).max(200).optional(), body: z.string().trim().min(1).max(8000).optional() }))
    .mutation(async ({ ctx, input }) => {
      await loadFinding(ctx, input.findingId);
      const result = await rememberFinding(
        { db: ctx.deps.db, audit: ctx.deps.ports.audit, clock: ctx.deps.ports.clock, adapters: { secretStore: ctx.deps.ports.adapters.secretStore } },
        ctx.scope,
        { findingId: input.findingId, ...(input.kind === undefined ? {} : { kind: input.kind }), ...(input.title === undefined ? {} : { title: input.title }), ...(input.body === undefined ? {} : { body: input.body }) },
      );
      const proposed = unwrap(result, { forbidden: "FORBIDDEN", "not-found": "NOT_FOUND", "secret-found": "BAD_REQUEST", "invalid-input": "BAD_REQUEST" });
      return { proposalId: proposed.proposalId };
    }),

  /**
   * F-184 (ADR 0081): the full Review Pipeline state for a code task, covering PR-backed and PR-less
   * branch reviews, multi-round runs, conversational review messages, finding dispositions, draft
   * diff comments, and any pending interventions on the underlying review task.
   */
  pipeline: taskProcedure("read", z.strictObject({ taskId: taskIdSchema, round: z.number().int().positive().optional() })).query(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;
    const task = await db.task.findFirst({
      where: { id: input.taskId, organizationId },
      select: {
        id: true,
        kind: true,
        title: true,
        state: true,
        subState: true,
        needsYouReason: true,
        ticketId: true,
        agentProfileId: true,
        ciRounds: true,
        reviewRounds: true,
        automaticTurns: true,
        reviewPipelineState: true,
        reviewCompletedAt: true,
        reviewCompletedByMemberId: true,
        project: { select: { aiReview: true, defaultReviewProfileId: true } },
      },
    });
    if (task?.kind !== "code") {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such code task" });
    }
    const [allRepos, diffsResult, runs, reviewMessages, reviewTask, draftDiffComments, askFacts, resolvedReviewProfileId, ticket, criteria] = await Promise.all([
      db.taskRepo.findMany({
        where: { taskId: task.id, organizationId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          repoId: true,
          prNumber: true,
          prUrl: true,
          prTitle: true,
          headSha: true,
          state: true,
          ahead: true,
          branchName: true,
          baseBranch: true,
          repo: { select: { fullName: true } },
        },
      }),
      taskDiffs({ db, jobs: ports.jobs }, ctx.scope, { taskId: ctx.task.taskId }),
      db.reviewRun.findMany({
        where: { organizationId, codeTaskId: task.id },
        orderBy: { round: "asc" },
        select: { id: true, round: true, state: true, summary: true, blocking: true, nits: true, createdAt: true, postedAt: true, askedByMemberId: true, heads: true },
      }),
      db.reviewMessage.findMany({
        where: { organizationId, codeTaskId: task.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, codeTaskId: true, reviewRunId: true, authorKind: true, findingId: true, memberId: true, body: true, meta: true, createdAt: true },
      }),
      db.task.findFirst({
        where: { organizationId, reviewOfTaskId: task.id, kind: "review" },
        orderBy: { createdAt: "asc" },
        select: { id: true, state: true, planState: true },
      }),
      diffCommentsForMember(db, ctx.scope, { taskId: ctx.task.taskId }),
      aiReviewAskFactsInTx(db, ports.adapters.codeHost.capabilities, {
        id: task.id,
        state: task.state,
        subState: task.subState,
        needsYouReason: task.needsYouReason,
      }),
      reviewProfileInTx(db, { organizationId, defaultReviewProfileId: task.project.defaultReviewProfileId }, task.agentProfileId),
      task.ticketId === null ? Promise.resolve(null) : db.ticket.findFirst({ where: { id: task.ticketId, organizationId }, select: { key: true, title: true, url: true, description: true } }),
      acceptedCriteriaOfTicketInTx(db, task.ticketId),
    ]);
    const diffs = unwrap(diffsResult, { "not-found": "NOT_FOUND" });
    const allRepoIds = allRepos.map((repo) => repo.id);
    const [ciRuns, findings, reviewers, initialReviewProfile, reviewTaskAnswerable, heldTurns, latestChecks, runningChecksCount] = await Promise.all([
      allRepoIds.length === 0
        ? Promise.resolve([])
        : db.ciRun.findMany({ where: { organizationId, taskRepoId: { in: allRepoIds } }, select: { taskRepoId: true, headSha: true, state: true, checks: true, firstSeenAt: true, completedAt: true } }),
      allRepoIds.length === 0
        ? Promise.resolve([])
        : db.finding.findMany({
            where: { organizationId, taskRepoId: { in: allRepoIds } },
            orderBy: [{ createdAt: "asc" }],
            select: {
              id: true,
              taskRepoId: true,
              path: true,
              line: true,
              side: true,
              severity: true,
              title: true,
              body: true,
              suggestion: true,
              postedAs: true,
              state: true,
              disposition: true,
              addressedInRound: true,
              resolvedInRunId: true,
              attachmentIds: true,
              reviewRun: { select: { id: true, round: true, state: true, reviewTaskId: true } },
            },
          }),
      allRepoIds.length === 0
        ? Promise.resolve([])
        : db.taskReviewer.findMany({
            where: { organizationId, taskRepoId: { in: allRepoIds } },
            orderBy: [{ updatedAt: "asc" }],
            select: { taskRepoId: true, githubUserId: true, login: true, teamSlug: true, memberId: true, source: true, lastReviewState: true },
          }),
      loadAgentProfileView(db, organizationId, resolvedReviewProfileId),
      reviewTask === null ? Promise.resolve(null) : loadApprovalsAndPlan(ctx.deps, { id: reviewTask.id, organizationId, planState: reviewTask.planState }),
      reviewTask === null
        ? Promise.resolve([])
        : db.heldTurn.findMany({ where: { taskId: reviewTask.id, organizationId, releasedAt: null }, orderBy: { heldAt: "asc" }, select: { id: true, origin: true, heldAt: true } }),
      latestCheckRunsInTx(db, ctx.task.taskId),
      db.checkRun.count({ where: { organizationId, taskId: task.id, status: "running" } }),
    ]);

    const visibleRepos = allRepos.filter(
      (repo) =>
        repo.prNumber !== null ||
        repo.state === "pr_open" ||
        repo.state === "branch_pushed" ||
        repo.ahead === true ||
        repo.headSha !== null ||
        findings.some((finding) => finding.taskRepoId === repo.id),
    );
    const memberIdsToName = [
      task.reviewCompletedByMemberId,
      ...reviewers.map((reviewer) => reviewer.memberId),
      ...runs.map((run) => run.askedByMemberId),
      ...reviewMessages.map((msg) => msg.memberId),
    ];
    const attachmentIdsOf = (finding: { readonly attachmentIds: unknown }): readonly string[] => findingAttachmentIdsSchema.parse(finding.attachmentIds);
    const reviewTaskIds = [...new Set(findings.flatMap((finding) => (finding.reviewRun.reviewTaskId === null || attachmentIdsOf(finding).length === 0 ? [] : [taskIdSchema.parse(finding.reviewRun.reviewTaskId)])))];
    const [names, findingAttachments, reviewProfile] = await Promise.all([
      nameMap(ctx, organizationId, memberIdsToName),
      attachmentViewsOf(db, organizationId, reviewTaskIds, [...new Set(findings.flatMap(attachmentIdsOf))]),
      initialReviewProfile !== null
        ? Promise.resolve(initialReviewProfile)
        : (async () => {
            await db.$transaction((tx) => ensureBuiltInKindProfilesInTx(tx, organizationId));
            const refreshedProfileId = await reviewProfileInTx(db, { organizationId, defaultReviewProfileId: task.project.defaultReviewProfileId }, task.agentProfileId);
            return loadAgentProfileView(db, organizationId, refreshedProfileId);
          })(),
    ]);
    const attachmentsOfFinding = (finding: { readonly attachmentIds: unknown; readonly reviewRun: { readonly reviewTaskId: string | null } }) =>
      attachmentIdsOf(finding).flatMap((id) => findingAttachments.filter((attachment) => attachment.taskId === finding.reviewRun.reviewTaskId && attachment.attachmentId === id));

    const latestRun = runs.at(-1) ?? null;
    const requestedRound = input.round !== undefined && runs.some((run) => run.round === input.round) ? input.round : null;
    const selectedRound = requestedRound ?? latestRun?.round ?? null;
    const headsStale =
      latestRun === null
        ? false
        : isHeadsStale(
            latestRun.heads,
            allRepos.map((repo) => ({ ...repo, ahead: repo.ahead === true })),
          );
    const askRefusal = aiReviewAskRefusal(askFacts, { allowWhileCiRunning: true });
    const effectiveRefusal = askRefusal ?? ((reviewProfile?.model ?? null) === null ? ("no-model" as const) : null);
    const caps = ports.adapters.codeHost.capabilities;
    const hasOpenPrs = allRepos.some((repo) => repo.state === "pr_open" && repo.prNumber !== null);
    const draftsByMember = (draftDiffComments ?? []).filter((comment) => comment.state === "draft" && comment.memberId === ctx.scope.memberId);
    const limits = limitsOf(ctx);

    const openFindings = findings.filter((finding) => finding.state === "open");
    const roundByRunId = new Map(runs.map((run) => [run.id, run.round] as const));

    return {
      taskId: ctx.task.taskId,
      title: task.title,
      state: task.state,
      subState: task.subState,
      pipelineState: task.reviewPipelineState,
      completedAt: task.reviewCompletedAt?.getTime() ?? null,
      completedBy: person(names, task.reviewCompletedByMemberId),
      reviewTaskId: reviewTask === null ? null : taskIdSchema.parse(reviewTask.id),
      reviewTaskState: reviewTask?.state ?? null,
      reviewTaskInterventions:
        reviewTask === null || reviewTaskAnswerable === null
          ? null
          : {
              approvals: reviewTaskAnswerable.approvals.filter((approval) => approval.state === "open"),
              questions: reviewTaskAnswerable.questions,
              heldTurns: heldTurns.map((heldTurn) => ({ id: heldTurn.id, origin: heldTurn.origin, heldAt: heldTurn.heldAt.getTime() })),
            },
      reviewProfile,
      aiReviewOn: task.project.aiReview,
      canRunAiReview: { allowed: effectiveRefusal === null, refusal: effectiveRefusal },
      canPublishToGithub: caps.reviewComments && hasOpenPrs,
      headsStale,
      runs: runs.map((run) => ({
        reviewRunId: reviewRunIdSchema.parse(run.id),
        round: run.round,
        state: run.state,
        summary: run.summary,
        blocking: run.blocking,
        nits: run.nits,
        createdAt: run.createdAt.getTime(),
        postedAt: run.postedAt?.getTime() ?? null,
        askedBy: person(names, run.askedByMemberId),
        heads: (reviewHeadsSchema.safeParse(run.heads).data ?? []).map((head) => ({
          repoId: head.repoId,
          prNumber: head.prNumber ?? null,
          baseSha: head.baseSha,
          headSha: head.headSha,
        })),
      })),
      selectedRound,
      messages: reviewMessages.map((msg) => {
        const author = person(names, msg.memberId);
        return {
          messageId: reviewMessageIdSchema.parse(msg.id),
          codeTaskId: taskIdSchema.parse(msg.codeTaskId),
          reviewRunId: msg.reviewRunId === null ? null : reviewRunIdSchema.parse(msg.reviewRunId),
          authorKind: msg.authorKind,
          findingId: msg.findingId === null ? null : findingIdSchema.parse(msg.findingId),
          member: author === null ? null : { memberId: author.memberId, name: author.name, initials: initialsOf(author.name) },
          body: msg.body,
          meta: msg.meta,
          createdAt: msg.createdAt.getTime(),
        };
      }),
      prs: visibleRepos.map((repo) => {
        const entry = diffs.repos.find((candidate) => candidate.taskRepoId === repo.id);
        const diff = entry?.state === "ready" ? entry.diff : null;
        const files = diffFileViews(diff);
        const prFindings = findings.filter((finding) => finding.taskRepoId === repo.id);
        const ci = ciRuns.find((run) => run.taskRepoId === repo.id && run.headSha === repo.headSha) ?? null;
        return {
          taskRepoId: taskRepoIdSchema.parse(repo.id),
          repoId: repoIdSchema.parse(repo.repoId),
          repo: repo.repo.fullName,
          prNumber: repo.prNumber,
          prUrl: repo.prUrl,
          prTitle: repo.prTitle,
          branch: repo.branchName,
          base: repo.baseBranch,
          headSha: repo.headSha,
          state: repo.state,
          ci: ci === null ? null : { state: ci.state, checks: checksOf(ci.checks), completedAt: ci.completedAt?.getTime() ?? null },
          diffState: entry?.state ?? "no-head",
          hostUrl: diff?.hostUrl ?? null,
          fileTree: [...files]
            .sort((one, other) => one.path.localeCompare(other.path))
            .map((file) => ({ path: file.path, status: file.status, additions: file.additions, deletions: file.deletions, openFindings: prFindings.filter((finding) => finding.path === file.path && finding.state === "open").length })),
          files,
          findings: prFindings.map((finding) => ({
            findingId: findingIdSchema.parse(finding.id),
            reviewRunId: reviewRunIdSchema.parse(finding.reviewRun.id),
            round: finding.reviewRun.round,
            path: finding.path,
            line: finding.line,
            side: finding.side,
            severity: finding.severity,
            title: finding.title,
            body: finding.body,
            suggestion: finding.suggestion,
            postedAs: finding.postedAs,
            state: finding.state,
            disposition: finding.disposition,
            addressedInRound: finding.addressedInRound,
            resolvedInRound: finding.state === "resolved" || finding.state === "superseded" ? (finding.resolvedInRunId === null ? null : (roundByRunId.get(finding.resolvedInRunId) ?? null)) : null,
            attachments: attachmentsOfFinding(finding),
          })),
          draftComments: draftsByMember
            .filter((comment) => comment.taskRepoId === repo.id)
            .map((comment) => ({
              commentId: comment.commentId,
              path: comment.path,
              side: comment.side,
              line: comment.line,
              headSha: comment.headSha,
              body: comment.body,
              outdated: comment.outdated,
            })),
          reviewers: reviewers
            .filter((reviewer) => reviewer.taskRepoId === repo.id)
            .map((reviewer) => ({
              login: reviewer.login,
              team: reviewer.teamSlug,
              member: person(names, reviewer.memberId),
              source: reviewer.source,
              state: reviewer.lastReviewState,
            })),
        };
      }),
      ticket:
        ticket === null
          ? null
          : {
              key: ticketKeySchema.parse(ticket.key),
              title: ticket.title,
              url: ticket.url,
              acceptanceCriteria: criteria,
              criteriaFrom: criteria === null ? ("ticket" as const) : ("draft" as const),
              description: ticket.description,
            },
      rounds: {
        subState: task.subState,
        ci: { used: task.ciRounds, limit: limits.ciRounds },
        review: { used: task.reviewRounds, limit: limits.reviewRounds },
        automaticTurns: { used: task.automaticTurns, limit: limits.automaticTurns },
      },
      counts: {
        openBlocking: openFindings.filter((finding) => finding.severity === "blocking").length,
        openNits: openFindings.filter((finding) => finding.severity === "nit").length,
        selectedToFix: openFindings.filter((finding) => finding.disposition === "fix").length,
        dismissed: openFindings.filter((finding) => finding.disposition === "dismissed").length,
        resolved: findings.filter((finding) => finding.state === "resolved").length,
      },
      runnerChecks: {
        total: latestChecks.length + runningChecksCount,
        passed: latestChecks.filter((run) => run.status === "passed").length,
        failed: latestChecks.filter((run) => isFailingCheck(run.status)).length,
        running: runningChecksCount,
      },
    };
  }),

  /** Starts (or re-runs) an AI review run for a code task in review. */
  startRun: taskProcedure("read", taskInput).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await requestAiReview(
      { db, jobs: ports.jobs, notices: ports.notices, clock: ports.clock, adapters: ports.adapters },
      ctx.scope,
      { taskId: input.taskId, allowWhileCiRunning: true },
    );
    const asked = unwrap(result, {
      "not-found": "NOT_FOUND",
      unsupported: "PRECONDITION_FAILED",
      "no-open-pr": "CONFLICT",
      "not-in-review": "CONFLICT",
      "needs-you": "CONFLICT",
      "ci-running": "CONFLICT",
      "agent-working": "CONFLICT",
      "already-reviewing": "CONFLICT",
      "budget-reached": "PRECONDITION_FAILED",
    });
    return { round: asked.round };
  }),

  /** Sends a conversational member message to the read-only review agent in the Review tab. */
  sendMessage: taskProcedure(
    "read",
    z.strictObject({
      taskId: taskIdSchema,
      clientMessageId: clientMessageIdSchema.optional(),
      text: z.string().max(runnerLimits.steerTextMaxChars),
      findingId: findingIdSchema.nullable().optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await replyToReview(
      { db, jobs: ports.jobs, outbox: ports.outbox, notices: ports.notices, clock: ports.clock, logger: ctx.deps.logger },
      ctx.scope,
      {
        taskId: input.taskId,
        body: input.text,
        ...(input.findingId === undefined ? {} : { findingId: input.findingId }),
        ...(input.clientMessageId === undefined ? {} : { clientMessageId: input.clientMessageId }),
      },
    );
    const sent = unwrap(result, {
      "not-found": "NOT_FOUND",
      "invalid-input": "BAD_REQUEST",
      "not-in-review": "CONFLICT",
      "not-ready": "CONFLICT",
      "subscription-unavailable": "PRECONDITION_FAILED",
      "budget-reached": "PRECONDITION_FAILED",
    });
    return { messageId: reviewMessageIdSchema.parse(sent.messageId), already: sent.already === true };
  }),

  /** Updates a human disposition (`open | fix | dismissed`) on an open finding. */
  setFindingDisposition: memberProcedure
    .input(z.strictObject({ findingId: findingIdSchema, disposition: z.enum(["open", "fix", "dismissed"]) }))
    .mutation(async ({ ctx, input }) => {
      const result = await setFindingDisposition({ db: ctx.deps.db, notices: ctx.deps.ports.notices }, ctx.scope, input);
      const updated = unwrap(result, { "not-found": "NOT_FOUND", "not-open": "CONFLICT" });
      return { findingId: updated.findingId, disposition: updated.disposition };
    }),

  /** Batches selected findings, draft diff comments, and instructions to the coding agent. */
  sendFixes: taskProcedure(
    "read",
    z.strictObject({
      taskId: taskIdSchema,
      clientMessageId: clientMessageIdSchema.optional(),
      findingIds: z.array(findingIdSchema).optional(),
      instructions: z.string().max(runnerLimits.steerTextMaxChars).nullable().optional(),
      includeDraftDiffComments: z.boolean().optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await sendReviewFixes(
      { db, jobs: ports.jobs, outbox: ports.outbox, notices: ports.notices, clock: ports.clock, logger: ctx.deps.logger },
      ctx.scope,
      {
        taskId: input.taskId,
        ...(input.clientMessageId === undefined ? {} : { clientMessageId: input.clientMessageId }),
        ...(input.findingIds === undefined ? {} : { findingIds: input.findingIds }),
        ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
        ...(input.includeDraftDiffComments === undefined ? {} : { includeDraftDiffComments: input.includeDraftDiffComments }),
      },
    );
    const sent = unwrap(result, {
      "not-found": "NOT_FOUND",
      "nothing-to-fix": "BAD_REQUEST",
      "agent-working": "CONFLICT",
      "not-in-review": "CONFLICT",
      "profile-not-allowed": "FORBIDDEN",
      "budget-reached": "PRECONDITION_FAILED",
    });
    return { round: sent.round, sessionId: sent.sessionId, held: sent.held === true, already: sent.already === true };
  }),

  /** Sends failing GitHub CI checks (and stored log tails) back to the coding agent. */
  fixCi: taskProcedure(
    "read",
    z.strictObject({
      taskId: taskIdSchema,
      clientMessageId: clientMessageIdSchema.optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await sendCiFixes(
      { db, jobs: ports.jobs, outbox: ports.outbox, notices: ports.notices, clock: ports.clock, logger: ctx.deps.logger },
      ctx.scope,
      {
        taskId: input.taskId,
        ...(input.clientMessageId === undefined ? {} : { clientMessageId: input.clientMessageId }),
      },
    );
    const sent = unwrap(result, {
      "not-found": "NOT_FOUND",
      "nothing-to-fix": "BAD_REQUEST",
      "agent-working": "CONFLICT",
      "not-in-review": "CONFLICT",
      "profile-not-allowed": "FORBIDDEN",
      "budget-reached": "PRECONDITION_FAILED",
    });
    return { round: sent.round, sessionId: sent.sessionId, held: sent.held === true, already: sent.already === true };
  }),

  /** Marks the AI review pipeline complete and notifies downstream human reviewers / PR checks. */
  complete: taskProcedure("read", taskInput).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await completeReview({ db, jobs: ports.jobs, outbox: ports.outbox, notices: ports.notices, clock: ports.clock, logger: ctx.deps.logger }, ctx.scope, {
      taskId: input.taskId,
    });
    const done = unwrap(result, {
      "not-found": "NOT_FOUND",
      "not-in-review": "CONFLICT",
      "ai-review-running": "CONFLICT",
      "agent-working": "CONFLICT",
    });
    return { completedAt: done.completedAt.getTime() };
  }),

  /** Reopens a completed AI review pipeline back into human-AI discussion. */
  reopenPipeline: taskProcedure("read", taskInput).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await reopenReviewPipeline({ db, jobs: ports.jobs, notices: ports.notices, logger: ctx.deps.logger }, ctx.scope, { taskId: input.taskId });
    unwrap(result, { "not-found": "NOT_FOUND", "not-in-review": "CONFLICT", "no-review": "PRECONDITION_FAILED" });
    return { reopened: true as const };
  }),

  /** Explicitly publishes a ready AI review run to open GitHub pull requests. */
  publishToGithub: taskProcedure("read", z.strictObject({ taskId: taskIdSchema, reviewRunId: reviewRunIdSchema.optional() })).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await publishReviewToGithub(
      { db, jobs: ports.jobs, outbox: ports.outbox, notices: ports.notices, clock: ports.clock, logger: ctx.deps.logger, adapters: { codeHost: ports.adapters.codeHost } },
      ctx.scope,
      { taskId: input.taskId, ...(input.reviewRunId === undefined ? {} : { reviewRunId: input.reviewRunId }) },
    );
    const published = unwrap(result, {
      "not-found": "NOT_FOUND",
      unsupported: "PRECONDITION_FAILED",
      "not-ready": "CONFLICT",
      "no-open-pr": "PRECONDITION_FAILED",
      "head-moved": "CONFLICT",
    });
    return { reviewRunId: published.reviewRunId, enqueued: published.enqueued, already: published.already === true };
  }),
});

/** A held round's reason: the budget that holds its turn. */
type HeldReason = { readonly kind: "budget"; readonly scope: "organization" | "project" };

const cappedEventSchema = z.looseObject({ kind: z.literal("round.capped"), round: z.enum(["ci", "findings", "changes-requested"]), reason: z.enum(["rounds", "automatic-turns"]) });
/** A push the runner reported: the branch's (`refs/heads/...`), or the hidden ref's. */
const pushedEventSchema = z.looseObject({ kind: z.literal("git.pushed"), ref: z.string(), headSha: z.string() });
const changesAuditSchema = z.looseObject({ reviewId: z.union([z.string(), z.number()]) });

/** `tasks.rounds`: each round of the task, oldest first, with its cause and its state. */
export const taskRoundsProcedure = taskProcedure("read", taskInput).query(async ({ ctx, input }) => {
  const { db } = ctx.deps;
  const organizationId = ctx.scope.organizationId;
  const rounds = await db.taskRound.findMany({ where: { organizationId, taskId: input.taskId }, orderBy: [{ createdAt: "asc" }, { number: "asc" }] });
  const turnSessions = [...new Set(rounds.flatMap((round) => (round.state === "started" && round.turnId !== null ? [round.turnId] : [])))];
  const [ciRuns, findings, capped, held, changes, marks, turns] = await Promise.all([
    rounds.length === 0
      ? Promise.resolve([])
      : db.ciRun.findMany({
          where: { organizationId, taskRepo: { taskId: input.taskId } },
          orderBy: { firstSeenAt: "asc" },
          select: { headSha: true, state: true, checks: true, logBlobIds: true, firstSeenAt: true, taskRepo: { select: { repo: { select: { fullName: true } } } } },
        }),
    rounds.some((round) => round.kind === "findings")
      ? db.finding.findMany({ where: { organizationId, reviewRunId: { in: rounds.filter((round) => round.kind === "findings").map((round) => round.causeRef) } }, orderBy: { createdAt: "asc" }, select: { id: true, reviewRunId: true, path: true, line: true, severity: true, title: true } })
      : Promise.resolve([]),
    rounds.length === 0
      ? Promise.resolve([])
      : db.event.findMany({ where: { organizationId, taskId: input.taskId, kind: "round.capped" }, orderBy: { seq: "asc" }, select: { payload: true, occurredAt: true } }),
    rounds.length === 0
      ? Promise.resolve([])
      : db.heldTurn.findMany({
          where: { organizationId, taskId: input.taskId, origin: { in: ["automatic_round", "changes_requested"] } },
          orderBy: { heldAt: "asc" },
          select: { origin: true, budgetId: true, heldAt: true, releasedAt: true, budget: { select: { projectId: true } } },
        }),
    rounds.length === 0
      ? Promise.resolve([])
      : db.auditEntry.findMany({ where: { organizationId, entityId: input.taskId, action: "pr.changes-requested" }, select: { actorId: true, data: true } }),
    turnSessions.length === 0
      ? Promise.resolve([])
      : db.event.findMany({
          where: { organizationId, taskId: input.taskId, OR: [{ sessionId: { in: turnSessions }, kind: { in: ["turn.started", "session.saved", "session.ended"] } }, { kind: "git.pushed" }] },
          orderBy: { seq: "asc" },
          select: { seq: true, sessionId: true, kind: true, payload: true, createdAt: true },
        }),
    turnSessions.length === 0
      ? Promise.resolve([])
      : db.turn.findMany({ where: { organizationId, taskId: input.taskId, sessionId: { in: turnSessions } }, select: { sessionId: true, startSeq: true, endedAt: true } }),
  ]);
  const reviewers = changes.flatMap((entry) => {
    const data = changesAuditSchema.safeParse(entry.data);
    return data.success ? [{ reviewId: String(data.data.reviewId), memberId: entry.actorId }] : [];
  });
  // Ticket 41: each started round's turn, in the session it ran in (`TaskRound.turnId`), its end, and
  // the work saved after it (`session.saved`, or `session.ended` on a session's last turn) with the
  // branch heads pushed in between, so a turn that moved no branch says so.
  const branchPushes = marks.flatMap((mark) => {
    const pushed = pushedEventSchema.safeParse(mark.payload);
    return pushed.success && pushed.data.ref.startsWith("refs/heads/") ? [{ seq: mark.seq, headSha: pushed.data.headSha }] : [];
  });
  /** The round's turn, the first its session started after `since`, once it ended and its work was saved: when, and whether it moved a branch. */
  const turnOf = (sessionId: string, since: number): { readonly endedAt: number; readonly pushed: boolean } | null => {
    const start = marks.find((mark) => mark.kind === "turn.started" && mark.sessionId === sessionId && mark.createdAt.getTime() >= since);
    if (start === undefined) return null;
    const endedAt = turns.find((turn) => turn.sessionId === sessionId && turn.startSeq === start.seq)?.endedAt ?? null;
    const saved = marks.find((mark) => (mark.kind === "session.saved" || mark.kind === "session.ended") && mark.sessionId === sessionId && mark.seq > start.seq);
    if (endedAt === null || saved === undefined) return null;
    // The runner pushes the branch after every turn: only a head it didn't hold before the turn is a push.
    const before = new Set(branchPushes.filter((push) => push.seq < start.seq).map((push) => push.headSha));
    return { endedAt: endedAt.getTime(), pushed: branchPushes.some((push) => push.seq > start.seq && push.seq <= saved.seq && !before.has(push.headSha)) };
  };
  const released = held.filter((turn) => turn.releasedAt !== null);
  const raises =
    released.length === 0
      ? []
      : await db.auditEntry.findMany({ where: { organizationId, action: "budget.set", entityId: { in: released.map((turn) => turn.budgetId) } }, orderBy: { createdAt: "asc" }, select: { entityId: true, actorId: true, createdAt: true } });
  const names = await nameMap(ctx, organizationId, [...reviewers.map((reviewer) => reviewer.memberId), ...raises.map((raise) => raise.actorId)]);
  const raiserOf = (turn: (typeof held)[number]): string | null => {
    if (turn.releasedAt === null) return null;
    const releasedAt = turn.releasedAt.getTime();
    const raise = raises.find((one) => one.entityId === turn.budgetId && one.createdAt.getTime() >= turn.heldAt.getTime() && one.createdAt.getTime() <= releasedAt + 60_000);
    return raise === undefined ? null : (person(names, raise.actorId)?.name ?? null);
  };
  const cappedEvents = capped.flatMap((event) => {
    const parsed = cappedEventSchema.safeParse(event.payload);
    return parsed.success ? [{ ...parsed.data, at: event.occurredAt.getTime() }] : [];
  });
  return {
    limits: limitsOf(ctx),
    rounds: rounds.map((round) => {
      const kind = roundKindFromDb[round.kind];
      const cause = (() => {
        switch (round.kind) {
          case "ci": {
            const head = round.causeRef.split(".")[0] ?? "";
            const runs = ciRuns.filter((run) => run.headSha === head);
            return {
              kind: "ci" as const,
              headSha: head,
              failing: runs.flatMap((run) => {
                const logs = ciLogEntriesSchema.safeParse(run.logBlobIds);
                return checksOf(run.checks)
                  .filter((check) => check.conclusion !== null && CI_FAILING_CONCLUSIONS.has(check.conclusion))
                  .map((check) => {
                    const log = (logs.success ? logs.data : []).find((entry) => entry.name === check.name);
                    return { repo: run.taskRepo.repo.fullName, name: check.name, conclusion: check.conclusion, logFile: log === undefined ? null : ciLogFileName(blobIdSchema.parse(log.blobId)) };
                  });
              }),
            };
          }
          case "findings": {
            const sent = findings.filter((finding) => finding.reviewRunId === round.causeRef);
            return {
              kind: "findings" as const,
              reviewRunId: round.causeRef,
              /** The blocking findings the round sent to fix; the nits it listed only. */
              findings: sent.map((finding) => ({ findingId: findingIdSchema.parse(finding.id), title: finding.title, path: finding.path, line: finding.line, severity: finding.severity })),
            };
          }
          case "changes_requested": {
            const by = reviewers.find((reviewer) => reviewer.reviewId === round.causeRef);
            return { kind: "changes-requested" as const, reviewId: round.causeRef, by: person(names, by?.memberId ?? null) };
          }
          default:
            return round.kind satisfies never;
        }
      })();
      const createdAt = round.createdAt.getTime();
      const next = rounds.find((other) => other.createdAt.getTime() > createdAt)?.createdAt.getTime() ?? Number.POSITIVE_INFINITY;
      const cappedBy = round.state === "capped" ? (cappedEvents.filter((event) => event.round === kind).sort((one, other) => Math.abs(one.at - createdAt) - Math.abs(other.at - createdAt))[0] ?? null) : null;
      const origin = round.kind === "changes_requested" ? "changes_requested" : "automatic_round";
      const heldTurn = round.state === "held" ? (held.find((turn) => turn.origin === origin && turn.releasedAt === null) ?? null) : null;
      // The hold this round had, released or not: made with the round, before the next one.
      const hold = held.find((turn) => turn.origin === origin && turn.heldAt.getTime() >= createdAt - 5_000 && turn.heldAt.getTime() < next) ?? null;
      // What the round's turn pushed: the first head CI saw after the round, before the next one.
      const pushed = round.state === "started" ? (ciRuns.find((head) => head.firstSeenAt.getTime() > createdAt && head.firstSeenAt.getTime() < next) ?? null) : null;
      const heldReason: HeldReason | null = heldTurn === null ? null : { kind: "budget", scope: heldTurn.budget.projectId === null ? "organization" : "project" };
      // A held round's turn starts at its release; any other started round's, at the round.
      const turn = round.state === "started" && round.turnId !== null ? turnOf(round.turnId, hold?.releasedAt?.getTime() ?? createdAt) : null;
      return {
        kind,
        number: round.number,
        automatic: round.automatic,
        state: round.state,
        createdAt,
        cause,
        /** Why a capped round didn't start: its kind's rounds, the automatic turns, or the task's spend cap. */
        cappedReason: round.state === "capped" ? (cappedBy?.reason ?? ("spend-cap" as const)) : null,
        /** Why a held round waits: the budget holding its turn, until it's raised or the month turns. */
        heldReason,
        /** Ticket 41: the round's hold, while held or once released (when, and who raised the budget). */
        hold:
          hold === null
            ? null
            : {
                heldAt: hold.heldAt.getTime(),
                releasedAt: hold.releasedAt?.getTime() ?? null,
                scope: hold.budget.projectId === null ? ("organization" as const) : ("project" as const),
                releasedByName: raiserOf(hold),
              },
        /**
         * Ticket 41: what the round's turn pushed and how its CI went (`OpenCode pushed {sha7}. CI
         * passed.`), or that it ended and its saved work moved no branch (`The turn ended without a
         * push.`); `null` while it runs, or while CI hasn't seen its push.
         */
        outcome:
          pushed !== null
            ? {
                kind: "pushed" as const,
                headSha: pushed.headSha,
                ci: pushed.state,
                failing: checksOf(pushed.checks).find((check) => check.conclusion !== null && CI_FAILING_CONCLUSIONS.has(check.conclusion))?.name ?? null,
              }
            : turn !== null && !turn.pushed
              ? { kind: "no-push" as const, endedAt: turn.endedAt }
              : null,
      };
    }),
  };
});

/** A project's "Review" settings: the AI review switch (a project admin's) and the install's round limits. */
export const projectReviewProcedures = {
  reviewSettings: projectProcedure("read", z.strictObject({ projectId: projectIdSchema })).query(async ({ ctx, input }) => {
    const db = ctx.deps.db;
    const organizationId = ctx.scope.organizationId;
    const project = await db.project.findFirst({
      where: { id: input.projectId, organizationId },
      select: { aiReview: true, defaultReviewProfileId: true, defaultRefineProfileId: true },
    });
    if (project === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such project" });
    }
    const caps = ctx.deps.ports.adapters.codeHost.capabilities;
    // Ticket 35: each repo's CI as ostra last saw it, on the newest head any task pushed there.
    const [repos, runs, reviewProfile, refineProfile, usableReviewProfiles] = await Promise.all([
      db.repo.findMany({ where: { organizationId, projectId: input.projectId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, fullName: true } }),
      db.ciRun.findMany({
        where: { organizationId, projectId: input.projectId },
        orderBy: { firstSeenAt: "desc" },
        take: 200,
        select: { headSha: true, state: true, checks: true, firstSeenAt: true, completedAt: true, taskRepo: { select: { repoId: true, task: { select: { id: true, ticketKey: true } } } } },
      }),
      loadAgentProfileView(db, organizationId, project.defaultReviewProfileId),
      loadAgentProfileView(db, organizationId, project.defaultRefineProfileId),
      profilesForMember(db, ctx.scope, { projectId: input.projectId, role: "review" }),
    ]);
    const reviewProfileRows =
      usableReviewProfiles.length === 0
        ? []
        : await db.agentProfile.findMany({
            where: { organizationId, id: { in: usableReviewProfiles.map((profile) => profile.profileId) } },
            select: {
              id: true,
              adapter: true,
              paidBy: true,
              modelCatalogId: true,
              modelCustomName: true,
              model: { select: { endpointModelId: true, displayName: true } },
            },
          });
    const reviewRowById = new Map(reviewProfileRows.map((row) => [row.id, row] as const));
    return {
      repos: repos.map((repo) => {
        const run = runs.find((one) => one.taskRepo.repoId === repo.id);
        return {
          repoId: repoIdSchema.parse(repo.id),
          fullName: repo.fullName,
          ci:
            run === undefined
              ? null
              : {
                  state: run.state,
                  checks: checksOf(run.checks),
                  headSha: run.headSha,
                  taskId: taskIdSchema.parse(run.taskRepo.task.id),
                  taskKey: run.taskRepo.task.ticketKey,
                  at: (run.completedAt ?? run.firstSeenAt).getTime(),
                },
        };
      }),
      aiReview: project.aiReview,
      reviewProfile,
      refineProfile,
      reviewProfiles: usableReviewProfiles.map((profile) => {
        const row = reviewRowById.get(profile.profileId);
        return {
          profileId: profile.profileId,
          name: profile.name,
          builtIn: profile.builtIn,
          agentName: agentDisplayName(row?.adapter ?? ""),
          modelName: row === undefined ? null : startModelName(row),
          isDefault: profile.profileId === project.defaultReviewProfileId,
        };
      }),
      /** Whether this member may turn it on or off. */
      canChange: ctx.project.role === "admin",
      /** The install's limits (`OSTRA_CI_ROUNDS`, `OSTRA_REVIEW_ROUNDS`, `OSTRA_AUTOMATIC_TURNS`): read-only here. */
      limits: limitsOf(ctx),
      /** What the code host can do: without comment-type reviews there is no AI review, without CI results no CI rounds. */
      codeHost: { ciResults: caps.ciResults, reviewComments: caps.reviewComments },
    };
  }),

  setAiReview: projectProcedure("admin", z.strictObject({ projectId: projectIdSchema, on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const set = unwrap(await setAiReview({ db: ctx.deps.db, audit: ctx.deps.ports.audit, notices: ctx.deps.ports.notices }, ctx.scope, input), { forbidden: "FORBIDDEN", "not-found": "NOT_FOUND" });
    return { aiReview: set.on };
  }),
};
