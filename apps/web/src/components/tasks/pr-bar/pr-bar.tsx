"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleXIcon,
  EllipsisVerticalIcon,
  FileDiffIcon,
  GitMergeIcon,
  LinkIcon,
  ScanSearchIcon,
  SearchIcon,
  UserPlusIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { Popover as PopoverPrimitive } from "radix-ui";
import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { GitHubMark } from "@/components/github/github-mark";
import { initials } from "@/components/shell/user-menu";
import { usePhone } from "@/components/tasks/take-it-local";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetClose, SheetContent } from "@/components/ui/sheet";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";
import { useTRPC } from "@/lib/trpc";
import { safeHref } from "@/task/renderers";

import { aiReviewTip } from "../review/follow-up-words";

import {
  actionWords,
  aiRowWords,
  approvalsMeter,
  checksMeter,
  closedAtWords,
  commentsMeter,
  headlineOf,
  leadOf,
  markOf,
  moreItemsOf,
  refusalWords,
  reviewerName,
  reviewerStateWords,
  sentenceOf,
  shortHeadlineOf,
} from "./pr-bar-words";
import type { Meter, MoreItem, PrBarContext, PrBarMark, PrBarPr, PrBarReviewer, PrBarView, Sentence } from "./pr-bar-words";

// Owner: F-155 and F-156 (2026-12-10, `brand/app-targets/task-review-simpler/`, `html/rb.css`): the
// pull request bar, one slim line directly above the message box. It names the pull request, its
// size, one plain headline and one button whose label follows the state and names GitHub; its
// chevron opens a short summary (GitHub's Overview, distilled): a sentence, meters, the reviewers
// with their states, the AI reviewer when the review is on or ran, and the one rule. Merged or
// closed, it's one line that stays. On a phone it's a 48px row that opens a sheet. Ask for a
// review lists the project's members with a verified GitHub link and asks one through the App.

type Task = RouterOutputs["tasks"]["get"];
type AiReview = NonNullable<Task["aiReview"]>;

/** What a press of Review with AI or Review again does; `null` when the member can't ask. */
export type PrBarAiAsk = { readonly run: () => void; readonly pending: boolean; readonly error: string | null } | null;

export type PrBarProps = {
  readonly taskId: string;
  readonly bar: PrBarView;
  /** The task's title: the summary's head names it when open. */
  readonly title: string;
  readonly meId: string | null;
  readonly context: PrBarContext;
  readonly ai: AiReview | null;
  /** The PR's size (lines added and removed), `null` before the compare is in. */
  readonly size: { readonly added: number; readonly removed: number } | null;
  /** Whether the summary starts open: the member's remembered choice (choice 2). */
  readonly summaryOpen: boolean;
  readonly onSummaryOpen: (open: boolean) => void;
  readonly aiAsk: PrBarAiAsk;
  /** The driver's name, for the Ask menu's note when the viewer isn't them. */
  readonly driver: { readonly memberId: string; readonly name: string } | null;
  readonly now: number;
};

// ── Marks ────────────────────────────────────────────────────────────────────────────────────

/** milestone 8's 12px spinning ring (the summary's 14px), still with reduced motion. */
const Spin = ({ size = 12 }: { readonly size?: number }) => (
  <span aria-hidden style={{ width: size, height: size }} className="shrink-0 animate-spin rounded-full border-[1.75px] border-line-2 border-t-teal motion-reduce:animate-none" />
);

/** The state's mark: a machine at work spins, a person awaited is a ring, your turn amber, done green, wrong red. */
const Mark = ({ mark, big = false }: { readonly mark: PrBarMark; readonly big?: boolean }) => {
  const icon = big ? "size-[18px]" : "size-[15px]";
  const box = big ? "size-[22px]" : "size-4";
  const glyph = (() => {
    switch (mark) {
      case "run":
        return <Spin size={big ? 14 : 12} />;
      case "wait":
        return <CircleDotIcon aria-hidden className={cn(icon, "stroke-[1.75] text-muted")} />;
      case "you":
        return <Dot tone="amber" className="size-2" />;
      case "done":
        return <CircleCheckIcon aria-hidden className={cn(icon, "stroke-[1.75] text-green")} />;
      case "bad":
        return <CircleXIcon aria-hidden className={cn(icon, "stroke-[1.75] text-red")} />;
      case "merged":
        return <GitMergeIcon aria-hidden className={cn(icon, "stroke-[1.75] text-green")} />;
      case "shut":
        return <CircleXIcon aria-hidden className={cn(icon, "stroke-[1.75] text-faint")} />;
      default:
        return mark satisfies never;
    }
  })();
  return <span data-mark={mark} className={cn("inline-grid shrink-0 place-items-center", box)}>{glyph}</span>;
};

const Size = ({ size, className }: { readonly size: { readonly added: number; readonly removed: number } | null; readonly className?: string }) =>
  size === null ? null : (
    <span data-part="pr-size" className={cn("inline-flex shrink-0 gap-[5px] font-mono text-xs", className)} title={t("task.prBar.size", { added: size.added, removed: size.removed })}>
      <span className="text-green">+{size.added}</span>
      <span className="text-red">−{size.removed}</span>
    </span>
  );

/** A member's or login's 22px avatar; a team's is a dashed ring with the people mark. */
const Avatar = ({ reviewer }: { readonly reviewer: PrBarReviewer }) =>
  reviewer.kind === "team" ? (
    <span aria-hidden className="inline-grid size-[22px] shrink-0 place-items-center rounded-full border border-dashed border-line-3 text-muted [&_svg]:size-3"><UsersIcon /></span>
  ) : (
    <span aria-hidden className="inline-grid size-[22px] shrink-0 place-items-center rounded-full bg-line-2 text-[9px] font-semibold text-text">{initials(reviewerName(reviewer))}</span>
  );

const External = () => <ArrowUpRightIcon aria-hidden className="size-[14px]! stroke-[1.75]" />;

// ── The summary ──────────────────────────────────────────────────────────────────────────────

const SentenceText = ({ sentence }: { readonly sentence: Sentence }) => (
  <>
    {sentence.before}
    {sentence.mono === null ? null : <span className="font-mono text-[12.5px] text-text-2">{sentence.mono}</span>}
    {sentence.after}
  </>
);

const meterTone = { green: "bg-green", amber: "bg-amber", red: "bg-red", empty: "bg-line-2" } as const;

/** A meter: its name, its words, where it goes (› in ostra, ↗ on GitHub), and its bar. */
const MeterCell = ({ name, meter, href, inOstra, testId }: { readonly name: string; readonly meter: Meter; readonly href: string | null; readonly inOstra: boolean; readonly testId: string }) => {
  const body = (
    <>
      <span className="flex items-center gap-[7px] text-[13px] text-muted">
        <b className="font-medium text-text">{name}</b>
        <span>{meter.words}</span>
        {inOstra ? <ChevronRightIcon aria-hidden className="ml-auto size-[13px] text-faint" /> : <ArrowUpRightIcon aria-hidden className="ml-auto size-[13px] text-faint" />}
      </span>
      <span aria-hidden className="mt-2 flex h-1 gap-0.5 overflow-hidden rounded-[2px]">
        {meter.parts.map((part, index) => <i key={index} className={cn("block h-full", meterTone[part.tone])} style={{ width: `${String(part.share)}%` }} />)}
      </span>
    </>
  );
  const cell = "block min-w-0 px-3 pb-[11px] pt-[9px] [&+&]:border-l [&+&]:border-line hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal";
  if (href === null) return <div data-meter={testId} className={cell}>{body}</div>;
  return inOstra ? (
    <Link href={href} data-meter={testId} className={cell} aria-label={`${name}: ${meter.words}. ${t("task.prBar.meter.toChecks")}`}>{body}</Link>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" data-meter={testId} className={cell} aria-label={`${name}: ${meter.words}. ${t("task.prBar.meter.toGitHub")}`}>{body}</a>
  );
};

/** The owner of a PR's repo, from its URL (`acme` in `https://github.com/acme/calculator-web/pull/483`). */
const ownerOf = (url: string): string | null => {
  try {
    return new URL(url).pathname.split("/").find((part) => part !== "") ?? null;
  } catch {
    return null;
  }
};

/** A reviewer's row: 32px under the bar, 44px with 15px words in the phone's sheet (the target's `.bsheet .rr`). */
const rowClass = (sheet: boolean): string => cn("flex items-center gap-2.5 text-text-2", sheet ? "min-h-11 text-[15px]" : "min-h-8 text-[14px]");
const rowStateClass = (sheet: boolean): string => (sheet ? "text-[14px]" : "text-[13px]");

const ReviewerRow = ({ pr, reviewer, meId, sheet }: { readonly pr: PrBarPr; readonly reviewer: PrBarReviewer; readonly meId: string | null; readonly sheet: boolean }) => {
  const owner = ownerOf(pr.url);
  // A CODEOWNERS team is stored as `org/slug`, a requested one as its slug: `@org/slug` either way.
  const handle = (slug: string): string => (slug.includes("/") || owner === null ? `@${slug}` : `@${owner}/${slug}`);
  const note =
    reviewer.kind === "team"
      ? reviewer.teamSlug === null ? null : handle(reviewer.teamSlug)
      : reviewer.memberId === null
        ? t("task.prBar.unlinked")
        : pr.driverApprovals.includes(reviewer.memberId)
          ? t("task.prBar.droveTask")
          : null;
  const you = reviewer.state === "waiting" && reviewer.kind === "person" && reviewer.memberId !== null && reviewer.memberId === meId;
  return (
    <div data-reviewer={reviewerName(reviewer)} data-state={reviewer.state} className={rowClass(sheet)}>
      <Avatar reviewer={reviewer} />
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        <span className="truncate">{reviewerName(reviewer)}</span>
        {note === null ? null : <span className={cn("truncate text-faint", rowStateClass(sheet))}>{note}</span>}
      </span>
      <span
        className={cn(
          "ml-auto inline-flex shrink-0 items-center gap-1.5 text-muted [&_svg]:size-[14px] [&_svg]:stroke-[1.75]",
          rowStateClass(sheet),
          reviewer.state === "approved" && "text-green",
          reviewer.state === "changes_requested" && "text-red",
          you && "text-amber-text",
        )}
      >
        {reviewer.state === "approved" ? <CheckIcon aria-hidden /> : reviewer.state === "changes_requested" ? <FileDiffIcon aria-hidden /> : reviewer.state === "waiting" ? <Dot tone={you ? "amber" : "grey"} /> : null}
        {reviewerStateWords(reviewer, meId)}
      </span>
    </div>
  );
};

const AiRow = ({ ai, agent, aiAsk, sheet }: { readonly ai: AiReview | null; readonly agent: string; readonly aiAsk: PrBarAiAsk; readonly sheet: boolean }) => {
  const words = aiRowWords(ai, agent);
  // In the phone's sheet, the row's link and button take its whole 44px height.
  const target = sheet ? "inline-flex min-h-11 items-center" : "";
  return (
    <div data-reviewer="ai" data-state={words.state} className={rowClass(sheet)}>
      <span aria-hidden className="inline-grid size-[22px] shrink-0 place-items-center rounded-full border border-line-2 text-muted [&_svg]:size-3"><ScanSearchIcon /></span>
      {/* The row's link (F-100/c6): its name opens the review task, whatever its state. */}
      {ai?.taskId === null || ai?.taskId === undefined ? <span className="truncate">{t("task.prBar.ai.name")}</span> : (
        <Link href={`/tasks/${ai.taskId}`} title={t("task.system.aiReview.open")} className={cn("truncate rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal", target)} data-action="open-ai-review">
          {t("task.prBar.ai.name")}
        </Link>
      )}
      {words.state === "done" && aiAsk !== null ? (
        <button type="button" className={cn("shrink-0 text-teal hover:underline disabled:opacity-50", rowStateClass(sheet), target)} disabled={aiAsk.pending} onClick={aiAsk.run} data-action="review-again" {...aiTipOf(ai, agent)}>
          {t("task.prBar.ai.again")}
        </button>
      ) : null}
      <span className={cn("ml-auto inline-flex shrink-0 items-center gap-1.5 text-muted", rowStateClass(sheet))}>
        {words.state === "running" ? <Spin size={11} /> : null}
        {words.words}
        {words.tail === null ? null : <span className="text-faint">· {words.tail}</span>}
      </span>
    </div>
  );
};

/** One PR's row when the task has several (choice 7): its mark, repo, number and its own step. */
const PrRow = ({ pr, context, aiBlocking }: { readonly pr: PrBarPr; readonly context: PrBarContext; readonly aiBlocking: number }) => {
  const href = safeHref(pr.url);
  return (
    <div data-pr={pr.number} data-step={pr.step} className="grid min-h-[34px] grid-cols-[16px_128px_52px_minmax(0,1fr)] items-center gap-x-2.5 text-[14px] text-muted">
      <Mark mark={markOf(pr.step)} />
      <span className="truncate font-mono text-[13px] text-text-2">{pr.repoName}</span>
      {href === null ? <span className="text-teal">#{pr.number}</span> : (
        <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-teal hover:underline [&_svg]:size-3">#{pr.number}<ArrowUpRightIcon aria-hidden /></a>
      )}
      <span className="truncate">{headlineOf(pr, context, aiBlocking)}</span>
    </div>
  );
};

/** The summary under the chevron: the headline and its sentence, the meters, the reviewers, the rule. */
const Summary = ({ props, onAsk, sheet = false }: { readonly props: PrBarProps; readonly onAsk: (() => void) | null; readonly sheet?: boolean }) => {
  const { bar, context, ai, meId, taskId, aiAsk } = props;
  const pr = leadOf(bar);
  if (pr === undefined) return null;
  const aiBlocking = ai?.run?.blocking ?? 0;
  const sentence = sentenceOf(bar, context);
  const indent = sheet ? "" : "ml-8";
  const several = bar.prs.length > 1;
  const comments = commentsMeter(pr.summary);
  const href = safeHref(pr.url);
  return (
    <div data-part="pr-summary">
      <div className="grid grid-cols-[22px_minmax(0,1fr)] items-start gap-x-2.5">
        <Mark mark={markOf(bar.step)} big />
        <div>
          <div className={cn("font-medium leading-[22px] text-text", sheet ? "text-[15.5px]" : "text-[15px]")} data-part="pr-summary-head">{headlineOf(pr, context, aiBlocking)}</div>
          {sentence.before === "" && sentence.mono === null ? null : (
            <div className={cn("mt-px leading-5 text-muted", sheet ? "text-[14px]" : "text-[13.5px]")} data-part="pr-summary-sentence"><SentenceText sentence={sentence} /></div>
          )}
        </div>
      </div>
      {several ? (
        <div className={cn("mt-2.5", indent)}>
          {bar.prs.map((one) => <PrRow key={`${one.repoName}#${String(one.number)}`} pr={one} context={context} aiBlocking={aiBlocking} />)}
        </div>
      ) : (
        <>
          <div className={cn("grid auto-cols-[minmax(0,1fr)] grid-flow-col overflow-hidden rounded-lg border border-line", sheet ? "mt-3.5" : "mt-3", indent)} data-part="pr-meters">
            <MeterCell name={t("task.prBar.meter.checks")} meter={checksMeter(pr.checks)} href={`/tasks/${taskId}?tab=checks`} inOstra testId="checks" />
            <MeterCell name={t("task.prBar.meter.approvals")} meter={approvalsMeter(pr.approvals)} href={href} inOstra={false} testId="approvals" />
            {comments === null ? null : <MeterCell name={t("task.prBar.meter.comments")} meter={comments} href={href} inOstra={false} testId="comments" />}
          </div>
          {pr.reviewers.length === 0 && !bar.aiRow && onAsk === null ? null : (
            <div className={cn("mt-3", indent)} data-part="pr-reviewers">
              <div className={cn("flex items-center text-xs font-medium text-faint", sheet ? "h-[30px] text-[12.5px]" : "h-6")}>
                <span>{t("task.prBar.reviewers")}</span>
                {onAsk === null ? null : (
                  <button type="button" onClick={onAsk} className={cn("ml-auto inline-flex items-center gap-[5px] text-[13px] font-normal text-teal hover:underline [&_svg]:size-[13px]", sheet && "min-h-11 text-[14px]")} data-action="ask-someone">
                    <UserPlusIcon aria-hidden />
                    {t("task.prBar.askSomeone")}
                  </button>
                )}
              </div>
              {pr.reviewers.map((reviewer) => (
                <ReviewerRow key={`${reviewer.kind}:${reviewer.memberId ?? reviewer.login ?? reviewer.teamSlug ?? ""}`} pr={pr} reviewer={reviewer} meId={meId} sheet={sheet} />
              ))}
              {bar.aiRow ? <AiRow ai={ai} agent={context.agent} aiAsk={aiAsk} sheet={sheet} /> : null}
            </div>
          )}
        </>
      )}
      <div className={cn("mt-2 border-t border-line pt-2.5 text-faint", sheet ? "text-[13.5px] leading-normal" : "text-[13px]", indent)} data-part="pr-rule">
        {t("task.prBar.rule", { agent: context.agent })}
      </div>
    </div>
  );
};

// ── Ask for a review ─────────────────────────────────────────────────────────────────────────

/** The Ask for a review menu (F-156/c1): the project's members with a verified GitHub link, the driver left out, searchable. */
export const AskMenu = ({ props, taskRepoId, onAsked, onRefused }: {
  readonly props: PrBarProps;
  readonly taskRepoId: string;
  readonly onAsked: () => void;
  readonly onRefused: (words: string) => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const choices = useQuery(trpc.tasks.reviewerChoices.queryOptions({ taskId: props.taskId, taskRepoId }));
  const lead = leadOf(props.bar);
  const ask = useMutation(
    trpc.tasks.askForReview.mutationOptions({
      onSuccess: (result, input) => {
        if (result.asked) {
          onAsked();
          return;
        }
        const name = choices.data?.find((choice) => choice.memberId === input.memberId)?.name ?? "";
        const owner = lead === undefined ? null : ownerOf(lead.url);
        onRefused(refusalWords(result, name, lead === undefined ? "" : owner === null ? lead.repoName : `${owner}/${lead.repoName}`));
      },
      onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId: props.taskId }) }),
    }),
  );
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (choices.data ?? []).filter((choice) => needle === "" || choice.name.toLowerCase().includes(needle) || choice.login.toLowerCase().includes(needle));
  }, [choices.data, query]);
  const meDrives = props.driver !== null && props.driver.memberId === props.meId;
  return (
    <div className="w-[316px] p-[5px]" data-part="ask-menu" aria-label={t("task.prBar.ask.title")} role="group">
      <div className="px-2 py-1.5 text-xs font-medium text-faint">{t("task.prBar.ask.title")}</div>
      <label className="mx-0.5 mb-1.5 flex h-8 items-center gap-2 rounded-md border border-control-line bg-surface px-[9px] text-[13.5px] text-faint focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-teal [&_svg]:size-[14px]">
        <SearchIcon aria-hidden />
        <input
          // A menu that opens to search starts in its field.
          autoFocus
          value={query}
          onChange={(event) => { setQuery(event.target.value); }}
          placeholder={t("task.prBar.ask.find")}
          aria-label={t("task.prBar.ask.find")}
          className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
        />
      </label>
      <ul role="list" className="max-h-[220px] overflow-y-auto">
        {shown.map((choice) => (
          <li key={choice.memberId}>
            <button
              type="button"
              disabled={ask.isPending || choice.asked}
              onClick={() => { ask.mutate({ taskId: props.taskId, taskRepoId, memberId: choice.memberId }); }}
              className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[14px] text-text hover:bg-sel focus-visible:bg-sel focus-visible:outline-none disabled:opacity-60"
              data-member={choice.name}
            >
              <span aria-hidden className="inline-grid size-[22px] shrink-0 place-items-center rounded-full bg-line-2 text-[9px] font-semibold text-text">{initials(choice.name)}</span>
              <span className="min-w-0 truncate">{choice.name}</span>
              <span className="ml-auto shrink-0 font-mono text-xs text-faint">{choice.asked ? t("task.prBar.ask.asked") : choice.login}</span>
            </button>
          </li>
        ))}
      </ul>
      {choices.data === undefined ? null : shown.length === 0 ? (
        <p className="px-2 py-2 text-[13px] text-faint">{choices.data.length === 0 ? t("task.prBar.ask.none") : t("task.prBar.ask.noMatch")}</p>
      ) : null}
      {ask.error === null ? null : <p role="alert" className="px-2 pt-1 text-xs text-red">{errorText(ask.error)}</p>}
      <p className="mt-1.5 border-t border-line px-2 pb-1 pt-2 text-xs leading-[1.45] text-faint">
        {meDrives || props.driver === null ? t("task.prBar.ask.noteYou") : t("task.prBar.ask.note", { name: props.driver.name })}
      </p>
    </div>
  );
};

// ── The bar ──────────────────────────────────────────────────────────────────────────────────

/** The bar's head: `Pull request #483`, shortened to `PR #483` below 620px (rule 12), or `2 pull requests`. */
const Label = ({ bar }: { readonly bar: PrBarView }) => {
  const pr = leadOf(bar);
  if (bar.prs.length > 1 || pr === undefined) return <b className="shrink-0 font-medium text-text">{t("task.prBar.many", { n: bar.prs.length })}</b>;
  return (
    <b className="shrink-0 font-medium text-text">
      <span className="@max-[620px]:hidden">{t("task.prBar.pullRequest")}</span>
      <span className="hidden @max-[620px]:inline">{t("task.prBar.pr")}</span> #{pr.number}
    </b>
  );
};

/** What a press of Review with AI starts (F-100/c7's tooltip), as the item's title; nothing without a review to name. */
const aiTipOf = (ai: AiReview | null, agent: string): { readonly title?: string } => {
  if (ai === null) return {};
  const tip = aiReviewTip(ai, agent);
  return { title: `${tip.before}${tip.profile ?? ""}${tip.after}` };
};

/** A refused Review with AI or Review again says why, in red under the bar (F-100/c7). */
const AiRefused = ({ aiAsk, className }: { readonly aiAsk: PrBarAiAsk; readonly className: string }) =>
  aiAsk?.error === null || aiAsk?.error === undefined ? null : (
    <p role="alert" className={cn("text-[12.5px] leading-[1.45] text-red", className)} data-part="ai-review-refused">{aiAsk.error}</p>
  );

const ghost = "inline-grid size-[30px] shrink-0 place-items-center rounded-md text-muted hover:bg-sel hover:text-text focus-visible:outline-2 focus-visible:outline-teal data-[state=open]:bg-sel data-[state=open]:text-text [&_svg]:size-[15px] [&_svg]:stroke-[1.75]";

/** The ⋮ menu (choice 8): Read the changes, Review with AI or again, Open on GitHub, Copy link. */
const MoreMenu = ({ props, primaryOpens, sheet = false }: { readonly props: PrBarProps; readonly primaryOpens: boolean; readonly sheet?: boolean }) => {
  const { bar, ai, aiAsk, taskId } = props;
  const pr = leadOf(bar);
  const [copied, setCopied] = useState(false);
  const href = pr === undefined ? null : safeHref(pr.url);
  const tip = aiTipOf(ai, props.context.agent);
  const items = moreItemsOf(bar, ai, { canAskAi: aiAsk !== null, primaryOpens, hasLink: href !== null });
  const item = (kind: MoreItem): ReactNode => {
    switch (kind) {
      case "review-with-ai":
      case "review-again-with-ai":
        return aiAsk === null ? null : (
          <DropdownMenuItem key={kind} onSelect={aiAsk.run} disabled={aiAsk.pending} data-action={kind} {...tip}>
            <ScanSearchIcon aria-hidden />
            {kind === "review-with-ai" ? t("task.prBar.menu.reviewWithAi") : t("task.prBar.menu.reviewAgainWithAi")}
          </DropdownMenuItem>
        );
      case "read-changes":
        return (
          <DropdownMenuItem key={kind} asChild>
            <Link href={`/tasks/${taskId}?tab=review`} data-action="read-changes"><FileDiffIcon aria-hidden /><span>{t("task.prBar.menu.readChanges")}</span><span className="ml-auto text-xs text-faint">{t("task.prBar.menu.inOstra")}</span></Link>
          </DropdownMenuItem>
        );
      case "open":
        return href === null ? null : (
          <DropdownMenuItem key={kind} asChild>
            <a href={href} target="_blank" rel="noopener noreferrer"><ArrowUpRightIcon aria-hidden />{t("task.prBar.menu.open")}</a>
          </DropdownMenuItem>
        );
      case "copy-link":
        return href === null ? null : (
          <DropdownMenuItem
            key={kind}
            onSelect={(event) => {
              event.preventDefault();
              void navigator.clipboard.writeText(href).then(() => { setCopied(true); });
            }}
            data-action="copy-pr-link"
          >
            <LinkIcon aria-hidden />
            {copied ? t("task.prBar.menu.copied") : t("task.prBar.menu.copyLink")}
          </DropdownMenuItem>
        );
      default:
        return kind satisfies never;
    }
  };
  return (
    <DropdownMenu onOpenChange={(open) => { if (!open) setCopied(false); }}>
      {/* In the bar, outlined beside its one button as the targets draw it; plain in the phone's sheet. */}
      <DropdownMenuTrigger className={cn(ghost, sheet ? "size-11 [&_svg]:size-5" : "border border-control-line bg-surface")} aria-label={t("task.prBar.more")} data-action="pr-more">
        <EllipsisVerticalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side={sheet ? "bottom" : "top"} className="w-[260px] p-1.5 [&_[role=menuitem]]:h-9 [&_[role=menuitem]]:gap-2.5 [&_[role=menuitem]]:text-[14px] [&_[role=menuitem]_svg]:size-[15px]">
        {items.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The one button (rule 4): Ask for a review, or the one that goes to GitHub; `Open on GitHub ▾` with several PRs. */
const PrimaryButton = ({ props, onAsk, className, plain = false }: { readonly props: PrBarProps; readonly onAsk: () => void; readonly className?: string; readonly plain?: boolean }) => {
  const { bar } = props;
  const pr = leadOf(bar);
  const variant = plain ? "outline" : "primary";
  if (bar.action === "ask") {
    return (
      <Button variant={variant} className={cn("[&_svg]:size-[14px]", className)} onClick={onAsk} aria-haspopup="dialog" data-action="ask-for-review">
        <UserPlusIcon aria-hidden />
        {actionWords("ask")}
      </Button>
    );
  }
  if (bar.prs.length > 1 && bar.action === "open") {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={variant} className={cn("[&_svg]:size-[14px]", className)} data-action="pr-open">{actionWords("open")}<ChevronDownIcon aria-hidden /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-[260px]">
          {bar.prs.map((one) => (
            <DropdownMenuItem key={one.url} asChild>
              <a href={safeHref(one.url) ?? "#"} target="_blank" rel="noopener noreferrer">
                <span className="truncate font-mono text-[13px]">{one.repoName}</span>
                <span className="ml-auto text-teal">#{one.number}</span>
                <ArrowUpRightIcon aria-hidden />
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  const href = pr === undefined ? null : safeHref(pr.url);
  return (
    <Button asChild variant={variant} className={cn("[&_svg]:size-[14px]", className)}>
      <a href={href ?? "#"} target="_blank" rel="noopener noreferrer" data-action={`pr-${bar.action}`}>
        {actionWords(bar.action)}
        <External />
      </a>
    </Button>
  );
};

/** Merged or closed (rule 11): one line, with no chevron and no summary, and it stays. */
const DoneLine = ({ props }: { readonly props: PrBarProps }) => {
  const pr = leadOf(props.bar);
  if (pr === undefined) return null;
  const at = closedAtWords(pr.closedAt, props.now);
  return (
    <section role="region" aria-label={t("task.prBar.region", { n: pr.number })} data-part="pr-bar" data-step={props.bar.step} className="@container relative mb-2 rounded-xl border border-line-2 bg-bg">
      <div className="flex h-[46px] items-center gap-1.5 whitespace-nowrap pl-1 pr-2">
        <span className="flex h-[38px] min-w-0 flex-1 items-center gap-2 pl-2.5 pr-1.5 text-[13.5px] text-text-2">
          <GitHubMark className="size-4 text-text" />
          <Label bar={props.bar} />
          <span aria-hidden className="shrink-0 text-faint">·</span>
          <span className="inline-flex min-w-0 items-center gap-[7px]" title={headlineOf(pr, props.context, 0)}>
            <Mark mark={markOf(props.bar.step)} />
            <span className="min-w-0 truncate text-text-2" data-part="pr-headline">
              {headlineOf(pr, props.context, 0)}
              {at === null ? null : <span className="font-mono text-[12.5px] text-faint"> · {at}</span>}
            </span>
          </span>
        </span>
        <PrimaryButton props={props} onAsk={() => undefined} plain />
      </div>
    </section>
  );
};

/** The phone's row and its sheet (rule 14): a 48px row; the sheet holds the summary and a full-width button. */
const PhoneBar = ({ props, ask }: { readonly props: PrBarProps; readonly ask: { readonly open: () => void; readonly node: ReactNode; readonly refusal: string | null } }) => {
  const { bar, context, ai } = props;
  const pr = leadOf(bar);
  const [open, setOpen] = useState(false);
  if (pr === undefined) return null;
  const aiBlocking = ai?.run?.blocking ?? 0;
  const headline = headlineOf(pr, context, aiBlocking);
  const done = bar.step === "merged" || bar.step === "closed";
  const label = bar.prs.length > 1 ? t("task.prBar.many", { n: bar.prs.length }) : `${t("task.prBar.pr")} #${String(pr.number)}`;
  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); }}
        aria-haspopup="dialog"
        aria-label={bar.prs.length > 1 ? t("task.prBar.phoneRowMany", { n: bar.prs.length, headline }) : t("task.prBar.phoneRow", { n: pr.number, headline })}
        // 48px tall: a set height, as the touch screen's 44px floor (globals.css) overrides a min-height.
        data-part="pr-bar-row"
        data-step={bar.step}
        className="mb-2 flex h-12 w-full items-center gap-[9px] whitespace-nowrap rounded-xl border border-line-2 bg-bg pl-[13px] pr-2.5 text-left text-[14.5px] focus-visible:outline-2 focus-visible:outline-teal"
      >
        <GitHubMark className="size-4 text-text" />
        <b className="shrink-0 font-medium text-text">{label}</b>
        <Mark mark={markOf(bar.step)} />
        <span className="min-w-0 truncate text-text">{shortHeadlineOf(pr, context, aiBlocking)}</span>
        <ChevronUpIcon aria-hidden className="ml-auto size-[18px] shrink-0 text-faint" />
      </button>
      {ask.refusal === null ? null : <p role="alert" className="-mt-1 mb-2 px-1 text-[12.5px] leading-[1.45] text-red" data-part="pr-ask-refused">{ask.refusal}</p>}
      <AiRefused aiAsk={props.aiAsk} className="-mt-1 mb-2 px-1" />
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" title={bar.prs.length > 1 ? t("task.prBar.many", { n: bar.prs.length }) : t("task.prBar.region", { n: pr.number })} closeButton={false} className="rounded-t-2xl border-line-2 bg-raise px-4 pb-[18px] pt-2" data-part="pr-sheet">
          <div aria-hidden className="mx-auto mb-2.5 h-1 w-9 rounded-[2px] bg-line-3" />
          <div className="grid grid-cols-[20px_minmax(0,1fr)_44px_44px] items-start gap-x-2">
            <GitHubMark className="mt-[3px] size-[18px] text-text" />
            <span className="min-w-0">
              <span className="block text-[16px] font-semibold leading-6 text-text">{bar.prs.length > 1 ? t("task.prBar.many", { n: bar.prs.length }) : t("task.prBar.region", { n: pr.number })}</span>
              <span className="flex gap-2 text-[14px] leading-5 text-muted">
                <span className="min-w-0 truncate">{props.title}</span>
                <Size size={props.size} className="text-[12.5px] leading-5" />
              </span>
            </span>
            {done ? <span /> : <span className="-mt-2.5 justify-self-end"><MoreMenu props={props} primaryOpens={bar.action === "open"} sheet /></span>}
            <SheetClose className="-mt-2.5 inline-grid size-11 place-items-center justify-self-end rounded-md text-muted hover:text-text [&_svg]:size-5" aria-label={t("task.prBar.close")}>
              <XIcon aria-hidden />
            </SheetClose>
          </div>
          {done ? (
            <p className="pb-1.5 pt-4 text-[15px] text-text-2">{headline}</p>
          ) : (
            <div className="pb-1.5 pt-4">
              <Summary props={props} onAsk={props.bar.canAsk && pr.state === "open" ? () => { setOpen(false); ask.open(); } : null} sheet />
            </div>
          )}
          <PrimaryButton props={props} onAsk={() => { setOpen(false); ask.open(); }} className="mt-3 h-11 w-full rounded-lg text-[15px]" plain={done} />
        </SheetContent>
      </Sheet>
      {ask.node}
    </>
  );
};

/**
 * The pull request bar (F-155): one line above the message box, its summary under the chevron,
 * remembered per member; merged or closed, one line; on a phone, a row and a sheet.
 */
export const PrBar = (props: PrBarProps) => {
  const { bar, context, ai, summaryOpen, onSummaryOpen } = props;
  const phone = usePhone();
  const [open, setOpen] = useState(summaryOpen);
  const [askOpen, setAskOpen] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const bodyId = useId();
  const pr = leadOf(bar);
  const taskRepoId = bar.taskRepoIds[bar.lead] ?? bar.taskRepoIds[0] ?? null;
  if (pr === undefined) return null;
  const canAsk = bar.canAsk && pr.state === "open" && taskRepoId !== null;
  const openAsk = () => { setRefusal(null); setAskOpen(true); };
  const askMenu =
    !canAsk ? null : (
      <AskMenu
        props={props}
        taskRepoId={taskRepoId}
        onAsked={() => { setAskOpen(false); }}
        onRefused={(words) => { setAskOpen(false); setRefusal(words); }}
      />
    );
  if (bar.step === "merged" || bar.step === "closed") {
    return phone ? <PhoneBar props={props} ask={{ open: () => undefined, node: null, refusal: null }} /> : <DoneLine props={props} />;
  }
  if (phone) {
    return (
      <PhoneBar
        props={props}
        ask={{
          open: openAsk,
          refusal,
          node: askMenu === null ? null : (
            <Sheet open={askOpen} onOpenChange={setAskOpen}>
              <SheetContent side="bottom" title={t("task.prBar.ask.title")} className="rounded-t-2xl border-line-2 bg-raise px-3 pb-4 pt-3 [&_button]:min-h-11">
                {askMenu}
              </SheetContent>
            </Sheet>
          ),
        }}
      />
    );
  }
  const aiBlocking = ai?.run?.blocking ?? 0;
  const headline = headlineOf(pr, context, aiBlocking);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    onSummaryOpen(next);
  };
  return (
    <section
      role="region"
      aria-label={bar.prs.length > 1 ? t("task.prBar.many", { n: bar.prs.length }) : t("task.prBar.region", { n: pr.number })}
      data-part="pr-bar"
      data-step={bar.step}
      data-open={open ? "true" : "false"}
      className="@container relative mb-2 rounded-xl border border-line-2 bg-bg"
    >
      <Popover open={askOpen} onOpenChange={setAskOpen}>
        <div className={cn("flex h-[46px] items-center gap-1.5 whitespace-nowrap pl-1 pr-2", open && "border-b border-line")}>
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            aria-label={open ? t("task.prBar.hide") : t("task.prBar.show")}
            data-action="pr-summary"
            className="flex h-[38px] min-w-0 flex-1 items-center gap-2 rounded-lg pl-2 pr-1.5 text-left text-[13.5px] text-text-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
          >
            <ChevronRightIcon aria-hidden className={cn("size-[15px] shrink-0 text-faint transition-transform duration-150 ease-out motion-reduce:transition-none", open && "rotate-90 text-muted")} />
            <GitHubMark className="size-4 text-text" />
            <Label bar={bar} />
            <Size size={props.size} className="mr-1 @max-[700px]:hidden" />
            {open ? (
              <>
                <span aria-hidden className="shrink-0 text-faint">·</span>
                <span className="min-w-0 truncate text-muted">{props.title}</span>
              </>
            ) : (
              <span className="inline-flex min-w-0 items-center gap-[7px] text-text" title={headline}>
                <Mark mark={markOf(bar.step)} />
                <span className="min-w-0 truncate" data-part="pr-headline">{headline}</span>
              </span>
            )}
          </button>
          <PopoverPrimitive.Anchor asChild>
            <span className="relative inline-flex shrink-0">
              <PrimaryButton props={props} onAsk={openAsk} />
            </span>
          </PopoverPrimitive.Anchor>
          <MoreMenu props={props} primaryOpens={bar.action === "open"} />
        </div>
        {askMenu === null ? null : (
          <PopoverContent side="top" align="end" sideOffset={6} className="max-h-none overflow-visible rounded-[10px] p-0" onOpenAutoFocus={(event) => { event.preventDefault(); }}>
            {askMenu}
          </PopoverContent>
        )}
      </Popover>
      {refusal === null ? null : <p role="alert" className="pb-[11px] pl-[46px] pr-3.5 text-[12.5px] leading-[1.45] text-red" data-part="pr-ask-refused">{refusal}</p>}
      <AiRefused aiAsk={props.aiAsk} className="pb-[11px] pl-[46px] pr-3.5" />
      {open ? (
        <div id={bodyId} className="ostra-expand pb-3 pl-4 pr-4 pt-3.5">
          <Summary props={props} onAsk={canAsk ? openAsk : null} />
        </div>
      ) : null}
    </section>
  );
};
