import type { FieldCondition, FieldConditionOp, IntakeFilter, PriorityConditionValue, ProjectFieldCondition } from "@ostra/domain";
import { isPayloadPath, WEBHOOK_CONDITION_VALUE_MAX } from "@ostra/domain/webhook-template";
import type { PayloadConditionOp, WebhookAuth } from "@ostra/domain/webhook-template";
import { boardIdSchema, runnerLabelSchema } from "@ostra/protocol";
import type { AgentProfileId } from "@ostra/protocol";

import type { RouterInputs } from "@/lib/trpc";

import type { Automation } from "./automation-words";

// The rule, schedule and webhook editor's draft (automation-edit.md; F-139 for a webhook; grown in
// milestone 14 for types, priority, issue fields and GitHub Project fields: F-159, F-160, F-165).
// Pure, so the round trip is tested. A webhook's paths are checked with the domain's own code.

export type ConditionField = "labels" | "types" | "priority" | "status" | "assignee" | "board" | "project" | "field" | "projectField";
export type LabelOp = "any" | "all" | "none";
export type TypeOp = "any" | "none";
export type StatusOp = "is" | "category";

export type Condition =
  | { readonly key: string; readonly field: "labels"; readonly op: LabelOp; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "types"; readonly op: TypeOp; readonly values: readonly string[] }
  /** Values: `"1"` (urgent) through `"4"` (low), or `"none"`. */
  | { readonly key: string; readonly field: "priority"; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "status"; readonly op: StatusOp; readonly values: readonly string[] }
  /** Values: `unassigned`, `app`, or `user:<id>`. */
  | { readonly key: string; readonly field: "assignee"; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "board"; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "project"; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "field"; readonly name: string; readonly op: FieldConditionOp; readonly values: readonly string[] }
  | { readonly key: string; readonly field: "projectField"; readonly projectNumber: number; readonly fieldName: string; readonly op: FieldConditionOp; readonly values: readonly string[] };

/** Which extra condition kinds the project's attached boards support (F-159/c1, F-160/c1, F-165/c1). */
export type AutomationCapabilities = {
  readonly types: boolean;
  readonly priority: boolean;
  readonly fields: boolean;
  readonly projectFields: boolean;
  readonly authors: boolean;
};

/**
 * Capability-driven condition list for the automation editor: never show disabled options for a
 * capability the attached trackers lack (Linear has no ticket types, issue fields or GitHub Project
 * fields; Jira has ticket types; GitHub Issues has types, issue fields, Project fields and authors).
 */
export const automationFieldCapabilities = (
  boards: readonly { readonly connection: { readonly kind: "linear" | "jira" | "github_issues" } }[],
): AutomationCapabilities => ({
  types: boards.some((b) => b.connection.kind === "jira" || b.connection.kind === "github_issues"),
  priority: boards.length > 0,
  fields: boards.some((b) => b.connection.kind === "github_issues"),
  projectFields: boards.some((b) => b.connection.kind === "github_issues"),
  authors: boards.some((b) => b.connection.kind === "github_issues"),
});

/** One condition row of a webhook's filter: a body field, how it's compared, and the value. */
export type PayloadRow = { readonly key: string; readonly path: string; readonly op: PayloadConditionOp; readonly value: string };

export type Starts = "match" | "schedule" | "webhook";

/**
 * Milestone 13 (F-154/c8): whose tickets a GitHub board's filter takes. `with-access`, the default,
 * is what an absent value means; `anyone` takes outsiders' issues too, each as an outside task.
 */
export type Authors = NonNullable<IntakeFilter["authors"]>;

export type Draft = {
  readonly name: string;
  readonly starts: Starts;
  readonly cron: string;
  readonly timeZone: string;
  readonly does: "filter" | "prompt";
  readonly title: string;
  readonly prompt: string;
  readonly skipWhileOpen: boolean;
  readonly conditions: readonly Condition[];
  readonly authors: Authors;
  readonly taskKind: "code" | "refine";
  readonly agentProfileId: AgentProfileId | null;
  readonly poolLabels: readonly string[];
  readonly requireApproval: boolean;
  /** A webhook's: how a request proves it holds the secret, its filter and its idempotency key's field. */
  readonly auth: WebhookAuth;
  readonly payloadRows: readonly PayloadRow[];
  readonly idempotencyField: string;
};

export type Settings = RouterInputs["automations"]["create"]["settings"];
export type FilterInput = Extract<RouterInputs["automations"]["dryRun"], { readonly filter: unknown }>["filter"];

let keyCounter = 0;
export const conditionKey = (): string => {
  keyCounter += 1;
  return `c${String(keyCounter)}`;
};

export const emptyCondition = (
  field: ConditionField,
  extra?: { readonly name?: string; readonly projectNumber?: number; readonly fieldName?: string },
): Condition => {
  const key = conditionKey();
  switch (field) {
    case "labels":
      return { key, field, op: "any", values: [] };
    case "types":
      return { key, field, op: "any", values: [] };
    case "priority":
      return { key, field, values: [] };
    case "status":
      return { key, field, op: "is", values: [] };
    case "assignee":
    case "board":
    case "project":
      return { key, field, values: [] };
    case "field":
      return { key, field, name: extra?.name ?? "", op: "is", values: [] };
    case "projectField":
      return { key, field, projectNumber: extra?.projectNumber ?? 1, fieldName: extra?.fieldName ?? "", op: "is", values: [] };
    default:
      return field satisfies never;
  }
};

export const PRESETS = {
  hourly: "0 * * * *",
  daily: "0 9 * * *",
  weekdays: "0 9 * * 1-5",
  monday: "0 9 * * 1",
} as const;
export type Preset = keyof typeof PRESETS | "custom";

/** The preset a cron is, or `custom`. */
export const presetOf = (cron: string): Preset => {
  const normal = cron.trim().split(/\s+/).join(" ");
  for (const [name, value] of Object.entries(PRESETS)) {
    if (value === normal && (name === "hourly" || name === "daily" || name === "weekdays" || name === "monday")) return name;
  }
  return "custom";
};

/** A preset's cron; a day preset keeps the time already in the field (`0 7 * * 1` → Weekdays → `0 7 * * 1-5`). */
export const applyPreset = (preset: Exclude<Preset, "custom">, current: string): string => {
  const base = PRESETS[preset];
  if (preset === "hourly") return base;
  const [minute, hour] = current.trim().split(/\s+/);
  const plain = (value: string | undefined): value is string => value !== undefined && /^\d{1,2}$/.test(value);
  if (!plain(minute) || !plain(hour)) return base;
  const [, , ...rest] = base.split(" ");
  return [minute, hour, ...rest].join(" ");
};

const parsePriorityValue = (value: string): PriorityConditionValue | null => {
  if (value === "none") return "none";
  if (value === "1") return 1;
  if (value === "2") return 2;
  if (value === "3") return 3;
  if (value === "4") return 4;
  return null;
};

/** The form's conditions as a filter, or `null` while none holds a value (a filter names one at least). */
export const filterOf = (conditions: readonly Condition[], authors: Authors = "with-access"): FilterInput | null => {
  let labels: { mode: "any" | "all"; names: string[] } | null = null;
  const excludeLabels: string[] = [];
  const types: string[] = [];
  const excludeTypes: string[] = [];
  const priorities: PriorityConditionValue[] = [];
  const fields: FieldCondition[] = [];
  const projectFields: ProjectFieldCondition[] = [];
  let status: { by: "id"; ids: string[] } | { by: "category"; categories: ("open" | "started" | "done" | "cancelled")[] } | null = null;
  const assignees: ({ kind: "unassigned" } | { kind: "app" } | { kind: "user"; userId: string })[] = [];
  const boardIds: string[] = [];
  const trackerProjectIds: string[] = [];
  for (const condition of conditions) {
    switch (condition.field) {
      case "labels":
        if (condition.values.length === 0) break;
        if (condition.op === "none") excludeLabels.push(...condition.values);
        else labels = { mode: condition.op, names: [...condition.values] };
        break;
      case "types":
        if (condition.values.length === 0) break;
        if (condition.op === "none") excludeTypes.push(...condition.values);
        else types.push(...condition.values);
        break;
      case "priority":
        for (const value of condition.values) {
          const parsed = parsePriorityValue(value);
          if (parsed !== null && !priorities.includes(parsed)) priorities.push(parsed);
        }
        break;
      case "status":
        if (condition.values.length === 0) break;
        status =
          condition.op === "is"
            ? { by: "id", ids: [...condition.values] }
            : { by: "category", categories: condition.values.filter((value): value is "open" | "started" | "done" | "cancelled" => value === "open" || value === "started" || value === "done" || value === "cancelled") };
        break;
      case "assignee":
        for (const value of condition.values) {
          if (value === "unassigned") assignees.push({ kind: "unassigned" });
          else if (value === "app") assignees.push({ kind: "app" });
          else if (value.startsWith("user:")) assignees.push({ kind: "user", userId: value.slice("user:".length) });
        }
        break;
      case "board":
        if (condition.values.length > 0) boardIds.push(...condition.values);
        break;
      case "project":
        if (condition.values.length > 0) trackerProjectIds.push(...condition.values);
        break;
      case "field": {
        const name = condition.name.trim();
        if (name === "") break;
        if (condition.op === "set" || condition.op === "not-set") {
          fields.push({ name, op: condition.op, values: [] });
        } else if (condition.values.length > 0) {
          const vals = condition.op === "is" ? condition.values.slice(0, 1) : [...condition.values];
          fields.push({ name, op: condition.op, values: vals });
        }
        break;
      }
      case "projectField": {
        const field = condition.fieldName.trim();
        if (condition.projectNumber <= 0 || field === "") break;
        if (condition.op === "set" || condition.op === "not-set") {
          projectFields.push({ projectNumber: condition.projectNumber, field, op: condition.op, values: [] });
        } else if (condition.values.length > 0) {
          const vals = condition.op === "is" ? condition.values.slice(0, 1) : [...condition.values];
          projectFields.push({ projectNumber: condition.projectNumber, field, op: condition.op, values: vals });
        }
        break;
      }
      default:
        condition satisfies never;
    }
  }
  const empty =
    labels === null &&
    excludeLabels.length === 0 &&
    types.length === 0 &&
    excludeTypes.length === 0 &&
    priorities.length === 0 &&
    fields.length === 0 &&
    projectFields.length === 0 &&
    status === null &&
    assignees.length === 0 &&
    boardIds.length === 0 &&
    trackerProjectIds.length === 0;
  if (empty) return null;
  const boards = boardIds.flatMap((id) => {
    const parsed = boardIdSchema.safeParse(id);
    return parsed.success ? [parsed.data] : [];
  });
  const filter: FilterInput = {
    labels,
    excludeLabels,
    status,
    assignees,
    boardIds: boards,
    trackerProjectIds,
    ...(types.length > 0 ? { types } : {}),
    ...(excludeTypes.length > 0 ? { excludeTypes } : {}),
    ...(priorities.length > 0 ? { priorities } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(projectFields.length > 0 ? { projectFields } : {}),
    ...(authors === "anyone" ? { authors } : {}),
  };
  return filter;
};

/** A saved filter as the form's condition rows. */
export const conditionsOf = (filter: IntakeFilter | null): Condition[] => {
  if (filter === null) return [emptyCondition("labels")];
  const rows: Condition[] = [];
  if (filter.labels !== null) rows.push({ key: conditionKey(), field: "labels", op: filter.labels.mode, values: filter.labels.names });
  if (filter.excludeLabels.length > 0) rows.push({ key: conditionKey(), field: "labels", op: "none", values: filter.excludeLabels });
  if ((filter.types?.length ?? 0) > 0 && filter.types !== undefined) rows.push({ key: conditionKey(), field: "types", op: "any", values: filter.types });
  if ((filter.excludeTypes?.length ?? 0) > 0 && filter.excludeTypes !== undefined) rows.push({ key: conditionKey(), field: "types", op: "none", values: filter.excludeTypes });
  if ((filter.priorities?.length ?? 0) > 0 && filter.priorities !== undefined) rows.push({ key: conditionKey(), field: "priority", values: filter.priorities.map(String) });
  if (filter.status !== null) {
    rows.push(filter.status.by === "id" ? { key: conditionKey(), field: "status", op: "is", values: filter.status.ids } : { key: conditionKey(), field: "status", op: "category", values: filter.status.categories });
  }
  if (filter.assignees.length > 0) {
    rows.push({ key: conditionKey(), field: "assignee", values: filter.assignees.map((one) => (one.kind === "user" ? `user:${one.userId}` : one.kind)) });
  }
  if (filter.boardIds.length > 0) rows.push({ key: conditionKey(), field: "board", values: filter.boardIds });
  if (filter.trackerProjectIds.length > 0) rows.push({ key: conditionKey(), field: "project", values: filter.trackerProjectIds });
  for (const field of filter.fields ?? []) {
    rows.push({ key: conditionKey(), field: "field", name: field.name, op: field.op, values: field.values });
  }
  for (const pf of filter.projectFields ?? []) {
    rows.push({ key: conditionKey(), field: "projectField", projectNumber: pf.projectNumber, fieldName: pf.field, op: pf.op, values: pf.values });
  }
  return rows.length === 0 ? [emptyCondition("labels")] : rows;
};

const viewerZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** A new webhook filter row: the field to fill in, compared for equality. */
export const emptyPayloadRow = (): PayloadRow => ({ key: conditionKey(), path: "", op: "equals", value: "" });

/** A new rule (`On a match`, one Labels row), schedule (`Every Monday`, the viewer's zone) or webhook. */
export const newDraft = (starts: Starts, hasBoard: boolean): Draft => ({
  name: "",
  starts,
  cron: PRESETS.monday,
  timeZone: viewerZone(),
  does: starts === "schedule" && !hasBoard ? "prompt" : "filter",
  title: "",
  prompt: "",
  skipWhileOpen: true,
  conditions: [emptyCondition("labels")],
  authors: "with-access",
  taskKind: "code",
  agentProfileId: null,
  poolLabels: [],
  requireApproval: false,
  auth: "signature",
  payloadRows: [],
  idempotencyField: "",
});

const startsOf = (automation: Automation): Starts => {
  switch (automation.kind) {
    case "intake_rule":
      return "match";
    case "schedule":
      return "schedule";
    case "webhook":
      return "webhook";
    default:
      return automation.kind satisfies never;
  }
};

/** A saved automation as the form's draft. */
export const draftOf = (automation: Automation): Draft => ({
  name: automation.name,
  starts: startsOf(automation),
  cron: automation.schedule?.cron ?? PRESETS.monday,
  timeZone: automation.schedule?.timeZone ?? viewerZone(),
  does: automation.schedule?.does ?? "filter",
  title: automation.webhook?.title ?? automation.schedule?.title ?? "",
  prompt: automation.webhook?.prompt ?? automation.schedule?.prompt ?? "",
  skipWhileOpen: automation.webhook?.skipWhileOpen ?? automation.schedule?.skipWhileOpen ?? true,
  conditions: conditionsOf(automation.filter),
  authors: automation.filter?.authors ?? "with-access",
  taskKind: automation.taskKind === "refine" ? "refine" : "code",
  agentProfileId: automation.agentProfile?.id ?? null,
  poolLabels: automation.poolLabels,
  requireApproval: automation.requireApproval,
  auth: automation.webhook?.auth ?? "signature",
  payloadRows: (automation.webhook?.filter ?? []).map((condition) => ({ key: conditionKey(), path: condition.path, op: condition.op, value: condition.op === "exists" ? "" : condition.value })),
  idempotencyField: automation.webhook?.idempotencyField ?? "",
});

type WebhookFilterInput = Extract<Settings, { readonly kind: "webhook" }>["filter"];

/** Why a filter row can't be saved yet, or `null` (an empty row is left out). */
export const payloadRowProblem = (row: PayloadRow): "path" | "value" | null => {
  const path = row.path.trim();
  if (path === "" && row.value.trim() === "") return null;
  if (!isPayloadPath(path)) return "path";
  if (row.value.length > WEBHOOK_CONDITION_VALUE_MAX || (row.op === "contains" && row.value === "")) return "value";
  return null;
};

/** The rows as the webhook's filter, or `null` while one can't be saved. */
export const payloadFilterOf = (rows: readonly PayloadRow[]): WebhookFilterInput | null => {
  const filter: WebhookFilterInput = [];
  for (const row of rows) {
    if (payloadRowProblem(row) !== null) return null;
    const path = row.path.trim();
    if (path === "") continue;
    filter.push(row.op === "exists" ? { path, op: "exists" } : { path, op: row.op, value: row.value });
  }
  return filter;
};

/** What the form saves, or why it can't yet (the server checks it again). */
export const settingsOf = (draft: Draft): { readonly ok: true; readonly settings: Settings } | { readonly ok: false } => {
  const name = draft.name.trim();
  if (name === "" || name.length > 80) return { ok: false };
  const base = { name, taskKind: draft.taskKind, agentProfileId: draft.agentProfileId, poolLabels: [...draft.poolLabels], requireApproval: draft.requireApproval };
  if (draft.starts === "webhook") {
    const title = draft.title.trim();
    const filter = payloadFilterOf(draft.payloadRows);
    const field = draft.idempotencyField.trim();
    if (title === "" || draft.prompt.trim() === "" || filter === null || (field !== "" && !isPayloadPath(field))) return { ok: false };
    return {
      ok: true,
      settings: { kind: "webhook", ...base, auth: draft.auth, skipWhileOpen: draft.skipWhileOpen, filter, idempotencyField: field === "" ? null : field, title, prompt: draft.prompt },
    };
  }
  const filter = filterOf(draft.conditions, draft.authors);
  if (draft.starts === "match") {
    return filter === null ? { ok: false } : { ok: true, settings: { kind: "intake_rule", ...base, filter } };
  }
  if (draft.does === "filter") {
    return filter === null
      ? { ok: false }
      : { ok: true, settings: { kind: "schedule", ...base, schedule: draft.cron.trim(), timeZone: draft.timeZone, skipWhileOpen: draft.skipWhileOpen, does: { kind: "filter", filter } } };
  }
  const title = draft.title.trim();
  if (title === "" || draft.prompt.trim() === "") return { ok: false };
  return { ok: true, settings: { kind: "schedule", ...base, schedule: draft.cron.trim(), timeZone: draft.timeZone, skipWhileOpen: draft.skipWhileOpen, does: { kind: "prompt", title, prompt: draft.prompt } } };
};

/** Two drafts that save the same (condition keys aside). */
export const sameDraft = (a: Draft, b: Draft): boolean => {
  const strip = (draft: Draft) => ({
    ...draft,
    conditions: draft.conditions.map((condition) => ({ ...condition, key: "" })),
    payloadRows: draft.payloadRows.map((row) => ({ ...row, key: "" })),
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
};

/** A pool label as `runnerLabelSchema` takes it, checked before the server checks it again. */
export const poolLabelOk = (label: string): boolean => runnerLabelSchema.safeParse(label).success;
