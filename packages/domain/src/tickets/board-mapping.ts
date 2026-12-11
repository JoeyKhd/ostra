import { reachability } from "@ostra/adapter-sdk";
import type {
  CodeHostIntegration,
  PriorityField,
  StatusMapping,
  StatusProbe,
  TicketField,
  TicketPriority,
  TicketType,
  TrackerFieldDefinition,
  TrackerStatus,
  TrackerStatusSource,
  TrackerWorkflow,
  TransitionTaken,
} from "@ostra/adapter-sdk";
import { z } from "zod";

import { ticketConditionsSchema, ticketPrioritySchema } from "./ticket-conditions.ts";
import type { TicketConditions } from "./ticket-conditions.ts";

// A board's status mapping (F-007, F-031, spec section 3, step 2; grown in milestone 13 F-154 and
// milestone 14 F-158 to F-165): which tracker statuses count as open for the Inbox, which status
// each step of ticket sync moves a ticket to, who moves it to done, the word a PR body links the
// ticket with, and on a GitHub repo board its status source, filter, priority field, child type,
// Projects to read and driver assignment. ostra owns this format: strict. It's kept in
// `Board.statusMap`, and the tracker adapter's `moveTicket` takes it as a `StatusMapping`.

const statusIdSchema = z.string().min(1).max(256);
const fieldNameSchema = z.string().trim().min(1).max(200);

/** Who moves a ticket to done when its PR merges (spec section 11, item 4). */
export const doneBySchema = z.enum([
  /** The tracker's own GitHub integration, which links PRs and moves statuses. */
  "integration",
  /** ostra, through the tracker adapter. */
  "ostra",
]);
export type DoneBy = z.infer<typeof doneBySchema>;

/** The word before the ticket's key in a PR's body (spec section 11, item 5). */
export const magicWordSchema = z.enum(["Closes", "Refs"]);
export type MagicWord = z.infer<typeof magicWordSchema>;

/** Milestone 14 (F-158, ADR 0077 section 1): where a GitHub board's statuses come from. */
export const statusSourceSchema = z.enum(["statuses", "labels"]) satisfies z.ZodType<TrackerStatusSource>;
export type StatusSource = z.infer<typeof statusSourceSchema>;

/** The longest label filter a board takes: a label's name, as GitHub limits it. */
export const LABEL_FILTER_MAX = 50;

/**
 * Milestone 13 (F-154, ADR 0076 section 3, ticket 11): the GitHub Project a repo board also moves:
 * the project's number and node ID, its single-select Status field, and the option each step sets.
 * IDs only.
 */
export const boardProjectSchema = z.strictObject({
  projectNumber: z.number().int().positive(),
  projectNodeId: z.string().min(1).max(256),
  statusFieldId: z.string().min(1).max(256),
  options: z.strictObject({ started: z.string().min(1).max(256), inReview: z.string().min(1).max(256), done: z.string().min(1).max(256) }),
});
export type BoardProject = z.infer<typeof boardProjectSchema>;

/** Milestone 14 (F-159, ADR 0077 section 2): the single-select field that holds a ticket's priority. */
export const priorityFieldSchema = z.strictObject({
  name: fieldNameSchema,
  options: z.record(fieldNameSchema, ticketPrioritySchema),
}) satisfies z.ZodType<PriorityField>;
export type BoardPriorityField = z.infer<typeof priorityFieldSchema>;

/**
 * Milestone 14 (F-165, ADR 0077 section 8): an organization GitHub Project a repo board reads, and
 * the IDs of the fields it reads from each item.
 */
export const boardProjectReadSchema = z.strictObject({
  projectNumber: z.number().int().positive(),
  projectNodeId: z.string().min(1).max(256),
  fieldIds: z.array(z.string().min(1).max(256)).min(1).max(50),
});
export type BoardProjectRead = z.infer<typeof boardProjectReadSchema>;

export const boardMappingSchema = z.strictObject({
  /** The statuses the Inbox lists by default (spec section 11, item 10). */
  open: z.array(statusIdSchema).max(100),
  started: statusIdSchema,
  inReview: statusIdSchema,
  done: statusIdSchema,
  /** Milestone 6 (F-099): where "Mark ready" moves a refined ticket; absent until a project admin picks it. */
  ready: statusIdSchema.optional(),
  doneBy: doneBySchema,
  magicWord: magicWordSchema.default("Closes"),
  /**
   * Milestone 13 (F-154): on a GitHub repo board, the label an issue must carry to be the board's,
   * so two projects can work one repo by label. Absent: every issue of the repo. Replaced by
   * `filter` in milestone 14; a stored `labelFilter` still reads as `labels: { mode: "all", names: [labelFilter] }`
   * through `boardFilterOf` with no DB migration.
   */
  labelFilter: z.string().trim().min(1).max(LABEL_FILTER_MAX).optional(),
  /**
   * Milestone 13 (F-154, ADR 0076 section 5): on a public repo, whether comments by outside authors
   * reach the agent's context. Absent or off: they're left out, and counted.
   */
  commentsFromAnyone: z.boolean().optional(),
  /** Milestone 13 (ticket 11): the GitHub Project a repo board also moves; absent: none. */
  project: boardProjectSchema.optional(),
  // ---- milestone 14 (ADR 0077, spec section 5.5) ----
  /** F-158: where a GitHub board's statuses come from: `statuses` (GitHub's own) or `labels` (step labels). Absent: `labels`. */
  statusSource: statusSourceSchema.optional(),
  /** F-161: the board's filter, evaluated by ostra over fetched/polled issues. */
  filter: ticketConditionsSchema.optional(),
  /** F-159: the issue field mapped onto ostra's 1..4 priority scale. */
  priorityField: priorityFieldSchema.optional(),
  /** F-159: which issue fields the board shows in the Inbox, by field name. */
  inboxFields: z.array(fieldNameSchema).max(25).optional(),
  /** F-160: the ticket type name given to a refine draft's sub-issues (e.g. `"Task"`). */
  childType: fieldNameSchema.optional(),
  /** F-165: the organization GitHub Projects and their fields the board reads on each poll. */
  projectsRead: z.array(boardProjectReadSchema).max(20).optional(),
  /** F-164 (Q390): assign the ticket to whoever drives its task on start and takeover. `true` on newly drafted boards; absent reads as `false`. */
  assignDriver: z.boolean().optional(),
});
export type BoardMapping = z.infer<typeof boardMappingSchema>;

/** The three moves of a mapping, as the tracker adapter takes them. */
export const statusMappingOf = (mapping: BoardMapping): StatusMapping => ({
  started: mapping.started,
  inReview: mapping.inReview,
  done: mapping.done,
});

/** Reads `Board.statusMap` (storage). A milestone 1 row's `{}` is `null`: the board needs a mapping. */
export const parseBoardMapping = (value: unknown): BoardMapping | null => {
  const parsed = boardMappingSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

// ---------- priority field & child type defaults (F-159, F-160, ADR 0077 sections 2 and 3) ----------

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

/**
 * Default priority field for a board (F-159/c2, ADR 0077 section 2): the first `single_select`
 * field named `"Priority"` (case-insensitive) that has at least one option, with its options
 * mapped in order; `null` when none exists.
 */
export const defaultPriorityField = (
  fields: readonly Pick<TrackerFieldDefinition, "name" | "type" | "options">[],
): PriorityField | null => {
  const field = fields.find((candidate) => candidate.type === "single_select" && candidate.name.trim().toLowerCase() === "priority");
  if (field === undefined) {
    return null;
  }
  const options = defaultPriorityOptions(field.options);
  return Object.keys(options).length === 0 ? null : { name: field.name.trim(), options };
};

/**
 * Resolves a ticket's priority from its fields and the board's `priorityField` (F-159/c2). A
 * hidden field (`visible: false`) or an unmapped option answers `null`.
 */
export const resolvePriority = (fields: readonly TicketField[], priorityField: PriorityField | null | undefined): TicketPriority | null => {
  if (priorityField === null || priorityField === undefined) {
    return null;
  }
  const wantedName = priorityField.name.trim().toLowerCase();
  const found = fields.find((field) => field.name.trim().toLowerCase() === wantedName);
  if (found === undefined || found.visible === false || found.type !== "single_select" || found.value === null) {
    return null;
  }
  const exact = priorityField.options[found.value];
  if (exact !== undefined) {
    return exact;
  }
  const folded = found.value.trim().toLowerCase();
  for (const [option, level] of Object.entries(priorityField.options)) {
    if (option.trim().toLowerCase() === folded) {
      return level;
    }
  }
  return null;
};

/**
 * Default child type for a refine draft's sub-issues on GitHub (F-160/c3, ADR 0077 section 3):
 * `"Task"` (case-insensitive) when the repo has it, else `null`.
 */
export const defaultChildType = (types: readonly Pick<TicketType, "name">[]): string | null =>
  types.find((type) => type.name.trim().toLowerCase() === "task")?.name ?? null;

// ---------- drafting a board's mapping ----------

/** The statuses a draft is made from: `listStatuses`'s answer. */
export type MappableStatus = Pick<TrackerStatus, "id" | "name" | "category" | "vendorType" | "position">;

export type MappingDraft =
  | { readonly ok: true; readonly mapping: BoardMapping }
  | { readonly ok: false; readonly reason: "no-started-status" | "no-done-status" };

const REVIEW_NAME = /review/i;

/** What a draft reads besides the statuses: the integration check, and whether the tracker moves by transitions. */
export type MappingDraftContext = Pick<CodeHostIntegration, "installed"> & {
  /** The adapter declares `transitions` (Jira): Done is moved by ostra by default (milestone 11, choice 8). */
  readonly transitions?: boolean;
  /**
   * Milestone 13 (GitHub Issues, ADR 0076 section 3): the board's started statuses are labels, any
   * of the repo's. Only a label named like a step is drafted ("in progress", "review"); without one,
   * the step is the open status. Done is ostra's.
   */
  readonly labelSteps?: boolean;
  /**
   * Milestone 14 (F-158, ADR 0077 section 1): the result of `probeStatuses` on a GitHub repo.
   * Available: drafts `statusSource: "statuses"` by category (never by name). Not available:
   * drafts `statusSource: "labels"` with milestone 13's step labels.
   */
  readonly statusProbe?: StatusProbe;
};

const IN_PROGRESS_NAME = /\b(in[\s_-]*progress|doing|wip)\b/i;

/**
 * The draft of a GitHub repo board using GitHub's issue statuses (F-158/c1, c2; ADR 0077 section 1):
 * mapped strictly by category, never by name ("name can change"): `open` is every open status
 * (`backlog`, `planned`, unknown categories like `Draft`), `started` is the 1st `started` status,
 * `inReview` is the 2nd `started` status (or the 1st when there is only one), and `done` is the
 * 1st `done` status (`completed`).
 */
const draftGitHubStatusesMapping = (ordered: readonly MappableStatus[]): MappingDraft => {
  const startedStatuses = ordered.filter((status) => status.category === "started");
  const firstStarted = startedStatuses[0];
  if (firstStarted === undefined) {
    return { ok: false, reason: "no-started-status" };
  }
  const secondStarted = startedStatuses[1] ?? firstStarted;
  const done = ordered.find((status) => status.category === "done");
  if (done === undefined) {
    return { ok: false, reason: "no-done-status" };
  }
  return {
    ok: true,
    mapping: {
      open: ordered.filter((status) => status.category === "open").map((status) => status.id),
      started: firstStarted.id,
      inReview: secondStarted.id,
      done: done.id,
      doneBy: "ostra",
      magicWord: "Closes",
      statusSource: "statuses",
      assignDriver: true,
    },
  };
};

/** The draft of a board whose steps are labels (GitHub Issues): step labels only when the repo has some named like steps. */
const draftLabelMapping = (ordered: readonly MappableStatus[]): MappingDraft => {
  const open = ordered.filter((status) => status.category === "open");
  const labels = ordered.filter((status) => status.category === "started");
  const done = ordered.find((status) => status.category === "done");
  const fallback = open[0];
  if (fallback === undefined) {
    return { ok: false, reason: "no-started-status" };
  }
  if (done === undefined) {
    return { ok: false, reason: "no-done-status" };
  }
  const started = labels.find((status) => IN_PROGRESS_NAME.test(status.name)) ?? fallback;
  const review = labels.find((status) => REVIEW_NAME.test(status.name)) ?? started;
  return {
    ok: true,
    mapping: {
      open: open.map((status) => status.id),
      started: started.id,
      inReview: review.id,
      done: done.id,
      doneBy: "ostra",
      magicWord: "Closes",
      statusSource: "labels",
      assignDriver: true,
    },
  };
};

/**
 * Drafts a board's mapping from its statuses and the integration check (spec section 3, step 2):
 * open is every open status (Linear's triage, backlog and unstarted); started is the first started
 * status not named like review; in review is the started status named like "review", or the
 * started status; done is the first done status. On a GitHub repo with probed statuses (F-158),
 * drafts `statusSource: "statuses"` strictly by category (first two started statuses, then done).
 * Newly drafted boards default `assignDriver: true` (Q390). Pure: a project admin edits the draft
 * before it's saved.
 */
export const draftBoardMapping = (statuses: readonly MappableStatus[], integration: MappingDraftContext): MappingDraft => {
  if (integration.statusProbe !== undefined) {
    if (integration.statusProbe.available) {
      const probed = [...integration.statusProbe.statuses].sort((a, b) => a.position - b.position);
      return draftGitHubStatusesMapping(probed);
    }
    const ordered = [...statuses].sort((a, b) => a.position - b.position);
    return draftLabelMapping(ordered);
  }
  const ordered = [...statuses].sort((a, b) => a.position - b.position);
  if (integration.labelSteps === true) {
    return draftLabelMapping(ordered);
  }
  const started = ordered.filter((status) => status.category === "started");
  const plainStarted = started.find((status) => !REVIEW_NAME.test(status.name)) ?? started[0];
  if (plainStarted === undefined) {
    return { ok: false, reason: "no-started-status" };
  }
  const review = started.find((status) => REVIEW_NAME.test(status.name)) ?? plainStarted;
  const done = ordered.find((status) => status.category === "done");
  if (done === undefined) {
    return { ok: false, reason: "no-done-status" };
  }
  return {
    ok: true,
    mapping: {
      open: ordered.filter((status) => status.category === "open").map((status) => status.id),
      started: plainStarted.id,
      inReview: review.id,
      done: done.id,
      doneBy: integration.transitions !== true && integration.installed ? "integration" : "ostra",
      magicWord: "Closes",
      assignDriver: true,
    },
  };
};

/**
 * Fallback mapping when GitHub's issue statuses stop answering on a `statuses` board (F-158/c5,
 * ADR 0077 section 1): switches `statusSource` to `"labels"`, drafts step labels if the repo has
 * them (or Open and Closed otherwise), drops any stale `ready` status ID, and preserves every
 * other board setting (`filter`, `priorityField`, `childType`, `projectsRead`, `assignDriver`, ...).
 */
export const fallbackStatusMapping = (
  current: BoardMapping,
  labelStatuses: readonly MappableStatus[],
): { readonly mapping: BoardMapping; readonly kind: "labels" | "open-closed" } => {
  const ordered = [...labelStatuses].sort((a, b) => a.position - b.position);
  const drafted = draftLabelMapping(ordered);
  const nextSteps = drafted.ok
    ? { open: drafted.mapping.open, started: drafted.mapping.started, inReview: drafted.mapping.inReview, done: drafted.mapping.done }
    : { open: ["open"], started: "open", inReview: "open", done: "closed:completed" };
  const hasStepLabels = nextSteps.started.startsWith("label:") || nextSteps.inReview.startsWith("label:");
  const next: BoardMapping = {
    open: nextSteps.open,
    started: nextSteps.started,
    inReview: nextSteps.inReview,
    done: nextSteps.done,
    doneBy: current.doneBy,
    magicWord: current.magicWord,
    statusSource: "labels",
    ...(current.labelFilter === undefined ? {} : { labelFilter: current.labelFilter }),
    ...(current.commentsFromAnyone === undefined ? {} : { commentsFromAnyone: current.commentsFromAnyone }),
    ...(current.project === undefined ? {} : { project: current.project }),
    ...(current.filter === undefined ? {} : { filter: current.filter }),
    ...(current.priorityField === undefined ? {} : { priorityField: current.priorityField }),
    ...(current.inboxFields === undefined ? {} : { inboxFields: current.inboxFields }),
    ...(current.childType === undefined ? {} : { childType: current.childType }),
    ...(current.projectsRead === undefined ? {} : { projectsRead: current.projectsRead }),
    ...(current.assignDriver === undefined ? {} : { assignDriver: current.assignDriver }),
  };
  return {
    mapping: next,
    kind: hasStepLabels ? "labels" : "open-closed",
  };
};

/** Every status a mapping names must be one of the board's: the check before a mapping is saved. */
export const unknownMappedStatuses = (mapping: BoardMapping, statuses: readonly Pick<TrackerStatus, "id">[]): readonly string[] => {
  const known = new Set(statuses.map((status) => status.id));
  return [...mapping.open, mapping.started, mapping.inReview, mapping.done].filter((id) => !known.has(id));
};

// ---------- a workflow's reach (milestone 11, F-008/c5, F-008/c7) ----------

/** The steps of a mapping that move a ticket to a target status. */
export const mappingSteps = ["started", "inReview", "done", "ready"] as const;
export type MappingStep = (typeof mappingSteps)[number];

/** One `by …` line of a step: the first transition of the routes it starts, and the statuses it serves. */
export type StepRoute = {
  readonly transition: TransitionTaken;
  /** The statuses a ticket takes this transition from (their IDs, in the workflow's order), or `any` for a global one. */
  readonly from: readonly string[] | "any";
};

/** How a step's target status is reached from each status of the workflow. */
export type StepReach = {
  readonly step: MappingStep;
  /** The target status's ID. */
  readonly target: string;
  /** `by Ready for review, from In Progress`: one line per first transition, in the workflow's order. */
  readonly by: readonly StepRoute[];
  /** The statuses no route of at most three transitions leaves toward the target: a ticket there stays put. */
  readonly unreachable: readonly string[];
};

export type MappingReachability =
  /** The credential can't read the graph (Jira without `read:workflow:jira`): no lines, no warnings. */
  | { readonly readable: false }
  | { readonly readable: true; readonly steps: readonly StepReach[] };

/**
 * The Boards page's lines for a mapping on a transitions tracker (boards-mixed.md): for each step,
 * the transitions that start the routes to its target status and the statuses each serves, and
 * the statuses none leaves toward it. Read from the adapter's workflow with the SDK's
 * `reachability` (the rule Jira's `moveTicket` walks). Pure.
 */
export const mappingReachability = (workflow: TrackerWorkflow, mapping: BoardMapping): MappingReachability => {
  if (!workflow.readable) {
    return { readable: false };
  }
  const steps = mappingSteps.flatMap((step): readonly StepReach[] => {
    const target = mapping[step];
    if (target === undefined) {
      return [];
    }
    const lines: { readonly transition: TransitionTaken; readonly global: boolean; readonly from: string[] }[] = [];
    const unreachable: string[] = [];
    for (const { status, reach } of reachability(workflow, target)) {
      switch (reach.kind) {
        case "here":
          break;
        case "route": {
          const line = lines.find((candidate) => candidate.transition.id === reach.first.id);
          if (line === undefined) {
            lines.push({ transition: { id: reach.first.id, name: reach.first.name }, global: reach.first.from === "any", from: [status.id] });
          } else {
            line.from.push(status.id);
          }
          break;
        }
        case "unreachable":
          unreachable.push(status.id);
          break;
        default:
          return reach satisfies never;
      }
    }
    return [{ step, target, by: lines.map((line) => ({ transition: line.transition, from: line.global ? "any" : line.from })), unreachable }];
  });
  return { readable: true, steps };
};

/**
 * The progress comment's line when a move found no route (Q352): the ticket stays where it is,
 * and the comment says so. Status names and the key only.
 */
export const movedNot = (input: { readonly key: string; readonly from: string; readonly to: string }): string =>
  `${input.key} stays in ${input.from}: no transition in its workflow reaches ${input.to}.`;
