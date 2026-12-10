import type { AdapterError } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { boardRefOf, parseBoardMapping, projectOptionOf, recordProjectStatusFailedInTx, ticketWritePayloadSchema } from "@ostra/domain";
import type { AuditLog, ChangeNotices } from "@ostra/domain";
import { queueSettings } from "@ostra/jobs";
import type { JobHandler } from "@ostra/jobs";
import { boardIdSchema, connectionIdSchema, externalTicketIdSchema, projectIdSchema } from "@ostra/protocol";
import type { OrganizationId, TicketWriteId } from "@ostra/protocol";

import type { ConnectionTrackers } from "./connections.ts";

// Milestone 13, ticket 11 (F-154/c11, ADR 0076 section 3): after a move on a board with a GitHub
// Project, `tracker.project-status` sets the issue's item there to the step's option, adding the
// item when it's missing (`setProjectStatus`). The ticket writer sends it in the transaction that
// settles the move, so it runs once the move is on GitHub. It never fails the move: an error that
// another attempt may fix is retried; one that won't be (the permission refused, the project or the
// option gone) and the last retry are recorded on the connection (`recordProjectStatusFailedInTx`)
// for its admins, and a refused permission makes the board say what to grant.
//
// Logs carry the write, the board and the error's code, never an issue's text.

export type ProjectStatusDeps = {
  readonly db: Db;
  readonly trackers: ConnectionTrackers;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
};

export type ProjectStatusOutcome =
  | { readonly outcome: "set"; readonly added: boolean }
  /** Nothing to set: the write isn't a move, the board has no Project, or the step has no option ("Mark ready"). */
  | { readonly outcome: "skipped"; readonly reason: string }
  | { readonly outcome: "retry"; readonly reason: string }
  | { readonly outcome: "failed"; readonly code: AdapterError["code"]; readonly reason: string };

/** Errors another attempt may fix. */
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

/** Where a failure is recorded: the write's board, its connection and its project. */
type Where = { readonly connectionId: string; readonly boardId: string; readonly projectId: string };

/** Sets one move's Project Status. Exported for tests; `tracker.project-status` is its job. */
export const applyProjectStatus = async (
  deps: Pick<ProjectStatusDeps, "db" | "trackers">,
  input: { readonly organizationId: OrganizationId; readonly ticketWriteId: TicketWriteId },
): Promise<{ readonly outcome: ProjectStatusOutcome; readonly where: Where | null }> => {
  const row = await deps.db.ticketWrite.findFirst({
    where: { id: input.ticketWriteId, organizationId: input.organizationId },
    select: {
      kind: true,
      payload: true,
      projectId: true,
      board: { select: { id: true, externalId: true, statusMap: true, connectionId: true } },
      ticket: { select: { externalId: true } },
    },
  });
  if (row === null) {
    return { outcome: { outcome: "skipped", reason: "the write is gone" }, where: null };
  }
  const where: Where = { connectionId: row.board.connectionId, boardId: row.board.id, projectId: row.projectId };
  const payload = ticketWritePayloadSchema.safeParse(row.payload);
  if (row.kind !== "move" || !payload.success || payload.data.kind !== "move" || row.ticket === null) {
    return { outcome: { outcome: "skipped", reason: "the write isn't a ticket's move" }, where };
  }
  const project = parseBoardMapping(row.board.statusMap)?.project;
  if (project === undefined) {
    return { outcome: { outcome: "skipped", reason: "the board has no Project" }, where };
  }
  const optionId = projectOptionOf(project, payload.data.target);
  if (optionId === null) {
    return { outcome: { outcome: "skipped", reason: "the step has no Project option" }, where };
  }
  const lookup = await deps.trackers.forConnection(input.organizationId, connectionIdSchema.parse(row.board.connectionId));
  if (!lookup.ok) {
    return {
      outcome:
        lookup.reason === "no-token"
          ? { outcome: "retry", reason: lookup.message }
          : { outcome: "failed", code: lookup.reason === "unsupported" ? "unsupported" : "not-found", reason: `the tracker connection can't write: ${lookup.message}` },
      where,
    };
  }
  const set = await lookup.value.tracker.setProjectStatus(
    boardRefOf(row.board),
    { externalId: externalTicketIdSchema.parse(row.ticket.externalId) },
    { projectNumber: project.projectNumber, statusFieldId: project.statusFieldId, optionId },
  );
  if (set.ok) {
    return { outcome: { outcome: "set", added: set.value.added }, where };
  }
  const reason = `${set.error.code}: ${set.error.message}`.slice(0, 500);
  return { outcome: retryable(set.error) ? { outcome: "retry", reason } : { outcome: "failed", code: set.error.code, reason }, where };
};

/** `tracker.project-status`: one move's Status. Throws to retry; a failure that won't pass, and the last retry, are recorded. */
export const projectStatusHandler =
  (deps: ProjectStatusDeps): JobHandler<"tracker.project-status"> =>
  async (context) => {
    const { organizationId, ticketWriteId } = context.payload;
    const logger = context.logger.child({ organizationId, ticketWriteId });
    let applied: Awaited<ReturnType<typeof applyProjectStatus>>;
    try {
      applied = await applyProjectStatus(deps, { organizationId, ticketWriteId });
    } catch (error) {
      applied = { outcome: { outcome: "retry", reason: error instanceof Error ? error.name : "unknown" }, where: null };
    }
    const { outcome, where } = applied;
    switch (outcome.outcome) {
      case "set":
        logger.info("tracker.project-status.set", { added: outcome.added });
        return;
      case "skipped":
        logger.info("tracker.project-status.skipped", { reason: outcome.reason });
        return;
      case "retry":
      case "failed": {
        const last = context.retryCount >= queueSettings["tracker.project-status"].retryLimit;
        if (outcome.outcome === "retry" && !last) {
          logger.info("tracker.project-status.retry", { retryCount: context.retryCount });
          throw new Error("the Project status will be tried again");
        }
        const code = outcome.outcome === "failed" ? outcome.code : "unavailable";
        if (where !== null) {
          await deps.db.$transaction((tx) =>
            recordProjectStatusFailedInTx(
              { tx, audit: deps.audit, notices: deps.notices },
              {
                organizationId,
                connectionId: connectionIdSchema.parse(where.connectionId),
                projectId: projectIdSchema.parse(where.projectId),
                boardId: boardIdSchema.parse(where.boardId),
                ticketWriteId,
                code,
                refused: code === "forbidden",
              },
            ),
          );
        }
        logger.warn("tracker.project-status.failed", { code, retryCount: context.retryCount });
        return;
      }
      default:
        return outcome satisfies never;
    }
  };
