"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  HandIcon,
  InfoIcon,
  LockIcon,
  PauseCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useState } from "react";

import { galleryConnectorBySlug, isGalleryConnectorSlug } from "@ostra/domain/connector-gallery";
import { projectIdSchema } from "@ostra/protocol";
import type { LibraryItemId } from "@ostra/protocol";

import { RemoveButton } from "@/components/agent-profiles/rules-section";
import { useShellActions } from "@/components/shell/actions/shell-actions";
import { PageFrame, PropGroup, PropRow } from "@/components/shell/page-frame";
import { projectColour } from "@/components/shell/project-colour";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Dot } from "@/components/ui/status";
import { Switch } from "@/components/ui/switch";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { ConnectorMark } from "./connector-icons";
import type { ConnectorDetail, ConnectorItem, ConnectorProjectOption } from "./connectors-model";
import { ageWords, dayText, hashText } from "./library-model";
import type { SourceRule } from "./library-model";

// Milestone 16 (F-173/c4, F-175/c1, c5, F-176/c4, F-177/c4, F-179/c1, c3):
// Installed connector detail page matching `connector-detail-scoping.png` and
// `connector-health-and-tools-diff.png`. Plain words on the surface; OAuth issuer, scopes,
// registration mode and canonical `toolListHash` behind folded Details; never displays secrets.

export type ConnectorDetailTab = "attention" | "access" | "tools" | "used-by";

/** Vendor display title from gallery slug (or connector name for custom servers). */
export const vendorTitleOf = (connector: Pick<ConnectorDetail, "gallerySlug" | "name">): string => {
  if (connector.gallerySlug !== null && isGalleryConnectorSlug(connector.gallerySlug)) {
    return galleryConnectorBySlug(connector.gallerySlug)?.title ?? connector.name;
  }
  return connector.name;
};

/** Total count of pending tool diff changes (added + changed + removed). */
export const pendingDiffCount = (diff: ConnectorDetail["pendingToolDiff"]): number =>
  diff === null ? 0 : diff.added.length + diff.changed.length + diff.removed.length;

/** Count of attention items waiting on an org admin (`needs_reauth` and/or `tools_changed`). */
export const attentionCountOf = (connector: Pick<ConnectorDetail, "healthState" | "pendingToolDiff">): number =>
  (connector.healthState === "needs_reauth" ? 1 : 0) +
  (connector.healthState === "tools_changed" || pendingDiffCount(connector.pendingToolDiff) > 0 ? 1 : 0);

/** Tabs shown on a connector's detail page (`Attention` first whenever an alert is active). */
export const connectorTabsOf = (connector: Pick<ConnectorDetail, "healthState" | "pendingToolDiff">): readonly ConnectorDetailTab[] => [
  ...(attentionCountOf(connector) > 0 ? (["attention"] as const) : []),
  "access",
  "tools",
  "used-by",
];

/** Active tab: the one in `?tab=` if valid, else `attention` when alerts exist, else `access`. */
export const connectorTabOf = (
  connector: Pick<ConnectorDetail, "healthState" | "pendingToolDiff">,
  asked: string | null,
): ConnectorDetailTab => {
  const tabs = connectorTabsOf(connector);
  const matched = tabs.find((tab) => tab === asked);
  if (matched !== undefined) return matched;
  return tabs[0] ?? "access";
};

const authBadgeText = (connector: Pick<ConnectorDetail, "authMode" | "oauth">): string => {
  if (connector.oauth !== null) {
    switch (connector.oauth.registrationMode) {
      case "cimd":
        return t("library.connectorDetail.authOAuthCimd");
      case "dcr":
        return t("library.connectorDetail.authOAuthDcr");
      case "preregistered":
        return t("library.connectorDetail.authOAuthPrereg");
      default:
        return connector.oauth.registrationMode satisfies never;
    }
  }
  switch (connector.authMode) {
    case "google_service_account":
      return t("library.connectorDetail.authGoogleSa");
    case "notion_rest_token":
      return t("library.connectorDetail.authNotionRest");
    case "bearer_token":
      return t("library.connectorDetail.authBearer");
    case "oauth":
    case "oauth_client_credentials":
      return t("library.connectorDetail.authOAuthPrereg");
    case "custom":
      return t("library.connectorDetail.authCustom");
    default:
      return connector.authMode satisfies never;
  }
};

const registrationText = (mode: NonNullable<ConnectorDetail["oauth"]>["registrationMode"]): string => {
  switch (mode) {
    case "cimd":
      return t("library.connectorDetail.regCimd");
    case "dcr":
      return t("library.connectorDetail.regDcr");
    case "preregistered":
      return t("library.connectorDetail.regPrereg");
    default:
      return mode satisfies never;
  }
};

const shortHash = (hash: string | null): string => (hash === null ? "—" : hashText(hash));

const writeToggleTitle = (connector: Pick<ConnectorDetail, "gallerySlug" | "name">): string => {
  if (connector.gallerySlug === "notion") return t("library.connectorDetail.allowEditsNotion");
  if (connector.gallerySlug === "google-docs") return t("library.connectorDetail.allowEditsGoogleDocs");
  return t("library.connectorDetail.allowEditsVendor", { vendor: vendorTitleOf(connector) });
};

// ---------- Header (`connector-detail-scoping.png` & `connector-health-and-tools-diff.png`) ----------

export const ConnectorHeader = ({ connector }: { readonly connector: ConnectorDetail }) => {
  const diffTotal = pendingDiffCount(connector.pendingToolDiff);
  const workspace = connector.externalIdentity?.workspaceName ?? connector.externalIdentity?.projectId ?? null;
  const account = connector.externalIdentity?.serviceAccountEmail ?? connector.externalIdentity?.accountLabel ?? null;
  const installer = connector.oauth?.authorizedBy.name ?? connector.installedBy.name ?? t("library.someone");
  const connectedAt = connector.oauth?.authorizedAt ?? connector.installedAt;

  return (
    <div className="flex items-center gap-[13px]" data-testid="connector-header">
      <ConnectorMark gallerySlug={connector.gallerySlug} name={connector.name} size="lg" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="page-title m-0 text-[25px] leading-tight">{connector.name}</h1>
          {connector.healthState === "active" && diffTotal === 0 ? (
            <span
              data-testid="connector-status-badge"
              data-health="active"
              className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-[5px] border border-line-2 bg-surface px-2 text-[12px] font-medium text-text-2"
            >
              <Dot tone="green" className="size-1.5 shadow-none" />
              {t("library.connectorDetail.statusConnected")}
            </span>
          ) : null}
          {connector.healthState === "needs_reauth" ? (
            <span
              data-testid="connector-status-badge"
              data-health="needs_reauth"
              className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-[5px] border border-amber/45 bg-surface px-2 text-[12px] font-medium text-amber-text"
            >
              <Dot tone="amber" className="size-1.5 shadow-none" />
              {t("library.connectorDetail.statusNeedsReconnect")}
            </span>
          ) : null}
          {connector.healthState === "tools_changed" || diffTotal > 0 ? (
            <span
              data-testid="connector-tools-changed-badge"
              className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-[5px] border border-line-2 bg-surface px-2 text-[12px] font-medium text-teal"
            >
              {t("library.connectorDetail.statusToolsChanged", { n: Math.max(1, diffTotal) })}
            </span>
          ) : null}
          {connector.healthState === "disconnected" ? (
            <span
              data-testid="connector-status-badge"
              data-health="disconnected"
              className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-[5px] border border-red/45 bg-surface px-2 text-[12px] font-medium text-red"
            >
              {t("library.connectorDetail.statusDisconnected")}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13.5px] text-muted" data-testid="connector-identity-line">
          {workspace === null ? null : (
            <>
              <span>{workspace}</span>
              <span aria-hidden className="text-faint">·</span>
            </>
          )}
          {account === null ? null : (
            <>
              <span>
                {t("library.connectorDetail.signedInAs", { account })}
              </span>
              <span aria-hidden className="text-faint">·</span>
            </>
          )}
          <span>{t("library.connectorDetail.connectedByOn", { name: installer, date: dayText(connectedAt) })}</span>
        </p>
      </div>
    </div>
  );
};

// ---------- Attention banners (`connector-health-and-tools-diff.png`, F-179/c1, c3) ----------

export const NeedsReconnectBanner = ({
  connector,
  reconnecting,
  rechecking,
  onReconnect,
  onRecheck,
}: {
  readonly connector: ConnectorDetail;
  readonly reconnecting: boolean;
  readonly rechecking: boolean;
  readonly onReconnect: () => void;
  readonly onRecheck: () => void;
}) => {
  const vendor = vendorTitleOf(connector);
  const existingScopes = connector.oauth?.scopesGranted ?? [];
  const neededScopes = (connector.oauth?.scopesNeeded ?? []).filter((scope) => !existingScopes.includes(scope));
  const invalidGrant = connector.lastErrorCode === "invalid_grant";

  return (
    <section
      aria-label={t("library.connectorHealth.reconnectTitle", { name: connector.name })}
      data-testid="needs-reconnect-banner"
      className="mt-3.5 max-w-[740px] rounded-r-[8px] border border-l-(length:--rule-needs-you) border-line border-l-amber bg-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-amber-text">
          <HandIcon aria-hidden className="size-[14px]" />
          {t("library.connectorHealth.needsYouBadge")}
        </span>
        {connector.lastHealthCheckAt === null ? null : (
          <span className="ml-auto text-[12px] text-faint">
            {t("library.connectorHealth.recordedAt", { when: ageWords(connector.lastHealthCheckAt) })}
          </span>
        )}
      </div>

      <h2 className="mt-1 text-[14.5px] font-semibold text-text">
        {t("library.connectorHealth.reconnectTitle", { name: connector.name })}
      </h2>
      <p className="mt-[5px] text-[13.5px] leading-[1.5] text-muted">
        {invalidGrant
          ? t("library.connectorHealth.invalidGrantBody", { vendor })
          : t("library.connectorHealth.unauthorizedBody", { vendor })}
        {neededScopes.length > 0 ? ` ${t("library.connectorHealth.stepUpSentence", { vendor })}` : ""}
      </p>

      {existingScopes.length > 0 || neededScopes.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-muted" data-testid="reconnect-scope-union">
          <span>{t("library.connectorHealth.combinedScopesLead")}</span>
          {existingScopes.map((scope) => (
            <span
              key={scope}
              className="inline-flex items-center rounded-[4px] border border-line-2 bg-bg px-1.5 py-px font-mono text-[12px] text-text-2"
            >
              {scope}
            </span>
          ))}
          {neededScopes.map((scope) => (
            <span
              key={scope}
              data-step-up-scope={scope}
              className="inline-flex items-center rounded-[4px] border border-teal bg-bg px-1.5 py-px font-mono text-[12px] text-teal"
            >
              {`+ ${scope}`}
            </span>
          ))}
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
        {connector.canManage ? (
          <>
            <Button
              variant="amber"
              disabled={reconnecting}
              onClick={onReconnect}
              data-action="reconnect-connector"
            >
              {t("library.connectorHealth.reconnectButton", { vendor })}
              <ExternalLinkIcon aria-hidden className="size-[13px]" />
            </Button>
            <Button variant="ghost" disabled={rechecking} onClick={onRecheck} data-action="recheck-from-banner">
              {rechecking ? t("library.connectorDetail.checkingHealth") : t("library.connectorHealth.checkAgain")}
            </Button>
          </>
        ) : null}
        <span className="text-[12.5px] text-faint" data-testid="reconnect-non-blocking-note">
          {t("library.connectorHealth.nonBlockingNote", { vendor })}
        </span>
      </div>
    </section>
  );
};

export const ToolsChangedPanel = ({
  connector,
  organization,
  sourceRule,
  accepting,
  dismissing,
  onAccept,
  onDismiss,
}: {
  readonly connector: ConnectorDetail;
  readonly organization: string;
  readonly sourceRule: SourceRule;
  readonly accepting: boolean;
  readonly dismissing: boolean;
  readonly onAccept: () => void;
  readonly onDismiss: () => void;
}) => {
  const diff = connector.pendingToolDiff ?? { added: [], removed: [], changed: [] };
  const changedSet = new Set([...diff.added, ...diff.removed, ...diff.changed]);
  const unchanged = connector.toolNames.filter((name) => !changedSet.has(name));
  const listed = sourceRule === "listed";

  return (
    <section
      aria-label={t("library.connectorHealth.toolsChangedTitle", { name: connector.name })}
      data-testid="tools-changed-panel"
      className="mt-4 max-w-[740px]"
    >
      <div className="flex flex-wrap items-start gap-3 border-l-2 border-line-3 py-2 pl-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-[14.5px] font-semibold text-text">
            <ShieldAlertIcon aria-hidden className="size-[15px] shrink-0 text-teal" />
            <span>{t("library.connectorHealth.toolsChangedTitle", { name: connector.name })}</span>
            {connector.lastHealthCheckAt === null ? null : (
              <span className="text-[12.5px] font-normal text-faint">
                · {t("library.connectorHealth.detectedAt", { when: ageWords(connector.lastHealthCheckAt) })}
              </span>
            )}
          </div>
          <p className="mt-1 text-[13px] leading-[1.45] text-muted">{t("library.connectorHealth.toolsChangedSubtitle")}</p>
        </div>
        {connector.canManage ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button disabled={dismissing || accepting} onClick={onDismiss} data-action="dismiss-tool-changes">
              {t("library.connectorHealth.dismiss")}
            </Button>
            <Button variant="primary" disabled={accepting || dismissing} onClick={onAccept} data-action="accept-tool-changes">
              <CheckIcon aria-hidden className="size-[14px]" />
              {accepting ? t("library.connectorHealth.accepting") : t("library.connectorHealth.acceptNewTools")}
            </Button>
          </div>
        ) : null}
      </div>

      {listed ? (
        <div
          data-testid="tools-changed-listed-pause"
          className="mt-2.5 flex items-start gap-2 border-l-2 border-line-3 py-0.5 pl-3 text-[13px] leading-[1.45] text-muted"
        >
          <PauseCircleIcon aria-hidden className="mt-0.5 size-[15px] shrink-0 text-faint" />
          <p>
            <strong className="font-medium text-text">{t("library.connectorHealth.pausedListedTitle")}</strong>{" "}
            {t("library.connectorHealth.pausedListedBody", { organization: organization || "this organization" })}
          </p>
        </div>
      ) : (
        <p className="mt-2 pl-3.5 text-[12.5px] text-faint" data-testid="tools-changed-any-warn">
          {t("library.connectorHealth.warnAnyBody")}
        </p>
      )}

      <div className="mt-2.5 overflow-hidden rounded-[8px] border border-line-2 bg-bg" data-testid="tools-diff-frame">
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5 text-[12.5px] text-muted">
          <span>{t("library.connectorHealth.toolListHashLabel")}</span>
          <span className="font-mono text-[12px] text-text-2" data-testid="tools-diff-hash">
            {`${shortHash(connector.toolListHash)} → ${shortHash(connector.pendingToolListHash)}`}
          </span>
          <span className="ml-auto inline-flex gap-2 font-mono text-[12px] font-medium">
            {diff.added.length > 0 ? <span className="text-green">{`+${String(diff.added.length)}`}</span> : null}
            {diff.changed.length > 0 ? <span className="text-teal">{`~${String(diff.changed.length)}`}</span> : null}
            {diff.removed.length > 0 ? <span className="text-red">{`−${String(diff.removed.length)}`}</span> : null}
          </span>
        </div>

        <ul>
          {diff.added.map((tool) => (
            <li
              key={`add:${tool}`}
              data-tool-diff="added"
              data-tool-name={tool}
              className="grid min-h-[38px] grid-cols-[20px_minmax(0,190px)_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line bg-(--diff-add) px-3 py-1.5 text-[13px] last:border-b-0"
            >
              <span className="text-center font-mono text-[14px] font-semibold text-green">+</span>
              <span className="truncate font-mono text-[13px] font-medium text-text">{tool}</span>
              <span className="hidden text-[12.5px] text-muted sm:block">{t("library.connectorHealth.descAdded")}</span>
              <span className="whitespace-nowrap rounded-[4px] border border-green/35 px-1.5 py-px text-[11.5px] font-medium text-green">
                {t("library.connectorHealth.tagAdded")}
              </span>
            </li>
          ))}
          {diff.changed.map((tool) => (
            <li
              key={`chg:${tool}`}
              data-tool-diff="changed"
              data-tool-name={tool}
              className="grid min-h-[38px] grid-cols-[20px_minmax(0,190px)_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0"
            >
              <span className="text-center font-mono text-[14px] font-semibold text-teal">~</span>
              <span className="truncate font-mono text-[13px] font-medium text-text">{tool}</span>
              <span className="hidden text-[12.5px] text-muted sm:block">{t("library.connectorHealth.descChanged")}</span>
              <span className="whitespace-nowrap rounded-[4px] border border-teal/35 px-1.5 py-px text-[11.5px] font-medium text-teal">
                {t("library.connectorHealth.tagChanged")}
              </span>
            </li>
          ))}
          {diff.removed.map((tool) => (
            <li
              key={`del:${tool}`}
              data-tool-diff="removed"
              data-tool-name={tool}
              className="grid min-h-[38px] grid-cols-[20px_minmax(0,190px)_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line bg-(--diff-del) px-3 py-1.5 text-[13px] last:border-b-0"
            >
              <span className="text-center font-mono text-[14px] font-semibold text-red">−</span>
              <span className="truncate font-mono text-[13px] font-medium text-text">{tool}</span>
              <span className="hidden text-[12.5px] text-muted sm:block">{t("library.connectorHealth.descRemoved")}</span>
              <span className="whitespace-nowrap rounded-[4px] border border-red/35 px-1.5 py-px text-[11.5px] font-medium text-red">
                {t("library.connectorHealth.tagRemoved")}
              </span>
            </li>
          ))}
          {unchanged.length > 0 ? (
            <li className="flex min-h-[34px] items-center gap-1.5 px-3 py-1.5 text-[12.5px] text-faint">
              <ChevronRightIcon aria-hidden className="size-3.5" />
              <span className="truncate">
                {t("library.connectorHealth.unchangedSummary", {
                  n: unchanged.length,
                  sample: `${unchanged.slice(0, 3).join(", ")}${unchanged.length > 3 ? ` and ${String(unchanged.length - 3)} more` : ""}`,
                })}
              </span>
            </li>
          ) : null}
        </ul>
      </div>
    </section>
  );
};

// ---------- Access & Settings sections (`connector-detail-scoping.png`) ----------

export const ConnectorScopingSection = ({
  connector,
  projects,
  siblingConnections,
  saving,
  error,
  onSave,
}: {
  readonly connector: ConnectorDetail;
  readonly projects: readonly ConnectorProjectOption[];
  readonly siblingConnections: readonly ConnectorItem[];
  readonly saving: boolean;
  readonly error: string | null;
  readonly onSave: (input: { readonly projectScope: "all" | "selected"; readonly projectIds: readonly string[] }) => void;
}) => {
  const id = useId();
  const [scope, setScope] = useState<"all" | "selected">(connector.projectScope);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(connector.projects.map((p) => p.projectId)),
  );

  const vendor = vendorTitleOf(connector);
  const target = connector.externalIdentity?.workspaceName ?? connector.name;
  const savedSet = new Set<string>(connector.projects.map((p) => p.projectId));
  const dirty =
    scope !== connector.projectScope ||
    (scope === "selected" &&
      (selectedIds.size !== savedSet.size || [...selectedIds].some((projectId) => !savedSet.has(projectId))));

  const toggleProject = (projectId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  /** Sibling connection of the same vendor serving `projectId`, if any (e.g. `Uses Notion — Globex`). */
  const siblingFor = (projectId: string): string | null => {
    const found = siblingConnections.find(
      (sib) => sib.projectScope === "selected" && sib.projects.some((p) => p.projectId === projectId),
    );
    return found?.name ?? null;
  };

  const countLabel =
    scope === "all"
      ? t("library.connectorDetail.allProjectsCount", { total: projects.length })
      : t("library.connectorDetail.scopedCount", { n: selectedIds.size, total: projects.length });

  return (
    <section className="mt-[18px] max-w-[720px]" aria-label={t("library.connectorDetail.projectAccessHeading")} data-testid="connector-project-scoping">
      <div className="mb-1.5 flex flex-wrap items-baseline gap-2">
        <h2 className="text-[14.5px] font-semibold text-text">{t("library.connectorDetail.projectAccessHeading")}</h2>
        <span className="text-[12.5px] text-faint">{t("library.connectorDetail.projectAccessSub")}</span>
        {projects.length > 0 ? <span className="ml-auto text-[12.5px] text-muted" data-testid="scoping-count">{countLabel}</span> : null}
      </div>
      <p className="text-[13px] leading-[1.45] text-muted">{t("library.connectorDetail.projectAccessHelp")}</p>

      <RadioGroup
        value={scope}
        disabled={!connector.canManage || saving}
        onValueChange={(next) => { if (next === "all" || next === "selected") setScope(next); }}
        aria-label={t("library.connectorDetail.projectAccessHeading")}
        className="mt-2.5 overflow-hidden rounded-[8px] border border-line-2 bg-surface"
      >
        <label
          htmlFor={`${id}-all`}
          className={cn(
            "grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 px-3 py-2",
            connector.canManage && "cursor-pointer",
            scope === "all" && "bg-sel",
          )}
        >
          <RadioGroupItem id={`${id}-all`} value="all" className="mt-0.5" data-scope-radio="all" />
          <span>
            <span className="block text-[13.5px] font-medium text-text">{t("library.connect.allProjects")}</span>
            <span className="mt-px block text-[12.5px] text-muted">
              {t("library.connectorDetail.allProjectsDesc", { name: connector.name })}
            </span>
          </span>
        </label>

        <div
          className={cn(
            "grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 border-t border-line px-3 py-2",
            scope === "selected" && "bg-sel",
          )}
        >
          <RadioGroupItem id={`${id}-selected`} value="selected" className="mt-0.5" data-scope-radio="selected" />
          <div className="min-w-0">
            <label htmlFor={`${id}-selected`} className={cn("block text-[13.5px] font-medium text-text", connector.canManage && "cursor-pointer")}>
              {t("library.connect.selectedProjects")}
            </label>
            <p className="mt-px text-[12.5px] text-muted">
              {t("library.connectorDetail.selectedProjectsDesc", { target })}
            </p>
            {scope === "selected" ? (
              <ul className="mt-2 overflow-hidden rounded-[7px] border border-line bg-bg" data-testid="scoping-project-list">
                {(projects.length > 0 ? projects : connector.projects.map((p) => ({ id: p.projectId, name: p.name }))).map((project) => {
                  const checked = selectedIds.has(project.id);
                  const rowId = `${id}-p-${project.id}`;
                  const otherName = checked ? null : siblingFor(project.id);
                  return (
                    <li key={project.id} className="border-b border-line last:border-b-0">
                      <label
                        htmlFor={rowId}
                        data-scoping-project={project.name}
                        className={cn(
                          "flex min-h-[44px] items-center gap-[9px] px-3 text-[14px] sm:min-h-[40px]",
                          connector.canManage && "cursor-pointer hover:bg-hover",
                        )}
                      >
                        <Checkbox
                          id={rowId}
                          tone="teal"
                          checked={checked}
                          disabled={!connector.canManage || saving}
                          onCheckedChange={() => { toggleProject(project.id); }}
                        />
                        <span
                          aria-hidden
                          className="size-2 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: projectColour(project.id) }}
                        />
                        <span className="truncate font-mono text-[13.5px] font-medium text-text">{project.name}</span>
                        {!checked ? (
                          <span className="ml-auto whitespace-nowrap text-[12.5px] text-faint">
                            {otherName !== null
                              ? t("library.connectorDetail.usesOther", { name: otherName })
                              : t("library.connectorDetail.noVendorAccess", { vendor })}
                          </span>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </div>
      </RadioGroup>

      <div
        data-testid="scoping-box-release-note"
        className="mt-2.5 flex items-start gap-2 border-l-2 border-line-3 py-0.5 pl-3 text-[13px] leading-[1.45] text-muted"
      >
        <InfoIcon aria-hidden className="mt-0.5 size-[15px] shrink-0 text-faint" />
        <span>{t("library.connectorDetail.boxReleaseNote")}</span>
      </div>

      {connector.canManage ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            className="h-[44px] sm:h-[30px]"
            disabled={saving || !dirty || (scope === "selected" && selectedIds.size === 0)}
            onClick={() => { onSave({ projectScope: scope, projectIds: [...selectedIds] }); }}
            data-action="save-project-access"
          >
            {saving ? t("library.connectorDetail.saving") : t("library.connectorDetail.saveProjectAccess")}
          </Button>
          <span className="text-[12.5px] text-faint">{t("library.connectorDetail.changesApplyNextTurn")}</span>
        </div>
      ) : (
        <p className="mt-2.5 text-[12.5px] text-faint" data-testid="scoping-readonly-note">
          {t("library.connectorDetail.memberReadOnlyScope")}
        </p>
      )}
      {error === null ? null : <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
    </section>
  );
};

export const ConnectorPermissionsSection = ({
  connector,
  pending,
  error,
  onToggleWrite,
}: {
  readonly connector: ConnectorDetail;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onToggleWrite: (writeEnabled: boolean) => void;
}) => {
  const id = useId();
  return (
    <section className="mt-5 max-w-[720px]" aria-label={t("library.connectorDetail.permissionsHeading")} data-testid="connector-permissions">
      <h2 className="mb-2 text-[14.5px] font-semibold text-text">{t("library.connectorDetail.permissionsHeading")}</h2>
      <div className="flex items-start gap-[11px]">
        <Switch
          id={id}
          checked={connector.writeEnabled}
          disabled={!connector.canManage || pending}
          onCheckedChange={onToggleWrite}
          className="mt-0.5"
          data-testid="connector-write-switch"
        />
        <label htmlFor={id} className={cn("min-w-0", connector.canManage && "cursor-pointer")}>
          <span className="block text-[13.5px] font-medium leading-[1.35] text-text">{writeToggleTitle(connector)}</span>
          <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-muted">
            {connector.writeEnabled ? t("library.connectorDetail.readOnlyOnHelp") : t("library.connectorDetail.readOnlyOffHelp")}
          </span>
        </label>
      </div>
      {error === null ? null : <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
    </section>
  );
};

export const ConnectorDetailsDisclosure = ({ connector, defaultOpen = false }: {
  readonly connector: ConnectorDetail;
  readonly defaultOpen?: boolean;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="mt-4 max-w-[720px] overflow-hidden rounded-[7px] border border-line bg-surface" data-testid="connector-technical-disclosure">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((now) => !now); }}
        className="flex h-[34px] w-full items-center gap-[7px] px-[11px] text-left text-[13px] font-medium text-text-2 hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal"
        data-action="toggle-connector-details"
      >
        <ChevronRightIcon aria-hidden className={cn("size-[14px] shrink-0 text-faint transition-transform", open && "rotate-90")} />
        <span>{t("library.connectorDetail.detailsToggle")}</span>
        <span className="truncate text-[12.5px] font-normal text-faint">{t("library.connectorDetail.detailsToggleHint")}</span>
      </button>
      {open ? (
        <dl className="grid grid-cols-[118px_minmax(0,1fr)] gap-y-1.5 border-t border-line px-3 py-2.5 text-[12.5px]" data-testid="connector-technical-body">
          <dt className="text-faint">{t("library.connectorDetail.authLabel")}</dt>
          <dd className="text-text-2">{authBadgeText(connector)}</dd>
          {connector.oauth !== null ? (
            <>
              <dt className="text-faint">{t("library.connectorDetail.registrationLabel")}</dt>
              <dd className="text-text-2">{registrationText(connector.oauth.registrationMode)}</dd>
              <dt className="text-faint">{t("library.connectorDetail.issuerLabel")}</dt>
              <dd className="truncate font-mono text-text-2">{connector.oauth.issuer}</dd>
              <dt className="text-faint">{t("library.connectorDetail.resourceLabel")}</dt>
              <dd className="truncate font-mono text-text-2">{connector.oauth.resource}</dd>
              <dt className="text-faint">{t("library.connectorDetail.scopesLabel")}</dt>
              <dd className="font-mono text-text-2">{connector.oauth.scopesGranted.join(" ") || "—"}</dd>
            </>
          ) : null}
          <dt className="text-faint">{t("library.connectorDetail.tokensLabel")}</dt>
          <dd className="inline-flex items-center gap-1.5 text-text-2">
            <LockIcon aria-hidden className="size-3 text-faint" />
            {t("library.connectorDetail.inSecretStore")}
          </dd>
          <dt className="text-faint">{t("library.connectorDetail.toolHashLabel")}</dt>
          <dd className="font-mono text-text-2" title={connector.toolListHash ?? undefined}>{shortHash(connector.toolListHash)}</dd>
        </dl>
      ) : null}
    </div>
  );
};

// ---------- Right Properties Panel (`connector-detail-scoping.png` & `connector-health-and-tools-diff.png`) ----------

export const ConnectorPropertiesPanel = ({
  connector,
  siblingConnections,
  sourceRule,
  everyProfilePending,
  onToggleEveryProfile,
  attachNode,
}: {
  readonly connector: ConnectorDetail;
  readonly siblingConnections: readonly ConnectorItem[];
  readonly sourceRule: SourceRule;
  readonly everyProfilePending: boolean;
  readonly onToggleEveryProfile: (everyProfile: boolean) => void;
  readonly attachNode?: React.ReactNode;
}) => {
  const id = useId();
  const vendor = vendorTitleOf(connector);
  const diffTotal = pendingDiffCount(connector.pendingToolDiff);
  const hasAttention = attentionCountOf(connector) > 0;
  const workspace = connector.externalIdentity?.workspaceName ?? connector.externalIdentity?.projectId ?? null;
  const account = connector.externalIdentity?.serviceAccountEmail ?? connector.externalIdentity?.accountLabel ?? null;
  const connectedBy = connector.oauth?.authorizedBy.name ?? connector.installedBy.name ?? t("library.someone");
  const connectedAt = connector.oauth?.authorizedAt ?? connector.installedAt;

  return (
    <div data-testid="connector-properties">
      {hasAttention ? (
        <PropGroup title={t("library.connectorDetail.healthGroup")}>
          <PropRow label={t("library.connectorDetail.statusLabel")}>
            {connector.healthState === "needs_reauth" ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-text">
                <Dot tone="amber" className="size-1.5 shadow-none" />
                {t("library.connectorDetail.statusNeedsReconnect")}
              </span>
            ) : (
              <span className="text-teal">{t("library.connectorDetail.statusToolsChanged", { n: Math.max(1, diffTotal) })}</span>
            )}
          </PropRow>
          {connector.lastErrorCode === null ? null : (
            <PropRow label={t("library.connectorDetail.lastErrorLabel")}>
              <span className="font-mono text-[12.5px] text-text">{connector.lastErrorCode}</span>
            </PropRow>
          )}
          {connector.healthState === "needs_reauth" ? (
            <PropRow label={t("library.connectorDetail.dispatchLabel")}>{t("library.connectorDetail.dispatchOmitted")}</PropRow>
          ) : null}
          {diffTotal > 0 ? (
            <PropRow label={t("library.connectorDetail.toolCheckLabel")}>
              <span className="text-teal">
                {plural(diffTotal, "library.connectorDetail.toolCheckWaitingOne", "library.connectorDetail.toolCheckWaitingMany")}
              </span>
            </PropRow>
          ) : null}
          <PropRow label={t("library.connectorDetail.sourceRuleLabel")}>
            {sourceRule === "listed"
              ? t("library.connectorDetail.sourceRuleListedPaused")
              : t("library.connectorDetail.sourceRuleAnyWarn")}
          </PropRow>
        </PropGroup>
      ) : (
        <PropGroup title={t("library.connectorDetail.connectionGroup")}>
          <PropRow label={t("library.connectorDetail.statusLabel")}>
            <span className="inline-flex items-center gap-1.5 text-green">
              <Dot tone="green" className="size-1.5 shadow-none" />
              {t("library.connectorDetail.statusConnected")}
            </span>
          </PropRow>
          {workspace === null ? null : <PropRow label={t("library.connectorDetail.workspaceLabel")}><span className="truncate">{workspace}</span></PropRow>}
          {account === null ? null : <PropRow label={t("library.connectorDetail.accountLabel")}><span className="truncate font-mono text-[12.5px]">{account}</span></PropRow>}
          <PropRow label={t("library.connectorDetail.connectedByLabel")}>
            <Avatar name={connectedBy} className="size-5 text-[10px]" />
            <span className="truncate">{connectedBy}</span>
          </PropRow>
          <PropRow label={t("library.connectorDetail.connectedLabel")}>{dayText(connectedAt)}</PropRow>
          {connector.lastHealthCheckAt === null ? null : (
            <PropRow label={t("library.connectorDetail.lastCheckLabel")}>{ageWords(connector.lastHealthCheckAt)}</PropRow>
          )}
        </PropGroup>
      )}

      <PropGroup
        title={
          <span className="flex items-center gap-1.5">
            <span>{t("library.item.usedByGroup")}</span>
            <span className="font-mono text-[11.5px] font-normal text-faint">
              {connector.everyProfile ? "" : connector.profiles.length}
            </span>
          </span>
        }
      >
        <div className="flex min-h-8 items-center gap-2 text-ui">
          <span id={`${id}-every`} className="text-muted">{t("library.row.everyProfile")}</span>
          <Switch
            className="ml-auto"
            aria-labelledby={`${id}-every`}
            checked={connector.everyProfile}
            disabled={!connector.canManage || everyProfilePending}
            onCheckedChange={onToggleEveryProfile}
            data-testid="every-profile-switch"
          />
          <span className="w-7 text-sm text-faint">{connector.everyProfile ? t("library.item.on") : t("library.item.off")}</span>
        </div>
        {connector.everyProfile
          ? null
          : connector.profiles.map((profile) => (
              <div key={profile.profileId} className="flex h-8 items-center gap-2.5 text-ui">
                <SlidersHorizontalIcon aria-hidden className="size-[14px] text-faint" />
                <Link href={`/organization/agent-profiles/${profile.profileId}`} className="truncate hover:underline">
                  {profile.name}
                </Link>
              </div>
            ))}
        {connector.canManage && !connector.everyProfile ? attachNode : null}
      </PropGroup>

      {siblingConnections.length > 0 ? (
        <PropGroup title={t("library.connectorDetail.otherConnections", { vendor })} data-testid="other-vendor-connections">
          {siblingConnections.map((sibling) => (
            <Link
              key={sibling.itemId}
              href={`/organization/skills/${sibling.itemId}`}
              data-sibling-connection={sibling.name}
              className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-2 py-1.5 hover:bg-hover"
            >
              <ConnectorMark gallerySlug={sibling.gallerySlug} name={sibling.name} size="sm" />
              <span className="min-w-0">
                <span className="block truncate text-[13.5px] font-medium text-text">{sibling.name}</span>
                <span className="block truncate text-[12px] text-faint">
                  {sibling.projectScope === "all"
                    ? t("library.connectors.scopeAllShort")
                    : t("library.connectorDetail.otherScopeOnly", {
                        projects: sibling.projects.map((p) => p.name).join(", ") || "0 projects",
                      })}
                </span>
              </span>
              <Dot tone={sibling.healthState === "needs_reauth" ? "amber" : "green"} className="size-1.5 shadow-none" />
            </Link>
          ))}
        </PropGroup>
      ) : null}

      <PropGroup title={t("library.connectorDetail.technicalDetails")}>
        <PropRow label={t("library.connectorDetail.authLabel")}>{authBadgeText(connector)}</PropRow>
        {connector.oauth === null ? null : (
          <PropRow label={t("library.connectorDetail.issuerLabel")}>
            <span className="truncate font-mono text-[12px]">{connector.oauth.issuer.replace(/^https?:\/\//, "")}</span>
          </PropRow>
        )}
        <PropRow label={t("library.connectorDetail.tokensLabel")}>
          <LockIcon aria-hidden className="size-3 shrink-0 text-faint" />
          <span>{t("library.connectorDetail.inSecretStore")}</span>
        </PropRow>
        <PropRow label={t("library.connectorDetail.toolHashLabel")}>
          <span className="truncate font-mono text-[12px]" title={connector.toolListHash ?? undefined}>
            {shortHash(connector.toolListHash)}
          </span>
        </PropRow>
        {connector.pendingToolListHash === null ? null : (
          <PropRow label={t("library.connectorDetail.pendingHashLabel")}>
            <span className="truncate font-mono text-[12px]" title={connector.pendingToolListHash}>
              {shortHash(connector.pendingToolListHash)}
            </span>
          </PropRow>
        )}
        <PropRow label={t("library.connectorDetail.auditLabel")}>{t("library.connectorDetail.auditIdsOnly")}</PropRow>
      </PropGroup>
    </div>
  );
};

// ---------- Wired Connector Detail Page ----------

const AttachConnectorProfile = ({ connector, onChanged }: {
  readonly connector: ConnectorDetail;
  readonly onChanged: () => Promise<void>;
}) => {
  const trpc = useTRPC();
  const profiles = useQuery(trpc.agentProfiles.list.queryOptions({ includeArchived: false }));
  const attach = useMutation(trpc.library.attach.mutationOptions({ onSuccess: onChanged }));
  const [open, setOpen] = useState(false);
  const offered = (profiles.data ?? []).filter((profile) => !connector.profiles.some((entry) => entry.profileId === profile.id));

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="mt-1 inline-flex h-8 items-center gap-1.5 text-ui text-teal hover:underline [&_svg]:size-[13px]" data-action="attach-to-profile">
          <PlusIcon aria-hidden /> {t("library.item.attachToProfile")}
        </PopoverTrigger>
        <PopoverContent className="w-[260px]">
          {offered.length === 0 ? (
            <p className="px-2 py-2 text-ui text-faint">{t("library.item.noProfileLeft")}</p>
          ) : (
            <ul role="listbox" aria-label={t("library.item.attachToProfile")}>
              {offered.map((profile) => (
                <li key={profile.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui hover:bg-sel focus-visible:bg-sel"
                    onClick={() => { attach.mutate({ profileId: profile.id, itemId: connector.itemId }); setOpen(false); }}
                  >
                    <SlidersHorizontalIcon aria-hidden className="size-[14px] text-faint" />
                    <span className="truncate">{profile.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </PopoverContent>
      </Popover>
      {attach.error === null ? null : <p role="alert" className="mt-1 text-sm text-red">{errorText(attach.error)}</p>}
    </>
  );
};

export const ConnectorDetailPage = ({ itemId }: { readonly itemId: LibraryItemId }) => {
  const id = useId();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const { announce } = useShellActions();

  const me = useQuery(trpc.me.get.queryOptions());
  const connectorQuery = useQuery(trpc.library.connectors.get.queryOptions({ itemId }));
  const allConnectors = useQuery(trpc.library.connectors.list.queryOptions());
  const admin = connectorQuery.data?.canManage === true;
  const projects = useQuery(trpc.projects.list.queryOptions(undefined, { enabled: admin }));
  const sourceRuleQuery = useQuery(trpc.library.sourceRule.queryOptions(undefined, { enabled: admin }));

  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(
    params.get("connected") === "1" ? t("library.connectorDetail.connectedBanner") : null,
  );

  const refreshAll = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() });
  };

  const setProjects = useMutation(
    trpc.library.connectors.setProjects.mutationOptions({
      onSuccess: async (res) => {
        await refreshAll();
        const msg =
          res.boxesReleased > 0
            ? t("library.connectorDetail.savedProjectAccessReleased", { n: res.boxesReleased })
            : t("library.connectorDetail.savedProjectAccessToast");
        setStatusMessage(msg);
        announce(msg);
      },
    }),
  );

  const setWriteEnabled = useMutation(
    trpc.library.connectors.setWriteEnabled.mutationOptions({
      onSuccess: refreshAll,
    }),
  );

  const recheck = useMutation(
    trpc.library.connectors.recheck.mutationOptions({
      onSuccess: async (res) => {
        await refreshAll();
        const msg =
          res.healthState === "needs_reauth"
            ? t("library.connectorDetail.recheckedReauth")
            : res.healthState === "tools_changed"
              ? t("library.connectorDetail.recheckedChanged")
              : t("library.connectorDetail.recheckedHealthy");
        setStatusMessage(msg);
        announce(msg);
      },
    }),
  );

  const reconnect = useMutation(
    trpc.library.connectors.startOAuth.mutationOptions({
      onSuccess: (res) => {
        if (res.kind === "authorize") {
          window.location.assign(res.authorizeUrl);
        }
      },
    }),
  );

  const acceptTools = useMutation(
    trpc.library.connectors.acceptToolChanges.mutationOptions({
      onSuccess: async () => {
        await refreshAll();
        const msg = t("library.connectorHealth.acceptedToast", { name: connectorQuery.data?.name ?? "" });
        setStatusMessage(msg);
        announce(msg);
      },
    }),
  );

  const dismissTools = useMutation(
    trpc.library.connectors.dismissToolChanges.mutationOptions({
      onSuccess: async () => {
        await refreshAll();
        const msg = t("library.connectorHealth.dismissedToast", { name: connectorQuery.data?.name ?? "" });
        setStatusMessage(msg);
        announce(msg);
      },
    }),
  );

  const disconnect = useMutation(
    trpc.library.connectors.disconnect.mutationOptions({
      onSuccess: async () => {
        await refreshAll();
        router.push("/organization/skills");
      },
    }),
  );

  const setEveryProfile = useMutation(trpc.library.setEveryProfile.mutationOptions({ onSuccess: refreshAll }));
  const detach = useMutation(trpc.library.detach.mutationOptions({ onSuccess: refreshAll }));

  const data = connectorQuery.data;
  const crumbs = [
    { label: t("shell.organization") },
    { label: t("shell.skills"), href: "/organization/skills" },
    { label: data?.name ?? "" },
  ];

  if (connectorQuery.error !== null) {
    return (
      <PageFrame crumbs={crumbs.slice(0, 2)}>
        <div className="py-10" data-testid="item-not-found">
          <h1 className="page-title">
            {connectorQuery.error.data?.code === "NOT_FOUND" ? t("library.item.notFound") : (errorText(connectorQuery.error) ?? "")}
          </h1>
          <Link href="/organization/skills" className="mt-2 inline-block text-teal hover:underline">
            {t("library.item.allItems")}
          </Link>
        </div>
      </PageFrame>
    );
  }

  if (data === undefined) {
    return (
      <PageFrame crumbs={crumbs}>
        <div aria-busy className="space-y-3">
          <Skeleton className="h-4 w-[180px]" />
          <Skeleton className="h-7 w-[240px]" />
          <Skeleton className="h-4 w-[420px]" />
        </div>
      </PageFrame>
    );
  }

  const tabs = connectorTabsOf(data);
  const tab = connectorTabOf(data, params.get("tab"));
  const setTab = (next: ConnectorDetailTab): void => {
    router.replace(`${path}?tab=${next}`, { scroll: false });
  };
  const attentionCount = attentionCountOf(data);
  const siblings = (allConnectors.data ?? []).filter(
    (entry) => entry.itemId !== data.itemId && data.gallerySlug !== null && entry.gallerySlug === data.gallerySlug,
  );
  const sourceRule: SourceRule = sourceRuleQuery.data?.rule ?? "any";
  const organization = me.data?.organization?.name ?? "";

  const actions = data.canManage ? (
    <>
      <Button
        onClick={() => { recheck.mutate({ itemId }); }}
        disabled={recheck.isPending}
        data-action="check-health"
      >
        <RefreshCwIcon aria-hidden className={recheck.isPending ? "animate-spin" : undefined} />
        <span className="hidden sm:inline">
          {recheck.isPending ? t("library.connectorDetail.checkingHealth") : t("library.connectorDetail.checkHealth")}
        </span>
      </Button>
      {data.oauth !== null ? (
        <Button
          onClick={() => { reconnect.mutate({ itemId }); }}
          disabled={reconnect.isPending}
          data-action="header-reconnect"
        >
          {t("library.connectorDetail.reconnect")}
        </Button>
      ) : null}
      <Button variant="danger" onClick={() => { setConfirmDisconnect(true); }} data-action="disconnect-connector">
        {t("library.connectorDetail.disconnect")}
      </Button>
    </>
  ) : undefined;

  const tabLabel = (entry: ConnectorDetailTab): string => {
    switch (entry) {
      case "attention":
        return t("library.connectorDetail.tabAttention");
      case "access":
        return t("library.connectorDetail.tabAccess");
      case "tools":
        return t("library.connectorDetail.tabTools");
      case "used-by":
        return t("library.connectorDetail.tabUsedBy");
      default:
        return entry satisfies never;
    }
  };

  return (
    <PageFrame
      crumbs={crumbs}
      actions={actions}
      properties={
        <ConnectorPropertiesPanel
          connector={data}
          siblingConnections={siblings}
          sourceRule={sourceRule}
          everyProfilePending={setEveryProfile.isPending}
          onToggleEveryProfile={(everyProfile) => { setEveryProfile.mutate({ itemId: data.itemId, everyProfile }); }}
          attachNode={<AttachConnectorProfile connector={data} onChanged={refreshAll} />}
        />
      }
    >
      <div data-testid="connector-detail-page" data-connector={data.name}>
        <ConnectorHeader connector={data} />

        {statusMessage === null ? null : (
          <p role="status" className="mt-2.5 text-sm text-teal" data-testid="connector-status-message">
            {statusMessage}
          </p>
        )}
        {recheck.error !== null || reconnect.error !== null || acceptTools.error !== null || dismissTools.error !== null ? (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-sm text-red">
            <CircleAlertIcon aria-hidden className="size-[14px]" />
            {errorText(recheck.error ?? reconnect.error ?? acceptTools.error ?? dismissTools.error)}
          </p>
        ) : null}

        <UnderlineTabs
          className="mt-[18px]"
          label={t("library.item.tabsLabel")}
          idPrefix={id}
          selected={tab}
          onSelect={setTab}
          tabs={tabs.map((entry) => ({
            id: entry,
            label: tabLabel(entry),
            extra:
              entry === "attention" ? (
                <span className="font-mono text-[12px] font-normal text-amber-text">{attentionCount}</span>
              ) : entry === "tools" ? (
                <span className="font-mono text-[12px] font-normal text-faint">{data.toolNames.length}</span>
              ) : entry === "used-by" ? (
                <span className="font-mono text-[12px] font-normal text-faint">
                  {data.everyProfile ? "" : data.profiles.length}
                </span>
              ) : undefined,
          }))}
        />

        <div role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} data-tab-panel={tab}>
          {tab === "attention" ? (
            <div data-testid="connector-attention-tab">
              {data.healthState === "needs_reauth" ? (
                <NeedsReconnectBanner
                  connector={data}
                  reconnecting={reconnect.isPending}
                  rechecking={recheck.isPending}
                  onReconnect={() => { reconnect.mutate({ itemId }); }}
                  onRecheck={() => { recheck.mutate({ itemId }); }}
                />
              ) : null}
              {data.healthState === "tools_changed" || pendingDiffCount(data.pendingToolDiff) > 0 ? (
                <ToolsChangedPanel
                  connector={data}
                  organization={organization}
                  sourceRule={sourceRule}
                  accepting={acceptTools.isPending}
                  dismissing={dismissTools.isPending}
                  onAccept={() => { acceptTools.mutate({ itemId }); }}
                  onDismiss={() => { dismissTools.mutate({ itemId }); }}
                />
              ) : null}
            </div>
          ) : tab === "access" ? (
            <div data-testid="connector-access-tab">
              <ConnectorScopingSection
                key={`${data.projectScope}:${data.projects.map((p) => p.projectId).join(",")}`}
                connector={data}
                projects={(projects.data ?? []).map((p) => ({ id: p.id, name: p.name, access: p.access }))}
                siblingConnections={siblings}
                saving={setProjects.isPending}
                error={setProjects.error === null ? null : errorText(setProjects.error)}
                onSave={(next) => {
                  setProjects.mutate({
                    itemId,
                    projectScope: next.projectScope,
                    projectIds: next.projectIds.map((pid) => projectIdSchema.parse(pid)),
                  });
                }}
              />
              <ConnectorPermissionsSection
                connector={data}
                pending={setWriteEnabled.isPending}
                error={setWriteEnabled.error === null ? null : errorText(setWriteEnabled.error)}
                onToggleWrite={(writeEnabled) => { setWriteEnabled.mutate({ itemId, writeEnabled }); }}
              />
              <ConnectorDetailsDisclosure connector={data} />
            </div>
          ) : tab === "tools" ? (
            <div className="mt-5 max-w-[720px]" data-testid="tools-tab">
              {data.toolNames.length === 0 ? (
                <p className="text-ui text-faint">{t("library.item.noTools")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.toolNames.map((tool) => (
                    <span
                      key={tool}
                      className="rounded-sm border border-line-2 px-2 py-0.5 font-mono text-[12px] text-text-2"
                      data-tool={tool}
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-4 max-w-[720px]" data-testid="used-by-tab">
              {data.everyProfile ? (
                <p className="text-ui text-muted">{t("library.item.onEveryProfile")}</p>
              ) : data.profiles.length === 0 ? (
                <p className="text-ui text-faint">{t("library.item.onNoProfile")}</p>
              ) : (
                <ul className="border-t border-line">
                  {data.profiles.map((profile) => (
                    <li key={profile.profileId} className="flex h-10 items-center gap-2.5 border-b border-line text-ui" data-profile={profile.name}>
                      <SlidersHorizontalIcon aria-hidden className="size-[14px] text-faint" />
                      <Link href={`/organization/agent-profiles/${profile.profileId}`} className="min-w-0 flex-1 truncate text-text hover:underline">
                        {profile.name}
                      </Link>
                      {data.canManage ? (
                        <RemoveButton
                          label={t("library.item.detachFrom", { profile: profile.name })}
                          onClick={() => { detach.mutate({ profileId: profile.profileId, itemId: data.itemId }); }}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {data.canManage && !data.everyProfile ? <AttachConnectorProfile connector={data} onChanged={refreshAll} /> : null}
              {detach.error === null ? null : <p role="alert" className="mt-1 text-sm text-red">{errorText(detach.error)}</p>}
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <AlertDialogContent
          title={t("library.connectorDetail.disconnectTitle", { name: data.name })}
          body={t("library.connectorDetail.disconnectBody")}
          cancel={t("common.cancel")}
          action={t("library.connectorDetail.disconnectConfirm")}
          pending={{
            busy: disconnect.isPending,
            label: t("library.working"),
            error: disconnect.error === null ? null : errorText(disconnect.error),
          }}
          onAction={() => { disconnect.mutate({ itemId }); }}
        />
      </AlertDialog>
    </PageFrame>
  );
};
