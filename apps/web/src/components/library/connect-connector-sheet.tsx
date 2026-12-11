"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  InfoIcon,
  LockIcon,
  Share2Icon,
  ShieldCheckIcon,
  UploadIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";

import { resolveGalleryConnectorUrl } from "@ostra/domain/connector-gallery";
import type { ProjectId } from "@ostra/protocol";
import { projectIdSchema } from "@ostra/protocol";

import { useShellActions } from "@/components/shell/actions/shell-actions";
import { projectColour } from "@/components/shell/project-colour";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Textarea } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { ConnectorIconTile } from "./connector-icons";
import {
  defaultConnectionLabel,
  needsPreregisteredOAuth,
  parseServiceAccountClientPreview,
} from "./connectors-model";
import type { CatalogEntry, ConnectorProjectOption } from "./connectors-model";
import { focusBack } from "./library-parts";

// Milestone 16 (F-173/c4, F-174/c3, F-175/c1, c5, F-176/c1, c2, F-177/c1, c4):
// Right 560px Connect sheets matching the approved targets:
// - `connect-notion-sheet.png` (OAuth + Business/Enterprise MCP token + internal REST token)
// - `connect-google-docs-sheet.png` (direct-shared Service Account JSON recommended vs Workspace OAuth)
// - `connect-generic-oauth-sheet.png` (region/read-only URL preset, automatic OAuth, inline DCR fallback)

export type ProjectScopeChoice = "all" | "selected";

export type NotionAuthTab = "oauth" | "mcp_token" | "rest_token";
export type GoogleAuthTab = "service_account" | "workspace_oauth";
export type GenericFallbackTab = "oauth_client" | "api_token";

export type ConnectConnectorSheetProps = {
  readonly open: boolean;
  readonly entry: CatalogEntry | null;
  readonly organization: string;
  readonly callbackUrl: string;
  readonly cimdAvailable: boolean;
  readonly projects: readonly ConnectorProjectOption[];
  readonly onClose: () => void;
  readonly onConnected: (itemId: string, name: string) => void;
  readonly returnFocusTo?: string;
};

/** Copies text to clipboard and briefly flips the button label to "Copied". */
const CopyButton = ({ value, label, copiedLabel, testId }: {
  readonly value: string;
  readonly label: string;
  readonly copiedLabel: string;
  readonly testId?: string;
}) => {
  const [copied, setCopied] = useState(false);
  const onCopy = (): void => {
    void navigator.clipboard.writeText(value).catch(() => undefined);
    setCopied(true);
    setTimeout(() => { setCopied(false); }, 1800);
  };
  return (
    <button
      type="button"
      onClick={onCopy}
      data-testid={testId}
      className="ml-auto inline-flex shrink-0 items-center gap-1 font-sans text-[12px] font-medium text-teal hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal"
    >
      {copied ? <CheckIcon aria-hidden className="size-3" /> : <CopyIcon aria-hidden className="size-3" />}
      {copied ? copiedLabel : label}
    </button>
  );
};

/** Left-ruled plain guidance callout matching `.cn-note` in `m16.css` (never a box inside a box). */
const SheetGuidance = ({ icon, children, testId }: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly testId?: string;
}) => (
  <div
    data-testid={testId}
    className="mt-2.5 flex items-start gap-[9px] border-l-2 border-line-3 py-0.5 pl-3 text-[13px] leading-[1.45] text-muted [&>svg]:mt-0.5 [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-faint"
  >
    {icon}
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

/** Segmented auth tab bar matching `.cn-seg` in `m16.css`. */
const SegmentedTabs = <T extends string,>({
  label,
  value,
  onChange,
  options,
}: {
  readonly label: string;
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly options: readonly { readonly value: T; readonly label: string; readonly badge?: string }[];
}) => (
  <div
    role="tablist"
    aria-label={label}
    className="flex w-full overflow-hidden rounded-[7px] border border-line-2 bg-surface"
  >
    {options.map((opt, index) => {
      const active = opt.value === value;
      return (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={active}
          data-auth-tab={opt.value}
          onClick={() => { onChange(opt.value); }}
          className={cn(
            "flex h-[34px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal sm:h-[30px]",
            index > 0 && "border-l border-line-2",
            active ? "bg-sel text-text" : "text-muted hover:text-text",
          )}
        >
          <span>{opt.label}</span>
          {opt.badge === undefined ? null : <span className="text-[10.5px] font-medium text-teal">{opt.badge}</span>}
        </button>
      );
    })}
  </div>
);

/** Folded technical Details disclosure keeping OAuth internals off the primary reading surface. */
const FoldedDetails = ({ hint, children, testId }: {
  readonly hint: string;
  readonly children: ReactNode;
  readonly testId?: string;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2.5 overflow-hidden rounded-[7px] border border-line bg-surface" data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen((now) => !now); }}
        className="flex h-[34px] w-full items-center gap-[7px] px-[11px] text-left text-[13px] font-medium text-text-2 hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal"
      >
        <ChevronRightIcon aria-hidden className={cn("size-[14px] shrink-0 text-faint transition-transform", open && "rotate-90")} />
        <span>{t("library.connect.notionDetailsLabel")}</span>
        <span className="truncate text-[12.5px] font-normal text-faint">{hint}</span>
      </button>
      {open ? <div className="border-t border-line px-3 py-2.5 text-[12.5px] text-muted">{children}</div> : null}
    </div>
  );
};

/** ADR 0065 project access radio group + teal project checklist shared across all Connect sheets. */
export const ProjectAccessPicker = ({
  connectorTitle,
  hint,
  scope,
  onScopeChange,
  projects,
  selectedIds,
  onToggleProject,
}: {
  readonly connectorTitle: string;
  readonly hint: string;
  readonly scope: ProjectScopeChoice;
  readonly onScopeChange: (next: ProjectScopeChoice) => void;
  readonly projects: readonly ConnectorProjectOption[];
  readonly selectedIds: ReadonlySet<string>;
  readonly onToggleProject: (projectId: string) => void;
}) => {
  const id = useId();
  return (
    <div className="mt-3" data-testid="connect-project-access">
      <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
        <span>{t("library.connect.projectAccess")}</span>
        <span className="font-normal text-faint">{hint}</span>
      </div>
      <RadioGroup
        value={scope}
        onValueChange={(next) => { if (next === "all" || next === "selected") onScopeChange(next); }}
        aria-label={t("library.connect.projectAccess")}
        className="overflow-hidden rounded-[8px] border border-line-2 bg-surface"
      >
        <label
          htmlFor={`${id}-all`}
          className={cn(
            "grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 px-3 py-2",
            scope === "all" && "bg-sel",
          )}
        >
          <RadioGroupItem id={`${id}-all`} value="all" className="mt-0.5" data-scope-option="all" />
          <span>
            <span className="block text-[13.5px] font-medium leading-[1.35] text-text">{t("library.connect.allProjects")}</span>
            <span className="mt-px block text-[12.5px] leading-[1.4] text-muted">
              {t("library.connect.allProjectsHelp", { name: connectorTitle })}
            </span>
          </span>
        </label>
        <div
          className={cn(
            "grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 border-t border-line px-3 py-2",
            scope === "selected" && "bg-sel",
          )}
        >
          <RadioGroupItem id={`${id}-selected`} value="selected" className="mt-0.5" data-scope-option="selected" />
          <div className="min-w-0">
            <label htmlFor={`${id}-selected`} className="flex cursor-pointer items-center gap-2 text-[13.5px] font-medium leading-[1.35] text-text">
              <span>{t("library.connect.selectedProjects")}</span>
              {scope === "selected" ? (
                <span className="rounded-[4px] border border-line-2 bg-bg px-1.5 py-px font-mono text-[11px] font-normal text-muted">
                  {t("library.connect.selectedCount", { n: selectedIds.size })}
                </span>
              ) : null}
            </label>
            <p className="mt-px text-[12.5px] leading-[1.4] text-muted">{t("library.connect.selectedProjectsHelp")}</p>
            {scope === "selected" ? (
              projects.length === 0 ? (
                <p className="mt-2 text-[12.5px] text-faint">{t("library.connect.noProjectsYet")}</p>
              ) : (
                <ul className="mt-2 overflow-hidden rounded-[7px] border border-line bg-bg" data-testid="connect-project-checklist">
                  {projects.map((project) => {
                    const checked = selectedIds.has(project.id);
                    const rowId = `${id}-proj-${project.id}`;
                    return (
                      <li key={project.id} className="border-b border-line last:border-b-0">
                        <label
                          htmlFor={rowId}
                          className="flex min-h-[38px] cursor-pointer items-center gap-[9px] px-[11px] text-[13.5px] hover:bg-hover sm:min-h-[34px]"
                          data-project-row={project.name}
                        >
                          <Checkbox
                            id={rowId}
                            tone="teal"
                            checked={checked}
                            onCheckedChange={() => { onToggleProject(project.id); }}
                          />
                          <span
                            aria-hidden
                            className="size-2 shrink-0 rounded-[2px]"
                            style={{ backgroundColor: projectColour(project.id) }}
                          />
                          <span className="truncate font-mono text-[13.5px] font-medium text-text">{project.name}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
          </div>
        </div>
      </RadioGroup>
    </div>
  );
};

/** Read-only default teal switch row (`F-176/c4`, `F-177/c4`). */
const ReadOnlySwitchRow = ({ readOnly, onReadOnlyChange, help }: {
  readonly readOnly: boolean;
  readonly onReadOnlyChange: (next: boolean) => void;
  readonly help: string;
}) => {
  const id = useId();
  return (
    <div className="mt-3 flex items-start gap-[11px] border-t border-line pt-2.5" data-testid="connect-readonly-row">
      <Switch
        id={id}
        checked={readOnly}
        onCheckedChange={onReadOnlyChange}
        className="mt-0.5"
        data-testid="connect-readonly-switch"
      />
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-[13.5px] font-medium leading-[1.35] text-text">{t("library.connect.readOnlyTitle")}</span>
        <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-muted">{help}</span>
      </label>
    </div>
  );
};

// ---------- Notion Connect Sheet Body (`connect-notion-sheet.png`) ----------

export type ConnectNotionFormProps = {
  readonly organization: string;
  readonly callbackUrl: string;
  readonly cimdAvailable: boolean;
  readonly projects: readonly ConnectorProjectOption[];
  readonly initialTab?: NotionAuthTab;
  readonly initialScope?: ProjectScopeChoice;
  readonly initialProjectIds?: readonly string[];
  readonly pending: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmitOAuth: (input: { readonly label: string; readonly projectScope: ProjectScopeChoice; readonly projectIds: readonly ProjectId[]; readonly writeEnabled: boolean }) => void;
  readonly onSubmitMcpToken: (input: { readonly label: string; readonly token: string; readonly projectScope: ProjectScopeChoice; readonly projectIds: readonly ProjectId[]; readonly writeEnabled: boolean }) => void;
  readonly onSubmitRestToken: (input: { readonly label: string; readonly token: string; readonly projectScope: ProjectScopeChoice; readonly projectIds: readonly ProjectId[]; readonly writeEnabled: boolean }) => void;
};

export const ConnectNotionForm = ({
  organization,
  callbackUrl,
  cimdAvailable,
  projects,
  initialTab = "oauth",
  initialScope = "all",
  initialProjectIds = [],
  pending,
  error,
  onCancel,
  onSubmitOAuth,
  onSubmitMcpToken,
  onSubmitRestToken,
}: ConnectNotionFormProps) => {
  const id = useId();
  const [label, setLabel] = useState(() => defaultConnectionLabel("Notion", organization));
  const [authTab, setAuthTab] = useState<NotionAuthTab>(initialTab);
  const [mcpToken, setMcpToken] = useState("");
  const [restToken, setRestToken] = useState("");
  const [projectScope, setProjectScope] = useState<ProjectScopeChoice>(initialScope);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set(initialProjectIds));
  const [readOnly, setReadOnly] = useState(true);

  const toggleProject = (projectId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const validProjects = projectScope === "all" || selectedIds.size > 0;
  const canSubmit =
    !pending &&
    validProjects &&
    (authTab === "oauth" || (authTab === "mcp_token" ? mcpToken.trim() !== "" : restToken.trim() !== ""));

  const submit = (): void => {
    if (!canSubmit) return;
    const projectIds = [...selectedIds].map((value) => projectIdSchema.parse(value));
    const writeEnabled = !readOnly;
    if (authTab === "oauth") {
      onSubmitOAuth({ label: label.trim(), projectScope, projectIds, writeEnabled });
    } else if (authTab === "mcp_token") {
      onSubmitMcpToken({ label: label.trim(), token: mcpToken.trim(), projectScope, projectIds, writeEnabled });
    } else {
      onSubmitRestToken({ label: label.trim(), token: restToken.trim(), projectScope, projectIds, writeEnabled });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="connect-notion-sheet">
      <div className="shrink-0 px-6 pt-[18px]">
        <div className="flex items-center gap-3 pr-6">
          <ConnectorIconTile slug="notion" size="lg" />
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold leading-[1.25] text-text">{t("library.connect.title", { name: "Notion" })}</h2>
            <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">{t("library.connect.notionSubtitle")}</p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-1.5">
        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <label htmlFor={`${id}-name`}>{t("library.connect.connectionName")}</label>
          <span className="font-normal text-faint">{t("library.connect.supportsMultipleWorkspaces")}</span>
        </div>
        <Input
          id={`${id}-name`}
          value={label}
          onChange={(event) => { setLabel(event.target.value); }}
          className="h-[44px] text-[13.5px] sm:h-8"
          data-testid="connect-name-input"
        />
        <p className="mt-[5px] text-[12.5px] leading-[1.45] text-faint">{t("library.connect.notionNameHelp")}</p>

        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <span>{t("library.connect.howToSignIn")}</span>
        </div>
        <SegmentedTabs
          label={t("library.connect.howToSignIn")}
          value={authTab}
          onChange={setAuthTab}
          options={[
            { value: "oauth", label: t("library.connect.notionTabOAuth") },
            { value: "mcp_token", label: t("library.connect.notionTabMcpToken") },
            { value: "rest_token", label: t("library.connect.notionTabRestToken") },
          ]}
        />

        {authTab === "oauth" ? (
          <>
            <SheetGuidance icon={<ShieldCheckIcon aria-hidden />} testId="notion-service-account-note">
              <strong className="font-medium text-text">{t("library.connect.notionServiceAccountTitle")}</strong>{" "}
              {t("library.connect.notionServiceAccountBody")}
            </SheetGuidance>
            <FoldedDetails hint={t("library.connect.notionDetailsHint")} testId="notion-oauth-details">
              <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-y-1.5">
                <dt className="text-faint">{t("library.connect.detailsEndpoint")}</dt>
                <dd className="truncate font-mono text-text-2">https://mcp.notion.com/mcp</dd>
                <dt className="text-faint">{t("library.connect.detailsAuth")}</dt>
                <dd className="text-text-2">{cimdAvailable ? t("library.connect.detailsCimd") : t("library.connect.detailsDcr")}</dd>
                <dt className="text-faint">{t("library.connect.detailsCallback")}</dt>
                <dd className="truncate font-mono text-text-2">{callbackUrl}</dd>
              </dl>
            </FoldedDetails>
          </>
        ) : authTab === "mcp_token" ? (
          <div className="mt-2.5" data-testid="notion-mcp-token-panel">
            <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
              <label htmlFor={`${id}-mcp-token`}>{t("library.connect.notionMcpTokenLabel")}</label>
              <span className="font-normal text-faint">{t("library.connect.notionMcpTokenHint")}</span>
            </div>
            <div className="relative">
              <Input
                id={`${id}-mcp-token`}
                type="password"
                autoComplete="off"
                value={mcpToken}
                onChange={(event) => { setMcpToken(event.target.value); }}
                placeholder={t("library.connect.notionMcpTokenPlaceholder")}
                className="h-[44px] pr-16 font-mono text-[12.5px] sm:h-8"
                data-testid="notion-mcp-token-input"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 text-[11.5px] text-faint">
                <LockIcon aria-hidden className="size-3" />
                {t("library.connect.secretTag")}
              </span>
            </div>
            <p className="mt-[5px] text-[12.5px] leading-[1.45] text-faint">{t("library.connect.notionMcpTokenHelp")}</p>
          </div>
        ) : (
          <div className="mt-2.5" data-testid="notion-rest-token-panel">
            <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
              <label htmlFor={`${id}-rest-token`}>{t("library.connect.notionRestTokenLabel")}</label>
              <span className="font-normal text-faint">{t("library.connect.notionRestTokenHint")}</span>
            </div>
            <div className="relative">
              <Input
                id={`${id}-rest-token`}
                type="password"
                autoComplete="off"
                value={restToken}
                onChange={(event) => { setRestToken(event.target.value); }}
                placeholder={t("library.connect.notionRestTokenPlaceholder")}
                className="h-[44px] pr-16 font-mono text-[12.5px] sm:h-8"
                data-testid="notion-rest-token-input"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 text-[11.5px] text-faint">
                <LockIcon aria-hidden className="size-3" />
                {t("library.connect.secretTag")}
              </span>
            </div>
            <p className="mt-[5px] text-[12.5px] leading-[1.45] text-faint">{t("library.connect.notionRestTokenHelp")}</p>
          </div>
        )}

        <ProjectAccessPicker
          connectorTitle="Notion"
          hint={t("library.connect.whoCanUse")}
          scope={projectScope}
          onScopeChange={setProjectScope}
          projects={projects}
          selectedIds={selectedIds}
          onToggleProject={toggleProject}
        />

        <ReadOnlySwitchRow
          readOnly={readOnly}
          onReadOnlyChange={setReadOnly}
          help={t("library.connect.notionReadOnlyHelp")}
        />

        {!validProjects ? (
          <p className="mt-2 text-[12.5px] text-muted">{t("library.connect.pickAtLeastOneProject")}</p>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="mt-2.5 text-sm text-red" data-testid="connect-error">{error}</p>
        )}
      </div>

      <div className="shrink-0 border-t border-line px-6 pb-3.5 pt-[11px]">
        <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
          <LockIcon aria-hidden className="size-[13px] shrink-0" />
          <span>{t("library.connect.notionFooterSecret")}</span>
        </p>
        <div className="mt-[9px] flex items-center gap-2">
          <span className="mr-auto hidden text-[12.5px] text-faint sm:inline">{t("library.connect.notionFooterHint")}</span>
          <Button variant="ghost" className="h-[44px] sm:h-[30px]" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            className="h-[44px] sm:h-[30px]"
            disabled={!canSubmit}
            onClick={submit}
            data-action="submit-connect"
          >
            {pending
              ? t("library.connect.connecting")
              : authTab === "oauth"
                ? (
                    <>
                      {t("library.connect.notionTabOAuth")}
                      <ExternalLinkIcon aria-hidden className="size-[13px]" />
                    </>
                  )
                : (
                    <>
                      <CheckIcon aria-hidden className="size-[14px]" />
                      {t("library.connect.verifyAndConnect")}
                    </>
                  )}
          </Button>
        </div>
      </div>
    </div>
  );
};

// ---------- Google Docs Connect Sheet Body (`connect-google-docs-sheet.png`) ----------

export type ConnectGoogleDocsFormProps = {
  readonly organization: string;
  readonly callbackUrl: string;
  readonly projects: readonly ConnectorProjectOption[];
  readonly initialTab?: GoogleAuthTab;
  readonly initialServiceAccountJson?: string;
  readonly initialFileName?: string | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmitServiceAccount: (input: { readonly label: string; readonly serviceAccountJson: string; readonly projectScope: ProjectScopeChoice; readonly projectIds: readonly ProjectId[]; readonly writeEnabled: boolean }) => void;
  readonly onSubmitOAuth: (input: { readonly label: string; readonly clientId: string; readonly clientSecret: string; readonly projectScope: ProjectScopeChoice; readonly projectIds: readonly ProjectId[]; readonly writeEnabled: boolean }) => void;
};

export const ConnectGoogleDocsForm = ({
  organization,
  callbackUrl,
  projects,
  initialTab = "service_account",
  initialServiceAccountJson = "",
  initialFileName = null,
  pending,
  error,
  onCancel,
  onSubmitServiceAccount,
  onSubmitOAuth,
}: ConnectGoogleDocsFormProps) => {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState(() => defaultConnectionLabel("Google Docs", organization));
  const [authTab, setAuthTab] = useState<GoogleAuthTab>(initialTab);
  const [saJson, setSaJson] = useState(initialServiceAccountJson);
  const [fileName, setFileName] = useState<string | null>(initialFileName);
  const [showPaste, setShowPaste] = useState(initialServiceAccountJson === "");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [projectScope, setProjectScope] = useState<ProjectScopeChoice>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [readOnly, setReadOnly] = useState(true);

  const preview = saJson.trim() === "" ? null : parseServiceAccountClientPreview(saJson);

  const onFilePick = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setFileName(file.name);
    void file.text().then((content) => {
      setSaJson(content);
      setShowPaste(false);
    });
  };

  const toggleProject = (projectId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const validProjects = projectScope === "all" || selectedIds.size > 0;
  const canSubmit =
    !pending &&
    validProjects &&
    (authTab === "service_account"
      ? preview?.ok === true
      : clientId.trim() !== "" && clientSecret.trim() !== "");

  const submit = (): void => {
    if (!canSubmit) return;
    const projectIds = [...selectedIds].map((value) => projectIdSchema.parse(value));
    const writeEnabled = !readOnly;
    if (authTab === "service_account") {
      onSubmitServiceAccount({ label: label.trim(), serviceAccountJson: saJson.trim(), projectScope, projectIds, writeEnabled });
    } else {
      onSubmitOAuth({ label: label.trim(), clientId: clientId.trim(), clientSecret: clientSecret.trim(), projectScope, projectIds, writeEnabled });
    }
  };

  const saErrorText =
    preview === null || preview.ok
      ? null
      : preview.reason === "invalid-json"
        ? t("library.connect.googleSaInvalidJson")
        : preview.reason === "missing-private-key"
          ? t("library.connect.googleSaMissingKey")
          : t("library.connect.googleSaMissingFields");

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="connect-google-docs-sheet">
      <div className="shrink-0 px-6 pt-[18px]">
        <div className="flex items-center gap-3 pr-6">
          <ConnectorIconTile slug="google-docs" size="lg" />
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold leading-[1.25] text-text">{t("library.connect.title", { name: "Google Docs" })}</h2>
            <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">{t("library.connect.googleDocsSubtitle")}</p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-1.5">
        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <label htmlFor={`${id}-name`}>{t("library.connect.connectionName")}</label>
          <span className="font-normal text-faint">{t("library.connect.supportsMultipleAccounts")}</span>
        </div>
        <Input
          id={`${id}-name`}
          value={label}
          onChange={(event) => { setLabel(event.target.value); }}
          className="h-[44px] text-[13.5px] sm:h-8"
          data-testid="connect-name-input"
        />

        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <span>{t("library.connect.authentication")}</span>
        </div>
        <SegmentedTabs
          label={t("library.connect.authentication")}
          value={authTab}
          onChange={setAuthTab}
          options={[
            { value: "service_account", label: t("library.connect.googleTabSa"), badge: t("library.connect.recommended") },
            { value: "workspace_oauth", label: t("library.connect.googleTabOAuth") },
          ]}
        />

        {authTab === "service_account" ? (
          <div data-testid="google-sa-panel">
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              onChange={onFilePick}
              className="sr-only"
              data-testid="google-sa-file-input"
            />
            {preview?.ok === true ? (
              <div className="mt-2 rounded-[7px] border border-dashed border-control-line bg-surface px-3 py-2.5" data-testid="google-sa-verified">
                <div className="flex items-center gap-[9px]">
                  <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-green" />
                  <span className="truncate font-mono text-[13px] font-medium text-text">{fileName ?? "service-account.json"}</span>
                  <span className="text-[12px] text-green">{t("library.connect.googleSaValidKey")}</span>
                  <button
                    type="button"
                    onClick={() => { fileRef.current?.click(); }}
                    className="ml-auto text-[12.5px] font-medium text-teal hover:underline"
                  >
                    {t("library.connect.googleSaReplaceFile")}
                  </button>
                </div>
                <div className="mt-[7px] flex items-center gap-2 border-t border-line pt-[7px] font-mono text-[12.5px] text-text-2">
                  <span className="truncate" data-testid="google-sa-email">{preview.clientEmail}</span>
                  <CopyButton
                    value={preview.clientEmail}
                    label={t("library.connect.googleSaCopyEmail")}
                    copiedLabel={t("library.connect.googleSaCopied")}
                    testId="copy-sa-email"
                  />
                </div>
              </div>
            ) : (
              <div className="mt-2 rounded-[7px] border border-dashed border-control-line bg-surface px-3 py-2.5" data-testid="google-sa-dropzone">
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" type="button" onClick={() => { fileRef.current?.click(); }} data-action="choose-sa-file">
                    <UploadIcon aria-hidden className="size-3.5" />
                    {t("library.connect.googleSaChooseFile")}
                  </Button>
                  <span className="text-[12.5px] text-faint">{t("library.connect.googleSaDropLabel")}</span>
                </div>
                {showPaste ? (
                  <Textarea
                    value={saJson}
                    onChange={(event) => { setSaJson(event.target.value); setFileName(null); }}
                    rows={4}
                    spellCheck={false}
                    placeholder={t("library.connect.googleSaPastePlaceholder")}
                    className="mt-2 font-mono text-[12px]"
                    data-testid="google-sa-json-input"
                  />
                ) : (
                  <button
                    type="button"
                    className="mt-2 text-[12.5px] text-teal hover:underline"
                    onClick={() => { setShowPaste(true); }}
                  >
                    {t("library.connect.googleSaPasteToggle")}
                  </button>
                )}
                {saErrorText === null ? null : (
                  <p role="alert" className="mt-1.5 text-[12.5px] text-red" data-testid="google-sa-error">{saErrorText}</p>
                )}
              </div>
            )}

            <SheetGuidance icon={<Share2Icon aria-hidden />} testId="google-sa-direct-share-note">
              <strong className="font-medium text-text">{t("library.connect.googleSaDirectShareTitle")}</strong>{" "}
              {t("library.connect.googleSaDirectShareBody")}
            </SheetGuidance>
          </div>
        ) : (
          <div className="mt-2.5" data-testid="google-oauth-panel">
            <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
              <span>{t("library.connect.callbackUri")}</span>
              <span className="font-normal text-faint">{t("library.connect.googleOAuthCallbackHint")}</span>
            </div>
            <div className="flex h-8 items-center gap-2 rounded-[6px] border border-line-2 bg-bg px-2.5 font-mono text-[12px] text-text-2">
              <span className="min-w-0 truncate" data-testid="google-oauth-callback">{callbackUrl}</span>
              <CopyButton value={callbackUrl} label={t("library.connect.copy")} copiedLabel={t("library.connect.copied")} testId="copy-google-callback" />
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label htmlFor={`${id}-g-client-id`} className="mb-[5px] block text-[12px] font-medium text-muted">
                  {t("library.connect.googleOAuthClientId")}
                </label>
                <Input
                  id={`${id}-g-client-id`}
                  value={clientId}
                  onChange={(event) => { setClientId(event.target.value); }}
                  placeholder="….apps.googleusercontent.com"
                  className="h-[44px] font-mono text-[12.5px] sm:h-8"
                  data-testid="google-oauth-client-id"
                />
              </div>
              <div>
                <label htmlFor={`${id}-g-client-secret`} className="mb-[5px] block text-[12px] font-medium text-muted">
                  {t("library.connect.googleOAuthClientSecret")}
                </label>
                <Input
                  id={`${id}-g-client-secret`}
                  type="password"
                  autoComplete="off"
                  value={clientSecret}
                  onChange={(event) => { setClientSecret(event.target.value); }}
                  placeholder="GOCSPX-…"
                  className="h-[44px] font-mono text-[12.5px] sm:h-8"
                  data-testid="google-oauth-client-secret"
                />
              </div>
            </div>

            <SheetGuidance icon={<InfoIcon aria-hidden />} testId="google-oauth-internal-note">
              <strong className="font-medium text-text">{t("library.connect.googleOAuthInternalTitle")}</strong>{" "}
              {t("library.connect.googleOAuthInternalBody")}
            </SheetGuidance>
          </div>
        )}

        <ProjectAccessPicker
          connectorTitle="Google Docs"
          hint={t("library.connect.sharedWithTeam")}
          scope={projectScope}
          onScopeChange={setProjectScope}
          projects={projects}
          selectedIds={selectedIds}
          onToggleProject={toggleProject}
        />

        <ReadOnlySwitchRow
          readOnly={readOnly}
          onReadOnlyChange={setReadOnly}
          help={t("library.connect.googleReadOnlyHelp")}
        />

        <FoldedDetails hint={t("library.connect.googleDetailsHint")} testId="google-docs-details">
          <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-y-1.5">
            <dt className="text-faint">{t("library.connect.detailsEndpoint")}</dt>
            <dd className="truncate font-mono text-text-2">{t("library.connect.googleBuiltInEndpoint")}</dd>
            <dt className="text-faint">{t("library.connect.detailsCallback")}</dt>
            <dd className="truncate font-mono text-text-2">{callbackUrl}</dd>
          </dl>
        </FoldedDetails>

        {!validProjects ? (
          <p className="mt-2 text-[12.5px] text-muted">{t("library.connect.pickAtLeastOneProject")}</p>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="mt-2.5 text-sm text-red" data-testid="connect-error">{error}</p>
        )}
      </div>

      <div className="shrink-0 border-t border-line px-6 pb-3.5 pt-[11px]">
        <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
          <LockIcon aria-hidden className="size-[13px] shrink-0" />
          <span>{t("library.connect.googleFooterSecret")}</span>
        </p>
        <div className="mt-[9px] flex items-center gap-2">
          <span className="mr-auto hidden text-[12.5px] text-faint sm:inline">{t("library.connect.googleFooterHint")}</span>
          <Button variant="ghost" className="h-[44px] sm:h-[30px]" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            className="h-[44px] sm:h-[30px]"
            disabled={!canSubmit}
            onClick={submit}
            data-action="submit-connect"
          >
            {pending
              ? t("library.connect.connecting")
              : authTab === "service_account"
                ? (
                    <>
                      <CheckIcon aria-hidden className="size-[14px]" />
                      {t("library.connect.verifyAndConnect")}
                    </>
                  )
                : (
                    <>
                      {t("library.connect.googleSignInButton")}
                      <ExternalLinkIcon aria-hidden className="size-[13px]" />
                    </>
                  )}
          </Button>
        </div>
      </div>
    </div>
  );
};

// ---------- Generic Gallery Connect Sheet Body (`connect-generic-oauth-sheet.png`) ----------

export type ConnectGenericFormProps = {
  readonly entry: CatalogEntry;
  readonly organization: string;
  readonly callbackUrl: string;
  readonly projects: readonly ConnectorProjectOption[];
  /** Non-null when automatic DCR was refused or unavailable, revealing the inline fallback tabs. */
  readonly manualFallback: { readonly reason: string; readonly callbackUrl: string; readonly issuer: string } | null;
  readonly initialFallbackTab?: GenericFallbackTab;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onStartAutoOAuth: (input: {
    readonly label: string;
    readonly regionId?: string;
    readonly urlOptionId?: string;
    readonly urlParams?: Readonly<Record<string, string>>;
    readonly projectScope: ProjectScopeChoice;
    readonly projectIds: readonly ProjectId[];
  }) => void;
  readonly onStartManualOAuth: (input: {
    readonly label: string;
    readonly regionId?: string;
    readonly urlOptionId?: string;
    readonly urlParams?: Readonly<Record<string, string>>;
    readonly clientId: string;
    readonly clientSecret?: string;
    readonly projectScope: ProjectScopeChoice;
    readonly projectIds: readonly ProjectId[];
  }) => void;
  readonly onConnectBearer: (input: {
    readonly label: string;
    readonly regionId?: string;
    readonly urlOptionId?: string;
    readonly urlParams?: Readonly<Record<string, string>>;
    readonly token: string;
    readonly projectScope: ProjectScopeChoice;
    readonly projectIds: readonly ProjectId[];
  }) => void;
};

export const ConnectGenericForm = ({
  entry,
  organization,
  callbackUrl,
  projects,
  manualFallback,
  initialFallbackTab = "oauth_client",
  pending,
  error,
  onCancel,
  onStartAutoOAuth,
  onStartManualOAuth,
  onConnectBearer,
}: ConnectGenericFormProps) => {
  const id = useId();
  const supportsOAuth = entry.authModes.includes("oauth");
  const supportsBearer = entry.authModes.includes("bearer_token");
  const preregOnly = needsPreregisteredOAuth(entry);
  const bearerFirst = !supportsOAuth || entry.authModes[0] === "bearer_token";

  const [label, setLabel] = useState(() => defaultConnectionLabel(entry.title, organization));
  const [regionId, setRegionId] = useState<string | undefined>(entry.regions?.[0]?.id);
  const defaultOption = entry.urlOptions?.find((opt) => opt.readOnly === true) ?? entry.urlOptions?.[0];
  const [urlOptionId, setUrlOptionId] = useState<string | undefined>(defaultOption?.id);
  const [urlParamValues, setUrlParamValues] = useState<Readonly<Record<string, string>>>({});
  const [fallbackTab, setFallbackTab] = useState<GenericFallbackTab>(bearerFirst && supportsBearer ? "api_token" : initialFallbackTab);
  const [manualOpen, setManualOpen] = useState<boolean>(preregOnly || manualFallback !== null || bearerFirst);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [projectScope, setProjectScope] = useState<ProjectScopeChoice>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());

  const showFallback = manualFallback !== null || manualOpen;
  const activeCallbackUrl = manualFallback?.callbackUrl ?? callbackUrl;
  const activeUrlOption = entry.urlOptions?.find((opt) => opt.id === urlOptionId);
  const effectiveUrl = resolveGalleryConnectorUrl(entry, {
    ...(regionId === undefined ? {} : { regionId }),
    ...(urlOptionId === undefined ? {} : { urlOptionId }),
    ...(Object.keys(urlParamValues).length === 0 ? {} : { params: urlParamValues }),
  });

  const toggleProject = (projectId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const buildUrlFields = () => {
    const cleanedParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(urlParamValues)) {
      if (v.trim() !== "") cleanedParams[k] = v.trim();
    }
    return {
      ...(regionId === undefined ? {} : { regionId }),
      ...(urlOptionId === undefined ? {} : { urlOptionId }),
      ...(Object.keys(cleanedParams).length === 0 ? {} : { urlParams: cleanedParams }),
    };
  };

  const validProjects = projectScope === "all" || selectedIds.size > 0;
  const projectIds = [...selectedIds].map((value) => projectIdSchema.parse(value));

  const canPrimarySubmit =
    !pending &&
    validProjects &&
    (!showFallback
      ? supportsOAuth
      : fallbackTab === "api_token"
        ? apiToken.trim() !== ""
        : clientId.trim() !== "");

  const onPrimary = (): void => {
    if (!canPrimarySubmit) return;
    const urlFields = buildUrlFields();
    if (!showFallback) {
      onStartAutoOAuth({ label: label.trim(), ...urlFields, projectScope, projectIds });
      return;
    }
    if (fallbackTab === "api_token") {
      onConnectBearer({ label: label.trim(), ...urlFields, token: apiToken.trim(), projectScope, projectIds });
      return;
    }
    onStartManualOAuth({
      label: label.trim(),
      ...urlFields,
      clientId: clientId.trim(),
      ...(clientSecret.trim() === "" ? {} : { clientSecret: clientSecret.trim() }),
      projectScope,
      projectIds,
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="connect-generic-sheet" data-connector-slug={entry.slug}>
      <div className="shrink-0 px-6 pt-[18px]">
        <div className="flex items-center gap-3 pr-6">
          <ConnectorIconTile slug={entry.iconKey} size="lg" />
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold leading-[1.25] text-text">{t("library.connect.title", { name: entry.title })}</h2>
            <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">{entry.summary}</p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-1.5">
        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <label htmlFor={`${id}-name`}>{t("library.connect.connectionName")}</label>
          <span className="font-normal text-faint">{t("library.connect.shownInLibrary")}</span>
        </div>
        <Input
          id={`${id}-name`}
          value={label}
          onChange={(event) => { setLabel(event.target.value); }}
          className="h-[44px] text-[13.5px] sm:h-8"
          data-testid="connect-name-input"
        />

        {entry.regions !== undefined && entry.regions.length > 0 ? (
          <div className="mt-[11px]" data-testid="connect-region-picker">
            <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
              <span>{t("library.connect.dataRegion")}</span>
              <span className="font-normal text-faint">{t("library.connect.streamableHttp")}</span>
            </div>
            <SegmentedTabs
              label={t("library.connect.dataRegion")}
              value={regionId ?? entry.regions[0]?.id ?? ""}
              onChange={(next) => { setRegionId(next); }}
              options={entry.regions.map((reg) => ({
                value: reg.id,
                label: `${reg.label} · ${reg.url.replace(/^https?:\/\//, "")}`,
              }))}
            />
          </div>
        ) : null}

        {entry.urlOptions !== undefined && entry.urlOptions.length > 0 ? (
          <div className="mt-[11px]" data-testid="connect-url-preset">
            <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
              <label htmlFor={`${id}-preset`}>{t("library.connect.endpointPreset")}</label>
              <span className="font-normal text-faint">{t("library.connect.streamableHttp")}</span>
            </div>
            <Select value={urlOptionId ?? entry.urlOptions[0]?.id ?? ""} onValueChange={setUrlOptionId}>
              <SelectTrigger id={`${id}-preset`} className="h-[44px] w-full sm:h-8" data-testid="connect-preset-trigger">
                <SelectValue>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-text">{activeUrlOption?.label ?? entry.urlOptions[0]?.label}</span>
                    <span className="hidden truncate font-mono text-[12px] text-faint sm:inline">
                      {effectiveUrl.replace(/^https?:\/\//, "")}
                    </span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {entry.urlOptions.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {entry.urlParams !== undefined && entry.urlParams.length > 0 ? (
          <div className="mt-[11px]" data-testid="connect-url-params">
            <div className="mb-[5px] text-[12px] font-medium text-muted">{t("library.connect.urlParamsHeading")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {entry.urlParams.map((param) => (
                <div key={param.key}>
                  <label htmlFor={`${id}-param-${param.key}`} className="mb-1 block text-[11.5px] text-faint">
                    {param.label}
                  </label>
                  <Input
                    id={`${id}-param-${param.key}`}
                    value={urlParamValues[param.key] ?? ""}
                    onChange={(event) => {
                      const val = event.target.value;
                      setUrlParamValues((prev) => ({ ...prev, [param.key]: val }));
                    }}
                    placeholder={param.placeholder}
                    className="h-[40px] font-mono text-[12.5px] sm:h-8"
                  />
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div className="mb-[5px] mt-[11px] flex items-center justify-between text-[12px] font-medium text-muted">
          <span>{t("library.connect.signInLabel")}</span>
          {supportsOAuth && !preregOnly ? (
            <span className="font-normal text-faint">{t("library.connect.automaticOAuthFirst")}</span>
          ) : null}
        </div>

        {supportsOAuth && !preregOnly ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              className="h-[44px] w-full justify-center sm:h-8"
              disabled={pending || !validProjects}
              onClick={() => { onStartAutoOAuth({ label: label.trim(), ...buildUrlFields(), projectScope, projectIds }); }}
              data-action="auto-oauth-start"
            >
              <ExternalLinkIcon aria-hidden className="size-[13px]" />
              {t("library.connect.signInWithOAuth", { name: entry.title })}
            </Button>
            {!showFallback ? (
              <div className="flex w-full items-center justify-between gap-2 text-[12px] text-faint">
                <span>{t("library.connect.autoOAuthNote")}</span>
                {supportsBearer ? (
                  <button
                    type="button"
                    className="shrink-0 text-teal hover:underline"
                    onClick={() => { setManualOpen(true); setFallbackTab("api_token"); }}
                    data-action="switch-api-token"
                  >
                    {t("library.connect.useApiTokenInstead")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {showFallback ? (
          <div className="mt-2.5" data-testid="connect-manual-fallback">
            {manualFallback !== null ? (
              <SheetGuidance icon={<InfoIcon aria-hidden />} testId="dcr-refused-notice">
                <strong className="font-medium text-text">{t("library.connect.dcrRefusedTitle")}</strong>{" "}
                {t("library.connect.dcrRefusedBody", { vendor: entry.title })}
              </SheetGuidance>
            ) : preregOnly ? (
              <SheetGuidance icon={<InfoIcon aria-hidden />} testId="prereg-only-notice">
                <strong className="font-medium text-text">{t("library.connect.preregOnlyTitle", { vendor: entry.title })}</strong>{" "}
                {t("library.connect.preregOnlyBody", { vendor: entry.title })}
              </SheetGuidance>
            ) : null}

            {supportsOAuth && supportsBearer ? (
              <div className="mt-2.5">
                <SegmentedTabs
                  label={t("library.connect.authentication")}
                  value={fallbackTab}
                  onChange={setFallbackTab}
                  options={[
                    { value: "oauth_client", label: t("library.connect.fallbackTabClient") },
                    { value: "api_token", label: t("library.connect.fallbackTabToken") },
                  ]}
                />
              </div>
            ) : null}

            {fallbackTab === "oauth_client" && supportsOAuth ? (
              <div className="mt-2.5" data-testid="manual-oauth-client-fields">
                <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
                  <span>{t("library.connect.callbackUri")}</span>
                  <span className="font-normal text-faint">{t("library.connect.pasteIntoApp", { vendor: entry.title })}</span>
                </div>
                <div className="flex h-8 items-center gap-2 rounded-[6px] border border-line-2 bg-bg px-2.5 font-mono text-[12px] text-text-2">
                  <span className="min-w-0 truncate" data-testid="generic-callback-uri">{activeCallbackUrl}</span>
                  <CopyButton value={activeCallbackUrl} label={t("library.connect.copy")} copiedLabel={t("library.connect.copied")} testId="copy-generic-callback" />
                </div>

                <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`${id}-client-id`} className="mb-[5px] block text-[12px] font-medium text-muted">
                      {t("library.connect.clientId")}
                    </label>
                    <Input
                      id={`${id}-client-id`}
                      value={clientId}
                      onChange={(event) => { setClientId(event.target.value); }}
                      className="h-[44px] font-mono text-[12.5px] sm:h-8"
                      data-testid="generic-client-id"
                    />
                  </div>
                  <div>
                    <div className="mb-[5px] flex items-center justify-between text-[12px] font-medium text-muted">
                      <label htmlFor={`${id}-client-secret`}>{t("library.connect.clientSecret")}</label>
                      <span className="font-normal text-faint">{t("library.connect.optional")}</span>
                    </div>
                    <div className="relative">
                      <Input
                        id={`${id}-client-secret`}
                        type="password"
                        autoComplete="off"
                        value={clientSecret}
                        onChange={(event) => { setClientSecret(event.target.value); }}
                        className="h-[44px] pr-8 font-mono text-[12.5px] sm:h-8"
                        data-testid="generic-client-secret"
                      />
                      <LockIcon aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-3 -translate-y-1/2 text-faint" />
                    </div>
                  </div>
                </div>
              </div>
            ) : supportsBearer ? (
              <div className="mt-2.5" data-testid="manual-api-token-fields">
                <label htmlFor={`${id}-api-token`} className="mb-[5px] block text-[12px] font-medium text-muted">
                  {t("library.connect.apiTokenLabel", { vendor: entry.title })}
                </label>
                <div className="relative">
                  <Input
                    id={`${id}-api-token`}
                    type="password"
                    autoComplete="off"
                    value={apiToken}
                    onChange={(event) => { setApiToken(event.target.value); }}
                    placeholder={t("library.connect.apiTokenPlaceholder")}
                    className="h-[44px] pr-16 font-mono text-[12.5px] sm:h-8"
                    data-testid="generic-api-token"
                  />
                  <span className="pointer-events-none absolute right-2.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 text-[11.5px] text-faint">
                    <LockIcon aria-hidden className="size-3" />
                    {t("library.connect.secretTag")}
                  </span>
                </div>
                <p className="mt-[5px] text-[12.5px] leading-[1.45] text-faint">{t("library.connect.apiTokenHelp")}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        <ProjectAccessPicker
          connectorTitle={entry.title}
          hint={t("library.connect.sharedWithTeam")}
          scope={projectScope}
          onScopeChange={setProjectScope}
          projects={projects}
          selectedIds={selectedIds}
          onToggleProject={toggleProject}
        />

        {!validProjects ? (
          <p className="mt-2 text-[12.5px] text-muted">{t("library.connect.pickAtLeastOneProject")}</p>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="mt-2.5 text-sm text-red" data-testid="connect-error">{error}</p>
        )}
      </div>

      <div className="shrink-0 border-t border-line px-6 pb-3.5 pt-[11px]">
        <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
          <LockIcon aria-hidden className="size-[13px] shrink-0" />
          <span>{t("library.connect.genericFooterSecret")}</span>
        </p>
        <div className="mt-[9px] flex items-center gap-2">
          {activeUrlOption?.readOnly === true ? (
            <span className="mr-auto hidden text-[12.5px] text-faint sm:inline">{t("library.connect.readOnlyPresetActive")}</span>
          ) : (
            <span className="mr-auto" />
          )}
          <Button variant="ghost" className="h-[44px] sm:h-[30px]" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            className="h-[44px] sm:h-[30px]"
            disabled={!canPrimarySubmit}
            onClick={onPrimary}
            data-action="submit-connect"
          >
            {pending
              ? t("library.connect.connecting")
              : showFallback && fallbackTab === "api_token"
                ? (
                    <>
                      <CheckIcon aria-hidden className="size-[14px]" />
                      {t("library.connect.verifyAndConnect")}
                    </>
                  )
                : (
                    <>
                      {showFallback
                        ? t("library.connect.continueToVendor", { vendor: entry.title })
                        : t("library.connect.signInWithVendor", { vendor: entry.title })}
                      <ExternalLinkIcon aria-hidden className="size-[13px]" />
                    </>
                  )}
          </Button>
        </div>
      </div>
    </div>
  );
};

// ---------- Wired Right Sheet ----------

const SheetInner = ({
  entry,
  organization,
  callbackUrl,
  cimdAvailable,
  projects,
  onClose,
  onConnected,
  returnFocusTo,
}: Omit<ConnectConnectorSheetProps, "open" | "entry"> & { readonly entry: CatalogEntry }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { announce } = useShellActions();
  const [manualFallback, setManualFallback] = useState<{ readonly reason: string; readonly callbackUrl: string; readonly issuer: string } | null>(null);

  const invalidateAll = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() });
  };

  const startOAuth = useMutation(
    trpc.library.connectors.startOAuth.mutationOptions({
      onSuccess: (result) => {
        if (result.kind === "needs_manual_credentials") {
          setManualFallback({ reason: result.reason, callbackUrl: result.callbackUrl, issuer: result.issuer });
          return;
        }
        window.location.assign(result.authorizeUrl);
      },
    }),
  );

  const connectBearer = useMutation(
    trpc.library.connectors.connectBearer.mutationOptions({
      onSuccess: async (result) => {
        await invalidateAll();
        announce(t("library.connect.connectedToast", { name: result.name }));
        onConnected(result.itemId, result.name);
      },
    }),
  );

  const connectNotionRest = useMutation(
    trpc.library.connectors.connectNotionRest.mutationOptions({
      onSuccess: async (result) => {
        await invalidateAll();
        announce(t("library.connect.connectedToast", { name: result.name }));
        onConnected(result.itemId, result.name);
      },
    }),
  );

  const connectGoogleSa = useMutation(
    trpc.library.connectors.connectGoogleServiceAccount.mutationOptions({
      onSuccess: async (result) => {
        await invalidateAll();
        announce(t("library.connect.connectedToast", { name: result.name }));
        onConnected(result.itemId, result.name);
      },
    }),
  );

  const pending = startOAuth.isPending || connectBearer.isPending || connectNotionRest.isPending || connectGoogleSa.isPending;
  const activeError =
    startOAuth.error ?? connectBearer.error ?? connectNotionRest.error ?? connectGoogleSa.error;
  const errorMessage = activeError === null ? null : (errorText(activeError) ?? t("errors.unknown"));

  return (
    <SheetContent
      title={t("library.connect.title", { name: entry.title })}
      className="w-full sm:w-[min(560px,100vw)]"
      onCloseAutoFocus={focusBack(returnFocusTo)}
    >
      {entry.slug === "notion" ? (
        <ConnectNotionForm
          organization={organization}
          callbackUrl={callbackUrl}
          cimdAvailable={cimdAvailable}
          projects={projects}
          pending={pending}
          error={errorMessage}
          onCancel={onClose}
          onSubmitOAuth={(input) => {
            startOAuth.mutate({
              gallerySlug: "notion",
              ...(input.label === "" ? {} : { label: input.label }),
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
              writeEnabled: input.writeEnabled,
            });
          }}
          onSubmitMcpToken={(input) => {
            connectBearer.mutate({
              gallerySlug: "notion",
              ...(input.label === "" ? {} : { label: input.label }),
              token: input.token,
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
              writeEnabled: input.writeEnabled,
            });
          }}
          onSubmitRestToken={(input) => {
            connectNotionRest.mutate({
              ...(input.label === "" ? {} : { label: input.label }),
              token: input.token,
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
              writeEnabled: input.writeEnabled,
            });
          }}
        />
      ) : entry.slug === "google-docs" ? (
        <ConnectGoogleDocsForm
          organization={organization}
          callbackUrl={callbackUrl}
          projects={projects}
          pending={pending}
          error={errorMessage}
          onCancel={onClose}
          onSubmitServiceAccount={(input) => {
            connectGoogleSa.mutate({
              ...(input.label === "" ? {} : { label: input.label }),
              serviceAccountJson: input.serviceAccountJson,
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
              writeEnabled: input.writeEnabled,
            });
          }}
          onSubmitOAuth={(input) => {
            startOAuth.mutate({
              gallerySlug: "google-docs",
              googleMode: "builtin",
              ...(input.label === "" ? {} : { label: input.label }),
              clientId: input.clientId,
              clientSecret: input.clientSecret,
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
              writeEnabled: input.writeEnabled,
            });
          }}
        />
      ) : (
        <ConnectGenericForm
          entry={entry}
          organization={organization}
          callbackUrl={callbackUrl}
          projects={projects}
          manualFallback={manualFallback}
          pending={pending}
          error={errorMessage}
          onCancel={onClose}
          onStartAutoOAuth={(input) => {
            startOAuth.mutate({
              gallerySlug: entry.slug,
              ...(input.label === "" ? {} : { label: input.label }),
              ...(input.regionId === undefined ? {} : { regionId: input.regionId }),
              ...(input.urlOptionId === undefined ? {} : { urlOptionId: input.urlOptionId }),
              ...(input.urlParams === undefined ? {} : { urlParams: { ...input.urlParams } }),
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
            });
          }}
          onStartManualOAuth={(input) => {
            startOAuth.mutate({
              gallerySlug: entry.slug,
              ...(input.label === "" ? {} : { label: input.label }),
              ...(input.regionId === undefined ? {} : { regionId: input.regionId }),
              ...(input.urlOptionId === undefined ? {} : { urlOptionId: input.urlOptionId }),
              ...(input.urlParams === undefined ? {} : { urlParams: { ...input.urlParams } }),
              clientId: input.clientId,
              ...(input.clientSecret === undefined ? {} : { clientSecret: input.clientSecret }),
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
            });
          }}
          onConnectBearer={(input) => {
            connectBearer.mutate({
              gallerySlug: entry.slug,
              ...(input.label === "" ? {} : { label: input.label }),
              ...(input.regionId === undefined ? {} : { regionId: input.regionId }),
              ...(input.urlOptionId === undefined ? {} : { urlOptionId: input.urlOptionId }),
              ...(input.urlParams === undefined ? {} : { urlParams: { ...input.urlParams } }),
              token: input.token,
              projectScope: input.projectScope,
              projectIds: [...input.projectIds],
            });
          }}
        />
      )}
    </SheetContent>
  );
};

export const ConnectConnectorSheet = (props: ConnectConnectorSheetProps) => (
  <Sheet open={props.open && props.entry !== null} onOpenChange={(next) => { if (!next) props.onClose(); }}>
    {props.open && props.entry !== null ? <SheetInner key={props.entry.slug} {...props} entry={props.entry} /> : null}
  </Sheet>
);
