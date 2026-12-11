"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, LoaderCircleIcon, SearchIcon, UserPlusIcon, UsersIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";

import type { TaskId } from "@ostra/protocol";

import { PropDensity, PropGroup, PropRow } from "@/components/shell/page-frame";
import { initials } from "@/components/shell/user-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import { safeHref } from "@/task/renderers";

import { profileDisplayName } from "../../agent-profiles/profile-words";
import { middleTruncate } from "../task-changes/task-changes";
import { findingsSummary, pipelineStageWords, prCiRow, reviewerStateWords } from "./review-words";
import type { ReviewPipeline, ReviewPipelinePr } from "./review-words";

/** Extracts `## Acceptance criteria` bullet lines when no refine draft applied. */
const criteriaFromText = (text: string | null): readonly string[] => {
  if (text === null) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^#{1,6}\s+acceptance criteria\s*$/i.test(line.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    const item = /^\s*(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s+)?(.+)$/.exec(line);
    if (item?.[1] !== undefined) out.push(item[1]);
  }
  return out;
};

const ReviewPipelineGroup = ({ pipeline }: { readonly pipeline: ReviewPipeline }) => {
  const profileName = pipeline.reviewProfile === null ? null : profileDisplayName(pipeline.reviewProfile);
  const profileLabel =
    profileName === null
      ? t("taskAnswers.usage.none")
      : pipeline.reviewProfile?.model === null || pipeline.reviewProfile?.model === undefined
        ? profileName
        : `${profileName} · ${pipeline.reviewProfile.model.name}`;
  return (
    <PropGroup title={t("review.panel.pipeline")}>
      <PropRow label={t("review.panel.pipelineState")} labelWidth={96}>
        <span className="truncate" data-testid="review-panel-stage">{pipelineStageWords(pipeline.pipelineState, pipeline.reviewTaskState)}</span>
      </PropRow>
      <PropRow label={t("review.panel.reviewProfile")} labelWidth={96}>
        <span className="truncate font-mono text-[13px]" title={profileLabel}>{profileLabel}</span>
      </PropRow>
      <PropRow label={t("review.panel.roundsCount")} labelWidth={96}>
        <span className="font-mono text-[13px]">{pipeline.runs.length}</span>
      </PropRow>
    </PropGroup>
  );
};

const TicketGroup = ({ ticket }: { readonly ticket: ReviewPipeline["ticket"] }) => {
  const [all, setAll] = useState(false);
  if (ticket === null) {
    return (
      <PropGroup title={t("review.panel.ticket")}>
        <PropRow label={t("review.panel.ticket")} labelWidth={96}><span className="text-muted">{t("review.panel.none")}</span></PropRow>
        <p className="mt-1 text-sm text-faint">{t("review.panel.noTicket")}</p>
      </PropGroup>
    );
  }
  const criteria = ticket.acceptanceCriteria ?? criteriaFromText(ticket.description);
  const shown = all ? criteria : criteria.slice(0, 8);
  return (
    <PropGroup title={t("review.panel.ticket")}>
      <a href={safeHref(ticket.url) ?? "#"} target="_blank" rel="noopener noreferrer" className="font-mono text-ui text-teal hover:underline">{ticket.key}</a>
      <p className="mt-0.5 line-clamp-2 text-ui text-text">{ticket.title}</p>
      {criteria.length === 0 ? null : (
        <>
          <p className="mt-2 text-xs text-faint">{ticket.criteriaFrom === "draft" && ticket.acceptanceCriteria !== null ? t("review.panel.criteriaDraft") : t("review.panel.criteriaTicket")}</p>
          <ol className="mt-1.5 space-y-1.5" data-testid="review-criteria">
            {shown.map((item, index) => (
              <li key={`${String(index)}-${item}`} className="grid grid-cols-[20px_minmax(0,1fr)] text-ui text-text">
                <span className="font-mono text-xs leading-5 text-faint">{index + 1}</span>
                <span className="break-words">{item}</span>
              </li>
            ))}
          </ol>
          {criteria.length > 8 && !all ? (
            <button type="button" className="mt-1 text-sm text-muted hover:text-text" onClick={() => { setAll(true); }}>{t("review.panel.showMore", { n: criteria.length - 8 })}</button>
          ) : null}
        </>
      )}
    </PropGroup>
  );
};

const ReviewerAskPopover = ({
  taskId,
  taskRepoId,
  driverName,
  isDriver,
}: {
  readonly taskId: TaskId;
  readonly taskRepoId: string;
  readonly driverName: string | null;
  readonly isDriver: boolean;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const choices = useQuery({ ...trpc.tasks.reviewerChoices.queryOptions({ taskId, taskRepoId }), enabled: open });
  const ask = useMutation(
    trpc.tasks.askForReview.mutationOptions({
      onSuccess: (result) => {
        if (result.asked) {
          setOpen(false);
          setRefusal(null);
          return;
        }
        setRefusal(t("task.prBar.refused.hostFailed"));
      },
      onSettled: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.review.pipeline.queryKey({ taskId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) }),
        ]);
      },
    }),
  );
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (choices.data ?? []).filter((choice) => needle === "" || choice.name.toLowerCase().includes(needle) || choice.login.toLowerCase().includes(needle));
  }, [choices.data, query]);
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setRefusal(null); }}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs text-teal" data-action="ask-github-reviewer">
          <UserPlusIcon aria-hidden className="size-[13px]" />
          {t("review.panel.askOnGithub")}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="left" align="start" className="w-[300px] p-2">
        <div className="px-1.5 py-1 text-xs font-medium text-faint">{t("task.prBar.ask.title")}</div>
        <label className="mb-1.5 flex h-8 items-center gap-2 rounded-md border border-control-line bg-surface px-2 text-sm text-faint focus-within:outline-2 focus-within:outline-teal">
          <SearchIcon aria-hidden className="size-[14px]" />
          <input
            autoFocus
            value={query}
            onChange={(event) => { setQuery(event.target.value); }}
            placeholder={t("task.prBar.ask.find")}
            aria-label={t("task.prBar.ask.find")}
            className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
          />
        </label>
        <ul role="list" className="max-h-[200px] overflow-y-auto">
          {shown.map((choice) => (
            <li key={choice.memberId}>
              <button
                type="button"
                disabled={ask.isPending || choice.asked}
                onClick={() => { ask.mutate({ taskId, taskRepoId, memberId: choice.memberId }); }}
                className="flex h-8 w-full items-center gap-2 rounded-sm px-1.5 text-left text-ui text-text hover:bg-sel disabled:opacity-60"
              >
                <span aria-hidden className="inline-grid size-5 shrink-0 place-items-center rounded-full bg-line-2 text-[9px] font-semibold text-text">{initials(choice.name)}</span>
                <span className="min-w-0 truncate">{choice.name}</span>
                <span className="ml-auto shrink-0 font-mono text-xs text-faint">{choice.asked ? t("task.prBar.ask.asked") : choice.login}</span>
              </button>
            </li>
          ))}
        </ul>
        {choices.data !== undefined && shown.length === 0 ? (
          <p className="px-1.5 py-1.5 text-xs text-faint">{choices.data.length === 0 ? t("task.prBar.ask.none") : t("task.prBar.ask.noMatch")}</p>
        ) : null}
        {refusal !== null || ask.error !== null ? (
          <p role="alert" className="px-1.5 pt-1 text-xs text-red">{refusal ?? errorText(ask.error)}</p>
        ) : null}
        <p className="mt-1.5 border-t border-line px-1.5 pt-1.5 text-xs text-faint">
          {isDriver || driverName === null ? t("task.prBar.ask.noteYou") : t("task.prBar.ask.note", { name: driverName })}
        </p>
      </PopoverContent>
    </Popover>
  );
};

const ReviewerRows = ({
  taskId,
  pr,
  meId,
  canAskGithub,
  driverName,
  isDriver,
}: {
  readonly taskId: TaskId;
  readonly pr: ReviewPipelinePr;
  readonly meId: string | null;
  readonly canAskGithub: boolean;
  readonly driverName: string | null;
  readonly isDriver: boolean;
}) => (
  <PropGroup
    title={
      <span className="flex items-center justify-between gap-2">
        <span>{t("review.panel.githubReviewers")}</span>
        <span className="font-normal text-faint">{t("review.panel.optionalGithub")}</span>
      </span>
    }
  >
    {pr.reviewers.length === 0 ? (
      <p className="text-sm text-faint">{t("review.panel.nobody")}</p>
    ) : (
      <ul data-testid="review-reviewers">
        {pr.reviewers.map((reviewer, index) => {
          const name = reviewer.member?.name ?? (reviewer.team === null ? (reviewer.login ?? "") : `@${reviewer.team}`);
          return (
            <li key={`${String(index)}-${name}`} className="flex min-h-[30px] items-center gap-2 text-ui" title={reviewer.source} data-reviewer={name}>
              {reviewer.team === null ? (
                <span aria-hidden className="inline-grid size-5 shrink-0 place-items-center rounded-full bg-line-2 text-[9.5px] font-semibold text-text">{initials(name)}</span>
              ) : (
                <UsersIcon aria-hidden className="size-[15px] shrink-0 text-faint" />
              )}
              <span className={cn("min-w-0 truncate", reviewer.member === null ? "font-mono text-sm text-text" : "text-text")}>{name}</span>
              {reviewer.member !== null && reviewer.member.memberId === meId ? <span className="text-faint">{t("review.panel.you")}</span> : null}
              {reviewer.member === null && reviewer.team === null ? <span className="text-xs text-faint" title={t("review.panel.notLinkedHelp")}>{t("review.panel.notInOstra")}</span> : null}
              <span className={cn("ml-auto shrink-0 text-sm", reviewer.team !== null ? "text-faint" : reviewer.state === "approved" || reviewer.state === "changes_requested" ? "text-text" : "text-muted")}>
                {reviewer.state === "approved" ? <CheckIcon aria-hidden className="mr-1 inline size-[13px] text-green" /> : null}
                {reviewerStateWords(reviewer)}
              </span>
            </li>
          );
        })}
      </ul>
    )}
    <div className="mt-1.5 flex items-center justify-between gap-2">
      <p className="text-xs text-faint">{t("review.panel.onGithub")}</p>
      {canAskGithub && pr.state === "pr_open" && pr.prNumber !== null ? (
        <ReviewerAskPopover taskId={taskId} taskRepoId={pr.taskRepoId} driverName={driverName} isDriver={isDriver} />
      ) : null}
    </div>
  </PropGroup>
);

const PrGroup = ({ pr, pipeline, driver }: { readonly pr: ReviewPipelinePr; readonly pipeline: ReviewPipeline; readonly driver: string | null }) => {
  const href = pr.prUrl === null ? null : safeHref(pr.prUrl);
  const ci = prCiRow(pr.ci);
  const aiRan = pipeline.aiReviewOn || pipeline.runs.length > 0;
  return (
    <PropGroup title={pr.prNumber === null ? t("review.panel.branchMeta") : t("review.panel.thisPr")}>
      <PropRow label={t("review.panel.driver")} labelWidth={96}><span className="truncate">{driver ?? "–"}</span></PropRow>
      <PropRow label={t("review.panel.branch")} labelWidth={96}><span className="truncate font-mono text-sm" title={pr.branch}>{middleTruncate(pr.branch, 26)}</span></PropRow>
      <PropRow label={t("review.panel.head")} labelWidth={96}><span className="font-mono text-sm">{pr.headSha?.slice(0, 7) ?? "–"}</span></PropRow>
      <PropRow label={t("review.panel.ci")} labelWidth={96}>
        {ci.mark === "passed" ? <CheckIcon aria-hidden className="text-green" /> : ci.mark === "failed" ? <XIcon aria-hidden className="text-red" /> : ci.mark === "running" ? <LoaderCircleIcon aria-hidden className="animate-spin" /> : null}
        <span className={cn(ci.mark === "failed" && "truncate", ci.mark === "quiet" && "text-faint")}>{ci.words}</span>
      </PropRow>
      <PropRow label={t("review.panel.aiReview")} labelWidth={96}><span className="truncate" data-testid="review-ai-summary">{findingsSummary(aiRan, pr.findings)}</span></PropRow>
      {pr.prNumber === null ? null : (
        <PropRow label={t("review.panel.pr")} labelWidth={96}>
          {href === null ? <span className="text-faint">–</span> : (
            <a href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-teal hover:underline">#{pr.prNumber}</a>
          )}
          <span className="text-muted">· {pr.state === "merged" ? t("review.pr.merged") : pr.state === "closed_unmerged" ? t("review.pr.closed") : t("review.pr.open")}</span>
        </PropRow>
      )}
    </PropGroup>
  );
};

export const ReviewProperties = ({
  taskId,
  selectedPrId,
  selectedRound,
  meId,
  driverName,
  isDriver,
  canAskGithub,
}: {
  readonly taskId: TaskId;
  readonly selectedPrId: string | null;
  readonly selectedRound: number | null;
  readonly meId: string | null;
  readonly driverName: string | null;
  readonly isDriver: boolean;
  readonly canAskGithub: boolean;
}) => {
  const trpc = useTRPC();
  const pipelineQuery = useQuery(
    trpc.review.pipeline.queryOptions({
      taskId,
      ...(selectedRound === null ? {} : { round: selectedRound }),
    }),
  );
  const pipeline = pipelineQuery.data;
  if (pipeline === undefined) return null;
  const pr = pipeline.prs.find((one) => one.taskRepoId === selectedPrId) ?? pipeline.prs[0];
  return (
    <PropDensity value="compact">
      <div data-testid="review-properties">
        <ReviewPipelineGroup pipeline={pipeline} />
        <TicketGroup ticket={pipeline.ticket} />
        {pr === undefined ? null : (
          <>
            <ReviewerRows taskId={taskId} pr={pr} meId={meId} canAskGithub={canAskGithub} driverName={driverName} isDriver={isDriver} />
            <PrGroup pr={pr} pipeline={pipeline} driver={driverName} />
          </>
        )}
      </div>
    </PropDensity>
  );
};
