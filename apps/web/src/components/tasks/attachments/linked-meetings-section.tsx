"use client";

import type { LinkedMeetingNoteForTask, LinkedMeetingNoteForTicket } from "@ostra/api";
import type { MeetingAttendanceTrust, MeetingNoteId, MeetingNoteSourceKind, ProjectId } from "@ostra/protocol";
import { FILES_ROOT_DIR, MEETING_FILES_FOLDER } from "@ostra/protocol";
import { PlusIcon, SearchIcon, ShieldIcon, VideoIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import {
  formatMeetingShortDay,
  GoogleMeetMark,
  MeetingIconBox,
  OutsideAttendeesBadge,
  sourceKindLabel,
} from "@/components/meetings/meeting-marks";
import { PropGroup } from "@/components/shell/page-frame";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

// Milestone 17, ticket 12 (task-meeting-context.md; F-182/c2, c3):
// 1. `LinkedMeetingNotesSection` inside "What the agent got" showing `.ostra/meetings/<slug>.md`,
//    source kind, date, `Outside attendees` badge, and untrusted-data shield note.
// 2. `TaskMeetingNotesGroup` in the Task right Properties sidebar for attaching/detaching project
//    meeting notes (never showing notes from other projects).
// 3. `TicketMeetingNotesSection` in the Inbox / Ticket properties sidebar for attaching/detaching
//    project meeting notes on a ticket.
// 4. `NewTaskMeetingPicker` on `/tasks/new` so members attach project meetings when starting a task.

export const MEETINGS_FOLDER = `${FILES_ROOT_DIR}/${MEETING_FILES_FOLDER}/`;

export type PickableProjectMeeting = {
  readonly id: MeetingNoteId;
  readonly title: string;
  readonly meetingStartedAt: number | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly sourceKind: MeetingNoteSourceKind;
};

/** Computes the deterministic workspace path `.ostra/meetings/<YYYY-MM-DD>-<slug>.md` for display. */
export const meetingNoteWorkspacePath = (note: {
  readonly id: string;
  readonly title: string;
  readonly meetingStartedAt: number | null;
}): string => {
  const datePart =
    note.meetingStartedAt === null
      ? "undated"
      : new Date(note.meetingStartedAt).toISOString().slice(0, 10);
  const slug = note.title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 60);
  const name = slug === "" ? `${datePart}-${note.id.slice(0, 8)}.md` : `${datePart}-${slug}.md`;
  return `${MEETINGS_FOLDER}${name}`;
};

const attachedViaLabel = (via: LinkedMeetingNoteForTask["attachedVia"]): string => {
  switch (via) {
    case "ticket_start":
      return t("meetings.detail.linkAuto");
    case "manual":
      return t("meetings.context.attachedLabel");
    case "refine_source":
      return t("meetings.context.refineSourceLabel");
    default:
      return via satisfies never;
  }
};

const ticketLinkSourceLabel = (source: LinkedMeetingNoteForTicket["linkSource"]): string => {
  switch (source) {
    case "auto":
      return t("meetings.detail.linkAuto");
    case "manual":
      return t("meetings.detail.linkManual");
    case "draft_created":
      return t("meetings.detail.linkDrafted");
    default:
      return source satisfies never;
  }
};

/**
 * Meeting notes section inside "What the agent got" (`task-meeting-context.png`, F-182/c3):
 * shows each linked note with `.ostra/meetings/<slug>.md`, `Outside attendees` badge, date,
 * source kind, and calm untrusted-data shield note.
 */
export const LinkedMeetingNotesSection = ({
  meetingNotes,
  projectId,
}: {
  readonly meetingNotes: readonly LinkedMeetingNoteForTask[];
  readonly projectId?: ProjectId;
}) => {
  if (meetingNotes.length === 0) return null;
  return (
    <section className="mt-3" aria-label={t("meetings.context.heading")} data-testid="linked-meetings-section">
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs font-medium text-faint">
        <VideoIcon aria-hidden className="size-3 shrink-0" />
        <span>{t("meetings.context.heading")}</span>
        <span aria-hidden>·</span>
        <span className="font-mono font-normal">
          {t("meetings.context.savedInMeetings", { n: meetingNotes.length })}
        </span>
      </p>

      <ul className="mt-1.5 flex flex-col gap-1.5" data-testid="linked-meetings-list">
        {meetingNotes.map((note) => {
          const boxPath = meetingNoteWorkspacePath(note);
          return (
            <li
              key={note.id}
              data-linked-meeting-id={note.id}
              data-attendance-trust={note.attendanceTrust}
              className="flex flex-col gap-1 rounded-[6px] border border-line bg-bg px-[9px] py-1.5 text-[13px]"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-[7px]">
                <MeetingIconBox kind="meet" size="sm" />
                {projectId === undefined ? (
                  <span className="min-w-0 truncate font-medium text-text">{note.title}</span>
                ) : (
                  <Link
                    href={`/projects/${projectId}/meetings/${note.id}`}
                    className="min-w-0 truncate font-medium text-text hover:text-teal hover:underline"
                  >
                    {note.title}
                  </Link>
                )}
                {note.attendanceTrust === "outside_attendees" ? <OutsideAttendeesBadge /> : null}
                <span className="ml-auto shrink-0 whitespace-nowrap text-[12px] text-faint">
                  {formatMeetingShortDay(note.meetingStartedAt)} · {attachedViaLabel(note.attachedVia)}
                </span>
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-[7px] pl-[31px]">
                <span
                  data-testid="linked-meeting-path"
                  className="inline-flex h-5 max-w-full items-center truncate rounded-[4px] border border-line-2 bg-surface px-1.5 font-mono text-[11.5px] text-text-2"
                >
                  {boxPath}
                </span>
                <span className="ml-auto shrink-0 whitespace-nowrap text-[12px] text-faint">
                  {sourceKindLabel(note.sourceKind)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-[1.45] text-faint" data-testid="linked-meetings-untrusted-note">
        <ShieldIcon aria-hidden className="mt-[2px] size-3 shrink-0" />
        <span>{t("meetings.context.untrustedNote")}</span>
      </p>
    </section>
  );
};

/**
 * Right Properties panel `Meeting notes` group on a Task page (`task-meeting-context.png`, F-182/c2):
 * lists attached notes with quick `×` detach and an inline `+ Attach` search picker scoped strictly
 * to the task's project.
 */
export const TaskMeetingNotesGroup = ({
  projectId,
  attached,
  available,
  busy,
  error,
  onAttach,
  onDetach,
  defaultPickerOpen = false,
}: {
  readonly projectId: ProjectId;
  readonly attached: readonly LinkedMeetingNoteForTask[];
  readonly available: readonly PickableProjectMeeting[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAttach: (meetingNoteId: MeetingNoteId) => void;
  readonly onDetach: (meetingNoteId: MeetingNoteId) => void;
  readonly defaultPickerOpen?: boolean;
}) => {
  const [pickerOpen, setPickerOpen] = useState(defaultPickerOpen);
  const [filter, setFilter] = useState("");

  if (attached.length === 0 && available.length === 0) return null;

  const attachedIds = new Set(attached.map((n) => n.id));
  const remaining = available.filter((n) => !attachedIds.has(n.id));
  const needle = filter.trim().toLowerCase();
  const filtered =
    needle === "" ? remaining : remaining.filter((n) => n.title.toLowerCase().includes(needle));

  return (
    <div className="mt-3.5 border-t border-line pt-3.5" data-testid="task-meeting-notes-group">
      <PropGroup
        title={
          <span className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              <span>{t("meetings.context.heading")}</span>
              {attached.length > 0 ? (
                <span className="font-mono text-[11.5px] font-normal text-faint">{attached.length}</span>
              ) : null}
            </span>
            {remaining.length > 0 ? (
              <button
                type="button"
                data-action="toggle-attach-meeting"
                className="inline-flex items-center gap-0.5 text-xs font-medium text-teal hover:underline"
                onClick={() => {
                  setPickerOpen((v) => !v);
                }}
              >
                <PlusIcon aria-hidden className="size-3" />
                {t("meetings.detail.attach")}
              </button>
            ) : null}
          </span>
        }
      >
        {attached.length === 0 ? (
          <p className="text-xs text-faint">{t("meetings.context.noneAttached")}</p>
        ) : (
          <div className="space-y-1.5">
            {attached.map((note) => (
              <div
                key={note.id}
                data-task-meeting-row={note.id}
                className="flex items-start justify-between gap-2 py-1"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <MeetingIconBox kind="meet" size="sm" className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/projects/${projectId}/meetings/${note.id}`}
                      className="block truncate text-[13.5px] font-medium leading-[1.3] text-text hover:text-teal hover:underline"
                    >
                      {note.title}
                    </Link>
                    <p className="mt-0.5 truncate text-[12px] text-faint">
                      {formatMeetingShortDay(note.meetingStartedAt)} ·{" "}
                      {note.attendanceTrust === "outside_attendees"
                        ? t("meetings.badges.outsideAttendees")
                        : attachedViaLabel(note.attachedVia)}
                    </p>
                  </div>
                </div>
                {note.attachedVia === "manual" ? (
                  <button
                    type="button"
                    disabled={busy}
                    data-action="detach-task-meeting"
                    data-meeting-id={note.id}
                    aria-label={t("meetings.context.detachNote", { title: note.title })}
                    onClick={() => {
                      onDetach(note.id);
                    }}
                    className="mt-0.5 rounded-sm p-0.5 text-faint hover:bg-hover hover:text-text disabled:opacity-50"
                  >
                    <XIcon aria-hidden className="size-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {pickerOpen && remaining.length > 0 ? (
          <div data-testid="task-meeting-picker" className="mt-2.5 rounded-md border border-line bg-surface/50 p-2">
            <div className="relative">
              <SearchIcon aria-hidden className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
              <Input
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                }}
                placeholder={t("meetings.context.attachPlaceholder")}
                aria-label={t("meetings.context.attachPlaceholder")}
                className="h-7 pl-7 text-xs"
              />
            </div>
            <ul className="mt-1.5 max-h-[160px] space-y-0.5 overflow-y-auto">
              {filtered.length === 0 ? (
                <li className="px-1.5 py-2 text-xs text-faint">{t("meetings.list.noMatch")}</li>
              ) : (
                filtered.map((note) => (
                  <li key={note.id}>
                    <button
                      type="button"
                      disabled={busy}
                      data-action="attach-meeting-option"
                      data-meeting-id={note.id}
                      onClick={() => {
                        onAttach(note.id);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-sm px-1.5 py-1.5 text-left text-xs text-text-2 hover:bg-sel hover:text-text disabled:opacity-50"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <GoogleMeetMark size={13} />
                        <span className="truncate">{note.title}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-faint">
                        {formatMeetingShortDay(note.meetingStartedAt)}
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
            <p className="mt-2 text-[11.5px] text-faint">{t("meetings.context.nextTurnHint")}</p>
          </div>
        ) : null}

        {error !== null ? (
          <p role="alert" className="mt-2 text-xs text-red">
            {error}
          </p>
        ) : null}
      </PropGroup>
    </div>
  );
};

/**
 * Ticket sidebar `Meeting notes` group in Project › Inbox (`F-182/c2`):
 * shows meeting notes linked to the selected ticket and lets members attach/detach project meetings.
 */
export const TicketMeetingNotesSection = ({
  projectId,
  linked,
  available,
  busy,
  onAttach,
  onDetach,
}: {
  readonly projectId: ProjectId;
  readonly linked: readonly LinkedMeetingNoteForTicket[];
  readonly available: readonly PickableProjectMeeting[];
  readonly busy: boolean;
  readonly onAttach: (meetingNoteId: MeetingNoteId) => void;
  readonly onDetach: (meetingNoteId: MeetingNoteId) => void;
}) => {
  const [open, setOpen] = useState(false);
  const linkedIds = new Set(linked.map((n) => n.id));
  const remaining = available.filter((n) => !linkedIds.has(n.id));

  if (linked.length === 0 && remaining.length === 0) return null;

  return (
    <div data-testid="ticket-meeting-notes-section">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-faint">
          {t("meetings.context.heading")}
          {linked.length > 0 ? <span className="ml-1.5 font-mono font-normal">{linked.length}</span> : null}
        </h3>
        {remaining.length > 0 ? (
          <button
            type="button"
            className="inline-flex items-center gap-0.5 text-xs font-medium text-teal hover:underline"
            onClick={() => {
              setOpen((v) => !v);
            }}
          >
            <PlusIcon aria-hidden className="size-3" />
            {t("meetings.detail.attach")}
          </button>
        ) : null}
      </div>

      {linked.length === 0 ? (
        <p className="text-xs text-faint">{t("meetings.context.noneLinkedTicket")}</p>
      ) : (
        <div className="space-y-1.5">
          {linked.map((note) => (
            <div key={note.id} className="flex items-start justify-between gap-2 text-xs">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <MeetingIconBox kind="meet" size="sm" />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/projects/${projectId}/meetings/${note.id}`}
                    className="block truncate font-medium text-text hover:text-teal hover:underline"
                  >
                    {note.title}
                  </Link>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-faint">
                    <span>{formatMeetingShortDay(note.meetingStartedAt)}</span>
                    <span>·</span>
                    <span>{ticketLinkSourceLabel(note.linkSource)}</span>
                    {note.attendanceTrust === "outside_attendees" ? <OutsideAttendeesBadge /> : null}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label={t("meetings.context.detachNote", { title: note.title })}
                onClick={() => {
                  onDetach(note.id);
                }}
                className="rounded-sm p-0.5 text-faint hover:bg-hover hover:text-text disabled:opacity-50"
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {open && remaining.length > 0 ? (
        <ul className="mt-2 max-h-[150px] space-y-0.5 overflow-y-auto rounded-md border border-line bg-surface/50 p-1.5">
          {remaining.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onAttach(note.id);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-left text-xs text-text-2 hover:bg-sel hover:text-text"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <GoogleMeetMark size={13} />
                  <span className="truncate">{note.title}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-faint">
                  {formatMeetingShortDay(note.meetingStartedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};

/**
 * New task `/tasks/new` Meeting notes picker (`google-meet-notes-states.png`, F-182/c2):
 * lets members attach project-scoped meetings directly when starting a prompt task.
 */
export const NewTaskMeetingPicker = ({
  projectName,
  available,
  selectedIds,
  disabled,
  onToggle,
  defaultOpen = false,
}: {
  readonly projectName: string;
  readonly available: readonly PickableProjectMeeting[];
  readonly selectedIds: ReadonlySet<MeetingNoteId>;
  readonly disabled: boolean;
  readonly onToggle: (id: MeetingNoteId) => void;
  readonly defaultOpen?: boolean;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const [filter, setFilter] = useState("");

  if (available.length === 0) return null;

  const selected = available.filter((n) => selectedIds.has(n.id));
  const needle = filter.trim().toLowerCase();
  const filtered =
    needle === "" ? available : available.filter((n) => n.title.toLowerCase().includes(needle));

  return (
    <div data-testid="new-task-meeting-picker" className="mt-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-xs font-medium text-text">{t("meetings.context.heading")}</span>
        <span className="text-xs text-faint">{t("meetings.context.newTaskHint")}</span>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-2.5 py-1.5">
        {selected.map((note) => (
          <span
            key={note.id}
            data-selected-meeting={note.id}
            className="inline-flex max-w-full items-center gap-1.5 rounded-[5px] border border-line-2 bg-bg px-2 py-0.5 text-xs text-text"
          >
            <GoogleMeetMark size={13} />
            <span className="truncate">{note.title}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={t("meetings.context.detachNote", { title: note.title })}
              onClick={() => {
                onToggle(note.id);
              }}
              className="rounded-sm text-faint hover:text-text"
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </span>
        ))}
        <button
          type="button"
          disabled={disabled}
          data-action="toggle-new-task-meetings"
          onClick={() => {
            setOpen((v) => !v);
          }}
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium text-teal hover:underline"
        >
          <PlusIcon aria-hidden className="size-3" />
          {t("meetings.context.attachMeetingButton")}
        </button>
      </div>

      {open ? (
        <div className="mt-2 rounded-md border border-line bg-surface/60 p-2">
          <div className="relative">
            <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
            <Input
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
              }}
              placeholder={t("meetings.context.searchProjectMeetings", { project: projectName })}
              aria-label={t("meetings.context.searchProjectMeetings", { project: projectName })}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="mt-1.5 max-h-[180px] divide-y divide-line overflow-y-auto">
            {filtered.map((note) => {
              const checked = selectedIds.has(note.id);
              return (
                <label
                  key={note.id}
                  className={cn(
                    "flex cursor-pointer items-center justify-between gap-2 px-1.5 py-2 text-xs hover:bg-hover",
                    checked && "bg-sel/60",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Checkbox
                      tone="teal"
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={() => {
                        onToggle(note.id);
                      }}
                      aria-label={note.title}
                    />
                    <span className="truncate font-medium text-text">{note.title}</span>
                    {note.attendanceTrust === "outside_attendees" ? (
                      <span className="shrink-0 text-faint">· {t("meetings.badges.outsideAttendees")}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-faint">
                    {formatMeetingShortDay(note.meetingStartedAt)}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};
