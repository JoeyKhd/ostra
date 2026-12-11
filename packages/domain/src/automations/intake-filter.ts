import { boardIdSchema } from "@ostra/protocol";
import type { BoardId } from "@ostra/protocol";
import { z } from "zod";

import {
  assigneeConditionSchema,
  hasAnyTicketCondition,
  matchesConditions,
  takesOutsideAuthors,
  ticketConditionsShape,
  ticketStatusCategorySchema,
} from "../tickets/ticket-conditions.ts";
import type { AssigneeCondition, ConditionTicket } from "../tickets/ticket-conditions.ts";

// An intake rule's filter (F-011, ADR 0056, Q210; grown in milestone 14, F-161, ADR 0077 section 4):
// spreads the shared `ticketConditionsShape` (labels, types, milestones, priorities, fields,
// Project fields, status, assignees, authors) and adds `boardIds` and `trackerProjectIds`. Stored
// on `Automation.filter` and parsed here: a format ostra owns, so an unknown field is refused.
// Every stored milestone 6 and milestone 13 filter parses unchanged. `matchesFilter` is pure, over
// the cached ticket.

export { assigneeConditionSchema, takesOutsideAuthors, ticketStatusCategorySchema };
export type { AssigneeCondition };

const idSchema = z.string().trim().min(1).max(200);
const LIST_MAX = 50;

export const intakeFilterSchema = z
  .strictObject({
    ...ticketConditionsShape,
    /** Any of the project's boards. Empty: every board of the project. */
    boardIds: z.array(boardIdSchema).max(LIST_MAX).default([]),
    /**
     * Any of the tracker's own projects (Linear's projects), each by its ID or its name (the editor
     * offers the names, compared case-folded). Empty: any.
     */
    trackerProjectIds: z.array(idSchema).max(LIST_MAX).default([]),
  })
  .refine(
    (filter) => hasAnyTicketCondition(filter) || filter.boardIds.length > 0 || filter.trackerProjectIds.length > 0,
    { error: "a filter names at least one condition: a rule never matches every ticket" },
  );
export type IntakeFilter = z.infer<typeof intakeFilterSchema>;

/** A stored filter, parsed (external data: storage). */
export const parseIntakeFilter = (value: unknown): { readonly ok: true; readonly filter: IntakeFilter } | { readonly ok: false } => {
  const parsed = intakeFilterSchema.safeParse(value);
  return parsed.success ? { ok: true, filter: parsed.data } : { ok: false };
};

/** What a filter reads of a cached ticket. */
export type FilterTicket = ConditionTicket & {
  readonly boardId: BoardId;
  /** Neither done nor cancelled, and still on its board. */
  readonly open: boolean;
};

/** What the filter needs besides the ticket: ostra's app user in the tracker, when it has one. */
export type FilterContext = { readonly appUserId: string | null };

const fold = (value: string): string => value.trim().toLowerCase();

/**
 * Whether the ticket matches every condition the filter names. A closed or removed ticket never
 * matches: a rule starts work, and a closed ticket has none left.
 */
export const matchesFilter = (ticket: FilterTicket, filter: IntakeFilter, context: FilterContext = { appUserId: null }): boolean => {
  if (!ticket.open) {
    return false;
  }
  if (!matchesConditions(filter, ticket, { appUserId: context.appUserId, defaultAuthors: "with-access" })) {
    return false;
  }
  if (filter.boardIds.length > 0 && !filter.boardIds.includes(ticket.boardId)) {
    return false;
  }
  if (filter.trackerProjectIds.length > 0 && !filter.trackerProjectIds.some((wanted) => projectMatches(wanted, ticket))) {
    return false;
  }
  return true;
};

/** A filter's project names the ticket's tracker project: by its ID, or by its name case-folded. */
const projectMatches = (wanted: string, ticket: FilterTicket): boolean =>
  (ticket.trackerProjectId !== null && wanted.trim() === ticket.trackerProjectId) ||
  (ticket.trackerProjectName !== null && fold(wanted) === fold(ticket.trackerProjectName));
