"use client";

import type {
  BoardId,
  DraftId,
  DraftItemKey,
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  MemberId,
  ProjectId,
  TaskId,
  TicketKey,
} from "@ostra/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  PlusIcon,
  Trash2Icon,
  UserIcon,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import {
  formatMeetingDate,
  formatMeetingShortDay,
  initialsOf,
  MeetingIconBox,
  OutsideAttendeesBadge,
} from "@/components/meetings/meeting-marks";
import { PropGroup, PropRow } from "@/components/shell/page-frame";
import { TrackerMark, trackerName } from "@/components/trackers/tracker-mark";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { MEETINGS_FOLDER } from "./../attachments/linked-meetings-section";

// Milestone 17, ticket 12 (meeting-refine-draft-review.md; F-183/c4, c5; ADR 0077, ADR 0080):
// Multi-ticket draft review for meeting-sourced `refine` tasks (`source === "meeting_note"`):
// - Source meeting banner with `Outside attendees` neutral caution + `Open note ↗`
// - Amber-ruled `Needs you` checklist with teal checkboxes, editable title/description/AC/edgeCases/
//   openQuestions, verbatim `sourceActionItem` quote, cross-tracker board picker (Linear, Jira,
//   GitHub Issues), priority & tracker-capability-gated ticket type, and pre-matched assignee chip
// - Locked `Created` state with `Open ticket ↗` link on already-created items so retries never duplicate
// - Partial-failure error alert with `Retry remaining`

export type MeetingDraftTrackerKind = "linear" | "jira" | "github_issues";

export type MeetingDraftBoardView = {
  readonly boardId: BoardId;
  readonly name: string;
  readonly key: string | null;
  readonly trackerKind: MeetingDraftTrackerKind;
  readonly attached: boolean;
};

export type MeetingDraftMemberView = {
  readonly memberId: MemberId;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly githubLogin: string | null;
};

export type MeetingDraftItemView = {
  readonly draftItemKey: DraftItemKey;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: readonly string[];
  readonly edgeCases: readonly string[];
  readonly openQuestions: readonly string[];
  readonly sourceActionItem: string;
  readonly suggestedAssigneeEmail: string | null;
  readonly priority: 1 | 2 | 3 | 4 | null;
  readonly type: string | null;
  readonly preMatchedAssignee: {
    readonly memberId: MemberId;
    readonly email: string;
    readonly displayName: string | null;
    readonly trackerUserId: string | null;
    readonly githubLogin: string | null;
  } | null;
  readonly createdTicket: {
    readonly boardId: BoardId;
    readonly externalTicketId: string;
    readonly ticketKey: TicketKey | null;
    readonly ticketUrl: string | null;
  } | null;
};

export type MeetingDraftMeetingSummary = {
  readonly id: MeetingNoteId;
  readonly title: string;
  readonly meetingStartedAt: number | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly googleDocUrl: string | null;
};

export type EditableMeetingDraftRow = {
  readonly draftItemKey: DraftItemKey;
  readonly selected: boolean;
  readonly expanded: boolean;
  readonly boardId: BoardId | null;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: readonly string[];
  readonly edgeCases: readonly string[];
  readonly openQuestions: readonly string[];
  readonly sourceActionItem: string;
  readonly suggestedAssigneeEmail: string | null;
  readonly priority: 1 | 2 | 3 | 4 | null;
  readonly type: string | null;
  readonly assigneeMemberId: MemberId | null;
  readonly assigneeTrackerUserId: string | null;
  readonly createdTicket: MeetingDraftItemView["createdTicket"];
};

/** ADR 0077 tracker capability parity: Jira and GitHub Issues declare ticket types; Linear does not. */
export const trackerSupportsTicketType = (kind: MeetingDraftTrackerKind | null): boolean => {
  switch (kind) {
    case "jira":
    case "github_issues":
      return true;
    case "linear":
    case null:
      return false;
    default:
      return kind satisfies never;
  }
};

const priorityOptionLabel = (priority: 1 | 2 | 3 | 4 | null): string => {
  switch (priority) {
    case 1:
      return t("meetings.refine.priority.urgent");
    case 2:
      return t("meetings.refine.priority.high");
    case 3:
      return t("meetings.refine.priority.medium");
    case 4:
      return t("meetings.refine.priority.low");
    case null:
      return t("meetings.refine.priority.none");
    default:
      return priority satisfies never;
  }
};

export const buildInitialDraftRows = (
  items: readonly MeetingDraftItemView[],
  defaultBoardId: BoardId | null,
): readonly EditableMeetingDraftRow[] => {
  let expandedFirst = false;
  return items.map((item) => {
    const alreadyCreated = item.createdTicket !== null;
    const shouldExpand = !alreadyCreated && !expandedFirst;
    if (shouldExpand) expandedFirst = true;
    return {
      draftItemKey: item.draftItemKey,
      selected: !alreadyCreated,
      expanded: shouldExpand,
      boardId: item.createdTicket?.boardId ?? defaultBoardId,
      title: item.title,
      description: item.description,
      acceptanceCriteria: [...item.acceptanceCriteria],
      edgeCases: [...item.edgeCases],
      openQuestions: [...item.openQuestions],
      sourceActionItem: item.sourceActionItem,
      suggestedAssigneeEmail: item.suggestedAssigneeEmail,
      priority: item.priority,
      type: item.type,
      assigneeMemberId: item.preMatchedAssignee?.memberId ?? null,
      assigneeTrackerUserId: item.preMatchedAssignee?.trackerUserId ?? null,
      createdTicket: item.createdTicket,
    };
  });
};

export type ApplyMeetingDraftPayloadItem = {
  readonly draftItemKey: DraftItemKey;
  readonly selected: boolean;
  readonly boardId: BoardId;
  readonly title: string;
  readonly description: string;
  readonly acceptanceCriteria: readonly string[];
  readonly edgeCases: readonly string[];
  readonly openQuestions: readonly string[];
  readonly priority: 1 | 2 | 3 | 4 | null;
  readonly type: string | null;
  readonly assigneeMemberId: MemberId | null;
  readonly assigneeTrackerUserId: string | null;
};

/** Builds the strict payload for `refine.applyMeetingDraft`, excluding already-created items cleanly. */
export const buildApplyMeetingDraftItems = (
  rows: readonly EditableMeetingDraftRow[],
  boards: readonly MeetingDraftBoardView[],
  fallbackBoardId: BoardId | null,
): readonly ApplyMeetingDraftPayloadItem[] => {
  const boardById = new Map(boards.map((b) => [b.boardId, b] as const));
  return rows.flatMap((row) => {
    const chosenBoardId = row.boardId ?? fallbackBoardId;
    if (chosenBoardId === null) return [];
    const board = boardById.get(chosenBoardId) ?? null;
    const supportsType = trackerSupportsTicketType(board?.trackerKind ?? null);
    const cleanList = (list: readonly string[]): string[] =>
      list.map((line) => line.trim()).filter((line) => line.length > 0);
    return [
      {
        draftItemKey: row.draftItemKey,
        selected: row.createdTicket === null && row.selected,
        boardId: chosenBoardId,
        title: row.title.trim(),
        description: row.description,
        acceptanceCriteria: cleanList(row.acceptanceCriteria),
        edgeCases: cleanList(row.edgeCases),
        openQuestions: cleanList(row.openQuestions),
        priority: row.priority,
        type: supportsType && row.type !== null && row.type.trim() !== "" ? row.type.trim() : null,
        assigneeMemberId: row.assigneeMemberId,
        assigneeTrackerUserId: row.assigneeTrackerUserId,
      },
    ];
  });
};

const EditableBulletList = ({
  title,
  items,
  addLabel,
  placeholder,
  disabled,
  onChange,
}: {
  readonly title: string;
  readonly items: readonly string[];
  readonly addLabel: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onChange: (next: readonly string[]) => void;
}) => (
  <div className="mt-3">
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-muted">{title}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          onChange([...items, ""]);
        }}
        className="inline-flex items-center gap-0.5 text-xs font-medium text-teal hover:underline disabled:opacity-50"
      >
        <PlusIcon aria-hidden className="size-3" />
        {addLabel}
      </button>
    </div>
    {items.length === 0 ? null : (
      <ol className="space-y-1.5">
        {items.map((line, index) => (
          <li key={index} className="flex items-center gap-1.5">
            <span className="w-4 shrink-0 font-mono text-xs text-faint">{index + 1}.</span>
            <Input
              value={line}
              disabled={disabled}
              placeholder={placeholder}
              aria-label={`${title} ${String(index + 1)}`}
              onChange={(event) => {
                const next = [...items];
                next[index] = event.target.value;
                onChange(next);
              }}
              className="h-7 flex-1 text-sm"
            />
            <button
              type="button"
              disabled={disabled}
              aria-label={t("common.remove")}
              onClick={() => {
                onChange(items.filter((_, i) => i !== index));
              }}
              className="rounded-sm p-1 text-faint hover:bg-hover hover:text-text disabled:opacity-50"
            >
              <Trash2Icon aria-hidden className="size-3.5" />
            </button>
          </li>
        ))}
      </ol>
    )}
  </div>
);

export const ProposedTicketCard = ({
  row,
  boards,
  members,
  disabled,
  onUpdate,
}: {
  readonly row: EditableMeetingDraftRow;
  readonly boards: readonly MeetingDraftBoardView[];
  readonly members: readonly MeetingDraftMemberView[];
  readonly disabled: boolean;
  readonly onUpdate: (patch: Partial<EditableMeetingDraftRow>) => void;
}) => {
  const chosenBoard = boards.find((b) => b.boardId === row.boardId) ?? null;
  const supportsType = trackerSupportsTicketType(chosenBoard?.trackerKind ?? null);
  const chosenMember = members.find((m) => m.memberId === row.assigneeMemberId) ?? null;

  if (row.createdTicket !== null) {
    const createdBoard = boards.find((b) => b.boardId === row.createdTicket?.boardId) ?? chosenBoard;
    return (
      <div
        data-proposed-ticket={row.draftItemKey}
        data-draft-state="created"
        className="rounded-lg border border-line bg-surface/40 px-4 py-3 opacity-85"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-green" />
            <span className="truncate text-body font-medium text-muted">{row.title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="rounded-[5px] border border-green/35 bg-bg px-2 py-0.5 text-xs font-medium text-green">
              {t("meetings.detail.createdLabel")}
            </span>
            {row.createdTicket.ticketUrl !== null ? (
              <a
                href={row.createdTicket.ticketUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`created-ticket-link-${row.draftItemKey}`}
                className="inline-flex items-center gap-1 rounded-[5px] border border-teal/35 bg-bg px-2 py-0.5 font-mono text-xs text-teal hover:underline"
              >
                {createdBoard === null ? null : <TrackerMark kind={createdBoard.trackerKind} size={12} mono label={false} />}
                <span>{row.createdTicket.ticketKey ?? t("meetings.refine.openTicket")}</span>
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </a>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-[5px] border border-line-2 bg-bg px-2 py-0.5 font-mono text-xs text-text-2">
                {row.createdTicket.ticketKey ?? row.draftItemKey}
              </span>
            )}
          </div>
        </div>
        <p className="mt-1.5 pl-[26px] text-xs text-faint">
          {t("meetings.refine.alreadyCreatedNote", {
            board: createdBoard?.name ?? t("meetings.refine.trackerFallback"),
          })}
        </p>
      </div>
    );
  }

  return (
    <div
      data-proposed-ticket={row.draftItemKey}
      data-draft-state={row.selected ? "selected" : "unselected"}
      className={cn(
        "rounded-lg border px-4 py-3 transition-colors",
        row.selected ? "border-line-2 bg-surface/60" : "border-line bg-surface/25 opacity-70",
      )}
    >
      <div className="flex items-start gap-2.5">
        <Checkbox
          tone="teal"
          checked={row.selected}
          disabled={disabled}
          aria-label={t("meetings.refine.selectTicketAria", { title: row.title })}
          onCheckedChange={(checked) => {
            onUpdate({ selected: checked === true });
          }}
          className="mt-1.5"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {row.expanded ? (
              <Input
                value={row.title}
                disabled={disabled}
                aria-label={t("meetings.refine.titleLabel")}
                onChange={(event) => {
                  onUpdate({ title: event.target.value });
                }}
                className="h-8 flex-1 font-medium"
              />
            ) : (
              <span className="min-w-0 flex-1 truncate text-body font-semibold text-text">{row.title}</span>
            )}
            <button
              type="button"
              aria-expanded={row.expanded}
              data-action="toggle-expand-ticket"
              onClick={() => {
                onUpdate({ expanded: !row.expanded });
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-sm px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-text"
            >
              {row.expanded ? (
                <ChevronUpIcon aria-hidden className="size-3.5" />
              ) : (
                <>
                  <span>{t("meetings.refine.editButton")}</span>
                  <ChevronDownIcon aria-hidden className="size-3.5" />
                </>
              )}
            </button>
          </div>

          <p
            data-testid={`source-action-quote-${row.draftItemKey}`}
            className="mt-2 rounded-sm border-l-2 border-line-2 bg-bg/50 px-2.5 py-1.5 text-xs text-muted"
          >
            <span className="font-medium text-text-2">{t("meetings.refine.fromNextSteps")}</span>{" "}
            &ldquo;{row.sourceActionItem}&rdquo;
          </p>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {/* Board picker across Linear, Jira and GitHub Issues */}
            <Select
              disabled={disabled}
              value={row.boardId ?? ""}
              onValueChange={(value) => {
                const board = boards.find((b) => b.boardId === value);
                if (board !== undefined) {
                  onUpdate({
                    boardId: board.boardId,
                    ...(trackerSupportsTicketType(board.trackerKind) ? {} : { type: null }),
                  });
                }
              }}
            >
              <SelectTrigger
                aria-label={t("meetings.refine.boardLabel")}
                data-testid={`board-select-${row.draftItemKey}`}
                className="h-7 w-auto min-w-[160px] bg-bg text-xs"
              >
                <SelectValue placeholder={t("meetings.refine.pickBoard")} />
              </SelectTrigger>
              <SelectContent>
                {boards.map((board) => (
                  <SelectItem key={board.boardId} value={board.boardId}>
                    <TrackerMark kind={board.trackerKind} size={14} label={false} />
                    <span>{board.name}</span>
                    {board.key === null ? null : <span className="font-mono text-xs text-faint">{board.key}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Ticket type: shown ONLY when chosen board's tracker supports types (Jira, GitHub Issues; ADR 0077) */}
            {supportsType ? (
              <Input
                value={row.type ?? ""}
                disabled={disabled}
                placeholder={t("meetings.refine.typePlaceholder")}
                aria-label={t("meetings.refine.typeLabel")}
                data-testid={`type-input-${row.draftItemKey}`}
                onChange={(event) => {
                  onUpdate({ type: event.target.value === "" ? null : event.target.value });
                }}
                className="h-7 w-[120px] bg-bg text-xs"
              />
            ) : null}

            {/* Priority picker */}
            <Select
              disabled={disabled}
              value={row.priority === null ? "__none__" : String(row.priority)}
              onValueChange={(value) => {
                const parsed =
                  value === "1" ? 1 : value === "2" ? 2 : value === "3" ? 3 : value === "4" ? 4 : null;
                onUpdate({ priority: parsed });
              }}
            >
              <SelectTrigger
                aria-label={t("meetings.refine.priorityLabel")}
                data-testid={`priority-select-${row.draftItemKey}`}
                className="h-7 w-auto min-w-[105px] bg-bg text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">{priorityOptionLabel(null)}</SelectItem>
                <SelectItem value="1">{priorityOptionLabel(1)}</SelectItem>
                <SelectItem value="2">{priorityOptionLabel(2)}</SelectItem>
                <SelectItem value="3">{priorityOptionLabel(3)}</SelectItem>
                <SelectItem value="4">{priorityOptionLabel(4)}</SelectItem>
              </SelectContent>
            </Select>

            {/* Assignee picker pre-matched from suggestedAssigneeEmail */}
            <Select
              disabled={disabled}
              value={row.assigneeMemberId ?? "__unassigned__"}
              onValueChange={(value) => {
                const member = members.find((m) => m.memberId === value);
                onUpdate({
                  assigneeMemberId: member?.memberId ?? null,
                  assigneeTrackerUserId: null,
                });
              }}
            >
              <SelectTrigger
                aria-label={t("meetings.refine.assigneeLabel")}
                data-testid={`assignee-select-${row.draftItemKey}`}
                className="h-7 w-auto min-w-[175px] bg-bg text-xs"
              >
                {chosenMember !== null ? (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span className="grid size-4 shrink-0 place-items-center rounded-full bg-sel font-mono text-[9.5px] font-semibold text-text">
                      {initialsOf(chosenMember.displayName ?? chosenMember.email ?? chosenMember.githubLogin ?? chosenMember.memberId)}
                    </span>
                    <span className="truncate text-text">{chosenMember.displayName ?? chosenMember.email ?? chosenMember.githubLogin ?? chosenMember.memberId}</span>
                    {chosenMember.email === null ? null : (
                      <span className="hidden truncate font-mono text-[11px] text-faint sm:inline">
                        {chosenMember.email}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-muted">
                    <UserIcon aria-hidden className="size-3.5" />
                    <span>{t("meetings.refine.unassigned")}</span>
                  </span>
                )}
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__unassigned__">{t("meetings.refine.unassigned")}</SelectItem>
                {members.map((member) => (
                  <SelectItem key={member.memberId} value={member.memberId}>
                    <span>{member.displayName ?? member.email ?? member.githubLogin ?? member.memberId}</span>
                    {member.email === null ? null : <span className="font-mono text-xs text-faint">{member.email}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {row.expanded ? (
            <div className="mt-3 space-y-2 border-t border-line pt-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted">
                  {t("meetings.refine.descriptionLabel")}
                </label>
                <textarea
                  value={row.description}
                  disabled={disabled}
                  rows={3}
                  onChange={(event) => {
                    onUpdate({ description: event.target.value });
                  }}
                  className="w-full rounded-md border border-control-line bg-bg px-2.5 py-2 text-sm text-text placeholder:text-faint focus-visible:border-faint disabled:opacity-60"
                />
              </div>

              <EditableBulletList
                title={t("meetings.refine.acceptanceCriteriaLabel")}
                items={row.acceptanceCriteria}
                addLabel={t("meetings.refine.addCriterion")}
                placeholder={t("meetings.refine.criterionPlaceholder")}
                disabled={disabled}
                onChange={(next) => {
                  onUpdate({ acceptanceCriteria: next });
                }}
              />

              <EditableBulletList
                title={t("meetings.refine.edgeCasesLabel")}
                items={row.edgeCases}
                addLabel={t("meetings.refine.addEdgeCase")}
                placeholder={t("meetings.refine.edgeCasePlaceholder")}
                disabled={disabled}
                onChange={(next) => {
                  onUpdate({ edgeCases: next });
                }}
              />

              <EditableBulletList
                title={t("meetings.refine.openQuestionsLabel")}
                items={row.openQuestions}
                addLabel={t("meetings.refine.addOpenQuestion")}
                placeholder={t("meetings.refine.openQuestionPlaceholder")}
                disabled={disabled}
                onChange={(next) => {
                  onUpdate({ openQuestions: next });
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export const MeetingRefineDraftContent = ({
  projectId,
  meetingNote,
  needsYou,
  rows,
  boards,
  members,
  submitting,
  applyError,
  createdSuccessCount,
  onUpdateRow,
  onApplySelected,
}: {
  readonly projectId: ProjectId;
  readonly meetingNote: MeetingDraftMeetingSummary | null;
  readonly needsYou: boolean;
  readonly rows: readonly EditableMeetingDraftRow[];
  readonly boards: readonly MeetingDraftBoardView[];
  readonly members: readonly MeetingDraftMemberView[];
  readonly submitting: boolean;
  readonly applyError: string | null;
  readonly createdSuccessCount: number | null;
  readonly onUpdateRow: (key: DraftItemKey, patch: Partial<EditableMeetingDraftRow>) => void;
  readonly onApplySelected: () => void;
}) => {
  const alreadyCreatedCount = rows.filter((r) => r.createdTicket !== null).length;
  const selectedPending = rows.filter((r) => r.createdTicket === null && r.selected);
  const selectedCount = selectedPending.length;
  const allSelectedHaveBoards = selectedPending.every((r) => r.boardId !== null);
  const trackerNames = [...new Set(boards.map((b) => trackerName[b.trackerKind]))].join(", ") || t("meetings.refine.trackerFallback");

  return (
    <div data-testid="meeting-refine-draft-review" className="pb-8 pt-4">
      {meetingNote === null ? null : (
        <div
          data-testid="meeting-refine-source-banner"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface/60 px-3.5 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <MeetingIconBox kind="meet" size="sm" />
            <p className="min-w-0 text-sm text-text-2">
              <strong className="font-semibold text-text">
                {t("meetings.refine.sourceFrom", {
                  meeting: meetingNote.title,
                  date: formatMeetingShortDay(meetingNote.meetingStartedAt),
                })}
              </strong>{" "}
              {meetingNote.attendanceTrust === "outside_attendees"
                ? t("meetings.refine.sourceOutsideCaution")
                : t("meetings.refine.sourceStandardNote")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {meetingNote.attendanceTrust === "outside_attendees" ? <OutsideAttendeesBadge /> : null}
            <Link
              href={`/projects/${projectId}/meetings/${meetingNote.id}`}
              className="inline-flex items-center gap-1 text-xs font-medium text-teal hover:underline"
            >
              {t("meetings.refine.openNote")}
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </Link>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="rounded-md border border-line bg-surface/40 px-4 py-6 text-sm text-muted">
          {t("meetings.refine.waitingForDraft")}
        </p>
      ) : (
        <div
          className={cn(
            "pl-4",
            needsYou && selectedCount > 0 ? "border-l-[length:var(--rule-needs-you)] border-amber" : "border-l-2 border-line-2",
          )}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              <strong className="font-semibold text-text">
                {plural(selectedCount, "meetings.refine.selectedCountOne", "meetings.refine.selectedCountOther")}
              </strong>
              {alreadyCreatedCount > 0 ? (
                <span>
                  {" · "}
                  {t("meetings.refine.alreadyCreatedSummary", { n: alreadyCreatedCount })}
                </span>
              ) : null}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={selectedCount > 0 ? "amber" : "outline"}
                disabled={submitting || selectedCount === 0 || !allSelectedHaveBoards}
                data-action="create-selected-tickets"
                onClick={onApplySelected}
              >
                <CheckIcon aria-hidden />
                {submitting
                  ? t("meetings.refine.creating")
                  : plural(selectedCount, "meetings.refine.createSelectedOne", "meetings.refine.createSelectedOther")}
              </Button>
            </div>
          </div>

          {createdSuccessCount !== null && createdSuccessCount > 0 ? (
            <p role="status" data-testid="meeting-draft-enqueued" className="mb-3 flex items-center gap-1.5 text-sm text-green">
              <CheckIcon aria-hidden className="size-4 shrink-0" />
              {plural(createdSuccessCount, "meetings.refine.enqueuedOne", "meetings.refine.enqueuedOther")}
            </p>
          ) : null}

          {applyError !== null ? (
            <div
              role="alert"
              data-testid="meeting-draft-partial-error"
              className="mb-3 flex flex-wrap items-center justify-between gap-2 border-l-2 border-red bg-surface/60 px-3 py-2 text-sm text-text-2"
            >
              <span className="flex items-center gap-2">
                <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-red" />
                <span>{applyError}</span>
              </span>
              {selectedCount > 0 ? (
                <button
                  type="button"
                  disabled={submitting}
                  data-action="retry-remaining-tickets"
                  onClick={onApplySelected}
                  className="text-xs font-medium text-teal hover:underline disabled:opacity-50"
                >
                  {t("meetings.refine.retryRemaining", { n: selectedCount })}
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-3">
            {rows.map((row) => (
              <ProposedTicketCard
                key={row.draftItemKey}
                row={row}
                boards={boards}
                members={members}
                disabled={submitting}
                onUpdate={(patch) => {
                  onUpdateRow(row.draftItemKey, patch);
                }}
              />
            ))}
          </div>

          <p className="mt-4 text-xs text-faint">
            {t("meetings.refine.humanGateFootnote", { trackers: trackerNames })}
          </p>
        </div>
      )}
    </div>
  );
};

export const MeetingRefineProperties = ({
  projectId,
  meetingNote,
  createdTickets,
  boards,
}: {
  readonly projectId: ProjectId;
  readonly meetingNote: MeetingDraftMeetingSummary | null;
  readonly createdTickets: readonly {
    readonly draftItemKey: DraftItemKey;
    readonly ticketKey: TicketKey | null;
    readonly ticketUrl: string | null;
  }[];
  readonly boards: readonly MeetingDraftBoardView[];
}) => {
  const trackerNames = [...new Set(boards.map((b) => trackerName[b.trackerKind]))].join(", ") || t("meetings.refine.trackerFallback");
  return (
    <div data-testid="meeting-refine-properties" className="mt-3.5 border-t border-line pt-3.5">
      {meetingNote === null ? null : (
        <PropGroup title={t("meetings.refine.panel.sourceMeeting")}>
          <PropRow label={t("meetings.list.panel.meeting")}>
            <Link
              href={`/projects/${projectId}/meetings/${meetingNote.id}`}
              className="truncate text-teal hover:underline"
            >
              {meetingNote.title}
            </Link>
          </PropRow>
          <PropRow label={t("meetings.refine.panel.date")}>
            <span className="font-mono text-xs">{formatMeetingDate(meetingNote.meetingStartedAt)}</span>
          </PropRow>
          <PropRow label={t("meetings.list.panel.attendance")}>
            {meetingNote.attendanceTrust === "outside_attendees" ? (
              <OutsideAttendeesBadge />
            ) : (
              <span className="text-text-2">{t("meetings.badges.internalOnly")}</span>
            )}
          </PropRow>
          <PropRow label={t("meetings.refine.panel.snapshot")}>
            <span className="font-mono text-xs text-muted">{MEETINGS_FOLDER}</span>
          </PropRow>
        </PropGroup>
      )}

      <PropGroup title={t("meetings.refine.panel.memoryProposals")}>
        <p className="text-xs text-muted">{t("meetings.refine.panel.memoryProposalsBody")}</p>
        <Link
          href={`/projects/${projectId}/memory/proposals`}
          className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-teal hover:underline"
        >
          {t("meetings.refine.panel.reviewInMemory")}
          <ArrowRightIcon aria-hidden className="size-3" />
        </Link>
      </PropGroup>

      <PropGroup title={t("meetings.refine.panel.onTrackers")}>
        {createdTickets.length > 0 ? (
          <div className="mb-2 space-y-1.5">
            {createdTickets.map((item) => (
              <div key={item.draftItemKey} className="flex items-center justify-between gap-2 text-xs">
                {item.ticketUrl !== null ? (
                  <a
                    href={item.ticketUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-[5px] border border-teal/35 bg-surface px-1.5 py-[1px] font-mono text-teal hover:underline"
                  >
                    {item.ticketKey ?? item.draftItemKey}
                  </a>
                ) : (
                  <span className="rounded-[5px] border border-line bg-surface px-1.5 py-[1px] font-mono text-text-2">
                    {item.ticketKey ?? item.draftItemKey}
                  </span>
                )}
                <span className="text-faint">{t("meetings.detail.createdLabel")}</span>
              </div>
            ))}
          </div>
        ) : null}
        <p className="text-xs text-faint">
          {t("meetings.refine.humanGateFootnote", { trackers: trackerNames })}
        </p>
      </PropGroup>
    </div>
  );
};

export const MeetingRefineDraftView = ({
  taskId,
  projectId,
  needsYou,
}: {
  readonly taskId: TaskId;
  readonly projectId: ProjectId;
  readonly needsYou: boolean;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const query = useQuery(trpc.refine.meetingDraft.queryOptions({ taskId }));
  const [rows, setRows] = useState<readonly EditableMeetingDraftRow[]>([]);
  const [hydratedDraftId, setHydratedDraftId] = useState<DraftId | null>(null);
  const [createdSuccessCount, setCreatedSuccessCount] = useState<number | null>(null);

  const draft = query.data?.draft ?? null;
  const boards: readonly MeetingDraftBoardView[] = query.data?.boards ?? [];
  const members: readonly MeetingDraftMemberView[] = query.data?.members ?? [];
  const defaultBoardId = query.data?.defaultBoardId ?? boards[0]?.boardId ?? null;

  useEffect(() => {
    if (draft === null) return;
    // Re-sync whenever draftId changes OR newly created tickets arrive on reload/poll.
    if (hydratedDraftId !== draft.draftId) {
      setRows(buildInitialDraftRows(draft.items, defaultBoardId));
      setHydratedDraftId(draft.draftId);
      return;
    }
    const createdByKey = new Map(
      draft.items.flatMap((item) => (item.createdTicket === null ? [] : [[item.draftItemKey, item.createdTicket] as const])),
    );
    if (createdByKey.size === 0) return;
    setRows((prev) =>
      prev.map((row) => {
        const latest = createdByKey.get(row.draftItemKey);
        if (latest === undefined || row.createdTicket !== null) return row;
        return { ...row, createdTicket: latest, selected: false, expanded: false };
      }),
    );
  }, [draft, defaultBoardId, hydratedDraftId]);

  const applyMutation = useMutation(
    trpc.refine.applyMeetingDraft.mutationOptions({
      onSuccess: (res) => {
        setCreatedSuccessCount(res.toCreate.length);
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.refine.meetingDraft.queryKey({ taskId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.meetings.pathKey() }),
        ]);
      },
    }),
  );

  if (query.isLoading) {
    return (
      <div className="space-y-3 py-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (query.error !== null) {
    return (
      <p role="alert" className="py-4 text-ui text-red">
        {errorText(query.error)}
      </p>
    );
  }

  const handleApply = () => {
    if (draft === null) return;
    setCreatedSuccessCount(null);
    const items = buildApplyMeetingDraftItems(rows, boards, defaultBoardId);
    if (items.length === 0) return;
    applyMutation.mutate({
      taskId,
      draftId: draft.draftId,
      items: items.map((item) => ({
        draftItemKey: item.draftItemKey,
        selected: item.selected,
        boardId: item.boardId,
        title: item.title,
        description: item.description,
        acceptanceCriteria: [...item.acceptanceCriteria],
        edgeCases: [...item.edgeCases],
        openQuestions: [...item.openQuestions],
        priority: item.priority,
        type: item.type,
        assigneeMemberId: item.assigneeMemberId,
        assigneeTrackerUserId: item.assigneeTrackerUserId,
      })),
    });
  };

  return (
    <MeetingRefineDraftContent
      projectId={projectId}
      meetingNote={query.data?.meetingNote ?? null}
      needsYou={needsYou}
      rows={rows}
      boards={boards}
      members={members}
      submitting={applyMutation.isPending}
      applyError={applyMutation.error === null ? null : errorText(applyMutation.error)}
      createdSuccessCount={createdSuccessCount}
      onUpdateRow={(key, patch) => {
        setRows((prev) => prev.map((r) => (r.draftItemKey === key ? { ...r, ...patch } : r)));
      }}
      onApplySelected={handleApply}
    />
  );
};
