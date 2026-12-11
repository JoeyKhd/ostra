"use client";

import {
  ArchiveIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  CircleXIcon,
  ContrastIcon,
  CornerDownRightIcon,
  HistoryIcon,
  InfoIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";
import type { MessageKey } from "@/lib/messages";

import { categoryName, mappingProblems, statusExists, statusName } from "./board-words";
import type { BoardStatus, BoardView, Category, Mapping, NextLine } from "./board-words";
import type { ProjectNames } from "./github-project";

// A GitHub repo board's status mapping (F-154/c4, c10; grown in milestone 14 F-158; targets
// `boards-github-mapping`, `board-github-statuses`, `board-github-statuses-fallback` and
// `board-github-states`): supports both GitHub's own planning statuses (`statusSource: "statuses"`)
// and step labels (`statusSource: "labels"`), automatic fallback notice, archived step label
// warnings, and closing ownership under folded Details. Pure, so tests draw every state without a
// browser.

/** GitHub's kinds of status: planning status (`status:*`), open state, step label, or closed reason. */
export type GitHubStatusKind = "planning" | "state" | "label" | "closed";

export const isGitHub = (board: BoardView): boolean => board.connection.kind === "github_issues";

const allStatuses = (board: BoardView): readonly BoardStatus[] => (board.statusGroups ?? []).flatMap((group) => group.statuses);

/** Whether this board is currently configured to use GitHub's own issue statuses. */
export const isGitHubStatusesMode = (mapping: Mapping): boolean => mapping.statusSource === "statuses";

/** Whether the board's loaded status list contains GitHub planning statuses (`status:*`). */
export const hasPlanningStatuses = (board: BoardView): boolean => allStatuses(board).some((status) => status.id.startsWith("status:"));

export const githubKindOf = (status: Pick<BoardStatus, "id" | "vendorType">): GitHubStatusKind => {
  if (status.id.startsWith("status:")) return "planning";
  return status.vendorType === "label" ? "label" : status.vendorType === "state_reason" ? "closed" : "state";
};

const statusById = (board: BoardView, id: string): BoardStatus | undefined => allStatuses(board).find((item) => item.id === id);

const kindOfId = (board: BoardView, id: string): GitHubStatusKind => {
  if (id.startsWith("status:")) return "planning";
  const status = statusById(board, id);
  return status === undefined ? (id.startsWith("label:") ? "label" : id.startsWith("closed:") ? "closed" : "state") : githubKindOf(status);
};

/** Label name extracted from a `label:<name>` status ID, or `null`. */
export const labelNameOfId = (id: string): string | null => (id.startsWith("label:") && id.length > "label:".length ? id.slice("label:".length) : null);

/** Whether a mapped status is one of the repo's labels. */
export const isLabel = (board: BoardView, id: string): boolean => allStatuses(board).some((status) => status.id === id && githubKindOf(status) === "label");

/** Whether the board still needs step labels: only in step-labels mode when Started or In review isn't a label. */
export const needsStepLabels = (board: BoardView, mapping: Mapping): boolean =>
  !isGitHubStatusesMode(mapping) && (!isLabel(board, mapping.started) || !isLabel(board, mapping.inReview));

/** Every status on a step-labels board, grouped as GitHub shows them: state, labels, closed reasons. */
export const githubGroups = (board: BoardView): readonly { readonly kind: GitHubStatusKind; readonly statuses: readonly BoardStatus[] }[] =>
  (["planning", "state", "label", "closed"] as const)
    .map((kind) => ({ kind, statuses: allStatuses(board).filter((status) => githubKindOf(status) === kind).sort((a, b) => a.position - b.position) }))
    .filter((group) => group.statuses.length > 0);

/** Planning statuses grouped by ostra's four categories (`open`, `started`, `done`, `cancelled`). */
export const planningCategoryGroups = (board: BoardView): readonly { readonly category: Category; readonly statuses: readonly BoardStatus[] }[] =>
  (board.statusGroups ?? [])
    .map((group) => ({ category: group.category, statuses: group.statuses.filter((status) => status.id.startsWith("status:")).sort((a, b) => a.position - b.position) }))
    .filter((group) => group.statuses.length > 0);

const groupWord: Readonly<Record<GitHubStatusKind, MessageKey>> = {
  planning: "boards.github.statusSource.github",
  state: "boards.github.groupState",
  label: "boards.github.groupLabels",
  closed: "boards.github.groupClosed",
};

/** Icon for a GitHub planning status by its ostra category (`open`, `started`, `done`, `cancelled`). */
export const PlanningStatusIcon = ({ category }: { readonly category: Category }) => {
  const cls = "size-[15px] shrink-0 stroke-[1.75] text-muted";
  switch (category) {
    case "open":
      return <CircleIcon aria-hidden className={cls} />;
    case "started":
      return <ContrastIcon aria-hidden className={cls} />;
    case "done":
      return <CircleCheckIcon aria-hidden className={cls} />;
    case "cancelled":
      return <CircleXIcon aria-hidden className={cls} />;
    default:
      return category satisfies never;
  }
};

/** A GitHub status's icon: planning circle/half/check/x, Open's ring, a label's 8px teal dot, or a closed reason's check/slash. */
export const GitHubStatusIcon = ({ board, id }: { readonly board: BoardView; readonly id: string }) => {
  const kind = kindOfId(board, id);
  switch (kind) {
    case "planning":
      return <PlanningStatusIcon category={statusById(board, id)?.category ?? "open"} />;
    case "state":
      return <CircleDotIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />;
    case "label":
      return <span aria-hidden className="mx-[3.5px] size-2 shrink-0 rounded-full bg-[#6FB8AA]" />;
    case "closed":
      return id === "closed:completed" ? <CircleCheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" /> : <CircleSlashIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />;
    default:
      return kind satisfies never;
  }
};

/** A status as a value: its icon and name, `label` or `archived` after a label; a gone non-label in red, struck through. */
const GitHubStatusValue = ({ board, id, archived = false }: { readonly board: BoardView; readonly id: string; readonly archived?: boolean }) => {
  const labelText = labelNameOfId(id);
  if (archived && labelText !== null) {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <span aria-hidden className="mx-[3.5px] size-2 shrink-0 rounded-full bg-[#6FB8AA]" />
        <span className="truncate">{labelText}</span>
        <span className="text-xs text-faint">{t("boards.github.statusSource.archivedTag")}</span>
      </span>
    );
  }
  return statusExists(board, id) ? (
    <span className="flex min-w-0 items-center gap-2">
      <GitHubStatusIcon board={board} id={id} />
      <span className="truncate">{statusName(board, id)}</span>
      {isLabel(board, id) ? <span className="text-xs text-faint">{t("boards.github.label")}</span> : null}
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2 text-red">
      <CircleAlertIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75]" />
      <span className="truncate line-through">{labelText ?? statusName(board, id)}</span>
    </span>
  );
};

const StepSelect = ({
  board,
  value,
  onChange,
  label,
  kinds,
  planning,
  archived = false,
}: {
  readonly board: BoardView;
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly label: string;
  readonly kinds: readonly GitHubStatusKind[];
  readonly planning: boolean;
  readonly archived?: boolean;
}) => (
  <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label} className="h-[34px] w-full max-w-[300px] max-sm:h-11">
      <SelectValue placeholder={t("boards.mapping.pickStatus")}>
        {value === "" ? undefined : <GitHubStatusValue board={board} id={value} archived={archived} />}
      </SelectValue>
    </SelectTrigger>
    <SelectContent align="start">
      {planning
        ? planningCategoryGroups(board).map((group) => (
            <SelectGroup key={group.category}>
              <SelectLabel>{categoryName(group.category)}</SelectLabel>
              {group.statuses.map((status) => (
                <SelectItem key={status.id} value={status.id}>
                  <PlanningStatusIcon category={group.category} />
                  {status.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ))
        : githubGroups(board)
            .filter((group) => kinds.includes(group.kind))
            .map((group) => (
              <SelectGroup key={group.kind}>
                <SelectLabel>{t(groupWord[group.kind])}</SelectLabel>
                {group.statuses.map((status) => (
                  <SelectItem key={status.id} value={status.id}>
                    <GitHubStatusIcon board={board} id={status.id} />
                    {status.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
    </SelectContent>
  </Select>
);

const OpenStatuses = ({
  board,
  value,
  onChange,
  planning,
}: {
  readonly board: BoardView;
  readonly value: readonly string[];
  readonly onChange: (ids: readonly string[]) => void;
  readonly planning: boolean;
}) => {
  const toggle = (id: string) => { onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]); };
  return (
    <div className="flex min-h-[34px] w-full max-w-[360px] items-center gap-1.5 rounded-md border border-line-2 bg-surface py-1 pl-1.5 pr-1 max-sm:min-h-11">
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {value.map((id) => (
          <span key={id} className={cn("inline-flex h-[24px] items-center gap-1.5 rounded-sm border border-line-2 pl-2 pr-1 text-ui", statusExists(board, id) ? "text-text" : "text-red")}>
            <GitHubStatusValue board={board} id={id} />
            <button type="button" aria-label={t("boards.mapping.remove", { name: statusName(board, id) })} onClick={() => { toggle(id); }} className="grid size-5 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text">
              <XIcon aria-hidden className="size-3 stroke-[1.75]" />
            </button>
          </span>
        ))}
      </div>
      <Popover>
        <PopoverTrigger aria-label={t("boards.mapping.addStatus")} className="grid size-7 shrink-0 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text">
          <ChevronDownIcon aria-hidden className="size-4 stroke-[1.75]" />
        </PopoverTrigger>
        <PopoverContent className="w-[280px]">
          {planning
            ? planningCategoryGroups(board).map((group) => (
                <div key={group.category} role="group" aria-label={categoryName(group.category)}>
                  <div className="px-2 pb-1 pt-2 text-xs font-medium text-faint">{categoryName(group.category)}</div>
                  {group.statuses.map((status) => (
                    <button
                      key={status.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={value.includes(status.id)}
                      onClick={() => { toggle(status.id); }}
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      <PlanningStatusIcon category={group.category} />
                      <span className="flex-1 truncate">{status.name}</span>
                      {value.includes(status.id) ? <CheckIcon aria-hidden className="size-[14px] stroke-[1.75] text-text" /> : null}
                    </button>
                  ))}
                </div>
              ))
            : githubGroups(board).map((group) => (
                <div key={group.kind} role="group" aria-label={t(groupWord[group.kind])}>
                  <div className="px-2 pb-1 pt-2 text-xs font-medium text-faint">{t(groupWord[group.kind])}</div>
                  {group.statuses.map((status) => (
                    <button
                      key={status.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={value.includes(status.id)}
                      onClick={() => { toggle(status.id); }}
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      <GitHubStatusIcon board={board} id={status.id} />
                      <span className="flex-1 truncate">{status.name}</span>
                      {value.includes(status.id) ? <CheckIcon aria-hidden className="size-[14px] stroke-[1.75] text-text" /> : null}
                    </button>
                  ))}
                </div>
              ))}
        </PopoverContent>
      </Popover>
    </div>
  );
};

/** One row of a repo board's mapping: the step and its hint, the control, and what it does on GitHub. */
export const Row = ({ name, hint, hintRed = false, effect, children, testId }: { readonly name: string; readonly hint?: string; readonly hintRed?: boolean; readonly effect?: ReactNode; readonly children: ReactNode; readonly testId?: string }) => (
  <div className="grid min-h-12 grid-cols-1 items-start gap-x-4 gap-y-1.5 border-b border-line py-2.5 sm:grid-cols-[200px_minmax(0,1fr)]" data-testid={testId}>
    <div className="pt-1">
      <div className="text-body font-medium leading-5 text-text">{name}</div>
      {hint === undefined ? null : <div className={cn("text-xs leading-4", hintRed ? "text-red" : "text-faint")}>{hint}</div>}
    </div>
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">{children}</div>
      {effect === undefined ? null : (
        <div className="mt-1.5 flex items-start gap-1.5 text-[13px] text-muted">
          <CornerDownRightIcon aria-hidden className="mt-[2px] size-[13px] shrink-0 stroke-[1.75] text-faint" />
          <span>{effect}</span>
        </div>
      )}
    </div>
  </div>
);

/** Fallback audit metadata when GitHub stopped offering issue statuses on a repo (F-158/c5). */
export type StatusFallbackInfo = {
  /** Human-readable date/time string, e.g. `10 Dec at 16:40`, or `null` if unknown. */
  readonly atText: string | null;
};

/** Status source selector (F-158, targets `board-github-statuses`, `-fallback`, `board-github-states`). */
export const GitHubStatusSource = ({
  repo,
  source,
  statusesAvailable,
  fallback,
  canEdit,
  onChange,
}: {
  readonly repo: string;
  readonly source: "statuses" | "labels";
  readonly statusesAvailable: boolean;
  readonly fallback?: StatusFallbackInfo | null;
  readonly canEdit: boolean;
  readonly onChange: (next: "statuses" | "labels") => void;
}) => (
  <div className="mb-5 space-y-3" data-testid="github-status-source" data-source={source} data-available={statusesAvailable ? "true" : "false"}>
    {fallback !== undefined && fallback !== null ? (
      <div className="flex max-w-[720px] items-start gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui leading-normal text-muted" data-testid="status-source-fallback">
        <HistoryIcon aria-hidden className="mt-[3px] size-[15px] shrink-0 stroke-[1.75] text-muted" />
        <p>
          <b className="font-medium text-text">{t("boards.github.statusSource.fallbackTitle")}</b>{" "}
          {fallback.atText === null
            ? t("boards.github.statusSource.fallbackGeneric", { repo })
            : t("boards.github.statusSource.fallbackBody", { repo, when: fallback.atText })}
        </p>
      </div>
    ) : null}

    <div className="flex flex-wrap items-baseline gap-2.5">
      <h3 className="text-body font-semibold text-text">{t("boards.github.statusSource.title")}</h3>
      <span className="text-sm text-faint">{t("boards.github.statusSource.note", { repo })}</span>
    </div>

    {statusesAvailable ? (
      <>
        <RadioGroup
          value={source}
          disabled={!canEdit}
          aria-label={t("boards.github.statusSource.title")}
          onValueChange={(value) => { if (value === "statuses" || value === "labels") onChange(value); }}
          className="max-w-[720px] overflow-hidden rounded-[8px] border border-line-2"
        >
          <label
            htmlFor="status-source-statuses"
            className={cn(
              "flex cursor-pointer items-start gap-3 border-b border-line px-3.5 py-3",
              source === "statuses" && "bg-surface",
              !canEdit && "cursor-default",
            )}
          >
            <RadioGroupItem id="status-source-statuses" value="statuses" className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-body font-medium text-text">{t("boards.github.statusSource.github")}</span>
              <span className="block text-ui text-muted">{t("boards.github.statusSource.githubDesc")}</span>
            </span>
          </label>
          <label
            htmlFor="status-source-labels"
            className={cn(
              "flex cursor-pointer items-start gap-3 px-3.5 py-3",
              source === "labels" && "bg-surface",
              !canEdit && "cursor-default",
            )}
          >
            <RadioGroupItem id="status-source-labels" value="labels" className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-body font-medium text-text">{t("boards.github.statusSource.labels")}</span>
              <span className="block text-ui text-muted">
                {tNodes("boards.github.statusSource.labelsDesc", {
                  example: <code className="rounded bg-raise px-1 py-0.5 font-mono text-[12.5px] text-text">{t("boards.github.inProgressLabel")}</code>,
                })}
              </span>
            </span>
          </label>
        </RadioGroup>
        <p className="flex max-w-[720px] items-start gap-2 text-sm leading-normal text-faint">
          <InfoIcon aria-hidden className="mt-[2px] size-[14px] shrink-0 stroke-[1.75]" />
          <span>{t("boards.github.statusSource.previewNote")}</span>
        </p>
      </>
    ) : (
      <>
        {/* Adapter parity rule: never show a disabled GitHub statuses radio when unavailable. */}
        <div className="max-w-[720px] rounded-[8px] border border-line-2 bg-surface px-3.5 py-3" data-testid="status-source-labels-only">
          <div className="flex items-start gap-3">
            <span aria-hidden className="mt-0.5 inline-grid size-3.5 shrink-0 place-items-center rounded-full border border-text bg-surface">
              <span className="size-1.5 rounded-full bg-text" />
            </span>
            <span className="min-w-0">
              <span className="flex flex-wrap items-baseline gap-2">
                <span className="text-body font-medium text-text">{t("boards.github.statusSource.labels")}</span>
                <span className="text-xs text-faint">{t("boards.github.statusSource.labelsOnly", { repo })}</span>
              </span>
              <span className="block text-ui text-muted">
                {tNodes("boards.github.statusSource.labelsDesc", {
                  example: <code className="rounded bg-raise px-1 py-0.5 font-mono text-[12.5px] text-text">{t("boards.github.inProgressLabel")}</code>,
                })}
              </span>
            </span>
          </div>
        </div>
        {fallback === undefined || fallback === null ? (
          <p className="flex max-w-[720px] items-start gap-2 text-sm leading-normal text-faint">
            <InfoIcon aria-hidden className="mt-[2px] size-[14px] shrink-0 stroke-[1.75]" />
            <span>{t("boards.github.statusSource.unavailableNote", { repo })}</span>
          </p>
        ) : null}
      </>
    )}
  </div>
);

/** Formats an archived step label warning directly under the affected step (F-158/c6). */
const ArchivedLabelWarning = ({ label, repo, labelsUrl }: { readonly label: string; readonly repo: string; readonly labelsUrl: string }) => (
  <div className="mt-1.5 flex items-start gap-2 text-[13px] leading-normal text-text-2" data-testid="archived-step-label-warning">
    <ArchiveIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-red" />
    <span>
      {tNodes("boards.github.statusSource.archivedLabel", { label: <b className="font-medium text-text">{label}</b>, repo })}{" "}
      <a href={labelsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 whitespace-nowrap text-teal hover:underline">
        {t("boards.github.statusSource.labelsOnGitHub")}
        <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
      </a>
    </span>
  </div>
);

export type GitHubMappingProps = {
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly onChange: (mapping: Mapping) => void;
  readonly canEdit: boolean;
  /** "Create step labels": makes `ostra: in progress` and `ostra: in review` on the repo, then picks them. */
  readonly createLabels: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
  /** Whether to render the Status source radio/notice above Steps (on inside the Statuses tab). */
  readonly showStatusSource?: boolean;
  /** Whether GitHub issue statuses are currently available on this repo. */
  readonly statusesAvailable?: boolean;
  /** Optional status-source fallback audit notice (F-158/c5). */
  readonly fallback?: StatusFallbackInfo | null;
  /** Optional explicit list of archived label names (case-insensitive) in addition to missing `label:` statuses. */
  readonly archivedLabels?: readonly string[];
  /** Base GitHub web origin for the `Labels on GitHub ↗` link (defaults to `https://github.com`). */
  readonly githubOrigin?: string;
  /** Whether to render `Comments from anyone` inline (true for M13 standalone; false in M14 Statuses tab because People tab owns it). */
  readonly showComments?: boolean;
};

/** `Closes acme/calculator#142`: a PR's line on a repo board. */
export const githubMagicSample = (mapping: Mapping, key: string | null): string => `${mapping.magicWord} ${key ?? ""}#142`;

/**
 * Switches a GitHub board's `statusSource`, drafting sensible defaults from the statuses currently
 * on the board when available so the admin immediately sees valid choices.
 */
export const withStatusSource = (board: BoardView, mapping: Mapping, next: "statuses" | "labels"): Mapping => {
  if ((mapping.statusSource ?? "labels") === next) return mapping;
  if (next === "statuses") {
    const planning = allStatuses(board).filter((s) => s.id.startsWith("status:")).sort((a, b) => a.position - b.position);
    const opens = planning.filter((s) => s.category === "open").map((s) => s.id);
    const startedList = planning.filter((s) => s.category === "started");
    const done = planning.find((s) => s.category === "done");
    return {
      ...mapping,
      statusSource: "statuses",
      ...(opens.length > 0 ? { open: opens } : {}),
      ...(startedList[0] !== undefined ? { started: startedList[0].id } : {}),
      ...(startedList[1] !== undefined ? { inReview: startedList[1].id } : startedList[0] !== undefined ? { inReview: startedList[0].id } : {}),
      ...(done !== undefined ? { done: done.id } : {}),
    };
  }
  const labels = allStatuses(board).filter((s) => githubKindOf(s) === "label");
  const startedLabel = labels.find((s) => /\b(in[\s_-]*progress|doing|wip)\b/i.test(s.name));
  const reviewLabel = labels.find((s) => /review/i.test(s.name));
  return {
    ...mapping,
    statusSource: "labels",
    open: ["open"],
    started: startedLabel?.id ?? "open",
    inReview: reviewLabel?.id ?? startedLabel?.id ?? "open",
    done: "closed:completed",
  };
};

/** A repo board's mapping: optional Status source, Steps (GitHub statuses or step labels), archived warnings, and closing under Details. */
export const GitHubMapping = ({
  board,
  mapping,
  onChange,
  canEdit,
  createLabels,
  showStatusSource = false,
  statusesAvailable,
  fallback = null,
  archivedLabels = [],
  githubOrigin = "https://github.com",
  showComments = true,
}: GitHubMappingProps) => {
  const problems = mappingProblems(board, mapping);
  const repo = board.key ?? board.name;
  const planning = isGitHubStatusesMode(mapping);
  const available = statusesAvailable ?? (planning || hasPlanningStatuses(board));
  const labelsUrl = `${githubOrigin.replace(/\/+$/, "")}/${repo}/labels`;
  const archivedFolded = new Set(archivedLabels.map((name) => name.trim().toLowerCase()));
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;

  const archivedLabelFor = (id: string): string | null => {
    if (planning) return null;
    const label = labelNameOfId(id);
    if (label === null) return null;
    if (archivedFolded.has(label.toLowerCase()) || problems.gone.has(id)) return label;
    return null;
  };

  const gone = (id: string) => {
    if (archivedLabelFor(id) !== null) return {};
    return problems.gone.has(id) ? { hint: t("boards.mapping.gone"), hintRed: true } : {};
  };

  const single = (key: "started" | "inReview" | "done", label: string, kinds: readonly GitHubStatusKind[]) => {
    const archived = archivedLabelFor(mapping[key]) !== null;
    return canEdit ? (
      <StepSelect board={board} value={mapping[key]} label={label} kinds={kinds} planning={planning} archived={archived} onChange={(id) => { onChange({ ...mapping, [key]: id }); }} />
    ) : (
      <span className="text-body text-text">
        <GitHubStatusValue board={board} id={mapping[key]} archived={archived} />
      </span>
    );
  };

  const offer = needsStepLabels(board, mapping);
  const startedArchived = archivedLabelFor(mapping.started);
  const inReviewArchived = archivedLabelFor(mapping.inReview);

  return (
    <div data-testid="github-mapping" data-status-source={planning ? "statuses" : "labels"}>
      {showStatusSource ? (
        <GitHubStatusSource
          repo={repo}
          source={planning ? "statuses" : "labels"}
          statusesAvailable={available}
          fallback={fallback}
          canEdit={canEdit}
          onChange={(next) => { onChange(withStatusSource(board, mapping, next)); }}
        />
      ) : null}

      {offer && canEdit ? (
        <div className="mb-3 flex max-w-[720px] flex-wrap items-center gap-x-4 gap-y-2 rounded-[8px] border border-line-2 px-3.5 py-2.5" data-testid="step-labels-offer">
          <TagIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />
          <p className="min-w-0 flex-1 text-ui leading-normal text-muted">
            {tNodes("boards.github.noLabels", { repo: <span className="font-mono text-text">{repo}</span>, started: strong(t("boards.github.inProgressLabel")), inReview: strong(t("boards.github.inReviewLabel")) })}
          </p>
          <Button onClick={createLabels.run} disabled={createLabels.pending} data-testid="create-step-labels">
            {createLabels.pending ? t("boards.github.creating") : t("boards.github.createLabels")}
          </Button>
          {createLabels.error === null ? null : (
            <p role="alert" className="basis-full text-sm text-red">
              {createLabels.error}
            </p>
          )}
        </div>
      ) : null}

      {showStatusSource ? (
        <div className="mb-2 flex flex-wrap items-baseline gap-2.5">
          <h3 className="text-body font-semibold text-text">{t("boards.github.statusSource.stepsTitle")}</h3>
          <span className="text-sm text-faint">
            {t(planning ? "boards.github.statusSource.stepsNoteStatuses" : "boards.github.statusSource.stepsNoteLabels")}
          </span>
        </div>
      ) : null}

      <div className="border-t border-line">
        <Row name={t("boards.mapping.open")} {...(problems.openEmpty ? { hint: t("boards.mapping.openEmpty"), hintRed: true } : { hint: t("boards.github.openHint") })}>
          {canEdit ? (
            <OpenStatuses board={board} value={mapping.open} planning={planning} onChange={(open) => { onChange({ ...mapping, open: [...open] }); }} />
          ) : (
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-body text-text">
              {mapping.open.map((id) => (
                <GitHubStatusValue key={id} board={board} id={id} />
              ))}
            </span>
          )}
        </Row>
        <Row
          name={t("boards.mapping.started")}
          hint={t("boards.mapping.startedHint")}
          {...gone(mapping.started)}
          effect={
            startedArchived !== null
              ? undefined
              : planning
                ? t("boards.github.statusSource.effectStatus", { status: statusName(board, mapping.started) })
                : t("boards.github.startedEffect")
          }
          testId="step-started"
        >
          {single("started", t("boards.mapping.started"), ["label", "state"])}
          {startedArchived === null ? null : <ArchivedLabelWarning label={startedArchived} repo={repo} labelsUrl={labelsUrl} />}
        </Row>
        <Row
          name={t("boards.mapping.inReview")}
          hint={t("boards.mapping.inReviewHint")}
          {...gone(mapping.inReview)}
          effect={
            inReviewArchived !== null
              ? undefined
              : planning
                ? t("boards.github.statusSource.effectStatusShort", { status: statusName(board, mapping.inReview) })
                : tNodes("boards.github.inReviewEffect", { label: strong(statusName(board, mapping.started)) })
          }
          testId="step-in-review"
        >
          {single("inReview", t("boards.mapping.inReview"), ["label", "state"])}
          {inReviewArchived === null ? null : <ArchivedLabelWarning label={inReviewArchived} repo={repo} labelsUrl={labelsUrl} />}
        </Row>
        <Row
          name={t("boards.mapping.done")}
          hint={t("boards.mapping.doneHint")}
          {...gone(mapping.done)}
          effect={planning ? t("boards.github.statusSource.effectDoneStatus", { status: statusName(board, mapping.done) }) : t("boards.github.doneEffect")}
        >
          {single("done", t("boards.mapping.done"), ["closed"])}
        </Row>
        {showComments && board.visibility === "public" ? (
          <Row name={t("boards.github.comments")} hint={t("boards.github.commentsHint")} testId="comments-from-anyone">
            <label className="flex max-w-[520px] items-start gap-3 text-ui text-muted">
              <Switch
                checked={mapping.commentsFromAnyone === true}
                disabled={!canEdit}
                aria-label={t("boards.github.comments")}
                onCheckedChange={(on) => { onChange({ ...mapping, commentsFromAnyone: on }); }}
                className="mt-[2px]"
              />
              <span>
                {mapping.commentsFromAnyone === true
                  ? tNodes("boards.github.commentsOn", { on: strong(t("boards.github.on")) })
                  : tNodes("boards.github.commentsOff", { off: strong(t("boards.github.off")), repo })}
              </span>
            </label>
          </Row>
        ) : null}
      </div>
      <DetailsFold what={t("boards.github.detailsWhat")} testId="github-mapping-details" className="mt-1">
        <div className="border-t border-line">
          <Row name={t("boards.mapping.doneBy")} effect={mapping.doneBy === "integration" ? t("boards.github.doneByHint") : undefined}>
            <ToggleGroup
              type="single"
              value={mapping.doneBy}
              disabled={!canEdit}
              aria-label={t("boards.mapping.doneBy")}
              onValueChange={(value) => { if (value === "integration" || value === "ostra") onChange({ ...mapping, doneBy: value }); }}
            >
              <ToggleGroupItem value="integration">{t("boards.github.keyword")}</ToggleGroupItem>
              <ToggleGroupItem value="ostra">{t("boards.mapping.ostra")}</ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <Row name={t("boards.mapping.magicWord")} hint={t("boards.mapping.magicWordHint")}>
            <ToggleGroup
              type="single"
              value={mapping.magicWord}
              disabled={!canEdit}
              aria-label={t("boards.mapping.magicWord")}
              onValueChange={(value) => { if (value === "Closes" || value === "Refs") onChange({ ...mapping, magicWord: value }); }}
            >
              <ToggleGroupItem value="Closes" className="px-5">Closes</ToggleGroupItem>
              <ToggleGroupItem value="Refs" className="px-5">Refs</ToggleGroupItem>
            </ToggleGroup>
            <span className="font-mono text-ui text-faint">{githubMagicSample(mapping, board.key)}</span>
          </Row>
        </div>
      </DetailsFold>
    </div>
  );
};

/** What the next task does on the issue, one sentence per step, from the unsaved mapping. */
export const githubNextLines = (board: BoardView, mapping: Mapping, project: ProjectNames | null = null): readonly NextLine[] => {
  const name = (id: string) => statusName(board, id);
  const planning = isGitHubStatusesMode(mapping);
  const done = planning ? name(mapping.done) : name(mapping.done).replace(/^Closed as /, "");
  // Ticket 12 (F-154/c11): with a Project whose options are read, each step also names the Status it sets.
  const line = (plain: MessageKey, withProject: MessageKey, status: string, option: string | null | undefined): NextLine =>
    option === null || option === undefined
      ? { text: t(plain), status, transition: null }
      : { text: t(withProject, { project: project?.title ?? t("boards.github.project.numbered", { n: project?.number ?? 0 }) }), status, transition: option };
  if (planning) {
    return [
      line("boards.github.statusSource.next1Status", "boards.github.statusSource.next1StatusProject", name(mapping.started), project?.started),
      mapping.inReview === mapping.started
        ? line("boards.github.statusSource.next2StatusSame", "boards.github.statusSource.next2StatusSameProject", name(mapping.inReview), project?.inReview)
        : line("boards.github.statusSource.next2Status", "boards.github.statusSource.next2StatusProject", name(mapping.inReview), project?.inReview),
      mapping.doneBy === "integration"
        ? line("boards.github.next3Keyword", "boards.github.next3KeywordProject", mapping.magicWord, project?.done)
        : line("boards.github.statusSource.next3Status", "boards.github.statusSource.next3StatusProject", done, project?.done),
    ];
  }
  return [
    line("boards.github.next1", "boards.github.next1Project", name(mapping.started), project?.started),
    mapping.inReview === mapping.started
      ? line("boards.github.next2Same", "boards.github.next2SameProject", name(mapping.inReview), project?.inReview)
      : line("boards.github.next2", "boards.github.next2Project", name(mapping.inReview), project?.inReview),
    mapping.doneBy === "integration"
      ? line("boards.github.next3Keyword", "boards.github.next3KeywordProject", mapping.magicWord, project?.done)
      : line("boards.github.next3", "boards.github.next3Project", done, project?.done),
  ];
};
