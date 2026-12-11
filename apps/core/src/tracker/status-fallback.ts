import type { BoardRef, Logger, TrackerAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { attachedBoardWhere, boardRefOf, fallbackStatusMapping, parseBoardMapping } from "@ostra/domain";
import type { AuditLog, BoardMapping, ChangeNotices } from "@ostra/domain";
import { boardIdSchema, organizationIdSchema, projectIdSchema } from "@ostra/protocol";
import type { BoardId, ConnectionId, OrganizationId, ProjectId } from "@ostra/protocol";

// Status source fallback (milestone 14, F-158/c5, ADR 0077 section 1): when GitHub's issue
// statuses stop answering (404 or 422 naming `status` on a move, or `{ available: false }` on a
// connection check), a `statuses` board falls back to step labels (or Open and Closed when none
// match), persists the fallback mapping, records `tracker.status-source-fallback`, and notifies
// the project so the next move succeeds without failing. IDs only in logs and audit entries.

export type StatusFallbackDeps = {
  readonly db: Db;
  readonly audit?: AuditLog;
  readonly notices?: ChangeNotices;
  readonly logger: Logger;
};

export type StatusFallbackResult = {
  readonly mapping: BoardMapping;
  readonly kind: "labels" | "open-closed";
  readonly boardRef: BoardRef;
};

/**
 * Switches a `statuses` board to `labels` (step labels or Open and Closed), persists `Board.statusMap`,
 * writes the `tracker.status-source-fallback` audit entry, and emits a project change notice.
 */
export const applyStatusSourceFallback = async (
  deps: StatusFallbackDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly boardId: BoardId;
    readonly externalId: string;
    readonly currentMapping: BoardMapping;
    readonly tracker: TrackerAdapter;
    readonly trigger: "move" | "probe";
  },
): Promise<StatusFallbackResult> => {
  const listed = await input.tracker.listStatuses({ externalId: input.externalId, statusSource: "labels" });
  const { mapping, kind } = fallbackStatusMapping(input.currentMapping, listed.ok ? listed.value : []);
  await deps.db.$transaction(async (tx) => {
    await tx.board.update({
      where: { id: input.boardId },
      data: { statusMap: mapping },
    });
    if (deps.audit !== undefined) {
      await deps.audit.recordInTx(tx, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        actor: { kind: "system", id: null },
        action: "tracker.status-source-fallback",
        entity: "board",
        entityId: input.boardId,
        data: { fallback: kind, trigger: input.trigger },
      });
    }
    if (deps.notices !== undefined) {
      await deps.notices.emitInTx(tx, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
    }
  });
  deps.logger.warn("tracker.status-source-fallback", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    boardId: input.boardId,
    fallback: kind,
    trigger: input.trigger,
  });
  return { mapping, kind, boardRef: boardRefOf({ externalId: input.externalId, statusMap: mapping }) };
};

/**
 * Probes GitHub's issue statuses on every attached `statuses` board of `connectionId` (F-158/c5):
 * any board where `probeStatuses` reports `{ available: false }` falls back immediately.
 */
export const probeConnectionStatuses = async (
  deps: StatusFallbackDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly connectionId: ConnectionId;
    readonly tracker: TrackerAdapter;
  },
): Promise<{ readonly probed: number; readonly fellBack: number }> => {
  const boards = await deps.db.board.findMany({
    where: { organizationId: input.organizationId, connectionId: input.connectionId, ...attachedBoardWhere },
    select: { id: true, projectId: true, externalId: true, statusMap: true },
  });
  let probed = 0;
  let fellBack = 0;
  for (const board of boards) {
    const mapping = parseBoardMapping(board.statusMap);
    if (mapping?.statusSource !== "statuses") {
      continue;
    }
    const result = await input.tracker.probeStatuses(boardRefOf(board));
    if (!result.ok) {
      continue;
    }
    probed += 1;
    if (!result.value.available) {
      await applyStatusSourceFallback(deps, {
        organizationId: organizationIdSchema.parse(input.organizationId),
        projectId: projectIdSchema.parse(board.projectId),
        boardId: boardIdSchema.parse(board.id),
        externalId: board.externalId,
        currentMapping: mapping,
        tracker: input.tracker,
        trigger: "probe",
      });
      fellBack += 1;
    }
  }
  return { probed, fellBack };
};
