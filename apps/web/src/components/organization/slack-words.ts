import type { SlackInstallationId } from "@ostra/protocol";

import { shortDate } from "@/components/account/notification-words";
import { formatAge } from "@/lib/format";
import { t } from "@/lib/messages";

// Milestone 15, ticket 09 (organization-slack.md, F-057, F-167): pure helpers for Organization ›
// Slack — workspace status presentation, scope classification, HTTPS check for OAuth v2, and
// token form validation. Never handles or logs raw secret values in error strings.

export type SlackInstallState = "pending" | "active" | "failed" | "revoked";
export type SlackTransportKind = "socket_mode" | "http";

export type SlackInstallationAdminView = {
  readonly clientId: string | null;
  readonly botUserId: string | null;
  readonly appId: string | null;
  readonly scopes: readonly string[];
  readonly hasBotToken: boolean;
  readonly hasAppToken: boolean;
  readonly hasRefreshToken: boolean;
  readonly hasAppTokenRefresh: boolean;
  readonly hasClientSecret: boolean;
  readonly hasSigningSecret: boolean;
  readonly tokenExpiresAt: number | null;
  readonly appTokenExpiresAt: number | null;
  readonly socketConnectedAt: number | null;
  readonly socketLastError: string | null;
  readonly lastCheckedAt: number | null;
  readonly lastError: string | null;
};

export type SlackInstallationView = {
  readonly id: SlackInstallationId;
  readonly state: SlackInstallState;
  readonly transport: SlackTransportKind;
  readonly teamId: string | null;
  readonly teamName: string | null;
  readonly agentSessionsEnabled: boolean;
  readonly historyReplies: boolean;
  readonly createdAt: number;
  readonly revokedAt: number | null;
  readonly admin: SlackInstallationAdminView | null;
};

export type SlackManifestView = {
  readonly transport: SlackTransportKind;
  readonly redirectUrl: string;
  readonly json: string;
  readonly yaml: string;
  readonly createAppUrl: string;
};

export type SlackScopeCategory = "core" | "sessions" | "optional";

export const scopeCategory = (scope: string): SlackScopeCategory => {
  if (scope === "assistant:write") return "sessions";
  if (scope === "channels:history" || scope === "groups:history") return "optional";
  return "core";
};

export const scopeCategoryLabel = (category: SlackScopeCategory): string => {
  switch (category) {
    case "core":
      return t("slack.panel.scopeCore");
    case "sessions":
      return t("slack.panel.scopeSessions");
    case "optional":
      return t("slack.panel.scopeOptional");
    default:
      return category satisfies never;
  }
};

export type WorkspaceHealthBadge = {
  readonly kind: "connected" | "reconnecting" | "http" | "pending" | "failed" | "revoked";
  readonly tone: "green" | "grey" | "red";
  readonly label: string;
};

/**
 * Status badge for a workspace row: never amber (amber is reserved for real Needs you).
 * Active Socket Mode workspaces with a recent socket error or no socketConnectedAt yet show
 * neutral Reconnecting; HTTP mode shows HTTP mode; Failed is red; Revoked is grey.
 */
export const workspaceHealth = (row: SlackInstallationView): WorkspaceHealthBadge => {
  switch (row.state) {
    case "active":
      if (row.transport === "http") {
        return { kind: "http", tone: "green", label: t("slack.transportHttp") };
      }
      if (row.admin?.socketLastError !== null && row.admin?.socketLastError !== undefined) {
        return { kind: "reconnecting", tone: "grey", label: t("slack.statusReconnecting") };
      }
      return { kind: "connected", tone: "green", label: t("slack.statusConnected") };
    case "pending":
      return { kind: "pending", tone: "grey", label: t("slack.statusPending") };
    case "failed":
      return { kind: "failed", tone: "red", label: t("slack.statusFailed") };
    case "revoked":
      return { kind: "revoked", tone: "grey", label: t("slack.statusRevoked") };
    default:
      return row.state satisfies never;
  }
};

export const transportLabel = (transport: SlackTransportKind): string => {
  switch (transport) {
    case "socket_mode":
      return t("slack.transportSocketMode");
    case "http":
      return t("slack.transportHttp");
    default:
      return transport satisfies never;
  }
};

export const workspaceNameOf = (row: Pick<SlackInstallationView, "teamName">): string =>
  row.teamName !== null && row.teamName.trim().length > 0 ? row.teamName : t("slack.unnamedWorkspace");

export const workspaceSubtitle = (row: SlackInstallationView): string => {
  if (row.state === "revoked" && row.revokedAt !== null) {
    return t("slack.disconnectedOn", { date: shortDate(row.revokedAt) });
  }
  const date = shortDate(row.createdAt);
  return row.transport === "http" ? t("slack.connectedOverHttp", { date }) : t("slack.connectedOverSocket", { date });
};

export const isHttpsPublicUrl = (url: string): boolean => url.trim().toLowerCase().startsWith("https://");

export const httpWebhookUrls = (redirectUrl: string, installationId?: string): { readonly eventsUrl: string; readonly interactivityUrl: string } => {
  const origin = redirectUrl.replace(/\/api\/slack\/oauth\/callback\/?$/, "").replace(/\/+$/, "");
  const idPart = installationId ?? "<installation-id>";
  return {
    eventsUrl: `${origin}/webhooks/slack/${idPart}/events`,
    interactivityUrl: `${origin}/webhooks/slack/${idPart}/interactivity`,
  };
};

export type SocketModeFormDraft = {
  readonly botToken: string;
  readonly appToken: string;
};

export const validateSocketModeDraft = (draft: SocketModeFormDraft): { readonly botToken?: string; readonly appToken?: string } => {
  const bot = draft.botToken.trim();
  const app = draft.appToken.trim();
  return {
    ...(bot.length < 10 ? { botToken: t("slack.connect.botTokenRequired") } : {}),
    ...(app.length < 10 ? { appToken: t("slack.connect.appTokenRequired") } : {}),
  };
};

export const relativeTime = (at: number, now: number): string => formatAge(at, now);
