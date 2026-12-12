import { createHash, randomUUID } from "node:crypto";

import type { DbOrTx } from "@ostra/db";
import { Prisma } from "@ostra/db";
import {
  checkProjectRepos,
  extractGoogleDocIdFromInput,
  getChangesStartPageToken,
  getConferenceRecord,
  getGoogleDriveFileMetadata,
  GOOGLE_MIME_FOLDER,
  listConferenceRecords,
  meetingAuditActions,
  meetingDecisionStatuses,
  meetingFileSlug,
  meetingNoteLinkAuditData,
  meetingParticipantSnapshotSchema,
  meetingRefinePrompt,
  meetingSourceAuditData,
  normalizeConferenceRecordName,
  normalizeMeetCode,
  organizationSecretValues,
  renderMeetingNoteForAgent,
  scanMemoryText,
  secretScanMessage,
  startTask,
} from "@ostra/domain";
import type { MeetingActionItem, MeetingDecision, MeetingParticipantSnapshot } from "@ostra/domain";
import {
  agentProfileIdSchema,
  boardIdSchema,
  draftItemKeySchema,
  externalTicketIdSchema,
  libraryItemIdSchema,
  meetingAttendanceTrustSchema,
  meetingNoteIdSchema,
  meetingNoteSourceKindSchema,
  meetingSourceIdSchema,
  memoryNoteBodySchema,
  memoryNoteTitleSchema,
  projectIdSchema,
  proposalIdSchema,
  taskIdSchema,
  ticketIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type {
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  OrganizationId,
  ProjectId,
  TaskId,
  TicketId,
} from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import {
  googleOutboundDepsOf,
  ingestConferenceRecord,
  ingestGoogleDocById,
  listProjectGoogleConnections,
  mapGoogleApiErrorToTrpc,
  normalizeDriveFolderId,
  readMeetingBlobMarkdown,
  requireProjectTicket,
  resolveGoogleAccessToken,
  resolveGoogleConnectionForProject,
  storeMeetingTextBlobInTx,
} from "../services/google-meetings.ts";
import { projectProcedure, router, unwrap } from "../trpc/init.ts";

// Milestone 17, ticket 09 (F-180, F-181, F-182, F-183; ADR 0080, spec section 5.6):
// Project-scoped Google Meet sources (Drive folders + recurring Meet spaces, project admin only),
// project meeting settings (auto-drafting + default board/profile, project admin only), meeting
// notes listing/search/detail/manual import/recent picker, task & ticket link management, meeting
// refine start, and aligned-decision memory proposals (F-111). Every procedure enforces
// organization + restricted-project isolation (F-087); zero Google tokens leave the API and zero
// meeting text, titles, transcripts, or emails reach log lines or audit entries.

// ---------- shared schemas & summaries for tasks/tickets/inbox ----------

export const meetingLinkSourceSchema = z.enum(["auto", "manual", "draft_created"]);
export const meetingTaskAttachViaSchema = z.enum(["ticket_start", "manual", "refine_source"]);

/** Summary of a linked meeting note for ticket sidebars and task "What the agent got" views. */
export const linkedMeetingNoteForTicketSchema = z.object({
  id: meetingNoteIdSchema,
  title: z.string(),
  meetingStartedAt: z.number().int().nullable(),
  attendanceTrust: meetingAttendanceTrustSchema,
  sourceKind: meetingNoteSourceKindSchema,
  linkSource: meetingLinkSourceSchema,
  linkedAt: z.number().int(),
});
export type LinkedMeetingNoteForTicket = z.infer<typeof linkedMeetingNoteForTicketSchema>;

export const linkedMeetingNoteForTaskSchema = z.object({
  id: meetingNoteIdSchema,
  title: z.string(),
  meetingStartedAt: z.number().int().nullable(),
  attendanceTrust: meetingAttendanceTrustSchema,
  sourceKind: meetingNoteSourceKindSchema,
  attachedVia: meetingTaskAttachViaSchema,
  attachedAt: z.number().int(),
});
export type LinkedMeetingNoteForTask = z.infer<typeof linkedMeetingNoteForTaskSchema>;

/**
 * Loads meeting notes attached to a task (direct `MeetingNoteTaskLink` plus any meeting notes linked
 * to the task's ticket via `MeetingNoteTicketLink`), strictly scoped to `(organizationId, projectId)`.
 */
export const loadLinkedMeetingNotesForTask = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId,
  taskId: TaskId,
): Promise<readonly LinkedMeetingNoteForTask[]> => {
  const [taskRow, taskLinks] = await Promise.all([
    db.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { ticketId: true },
    }),
    db.meetingNoteTaskLink.findMany({
      where: { organizationId, projectId, taskId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        attachedVia: true,
        createdAt: true,
        meetingNote: {
          select: { id: true, title: true, meetingStartedAt: true, attendanceTrust: true, sourceKind: true },
        },
      },
    }),
  ]);

  const byId = new Map<string, LinkedMeetingNoteForTask>();
  for (const row of taskLinks) {
    const id = meetingNoteIdSchema.parse(row.meetingNote.id);
    byId.set(id, {
      id,
      title: row.meetingNote.title,
      meetingStartedAt: row.meetingNote.meetingStartedAt?.getTime() ?? null,
      attendanceTrust: row.meetingNote.attendanceTrust,
      sourceKind: row.meetingNote.sourceKind,
      attachedVia: row.attachedVia,
      attachedAt: row.createdAt.getTime(),
    });
  }

  if (taskRow?.ticketId !== null && taskRow?.ticketId !== undefined) {
    const ticketLinks = await db.meetingNoteTicketLink.findMany({
      where: { organizationId, projectId, ticketId: taskRow.ticketId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        createdAt: true,
        meetingNote: {
          select: { id: true, title: true, meetingStartedAt: true, attendanceTrust: true, sourceKind: true },
        },
      },
    });
    for (const row of ticketLinks) {
      const id = meetingNoteIdSchema.parse(row.meetingNote.id);
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          title: row.meetingNote.title,
          meetingStartedAt: row.meetingNote.meetingStartedAt?.getTime() ?? null,
          attendanceTrust: row.meetingNote.attendanceTrust,
          sourceKind: row.meetingNote.sourceKind,
          attachedVia: "ticket_start",
          attachedAt: row.createdAt.getTime(),
        });
      }
    }
  }

  return [...byId.values()];
};

/** Loads meeting notes linked to a ticket, strictly scoped to `(organizationId, projectId)`. */
export const loadLinkedMeetingNotesForTicket = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId,
  ticketId: TicketId,
): Promise<readonly LinkedMeetingNoteForTicket[]> => {
  const rows = await db.meetingNoteTicketLink.findMany({
    where: { organizationId, projectId, ticketId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      linkSource: true,
      createdAt: true,
      meetingNote: {
        select: { id: true, title: true, meetingStartedAt: true, attendanceTrust: true, sourceKind: true },
      },
    },
  });
  return rows.map((row) => ({
    id: meetingNoteIdSchema.parse(row.meetingNote.id),
    title: row.meetingNote.title,
    meetingStartedAt: row.meetingNote.meetingStartedAt?.getTime() ?? null,
    attendanceTrust: row.meetingNote.attendanceTrust,
    sourceKind: row.meetingNote.sourceKind,
    linkSource: row.linkSource,
    linkedAt: row.createdAt.getTime(),
  }));
};

// ---------- JSON column parsers (tolerant of stored JSON shapes) ----------

const storedDecisionSchema = z.object({
  text: z.string(),
  status: z.enum(meetingDecisionStatuses).catch("unknown"),
});

const storedActionItemSchema = z.object({
  text: z.string(),
  assigneeName: z.string().nullable().optional(),
  assigneeEmail: z.string().nullable().optional(),
});

const parseStoredDecisions = (raw: unknown): readonly MeetingDecision[] => {
  const parsed = z.array(storedDecisionSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
};

const parseStoredActionItems = (raw: unknown): readonly MeetingActionItem[] => {
  const parsed = z.array(storedActionItemSchema).safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.map((item) => ({
    text: item.text,
    assigneeName: item.assigneeName ?? null,
    assigneeEmail: item.assigneeEmail ?? null,
  }));
};

const parseStoredParticipants = (raw: unknown): readonly MeetingParticipantSnapshot[] => {
  const parsed = z.array(meetingParticipantSnapshotSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
};

// ---------- cursor encoding for `meetings.notes.list` ----------

const noteCursorSchema = z.string().regex(/^\d{1,16}\.[0-9a-f-]{36}$/);

const encodeNoteCursor = (sortAt: Date, id: string): string =>
  Buffer.from(`${String(sortAt.getTime())}.${id}`).toString("base64url");

const decodeNoteCursor = (cursor: string): { readonly at: Date; readonly id: string } | null => {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  if (!noteCursorSchema.safeParse(text).success) return null;
  const [ms = "", id = ""] = text.split(".");
  return { at: new Date(Number(ms)), id };
};

const shortTaskKeyOf = (id: string, ticketKey: string | null): string => ticketKey ?? id.replaceAll("-", "").slice(-8);

// ---------- sources sub-router (project admin only) ----------

const sourceKindInputSchema = z.enum(["drive_folder", "meet_space"]);

const sourcesRouter = router({
  /** Lists linked Google Meet sources (Drive folders and recurring Meet codes) for a project (project admin). */
  list: projectProcedure("admin", z.strictObject({ projectId: projectIdSchema })).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const [rows, availableGoogleConnections] = await Promise.all([
      db.meetingSource.findMany({
        where: { organizationId, projectId: input.projectId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          googleConnection: { select: { id: true, name: true, healthState: true, removedAt: true } },
          _count: { select: { notes: true } },
        },
      }),
      listProjectGoogleConnections(db, organizationId, input.projectId),
    ]);

    return {
      sources: rows.map((row) => ({
        id: meetingSourceIdSchema.parse(row.id),
        projectId: projectIdSchema.parse(row.projectId),
        googleConnectionId: libraryItemIdSchema.parse(row.googleConnectionId),
        googleConnectionName: row.googleConnection.name,
        googleConnectionHealthState: row.googleConnection.removedAt !== null ? ("disconnected" as const) : row.googleConnection.healthState,
        kind: row.kind,
        externalId: row.externalId,
        label: row.label,
        enabled: row.enabled,
        hasPageToken: row.drivePageToken !== null,
        lastPolledAt: row.lastPolledAt?.getTime() ?? null,
        lastErrorCode: row.lastErrorCode,
        noteCount: row._count.notes,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      })),
      availableGoogleConnections: availableGoogleConnections.map((conn) => ({
        id: conn.id,
        name: conn.name,
        gallerySlug: conn.gallerySlug,
        healthState: conn.healthState,
        projectScope: conn.projectScope,
      })),
    };
  }),

  /**
   * Links a Drive folder or recurring Meet space (`abc-defg-hij`) to a single project (project admin).
   * Validates the Google connection belongs to the organization and is allowed for the project,
   * checks access against Google APIs, stores the initial Drive `startPageToken`, and audits `meeting.source_added`.
   */
  add: projectProcedure(
    "admin",
    z.strictObject({
      projectId: projectIdSchema,
      googleConnectionId: libraryItemIdSchema,
      kind: sourceKindInputSchema,
      externalIdOrUrl: z.string().trim().min(1).max(2048),
      label: z.string().trim().min(1).max(200),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports, settings, logger } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const connection = await resolveGoogleConnectionForProject(db, organizationId, input.projectId, input.googleConnectionId);

    let normalizedExternalId: string;
    switch (input.kind) {
      case "meet_space": {
        const code = normalizeMeetCode(input.externalIdOrUrl);
        if (code === null) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter a valid Google Meet code (like abc-defg-hij) or Meet link.",
          });
        }
        normalizedExternalId = code;
        break;
      }
      case "drive_folder": {
        const folderId = normalizeDriveFolderId(input.externalIdOrUrl);
        if (folderId === null) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Enter a valid Google Drive folder URL or folder ID.",
          });
        }
        normalizedExternalId = folderId;
        break;
      }
      default:
        return input.kind satisfies never;
    }

    const accessToken = await resolveGoogleAccessToken(ctx.deps, organizationId, connection.id);
    const outbound = googleOutboundDepsOf(ctx.deps);
    let drivePageToken: string | null = null;

    switch (input.kind) {
      case "drive_folder": {
        const meta = await getGoogleDriveFileMetadata(outbound, accessToken, {
          fileId: normalizedExternalId,
          apiBaseUrlOverride: settings.connectors.googleApiUrl,
        });
        if (!meta.ok) {
          throw mapGoogleApiErrorToTrpc(meta.error, "that Google Drive folder");
        }
        if (meta.data.mimeType !== null && meta.data.mimeType !== GOOGLE_MIME_FOLDER) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That Google Drive link is not a folder. Paste a folder link or use Paste Doc URL instead.",
          });
        }
        const tokenRes = await getChangesStartPageToken(outbound, accessToken, {
          apiBaseUrlOverride: settings.connectors.googleApiUrl,
          ...(meta.data.driveId === null ? {} : { driveId: meta.data.driveId }),
        });
        if (tokenRes.ok) {
          drivePageToken = tokenRes.data.startPageToken;
        }
        break;
      }
      case "meet_space": {
        const checkRes = await listConferenceRecords(outbound, accessToken, {
          filter: { meetingCode: normalizedExternalId },
          pageSize: 1,
          apiBaseUrlOverride: settings.connectors.googleApiUrl,
        });
        if (!checkRes.ok) {
          throw mapGoogleApiErrorToTrpc(checkRes.error, "Google Meet conference records");
        }
        break;
      }
      default:
        return input.kind satisfies never;
    }

    let createdId: string;
    try {
      createdId = await db.$transaction(async (tx) => {
        const row = await tx.meetingSource.create({
          data: {
            organizationId,
            projectId: input.projectId,
            googleConnectionId: connection.id,
            kind: input.kind,
            externalId: normalizedExternalId,
            label: input.label,
            drivePageToken,
            enabled: true,
            createdByMemberId: ctx.scope.memberId,
          },
          select: { id: true },
        });
        const sourceId = meetingSourceIdSchema.parse(row.id);
        await ports.audit.recordInTx(tx, {
          organizationId,
          projectId: input.projectId,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: meetingAuditActions.sourceAdded,
          entity: "project",
          entityId: input.projectId,
          data: meetingSourceAuditData({
            sourceId,
            sourceKind: input.kind,
            googleConnectionId: connection.id,
          }),
        });
        await ports.notices.emitInTx(tx, {
          organizationId,
          projectId: input.projectId,
          entity: "project",
          entityId: input.projectId,
        });
        return sourceId;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This Google Meet source is already linked to this project.",
        });
      }
      throw error;
    }

    const sourceId = meetingSourceIdSchema.parse(createdId);
    logger.info("meetings.source_added", {
      organizationId,
      projectId: input.projectId,
      sourceId,
      kind: input.kind,
      googleConnectionId: connection.id,
    });

    return {
      sourceId,
      kind: input.kind,
      externalId: normalizedExternalId,
      label: input.label,
      hasPageToken: drivePageToken !== null,
    };
  }),

  /**
   * Removes a Google Meet source from a project, stopping future polling while preserving every
   * already-ingested `MeetingNote` (F-180/c6). Project admin only.
   */
  remove: projectProcedure(
    "admin",
    z.strictObject({ projectId: projectIdSchema, sourceId: meetingSourceIdSchema }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const existing = await db.meetingSource.findFirst({
      where: { id: input.sourceId, organizationId, projectId: input.projectId },
      select: { id: true, kind: true, googleConnectionId: true, _count: { select: { notes: true } } },
    });
    if (existing === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such Google Meet source in this project." });
    }

    await db.$transaction(async (tx) => {
      // `MeetingNote.meetingSource` uses `onDelete: SetNull`, preserving all stored notes.
      await tx.meetingSource.delete({ where: { id: existing.id } });
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: meetingAuditActions.sourceRemoved,
        entity: "project",
        entityId: input.projectId,
        data: meetingSourceAuditData({
          sourceId: input.sourceId,
          sourceKind: existing.kind,
          googleConnectionId: libraryItemIdSchema.parse(existing.googleConnectionId),
        }),
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
    });

    logger.info("meetings.source_removed", {
      organizationId,
      projectId: input.projectId,
      sourceId: input.sourceId,
      preservedNotesCount: existing._count.notes,
    });

    return {
      sourceId: input.sourceId,
      removed: true,
      preservedNotesCount: existing._count.notes,
    };
  }),

  /** Enqueues an immediate `meetings.poll-sources` job for one linked source (project admin). */
  pollNow: projectProcedure(
    "admin",
    z.strictObject({ projectId: projectIdSchema, sourceId: meetingSourceIdSchema }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const existing = await db.meetingSource.findFirst({
      where: { id: input.sourceId, organizationId, projectId: input.projectId },
      select: {
        id: true,
        enabled: true,
        googleConnection: { select: { healthState: true, removedAt: true } },
      },
    });
    if (existing === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such Google Meet source in this project." });
    }
    if (!existing.enabled) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This source is disabled." });
    }
    if (
      existing.googleConnection.removedAt !== null ||
      existing.googleConnection.healthState === "disconnected" ||
      existing.googleConnection.healthState === "needs_reauth"
    ) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Reconnect Google Workspace before polling this source.",
      });
    }

    await db.$transaction(async (tx) => {
      await ports.jobs.enqueueInTx(tx, "meetings.poll-sources", {
        organizationId,
        projectId: input.projectId,
        sourceId: input.sourceId,
      });
    });

    logger.info("meetings.source_poll_enqueued", {
      organizationId,
      projectId: input.projectId,
      sourceId: input.sourceId,
    });

    return { sourceId: input.sourceId, queued: true };
  }),
});

// ---------- project Meet settings sub-router ----------

const settingsRouter = router({
  /** Reads the project's Google Meet auto-draft settings and poll cadence (any project reader). */
  get: projectProcedure("read", z.strictObject({ projectId: projectIdSchema })).query(async ({ ctx, input }) => {
    const project = await ctx.deps.db.project.findFirstOrThrow({
      where: { id: input.projectId, organizationId: ctx.scope.organizationId },
      select: { meetingAutoRefine: true, meetingDefaultBoardId: true, meetingRefineProfileId: true },
    });
    return {
      meetingAutoRefine: project.meetingAutoRefine,
      meetingDefaultBoardId: project.meetingDefaultBoardId === null ? null : boardIdSchema.parse(project.meetingDefaultBoardId),
      meetingRefineProfileId: project.meetingRefineProfileId === null ? null : agentProfileIdSchema.parse(project.meetingRefineProfileId),
      pollIntervalMinutes: ctx.deps.settings.meetings.pollMinutes,
    };
  }),

  /** Updates the project's Google Meet auto-draft switch, default board, and Refine profile (project admin only). */
  update: projectProcedure(
    "admin",
    z.strictObject({
      projectId: projectIdSchema,
      meetingAutoRefine: z.boolean(),
      meetingDefaultBoardId: boardIdSchema.nullable(),
      meetingRefineProfileId: agentProfileIdSchema.nullable(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    if (input.meetingDefaultBoardId !== null) {
      const board = await db.board.findFirst({
        where: { id: input.meetingDefaultBoardId, organizationId, projectId: input.projectId, detachedAt: null },
        select: { id: true },
      });
      if (board === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick an attached board of this project." });
      }
    }

    if (input.meetingRefineProfileId !== null) {
      const profile = await db.agentProfile.findFirst({
        where: { id: input.meetingRefineProfileId, organizationId, archivedAt: null },
        select: { id: true },
      });
      if (profile === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick an active agent profile in this organization." });
      }
    }

    await db.$transaction(async (tx) => {
      await tx.project.update({
        where: { id: input.projectId },
        data: {
          meetingAutoRefine: input.meetingAutoRefine,
          meetingDefaultBoardId: input.meetingDefaultBoardId,
          meetingRefineProfileId: input.meetingRefineProfileId,
        },
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
    });

    return {
      meetingAutoRefine: input.meetingAutoRefine,
      meetingDefaultBoardId: input.meetingDefaultBoardId,
      meetingRefineProfileId: input.meetingRefineProfileId,
    };
  }),
});

// ---------- notes sub-router (any member who can open the project) ----------

const idRowsSchema = z.array(z.object({ id: z.string() }));

const notesRouter = router({
  /** Paginated list of a project's meeting notes with search, attendance filter, linked ticket counts and draft counts. */
  list: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      query: z.string().trim().max(200).optional(),
      attendanceTrust: meetingAttendanceTrustSchema.optional(),
      cursor: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(100).default(25),
    }),
  ).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const cursor = input.cursor === undefined ? null : decodeNoteCursor(input.cursor);
    if (input.cursor !== undefined && cursor === null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid pagination cursor." });
    }

    const queryText = input.query?.trim() ?? "";
    let matchedIds: readonly string[] | null = null;
    if (queryText !== "") {
      const ftsRows: unknown = await db.$queryRaw`
        SELECT mn."id"
        FROM "meeting_note" mn
        WHERE mn."organizationId" = ${organizationId}
          AND mn."projectId" = ${input.projectId}
          AND (
            mn."searchVector" @@ websearch_to_tsquery('english', ${queryText})
            OR mn."vector" @@ plainto_tsquery('simple', ${queryText})
            OR mn."title" ILIKE ${`%${queryText.replaceAll(/[%_\\]/g, "\\$&")}%`} ESCAPE '\\'
          )
        ORDER BY
          ts_rank_cd(mn."searchVector", websearch_to_tsquery('english', ${queryText})) DESC,
          COALESCE(mn."meetingStartedAt", mn."createdAt") DESC,
          mn."id" DESC
        LIMIT 500`;
      matchedIds = idRowsSchema.parse(ftsRows).map((row) => row.id);
      if (matchedIds.length === 0) {
        return { notes: [], nextCursor: null, total: 0 };
      }
    }

    const baseWhere: Prisma.MeetingNoteWhereInput = {
      organizationId,
      projectId: input.projectId,
      ...(input.attendanceTrust === undefined ? {} : { attendanceTrust: input.attendanceTrust }),
      ...(matchedIds === null ? {} : { id: { in: [...matchedIds] } }),
    };

    const noteSelect = {
      id: true,
      projectId: true,
      meetingSourceId: true,
      googleDocId: true,
      googleDocUrl: true,
      meetingCode: true,
      sourceKind: true,
      title: true,
      meetingStartedAt: true,
      meetingEndedAt: true,
      attendanceTrust: true,
      decisions: true,
      actionItems: true,
      transcriptBlobId: true,
      autoRefineTriggeredAt: true,
      lastSyncedAt: true,
      syncErrorCode: true,
      createdAt: true,
      updatedAt: true,
      ticketLinks: {
        orderBy: { createdAt: "asc" },
        take: 10,
        select: {
          linkSource: true,
          ticket: { select: { id: true, key: true, title: true } },
        },
      },
      draftTickets: { select: { externalTicketId: true } },
      _count: { select: { ticketLinks: true, taskLinks: true, draftTickets: true } },
    } as const satisfies Prisma.MeetingNoteSelect;

    let total: number;
    let page: Prisma.MeetingNoteGetPayload<{ select: typeof noteSelect }>[];
    let hasMore: boolean;

    if (matchedIds !== null) {
      const rankById = new Map(matchedIds.map((id, index) => [id, index] as const));
      const matchedRows = await db.meetingNote.findMany({
        where: baseWhere,
        select: noteSelect,
      });
      const ordered = [...matchedRows].sort(
        (a, b) => (rankById.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rankById.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
      total = ordered.length;
      let afterCursor = ordered;
      if (cursor !== null) {
        const cursorIdx = ordered.findIndex((row) => row.id === cursor.id);
        afterCursor = cursorIdx >= 0 ? ordered.slice(cursorIdx + 1) : ordered;
      }
      page = afterCursor.slice(0, input.limit);
      hasMore = afterCursor.length > input.limit;
    } else {
      const pagedWhere: Prisma.MeetingNoteWhereInput =
        cursor === null
          ? baseWhere
          : {
              AND: [
                baseWhere,
                {
                  OR: [
                    { createdAt: { lt: cursor.at } },
                    { createdAt: cursor.at, id: { lt: cursor.id } },
                  ],
                },
              ],
            };

      const [counted, rows] = await Promise.all([
        db.meetingNote.count({ where: baseWhere }),
        db.meetingNote.findMany({
          where: pagedWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: input.limit + 1,
          select: noteSelect,
        }),
      ]);
      total = counted;
      page = rows.slice(0, input.limit);
      hasMore = rows.length > input.limit;
    }

    const last = page.at(-1);

    return {
      notes: page.map((row) => ({
        id: meetingNoteIdSchema.parse(row.id),
        projectId: projectIdSchema.parse(row.projectId),
        meetingSourceId: row.meetingSourceId === null ? null : meetingSourceIdSchema.parse(row.meetingSourceId),
        googleDocId: row.googleDocId,
        googleDocUrl: row.googleDocUrl,
        meetingCode: row.meetingCode,
        sourceKind: row.sourceKind,
        title: row.title,
        meetingStartedAt: row.meetingStartedAt?.getTime() ?? null,
        meetingEndedAt: row.meetingEndedAt?.getTime() ?? null,
        attendanceTrust: row.attendanceTrust,
        hasTranscript: row.transcriptBlobId !== null,
        decisionCount: parseStoredDecisions(row.decisions).length,
        actionItemCount: parseStoredActionItems(row.actionItems).length,
        linkedTicketCount: row._count.ticketLinks,
        linkedTaskCount: row._count.taskLinks,
        draftTicketCount: row._count.draftTickets,
        createdDraftTicketCount: row.draftTickets.filter((dt) => dt.externalTicketId !== null).length,
        linkedTickets: row.ticketLinks.map((link) => ({
          ticketId: ticketIdSchema.parse(link.ticket.id),
          key: link.ticket.key,
          title: link.ticket.title,
          linkSource: link.linkSource,
        })),
        autoRefineTriggeredAt: row.autoRefineTriggeredAt?.getTime() ?? null,
        lastSyncedAt: row.lastSyncedAt.getTime(),
        syncErrorCode: row.syncErrorCode,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
      })),
      nextCursor: hasMore && last !== undefined ? encodeNoteCursor(last.createdAt, last.id) : null,
      total,
    };
  }),

  /** Full meeting note detail: Quick/Full notes, Decisions, Next steps, participants, transcript snapshot, links & drafts. */
  get: projectProcedure(
    "read",
    z.strictObject({ projectId: projectIdSchema, meetingNoteId: meetingNoteIdSchema }),
  ).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const [note, project] = await Promise.all([
      db.meetingNote.findFirst({
        where: { id: input.meetingNoteId, organizationId, projectId: input.projectId },
        include: {
          ticketLinks: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              linkSource: true,
              createdAt: true,
              ticket: { select: { id: true, key: true, title: true, url: true } },
            },
          },
          taskLinks: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              attachedVia: true,
              createdAt: true,
              task: { select: { id: true, ticketKey: true, title: true, kind: true, state: true } },
            },
          },
          draftTickets: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              refineTaskId: true,
              draftId: true,
              draftItemKey: true,
              boardId: true,
              externalTicketId: true,
              ticketKey: true,
              ticketUrl: true,
              createdAt: true,
            },
          },
          refineTasks: {
            where: { kind: "refine" },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, state: true, createdAt: true },
          },
        },
      }),
      db.project.findFirstOrThrow({
        where: { id: input.projectId, organizationId },
        select: { meetingAutoRefine: true },
      }),
    ]);

    if (note === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note in this project." });
    }

    const transcriptMarkdown = await readMeetingBlobMarkdown(ctx.deps, organizationId, note.transcriptBlobId);
    const decisions = parseStoredDecisions(note.decisions);
    const actionItems = parseStoredActionItems(note.actionItems);
    const participants = parseStoredParticipants(note.participants);

    const autoRefineSkippedReason: "outside-attendees" | null =
      project.meetingAutoRefine && note.attendanceTrust === "outside_attendees" && note.autoRefineTriggeredAt === null
        ? "outside-attendees"
        : null;

    return {
      id: meetingNoteIdSchema.parse(note.id),
      projectId: projectIdSchema.parse(note.projectId),
      meetingSourceId: note.meetingSourceId === null ? null : meetingSourceIdSchema.parse(note.meetingSourceId),
      googleDocId: note.googleDocId,
      googleDocUrl: note.googleDocUrl,
      googleDocRevisionId: note.googleDocRevisionId,
      conferenceRecordName: note.conferenceRecordName,
      smartNoteName: note.smartNoteName,
      meetingCode: note.meetingCode,
      sourceKind: note.sourceKind,
      title: note.title,
      meetingStartedAt: note.meetingStartedAt?.getTime() ?? null,
      meetingEndedAt: note.meetingEndedAt?.getTime() ?? null,
      attendanceTrust: note.attendanceTrust,
      quickNotesMarkdown: note.quickNotesMarkdown,
      fullNotesMarkdown: note.fullNotesMarkdown,
      decisions: decisions.map((decision, index) => ({ index, text: decision.text, status: decision.status })),
      actionItems: actionItems.map((item) => ({
        text: item.text,
        assigneeName: item.assigneeName,
        assigneeEmail: item.assigneeEmail,
      })),
      participants: participants.map((participant) => ({
        kind: participant.kind,
        displayName: participant.displayName,
        email: participant.email ?? null,
        external: participant.external,
      })),
      transcript: {
        available: note.transcriptBlobId !== null,
        blobId: note.transcriptBlobId,
        markdown: transcriptMarkdown,
      },
      linkedTickets: note.ticketLinks.map((link) => ({
        ticketId: ticketIdSchema.parse(link.ticket.id),
        key: link.ticket.key,
        title: link.ticket.title,
        url: link.ticket.url,
        linkSource: link.linkSource,
        createdAt: link.createdAt.getTime(),
      })),
      linkedTasks: note.taskLinks.map((link) => ({
        taskId: taskIdSchema.parse(link.task.id),
        key: shortTaskKeyOf(link.task.id, link.task.ticketKey),
        title: link.task.title,
        kind: link.task.kind,
        state: link.task.state,
        attachedVia: link.attachedVia,
        createdAt: link.createdAt.getTime(),
      })),
      draftTickets: note.draftTickets.map((dt) => ({
        id: dt.id,
        refineTaskId: taskIdSchema.parse(dt.refineTaskId),
        draftId: dt.draftId,
        draftItemKey: draftItemKeySchema.parse(dt.draftItemKey),
        boardId: boardIdSchema.parse(dt.boardId),
        externalTicketId: dt.externalTicketId === null ? null : externalTicketIdSchema.parse(dt.externalTicketId),
        ticketKey: dt.ticketKey === null ? null : ticketKeySchema.parse(dt.ticketKey),
        ticketUrl: dt.ticketUrl,
        createdAt: dt.createdAt.getTime(),
      })),
      refineTasks: note.refineTasks.map((task) => ({
        taskId: taskIdSchema.parse(task.id),
        state: task.state,
        createdAt: task.createdAt.getTime(),
      })),
      autoRefineTriggeredAt: note.autoRefineTriggeredAt?.getTime() ?? null,
      autoRefineSkippedReason,
      lastSyncedAt: note.lastSyncedAt.getTime(),
      syncErrorCode: note.syncErrorCode,
      createdAt: note.createdAt.getTime(),
      updatedAt: note.updatedAt.getTime(),
    };
  }),

  /** Ingests a pasted Google Docs URL (incl. in-person/Zoom/Teams Gemini notes) or Meet code into this project (any project member). */
  importByUrl: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      urlOrMeetCode: z.string().trim().min(1).max(2048),
      googleConnectionId: libraryItemIdSchema.optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const connection = await resolveGoogleConnectionForProject(
      ctx.deps.db,
      organizationId,
      input.projectId,
      input.googleConnectionId,
    );
    const accessToken = await resolveGoogleAccessToken(ctx.deps, organizationId, connection.id);

    const meetCode = normalizeMeetCode(input.urlOrMeetCode);
    if (meetCode !== null) {
      const listed = await listConferenceRecords(googleOutboundDepsOf(ctx.deps), accessToken, {
        filter: { meetingCode: meetCode },
        pageSize: 10,
        apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      });
      if (!listed.ok) {
        throw mapGoogleApiErrorToTrpc(listed.error, "Google Meet conferences");
      }
      const latest = listed.data.conferenceRecords[0];
      if (latest === undefined) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No recent Google Meet conference was found for that Meet code.",
        });
      }
      return ingestConferenceRecord(ctx.deps, {
        organizationId,
        projectId: input.projectId,
        actorMemberId: ctx.scope.memberId,
        connection,
        accessToken,
        conference: latest,
        meetingCode: meetCode,
        manual: true,
      });
    }

    const docId = extractGoogleDocIdFromInput(input.urlOrMeetCode);
    if (docId === null) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Paste a valid Google Docs URL, Google Doc ID, or Google Meet code (abc-defg-hij).",
      });
    }

    const googleDocUrl = /^https?:\/\//i.test(input.urlOrMeetCode) ? input.urlOrMeetCode : null;
    return ingestGoogleDocById(ctx.deps, {
      organizationId,
      projectId: input.projectId,
      actorMemberId: ctx.scope.memberId,
      connection,
      accessToken,
      documentId: docId,
      googleDocUrl,
      manual: true,
    });
  }),

  /**
   * Lists recent Google Meet conferences over the last 30 days (`conferenceRecords.list`) for the
   * picker WITHOUT importing anything (F-180/c3). Any member who can open the project.
   */
  listRecent: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      googleConnectionId: libraryItemIdSchema.optional(),
      days: z.number().int().min(1).max(30).default(30),
    }),
  ).query(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const connection = await resolveGoogleConnectionForProject(
      ctx.deps.db,
      organizationId,
      input.projectId,
      input.googleConnectionId,
    );
    const accessToken = await resolveGoogleAccessToken(ctx.deps, organizationId, connection.id);
    const startAfterIso = new Date(ctx.deps.ports.clock.now() - input.days * 86_400_000).toISOString();

    const listed = await listConferenceRecords(googleOutboundDepsOf(ctx.deps), accessToken, {
      filter: { startTimeAfter: startAfterIso },
      pageSize: 50,
      apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
    });
    if (!listed.ok) {
      throw mapGoogleApiErrorToTrpc(listed.error, "recent Google Meet conferences");
    }

    const names = listed.data.conferenceRecords.map((record) => record.name);
    const existingRows =
      names.length === 0
        ? []
        : await ctx.deps.db.meetingNote.findMany({
            where: { organizationId, projectId: input.projectId, conferenceRecordName: { in: names } },
            select: { id: true, conferenceRecordName: true },
          });
    const importedByConf = new Map(
      existingRows.flatMap((row) =>
        row.conferenceRecordName === null ? [] : [[row.conferenceRecordName, meetingNoteIdSchema.parse(row.id)] as const],
      ),
    );

    return {
      googleConnectionId: connection.id,
      conferences: listed.data.conferenceRecords.map((record) => {
        const meetingNoteId = importedByConf.get(record.name) ?? null;
        return {
          conferenceRecordName: record.name,
          spaceName: record.space,
          startTime: record.startTime,
          endTime: record.endTime,
          expireTime: record.expireTime,
          alreadyImported: meetingNoteId !== null,
          meetingNoteId,
        };
      }),
    };
  }),

  /** Imports only the checked conferences from `listRecent` into this project (F-180/c3). Any project member. */
  importRecent: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      conferenceRecordNames: z.array(z.string().trim().min(1).max(256)).min(1).max(20),
      googleConnectionId: libraryItemIdSchema.optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const connection = await resolveGoogleConnectionForProject(
      ctx.deps.db,
      organizationId,
      input.projectId,
      input.googleConnectionId,
    );
    const accessToken = await resolveGoogleAccessToken(ctx.deps, organizationId, connection.id);
    const outbound = googleOutboundDepsOf(ctx.deps);

    const uniqueNames = [...new Set(input.conferenceRecordNames)];
    const imported: {
      readonly conferenceRecordName: string;
      readonly meetingNoteId: MeetingNoteId;
      readonly created: boolean;
      readonly updated: boolean;
      readonly sourceKind: MeetingNoteSourceKind;
      readonly attendanceTrust: MeetingAttendanceTrust;
      readonly linkedTicketsCount: number;
    }[] = [];
    const failed: { readonly conferenceRecordName: string; readonly reason: string }[] = [];

    for (const rawName of uniqueNames) {
      const normalized = normalizeConferenceRecordName(rawName);
      if (normalized === null) {
        failed.push({ conferenceRecordName: rawName, reason: "invalid-conference-name" });
        continue;
      }
      const confRes = await getConferenceRecord(outbound, accessToken, {
        conferenceRecordName: normalized,
        apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      });
      if (!confRes.ok) {
        failed.push({ conferenceRecordName: normalized, reason: confRes.error.kind });
        continue;
      }
      try {
        const result = await ingestConferenceRecord(ctx.deps, {
          organizationId,
          projectId: input.projectId,
          actorMemberId: ctx.scope.memberId,
          connection,
          accessToken,
          conference: confRes.data,
          manual: true,
        });
        imported.push({ conferenceRecordName: normalized, ...result });
      } catch (error) {
        failed.push({
          conferenceRecordName: normalized,
          reason: error instanceof TRPCError ? error.code : "import-failed",
        });
      }
    }

    return { imported, failed };
  }),

  /** Manually attaches a project meeting note to a ticket in the same project (F-182/c2). */
  attachToTicket: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      ticketId: ticketIdSchema,
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const note = await db.meetingNote.findFirst({
      where: { id: input.meetingNoteId, organizationId, projectId: input.projectId },
      select: { id: true },
    });
    if (note === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note in this project." });
    }
    await requireProjectTicket(db, organizationId, input.projectId, input.ticketId);

    await db.$transaction(async (tx) => {
      await tx.meetingNoteTicketLink.upsert({
        where: { meetingNoteId_ticketId: { meetingNoteId: input.meetingNoteId, ticketId: input.ticketId } },
        create: {
          organizationId,
          projectId: input.projectId,
          meetingNoteId: input.meetingNoteId,
          ticketId: input.ticketId,
          linkSource: "manual",
          createdByMemberId: ctx.scope.memberId,
        },
        update: {},
      });
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: meetingAuditActions.noteLinked,
        entity: "project",
        entityId: input.projectId,
        data: meetingNoteLinkAuditData({
          meetingNoteId: input.meetingNoteId,
          ticketId: input.ticketId,
          linkSource: "manual",
        }),
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
    });

    return { meetingNoteId: input.meetingNoteId, ticketId: input.ticketId, linked: true };
  }),

  /** Detaches a meeting note from a ticket in the same project (F-182/c2). */
  detachFromTicket: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      ticketId: ticketIdSchema,
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const existing = await db.meetingNoteTicketLink.findFirst({
      where: { organizationId, projectId: input.projectId, meetingNoteId: input.meetingNoteId, ticketId: input.ticketId },
      select: { id: true, linkSource: true },
    });
    if (existing === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note link on this ticket." });
    }

    await db.$transaction(async (tx) => {
      await tx.meetingNoteTicketLink.delete({ where: { id: existing.id } });
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: meetingAuditActions.noteUnlinked,
        entity: "project",
        entityId: input.projectId,
        data: meetingNoteLinkAuditData({
          meetingNoteId: input.meetingNoteId,
          ticketId: input.ticketId,
          linkSource: existing.linkSource,
        }),
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
    });

    return { meetingNoteId: input.meetingNoteId, ticketId: input.ticketId, detached: true };
  }),

  /** Manually attaches a project meeting note to a task in the same project (F-182/c2). */
  attachToTask: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      taskId: taskIdSchema,
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const [note, task] = await Promise.all([
      db.meetingNote.findFirst({
        where: { id: input.meetingNoteId, organizationId, projectId: input.projectId },
        select: { id: true },
      }),
      db.task.findFirst({
        where: { id: input.taskId, organizationId, projectId: input.projectId },
        select: { id: true },
      }),
    ]);
    if (note === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note in this project." });
    }
    if (task === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such task in this project." });
    }

    await db.$transaction(async (tx) => {
      await tx.meetingNoteTaskLink.upsert({
        where: { meetingNoteId_taskId: { meetingNoteId: input.meetingNoteId, taskId: input.taskId } },
        create: {
          organizationId,
          projectId: input.projectId,
          meetingNoteId: input.meetingNoteId,
          taskId: input.taskId,
          attachedVia: "manual",
          createdByMemberId: ctx.scope.memberId,
        },
        update: {},
      });
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: meetingAuditActions.noteLinked,
        entity: "project",
        entityId: input.projectId,
        data: meetingNoteLinkAuditData({
          meetingNoteId: input.meetingNoteId,
          taskId: input.taskId,
          attachedVia: "manual",
        }),
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "task",
        entityId: input.taskId,
      });
    });

    return { meetingNoteId: input.meetingNoteId, taskId: input.taskId, linked: true };
  }),

  /** Detaches a meeting note from a task in the same project (F-182/c2). */
  detachFromTask: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      taskId: taskIdSchema,
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const existing = await db.meetingNoteTaskLink.findFirst({
      where: { organizationId, projectId: input.projectId, meetingNoteId: input.meetingNoteId, taskId: input.taskId },
      select: { id: true, attachedVia: true },
    });
    if (existing === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note attached to this task." });
    }

    await db.$transaction(async (tx) => {
      await tx.meetingNoteTaskLink.delete({ where: { id: existing.id } });
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: meetingAuditActions.noteUnlinked,
        entity: "project",
        entityId: input.projectId,
        data: meetingNoteLinkAuditData({
          meetingNoteId: input.meetingNoteId,
          taskId: input.taskId,
          attachedVia: existing.attachedVia,
        }),
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "task",
        entityId: input.taskId,
      });
    });

    return { meetingNoteId: input.meetingNoteId, taskId: input.taskId, detached: true };
  }),

  /**
   * Starts a read-only **Draft tickets** refine task (`kind: "refine"`, `source: "meeting_note"`)
   * from a `MeetingNote` (F-183/c1). Attaches `.ostra/meetings/<slug>.md` and lists any
   * already-created `MeetingDraftTicket` rows in the prompt so duplicates are never drafted.
   */
  startRefine: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      defaultBoardId: boardIdSchema.nullable().optional(),
      profileId: agentProfileIdSchema.nullable().optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports, settings, messageFiles } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const [note, project, repos] = await Promise.all([
      db.meetingNote.findFirst({
        where: { id: input.meetingNoteId, organizationId, projectId: input.projectId },
        include: {
          ticketLinks: { select: { ticket: { select: { key: true } } } },
          draftTickets: {
            where: { externalTicketId: { not: null } },
            select: { draftItemKey: true, ticketKey: true },
          },
        },
      }),
      db.project.findFirstOrThrow({
        where: { id: input.projectId, organizationId },
        select: { meetingDefaultBoardId: true, meetingRefineProfileId: true },
      }),
      db.repo.findMany({
        where: { organizationId, projectId: input.projectId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { fullName: true, checkoutDir: true },
      }),
    ]);

    if (note === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note in this project." });
    }

    const chosenBoardId =
      input.defaultBoardId !== undefined
        ? input.defaultBoardId
        : project.meetingDefaultBoardId === null
          ? null
          : boardIdSchema.parse(project.meetingDefaultBoardId);

    if (chosenBoardId !== null) {
      const board = await db.board.findFirst({
        where: { id: chosenBoardId, organizationId, projectId: input.projectId, detachedAt: null },
        select: { id: true },
      });
      if (board === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Pick an attached board of this project." });
      }
    }

    const chosenProfileId =
      input.profileId !== undefined
        ? input.profileId
        : project.meetingRefineProfileId === null
          ? null
          : agentProfileIdSchema.parse(project.meetingRefineProfileId);

    const slugResult = meetingFileSlug({
      title: note.title,
      meetingStartedAt: note.meetingStartedAt,
      id: note.id,
    });

    const linkedTicketKeys = note.ticketLinks.map((link) => ticketKeySchema.parse(link.ticket.key));
    const alreadyCreatedTickets = note.draftTickets.map((dt) => ({
      draftItemKey: draftItemKeySchema.parse(dt.draftItemKey),
      ticketKey: dt.ticketKey === null ? null : ticketKeySchema.parse(dt.ticketKey),
    }));

    const prompt = meetingRefinePrompt({
      meetingTitle: note.title,
      meetingFilePath: slugResult.workspacePath,
      attendanceTrust: note.attendanceTrust,
      repos,
      alreadyCreatedTickets,
      linkedTicketKeys,
    });

    const transcriptMarkdown = await readMeetingBlobMarkdown(ctx.deps, organizationId, note.transcriptBlobId);
    const renderedSnapshot = renderMeetingNoteForAgent({
      title: note.title,
      meetingStartedAt: note.meetingStartedAt,
      attendanceTrust: note.attendanceTrust,
      sourceKind: note.sourceKind,
      meetingCode: note.meetingCode,
      linkedTicketKeys,
      quickNotesMarkdown: note.quickNotesMarkdown,
      fullNotesMarkdown: note.fullNotesMarkdown,
      decisions: parseStoredDecisions(note.decisions),
      actionItems: parseStoredActionItems(note.actionItems),
      transcriptMarkdown,
      hasTranscriptBlob: note.transcriptBlobId !== null,
    });

    await checkProjectRepos(
      { db, clock: ports.clock, adapters: ports.adapters },
      { organizationId, projectId: input.projectId, force: true },
    );

    const started = await db.$transaction(async (tx) => {
      const result = await startTask(
        { tx, scope: ctx.scope, publicUrl: settings.publicUrl, files: messageFiles, ...ports },
        {
          organizationId,
          projectId: input.projectId,
          origin: { kind: "member", memberId: ctx.scope.memberId },
          kind: "refine",
          ticketId: null,
          prompt,
          title: `Draft tickets: ${note.title}`.slice(0, 512),
          agentProfileId: chosenProfileId,
          poolLabels: [],
        },
      );
      if (!result.ok) {
        return result;
      }

      // Stamp meeting-sourced metadata (`source: "meeting_note"`, `meetingNoteId`, optional `boardId`).
      await tx.task.update({
        where: { id: result.taskId },
        data: {
          source: "meeting_note",
          meetingNoteId: note.id,
          ...(chosenBoardId === null ? {} : { boardId: chosenBoardId }),
        },
      });

      // Ensure a canonical fenced snapshot blob exists and matches the current rendered Markdown.
      const renderedSha256 = createHash("sha256").update(renderedSnapshot.markdown, "utf8").digest("hex");
      let snapshotBlobId = note.snapshotBlobId;
      let snapshotSize = renderedSnapshot.bytes;
      let snapshotSha256 = renderedSha256;

      if (snapshotBlobId !== null) {
        const existingBlob = await tx.blob.findFirst({
          where: { id: snapshotBlobId, organizationId },
          select: { id: true, size: true, sha256: true },
        });
        if (existingBlob?.sha256 === renderedSha256) {
          snapshotSize = existingBlob.size;
          snapshotSha256 = existingBlob.sha256;
        } else {
          snapshotBlobId = null;
        }
      }
      if (snapshotBlobId === null) {
        const stored = await storeMeetingTextBlobInTx(tx, {
          organizationId,
          projectId: input.projectId,
          purpose: "meeting_note_snapshot",
          markdown: renderedSnapshot.markdown,
        });
        snapshotBlobId = stored.blobId;
        snapshotSize = stored.size;
        snapshotSha256 = stored.sha256;
        await tx.meetingNote.update({ where: { id: note.id }, data: { snapshotBlobId } });
      }

      await tx.meetingNoteTaskLink.upsert({
        where: { meetingNoteId_taskId: { meetingNoteId: note.id, taskId: result.taskId } },
        create: {
          organizationId,
          projectId: input.projectId,
          meetingNoteId: note.id,
          taskId: result.taskId,
          attachedVia: "refine_source",
          createdByMemberId: ctx.scope.memberId,
        },
        update: {},
      });

      await tx.messageFile.create({
        data: {
          organizationId,
          projectId: input.projectId,
          taskId: result.taskId,
          memberId: null,
          origin: "meeting",
          state: "sent",
          sessionId: result.sessionId,
          clientMessageId: `meeting-${randomUUID()}`,
          eventSeq: 1,
          position: 0,
          name: slugResult.fileName,
          kind: "text",
          contentType: "text/markdown",
          size: snapshotSize,
          sha256: snapshotSha256,
          blobId: snapshotBlobId,
          boxPath: slugResult.boxPath,
          asImage: false,
          textState: "none",
          sentAt: new Date(ports.clock.now()),
        },
      });

      return result;
    });

    const created = unwrap(started, {
      forbidden: "FORBIDDEN",
      "not-found": "NOT_FOUND",
      "invalid-input": "BAD_REQUEST",
      "no-default-profile": "PRECONDITION_FAILED",
      "ticket-has-active-task": "CONFLICT",
      "has-sub-issues": "PRECONDITION_FAILED",
      "runner-not-yours": "FORBIDDEN",
      "provider-not-allowed-on-personal-runners": "PRECONDITION_FAILED",
      "no-provider-for-model": "PRECONDITION_FAILED",
      "no-agent-profile": "PRECONDITION_FAILED",
      "no-repo": "PRECONDITION_FAILED",
      "repo-unsupported": "PRECONDITION_FAILED",
      "subscription-unavailable": "PRECONDITION_FAILED",
      "subscription-not-allowed": "BAD_REQUEST",
      "subscription-profile": "BAD_REQUEST",
    });

    return {
      taskId: created.taskId,
      sessionId: created.sessionId,
      branchName: created.branchName,
      meetingNoteId: input.meetingNoteId,
      meetingFilePath: slugResult.workspacePath,
    };
  }),

  /**
   * Proposes an `Aligned` decision from a `MeetingNote` as a project `MemoryProposal` (kind
   * `"decision"`, F-111, Q414). Runs ADR 0044's secret & control-token scan; NEVER writes into
   * `MemoryNote` directly.
   */
  proposeDecisionMemory: projectProcedure(
    "read",
    z.strictObject({
      projectId: projectIdSchema,
      meetingNoteId: meetingNoteIdSchema,
      decisionIndex: z.number().int().nonnegative().max(500),
      title: memoryNoteTitleSchema.optional(),
      body: memoryNoteBodySchema.optional(),
    }),
  ).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const note = await db.meetingNote.findFirst({
      where: { id: input.meetingNoteId, organizationId, projectId: input.projectId },
      select: { id: true, title: true, decisions: true },
    });
    if (note === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such meeting note in this project." });
    }

    const decisions = parseStoredDecisions(note.decisions);
    const decision = decisions[input.decisionIndex];
    if (decision === undefined) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such decision on this meeting note." });
    }
    if (decision.status !== "aligned") {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Only Aligned meeting decisions can be proposed as project memory.",
      });
    }

    const singleLine = decision.text.replaceAll(/\r?\n/g, " ").replaceAll(/\s+/g, " ").trim();
    const defaultTitle = singleLine.slice(0, 120) || "Meeting decision";
    const defaultBody = `${decision.text.trim()}\n\nSource meeting: ${note.title}`.slice(0, 4000);

    const titleParsed = memoryNoteTitleSchema.safeParse(input.title ?? defaultTitle);
    const bodyParsed = memoryNoteBodySchema.safeParse(input.body ?? defaultBody);
    if (!titleParsed.success || !bodyParsed.success) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "A memory proposal needs a one-line title and a body of at most 4 KiB.",
      });
    }

    const secretValues = await organizationSecretValues(db, ports.adapters.secretStore, organizationId);
    const scanned = scanMemoryText([titleParsed.data, bodyParsed.data], secretValues);
    if (!scanned.ok) {
      throw new TRPCError({ code: "BAD_REQUEST", message: secretScanMessage(scanned.found) });
    }

    const now = new Date(ports.clock.now());
    const sourceRef = `meeting:${input.meetingNoteId}#decision-${String(input.decisionIndex)}`;

    const proposal = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "meeting_note" WHERE "id" = ${input.meetingNoteId} AND "organizationId" = ${organizationId} FOR UPDATE`;
      const existing = await tx.memoryProposal.findFirst({
        where: {
          organizationId,
          projectId: input.projectId,
          sourceRef,
          state: "proposed",
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, title: true },
      });
      if (existing !== null) {
        return { proposalId: proposalIdSchema.parse(existing.id), title: existing.title };
      }

      const created = await tx.memoryProposal.create({
        data: {
          organizationId,
          projectId: input.projectId,
          scope: "project",
          title: titleParsed.data,
          body: bodyParsed.data,
          kind: "decision",
          sourceKind: "agent",
          sourceRef,
          taskId: null,
          proposedByMemberId: ctx.scope.memberId,
          createdAt: now,
        },
        select: { id: true },
      });
      const id = proposalIdSchema.parse(created.id);
      await ports.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: "memory.proposal-created",
        entity: "memory-proposal",
        entityId: id,
        data: { scope: "project", source: "meeting_decision", meetingNoteId: input.meetingNoteId },
      });
      await ports.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });
      return { proposalId: id, title: titleParsed.data };
    });

    return { proposalId: proposal.proposalId, title: proposal.title, kind: "decision" as const };
  }),
});

export const meetingsRouter = router({
  sources: sourcesRouter,
  settings: settingsRouter,
  notes: notesRouter,
});
