"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleXIcon,
  InfoIcon,
  Link2Icon,
  ListFilterIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareKanbanIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { ReactNode } from "react";

import { boardFilterOf, defaultPriorityOptions, parseGitHubSearch } from "@ostra/domain/github-board-filter";
import type { TicketConditions } from "@ostra/domain";
import type { ProjectId } from "@ostra/protocol";

import {
  conditionsOfRows,
  countActiveConditions,
  optionDotColor,
  priorityWord,
  rowsOfConditions,
  TicketConditionsEditor,
  typeDotColor,
} from "@/components/tickets/ticket-conditions-editor";
import type { ConditionCapabilities, ConditionCatalog, ConditionFieldDef, ConditionProjectDef, ConditionRow } from "@/components/tickets/ticket-conditions-editor";
import { agoText } from "@/components/trackers/tracker-words";
import { TrackerMark } from "@/components/trackers/tracker-mark";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import type { UnderlineTab } from "@/components/ui/underline-tabs";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { tNodes } from "@/lib/message-nodes";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { statusName } from "./board-words";
import type { BoardView, Mapping } from "./board-words";
import { GitHubMapping, isGitHubStatusesMode, Row } from "./github-mapping";
import type { StatusFallbackInfo } from "./github-mapping";
import { accountOf, GitHubProjectSection } from "./github-project";
import type { ProjectNames, ProjectWalk } from "./github-project";

// Milestone 14, ticket 11: the five underline tabs of a GitHub repo board's settings
// (`Statuses`, `Filter`, `Priority and fields`, `Projects`, `People`), matching the approved
// targets in `context/brand/app-targets/m14-github-issues-complete/`. Every tab's body is exported
// pure so unit/render tests can inspect every state without a browser.

export type GitHubBoardTab = "statuses" | "filter" | "fields" | "projects" | "people";

export type BoardFieldsData = RouterOutputs["boards"]["fields"];
export type BoardTypesData = RouterOutputs["boards"]["types"];
export type BoardProjectFieldsData = RouterOutputs["boards"]["projectFields"];
export type ParsedSearchData = RouterOutputs["boards"]["parseGitHubSearch"];

const ExternalLink = ({ href, children }: { readonly href: string | null; readonly children: ReactNode }) =>
  href === null ? (
    <span className="text-text">{children}</span>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-teal hover:underline">
      {children}
      <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
    </a>
  );

const TabSectionHead = ({ title, note, optional = false }: { readonly title: string; readonly note?: string; readonly optional?: boolean }) => (
  <div className="mb-2 flex flex-wrap items-baseline gap-2.5">
    <h3 className="text-body font-semibold text-text">{title}</h3>
    {optional ? <span className="text-sm text-faint">{t("boards.github.optional")}</span> : null}
    {note === undefined ? null : <span className="text-sm text-faint">{note}</span>}
  </div>
);

// ── 1. Filter tab (F-161/c3, c5; `board-github-filter`, `board-github-filter-phone`) ──────────

export type SearchFeedback =
  | { readonly kind: "idle" }
  | { readonly kind: "accepted"; readonly count: number; readonly noOps: readonly string[] }
  | { readonly kind: "refused"; readonly refused: readonly string[]; readonly message: string };

const NO_OP_TOKENS = /\b(?:is:open|is:issue|state:open)\b/gi;

/** Extracts accepted GitHub no-op tokens (`is:open`, `is:issue`, `state:open`) from a search query. */
export const acceptedNoOpsOf = (query: string): readonly string[] => {
  const seen = new Set<string>();
  for (const match of query.match(NO_OP_TOKENS) ?? []) {
    seen.add(match.toLowerCase());
  }
  return [...seen];
};

/** Strips `undefined` optional properties so `TicketConditions` satisfies `exactOptionalPropertyTypes`. */
const cleanFilter = (value: TicketConditions): NonNullable<Mapping["filter"]> => ({
  labels: value.labels,
  excludeLabels: value.excludeLabels,
  status: value.status,
  assignees: value.assignees,
  ...(value.types === undefined ? {} : { types: value.types }),
  ...(value.excludeTypes === undefined ? {} : { excludeTypes: value.excludeTypes }),
  ...(value.milestones === undefined ? {} : { milestones: value.milestones }),
  ...(value.priorities === undefined ? {} : { priorities: value.priorities }),
  ...(value.fields === undefined ? {} : { fields: value.fields }),
  ...(value.projectFields === undefined ? {} : { projectFields: value.projectFields }),
  ...(value.authorLogins === undefined ? {} : { authorLogins: value.authorLogins }),
  ...(value.authors === undefined ? {} : { authors: value.authors }),
});

/** Applies a parsed `TicketConditions` to a board mapping, clearing legacy `labelFilter`. */
export const mappingWithFilter = (mapping: Mapping, next: TicketConditions | undefined): Mapping => {
  const copy = { ...mapping };
  delete copy.labelFilter;
  if (next === undefined || countActiveConditions(next) === 0) {
    delete copy.filter;
    return copy;
  }
  return { ...copy, filter: cleanFilter(next) };
};

export type GitHubFilterBodyProps = {
  readonly board: BoardView;
  readonly projectName?: string;
  readonly mapping: Mapping;
  readonly canEdit: boolean;
  readonly catalog: ConditionCatalog;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly feedback: SearchFeedback;
  readonly filling: boolean;
  readonly onFill: () => void;
  readonly onChange: (mapping: Mapping) => void;
  readonly totalOpen?: number;
};

/** Pure body of the Filter tab: Paste a GitHub search + shared TicketConditionsEditor + count. */
export const GitHubFilterBody = ({
  board,
  projectName,
  mapping,
  canEdit,
  catalog,
  query,
  onQueryChange,
  feedback,
  filling,
  onFill,
  onChange,
  totalOpen,
}: GitHubFilterBodyProps) => {
  const repo = board.key ?? board.name;
  const effective = boardFilterOf(mapping);
  const rows = rowsOfConditions(effective);
  const capabilities: ConditionCapabilities = {
    labels: true,
    types: board.capabilities.ticketTypes,
    priority: mapping.priorityField !== undefined,
    status: false,
    milestone: true,
    assignee: true,
    authorLogins: true,
    authorsRow: board.visibility === "public",
    fields: catalog.fields.length > 0,
    projectFields: catalog.projects.some((p) => p.fields.length > 0),
  };

  const onRowsChange = (nextRows: readonly ConditionRow[]) => {
    const built = conditionsOfRows(nextRows);
    onChange(mappingWithFilter(mapping, nextRows.length === 0 ? undefined : built));
  };

  const countLine =
    totalOpen !== undefined && totalOpen >= board.openTickets
      ? t("boards.github.filter.matchCount", { matched: board.openTickets, repo, total: totalOpen })
      : t("boards.github.filter.matchCountSimple", { matched: board.openTickets });

  return (
    <div data-testid="github-filter-tab" className="space-y-4">
      <p className="text-ui leading-normal text-muted">
        {projectName !== undefined && projectName !== ""
          ? t("boards.github.filter.lede", { repo, project: projectName })
          : t("boards.github.filter.ledeGeneric", { repo })}
      </p>

      {/* Paste a GitHub search (F-161/c3) */}
      <div className="space-y-2" data-testid="github-search-paste">
        <div className="flex flex-wrap items-center gap-2">
          <TrackerMark kind="github_issues" size={14} label={false} />
          <label htmlFor="github-search-input" className="text-body font-medium text-text">
            {t("boards.github.filter.pasteTitle")}
          </label>
          <span className="text-sm text-faint">{t("boards.github.filter.pasteNote")}</span>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onFill();
          }}
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
        >
          <div
            className={cn(
              "flex h-[36px] min-w-0 flex-1 items-center gap-2 rounded-md border bg-surface px-2.5 max-sm:h-[42px]",
              feedback.kind === "refused" ? "border-red" : "border-control-line focus-within:border-text",
            )}
          >
            <SearchIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-faint" />
            <input
              id="github-search-input"
              type="text"
              value={query}
              disabled={!canEdit || filling}
              aria-invalid={feedback.kind === "refused"}
              placeholder={t("boards.github.filter.pastePlaceholder")}
              onChange={(event) => { onQueryChange(event.target.value); }}
              className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-text outline-none placeholder:text-faint"
            />
          </div>
          <Button type="submit" disabled={!canEdit || filling} className="h-[36px] shrink-0 max-sm:h-[42px] max-sm:w-full" data-testid="fill-filter-btn">
            {filling ? t("boards.github.filter.filling") : t("boards.github.filter.fill")}
          </Button>
        </form>

        {feedback.kind === "refused" ? (
          <p role="alert" className="flex items-start gap-2 text-ui leading-normal text-muted" data-testid="search-refused">
            <CircleXIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-red" />
            <span>
              {feedback.refused.length > 0 ? (
                <>
                  <span className="font-mono text-text underline decoration-red decoration-wavy underline-offset-4">{feedback.refused.join(", ")}</span>{" "}
                </>
              ) : null}
              {feedback.message}
            </span>
          </p>
        ) : feedback.kind === "accepted" ? (
          <p role="status" className="flex items-start gap-2 text-ui leading-normal text-muted" data-testid="search-accepted">
            <CheckIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-green" />
            <span>
              {feedback.count === 0
                ? t("boards.github.filter.acceptedEmpty", { repo })
                : feedback.noOps.length > 0
                  ? t("boards.github.filter.acceptedNoOp", {
                      conditions: plural(feedback.count, "boards.github.filter.conditionCount.one", "boards.github.filter.conditionCount.other"),
                      tokens: feedback.noOps.join(", "),
                    })
                  : t("boards.github.filter.accepted", {
                      conditions: plural(feedback.count, "boards.github.filter.conditionCount.one", "boards.github.filter.conditionCount.other"),
                    })}
            </span>
          </p>
        ) : null}
      </div>

      {/* Divider: the filter now */}
      <div className="flex items-center gap-3 pt-1">
        <div className="h-px flex-1 bg-line" />
        <span className="text-xs text-faint">{t("boards.github.filter.nowDivider")}</span>
        <div className="h-px flex-1 bg-line" />
      </div>

      <TicketConditionsEditor
        rows={rows}
        capabilities={capabilities}
        catalog={catalog}
        canEdit={canEdit}
        onChange={onRowsChange}
        footerNote={countLine}
        emptyNote={t("boards.github.filter.empty", { repo })}
        testId="board-filter-conditions"
      />
    </div>
  );
};

// ── 2. Priority and fields tab (F-159/c3, F-160/c3; `board-github-fields`) ────────────────────

const NONE_VALUE = "__none__";
const PRIORITY_LEVELS = [1, 2, 3, 4] as const;

export type GitHubFieldsBodyProps = {
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly canEdit: boolean;
  readonly fieldsData: BoardFieldsData | undefined;
  readonly typesData: BoardTypesData | undefined;
  readonly walk: ProjectWalk;
  readonly checkedAt: number;
  readonly now: number;
  readonly onChange: (mapping: Mapping) => void;
};

/** Pure body of the Priority and fields tab. */
export const GitHubFieldsBody = ({
  board,
  mapping,
  canEdit,
  fieldsData,
  typesData,
  walk,
  checkedAt,
  now,
  onChange,
}: GitHubFieldsBodyProps) => {
  const [showHow, setShowHow] = useState(false);
  const repo = board.key ?? board.name;
  const account = accountOf(board);
  const fields = fieldsData?.fields ?? [];
  const source = fieldsData?.source ?? "seen";
  const singleSelects = fields.filter((field) => field.type === "single_select");
  const types = typesData?.types ?? [];

  const currentPriority = mapping.priorityField;
  const selectedFieldDef = currentPriority === undefined ? undefined : singleSelects.find((f) => f.name.toLowerCase() === currentPriority.name.toLowerCase());
  const optionNames =
    currentPriority === undefined
      ? []
      : [...new Set([...(selectedFieldDef?.options ?? []), ...Object.keys(currentPriority.options)])];

  const inboxFields = mapping.inboxFields ?? [];
  const inboxCandidates = fields.filter((field) => field.name.toLowerCase() !== currentPriority?.name.toLowerCase());

  const pickPriorityField = (name: string) => {
    if (name === NONE_VALUE) {
      const next = { ...mapping };
      delete next.priorityField;
      onChange(next);
      return;
    }
    const def = singleSelects.find((f) => f.name === name);
    const options = defaultPriorityOptions(def?.options ?? []);
    onChange({ ...mapping, priorityField: { name, options } });
  };

  const setOptionLevel = (option: string, level: 1 | 2 | 3 | 4) => {
    if (currentPriority === undefined) return;
    onChange({
      ...mapping,
      priorityField: {
        ...currentPriority,
        options: { ...currentPriority.options, [option]: level },
      },
    });
  };

  const toggleInboxField = (name: string) => {
    const exists = inboxFields.some((held) => held.toLowerCase() === name.toLowerCase());
    const nextList = exists ? inboxFields.filter((held) => held.toLowerCase() !== name.toLowerCase()) : [...inboxFields, name];
    if (nextList.length === 0) {
      const copy = { ...mapping };
      delete copy.inboxFields;
      onChange(copy);
    } else {
      onChange({ ...mapping, inboxFields: nextList });
    }
  };

  const pickChildType = (name: string) => {
    if (name === NONE_VALUE) {
      const copy = { ...mapping };
      delete copy.childType;
      onChange(copy);
      return;
    }
    onChange({ ...mapping, childType: name });
  };

  const fieldKindText = (type: ConditionFieldDef["type"]): string => t(`boards.github.fields.kind.${type}`);

  return (
    <div data-testid="github-fields-tab" className="space-y-6">
      {/* Priority section */}
      <section data-testid="priority-field-section">
        <TabSectionHead title={t("boards.github.fields.priorityTitle")} note={t("boards.github.fields.priorityNote")} />
        <div className="border-t border-line">
          <Row name={t("boards.github.fields.priorityField")} hint={t("boards.github.fields.priorityFieldHint")}>
            {singleSelects.length === 0 && currentPriority === undefined ? (
              <span className="text-ui text-faint">{t("boards.github.fields.noSingleSelect", { repo })}</span>
            ) : (
              <Select value={currentPriority?.name ?? NONE_VALUE} disabled={!canEdit} onValueChange={pickPriorityField}>
                <SelectTrigger aria-label={t("boards.github.fields.priorityField")} className="h-[34px] w-full max-w-[260px] max-sm:h-11">
                  <SelectValue>{currentPriority?.name ?? t("boards.github.fields.priorityNone")}</SelectValue>
                </SelectTrigger>
                <SelectContent align="start">
                  <SelectItem value={NONE_VALUE}>{t("boards.github.fields.priorityNone")}</SelectItem>
                  {singleSelects.map((field) => (
                    <SelectItem key={field.name} value={field.name}>{field.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Row>

          {currentPriority !== undefined && optionNames.length > 0 ? (
            <Row name={t("boards.github.fields.priorityOptions")} hint={t("boards.github.fields.priorityOptionsHint")} testId="priority-options-map">
              <div className="w-full max-w-[460px] space-y-2">
                <div className="grid grid-cols-[minmax(0,1fr)_20px_190px] items-center gap-2 text-xs text-faint">
                  <span>{t("boards.github.fields.onGitHub")}</span>
                  <span />
                  <span>{t("boards.github.fields.inOstra")}</span>
                </div>
                {optionNames.map((option) => {
                  const level = currentPriority.options[option] ?? 4;
                  return (
                    <div key={option} className="grid grid-cols-[minmax(0,1fr)_20px_190px] items-center gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-body text-text">
                        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: optionDotColor(option) }} />
                        <span className="truncate">{option}</span>
                      </span>
                      <ArrowRightIcon aria-hidden className="size-3.5 text-faint" />
                      <Select
                        value={String(level)}
                        disabled={!canEdit}
                        onValueChange={(value) => {
                          const parsed = Number(value);
                          if (parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4) setOptionLevel(option, parsed);
                        }}
                      >
                        <SelectTrigger aria-label={t("boards.github.fields.optionPriority", { option })} className="h-[32px] w-full max-sm:h-10">
                          <SelectValue>{priorityWord(level)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent align="start">
                          {PRIORITY_LEVELS.map((lv) => (
                            <SelectItem key={lv} value={String(lv)}>{priorityWord(lv)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  );
                })}
              </div>
            </Row>
          ) : null}
        </div>
      </section>

      {/* Fields the Inbox shows */}
      <section data-testid="inbox-fields-section">
        <TabSectionHead title={t("boards.github.fields.inboxTitle")} note={t("boards.github.fields.inboxNote")} />
        {inboxCandidates.length === 0 ? (
          <p className="text-ui text-faint">{t("boards.github.fields.inboxEmpty", { repo })}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {inboxCandidates.map((field) => {
              const checked = inboxFields.some((held) => held.toLowerCase() === field.name.toLowerCase());
              return (
                <label
                  key={field.name}
                  className={cn(
                    "inline-flex min-h-[34px] cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1 text-ui transition-colors max-sm:min-h-[40px]",
                    checked ? "border-line-2 bg-surface text-text" : "border-line bg-bg text-muted hover:border-line-2",
                    !canEdit && "cursor-default",
                  )}
                >
                  <Checkbox
                    tone="teal"
                    checked={checked}
                    disabled={!canEdit}
                    onCheckedChange={() => { toggleInboxField(field.name); }}
                  />
                  <span className="font-medium text-text">{field.name}</span>
                  <span className="text-xs text-faint">{fieldKindText(field.type)}</span>
                </label>
              );
            })}
          </div>
        )}
        <p className="mt-2 text-sm text-faint">{t("boards.github.fields.inboxHelp")}</p>
      </section>

      {/* Child type (only when tracker declares ticketTypes — F-160/c3) */}
      {board.capabilities.ticketTypes ? (
        <section data-testid="child-type-section">
          <TabSectionHead title={t("boards.github.fields.childTypeTitle")} note={t("boards.github.fields.childTypeNote")} />
          <div className="flex flex-wrap items-center gap-3">
            <Select value={mapping.childType ?? NONE_VALUE} disabled={!canEdit} onValueChange={pickChildType}>
              <SelectTrigger aria-label={t("boards.github.fields.childTypeTitle")} className="h-[34px] w-[220px] max-sm:h-11 max-sm:w-full">
                <SelectValue>
                  {mapping.childType === undefined ? (
                    <span className="text-faint">{t("boards.github.fields.childTypeNone")}</span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: typeDotColor(mapping.childType) }} />
                      <span className="truncate">{mapping.childType}</span>
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value={NONE_VALUE}>{t("boards.github.fields.childTypeNone")}</SelectItem>
                {types.map((type) => (
                  <SelectItem key={type.id} value={type.name}>
                    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: typeDotColor(type.name) }} />
                    {type.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-sm text-faint">{t("boards.github.fields.childTypeHelp")}</span>
          </div>
        </section>
      ) : null}

      {/* Optional Issue fields: Read-only notice (F-159/c3 — neutral grey, never amber!) */}
      {source === "defined" ? (
        <p className="flex items-center gap-2 text-ui text-muted" data-testid="fields-defined">
          <CheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-green" />
          <span>{t("boards.github.fields.definedGrant", { n: fields.length, account, checked: agoText(checkedAt, now) })}</span>
        </p>
      ) : (
        <div className="max-w-[720px] rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui leading-normal text-muted" data-testid="fields-seen-grant">
          <div className="flex items-start gap-2.5">
            <ListFilterIcon aria-hidden className="mt-[3px] size-[15px] shrink-0 stroke-[1.75] text-faint" />
            <div className="min-w-0 flex-1">
              <p>
                {tNodes("boards.github.fields.seenGrant", {
                  repo,
                  account,
                  perm: <b className="font-medium text-text">{t("boards.github.fields.seenGrantPerm")}</b>,
                  app: walk.appName ?? t("boards.github.project.theApp"),
                })}{" "}
                <button
                  type="button"
                  onClick={() => { setShowHow((prev) => !prev); }}
                  className="text-teal hover:underline"
                  data-testid="fields-show-how"
                >
                  {t(showHow ? "boards.github.fields.hideHow" : "boards.github.fields.showMeHow")}
                </button>
              </p>
              {showHow ? (
                <p className="mt-2 border-t border-line pt-2 text-ui text-muted" data-testid="fields-grant-walk">
                  {tNodes("boards.github.fields.grantWalk", {
                    permissions: <ExternalLink href={walk.appPermissions}>{t("boards.github.project.permissionsLink", { app: walk.appName ?? t("boards.github.project.theApp") })}</ExternalLink>,
                    path: <b className="font-medium text-text">{t("boards.github.fields.grantWalkPath")}</b>,
                    level: <b className="font-medium text-text">{t("boards.github.fields.grantWalkLevel")}</b>,
                    account,
                    installation: <ExternalLink href={walk.installation}>{t("boards.github.project.installationLink", { account })}</ExternalLink>,
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ── 3. Projects tab (F-165/c1, c3, c4; `board-github-projects`, `board-github-states`) ────────

export type GitHubProjectsReadBodyProps = {
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly canEdit: boolean;
  readonly answer: BoardProjectFieldsData | undefined;
  readonly fieldsByProject: ReadonlyMap<number, readonly { readonly id: string; readonly name: string; readonly dataType: string }[]>;
  readonly walk: ProjectWalk;
  readonly checkedAt: number;
  readonly now: number;
  readonly onChange: (mapping: Mapping) => void;
  readonly onInspectProject?: (projectNumber: number) => void;
  readonly onRecheck?: () => void;
  readonly rechecking?: boolean;
  /** Optional Status write names for the F-165/c4 status-sync agreement note. */
  readonly statusWriteNames?: ProjectNames | null;
};

/** Pure body of Projects to read + status-sync agreement note (F-165/c1, c3, c4). */
export const GitHubProjectsReadBody = ({
  board,
  mapping,
  canEdit,
  answer,
  fieldsByProject,
  walk,
  checkedAt,
  now,
  onChange,
  onInspectProject,
  onRecheck,
  rechecking = false,
  statusWriteNames = null,
}: GitHubProjectsReadBodyProps) => {
  const account = accountOf(board);
  const picked = mapping.projectsRead ?? [];
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;

  const updatePicked = (next: NonNullable<Mapping["projectsRead"]>) => {
    if (next.length === 0) {
      const copy = { ...mapping };
      delete copy.projectsRead;
      onChange(copy);
    } else {
      onChange({ ...mapping, projectsRead: next });
    }
  };

  const toggleProject = (project: { readonly number: number; readonly nodeId: string }) => {
    const existing = picked.find((p) => p.projectNumber === project.number);
    if (existing !== undefined) {
      updatePicked(picked.filter((p) => p.projectNumber !== project.number));
      return;
    }
    onInspectProject?.(project.number);
    const knownFields = fieldsByProject.get(project.number) ?? [];
    const defaultField = knownFields.find((f) => f.name.toLowerCase() === "status") ?? knownFields[0];
    if (defaultField !== undefined) {
      updatePicked([...picked, { projectNumber: project.number, projectNodeId: project.nodeId, fieldIds: [defaultField.id] }]);
    } else {
      // Wait for field inspection, or toggle with Status placeholder only once fields are loaded.
      onInspectProject?.(project.number);
    }
  };

  const addField = (project: { readonly number: number; readonly nodeId: string }, fieldId: string) => {
    const existing = picked.find((p) => p.projectNumber === project.number);
    if (existing === undefined) {
      updatePicked([...picked, { projectNumber: project.number, projectNodeId: project.nodeId, fieldIds: [fieldId] }]);
      return;
    }
    if (existing.fieldIds.includes(fieldId)) return;
    updatePicked(picked.map((p) => (p.projectNumber === project.number ? { ...p, fieldIds: [...p.fieldIds, fieldId] } : p)));
  };

  const removeField = (projectNumber: number, fieldId: string) => {
    const existing = picked.find((p) => p.projectNumber === projectNumber);
    if (existing === undefined) return;
    const remaining = existing.fieldIds.filter((id) => id !== fieldId);
    if (remaining.length === 0) {
      updatePicked(picked.filter((p) => p.projectNumber !== projectNumber));
    } else {
      updatePicked(picked.map((p) => (p.projectNumber === projectNumber ? { ...p, fieldIds: remaining } : p)));
    }
  };

  const showStatusSyncNote = isGitHubStatusesMode(mapping) && mapping.project !== undefined;
  const syncProjectTitle =
    statusWriteNames?.title ??
    (mapping.project === undefined ? "" : t("boards.github.project.numbered", { n: mapping.project.projectNumber }));

  return (
    <div data-testid="github-projects-read" className="space-y-4">
      <div>
        <TabSectionHead title={t("boards.github.projectsRead.title")} optional />
        <p className="max-w-[700px] text-ui leading-normal text-muted">{t("boards.github.projectsRead.note", { account })}</p>
      </div>

      {answer?.availability === "personal-account" ? (
        <p className="flex max-w-[700px] items-start gap-2 text-ui leading-normal text-muted" data-testid="projects-read-personal">
          <InfoIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{tNodes("boards.github.projectsRead.personal", { account: <span className="font-mono text-text">{account}</span> })}</span>
        </p>
      ) : answer?.availability === "needs-permission" || board.projectsReadGrant === "organization-projects-read" ? (
        <div className="max-w-[700px] space-y-2.5" data-testid="projects-read-missing">
          <p className="flex items-start gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui leading-normal text-text">
            <CircleXIcon aria-hidden className="mt-[3px] size-[15px] shrink-0 stroke-[1.75] text-red" />
            <span>
              {tNodes("boards.github.projectsRead.missing", {
                account,
                permissions: <ExternalLink href={walk.appPermissions}>{t("boards.github.project.permissionsLink", { app: walk.appName ?? t("boards.github.project.theApp") })}</ExternalLink>,
                path: strong(t("boards.github.project.path")),
                level: strong(t("boards.github.projectsRead.levelRead")),
                readWrite: strong(t("boards.github.project.level")),
                installation: <ExternalLink href={walk.installation}>{t("boards.github.project.installationLink", { account })}</ExternalLink>,
              })}
            </span>
          </p>
          {/* Grey waiting row — never amber */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2 text-ui text-muted">
            <LoaderCircleIcon aria-hidden className="size-[14px] shrink-0 animate-spin stroke-[1.75] text-muted motion-reduce:animate-none" />
            <span className="min-w-0 flex-1">
              <span className="text-text">{t("boards.github.projectsRead.waiting")}</span>{" "}
              {t("boards.github.projectsRead.waitingBody", { account })}
            </span>
            {onRecheck === undefined ? null : (
              <button type="button" disabled={rechecking} onClick={onRecheck} className="text-ui text-teal hover:underline disabled:opacity-50">
                {t("boards.github.projectsRead.checkAgain")}
              </button>
            )}
          </div>
        </div>
      ) : answer !== undefined && answer.availability !== "available" ? (
        <p className="flex max-w-[700px] items-start gap-2 text-ui leading-normal text-muted">
          <InfoIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{answer.message}</span>
        </p>
      ) : answer === undefined ? (
        <Skeleton className="h-12 w-full max-w-[600px]" />
      ) : (
        <div className="space-y-2.5">
          <ul className="border-t border-line" data-testid="projects-read-list">
            {answer.projects
              .filter((project) => !project.closed || picked.some((p) => p.projectNumber === project.number))
              .map((project) => {
                const entry = picked.find((p) => p.projectNumber === project.number);
                const checked = entry !== undefined;
                const projectFields = fieldsByProject.get(project.number) ?? [];
                const fieldNameOf = (id: string) => projectFields.find((f) => f.id === id)?.name ?? id;
                const remainingFields = projectFields.filter((f) => !(entry?.fieldIds.includes(f.id) ?? false));
                return (
                  <li
                    key={project.number}
                    data-project-number={project.number}
                    className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b border-line py-3 sm:grid-cols-[20px_220px_minmax(0,1fr)]"
                  >
                    <Checkbox
                      tone="teal"
                      checked={checked}
                      disabled={!canEdit}
                      aria-label={project.title}
                      onCheckedChange={() => { toggleProject(project); }}
                      className="mt-1"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-body font-medium text-text">
                        <SquareKanbanIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-muted" />
                        <span className="truncate">{project.title}</span>
                        <span className="font-mono text-xs font-normal text-faint">#{project.number}</span>
                      </div>
                    </div>
                    <div className="col-span-2 flex flex-wrap items-center gap-1.5 pl-8 sm:col-span-1 sm:pl-0">
                      {(entry?.fieldIds ?? []).map((fieldId) => (
                        <span
                          key={fieldId}
                          className="inline-flex h-[24px] items-center gap-1 rounded-sm border border-line-2 bg-surface px-2 text-ui text-text"
                        >
                          <span className="truncate">{fieldNameOf(fieldId)}</span>
                          {canEdit ? (
                            <button
                              type="button"
                              aria-label={t("boards.conditions.removeValue", { value: fieldNameOf(fieldId) })}
                              onClick={() => { removeField(project.number, fieldId); }}
                              className="grid size-4 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text"
                            >
                              <XIcon aria-hidden className="size-3 stroke-[1.75]" />
                            </button>
                          ) : null}
                        </span>
                      ))}
                      {canEdit ? (
                        <Popover
                          onOpenChange={(open) => {
                            if (open) onInspectProject?.(project.number);
                          }}
                        >
                          <PopoverTrigger className="px-1.5 py-0.5 text-ui text-faint hover:text-text" data-testid={`project-add-field-${String(project.number)}`}>
                            {t("boards.github.projectsRead.addField")}
                          </PopoverTrigger>
                          <PopoverContent align="start" className="max-h-56 w-[220px] overflow-y-auto p-1">
                            {projectFields.length === 0 ? (
                              <div className="px-2 py-1.5 text-xs text-faint">{t("boards.github.projectsRead.noFields")}</div>
                            ) : remainingFields.length === 0 ? (
                              <div className="px-2 py-1.5 text-xs text-faint">{t("boards.github.projectsRead.noMoreFields")}</div>
                            ) : (
                              remainingFields.map((field) => (
                                <button
                                  key={field.id}
                                  type="button"
                                  onClick={() => { addField(project, field.id); }}
                                  className="flex h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                                >
                                  <span className="truncate">{field.name}</span>
                                  <span className="shrink-0 text-xs text-faint">{field.dataType.replaceAll("_", " ").toLowerCase()}</span>
                                </button>
                              ))
                            )}
                          </PopoverContent>
                        </Popover>
                      ) : null}
                    </div>
                  </li>
                );
              })}
          </ul>
          <p className="flex items-center gap-2 text-ui text-muted" data-testid="projects-read-ok">
            <CheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-green" />
            <span>{t("boards.github.projectsRead.ok", { account, checked: agoText(checkedAt, now) })}</span>
          </p>
        </div>
      )}

      {/* Status sync agreement note (F-165/c4) when both GitHub issue statuses and Project Status write are active */}
      {showStatusSyncNote ? (
        <div
          className="flex max-w-[700px] items-start gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui leading-normal text-muted"
          data-testid="project-status-sync-note"
        >
          <RefreshCwIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-muted" />
          <p>
            {tNodes("boards.github.projectsRead.statusSync", {
              project: strong(syncProjectTitle),
              started: strong(statusName(board, mapping.started)),
              inReview: strong(statusName(board, mapping.inReview)),
              done: strong(statusName(board, mapping.done)),
            })}
          </p>
        </div>
      ) : null}
    </div>
  );
};

// ── 4. People tab (F-162, F-163, F-164/c3; `board-github-people`, `board-github-states`) ──────

export type GitHubPeopleBodyProps = {
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly canEdit: boolean;
  /** Signed-in viewer's linked GitHub login, or `null` if not linked. */
  readonly viewerGitHubLogin: string | null;
  readonly onChange: (mapping: Mapping) => void;
};

/** Pure body of the People tab: driver assignment switch, /ostra commands, link banner, Comments from anyone. */
export const GitHubPeopleBody = ({
  board,
  mapping,
  canEdit,
  viewerGitHubLogin,
  onChange,
}: GitHubPeopleBodyProps) => {
  const repo = board.key ?? board.name;
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;
  const code = (text: string) => <code className="rounded bg-raise px-1.5 py-0.5 font-mono text-[12.5px] text-text">{text}</code>;

  return (
    <div data-testid="github-people-tab" className="space-y-6">
      {/* Assignees (F-164/c3) */}
      {board.capabilities.assign ? (
        <section data-testid="assign-driver-section">
          <TabSectionHead title={t("boards.github.people.assigneesTitle")} />
          <label className="flex max-w-[680px] items-start gap-3 text-ui leading-normal text-muted">
            <Switch
              checked={mapping.assignDriver === true}
              disabled={!canEdit}
              aria-label={t("boards.github.people.assignLabel")}
              onCheckedChange={(on) => { onChange({ ...mapping, assignDriver: on }); }}
              className="mt-[3px]"
            />
            <span>
              <span className="block text-body font-medium text-text">{t("boards.github.people.assignLabel")}</span>
              <span className="mt-0.5 block">
                {mapping.assignDriver === true
                  ? tNodes("boards.github.people.assignOn", { on: strong(t("boards.github.on")) })
                  : tNodes("boards.github.people.assignOff", { off: strong(t("boards.github.off")) })}
              </span>
            </span>
          </label>
        </section>
      ) : null}

      {/* Commands on GitHub (F-162, only when capability commentCommands is declared) */}
      {board.capabilities.commentCommands ? (
        <section className="space-y-3" data-testid="github-commands-section">
          <TabSectionHead title={t("boards.github.people.commandsTitle")} />
          <p className="text-ui text-muted">
            {tNodes("boards.github.people.commandsLead", { cmd: code("/ostra") })}
          </p>

          {/* Compact example comment */}
          <div className="max-w-[540px] rounded-[8px] border border-line-2 bg-surface px-3.5 py-2.5 text-ui">
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="grid size-5 place-items-center rounded-full bg-sel font-mono text-[10px] text-text">AR</span>
              <span>{t("boards.github.people.exampleComment", { login: "anaruiz", repo })}</span>
            </div>
            <p className="mt-1.5 font-mono text-[13px] text-text">
              <span className="text-teal">/ostra</span> {t("boards.github.people.exampleBody")}
            </p>
            <div className="mt-2 inline-flex items-center gap-1 rounded-full border border-line-2 px-2 py-0.5 font-mono text-xs text-muted">
              <span aria-hidden>👀</span> 1
            </div>
          </div>

          <dl className="max-w-[680px] space-y-1.5 text-ui">
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-[200px_minmax(0,1fr)]">
              <dt className="text-text">{t("boards.github.people.ruleNoTaskLabel")}</dt>
              <dd className="text-muted">
                {tNodes("boards.github.people.ruleNoTaskBody", { refine: code("/ostra refine") })}
              </dd>
            </div>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-[200px_minmax(0,1fr)]">
              <dt className="text-text">{t("boards.github.people.ruleRunningLabel")}</dt>
              <dd className="text-muted">{t("boards.github.people.ruleRunningBody")}</dd>
            </div>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-[200px_minmax(0,1fr)]">
              <dt className="text-text">{t("boards.github.people.ruleDoneLabel")}</dt>
              <dd className="text-muted">{t("boards.github.people.ruleDoneBody")}</dd>
            </div>
          </dl>

          {/* Viewer GitHub link status — neutral grey banner when unlinked (never amber) */}
          {viewerGitHubLogin === null ? (
            <div
              className="flex max-w-[680px] flex-wrap items-center justify-between gap-3 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui"
              data-testid="people-unlinked-banner"
            >
              <span className="flex min-w-0 items-center gap-2 text-muted">
                <Link2Icon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-faint" />
                <span>{t("boards.github.people.unlinkedBanner")}</span>
              </span>
              <Link href="/account" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0")}>
                <TrackerMark kind="github_issues" size={14} label={false} />
                {t("boards.github.people.linkButton")}
              </Link>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-ui text-muted" data-testid="people-linked-line">
              <CheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-green" />
              <span>
                {tNodes("boards.github.people.linkedLine", {
                  login: <span className="font-mono text-text">{viewerGitHubLogin}</span>,
                  cmd: code("/ostra"),
                })}
              </span>
            </p>
          )}
        </section>
      ) : null}

      {/* Comments from anyone (public repos only) */}
      {board.visibility === "public" ? (
        <section data-testid="comments-from-anyone">
          <TabSectionHead title={t("boards.github.comments")} note={t("boards.github.people.commentsPublicHint")} />
          <label className="flex max-w-[680px] items-start gap-3 text-ui leading-normal text-muted">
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
                : tNodes("boards.github.people.commentsOffM14", { off: strong(t("boards.github.off")), repo, cmd: code("/ostra") })}
            </span>
          </label>
        </section>
      ) : null}
    </div>
  );
};

// ── 5. Connected 5-tab container for a GitHub board ───────────────────────────────────────────

export const githubBoardTabs = (board: BoardView): readonly UnderlineTab<GitHubBoardTab>[] => [
  { id: "statuses", label: t("boards.github.tabs.statuses") },
  ...(board.capabilities.boardFilter ? [{ id: "filter" as const, label: t("boards.github.tabs.filter") }] : []),
  { id: "fields", label: t("boards.github.tabs.fields") },
  { id: "projects", label: t("boards.github.tabs.projects") },
  { id: "people", label: t("boards.github.tabs.people") },
];

export type GitHubBoardSettingsProps = {
  readonly projectId: ProjectId;
  readonly projectName?: string;
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly canEdit: boolean;
  readonly activeTab: GitHubBoardTab;
  readonly onTabChange: (tab: GitHubBoardTab) => void;
  readonly onChange: (mapping: Mapping) => void;
  readonly createLabels: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
  readonly statusesAvailable: boolean;
  readonly fallback?: StatusFallbackInfo | null;
  readonly now: number;
  readonly projectNames: ProjectNames | null;
};

/** Connected 5-tab settings surface for a GitHub repo board. */
export const GitHubBoardSettings = ({
  projectId,
  projectName,
  board,
  mapping,
  canEdit,
  activeTab,
  onTabChange,
  onChange,
  createLabels,
  statusesAvailable,
  fallback = null,
  now,
  projectNames,
}: GitHubBoardSettingsProps) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const attached = board.state.state === "attached";

  // Queries for tabs, enabled lazily when the board is attached.
  const fieldsQuery = useQuery({
    ...trpc.boards.fields.queryOptions({ boardId: board.id }),
    enabled: attached && (activeTab === "fields" || activeTab === "filter"),
  });
  const typesQuery = useQuery({
    ...trpc.boards.types.queryOptions({ boardId: board.id }),
    enabled: attached && board.capabilities.ticketTypes && (activeTab === "fields" || activeTab === "filter"),
  });
  const filtersQuery = useQuery({
    ...trpc.inbox.filters.queryOptions({ projectId }),
    enabled: activeTab === "filter",
  });
  const projectFieldsQuery = useQuery({
    ...trpc.boards.projectFields.queryOptions({ boardId: board.id }),
    enabled: attached && (activeTab === "projects" || activeTab === "filter"),
  });
  const connectionQuery = useQuery(trpc.trackers.get.queryOptions({ id: board.connection.id }));
  const accountGitHub = useQuery({ ...trpc.account.github.get.queryOptions(), enabled: activeTab === "people" });

  // Cache of fields per inspected GitHub Project number.
  const [inspectedFields, setInspectedFields] = useState<ReadonlyMap<number, readonly { readonly id: string; readonly name: string; readonly dataType: string; readonly options: readonly { readonly id: string; readonly name: string }[] }[]>>(
    () => new Map(),
  );
  const inspectProject = async (projectNumber: number) => {
    if (!attached || inspectedFields.has(projectNumber)) return;
    try {
      const read = await queryClient.query(trpc.boards.projectFields.queryOptions({ boardId: board.id, projectNumber }));
      if (read.availability === "available" && read.fields !== null) {
        const fieldsList = read.fields;
        setInspectedFields((prev) => new Map(prev).set(projectNumber, fieldsList));
      }
    } catch {
      // Quietly leave empty; user can retry opening the popover.
    }
  };

  // Search paste state for the Filter tab.
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFeedback, setSearchFeedback] = useState<SearchFeedback>({ kind: "idle" });
  const [filling, setFilling] = useState(false);

  const runFill = async () => {
    setFilling(true);
    try {
      if (canEdit) {
        const parsed = await queryClient.query(trpc.boards.parseGitHubSearch.queryOptions({ projectId, text: searchQuery }));
        if (parsed.ok) {
          onChange(mappingWithFilter(mapping, parsed.conditions));
          setSearchFeedback({ kind: "accepted", count: countActiveConditions(parsed.conditions), noOps: acceptedNoOpsOf(searchQuery) });
        } else {
          setSearchFeedback({ kind: "refused", refused: parsed.refused, message: parsed.message });
        }
      } else {
        const local = parseGitHubSearch(searchQuery);
        if (local.ok) {
          onChange(mappingWithFilter(mapping, local.conditions));
          setSearchFeedback({ kind: "accepted", count: countActiveConditions(local.conditions), noOps: acceptedNoOpsOf(searchQuery) });
        } else {
          setSearchFeedback({ kind: "refused", refused: local.refused, message: local.reason });
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? (errorText(error) ?? error.message) : t("boards.github.filter.refusedLead", { token: "search" });
      setSearchFeedback({ kind: "refused", refused: [], message: msg });
    } finally {
      setFilling(false);
    }
  };

  const gh = connectionQuery.data?.kind === "github_issues" ? connectionQuery.data.githubIssues : null;
  const walk: ProjectWalk = { appName: gh?.appName ?? null, appPermissions: gh?.links?.appPermissions ?? null, installation: gh?.links?.installation ?? null };
  const githubOrigin = (() => {
    const link = walk.installation ?? walk.appPermissions;
    if (link === null) return "https://github.com";
    try {
      return new URL(link).origin;
    } catch {
      return "https://github.com";
    }
  })();

  const tabs = githubBoardTabs(board);
  const resolvedTab: GitHubBoardTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : "statuses";

  const availableProjects: readonly ConditionProjectDef[] =
    projectFieldsQuery.data?.availability === "available"
      ? projectFieldsQuery.data.projects
          .filter((p) => (mapping.projectsRead ?? []).some((picked) => picked.projectNumber === p.number))
          .map((p) => ({
            number: p.number,
            title: p.title,
            fields: inspectedFields.get(p.number) ?? [],
          }))
      : [];

  const catalog: ConditionCatalog = {
    repoName: board.key ?? board.name,
    labels: filtersQuery.data?.labels ?? [],
    types: typesQuery.data?.types ?? [],
    statuses: (board.statusGroups ?? []).flatMap((g) => g.statuses.map((s) => ({ id: s.id, name: s.name }))),
    milestones: filtersQuery.data?.trackerProjects ?? [],
    assignees: filtersQuery.data?.assignees ?? [],
    fields: fieldsQuery.data?.fields ?? [],
    projects: availableProjects,
  };

  return (
    <div data-testid="github-board-settings">
      <UnderlineTabs
        tabs={tabs}
        selected={resolvedTab}
        onSelect={onTabChange}
        label={t("boards.github.tabs.label")}
        idPrefix={`board-${board.id}`}
        className="mb-5"
      />

      {resolvedTab === "statuses" ? (
        <div role="tabpanel" id={`board-${board.id}-panel-statuses`} aria-labelledby={`board-${board.id}-tab-statuses`}>
          <GitHubMapping
            board={board}
            mapping={mapping}
            canEdit={canEdit && attached}
            onChange={onChange}
            createLabels={createLabels}
            showStatusSource
            statusesAvailable={statusesAvailable}
            fallback={fallback}
            githubOrigin={githubOrigin}
            showComments={false}
          />
        </div>
      ) : null}

      {resolvedTab === "filter" ? (
        <div role="tabpanel" id={`board-${board.id}-panel-filter`} aria-labelledby={`board-${board.id}-tab-filter`}>
          <GitHubFilterBody
            board={board}
            {...(projectName === undefined ? {} : { projectName })}
            mapping={mapping}
            canEdit={canEdit && attached}
            catalog={catalog}
            query={searchQuery}
            onQueryChange={setSearchQuery}
            feedback={searchFeedback}
            filling={filling}
            onFill={() => { void runFill(); }}
            onChange={onChange}
          />
        </div>
      ) : null}

      {resolvedTab === "fields" ? (
        <div role="tabpanel" id={`board-${board.id}-panel-fields`} aria-labelledby={`board-${board.id}-tab-fields`}>
          <GitHubFieldsBody
            board={board}
            mapping={mapping}
            canEdit={canEdit && attached}
            fieldsData={fieldsQuery.data}
            typesData={typesQuery.data}
            walk={walk}
            checkedAt={fieldsQuery.dataUpdatedAt === 0 ? now : fieldsQuery.dataUpdatedAt}
            now={now}
            onChange={onChange}
          />
        </div>
      ) : null}

      {resolvedTab === "projects" ? (
        <div role="tabpanel" id={`board-${board.id}-panel-projects`} aria-labelledby={`board-${board.id}-tab-projects`}>
          <GitHubProjectsReadBody
            board={board}
            mapping={mapping}
            canEdit={canEdit && attached}
            answer={projectFieldsQuery.data}
            fieldsByProject={inspectedFields}
            walk={walk}
            checkedAt={projectFieldsQuery.dataUpdatedAt === 0 ? now : projectFieldsQuery.dataUpdatedAt}
            now={now}
            onChange={onChange}
            onInspectProject={(num) => { void inspectProject(num); }}
            onRecheck={() => { void projectFieldsQuery.refetch(); }}
            rechecking={projectFieldsQuery.isFetching}
            statusWriteNames={projectNames}
          />
          <GitHubProjectSection key={board.id} board={board} mapping={mapping} canEdit={canEdit} onChange={onChange} now={now} />
        </div>
      ) : null}

      {resolvedTab === "people" ? (
        <div role="tabpanel" id={`board-${board.id}-panel-people`} aria-labelledby={`board-${board.id}-tab-people`}>
          <GitHubPeopleBody
            board={board}
            mapping={mapping}
            canEdit={canEdit && attached}
            viewerGitHubLogin={accountGitHub.data?.link?.login ?? null}
            onChange={onChange}
          />
        </div>
      ) : null}
    </div>
  );
};

// Re-export `skipToken` guard check if needed by callers
export { skipToken };
