"use client";

import type { LibraryItemId, MeetingNoteId, ProjectId } from "@ostra/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarIcon, InfoIcon, Link2Icon, SearchIcon, XIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { formatMeetingDate, formatMeetingDuration, MeetingIconBox } from "./meeting-marks";

// Milestone 17, ticket 11 (meeting-import-modal.md; F-180/c3, c5):
// Centered 620px modal over dimmed Project › Meetings list with two tabs:
// - `Recent meetings`: reads `meetings.notes.listRecent` (read-only, nothing imported until checked)
// - `Paste Doc URL or Meet code`: instant import via `meetings.notes.importByUrl` (incl. non-conference Docs)

export type ImportModalTab = "recent" | "paste";

export type RecentConferenceItem = {
  readonly conferenceRecordName: string;
  readonly spaceName: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly expireTime: string | null;
  readonly alreadyImported: boolean;
  readonly meetingNoteId: MeetingNoteId | null;
};

export type GoogleConnectionOption = {
  readonly id: LibraryItemId;
  readonly name: string;
  readonly healthState: string;
};

const parseIsoMs = (iso: string | null): number | null => {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/** Extracts a short readable label from a Google Meet conference/space name for picker rows. */
export const conferenceDisplayLabel = (item: RecentConferenceItem): string => {
  if (item.spaceName !== null && item.spaceName.trim() !== "") {
    return item.spaceName.replace(/^spaces\//, "");
  }
  return item.conferenceRecordName.replace(/^conferenceRecords\//, "");
};

export const RecentMeetingsTab = ({
  projectName,
  connectionName,
  conferences,
  loading,
  error,
  filter,
  onFilterChange,
  selectedNames,
  onToggleSelect,
}: {
  readonly projectName: string;
  readonly connectionName: string | null;
  readonly conferences: readonly RecentConferenceItem[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: string;
  readonly onFilterChange: (value: string) => void;
  readonly selectedNames: ReadonlySet<string>;
  readonly onToggleSelect: (conferenceRecordName: string) => void;
}) => {
  const needle = filter.trim().toLowerCase();
  const visible =
    needle === ""
      ? conferences
      : conferences.filter((item) => {
          const label = conferenceDisplayLabel(item).toLowerCase();
          const start = item.startTime?.toLowerCase() ?? "";
          return label.includes(needle) || item.conferenceRecordName.toLowerCase().includes(needle) || start.includes(needle);
        });

  return (
    <div data-testid="import-tab-recent" className="mt-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-1">
          <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={filter}
            onChange={(event) => {
              onFilterChange(event.target.value);
            }}
            placeholder={t("meetings.import.filterRecent")}
            aria-label={t("meetings.import.filterRecent")}
            className="pl-8"
          />
        </div>
        {connectionName === null ? null : (
          <span className="shrink-0 truncate text-xs text-faint">{connectionName}</span>
        )}
      </div>

      {error !== null ? (
        <p role="alert" className="mt-3 rounded-md border border-line bg-surface px-3 py-2 text-sm text-red">
          {error}
        </p>
      ) : loading ? (
        <p className="mt-4 py-6 text-center text-sm text-muted">{t("meetings.import.loadingRecent")}</p>
      ) : visible.length === 0 ? (
        <p className="mt-4 rounded-md border border-line bg-surface px-4 py-6 text-center text-sm text-muted">
          {conferences.length === 0 ? t("meetings.import.noRecent") : t("meetings.import.noRecentMatch")}
        </p>
      ) : (
        <div className="mt-3 max-h-[290px] overflow-y-auto rounded-md border border-line bg-bg/50">
          {visible.map((item) => {
            const startMs = parseIsoMs(item.startTime);
            const endMs = parseIsoMs(item.endTime);
            const duration = formatMeetingDuration(startMs, endMs);
            const inProgress = endMs === null;
            const disabled = item.alreadyImported || inProgress;
            const checked = selectedNames.has(item.conferenceRecordName);
            const title = conferenceDisplayLabel(item);
            return (
              <label
                key={item.conferenceRecordName}
                data-conference-row={item.conferenceRecordName}
                className={cn(
                  "flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0",
                  disabled ? "cursor-default opacity-60" : "cursor-pointer hover:bg-hover",
                  checked && !disabled && "bg-sel/70",
                )}
              >
                <Checkbox
                  tone="teal"
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={() => {
                    if (!disabled) onToggleSelect(item.conferenceRecordName);
                  }}
                  aria-label={t("meetings.import.selectConference", { name: title })}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-ui font-medium text-text">{title}</span>
                    {inProgress ? (
                      <span className="rounded-[5px] border border-line bg-surface px-1.5 py-[1px] text-[11px] text-faint">
                        {t("meetings.import.generatingNotes")}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-faint">
                    {formatMeetingDate(startMs)}
                    {duration === null ? "" : ` · ${duration}`}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted">
                  {item.alreadyImported
                    ? t("meetings.import.alreadyImported")
                    : inProgress
                      ? t("meetings.import.tryShortly")
                      : t("meetings.import.ready")}
                </span>
              </label>
            );
          })}
        </div>
      )}

      <p className="mt-3 flex items-start gap-2 rounded-md border border-line bg-surface/60 px-3 py-2 text-xs text-muted">
        <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint" />
        <span>{t("meetings.import.snapshotReassurance", { project: projectName })}</span>
      </p>
    </div>
  );
};

export const PasteDocUrlTab = ({
  urlOrMeetCode,
  onUrlOrMeetCodeChange,
  error,
}: {
  readonly urlOrMeetCode: string;
  readonly onUrlOrMeetCodeChange: (value: string) => void;
  readonly error: string | null;
}) => (
  <div data-testid="import-tab-paste" className="mt-4">
    <div className="flex items-baseline justify-between gap-2">
      <label htmlFor="meeting-import-url" className="text-sm font-medium text-text">
        {t("meetings.import.pasteLabel")}
      </label>
      <span className="font-mono text-xs text-faint">{t("meetings.import.pasteExample")}</span>
    </div>
    <Input
      id="meeting-import-url"
      value={urlOrMeetCode}
      onChange={(event) => {
        onUrlOrMeetCodeChange(event.target.value);
      }}
      placeholder={t("meetings.import.pastePlaceholder")}
      className="mt-1.5 font-mono text-sm"
    />
    <p className="mt-2.5 flex items-start gap-2 rounded-md border border-line bg-surface/60 px-3 py-2 text-xs text-muted">
      <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint" />
      <span>{t("meetings.import.pasteHint")}</span>
    </p>
    {error !== null ? (
      <p role="alert" className="mt-2.5 text-sm text-red">
        {error}
      </p>
    ) : null}
  </div>
);

export const MeetingImportModal = ({
  open,
  onOpenChange,
  projectId,
  projectName,
  initialTab = "recent",
  connections,
  onImported,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly initialTab?: ImportModalTab;
  readonly connections: readonly GoogleConnectionOption[];
  readonly onImported?: (noteId: MeetingNoteId | null, count: number) => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ImportModalTab>(initialTab);
  const [chosenConnectionId, setChosenConnectionId] = useState<LibraryItemId | null>(null);
  const [filter, setFilter] = useState("");
  const [selectedNames, setSelectedNames] = useState<ReadonlySet<string>>(() => new Set());
  const [urlOrMeetCode, setUrlOrMeetCode] = useState("");
  const [partialError, setPartialError] = useState<string | null>(null);

  const activeConnectionId =
    chosenConnectionId !== null && connections.some((c) => c.id === chosenConnectionId)
      ? chosenConnectionId
      : (connections[0]?.id ?? null);
  const activeConnection = connections.find((c) => c.id === activeConnectionId) ?? null;

  const recentQuery = useQuery(
    trpc.meetings.notes.listRecent.queryOptions(
      open && tab === "recent" && activeConnectionId !== null
        ? { projectId, googleConnectionId: activeConnectionId, days: 30 }
        : skipToken,
    ),
  );

  const importRecentMutation = useMutation(
    trpc.meetings.notes.importRecent.mutationOptions({
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: trpc.meetings.notes.list.queryKey({ projectId }) });
        void queryClient.invalidateQueries({ queryKey: trpc.meetings.pathKey() });
        if (result.failed.length > 0) {
          setPartialError(
            t("meetings.import.partialFailure", {
              imported: result.imported.length,
              failed: result.failed.length,
            }),
          );
          if (result.imported.length > 0) {
            onImported?.(result.imported[0]?.meetingNoteId ?? null, result.imported.length);
          }
          return;
        }
        setSelectedNames(new Set());
        setPartialError(null);
        onOpenChange(false);
        onImported?.(result.imported.length === 1 ? (result.imported[0]?.meetingNoteId ?? null) : null, result.imported.length);
      },
    }),
  );

  const importByUrlMutation = useMutation(
    trpc.meetings.notes.importByUrl.mutationOptions({
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: trpc.meetings.pathKey() });
        setUrlOrMeetCode("");
        setPartialError(null);
        onOpenChange(false);
        onImported?.(result.meetingNoteId, 1);
      },
    }),
  );

  const busy = importRecentMutation.isPending || importByUrlMutation.isPending;

  const toggleSelect = (name: string) => {
    setSelectedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleImportRecent = () => {
    if (selectedNames.size === 0 || activeConnectionId === null) return;
    setPartialError(null);
    importRecentMutation.mutate({
      projectId,
      conferenceRecordNames: [...selectedNames],
      googleConnectionId: activeConnectionId,
    });
  };

  const handleImportByUrl = () => {
    const trimmed = urlOrMeetCode.trim();
    if (trimmed === "") return;
    setPartialError(null);
    importByUrlMutation.mutate({
      projectId,
      urlOrMeetCode: trimmed,
      ...(activeConnectionId === null ? {} : { googleConnectionId: activeConnectionId }),
    });
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setPartialError(null);
          importRecentMutation.reset();
          importByUrlMutation.reset();
        }
        onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-(--scrim)" />
        <Dialog.Content
          data-testid="meeting-import-modal"
          className="fixed left-1/2 top-1/2 z-50 w-[min(620px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line-2 bg-raise p-5 shadow-(--shadow-pop) focus:outline-none"
        >
          <div className="flex items-start gap-3">
            <MeetingIconBox kind="meet" size="md" className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-[16.5px] font-semibold text-text">
                {t("meetings.import.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-sm text-muted">
                {t("meetings.import.subtitle", { project: projectName })}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label={t("common.close")}
              className="rounded-sm p-1 text-faint hover:bg-hover hover:text-text"
            >
              <XIcon aria-hidden className="size-4" />
            </Dialog.Close>
          </div>

          {connections.length > 1 ? (
            <div className="mt-3 flex items-center gap-2">
              <span className="text-xs text-muted">{t("meetings.import.connectionLabel")}</span>
              <Select
                value={activeConnectionId ?? ""}
                onValueChange={(value) => {
                  const found = connections.find((c) => c.id === value);
                  if (found !== undefined) setChosenConnectionId(found.id);
                }}
              >
                <SelectTrigger className="h-7 w-[240px] text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {connections.map((conn) => (
                    <SelectItem key={conn.id} value={conn.id}>
                      {conn.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div role="tablist" aria-label={t("meetings.import.tabsLabel")} className="mt-4 grid grid-cols-2 rounded-md border border-line bg-surface p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "recent"}
              data-import-tab="recent"
              onClick={() => {
                setTab("recent");
              }}
              className={cn(
                "flex h-8 items-center justify-center gap-1.5 rounded-[5px] text-sm font-medium transition-colors",
                tab === "recent" ? "bg-raise text-text shadow-xs" : "text-muted hover:text-text",
              )}
            >
              <CalendarIcon aria-hidden className="size-3.5" />
              {t("meetings.import.tabRecent")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "paste"}
              data-import-tab="paste"
              onClick={() => {
                setTab("paste");
              }}
              className={cn(
                "flex h-8 items-center justify-center gap-1.5 rounded-[5px] text-sm font-medium transition-colors",
                tab === "paste" ? "bg-raise text-text shadow-xs" : "text-muted hover:text-text",
              )}
            >
              <Link2Icon aria-hidden className="size-3.5" />
              {t("meetings.import.tabPaste")}
            </button>
          </div>

          {connections.length === 0 ? (
            <p className="mt-4 rounded-md border border-line bg-surface px-4 py-5 text-sm text-muted">
              {t("meetings.import.noGoogleConnection")}
            </p>
          ) : tab === "recent" ? (
            <RecentMeetingsTab
              projectName={projectName}
              connectionName={activeConnection?.name ?? null}
              conferences={recentQuery.data?.conferences ?? []}
              loading={recentQuery.isLoading}
              error={recentQuery.error === null ? null : errorText(recentQuery.error)}
              filter={filter}
              onFilterChange={setFilter}
              selectedNames={selectedNames}
              onToggleSelect={toggleSelect}
            />
          ) : (
            <PasteDocUrlTab
              urlOrMeetCode={urlOrMeetCode}
              onUrlOrMeetCodeChange={setUrlOrMeetCode}
              error={importByUrlMutation.error === null ? null : errorText(importByUrlMutation.error)}
            />
          )}

          {partialError !== null ? (
            <p role="alert" className="mt-3 text-sm text-red">
              {partialError}
            </p>
          ) : null}

          {importRecentMutation.error !== null ? (
            <p role="alert" className="mt-3 text-sm text-red">
              {errorText(importRecentMutation.error)}
            </p>
          ) : null}

          <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4">
            <span className="text-xs text-faint">
              {tab === "recent"
                ? selectedNames.size === 0
                  ? t("meetings.import.noneSelected")
                  : plural(selectedNames.size, "meetings.import.selectedOne", "meetings.import.selectedOther")
                : activeConnection === null
                  ? ""
                  : t("meetings.import.readVia", { connection: activeConnection.name })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  onOpenChange(false);
                }}
              >
                {t("common.cancel")}
              </Button>
              {tab === "recent" ? (
                <Button
                  type="button"
                  variant="primary"
                  data-action="import-recent-meetings"
                  disabled={busy || selectedNames.size === 0 || connections.length === 0}
                  onClick={handleImportRecent}
                >
                  {importRecentMutation.isPending
                    ? t("meetings.import.importing")
                    : selectedNames.size === 0
                      ? t("meetings.import.importCtaEmpty")
                      : plural(selectedNames.size, "meetings.import.importOne", "meetings.import.importOther")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  data-action="import-by-url"
                  disabled={busy || urlOrMeetCode.trim() === "" || connections.length === 0}
                  onClick={handleImportByUrl}
                >
                  {importByUrlMutation.isPending ? t("meetings.import.importing") : t("meetings.import.importSingleCta")}
                </Button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
