"use client";

import { CheckCircle2Icon, CheckIcon, MailIcon, MailXIcon, MessageSquareOffIcon, UserXIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Status } from "@/components/ui/status";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { plural, t } from "@/lib/messages";

import { CHOOSABLE, MOMENTS, delayText, isOn, lastChangeText, momentDescription, momentName } from "./notification-words";
import type { ChoosableChannel, Grid, Moment } from "./notification-words";

// The notification choices' parts (notification-settings.md, account-slack.md; F-036, F-057, F-115):
// the mail and Slack notices, the member's Slack DM match bar, the 4-column moments grid and the
// properties panel. Each takes plain data; `notification-settings-view.tsx` wires them to
// `notifications.preferences`.

export type SlackWorkspaceStatus = {
  readonly installationId: string;
  readonly teamName: string | null;
  readonly linked: boolean;
  readonly emailMatched: boolean;
  readonly slackDisplayName: string | null;
};

/** What the page shows beside the boxes (`notifications.preferences.get`). */
export type NotificationFacts = {
  readonly mailOn: boolean;
  readonly slackOn: boolean;
  readonly slackWorkspaces: readonly SlackWorkspaceStatus[];
  readonly tracker: { readonly name: string } | null;
  readonly delaySeconds: number;
  readonly savedAt: number | null;
  readonly instanceAdmin: boolean;
  readonly orgAdmin: boolean;
};

/** Mail is off on this install: a quiet note with a `--line-2` rule, never amber (nothing waits). */
export const MailOffNotice = ({ instanceAdmin }: { readonly instanceAdmin: boolean }) => (
  <p className="mt-4 max-w-[780px] border-l-2 border-line-2 pl-3 text-ui leading-5">
    <MailXIcon aria-hidden className="mr-2 inline size-[15px] -translate-y-px stroke-[1.75] text-muted" />
    <span className="font-medium text-text">{t("notificationSettings.mailOff")}</span>
    <span className="text-muted">{t("notificationSettings.mailOffBody")}</span>
    {instanceAdmin ? (
      <>
        {" "}
        <Link href="/organization/email" className="text-teal hover:underline">
          {t("notificationSettings.setUpEmail")}
        </Link>
      </>
    ) : null}
  </p>
);

/** Slack is off on this organization: a quiet neutral note, never amber (F-057/c3). */
export const SlackOffNotice = ({ orgAdmin }: { readonly orgAdmin: boolean }) => (
  <p className="mt-4 max-w-[780px] border-l-2 border-line-2 pl-3 text-ui leading-5" data-testid="slack-off-notice">
    <MessageSquareOffIcon aria-hidden className="mr-2 inline size-[15px] -translate-y-px stroke-[1.75] text-muted" />
    <span className="font-medium text-text">{t("notificationSettings.slackOffNotice")}</span>
    <span className="text-muted">{t("notificationSettings.slackOffBody")}</span>
    {orgAdmin ? (
      <>
        {" "}
        <Link href="/organization/slack" className="text-teal hover:underline">
          {t("notificationSettings.setUpSlack")}
        </Link>
      </>
    ) : null}
  </p>
);

const workspaceTitle = (ws: SlackWorkspaceStatus): string =>
  ws.teamName !== null && ws.teamName.trim().length > 0 ? ws.teamName : t("slack.unnamedWorkspace");

const handleOf = (ws: SlackWorkspaceStatus): string => {
  const raw = ws.slackDisplayName?.trim();
  if (raw === undefined || raw.length === 0) return "@you";
  return raw.startsWith("@") ? raw : `@${raw}`;
};

/**
 * Member's Slack DM match bar above the Moments grid (account-slack.md, F-057/c5):
 * shows verified links first, confirmed-email fallback when unlinked, or no-slack-account skip.
 */
export const SlackStatusBar = ({
  workspaces,
  email,
}: {
  readonly workspaces: readonly SlackWorkspaceStatus[];
  readonly email: string | null;
}) => {
  if (workspaces.length === 0) return null;
  const linked = workspaces.filter((ws) => ws.linked);
  const emailOnly = workspaces.filter((ws) => !ws.linked && ws.emailMatched);

  if (linked.length > 0) {
    const parts = [
      ...linked.map((ws) => t("notificationSettings.slackLinkedIn", { handle: handleOf(ws), workspace: workspaceTitle(ws) })),
      ...(email === null
        ? []
        : emailOnly.map((ws) => t("notificationSettings.slackEmailIn", { email, workspace: workspaceTitle(ws) }))),
    ];
    return (
      <p className="mt-4 max-w-[780px] border-l-2 border-line-2 pl-3 text-ui leading-5" data-testid="slack-status-ready">
        <CheckCircle2Icon aria-hidden className="mr-2 inline size-[15px] -translate-y-px stroke-[1.75] text-green" />
        <span className="font-medium text-text">{t("notificationSettings.slackReady")}</span>{" "}
        <span className="text-muted">{t("notificationSettings.slackReadyDetail", { summary: parts.join(" and ") })}</span>{" "}
        <Link href="/account/slack" className="text-teal hover:underline">
          {t("notificationSettings.slackManageLinks")}
        </Link>
      </p>
    );
  }

  const firstEmail = emailOnly[0];
  if (firstEmail !== undefined && email !== null) {
    return (
      <p className="mt-4 max-w-[780px] border-l-2 border-line-2 pl-3 text-ui leading-5" data-testid="slack-status-email-only">
        <MailIcon aria-hidden className="mr-2 inline size-[15px] -translate-y-px stroke-[1.75] text-muted" />
        <span className="font-medium text-text">{t("notificationSettings.slackEmailOnly")}</span>{" "}
        <span className="text-muted">
          {t("notificationSettings.slackEmailOnlyDetail", { email, workspace: workspaceTitle(firstEmail) })}
        </span>{" "}
        <Link href="/account/slack" className="text-teal hover:underline">
          {t("notificationSettings.slackLinkAccount")}
        </Link>{" "}
        <span className="text-muted">{t("notificationSettings.slackLinkSuffix")}</span>
      </p>
    );
  }

  return (
    <p className="mt-4 max-w-[780px] border-l-2 border-line-2 pl-3 text-ui leading-5" data-testid="slack-status-none">
      <UserXIcon aria-hidden className="mr-2 inline size-[15px] -translate-y-px stroke-[1.75] text-muted" />
      <span className="font-medium text-text">{t("notificationSettings.slackNotFound", { email: email ?? "your account" })}</span>{" "}
      <span className="text-muted">{t("notificationSettings.slackNotFoundBody")}</span>{" "}
      <Link href="/account/slack" className="text-teal hover:underline">
        {t("notificationSettings.slackAccountLink")}
      </Link>
      <span className="text-muted">.</span>
    </p>
  );
};

const channelLabel = (channel: "panel" | ChoosableChannel): string => {
  switch (channel) {
    case "panel":
      return t("notificationSettings.panel");
    case "tracker":
      return t("notificationSettings.ticket");
    case "email":
      return t("notificationSettings.email");
    case "slack":
      return t("notificationSettings.slack");
    default:
      return channel satisfies never;
  }
};

const Box = ({
  kind,
  channel,
  grid,
  disabled,
  onChange,
}: {
  readonly kind: Moment;
  readonly channel: ChoosableChannel;
  readonly grid: Grid;
  readonly disabled: boolean;
  readonly onChange: (kind: Moment, channel: ChoosableChannel, on: boolean) => void;
}) => (
  <Checkbox
    className="size-4"
    checked={isOn(grid, kind, channel)}
    disabled={disabled}
    aria-label={t("notificationSettings.boxLabel", { channel: channelLabel(channel), moment: momentName(kind) })}
    onCheckedChange={(state) => {
      onChange(kind, channel, state === true);
    }}
  />
);

const PanelBox = ({ kind }: { readonly kind: Moment }) => (
  <Tooltip content={t("notificationSettings.panelAlways")}>
    <span className="inline-grid">
      <Checkbox
        className="size-4 disabled:opacity-40"
        checked
        disabled
        aria-label={t("notificationSettings.boxLabel", { channel: channelLabel("panel"), moment: momentName(kind) })}
      />
    </span>
  </Tooltip>
);

/** A labelled box at phone width, where the header row is hidden. */
const PhoneCell = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <span className="flex items-center gap-2 sm:contents">
    {children}
    <span aria-hidden className="text-sm text-muted sm:hidden">
      {label}
    </span>
  </span>
);

export type MomentsTableProps = {
  /** `undefined` while it loads. */
  readonly grid: Grid | undefined;
  readonly mailOn: boolean;
  readonly slackOn: boolean;
  readonly disabled: boolean;
  readonly onChange: (kind: Moment, channel: ChoosableChannel, on: boolean) => void;
};

/**
 * The moments' grid: a 30px head, 44px rows, the moment's name and description, and four 80px
 * centred columns of 16px boxes (Panel, Ticket, Email, Slack). Panel is always checked and disabled;
 * Slack is disabled while no active Slack workspace is connected (F-057/c3).
 */
export const MomentsTable = ({ grid, mailOn, slackOn, disabled, onChange }: MomentsTableProps) => (
  <div role="table" aria-label={t("notificationSettings.moments")} className="max-w-[780px]">
    <div
      role="row"
      className="hidden h-[30px] grid-cols-[minmax(0,1fr)_80px_80px_80px_80px] items-center border-b border-line text-[11.5px] font-medium text-faint sm:grid"
    >
      <span role="columnheader">{t("notificationSettings.moment")}</span>
      <span role="columnheader" className="text-center">
        {t("notificationSettings.panel")}
      </span>
      <span role="columnheader" className="text-center">
        {t("notificationSettings.ticket")}
      </span>
      <span role="columnheader" className="text-center">
        {t("notificationSettings.email")}
        {mailOn ? null : <span aria-hidden>{t("notificationSettings.emailOff")}</span>}
      </span>
      <span role="columnheader" className="text-center">
        {t("notificationSettings.slack")}
        {slackOn ? null : <span aria-hidden>{t("notificationSettings.slackOff")}</span>}
      </span>
    </div>
    {MOMENTS.map((kind) => (
      <div
        role="row"
        key={kind}
        data-moment={kind}
        className="grid grid-cols-1 gap-y-2.5 border-b border-line py-3 sm:h-11 sm:grid-cols-[minmax(0,1fr)_80px_80px_80px_80px] sm:items-center sm:py-0"
      >
        <span role="cell" className="min-w-0">
          <span className="block truncate text-ui font-medium leading-[18px] text-text">{momentName(kind)}</span>
          <span className="block truncate text-xs leading-4 text-muted">{momentDescription(kind)}</span>
        </span>
        <span className="grid grid-cols-2 gap-x-6 gap-y-2 sm:contents">
          <span role="cell" className="sm:grid sm:place-items-center">
            <PhoneCell label={t("notificationSettings.panel")}>
              {grid === undefined ? <Skeleton className="size-4" /> : <PanelBox kind={kind} />}
            </PhoneCell>
          </span>
          {CHOOSABLE.map((channel) => (
            <span role="cell" key={channel} className="sm:grid sm:place-items-center">
              <PhoneCell label={channelLabel(channel)}>
                {grid === undefined ? (
                  <Skeleton className="size-4" />
                ) : (
                  <Box
                    kind={kind}
                    channel={channel}
                    grid={grid}
                    disabled={disabled || (channel === "slack" && !slackOn)}
                    onChange={onChange}
                  />
                )}
              </PhoneCell>
            </span>
          ))}
        </span>
      </div>
    ))}
  </div>
);

export type MomentsFootProps = {
  readonly showReset: boolean;
  readonly onReset: () => void;
  readonly saved: boolean;
  readonly error: string | null;
};

/** The footnote, `Reset to defaults` while the boxes differ from them, and the save's outcome. */
export const MomentsFoot = ({ showReset, onReset, saved, error }: MomentsFootProps) => (
  <div className="mt-2.5 max-w-[780px]">
    <p className="text-xs text-faint">{t("notificationSettings.footnote")}</p>
    {showReset ? (
      <Button variant="link" className="mt-1.5 text-[12.5px] hover:no-underline" onClick={onReset}>
        {t("notificationSettings.reset")}
      </Button>
    ) : null}
    {saved ? (
      <p role="status" className="mt-2 flex items-center gap-1.5 text-[12.5px] text-green">
        <CheckIcon aria-hidden className="size-[14px] stroke-[1.75]" />
        {t("notificationSettings.saved")}
      </p>
    ) : null}
    {error === null ? null : (
      <p role="alert" className="mt-2 text-[12.5px] text-red">
        {error}
      </p>
    )}
  </div>
);

export const MomentsSection = ({ slackOn, children }: { readonly slackOn?: boolean; readonly children: ReactNode }) => (
  <Section
    title={t("notificationSettings.moments")}
    {...(slackOn ? { note: t("notificationSettings.slackOffByDefault") } : {})}
    className="mt-[26px]"
  >
    {children}
  </Section>
);

const Value = ({ ready, children, className }: { readonly ready: boolean; readonly children: ReactNode; readonly className?: string | undefined }) =>
  ready ? <span className={cn("min-w-0 truncate", className)}>{children}</span> : <Skeleton className="w-[96px]" />;

export type NotificationPanelProps = {
  readonly email: string | null;
  /** `undefined` while it loads. */
  readonly facts: NotificationFacts | undefined;
};

/** The properties panel: where these reach the member, what a Slack DM and mail carry, and the last change. */
export const NotificationPanel = ({ email, facts }: NotificationPanelProps) => {
  const ready = facts !== undefined;
  const tracker = facts?.tracker ?? null;
  const workspaceCount = facts?.slackWorkspaces.length ?? 0;
  return (
    <div className="text-[12.5px]">
      <PropGroup title={t("notificationSettings.yourAddress")}>
        {email === null ? <p className="text-muted">{t("notificationSettings.noAddress")}</p> : <p className="truncate font-mono text-ui text-text">{email}</p>}
        <p className="mt-1 text-xs text-muted">
          {tracker === null ? t("notificationSettings.addressHint") : t("notificationSettings.addressHintTracker", { tracker: tracker.name })}
        </p>
      </PropGroup>
      <PropGroup title={t("notificationSettings.channels")}>
        <PropRow label={t("notificationSettings.panel")} labelWidth={96}>
          {t("notificationSettings.alwaysOn")}
        </PropRow>
        <PropRow label={t("notificationSettings.ticket")} labelWidth={96}>
          <Value ready={ready} className={tracker === null ? "text-faint" : undefined}>
            {tracker === null ? t("notificationSettings.noTracker") : tracker.name}
          </Value>
        </PropRow>
        <PropRow label={t("notificationSettings.email")} labelWidth={96}>
          {facts === undefined ? (
            <Skeleton className="w-[96px]" />
          ) : facts.mailOn ? (
            <Status tone="green">{t("notificationSettings.mailOn")}</Status>
          ) : (
            <Status tone="grey">{t("notificationSettings.mailOffShort")}</Status>
          )}
        </PropRow>
        <PropRow label={t("notificationSettings.slack")} labelWidth={96}>
          {facts === undefined ? (
            <Skeleton className="w-[96px]" />
          ) : facts.slackOn ? (
            <Status tone="green">
              {plural(workspaceCount, "notificationSettings.slackOnWorkspacesOne", "notificationSettings.slackOnWorkspacesOther")}
            </Status>
          ) : (
            <Status tone="grey">{t("notificationSettings.slackOffShort")}</Status>
          )}
        </PropRow>
      </PropGroup>
      <PropGroup title={t("notificationSettings.slackCarriesTitle")}>
        <PropRow label={t("notificationSettings.slackFormatLabel")} labelWidth={96}>
          {t("notificationSettings.slackFormatValue")}
        </PropRow>
        <PropRow label={t("notificationSettings.slackOnAnswerLabel")} labelWidth={96}>
          {t("notificationSettings.slackOnAnswerValue")}
        </PropRow>
        <p className="mt-1.5 text-xs leading-[18px] text-muted">{t("notificationSettings.slackCarries")}</p>
      </PropGroup>
      <PropGroup title={t("notificationSettings.mail")}>
        <PropRow label={t("notificationSettings.delay")} labelWidth={96}>
          <Value ready={ready} className="font-mono">
            {facts === undefined ? "" : delayText(facts.delaySeconds)}
          </Value>
        </PropRow>
        <PropRow label={t("notificationSettings.skippedWhen")} labelWidth={96}>
          {t("notificationSettings.readInPanel")}
        </PropRow>
        <p className="mt-1.5 text-xs leading-[18px] text-muted">{t("notificationSettings.mailCarries")}</p>
      </PropGroup>
      <PropGroup title={t("notificationSettings.lastChange")}>
        {facts === undefined ? <Skeleton className="w-[120px]" /> : <p className="text-muted">{lastChangeText(facts.savedAt)}</p>}
      </PropGroup>
    </div>
  );
};
