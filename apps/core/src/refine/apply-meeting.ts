import type { Logger, Ticket, TicketFieldWrite, TrackerAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { mapTask } from "@ostra/db";
import {
  boardRefOf,
  draftOfRow,
  driverIdentity,
  meetingAuditActions,
  meetingDraftItemAsDescription,
  meetingDraftTicketsCreatedAuditData,
  moveTaskInTx,
  parseBoardMapping,
  planMeetingDraftCreation,
  requireProjectAccess,
  resolveNeedsYouItemsInTx,
} from "@ostra/domain";
import type {
  AuditLog,
  ChangeNotices,
  Clock,
  ExistingMeetingDraftTicket,
  JobPayload,
  JobQueue,
  MeetingDraftSelectionItem,
  MeetingDraftValidationError,
  MemberScope,
  ProjectBoardForDraft,
  ProjectMemberForAssigneeMatch,
  SkippedAlreadyCreatedDraftItem,
  TrackerKind,
} from "@ostra/domain";
import type { JobHandler } from "@ostra/jobs";
import {
  boardIdSchema,
  connectionIdSchema,
  draftIdSchema,
  draftItemKeySchema,
  externalTicketIdSchema,
  meetingNoteIdSchema,
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  taskIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type {
  BoardId,
  DraftId,
  DraftItemKey,
  ExternalTicketId,
  MeetingDraftPriority,
  MeetingDraftTicket,
  MeetingNoteId,
  TaskId,
  TicketKey,
} from "@ostra/protocol";

import type { ConnectionTrackers } from "../tracker/connections.ts";

// Milestone 17 (F-183/c5, ADR 0028, ADR 0077, ADR 0080, ticket 08):
// Member-approved, strictly idempotent multi-ticket creation from a meeting-sourced refine draft
// across Linear, Jira, and GitHub Issues via `TrackerAdapter`.
//
// Idempotency guarantees:
// - Every created item is recorded in `MeetingDraftTicket` keyed by unique `(meetingNoteId, draftItemKey)`.
// - A double-click, duplicate enqueue, or retry skips any `draftItemKey` whose `MeetingDraftTicket`
//   already holds an `externalTicketId`.
// - On retry after a partial failure where the tracker created a ticket before core saved the row,
//   `findMade` matches the deterministic marker line so zero duplicates are ever created.
// - Every created ticket is cached in `Ticket` and linked back to the `MeetingNote` via
//   `MeetingNoteTicketLink` (`linkSource: "draft_created"`).
// - Never logs titles, descriptions, action items, or emails.

export type ApplyMeetingDraftDeps = {
  readonly db: Db;
  readonly trackers: ConnectionTrackers;
  readonly jobs: JobQueue;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly publicUrl: string;
  readonly logger: Logger;
};

const LOOKBACK_MS = 60 * 60_000;

const PRIORITY_NAMES: Readonly<Record<MeetingDraftPriority, string>> = {
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

const trackerKindOf = (kind: string): TrackerKind | null => {
  switch (kind) {
    case "linear":
    case "jira":
    case "github_issues":
      return kind;
    default:
      return null;
  }
};

/** Deterministic marker appended to every created meeting draft ticket so partial-failure retries never duplicate. */
export const meetingDraftTicketMarker = (meetingNoteId: MeetingNoteId, draftItemKey: DraftItemKey): string =>
  `Made by ostra from meeting note ${meetingNoteId} (item ${draftItemKey})`;

const meetingNoteUrlOf = (publicUrl: string, projectId: string, meetingNoteId: string): string =>
  `${publicUrl.replace(/\/+$/, "")}/projects/${encodeURIComponent(projectId)}/meetings/${encodeURIComponent(meetingNoteId)}`;

const findMade = async (
  tracker: TrackerAdapter,
  board: { readonly externalId: string },
  marker: string,
  since: number,
): Promise<Ticket | null> => {
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const listed = await tracker.listTickets({
      board,
      updatedSince: since,
      order: "updatedAt",
      pageSize: 50,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!listed.ok) {
      throw new Error(`the tracker couldn't list tickets (${listed.error.code})`);
    }
    const found = listed.value.tickets.find((ticket) => ticket.description?.includes(marker) === true);
    if (found !== undefined) {
      return found;
    }
    if (listed.value.nextCursor === null) {
      return null;
    }
    cursor = listed.value.nextCursor;
  }
  return null;
};

export type RequestMeetingDraftApplyInput = {
  readonly taskId: TaskId;
  readonly version: number;
  readonly selection: readonly MeetingDraftSelectionItem[];
};

export type RequestMeetingDraftApplyResult =
  | {
      readonly ok: true;
      readonly draftId: DraftId;
      readonly version: number;
      readonly queuedCount: number;
      readonly skippedAlreadyCreated: readonly SkippedAlreadyCreatedDraftItem[];
    }
  | {
      readonly ok: false;
      readonly error: "not-found" | "forbidden" | "task-done" | "stale-version" | "validation-failed" | "nothing-to-create";
      readonly message: string;
      readonly validationErrors?: readonly MeetingDraftValidationError[];
    };

/**
 * Member-facing entry point for "Create N tickets" on a meeting refine draft:
 * validates the selection via `planMeetingDraftCreation`, persists any member text edits into a
 * new member `RefineDraft` version (so job payloads stay IDs-only per ADR 0037), and enqueues
 * `draft.apply-meeting` inside the same transaction.
 */
export const requestMeetingDraftApply = async (
  deps: Pick<ApplyMeetingDraftDeps, "db" | "jobs" | "notices" | "audit" | "clock">,
  scope: MemberScope,
  input: RequestMeetingDraftApplyInput,
): Promise<RequestMeetingDraftApplyResult> =>
  deps.db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      readonly unknown[]
    >`SELECT 1 FROM "task" WHERE "id" = ${input.taskId} AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
    if (locked.length === 0) {
      return { ok: false, error: "not-found", message: "No such meeting refine task" };
    }
    const task = await tx.task.findUnique({
      where: { id: input.taskId },
      select: {
        id: true,
        kind: true,
        source: true,
        state: true,
        projectId: true,
        meetingNoteId: true,
        project: { select: { access: true } },
      },
    });
    if (task?.kind !== "refine" || task.source !== "meeting_note" || task.meetingNoteId === null) {
      return { ok: false, error: "not-found", message: "No such meeting refine task" };
    }
    const projectId = projectIdSchema.parse(task.projectId);
    const access = requireProjectAccess(
      scope,
      { id: projectId, organizationId: scope.organizationId, access: task.project.access },
      "read",
    );
    if (!access.ok) {
      return access.code === "not-found"
        ? { ok: false, error: "not-found", message: "No such meeting refine task" }
        : { ok: false, error: "forbidden", message: "You may not apply this draft" };
    }
    if (task.state === "done") {
      return { ok: false, error: "task-done", message: "This refine task is done: reopen it to draft more tickets" };
    }

    const latest = await tx.refineDraft.findFirst({
      where: { taskId: task.id },
      orderBy: { version: "desc" },
    });
    if (latest?.version !== input.version) {
      return { ok: false, error: "stale-version", message: "A newer version of the draft exists: reload it first" };
    }
    const parsedDraft = draftOfRow(latest);
    if (parsedDraft?.proposedTickets === undefined) {
      return { ok: false, error: "validation-failed", message: "This draft has no proposed meeting tickets" };
    }

    const meetingNoteId = meetingNoteIdSchema.parse(task.meetingNoteId);
    const [boardRows, existingRows, memberRows] = await Promise.all([
      tx.board.findMany({
        where: { organizationId: scope.organizationId, projectId, detachedAt: null },
        select: { id: true, connection: { select: { kind: true } } },
      }),
      tx.meetingDraftTicket.findMany({
        where: { organizationId: scope.organizationId, projectId, meetingNoteId },
        select: { draftItemKey: true, boardId: true, externalTicketId: true, ticketKey: true, ticketUrl: true },
      }),
      tx.member.findMany({
        where: { organizationId: scope.organizationId },
        select: { id: true, user: { select: { email: true, name: true, githubLogin: true } } },
      }),
    ]);

    const projectBoards: ProjectBoardForDraft[] = [];
    for (const row of boardRows) {
      const kind = trackerKindOf(row.connection.kind);
      if (kind !== null) {
        projectBoards.push({ boardId: boardIdSchema.parse(row.id), trackerKind: kind, attached: true });
      }
    }
    const existingDraftTickets: ExistingMeetingDraftTicket[] = [];
    for (const row of existingRows) {
      const key = draftItemKeySchema.safeParse(row.draftItemKey);
      if (!key.success) continue;
      const ext = row.externalTicketId === null ? null : externalTicketIdSchema.safeParse(row.externalTicketId);
      const tKey = row.ticketKey === null ? null : ticketKeySchema.safeParse(row.ticketKey);
      existingDraftTickets.push({
        draftItemKey: key.data,
        boardId: boardIdSchema.parse(row.boardId),
        externalTicketId: ext?.success === true ? ext.data : null,
        ticketKey: tKey?.success === true ? tKey.data : null,
        ticketUrl: row.ticketUrl,
      });
    }
    const members: ProjectMemberForAssigneeMatch[] = memberRows.map((m) => ({
      memberId: memberIdSchema.parse(m.id),
      email: m.user.email,
      displayName: m.user.name,
      githubLogin: m.user.githubLogin,
    }));

    const plan = planMeetingDraftCreation(parsedDraft, input.selection, existingDraftTickets, projectBoards, members);
    if (!plan.ok) {
      return {
        ok: false,
        error: "validation-failed",
        message: plan.errors[0]?.message ?? "The selected tickets didn't validate",
        validationErrors: plan.errors,
      };
    }

    if (plan.toCreate.length === 0) {
      if (plan.skippedAlreadyCreated.length > 0) {
        // Every selected item was already created earlier: idempotent no-op.
        return {
          ok: true,
          draftId: draftIdSchema.parse(latest.id),
          version: latest.version,
          queuedCount: 0,
          skippedAlreadyCreated: plan.skippedAlreadyCreated,
        };
      }
      return { ok: false, error: "nothing-to-create", message: "Select at least one ticket to create" };
    }

    // Persist any member edits into a new member draft version so the job payload stays IDs-only.
    const plannedByKey = new Map(plan.toCreate.map((item) => [item.draftItemKey, item] as const));
    const hasEdits = input.selection.some(
      (choice) =>
        choice.title !== undefined ||
        choice.description !== undefined ||
        choice.acceptanceCriteria !== undefined ||
        choice.edgeCases !== undefined ||
        choice.openQuestions !== undefined ||
        choice.priority !== undefined ||
        choice.type !== undefined,
    );

    let targetDraftId = draftIdSchema.parse(latest.id);
    let targetVersion = latest.version;
    if (hasEdits) {
      const updatedProposed: MeetingDraftTicket[] = parsedDraft.proposedTickets.map((item) => {
        const planned = plannedByKey.get(item.draftItemKey);
        if (planned === undefined) {
          return item;
        }
        return {
          ...item,
          title: planned.title,
          description: planned.description,
          acceptanceCriteria: [...planned.acceptanceCriteria],
          edgeCases: [...planned.edgeCases],
          openQuestions: [...planned.openQuestions],
          priority: planned.priority,
          type: planned.type,
        };
      });
      const editedRow = await tx.refineDraft.create({
        data: {
          organizationId: scope.organizationId,
          projectId,
          taskId: task.id,
          version: latest.version + 1,
          source: "member",
          editedByMemberId: scope.memberId,
          description: parsedDraft.description,
          acceptanceCriteria: [...parsedDraft.acceptanceCriteria],
          edgeCases: [...parsedDraft.edgeCases],
          openQuestions: [...parsedDraft.openQuestions],
          subTickets: parsedDraft.subTickets.map((s) => ({ title: s.title, description: s.description })),
          proposedTickets: updatedProposed.map((item) => ({
            draftItemKey: item.draftItemKey,
            title: item.title,
            description: item.description,
            acceptanceCriteria: [...item.acceptanceCriteria],
            edgeCases: [...item.edgeCases],
            openQuestions: [...item.openQuestions],
            sourceActionItem: item.sourceActionItem,
            ...(item.suggestedAssigneeEmail === undefined ? {} : { suggestedAssigneeEmail: item.suggestedAssigneeEmail }),
            ...(item.priority === undefined ? {} : { priority: item.priority }),
            ...(item.type === undefined ? {} : { type: item.type }),
          })),
        },
        select: { id: true, version: true },
      });
      targetDraftId = draftIdSchema.parse(editedRow.id);
      targetVersion = editedRow.version;
    }

    await deps.jobs.enqueueInTx(tx, "draft.apply-meeting", {
      organizationId: scope.organizationId,
      projectId,
      meetingNoteId,
      taskId: input.taskId,
      draftId: targetDraftId,
      version: targetVersion,
      memberId: scope.memberId,
      items: plan.toCreate.map((item) => ({
        draftItemKey: item.draftItemKey,
        boardId: item.boardId,
        assigneeMemberId: item.assigneeMemberId,
        priority: item.priority,
        type: item.type,
      })),
    });

    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId,
      entity: "task",
      entityId: input.taskId,
    });

    return {
      ok: true,
      draftId: targetDraftId,
      version: targetVersion,
      queuedCount: plan.toCreate.length,
      skippedAlreadyCreated: plan.skippedAlreadyCreated,
    };
  });

export type ApplyMeetingDraftResult = {
  readonly created: readonly {
    readonly draftItemKey: DraftItemKey;
    readonly boardId: BoardId;
    readonly externalTicketId: ExternalTicketId;
    readonly ticketKey: TicketKey;
    readonly ticketUrl: string;
    readonly assigned: boolean;
  }[];
  readonly skipped: readonly DraftItemKey[];
  readonly failed: readonly { readonly draftItemKey: DraftItemKey; readonly code: string }[];
};

const priorityFieldWriteOf = (
  boardStatusMap: unknown,
  priority: MeetingDraftPriority | null,
): TicketFieldWrite | null => {
  if (priority === null) {
    return null;
  }
  const mapping = parseBoardMapping(boardStatusMap);
  if (mapping?.priorityField !== undefined) {
    const option = Object.entries(mapping.priorityField.options).find(([, level]) => level === priority)?.[0] ?? null;
    if (option !== null) {
      return { name: mapping.priorityField.name, type: "single_select", value: option };
    }
  }
  return { name: "Priority", type: "single_select", value: PRIORITY_NAMES[priority] };
};

/**
 * Executes `draft.apply-meeting`: creates each selected ticket across Linear, Jira, or GitHub
 * Issues idempotently, assigns confirmed assignees via `mentionFor` + `assignTicket`, upserts
 * `MeetingDraftTicket` & `MeetingNoteTicketLink` (`linkSource: "draft_created"`), audits
 * `meeting.draft_tickets_created`, and moves the refine task to `done` when all items succeed.
 */
export const applyMeetingDraftTickets = async (
  deps: ApplyMeetingDraftDeps,
  payload: JobPayload<"draft.apply-meeting">,
  options: { readonly retryCount?: number } = {},
): Promise<ApplyMeetingDraftResult> => {
  const organizationId = organizationIdSchema.parse(payload.organizationId);
  const projectId = projectIdSchema.parse(payload.projectId);
  const meetingNoteId = meetingNoteIdSchema.parse(payload.meetingNoteId);
  const taskId = taskIdSchema.parse(payload.taskId);
  const draftId = draftIdSchema.parse(payload.draftId);
  const logger = deps.logger.child({
    organizationId,
    projectId,
    meetingNoteId,
    taskId,
    draftId,
    ...(payload.version === undefined ? {} : { version: payload.version }),
  });

  const [draftRow, meetingNote] = await Promise.all([
    deps.db.refineDraft.findFirst({
      where: {
        id: draftId,
        organizationId,
        projectId,
        taskId,
        ...(payload.version === undefined ? {} : { version: payload.version }),
      },
    }),
    deps.db.meetingNote.findFirst({
      where: { id: meetingNoteId, organizationId, projectId },
      select: { id: true, title: true },
    }),
  ]);
  if (draftRow === null || meetingNote === null) {
    logger.warn("meetings.draft-apply-skipped", { reason: draftRow === null ? "no-draft" : "no-meeting-note" });
    return { created: [], skipped: [], failed: [] };
  }
  const parsedDraft = draftOfRow(draftRow);
  const proposedTickets = parsedDraft?.proposedTickets ?? [];
  const proposedByKey = new Map(proposedTickets.map((item) => [item.draftItemKey, item] as const));

  const retried = (options.retryCount ?? 0) > 0 || draftRow.applyFailedAt !== null;
  const since = deps.clock.now() - LOOKBACK_MS;
  const noteUrl = meetingNoteUrlOf(deps.publicUrl, projectId, meetingNoteId);

  const created: {
    readonly draftItemKey: DraftItemKey;
    readonly boardId: BoardId;
    readonly externalTicketId: ExternalTicketId;
    readonly ticketKey: TicketKey;
    readonly ticketUrl: string;
    readonly assigned: boolean;
  }[] = [];
  const skipped: DraftItemKey[] = [];
  const failed: { readonly draftItemKey: DraftItemKey; readonly code: string }[] = [];

  for (const item of payload.items) {
    const existing = await deps.db.meetingDraftTicket.findUnique({
      where: { meetingNoteId_draftItemKey: { meetingNoteId, draftItemKey: item.draftItemKey } },
      select: { externalTicketId: true },
    });
    if (existing !== null && existing.externalTicketId !== null) {
      skipped.push(item.draftItemKey);
      continue;
    }

    const draftItem = proposedByKey.get(item.draftItemKey);
    if (draftItem === undefined) {
      failed.push({ draftItemKey: item.draftItemKey, code: "missing-draft-item" });
      continue;
    }

    const board = await deps.db.board.findFirst({
      where: { id: item.boardId, organizationId, projectId, detachedAt: null },
      include: { connection: { select: { id: true, kind: true } } },
    });
    if (board === null) {
      failed.push({ draftItemKey: item.draftItemKey, code: "board-not-found" });
      continue;
    }

    const lookup = await deps.trackers.forConnection(organizationId, connectionIdSchema.parse(board.connectionId));
    if (!lookup.ok) {
      failed.push({ draftItemKey: item.draftItemKey, code: lookup.reason });
      continue;
    }

    const tracker = lookup.value.tracker;
    const caps = tracker.capabilities;
    const boardRef = boardRefOf(board);
    const marker = meetingDraftTicketMarker(meetingNoteId, item.draftItemKey);
    const baseDescription = meetingDraftItemAsDescription(
      {
        description: draftItem.description,
        acceptanceCriteria: draftItem.acceptanceCriteria,
        edgeCases: draftItem.edgeCases,
        openQuestions: draftItem.openQuestions,
        sourceActionItem: draftItem.sourceActionItem,
      },
      {
        acceptanceCriteriaField: caps.ticketFields.acceptanceCriteria,
        meetingNoteUrl: noteUrl,
        meetingTitle: meetingNote.title,
      },
    );
    const descriptionWithMarker = `${baseDescription}\n\n${marker}`;

    const priority = item.priority !== undefined ? item.priority : (draftItem.priority ?? null);
    const rawType = item.type !== undefined ? item.type : (draftItem.type ?? null);
    const ticketType = caps.ticketTypes && rawType !== null && rawType.trim() !== "" ? rawType.trim() : null;
    const priorityWrite = priorityFieldWriteOf(board.statusMap, priority);

    let made: Ticket | null = null;
    try {
      if (retried) {
        made = await findMade(tracker, boardRef, marker, since);
      }
      if (made === null) {
        const result = await tracker.createTicket(boardRef, {
          title: draftItem.title,
          description: descriptionWithMarker,
          ...(ticketType === null ? {} : { type: ticketType }),
          ...(priorityWrite === null ? {} : { fields: [priorityWrite] }),
        });
        if (!result.ok) {
          failed.push({ draftItemKey: item.draftItemKey, code: result.error.code });
          continue;
        }
        made = result.value;
      }
    } catch {
      failed.push({ draftItemKey: item.draftItemKey, code: "tracker-error" });
      continue;
    }

    const ticketRef = { externalId: externalTicketIdSchema.parse(made.externalId) };
    // Best-effort assignment when a confirmed assignee member was chosen and the adapter supports `assign`.
    let assigned = false;
    const assigneeMemberId = item.assigneeMemberId ?? null;
    if (assigneeMemberId !== null && caps.assign) {
      const member = await deps.db.member.findFirst({
        where: { id: assigneeMemberId, organizationId },
        select: { user: { select: { email: true, githubUserId: true, githubLogin: true } } },
      });
      if (member !== null) {
        const identities = driverIdentity({
          email: member.user.email,
          githubUserId: member.user.githubUserId,
          githubLogin: member.user.githubLogin,
        });
        const matched = await tracker.mentionFor(boardRef, identities);
        if (matched.ok && matched.value !== null) {
          const assignRes = await tracker.assignTicket(boardRef, ticketRef, {
            add: [matched.value],
            replace: true,
          });
          if (assignRes.ok) {
            const firstOutcome = assignRes.value.outcomes[0]?.outcome;
            assigned = firstOutcome === "added" || firstOutcome === "already";
          }
        }
      }
    }

    // Record `MeetingDraftTicket` + upsert cached `Ticket` + back-link `MeetingNoteTicketLink` (`draft_created`).
    const nowDate = new Date(deps.clock.now());
    const ticketKey = ticketKeySchema.parse(made.key);
    const externalTicketId = externalTicketIdSchema.parse(made.externalId);
    await deps.db.$transaction(async (tx) => {
      await tx.meetingDraftTicket.upsert({
        where: { meetingNoteId_draftItemKey: { meetingNoteId, draftItemKey: item.draftItemKey } },
        create: {
          organizationId,
          projectId,
          meetingNoteId,
          refineTaskId: taskId,
          draftId,
          draftItemKey: item.draftItemKey,
          boardId: board.id,
          externalTicketId,
          ticketKey,
          ticketUrl: made.url,
        },
        update: {
          refineTaskId: taskId,
          draftId,
          boardId: board.id,
          externalTicketId,
          ticketKey,
          ticketUrl: made.url,
        },
      });

      const cachedTicket = await tx.ticket.upsert({
        where: { boardId_externalId: { boardId: board.id, externalId: externalTicketId } },
        create: {
          organizationId,
          projectId,
          boardId: board.id,
          connectionId: board.connectionId,
          externalId: externalTicketId,
          key: ticketKey,
          title: made.title,
          description: made.description,
          url: made.url,
          statusId: made.status.id,
          statusName: made.status.name,
          priority: made.priority ?? priority,
          trackerUpdatedAt: nowDate,
        },
        update: {
          key: ticketKey,
          title: made.title,
          url: made.url,
          trackerUpdatedAt: nowDate,
        },
        select: { id: true },
      });

      await tx.meetingNoteTicketLink.upsert({
        where: { meetingNoteId_ticketId: { meetingNoteId, ticketId: cachedTicket.id } },
        create: {
          organizationId,
          projectId,
          meetingNoteId,
          ticketId: cachedTicket.id,
          linkSource: "draft_created",
          createdByMemberId: payload.memberId,
        },
        update: {},
      });
    });

    created.push({
      draftItemKey: item.draftItemKey,
      boardId: item.boardId,
      externalTicketId,
      ticketKey,
      ticketUrl: made.url,
      assigned,
    });
  }

  const now = deps.clock.now();
  const at = new Date(now);
  await deps.db.$transaction(async (tx) => {
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId,
      actor: { kind: "member", id: payload.memberId },
      action: meetingAuditActions.draftTicketsCreated,
      entity: "task",
      entityId: taskId,
      data: meetingDraftTicketsCreatedAuditData({
        meetingNoteId,
        taskId,
        createdCount: created.length,
        skippedCount: skipped.length,
        failedCount: failed.length,
      }),
    });

    if (failed.length === 0) {
      await tx.refineDraft.update({
        where: { id: draftId },
        data: {
          appliedAt: draftRow.appliedAt ?? at,
          appliedByMemberId: payload.memberId,
          applyFailedAt: null,
          applyFailedPart: null,
        },
      });
      await resolveNeedsYouItemsInTx(
        { jobs: deps.jobs },
        tx,
        { taskId, reason: "draft_ready" },
        { state: "answered", at, byMemberId: payload.memberId },
      );
      const taskRow = await tx.task.findUnique({ where: { id: taskId } });
      if (taskRow !== null && taskRow.state !== "done") {
        await moveTaskInTx({ tx, notices: deps.notices, jobs: deps.jobs }, mapTask(taskRow), {
          type: "draft_accepted",
        });
      }
      await tx.task.update({ where: { id: taskId }, data: { lastPersonActionAt: at } });
    } else {
      await tx.refineDraft.update({
        where: { id: draftId },
        data: {
          applyFailedAt: at,
          applyFailedPart: "sub_tickets",
        },
      });
    }

    await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: taskId });
  });

  logger.info("meetings.draft-tickets-created", {
    created: created.length,
    skipped: skipped.length,
    failed: failed.length,
  });

  if (failed.length > 0) {
    throw new Error(`creating ${String(failed.length)} meeting draft ticket(s) failed (${failed.map((f) => f.code).join(", ")})`);
  }

  return { created, skipped, failed };
};

export const draftApplyMeetingHandler =
  (deps: ApplyMeetingDraftDeps): JobHandler<"draft.apply-meeting"> =>
  async (context) => {
    await applyMeetingDraftTickets(deps, context.payload, { retryCount: context.retryCount });
  };
