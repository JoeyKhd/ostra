import { randomBytes } from "node:crypto";

import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import {
  appendServerEvent,
  builtInProfileOfKindInTx,
  ensureBuiltInKindProfilesInTx,
  meetingAuditActions,
  meetingFileSlug,
  meetingNoteLinkAuditData,
  meetingRefinePrompt,
} from "@ostra/domain";
import type { AlreadyCreatedMeetingTicketForPrompt, AuditLog, ChangeNotices, Clock, JobQueue } from "@ostra/domain";
import {
  agentProfileIdSchema,
  clientMessageIdSchema,
  draftItemKeySchema,
  leaseEpochSchema,
  meetingAttendanceTrustSchema,
  sessionIdSchema,
  taskIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type {
  AgentProfileId,
  MeetingNoteId,
  MemberId,
  OrganizationId,
  ProjectId,
  RepoId,
  RunnerId,
  SessionId,
  TaskId,
  TicketKey,
} from "@ostra/protocol";

import type { BlobService } from "../blobs/blob-service.ts";
import { materializeTaskMeetingFiles } from "./task-context.ts";

// Milestone 17 (F-183/c1, F-183/c2, F-183/c5, ADR 0028, ADR 0080, ticket 08):
// Starts a read-only meeting-sourced `refine` task (`kind: "refine"`, `source: "meeting_note"`)
// manually ("Draft tickets") or automatically (opt-in `project.meetingAutoRefine` when internal
// only), attaches the `MeetingNote` at `.ostra/meetings/<slug>.md` (`attachedVia: "refine_source"`),
// and builds the prompt including any already-created `MeetingDraftTicket` rows on reopen so the
// agent drafts only net-new action items. Never logs meeting titles, notes, or emails.

export type MeetingRefineStartDeps = {
  readonly db: Db;
  readonly jobs: JobQueue;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly blobs: Pick<BlobService, "put"> & Partial<Pick<BlobService, "read">>;
  readonly logger: Logger;
};

export type StartMeetingRefineInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly meetingNoteId: MeetingNoteId;
  /** The member who clicked "Draft tickets", or `null` for unattended auto-refine. */
  readonly memberId: MemberId | null;
  readonly profileId?: AgentProfileId | null;
  readonly runnerId?: RunnerId | null;
  readonly repoIds?: readonly RepoId[];
};

export type StartMeetingRefineResult =
  | { readonly ok: true; readonly taskId: TaskId; readonly sessionId: SessionId; readonly meetingFilePath: string }
  | { readonly ok: false; readonly error: "not-found" | "no-repos" | "no-profile"; readonly message: string };

const loadAlreadyCreatedForPrompt = async (
  db: Pick<Db, "meetingDraftTicket">,
  organizationId: OrganizationId,
  projectId: ProjectId,
  meetingNoteId: MeetingNoteId,
): Promise<readonly AlreadyCreatedMeetingTicketForPrompt[]> => {
  const rows = await db.meetingDraftTicket.findMany({
    where: {
      organizationId,
      projectId,
      meetingNoteId,
      externalTicketId: { not: null },
    },
    orderBy: { createdAt: "asc" },
    select: { draftItemKey: true, ticketKey: true },
  });
  const items: AlreadyCreatedMeetingTicketForPrompt[] = [];
  for (const row of rows) {
    const key = draftItemKeySchema.safeParse(row.draftItemKey);
    if (!key.success) {
      continue;
    }
    const ticketKey = row.ticketKey === null ? null : ticketKeySchema.safeParse(row.ticketKey);
    items.push({
      draftItemKey: key.data,
      ticketKey: ticketKey?.success === true ? ticketKey.data : null,
    });
  }
  return items;
};

/**
 * Builds the meeting refine prompt for a new or reopened meeting refine task, listing all
 * `MeetingDraftTicket` rows already created from this `MeetingNote` so the agent drafts only
 * net-new action items (`F-183/c5`).
 */
export const buildMeetingRefinePromptForNote = async (
  db: Pick<Db, "meetingNote" | "meetingDraftTicket" | "repo">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly meetingNoteId: MeetingNoteId;
    readonly repoIds?: readonly RepoId[];
  },
): Promise<{ readonly prompt: string; readonly meetingFilePath: string; readonly title: string } | null> => {
  const note = await db.meetingNote.findFirst({
    where: { id: input.meetingNoteId, organizationId: input.organizationId, projectId: input.projectId },
    select: {
      id: true,
      title: true,
      meetingStartedAt: true,
      attendanceTrust: true,
      ticketLinks: { select: { ticket: { select: { key: true } } }, orderBy: { createdAt: "asc" } },
    },
  });
  if (note === null) {
    return null;
  }

  const repos = await db.repo.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      ...(input.repoIds !== undefined && input.repoIds.length > 0 ? { id: { in: [...input.repoIds] } } : {}),
    },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { fullName: true, checkoutDir: true },
  });

  const slug = meetingFileSlug({ title: note.title, meetingStartedAt: note.meetingStartedAt, id: note.id });
  const attendanceTrust = meetingAttendanceTrustSchema.catch("unknown").parse(note.attendanceTrust);
  const linkedTicketKeys: TicketKey[] = [];
  for (const link of note.ticketLinks) {
    const parsed = ticketKeySchema.safeParse(link.ticket.key);
    if (parsed.success && !linkedTicketKeys.includes(parsed.data)) {
      linkedTicketKeys.push(parsed.data);
    }
  }
  const alreadyCreatedTickets = await loadAlreadyCreatedForPrompt(db, input.organizationId, input.projectId, input.meetingNoteId);
  const prompt = meetingRefinePrompt({
    meetingTitle: note.title,
    meetingFilePath: slug.workspacePath,
    attendanceTrust,
    repos,
    alreadyCreatedTickets,
    linkedTicketKeys,
  });

  return { prompt, meetingFilePath: slug.workspacePath, title: note.title };
};

/**
 * Starts a read-only meeting-sourced `refine` task (`kind: "refine"`, `source: "meeting_note"`,
 * `meetingNoteId`), attaches the `MeetingNote` (`attachedVia: "refine_source"`), materializes
 * `.ostra/meetings/<slug>.md`, and enqueues `task.dispatch`.
 */
export const startMeetingRefineTask = async (
  deps: MeetingRefineStartDeps,
  input: StartMeetingRefineInput,
): Promise<StartMeetingRefineResult> => {
  const project = await deps.db.project.findFirst({
    where: { id: input.projectId, organizationId: input.organizationId },
    select: {
      id: true,
      meetingRefineProfileId: true,
      defaultRefineProfileId: true,
      repos: {
        where: input.repoIds !== undefined && input.repoIds.length > 0 ? { id: { in: [...input.repoIds] } } : {},
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, fullName: true, checkoutDir: true, defaultBranch: true },
      },
    },
  });
  if (project === null) {
    return { ok: false, error: "not-found", message: "No such project" };
  }
  if (project.repos.length === 0) {
    return { ok: false, error: "no-repos", message: "This project has no repositories attached" };
  }

  const builtPrompt = await buildMeetingRefinePromptForNote(deps.db, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId: input.meetingNoteId,
    ...(input.repoIds === undefined ? {} : { repoIds: input.repoIds }),
  });
  if (builtPrompt === null) {
    return { ok: false, error: "not-found", message: "No such meeting note" };
  }

  const now = deps.clock.now();
  const branchName = `ostra/${randomBytes(4).toString("hex")}-draft-tickets`;
  const taskTitle = `Draft tickets: ${builtPrompt.title.trim() || "Meeting note"}`.slice(0, 200);

  const created = await deps.db.$transaction(async (tx) => {
    // Resolve profile: explicit override -> project.meetingRefineProfileId -> project.defaultRefineProfileId -> built-in Refine.
    let profileId: AgentProfileId | null = null;
    const candidateProfileIds = [
      input.profileId ?? null,
      project.meetingRefineProfileId,
      project.defaultRefineProfileId,
    ].filter((id): id is string => id !== null);
    for (const candidate of candidateProfileIds) {
      const found = await tx.agentProfile.findFirst({
        where: { id: candidate, organizationId: input.organizationId, archivedAt: null },
        select: { id: true },
      });
      if (found !== null) {
        profileId = agentProfileIdSchema.parse(found.id);
        break;
      }
    }
    if (profileId === null) {
      profileId = await builtInProfileOfKindInTx(tx, input.organizationId, "refine");
      if (profileId === null) {
        const seeded = await ensureBuiltInKindProfilesInTx(tx, input.organizationId);
        profileId = seeded.refine;
      }
    }

    const task = await tx.task.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        kind: "refine",
        source: "meeting_note",
        meetingNoteId: input.meetingNoteId,
        title: taskTitle,
        prompt: builtPrompt.prompt,
        branchName,
        state: "queued",
        creatorMemberId: input.memberId,
        driverMemberId: input.memberId,
        runnerId: input.memberId === null ? null : (input.runnerId ?? null),
        poolOnly: input.memberId === null,
      },
      select: { id: true },
    });
    const taskId = taskIdSchema.parse(task.id);

    await tx.taskRepo.createMany({
      data: project.repos.map((repo) => ({
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId,
        repoId: repo.id,
        branchName,
        baseBranch: repo.defaultBranch,
      })),
    });

    await tx.meetingNoteTaskLink.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingNoteId: input.meetingNoteId,
        taskId,
        attachedVia: "refine_source",
        createdByMemberId: input.memberId,
      },
    });

    const session = await tx.session.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId,
        agentProfileId: profileId,
        origin: "new",
        state: "starting",
      },
      select: { id: true },
    });
    const sessionId = sessionIdSchema.parse(session.id);

    if (input.memberId !== null) {
      await appendServerEvent(tx, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        taskId,
        sessionId,
        at: now,
        event: {
          kind: "user.message",
          clientMessageId: clientMessageIdSchema.parse(`meeting-refine:${taskId}`),
          memberId: input.memberId,
          text: builtPrompt.prompt,
          delivery: "immediate",
        },
      });
    }

    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor: input.memberId === null ? { kind: "system", id: null } : { kind: "member", id: input.memberId },
      action: meetingAuditActions.noteLinked,
      entity: "task",
      entityId: taskId,
      data: meetingNoteLinkAuditData({
        meetingNoteId: input.meetingNoteId,
        taskId,
        attachedVia: "refine_source",
      }),
    });

    await deps.jobs.enqueueInTx(tx, "task.dispatch", {
      organizationId: input.organizationId,
      taskId,
      sessionId,
      leaseEpoch: leaseEpochSchema.parse(1),
    });

    await deps.notices.emitInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      entity: "task",
      entityId: taskId,
    });

    return { taskId, sessionId };
  });

  // Materialize `.ostra/meetings/<slug>.md` as a task-owned blob right away.
  await materializeTaskMeetingFiles(
    { db: deps.db, blobs: deps.blobs, logger: deps.logger },
    {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: created.taskId,
      sessionId: created.sessionId,
    },
  );

  deps.logger.info("meetings.refine-started", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId: input.meetingNoteId,
    taskId: created.taskId,
    auto: input.memberId === null,
  });

  return {
    ok: true,
    taskId: created.taskId,
    sessionId: created.sessionId,
    meetingFilePath: builtPrompt.meetingFilePath,
  };
};
