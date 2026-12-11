"use client";

import {
  CheckIcon,
  CircleDotIcon,
  FlagIcon,
  GlobeIcon,
  ListIcon,
  MilestoneIcon,
  PlusIcon,
  ShapesIcon,
  SquareKanbanIcon,
  TagIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import type {
  AssigneeCondition,
  FieldConditionOp,
  PriorityConditionValue,
  TicketConditions,
} from "@ostra/domain";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";
import type { MessageKey } from "@/lib/messages";

// Shared ticket conditions editor (milestone 14, F-159, F-160, F-161, F-164, F-165; ADR 0077
// section 4; targets `board-github-filter`, `board-github-filter-phone`, `automation-conditions`
// and `board-github-states`): one `field · operator · values · ×` row editor shared by a GitHub
// board's filter and an automation intake rule. Grouped field picker (`Ticket`, `Fields on <repo>`,
// each `<Project> #<N>`) shows only what the board's tracker declares — never disabled rows.

export type ConditionFieldDef = {
  readonly name: string;
  readonly type: "text" | "date" | "single_select" | "multi_select" | "number";
  readonly options: readonly string[];
};

export type ConditionProjectDef = {
  readonly number: number;
  readonly title: string;
  readonly fields: readonly {
    readonly id: string;
    readonly name: string;
    readonly dataType: string;
    readonly options: readonly { readonly id: string; readonly name: string }[];
  }[];
};

export type ConditionCatalog = {
  readonly repoName?: string;
  readonly labels: readonly string[];
  readonly types: readonly { readonly id: string; readonly name: string }[];
  readonly statuses: readonly { readonly id: string; readonly name: string }[];
  readonly milestones: readonly string[];
  readonly assignees: readonly { readonly id: string; readonly name: string }[];
  readonly fields: readonly ConditionFieldDef[];
  readonly projects: readonly ConditionProjectDef[];
};

/** Which condition kinds the board's tracker declares (adapter parity: omitted, never disabled). */
export type ConditionCapabilities = {
  readonly labels: boolean;
  readonly types: boolean;
  readonly priority: boolean;
  readonly status: boolean;
  readonly milestone: boolean;
  readonly assignee: boolean;
  readonly authorLogins: boolean;
  readonly authorsRow: boolean;
  readonly fields: boolean;
  readonly projectFields: boolean;
};

export type ConditionRow =
  | { readonly id: string; readonly kind: "labels"; readonly op: "all" | "any" | "none"; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "types"; readonly op: "any" | "none"; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "priority"; readonly values: readonly PriorityConditionValue[] }
  | { readonly id: string; readonly kind: "status"; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "milestone"; readonly op: "any" | "none"; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "assignee"; readonly values: readonly AssigneeCondition[] }
  | { readonly id: string; readonly kind: "author"; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "authors"; readonly value: "with-access" | "anyone" }
  | { readonly id: string; readonly kind: "field"; readonly name: string; readonly op: FieldConditionOp; readonly values: readonly string[] }
  | { readonly id: string; readonly kind: "projectField"; readonly projectNumber: number; readonly field: string; readonly op: FieldConditionOp; readonly values: readonly string[] };

export type FieldPickerChoice =
  | { readonly key: string; readonly label: string; readonly meta?: string; readonly kind: "labels" | "types" | "priority" | "status" | "milestone" | "assignee" | "author" | "authors" }
  | { readonly key: string; readonly label: string; readonly meta?: string; readonly kind: "field"; readonly name: string }
  | { readonly key: string; readonly label: string; readonly meta?: string; readonly kind: "projectField"; readonly projectNumber: number; readonly field: string };

export type FieldPickerGroup = {
  readonly id: string;
  readonly label: string;
  readonly items: readonly FieldPickerChoice[];
};

/** Stable 8px dot colours for GitHub types & labels (never amber-looking hues). */
const DOT_PALETTE = ["#4D7EBF", "#4FB286", "#8B6FC2", "#E5675C", "#6FB8AA", "#8B8E93"] as const;

export const typeDotColor = (name: string): string => {
  const folded = name.trim().toLowerCase();
  if (folded === "bug") return "#E5675C";
  if (folded === "feature") return "#4D7EBF";
  if (folded === "epic") return "#8B6FC2";
  if (folded === "task" || folded === "sub-task") return "#8B8E93";
  let hash = 0;
  for (let i = 0; i < folded.length; i += 1) {
    hash = (hash * 31 + folded.charCodeAt(i)) | 0;
  }
  return DOT_PALETTE[Math.abs(hash) % DOT_PALETTE.length] ?? "#8B8E93";
};

export const optionDotColor = (name: string): string => {
  const folded = name.trim().toLowerCase();
  if (folded === "urgent" || folded === "critical" || folded === "p0") return "#E5675C";
  if (folded === "high" || folded === "p1") return "#D97745";
  if (folded === "medium" || folded === "p2" || folded === "in progress") return "#4D7EBF";
  if (folded === "low" || folded === "ready" || folded === "done") return "#4FB286";
  return typeDotColor(name);
};

export const priorityWord = (value: PriorityConditionValue): string => {
  if (value === "none") return t("boards.conditions.noPriority");
  switch (value) {
    case 1:
      return t("boards.conditions.priority.1");
    case 2:
      return t("boards.conditions.priority.2");
    case 3:
      return t("boards.conditions.priority.3");
    case 4:
      return t("boards.conditions.priority.4");
    default:
      return value satisfies never;
  }
};

const fieldKindLabel = (kind: string): string => {
  switch (kind) {
    case "single_select":
      return t("boards.github.fields.kind.single_select");
    case "multi_select":
      return t("boards.github.fields.kind.multi_select");
    case "date":
      return t("boards.github.fields.kind.date");
    case "text":
      return t("boards.github.fields.kind.text");
    case "number":
      return t("boards.github.fields.kind.number");
    default:
      return kind.replaceAll("_", " ").toLowerCase();
  }
};

/** Converts stored `TicketConditions` into editable `ConditionRow`s. */
export const rowsOfConditions = (conditions: TicketConditions | null | undefined): readonly ConditionRow[] => {
  if (conditions === null || conditions === undefined) return [];
  const rows: ConditionRow[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${String(++seq)}`;
  if (conditions.labels !== null && conditions.labels.names.length > 0) {
    rows.push({ id: nextId("labels"), kind: "labels", op: conditions.labels.mode, values: [...conditions.labels.names] });
  }
  if (conditions.excludeLabels.length > 0) {
    rows.push({ id: nextId("labels-none"), kind: "labels", op: "none", values: [...conditions.excludeLabels] });
  }
  if (conditions.types !== undefined && conditions.types.length > 0) {
    rows.push({ id: nextId("types"), kind: "types", op: "any", values: [...conditions.types] });
  }
  if (conditions.excludeTypes !== undefined && conditions.excludeTypes.length > 0) {
    rows.push({ id: nextId("types-none"), kind: "types", op: "none", values: [...conditions.excludeTypes] });
  }
  if (conditions.priorities !== undefined && conditions.priorities.length > 0) {
    rows.push({ id: nextId("priority"), kind: "priority", values: [...conditions.priorities] });
  }
  if (conditions.status !== null) {
    if (conditions.status.by === "id") {
      rows.push({ id: nextId("status"), kind: "status", values: [...conditions.status.ids] });
    } else {
      rows.push({ id: nextId("status"), kind: "status", values: conditions.status.categories.map((cat) => `category:${cat}`) });
    }
  }
  if (conditions.milestones !== undefined && conditions.milestones !== null) {
    if (conditions.milestones.kind === "none") {
      rows.push({ id: nextId("milestone"), kind: "milestone", op: "none", values: [] });
    } else {
      rows.push({ id: nextId("milestone"), kind: "milestone", op: "any", values: [...conditions.milestones.names] });
    }
  }
  if (conditions.assignees.length > 0) {
    rows.push({ id: nextId("assignee"), kind: "assignee", values: [...conditions.assignees] });
  }
  if (conditions.fields !== undefined) {
    for (const field of conditions.fields) {
      rows.push({ id: nextId("field"), kind: "field", name: field.name, op: field.op, values: [...field.values] });
    }
  }
  if (conditions.projectFields !== undefined) {
    for (const pf of conditions.projectFields) {
      rows.push({
        id: nextId("pfield"),
        kind: "projectField",
        projectNumber: pf.projectNumber,
        field: pf.field,
        op: pf.op,
        values: [...pf.values],
      });
    }
  }
  if (conditions.authorLogins !== undefined && conditions.authorLogins.length > 0) {
    rows.push({ id: nextId("author"), kind: "author", values: [...conditions.authorLogins] });
  }
  if (conditions.authors !== undefined) {
    rows.push({ id: nextId("authors"), kind: "authors", value: conditions.authors });
  }
  return rows;
};

/** Converts editable `ConditionRow`s back into a strict `TicketConditions` object. */
export const conditionsOfRows = (rows: readonly ConditionRow[]): TicketConditions => {
  let labels: TicketConditions["labels"] = null;
  const excludeLabels: string[] = [];
  const types: string[] = [];
  const excludeTypes: string[] = [];
  const priorities: PriorityConditionValue[] = [];
  let status: TicketConditions["status"] = null;
  let milestones: TicketConditions["milestones"];
  const assignees: AssigneeCondition[] = [];
  const fields: NonNullable<TicketConditions["fields"]> = [];
  const projectFields: NonNullable<TicketConditions["projectFields"]> = [];
  const authorLogins: string[] = [];
  let authors: TicketConditions["authors"];

  const addUnique = (target: string[], items: readonly string[]) => {
    for (const item of items) {
      const trimmed = item.trim();
      if (trimmed !== "" && !target.some((held) => held.toLowerCase() === trimmed.toLowerCase())) {
        target.push(trimmed);
      }
    }
  };

  for (const row of rows) {
    switch (row.kind) {
      case "labels": {
        const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
        if (clean.length === 0) break;
        if (row.op === "none") {
          addUnique(excludeLabels, clean);
        } else {
          const merged: string[] = labels === null ? [] : [...labels.names];
          addUnique(merged, clean);
          labels = { mode: row.op, names: merged };
        }
        break;
      }
      case "types": {
        const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
        if (clean.length === 0) break;
        if (row.op === "none") addUnique(excludeTypes, clean);
        else addUnique(types, clean);
        break;
      }
      case "priority": {
        for (const p of row.values) {
          if (!priorities.includes(p)) priorities.push(p);
        }
        break;
      }
      case "status": {
        const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
        if (clean.length === 0) break;
        const cats = clean
          .filter((v) => v.startsWith("category:"))
          .map((v) => v.slice("category:".length))
          .filter((v): v is "open" | "started" | "done" | "cancelled" => v === "open" || v === "started" || v === "done" || v === "cancelled");
        const ids = clean.filter((v) => !v.startsWith("category:"));
        if (ids.length > 0) {
          status = { by: "id", ids };
        } else if (cats.length > 0) {
          status = { by: "category", categories: cats };
        }
        break;
      }
      case "milestone": {
        if (row.op === "none") {
          milestones = { kind: "none" };
        } else {
          const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
          if (clean.length > 0) milestones = { kind: "any", names: clean };
        }
        break;
      }
      case "assignee": {
        for (const item of row.values) {
          const dup = assignees.some((held) => {
            if (held.kind !== item.kind) return false;
            if (held.kind === "user" && item.kind === "user") return held.userId.toLowerCase() === item.userId.toLowerCase();
            return true;
          });
          if (!dup) assignees.push(item);
        }
        break;
      }
      case "field": {
        const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
        if (row.op === "set" || row.op === "not-set") {
          fields.push({ name: row.name, op: row.op, values: [] });
        } else if (clean.length > 0) {
          const first = clean[0];
          fields.push({ name: row.name, op: row.op, values: row.op === "is" && first !== undefined ? [first] : clean });
        }
        break;
      }
      case "projectField": {
        const clean = row.values.map((v) => v.trim()).filter((v) => v !== "");
        if (row.op === "set" || row.op === "not-set") {
          projectFields.push({ projectNumber: row.projectNumber, field: row.field, op: row.op, values: [] });
        } else if (clean.length > 0) {
          const first = clean[0];
          projectFields.push({
            projectNumber: row.projectNumber,
            field: row.field,
            op: row.op,
            values: row.op === "is" && first !== undefined ? [first] : clean,
          });
        }
        break;
      }
      case "author": {
        addUnique(authorLogins, row.values);
        break;
      }
      case "authors": {
        authors = row.value;
        break;
      }
      default:
        return row satisfies never;
    }
  }

  return {
    labels,
    excludeLabels,
    status,
    assignees,
    ...(types.length > 0 ? { types } : {}),
    ...(excludeTypes.length > 0 ? { excludeTypes } : {}),
    ...(milestones !== undefined ? { milestones } : {}),
    ...(priorities.length > 0 ? { priorities } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(projectFields.length > 0 ? { projectFields } : {}),
    ...(authorLogins.length > 0 ? { authorLogins } : {}),
    ...(authors !== undefined ? { authors } : {}),
  };
};

/** Counts how many condition rows are active on a `TicketConditions` (including `authors` if set). */
export const countActiveConditions = (conditions: TicketConditions | null | undefined): number => rowsOfConditions(conditions).length;

/** Builds the grouped `+ Condition` field picker filtered strictly by declared capabilities. */
export const availableFieldGroups = (capabilities: ConditionCapabilities, catalog: ConditionCatalog): readonly FieldPickerGroup[] => {
  const ticketItems: FieldPickerChoice[] = [];
  if (capabilities.labels) ticketItems.push({ key: "labels", label: t("boards.conditions.field.labels"), kind: "labels" });
  if (capabilities.types) ticketItems.push({ key: "types", label: t("boards.conditions.field.types"), kind: "types" });
  if (capabilities.priority) ticketItems.push({ key: "priority", label: t("boards.conditions.field.priority"), kind: "priority" });
  if (capabilities.status) ticketItems.push({ key: "status", label: t("boards.conditions.field.status"), kind: "status" });
  if (capabilities.milestone) ticketItems.push({ key: "milestone", label: t("boards.conditions.field.milestone"), kind: "milestone" });
  if (capabilities.assignee) ticketItems.push({ key: "assignee", label: t("boards.conditions.field.assignee"), kind: "assignee" });
  if (capabilities.authorLogins) ticketItems.push({ key: "author", label: t("boards.conditions.field.author"), kind: "author" });
  if (capabilities.authorsRow) ticketItems.push({ key: "authors", label: t("boards.conditions.field.authors"), kind: "authors" });

  const groups: FieldPickerGroup[] = [];
  if (ticketItems.length > 0) {
    groups.push({ id: "ticket", label: t("boards.conditions.groupTicket"), items: ticketItems });
  }
  if (capabilities.fields && catalog.fields.length > 0) {
    groups.push({
      id: "fields",
      label: t("boards.conditions.groupFields", { repo: catalog.repoName ?? "repo" }),
      items: catalog.fields.map((field) => ({
        key: `field:${field.name}`,
        label: field.name,
        meta: fieldKindLabel(field.type),
        kind: "field" as const,
        name: field.name,
      })),
    });
  }
  if (capabilities.projectFields) {
    for (const project of catalog.projects) {
      if (project.fields.length === 0) continue;
      groups.push({
        id: `project-${String(project.number)}`,
        label: t("boards.conditions.groupProject", { title: project.title, number: project.number }),
        items: project.fields.map((field) => ({
          key: `project:${String(project.number)}:${field.name}`,
          label: field.name,
          meta: fieldKindLabel(field.dataType),
          kind: "projectField" as const,
          projectNumber: project.number,
          field: field.name,
        })),
      });
    }
  }
  return groups;
};

const choiceIcon = (kind: FieldPickerChoice["kind"]) => {
  const cls = "size-[14px] shrink-0 stroke-[1.75] text-muted";
  switch (kind) {
    case "labels":
      return <TagIcon aria-hidden className={cls} />;
    case "types":
      return <ShapesIcon aria-hidden className={cls} />;
    case "priority":
      return <FlagIcon aria-hidden className={cls} />;
    case "status":
      return <CircleDotIcon aria-hidden className={cls} />;
    case "milestone":
      return <MilestoneIcon aria-hidden className={cls} />;
    case "assignee":
      return <UsersIcon aria-hidden className={cls} />;
    case "author":
    case "authors":
      return <GlobeIcon aria-hidden className={cls} />;
    case "field":
      return <ListIcon aria-hidden className={cls} />;
    case "projectField":
      return <SquareKanbanIcon aria-hidden className={cls} />;
    default:
      return kind satisfies never;
  }
};

const emptyRowForChoice = (choice: FieldPickerChoice, seq: number): ConditionRow => {
  const id = `row-${String(seq)}`;
  switch (choice.kind) {
    case "labels":
      return { id, kind: "labels", op: "all", values: [] };
    case "types":
      return { id, kind: "types", op: "any", values: [] };
    case "priority":
      return { id, kind: "priority", values: [] };
    case "status":
      return { id, kind: "status", values: [] };
    case "milestone":
      return { id, kind: "milestone", op: "any", values: [] };
    case "assignee":
      return { id, kind: "assignee", values: [] };
    case "author":
      return { id, kind: "author", values: [] };
    case "authors":
      return { id, kind: "authors", value: "with-access" };
    case "field":
      return { id, kind: "field", name: choice.name, op: "is", values: [] };
    case "projectField":
      return { id, kind: "projectField", projectNumber: choice.projectNumber, field: choice.field, op: "is", values: [] };
    default:
      return choice satisfies never;
  }
};

const opLabel = (op: string): string => {
  const map: Readonly<Record<string, MessageKey>> = {
    any: "boards.conditions.op.any",
    all: "boards.conditions.op.all",
    none: "boards.conditions.op.none",
    is: "boards.conditions.op.is",
    "any-of": "boards.conditions.op.anyOf",
    set: "boards.conditions.op.set",
    "not-set": "boards.conditions.op.notSet",
    are: "boards.conditions.op.are",
  };
  const key = map[op];
  return key === undefined ? op : t(key);
};

const fieldOps = ["is", "any-of", "set", "not-set"] as const satisfies readonly FieldConditionOp[];

const rowFieldTitle = (row: ConditionRow, catalog: ConditionCatalog): { readonly label: string; readonly sub?: string } => {
  switch (row.kind) {
    case "labels":
      return { label: t("boards.conditions.field.labels") };
    case "types":
      return { label: t("boards.conditions.field.types") };
    case "priority":
      return { label: t("boards.conditions.field.priority") };
    case "status":
      return { label: t("boards.conditions.field.status") };
    case "milestone":
      return { label: t("boards.conditions.field.milestone") };
    case "assignee":
      return { label: t("boards.conditions.field.assignee") };
    case "author":
      return { label: t("boards.conditions.field.author") };
    case "authors":
      return { label: t("boards.conditions.field.authors") };
    case "field":
      return { label: row.name, sub: t("boards.conditions.field.issueField") };
    case "projectField": {
      const project = catalog.projects.find((p) => p.number === row.projectNumber);
      return { label: row.field, sub: project?.title ?? `#${String(row.projectNumber)}` };
    }
    default:
      return row satisfies never;
  }
};

/** Small chip inside a condition row's value well, with optional colour dot and remove button. */
const ValueChip = ({
  label,
  dotColor,
  canEdit,
  onRemove,
}: {
  readonly label: string;
  readonly dotColor?: string;
  readonly canEdit: boolean;
  readonly onRemove: () => void;
}) => (
  <span className="inline-flex h-[24px] max-w-full items-center gap-1.5 rounded-sm border border-line-2 bg-bg px-2 text-ui text-text">
    {dotColor === undefined ? null : <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: dotColor }} />}
    <span className="truncate">{label}</span>
    {canEdit ? (
      <button
        type="button"
        aria-label={t("boards.conditions.removeValue", { value: label })}
        onClick={onRemove}
        className="ml-0.5 grid size-4 shrink-0 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text"
      >
        <XIcon aria-hidden className="size-3 stroke-[1.75]" />
      </button>
    ) : null}
  </span>
);

/** Value input well: chips + inline typing / suggestions popover. */
const StringValuesWell = ({
  values,
  suggestions,
  placeholder,
  dotFor,
  single = false,
  canEdit,
  onChange,
}: {
  readonly values: readonly string[];
  readonly suggestions: readonly string[];
  readonly placeholder: string;
  readonly dotFor?: (value: string) => string;
  readonly single?: boolean;
  readonly canEdit: boolean;
  readonly onChange: (next: readonly string[]) => void;
}) => {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const add = (raw: string) => {
    const clean = raw.trim();
    if (clean === "") return;
    if (single) {
      onChange([clean]);
    } else if (!values.some((v) => v.toLowerCase() === clean.toLowerCase())) {
      onChange([...values, clean]);
    }
    setDraft("");
  };
  const filtered = suggestions.filter(
    (item) => !values.some((v) => v.toLowerCase() === item.toLowerCase()) && item.toLowerCase().includes(draft.trim().toLowerCase()),
  );
  return (
    <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-2 py-1 max-sm:min-h-[40px]">
      {values.map((value) => (
        <ValueChip
          key={value}
          label={value}
          {...(dotFor === undefined ? {} : { dotColor: dotFor(value) })}
          canEdit={canEdit}
          onRemove={() => { onChange(values.filter((v) => v !== value)); }}
        />
      ))}
      {canEdit ? (
        <Popover open={open && filtered.length > 0} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <input
              type="text"
              value={draft}
              placeholder={placeholder}
              aria-label={placeholder}
              onFocus={() => { setOpen(true); }}
              onChange={(event) => {
                setDraft(event.target.value);
                setOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === ",") {
                  event.preventDefault();
                  add(draft);
                } else if (event.key === "Backspace" && draft === "" && values.length > 0) {
                  onChange(values.slice(0, -1));
                }
              }}
              onBlur={() => {
                if (draft.trim() !== "") add(draft);
              }}
              className="min-w-[84px] flex-1 bg-transparent text-ui text-text outline-none placeholder:text-faint"
            />
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-56 w-[220px] overflow-y-auto p-1" onOpenAutoFocus={(event) => { event.preventDefault(); }}>
            {filtered.map((item) => (
              <button
                key={item}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  add(item);
                  if (single) setOpen(false);
                }}
                className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
              >
                {dotFor === undefined ? null : <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: dotFor(item) }} />}
                <span className="truncate">{item}</span>
              </button>
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
};

/** One condition row (`field · operator · values · ×`), responsive 2-row card on phone. */
const ConditionRowItem = ({
  row,
  catalog,
  canEdit,
  onChange,
  onRemove,
}: {
  readonly row: ConditionRow;
  readonly catalog: ConditionCatalog;
  readonly canEdit: boolean;
  readonly onChange: (next: ConditionRow) => void;
  readonly onRemove: () => void;
}) => {
  const title = rowFieldTitle(row, catalog);
  const removeBtn = canEdit ? (
    <button
      type="button"
      aria-label={t("boards.conditions.remove")}
      onClick={onRemove}
      className="grid size-[34px] shrink-0 place-items-center rounded-md text-faint hover:bg-sel hover:text-text max-sm:size-[40px]"
    >
      <XIcon aria-hidden className="size-4 stroke-[1.75]" />
    </button>
  ) : (
    <span className="size-[34px] shrink-0" />
  );

  const operatorControl = () => {
    switch (row.kind) {
      case "labels":
        return (
          <Select
            value={row.op}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value === "all" || value === "any" || value === "none") onChange({ ...row, op: value });
            }}
          >
            <SelectTrigger aria-label={t("boards.conditions.opAria")} className="h-[34px] w-full max-sm:h-[40px]">
              <SelectValue>{opLabel(row.op)}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="all">{opLabel("all")}</SelectItem>
              <SelectItem value="any">{opLabel("any")}</SelectItem>
              <SelectItem value="none">{opLabel("none")}</SelectItem>
            </SelectContent>
          </Select>
        );
      case "types":
        return (
          <Select
            value={row.op}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value === "any" || value === "none") onChange({ ...row, op: value });
            }}
          >
            <SelectTrigger aria-label={t("boards.conditions.opAria")} className="h-[34px] w-full max-sm:h-[40px]">
              <SelectValue>{opLabel(row.op)}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="any">{opLabel("any")}</SelectItem>
              <SelectItem value="none">{opLabel("none")}</SelectItem>
            </SelectContent>
          </Select>
        );
      case "milestone":
        return (
          <Select
            value={row.op}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value === "any" || value === "none") {
                onChange({ ...row, op: value, values: value === "none" ? [] : row.values });
              }
            }}
          >
            <SelectTrigger aria-label={t("boards.conditions.opAria")} className="h-[34px] w-full max-sm:h-[40px]">
              <SelectValue>{opLabel(row.op)}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="any">{opLabel("any")}</SelectItem>
              <SelectItem value="none">{opLabel("none")}</SelectItem>
            </SelectContent>
          </Select>
        );
      case "field":
      case "projectField":
        return (
          <Select
            value={row.op}
            disabled={!canEdit}
            onValueChange={(value) => {
              const found = fieldOps.find((op) => op === value);
              if (found !== undefined) {
                const nextValues = found === "set" || found === "not-set" ? [] : found === "is" ? row.values.slice(0, 1) : row.values;
                onChange({ ...row, op: found, values: nextValues });
              }
            }}
          >
            <SelectTrigger aria-label={t("boards.conditions.opAria")} className="h-[34px] w-full max-sm:h-[40px]">
              <SelectValue>{opLabel(row.op)}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {fieldOps.map((op) => (
                <SelectItem key={op} value={op}>{opLabel(op)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      case "authors":
        return (
          <div className="flex h-[34px] items-center rounded-md border border-control-line bg-surface px-2.5 text-ui text-muted max-sm:h-[40px]">
            {opLabel("are")}
          </div>
        );
      case "priority":
      case "status":
      case "assignee":
      case "author":
        return (
          <div className="flex h-[34px] items-center rounded-md border border-control-line bg-surface px-2.5 text-ui text-muted max-sm:h-[40px]">
            {opLabel("any")}
          </div>
        );
      default:
        return row satisfies never;
    }
  };

  const valuesControl = () => {
    switch (row.kind) {
      case "labels":
        return (
          <StringValuesWell
            values={row.values}
            suggestions={catalog.labels}
            placeholder={t("boards.conditions.placeholder.label")}
            dotFor={optionDotColor}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      case "types":
        return (
          <StringValuesWell
            values={row.values}
            suggestions={catalog.types.map((item) => item.name)}
            placeholder={t("boards.conditions.placeholder.type")}
            dotFor={typeDotColor}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      case "priority": {
        const choices: readonly PriorityConditionValue[] = [1, 2, 3, 4, "none"];
        const toggle = (value: PriorityConditionValue) => {
          const next = row.values.includes(value) ? row.values.filter((v) => v !== value) : [...row.values, value];
          onChange({ ...row, values: next });
        };
        return (
          <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-2 py-1 max-sm:min-h-[40px]">
            {row.values.map((value) => (
              <ValueChip key={String(value)} label={priorityWord(value)} canEdit={canEdit} onRemove={() => { toggle(value); }} />
            ))}
            {canEdit ? (
              <Popover>
                <PopoverTrigger className="px-1 text-ui text-faint hover:text-text">{t("boards.conditions.placeholder.priority")}</PopoverTrigger>
                <PopoverContent align="start" className="w-[180px] p-1">
                  {choices.map((value) => (
                    <button
                      key={String(value)}
                      type="button"
                      onClick={() => { toggle(value); }}
                      className="flex h-8 w-full items-center justify-between rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      <span>{priorityWord(value)}</span>
                      {row.values.includes(value) ? <CheckIcon aria-hidden className="size-3.5 text-teal" /> : null}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
        );
      }
      case "status": {
        const labelOf = (id: string) => catalog.statuses.find((s) => s.id === id)?.name ?? id.replace(/^category:/, "");
        const toggle = (id: string) => {
          const next = row.values.includes(id) ? row.values.filter((v) => v !== id) : [...row.values, id];
          onChange({ ...row, values: next });
        };
        return (
          <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-2 py-1 max-sm:min-h-[40px]">
            {row.values.map((id) => (
              <ValueChip key={id} label={labelOf(id)} canEdit={canEdit} onRemove={() => { toggle(id); }} />
            ))}
            {canEdit ? (
              <Popover>
                <PopoverTrigger className="px-1 text-ui text-faint hover:text-text">{t("boards.conditions.placeholder.status")}</PopoverTrigger>
                <PopoverContent align="start" className="max-h-56 w-[220px] overflow-y-auto p-1">
                  {catalog.statuses.map((status) => (
                    <button
                      key={status.id}
                      type="button"
                      onClick={() => { toggle(status.id); }}
                      className="flex h-8 w-full items-center justify-between rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      <span className="truncate">{status.name}</span>
                      {row.values.includes(status.id) ? <CheckIcon aria-hidden className="size-3.5 text-teal" /> : null}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
        );
      }
      case "milestone":
        return row.op === "none" ? (
          <div className="flex min-h-[34px] items-center rounded-md border border-control-line bg-surface px-2.5 text-ui text-muted max-sm:min-h-[40px]">
            {t("boards.conditions.noMilestone")}
          </div>
        ) : (
          <StringValuesWell
            values={row.values}
            suggestions={catalog.milestones}
            placeholder={t("boards.conditions.placeholder.milestone")}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      case "assignee": {
        const displayOf = (item: AssigneeCondition): string => {
          switch (item.kind) {
            case "unassigned":
              return t("boards.conditions.nobody");
            case "app":
              return t("boards.conditions.ostraApp");
            case "user":
              return catalog.assignees.find((a) => a.id === item.userId || a.name.toLowerCase() === item.userId.toLowerCase())?.name ?? item.userId;
            default:
              return item satisfies never;
          }
        };
        const keyOf = (item: AssigneeCondition): string => (item.kind === "user" ? `user:${item.userId}` : item.kind);
        const toggle = (item: AssigneeCondition) => {
          const k = keyOf(item);
          const exists = row.values.some((v) => keyOf(v) === k);
          onChange({ ...row, values: exists ? row.values.filter((v) => keyOf(v) !== k) : [...row.values, item] });
        };
        return (
          <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-2 py-1 max-sm:min-h-[40px]">
            {row.values.map((item) => (
              <ValueChip key={keyOf(item)} label={displayOf(item)} canEdit={canEdit} onRemove={() => { toggle(item); }} />
            ))}
            {canEdit ? (
              <Popover>
                <PopoverTrigger className="px-1 text-ui text-faint hover:text-text">{t("boards.conditions.placeholder.assignee")}</PopoverTrigger>
                <PopoverContent align="start" className="max-h-56 w-[220px] overflow-y-auto p-1">
                  <button
                    type="button"
                    onClick={() => { toggle({ kind: "unassigned" }); }}
                    className="flex h-8 w-full items-center justify-between rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                  >
                    <span>{t("boards.conditions.nobody")}</span>
                    {row.values.some((v) => v.kind === "unassigned") ? <CheckIcon aria-hidden className="size-3.5 text-teal" /> : null}
                  </button>
                  {catalog.assignees.map((person) => (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => { toggle({ kind: "user", userId: person.id }); }}
                      className="flex h-8 w-full items-center justify-between rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      <span className="truncate">{person.name}</span>
                      {row.values.some((v) => v.kind === "user" && v.userId === person.id) ? <CheckIcon aria-hidden className="size-3.5 text-teal" /> : null}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
        );
      }
      case "author":
        return (
          <StringValuesWell
            values={row.values}
            suggestions={catalog.assignees.map((a) => a.name)}
            placeholder={t("boards.conditions.placeholder.author")}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      case "authors":
        return (
          <Select
            value={row.value}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value === "with-access" || value === "anyone") onChange({ ...row, value });
            }}
          >
            <SelectTrigger aria-label={t("boards.conditions.field.authors")} className="h-[34px] w-full max-sm:h-[40px]">
              <SelectValue>
                {row.value === "with-access" ? t("boards.conditions.authorsWithAccess") : t("boards.conditions.authorsAnyone")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="with-access">{t("boards.conditions.authorsWithAccess")}</SelectItem>
              <SelectItem value="anyone">{t("boards.conditions.authorsAnyone")}</SelectItem>
            </SelectContent>
          </Select>
        );
      case "field": {
        if (row.op === "set" || row.op === "not-set") {
          return <div className="flex min-h-[34px] items-center rounded-md border border-line bg-bg px-2.5 text-ui text-faint max-sm:min-h-[40px]">–</div>;
        }
        const def = catalog.fields.find((f) => f.name.toLowerCase() === row.name.toLowerCase());
        return (
          <StringValuesWell
            values={row.values}
            suggestions={def?.options ?? []}
            placeholder={t("boards.conditions.placeholder.value")}
            dotFor={optionDotColor}
            single={row.op === "is"}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      }
      case "projectField": {
        if (row.op === "set" || row.op === "not-set") {
          return <div className="flex min-h-[34px] items-center rounded-md border border-line bg-bg px-2.5 text-ui text-faint max-sm:min-h-[40px]">–</div>;
        }
        const project = catalog.projects.find((p) => p.number === row.projectNumber);
        const pf = project?.fields.find((f) => f.name.toLowerCase() === row.field.toLowerCase());
        return (
          <StringValuesWell
            values={row.values}
            suggestions={pf?.options.map((o) => o.name) ?? []}
            placeholder={t("boards.conditions.placeholder.value")}
            dotFor={optionDotColor}
            single={row.op === "is"}
            canEdit={canEdit}
            onChange={(values) => { onChange({ ...row, values }); }}
          />
        );
      }
      default:
        return row satisfies never;
    }
  };

  return (
    <div
      data-testid={`condition-row-${row.kind}`}
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 max-sm:rounded-lg max-sm:border max-sm:border-line max-sm:p-2.5 sm:grid-cols-[152px_104px_minmax(0,1fr)_34px]"
    >
      <div
        aria-label={t("boards.conditions.fieldAria")}
        className="flex h-[34px] min-w-0 items-center gap-1.5 rounded-md border border-control-line bg-surface px-2.5 text-ui text-text max-sm:h-[40px]"
      >
        <span className="truncate font-medium">{title.label}</span>
        {title.sub === undefined ? null : <span className="truncate text-xs text-faint">{title.sub}</span>}
      </div>
      <div>{operatorControl()}</div>
      <div className="col-span-3 sm:col-span-1 sm:order-none">{valuesControl()}</div>
      <div className="col-start-3 row-start-1 sm:col-start-4">{removeBtn}</div>
    </div>
  );
};

export type TicketConditionsEditorProps = {
  readonly rows: readonly ConditionRow[];
  readonly capabilities: ConditionCapabilities;
  readonly catalog: ConditionCatalog;
  readonly canEdit: boolean;
  readonly onChange: (rows: readonly ConditionRow[]) => void;
  /** Optional footer text on the right side of the `+ Condition` row (e.g. match count or capability parity note). */
  readonly footerNote?: string;
  /** Optional empty state text when there are no condition rows. */
  readonly emptyNote?: string;
  readonly testId?: string;
};

/**
 * Shared condition-row list and grouped `+ Condition` picker for GitHub board filters (F-161)
 * and automation intake rules (F-011/F-159/F-160/F-165).
 */
export const TicketConditionsEditor = ({
  rows,
  capabilities,
  catalog,
  canEdit,
  onChange,
  footerNote,
  emptyNote,
  testId = "ticket-conditions-editor",
}: TicketConditionsEditorProps) => {
  const [seq, setSeq] = useState(100);
  const [pickerOpen, setPickerOpen] = useState(false);
  const groups = availableFieldGroups(capabilities, catalog);

  const addChoice = (choice: FieldPickerChoice) => {
    const nextSeq = seq + 1;
    setSeq(nextSeq);
    onChange([...rows, emptyRowForChoice(choice, nextSeq)]);
    setPickerOpen(false);
  };

  return (
    <div data-testid={testId} className="space-y-2">
      {rows.length === 0 && emptyNote !== undefined ? <p className="text-ui text-muted">{emptyNote}</p> : null}
      {rows.map((row) => (
        <ConditionRowItem
          key={row.id}
          row={row}
          catalog={catalog}
          canEdit={canEdit}
          onChange={(next) => { onChange(rows.map((item) => (item.id === row.id ? next : item))); }}
          onRemove={() => { onChange(rows.filter((item) => item.id !== row.id)); }}
        />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {canEdit && groups.length > 0 ? (
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger
              data-testid="add-condition"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-ui text-muted hover:bg-sel hover:text-text max-sm:h-10"
            >
              <PlusIcon aria-hidden className="size-3.5 stroke-[1.75]" />
              {t("boards.conditions.add")}
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-80 w-[260px] overflow-y-auto p-1.5" data-testid="condition-field-picker">
              {groups.map((group, index) => (
                <div key={group.id} role="group" aria-label={group.label} className={cn(index > 0 && "mt-1.5 border-t border-line pt-1.5")}>
                  <div className="px-2 py-1 text-xs font-medium text-faint">{group.label}</div>
                  {group.items.map((choice) => (
                    <button
                      key={choice.key}
                      type="button"
                      onClick={() => { addChoice(choice); }}
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                    >
                      {choiceIcon(choice.kind)}
                      <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                      {choice.meta === undefined ? null : <span className="shrink-0 text-xs text-faint">{choice.meta}</span>}
                    </button>
                  ))}
                </div>
              ))}
            </PopoverContent>
          </Popover>
        ) : (
          <span />
        )}
        {footerNote === undefined ? null : (
          <span className="text-ui text-muted" data-testid="conditions-footer-note">
            {footerNote}
          </span>
        )}
      </div>
    </div>
  );
};
