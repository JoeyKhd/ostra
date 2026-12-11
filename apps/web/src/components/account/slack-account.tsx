"use client";

import type { SlackInstallationId, SlackLinkId } from "@ostra/protocol";
import { ArrowLeftRightIcon, CheckCircle2Icon, CheckIcon, ExternalLinkIcon, KeyRoundIcon, LoaderCircleIcon, ShieldIcon, XCircleIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { roleText } from "@/components/account/account-words";
import { shortDate } from "@/components/account/notification-words";
import { PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { SlackMark } from "@/components/slack/slack-mark";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Status } from "@/components/ui/status";
import { t } from "@/lib/messages";

// Milestone 15, ticket 09 (account-slack.md; F-168/c2, c3, F-057/c5): Account › Slack workspace
// link list, private-URL one-time hand-off box, unlink confirmation, properties panel, and
// `/account/slack/link?state=…` signed-in confirmation card.

export type SlackWorkspaceLinkView = {
  readonly installationId: SlackInstallationId;
  readonly teamId: string | null;
  readonly teamName: string | null;
  readonly transport: "socket_mode" | "http";
  readonly link: {
    readonly linkId: SlackLinkId;
    readonly slackUserId: string;
    readonly slackDisplayName: string | null;
    readonly linkedAt: number;
  } | null;
  readonly emailMatch: {
    readonly slackUserId: string;
    readonly checkedAt: number;
  } | null;
  readonly dmReachable: boolean;
};

export type SlackHandOffView = {
  readonly installationId: SlackInstallationId;
  readonly workspaceName: string;
  readonly state: string;
  readonly confirmUrl: string;
  readonly expiresAt: number;
};

export const formatCountdown = (expiresAt: number, now: number): string | null => {
  const remainingSec = Math.floor((expiresAt - now) / 1000);
  if (remainingSec <= 0) return null;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

export const slackHandleOf = (link: NonNullable<SlackWorkspaceLinkView["link"]>): string => {
  const raw = link.slackDisplayName?.trim();
  if (raw === undefined || raw.length === 0) return link.slackUserId;
  return raw.startsWith("@") ? raw : `@${raw}`;
};

const workspaceLabel = (workspace: Pick<SlackWorkspaceLinkView, "teamName">): string =>
  workspace.teamName !== null && workspace.teamName.trim().length > 0 ? workspace.teamName : t("slack.unnamedWorkspace");

export type AccountSlackWorkspacesProps = {
  readonly workspaces: readonly SlackWorkspaceLinkView[];
  readonly email: string | null;
  readonly admin: boolean;
  readonly handOff: SlackHandOffView | null;
  readonly now: number;
  readonly creatingForId: string | null;
  readonly unlinkedWorkspace: string | null;
  readonly error: string | null;
  readonly onCreateHandOff: (workspace: SlackWorkspaceLinkView) => void;
  readonly onRequestUnlink: (workspace: SlackWorkspaceLinkView) => void;
};

export const AccountSlackWorkspaces = ({
  workspaces,
  email,
  admin,
  handOff,
  now,
  creatingForId,
  unlinkedWorkspace,
  error,
  onCreateHandOff,
  onRequestUnlink,
}: AccountSlackWorkspacesProps) => {
  if (workspaces.length === 0) {
    return (
      <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line-2 bg-surface px-5 py-4" data-testid="account-slack-empty">
        <div className="flex min-w-0 items-start gap-3">
          <SlackMark size={22} className="mt-0.5" />
          <div className="min-w-0">
            <p className="text-[14.5px] font-medium text-text">{t("accountSlack.emptyTitle")}</p>
            <p className="mt-0.5 text-ui text-muted">{t("accountSlack.emptyBody")}</p>
          </div>
        </div>
        {admin ? (
          <Link href="/organization/slack" className={buttonVariants({ variant: "outline" })}>
            {t("accountSlack.openOrgSlack")}
          </Link>
        ) : null}
      </div>
    );
  }

  const countdown = handOff === null ? null : formatCountdown(handOff.expiresAt, now);
  const handOffCommand = handOff === null ? "" : `link ${handOff.state}`;

  return (
    <Section title={t("accountSlack.workspaces")} count={workspaces.length} note={t("accountSlack.workspacesNote")} className="mt-6 max-w-[760px]">
      <div className="divide-y divide-line border-y border-line">
        {workspaces.map((workspace) => {
          const name = workspaceLabel(workspace);
          const link = workspace.link;
          const busy = creatingForId === workspace.installationId;
          return (
            <div
              key={workspace.installationId}
              data-slack-workspace={workspace.installationId}
              data-linked={link !== null ? "true" : "false"}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
            >
              <SlackMark size={18} />
              <div className="min-w-[160px] flex-1">
                <p className="truncate text-ui font-medium text-text">{name}</p>
                <p className="truncate font-mono text-xs text-faint">{workspace.teamId ?? "—"}</p>
              </div>
              <div className="min-w-0 flex-[1.6]">
                {link !== null ? (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
                    <Status tone="green" className="text-text">
                      {t("accountSlack.linkedAs", { handle: slackHandleOf(link) })}
                    </Status>
                    <span className="font-mono text-xs text-faint">
                      · {t("accountSlack.linkedMeta", { userId: link.slackUserId, date: shortDate(link.linkedAt) })}
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
                    <Status tone="grey" className="text-muted">
                      {t("accountSlack.notLinked")}
                    </Status>
                    {workspace.emailMatch !== null && email !== null ? (
                      <span className="text-xs text-faint">· {t("accountSlack.emailFallbackNote", { email })}</span>
                    ) : null}
                  </div>
                )}
              </div>
              <div className="ml-auto shrink-0">
                {link !== null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { onRequestUnlink(workspace); }}
                    data-action="unlink-slack"
                  >
                    {t("accountSlack.unlink")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => { onCreateHandOff(workspace); }}
                    data-action="link-slack"
                  >
                    {busy ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
                    {busy ? t("accountSlack.generating") : t("accountSlack.linkAccount")}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {handOff !== null ? (
        <div className="mt-4 rounded-lg border border-line-2 bg-surface p-4" data-testid="slack-hand-off-box">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-ui font-medium text-text">
              <KeyRoundIcon aria-hidden className="size-[15px] text-faint" />
              {t("accountSlack.handOffTitle", { workspace: handOff.workspaceName })}
            </p>
            <span className="font-mono text-xs text-faint">
              {countdown === null ? t("accountSlack.expired") : t("accountSlack.expiresIn", { time: countdown })}
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-[18px] text-muted">{t("accountSlack.handOffHelp")}</p>
          <div className="mt-3 flex h-10 min-w-0 items-center gap-2 rounded-md border border-line-2 bg-bg px-3.5">
            <code id="slack-handoff-code" className="min-w-0 flex-1 truncate font-mono text-xs text-text">
              {handOffCommand}
            </code>
            <CopyButton text={handOffCommand} selectId="slack-handoff-code" />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <Link
              href={`/account/slack/link?state=${encodeURIComponent(handOff.state)}`}
              className="inline-flex items-center gap-1.5 text-xs text-teal hover:underline"
              data-action="open-slack-confirm"
            >
              {t("accountSlack.openConfirmLink")}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </Link>
          </div>
        </div>
      ) : null}

      {unlinkedWorkspace !== null ? (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[12.5px] text-muted">
          <CheckIcon aria-hidden className="size-[14px] text-green" />
          {t("accountSlack.unlinkedNotice", { workspace: unlinkedWorkspace })}
        </p>
      ) : null}

      {error !== null ? (
        <p role="alert" className="mt-3 text-[12.5px] text-red">
          {error}
        </p>
      ) : null}

      <p className="mt-4 flex items-start gap-2 text-xs leading-[18px] text-faint">
        <ShieldIcon aria-hidden className="mt-0.5 size-[14px] shrink-0" />
        <span>{t("accountSlack.footnote")}</span>
      </p>
    </Section>
  );
};

export type AccountSlackPanelProps = {
  readonly me: { readonly name: string; readonly email: string | null; readonly role: "admin" | "member"; readonly organization: string };
  readonly workspaces: readonly SlackWorkspaceLinkView[];
};

export const AccountSlackPanel = ({ me, workspaces }: AccountSlackPanelProps) => {
  const linked = workspaces.filter((workspace) => workspace.link !== null);
  const firstLinked = linked[0];
  const anyEmailFallback = workspaces.some((workspace) => workspace.emailMatch !== null);

  return (
    <div className="text-[12.5px]">
      <PropGroup title={t("accountSlack.panel.you")}>
        <PropRow label={t("accountSlack.panel.name")} labelWidth={96}>
          <span className="truncate">{me.name}</span>
        </PropRow>
        <PropRow label={t("accountSlack.panel.email")} labelWidth={96}>
          <span className="truncate font-mono">{me.email ?? "—"}</span>
        </PropRow>
        <PropRow label={t("accountSlack.panel.role")} labelWidth={96}>
          <span className="truncate">{roleText(me.role, me.organization)}</span>
        </PropRow>
      </PropGroup>

      <PropGroup title={t("accountSlack.panel.access")}>
        <PropRow label={t("accountSlack.panel.canActIn")} labelWidth={96}>
          <span className="truncate">
            {linked.length === 0
              ? t("accountSlack.panel.noneYet")
              : linked.map((workspace) => workspaceLabel(workspace)).join(", ")}
          </span>
        </PropRow>
        {firstLinked?.link !== null && firstLinked?.link !== undefined ? (
          <>
            <PropRow label={t("accountSlack.panel.linkedUser")} labelWidth={96}>
              <span className="truncate font-mono">{slackHandleOf(firstLinked.link)}</span>
            </PropRow>
            <PropRow label={t("accountSlack.panel.linkedOn")} labelWidth={96}>
              <span className="font-mono">{shortDate(firstLinked.link.linkedAt)}</span>
            </PropRow>
          </>
        ) : null}
        <PropRow label={t("accountSlack.panel.dmFallback")} labelWidth={96}>
          {anyEmailFallback ? (
            <span className="inline-flex items-center gap-1 text-text">
              <CheckIcon aria-hidden className="size-3 text-green" />
              {t("accountSlack.panel.confirmedEmail")}
            </span>
          ) : (
            <span className="text-faint">{t("accountSlack.panel.noFallback")}</span>
          )}
        </PropRow>
      </PropGroup>

      <PropGroup title={t("accountSlack.panel.dmsTitle")}>
        <p className="text-xs leading-[18px] text-muted">
          {t("accountSlack.panel.dmsBody")}{" "}
          <Link href="/account/notifications" className="text-teal hover:underline">
            {t("shell.account")} › {t("shell.notifications")}
          </Link>
          .
        </p>
      </PropGroup>
    </div>
  );
};

export const UnlinkSlackDialog = ({
  workspace,
  busy,
  error,
  onOpenChange,
  onConfirm,
}: {
  readonly workspace: SlackWorkspaceLinkView | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) => (
  <AlertDialog open={workspace !== null} onOpenChange={onOpenChange}>
    <AlertDialogContent
      title={t("accountSlack.unlinkTitle", { workspace: workspace === null ? "" : workspaceLabel(workspace) })}
      body={t("accountSlack.unlinkBody", { workspace: workspace === null ? "" : workspaceLabel(workspace) })}
      cancel={t("common.cancel")}
      action={t("accountSlack.unlink")}
      onAction={onConfirm}
      pending={{ busy, label: t("accountSlack.unlinking"), error }}
    />
  </AlertDialog>
);

export type SlackLinkConfirmCardProps = {
  readonly stateParam: string | null;
  readonly memberName: string;
  readonly memberEmail: string | null;
  readonly confirming: boolean;
  readonly confirmed: { readonly slackUserId: string } | null;
  readonly error: string | null;
  readonly onConfirm: (input: { readonly state: string; readonly slackUserId?: string; readonly slackDisplayName?: string }) => void;
};

export const SlackLinkConfirmCard = ({
  stateParam,
  memberName,
  memberEmail,
  confirming,
  confirmed,
  error,
  onConfirm,
}: SlackLinkConfirmCardProps) => {
  const [slackUserId, setSlackUserId] = useState("");
  const [slackDisplayName, setSlackDisplayName] = useState("");

  if (stateParam === null || stateParam.trim().length < 16) {
    return (
      <div className="mt-6 max-w-[560px] rounded-lg border border-line-2 bg-surface p-5" role="alert" data-testid="slack-link-expired">
        <p className="flex items-start gap-2 text-ui text-red">
          <XCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t("accountSlack.confirm.missingState")}</span>
        </p>
        <div className="mt-4">
          <Link href="/account/slack" className={buttonVariants()}>
            {t("accountSlack.confirm.backToAccountSlack")}
          </Link>
        </div>
      </div>
    );
  }

  if (confirmed !== null) {
    return (
      <div className="mt-6 max-w-[560px] rounded-lg border border-line-2 bg-surface p-5" role="status" data-testid="slack-link-confirmed">
        <div className="flex items-start gap-2.5">
          <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-green" />
          <div>
            <h2 className="text-[15.5px] font-semibold text-text">{t("accountSlack.confirm.successTitle")}</h2>
            <p className="mt-1 text-ui text-muted">{t("accountSlack.confirm.successBody")}</p>
            <p className="mt-1 font-mono text-xs text-faint">{confirmed.slackUserId}</p>
          </div>
        </div>
        <div className="mt-4">
          <Link href="/account/slack" className={buttonVariants({ variant: "primary" })}>
            {t("accountSlack.confirm.backToAccountSlack")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-6 max-w-[560px] rounded-lg border border-line-2 bg-surface p-5" data-testid="slack-link-confirm-card">
      <div className="flex items-start gap-3">
        <SlackMark size={24} className="mt-0.5" />
        <div>
          <h2 className="text-[16px] font-semibold text-text">{t("accountSlack.confirm.title")}</h2>
          <p className="mt-0.5 text-ui text-muted">{t("accountSlack.confirm.subtitle")}</p>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 items-center gap-3 rounded-md border border-line bg-bg px-4 py-3 sm:grid-cols-[1fr_auto_1fr]">
        <div>
          <p className="text-xs text-faint">{t("accountSlack.confirm.slackAccount")}</p>
          <p className="mt-0.5 font-mono text-ui text-text">{slackDisplayName.trim() || slackUserId.trim() || "Slack"}</p>
        </div>
        <ArrowLeftRightIcon aria-hidden className="hidden size-4 text-faint sm:block" />
        <div>
          <p className="text-xs text-faint">{t("accountSlack.confirm.ostraAccount")}</p>
          <p className="mt-0.5 text-ui font-medium text-text">{memberName}</p>
          {memberEmail !== null ? <p className="font-mono text-xs text-faint">{memberEmail}</p> : null}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="slack-confirm-user-id">{t("accountSlack.confirm.slackUserIdLabel")}</Label>
          <Input
            id="slack-confirm-user-id"
            className="mt-1.5 font-mono text-xs"
            placeholder={t("accountSlack.confirm.slackUserIdPlaceholder")}
            value={slackUserId}
            onChange={(event) => { setSlackUserId(event.target.value); }}
          />
        </div>
        <div>
          <Label htmlFor="slack-confirm-display-name">{t("accountSlack.confirm.slackDisplayNameLabel")}</Label>
          <Input
            id="slack-confirm-display-name"
            className="mt-1.5 font-mono text-xs"
            placeholder={t("accountSlack.confirm.slackDisplayNamePlaceholder")}
            value={slackDisplayName}
            onChange={(event) => { setSlackDisplayName(event.target.value); }}
          />
        </div>
      </div>

      <p className="mt-4 text-xs leading-[18px] text-muted">{t("accountSlack.confirm.body", { name: memberName })}</p>

      {error !== null ? (
        <p role="alert" className="mt-3 flex items-start gap-2 text-ui text-red" data-testid="slack-link-error">
          <XCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}

      <div className="mt-5 flex justify-end gap-2">
        <Link href="/account/slack" className={buttonVariants()}>
          {t("accountSlack.confirm.cancel")}
        </Link>
        <Button
          variant="primary"
          disabled={confirming}
          data-action="confirm-slack-link"
          onClick={() => {
            const trimmedUser = slackUserId.trim();
            const trimmedName = slackDisplayName.trim();
            onConfirm({
              state: stateParam.trim(),
              ...(trimmedUser.length > 0 ? { slackUserId: trimmedUser } : {}),
              ...(trimmedName.length > 0 ? { slackDisplayName: trimmedName } : {}),
            });
          }}
        >
          {confirming ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
          {confirming ? t("accountSlack.confirm.confirming") : t("accountSlack.confirm.confirmAction")}
        </Button>
      </div>
    </div>
  );
};
