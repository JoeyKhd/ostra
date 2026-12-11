import type { BoardRef, ProjectFieldValue, Ticket as TrackerTicket, TicketRef } from "@ostra/adapter-sdk";
import type { Db, Tx } from "@ostra/db";
import { externalTicketIdSchema, organizationIdSchema, projectIdSchema, ticketIdSchema } from "@ostra/protocol";
import type { BoardId, ExternalTicketId, TicketId, TicketKey } from "@ostra/protocol";

import type { IngestTicketHint, IngestTicketHintResult } from "../use-cases/tickets.ts";
import { attachedBoardWhere } from "../lifecycles/m11-trackers.ts";
import { updateTicketSearchEntries } from "../search/entries.ts";
import { enqueueIntakeMatchesInTx } from "../automations/intake-enqueue.ts";
import { isOutsideAuthor, linkedMembersByGitHubIdInTx } from "./authors.ts";
import { boardFilterOf, parseBoardMapping } from "./board-mapping.ts";
import { isOpenCategory } from "./contracts.ts";
import { boardRefKey, boardRefOf } from "./board-ref.ts";
import { matchesConditions, parseCachedProjectFields } from "./ticket-conditions.ts";

// The ticket cache (F-010, F-042, F-044, ticket 14): ostra's copy of each ticket per board, keyed by
// the board and the tracker's stable ID, never by the key, which changes when a ticket moves team.
// A webhook is only a hint: the ticket is read through the adapter, and the copy upserted from
// that read. A copy is never moved backwards: an older read than the one held changes nothing.
// A ticket that left the board's team, or is gone, keeps its row (its tasks keep their links) and
// gets `removedAt`. Ticket text is untrusted: stored as data, never logged.

/**
 * A board of the connection, as the cache writes it. Milestone 13: with its mapping, whose label
 * filter and step labels make its ref (`boardRefOf`); boards of one ref share each read.
 */
export type CacheBoard = {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly connectionId: string;
  readonly externalId: string;
  readonly statusMap: unknown;
};

const cacheBoardSelect = { id: true, organizationId: true, projectId: true, connectionId: true, externalId: true, statusMap: true } as const;

const columnsOf = (ticket: TrackerTicket) => ({
  key: ticket.key,
  title: ticket.title,
  description: ticket.description,
  statusId: ticket.status.id,
  statusName: ticket.status.name,
  statusCategory: ticket.status.category,
  priority: ticket.priority,
  labels: [...ticket.labels],
  parentExternalId: ticket.parentExternalId,
  url: ticket.url,
  // An adapter that doesn't say (`undefined`) is kept as no assignee.
  assigneeId: ticket.assignee?.id ?? null,
  assigneeName: ticket.assignee?.name ?? null,
  // Milestone 6 (F-011): the tracker's own project, which an intake rule's filter can name. An
  // adapter that doesn't say is kept as none.
  trackerProjectId: ticket.trackerProject?.id ?? null,
  trackerProjectName: ticket.trackerProject?.name ?? null,
  open: isOpenCategory(ticket.status.category),
  trackerUpdatedAt: new Date(ticket.updatedAt),
  removedAt: null,
  // Milestone 13 (F-154): who wrote it and what the tracker says of their access. An adapter that
  // doesn't say (`undefined`: Linear, Jira) leaves the columns as they are.
  ...(ticket.author === undefined
    ? {}
    : { authorExternalId: ticket.author?.id ?? null, authorName: ticket.author?.name ?? null, authorOutside: ticket.author?.outside ?? null }),
  // Milestone 14 (F-159, F-160, F-164, F-165): type, all assignees, issue fields, and project fields.
  // An adapter that doesn't say (`undefined`) leaves existing columns untouched (preserving `projectFields`
  // populated by `tracker.project-items` across issue polls/webhooks).
  ...(ticket.type === undefined ? {} : { typeId: ticket.type?.id ?? null, typeName: ticket.type?.name ?? null }),
  ...(ticket.assignees === undefined ? {} : { assignees: ticket.assignees.map((person) => ({ id: person.id, name: person.name })) }),
  ...(ticket.fields === undefined
    ? {}
    : {
        fields: ticket.fields.map((field) => ({
          name: field.name,
          type: field.type,
          value: field.type === "multi_select" && field.value !== null ? [...field.value] : field.value,
          ...(field.visible === undefined ? {} : { visible: field.visible }),
        })),
      }),
  ...(ticket.projectFields === undefined
    ? {}
    : { projectFields: ticket.projectFields.map((entry) => ({ projectNumber: entry.projectNumber, field: entry.field, value: entry.value })) }),
});

/** Whether a cached row already matches `columns` on every field `columns` sets (handles GitHub's 1 s `updated_at` granularity). */
const isSameCachedTicket = (
  existing: {
    readonly key: string;
    readonly title: string;
    readonly description: string | null;
    readonly statusId: string | null;
    readonly statusName: string | null;
    readonly statusCategory: string | null;
    readonly priority: number | null;
    readonly labels: unknown;
    readonly parentExternalId: string | null;
    readonly url: string;
    readonly assigneeId: string | null;
    readonly assigneeName: string | null;
    readonly trackerProjectId: string | null;
    readonly trackerProjectName: string | null;
    readonly open: boolean;
    readonly typeId: string | null;
    readonly typeName: string | null;
    readonly assignees: unknown;
    readonly fields: unknown;
    readonly projectFields: unknown;
  },
  columns: ReturnType<typeof columnsOf>,
): boolean => {
  if (
    existing.key !== columns.key ||
    existing.title !== columns.title ||
    existing.description !== columns.description ||
    existing.statusId !== columns.statusId ||
    existing.statusName !== columns.statusName ||
    existing.statusCategory !== columns.statusCategory ||
    existing.priority !== columns.priority ||
    existing.parentExternalId !== columns.parentExternalId ||
    existing.url !== columns.url ||
    existing.assigneeId !== columns.assigneeId ||
    existing.assigneeName !== columns.assigneeName ||
    existing.trackerProjectId !== columns.trackerProjectId ||
    existing.trackerProjectName !== columns.trackerProjectName ||
    existing.open !== columns.open ||
    JSON.stringify(existing.labels) !== JSON.stringify(columns.labels)
  ) {
    return false;
  }
  if ("typeId" in columns && (existing.typeId !== columns.typeId || existing.typeName !== columns.typeName)) {
    return false;
  }
  if ("assignees" in columns && JSON.stringify(existing.assignees) !== JSON.stringify(columns.assignees)) {
    return false;
  }
  if ("fields" in columns && JSON.stringify(existing.fields) !== JSON.stringify(columns.fields)) {
    return false;
  }
  if ("projectFields" in columns && JSON.stringify(existing.projectFields) !== JSON.stringify(columns.projectFields)) {
    return false;
  }
  return true;
};

/**
 * Whether `ticket` satisfies `board`'s configured filter (F-161, ADR 0077 section 4).
 * Pure over the ticket, any cached project fields for that board, and the org's GitHub links.
 */
export const ticketMatchesBoardFilter = (
  board: Pick<CacheBoard, "statusMap">,
  ticket: TrackerTicket,
  context: {
    readonly appUserId: string | null;
    readonly linked: ReadonlyMap<string, string>;
    readonly cachedProjectFields?: readonly ProjectFieldValue[];
  },
): boolean => {
  const filter = boardFilterOf(parseBoardMapping(board.statusMap));
  if (filter === null) {
    return true;
  }
  const author = ticket.author === undefined ? null : ticket.author;
  const outsideAuthor = isOutsideAuthor(
    author === null ? null : { id: author.id, ...(author.outside === undefined ? {} : { outside: author.outside }) },
    author === null ? null : (context.linked.get(author.id) ?? null),
  );
  const projectFields = ticket.projectFields ?? context.cachedProjectFields;
  return matchesConditions(
    filter,
    {
      labels: ticket.labels,
      statusId: ticket.status.id,
      statusCategory: ticket.status.category,
      assigneeId: ticket.assignee?.id ?? null,
      ...(ticket.assignees === undefined ? {} : { assignees: ticket.assignees }),
      ...(ticket.type === undefined ? {} : { typeId: ticket.type?.id ?? null, typeName: ticket.type?.name ?? null }),
      priority: ticket.priority,
      trackerProjectId: ticket.trackerProject?.id ?? null,
      trackerProjectName: ticket.trackerProject?.name ?? null,
      ...(ticket.fields === undefined ? {} : { fields: ticket.fields }),
      ...(projectFields === undefined ? {} : { projectFields }),
      authorExternalId: author?.id ?? null,
      authorName: author?.name ?? null,
      outsideAuthor,
    },
    { appUserId: context.appUserId, defaultAuthors: "anyone" },
  );
};

/**
 * Upserts the ticket's copy on each board, in the caller's transaction. A copy holding a newer read
 * is left alone, unless it was marked removed (the ticket came back). Answers the rows' IDs and
 * whether any changed, and (milestone 3, F-066) the rows this read moved to a `done` or `cancelled`
 * category from an open one, which a task running on them hears.
 */
export const upsertTicketCacheInTx = async (
  tx: Tx,
  boards: readonly Omit<CacheBoard, "statusMap">[],
  ticket: TrackerTicket,
): Promise<{
  readonly ticketIds: readonly TicketId[];
  readonly changed: number;
  readonly closed: readonly TicketId[];
  /** Milestone 6 (F-011): the rows this read created or changed, which intake rules are matched against. */
  readonly changedTicketIds: readonly TicketId[];
}> => {
  const ticketIds: TicketId[] = [];
  const changedTicketIds: TicketId[] = [];
  const closed: TicketId[] = [];
  let changed = 0;
  const columns = columnsOf(ticket);
  for (const board of boards) {
    const where = { boardId_externalId: { boardId: board.id, externalId: ticket.externalId } };
    const select = {
      id: true,
      trackerUpdatedAt: true,
      removedAt: true,
      key: true,
      title: true,
      description: true,
      statusId: true,
      statusName: true,
      statusCategory: true,
      priority: true,
      labels: true,
      parentExternalId: true,
      url: true,
      assigneeId: true,
      assigneeName: true,
      trackerProjectId: true,
      trackerProjectName: true,
      open: true,
      typeId: true,
      typeName: true,
      assignees: true,
      fields: true,
      projectFields: true,
    } as const;
    let existing = await tx.ticket.findUnique({ where, select });
    if (existing === null) {
      // Milestone 6 (F-012): two readers can make the same copy at once (a delegation and its
      // ticket's own webhook). The second's insert waits for the first, does nothing, and takes the
      // copy the first made, as any copy held, instead of failing on the unique key and retrying.
      const created = await tx.ticket.createManyAndReturn({
        data: [
          {
            organizationId: board.organizationId,
            projectId: board.projectId,
            boardId: board.id,
            connectionId: board.connectionId,
            externalId: ticket.externalId,
            ...columns,
          },
        ],
        skipDuplicates: true,
        select: { id: true },
      });
      const [row] = created;
      if (row !== undefined) {
        ticketIds.push(ticketIdSchema.parse(row.id));
        changedTicketIds.push(ticketIdSchema.parse(row.id));
        changed += 1;
        continue;
      }
      existing = await tx.ticket.findUniqueOrThrow({ where, select });
    }
    ticketIds.push(ticketIdSchema.parse(existing.id));
    if (existing.trackerUpdatedAt.getTime() > ticket.updatedAt && existing.removedAt === null) {
      continue;
    }
    if (existing.trackerUpdatedAt.getTime() === ticket.updatedAt && existing.removedAt === null && isSameCachedTicket(existing, columns)) {
      // The same read again (a poll's overlap, a replayed hint): nothing to write.
      continue;
    }
    await tx.ticket.update({ where: { id: existing.id }, data: columns });
    // Search (ticket 11): the ticket's tasks find it by its new key and title.
    await updateTicketSearchEntries(tx, { organizationId: organizationIdSchema.parse(board.organizationId), ticketId: existing.id, key: columns.key, title: columns.title });
    changedTicketIds.push(ticketIdSchema.parse(existing.id));
    changed += 1;
    if (!isOpenCategory(ticket.status.category) && (existing.statusCategory === null || isOpenCategory(existing.statusCategory))) {
      closed.push(ticketIdSchema.parse(existing.id));
    }
  }
  return { ticketIds, changed, closed, changedTicketIds };
};

/**
 * Marks a ticket's copies on these boards as removed from them. A ticket that moved to another
 * team keeps its rows, which take its new key, and so do their tasks. Answers the rows it marked.
 */
export const markTicketRemovedInTx = async (
  tx: Tx,
  boardIds: readonly string[],
  externalId: ExternalTicketId,
  at: Date,
  moved: { readonly key: TicketKey } | null = null,
): Promise<readonly TicketId[]> => {
  if (boardIds.length === 0) {
    return [];
  }
  const rows = await tx.ticket.findMany({ where: { boardId: { in: [...boardIds] }, externalId, removedAt: null }, select: { id: true } });
  if (rows.length > 0) {
    const ids = rows.map((row) => row.id);
    await tx.ticket.updateMany({ where: { id: { in: ids } }, data: { removedAt: at, open: false, ...(moved === null ? {} : { key: moved.key }) } });
    if (moved !== null) {
      await tx.task.updateMany({ where: { ticketId: { in: ids } }, data: { ticketKey: moved.key } });
    }
  }
  return rows.map((row) => ticketIdSchema.parse(row.id));
};

const projectsOf = (boards: readonly CacheBoard[]): readonly string[] => [...new Set(boards.map((board) => board.projectId))];

/** The connection's attached boards: never another connection's, whatever their external IDs (ADR 0071). */
const boardsOf = async (db: Db, connectionId: string): Promise<readonly CacheBoard[]> =>
  db.board.findMany({
    where: { connectionId, ...attachedBoardWhere },
    select: cacheBoardSelect,
  });

/** The boards grouped by their ref (`boardRefKey`), each group with its ref, in the boards' order. */
const refGroupsOf = (boards: readonly CacheBoard[]): readonly { readonly key: string; readonly ref: BoardRef; readonly boards: readonly CacheBoard[] }[] => {
  const groups = new Map<string, { readonly key: string; readonly ref: BoardRef; readonly boards: CacheBoard[] }>();
  for (const board of boards) {
    const ref = boardRefOf(board);
    const key = boardRefKey(ref);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { key, ref, boards: [board] });
    } else {
      group.boards.push(board);
    }
  }
  return [...groups.values()];
};

/** `ingestTicketHintBody`'s body (ticket 14). */
export const ingestTicketHintBody: IngestTicketHint = async (deps, change) => {
  const { db, tracker } = deps;
  const boards = await boardsOf(db, tracker.connectionId);
  const groups = refGroupsOf(boards);
  const now = new Date(deps.clock.now());

  // The reads that place the ticket: each with the boards of one ref (milestone 13: a GitHub repo's
  // boards with different label filters or step labels each read it themselves). `others` are the
  // boards that may hold a copy the reads didn't place: their copies are marked.
  let externalId: ExternalTicketId | null;
  let ownEcho = false;
  const reads: { readonly boards: readonly CacheBoard[]; readonly ticket: TrackerTicket }[] = [];
  let others: readonly CacheBoard[];
  if (change.source === "poll") {
    const board = boards.find((candidate) => candidate.id === change.boardId);
    if (board === undefined) {
      return { ok: true, outcome: "not-on-a-board", ticketIds: [], externalId: change.ticket.externalId };
    }
    externalId = change.ticket.externalId;
    const key = boardRefKey(boardRefOf(board));
    reads.push({ boards: groups.find((group) => group.key === key)?.boards ?? [board], ticket: change.ticket });
    // A poll reads one board: only another team's copies are known to be stale.
    others = boards.filter((candidate) => candidate.externalId !== board.externalId);
  } else {
    const { hint } = change;
    // No echo filter without an app user (the development API key): the cache is upserted either way.
    ownEcho = hint.byOwnUser && tracker.ownUserId !== null;
    externalId = hint.ticketExternalId;
    if (externalId === null && hint.ticketKey === null) {
      return { ok: true, outcome: "not-on-a-board", ticketIds: [], externalId: null };
    }
    const held =
      externalId === null
        ? []
        : await db.ticket.findMany({ where: { connectionId: tracker.connectionId, externalId }, select: { board: { select: { externalId: true } } } });
    // The hint's board first, then the boards that hold a copy: a ticket that moved team is read
    // where it is now, and its old copies are marked. A held team no attached board reads is asked bare.
    const teams = [
      ...new Set([...(hint.boardExternalId === null ? [] : [hint.boardExternalId]), ...held.map((row) => row.board.externalId), ...boards.map((board) => board.externalId)]),
    ];
    const candidates = teams.flatMap((team) => {
      const onTeam = groups.filter((group) => group.ref.externalId === team);
      return onTeam.length > 0 ? onTeam : [{ key: boardRefKey({ externalId: team }), ref: { externalId: team }, boards: [] }];
    });
    const ref: TicketRef | null = externalId !== null ? { externalId } : hint.ticketKey !== null ? { key: hint.ticketKey } : null;
    if (ref === null) {
      return { ok: true, outcome: "not-on-a-board", ticketIds: [], externalId: null };
    }
    const readOne = async (board: BoardRef, by: TicketRef) => {
      const read = await tracker.tracker.getTicket(board, by);
      if (read.ok) {
        return { kind: "found", ticket: read.value } as const;
      }
      switch (read.error.code) {
        case "not-found":
          return { kind: "absent" } as const;
        case "rate-limited":
          return { kind: "failed", error: "rate-limited", message: "the tracker's rate limit: try again later" } as const;
        case "unauthorized":
          return { kind: "failed", error: "token-refused", message: "the tracker refused the connection's token" } as const;
        case "forbidden":
          // Milestone 13: a permission the connection lost (GitHub Issues' 403 naming Issues): core re-reads it.
          return { kind: "failed", error: "access-lost", message: "the tracker refused a permission the connection needs" } as const;
        case "aborted":
        case "conflict":
        case "invalid-input":
        case "invalid-response":
        case "unavailable":
        case "unsupported":
          return { kind: "failed", error: "tracker-failed", message: `the tracker could not be read (${read.error.code})` } as const;
        default:
          return read.error.code satisfies never;
      }
    };
    let foundTeam: string | null = null;
    let foundKey: string | null = null;
    for (const candidate of candidates) {
      const read = await readOne(candidate.ref, ref);
      if (read.kind === "failed") {
        return { ok: false, error: read.error, message: read.message };
      }
      if (read.kind === "found") {
        reads.push({ boards: candidate.boards, ticket: read.ticket });
        foundTeam = candidate.ref.externalId;
        foundKey = candidate.key;
        break;
      }
    }
    const first = reads[0];
    if (first === undefined || foundTeam === null) {
      // Gone, or on no board ostra can see: its copies stay, marked removed.
      if (externalId === null) {
        return { ok: true, outcome: "not-on-a-board", ticketIds: [], externalId: null };
      }
      const gone = externalId;
      const removed = await db.$transaction(async (tx) => {
        const ids = await markTicketRemovedInTx(tx, boards.map((board) => board.id), gone, now);
        for (const projectId of projectsOf(boards)) {
          await notifyInTx(deps, tx, boards, projectId);
        }
        return ids;
      });
      return { ok: true, outcome: removed.length > 0 ? "removed" : "not-on-a-board", ticketIds: removed, externalId: gone };
    }
    // The team's other refs read it themselves: it may carry one's label filter and not another's.
    for (const group of groups.filter((candidate) => candidate.ref.externalId === foundTeam && candidate.key !== foundKey)) {
      const read = await readOne(group.ref, { externalId: first.ticket.externalId });
      if (read.kind === "failed") {
        return { ok: false, error: read.error, message: read.message };
      }
      if (read.kind === "found") {
        reads.push({ boards: group.boards, ticket: read.ticket });
      }
    }
    const placed = new Set(reads.flatMap((read) => read.boards.map((board) => board.id)));
    others = boards.filter((board) => !placed.has(board.id));
    externalId = first.ticket.externalId;
  }

  const ticket = reads[0]?.ticket;
  if (ticket === undefined) {
    return { ok: true, outcome: "not-on-a-board", ticketIds: [], externalId };
  }
  // Milestone 14 (F-161): evaluate each board's filter over the freshly read ticket (with any
  // cached GitHub Project fields for that board). A board whose filter rejects the ticket moves to
  // `others` so any existing copy is evicted via `markTicketRemovedInTx`.
  const candidateBoards = reads.flatMap((read) => read.boards);
  const existingProjectFields =
    candidateBoards.length === 0
      ? new Map<string, readonly ProjectFieldValue[]>()
      : new Map(
          (
            await db.ticket.findMany({
              where: { boardId: { in: candidateBoards.map((board) => board.id) }, externalId: ticket.externalId },
              select: { boardId: true, projectFields: true },
            })
          ).map((row) => [row.boardId, parseCachedProjectFields(row.projectFields)] as const),
        );
  const firstBoard = candidateBoards[0];
  const linked =
    firstBoard === undefined
      ? new Map<string, string>()
      : await linkedMembersByGitHubIdInTx(
          db,
          firstBoard.organizationId,
          reads.map((read) => read.ticket.author?.id ?? null),
        );
  const filteredReads: { readonly boards: readonly CacheBoard[]; readonly ticket: TrackerTicket }[] = [];
  const rejectedBoards: CacheBoard[] = [];
  for (const read of reads) {
    const matched: CacheBoard[] = [];
    for (const board of read.boards) {
      const ok = ticketMatchesBoardFilter(board, read.ticket, {
        appUserId: tracker.ownUserId,
        linked,
        cachedProjectFields: existingProjectFields.get(board.id) ?? [],
      });
      if (ok) {
        matched.push(board);
      } else {
        rejectedBoards.push(board);
      }
    }
    if (matched.length > 0) {
      filteredReads.push({ boards: matched, ticket: read.ticket });
    }
  }
  const allOthers = [...others, ...rejectedBoards];
  const onBoards = filteredReads.flatMap((read) => read.boards);
  const result = await db.$transaction(async (tx) => {
    const ticketIds: TicketId[] = [];
    const closed: TicketId[] = [];
    let changed = 0;
    for (const read of filteredReads) {
      const upserted = await upsertTicketCacheInTx(tx, read.boards, read.ticket);
      ticketIds.push(...upserted.ticketIds);
      closed.push(...upserted.closed);
      changed += upserted.changed;
      // Milestone 6 (F-011): intake rules see the change in the same transaction; ostra's own echo isn't acted on.
      if (deps.jobs !== undefined && !ownEcho) {
        await enqueueIntakeMatchesInTx({ jobs: deps.jobs }, tx, upserted.changedTicketIds);
      }
    }
    // A ticket that moved to a team no board of this connection holds, or left a board's filter: its old copies are marked.
    const removed = await markTicketRemovedInTx(tx, allOthers.map((board) => board.id), ticket.externalId, now, { key: ticket.key });
    if (changed > 0 || removed.length > 0) {
      for (const projectId of projectsOf([...onBoards, ...allOthers])) {
        await notifyInTx(deps, tx, boards, projectId);
      }
    }
    return { ticketIds, closed, removed };
  });
  if (onBoards.length === 0) {
    const outcome: IngestTicketHintResult = { ok: true, outcome: result.removed.length > 0 ? "removed" : "not-on-a-board", ticketIds: result.removed, externalId };
    return outcome;
  }
  return {
    ok: true,
    outcome: ownEcho ? "own-echo" : "upserted",
    ticketIds: result.ticketIds,
    externalId: externalTicketIdSchema.parse(ticket.externalId),
    ...(result.closed.length === 0 ? {} : { closedTicketIds: result.closed }),
  };
};

/** A change notice for a project whose Inbox changed: its project's record. */
const notifyInTx = async (deps: Parameters<IngestTicketHint>[0], tx: Tx, boards: readonly CacheBoard[], projectId: string): Promise<void> => {
  const board = boards.find((candidate) => candidate.projectId === projectId);
  if (board === undefined) return;
  const project = projectIdSchema.parse(projectId);
  await deps.notices.emitInTx(tx, { organizationId: organizationIdSchema.parse(board.organizationId), projectId: project, entity: "project", entityId: project });
};

/**
 * The boards a poll of `boardId` upserts on: every attached board of the connection on the same team
 * that reads it alike (milestone 13: the same label filter and step labels, `boardRefKey`).
 */
export const boardsOnSameTeam = async (db: Db, boardId: BoardId): Promise<readonly CacheBoard[]> => {
  const board = await db.board.findUnique({ where: { id: boardId }, select: { connectionId: true, externalId: true, statusMap: true } });
  if (board === null) return [];
  const key = boardRefKey(boardRefOf(board));
  const team = await db.board.findMany({
    where: { connectionId: board.connectionId, externalId: board.externalId, ...attachedBoardWhere },
    select: cacheBoardSelect,
  });
  return team.filter((candidate) => boardRefKey(boardRefOf(candidate)) === key);
};
