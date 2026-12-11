"use client";

import type { AgentProfileId, AgentProfileRole, BoardId, LibraryItemId, MeetingSourceId, ProjectId } from "@ostra/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRightIcon,
  CheckIcon,
  FolderIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  VideoIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { profileDisplayName } from "@/components/agent-profiles/profile-words";
import { ProjectSettingsTabs } from "@/components/projects/settings-tabs";
import { PageFrame, PageHeading, PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dot } from "@/components/ui/status";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import type { GoogleConnectionOption } from "./meeting-import-modal";
import { describeSourceError, MeetingIconBox } from "./meeting-marks";

// Milestone 17, ticket 11 (project-meet-sources.md; F-180/c1, c2, c4, c5, c6; F-183/c2):
// Project › Settings › Google Meet: reuses M16's Google connection, links/removes/polls
// project-scoped Drive folders (resolving shortcuts) & recurring Meet codes, shows 403/404/ENDED
// error states gracefully, and configures Auto-draft tickets (off by default, skipped on Outside attendees).

export type MeetingSourceKind = "drive_folder" | "meet_space";

export type MeetingSourceRowView = {
  readonly id: MeetingSourceId;
  readonly projectId: ProjectId;
  readonly googleConnectionId: LibraryItemId;
  readonly googleConnectionName: string;
  readonly googleConnectionHealthState: string;
  readonly kind: MeetingSourceKind;
  readonly externalId: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly hasPageToken: boolean;
  readonly lastPolledAt: number | null;
  readonly lastErrorCode: string | null;
  readonly noteCount: number;
};

export type MeetBoardOption = {
  readonly id: BoardId;
  readonly name: string;
  readonly key: string | null;
};

export type MeetProfileOption = {
  readonly profileId: AgentProfileId;
  readonly name: string;
  readonly role?: AgentProfileRole;
  readonly builtIn: boolean;
};

export const GoogleConnectionBar = ({
  connections,
  orgAdmin,
}: {
  readonly connections: readonly GoogleConnectionOption[];
  readonly orgAdmin: boolean;
}) => {
  const primary = connections[0] ?? null;
  if (primary === null) {
    return (
      <div
        data-testid="meet-no-google-connection"
        className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface/60 px-4 py-3.5"
      >
        <div className="flex items-start gap-3">
          <MeetingIconBox kind="meet" size="md" className="mt-0.5" />
          <div>
            <p className="text-body font-medium text-text">{t("meetings.sources.noConnectionTitle")}</p>
            <p className="mt-0.5 text-sm text-muted">{t("meetings.sources.noConnectionBody")}</p>
          </div>
        </div>
        {orgAdmin ? (
          <Link href="/organization/skills" className="inline-flex items-center gap-1 text-ui font-medium text-teal hover:underline">
            {t("meetings.sources.manageInLibrary")}
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </Link>
        ) : null}
      </div>
    );
  }

  const healthy = primary.healthState === "connected" || primary.healthState === "healthy" || primary.healthState === "active";

  return (
    <div
      data-testid="meet-google-connection-bar"
      className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface/60 px-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-3">
        <MeetingIconBox kind="meet" size="md" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-body font-semibold text-text">{primary.name}</span>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
                healthy ? "border-green/30 bg-bg text-green" : "border-red/30 bg-bg text-red",
              )}
            >
              <Dot tone={healthy ? "green" : "red"} />
              {healthy ? t("meetings.sources.connected") : t("meetings.sources.needsReconnect")}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted">{t("meetings.sources.reusesConnection")}</p>
        </div>
      </div>
      <Link href="/organization/skills" className="inline-flex shrink-0 items-center gap-1 text-ui font-medium text-teal hover:underline">
        {t("meetings.sources.manageInLibrary")}
        <ArrowUpRightIcon aria-hidden className="size-3.5" />
      </Link>
    </div>
  );
};

export const SyncedSourcesList = ({
  sources,
  projectAdmin,
  pollingId,
  removingId,
  onPollNow,
  onRemove,
  now,
}: {
  readonly sources: readonly MeetingSourceRowView[];
  readonly projectAdmin: boolean;
  readonly pollingId: string | null;
  readonly removingId: string | null;
  readonly onPollNow: (sourceId: MeetingSourceId) => void;
  readonly onRemove: (sourceId: MeetingSourceId) => void;
  readonly now?: number;
}) => (
  <Section
    title={t("meetings.sources.syncedTitle")}
    count={sources.length}
    end={<span className="text-xs text-faint">{t("meetings.sources.shortcutsNote")}</span>}
  >
    {sources.length === 0 ? (
      <p data-testid="meet-sources-empty" className="py-3 text-sm text-muted">
        {t("meetings.sources.noSources")}
      </p>
    ) : (
      <div className="rows">
        {sources.map((src) => {
          const err = describeSourceError(src.lastErrorCode);
          const isPolling = pollingId === src.id;
          const isRemoving = removingId === src.id;
          return (
            <div
              key={src.id}
              data-meeting-source-row={src.id}
              data-source-kind={src.kind}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <MeetingIconBox kind={src.kind === "drive_folder" ? "drive" : "meet"} size="md" className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("truncate text-body font-medium text-text", src.kind === "meet_space" && "font-mono")}>
                      {src.kind === "meet_space" ? src.externalId : src.label}
                    </span>
                    <span className="rounded-[5px] border border-line bg-surface px-1.5 py-[1px] text-[11.5px] text-muted">
                      {src.kind === "drive_folder" ? t("meetings.sources.kindDriveFolder") : t("meetings.sources.kindMeetCode")}
                    </span>
                    {err === null ? null : (
                      <span
                        data-testid={`source-error-${src.id}`}
                        className={cn(
                          "rounded-[5px] border px-1.5 py-[1px] text-[11.5px] font-medium",
                          err.tone === "red"
                            ? "border-red/35 bg-surface text-red"
                            : "border-line bg-surface text-muted",
                        )}
                      >
                        {err.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {src.kind === "drive_folder"
                      ? t("meetings.sources.driveFolderMeta", {
                          count: plural(src.noteCount, "meetings.sources.notesOne", "meetings.sources.notesOther"),
                        })
                      : t("meetings.sources.meetCodeMeta", {
                          label: src.label,
                          count: plural(src.noteCount, "meetings.sources.notesOne", "meetings.sources.notesOther"),
                        })}
                  </p>
                  {err === null ? null : (
                    <p className="mt-1 text-xs text-faint">{err.detail}</p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {err === null ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                    <Dot tone={src.lastPolledAt !== null ? "green" : "grey"} />
                    {src.lastPolledAt === null
                      ? t("meetings.sources.neverPolled")
                      : t("meetings.list.polledAgo", { age: formatAge(src.lastPolledAt, now) })}
                  </span>
                ) : null}
                {projectAdmin ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isPolling || isRemoving}
                      data-action="poll-source"
                      onClick={() => {
                        onPollNow(src.id);
                      }}
                    >
                      {isPolling ? t("meetings.sources.polling") : t("meetings.sources.pollNow")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isPolling || isRemoving}
                      data-action="remove-source"
                      onClick={() => {
                        onRemove(src.id);
                      }}
                    >
                      {isRemoving ? t("meetings.sources.removing") : t("meetings.sources.remove")}
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    )}
  </Section>
);

export const AddMeetingSourceForm = ({
  connections,
  selectedConnectionId,
  onSelectConnection,
  kind,
  onKindChange,
  label,
  onLabelChange,
  externalIdOrUrl,
  onExternalIdOrUrlChange,
  submitting,
  error,
  onSubmit,
}: {
  readonly connections: readonly GoogleConnectionOption[];
  readonly selectedConnectionId: LibraryItemId | null;
  readonly onSelectConnection: (id: LibraryItemId) => void;
  readonly kind: MeetingSourceKind;
  readonly onKindChange: (kind: MeetingSourceKind) => void;
  readonly label: string;
  readonly onLabelChange: (value: string) => void;
  readonly externalIdOrUrl: string;
  readonly onExternalIdOrUrlChange: (value: string) => void;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onSubmit: () => void;
}) => (
  <form
    data-testid="add-meeting-source-form"
    onSubmit={(event) => {
      event.preventDefault();
      onSubmit();
    }}
    className="mt-3"
  >
    {connections.length > 1 ? (
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs text-muted">{t("meetings.import.connectionLabel")}</span>
        <Select
          value={selectedConnectionId ?? ""}
          onValueChange={(value) => {
            const found = connections.find((c) => c.id === value);
            if (found !== undefined) onSelectConnection(found.id);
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

    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label={t("meetings.sources.sourceKindGroup")} className="inline-flex rounded-md border border-control-line bg-surface p-0.5">
        <button
          type="button"
          aria-pressed={kind === "drive_folder"}
          data-add-kind="drive_folder"
          onClick={() => {
            onKindChange("drive_folder");
          }}
          className={cn(
            "inline-flex h-[26px] items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors",
            kind === "drive_folder" ? "bg-raise text-text" : "text-muted hover:text-text",
          )}
        >
          <FolderIcon aria-hidden className="size-3.5" />
          {t("meetings.sources.kindDriveFolder")}
        </button>
        <button
          type="button"
          aria-pressed={kind === "meet_space"}
          data-add-kind="meet_space"
          onClick={() => {
            onKindChange("meet_space");
          }}
          className={cn(
            "inline-flex h-[26px] items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors",
            kind === "meet_space" ? "bg-raise text-text" : "text-muted hover:text-text",
          )}
        >
          <VideoIcon aria-hidden className="size-3.5" />
          {t("meetings.sources.kindMeetCode")}
        </button>
      </div>

      <Input
        value={label}
        onChange={(event) => {
          onLabelChange(event.target.value);
        }}
        placeholder={
          kind === "drive_folder"
            ? t("meetings.sources.folderLabelPlaceholder")
            : t("meetings.sources.meetLabelPlaceholder")
        }
        aria-label={t("meetings.sources.labelAria")}
        className="w-[170px]"
      />

      <Input
        value={externalIdOrUrl}
        onChange={(event) => {
          onExternalIdOrUrlChange(event.target.value);
        }}
        placeholder={
          kind === "drive_folder"
            ? t("meetings.sources.folderUrlPlaceholder")
            : t("meetings.sources.meetCodePlaceholder")
        }
        aria-label={t("meetings.sources.externalIdAria")}
        className="min-w-[210px] flex-1 font-mono text-sm"
      />

      <Button
        type="submit"
        variant="primary"
        data-action="add-meeting-source"
        disabled={submitting || selectedConnectionId === null || externalIdOrUrl.trim() === ""}
      >
        {submitting ? t("meetings.sources.adding") : t("meetings.sources.addSource")}
      </Button>
    </div>

    <p className="mt-2 text-xs text-faint">{t("meetings.sources.noRootImportNote")}</p>

    {error !== null ? (
      <p role="alert" className="mt-2 text-sm text-red">
        {error}
      </p>
    ) : null}
  </form>
);

export const AutoDraftSettingsSection = ({
  enabled,
  defaultBoardId,
  refineProfileId,
  boards,
  profiles,
  projectAdmin,
  saving,
  savedNotice,
  error,
  onChange,
}: {
  readonly enabled: boolean;
  readonly defaultBoardId: BoardId | null;
  readonly refineProfileId: AgentProfileId | null;
  readonly boards: readonly MeetBoardOption[];
  readonly profiles: readonly MeetProfileOption[];
  readonly projectAdmin: boolean;
  readonly saving: boolean;
  readonly savedNotice: boolean;
  readonly error: string | null;
  readonly onChange: (next: {
    readonly meetingAutoRefine: boolean;
    readonly meetingDefaultBoardId: BoardId | null;
    readonly meetingRefineProfileId: AgentProfileId | null;
  }) => void;
}) => (
  <Section title={t("meetings.sources.autoDraftTitle")}>
    <div data-testid="auto-draft-settings" className="rounded-lg border border-line bg-surface/40 p-4">
      <div className="flex items-start gap-3">
        <Switch
          id="meeting-auto-refine-switch"
          checked={enabled}
          disabled={!projectAdmin || saving}
          aria-label={t("meetings.sources.autoDraftSwitchLabel")}
          onCheckedChange={(checked) => {
            onChange({
              meetingAutoRefine: checked,
              meetingDefaultBoardId: defaultBoardId,
              meetingRefineProfileId: refineProfileId,
            });
          }}
          className="mt-0.5"
        />
        <div className="min-w-0 flex-1">
          <label htmlFor="meeting-auto-refine-switch" className="block text-body font-medium text-text">
            {t("meetings.sources.autoDraftSwitchLabel")}
          </label>
          <p className="mt-1 text-sm text-muted">
            <strong className="font-semibold text-text-2">{t("meetings.sources.autoDraftOffDefault")}</strong>{" "}
            {t("meetings.sources.autoDraftSwitchHelp")}
          </p>
        </div>
        {savedNotice ? (
          <span role="status" className="inline-flex shrink-0 items-center gap-1 text-xs text-green">
            <CheckIcon aria-hidden className="size-3.5" />
            {t("common.saved")}
          </span>
        ) : null}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs font-medium text-muted">
            {t("meetings.sources.defaultBoardLabel")}
          </label>
          <Select
            disabled={!projectAdmin || saving}
            value={defaultBoardId ?? "__none__"}
            onValueChange={(value) => {
              const found = boards.find((b) => b.id === value);
              onChange({
                meetingAutoRefine: enabled,
                meetingDefaultBoardId: found?.id ?? null,
                meetingRefineProfileId: refineProfileId,
              });
            }}
          >
            <SelectTrigger className="mt-1 w-full bg-bg">
              <SelectValue placeholder={t("meetings.sources.noBoardOption")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{t("meetings.sources.noBoardOption")}</SelectItem>
              {boards.map((board) => (
                <SelectItem key={board.id} value={board.id}>
                  <span>{board.name}</span>
                  {board.key === null ? null : <span className="font-mono text-xs text-faint">{board.key}</span>}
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
            disabled={!projectAdmin || saving}
            value={refineProfileId ?? "__default__"}
            onValueChange={(value) => {
              const found = profiles.find((p) => p.profileId === value);
              onChange({
                meetingAutoRefine: enabled,
                meetingDefaultBoardId: defaultBoardId,
                meetingRefineProfileId: found?.profileId ?? null,
              });
            }}
          >
            <SelectTrigger className="mt-1 w-full bg-bg">
              <SelectValue placeholder={t("meetings.sources.projectDefaultProfile")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__default__">{t("meetings.sources.projectDefaultProfile")}</SelectItem>
              {profiles.map((profile) => (
                <SelectItem key={profile.profileId} value={profile.profileId}>
                  {profileDisplayName(profile)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div
        data-testid="auto-draft-outside-safeguard"
        className="mt-4 flex items-start gap-2.5 border-l-2 border-line-2 pl-3 text-sm text-muted"
      >
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-faint" />
        <p>
          <strong className="font-semibold text-text">{t("meetings.sources.outsideSkipTitle")}</strong>{" "}
          {t("meetings.sources.outsideSkipBody")}
        </p>
      </div>

      {error !== null ? (
        <p role="alert" className="mt-3 text-sm text-red">
          {error}
        </p>
      ) : null}
    </div>
  </Section>
);

export const MeetSourcesPropertiesPanel = ({
  projectName,
  pollIntervalMinutes,
  sources,
  now,
}: {
  readonly projectName: string;
  readonly pollIntervalMinutes: number;
  readonly sources: readonly MeetingSourceRowView[];
  readonly now?: number;
}) => {
  const lastPolledAt = sources.reduce<number | null>(
    (latest, src) => (src.lastPolledAt !== null && (latest === null || src.lastPolledAt > latest) ? src.lastPolledAt : latest),
    null,
  );
  const tokenCount = sources.filter((src) => src.hasPageToken).length;

  return (
    <div data-testid="meet-sources-properties">
      <PropGroup title={t("meetings.sources.panel.scheduleTitle")}>
        <PropRow label={t("meetings.sources.panel.method")}>
          <span className="inline-flex items-center gap-1.5">
            <RefreshCwIcon aria-hidden className="size-3.5 text-muted" />
            {t("meetings.sources.panel.zeroPubSub")}
          </span>
        </PropRow>
        <PropRow label={t("meetings.sources.panel.interval")}>
          {t("meetings.sources.panel.everyMinutes", { n: pollIntervalMinutes })}
        </PropRow>
        <PropRow label={t("meetings.sources.panel.lastPoll")}>
          {lastPolledAt === null ? t("meetings.sources.neverPolled") : formatAge(lastPolledAt, now)}
        </PropRow>
        <p className="mt-2 text-xs text-faint">{t("meetings.sources.panel.scheduleNote")}</p>
      </PropGroup>

      <PropGroup title={t("meetings.sources.panel.retentionTitle")}>
        <p className="text-sm text-muted">{t("meetings.sources.panel.retentionBody")}</p>
      </PropGroup>

      <PropGroup title={t("meetings.sources.panel.isolationTitle")}>
        <p className="text-sm text-muted">{t("meetings.sources.panel.isolationBody", { project: projectName })}</p>
      </PropGroup>

      <DetailsFold what={t("meetings.sources.panel.detailsSummary")}>
        <PropRow label={t("meetings.sources.panel.pageTokens")}>
          <span className="font-mono text-xs">{String(tokenCount)}</span>
        </PropRow>
        <PropRow label={t("meetings.sources.panel.scopes")}>
          <span className="truncate font-mono text-xs">{t("meetings.sources.panel.scopesList")}</span>
        </PropRow>
      </DetailsFold>
    </div>
  );
};

export const ProjectMeetSourcesView = ({ projectId }: { readonly projectId: ProjectId }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const me = useQuery(trpc.me.get.queryOptions());
  const project = useQuery(trpc.projects.get.queryOptions({ projectId }));
  const settings = useQuery(trpc.meetings.settings.get.queryOptions({ projectId }));
  const boards = useQuery(trpc.boards.get.queryOptions({ projectId }));
  const profiles = useQuery(trpc.agentProfiles.forStart.queryOptions({ projectId, kind: "refine" }));

  const projectAdmin = project.data?.role === "admin";
  const orgAdmin = me.data?.organization?.role === "admin";

  const sourcesQuery = useQuery({
    ...trpc.meetings.sources.list.queryOptions({ projectId }),
    enabled: projectAdmin,
  });

  const [kind, setKind] = useState<MeetingSourceKind>("drive_folder");
  const [chosenConnectionId, setChosenConnectionId] = useState<LibraryItemId | null>(null);
  const [label, setLabel] = useState("");
  const [externalIdOrUrl, setExternalIdOrUrl] = useState("");
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [settingsSaved, setSettingsSaved] = useState(false);

  const connections: readonly GoogleConnectionOption[] = (sourcesQuery.data?.availableGoogleConnections ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    healthState: c.healthState,
  }));
  const activeConnectionId =
    chosenConnectionId !== null && connections.some((c) => c.id === chosenConnectionId)
      ? chosenConnectionId
      : (connections[0]?.id ?? null);

  const invalidateSources = () =>
    queryClient.invalidateQueries({ queryKey: trpc.meetings.sources.list.queryKey({ projectId }) });

  const addMutation = useMutation(
    trpc.meetings.sources.add.mutationOptions({
      onSuccess: (res) => {
        setLabel("");
        setExternalIdOrUrl("");
        setStatusNotice(t("meetings.sources.addedNotice", { label: res.label }));
        void invalidateSources();
      },
    }),
  );

  const removeMutation = useMutation(
    trpc.meetings.sources.remove.mutationOptions({
      onSuccess: (res) => {
        setStatusNotice(
          res.preservedNotesCount > 0
            ? plural(res.preservedNotesCount, "meetings.sources.removedPreservedOne", "meetings.sources.removedPreservedOther")
            : t("meetings.sources.removedNotice"),
        );
        void invalidateSources();
      },
    }),
  );

  const pollMutation = useMutation(
    trpc.meetings.sources.pollNow.mutationOptions({
      onSuccess: () => {
        setStatusNotice(t("meetings.sources.pollQueuedNotice"));
        void invalidateSources();
      },
    }),
  );

  const updateSettingsMutation = useMutation(
    trpc.meetings.settings.update.mutationOptions({
      onSuccess: () => {
        setSettingsSaved(true);
        void queryClient.invalidateQueries({ queryKey: trpc.meetings.settings.get.queryKey({ projectId }) });
      },
    }),
  );

  const projectName = project.data?.name ?? "";
  const sources: readonly MeetingSourceRowView[] = sourcesQuery.data?.sources ?? [];
  const boardOptions: readonly MeetBoardOption[] = (boards.data?.boards ?? []).map((b) => ({
    id: b.id,
    name: b.name,
    key: b.key,
  }));
  const profileOptions: readonly MeetProfileOption[] = (profiles.data ?? []).map((p) => ({
    profileId: p.profileId,
    name: p.name,
    role: p.role,
    builtIn: p.builtIn,
  }));

  const handleAdd = () => {
    if (activeConnectionId === null || externalIdOrUrl.trim() === "") return;
    setStatusNotice(null);
    const trimmedUrl = externalIdOrUrl.trim();
    const resolvedLabel =
      label.trim() !== ""
        ? label.trim()
        : kind === "drive_folder"
          ? t("meetings.sources.defaultFolderLabel")
          : trimmedUrl;
    addMutation.mutate({
      projectId,
      googleConnectionId: activeConnectionId,
      kind,
      externalIdOrUrl: trimmedUrl,
      label: resolvedLabel,
    });
  };

  return (
    <PageFrame
      crumbs={[
        { label: projectName, href: `/projects/${projectId}` },
        { label: t("projectSettings.title"), href: `/projects/${projectId}/settings` },
        { label: t("projectSettings.googleMeet") },
      ]}
      properties={
        <MeetSourcesPropertiesPanel
          projectName={projectName}
          pollIntervalMinutes={settings.data?.pollIntervalMinutes ?? 5}
          sources={sources}
        />
      }
    >
      <PageHeading title={t("projectSettings.title")} />
      <ProjectSettingsTabs projectId={projectId} admin={projectAdmin} />

      <p className="max-w-[760px] text-ui text-muted">
        {t("meetings.sources.lede", { project: projectName })}
      </p>

      {statusNotice !== null ? (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-sm text-green">
          <CheckIcon aria-hidden className="size-3.5 shrink-0" />
          {statusNotice}
        </p>
      ) : null}

      {projectAdmin ? (
        <>
          <GoogleConnectionBar connections={connections} orgAdmin={orgAdmin} />

          {sourcesQuery.error !== null ? (
            <p role="alert" className="mt-3 text-ui text-red">
              {errorText(sourcesQuery.error)}
            </p>
          ) : null}

          <SyncedSourcesList
            sources={sources}
            projectAdmin={projectAdmin}
            pollingId={pollMutation.isPending ? pollMutation.variables.sourceId : null}
            removingId={removeMutation.isPending ? removeMutation.variables.sourceId : null}
            onPollNow={(sourceId) => {
              setStatusNotice(null);
              pollMutation.mutate({ projectId, sourceId });
            }}
            onRemove={(sourceId) => {
              setStatusNotice(null);
              removeMutation.mutate({ projectId, sourceId });
            }}
          />

          {pollMutation.error !== null ? (
            <p role="alert" className="mt-2 text-sm text-red">
              {errorText(pollMutation.error)}
            </p>
          ) : null}
          {removeMutation.error !== null ? (
            <p role="alert" className="mt-2 text-sm text-red">
              {errorText(removeMutation.error)}
            </p>
          ) : null}

          {connections.length > 0 ? (
            <AddMeetingSourceForm
              connections={connections}
              selectedConnectionId={activeConnectionId}
              onSelectConnection={setChosenConnectionId}
              kind={kind}
              onKindChange={setKind}
              label={label}
              onLabelChange={setLabel}
              externalIdOrUrl={externalIdOrUrl}
              onExternalIdOrUrlChange={setExternalIdOrUrl}
              submitting={addMutation.isPending}
              error={addMutation.error === null ? null : errorText(addMutation.error)}
              onSubmit={handleAdd}
            />
          ) : null}
        </>
      ) : (
        <p className="mt-4 text-sm text-muted">
          {t("meetings.sources.readOnlyNote", { project: projectName })}
        </p>
      )}

      <AutoDraftSettingsSection
        enabled={settings.data?.meetingAutoRefine ?? false}
        defaultBoardId={settings.data?.meetingDefaultBoardId ?? null}
        refineProfileId={settings.data?.meetingRefineProfileId ?? null}
        boards={boardOptions}
        profiles={profileOptions}
        projectAdmin={projectAdmin}
        saving={updateSettingsMutation.isPending}
        savedNotice={settingsSaved}
        error={updateSettingsMutation.error === null ? null : errorText(updateSettingsMutation.error)}
        onChange={(next) => {
          setSettingsSaved(false);
          updateSettingsMutation.mutate({ projectId, ...next });
        }}
      />
    </PageFrame>
  );
};
