"use client";

import { BookMarkedIcon, CheckIcon, MessageSquareIcon, OctagonAlertIcon, RotateCcwIcon, ScanSearchIcon, WrenchIcon, XIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

import { FindingAttachments } from "../attachments/finding-attachments";
import { findingStateWords } from "./review-words";
import type { ReviewFinding } from "./review-words";

// An AI review's finding on its line (app-design.md, F-184): no box, a 2px `--line-2`
// rule, the header (round, severity, state, optional disposition/addressed round), the title, the
// body as plain text with backtick spans in mono, the suggestion as a code block, and disposition /
// Discuss / Remember actions on an open one. The finding's text is untrusted: plain text only.

/** Plain text with `code` spans in mono: nothing else of markdown, and no HTML. */
const withCode = (text: string): ReactNode[] =>
  text.split(/(`[^`\n]+`)/g).map((part, index) =>
    part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
      <code key={index} className="font-mono text-[12px] text-text">{part.slice(1, -1)}</code>
    ) : (
      <span key={index}>{part}</span>
    ),
  );

export type FindingActions = {
  readonly fixed: boolean;
  readonly proposalHref: string | null;
  readonly projectName: string;
  readonly canAct: boolean;
  /** True when the repo is still active (open PR or pushed branch); hidden once merged or closed. */
  readonly prOpen: boolean;
  readonly fixing: boolean;
  readonly remembering: boolean;
  readonly error: string | null;
  readonly onFix: () => void;
  readonly onSetDisposition?: (disposition: "open" | "fix" | "dismissed") => void;
  readonly onDiscuss?: () => void;
  readonly onRemember: () => void;
};

/** Milestone 8 (F-121): the task's key and its agent's name, for the viewer of the finding's pictures. */
export type FindingPictures = { readonly taskKey: string; readonly agentName: string };

export const FindingBlock = ({ finding, actions, pictures }: { readonly finding: ReviewFinding; readonly actions: FindingActions; readonly pictures?: FindingPictures }) => {
  const open = finding.state === "open";
  const disposition = finding.disposition ?? (actions.fixed ? "fix" : "open");
  const dismissed = open && disposition === "dismissed";
  const queuedToFix = open && (disposition === "fix" || actions.fixed);
  const quiet = finding.state !== "open" || dismissed;
  const setDisposition = actions.onSetDisposition;

  return (
    <div
      className="my-2 ml-3 mr-3 min-w-0 border-l-2 border-line-2 pl-3 sm:ml-6"
      data-finding={finding.findingId}
      data-state={finding.state}
      data-severity={finding.severity}
      data-disposition={disposition}
    >
      <div className="flex min-h-[22px] flex-wrap items-center gap-2 text-sm">
        <ScanSearchIcon aria-hidden className="size-[14px] stroke-[1.75] text-muted" />
        <span className={cn("font-semibold", quiet ? "text-muted" : "text-text")}>{t("review.finding.ai")}</span>
        <span className="font-mono text-xs text-faint">{t("review.finding.round", { n: finding.round })}</span>
        <span className={cn("inline-flex h-[22px] items-center gap-1 rounded-sm border border-line-2 px-2 text-xs", finding.severity === "blocking" && !dismissed ? "text-red" : "text-muted")}>
          {finding.severity === "blocking" ? <OctagonAlertIcon aria-hidden className="size-3" /> : null}
          {finding.severity === "blocking" ? t("review.finding.blocking") : t("review.finding.nit")}
        </span>
        <span className={cn("inline-flex h-[22px] items-center gap-1 rounded-sm border border-line-2 px-2 text-xs", finding.state === "outdated" || finding.state === "superseded" || dismissed ? "text-faint" : "text-muted")}>
          {finding.state === "resolved" ? <CheckIcon aria-hidden className="size-3 text-green" /> : null}
          {dismissed ? t("review.finding.dismissed") : findingStateWords(finding)}
        </span>
        {queuedToFix ? (
          <span className="inline-flex h-[22px] items-center gap-1 rounded-sm border border-line-2 bg-sel px-2 text-xs text-text" data-testid="finding-queued">
            <CheckIcon aria-hidden className="size-3 text-teal" />
            {t("review.finding.queuedForFix")}
          </span>
        ) : null}
        {finding.addressedInRound !== undefined && finding.addressedInRound !== null ? (
          <span className="font-mono text-xs text-faint" data-testid="finding-addressed-round">
            {t("review.finding.sentInRound", { n: finding.addressedInRound })}
          </span>
        ) : null}
        {finding.postedAs === "review_body" ? <span className="font-mono text-xs text-faint">{t("review.finding.line", { n: finding.line })}</span> : null}
      </div>
      <p className={cn("mt-1 text-ui font-medium", quiet ? "text-muted" : "text-text", dismissed && "line-through")}>{finding.title}</p>
      <p className={cn("mt-0.5 whitespace-pre-wrap text-sm leading-normal", quiet ? "text-faint" : "text-muted")}>{withCode(finding.body)}</p>
      {finding.suggestion === null ? null : (
        <div className="mt-2">
          <p className="text-xs text-faint">{t("review.finding.suggested")}</p>
          <pre className="mt-1 overflow-x-auto rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs text-text">{finding.suggestion}</pre>
        </div>
      )}
      <FindingAttachments views={finding.attachments} taskKey={pictures?.taskKey ?? ""} agentName={pictures?.agentName ?? t("review.finding.ai")} projectName={actions.projectName} />
      <div className="mt-2 flex flex-wrap items-center gap-2 pb-1">
        {open && actions.prOpen ? (
          setDisposition !== undefined ? (
            <>
              <Button
                size="sm"
                variant={queuedToFix ? "outline" : "outline"}
                className={cn(queuedToFix && "border-teal/50 bg-sel text-text")}
                disabled={!actions.canAct || actions.fixing}
                onClick={() => { setDisposition(queuedToFix ? "open" : "fix"); }}
                data-action="fix-this"
                aria-pressed={queuedToFix}
                {...(actions.canAct ? {} : { title: t("review.finding.membersOnly", { project: actions.projectName }) })}
              >
                {queuedToFix ? <CheckIcon aria-hidden className="text-teal" /> : <WrenchIcon aria-hidden />}
                {queuedToFix ? t("review.finding.queuedForFix") : t("review.finding.includeInFix")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!actions.canAct || actions.fixing}
                onClick={() => { setDisposition(dismissed ? "open" : "dismissed"); }}
                data-action="dismiss-finding"
                aria-pressed={dismissed}
                {...(actions.canAct ? {} : { title: t("review.finding.membersOnly", { project: actions.projectName }) })}
              >
                {dismissed ? <RotateCcwIcon aria-hidden /> : <XIcon aria-hidden />}
                {dismissed ? t("review.finding.restore") : t("review.finding.dismiss")}
              </Button>
            </>
          ) : actions.fixed ? (
            <span className="flex items-center gap-1 text-xs text-faint" data-testid="finding-fixed"><CheckIcon aria-hidden className="size-3" /> {t("review.finding.queuedForFix")}</span>
          ) : (
            <Button size="sm" disabled={!actions.canAct || actions.fixing} onClick={actions.onFix} data-action="fix-this" {...(actions.canAct ? {} : { title: t("review.finding.membersOnly", { project: actions.projectName }) })}>
              <WrenchIcon aria-hidden /> {t("review.finding.includeInFix")}
            </Button>
          )
        ) : null}
        {actions.onDiscuss === undefined ? null : (
          <Button
            size="sm"
            variant="ghost"
            disabled={!actions.canAct}
            onClick={actions.onDiscuss}
            data-action="discuss-finding"
            {...(actions.canAct ? {} : { title: t("review.finding.membersOnly", { project: actions.projectName }) })}
          >
            <MessageSquareIcon aria-hidden />
            {t("review.finding.discuss")}
          </Button>
        )}
        {actions.proposalHref === null ? (
          <Button size="sm" variant="ghost" disabled={!actions.canAct || actions.remembering} onClick={actions.onRemember} data-action="remember-finding" {...(actions.canAct ? {} : { title: t("review.finding.membersOnly", { project: actions.projectName }) })}>
            <BookMarkedIcon aria-hidden /> {t("review.finding.remember")}
          </Button>
        ) : (
          <span className="text-xs text-faint" data-testid="finding-proposed">
            {t("review.finding.proposed", { project: actions.projectName })}{" "}
            <Link href={actions.proposalHref} className="text-teal hover:underline">{t("review.finding.seeIt")}</Link>
          </span>
        )}
      </div>
      {actions.error === null ? null : <p role="alert" className="pb-1 text-xs text-red">{actions.error}</p>}
    </div>
  );
};
