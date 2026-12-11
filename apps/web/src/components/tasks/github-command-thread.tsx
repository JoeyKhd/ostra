"use client";

import { ExternalLinkIcon, InfoIcon, UserCheckIcon, UserXIcon } from "lucide-react";

import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { cn } from "@/lib/cn";
import { formatClock } from "@/lib/format";
import { t } from "@/lib/messages";

// Milestone 14 (F-162/c5, F-163/c2, F-164/c2; task-from-issue-command.md, task-github-states.md):
// thread pieces for tasks started or reopened from `/ostra` on a GitHub issue, driver assignment
// inline rows, and quiet unlinked-mention notices. All non-Needs-You states stay neutral grey
// (never amber or red).

export type IssueCommandOpenerProps = {
  readonly kind: "started" | "reopened";
  readonly author: string;
  readonly ticketKey: string;
  readonly commentUrl?: string | null;
  /** The leading slash command token, e.g. `"/ostra"` or `"/ostra refine"`. */
  readonly command: string;
  /** The rest of the comment text after the command (drawn as text, never HTML). */
  readonly body: string;
  readonly at?: number | null;
};

/**
 * Centered quiet divider (`Maya Patel asked on acme/app#142 ↗`) followed by the GitHub comment
 * bubble tagged `comment on GitHub` with `/ostra` highlighted in mono teal (F-162/c5).
 */
export const IssueCommandOpener = ({
  kind,
  author,
  ticketKey,
  commentUrl = null,
  command,
  body,
  at = null,
}: IssueCommandOpenerProps) => {
  const dividerText =
    kind === "reopened"
      ? t("taskPage.github.reopenedFrom", { author, key: ticketKey })
      : t("taskPage.github.askedOn", { author, key: ticketKey });

  return (
    <div className="my-5" data-testid="issue-command-opener" data-kind={kind}>
      <div className="mb-3 flex items-center gap-3 text-xs text-faint" data-part="issue-command-divider">
        <span aria-hidden className="h-px flex-1 bg-line" />
        {commentUrl !== null ? (
          <a
            href={commentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-text hover:underline"
          >
            <span>{dividerText}</span>
            <ExternalLinkIcon aria-hidden className="size-3 stroke-[1.75]" />
          </a>
        ) : (
          <span>{dividerText}</span>
        )}
        <span aria-hidden className="h-px flex-1 bg-line" />
      </div>
      <div className="flex flex-col items-end">
        <div className="mx-1 mb-[5px] flex items-baseline justify-end gap-x-1.5 text-[12.5px] text-faint" data-part="bubble-by">
          <span className="font-medium text-muted">{author}</span>
          {at === null ? null : <span className="font-mono text-xs">{formatClock(at)}</span>}
        </div>
        <div className="w-[82%] min-w-0 rounded-2xl bg-sel px-3.5 py-[11px] text-body leading-[1.55] text-text" data-part="issue-command-bubble">
          <p className="mb-1 flex items-center gap-1.5 text-xs text-faint" data-part="comment-on-github">
            <TrackerMark kind="github_issues" size={trackerMarkAt.threadMeta.size} mono label={false} className="text-faint" />
            <span>{t("taskPage.github.commentOnGitHub")}</span>
          </p>
          <p className="whitespace-pre-wrap break-words text-body text-text">
            <span className="font-mono text-teal" data-part="slash-command">{command}</span>
            {body.trim() === "" ? null : ` ${body.trim()}`}
          </p>
        </div>
      </div>
    </div>
  );
};

export type DriverAssignmentOutcome =
  | {
      readonly kind: "assigned";
      readonly ticketKey: string;
      readonly memberName: string;
      readonly login: string;
      readonly existingAssignees?: readonly string[];
    }
  | {
      readonly kind: "unlinked";
      readonly tracker: string;
      readonly memberName: string;
      readonly accountHref?: string;
    }
  | {
      readonly kind: "other";
      readonly reason: string;
    };

/**
 * Quiet inline row in the task thread showing whether ostra assigned the driver on the tracker
 * (`Assigned acme/app#142 to Maya Patel (@mpatel) on GitHub`, or neutral miss with `Link GitHub`; F-164/c2).
 */
export const DriverAssignmentLine = ({
  outcome,
  className,
}: {
  readonly outcome: DriverAssignmentOutcome;
  readonly className?: string;
}) => {
  switch (outcome.kind) {
    case "assigned": {
      const loginText = outcome.login.startsWith("@") ? outcome.login : `@${outcome.login}`;
      const existing = (outcome.existingAssignees ?? []).join(", ");
      return (
        <p className={cn("my-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted", className)} data-testid="driver-assignment-line" data-outcome="assigned">
          <UserCheckIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-green" />
          <span>
            {t("taskPage.github.assigned", { key: outcome.ticketKey, name: outcome.memberName, login: loginText })}
            {existing === "" ? null : <span className="text-faint">{t("taskPage.github.assignedStays", { existing })}</span>}
          </span>
        </p>
      );
    }
    case "unlinked": {
      const href = outcome.accountHref ?? "/account";
      return (
        <p className={cn("my-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted", className)} data-testid="driver-assignment-line" data-outcome="unlinked">
          <UserXIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{t("taskPage.github.notAssignedUnlinked", { tracker: outcome.tracker, name: outcome.memberName })}</span>
          <a href={href} className="text-teal hover:underline" data-testid="driver-assignment-link-account">
            {t("taskPage.github.linkGitHub")}
          </a>
        </p>
      );
    }
    case "other":
      return (
        <p className={cn("my-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-muted", className)} data-testid="driver-assignment-line" data-outcome="other">
          <UserXIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{outcome.reason}</span>
        </p>
      );
    default:
      return outcome satisfies never;
  }
};

/**
 * Quiet info notice when ostra named a member without an `@` on GitHub because their GitHub
 * account isn't linked (`F-163/c2`; never amber or red).
 */
export const UnlinkedMentionNote = ({
  names,
  className,
}: {
  readonly names: readonly string[];
  readonly className?: string;
}) => {
  if (names.length === 0) return null;
  return (
    <div className={cn("mt-2 space-y-1", className)} data-testid="unlinked-mention-notes">
      {names.map((name) => (
        <p key={name} className="flex items-start gap-1.5 text-xs leading-relaxed text-muted" data-testid="unlinked-mention-note">
          <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 stroke-[1.75] text-faint" />
          <span>{t("taskPage.github.notMentioned", { name })}</span>
        </p>
      ))}
    </div>
  );
};
