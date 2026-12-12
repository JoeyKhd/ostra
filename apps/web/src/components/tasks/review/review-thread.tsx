"use client";

import { MessageSquareIcon, ScanSearchIcon, WrenchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

import type { FindingId } from "@ostra/protocol";

import { initials } from "@/components/shell/user-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatClock } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import { AgentMarkdown } from "@/task/renderers";

import { profileDisplayName } from "../../agent-profiles/profile-words";
import type { ReviewMessageView, ReviewPipeline, ReviewPipelineFinding, ReviewPipelineState } from "./review-words";

export type ReviewThreadProps = {
  readonly messages: readonly ReviewMessageView[];
  readonly findingsById: ReadonlyMap<string, ReviewPipelineFinding>;
  readonly pipelineState: ReviewPipelineState;
  readonly reviewTaskState: ReviewPipeline["reviewTaskState"];
  readonly reviewProfile: ReviewPipeline["reviewProfile"];
  readonly selectedToFixCount: number;
  readonly draftCommentsCount: number;
  readonly activeFinding: { readonly findingId: FindingId; readonly title: string } | null;
  readonly onClearFinding: () => void;
  readonly onSendMessage: (text: string, findingId: FindingId | null) => void;
  readonly sendingMessage: boolean;
  readonly sendMessageError: string | null;
  readonly onSendFixes: (instructions: string, includeDrafts: boolean) => void;
  readonly sendingFixes: boolean;
  readonly sendFixesError: string | null;
  readonly meId: string | null;
  readonly hasRuns: boolean;
  readonly composerRef?: RefObject<HTMLTextAreaElement | null>;
};

const Spin = () => (
  <span aria-hidden className="inline-block size-3 shrink-0 animate-spin rounded-full border-[1.75px] border-line-2 border-t-teal motion-reduce:animate-none" />
);

export const ReviewThread = ({
  messages,
  findingsById,
  pipelineState,
  reviewTaskState,
  reviewProfile,
  selectedToFixCount,
  draftCommentsCount,
  activeFinding,
  onClearFinding,
  onSendMessage,
  sendingMessage,
  sendMessageError,
  onSendFixes,
  sendingFixes,
  sendFixesError,
  meId,
  hasRuns,
  composerRef,
}: ReviewThreadProps) => {
  const [text, setText] = useState("");
  const [includeDrafts, setIncludeDrafts] = useState(true);
  const messagesBoxRef = useRef<HTMLDivElement>(null);

  const trimmed = text.trim();
  const reviewTaskBooting = reviewTaskState === "queued" || reviewTaskState === "preparing";
  const reviewTaskThinking = pipelineState === "ai_reviewing" || reviewTaskState === "running" || reviewTaskBooting;

  useEffect(() => {
    const box = messagesBoxRef.current;
    if (box === null) return;
    const distanceFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (distanceFromBottom < 120) {
      const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      box.scrollTo({ top: box.scrollHeight, behavior: reduced ? "auto" : "smooth" });
    }
  }, [messages.length, reviewTaskThinking]);
  const canAskReviewAi =
    trimmed.length > 0 &&
    !sendingMessage &&
    !sendingFixes &&
    !reviewTaskBooting &&
    (pipelineState === "awaiting_human" || pipelineState === "completed");
  const canSendFixes =
    !sendingFixes &&
    !sendingMessage &&
    pipelineState !== "fixing" &&
    pipelineState !== "ai_reviewing" &&
    (selectedToFixCount > 0 || (includeDrafts && draftCommentsCount > 0) || trimmed.length > 0);

  const handleAskAi = () => {
    if (!canAskReviewAi) return;
    onSendMessage(trimmed, activeFinding?.findingId ?? null);
    setText("");
  };

  const handleSendFixes = () => {
    if (!canSendFixes) return;
    onSendFixes(trimmed, includeDrafts);
    setText("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (canAskReviewAi) handleAskAi();
      else if (canSendFixes) handleSendFixes();
    }
  };

  const profileNote =
    reviewProfile === null
      ? null
      : reviewProfile.model === null
        ? t("review.pipeline.profileChipPlain", { name: profileDisplayName(reviewProfile) })
        : t("review.pipeline.profileChip", { model: reviewProfile.model.name });

  return (
    <section
      aria-label={t("review.thread.title")}
      data-testid="review-thread"
      className="flex h-full min-h-0 flex-col bg-bg"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
        <span className="text-ui font-semibold text-text">{t("review.thread.title")}</span>
        {profileNote === null ? null : (
          <span className="truncate font-mono text-xs text-faint" title={profileNote}>
            {profileNote}
          </span>
        )}
      </div>

      <div ref={messagesBoxRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" data-testid="review-thread-messages">
        {messages.length === 0 ? (
          <p className="text-sm leading-relaxed text-muted" data-testid="review-thread-empty">
            {hasRuns ? t("review.thread.emptyWithRun") : t("review.thread.empty")}
          </p>
        ) : (
          messages.map((msg) => {
            const refFinding = msg.findingId === null ? undefined : findingsById.get(msg.findingId);
            if (msg.authorKind === "system") {
              return (
                <div key={msg.messageId} data-message-kind="system" className="ostra-chat-enter border-y border-line py-2 text-xs text-faint">
                  <span className="font-medium text-muted">{t("review.thread.systemLabel")}</span>
                  <span aria-hidden> · </span>
                  <span>{msg.body}</span>
                  <span className="ml-2 font-mono">{formatClock(msg.createdAt)}</span>
                </div>
              );
            }
            if (msg.authorKind === "member") {
              const isMe = msg.member !== null && msg.member.memberId === meId;
              const name = isMe ? t("review.thread.you") : (msg.member?.name ?? t("taskPage.someone"));
              return (
                <div key={msg.messageId} data-message-kind="member" className="ostra-chat-enter rounded-lg border border-line bg-surface px-3 py-2.5">
                  <div className="mb-1 flex items-center gap-2 text-xs text-faint">
                    <span aria-hidden className="inline-grid size-[18px] shrink-0 place-items-center rounded-full bg-line-2 text-[9px] font-semibold text-text">
                      {msg.member?.initials ?? initials(name)}
                    </span>
                    <span className="font-medium text-text">{name}</span>
                    <span className="ml-auto font-mono">{formatClock(msg.createdAt)}</span>
                  </div>
                  {refFinding === undefined ? null : (
                    <p className="mb-1 truncate font-mono text-xs text-teal">
                      {t("review.thread.discussing", { title: refFinding.title })}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap text-ui leading-relaxed text-text [overflow-wrap:anywhere]">{msg.body}</p>
                </div>
              );
            }
            return (
              <div key={msg.messageId} data-message-kind="review_ai" className="space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-faint">
                  <ScanSearchIcon aria-hidden className="size-[13px] stroke-[1.75] text-muted" />
                  <span className="font-semibold text-text">{t("review.finding.ai")}</span>
                  {refFinding === undefined ? null : (
                    <span className="truncate font-mono text-teal">· {refFinding.title}</span>
                  )}
                  <span className="ml-auto font-mono">{formatClock(msg.createdAt)}</span>
                </div>
                <div className="agent-md thread-prose text-ui">
                  <AgentMarkdown text={msg.body} />
                </div>
              </div>
            );
          })
        )}
        {reviewTaskThinking ? (
          <div className="ostra-chat-enter flex items-center gap-2 text-xs text-muted" data-testid="review-thread-thinking" role="status">
            <Spin />
            <span>{t("review.thread.thinking")}</span>
          </div>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-line bg-bg p-3" data-testid="review-thread-composer">
        {activeFinding === null ? null : (
          <div className="ostra-expand mb-2 flex items-center justify-between gap-2 rounded-md border border-line-2 bg-surface px-2.5 py-1 text-xs" data-testid="discussing-finding-chip">
            <span className="min-w-0 truncate text-text">
              {t("review.thread.discussing", { title: activeFinding.title })}
            </span>
            <button
              type="button"
              onClick={onClearFinding}
              aria-label={t("review.thread.clearFinding")}
              className="inline-grid size-5 shrink-0 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text"
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </div>
        )}

        {draftCommentsCount > 0 ? (
          <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={includeDrafts}
              onChange={(event) => { setIncludeDrafts(event.target.checked); }}
              className="size-3.5 accent-teal"
            />
            <span>
              {plural(draftCommentsCount, "review.thread.includeDrafts.one", "review.thread.includeDrafts.other")}
            </span>
          </label>
        ) : null}

        <div className="focus-box rounded-lg border border-control-line bg-surface px-3 py-2">
          <textarea
            ref={composerRef}
            rows={3}
            value={text}
            onChange={(event) => { setText(event.target.value); }}
            onKeyDown={onKeyDown}
            aria-label={t("review.thread.placeholder")}
            placeholder={t("review.thread.placeholder")}
            className="w-full resize-none bg-transparent text-ui leading-relaxed text-text outline-none placeholder:text-faint"
          />
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!canAskReviewAi}
              onClick={handleAskAi}
              data-action="ask-review-ai"
            >
              <MessageSquareIcon aria-hidden />
              {sendingMessage ? t("review.thread.sendingAi") : t("review.thread.askAi")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={cn(selectedToFixCount > 0 && "border-teal/50")}
              disabled={!canSendFixes}
              onClick={handleSendFixes}
              data-action="send-fixes"
            >
              <WrenchIcon aria-hidden />
              {sendingFixes
                ? t("review.thread.sendingFixes")
                : selectedToFixCount > 0
                  ? plural(selectedToFixCount, "review.thread.sendFixesCount.one", "review.thread.sendFixesCount.other")
                  : t("review.thread.sendFixes")}
            </Button>
          </div>
        </div>

        {sendMessageError === null && sendFixesError === null ? null : (
          <p role="alert" className="mt-1.5 text-xs text-red">
            {sendMessageError ?? sendFixesError}
          </p>
        )}
      </div>
    </section>
  );
};
