import { askForReview, prBarOf, prBarReviewerStateOf, reviewerChoices } from "@ostra/domain";
import type { MemberScope, PrBar, PrBarAiReview, PrBarReviewer } from "@ostra/domain";
import type { DbEnum } from "@ostra/db";
import { memberIdSchema, taskIdSchema } from "@ostra/protocol";
import type { MemberId } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { ApiDeps } from "../trpc/context.ts";
import { taskProcedure } from "../trpc/init.ts";
import { ciOfHead } from "./ci-jobs.ts";
import type { CiRunRow } from "./ci-jobs.ts";
import type { AiReviewView } from "./task-follow-up.ts";

// F-155 and F-156 (2026-12-10, `brand/app-targets/task-review-simpler/`): what the pull request bar
// reads on `tasks.get`, and Ask for a review. The bar's state is the domain's (`prBarOf`); this
// gathers its facts: each PR's checks on its head, its reviewers by member name, the code host's
// review summary, the task's drivers, and the AI review. Names and logins only, never content.

/** A task repo as `tasks.get` loads it, with what the bar reads. */
export type PrBarRepoRow = {
  readonly id: string;
  readonly headSha: string | null;
  readonly repo: { readonly fullName: string };
  readonly ciRuns: readonly (CiRunRow & { readonly headSha: string })[];
  readonly pullRequests: readonly {
    readonly number: number;
    readonly url: string;
    readonly state: DbEnum.PullRequestState;
    readonly closedAt: Date | null;
    readonly reviewDecision: DbEnum.PrReviewDecision | null;
    readonly mergeState: DbEnum.PrMergeState | null;
    readonly requiredApprovals: number | null;
    readonly unresolvedThreads: number | null;
    readonly summaryReadAt: Date | null;
  }[];
  readonly taskReviewers: readonly {
    readonly githubUserId: string | null;
    readonly login: string | null;
    readonly teamSlug: string | null;
    readonly memberId: string | null;
    readonly lastReviewState: string | null;
  }[];
};

/** The bar's view on `tasks.get`: its state, and each PR's repo row ID for Ask for a review. `null`: no bar. */
export type PrBarView = PrBar & {
  /** The task repo each PR is of, in the same order as `prs`, for `tasks.askForReview`. */
  readonly taskRepoIds: readonly string[];
  /** Whether Ask for a review is offered: the code host asks for ostra (F-156/c5). */
  readonly canAsk: boolean;
};

const prStateOfRow = (state: DbEnum.PullRequestState): "open" | "merged" | "closed" => {
  switch (state) {
    case "open":
      return "open";
    case "merged":
      return "merged";
    case "closed_unmerged":
      return "closed";
    default:
      return state satisfies never;
  }
};

/**
 * The AI review as the bar reads it: `none` before the task's first, else its review task's state.
 * A posted round is the result whatever its review task does after (F-100/c6, 2026-11-23), so the
 * headline and the AI reviewer's row never disagree.
 */
export const prBarAiReviewOf = (view: AiReviewView | null, pipelineState?: DbEnum.ReviewPipelineState | null): PrBarAiReview => {
  if (pipelineState !== undefined && pipelineState !== null && pipelineState !== "none") {
    const blocking = view?.run?.blocking ?? 0;
    switch (pipelineState) {
      case "completed":
        return { state: "completed", blocking };
      case "fixing":
        return { state: "fixing", blocking };
      case "awaiting_human":
        return { state: "awaiting_human", blocking };
      case "ai_reviewing":
        return { state: view?.state === "running" ? "running" : "waiting", blocking };
      default:
        return pipelineState satisfies never;
    }
  }
  if (view === null) return { state: "none", blocking: 0 };
  if (view.run?.state === "ready") return { state: "awaiting_human", blocking: view.run.blocking };
  if (view.run?.state === "posted") return { state: "done", blocking: view.run.blocking };
  if (view.taskId === null || view.state === null) return { state: "none", blocking: 0 };
  switch (view.state) {
    case "awaiting_approval":
    case "queued":
    case "preparing":
      return { state: "waiting", blocking: 0 };
    case "running":
      return { state: "running", blocking: 0 };
    case "needs_you":
    case "stopped":
    case "in_review":
    case "merged":
    case "done":
      return { state: "done", blocking: view.run?.blocking ?? 0 };
    default:
      return view.state satisfies never;
  }
};

/** The pull request bar of a code task, or `null` before its first PR and on any other kind (rule 1). */
export const loadPrBarView = async (
  deps: Pick<ApiDeps, "db" | "ports">,
  scope: MemberScope,
  task: {
    readonly id: string;
    readonly kind: DbEnum.TaskKind;
    readonly projectId: string;
    readonly state: DbEnum.TaskState;
    readonly reviewPipelineState?: DbEnum.ReviewPipelineState;
    readonly repos: readonly PrBarRepoRow[];
  },
  aiReview: AiReviewView | null,
): Promise<PrBarView | null> => {
  if (task.kind !== "code") return null;
  const withPrs = task.repos.flatMap((repo) => repo.pullRequests.map((pr) => ({ repo, pr })));
  if (withPrs.length === 0) return null;
  const { db } = deps;
  const memberIds = [...new Set(task.repos.flatMap((repo) => repo.taskReviewers.flatMap((row) => (row.memberId === null ? [] : [row.memberId]))))];
  const [members, coAuthors, project] = await Promise.all([
    memberIds.length === 0 ? [] : db.member.findMany({ where: { organizationId: scope.organizationId, id: { in: memberIds } }, select: { id: true, user: { select: { name: true } } } }),
    db.taskCoAuthor.findMany({ where: { taskId: task.id, organizationId: scope.organizationId }, select: { memberId: true } }),
    db.project.findFirst({ where: { id: task.projectId, organizationId: scope.organizationId }, select: { aiReview: true } }),
  ]);
  const names = new Map(members.map((member) => [member.id, member.user.name] as const));
  const drivers = new Set<MemberId>(coAuthors.flatMap((row) => (row.memberId === null ? [] : [memberIdSchema.parse(row.memberId)])));
  const canAsk = deps.ports.adapters.codeHost.capabilities.requestReviewers;
  // The task's current PR per repo is its open one, else its newest; a merged one stays when a reopen opened another (F-066).
  const shown = task.repos.flatMap((repo) => {
    const pr = repo.pullRequests.find((candidate) => candidate.state === "open") ?? repo.pullRequests.at(-1);
    return pr === undefined ? [] : [{ repo, pr }];
  });
  const bar = prBarOf({
    viewer: scope.memberId,
    taskState: task.state,
    drivers,
    aiReviewOn: project?.aiReview ?? false,
    aiReview: prBarAiReviewOf(aiReview, task.reviewPipelineState),
    canAsk,
    prs: shown.map(({ repo, pr }) => {
      const ci = ciOfHead(repo.ciRuns.find((run) => run.headSha === repo.headSha) ?? null);
      const reviewers: PrBarReviewer[] = repo.taskReviewers.map((row) => ({
        kind: row.teamSlug === null ? "person" : "team",
        memberId: row.memberId === null ? null : memberIdSchema.parse(row.memberId),
        name: row.memberId === null ? null : (names.get(row.memberId) ?? null),
        login: row.login,
        teamSlug: row.teamSlug,
        state: prBarReviewerStateOf(row.lastReviewState),
      }));
      return {
        repoName: repo.repo.fullName.slice(repo.repo.fullName.indexOf("/") + 1),
        number: pr.number,
        url: pr.url,
        state: prStateOfRow(pr.state),
        closedAt: pr.closedAt?.getTime() ?? null,
        checks: { state: ci.state, failed: ci.failingJobs.length, firstFailed: ci.failing },
        reviewers,
        summary:
          pr.summaryReadAt === null
            ? null
            : { decision: pr.reviewDecision, merge: pr.mergeState, requiredApprovals: pr.requiredApprovals, unresolvedThreads: pr.unresolvedThreads },
      };
    }),
  });
  return bar === null ? null : { ...bar, taskRepoIds: shown.map(({ repo }) => repo.id), canAsk };
};

const askInput = z.strictObject({ taskId: taskIdSchema, taskRepoId: z.uuid(), memberId: memberIdSchema });
const choicesInput = z.strictObject({ taskId: taskIdSchema, taskRepoId: z.uuid() });

/**
 * F-156: Ask for a review. `asked: false` carries a refusal the bar words in red under itself
 * (GitHub didn't accept them, or didn't answer); any other refusal is an error.
 */
export const askForReviewProcedure = taskProcedure("read", askInput).mutation(async ({ ctx, input }) => {
  const { db, ports } = ctx.deps;
  const result = await askForReview({ db, jobs: ports.jobs, notices: ports.notices, adapters: ports.adapters, logger: ctx.deps.logger }, ctx.scope, input);
  if (result.ok) {
    return { asked: true as const, memberId: result.memberId };
  }
  switch (result.error) {
    case "refused":
    case "host-failed":
      return { asked: false as const, error: result.error, refusal: result.refusal };
    case "not-found":
      throw new TRPCError({ code: "NOT_FOUND", message: result.message });
    case "unsupported":
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: result.message });
    case "not-open":
    case "is-driver":
    case "not-eligible":
      throw new TRPCError({ code: "BAD_REQUEST", message: result.message });
    default:
      return result.error satisfies never;
  }
});

/** F-156/c1: who the Ask menu lists for one of the task's PRs. */
export const reviewerChoicesProcedure = taskProcedure("read", choicesInput).query(async ({ ctx, input }) => {
  const choices = await reviewerChoices(ctx.deps.db, ctx.scope, input);
  if (choices === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such task" });
  }
  return choices;
});
