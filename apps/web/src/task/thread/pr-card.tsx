"use client";

import { CircleCheckIcon, GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, ScanSearchIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import type { PullRequestData } from "@ostra/task-view";

import { aiReviewHistoryText } from "./history-words";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { safeHref } from "../renderers";
import { useThreadParts } from "./thread-context";
import type { ThreadPr } from "./thread-context";

// Owner: F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`, "The thread's history
// lines"): the pull request's history in the thread. Milestone 10's PR card and its CI line become
// one line, `Opened pull request #483`; the PR's state lives in the bar above the message box, which
// updates in place. An approval on GitHub is `Priya Shah approved on GitHub`, and a code task's AI
// review is `AI review: nothing to fix, 1 suggestion · Open the review` (F-100/c6's line replaced).

/** How the line's icon reads: open, a draft (ostra's, for a failed check, or a person's), merged, closed. */
export type PrLook = "open" | "draft" | "merged" | "closed";

export const prLookOf = (pr: ThreadPr | undefined): PrLook => {
  if (pr === undefined) return "open";
  switch (pr.state) {
    case "open":
      return pr.draft ? "draft" : "open";
    case "merged":
      return "merged";
    case "closed_unmerged":
      return "closed";
    default:
      return pr.state satisfies never;
  }
};

const iconOf = (look: PrLook): ReactNode => {
  switch (look) {
    case "open":
      return <GitPullRequestIcon aria-hidden />;
    case "draft":
      return <GitPullRequestDraftIcon aria-hidden />;
    case "merged":
      return <GitMergeIcon aria-hidden />;
    case "closed":
      return <GitPullRequestClosedIcon aria-hidden />;
    default:
      return look satisfies never;
  }
};

type Diff = RouterOutputs["diff"]["get"];

/** The PR's size: its repo's files in the Changes tab's compare, added up; `null` before it's in, or when the host cut the list. */
export const prSizeOf = (diff: Diff | undefined, repoId: string): { readonly added: number; readonly removed: number } | null => {
  const repo = diff?.repos.find((one) => one.repoId === repoId);
  if (repo?.state !== "ready" || repo.filesTruncated) return null;
  return repo.files.reduce((sum, file) => ({ added: sum.added + file.additions, removed: sum.removed + file.deletions }), { added: 0, removed: 0 });
};

/** A history line: milestone 10's result line (a 14px `--faint` icon, a 14px `--faint` line). */
const HistoryLine = ({ icon, children, part }: { readonly icon: ReactNode; readonly children: ReactNode; readonly part: string }) => (
  <div data-part={part} className="ostra-chat-enter my-1.5 flex min-h-7 items-center gap-2 whitespace-nowrap text-ui text-faint max-sm:flex-wrap max-sm:whitespace-normal [&>svg]:size-[14px] [&>svg]:shrink-0 [&>svg]:stroke-[1.75]">
    {icon}
    <span className="min-w-0 truncate max-sm:whitespace-normal">{children}</span>
  </div>
);

/** `Opened pull request #483`, its `pull request #483` the PR's link on the code host. */
export const PrOpenedLine = ({ pr }: { readonly pr: PullRequestData }) => {
  const { results } = useThreadParts();
  const look = prLookOf(results?.prsOf(pr.repoId).find((one) => one.number === pr.number));
  const href = safeHref(pr.url);
  const link = t("task.result.prOpenedLink", { n: pr.number });
  return (
    <HistoryLine icon={iconOf(look)} part="pr-opened">
      {t("task.result.prOpened")}{" "}
      {href === null ? <span className="text-teal">{link}</span> : (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" aria-label={t("task.result.prLink", { n: pr.number })} className="text-teal hover:underline">{link}</a>
      )}
      {/* The icon's state, said: colour and shape are never alone. */}
      <span className="sr-only" data-pr-look={look}> ({t(`task.result.prState.${look}`)})</span>
    </HistoryLine>
  );
};

/** `Priya Shah approved on GitHub` (F-155/c8): a person's approval of one of the task's PRs. */
export const PrApprovedLine = ({ name }: { readonly name: string }) => (
  <HistoryLine icon={<CircleCheckIcon aria-hidden />} part="pr-approved">{t("task.system.prApproved", { name })}</HistoryLine>
);

/** `AI review: nothing to fix, 1 suggestion · Open the review` (F-100/c6, 2026-12-10). */
export const AiReviewHistoryLine = ({ blocking, nits, agent, reviewHref }: { readonly blocking: number; readonly nits: number; readonly agent: string; readonly reviewHref: string | null }) => (
  <HistoryLine icon={<ScanSearchIcon aria-hidden />} part="ai-review-history">
    {aiReviewHistoryText(blocking, nits)}
    {blocking === 0 ? null : <> · {t("task.system.aiReview.sentTo", { agent })}</>}
    {reviewHref === null ? null : (
      <>
        {" · "}
        <Link href={reviewHref} className="text-teal hover:underline" data-action="open-review">{t("task.system.aiReview.open")}</Link>
      </>
    )}
  </HistoryLine>
);
