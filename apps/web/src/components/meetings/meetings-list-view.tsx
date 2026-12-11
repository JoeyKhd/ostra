"use client";

import type { MeetingAttendanceTrust, MeetingNoteId, MeetingNoteSourceKind, MeetingSourceId, ProjectId, TicketId } from "@ostra/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  FilePlus2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { PageFrame, PageHeading, PropGroup, PropRow } from "@/components/shell/page-frame";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { MeetingImportModal } from "./meeting-import-modal";
import type { GoogleConnectionOption } from "./meeting-import-modal";
import {
  attendanceTrustLabel,
  formatMeetingDate,
  formatMeetingRange,
  isPast30Days,
  MeetingIconBox,
  OutsideAttendeesBadge,
  SnapshotPreservedBadge,
  SourceKindBadge,
  sourceKindLabel,
} from "./meeting-marks";

// Milestone 17, ticket 11 (project-meetings-list.md; F-180/c2, c3, c5; F-181/c3, c4; F-182/c1, c6):
// Project › Meetings list with search, source/trust filter pills, dense hairline rows, selected-row
// properties preview panel, empty state, and Import from Google Meet modal.

export type MeetingsFilter = "all" | "gemini_notes" | "transcript" | "outside_attendees";

export type MeetingListItemView = {
  readonly id: MeetingNoteId;
  readonly projectId: ProjectId;
  readonly meetingSourceId: MeetingSourceId | null;
  readonly googleDocId: string | null;
  readonly googleDocUrl: string | null;
  readonly meetingCode: string | null;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly title: string;
  readonly meetingStartedAt: number | null;
  readonly meetingEndedAt: number | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly hasTranscript: boolean;
  readonly decisionCount: number;
  readonly actionItemCount: number;
  readonly linkedTicketCount: number;
  readonly linkedTaskCount: number;
  readonly draftTicketCount: number;
  readonly createdDraftTicketCount: number;
  readonly linkedTickets: readonly {
    readonly ticketId: TicketId;
    readonly key: string;
    readonly title: string;
    readonly linkSource: "auto" | "manual" | "draft_created";
  }[];
  readonly autoRefineTriggeredAt: number | null;
  readonly lastSyncedAt: number;
  readonly syncErrorCode: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
};

export const meetingOriginText = (note: MeetingListItemView, sourceLabelById: ReadonlyMap<string, string>): string => {
  if (note.meetingSourceId !== null) {
    const label = sourceLabelById.get(note.meetingSourceId);
    if (label !== undefined) return label;
  }
  if (note.meetingCode !== null && note.meetingCode.trim() !== "") {
    return t("meetings.list.originMeetCode", { code: note.meetingCode });
  }
  if (note.sourceKind === "pasted_doc" || note.meetingSourceId === null) {
    return t("meetings.list.originPastedDoc");
  }
  return t("meetings.list.originSynced");
};

export const filterMeetingItems = (
  notes: readonly MeetingListItemView[],
  filter: MeetingsFilter,
): readonly MeetingListItemView[] => {
  switch (filter) {
    case "all":
      return notes;
    case "gemini_notes":
      return notes.filter((n) => n.sourceKind === "gemini_notes" || n.sourceKind === "pasted_doc");
    case "transcript":
      return notes.filter((n) => n.sourceKind === "transcript");
    case "outside_attendees":
      return notes.filter((n) => n.attendanceTrust === "outside_attendees");
    default:
      return filter satisfies never;
  }
};

export const MeetingsEmptyState = ({
  projectId,
  projectName,
  onOpenImport,
}: {
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly onOpenImport: () => void;
}) => (
  <div data-testid="meetings-empty-state" className="mt-6 rounded-lg border border-line bg-surface/40 px-6 py-8">
    <MeetingIconBox kind="meet" size="lg" />
    <h2 className="mt-3 text-[16px] font-semibold text-text">
      {t("meetings.list.emptyTitle", { project: projectName })}
    </h2>
    <p className="mt-1.5 max-w-[560px] text-ui text-muted">
      {t("meetings.list.emptyBody")}
    </p>
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <Button type="button" variant="primary" data-action="open-import-empty" onClick={onOpenImport}>
        <PlusIcon aria-hidden />
        {t("meetings.list.importButton")}
      </Button>
      <Link href={`/projects/${projectId}/settings/meetings`} className={buttonVariants({ variant: "outline" })}>
        <SlidersHorizontalIcon aria-hidden />
        {t("meetings.list.configureSources")}
      </Link>
    </div>
    <p className="mt-4 text-xs text-faint">
      {t("meetings.list.emptyFootnote", { project: projectName })}
    </p>
  </div>
);

export const MeetingListRow = ({
  note,
  projectId,
  selected,
  sourceLabelById,
  now,
  onSelect,
}: {
  readonly note: MeetingListItemView;
  readonly projectId: ProjectId;
  readonly selected: boolean;
  readonly sourceLabelById: ReadonlyMap<string, string>;
  readonly now?: number;
  readonly onSelect: (id: MeetingNoteId) => void;
}) => {
  const past30 = isPast30Days(note.meetingStartedAt, now);
  const origin = meetingOriginText(note, sourceLabelById);

  let statusLine: string | null = null;
  let statusTeal = false;
  if (note.createdDraftTicketCount > 0) {
    statusLine = plural(note.createdDraftTicketCount, "meetings.list.createdOne", "meetings.list.createdOther");
  } else if (note.draftTicketCount > 0) {
    statusLine = plural(note.draftTicketCount, "meetings.list.draftsOne", "meetings.list.draftsOther");
    statusTeal = true;
  } else if (note.attendanceTrust === "outside_attendees" && note.autoRefineTriggeredAt === null) {
    statusLine = t("meetings.list.autoDraftPaused");
  } else if (past30 && note.hasTranscript) {
    statusLine = t("meetings.list.snapshotPreserved");
  }

  return (
    <div
      data-meeting-row={note.id}
      data-selected={selected ? "true" : "false"}
      onClick={() => {
        onSelect(note.id);
      }}
      className={cn(
        "group flex cursor-pointer items-start justify-between gap-4 px-3 py-3 transition-colors",
        selected ? "rounded-md bg-sel" : "hover:bg-hover",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <MeetingIconBox kind="meet" size="md" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link
              href={`/projects/${projectId}/meetings/${note.id}`}
              onClick={(event) => {
                event.stopPropagation();
              }}
              className="truncate text-body font-medium text-text hover:text-teal hover:underline"
            >
              {note.title}
            </Link>
            <SourceKindBadge kind={note.sourceKind} />
            {note.attendanceTrust === "outside_attendees" ? <OutsideAttendeesBadge /> : null}
            {past30 && note.hasTranscript ? <SnapshotPreservedBadge /> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-faint">
            {note.linkedTickets.map((ticket) => (
              <Link
                key={ticket.ticketId}
                href={`/projects/${projectId}/tickets/${ticket.ticketId}`}
                onClick={(event) => {
                  event.stopPropagation();
                }}
                className="inline-flex items-center rounded-[5px] border border-line bg-surface px-1.5 py-[1px] font-mono text-[11.5px] text-text-2 hover:border-line-2 hover:text-text"
              >
                {ticket.key}
              </Link>
            ))}
            {note.linkedTickets.length > 0 ? <span aria-hidden>·</span> : null}
            <span className="truncate">{origin}</span>
          </div>
        </div>
      </div>

      <div className="shrink-0 text-right">
        <p className="font-mono text-xs text-muted">{formatMeetingDate(note.meetingStartedAt ?? note.createdAt, now)}</p>
        {statusLine === null ? null : (
          <p className={cn("mt-0.5 text-xs", statusTeal ? "text-teal" : "text-faint")}>{statusLine}</p>
        )}
      </div>
    </div>
  );
};

export const MeetingPreviewPanel = ({
  note,
  projectId,
  projectName,
  sourceLabelById,
  startingRefine,
  onStartRefine,
}: {
  readonly note: MeetingListItemView | null;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly sourceLabelById: ReadonlyMap<string, string>;
  readonly startingRefine: boolean;
  readonly onStartRefine: (noteId: MeetingNoteId) => void;
}) => {
  if (note === null) {
    return (
      <div data-testid="meetings-preview-empty">
        <PropGroup title={t("meetings.list.panel.aboutTitle")}>
          <p className="text-sm text-muted">{t("meetings.list.panel.aboutBody", { project: projectName })}</p>
        </PropGroup>
        <PropGroup title={t("meetings.list.panel.retentionTitle")}>
          <p className="text-sm text-muted">{t("meetings.list.panel.retentionBody")}</p>
        </PropGroup>
      </div>
    );
  }

  return (
    <div data-testid="meetings-preview-panel">
      <div className="mb-4 flex items-start gap-2.5 border-b border-line pb-3.5">
        <MeetingIconBox kind="meet" size="md" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-body font-semibold text-text">{note.title}</h2>
          <p className="mt-0.5 font-mono text-xs text-faint">
            {formatMeetingRange(note.meetingStartedAt, note.meetingEndedAt)} · {sourceKindLabel(note.sourceKind)}
          </p>
        </div>
      </div>

      <PropGroup title={t("meetings.list.panel.meeting")}>
        <PropRow label={t("meetings.list.panel.attendance")}>
          {note.attendanceTrust === "internal_only" ? (
            <span className="inline-flex items-center gap-1.5 text-text">
              <Dot tone="green" />
              {attendanceTrustLabel(note.attendanceTrust)}
            </span>
          ) : note.attendanceTrust === "outside_attendees" ? (
            <OutsideAttendeesBadge />
          ) : (
            <span className="text-muted">{attendanceTrustLabel(note.attendanceTrust)}</span>
          )}
        </PropRow>
        <PropRow label={t("meetings.list.panel.source")}>
          <span className="truncate">{meetingOriginText(note, sourceLabelById)}</span>
        </PropRow>
        <PropRow label={t("meetings.list.panel.transcript")}>
          <span className="text-text-2">
            {note.hasTranscript ? t("meetings.list.panel.snapshotted") : t("meetings.list.panel.none")}
          </span>
        </PropRow>
      </PropGroup>

      <PropGroup title={t("meetings.list.panel.highlights")}>
        <PropRow label={t("meetings.list.panel.decisions")}>
          <span className="text-text-2">
            {note.decisionCount === 0
              ? t("meetings.list.panel.none")
              : plural(note.decisionCount, "meetings.list.panel.decisionOne", "meetings.list.panel.decisionOther")}
          </span>
        </PropRow>
        <PropRow label={t("meetings.list.panel.nextSteps")}>
          <span className="text-text-2">
            {note.actionItemCount === 0
              ? t("meetings.list.panel.none")
              : plural(note.actionItemCount, "meetings.list.panel.actionOne", "meetings.list.panel.actionOther")}
          </span>
        </PropRow>
        <PropRow label={t("meetings.list.panel.drafts")}>
          <span className={cn(note.draftTicketCount > 0 ? "text-teal" : "text-muted")}>
            {note.createdDraftTicketCount > 0
              ? plural(note.createdDraftTicketCount, "meetings.list.createdOne", "meetings.list.createdOther")
              : note.draftTicketCount > 0
                ? plural(note.draftTicketCount, "meetings.list.draftsOne", "meetings.list.draftsOther")
                : t("meetings.list.panel.noDrafts")}
          </span>
        </PropRow>
      </PropGroup>

      <PropGroup title={t("meetings.list.panel.linkedTickets", { n: note.linkedTicketCount })}>
        {note.linkedTickets.length === 0 ? (
          <p className="text-sm text-faint">{t("meetings.list.panel.noLinkedTickets")}</p>
        ) : (
          <div className="space-y-1.5">
            {note.linkedTickets.map((ticket) => (
              <div key={ticket.ticketId} className="flex items-center justify-between gap-2 text-sm">
                <Link
                  href={`/projects/${projectId}/tickets/${ticket.ticketId}`}
                  className="inline-flex items-center rounded-[5px] border border-line bg-surface px-1.5 py-[1px] font-mono text-xs text-text-2 hover:text-text"
                >
                  {ticket.key}
                </Link>
                <span className="text-xs text-faint">
                  {ticket.linkSource === "auto"
                    ? t("meetings.detail.linkAuto")
                    : ticket.linkSource === "draft_created"
                      ? t("meetings.detail.linkDrafted")
                      : t("meetings.detail.linkManual")}
                </span>
              </div>
            ))}
          </div>
        )}
      </PropGroup>

      <div className="mt-4 space-y-2.5">
        {/* Outline button so Import from Google Meet stays the page's sole Shell primary CTA */}
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={startingRefine}
          data-action="preview-draft-tickets"
          onClick={() => {
            onStartRefine(note.id);
          }}
        >
          <FilePlus2Icon aria-hidden />
          {startingRefine ? t("meetings.detail.startingDraft") : t("meetings.detail.draftTickets")}
        </Button>
        <Link
          href={`/projects/${projectId}/meetings/${note.id}`}
          className="flex items-center justify-center gap-1 text-ui font-medium text-teal hover:underline"
        >
          {t("meetings.list.openNote")}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
    </div>
  );
};

export const MeetingsListContent = ({
  projectId,
  projectName,
  notes,
  total,
  sourcesCount,
  sourceLabelById,
  search,
  onSearchChange,
  filter,
  onFilterChange,
  selectedId,
  onSelect,
  onOpenImport,
  loading,
  error,
  now,
}: {
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly notes: readonly MeetingListItemView[];
  readonly total: number;
  readonly sourcesCount: number;
  readonly sourceLabelById: ReadonlyMap<string, string>;
  readonly search: string;
  readonly onSearchChange: (value: string) => void;
  readonly filter: MeetingsFilter;
  readonly onFilterChange: (next: MeetingsFilter) => void;
  readonly selectedId: MeetingNoteId | null;
  readonly onSelect: (id: MeetingNoteId) => void;
  readonly onOpenImport: () => void;
  readonly loading: boolean;
  readonly error: string | null;
  readonly now?: number;
}) => {
  const visible = filterMeetingItems(notes, filter);
  const filters: readonly { readonly id: MeetingsFilter; readonly label: string }[] = [
    { id: "all", label: t("meetings.list.filterAll") },
    { id: "gemini_notes", label: t("meetings.sourceKind.gemini_notes") },
    { id: "transcript", label: t("meetings.sourceKind.transcript") },
    { id: "outside_attendees", label: t("meetings.badges.outsideAttendees") },
  ];

  const isEmptyProject = !loading && error === null && total === 0 && search.trim() === "" && filter === "all";

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeading
          title={t("meetings.list.title")}
          lede={t("meetings.list.lede", { project: projectName })}
        />
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          <Link href={`/projects/${projectId}/settings/meetings`} className={buttonVariants({ variant: "outline" })}>
            <SlidersHorizontalIcon aria-hidden />
            {t("meetings.list.sourcesButton")}
            {sourcesCount > 0 ? <span className="font-mono text-xs text-faint">{sourcesCount}</span> : null}
          </Link>
          <Button type="button" variant="primary" data-action="open-import-modal" onClick={onOpenImport}>
            <PlusIcon aria-hidden />
            {t("meetings.list.importButton")}
          </Button>
        </div>
      </div>

      {isEmptyProject ? (
        <MeetingsEmptyState projectId={projectId} projectName={projectName} onOpenImport={onOpenImport} />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] max-w-[280px] flex-1">
              <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
              <Input
                value={search}
                onChange={(event) => {
                  onSearchChange(event.target.value);
                }}
                placeholder={t("meetings.list.searchPlaceholder")}
                aria-label={t("meetings.list.searchPlaceholder")}
                className="pl-8"
              />
            </div>

            <div role="group" aria-label={t("meetings.list.filtersLabel")} className="flex flex-wrap items-center gap-1">
              {filters.map((item) => {
                const active = filter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    data-meetings-filter={item.id}
                    onClick={() => {
                      onFilterChange(item.id);
                    }}
                    className={cn(
                      "h-[28px] rounded-md px-2.5 text-sm font-medium transition-colors",
                      active
                        ? "border border-line-2 bg-sel text-text"
                        : "border border-transparent text-muted hover:bg-hover hover:text-text",
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <span className="ml-auto font-mono text-xs text-faint">
              {plural(visible.length, "meetings.list.countOne", "meetings.list.countOther")}
            </span>
          </div>

          {error !== null ? (
            <p role="alert" className="mt-4 text-ui text-red">
              {error}
            </p>
          ) : loading ? (
            <div className="mt-4 space-y-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : visible.length === 0 ? (
            <p className="mt-6 rounded-md border border-line bg-surface/40 px-4 py-6 text-center text-sm text-muted">
              {t("meetings.list.noMatch")}
            </p>
          ) : (
            <div className="rows mt-4">
              {visible.map((note) => (
                <MeetingListRow
                  key={note.id}
                  note={note}
                  projectId={projectId}
                  selected={note.id === selectedId}
                  sourceLabelById={sourceLabelById}
                  {...(now === undefined ? {} : { now })}
                  onSelect={onSelect}
                />
              ))}
            </div>
          )}

          <div
            data-testid="meetings-memory-separation-note"
            className="mt-5 flex items-start gap-2.5 border-l-2 border-line-2 pl-3 text-sm text-muted"
          >
            <ShieldCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-faint" />
            <p>
              <strong className="font-semibold text-text">{t("meetings.list.memorySeparationTitle")}</strong>{" "}
              {t("meetings.list.memorySeparationBody")}{" "}
              <Link href={`/projects/${projectId}/memory`} className="text-teal hover:underline">
                {t("shell.memory")}
              </Link>
              .
            </p>
          </div>
        </>
      )}
    </div>
  );
};

export const MeetingsListView = ({ projectId }: { readonly projectId: ProjectId }) => {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MeetingsFilter>("all");
  const [selectedId, setSelectedId] = useState<MeetingNoteId | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const project = useQuery(trpc.projects.get.queryOptions({ projectId }));
  const isAdmin = project.data?.role === "admin";
  const sources = useQuery({
    ...trpc.meetings.sources.list.queryOptions({ projectId }),
    enabled: isAdmin,
  });

  const notesQuery = useQuery(
    trpc.meetings.notes.list.queryOptions({
      projectId,
      ...(search.trim() === "" ? {} : { query: search.trim() }),
      ...(filter === "outside_attendees" ? { attendanceTrust: "outside_attendees" as const } : {}),
      limit: 50,
    }),
  );

  const pollNowMutation = useMutation(
    trpc.meetings.sources.pollNow.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.meetings.pathKey() });
      },
    }),
  );

  const startRefineMutation = useMutation(
    trpc.meetings.notes.startRefine.mutationOptions({
      onSuccess: (result) => {
        router.push(`/tasks/${result.taskId}`);
      },
    }),
  );

  const projectName = project.data?.name ?? "";
  const notes: readonly MeetingListItemView[] = notesQuery.data?.notes ?? [];
  const visible = filterMeetingItems(notes, filter);
  const selectedNote = visible.find((n) => n.id === selectedId) ?? visible[0] ?? null;

  const sourceList = sources.data?.sources ?? [];
  const sourceLabelById = new Map<string, string>(
    sourceList.map((s) => [
      s.id,
      s.kind === "drive_folder"
        ? t("meetings.list.originDriveFolder", { label: s.label })
        : t("meetings.list.originMeetCode", { code: s.externalId }),
    ]),
  );

  const lastPolledAt = sourceList.reduce<number | null>(
    (latest, src) => (src.lastPolledAt !== null && (latest === null || src.lastPolledAt > latest) ? src.lastPolledAt : latest),
    null,
  );
  const firstEnabledSource = sourceList.find((s) => s.enabled) ?? null;

  const connections: readonly GoogleConnectionOption[] = (sources.data?.availableGoogleConnections ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    healthState: c.healthState,
  }));

  return (
    <PageFrame
      crumbs={[
        { label: projectName, href: `/projects/${projectId}` },
        { label: t("meetings.list.title") },
      ]}
      actions={
        <div className="flex items-center gap-2.5">
          {lastPolledAt === null ? null : (
            <span className="hidden text-xs text-faint sm:inline">
              {t("meetings.list.polledAgo", { age: formatAge(lastPolledAt) })}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={notesQuery.isFetching || pollNowMutation.isPending}
            onClick={() => {
              if (isAdmin && firstEnabledSource !== null) {
                pollNowMutation.mutate({ projectId, sourceId: firstEnabledSource.id });
              }
              void notesQuery.refetch();
            }}
          >
            <RefreshCwIcon aria-hidden className={cn(notesQuery.isFetching && "animate-spin")} />
            {t("meetings.list.syncNow")}
          </Button>
        </div>
      }
      properties={
        <MeetingPreviewPanel
          note={selectedNote}
          projectId={projectId}
          projectName={projectName}
          sourceLabelById={sourceLabelById}
          startingRefine={startRefineMutation.isPending}
          onStartRefine={(noteId) => {
            startRefineMutation.mutate({ projectId, meetingNoteId: noteId });
          }}
        />
      }
    >
      <MeetingsListContent
        projectId={projectId}
        projectName={projectName}
        notes={notes}
        total={notesQuery.data?.total ?? 0}
        sourcesCount={sourceList.length}
        sourceLabelById={sourceLabelById}
        search={search}
        onSearchChange={setSearch}
        filter={filter}
        onFilterChange={setFilter}
        selectedId={selectedNote?.id ?? null}
        onSelect={setSelectedId}
        onOpenImport={() => {
          setImportOpen(true);
        }}
        loading={notesQuery.isLoading}
        error={notesQuery.error === null ? null : errorText(notesQuery.error)}
      />

      {startRefineMutation.error !== null ? (
        <p role="alert" className="mt-3 text-sm text-red">
          {errorText(startRefineMutation.error)}
        </p>
      ) : null}

      <MeetingImportModal
        open={importOpen}
        onOpenChange={setImportOpen}
        projectId={projectId}
        projectName={projectName}
        connections={connections}
        onImported={(noteId) => {
          if (noteId !== null) {
            router.push(`/projects/${projectId}/meetings/${noteId}`);
          }
        }}
      />
    </PageFrame>
  );
};
