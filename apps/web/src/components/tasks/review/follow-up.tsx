"use client";

import { HourglassIcon, LoaderCircleIcon, ScanSearchIcon } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { t } from "@/lib/messages";

import { aiReviewLine, aiReviewLineShown, aiReviewLineTail, aiReviewTip } from "./follow-up-words";
import type { AiReview } from "./follow-up-words";

// A follow-up and its code task on the task page (2026-11-21; F-100/c6, ADR 0059 amended;
// app-targets/m6/task-rounds.md's "AI review" state): a waiting review says why and where it may
// run, and the code task's thread ends with its AI review. Milestone 10 (ticket 15): what a review
// task reviews is its key line, its title and its top bar's `Open the code task` and `PR #n`.

/** The ` · ` between facts on a line, in `--faint`. */
const Sep = () => <span aria-hidden className="text-faint">·</span>;

/** A review waiting for a runner: why, where it may run, and the way out (Runners, for an admin). */
export const FollowUpWaiting = ({ words, codeTaskId, admin }: { readonly words: string; readonly codeTaskId: string; readonly admin: boolean }) => (
  <div className="mt-2.5 border-l-2 border-line-2 pl-3" data-testid="follow-up-waiting">
    <p className="text-body text-text">{t("review.followUp.waiting")}</p>
    <p className="text-ui text-muted">{words}</p>
    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-ui">
      <Link href={`/tasks/${codeTaskId}`} className="text-teal hover:underline">
        {t("review.followUp.openCodeTask")}
      </Link>
      {admin ? (
        <>
          <Sep />
          <Link href="/organization/runners" className="text-teal hover:underline" data-action="connect-runner">
            {t("review.followUp.connectRunner")}
          </Link>
        </>
      ) : null}
    </p>
  </div>
);

/** A press of Review with AI or Review again: whether the button shows, its call, and a refusal's words. */
export type AiReviewAsk = {
  /** `capabilities.requestReview`: the member can drive the task, and nothing holds a review back. */
  readonly can: boolean;
  readonly run: () => void;
  readonly pending: boolean;
  readonly error: string | null;
};

/**
 * The code task's thread ends with its AI review (F-100/c6, c7; app-targets/ai-review-optional):
 * the offer before any review (`No AI review of PR #483 yet.` and Review with AI), waiting for a
 * runner or running (`, asked by Sam Rivera` when a member asked), or its round's result with the
 * pushes since and Review again. Flush with the thread, as milestone 10's result lines are; on a
 * phone the button goes under the words, at their x, 44px tall. A refused press says why under it.
 */
export const AiReviewLine = ({ review, task, agent, ask }: {
  readonly review: AiReview;
  readonly task: { readonly state: string; readonly subState: string | null };
  /** The coding agent the blocking findings go to, by name. */
  readonly agent: string;
  readonly ask: AiReviewAsk;
}) => {
  const line = aiReviewLine(review);
  if (line === null || !aiReviewLineShown(line.state, task)) return null;
  const tail = aiReviewLineTail(review, line.state);
  const tip = aiReviewTip(review, agent);
  const button =
    tail.action === null || !ask.can ? null : (
      <Tooltip
        side="bottom"
        className="max-w-[340px] text-[13px]"
        content={
          <span className="leading-normal text-text-2">
            {tip.before}
            {tip.profile === null ? null : <span className="font-medium text-text">{tip.profile}</span>}
            {tip.after}
          </span>
        }
      >
        <Button
          size="sm"
          className="ml-1 rounded-[5px] px-[9px] max-sm:ml-[22px] max-sm:h-11 max-sm:rounded-lg max-sm:px-4 max-sm:text-[15px]"
          disabled={ask.pending}
          onClick={ask.run}
          data-action={tail.action === "review" ? "review-with-ai" : "review-again"}
        >
          {tail.action === "review" ? t("review.followUp.reviewWithAi") : t("review.followUp.reviewAgain")}
        </Button>
      </Tooltip>
    );
  return (
    <div className="mb-2.5 mt-1.5" data-testid="ai-review-line" data-state={line.state}>
      <p className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1.5 text-[14px] text-muted max-sm:items-start max-sm:gap-y-2 max-sm:text-[14.5px] max-sm:leading-normal">
        {line.state === "waiting" ? (
          <HourglassIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-faint max-sm:mt-1" />
        ) : line.state === "running" ? (
          <LoaderCircleIcon aria-hidden className="size-3 shrink-0 animate-spin stroke-[1.75] text-muted max-sm:mt-1" />
        ) : (
          <ScanSearchIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-faint max-sm:mt-1" />
        )}
        <span className="max-sm:min-w-0 max-sm:flex-[1_1_calc(100%-30px)]">
          {line.text}
          {tail.asker === null ? null : <span className="text-faint">{tail.asker}</span>}
        </span>
        {tail.since === null ? null : (
          <>
            <Sep />
            <span className="text-faint" data-testid="ai-review-since">{tail.since}</span>
          </>
        )}
        {review.taskId === null || line.state === "offer" ? null : (
          <>
            <Sep />
            <Link href={`/tasks/${review.taskId}`} className="whitespace-nowrap text-teal hover:underline">
              {t("review.followUp.openReviewTask")}
            </Link>
          </>
        )}
        {button}
      </p>
      {ask.error === null ? null : (
        <p role="alert" className="mt-1 text-xs text-red" data-testid="ai-review-refused">{ask.error}</p>
      )}
    </div>
  );
};
