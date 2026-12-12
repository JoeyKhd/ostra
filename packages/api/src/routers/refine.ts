import {
  draftOfRow,
  driverIdentity,
  matchAssigneeByEmail,
  planMeetingDraftCreation,
} from "@ostra/domain";
import type {
  ExistingMeetingDraftTicket,
  MeetingDraftSelectionItem,
  ProjectBoardForDraft,
  ProjectMemberForAssigneeMatch,
  TrackerKind,
} from "@ostra/domain";
import {
  boardIdSchema,
  connectionIdSchema,
  draftIdSchema,
  draftItemKeySchema,
  externalTicketIdSchema,
  meetingDraftPrioritySchema,
  meetingNoteIdSchema,
  memberIdSchema,
  projectIdSchema,
  runnerLimits,
  taskIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type { DraftItemKey, OrganizationId, ProjectId } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { highestRole } from "../auth/roles.ts";
import type { ApiDeps } from "../trpc/context.ts";
import { router, taskProcedure } from "../trpc/init.ts";

// Milestone 17, ticket 09 (F-183/c4, F-183/c5; ADR 0028, ADR 0077, ADR 0080, spec section 5.6):
// Multi-ticket review and idempotent ticket creation for meeting-sourced refine tasks
// (`kind: "refine"`, `source: "meeting_note"`). Validates per-item selection, board membership
// across Linear, Jira and GitHub Issues, optional priority/type, and confirmed assignees
// (pre-matched from Gemini `PersonProperties.email`), records pending `MeetingDraftTicket` rows
// under the task lock, and enqueues `draft.apply-meeting` with IDs only (never note text or emails).

const draftItemLineSchema = z.string().trim().min(1).max(runnerLimits.draftItemMaxChars);

const applyMeetingDraftItemSchema = z.strictObject({
  draftItemKey: draftItemKeySchema,
  selected: z.boolean().default(true),
  boardId: boardIdSchema,
  title: z.string().trim().min(1).max(runnerLimits.meetingDraftTicketTitleMaxChars).optional(),
  description: z.string().max(runnerLimits.meetingDraftTicketDescriptionMaxBytes).optional(),
  acceptanceCriteria: z.array(draftItemLineSchema).max(runnerLimits.draftAcceptanceCriteriaMax).optional(),
  edgeCases: z.array(draftItemLineSchema).max(runnerLimits.draftEdgeCasesMax).optional(),
  openQuestions: z.array(draftItemLineSchema).max(runnerLimits.draftOpenQuestionsMax).optional(),
  priority: meetingDraftPrioritySchema.nullable().optional(),
  type: z.string().trim().min(1).max(runnerLimits.meetingDraftTypeMaxChars).nullable().optional(),
  assigneeMemberId: memberIdSchema.nullable().optional(),
  assigneeTrackerUserId: z.string().trim().min(1).max(200).nullable().optional(),
});

const applyMeetingDraftInputSchema = z.strictObject({
  taskId: taskIdSchema,
  draftId: draftIdSchema,
  items: z.array(applyMeetingDraftItemSchema).min(1).max(runnerLimits.meetingDraftTicketsMax),
});

const isTrackerKind = (kind: string): kind is TrackerKind =>
  kind === "linear" || kind === "jira" || kind === "github_issues";

/** Loads members who can open `projectId`, with verified email and GitHub login for assignee pre-matching. */
const loadProjectMembersForMatch = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  projectId: ProjectId,
  boards: readonly { readonly boardId: string; readonly externalId: string; readonly connectionId: string; readonly trackerKind: TrackerKind }[],
  suggestedEmails: readonly string[],
): Promise<readonly ProjectMemberForAssigneeMatch[]> => {
  const project = await deps.db.project.findFirstOrThrow({
    where: { id: projectId, organizationId },
    select: { access: true },
  });

  const members =
    project.access === "open"
      ? await deps.db.member.findMany({
          where: { organizationId, state: "active" },
          select: { id: true, user: { select: { email: true, name: true, githubLogin: true } } },
        })
      : (
          await deps.db.member.findMany({
            where: { organizationId, state: "active" },
            select: {
              id: true,
              role: true,
              projectMemberships: { where: { projectId }, select: { id: true } },
              user: { select: { email: true, name: true, githubLogin: true } },
            },
          })
        ).filter((m) => highestRole(m.role) === "admin" || m.projectMemberships.length > 0);

  const wantedEmails = new Set(suggestedEmails.map((email) => email.trim().toLowerCase()).filter((e) => e !== ""));
  const trackerUsersByEmail = new Map<string, Partial<Record<TrackerKind, string | null>>>();

  // Best-effort tracker user lookup via `mentionFor` for Linear/Jira boards on suggested emails.
  if (wantedEmails.size > 0) {
    const uniqueBoards: { readonly boardId: string; readonly externalId: string; readonly connectionId: string; readonly trackerKind: TrackerKind }[] = [];
    const checkedBoards = new Set<string>();
    for (const board of boards) {
      if (board.trackerKind === "github_issues") {
        continue;
      }
      const dedupeKey = `${board.connectionId}:${board.externalId}`;
      if (checkedBoards.has(dedupeKey)) continue;
      checkedBoards.add(dedupeKey);
      uniqueBoards.push(board);
    }

    const uniqueConnectionIds = [...new Set(uniqueBoards.map((board) => board.connectionId))];
    const trackerEntries = await Promise.all(
      uniqueConnectionIds.map(async (connectionId) => {
        const lookup = await deps.trackers.forConnection(organizationId, connectionIdSchema.parse(connectionId));
        return [connectionId, lookup.ok ? lookup.tracker.tracker : null] as const;
      }),
    );
    const trackerByConnection = new Map(trackerEntries);

    const emails = [...wantedEmails];
    const matches = await Promise.all(
      uniqueBoards.flatMap((board) => {
        const tracker = trackerByConnection.get(board.connectionId);
        if (tracker === null || tracker === undefined) {
          return [];
        }
        return emails.map(async (email) => {
          try {
            const match = await tracker.mentionFor(
              { externalId: board.externalId },
              driverIdentity({ email, githubUserId: null, githubLogin: null }),
            );
            if (match.ok && match.value !== null) {
              return { email, trackerKind: board.trackerKind, userId: match.value.userId } as const;
            }
          } catch {
            // Best-effort pre-match: never block draft review on a tracker lookup failure.
          }
          return null;
        });
      }),
    );

    for (const match of matches) {
      if (match === null) continue;
      const existing = trackerUsersByEmail.get(match.email) ?? {};
      if (existing[match.trackerKind] === undefined) {
        trackerUsersByEmail.set(match.email, { ...existing, [match.trackerKind]: match.userId });
      }
    }
  }

  return members.map((member): ProjectMemberForAssigneeMatch => {
    const email = member.user.email.trim().toLowerCase();
    const trackerMap = trackerUsersByEmail.get(email);
    return {
      memberId: memberIdSchema.parse(member.id),
      email,
      displayName: member.user.name,
      githubLogin: member.user.githubLogin,
      ...(trackerMap === undefined ? {} : { trackerUserIdByKind: trackerMap }),
    };
  });
};

const loadProjectBoards = async (deps: ApiDeps, organizationId: OrganizationId, projectId: ProjectId) => {
  const rows = await deps.db.board.findMany({
    where: { organizationId, projectId, detachedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      key: true,
      externalId: true,
      connectionId: true,
      connection: { select: { kind: true, state: true } },
    },
  });
  return rows.flatMap((row) =>
    isTrackerKind(row.connection.kind)
      ? [
          {
            boardId: boardIdSchema.parse(row.id),
            name: row.name,
            key: row.key,
            externalId: row.externalId,
            connectionId: row.connectionId,
            trackerKind: row.connection.kind,
            attached: row.connection.state !== "revoked",
          },
        ]
      : [],
  );
};

export const refineRouter = router({
  /**
   * Loads the meeting refine review view: source `MeetingNote` summary, proposed tickets,
   * pre-matched assignees per item, already-created `MeetingDraftTicket` records, attached boards
   * across Linear/Jira/GitHub Issues, and project members (F-183/c4).
   */
  meetingDraft: taskProcedure(
    "read",
    z.strictObject({
      taskId: taskIdSchema,
      version: z.number().int().positive().nullable().optional(),
    }),
  ).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const task = await db.task.findFirst({
      where: { id: ctx.task.taskId, organizationId },
      select: {
        id: true,
        projectId: true,
        kind: true,
        source: true,
        state: true,
        title: true,
        boardId: true,
        meetingNoteId: true,
      },
    });
    if (task?.kind !== "refine" || task.source !== "meeting_note" || task.meetingNoteId === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting refine task." });
    }

    const projectId = projectIdSchema.parse(task.projectId);
    const meetingNoteId = meetingNoteIdSchema.parse(task.meetingNoteId);

    const [meetingNote, versionSummaries, existingDraftTickets, boards] = await Promise.all([
      db.meetingNote.findFirst({
        where: { id: meetingNoteId, organizationId, projectId },
        select: { id: true, title: true, meetingStartedAt: true, attendanceTrust: true, googleDocUrl: true, sourceKind: true },
      }),
      db.refineDraft.findMany({
        where: { taskId: task.id, organizationId },
        orderBy: { version: "asc" },
        select: {
          id: true,
          version: true,
          source: true,
          createdAt: true,
        },
      }),
      db.meetingDraftTicket.findMany({
        where: { organizationId, projectId, meetingNoteId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      loadProjectBoards(ctx.deps, organizationId, projectId),
    ]);

    const chosenSummary =
      input.version === undefined || input.version === null
        ? (versionSummaries.at(-1) ?? null)
        : (versionSummaries.find((row) => row.version === input.version) ?? null);
    if (input.version !== undefined && input.version !== null && chosenSummary === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such draft version." });
    }

    const chosen =
      chosenSummary === null
        ? null
        : await db.refineDraft.findFirst({
            where: { id: chosenSummary.id, taskId: task.id, organizationId },
            select: {
              id: true,
              version: true,
              source: true,
              description: true,
              acceptanceCriteria: true,
              edgeCases: true,
              openQuestions: true,
              subTickets: true,
              proposedTickets: true,
              createdAt: true,
            },
          });

    const parsedDraft = chosen === null ? null : draftOfRow(chosen);
    const proposedTickets = parsedDraft?.proposedTickets ?? [];
    const suggestedEmails = proposedTickets.flatMap((item) =>
      item.suggestedAssigneeEmail !== undefined && item.suggestedAssigneeEmail !== null ? [item.suggestedAssigneeEmail] : [],
    );

    const members = await loadProjectMembersForMatch(ctx.deps, organizationId, projectId, boards, suggestedEmails);
    const defaultBoard =
      (task.boardId !== null ? boards.find((b) => b.boardId === task.boardId) : undefined) ??
      boards.find((b) => b.attached) ??
      null;

    const createdByKey = new Map(
      existingDraftTickets.map((row) => [
        draftItemKeySchema.parse(row.draftItemKey),
        {
          draftItemKey: draftItemKeySchema.parse(row.draftItemKey),
          boardId: boardIdSchema.parse(row.boardId),
          externalTicketId: row.externalTicketId === null ? null : externalTicketIdSchema.parse(row.externalTicketId),
          ticketKey: row.ticketKey === null ? null : ticketKeySchema.parse(row.ticketKey),
          ticketUrl: row.ticketUrl,
        },
      ] as const),
    );

    return {
      taskId: ctx.task.taskId,
      projectId,
      state: task.state,
      done: task.state === "done",
      defaultBoardId: defaultBoard?.boardId ?? null,
      meetingNote:
        meetingNote === null
          ? null
          : {
              id: meetingNoteId,
              title: meetingNote.title,
              meetingStartedAt: meetingNote.meetingStartedAt?.getTime() ?? null,
              attendanceTrust: meetingNote.attendanceTrust,
              sourceKind: meetingNote.sourceKind,
              googleDocUrl: meetingNote.googleDocUrl,
            },
      draft:
        chosen === null
          ? null
          : {
              draftId: draftIdSchema.parse(chosen.id),
              version: chosen.version,
              source: chosen.source,
              description: chosen.description,
              createdAt: chosen.createdAt.getTime(),
              items: proposedTickets.map((item) => {
                const preMatch = matchAssigneeByEmail(
                  item.suggestedAssigneeEmail,
                  members,
                  defaultBoard?.trackerKind,
                );
                const existing = createdByKey.get(item.draftItemKey) ?? null;
                return {
                  ...item,
                  suggestedAssigneeEmail: item.suggestedAssigneeEmail ?? null,
                  priority: item.priority ?? null,
                  type: item.type ?? null,
                  preMatchedAssignee: preMatch,
                  createdTicket:
                    existing?.externalTicketId !== null && existing !== null
                      ? {
                          boardId: existing.boardId,
                          externalTicketId: existing.externalTicketId,
                          ticketKey: existing.ticketKey,
                          ticketUrl: existing.ticketUrl,
                        }
                      : null,
                };
              }),
            },
      boards: boards.map((board) => ({
        boardId: board.boardId,
        name: board.name,
        key: board.key,
        trackerKind: board.trackerKind,
        attached: board.attached,
      })),
      members: members.map((member) => ({
        memberId: member.memberId,
        displayName: member.displayName ?? null,
        email: ctx.scope.role === "admin" ? member.email : null,
        githubLogin: member.githubLogin ?? null,
      })),
    };
  }),

  /**
   * Validates selected meeting draft items, per-item boards (Linear, Jira or GitHub Issues),
   * optional edits, priority/type, and confirmed assignees (pre-matched from `suggestedAssigneeEmail`),
   * records pending `MeetingDraftTicket` rows idempotently (skipping already-created items), and
   * enqueues `draft.apply-meeting` (F-183/c4, F-183/c5).
   */
  applyMeetingDraft: taskProcedure("read", applyMeetingDraftInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const task = await db.task.findFirst({
      where: { id: ctx.task.taskId, organizationId },
      select: { id: true, projectId: true, kind: true, source: true, meetingNoteId: true },
    });
    if (task?.kind !== "refine" || task.source !== "meeting_note" || task.meetingNoteId === null) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This task is not a meeting-sourced refine task.",
      });
    }

    const projectId = projectIdSchema.parse(task.projectId);
    const meetingNoteId = meetingNoteIdSchema.parse(task.meetingNoteId);

    const draftRow = await db.refineDraft.findFirst({
      where: { id: input.draftId, taskId: task.id, organizationId, projectId },
    });
    if (draftRow === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such draft on this refine task." });
    }

    const parsedDraft = draftOfRow(draftRow);
    if (parsedDraft?.proposedTickets === undefined || parsedDraft.proposedTickets.length === 0) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This refine draft has no proposed meeting tickets.",
      });
    }

    const boards = await loadProjectBoards(ctx.deps, organizationId, projectId);
    const suggestedEmails = parsedDraft.proposedTickets.flatMap((item) =>
      item.suggestedAssigneeEmail !== undefined && item.suggestedAssigneeEmail !== null ? [item.suggestedAssigneeEmail] : [],
    );
    const members = await loadProjectMembersForMatch(ctx.deps, organizationId, projectId, boards, suggestedEmails);

    const projectBoardsForPlan: readonly ProjectBoardForDraft[] = boards.map((board) => ({
      boardId: board.boardId,
      trackerKind: board.trackerKind,
      attached: board.attached,
    }));

    const selections: readonly MeetingDraftSelectionItem[] = input.items.map((item) => ({
      draftItemKey: item.draftItemKey,
      selected: item.selected,
      boardId: item.boardId,
      ...(item.title === undefined ? {} : { title: item.title }),
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: item.acceptanceCriteria }),
      ...(item.edgeCases === undefined ? {} : { edgeCases: item.edgeCases }),
      ...(item.openQuestions === undefined ? {} : { openQuestions: item.openQuestions }),
      ...(item.priority === undefined ? {} : { priority: item.priority }),
      ...(item.type === undefined ? {} : { type: item.type }),
      ...(item.assigneeMemberId === undefined ? {} : { assigneeMemberId: item.assigneeMemberId }),
      ...(item.assigneeTrackerUserId === undefined ? {} : { assigneeTrackerUserId: item.assigneeTrackerUserId }),
    }));

    const result = await db.$transaction(async (tx) => {
      // Lock the task row so concurrent clicks or retries serialize cleanly.
      await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${task.id} AND "organizationId" = ${organizationId} FOR UPDATE`;

      const existingRows = await tx.meetingDraftTicket.findMany({
        where: { organizationId, projectId, meetingNoteId },
      });
      const existingDraftTickets: readonly ExistingMeetingDraftTicket[] = existingRows.map((row) => ({
        draftItemKey: draftItemKeySchema.parse(row.draftItemKey),
        boardId: boardIdSchema.parse(row.boardId),
        externalTicketId: row.externalTicketId === null ? null : externalTicketIdSchema.parse(row.externalTicketId),
        ticketKey: row.ticketKey === null ? null : ticketKeySchema.parse(row.ticketKey),
        ticketUrl: row.ticketUrl,
      }));

      const plan = planMeetingDraftCreation(parsedDraft, selections, existingDraftTickets, projectBoardsForPlan, members);
      if (!plan.ok) {
        const firstError = plan.errors[0];
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: firstError?.message ?? "Invalid meeting draft ticket selection.",
        });
      }

      // Persist member edits onto the draft's `proposedTickets` when creating items so core's
      // `draft.apply-meeting` job reads the member's reviewed fields by `(draftId, draftItemKey)`
      // without placing any untrusted text in the job payload.
      let effectiveDraftId = input.draftId;
      if (plan.toCreate.length > 0) {
        const editedByKey = new Map<DraftItemKey, (typeof plan.toCreate)[number]>(
          plan.toCreate.map((item) => [item.draftItemKey, item] as const),
        );
        const mergedProposedTickets = (parsedDraft.proposedTickets ?? []).map((baseItem) => {
          const edited = editedByKey.get(baseItem.draftItemKey);
          if (edited === undefined) {
            return baseItem;
          }
          return {
            ...baseItem,
            title: edited.title,
            description: edited.description,
            acceptanceCriteria: [...edited.acceptanceCriteria],
            edgeCases: [...edited.edgeCases],
            openQuestions: [...edited.openQuestions],
            priority: edited.priority,
            type: edited.type,
          };
        });

        const hasEdits = JSON.stringify(mergedProposedTickets) !== JSON.stringify(parsedDraft.proposedTickets);
        if (hasEdits) {
          const latest = await tx.refineDraft.findFirst({
            where: { taskId: task.id, organizationId },
            orderBy: { version: "desc" },
            select: { version: true },
          });
          const createdDraft = await tx.refineDraft.create({
            data: {
              organizationId,
              projectId,
              taskId: task.id,
              version: (latest?.version ?? draftRow.version) + 1,
              description: parsedDraft.description,
              acceptanceCriteria: [...parsedDraft.acceptanceCriteria],
              edgeCases: [...parsedDraft.edgeCases],
              openQuestions: [...parsedDraft.openQuestions],
              subTickets: parsedDraft.subTickets.map((sub) => ({ title: sub.title, description: sub.description })),
              proposedTickets: mergedProposedTickets.map((item) => ({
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
              source: "member",
              editedByMemberId: ctx.scope.memberId,
            },
            select: { id: true },
          });
          effectiveDraftId = draftIdSchema.parse(createdDraft.id);
        }

        // Upsert pending `MeetingDraftTicket` rows idempotently (never overwriting an already-created ticket).
        for (const item of plan.toCreate) {
          const existing = existingRows.find((row) => row.draftItemKey === item.draftItemKey);
          if (existing === undefined) {
            await tx.meetingDraftTicket.create({
              data: {
                organizationId,
                projectId,
                meetingNoteId,
                refineTaskId: task.id,
                draftId: effectiveDraftId,
                draftItemKey: item.draftItemKey,
                boardId: item.boardId,
              },
            });
          } else if (existing.externalTicketId === null) {
            await tx.meetingDraftTicket.update({
              where: { id: existing.id },
              data: {
                refineTaskId: task.id,
                draftId: effectiveDraftId,
                boardId: item.boardId,
              },
            });
          }
        }

        await ports.jobs.enqueueInTx(tx, "draft.apply-meeting", {
          organizationId,
          projectId,
          taskId: ctx.task.taskId,
          meetingNoteId,
          draftId: effectiveDraftId,
          memberId: ctx.scope.memberId,
          items: plan.toCreate.map((item) => ({
            draftItemKey: item.draftItemKey,
            boardId: item.boardId,
            assigneeMemberId: item.assigneeMemberId,
            assigneeTrackerUserId: item.assigneeTrackerUserId,
          })),
        });

        await ports.notices.emitInTx(tx, {
          organizationId,
          projectId,
          entity: "task",
          entityId: ctx.task.taskId,
        });
      }

      return {
        effectiveDraftId,
        plan,
      };
    });

    logger.info("meetings.draft_apply_enqueued", {
      organizationId,
      projectId,
      taskId: ctx.task.taskId,
      meetingNoteId,
      draftId: result.effectiveDraftId,
      toCreateCount: result.plan.toCreate.length,
      skippedAlreadyCreatedCount: result.plan.skippedAlreadyCreated.length,
      skippedUnselectedCount: result.plan.skippedUnselected.length,
    });

    return {
      taskId: ctx.task.taskId,
      draftId: result.effectiveDraftId,
      meetingNoteId,
      enqueued: result.plan.toCreate.length > 0,
      toCreate: result.plan.toCreate.map((item) => ({
        draftItemKey: item.draftItemKey,
        boardId: item.boardId,
        trackerKind: item.trackerKind,
        assigneeMemberId: item.assigneeMemberId,
        assigneeTrackerUserId: item.assigneeTrackerUserId,
        matchedAssignee: item.matchedAssignee,
      })),
      skippedAlreadyCreated: result.plan.skippedAlreadyCreated,
      skippedUnselected: result.plan.skippedUnselected,
    };
  }),
});
