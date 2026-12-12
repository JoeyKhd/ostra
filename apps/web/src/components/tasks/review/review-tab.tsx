"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  CheckIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScanSearchIcon,
  SendIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import type { FindingId, TaskId } from "@ostra/protocol";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NeedsYou } from "@/components/ui/needs-you";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatClock } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { profileDisplayName } from "../../agent-profiles/profile-words";
import { ApprovalCard, QuestionCard } from "../task-answers";
import { commentViewOf, fileViewOf } from "../task-changes/changes-tab";
import type { DiffFindingView } from "../task-changes/diff-words";
import { DiffBrowser } from "../task-changes/task-changes";
import type { ChangesLoad } from "../task-changes/task-changes";
import { FindingBlock } from "./finding-block";
import { ReviewThread } from "./review-thread";
import { pipelineStageWords, reviewRefusalWords } from "./review-words";
import type { ReviewFinding, ReviewPipeline, ReviewPipelineFinding, ReviewPipelinePr, ReviewPipelineState } from "./review-words";

const POLL_ACTIVE_MS = 3_000;
const POLL_IDLE_MS = 15_000;

type FindingFilter = "all" | "open" | "blocking" | "fix" | "dismissed";

export type ReviewTabProps = {
  readonly taskId: TaskId;
  readonly projectId?: string;
  readonly projectName: string;
  readonly taskKey: string;
  readonly prId: string | null;
  readonly round: number | null;
  readonly meId: string | null;
  readonly onSelectPr: (prId: string | null) => void;
  readonly onSelectRound: (round: number | null) => void;
};

const toReviewFinding = (finding: ReviewPipelineFinding): ReviewFinding => ({
  findingId: finding.findingId,
  reviewRunId: finding.reviewRunId,
  round: finding.round,
  path: finding.path,
  line: finding.line,
  side: finding.side,
  severity: finding.severity,
  title: finding.title,
  body: finding.body,
  suggestion: finding.suggestion,
  state: finding.state,
  disposition: finding.disposition,
  addressedInRound: finding.addressedInRound,
  postedAs: finding.postedAs,
  resolvedInRound: finding.resolvedInRound,
  attachments: finding.attachments,
});

const matchesFilter = (finding: ReviewPipelineFinding, filter: FindingFilter): boolean => {
  switch (filter) {
    case "all":
      return true;
    case "open":
      return finding.state === "open" && finding.disposition !== "dismissed";
    case "blocking":
      return finding.state === "open" && finding.severity === "blocking" && finding.disposition !== "dismissed";
    case "fix":
      return finding.state === "open" && finding.disposition === "fix";
    case "dismissed":
      return finding.disposition === "dismissed";
    default:
      return filter satisfies never;
  }
};

const filterCount = (findings: readonly ReviewPipelineFinding[], filter: FindingFilter): number =>
  findings.filter((finding) => matchesFilter(finding, filter)).length;

const StageBadge = ({
  pipelineState,
  reviewTaskState,
  needsYou,
}: {
  readonly pipelineState: ReviewPipelineState;
  readonly reviewTaskState: ReviewPipeline["reviewTaskState"];
  readonly needsYou: boolean;
}) => (
  <span className="inline-flex items-center gap-2 text-ui font-medium text-text" data-testid="review-stage">
    {needsYou ? (
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-amber" data-testid="review-needs-you-dot" />
    ) : pipelineState === "ai_reviewing" || pipelineState === "fixing" ? (
      <span aria-hidden className="inline-block size-3 shrink-0 animate-spin rounded-full border-[1.75px] border-line-2 border-t-teal motion-reduce:animate-none" />
    ) : pipelineState === "completed" ? (
      <CheckIcon aria-hidden className="size-3.5 text-green" />
    ) : (
      <ScanSearchIcon aria-hidden className="size-3.5 text-muted" />
    )}
    <span>{pipelineStageWords(pipelineState, reviewTaskState)}</span>
  </span>
);

const InterventionsBanner = ({
  reviewTaskId,
  meId,
  projectName,
  reviewAgentName,
  interventions,
  onMutated,
}: {
  readonly reviewTaskId: TaskId;
  readonly meId: string | null;
  readonly projectName: string;
  readonly reviewAgentName: string;
  readonly interventions: NonNullable<ReviewPipeline["reviewTaskInterventions"]>;
  readonly onMutated: () => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const hasQuestions = interventions.questions.length > 0;
  const reviewTaskQuery = useQuery(
    trpc.tasks.get.queryOptions(hasQuestions ? { taskId: reviewTaskId } : skipToken),
  );
  const takeOver = useMutation(
    trpc.tasks.takeOver.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId: reviewTaskId }) });
        onMutated();
      },
    }),
  );

  // When an approval or question settles on `reviewTaskId`, keep `review.pipeline` fresh.
  const openCount = interventions.approvals.length + interventions.questions.length + interventions.heldTurns.length;
  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "invalidate" && event.query.queryHash.includes(reviewTaskId)) {
        onMutated();
      }
    });
    return unsubscribe;
  }, [queryClient, reviewTaskId, onMutated]);

  if (openCount === 0) return null;

  const isDriver =
    reviewTaskQuery.data?.capabilities.answerQuestions === true ||
    (meId !== null && reviewTaskQuery.data?.driver?.memberId === meId);
  const driverName = reviewTaskQuery.data?.driver?.name ?? null;

  return (
    <div className="space-y-2.5 border-b border-line bg-bg px-4 py-3" data-testid="review-interventions">
      {interventions.approvals.map((approval) => (
        <ApprovalCard
          key={approval.approvalId}
          taskId={reviewTaskId}
          approval={approval}
          agent={reviewAgentName}
          project={projectName}
          othersOpen={Math.max(0, interventions.approvals.length - 1)}
        />
      ))}
      {interventions.questions.map((question) => (
        <QuestionCard
          key={question.questionId}
          taskId={reviewTaskId}
          question={question}
          agent={reviewAgentName}
          isDriver={isDriver}
          driver={driverName}
          onTakeOver={() => {
            takeOver.mutate({ taskId: reviewTaskId });
          }}
          takingOver={takeOver.isPending}
        />
      ))}
      {interventions.heldTurns.map((turn) => (
        <NeedsYou
          key={turn.id}
          data-testid="review-held-turn"
          item={turn.id}
          tone="amber"
          title={t("review.pipeline.heldTurnTitle", { origin: turn.origin })}
          actions={
            <Button size="sm" variant="outline" className="h-7" asChild>
              <Link href={`/tasks/${reviewTaskId}`}>{t("review.pipeline.openReviewTask")}</Link>
            </Button>
          }
        >
          <p>{t("review.pipeline.heldTurnBody", { time: formatClock(turn.heldAt) })}</p>
        </NeedsYou>
      ))}
    </div>
  );
};

export const ReviewTab = ({
  taskId,
  projectId,
  projectName,
  taskKey,
  prId,
  round,
  meId,
  onSelectPr,
  onSelectRound,
}: ReviewTabProps) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [filter, setFilter] = useState<FindingFilter>("all");
  const [pane, setPane] = useState<"findings" | "discussion">("findings");
  const [activeFinding, setActiveFinding] = useState<{ readonly findingId: FindingId; readonly title: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [mutatingFindingId, setMutatingFindingId] = useState<string | null>(null);
  const [rememberingId, setRememberingId] = useState<string | null>(null);
  const [rememberedProposals, setRememberedProposals] = useState<Readonly<Record<string, string>>>({});
  const [findingErrorById, setFindingErrorById] = useState<Readonly<Record<string, string>>>({});
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const pipelineQuery = useQuery({
    ...trpc.review.pipeline.queryOptions({
      taskId,
      ...(round === null ? {} : { round }),
    }),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data === undefined) return POLL_ACTIVE_MS;
      const running =
        data.pipelineState === "ai_reviewing" ||
        data.pipelineState === "fixing" ||
        data.subState === "ci_running" ||
        data.runnerChecks.running > 0 ||
        data.prs.some((pr) => pr.ci?.state === "pending");
      const diffLoading = data.prs.some((pr) => pr.diffState === "loading");
      if (running || diffLoading) return POLL_ACTIVE_MS;
      if (data.pipelineState === "completed" || data.pipelineState === "none") return false;
      return POLL_IDLE_MS;
    },
  });

  const commentsQuery = useQuery(trpc.diff.comments.list.queryOptions({ taskId }));

  const invalidatePipeline = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.review.pipeline.queryKey({ taskId }) });
    void queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) });
  };

  const omitKey = (record: Readonly<Record<string, string>>, key: string): Readonly<Record<string, string>> =>
    Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));

  const startRun = useMutation(
    trpc.review.startRun.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: () => {
        onSelectRound(null);
        invalidatePipeline();
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const setDisposition = useMutation(
    trpc.review.setFindingDisposition.mutationOptions({
      onMutate: (vars) => {
        setMutatingFindingId(vars.findingId);
        setFindingErrorById((prev) => omitKey(prev, vars.findingId));
      },
      onSuccess: () => {
        invalidatePipeline();
      },
      onError: (error, vars) => {
        setFindingErrorById((prev) => ({ ...prev, [vars.findingId]: errorText(error) ?? t("errors.unknown") }));
      },
      onSettled: () => {
        setMutatingFindingId(null);
      },
    }),
  );

  const rememberFinding = useMutation(
    trpc.review.rememberFinding.mutationOptions({
      onMutate: (vars) => {
        setRememberingId(vars.findingId);
        setFindingErrorById((prev) => omitKey(prev, vars.findingId));
      },
      onSuccess: (result, vars) => {
        setRememberedProposals((prev) => ({ ...prev, [vars.findingId]: result.proposalId }));
        invalidatePipeline();
        setStatusNotice(t("review.finding.remembered"));
      },
      onError: (error, vars) => {
        setFindingErrorById((prev) => ({ ...prev, [vars.findingId]: errorText(error) ?? t("errors.unknown") }));
      },
      onSettled: () => {
        setRememberingId(null);
      },
    }),
  );

  const sendMessage = useMutation(
    trpc.review.sendMessage.mutationOptions({
      onSuccess: () => {
        setActiveFinding(null);
        invalidatePipeline();
      },
    }),
  );

  const sendFixes = useMutation(
    trpc.review.sendFixes.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: () => {
        setActiveFinding(null);
        invalidatePipeline();
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const completeReview = useMutation(
    trpc.review.complete.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: () => {
        invalidatePipeline();
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const reopenReview = useMutation(
    trpc.review.reopenPipeline.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: () => {
        invalidatePipeline();
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const publishGithub = useMutation(
    trpc.review.publishToGithub.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: (result) => {
        invalidatePipeline();
        setStatusNotice(t("review.pipeline.publishedGithub", { count: result.enqueued }));
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const fixCi = useMutation(
    trpc.review.fixCi.mutationOptions({
      onMutate: () => {
        setActionError(null);
        setStatusNotice(null);
      },
      onSuccess: () => {
        invalidatePipeline();
        setStatusNotice(t("review.pipeline.sentCiFix"));
      },
      onError: (error) => {
        setActionError(errorText(error));
      },
    }),
  );

  const pipeline = pipelineQuery.data;

  const findingsById = useMemo(() => {
    const map = new Map<string, ReviewPipelineFinding>();
    if (pipeline === undefined) return map;
    for (const pr of pipeline.prs) {
      for (const finding of pr.findings) {
        map.set(finding.findingId, finding);
      }
    }
    return map;
  }, [pipeline]);

  const activePr: ReviewPipelinePr | undefined = useMemo(
    () =>
      pipeline === undefined
        ? undefined
        : ((prId === null ? undefined : pipeline.prs.find((pr) => pr.taskRepoId === prId)) ?? pipeline.prs[0]),
    [pipeline, prId],
  );

  const comments = useMemo(
    () => (commentsQuery.data?.comments ?? []).map(commentViewOf),
    [commentsQuery.data],
  );

  const prLoad = useMemo<ChangesLoad | null>(
    () =>
      activePr === undefined
        ? null
        : {
            kind: "ready",
            lastPushAt: null,
            repos: [
              {
                taskRepoId: activePr.taskRepoId,
                name: activePr.repo,
                branch: activePr.branch,
                base: activePr.base,
                ahead: 0,
                behind: 0,
                headSha: activePr.headSha,
                state:
                  activePr.diffState === "no-head"
                    ? { kind: "not-pushed" }
                    : activePr.diffState === "loading"
                      ? { kind: "loading" }
                      : {
                          kind: "ready",
                          files: activePr.files.map((file) => fileViewOf(file, activePr.hostUrl)),
                          filesTruncated: null,
                        },
              },
            ],
          },
    [activePr],
  );

  const diffFindings = useMemo<readonly DiffFindingView[]>(
    () =>
      activePr === undefined
        ? []
        : activePr.findings
            .filter((finding) => matchesFilter(finding, filter))
            .map((finding) => ({
              id: finding.findingId,
              taskRepoId: activePr.taskRepoId,
              path: finding.path,
              side: finding.side,
              line: finding.line,
              state: finding.state,
              round: finding.round,
            })),
    [activePr, filter],
  );

  if (pipelineQuery.isLoading || pipeline === undefined) {
    return (
      <div className="flex flex-1 items-center justify-center py-12 text-ui text-muted" data-testid="review-loading">
        {t("review.pipeline.loading")}
      </div>
    );
  }

  const allFindings = pipeline.prs.flatMap((pr) => pr.findings);
  const activeRun =
    pipeline.selectedRound === null
      ? pipeline.runs.at(-1)
      : pipeline.runs.find((r) => r.round === pipeline.selectedRound) ?? pipeline.runs.at(-1);
  const latestRound = pipeline.runs.at(-1)?.round ?? null;
  const openInterventions =
    (pipeline.reviewTaskInterventions?.approvals.length ?? 0) +
    (pipeline.reviewTaskInterventions?.questions.length ?? 0) +
    (pipeline.reviewTaskInterventions?.heldTurns.length ?? 0);
  const needsYou = pipeline.pipelineState === "awaiting_human" || openInterventions > 0;
  const selectedToFixCount = pipeline.counts.selectedToFix;
  const draftCommentsCount = pipeline.prs.reduce((sum, pr) => sum + pr.draftComments.length, 0);
  const reviewAgentName = pipeline.reviewProfile?.agentName ?? t("review.finding.ai");
  const canSendFixesNow =
    (selectedToFixCount > 0 || draftCommentsCount > 0) &&
    pipeline.pipelineState !== "ai_reviewing" &&
    pipeline.pipelineState !== "fixing" &&
    !sendFixes.isPending;

  const headerPrimaryAction = (() => {
    switch (pipeline.pipelineState) {
      case "none":
        return (
          <Button
            size="sm"
            variant="primary"
            disabled={!pipeline.canRunAiReview.allowed || startRun.isPending}
            onClick={() => {
              startRun.mutate({ taskId });
            }}
            data-action="start-ai-review"
          >
            <ScanSearchIcon aria-hidden />
            {startRun.isPending ? t("review.pipeline.starting") : t("review.pipeline.runAiReview")}
          </Button>
        );
      case "awaiting_human":
        if (selectedToFixCount > 0 || draftCommentsCount > 0) {
          return (
            <Button
              size="sm"
              variant="primary"
              disabled={!canSendFixesNow}
              onClick={() => {
                sendFixes.mutate({ taskId, includeDraftDiffComments: true });
              }}
              data-action="header-send-fixes"
            >
              <SendIcon aria-hidden />
              {sendFixes.isPending
                ? t("review.thread.sendingFixes")
                : t("review.pipeline.sendSelectedFixes", { count: selectedToFixCount + draftCommentsCount })}
            </Button>
          );
        }
        return (
          <Button
            size="sm"
            variant="primary"
            disabled={completeReview.isPending}
            onClick={() => {
              completeReview.mutate({ taskId });
            }}
            data-action="complete-review"
          >
            <CheckIcon aria-hidden />
            {completeReview.isPending ? t("review.pipeline.completing") : t("review.pipeline.completeReview")}
          </Button>
        );
      case "completed":
        return (
          <Button
            size="sm"
            variant="outline"
            disabled={reopenReview.isPending}
            onClick={() => {
              reopenReview.mutate({ taskId });
            }}
            data-action="reopen-review"
          >
            <RotateCcwIcon aria-hidden />
            {reopenReview.isPending ? t("review.pipeline.reopening") : t("review.pipeline.reopenReview")}
          </Button>
        );
      case "ai_reviewing":
      case "fixing":
        return null;
      default:
        return pipeline.pipelineState satisfies never;
    }
  })();

  const handleDiscuss = (finding: ReviewPipelineFinding) => {
    setActiveFinding({ findingId: finding.findingId, title: finding.title });
    setPane("discussion");
    requestAnimationFrame(() => {
      composerRef.current?.focus();
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="review-tab">
      {/* Top Review Pipeline Header Strip: 1px hairline below, at most ONE Shell primary CTA */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-bg px-4 py-2.5" data-testid="review-pipeline-header">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <StageBadge
            pipelineState={pipeline.pipelineState}
            reviewTaskState={pipeline.reviewTaskState}
            needsYou={needsYou}
          />
          {pipeline.runs.length > 0 ? (
            <select
              aria-label={t("review.pipeline.roundSelect")}
              value={pipeline.selectedRound ?? latestRound ?? ""}
              onChange={(event) => {
                const value = Number(event.target.value);
                onSelectRound(Number.isFinite(value) && value > 0 ? value : null);
              }}
              className="h-7 rounded-sm border border-control-line bg-surface px-2 font-mono text-xs text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal"
              data-testid="review-round-select"
            >
              {pipeline.runs.map((run) => (
                <option key={run.reviewRunId} value={run.round}>
                  {t("review.pipeline.roundOption", {
                    n: run.round,
                    findings: run.blocking + run.nits,
                  })}
                </option>
              ))}
            </select>
          ) : null}
          {pipeline.reviewProfile === null ? null : (
            <span className="truncate font-mono text-xs text-faint" data-testid="review-profile-label">
              {pipeline.reviewProfile.model === null
                ? profileDisplayName(pipeline.reviewProfile)
                : `${profileDisplayName(pipeline.reviewProfile)} · ${pipeline.reviewProfile.model.name}`}
            </span>
          )}
          {pipeline.runnerChecks.total > 0 ? (
            <Link
              href={`/tasks/${taskId}?tab=checks`}
              className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-text"
              data-testid="review-runner-checks-status"
            >
              {pipeline.runnerChecks.running > 0 ? (
                <LoaderCircleIcon aria-hidden className="size-3 shrink-0 text-teal motion-safe:animate-spin" />
              ) : pipeline.runnerChecks.failed > 0 ? (
                <XIcon aria-hidden className="size-3 shrink-0 text-red" />
              ) : (
                <CheckIcon aria-hidden className="size-3 shrink-0 text-green" />
              )}
              <span>
                {pipeline.runnerChecks.running > 0
                  ? t("review.pipeline.runnerChecksRunning")
                  : pipeline.runnerChecks.failed === 1
                    ? t("review.pipeline.runnerChecksFailedOne")
                    : pipeline.runnerChecks.failed > 1
                      ? t("review.pipeline.runnerChecksFailed", { failed: pipeline.runnerChecks.failed })
                      : t("review.pipeline.runnerChecksPassed", { passed: pipeline.runnerChecks.passed, total: pipeline.runnerChecks.total })}
              </span>
            </Link>
          ) : null}
          {(() => {
            const ciStates = pipeline.prs.flatMap((pr) => (pr.ci === null ? [] : [pr.ci.state]));
            const githubCiSummary = ciStates.includes("failed")
              ? ("failed" as const)
              : ciStates.includes("pending")
                ? ("pending" as const)
                : ciStates.includes("passed")
                  ? ("passed" as const)
                  : null;
            if (githubCiSummary === null) return null;
            return (
              <Link
                href={`/tasks/${taskId}?tab=checks`}
                className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-text"
                data-testid="review-github-ci-status"
              >
                {githubCiSummary === "pending" ? (
                  <LoaderCircleIcon aria-hidden className="size-3 shrink-0 text-muted motion-safe:animate-spin" />
                ) : githubCiSummary === "failed" ? (
                  <XIcon aria-hidden className="size-3 shrink-0 text-red" />
                ) : (
                  <CheckIcon aria-hidden className="size-3 shrink-0 text-green" />
                )}
                <span>
                  {githubCiSummary === "pending"
                    ? t("review.pipeline.githubCiRunning")
                    : githubCiSummary === "failed"
                      ? t("review.pipeline.githubCiFailed")
                      : t("review.pipeline.githubCiPassed")}
                </span>
              </Link>
            );
          })()}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {headerPrimaryAction}
          {pipeline.prs.some((pr) => pr.ci?.state === "failed") &&
          pipeline.pipelineState !== "fixing" &&
          pipeline.pipelineState !== "ai_reviewing" &&
          pipeline.subState !== "fixing_ci" &&
          pipeline.subState !== "fixing_findings" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={fixCi.isPending}
              onClick={() => {
                fixCi.mutate({ taskId });
              }}
              data-action="fix-failing-ci"
            >
              <WrenchIcon aria-hidden />
              {fixCi.isPending ? t("review.pipeline.fixingCi") : t("review.pipeline.fixFailingCi")}
            </Button>
          ) : null}
          {pipeline.pipelineState === "awaiting_human" && (selectedToFixCount > 0 || draftCommentsCount > 0) ? (
            <Button
              size="sm"
              variant="outline"
              disabled={completeReview.isPending}
              onClick={() => {
                completeReview.mutate({ taskId });
              }}
              data-action="complete-review"
            >
              <CheckIcon aria-hidden />
              {t("review.pipeline.completeReview")}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" aria-label={t("review.pipeline.moreActions")} data-action="review-more-actions">
                <MoreHorizontalIcon aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!pipeline.canRunAiReview.allowed || startRun.isPending}
                onSelect={() => {
                  startRun.mutate({ taskId });
                }}
                data-action="rerun-ai-review"
              >
                <RefreshCwIcon aria-hidden />
                {pipeline.runs.length === 0 ? t("review.pipeline.runAiReview") : t("review.pipeline.rerunAiReview")}
              </DropdownMenuItem>
              {pipeline.canPublishToGithub && activeRun !== undefined ? (
                <DropdownMenuItem
                  disabled={publishGithub.isPending}
                  onSelect={() => {
                    publishGithub.mutate({ taskId, reviewRunId: activeRun.reviewRunId });
                  }}
                  data-action="publish-github"
                >
                  <ExternalLinkIcon aria-hidden />
                  {t("review.pipeline.postToGithub")}
                </DropdownMenuItem>
              ) : null}
              {pipeline.reviewTaskId === null ? null : (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link href={`/tasks/${pipeline.reviewTaskId}`} data-action="open-review-task">
                      <GitBranchIcon aria-hidden />
                      {t("review.pipeline.openReviewTask")}
                    </Link>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Error / status / refusal / stale commits notices */}
      {actionError === null ? null : (
        <div role="alert" className="border-b border-line bg-surface px-4 py-2 text-sm text-red" data-testid="review-action-error">
          {actionError}
        </div>
      )}
      {statusNotice === null ? null : (
        <div role="status" className="border-b border-line bg-surface px-4 py-2 text-sm text-teal" data-testid="review-status-notice">
          {statusNotice}
        </div>
      )}
      {pipeline.pipelineState === "none" && !pipeline.canRunAiReview.allowed && pipeline.canRunAiReview.refusal !== null ? (
        <div className="border-b border-line bg-surface px-4 py-2 text-ui text-muted" data-testid="review-refusal">
          {reviewRefusalWords(pipeline.canRunAiReview.refusal)}
        </div>
      ) : null}
      {pipeline.headsStale ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2" data-testid="review-heads-stale">
          <span className="inline-flex items-center gap-2 text-ui text-text">
            <AlertTriangleIcon aria-hidden className="size-4 text-muted" />
            {t("review.pipeline.headsStale")}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!pipeline.canRunAiReview.allowed || startRun.isPending}
            onClick={() => {
              startRun.mutate({ taskId });
            }}
            data-action="rerun-latest-commits"
          >
            <RefreshCwIcon aria-hidden />
            {t("review.pipeline.rerunOnLatest")}
          </Button>
        </div>
      ) : null}

      {/* Review-task interventions (approvals, questions, held turns) */}
      {pipeline.reviewTaskId === null || pipeline.reviewTaskInterventions === null ? null : (
        <InterventionsBanner
          reviewTaskId={pipeline.reviewTaskId}
          meId={meId}
          projectName={projectName}
          reviewAgentName={reviewAgentName}
          interventions={pipeline.reviewTaskInterventions}
          onMutated={invalidatePipeline}
        />
      )}

      {/* Mobile / tablet (<1280px) sub-pane switcher */}
      <div className="border-b border-line px-4 py-2 xl:hidden">
        <ToggleGroup
          type="single"
          value={pane}
          aria-label={t("review.pipeline.paneSwitch")}
          onValueChange={(value) => {
            if (value === "findings" || value === "discussion") setPane(value);
          }}
          className="flex h-9 w-full max-w-sm"
        >
          <ToggleGroupItem value="findings" className="flex-1 text-ui">
            {t("review.pipeline.paneFindings")}
          </ToggleGroupItem>
          <ToggleGroupItem value="discussion" className="flex-1 text-ui">
            {t("review.pipeline.paneDiscussion", { count: pipeline.messages.length })}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* Main split workspace: left = findings + diff; right = ReviewThread */}
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <section
          aria-label={t("review.pipeline.paneFindings")}
          className={cn("min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4", pane !== "findings" && "hidden xl:block")}
          data-testid="review-findings-pane"
        >
          {activeRun?.summary ? (
            <p className="mb-3 border-l-2 border-line-2 pl-3 text-ui leading-relaxed text-text" data-testid="review-run-summary">
              {activeRun.summary.split(/(`[^`\n]+`)/g).map((part, index) =>
                part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
                  <code key={index} className="rounded-xs bg-surface px-1 font-mono text-[12.5px] text-text">
                    {part.slice(1, -1)}
                  </code>
                ) : (
                  <span key={index}>{part}</span>
                ),
              )}
            </p>
          ) : null}

          {pipeline.pipelineState === "completed" && pipeline.completedAt !== null ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-l-2 border-green pl-3 py-1 text-ui text-muted" data-testid="review-completed-banner">
              <span>
                {pipeline.completedBy === null
                  ? t("review.pipeline.completedAt", { time: formatClock(pipeline.completedAt) })
                  : t("review.pipeline.completedBy", { name: pipeline.completedBy.name, time: formatClock(pipeline.completedAt) })}
              </span>
            </div>
          ) : null}

          {/* Finding filter strip + repo tabs */}
          {allFindings.length > 0 ? (
            <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("review.pipeline.filterLabel")}>
              {(["all", "open", "blocking", "fix", "dismissed"] as const).map((key) => {
                const count = filterCount(allFindings, key);
                const selected = filter === key;
                const label = (() => {
                  switch (key) {
                    case "all":
                      return t("review.pipeline.filterAll", { count });
                    case "open":
                      return t("review.pipeline.filterOpen", { count });
                    case "blocking":
                      return t("review.pipeline.filterBlocking", { count });
                    case "fix":
                      return t("review.pipeline.filterFix", { count });
                    case "dismissed":
                      return t("review.pipeline.filterDismissed", { count });
                    default:
                      return key satisfies never;
                  }
                })();
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setFilter(key);
                    }}
                    className={cn(
                      "inline-flex h-7 items-center rounded-sm border px-2.5 text-xs transition-colors",
                      selected ? "border-line-2 bg-sel text-text" : "border-line bg-bg text-muted hover:text-text",
                    )}
                    data-filter={key}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {pipeline.prs.length > 1 && activePr !== undefined ? (
            <UnderlineTabs
              selected={activePr.taskRepoId}
              onSelect={(id) => {
                onSelectPr(id);
              }}
              label={t("review.pipeline.repoTabs")}
              idPrefix="review-repo"
              className="mb-3"
              tabs={pipeline.prs.map((pr) => ({
                id: pr.taskRepoId,
                label: pr.repo,
                extra: pr.findings.length > 0 ? <span className="font-mono text-xs text-faint">{pr.findings.length}</span> : null,
              }))}
            />
          ) : null}

          {activePr === undefined || prLoad === null ? (
            <div className="border-t border-line py-8 text-center text-ui text-muted" data-testid="review-no-prs">
              {t("review.pipeline.noRepos")}
            </div>
          ) : (
            <>
              {activePr.findings.length === 0 && pipeline.pipelineState === "none" ? (
                <div className="mb-4 border-l-2 border-line-2 pl-3 py-1 text-ui text-muted" data-testid="review-empty-state">
                  <p className="font-medium text-text">{t("review.pipeline.emptyTitle")}</p>
                  <p className="mt-0.5 text-sm text-faint">{t("review.pipeline.emptyBody")}</p>
                </div>
              ) : activePr.findings.length === 0 && pipeline.pipelineState === "awaiting_human" ? (
                <div className="mb-4 border-l-2 border-green pl-3 py-1 text-ui text-text" data-testid="review-clean-state">
                  {t("review.pipeline.noFindingsClean")}
                </div>
              ) : null}

              <DiffBrowser
                load={prLoad}
                comments={comments}
                canComment={false}
                onSave={() => Promise.resolve({ kind: "saved" } as const)}
                onDelete={() => undefined}
                onUndoDelete={() => undefined}
                tree
                findings={diffFindings}
                renderFinding={(diffFinding) => {
                  const raw = findingsById.get(diffFinding.id);
                  if (raw === undefined) return null;
                  const proposalId = rememberedProposals[raw.findingId];
                  return (
                    <FindingBlock
                      finding={toReviewFinding(raw)}
                      pictures={{ taskKey, agentName: reviewAgentName }}
                      actions={{
                        fixed: raw.disposition === "fix",
                        proposalHref:
                          proposalId !== undefined && projectId !== undefined
                            ? `/projects/${projectId}/memory/proposals?proposal=${encodeURIComponent(proposalId)}`
                            : null,
                        projectName,
                        canAct: pipeline.pipelineState !== "ai_reviewing" && pipeline.pipelineState !== "fixing",
                        prOpen: activePr.state !== "merged" && activePr.state !== "closed_unmerged",
                        fixing: mutatingFindingId === raw.findingId,
                        remembering: rememberingId === raw.findingId,
                        error: findingErrorById[raw.findingId] ?? null,
                        onFix: () => {
                          setDisposition.mutate({
                            findingId: raw.findingId,
                            disposition: raw.disposition === "fix" ? "open" : "fix",
                          });
                        },
                        onSetDisposition: (disposition) => {
                          setDisposition.mutate({ findingId: raw.findingId, disposition });
                        },
                        onDiscuss: () => {
                          handleDiscuss(raw);
                        },
                        onRemember: () => {
                          rememberFinding.mutate({ findingId: raw.findingId });
                        },
                      }}
                    />
                  );
                }}
              />
            </>
          )}
        </section>

        <aside
          aria-label={t("review.thread.title")}
          className={cn(
            "flex min-h-0 flex-col border-t border-line xl:w-[348px] xl:shrink-0 xl:border-l xl:border-t-0 2xl:w-[400px]",
            pane !== "discussion" && "hidden xl:flex",
          )}
          data-testid="review-thread-pane"
        >
          <ReviewThread
            messages={pipeline.messages}
            findingsById={findingsById}
            pipelineState={pipeline.pipelineState}
            reviewTaskState={pipeline.reviewTaskState}
            reviewProfile={pipeline.reviewProfile}
            selectedToFixCount={selectedToFixCount}
            draftCommentsCount={draftCommentsCount}
            activeFinding={activeFinding}
            onClearFinding={() => {
              setActiveFinding(null);
            }}
            onSendMessage={(text, findingId) => {
              sendMessage.mutate({ taskId, text, findingId });
            }}
            sendingMessage={sendMessage.isPending}
            sendMessageError={sendMessage.error === null ? null : errorText(sendMessage.error)}
            onSendFixes={(instructions, includeDrafts) => {
              sendFixes.mutate({
                taskId,
                instructions: instructions === "" ? null : instructions,
                includeDraftDiffComments: includeDrafts,
              });
            }}
            sendingFixes={sendFixes.isPending}
            sendFixesError={sendFixes.error === null ? null : errorText(sendFixes.error)}
            meId={meId}
            hasRuns={pipeline.runs.length > 0}
            composerRef={composerRef}
          />
          {selectedToFixCount > 0 || draftCommentsCount > 0 ? (
            <div className="border-t border-line bg-surface px-4 py-1.5 font-mono text-xs text-faint">
              {plural(selectedToFixCount, "review.pipeline.selectedFixCount.one", "review.pipeline.selectedFixCount.other")}
              {draftCommentsCount > 0 ? ` · ${plural(draftCommentsCount, "review.pipeline.draftCommentsCount.one", "review.pipeline.draftCommentsCount.other")}` : ""}
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
};
