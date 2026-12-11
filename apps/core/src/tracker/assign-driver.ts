import type { AdapterError, Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { notifyChannels } from "@ostra/db";
import {
  assignDriverMissLine,
  boardRefOf,
  driverIdentity,
  shouldAssignDriver,
} from "@ostra/domain";
import type { AssignDriverEvent, AssignDriverMissReason, AuditLog, ChangeNotices, Clock } from "@ostra/domain";
import type { JobHandler } from "@ostra/jobs";
import {
  connectionIdSchema,
  externalTicketIdSchema,
  organizationIdSchema,
  projectIdSchema,
  sessionIdSchema,
  taskIdSchema,
  taskSeqSchema,
} from "@ostra/protocol";
import type { MemberId, OrganizationId, TaskId } from "@ostra/protocol";

import type { ConnectionTrackers } from "./connections.ts";

// Driver assignment (milestone 14, F-164/c3, c4; ADR 0077 section 5; Q390): assigns the task's
// driver on the ticket on task start and on takeover across GitHub, Linear and Jira when the board
// has `assignDriver` enabled. Best-effort: an unmatched, unlinked or dropped assignee never fails
// the task; instead ostra writes a notice in the task's thread (`assignDriverMissLine`) and audits
// `tracker.assigned` with IDs and outcome only (never emails, logins or names).

export type AssignDriverDeps = {
  readonly db: Db;
  readonly trackers: ConnectionTrackers;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
};

export type AssignDriverOutcome =
  | { readonly outcome: "skipped"; readonly reason: string }
  | { readonly outcome: "added" | "already" | "unlinked" | "no-match" | "dropped" | "kept" };

const retryable = (error: AdapterError): boolean => {
  switch (error.code) {
    case "rate-limited":
    case "unavailable":
    case "invalid-response":
    case "aborted":
    case "unauthorized":
      return true;
    case "forbidden":
    case "not-found":
    case "invalid-input":
    case "conflict":
    case "unsupported":
      return false;
    default:
      return error.code satisfies never;
  }
};

const trackerDisplayName = (kind: "linear" | "jira" | "github_issues"): string => {
  switch (kind) {
    case "github_issues":
      return "GitHub";
    case "linear":
      return "Linear";
    case "jira":
      return "Jira";
    default:
      return kind satisfies never;
  }
};

/**
 * Assigns the task's driver to its ticket through the board's tracker adapter. Exported for tests;
 * `tracker.assign-driver` is its job.
 */
export const assignDriverToTicket = async (
  deps: AssignDriverDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly taskId: TaskId;
    readonly memberId: MemberId;
    readonly event: AssignDriverEvent;
  },
): Promise<AssignDriverOutcome> => {
  const { db } = deps;
  const task = await db.task.findFirst({
    where: { id: input.taskId, organizationId: input.organizationId },
    select: {
      id: true,
      projectId: true,
      kind: true,
      driverMemberId: true,
      ticketId: true,
      boardId: true,
      ticket: { select: { id: true, externalId: true } },
      board: { select: { id: true, externalId: true, statusMap: true, connectionId: true } },
      sessions: { orderBy: { startedAt: "desc" }, take: 1, select: { id: true } },
    },
  });
  if (task?.ticket === null || task?.board === null || task === null) {
    return { outcome: "skipped", reason: "no-ticket" };
  }
  if (task.kind === "refine") {
    return { outcome: "skipped", reason: "refine-task" };
  }
  if (task.driverMemberId !== input.memberId) {
    return { outcome: "skipped", reason: "driver-changed" };
  }
  if (!shouldAssignDriver(task.board, input.event)) {
    return { outcome: "skipped", reason: "assign-driver-off" };
  }
  const member = await db.member.findFirst({
    where: { id: input.memberId, organizationId: input.organizationId },
    select: { id: true, user: { select: { name: true, email: true, githubUserId: true, githubLogin: true } } },
  });
  if (member === null) {
    return { outcome: "skipped", reason: "no-member" };
  }
  const lookup = await deps.trackers.forConnection(input.organizationId, connectionIdSchema.parse(task.board.connectionId));
  if (!lookup.ok) {
    if (lookup.reason === "not-active" || lookup.reason === "not-found" || lookup.reason === "unsupported") {
      return { outcome: "skipped", reason: lookup.reason };
    }
    throw new Error(`tracker unavailable for driver assignment (${lookup.reason})`);
  }
  const { tracker, kind } = lookup.value;
  if (!tracker.capabilities.assign) {
    return { outcome: "skipped", reason: "unsupported" };
  }

  const projectId = projectIdSchema.parse(task.projectId);
  const ticketId = task.ticket.id;
  const sessionRow = task.sessions[0];
  const sessionId = sessionRow === undefined ? null : sessionIdSchema.parse(sessionRow.id);
  const trackerName = trackerDisplayName(kind);
  const boardRef = boardRefOf(task.board);
  const ticketRef = { externalId: externalTicketIdSchema.parse(task.ticket.externalId) };
  const identities = driverIdentity({
    email: member.user.email,
    githubUserId: member.user.githubUserId,
    githubLogin: member.user.githubLogin,
  });

  const recordOutcome = async (
    outcome: "added" | "already" | AssignDriverMissReason,
    missReason: AssignDriverMissReason | null,
    updatedAssignees?: readonly { readonly id: string; readonly name: string }[],
  ): Promise<AssignDriverOutcome> => {
    const now = deps.clock.now();
    await db.$transaction(async (tx) => {
      if (updatedAssignees !== undefined) {
        const first = updatedAssignees[0];
        await tx.ticket.update({
          where: { id: ticketId },
          data: {
            assigneeId: first?.id ?? null,
            assigneeName: first?.name ?? null,
            assignees: updatedAssignees.map((person) => ({ id: person.id, name: person.name })),
          },
        });
      }
      if (missReason !== null && sessionId !== null) {
        const line = assignDriverMissLine({ trackerName, driverName: member.user.name, reason: missReason });
        const counter = await tx.task.update({
          where: { id: input.taskId },
          data: { eventSeq: { increment: 1 } },
          select: { eventSeq: true },
        });
        const seq = taskSeqSchema.parse(counter.eventSeq);
        await tx.event.create({
          data: {
            organizationId: input.organizationId,
            projectId,
            taskId: input.taskId,
            seq,
            sessionId,
            sessionSeq: null,
            leaseEpoch: null,
            kind: "tracker.assign_notice",
            payload: {
              kind: "tracker.assign_notice",
              event: input.event,
              reason: missReason,
              memberId: input.memberId,
              line,
            },
            occurredAt: new Date(now),
          },
        });
        const payload = JSON.stringify({ taskId: input.taskId, seq });
        await tx.$executeRaw`SELECT pg_notify(${notifyChannels.taskEvents}, ${payload})`;
        await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId, entity: "task", entityId: input.taskId });
      }
      await deps.audit.recordInTx(tx, {
        organizationId: input.organizationId,
        projectId,
        actor: { kind: "system", id: null },
        action: "tracker.assigned",
        entity: "task",
        entityId: input.taskId,
        data: { event: input.event, outcome, memberId: input.memberId, ticketId },
      });
    });
    deps.logger.info("tracker.assigned", {
      organizationId: input.organizationId,
      taskId: input.taskId,
      ticketId,
      memberId: input.memberId,
      event: input.event,
      outcome,
    });
    return { outcome };
  };

  if (kind === "github_issues" && identities.github === null) {
    return recordOutcome("unlinked", "unlinked");
  }

  const matched = await tracker.mentionFor(boardRef, identities);
  if (!matched.ok) {
    if (retryable(matched.error)) {
      throw new Error(`matching driver on tracker failed (${matched.error.code})`);
    }
    return recordOutcome("no-match", "no-match");
  }
  if (matched.value === null) {
    return recordOutcome("no-match", "no-match");
  }

  const assigned = await tracker.assignTicket(boardRef, ticketRef, {
    add: [matched.value],
    ...(input.event === "takeover" ? { replace: true } : {}),
  });
  if (!assigned.ok) {
    if (retryable(assigned.error)) {
      throw new Error(`assigning driver on tracker failed (${assigned.error.code})`);
    }
    return recordOutcome("dropped", "dropped");
  }

  const assignOutcome = assigned.value.outcomes[0]?.outcome ?? "dropped";
  const missReason: AssignDriverMissReason | null =
    assignOutcome === "dropped" || assignOutcome === "kept" ? assignOutcome : null;
  return recordOutcome(assignOutcome, missReason, assigned.value.assignees);
};

/** `tracker.assign-driver`. */
export const assignDriverHandler =
  (deps: AssignDriverDeps): JobHandler<"tracker.assign-driver"> =>
  async (context) => {
    const { organizationId, taskId, memberId, event } = context.payload;
    await assignDriverToTicket(deps, { organizationId: organizationIdSchema.parse(organizationId), taskId: taskIdSchema.parse(taskId), memberId, event });
  };
