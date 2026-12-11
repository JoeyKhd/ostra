"use client";

import type { SlackInstallationId, SlackProjectChannelId } from "@ostra/protocol";
import { CheckIcon, GlobeIcon, HashIcon, InfoIcon, LoaderCircleIcon, LockIcon } from "lucide-react";
import Link from "next/link";
import { AlertDialog as Dialog } from "radix-ui";
import { useState } from "react";

import { shortDate } from "@/components/account/notification-words";
import { PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { SlackMark } from "@/components/slack/slack-mark";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { plural, t } from "@/lib/messages";

// Milestone 15, ticket 10 (project-slack-channels.md; F-169/c1, c3, Q399): presentational
// components for Project › Settings › Slack channels — bound channels list, channel picker,
// open-project private-channel refusal, restricted-project confirmation modal, usage guide,
// and right properties panel.

export type BoundSlackChannelView = {
  readonly channelId: SlackProjectChannelId;
  readonly installationId: SlackInstallationId;
  readonly workspaceName: string | null;
  readonly slackChannelId: string;
  readonly channelName: string;
  readonly isPrivate: boolean;
  readonly privateAccessConfirmedAt: number | null;
  readonly createdAt: number;
};

export type AvailableSlackChannelView = {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
  readonly isExtShared: boolean;
  readonly isMember: boolean;
  readonly boundToThisProject: boolean;
  readonly boundToOtherProject: boolean;
};

export type ActiveSlackWorkspaceSummary = {
  readonly id: SlackInstallationId;
  readonly teamName: string | null;
  readonly state: "active" | "pending" | "failed" | "revoked";
  readonly historyReplies: boolean;
};

const workspaceName = (name: string | null): string =>
  name !== null && name.trim().length > 0 ? name : t("slack.unnamedWorkspace");

export const NoWorkspaceEmptyState = ({ organization, orgAdmin }: { readonly organization: string; readonly orgAdmin: boolean }) => (
  <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line-2 bg-surface px-5 py-4" data-testid="project-slack-no-workspace">
    <div className="flex min-w-0 items-start gap-3">
      <SlackMark size={22} className="mt-0.5" />
      <div className="min-w-0">
        <p className="text-[14.5px] font-medium text-text">{t("projectSlack.noWorkspaceTitle", { organization })}</p>
        <p className="mt-0.5 text-ui text-muted">{t("projectSlack.noWorkspaceBody")}</p>
      </div>
    </div>
    {orgAdmin ? (
      <Link href="/organization/slack" className={buttonVariants({ variant: "outline" })}>
        {t("projectSlack.openOrgSlack")}
      </Link>
    ) : null}
  </div>
);

export type BoundChannelsListProps = {
  readonly projectName: string;
  readonly channels: readonly BoundSlackChannelView[];
  readonly projectAdmin: boolean;
  readonly unbindingId: string | null;
  readonly onUnbind: (channel: BoundSlackChannelView) => void;
};

export const BoundChannelsList = ({ projectName, channels, projectAdmin, unbindingId, onUnbind }: BoundChannelsListProps) => (
  <Section title={t("projectSlack.boundChannels")} count={channels.length} className="mt-5 max-w-[780px]">
    {channels.length === 0 ? (
      <p className="flex min-h-10 items-center border-y border-line text-ui text-faint" data-testid="bound-channels-empty">
        {t("projectSlack.noneBound", { project: projectName })}
      </p>
    ) : (
      <div className="divide-y divide-line border-y border-line" data-testid="bound-channels-list">
        {channels.map((channel) => {
          const busy = unbindingId === channel.channelId;
          const ws = workspaceName(channel.workspaceName);
          return (
            <div
              key={channel.channelId}
              data-bound-channel={channel.slackChannelId}
              data-private={channel.isPrivate ? "true" : "false"}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
            >
              <div className="flex min-w-[170px] items-center gap-2.5">
                <SlackMark size={17} />
                {channel.isPrivate ? (
                  <LockIcon aria-hidden className="size-[13px] shrink-0 text-faint" />
                ) : (
                  <HashIcon aria-hidden className="size-[13px] shrink-0 text-faint" />
                )}
                <span className="truncate font-mono text-ui font-medium text-text">{channel.channelName}</span>
              </div>

              <span className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-sm border border-line-2 px-2 text-xs text-muted">
                {channel.isPrivate ? (
                  <>
                    <LockIcon aria-hidden className="size-3 text-faint" />
                    {t("projectSlack.badgePrivate")}
                  </>
                ) : (
                  <>
                    <GlobeIcon aria-hidden className="size-3 text-faint" />
                    {t("projectSlack.badgePublic")}
                  </>
                )}
              </span>

              <span className="min-w-0 flex-1 truncate text-xs text-muted">
                {channel.isPrivate && channel.privateAccessConfirmedAt !== null
                  ? t("projectSlack.boundPrivateConfirmed", { workspace: ws })
                  : t("projectSlack.boundOn", { workspace: ws, date: shortDate(channel.createdAt) })}
              </span>

              {projectAdmin ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  disabled={busy}
                  data-action="unbind-channel"
                  onClick={() => { onUnbind(channel); }}
                >
                  {busy ? t("projectSlack.unbinding") : t("projectSlack.unbind")}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    )}
  </Section>
);

export type BindChannelPickerProps = {
  readonly projectName: string;
  readonly projectId: string;
  readonly projectAccess: "open" | "restricted";
  readonly workspaces: readonly ActiveSlackWorkspaceSummary[];
  readonly selectedWorkspaceId: SlackInstallationId | null;
  readonly onSelectWorkspace: (id: SlackInstallationId) => void;
  readonly available: readonly AvailableSlackChannelView[] | undefined;
  readonly loadingAvailable: boolean;
  readonly availableError: string | null;
  readonly selectedChannelId: string;
  readonly onSelectChannel: (channelId: string) => void;
  readonly binding: boolean;
  readonly bindError: string | null;
  readonly onBind: (channel: AvailableSlackChannelView) => void;
};

export const BindChannelPicker = ({
  projectName,
  projectId,
  projectAccess,
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  available,
  loadingAvailable,
  availableError,
  selectedChannelId,
  onSelectChannel,
  binding,
  bindError,
  onBind,
}: BindChannelPickerProps) => {
  const restricted = projectAccess === "restricted";
  const selectedChannel = available?.find((channel) => channel.id === selectedChannelId) ?? null;
  const privateBlocked = selectedChannel !== null && selectedChannel.isPrivate && !restricted;
  const alreadyBound = selectedChannel !== null && (selectedChannel.boundToThisProject || selectedChannel.boundToOtherProject);
  const canSubmit = selectedChannel !== null && !privateBlocked && !alreadyBound && !binding;
  const hasPrivateInList = available?.some((channel) => channel.isPrivate) ?? false;

  return (
    <Section title={t("projectSlack.bindTitle")} note={t("projectSlack.bindNote")} className="mt-7 max-w-[780px]">
      {!restricted ? (
        <div
          className="mb-3.5 rounded-lg border border-line-2 bg-surface px-4 py-3 text-ui"
          data-testid="open-project-private-notice"
        >
          <p className="flex items-start gap-2 text-text">
            <LockIcon aria-hidden className="mt-0.5 size-[14px] shrink-0 text-faint" />
            <span>
              <strong className="font-medium">{t("projectSlack.openProjectPrivateBanner", { project: projectName })}</strong>{" "}
              <span className="text-muted">{t("projectSlack.openProjectPrivateReason")}</span>
            </span>
          </p>
          {hasPrivateInList ? (
            <p className="mt-1.5 pl-6 text-xs text-faint">
              <Link href={`/projects/${projectId}/settings/access`} className="text-teal hover:underline">
                {t("projectSlack.openProjectPrivateHint")}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <Select
          value={selectedWorkspaceId ?? ""}
          onValueChange={(value) => {
            const match = workspaces.find((ws) => ws.id === value);
            if (match !== undefined) onSelectWorkspace(match.id);
          }}
        >
          <SelectTrigger className="w-full sm:w-[220px]" aria-label={t("projectSlack.selectWorkspace")} data-testid="slack-workspace-select">
            <span className="flex min-w-0 items-center gap-2">
              <SlackMark size={15} />
              <SelectValue placeholder={t("projectSlack.selectWorkspace")} />
            </span>
          </SelectTrigger>
          <SelectContent>
            {workspaces.map((ws) => (
              <SelectItem key={ws.id} value={ws.id}>
                {workspaceName(ws.teamName)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={selectedChannelId}
          disabled={loadingAvailable || available === undefined || available.length === 0}
          onValueChange={onSelectChannel}
        >
          <SelectTrigger className="w-full sm:flex-1" aria-label={t("projectSlack.selectChannel")} data-testid="slack-channel-select">
            <SelectValue
              placeholder={
                loadingAvailable
                  ? t("projectSlack.loadingChannels")
                  : available?.length === 0
                    ? t("projectSlack.noChannelsAvailable")
                    : t("projectSlack.selectChannel")
              }
            />
          </SelectTrigger>
          <SelectContent>
            {(available ?? []).map((channel) => {
              const disabledPrivate = channel.isPrivate && !restricted;
              const isBound = channel.boundToThisProject || channel.boundToOtherProject;
              const disabled = disabledPrivate || isBound;
              const tag = isBound
                ? t("projectSlack.channelAlreadyBoundTag")
                : channel.isPrivate
                  ? restricted
                    ? t("projectSlack.channelPrivateConfirmTag")
                    : t("projectSlack.channelPrivateDisabledTag")
                  : t("projectSlack.channelPublicTag");
              return (
                <SelectItem
                  key={channel.id}
                  value={channel.id}
                  disabled={disabled}
                  data-channel-option={channel.id}
                  data-channel-private={channel.isPrivate ? "true" : "false"}
                >
                  <span className="flex w-full min-w-0 items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
                      {channel.isPrivate ? (
                        <LockIcon aria-hidden className="size-3 shrink-0 text-faint" />
                      ) : (
                        <HashIcon aria-hidden className="size-3 shrink-0 text-faint" />
                      )}
                      <span className="truncate">{channel.name}</span>
                    </span>
                    <span className="shrink-0 text-xs text-faint">{tag}</span>
                  </span>
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>

        <Button
          variant="primary"
          className="w-full shrink-0 sm:w-auto"
          disabled={!canSubmit}
          data-action="bind-slack-channel"
          onClick={() => {
            if (selectedChannel !== null) onBind(selectedChannel);
          }}
        >
          {binding ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
          {binding ? t("projectSlack.binding") : t("projectSlack.bindAction")}
        </Button>
      </div>

      {availableError !== null ? (
        <p role="alert" className="mt-2.5 text-xs text-red">
          {availableError}
        </p>
      ) : null}

      {bindError !== null ? (
        <p role="alert" className="mt-2.5 text-xs text-red" data-testid="bind-channel-error">
          {bindError}
        </p>
      ) : null}
    </Section>
  );
};

export type PrivateChannelConfirmModalProps = {
  readonly channel: AvailableSlackChannelView | null;
  readonly projectName: string;
  readonly memberCount: number | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
};

/**
 * Restricted-project confirmation modal for binding a private Slack channel (Q399, F-169/c3,
 * project-slack-channels-modal.png): requires an explicit teal checkbox tick before saving.
 */
export const PrivateChannelConfirmModal = ({
  channel,
  projectName,
  memberCount,
  busy,
  error,
  onOpenChange,
  onConfirm,
}: PrivateChannelConfirmModalProps) => {
  const [confirmed, setConfirmed] = useState(false);

  const handleOpenChange = (open: boolean) => {
    if (!open) setConfirmed(false);
    onOpenChange(open);
  };

  const name = channel?.name ?? "";
  const body =
    memberCount === null
      ? t("projectSlack.privateModal.bodyNoCount", { channel: name, project: projectName })
      : t("projectSlack.privateModal.bodyWithCount", { channel: name, project: projectName, n: memberCount });
  const checkboxLabel =
    memberCount === null
      ? t("projectSlack.privateModal.confirmNoCount", { channel: name, project: projectName })
      : t("projectSlack.privateModal.confirmWithCount", { channel: name, project: projectName, n: memberCount });

  return (
    <Dialog.Root open={channel !== null} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-(--scrim)" />
        <Dialog.Content
          data-testid="private-channel-confirm-modal"
          className="fixed left-1/2 top-1/2 z-50 w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line-2 bg-raise p-5 shadow-(--shadow-pop) focus:outline-none"
        >
          <Dialog.Title className="text-[16.5px] font-semibold text-text">
            {t("projectSlack.privateModal.title", { channel: name })}
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-ui leading-5 text-muted">
            {body}
          </Dialog.Description>

          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-md border border-line-2 bg-surface px-3.5 py-3 text-ui text-text">
            <Checkbox
              className="mt-0.5 size-4 shrink-0"
              checked={confirmed}
              disabled={busy}
              data-testid="private-channel-confirm-checkbox"
              onCheckedChange={(state) => { setConfirmed(state === true); }}
            />
            <span className="leading-5">{checkboxLabel}</span>
          </label>

          {error !== null ? (
            <p role="alert" className="mt-3 text-xs text-red">
              {error}
            </p>
          ) : null}

          <div className="mt-5 flex justify-end gap-2">
            <Dialog.Cancel className={buttonVariants()} disabled={busy}>
              {t("projectSlack.privateModal.cancel")}
            </Dialog.Cancel>
            <Button
              variant="primary"
              disabled={!confirmed || busy}
              data-action="confirm-bind-private-channel"
              onClick={onConfirm}
            >
              {busy ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
              {busy ? t("projectSlack.binding") : t("projectSlack.privateModal.confirmAction")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export const ProjectSlackGuide = ({
  projectName,
  workspace,
}: {
  readonly projectName: string;
  readonly workspace: ActiveSlackWorkspaceSummary | null;
}) => (
  <Section title={t("projectSlack.guideTitle")} className="mt-8 max-w-[780px]">
    <dl className="space-y-2.5 text-ui">
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-baseline sm:gap-4">
        <dt>
          <code className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-mono text-xs text-text">
            {t("projectSlack.guideMentionCode")}
          </code>
        </dt>
        <dd className="text-muted">{t("projectSlack.guideMentionDesc", { project: projectName })}</dd>
      </div>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-baseline sm:gap-4">
        <dt>
          <code className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-mono text-xs text-text">
            {t("projectSlack.guideRefineCode")}
          </code>
        </dt>
        <dd className="text-muted">{t("projectSlack.guideRefineDesc")}</dd>
      </div>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-baseline sm:gap-4">
        <dt className="font-medium text-text">{t("projectSlack.guideReplyTitle")}</dt>
        <dd className="text-muted">{t("projectSlack.guideReplyDesc")}</dd>
      </div>
      <div className="grid grid-cols-1 gap-1 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-baseline sm:gap-4">
        <dt>
          <code className="rounded-sm border border-line bg-surface px-1.5 py-0.5 font-mono text-xs text-text">
            {t("projectSlack.guideDmCode")}
          </code>
        </dt>
        <dd className="text-muted">{t("projectSlack.guideDmDesc")}</dd>
      </div>
    </dl>

    {workspace !== null ? (
      workspace.historyReplies ? (
        <p className="mt-4 flex items-start gap-2 text-xs text-muted" data-testid="slack-history-active">
          <CheckIcon aria-hidden className="mt-0.5 size-[14px] shrink-0 text-green" />
          <span>{t("projectSlack.unmentionedActive", { workspace: workspaceName(workspace.teamName) })}</span>
        </p>
      ) : (
        <p className="mt-4 flex items-start gap-2 rounded-md border border-line-2 bg-surface px-3.5 py-2.5 text-xs text-muted" data-testid="slack-history-inactive">
          <InfoIcon aria-hidden className="mt-0.5 size-[14px] shrink-0 text-faint" />
          <span>
            <strong className="font-medium text-text">{t("projectSlack.unmentionedInactiveTitle")}</strong>{" "}
            {t("projectSlack.unmentionedInactiveBody", { workspace: workspaceName(workspace.teamName) })}
          </span>
        </p>
      )
    ) : null}
  </Section>
);

export const ProjectSlackPropertiesPanel = ({
  projectName,
  projectAccess,
  memberCount,
  workspaces,
}: {
  readonly projectName: string;
  readonly projectAccess: "open" | "restricted";
  readonly memberCount: number | null;
  readonly workspaces: readonly ActiveSlackWorkspaceSummary[];
}) => {
  const restricted = projectAccess === "restricted";
  return (
    <div className="text-[12.5px]">
      <PropGroup title={t("projectSlack.panel.projectAccess")}>
        <PropRow label={t("projectSlack.panel.access")} labelWidth={96}>
          <span className="inline-flex items-center gap-1.5">
            {restricted ? <LockIcon aria-hidden className="size-3.5 text-faint" /> : <GlobeIcon aria-hidden className="size-3.5 text-faint" />}
            {restricted ? t("projectSlack.panel.restricted") : t("projectSlack.panel.open")}
          </span>
        </PropRow>
        {memberCount !== null ? (
          <PropRow label={t("projectSlack.panel.members")} labelWidth={96}>
            <span className="font-mono">
              {plural(memberCount, "projectSlack.panel.membersOne", "projectSlack.panel.membersOther")}
            </span>
          </PropRow>
        ) : null}
        <p className="mt-1.5 text-xs leading-[18px] text-muted">
          {restricted
            ? t("projectSlack.panel.restrictedHint", { project: projectName })
            : t("projectSlack.panel.openHint")}
        </p>
      </PropGroup>

      {workspaces.length > 0 ? (
        <PropGroup title={`${t("projectSlack.panel.connectedWorkspaces")} ${String(workspaces.length)}`}>
          <ul className="space-y-1.5">
            {workspaces.map((ws) => (
              <li key={ws.id} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <SlackMark size={14} />
                  <span className="truncate text-text">{workspaceName(ws.teamName)}</span>
                </span>
                <Status tone={ws.state === "active" ? "green" : "grey"} className="shrink-0 text-xs">
                  {ws.state === "active" ? t("slack.statusConnected") : t("slack.statusReconnecting")}
                </Status>
              </li>
            ))}
          </ul>
        </PropGroup>
      ) : null}

      <PropGroup title={t("projectSlack.panel.whoCanAct")}>
        <p className="text-xs leading-[18px] text-muted">
          {t("projectSlack.panel.whoCanActBody", { project: projectName })}
        </p>
      </PropGroup>

      <PropGroup title={t("projectSlack.panel.privacy")}>
        <p className="text-xs leading-[18px] text-muted">{t("projectSlack.panel.privacyBody")}</p>
      </PropGroup>
    </div>
  );
};
