"use client";

import { ArrowUpRightIcon, ChevronRightIcon, CircleCheckIcon, CircleXIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { RunnerKind } from "@/components/runners/runners-view";
import { TaskMemory } from "@/components/memory/task-memory";
import { PropDensity, PropGroup, PropRow } from "@/components/shell/page-frame";
import { SlackMark } from "@/components/slack/slack-mark";
import { initials } from "@/components/shell/user-menu";
import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { formatDuration, formatElapsed, formatTokens } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";
import { safeHref } from "@/task/renderers";
import { checksRow, ciRow } from "@/task/thread/words";

import { TaskAttachmentsGroup } from "./attachments/attachments-group";
import { profileDisplayName } from "../agent-profiles/profile-words";
import { TaskConnectorsGroup } from "./attachments/linked-docs-section";
import type { ActiveTaskConnector } from "./attachments/linked-docs-section";
import { KeyRow } from "./no-key";
import { ReasoningRow } from "./task-effort";
import { boxRowWords, savedWorkWords, tokensWords } from "./task-properties-words";
import type { PanelTurns, RowWords } from "./task-properties-words";
import { SpendValue, spendText } from "./task-ticket";
import { boxSizeText } from "./task-waiting-words";
import { slackThreadHint, slackThreadLabel } from "./task-slack-origin";
import { planRowText } from "./task-words";

// Owner: ticket 16 (milestone 10, F-151/c3), simplified on 2026-12-10 (F-151's dated note,
// `brand/app-targets/task-review-simpler/`, rules 15 and 16, choices 17 to 20): five plain rows a
// member reads (Ticket when there is one, Pull request, Driven by, Agent with its model as a tag,
// Time, and Cost only from 80% of the budget, in amber), then Files and Memory when the task has
// some, then one Details disclosure, folded by default and remembered per member, with today's
// rows in plainer groups (Task, Cost, Code, Runner, Tries) and the Event log's link at its end.
// Nothing is lost from today: it moved under Details.

type Task = RouterOutputs["tasks"]["get"];

/** The task kinds that never push (ADR 0028 amended): a refine task, and a review task. */
export const readOnlyKind = (kind: Task["kind"]): boolean => kind === "refine" || kind === "review";

const Mono = ({ children, className }: { readonly children: ReactNode; readonly className?: string }) => (
  <span className={cn("truncate font-mono text-[13.5px]", className)}>{children}</span>
);

/** What follows a value, after ` · `, in `--faint` (`Idle · stops in 11 min`, `3 of 3 passed · in the box`). */
const Tail = ({ children, mono = false }: { readonly children: ReactNode; readonly mono?: boolean }) => (
  <span className={cn("min-w-0 truncate text-[13px] text-faint", mono && "font-mono")}>
    <span aria-hidden>· </span>
    {children}
  </span>
);

/** A row's value and its `--faint` tail. */
const Words = ({ words, testId, monoTail = false }: { readonly words: RowWords; readonly testId: string; readonly monoTail?: boolean }) => (
  <span className="flex min-w-0 items-center gap-[7px]" data-testid={testId}>
    <span className="shrink-0">{words.value}</span>
    {words.detail === null ? null : <Tail mono={monoTail}>{words.detail}</Tail>}
  </span>
);

/** The 18px avatar beside a member's name: the only marker a value may carry besides the marks. */
const Avatar = ({ name }: { readonly name: string }) => (
  <span aria-hidden className="inline-grid size-[18px] shrink-0 place-items-center rounded-full bg-line-2 text-[9.5px] font-semibold text-text">
    {initials(name)}
  </span>
);

/** The 11px ring that turns while something runs (milestone 8's `.spin`), still with reduced motion. */
const Spin = () => <span aria-hidden className="size-[11px] shrink-0 animate-spin rounded-full border-[1.75px] border-line-2 border-t-teal motion-reduce:animate-none" />;

/** A 13px mark: a passed check or job green, a failed one red (colour never alone: the words say it too). */
const Mark = ({ failed }: { readonly failed: boolean }) =>
  failed ? <CircleXIcon aria-hidden className="size-[13px]! text-red!" /> : <CircleCheckIcon aria-hidden className="size-[13px]! text-green!" />;

/** A link out, teal, with the 12px `↗` (`#483 ↗`). */
const Out = ({ href, children, testId }: { readonly href: string; readonly children: ReactNode; readonly testId?: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-[3px] text-teal hover:underline [&_svg]:size-3! [&_svg]:text-teal!" {...(testId === undefined ? {} : { "data-testid": testId })}>
    {children}
    <ArrowUpRightIcon aria-hidden />
  </a>
);

/** Whether a repo's current PR is a draft (task-checks.md: `git-pull-request-draft`, `#483 · draft`). */
export const prIsDraft = (repo: Task["repos"][number]): boolean =>
  repo.pr !== null && repo.pr.state === "open" && repo.pullRequests.some((pr) => pr.number === repo.pr?.number && pr.draft);

/** ostra's checks of the newest turn, as the Checks tab counts them. */
export type ChecksSummary = { readonly failing: number; readonly passed: number; readonly running: boolean };

/** Details' Code `Before push` row (was `ostra's checks`): `3 of 3 passed`, the box's own checks. */
const ChecksRow = ({ checks }: { readonly checks: ChecksSummary }) => {
  const words = checksRow({ passed: checks.passed, failed: checks.failing, total: checks.passed + checks.failing }, t);
  return (
    <PropRow label={t("taskPage.panel.beforePush")}>
      <span className="flex min-w-0 items-center gap-[7px]" data-testid="task-checks-row" data-checks={checks.running ? "running" : checks.failing > 0 ? "failed" : "passed"}>
        {checks.running ? <Spin /> : <Mark failed={checks.failing > 0} />}
        <span className={cn("shrink-0", !checks.running && checks.failing > 0 && "text-red")}>{checks.running ? t("checks.property.running") : words.value}</span>
      </span>
    </PropRow>
  );
};

/** Details' Code `Checks` row: the code host's checks on the PR's head, in jobs: `Passed · 4 jobs on GitHub`. */
const CiRow = ({ ci }: { readonly ci: NonNullable<Task["repos"][number]["ci"]> }) => {
  const words = ciRow(ci, t);
  return (
    <PropRow label={t("taskPage.panel.checks")}>
      <span className="flex min-w-0 items-center gap-[7px]" data-testid="code-ci" data-ci={ci.state}>
        {ci.state === "running" ? <Spin /> : ci.state === "none" ? null : <Mark failed={ci.state === "failed"} />}
        <span className={cn("shrink-0", ci.state === "failed" && "text-red", ci.state === "none" && "text-faint")}>{words.state}</span>
        <Tail>{words.detail === null ? t("taskPage.panel.onGitHub") : t("taskPage.panel.jobsOnGitHub", { jobs: words.detail })}</Tail>
      </span>
    </PropRow>
  );
};

/** A PR's state after its number: `· Open` faint, `· Merged` green, `· Draft`, `· Closed unmerged`. */
const PrState = ({ repo }: { readonly repo: Task["repos"][number] }) =>
  repo.pr === null ? null : (
    <span className={cn("shrink-0 text-[13px]", repo.pr.state === "merged" ? "text-green" : "text-faint")} data-pr-state={repo.pr.state}>
      <span aria-hidden>· </span>
      {prIsDraft(repo) ? t("taskPage.prState.draft") : t(`taskPage.prState.${repo.pr.state}`)}
    </span>
  );

/** An earlier PR's state in Details' Code group: `Open`, `Draft`, `Merged` or `Closed unmerged`. */
export const earlierPrStateWords = (pr: Pick<Task["repos"][number]["pullRequests"][number], "state" | "draft">): string => {
  if (pr.draft && pr.state === "open") return t("taskPage.prState.draft");
  switch (pr.state) {
    case "open":
      return t("taskPage.prState.open");
    case "merged":
      return t("taskPage.prState.merged");
    case "closed_unmerged":
      return t("taskPage.prState.closed");
    default:
      return pr.state satisfies never;
  }
};

/** A repo's rows in Details' Code group: Repo, Branch, its earlier PRs, ostra's checks (once), and the code host's on its PR's head. */
const RepoRows = ({ repo, checks }: { readonly repo: Task["repos"][number]; readonly checks: ReactNode }) => (
  <div>
    <PropRow label={t("taskPage.repo")}><Mono>{repo.fullName}</Mono></PropRow>
    <PropRow label={t("taskPage.branch")}><Mono><span title={repo.branchName}>{repo.branchName}</span></Mono></PropRow>
    {repo.pullRequests.filter((pr) => pr.number !== repo.pr?.number).map((pr) => (
      <PropRow key={pr.number} label={t("taskPage.pr")}>
        <a href={safeHref(pr.url) ?? "#"} target="_blank" rel="noopener noreferrer" className="text-teal hover:underline" data-testid="pr-earlier">#{pr.number}</a>
        <Tail>{earlierPrStateWords(pr)}</Tail>
      </PropRow>
    ))}
    {repo.pr === null || repo.ci === null ? null : <CiRow ci={repo.ci} />}
    {checks}
  </div>
);

/** A review task's `Result` (rule 16): `Nothing to fix · 1 suggestion`, or `2 to fix · 1 suggestion`. */
const resultWords = (review: NonNullable<Task["review"]>): { readonly value: string; readonly detail: string | null } => ({
  value: review.blocking === 0 ? t("taskPage.panel.resultClean") : t("taskPage.panel.resultToFix", { n: review.blocking }),
  detail: review.nits === 0 ? null : plural(review.nits, "taskPage.panel.suggestions.one", "taskPage.panel.suggestions.other"),
});

/** A review task's figures in Details (`Review`): the blocking findings, the nits, its round. */
const ResultGroup = ({ review }: { readonly review: NonNullable<Task["review"]> }) => (
  <PropGroup title={t("taskPage.panel.review")}>
    <PropRow label={t("taskPage.panel.round")}>
      <span className="flex items-center gap-[7px]" data-testid="task-round">
        <Mono>{review.round}</Mono>
        {review.limit === null ? null : <span className="text-muted">{t("taskPage.panel.roundOf", { limit: review.limit })}</span>}
      </span>
    </PropRow>
    <PropRow label={t("taskPage.panel.blocking")}>
      <span data-testid="task-blocking">{review.blocking === 0 ? t("taskPage.panel.none") : <Mono>{review.blocking}</Mono>}</span>
    </PropRow>
    <PropRow label={t("taskPage.panel.nits")}>
      <span data-testid="task-nits">{review.nits === 0 ? t("taskPage.panel.none") : <Mono>{review.nits}</Mono>}</span>
    </PropRow>
  </PropGroup>
);

/** A review task's `Reviews` row: the PR it reviews (a link to it on the code host), then its code task's key in `--faint`. */
const ReviewsRow = ({ review, prs }: { readonly review: NonNullable<Task["review"]>; readonly prs: NonNullable<Task["reviewOf"]>["prs"] }) => {
  const pr = review.prNumber === null ? null : { number: review.prNumber, href: safeHref(prs.find((one) => one.number === review.prNumber)?.url ?? "") };
  return (
    <PropRow label={t("taskPage.panel.reviews")}>
      <span className="flex min-w-0 items-center gap-[7px]" data-testid="task-reviews">
        {pr === null ? null : pr.href === null ? (
          <span className="shrink-0 text-teal">{t("taskPage.prButton", { n: pr.number })}</span>
        ) : (
          <Out href={pr.href}>{t("taskPage.prButton", { n: pr.number })}</Out>
        )}
        <span className="min-w-0 truncate text-[13px] text-faint">
          {pr === null ? null : <span aria-hidden>· </span>}
          {review.codeTask.key}
        </span>
      </span>
    </PropRow>
  );
};

/** Cost joins the rows from 80% of the budget (choice 19); below that it's only in Details. */
export const costNear = (spend: Task["spend"]): boolean => spend.cap > 0 && spend.spent >= spend.cap * 0.8;

/** The panel's rows: 104px keys (96px and the 8px gap), 30px rows (`.tp .prop`). */
const Row = ({ label, children, testId }: { readonly label: string; readonly children: ReactNode; readonly testId?: string }) => (
  <PropRow label={label} labelWidth={96} className="min-h-[30px]">
    <span className="flex min-w-0 items-center gap-[7px]" {...(testId === undefined ? {} : { "data-testid": testId })}>{children}</span>
  </PropRow>
);

/** Details: one disclosure at the panel's foot, folded by default and remembered per member (choice 20). */
const Details = ({ open, onOpen, children }: { readonly open: boolean; readonly onOpen: (open: boolean) => void; readonly children: ReactNode }) => {
  const id = useId();
  return (
    <div className="mt-3 border-t border-line pt-2" data-testid="task-details" data-open={open ? "true" : "false"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => { onOpen(!open); }}
        className="-ml-1.5 flex h-[30px] w-fit items-center gap-1.5 rounded-md px-1.5 text-[13.5px] font-medium text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal"
        data-action="details-fold"
      >
        <ChevronRightIcon aria-hidden className={cn("size-[15px] text-faint transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        {t("taskPage.panel.details")}
      </button>
      {/* Folded, the rows stay in the page but out of view and out of the accessibility tree. */}
      <div id={id} hidden={!open} className="pt-0.5">
        <PropDensity value="details">{children}</PropDensity>
      </div>
    </div>
  );
};

/**
 * The properties panel (F-151, simplified 2026-12-10): five plain rows a member reads, then Files
 * and Memory when there are some, then Details with everything else. Its Tokens, Cache, Cost and
 * Agent time rows are F-084's, under Details' Cost.
 */
export const Properties = ({ task, meId = null, tokens, reasoningTokens, context, now, onTakeOver, takingOver, ticket, draft = null, rounds = null, effort, noKey, projectName, checks, turns, details, eventLogHref, activeConnectors = [], meetingNotesSection = null }: {
  readonly task: Task;
  /** The member viewing: the driver row says ` · you` when it's them. */
  readonly meId?: string | null;
  /** The newest turn's checks, for Details' `Before push` row (task-checks.md); `null` when none ran. */
  readonly checks: ChecksSummary | null;
  /** F-137: the Effort row, built by the view (it holds the change's mutation). */
  readonly effort: ReactNode;
  /** F-135: queued with no key for its model. */
  readonly noKey: boolean;
  readonly projectName: string;
  readonly tokens: { readonly inputTokens: number; readonly outputTokens: number; readonly estimated: boolean };
  /** F-137: the reasoning tokens inside `out`, from the stream's fold. */
  readonly reasoningTokens: number;
  readonly context: { readonly used: number; readonly size: number } | null;
  readonly now: number;
  readonly onTakeOver: () => void;
  readonly takingOver: boolean;
  /** The ticket's groups (ticket 36): under Details, after Task. */
  readonly ticket: ReactNode;
  /** A refine task's draft groups: in view, since the draft is what it makes (rule 16). */
  readonly draft?: ReactNode;
  /** Milestone 6's rounds, under Details as `Tries`. */
  readonly rounds?: ReactNode;
  readonly turns: PanelTurns;
  /** Details' fold: open or not, the member's remembered choice. */
  readonly details: { readonly open: boolean; readonly onOpen: (open: boolean) => void };
  /** The Event log's place, for the link at Details' end (the tab went, the maintainer's 2026-12-10 choice). */
  readonly eventLogHref: string;
  /** Milestone 16 (F-178/c4): active MCP connectors allowed on this task's project. */
  readonly activeConnectors?: readonly ActiveTaskConnector[];
  /** Milestone 17 (F-182/c2): project meeting notes attached to this task with attach/detach picker. */
  readonly meetingNotesSection?: ReactNode;
}) => {
  const usage = task.usage?.totals ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, spentMicroUsd: null, agentMs: 0, estimated: false };
  const live = { inputTokens: Math.max(tokens.inputTokens, task.session?.inputTokens ?? 0), outputTokens: Math.max(tokens.outputTokens, task.session?.outputTokens ?? 0) };
  const boxSize = task.box?.size ?? null;
  // A released box's runner is the one the task last ran on (`s3.md`); a reopen picks one again, so its kinds go with the box.
  const released = task.box?.state === "released";
  const review = task.kind === "review" ? task.review : null;
  const handedIn = review !== null && (review.state === "ready" || review.state === "submitted" || review.state === "posted");
  // The Checks tab's count of the newest turn (it knows a run in progress), else what the newest save counted.
  const boxChecks = checks ?? (turns.savedChecks === null ? null : { failing: turns.savedChecks.failed, passed: turns.savedChecks.passed, running: false });
  const checksRow = boxChecks === null ? null : <ChecksRow checks={boxChecks} />;
  // A finished task's time is how long it ran, to its last turn's end (`s3.md`: `9 min`); else it counts on (choice 18).
  const finished = task.state === "done" || task.state === "merged" || task.state === "stopped";
  const lastEnd = Math.max(0, ...(task.usage?.turns ?? []).map((turn) => turn.endedAt ?? 0));
  const timeEnd = finished && lastEnd > task.createdAt ? lastEnd : now;
  const withPrs = task.repos.filter((repo) => repo.pr !== null);
  const connection = task.ticket?.connection ?? null;
  const near = costNear(task.spend);
  const result = review !== null && handedIn ? resultWords(review) : null;
  return (
    <PropDensity value="compact">
      <div data-testid="task-properties">
        <div className="pb-1" data-testid="task-rows">
          {task.slackThread === null ? null : (
            <PropRow label={t("taskSlack.propertiesLabel")} labelWidth={96} className="min-h-[30px] items-start py-[5px]" labelClassName="leading-5">
              <span className="flex min-w-0 items-start gap-[7px]" data-testid="task-slack-thread-row">
                <SlackMark size={14} className="mt-[3px]" />
                {safeHref(task.slackThread.threadUrl) === null ? (
                  <span className="min-w-0 break-words leading-5 text-text">{slackThreadLabel(task.slackThread)}</span>
                ) : (
                  <a
                    href={safeHref(task.slackThread.threadUrl) ?? "#"}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="task-slack-thread-link"
                    className="inline min-w-0 break-words leading-5 text-teal hover:underline"
                  >
                    <span>{slackThreadLabel(task.slackThread)}</span>
                    <ArrowUpRightIcon aria-hidden className="ml-[3px] inline size-3 -translate-y-px text-teal" />
                  </a>
                )}
              </span>
            </PropRow>
          )}
          {task.ticket === null ? null : (
            <Row label={t("taskPage.panel.ticket")} testId="task-ticket-row">
              {connection === null ? null : <TrackerMark kind={connection.kind} size={trackerMarkAt.property.size} label={false} />}
              <Out href={safeHref(task.ticket.url) ?? "#"}>{task.ticket.key}</Out>
            </Row>
          )}
          {review === null ? null : <ReviewsRow review={review} prs={task.reviewOf?.prs ?? []} />}
          {result === null ? null : (
            <Row label={t("taskPage.panel.result")} testId="task-result">
              <span className="shrink-0">{result.value}</span>
              {result.detail === null ? null : <Tail>{result.detail}</Tail>}
            </Row>
          )}
          {task.kind !== "code" ? null : withPrs.length <= 1 ? (
            <Row label={t("taskPage.panel.pullRequest")} testId="task-pr-row">
              {withPrs[0]?.pr === undefined || withPrs[0].pr === null ? <span className="text-[13px] text-faint">{t("taskPage.noPr")}</span> : (
                <>
                  <Out href={safeHref(withPrs[0].pr.url) ?? "#"} testId="pr-link">#{withPrs[0].pr.number}</Out>
                  <PrState repo={withPrs[0]} />
                </>
              )}
            </Row>
          ) : (
            <PropRow label={t("taskPage.panel.pullRequests")} labelWidth={96} className="items-start py-[5px]" labelClassName="leading-[22px]">
              <span className="flex min-w-0 flex-col items-start leading-[22px]" data-testid="task-pr-row">
                {withPrs.map((repo) => repo.pr === null ? null : (
                  <span key={repo.repoId} className="inline-flex min-w-0 items-center gap-[7px]">
                    <Out href={safeHref(repo.pr.url) ?? "#"} testId="pr-link">#{repo.pr.number}</Out>
                    <span className="min-w-0 truncate text-[13px] text-faint">{repo.fullName.slice(repo.fullName.indexOf("/") + 1)}</span>
                    {repo.pr.state === "open" ? null : <PrState repo={repo} />}
                  </span>
                ))}
              </span>
            </PropRow>
          )}
          {/* A review task nobody drives says nothing of a driver (`s3.md`). */}
          {task.kind === "review" && task.driver === null ? null : (
            <Row label={t("taskPage.panel.drivenBy")} testId="task-driver">
              {task.driver === null ? <span className="text-faint">–</span> : (
                <>
                  <Avatar name={task.driver.name} />
                  <span className="truncate">{task.driver.name}</span>
                  {task.driver.memberId === meId ? <Tail>{t("taskPage.panel.you")}</Tail> : null}
                </>
              )}
              {task.capabilities.takeOver ? (
                <>
                  {task.driver === null ? null : <span aria-hidden className="text-faint">·</span>}
                  <Button variant="link" className="text-ui font-normal" onClick={onTakeOver} disabled={takingOver} data-action="take-over">{t("taskPage.takeOver")}</Button>
                </>
              ) : null}
            </Row>
          )}
          {task.agent === null ? null : (
            // The agent's name stays whole and the model's tag moves under it when the two don't fit
            // (the maintainer, 2026-12-10: `Open…` beside `DeepSeek V4.1 Flash`); only a tag wider than
            // the column truncates, its full name on hover.
            <PropRow label={t("taskPage.agent")} labelWidth={96} className="min-h-[30px] items-start py-[5px]" labelClassName="leading-5">
              <span className="flex min-w-0 flex-wrap items-center gap-x-[7px] gap-y-1" data-testid="task-agent">
                <span className="shrink-0 leading-5" data-testid="task-agent-name">{task.agent.agentName}</span>
                {task.agent.model === null ? null : (
                  // The model is a small tag beside the agent's name, as Linear shows it.
                  <span className="h-5 min-w-0 max-w-full truncate rounded-[5px] border border-line-2 px-1.5 text-xs leading-[18px] text-muted" title={task.agent.model.name} data-testid="task-model-tag">{task.agent.model.name}</span>
                )}
              </span>
            </PropRow>
          )}
          {/* In the panel's own face, tabular: a monospace space read as a gap (`16  d`). */}
          <Row label={t("taskPage.time")}><span className="truncate tabular-nums" data-testid="task-time">{formatElapsed(task.createdAt, timeEnd)}</span></Row>
          {near ? (
            <Row label={t("taskPage.panel.cost")} testId="task-cost-near">
              <span className="inline-flex items-baseline gap-[5px] text-amber-text">
                <span className="font-mono">{spendText(task.spend).split(" ")[0]}</span>
                <span>{spendText(task.spend).split(" ").slice(1).join(" ")}</span>
              </span>
            </Row>
          ) : null}
          {review === null ? null : (
            <PropRow label="" labelWidth={96} className="min-h-[30px]">
              <Link href={`/tasks/${review.codeTask.id}?tab=review`} className="truncate text-teal hover:underline" data-testid="task-open-review">{t("taskPage.panel.openReview")}</Link>
            </PropRow>
          )}
          {task.slackThread === null ? null : (
            <p className="mt-2 text-xs leading-[18px] text-faint" data-testid="task-slack-thread-hint">
              {slackThreadHint(task.slackThread)}
            </p>
          )}
        </div>
        {draft}
        <TaskAttachmentsGroup taskId={task.id} pr={task.repos.flatMap((repo) => (repo.pr === null ? [] : [{ number: repo.pr.number, url: repo.pr.url }]))[0] ?? null} />
        <TaskMemory taskId={task.id} />
        <TaskConnectorsGroup connectors={activeConnectors} linkedDocs={task.linkedDocs} />
        {meetingNotesSection}
        <Details open={details.open} onOpen={details.onOpen}>
          <PropGroup title={t("taskPage.panel.task")}>
            <PropRow label={t("taskPage.panel.startedBy")}>
              {task.creator === null ? <span className="text-faint">–</span> : (
                <>
                  <Avatar name={task.creator.name} />
                  <span className="truncate" data-testid="task-started-by">{task.creator.name}</span>
                </>
              )}
            </PropRow>
            {task.kind === "code" ? null : (
              <PropRow label={t("taskPage.panel.kind")}><span data-testid="task-kind">{task.kind === "refine" ? t("draft.kindRefine") : t("taskPage.panel.aiReview")}</span></PropRow>
            )}
            {task.agent?.model === null || task.agent?.model === undefined ? null : (
              <PropRow label={t("taskPage.model")}>
                <span className="max-w-full shrink-0 truncate">{task.agent.model.name}</span>
                {task.session?.providerName === undefined || task.session.providerName === null ? null : (
                  <span className="min-w-0 truncate" data-testid="task-key">
                    <span className="text-faint">{t("noKey.keyPrefix")}</span> <span className="font-mono text-[13px]">{task.session.providerName}</span>
                  </span>
                )}
              </PropRow>
            )}
            {noKey ? <KeyRow providerName={null} projectName={projectName} /> : null}
            {effort}
            <PropRow label={t("taskAnswers.usage.profile")}>
              {task.agent === null ? <span className="text-faint">{t("taskAnswers.usage.none")}</span> : <span className="truncate" data-testid="task-profile">{profileDisplayName(task.agent)}</span>}
              {task.agent?.builtInKind === null || task.agent?.builtInKind === undefined ? null : <Chip className="h-[19px] shrink-0 px-[5px] text-[11px]">{t("draft.builtIn")}</Chip>}
            </PropRow>
            {task.plan === null ? null : <PropRow label={t("taskAnswers.usage.plan")}><span className="truncate" data-testid="task-plan-row">{planRowText(task.plan)}</span></PropRow>}
            {task.kind === "refine" ? (
              <PropRow label={t("draft.pushes")}><span className="truncate text-muted" data-testid="task-pushes">{task.state === "done" ? t("draft.pushesNoneDone") : t("draft.pushesNone")}</span></PropRow>
            ) : null}
          </PropGroup>
          {review !== null && handedIn ? <ResultGroup review={review} /> : null}
          {ticket}
          <PropGroup title={t("taskPage.panel.cost")}>
            <PropRow label={t("taskPage.panel.soFar")}>
              <span className="flex min-w-0 items-center gap-1.5 truncate" data-testid="task-spend" data-reached={task.spend.reached}><SpendValue spend={task.spend} /></span>
            </PropRow>
            <PropRow label={t("taskPage.tokens")}>
              <Mono className="text-[13px]"><span data-testid="task-tokens">{tokensWords(usage, live, usage.estimated)}</span></Mono>
              {/* F-089: a call whose endpoint reported no usage was estimated by the key proxy, and the count says so. */}
              {tokens.estimated ? (
                <span data-testid="task-tokens-estimated" className="truncate text-[12.5px] text-faint" title={t("taskPage.estimatedHelp")}>
                  {t("taskPage.estimated")}
                </span>
              ) : null}
            </PropRow>
            <ReasoningRow tokens={Math.max(reasoningTokens, usage.reasoningTokens)} />
            {/* F-084: the four kinds of tokens; the cache's two once a call read or wrote it. */}
            {usage.cacheReadTokens + usage.cacheWriteTokens === 0 ? null : (
              <PropRow label={t("taskAnswers.usage.cache")}>
                <Mono className="text-[13px]"><span data-testid="task-cache">{formatTokens(usage.cacheReadTokens)} {t("taskAnswers.usage.read")} · {formatTokens(usage.cacheWriteTokens)} {t("taskAnswers.usage.write")}</span></Mono>
              </PropRow>
            )}
            {usage.agentMs === 0 ? null : (
              <PropRow label={t("taskAnswers.usage.agentTime")}><Mono className="text-[13px]"><span data-testid="task-agent-time">{formatDuration(usage.agentMs)}</span></Mono></PropRow>
            )}
          </PropGroup>
          {/* A review or refine task has no branch or PR of its own (the README's choice 10). */}
          {task.kind === "code" ? (
            <PropGroup title={t("taskPage.code")}>
              {task.repos.map((repo, index) => (
                <RepoRows key={repo.repoId} repo={repo} checks={task.repos.length === 1 && index === 0 ? checksRow : null} />
              ))}
              {task.repos.length === 1 ? null : checksRow}
            </PropGroup>
          ) : null}
          <PropGroup title={t("taskPage.panel.runner")}>
            <PropRow label={t("taskPage.panel.runsOn")}>
              {task.runner === null ? <span className="text-faint">{released ? t("taskPage.panel.none") : t("taskPage.noRunner")}</span> : <Mono className="text-[13px]">{task.runner.name}</Mono>}
            </PropRow>
            {task.runner === null || released ? null : <PropRow label={t("taskPage.panel.kind")}><RunnerKind runner={task.runner} /></PropRow>}
            {task.box === null ? null : (
              <PropRow label={t("taskPage.box.label")}><Words words={boxRowWords(task.box, task.state, now)} testId="task-box" /></PropRow>
            )}
            {boxSize === null ? null : <PropRow label={t("waitLine.panelBoxSize")}><Mono className="text-[13px]"><span data-testid="task-box-size">{boxSizeText(boxSize)}</span></Mono></PropRow>}
            {context === null ? null : (
              <PropRow label={t("taskPage.context")}>
                <span className="inline-block h-1 w-[54px] shrink-0 overflow-hidden rounded-sm bg-line-2" aria-hidden>
                  <i className="block h-full bg-muted" style={{ width: `${String(Math.min(100, Math.round((context.used / Math.max(1, context.size)) * 100)))}%` }} />
                </span>
                <Mono className="text-[13px] text-muted">{formatTokens(context.used)} / {formatTokens(context.size)}</Mono>
              </PropRow>
            )}
            {/* A review or refine task keeps no work (the README's choice 10). */}
            {readOnlyKind(task.kind) ? null : (
              <PropRow label={t("taskPage.panel.savedWork")}>
                <Words words={savedWorkWords(turns.saved)} testId="task-saved-work" monoTail />
              </PropRow>
            )}
            {turns.anyEnded ? <PropRow label={t("taskPage.panel.turns")}><Mono className="text-[13px]"><span data-testid="task-turns">{turns.count}</span></Mono></PropRow> : null}
          </PropGroup>
          {rounds}
          {task.taskRules.length === 0 ? null : (
            <PropGroup title={t("taskAnswers.usage.rules")}>
              {task.taskRules.map((rule) => (
                <div key={rule.ruleId} className="flex h-6 items-center gap-2 text-[12.5px]" data-testid="task-rule">
                  <span className="min-w-0 flex-1 truncate font-mono text-text-2">{rule.tool} {rule.pattern}</span>
                  <span className="shrink-0 text-xs text-faint">{t("taskAnswers.usage.fromTask", { name: rule.createdBy?.name ?? t("taskPage.someone") })}</span>
                </div>
              ))}
            </PropGroup>
          )}
          <Link href={eventLogHref} className="mt-3 inline-flex h-6 items-center gap-1 text-[13.5px] text-teal hover:underline [&_svg]:size-[13px]" data-testid="event-log-link" scroll={false}>
            {t("taskPage.panel.eventLog")}
            <ChevronRightIcon aria-hidden />
          </Link>
        </Details>
      </div>
    </PropDensity>
  );
};

/** Details' fold as the page keeps it: the member's remembered choice, changed at once and saved. */
export const useDetailsOpen = (remembered: boolean, save: (open: boolean) => void): { readonly open: boolean; readonly onOpen: (open: boolean) => void } => {
  // The remembered choice stands until the member chooses here (the task's data may come after the first render).
  const [chosen, setChosen] = useState<boolean | null>(null);
  return { open: chosen ?? remembered, onOpen: (next) => { setChosen(next); save(next); } };
};
