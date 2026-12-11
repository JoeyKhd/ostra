"use client";

import type {
  AgentProfileId,
  BoardId,
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  ProjectId,
  TaskId,
  TicketId,
} from "@ostra/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  BookOpenIcon,
  CheckIcon,
  ExternalLinkIcon,
  FilePlus2Icon,
  PhoneIcon,
  PlusIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useState } from "react";

import { profileDisplayName } from "@/components/agent-profiles/profile-words";
import { SafeMarkdown } from "@/components/inbox/safe-markdown";
import { PageFrame, PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { Button, buttonVariants } from "@/components/ui/button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Dot } from "@/components/ui/status";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import {
  formatMeetingDuration,
  formatMeetingRange,
  initialsOf,
  isPast30Days,
  MeetingIconBox,
  OutsideAttendeesBadge,
  outsideAttendeesSummary,
  SnapshotPreservedBadge,
  SourceKindBadge,
} from "./meeting-marks";
import type { MeetingParticipantView } from "./meeting-marks";

// Milestone 17, ticket 11 (meeting-note-detail.md; F-181/c1..c4, F-182/c2, c6, F-183/c1, c3):
// Meeting note detail view: header, Outside attendees neutral caution callout, Quick notes /
// Full notes / Transcript tabs, Decisions with status tags & Propose memory on Aligned items,
// Next steps with @Person smart chips, Draft tickets trigger (board + Refine profile picker),
// and right properties sidebar (linked tickets/tasks with attach/detach, drafted tickets,
// attendees, and folded technical Details).

export type MeetingDetailTab = "quick" | "full" | "transcript";

export type MeetingDecisionStatus = "aligned" | "needs_further_discussion" | "disagreed" | "shelved" | "unknown";

export type MeetingDecisionView = {
  readonly index: number;
  readonly text: string;
  readonly status: MeetingDecisionStatus;
};

export type MeetingActionItemView = {
  readonly text: string;
  readonly assigneeName: string | null;
  readonly assigneeEmail: string | null;
};

export type MeetingLinkedTicketView = {
  readonly ticketId: TicketId;
  readonly key: string;
  readonly title: string;
  readonly url: string | null;
  readonly linkSource: "auto" | "manual" | "draft_created";
  readonly createdAt: number;
};

export type MeetingLinkedTaskView = {
  readonly taskId: TaskId;
  readonly key: string;
  readonly title: string;
  readonly kind: string;
  readonly state: string;
  readonly attachedVia: "ticket_start" | "manual" | "refine_source";
  readonly createdAt: number;
};

export type MeetingDraftTicketView = {
  readonly id: string;
  readonly refineTaskId: TaskId;
  readonly draftId: string;
  readonly draftItemKey: string;
  readonly boardId: BoardId;
  readonly externalTicketId: string | null;
  readonly ticketKey: string | null;
  readonly ticketUrl: string | null;
  readonly createdAt: number;
};

export type MeetingRefineTaskView = {
  readonly taskId: TaskId;
  readonly state: string;
  readonly createdAt: number;
};

export type MeetingNoteDetailData = {
  readonly id: MeetingNoteId;
  readonly projectId: ProjectId;
  readonly googleDocId: string | null;
  readonly googleDocUrl: string | null;
  readonly googleDocRevisionId: string | null;
  readonly conferenceRecordName: string | null;
  readonly meetingCode: string | null;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly title: string;
  readonly meetingStartedAt: number | null;
  readonly meetingEndedAt: number | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly quickNotesMarkdown: string | null;
  readonly fullNotesMarkdown: string | null;
  readonly decisions: readonly MeetingDecisionView[];
  readonly actionItems: readonly MeetingActionItemView[];
  readonly participants: readonly MeetingParticipantView[];
  readonly transcript: {
    readonly available: boolean;
    readonly markdown: string | null;
  };
  readonly linkedTickets: readonly MeetingLinkedTicketView[];
  readonly linkedTasks: readonly MeetingLinkedTaskView[];
  readonly draftTickets: readonly MeetingDraftTicketView[];
  readonly refineTasks: readonly MeetingRefineTaskView[];
  readonly autoRefineSkippedReason: "outside-attendees" | null;
  readonly lastSyncedAt: number;
  readonly syncErrorCode: string | null;
};

const decisionStatusLabel = (status: MeetingDecisionStatus): string => {
  switch (status) {
    case "aligned":
      return t("meetings.detail.decisionStatus.aligned");
    case "needs_further_discussion":
      return t("meetings.detail.decisionStatus.needsFurther");
    case "disagreed":
      return t("meetings.detail.decisionStatus.disagreed");
    case "shelved":
      return t("meetings.detail.decisionStatus.shelved");
    case "unknown":
      return t("meetings.detail.decisionStatus.unknown");
    default:
      return status satisfies never;
  }
};

export const OutsideAttendeesBanner = ({
  participants,
  autoRefineSkipped,
}: {
  readonly participants: readonly MeetingParticipantView[];
  readonly autoRefineSkipped: boolean;
}) => (
  <div
    data-testid="outside-attendees-banner"
    className="mt-4 flex items-start gap-2.5 border-l-2 border-line-2 pl-3 text-ui text-muted"
  >
    <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-faint" />
    <p>
      <strong className="font-semibold text-text">{t("meetings.detail.outsideBannerLead")}</strong>{" "}
      ({outsideAttendeesSummary(participants)}).{" "}
      {autoRefineSkipped
        ? t("meetings.detail.outsideBannerSkipped")
        : t("meetings.detail.outsideBannerBody")}
    </p>
  </div>
);

export const DecisionsSection = ({
  projectId,
  decisions,
  proposedIndices,
  proposingIndex,
  proposeError,
  onProposeMemory,
}: {
  readonly projectId: ProjectId;
  readonly decisions: readonly MeetingDecisionView[];
  readonly proposedIndices: ReadonlySet<number>;
  readonly proposingIndex: number | null;
  readonly proposeError: string | null;
  readonly onProposeMemory: (decisionIndex: number) => void;
}) => (
  <Section
    title={t("meetings.detail.decisionsTitle")}
    count={decisions.length}
    note={t("meetings.detail.decisionsNote")}
  >
    {decisions.length === 0 ? (
      <p className="py-2 text-sm text-faint">{t("meetings.detail.noDecisions")}</p>
    ) : (
      <div className="rows">
        {decisions.map((decision) => {
          const isAligned = decision.status === "aligned";
          const isProposed = proposedIndices.has(decision.index);
          const isBusy = proposingIndex === decision.index;
          return (
            <div
              key={decision.index}
              data-decision-row={decision.index}
              data-decision-status={decision.status}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <p className="min-w-0 flex-1 text-body text-text">{decision.text}</p>
              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-xs font-medium",
                    isAligned
                      ? "border-green/35 bg-surface text-green"
                      : decision.status === "disagreed"
                        ? "border-red/30 bg-surface text-red"
                        : "border-line bg-surface text-muted",
                  )}
                >
                  {isAligned ? <CheckIcon aria-hidden className="size-3" /> : null}
                  {decisionStatusLabel(decision.status)}
                </span>
                {isAligned ? (
                  isProposed ? (
                    <Link
                      href={`/projects/${projectId}/memory/proposals`}
                      data-testid={`decision-proposed-${String(decision.index)}`}
                      className="inline-flex h-[26px] items-center gap-1 rounded-sm border border-line bg-surface px-2 text-xs font-medium text-muted hover:text-text"
                    >
                      <CheckIcon aria-hidden className="size-3 text-green" />
                      {t("meetings.detail.proposed")}
                    </Link>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      data-action="propose-memory"
                      data-decision-index={decision.index}
                      className="border-teal/40 text-teal hover:border-teal hover:bg-sel"
                      onClick={() => {
                        onProposeMemory(decision.index);
                      }}
                    >
                      <BookOpenIcon aria-hidden className="size-3.5" />
                      {isBusy ? t("meetings.detail.proposing") : t("meetings.detail.proposeMemory")}
                    </Button>
                  )
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    )}
    {proposeError !== null ? (
      <p role="alert" className="mt-2 text-sm text-red">
        {proposeError}
      </p>
    ) : null}
  </Section>
);

export const NextStepsSection = ({
  actionItems,
}: {
  readonly actionItems: readonly MeetingActionItemView[];
}) => (
  <Section
    title={t("meetings.detail.nextStepsTitle")}
    count={actionItems.length}
    note={t("meetings.detail.nextStepsNote")}
  >
    {actionItems.length === 0 ? (
      <p className="py-2 text-sm text-faint">{t("meetings.detail.noNextSteps")}</p>
    ) : (
      <ul className="rows">
        {actionItems.map((item, idx) => (
          <li key={idx} data-next-step-row={idx} className="py-3">
            <p className="text-body text-text">{item.text}</p>
            {item.assigneeName !== null || item.assigneeEmail !== null ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <span
                  data-testid="next-step-person-chip"
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-text-2"
                >
                  <span className="grid size-4 place-items-center rounded-full bg-sel font-mono text-[10px] font-semibold text-text">
                    {initialsOf(item.assigneeName ?? item.assigneeEmail ?? "?")}
                  </span>
                  {item.assigneeName === null ? null : <span className="font-medium text-text">{item.assigneeName}</span>}
                  {item.assigneeEmail === null ? null : <span className="font-mono text-faint">{item.assigneeEmail}</span>}
                </span>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    )}
  </Section>
);

export const TranscriptSection = ({
  available,
  markdown,
  past30Days,
}: {
  readonly available: boolean;
  readonly markdown: string | null;
  readonly past30Days: boolean;
}) => (
  <div data-testid="meeting-transcript-panel" className="mt-4">
    {past30Days && available ? (
      <div className="mb-3">
        <SnapshotPreservedBadge long />
      </div>
    ) : null}
    {!available || markdown === null || markdown.trim() === "" ? (
      <p className="rounded-md border border-line bg-surface/40 px-4 py-6 text-sm text-muted">
        {t("meetings.detail.noTranscript")}
      </p>
    ) : (
      <div className="rounded-md border border-line bg-surface/30 p-4 text-body text-text-2">
        <SafeMarkdown markdown={markdown} />
      </div>
    )}
  </div>
);

export type AttachableTicketOption = { readonly id: TicketId; readonly key: string; readonly title: string };
export type AttachableTaskOption = { readonly id: TaskId; readonly key: string; readonly title: string };

export const MeetingDetailSidebar = ({
  note,
  projectId,
  attachableTickets,
  attachableTasks,
  onAttachTicket,
  onDetachTicket,
  onAttachTask,
  onDetachTask,
  busyLink,
}: {
  readonly note: MeetingNoteDetailData;
  readonly projectId: ProjectId;
  readonly attachableTickets: readonly AttachableTicketOption[];
  readonly attachableTasks: readonly AttachableTaskOption[];
  readonly onAttachTicket: (ticketId: TicketId) => void;
  readonly onDetachTicket: (ticketId: TicketId) => void;
  readonly onAttachTask: (taskId: TaskId) => void;
  readonly onDetachTask: (taskId: TaskId) => void;
  readonly busyLink: boolean;
}) => {
  const [attachingTicket, setAttachingTicket] = useState(false);
  const [attachingTask, setAttachingTask] = useState(false);

  const linkedTicketIds = new Set(note.linkedTickets.map((tRow) => tRow.ticketId));
  const remainingTickets = attachableTickets.filter((option) => !linkedTicketIds.has(option.id));

  const linkedTaskIds = new Set(note.linkedTasks.map((tRow) => tRow.taskId));
  const remainingTasks = attachableTasks.filter((option) => !linkedTaskIds.has(option.id));

  const createdDrafts = note.draftTickets.filter((dt) => dt.externalTicketId !== null);
  const waitingRefine = note.refineTasks.find((rt) => rt.state === "needs_you") ?? null;

  return (
    <div data-testid="meeting-detail-sidebar">
      <PropGroup
        title={
          <span className="flex items-center justify-between gap-2">
            <span>{t("meetings.detail.linkedTicketsTitle", { n: note.linkedTickets.length })}</span>
            {remainingTickets.length > 0 ? (
              <button
                type="button"
                className="text-xs font-medium text-teal hover:underline"
                onClick={() => {
                  setAttachingTicket((v) => !v);
                }}
              >
                <PlusIcon aria-hidden className="mr-0.5 inline size-3" />
                {t("meetings.detail.attach")}
              </button>
            ) : null}
          </span>
        }
      >
        {attachingTicket && remainingTickets.length > 0 ? (
          <div className="mb-2">
            <Select
              onValueChange={(value) => {
                const match = remainingTickets.find((item) => item.id === value);
                if (match !== undefined) {
                  onAttachTicket(match.id);
                  setAttachingTicket(false);
                }
              }}
            >
              <SelectTrigger className="w-full text-sm">
                <SelectValue placeholder={t("meetings.detail.pickTicketPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {remainingTickets.map((ticket) => (
                  <SelectItem key={ticket.id} value={ticket.id}>
                    <span className="font-mono text-xs text-muted">{ticket.key}</span>
                    <span className="truncate">{ticket.title}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {note.linkedTickets.length === 0 ? (
          <p className="text-sm text-faint">{t("meetings.list.panel.noLinkedTickets")}</p>
        ) : (
          <div className="space-y-1.5">
            {note.linkedTickets.map((link) => (
              <div key={link.ticketId} className="flex items-center justify-between gap-2 text-sm">
                <Link
                  href={`/projects/${projectId}/tickets/${link.ticketId}`}
                  className="inline-flex min-w-0 items-center rounded-[5px] border border-line bg-surface px-1.5 py-[1px] font-mono text-xs text-text-2 hover:text-text"
                >
                  {link.key}
                </Link>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="text-xs text-faint">
                    {link.linkSource === "auto"
                      ? t("meetings.detail.linkAuto")
                      : link.linkSource === "draft_created"
                        ? t("meetings.detail.linkDrafted")
                        : t("meetings.detail.linkManual")}
                  </span>
                  <button
                    type="button"
                    disabled={busyLink}
                    aria-label={t("meetings.detail.detachTicket", { key: link.key })}
                    onClick={() => {
                      onDetachTicket(link.ticketId);
                    }}
                    className="rounded-sm p-0.5 text-faint hover:bg-hover hover:text-text disabled:opacity-50"
                  >
                    <XIcon aria-hidden className="size-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </PropGroup>

      <PropGroup
        title={
          <span className="flex items-center justify-between gap-2">
            <span>{t("meetings.detail.linkedTasksTitle", { n: note.linkedTasks.length })}</span>
            {remainingTasks.length > 0 ? (
              <button
                type="button"
                className="text-xs font-medium text-teal hover:underline"
                onClick={() => {
                  setAttachingTask((v) => !v);
                }}
              >
                <PlusIcon aria-hidden className="mr-0.5 inline size-3" />
                {t("meetings.detail.attach")}
              </button>
            ) : null}
          </span>
        }
      >
        {attachingTask && remainingTasks.length > 0 ? (
          <div className="mb-2">
            <Select
              onValueChange={(value) => {
                const match = remainingTasks.find((item) => item.id === value);
                if (match !== undefined) {
                  onAttachTask(match.id);
                  setAttachingTask(false);
                }
              }}
            >
              <SelectTrigger className="w-full text-sm">
                <SelectValue placeholder={t("meetings.detail.pickTaskPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {remainingTasks.map((task) => (
                  <SelectItem key={task.id} value={task.id}>
                    <span className="font-mono text-xs text-muted">{task.key}</span>
                    <span className="truncate">{task.title}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {note.linkedTasks.length === 0 ? (
          <p className="text-sm text-faint">{t("meetings.detail.noLinkedTasks")}</p>
        ) : (
          <div className="space-y-1.5">
            {note.linkedTasks.map((link) => (
              <div key={link.taskId} className="flex items-center justify-between gap-2 text-sm">
                <Link
                  href={`/tasks/${link.taskId}`}
                  className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-text-2 hover:text-text"
                >
                  <Dot tone={link.state === "needs_you" ? "amber" : link.state === "running" ? "green" : "grey"} />
                  <span className="shrink-0 font-mono text-xs text-muted">{link.key}</span>
                  <span className="truncate">{link.title}</span>
                </Link>
                <button
                  type="button"
                  disabled={busyLink}
                  aria-label={t("meetings.detail.detachTask", { key: link.key })}
                  onClick={() => {
                    onDetachTask(link.taskId);
                  }}
                  className="rounded-sm p-0.5 text-faint hover:bg-hover hover:text-text disabled:opacity-50"
                >
                  <XIcon aria-hidden className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </PropGroup>

      <PropGroup title={t("meetings.detail.draftedTicketsTitle", { n: createdDrafts.length })}>
        {createdDrafts.length === 0 && waitingRefine === null ? (
          <p className="text-sm text-faint">{t("meetings.detail.noDraftedTickets")}</p>
        ) : (
          <div className="space-y-2">
            {createdDrafts.map((dt) => (
              <div key={dt.id} className="flex items-center justify-between gap-2 text-sm">
                {dt.ticketUrl !== null ? (
                  <a
                    href={dt.ticketUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-[5px] border border-teal/35 bg-surface px-1.5 py-[1px] font-mono text-xs text-teal hover:underline"
                  >
                    {dt.ticketKey ?? dt.draftItemKey}
                  </a>
                ) : (
                  <span className="inline-flex items-center rounded-[5px] border border-teal/35 bg-surface px-1.5 py-[1px] font-mono text-xs text-teal">
                    {dt.ticketKey ?? dt.draftItemKey}
                  </span>
                )}
                <span className="text-xs text-muted">{t("meetings.detail.createdLabel")}</span>
              </div>
            ))}
            {waitingRefine !== null ? (
              <div className="flex items-center justify-between gap-2 pt-0.5 text-sm">
                <span className="inline-flex items-center gap-1.5 font-medium text-amber-text">
                  <Dot tone="amber" />
                  {t("meetings.detail.refineWaiting")}
                </span>
                <Link href={`/tasks/${waitingRefine.taskId}`} className="inline-flex items-center gap-0.5 text-xs font-medium text-teal hover:underline">
                  {t("meetings.detail.reviewDraft")}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
              </div>
            ) : null}
          </div>
        )}
      </PropGroup>

      <PropGroup title={t("meetings.detail.attendeesTitle", { n: note.participants.length })}>
        {note.participants.length === 0 ? (
          <p className="text-sm text-faint">{t("meetings.detail.noAttendees")}</p>
        ) : (
          <div className="space-y-1.5">
            {note.participants.map((p, idx) => {
              const roleLabel =
                p.kind === "phoneUser"
                  ? t("meetings.detail.attendeePhone")
                  : p.kind === "anonymousUser"
                    ? t("meetings.detail.attendeeAnonymous")
                    : p.external
                      ? t("meetings.detail.attendeeExternal")
                      : t("meetings.detail.attendeeInternal");
              return (
                <div key={`${p.displayName}-${String(idx)}`} className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="grid size-5 shrink-0 place-items-center rounded-full border border-line bg-surface font-mono text-[10px] text-muted">
                      {p.kind === "phoneUser" ? (
                        <PhoneIcon aria-hidden className="size-[11px]" />
                      ) : (
                        initialsOf(p.displayName)
                      )}
                    </span>
                    <span className="truncate text-text-2">{p.displayName}</span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-xs",
                      p.external || p.kind !== "signedinUser"
                        ? "rounded-[4px] border border-line bg-surface px-1.5 py-[1px] text-text-2"
                        : "text-faint",
                    )}
                  >
                    {roleLabel}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </PropGroup>

      <DetailsFold what={t("meetings.detail.detailsSummary")}>
        <PropRow label={t("meetings.detail.docIdLabel")}>
          <span className="truncate font-mono text-xs">{note.googleDocId ?? "–"}</span>
        </PropRow>
        <PropRow label={t("meetings.detail.revisionLabel")}>
          <span className="truncate font-mono text-xs">{note.googleDocRevisionId ?? "–"}</span>
        </PropRow>
        <PropRow label={t("meetings.detail.conferenceLabel")}>
          <span className="truncate font-mono text-xs">{note.conferenceRecordName ?? "–"}</span>
        </PropRow>
        <PropRow label={t("meetings.detail.syncedLabel")}>
          <span className="font-mono text-xs">{formatAge(note.lastSyncedAt)}</span>
        </PropRow>
      </DetailsFold>
    </div>
  );
};

export const MeetingDetailView = ({
  projectId,
  meetingNoteId,
}: {
  readonly projectId: ProjectId;
  readonly meetingNoteId: MeetingNoteId;
}) => {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();

  const project = useQuery(trpc.projects.get.queryOptions({ projectId }));
  const noteQuery = useQuery(trpc.meetings.notes.get.queryOptions({ projectId, meetingNoteId }));
  const settings = useQuery(trpc.meetings.settings.get.queryOptions({ projectId }));
  const boards = useQuery(trpc.boards.get.queryOptions({ projectId }));
  const profiles = useQuery(trpc.agentProfiles.forStart.queryOptions({ projectId, kind: "refine" }));
  const inboxTickets = useQuery(trpc.inbox.list.queryOptions({ projectId, limit: 40 }));
  const projectTasks = useQuery(trpc.tasks.list.queryOptions({ projectId }));

  const [chosenTab, setChosenTab] = useState<MeetingDetailTab | null>(null);
  const [proposedIndices, setProposedIndices] = useState<ReadonlySet<number>>(() => new Set());
  const [proposingIndex, setProposingIndex] = useState<number | null>(null);
  const [draftDialogOpen, setDraftDialogOpen] = useState(false);
  const [selectedBoardId, setSelectedBoardId] = useState<BoardId | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<AgentProfileId | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: trpc.meetings.notes.get.queryKey({ projectId, meetingNoteId }) });

  const proposeMemoryMutation = useMutation(
    trpc.meetings.notes.proposeDecisionMemory.mutationOptions({
      onSuccess: (_res, vars) => {
        setProposedIndices((prev) => new Set([...prev, vars.decisionIndex]));
        setProposingIndex(null);
      },
      onError: () => {
        setProposingIndex(null);
      },
    }),
  );

  const attachTicketMutation = useMutation(trpc.meetings.notes.attachToTicket.mutationOptions({ onSuccess: () => { void invalidate(); } }));
  const detachTicketMutation = useMutation(trpc.meetings.notes.detachFromTicket.mutationOptions({ onSuccess: () => { void invalidate(); } }));
  const attachTaskMutation = useMutation(trpc.meetings.notes.attachToTask.mutationOptions({ onSuccess: () => { void invalidate(); } }));
  const detachTaskMutation = useMutation(trpc.meetings.notes.detachFromTask.mutationOptions({ onSuccess: () => { void invalidate(); } }));

  const startRefineMutation = useMutation(
    trpc.meetings.notes.startRefine.mutationOptions({
      onSuccess: (result) => {
        setDraftDialogOpen(false);
        router.push(`/tasks/${result.taskId}`);
      },
    }),
  );

  const note: MeetingNoteDetailData | null = noteQuery.data ?? null;
  const projectName = project.data?.name ?? "";

  const defaultTab: MeetingDetailTab =
    note === null
      ? "full"
      : note.sourceKind === "transcript" && note.fullNotesMarkdown === null && note.decisions.length === 0
        ? "transcript"
        : note.fullNotesMarkdown !== null || note.decisions.length > 0 || note.actionItems.length > 0
          ? "full"
          : "quick";
  const activeTab = chosenTab ?? defaultTab;

  const boardOptions = boards.data?.boards ?? [];
  const profileOptions = profiles.data ?? [];
  const effectiveBoardId = selectedBoardId ?? settings.data?.meetingDefaultBoardId ?? boardOptions[0]?.id ?? null;
  const effectiveProfileId = selectedProfileId ?? settings.data?.meetingRefineProfileId ?? null;

  const transcriptLineCount =
    note?.transcript.markdown === null || note?.transcript.markdown === undefined
      ? 0
      : note.transcript.markdown.split(/\r?\n/).filter((line) => line.trim().length > 0).length;

  const past30 = isPast30Days(note?.meetingStartedAt ?? null);
  const duration = formatMeetingDuration(note?.meetingStartedAt ?? null, note?.meetingEndedAt ?? null);

  const attachableTickets: readonly AttachableTicketOption[] = (inboxTickets.data?.tickets ?? []).map((ticket) => ({
    id: ticket.id,
    key: ticket.key,
    title: ticket.title,
  }));
  const attachableTasks: readonly AttachableTaskOption[] = (projectTasks.data ?? []).flatMap((group) =>
    group.tasks.map((task) => ({
      id: task.id,
      key: task.key,
      title: task.title,
    })),
  );

  return (
    <PageFrame
      crumbs={[
        { label: projectName, href: `/projects/${projectId}` },
        { label: t("meetings.list.title"), href: `/projects/${projectId}/meetings` },
        { label: note?.title ?? t("meetings.detail.loadingTitle") },
      ]}
      actions={
        note === null ? undefined : (
          <div className="flex items-center gap-2">
            {note.googleDocUrl !== null ? (
              <a
                href={note.googleDocUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "outline" })}
              >
                <ExternalLinkIcon aria-hidden />
                {t("meetings.detail.openInGoogleDocs")}
              </a>
            ) : null}
            <Button
              type="button"
              variant="primary"
              data-action="open-draft-tickets"
              onClick={() => {
                setDraftDialogOpen(true);
              }}
            >
              <FilePlus2Icon aria-hidden />
              {t("meetings.detail.draftTickets")}
            </Button>
          </div>
        )
      }
      properties={
        note === null ? undefined : (
          <MeetingDetailSidebar
            note={note}
            projectId={projectId}
            attachableTickets={attachableTickets}
            attachableTasks={attachableTasks}
            busyLink={
              attachTicketMutation.isPending ||
              detachTicketMutation.isPending ||
              attachTaskMutation.isPending ||
              detachTaskMutation.isPending
            }
            onAttachTicket={(ticketId) => {
              attachTicketMutation.mutate({ projectId, meetingNoteId, ticketId });
            }}
            onDetachTicket={(ticketId) => {
              detachTicketMutation.mutate({ projectId, meetingNoteId, ticketId });
            }}
            onAttachTask={(taskId) => {
              attachTaskMutation.mutate({ projectId, meetingNoteId, taskId });
            }}
            onDetachTask={(taskId) => {
              detachTaskMutation.mutate({ projectId, meetingNoteId, taskId });
            }}
          />
        )
      }
    >
      {noteQuery.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-8 w-80" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : noteQuery.error !== null ? (
        <p role="alert" className="text-ui text-red">
          {errorText(noteQuery.error)}
        </p>
      ) : note === null ? null : (
        <div>
          <div className="flex items-start gap-3">
            <MeetingIconBox kind="meet" size="lg" className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <h1 className="page-title break-words">{note.title}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                <span className="font-mono text-xs text-faint">
                  {formatMeetingRange(note.meetingStartedAt, note.meetingEndedAt)}
                  {duration === null ? "" : ` · ${duration}`}
                </span>
                <SourceKindBadge kind={note.sourceKind} />
                {note.attendanceTrust === "outside_attendees" ? <OutsideAttendeesBadge /> : null}
                {past30 && note.transcript.available ? <SnapshotPreservedBadge /> : null}
              </div>
            </div>
          </div>

          {note.attendanceTrust === "outside_attendees" ? (
            <OutsideAttendeesBanner
              participants={note.participants}
              autoRefineSkipped={note.autoRefineSkippedReason === "outside-attendees"}
            />
          ) : null}

          <UnderlineTabs<MeetingDetailTab>
            className="mt-5"
            label={t("meetings.detail.tabsLabel")}
            idPrefix="meeting-detail"
            selected={activeTab}
            onSelect={setChosenTab}
            tabs={[
              { id: "quick", label: t("meetings.detail.tabQuickNotes") },
              { id: "full", label: t("meetings.detail.tabFullNotes") },
              {
                id: "transcript",
                label: t("meetings.detail.tabTranscript"),
                ...(transcriptLineCount > 0
                  ? { extra: <span className="font-mono text-xs text-faint">{transcriptLineCount}</span> }
                  : {}),
              },
            ]}
          />

          {activeTab === "quick" ? (
            <div data-testid="meeting-quick-notes-panel" className="mt-5 max-w-[75ch] text-body text-text-2">
              {note.quickNotesMarkdown !== null && note.quickNotesMarkdown.trim() !== "" ? (
                <SafeMarkdown markdown={note.quickNotesMarkdown} />
              ) : (
                <p className="text-muted">{t("meetings.detail.noQuickNotes")}</p>
              )}
            </div>
          ) : activeTab === "transcript" ? (
            <TranscriptSection
              available={note.transcript.available}
              markdown={note.transcript.markdown}
              past30Days={past30}
            />
          ) : (
            <div data-testid="meeting-full-notes-panel" className="mt-5">
              {note.fullNotesMarkdown !== null && note.fullNotesMarkdown.trim() !== "" ? (
                <section className="max-w-[75ch]">
                  <h2 className="mb-2 text-body font-semibold text-text">{t("meetings.detail.summaryTitle")}</h2>
                  <div className="text-body text-text-2">
                    <SafeMarkdown markdown={note.fullNotesMarkdown} />
                  </div>
                </section>
              ) : note.quickNotesMarkdown !== null && note.quickNotesMarkdown.trim() !== "" ? (
                <section className="max-w-[75ch]">
                  <h2 className="mb-2 text-body font-semibold text-text">{t("meetings.detail.summaryTitle")}</h2>
                  <div className="text-body text-text-2">
                    <SafeMarkdown markdown={note.quickNotesMarkdown} />
                  </div>
                </section>
              ) : null}

              <DecisionsSection
                projectId={projectId}
                decisions={note.decisions}
                proposedIndices={proposedIndices}
                proposingIndex={proposingIndex}
                proposeError={proposeMemoryMutation.error === null ? null : errorText(proposeMemoryMutation.error)}
                onProposeMemory={(decisionIndex) => {
                  setProposingIndex(decisionIndex);
                  proposeMemoryMutation.mutate({ projectId, meetingNoteId, decisionIndex });
                }}
              />

              <NextStepsSection actionItems={note.actionItems} />
            </div>
          )}

          <Dialog.Root open={draftDialogOpen} onOpenChange={setDraftDialogOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-(--scrim)" />
              <Dialog.Content
                data-testid="draft-tickets-modal"
                className="fixed left-1/2 top-1/2 z-50 w-[min(460px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line-2 bg-raise p-5 shadow-(--shadow-pop) focus:outline-none"
              >
                <Dialog.Title className="text-[16px] font-semibold text-text">
                  {t("meetings.detail.draftDialogTitle")}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted">
                  {t("meetings.detail.draftDialogBody")}
                </Dialog.Description>

                <div className="mt-4 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-muted">
                      {t("meetings.sources.defaultBoardLabel")}
                    </label>
                    <Select
                      value={effectiveBoardId ?? "__none__"}
                      onValueChange={(value) => {
                        const found = boardOptions.find((b) => b.id === value);
                        setSelectedBoardId(found?.id ?? null);
                      }}
                    >
                      <SelectTrigger className="mt-1 w-full">
                        <SelectValue placeholder={t("meetings.sources.noBoardOption")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">{t("meetings.sources.noBoardOption")}</SelectItem>
                        {boardOptions.map((board) => (
                          <SelectItem key={board.id} value={board.id}>
                            <span>{board.name}</span>
                            <span className="font-mono text-xs text-faint">{board.key}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-muted">
                      {t("meetings.sources.refineProfileLabel")}
                    </label>
                    <Select
                      value={effectiveProfileId ?? "__default__"}
                      onValueChange={(value) => {
                        const found = profileOptions.find((p) => p.profileId === value);
                        setSelectedProfileId(found?.profileId ?? null);
                      }}
                    >
                      <SelectTrigger className="mt-1 w-full">
                        <SelectValue placeholder={t("meetings.sources.projectDefaultProfile")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__default__">{t("meetings.sources.projectDefaultProfile")}</SelectItem>
                        {profileOptions.map((profile) => (
                          <SelectItem key={profile.profileId} value={profile.profileId}>
                            {profileDisplayName(profile)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {startRefineMutation.error !== null ? (
                  <p role="alert" className="mt-3 text-sm text-red">
                    {errorText(startRefineMutation.error)}
                  </p>
                ) : null}

                <div className="mt-5 flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={startRefineMutation.isPending}
                    onClick={() => {
                      setDraftDialogOpen(false);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    data-action="confirm-start-refine"
                    disabled={startRefineMutation.isPending}
                    onClick={() => {
                      startRefineMutation.mutate({
                        projectId,
                        meetingNoteId,
                        defaultBoardId: effectiveBoardId,
                        profileId: effectiveProfileId,
                      });
                    }}
                  >
                    {startRefineMutation.isPending
                      ? t("meetings.detail.startingDraft")
                      : t("meetings.detail.draftTickets")}
                  </Button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      )}
    </PageFrame>
  );
};
