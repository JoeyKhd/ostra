"use client";

import {
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  InfoIcon,
  LoaderCircleIcon,
  LockIcon,
  PlusIcon,
  RadioIcon,
  RefreshCwIcon,
  SendIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { shortDate } from "@/components/account/notification-words";
import { PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { SlackMark } from "@/components/slack/slack-mark";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Status } from "@/components/ui/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

import {
  httpWebhookUrls,
  isHttpsPublicUrl,
  relativeTime,
  scopeCategory,
  scopeCategoryLabel,
  transportLabel,
  validateSocketModeDraft,
  workspaceHealth,
  workspaceNameOf,
  workspaceSubtitle,
} from "./slack-words";
import type { SlackInstallationView, SlackManifestView, SlackTransportKind } from "./slack-words";

// Milestone 15, ticket 09 (organization-slack.md; F-057/c1, c2, F-167/c2): presentational
// components for Organization › Slack and its Connect a workspace flow. Never displays secret
// values; uses neutral graphite chrome with green for connected, grey for reconnecting/revoked,
// red for failed/disconnect, and never amber.

export type SlackTestOutcome = { readonly ok: boolean; readonly words: string };

export type SlackConnectReadBack = {
  readonly teamName: string;
  readonly teamId: string;
  readonly botUserId: string;
  readonly scopes: readonly string[];
};

export const SlackReadOnlyNotice = () => (
  <p className="mt-4 max-w-[720px] border-l-2 border-line-2 pl-3 text-ui text-muted" data-testid="slack-read-only">
    {t("slack.readOnly")}
  </p>
);

export const SlackEmptyState = ({ onConnect }: { readonly onConnect: () => void }) => (
  <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line-2 bg-surface px-5 py-4" data-testid="slack-empty">
    <div className="flex min-w-0 items-start gap-3.5">
      <SlackMark size={24} className="mt-0.5" />
      <div className="min-w-0">
        <p className="text-[14.5px] font-medium text-text">{t("slack.emptyTitle")}</p>
        <p className="mt-0.5 text-ui text-muted">{t("slack.emptyBody")}</p>
      </div>
    </div>
    <Button variant="primary" onClick={onConnect} data-action="connect-slack-workspace">
      <PlusIcon aria-hidden />
      {t("slack.connectWorkspace")}
    </Button>
  </div>
);

export type WorkspacesTableProps = {
  readonly installations: readonly SlackInstallationView[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onTestDm: (id: string) => void;
  readonly onCheck: (id: string) => void;
  readonly onRequestDisconnect: (row: SlackInstallationView) => void;
  readonly testingId: string | null;
  readonly checkingId: string | null;
};

export const WorkspacesTable = ({
  installations,
  selectedId,
  onSelect,
  onTestDm,
  onCheck,
  onRequestDisconnect,
  testingId,
  checkingId,
}: WorkspacesTableProps) => (
  <Section title={t("slack.workspaces")} count={installations.length} note={t("slack.workspacesNote")} className="mt-6">
    {/* Desktop hairline table */}
    <div className="hidden sm:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="text-[11.5px]">{t("slack.colWorkspace")}</TableHead>
            <TableHead className="w-[148px] text-[11.5px]">{t("slack.colTransport")}</TableHead>
            <TableHead className="w-[152px] text-[11.5px]">{t("slack.colStatus")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {installations.map((row) => {
            const selected = row.id === selectedId;
            const badge = workspaceHealth(row);
            return (
              <TableRow
                key={row.id}
                data-workspace={row.id}
                data-selected={selected ? "true" : "false"}
                className={cn("cursor-pointer", selected && "bg-sel")}
                onClick={() => { onSelect(row.id); }}
              >
                <TableCell className="py-2.5">
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(row.id);
                    }}
                  >
                    <SlackMark size={18} />
                    <span className="min-w-0">
                      <span className="block truncate text-ui font-medium text-text">{workspaceNameOf(row)}</span>
                      <span className="block truncate font-mono text-xs text-faint">
                        {[row.teamId, row.admin?.botUserId].filter((part): part is string => part !== null && part !== undefined).join(" · ") || "—"}
                      </span>
                    </span>
                  </button>
                </TableCell>
                <TableCell className="text-ui text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    {row.transport === "socket_mode" ? (
                      <ZapIcon aria-hidden className="size-[13px] shrink-0 text-faint" />
                    ) : (
                      <RadioIcon aria-hidden className="size-[13px] shrink-0 text-faint" />
                    )}
                    {transportLabel(row.transport)}
                  </span>
                </TableCell>
                <TableCell>
                  <Status tone={badge.tone} className="text-ui">
                    {badge.label}
                  </Status>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>

    {/* Phone stacked cards (organization-slack-phone.png) */}
    <div className="divide-y divide-line border-y border-line sm:hidden">
      {installations.map((row) => {
        const badge = workspaceHealth(row);
        const active = row.state === "active";
        return (
          <div key={row.id} className="py-3.5" data-workspace-card={row.id}>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="flex min-w-0 items-center gap-2.5 text-left"
                onClick={() => { onSelect(row.id); }}
              >
                <SlackMark size={18} />
                <span className="truncate text-[14.5px] font-medium text-text">{workspaceNameOf(row)}</span>
              </button>
              <Status tone={badge.tone} className="shrink-0 text-xs">
                {badge.label}
              </Status>
            </div>
            <p className="mt-1 font-mono text-xs text-muted">
              {transportLabel(row.transport)}
              {row.teamId === null ? "" : ` · ${row.teamId}`}
            </p>
            {row.state !== "revoked" ? (
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Button size="sm" disabled={!active || testingId === row.id} onClick={() => { onTestDm(row.id); }}>
                  <SendIcon aria-hidden />
                  {t("slack.sendTest").split(" ")[0]}
                </Button>
                <Button size="sm" disabled={checkingId === row.id} onClick={() => { onCheck(row.id); }}>
                  <RefreshCwIcon aria-hidden />
                  {t("slack.checkAgain").split(" ")[0]}
                </Button>
                <Button variant="danger" size="sm" onClick={() => { onRequestDisconnect(row); }}>
                  {t("slack.disconnectAction")}
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  </Section>
);

export type WorkspaceDetailProps = {
  readonly row: SlackInstallationView;
  readonly manifestYaml: string | null;
  readonly now: number;
  readonly testing: boolean;
  readonly testOutcome: SlackTestOutcome | null;
  readonly checking: boolean;
  readonly checkedOk: boolean;
  readonly checkError: string | null;
  readonly onTestDm: () => void;
  readonly onCheck: () => void;
  readonly onRequestDisconnect: () => void;
};

export const WorkspaceDetail = ({
  row,
  manifestYaml,
  now,
  testing,
  testOutcome,
  checking,
  checkedOk,
  checkError,
  onTestDm,
  onCheck,
  onRequestDisconnect,
}: WorkspaceDetailProps) => {
  const name = workspaceNameOf(row);
  const badge = workspaceHealth(row);
  const admin = row.admin;
  const active = row.state === "active";
  const hasRotating = (admin?.hasRefreshToken ?? false) || (admin?.hasAppTokenRefresh ?? false);
  const renewalAt = admin?.tokenExpiresAt ?? admin?.appTokenExpiresAt ?? null;

  return (
    <div className="mt-7" data-testid="slack-workspace-detail">
      <div className="flex flex-wrap items-baseline gap-2.5 border-b border-line pb-2">
        <h2 className="text-[14.5px] font-semibold text-text">{name}</h2>
        <span className="text-xs text-faint">{workspaceSubtitle(row)}</span>
      </div>

      {/* Hairline detail rows matching organization-slack.png */}
      <dl className="divide-y divide-line border-b border-line text-ui">
        <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
          <dt className="text-muted">{t("slack.rowStatus")}</dt>
          <dd className="min-w-0 text-text">
            <Status tone={badge.tone} className="mr-2">
              {badge.label}
            </Status>
            <span className="text-muted">
              {row.state === "revoked"
                ? row.revokedAt === null
                  ? t("slack.statusRevoked")
                  : t("slack.disconnectedOn", { date: shortDate(row.revokedAt) })
                : row.state === "failed"
                  ? (admin?.lastError ?? admin?.socketLastError ?? t("slack.statusFailed"))
                  : row.transport === "http"
                    ? t("slack.httpSignedWebhooks")
                    : (admin?.socketLastError ??
                        (admin?.socketConnectedAt !== null && admin?.socketConnectedAt !== undefined
                          ? t("slack.socketConnected", { time: relativeTime(admin.socketConnectedAt, now) })
                          : t("slack.socketWaiting")))}
            </span>
          </dd>
          <dd className="font-mono text-xs text-faint">
            {admin?.lastCheckedAt === null || admin?.lastCheckedAt === undefined ? "" : relativeTime(admin.lastCheckedAt, now)}
          </dd>
        </div>

        <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
          <dt className="text-muted">{t("slack.rowBotUser")}</dt>
          <dd className="min-w-0 text-text">
            <span className="font-mono">{admin?.botUserId ?? "—"}</span>
            <span className="ml-2 text-muted">
              · {row.agentSessionsEnabled ? t("slack.agentSessionActive") : t("slack.agentSessionFallback")}
            </span>
          </dd>
          <dd className="font-mono text-xs text-faint">{admin?.appId ?? ""}</dd>
        </div>

        <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
          <dt className="text-muted">{t("slack.rowThreadReplies")}</dt>
          <dd className="min-w-0 text-text">
            {row.historyReplies ? (
              <span className="inline-flex items-center gap-1.5">
                <CheckIcon aria-hidden className="size-[14px] shrink-0 text-green" />
                {t("slack.unmentionedOn")}
              </span>
            ) : (
              <span className="text-muted">{t("slack.unmentionedOff")}</span>
            )}
          </dd>
          <dd className="font-mono text-xs text-faint">
            {row.historyReplies ? t("slack.optionalScopes") : t("slack.coreScopesOnly")}
          </dd>
        </div>

        <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[140px_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
          <dt className="text-muted">{t("slack.rowTokenRenewal")}</dt>
          <dd className="min-w-0 text-text">
            <span className="inline-flex items-center gap-1.5">
              <LockIcon aria-hidden className="size-[13px] shrink-0 text-faint" />
              {admin?.hasAppToken ? t("slack.tokensInStore") : t("slack.botTokenInStore")}
              {renewalAt === null ? null : <span className="text-muted">· {t("slack.renewsOn", { date: shortDate(renewalAt) })}</span>}
            </span>
          </dd>
          <dd className="font-mono text-xs text-faint">{hasRotating ? t("slack.rotating") : t("slack.stored")}</dd>
        </div>
      </dl>

      {!row.agentSessionsEnabled && active ? (
        <p className="mt-3 flex items-start gap-2 rounded-md border border-line-2 bg-surface px-3.5 py-2.5 text-ui text-muted" data-testid="slack-agent-sessions-fallback">
          <InfoIcon aria-hidden className="mt-0.5 size-[15px] shrink-0 text-faint" />
          <span>{t("slack.agentSessionFallbackNotice", { workspace: name })}</span>
        </p>
      ) : null}

      {/* Actions row */}
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <Button disabled={!active || testing} onClick={onTestDm} data-action="slack-send-test">
          {testing ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : <SendIcon aria-hidden />}
          {testing ? t("slack.sendingTest") : t("slack.sendTest")}
        </Button>
        <Button disabled={row.state === "revoked" || checking} onClick={onCheck} data-action="slack-check-again">
          <RefreshCwIcon aria-hidden className={cn(checking && "motion-safe:animate-spin")} />
          {checking ? t("slack.checking") : t("slack.checkAgain")}
        </Button>
        {testOutcome !== null ? (
          <span
            role={testOutcome.ok ? "status" : "alert"}
            className={cn("inline-flex items-center gap-1.5 text-[12.5px]", testOutcome.ok ? "text-green" : "text-red")}
            data-testid="slack-test-outcome"
          >
            {testOutcome.ok ? <CheckCircle2Icon aria-hidden className="size-[14px] shrink-0" /> : null}
            {testOutcome.words}
          </span>
        ) : null}
        {checkedOk ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-[12.5px] text-green">
            <CheckIcon aria-hidden className="size-[14px] shrink-0" />
            {t("slack.checkedOk")}
          </span>
        ) : null}
        {checkError !== null ? (
          <span role="alert" className="text-[12.5px] text-red">
            {checkError}
          </span>
        ) : null}
      </div>

      {/* Folded Details with secret-store status (never values) & manifest copy */}
      <div className="mt-3 rounded-md border border-line bg-surface/50 px-3 py-1">
        <div className="flex items-center justify-between gap-2">
          <DetailsFold what={t("slack.detailsWhat")} testId="slack-details-fold" className="min-w-0 flex-1">
            <dl className="mt-1 space-y-1.5 border-t border-line pt-2.5 text-xs">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted">{t("slack.teamId")}</dt>
                <dd className="font-mono text-text">{row.teamId ?? "—"}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted">{t("slack.appId")}</dt>
                <dd className="font-mono text-text">{admin?.appId ?? "—"}</dd>
              </div>
              {admin?.clientId !== null && admin?.clientId !== undefined ? (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted">{t("slack.clientId")}</dt>
                  <dd className="font-mono text-text">{admin.clientId}</dd>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted">{t("slack.botToken")}</dt>
                <dd className="text-text">{admin?.hasBotToken ? t("slack.tokenSet") : t("slack.tokenNotSet")}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted">{t("slack.appToken")}</dt>
                <dd className="text-text">{admin?.hasAppToken ? t("slack.tokenSet") : t("slack.tokenNotSet")}</dd>
              </div>
              {row.transport === "http" ? (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted">{t("slack.signingSecret")}</dt>
                  <dd className="text-text">{admin?.hasSigningSecret ? t("slack.tokenSet") : t("slack.tokenNotSet")}</dd>
                </div>
              ) : null}
            </dl>
          </DetailsFold>
          {manifestYaml !== null ? (
            <div className="flex shrink-0 items-center gap-1 self-start pt-1.5">
              <span className="text-xs text-teal">{t("slack.copyManifest")}</span>
              <CopyButton text={manifestYaml} />
            </div>
          ) : null}
        </div>
      </div>

      {/* Disconnect section */}
      {row.state !== "revoked" ? (
        <Section title={t("slack.disconnectTitle")} className="mt-7">
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-3">
            <p className="max-w-[540px] text-ui text-muted">{t("slack.disconnectBody", { workspace: name })}</p>
            <Button variant="danger" onClick={onRequestDisconnect} data-action="slack-disconnect">
              {t("slack.disconnectAction")}
            </Button>
          </div>
        </Section>
      ) : null}
    </div>
  );
};

export const WorkspacePropertiesPanel = ({ row, now }: { readonly row: SlackInstallationView; readonly now: number }) => {
  const badge = workspaceHealth(row);
  const scopes = row.admin?.scopes ?? [];
  return (
    <div className="text-[12.5px]">
      <div className="flex items-center gap-2.5 pb-3">
        <SlackMark size={20} />
        <div className="min-w-0">
          <p className="truncate text-ui font-semibold text-text">{workspaceNameOf(row)}</p>
          <p className="truncate font-mono text-xs text-faint">
            {t("slack.panel.workspace", { teamId: row.teamId ?? "—" })}
          </p>
        </div>
      </div>
      <PropGroup title={t("slack.panel.connection")}>
        <PropRow label={t("slack.panel.status")} labelWidth={96}>
          <Status tone={badge.tone}>{badge.label}</Status>
        </PropRow>
        <PropRow label={t("slack.panel.transport")} labelWidth={96}>
          {transportLabel(row.transport)}
        </PropRow>
        <PropRow label={t("slack.panel.agentSession")} labelWidth={96}>
          {row.agentSessionsEnabled ? (
            <span className="text-green">{t("slack.panel.agentActive")}</span>
          ) : (
            <span className="text-muted">{t("slack.panel.agentCardOnly")}</span>
          )}
        </PropRow>
        <PropRow label={t("slack.panel.lastChecked")} labelWidth={96}>
          <span className="font-mono text-muted">
            {row.admin?.lastCheckedAt === null || row.admin?.lastCheckedAt === undefined
              ? t("slack.panel.neverChecked")
              : relativeTime(row.admin.lastCheckedAt, now)}
          </span>
        </PropRow>
      </PropGroup>

      {scopes.length > 0 ? (
        <PropGroup title={`${t("slack.panel.grantedScopes")} ${String(scopes.length)}`}>
          <ul className="space-y-1">
            {scopes.map((scope) => (
              <li key={scope} className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-text">{scope}</span>
                <span className="shrink-0 text-xs text-faint">{scopeCategoryLabel(scopeCategory(scope))}</span>
              </li>
            ))}
          </ul>
        </PropGroup>
      ) : null}

      <PropGroup title={t("slack.panel.secrets")}>
        <p className="text-xs leading-[18px] text-muted">{t("slack.panel.secretsBody")}</p>
      </PropGroup>
    </div>
  );
};

export const ConnectPropertiesPanel = () => (
  <div className="text-[12.5px]">
    <PropGroup title={t("slack.panel.whyTitle")}>
      <p className="text-xs leading-[18px] text-muted">{t("slack.panel.whyBody")}</p>
    </PropGroup>
    <PropGroup title={t("slack.panel.asksTitle")}>
      <PropRow label={t("slack.panel.asksMentions")} labelWidth={128}>
        <span className="text-faint">{t("slack.panel.asksMentionsNote")}</span>
      </PropRow>
      <PropRow label={t("slack.panel.asksReplies")} labelWidth={128}>
        <span className="text-faint">{t("slack.panel.asksRepliesNote")}</span>
      </PropRow>
      <PropRow label={t("slack.panel.asksButtons")} labelWidth={128}>
        <span className="text-faint">{t("slack.panel.asksButtonsNote")}</span>
      </PropRow>
      <PropRow label={t("slack.panel.asksConnect")} labelWidth={128}>
        <span className="text-faint">{t("slack.panel.asksConnectNote")}</span>
      </PropRow>
      <PropRow label={t("slack.panel.asksSessions")} labelWidth={128}>
        <span className="text-faint">{t("slack.panel.asksSessionsNote")}</span>
      </PropRow>
    </PropGroup>
    <PropGroup title={t("slack.panel.privacyTitle")}>
      <p className="text-xs leading-[18px] text-muted">{t("slack.panel.privacyBody")}</p>
    </PropGroup>
    <PropGroup title={t("slack.panel.freeTitle")}>
      <p className="text-xs leading-[18px] text-muted">{t("slack.panel.freeBody")}</p>
    </PropGroup>
  </div>
);

export type ConnectWorkspaceFormProps = {
  readonly transport: SlackTransportKind;
  readonly onTransportChange: (next: SlackTransportKind) => void;
  readonly manifest: SlackManifestView | undefined;
  readonly connecting: boolean;
  readonly connectError: string | null;
  readonly readBack: SlackConnectReadBack | null;
  readonly onConnectSocketMode: (input: { readonly botToken: string; readonly appToken: string }) => void;
  readonly startingOAuth: boolean;
  readonly oauthError: string | null;
  readonly onStartOAuth: (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly transport: SlackTransportKind;
    readonly signingSecret?: string;
    readonly appToken?: string;
  }) => void;
};

export const ConnectWorkspaceForm = ({
  transport,
  onTransportChange,
  manifest,
  connecting,
  connectError,
  readBack,
  onConnectSocketMode,
  startingOAuth,
  oauthError,
  onStartOAuth,
}: ConnectWorkspaceFormProps) => {
  const [format, setFormat] = useState<"yaml" | "json">("yaml");
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [showBot, setShowBot] = useState(false);
  const [showApp, setShowApp] = useState(false);
  const [showOAuthForm, setShowOAuthForm] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{
    readonly botToken?: string | undefined;
    readonly appToken?: string | undefined;
    readonly oauth?: string | undefined;
  }>({});

  const manifestText = manifest === undefined ? "" : format === "yaml" ? manifest.yaml : manifest.json;
  const httpsReady = manifest === undefined ? true : isHttpsPublicUrl(manifest.redirectUrl);
  const urls = manifest === undefined ? null : httpWebhookUrls(manifest.redirectUrl);

  const submitSocketMode = () => {
    const errors = validateSocketModeDraft({ botToken, appToken });
    setFieldErrors(errors);
    if (errors.botToken !== undefined || errors.appToken !== undefined) return;
    onConnectSocketMode({ botToken: botToken.trim(), appToken: appToken.trim() });
  };

  const submitOAuth = () => {
    if (clientId.trim().length === 0 || clientSecret.trim().length < 8) {
      setFieldErrors({ oauth: t("slack.connect.oauthFieldsRequired") });
      return;
    }
    setFieldErrors({});
    onStartOAuth({
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      transport,
      ...(signingSecret.trim().length >= 8 ? { signingSecret: signingSecret.trim() } : {}),
      ...(transport === "socket_mode" && appToken.trim().length >= 10 ? { appToken: appToken.trim() } : {}),
    });
  };

  return (
    <div className="mt-6 max-w-[740px] space-y-6" data-testid="slack-connect-flow">
      {/* Step 1: Choose transport */}
      <section>
        <div className="flex items-center gap-2.5">
          <span className="inline-grid size-5 shrink-0 place-items-center rounded-full bg-green/20 text-xs font-semibold text-green" aria-hidden>
            1
          </span>
          <h2 className="text-[14.5px] font-semibold text-text">{t("slack.connect.step1Title")}</h2>
        </div>
        <div role="radiogroup" aria-label={t("slack.connect.step1Title")} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(["socket_mode", "http"] as const).map((option) => {
            const active = transport === option;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={active}
                data-transport-option={option}
                onClick={() => { onTransportChange(option); }}
                className={cn(
                  "flex items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal",
                  active ? "border-control-line bg-sel" : "border-line bg-surface/50 hover:bg-hover",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 inline-grid size-4 shrink-0 place-items-center rounded-full border",
                    active ? "border-text bg-text" : "border-control-line",
                  )}
                >
                  {active ? <span className="size-1.5 rounded-full bg-on-primary" /> : null}
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-ui font-medium text-text">
                      {option === "socket_mode" ? t("slack.connect.socketTitle") : t("slack.connect.httpTitle")}
                    </span>
                    {option === "socket_mode" ? (
                      <span className="rounded-sm border border-line-2 bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted">
                        {t("slack.connect.recommended")}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-1 block text-xs leading-[18px] text-muted">
                    {option === "socket_mode" ? t("slack.connect.socketBody") : t("slack.connect.httpBody")}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Step 2: Copyable manifest */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="inline-grid size-5 shrink-0 place-items-center rounded-full bg-green/20 text-xs font-semibold text-green" aria-hidden>
              2
            </span>
            <h2 className="text-[14.5px] font-semibold text-text">{t("slack.connect.step2Title")}</h2>
          </div>
          {manifest !== undefined ? (
            <a
              href={manifest.createAppUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-ui text-teal hover:underline"
            >
              {t("slack.connect.openSlackApps")}
              <ExternalLinkIcon aria-hidden className="size-[13px]" />
            </a>
          ) : null}
        </div>
        <p className="mt-1.5 text-ui text-muted">{t("slack.connect.step2Help")}</p>
        <div className="mt-3 overflow-hidden rounded-lg border border-line-2 bg-surface">
          <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2">
            <span className="font-mono text-xs text-muted">
              {format === "yaml" ? t("slack.connect.manifestFileYaml") : t("slack.connect.manifestFileJson")}
            </span>
            <div className="flex items-center gap-1.5">
              <div className="inline-flex rounded-sm border border-line-2 bg-bg p-0.5" role="group" aria-label={t("slack.connect.manifestFormat")}>
                <button
                  type="button"
                  onClick={() => { setFormat("yaml"); }}
                  className={cn(
                    "rounded-xs px-2 py-0.5 text-[11.5px] font-medium",
                    format === "yaml" ? "bg-sel text-text" : "text-muted hover:text-text",
                  )}
                >
                  {t("slack.connect.yaml")}
                </button>
                <button
                  type="button"
                  onClick={() => { setFormat("json"); }}
                  className={cn(
                    "rounded-xs px-2 py-0.5 text-[11.5px] font-medium",
                    format === "json" ? "bg-sel text-text" : "text-muted hover:text-text",
                  )}
                >
                  {t("slack.connect.json")}
                </button>
              </div>
              <CopyButton text={manifestText} selectId="slack-manifest-code" disabled={manifestText.length === 0} />
            </div>
          </div>
          <pre
            id="slack-manifest-code"
            className="max-h-[260px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-xs leading-[1.6] text-text"
            data-testid="slack-manifest-code"
          >
            {manifestText}
          </pre>
        </div>
      </section>

      {/* Step 3: Paste tokens (Socket Mode) or OAuth v2 + HTTP mode */}
      <section>
        <div className="flex items-center gap-2.5">
          <span className="inline-grid size-5 shrink-0 place-items-center rounded-full border border-control-line text-xs font-semibold text-muted" aria-hidden>
            3
          </span>
          <h2 className="text-[14.5px] font-semibold text-text">
            {transport === "socket_mode" ? t("slack.connect.step3SocketTitle") : t("slack.connect.step3HttpTitle")}
          </h2>
        </div>
        <p className="mt-1.5 text-ui text-muted">
          {transport === "socket_mode" ? t("slack.connect.step3SocketHelp") : t("slack.connect.step3HttpHelp")}
        </p>

        {transport === "socket_mode" ? (
          <div className="mt-3.5 space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="slack-bot-token">{t("slack.connect.botTokenLabel")}</Label>
                  <span className="font-mono text-xs text-faint">{t("slack.connect.botTokenHint")}</span>
                </div>
                <div className="relative mt-1.5">
                  <Input
                    id="slack-bot-token"
                    type={showBot ? "text" : "password"}
                    autoComplete="new-password"
                    className="pr-9 font-mono text-xs"
                    placeholder="xoxb-…"
                    value={botToken}
                    aria-invalid={fieldErrors.botToken !== undefined}
                    onChange={(event) => {
                      setBotToken(event.target.value);
                      if (fieldErrors.botToken !== undefined) setFieldErrors({ ...fieldErrors, botToken: undefined });
                    }}
                  />
                  <button
                    type="button"
                    aria-label={showBot ? t("slack.connect.hideToken") : t("slack.connect.showToken")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text"
                    onClick={() => { setShowBot((prev) => !prev); }}
                  >
                    {showBot ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
                  </button>
                </div>
                {fieldErrors.botToken !== undefined ? <p role="alert" className="mt-1 text-xs text-red">{fieldErrors.botToken}</p> : null}
              </div>

              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="slack-app-token">{t("slack.connect.appTokenLabel")}</Label>
                  <span className="font-mono text-xs text-faint">{t("slack.connect.appTokenHint")}</span>
                </div>
                <div className="relative mt-1.5">
                  <Input
                    id="slack-app-token"
                    type={showApp ? "text" : "password"}
                    autoComplete="new-password"
                    className="pr-9 font-mono text-xs"
                    placeholder="xapp-…"
                    value={appToken}
                    aria-invalid={fieldErrors.appToken !== undefined}
                    onChange={(event) => {
                      setAppToken(event.target.value);
                      if (fieldErrors.appToken !== undefined) setFieldErrors({ ...fieldErrors, appToken: undefined });
                    }}
                  />
                  <button
                    type="button"
                    aria-label={showApp ? t("slack.connect.hideToken") : t("slack.connect.showToken")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-text"
                    onClick={() => { setShowApp((prev) => !prev); }}
                  >
                    {showApp ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
                  </button>
                </div>
                {fieldErrors.appToken !== undefined ? <p role="alert" className="mt-1 text-xs text-red">{fieldErrors.appToken}</p> : null}
              </div>
            </div>

            {readBack !== null ? (
              <div className="rounded-lg border border-line-2 bg-surface px-3.5 py-3 text-ui" data-testid="slack-read-back">
                <div className="flex items-center justify-between gap-2 text-xs text-muted">
                  <span>{t("slack.connect.readBackTitle")}</span>
                  <span>{t("slack.connect.verifiedJustNow")}</span>
                </div>
                <p className="mt-1.5 flex items-center gap-1.5 text-text">
                  <CheckIcon aria-hidden className="size-[14px] shrink-0 text-green" />
                  {t("slack.connect.readBackWorkspace", { workspace: readBack.teamName, teamId: readBack.teamId, bot: readBack.botUserId })}
                </p>
                <p className="mt-1 flex items-center gap-1.5 text-muted">
                  <CheckIcon aria-hidden className="size-[14px] shrink-0 text-green" />
                  {t("slack.connect.readBackSocket")}
                  {readBack.scopes.includes("channels:history") || readBack.scopes.includes("groups:history")
                    ? ` · ${t("slack.connect.readBackOptional")}`
                    : ""}
                </p>
              </div>
            ) : null}

            {connectError !== null ? (
              <p role="alert" className="text-ui text-red" data-testid="slack-connect-error">
                {connectError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" disabled={connecting} onClick={submitSocketMode} data-action="slack-save-connect">
                {connecting ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
                {connecting ? t("slack.connect.connecting") : t("slack.connect.saveAndConnect")}
              </Button>
              <span className="text-xs text-faint">{t("slack.connect.storedSecretHint")}</span>
            </div>

            {/* OAuth v2 alternative bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface/50 px-3.5 py-3">
              <div className="flex min-w-0 items-center gap-2.5 text-xs text-muted">
                <GlobeIcon aria-hidden className="size-4 shrink-0 text-faint" />
                <span>{httpsReady ? t("slack.connect.oauthPrompt") : t("slack.connect.plainHttpNote")}</span>
              </div>
              <Button
                size="sm"
                disabled={!httpsReady}
                onClick={() => { setShowOAuthForm((prev) => !prev); }}
                data-action="slack-toggle-oauth"
              >
                {t("slack.connect.connectOAuth")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-3.5 space-y-3.5">
            {urls !== null ? (
              <div className="space-y-2 rounded-lg border border-line bg-surface px-3.5 py-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="w-[120px] shrink-0 text-muted">{t("slack.connect.eventsUrl")}</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-text">{urls.eventsUrl}</code>
                  <CopyButton text={urls.eventsUrl} />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="w-[120px] shrink-0 text-muted">{t("slack.connect.interactivityUrl")}</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-text">{urls.interactivityUrl}</code>
                  <CopyButton text={urls.interactivityUrl} />
                </div>
                {manifest !== undefined ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="w-[120px] shrink-0 text-muted">{t("slack.connect.redirectUrl")}</span>
                    <code className="min-w-0 flex-1 truncate font-mono text-text">{manifest.redirectUrl}</code>
                    <CopyButton text={manifest.redirectUrl} />
                  </div>
                ) : null}
              </div>
            ) : null}

            {!httpsReady ? (
              <p className="flex items-start gap-2 rounded-md border border-line-2 bg-surface px-3.5 py-2.5 text-ui text-muted" data-testid="slack-plain-http-note">
                <InfoIcon aria-hidden className="mt-0.5 size-[15px] shrink-0 text-faint" />
                <span>{t("slack.connect.plainHttpNote")}</span>
              </p>
            ) : null}
          </div>
        )}

        {(transport === "http" || showOAuthForm) ? (
          <div className="mt-4 space-y-3 rounded-lg border border-line-2 bg-surface p-4" data-testid="slack-oauth-form">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="slack-client-id">{t("slack.connect.clientIdLabel")}</Label>
                <Input
                  id="slack-client-id"
                  className="mt-1.5 font-mono text-xs"
                  value={clientId}
                  onChange={(event) => { setClientId(event.target.value); }}
                />
              </div>
              <div>
                <Label htmlFor="slack-client-secret">{t("slack.connect.clientSecretLabel")}</Label>
                <Input
                  id="slack-client-secret"
                  type="password"
                  autoComplete="new-password"
                  className="mt-1.5 font-mono text-xs"
                  value={clientSecret}
                  onChange={(event) => { setClientSecret(event.target.value); }}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="slack-signing-secret">{t("slack.connect.signingSecretLabel")}</Label>
              <Input
                id="slack-signing-secret"
                type="password"
                autoComplete="new-password"
                className="mt-1.5 font-mono text-xs"
                value={signingSecret}
                onChange={(event) => { setSigningSecret(event.target.value); }}
              />
            </div>
            {fieldErrors.oauth !== undefined ? <p role="alert" className="text-xs text-red">{fieldErrors.oauth}</p> : null}
            {oauthError !== null ? <p role="alert" className="text-xs text-red">{oauthError}</p> : null}
            <Button variant="primary" disabled={!httpsReady || startingOAuth} onClick={submitOAuth} data-action="slack-start-oauth">
              {startingOAuth ? <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" /> : null}
              {startingOAuth ? t("slack.connect.startingOAuth") : t("slack.connect.connectOAuth")}
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
};

export const DisconnectWorkspaceDialog = ({
  workspace,
  busy,
  error,
  onOpenChange,
  onConfirm,
}: {
  readonly workspace: SlackInstallationView | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) => (
  <AlertDialog open={workspace !== null} onOpenChange={onOpenChange}>
    <AlertDialogContent
      title={t("slack.disconnectConfirmTitle", { workspace: workspace === null ? "" : workspaceNameOf(workspace) })}
      body={t("slack.disconnectConfirmBody", { workspace: workspace === null ? "" : workspaceNameOf(workspace) })}
      cancel={t("common.cancel")}
      action={t("slack.disconnectAction")}
      onAction={onConfirm}
      pending={{ busy, label: t("slack.disconnecting"), error }}
    />
  </AlertDialog>
);
