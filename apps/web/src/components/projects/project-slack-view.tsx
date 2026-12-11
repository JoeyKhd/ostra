"use client";

import type { ProjectId, SlackInstallationId } from "@ostra/protocol";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import {
  BindChannelPicker,
  BoundChannelsList,
  NoWorkspaceEmptyState,
  PrivateChannelConfirmModal,
  ProjectSlackGuide,
  ProjectSlackPropertiesPanel,
} from "./project-slack-channels";
import type { ActiveSlackWorkspaceSummary, AvailableSlackChannelView } from "./project-slack-channels";
import { ProjectSettingsTabs } from "./settings-tabs";

// Milestone 15, ticket 10 (project-slack-channels.md; F-169/c1, c3): Project › Settings › Slack
// channels wired to `slack.installations.list`, `slack.channels.list`, `slack.channels.available`,
// `slack.channels.bind` and `slack.channels.unbind`.

export const ProjectSlackView = ({ projectId }: { readonly projectId: ProjectId }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const me = useQuery(trpc.me.get.queryOptions());
  const project = useQuery(trpc.projects.get.queryOptions({ projectId }));
  const access = useQuery(trpc.projects.access.queryOptions({ projectId }));
  const installations = useQuery(trpc.slack.installations.list.queryOptions());
  const bound = useQuery(trpc.slack.channels.list.queryOptions({ projectId }));

  const projectAdmin = project.data?.role === "admin";
  const orgAdmin = me.data?.organization?.role === "admin";
  const activeWorkspaces: readonly ActiveSlackWorkspaceSummary[] = (installations.data?.installations ?? [])
    .filter((row) => row.state === "active")
    .map((row) => ({
      id: row.id,
      teamName: row.teamName,
      state: row.state,
      historyReplies: row.historyReplies,
    }));

  const [chosenWorkspaceId, setChosenWorkspaceId] = useState<SlackInstallationId | null>(null);
  const selectedWorkspaceId =
    chosenWorkspaceId !== null && activeWorkspaces.some((ws) => ws.id === chosenWorkspaceId)
      ? chosenWorkspaceId
      : (activeWorkspaces[0]?.id ?? null);
  const selectedWorkspace = activeWorkspaces.find((ws) => ws.id === selectedWorkspaceId) ?? null;

  const [selectedChannelId, setSelectedChannelId] = useState("");
  const [confirmPrivateChannel, setConfirmPrivateChannel] = useState<AvailableSlackChannelView | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const available = useQuery(
    trpc.slack.channels.available.queryOptions(
      projectAdmin && selectedWorkspaceId !== null ? { projectId, installationId: selectedWorkspaceId } : skipToken,
    ),
  );

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.slack.channels.list.queryKey({ projectId }) }),
      ...(selectedWorkspaceId === null
        ? []
        : [queryClient.invalidateQueries({ queryKey: trpc.slack.channels.available.queryKey({ projectId, installationId: selectedWorkspaceId }) })]),
    ]);

  const bindMutation = useMutation(
    trpc.slack.channels.bind.mutationOptions({
      onSuccess: (result) => {
        setConfirmPrivateChannel(null);
        setSelectedChannelId("");
        setStatusNotice(t("projectSlack.boundNotice", { channel: result.channelName, project: projectName }));
        void invalidate();
      },
    }),
  );

  const unbindMutation = useMutation(
    trpc.slack.channels.unbind.mutationOptions({
      onSuccess: (_result, variables) => {
        const prev = bound.data?.channels.find((channel) => channel.channelId === variables.channelId);
        if (prev !== undefined) {
          setStatusNotice(t("projectSlack.unboundNotice", { channel: prev.channelName }));
        }
        void invalidate();
      },
    }),
  );

  const projectName = project.data?.name ?? "";
  const orgName = me.data?.organization?.name ?? t("shell.organization");
  const projectAccess = bound.data?.projectAccess ?? project.data?.access ?? "open";
  const memberCount = access.data === undefined ? null : access.data.members.length;

  const performBind = (channel: AvailableSlackChannelView, confirmPrivateAccess?: boolean) => {
    if (selectedWorkspaceId === null) return;
    setStatusNotice(null);
    bindMutation.mutate({
      projectId,
      installationId: selectedWorkspaceId,
      slackChannelId: channel.id,
      channelName: channel.name,
      isPrivate: channel.isPrivate,
      ...(confirmPrivateAccess === true ? { confirmPrivateAccess: true } : {}),
    });
  };

  return (
    <PageFrame
      crumbs={[
        { label: projectName, href: `/projects/${projectId}` },
        { label: t("projectSettings.title"), href: `/projects/${projectId}/settings` },
        { label: t("projectSettings.slackChannels") },
      ]}
      properties={
        <ProjectSlackPropertiesPanel
          projectName={projectName}
          projectAccess={projectAccess}
          memberCount={memberCount}
          workspaces={activeWorkspaces}
        />
      }
    >
      <PageHeading title={t("projectSettings.title")} />
      <ProjectSettingsTabs projectId={projectId} admin={projectAdmin} />

      <p className="max-w-[760px] text-ui text-muted">{t("projectSlack.lede", { project: projectName })}</p>

      {statusNotice !== null ? (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[12.5px] text-green">
          <CheckIcon aria-hidden className="size-[14px] shrink-0" />
          {statusNotice}
        </p>
      ) : null}

      {bound.error !== null ? (
        <p role="alert" className="mt-3 text-ui text-red">
          {errorText(bound.error)}
        </p>
      ) : null}

      {installations.isSuccess && activeWorkspaces.length === 0 ? (
        <NoWorkspaceEmptyState organization={orgName} orgAdmin={orgAdmin} />
      ) : null}

      {bound.isSuccess ? (
        <BoundChannelsList
          projectName={projectName}
          channels={bound.data.channels}
          projectAdmin={projectAdmin}
          unbindingId={unbindMutation.isPending ? unbindMutation.variables.channelId : null}
          onUnbind={(channel) => {
            setStatusNotice(null);
            unbindMutation.mutate({ projectId, channelId: channel.channelId });
          }}
        />
      ) : null}

      {unbindMutation.error !== null ? (
        <p role="alert" className="mt-2 text-xs text-red">
          {errorText(unbindMutation.error)}
        </p>
      ) : null}

      {projectAdmin && activeWorkspaces.length > 0 ? (
        <BindChannelPicker
          projectName={projectName}
          projectId={projectId}
          projectAccess={projectAccess}
          workspaces={activeWorkspaces}
          selectedWorkspaceId={selectedWorkspaceId}
          onSelectWorkspace={(id) => {
            setChosenWorkspaceId(id);
            setSelectedChannelId("");
            bindMutation.reset();
          }}
          available={available.data?.channels}
          loadingAvailable={available.isLoading}
          availableError={available.error === null ? null : errorText(available.error)}
          selectedChannelId={selectedChannelId}
          onSelectChannel={(id) => {
            setSelectedChannelId(id);
            bindMutation.reset();
          }}
          binding={bindMutation.isPending}
          bindError={bindMutation.error === null ? null : errorText(bindMutation.error)}
          onBind={(channel) => {
            bindMutation.reset();
            if (channel.isPrivate && projectAccess === "restricted") {
              setConfirmPrivateChannel(channel);
              return;
            }
            performBind(channel);
          }}
        />
      ) : !projectAdmin && activeWorkspaces.length > 0 ? (
        <p className="mt-5 text-xs text-faint">{t("projectSlack.readOnlyNote", { project: projectName })}</p>
      ) : null}

      <ProjectSlackGuide projectName={projectName} workspace={selectedWorkspace} />

      <PrivateChannelConfirmModal
        channel={confirmPrivateChannel}
        projectName={projectName}
        memberCount={memberCount}
        busy={bindMutation.isPending}
        error={bindMutation.error === null ? null : errorText(bindMutation.error)}
        onOpenChange={(open) => {
          if (!open) setConfirmPrivateChannel(null);
        }}
        onConfirm={() => {
          if (confirmPrivateChannel === null) return;
          performBind(confirmPrivateChannel, true);
        }}
      />
    </PageFrame>
  );
};
