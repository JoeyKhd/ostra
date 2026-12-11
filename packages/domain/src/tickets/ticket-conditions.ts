import type { ProjectFieldValue, TicketField, TicketPerson, TicketPriority, TicketStatusCategory } from "@ostra/adapter-sdk";
import { z } from "zod";

import type { BoardMapping } from "./board-mapping.ts";

// Shared ticket conditions (milestone 14, F-159, F-160, F-161, F-164, F-165; ADR 0077 section 4;
// ADR 0056): one strict schema for a GitHub board's filter and an automation intake rule's filter.
// ostra owns this format, so unknown fields are refused. `matchesConditions` is pure over a cached
// ticket: never calls a tracker, never logs untrusted ticket text.

const nameSchema = z.string().trim().min(1).max(200);
const idSchema = z.string().trim().min(1).max(200);
const LIST_MAX = 50;

export const ticketStatusCategorySchema = z.enum(["open", "started", "done", "cancelled"]) satisfies z.ZodType<TicketStatusCategory>;

/** Linear's priority scale (1 urgent to 4 low), which Jira and GitHub priority fields map onto. */
export const ticketPrioritySchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) satisfies z.ZodType<TicketPriority>;

/** A priority filter value: 1..4, or `"none"` for tickets without a priority. */
export const priorityConditionValueSchema = z.union([ticketPrioritySchema, z.literal("none")]);
export type PriorityConditionValue = z.infer<typeof priorityConditionValueSchema>;

export const assigneeConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), userId: idSchema }),
  z.strictObject({ kind: z.literal("unassigned") }),
  /** ostra's own app user in the tracker (a ticket delegated to ostra). */
  z.strictObject({ kind: z.literal("app") }),
]);
export type AssigneeCondition = z.infer<typeof assigneeConditionSchema>;

/** Milestone condition (F-161): any of these milestone names/IDs, or tickets with no milestone. */
export const milestoneConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("any"), names: z.array(nameSchema).min(1).max(LIST_MAX) }),
  z.strictObject({ kind: z.literal("none") }),
]);
export type MilestoneCondition = z.infer<typeof milestoneConditionSchema>;

/** Comparison operator for an issue field or GitHub Project field condition (F-159, F-161, F-165). */
export const fieldConditionOpSchema = z.enum(["is", "any-of", "set", "not-set"]);
export type FieldConditionOp = z.infer<typeof fieldConditionOpSchema>;

const fieldValuesMatchOp = (condition: { readonly op: FieldConditionOp; readonly values: readonly string[] }): boolean => {
  switch (condition.op) {
    case "is":
      return condition.values.length === 1;
    case "any-of":
      return condition.values.length >= 1;
    case "set":
    case "not-set":
      return condition.values.length === 0;
    default:
      return condition.op satisfies never;
  }
};

/** One condition on a ticket's issue field (`Ticket.fields`, F-159, F-161). */
export const fieldConditionSchema = z
  .strictObject({
    name: nameSchema,
    op: fieldConditionOpSchema,
    values: z.array(nameSchema).max(LIST_MAX).default([]),
  })
  .refine(fieldValuesMatchOp, { error: "a field condition's values must match its operator" });
export type FieldCondition = z.infer<typeof fieldConditionSchema>;

/** One condition on a GitHub Project field (`Ticket.projectFields`, F-165, F-161). */
export const projectFieldConditionSchema = z
  .strictObject({
    projectNumber: z.number().int().positive(),
    field: nameSchema,
    op: fieldConditionOpSchema,
    values: z.array(nameSchema).max(LIST_MAX).default([]),
  })
  .refine(fieldValuesMatchOp, { error: "a project field condition's values must match its operator" });
export type ProjectFieldCondition = z.infer<typeof projectFieldConditionSchema>;

/**
 * The shared condition fields, spread into both `ticketConditionsSchema` (a board's filter) and
 * `intakeFilterSchema` (an automation's filter, which adds `boardIds` and `trackerProjectIds`).
 * Every milestone 14 addition is optional so stored milestone 6 and 13 filters parse unchanged.
 */
export const ticketConditionsShape = {
  /** Labels a ticket carries: `any` of them or `all` of them. Compared case-folded. */
  labels: z.strictObject({ mode: z.enum(["any", "all"]), names: z.array(nameSchema).min(1).max(LIST_MAX) }).nullable().default(null),
  /** Labels that keep a ticket out, whatever else matches. */
  excludeLabels: z.array(nameSchema).max(LIST_MAX).default([]),
  /** The ticket's status, by the tracker's status IDs or by category. */
  status: z
    .discriminatedUnion("by", [
      z.strictObject({ by: z.literal("id"), ids: z.array(idSchema).min(1).max(LIST_MAX) }),
      z.strictObject({ by: z.literal("category"), categories: z.array(ticketStatusCategorySchema).min(1).max(4) }),
    ])
    .nullable()
    .default(null),
  /** Any of these assignees, matched against any of the ticket's assignees. Empty: any assignee. */
  assignees: z.array(assigneeConditionSchema).max(LIST_MAX).default([]),
  /** Ticket types to include (any of, case-folded name or ID; F-160). A ticket with no type never matches. */
  types: z.array(nameSchema).max(LIST_MAX).optional(),
  /** Ticket types that keep a ticket out, whatever else matches (F-160). */
  excludeTypes: z.array(nameSchema).max(LIST_MAX).optional(),
  /** Milestone condition: any of the named milestones, or `none` (F-161). */
  milestones: milestoneConditionSchema.nullable().optional(),
  /** Priorities to include: any of 1 (urgent) to 4 (low), or `"none"` (F-159, F-161). */
  priorities: z.array(priorityConditionValueSchema).max(5).optional(),
  /** Issue field conditions, all of which must hold (F-159, F-161). */
  fields: z.array(fieldConditionSchema).max(LIST_MAX).optional(),
  /** GitHub Project field conditions, all of which must hold (F-165, F-161). */
  projectFields: z.array(projectFieldConditionSchema).max(LIST_MAX).optional(),
  /** Specific authors by login or tracker user ID (any of, case-folded; from `author:` in GitHub search, F-161). */
  authorLogins: z.array(nameSchema).max(LIST_MAX).optional(),
  /**
   * Milestone 13 (F-154, ADR 0076 section 5): whose tickets match. `with-access` skips outside
   * authors; `anyone` takes theirs too. On an intake rule, absent reads as `with-access`; on a
   * board filter, absent takes every issue of the repo.
   */
  authors: z.enum(["with-access", "anyone"]).optional(),
} as const;

/** A board's filter (F-161): strict, may be empty (an empty filter takes every issue of the repo). */
export const ticketConditionsSchema = z.strictObject(ticketConditionsShape);
export type TicketConditions = z.infer<typeof ticketConditionsSchema>;

/** A stored set of ticket conditions, parsed (external data: storage). */
export const parseTicketConditions = (value: unknown): { readonly ok: true; readonly conditions: TicketConditions } | { readonly ok: false } => {
  const parsed = ticketConditionsSchema.safeParse(value);
  return parsed.success ? { ok: true, conditions: parsed.data } : { ok: false };
};

/** Whether the conditions narrow tickets by at least one criterion (besides `authors` alone). */
export const hasAnyTicketCondition = (conditions: TicketConditions): boolean =>
  conditions.labels !== null ||
  conditions.excludeLabels.length > 0 ||
  conditions.status !== null ||
  conditions.assignees.length > 0 ||
  (conditions.types?.length ?? 0) > 0 ||
  (conditions.excludeTypes?.length ?? 0) > 0 ||
  (conditions.milestones !== undefined && conditions.milestones !== null) ||
  (conditions.priorities?.length ?? 0) > 0 ||
  (conditions.fields?.length ?? 0) > 0 ||
  (conditions.projectFields?.length ?? 0) > 0 ||
  (conditions.authorLogins?.length ?? 0) > 0;

/** Whether a filter takes an outside author's ticket (on an intake rule, only `authors: "anyone"` does). */
export const takesOutsideAuthors = (filter: Pick<TicketConditions, "authors">): boolean => filter.authors === "anyone";

// ---------- cache JSON parsers (external data: storage) ----------

const cachedAssigneesSchema = z.array(z.object({ id: z.string(), name: z.string() })).catch([]);

const cachedTicketFieldSchema = z.discriminatedUnion("type", [
  z.object({ name: z.string(), type: z.literal("text"), value: z.string().nullable(), visible: z.boolean().optional() }),
  z.object({ name: z.string(), type: z.literal("date"), value: z.string().nullable(), visible: z.boolean().optional() }),
  z.object({ name: z.string(), type: z.literal("number"), value: z.number().nullable(), visible: z.boolean().optional() }),
  z.object({ name: z.string(), type: z.literal("single_select"), value: z.string().nullable(), visible: z.boolean().optional() }),
  z.object({ name: z.string(), type: z.literal("multi_select"), value: z.array(z.string()).nullable(), visible: z.boolean().optional() }),
]);

const cachedProjectFieldSchema = z.object({
  projectNumber: z.number().int().positive(),
  field: z.string(),
  value: z.union([z.string(), z.number()]).nullable(),
});

/** Reads `Ticket.assignees` JSON from the cache safely. */
export const parseCachedAssignees = (value: unknown): readonly TicketPerson[] =>
  value === null || value === undefined ? [] : cachedAssigneesSchema.parse(value);

/** Reads `Ticket.fields` JSON from the cache safely, keeping only well-formed entries. */
export const parseCachedFields = (value: unknown): readonly TicketField[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const fields: TicketField[] = [];
  for (const item of value) {
    const parsed = cachedTicketFieldSchema.safeParse(item);
    if (!parsed.success) {
      continue;
    }
    const { visible, ...rest } = parsed.data;
    fields.push(visible === undefined ? rest : { ...rest, visible });
  }
  return fields;
};

/** Reads `Ticket.projectFields` JSON from the cache safely, keeping only well-formed entries. */
export const parseCachedProjectFields = (value: unknown): readonly ProjectFieldValue[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const fields: ProjectFieldValue[] = [];
  for (const item of value) {
    const parsed = cachedProjectFieldSchema.safeParse(item);
    if (parsed.success) {
      fields.push(parsed.data);
    }
  }
  return fields;
};

// ---------- pure evaluation over a cached ticket ----------

/** What ticket conditions read of a cached ticket. */
export type ConditionTicket = {
  readonly labels: readonly string[];
  readonly statusId: string | null;
  readonly statusCategory: TicketStatusCategory | null;
  /** First assignee's ID (legacy / single-assignee trackers). Used when `assignees` is absent. */
  readonly assigneeId: string | null;
  /** Every assignee on the ticket (F-164). Matched by `id` or case-folded `name` (GitHub login). */
  readonly assignees?: readonly TicketPerson[];
  /** The ticket's type (F-160). Absent or `null` on a tracker without types (Linear). */
  readonly typeId?: string | null;
  readonly typeName?: string | null;
  /** Linear's 1..4 priority scale (0 or `null`: none; F-159). */
  readonly priority?: number | null;
  /** The tracker's project or GitHub milestone, by ID and by name. */
  readonly trackerProjectId: string | null;
  readonly trackerProjectName: string | null;
  /** Explicit milestone name override when distinct from `trackerProjectName`. */
  readonly milestone?: string | null;
  /** The ticket's issue fields (F-159). */
  readonly fields?: readonly TicketField[];
  /** The ticket's picked GitHub Project field values (F-165). */
  readonly projectFields?: readonly ProjectFieldValue[];
  /** Who wrote the ticket (GitHub user ID and login), for `author:` conditions. */
  readonly authorExternalId?: string | null;
  readonly authorName?: string | null;
  /** Milestone 13: its author is outside the repo (`isOutsideAuthor`, with the organization's links). */
  readonly outsideAuthor: boolean;
};

/** What `matchesConditions` needs besides the ticket. */
export type ConditionsContext = {
  /** ostra's app user in the tracker, when it has one. */
  readonly appUserId: string | null;
  /**
   * What an absent `conditions.authors` means: `"anyone"` for a board filter (default, so a board
   * shows every matching issue as milestone 13 did), `"with-access"` for an intake rule.
   */
  readonly defaultAuthors?: "with-access" | "anyone";
};

const fold = (value: string): string => value.trim().toLowerCase();

const typeMatches = (wanted: string, ticket: ConditionTicket): boolean =>
  (ticket.typeId !== undefined && ticket.typeId !== null && wanted.trim() === ticket.typeId) ||
  (ticket.typeName !== undefined && ticket.typeName !== null && fold(wanted) === fold(ticket.typeName));

const milestoneMatches = (condition: MilestoneCondition, ticket: ConditionTicket): boolean => {
  const name = ticket.milestone !== undefined ? ticket.milestone : ticket.trackerProjectName;
  const id = ticket.trackerProjectId;
  const hasMilestone = (name !== null && name.trim() !== "") || (id !== null && id.trim() !== "");
  switch (condition.kind) {
    case "none":
      return !hasMilestone;
    case "any":
      if (!hasMilestone) {
        return false;
      }
      return condition.names.some(
        (wanted) => (id !== null && wanted.trim() === id) || (name !== null && fold(wanted) === fold(name)),
      );
    default:
      return condition satisfies never;
  }
};

const priorityMatches = (wanted: readonly PriorityConditionValue[], priority: number | null | undefined): boolean => {
  const effective = priority === undefined || priority === null || priority === 0 ? "none" : priority;
  return wanted.some((target) => target === effective);
};

const assigneesOf = (ticket: ConditionTicket): readonly TicketPerson[] => {
  if (ticket.assignees !== undefined) {
    return ticket.assignees;
  }
  return ticket.assigneeId === null ? [] : [{ id: ticket.assigneeId, name: "" }];
};

const assigneeMatches = (condition: AssigneeCondition, assignees: readonly TicketPerson[], context: ConditionsContext): boolean => {
  switch (condition.kind) {
    case "user": {
      const target = condition.userId.trim();
      const targetFolded = target.toLowerCase();
      return assignees.some(
        (person) => person.id === target || (person.name !== "" && fold(person.name) === targetFolded),
      );
    }
    case "unassigned":
      return assignees.length === 0;
    case "app":
      return context.appUserId !== null && assignees.some((person) => person.id === context.appUserId);
    default:
      return condition satisfies never;
  }
};

const fieldValuesOf = (field: TicketField): readonly string[] => {
  if (field.value === null) {
    return [];
  }
  switch (field.type) {
    case "text":
    case "date":
    case "single_select":
      return field.value.trim() === "" ? [] : [field.value];
    case "number":
      return [String(field.value)];
    case "multi_select":
      return field.value.filter((entry) => entry.trim() !== "");
    default:
      return field satisfies never;
  }
};

const evaluateFieldOp = (op: FieldConditionOp, wanted: readonly string[], actual: readonly string[]): boolean => {
  switch (op) {
    case "set":
      return actual.length > 0;
    case "not-set":
      return actual.length === 0;
    case "is": {
      const target = wanted[0];
      return target !== undefined && actual.some((value) => fold(value) === fold(target));
    }
    case "any-of":
      return wanted.some((target) => actual.some((value) => fold(value) === fold(target)));
    default:
      return op satisfies never;
  }
};

const fieldMatches = (condition: FieldCondition, fields: readonly TicketField[]): boolean => {
  const found = fields.find((field) => fold(field.name) === fold(condition.name));
  // ADR 0077 section 2 (F-159/c5): a Restricted field hidden from the App on a public repo is
  // unknown, never empty — it matches neither `set`, `not-set`, `is` nor `any-of`.
  if (found?.visible === false) {
    return false;
  }
  const actual = found === undefined ? [] : fieldValuesOf(found);
  return evaluateFieldOp(condition.op, condition.values, actual);
};

const projectFieldMatches = (condition: ProjectFieldCondition, projectFields: readonly ProjectFieldValue[]): boolean => {
  const found = projectFields.find(
    (entry) => entry.projectNumber === condition.projectNumber && fold(entry.field) === fold(condition.field),
  );
  const actual =
    found === undefined || found.value === null
      ? []
      : typeof found.value === "number"
        ? [String(found.value)]
        : found.value.trim() === ""
          ? []
          : [found.value];
  return evaluateFieldOp(condition.op, condition.values, actual);
};

const authorLoginMatches = (wanted: readonly string[], ticket: ConditionTicket): boolean =>
  wanted.some(
    (target) =>
      (ticket.authorExternalId !== undefined && ticket.authorExternalId !== null && target.trim() === ticket.authorExternalId) ||
      (ticket.authorName !== undefined && ticket.authorName !== null && fold(target) === fold(ticket.authorName)),
  );

/**
 * Whether `ticket` matches every condition in `conditions`. Pure over the cached ticket; does not
 * check `ticket.open` (closing an issue on a board is a move, not leaving the board; intake rules
 * check `open` in `matchesFilter`).
 */
export const matchesConditions = (
  conditions: TicketConditions,
  ticket: ConditionTicket,
  context: ConditionsContext = { appUserId: null },
): boolean => {
  const effectiveAuthors = conditions.authors ?? context.defaultAuthors ?? "anyone";
  if (ticket.outsideAuthor && effectiveAuthors !== "anyone") {
    return false;
  }
  const labels = new Set(ticket.labels.map(fold));
  if (conditions.excludeLabels.some((label) => labels.has(fold(label)))) {
    return false;
  }
  if (conditions.labels !== null) {
    const wanted = conditions.labels.names.map(fold);
    const ok = conditions.labels.mode === "all" ? wanted.every((label) => labels.has(label)) : wanted.some((label) => labels.has(label));
    if (!ok) {
      return false;
    }
  }
  if (conditions.status !== null) {
    switch (conditions.status.by) {
      case "id":
        if (ticket.statusId === null || !conditions.status.ids.includes(ticket.statusId)) {
          return false;
        }
        break;
      case "category":
        if (ticket.statusCategory === null || !conditions.status.categories.includes(ticket.statusCategory)) {
          return false;
        }
        break;
      default:
        return conditions.status satisfies never;
    }
  }
  if (conditions.assignees.length > 0) {
    const assignees = assigneesOf(ticket);
    if (!conditions.assignees.some((condition) => assigneeMatches(condition, assignees, context))) {
      return false;
    }
  }
  if (conditions.excludeTypes !== undefined && conditions.excludeTypes.length > 0) {
    if (conditions.excludeTypes.some((excluded) => typeMatches(excluded, ticket))) {
      return false;
    }
  }
  if (conditions.types !== undefined && conditions.types.length > 0) {
    if (!conditions.types.some((wanted) => typeMatches(wanted, ticket))) {
      return false;
    }
  }
  if (conditions.milestones !== undefined && conditions.milestones !== null) {
    if (!milestoneMatches(conditions.milestones, ticket)) {
      return false;
    }
  }
  if (conditions.priorities !== undefined && conditions.priorities.length > 0) {
    if (!priorityMatches(conditions.priorities, ticket.priority)) {
      return false;
    }
  }
  if (conditions.fields !== undefined && conditions.fields.length > 0) {
    const ticketFields = ticket.fields ?? [];
    if (!conditions.fields.every((condition) => fieldMatches(condition, ticketFields))) {
      return false;
    }
  }
  if (conditions.projectFields !== undefined && conditions.projectFields.length > 0) {
    const ticketProjectFields = ticket.projectFields ?? [];
    if (!conditions.projectFields.every((condition) => projectFieldMatches(condition, ticketProjectFields))) {
      return false;
    }
  }
  if (conditions.authorLogins !== undefined && conditions.authorLogins.length > 0) {
    if (!authorLoginMatches(conditions.authorLogins, ticket)) {
      return false;
    }
  }
  return true;
};

/**
 * The effective filter of a board's mapping (F-161/c2, ADR 0077 section 4): its `filter` when set,
 * else a milestone 13 stored `labelFilter` read as `"labels: all of [labelFilter]"` with no DB
 * migration, else `null` (every issue of the repo).
 */
export const boardFilterOf = (mapping: Pick<BoardMapping, "filter" | "labelFilter"> | null): TicketConditions | null => {
  if (mapping === null) {
    return null;
  }
  if (mapping.filter !== undefined) {
    return mapping.filter;
  }
  if (mapping.labelFilter !== undefined) {
    return ticketConditionsSchema.parse({ labels: { mode: "all", names: [mapping.labelFilter] } });
  }
  return null;
};

const PRIORITY_SCALE: readonly TicketPriority[] = [1, 2, 3, 4];

/**
 * Default option-to-priority map in the options' order (F-159/c2, ADR 0077 section 2): the 1st
 * option maps to 1 (urgent), 2nd to 2 (high), 3rd to 3 (medium), 4th and beyond to 4 (low).
 */
export const defaultPriorityOptions = (options: readonly string[]): Readonly<Record<string, TicketPriority>> => {
  const mapped: Record<string, TicketPriority> = {};
  let index = 0;
  for (const option of options) {
    const trimmed = option.trim();
    if (trimmed === "" || Object.hasOwn(mapped, trimmed)) {
      continue;
    }
    const level = PRIORITY_SCALE[Math.min(index, PRIORITY_SCALE.length - 1)] ?? 4;
    mapped[trimmed] = level;
    index += 1;
  }
  return mapped;
};
