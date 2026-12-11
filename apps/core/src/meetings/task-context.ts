import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { meetingFileSlug, renderMeetingNoteForAgent } from "@ostra/domain";
import type { MeetingActionItem, MeetingDecision } from "@ostra/domain";
import {
  blobIdSchema,
  fileBoxPathSchema,
  meetingAttendanceTrustSchema,
  meetingNoteIdSchema,
  meetingNoteSourceKindSchema,
  messageFileIdSchema,
  safeFileNameSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type {
  OrganizationId,
  ProjectId,
  SessionId,
  TaskId,
  TicketContextMeetingNote,
  TicketId,
  TicketKey,
  UserMessageFile,
} from "@ostra/protocol";
import { z } from "zod";

import type { BlobService } from "../blobs/blob-service.ts";

// Milestone 17 (F-182/c2, F-182/c3, F-182/c5, ADR 0070, ADR 0080, ticket 07):
// Materializes linked or attached `MeetingNote` snapshots into `.ostra/meetings/<slug>.md`
// `MessageFile` rows backed by task-owned blobs so the runner downloads them via the bulk blob
// path (`GET /runner/v1/tasks/:taskId/blobs/:blobId`), verifies SHA-256, and writes them outside
// the repo checkout. Never logs titles, note text, transcripts, or emails.

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

const storedDecisionSchema = z.object({
  text: z.string(),
  status: z.enum(["aligned", "needs_further_discussion", "disagreed", "shelved", "unknown"]),
});
const storedDecisionsSchema = z.array(storedDecisionSchema);

const storedActionItemSchema = z.object({
  text: z.string(),
  assigneeName: z.string().nullable().optional(),
  assigneeEmail: z.string().nullable().optional(),
});
const storedActionItemsSchema = z.array(storedActionItemSchema);

export const MEETING_SOURCE_KEY_PREFIX = "meeting:";

/** Deterministic `clientMessageId` marker linking a `MessageFile` back to its `MeetingNote`. */
export const meetingClientMessageIdFor = (meetingNoteId: string): string =>
  `${MEETING_SOURCE_KEY_PREFIX}${meetingNoteId}`;

export type MeetingNoteSnapshotRow = {
  readonly id: string;
  readonly organizationId: string;
  readonly title: string;
  readonly meetingStartedAt: Date | null;
  readonly attendanceTrust: string;
  readonly sourceKind: string;
  readonly meetingCode: string | null;
  readonly quickNotesMarkdown: string | null;
  readonly fullNotesMarkdown: string | null;
  readonly decisions: unknown;
  readonly actionItems: unknown;
  readonly snapshotBlobId: string | null;
  readonly transcriptBlobId: string | null;
  readonly ticketLinks?: readonly { readonly ticket: { readonly key: string } }[];
};

const parseStoredDecisions = (value: unknown): readonly MeetingDecision[] => {
  const parsed = storedDecisionsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
};

const parseStoredActionItems = (value: unknown): readonly MeetingActionItem[] => {
  const parsed = storedActionItemsSchema.safeParse(value);
  if (!parsed.success) {
    return [];
  }
  return parsed.data.map((item) => ({
    text: item.text,
    assigneeName: item.assigneeName ?? null,
    assigneeEmail: item.assigneeEmail ?? null,
  }));
};

const parseLinkedTicketKeys = (links: MeetingNoteSnapshotRow["ticketLinks"]): readonly TicketKey[] => {
  if (links === undefined || links.length === 0) {
    return [];
  }
  const keys: TicketKey[] = [];
  for (const link of links) {
    const parsed = ticketKeySchema.safeParse(link.ticket.key);
    if (parsed.success) {
      keys.push(parsed.data);
    }
  }
  return keys;
};

/**
 * Loads the canonical fenced untrusted Markdown snapshot for a `MeetingNote` from its stored
 * `meeting_note_snapshot` blob, or re-renders it deterministically via `renderMeetingNoteForAgent`
 * if the blob is absent or unreadable.
 */
export const loadMeetingNoteMarkdown = async (
  blobs: Partial<Pick<BlobService, "read">>,
  organizationId: OrganizationId,
  note: MeetingNoteSnapshotRow,
): Promise<{ readonly markdown: string; readonly bytes: Uint8Array }> => {
  if (note.snapshotBlobId !== null && blobs.read !== undefined) {
    const parsedBlobId = blobIdSchema.safeParse(note.snapshotBlobId);
    if (parsedBlobId.success) {
      const read = await blobs.read(organizationId, parsedBlobId.data);
      if (read.ok) {
        return { markdown: decoder.decode(read.value.bytes), bytes: read.value.bytes };
      }
    }
  }

  let transcriptMarkdown: string | null = null;
  if (note.transcriptBlobId !== null && blobs.read !== undefined) {
    const parsedTranscriptBlobId = blobIdSchema.safeParse(note.transcriptBlobId);
    if (parsedTranscriptBlobId.success) {
      const read = await blobs.read(organizationId, parsedTranscriptBlobId.data);
      if (read.ok) {
        transcriptMarkdown = decoder.decode(read.value.bytes);
      }
    }
  }

  const attendanceTrust = meetingAttendanceTrustSchema.catch("unknown").parse(note.attendanceTrust);
  const sourceKind = meetingNoteSourceKindSchema.catch("gemini_notes").parse(note.sourceKind);
  const rendered = renderMeetingNoteForAgent({
    title: note.title,
    meetingStartedAt: note.meetingStartedAt,
    attendanceTrust,
    sourceKind,
    meetingCode: note.meetingCode,
    linkedTicketKeys: parseLinkedTicketKeys(note.ticketLinks),
    quickNotesMarkdown: note.quickNotesMarkdown,
    fullNotesMarkdown: note.fullNotesMarkdown,
    decisions: parseStoredDecisions(note.decisions),
    actionItems: parseStoredActionItems(note.actionItems),
    transcriptMarkdown,
    hasTranscriptBlob: note.transcriptBlobId !== null,
  });
  return { markdown: rendered.markdown, bytes: encoder.encode(rendered.markdown) };
};

/**
 * Copies every `MeetingNoteTicketLink` for `ticketId` onto `taskId` as a `MeetingNoteTaskLink`
 * (`attachedVia: "ticket_start"`), idempotently preserving any existing manual or refine-source
 * attachment rows.
 */
export const copyTicketMeetingLinksToTask = async (
  db: Pick<Db, "meetingNoteTicketLink" | "meetingNoteTaskLink">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly ticketId: TicketId;
    readonly taskId: TaskId;
  },
): Promise<number> => {
  const links = await db.meetingNoteTicketLink.findMany({
    where: { organizationId: input.organizationId, projectId: input.projectId, ticketId: input.ticketId },
    select: { meetingNoteId: true },
    orderBy: { createdAt: "asc" },
  });
  if (links.length === 0) {
    return 0;
  }
  const result = await db.meetingNoteTaskLink.createMany({
    data: links.map((link) => ({
      organizationId: input.organizationId,
      projectId: input.projectId,
      meetingNoteId: link.meetingNoteId,
      taskId: input.taskId,
      attachedVia: "ticket_start" as const,
      createdByMemberId: null,
    })),
    skipDuplicates: true,
  });
  return result.count;
};

export type MaterializeTaskMeetingFilesResult = {
  /** Metadata recorded in `ticket.context_read.meetingNotes` ("What the agent got"). */
  readonly meetingNotes: readonly TicketContextMeetingNote[];
  /** `UserMessageFile` entries for the task's `user.message` / spec `files`. */
  readonly meetingFiles: readonly UserMessageFile[];
};

/**
 * Ensures every `MeetingNoteTaskLink` on `taskId` has a sent `MessageFile` row at
 * `meetings/<safe-slug>.md` backed by a task-owned `meeting_note_snapshot` blob.
 * Idempotent across retries, ticket start, manual attach, and fresh-box reopens.
 */
export const materializeTaskMeetingFiles = async (
  deps: {
    readonly db: Pick<Db, "meetingNoteTaskLink" | "messageFile">;
    readonly blobs: Pick<BlobService, "put"> & Partial<Pick<BlobService, "read">>;
    readonly logger?: Logger;
  },
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly taskId: TaskId;
    readonly sessionId?: SessionId | null;
    readonly clientMessageId?: string | null;
  },
): Promise<MaterializeTaskMeetingFilesResult> => {
  const taskLinks = await deps.db.meetingNoteTaskLink.findMany({
    where: { organizationId: input.organizationId, projectId: input.projectId, taskId: input.taskId },
    orderBy: { createdAt: "asc" },
    include: {
      meetingNote: {
        select: {
          id: true,
          organizationId: true,
          title: true,
          meetingStartedAt: true,
          attendanceTrust: true,
          sourceKind: true,
          meetingCode: true,
          quickNotesMarkdown: true,
          fullNotesMarkdown: true,
          decisions: true,
          actionItems: true,
          snapshotBlobId: true,
          transcriptBlobId: true,
          ticketLinks: { select: { ticket: { select: { key: true } } } },
        },
      },
    },
  });
  if (taskLinks.length === 0) {
    return { meetingNotes: [], meetingFiles: [] };
  }

  const existingFiles = await deps.db.messageFile.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: input.taskId,
      origin: "meeting",
      state: "sent",
    },
    select: {
      id: true,
      name: true,
      kind: true,
      contentType: true,
      size: true,
      boxPath: true,
      blobId: true,
      clientMessageId: true,
      position: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const existingByMarker = new Map(
    existingFiles
      .filter((row): row is typeof row & { readonly clientMessageId: string } => row.clientMessageId !== null)
      .map((row) => [row.clientMessageId, row] as const),
  );
  const takenPaths: string[] = existingFiles.flatMap((row) => (row.boxPath === null ? [] : [row.boxPath]));
  let nextPosition =
    existingFiles.reduce((max, row) => Math.max(max, row.position ?? -1), -1) + 1;

  const meetingNotes: TicketContextMeetingNote[] = [];
  const meetingFiles: UserMessageFile[] = [];

  for (const link of taskLinks) {
    const note = link.meetingNote;
    const meetingNoteId = meetingNoteIdSchema.parse(note.id);
    const attendanceTrust = meetingAttendanceTrustSchema.catch("unknown").parse(note.attendanceTrust);
    const marker = meetingClientMessageIdFor(meetingNoteId);
    const existing = existingByMarker.get(marker);

    const existingBlobId = existing?.blobId ?? null;
    const existingBoxPath = existing?.boxPath ?? null;
    if (existing !== undefined && existingBlobId !== null && existingBoxPath !== null) {
      const boxPath = fileBoxPathSchema.safeParse(existingBoxPath);
      const safeName = safeFileNameSchema.safeParse(existing.name);
      if (boxPath.success && safeName.success) {
        meetingNotes.push({
          meetingNoteId,
          title: note.title.slice(0, 200),
          meetingStartedAt: note.meetingStartedAt === null ? null : note.meetingStartedAt.getTime(),
          attendanceTrust,
          boxPath: boxPath.data,
        });
        meetingFiles.push({
          fileId: messageFileIdSchema.parse(existing.id),
          name: safeName.data,
          kind: "text",
          size: existing.size,
          contentType: existing.contentType,
          asImage: false,
          origin: "meeting",
          text: "none",
        });
        continue;
      }
    }

    const { bytes } = await loadMeetingNoteMarkdown(deps.blobs, input.organizationId, note);
    const put = await deps.blobs.put(
      { organizationId: input.organizationId, task: { projectId: input.projectId, taskId: input.taskId } },
      { purpose: "meeting_note_snapshot", contentType: "text/markdown", bytes },
    );
    if (!put.ok) {
      deps.logger?.warn("meetings.task-file-blob-failed", {
        taskId: input.taskId,
        meetingNoteId,
        error: put.error,
      });
      continue;
    }

    const slug = meetingFileSlug(
      { title: note.title, meetingStartedAt: note.meetingStartedAt, id: note.id },
      takenPaths,
    );
    takenPaths.push(slug.boxPath);

    const now = new Date();
    const created =
      existing !== undefined
        ? await deps.db.messageFile.update({
            where: { id: existing.id },
            data: {
              name: slug.fileName,
              contentType: "text/markdown",
              size: put.value.size,
              sha256: put.value.sha256,
              blobId: put.value.blobId,
              boxPath: slug.boxPath,
              state: "sent",
              reason: null,
              sentAt: now,
            },
            select: { id: true, size: true, contentType: true },
          })
        : await deps.db.messageFile.create({
            data: {
              organizationId: input.organizationId,
              projectId: input.projectId,
              taskId: input.taskId,
              memberId: null,
              origin: "meeting",
              state: "sent",
              sessionId: input.sessionId ?? null,
              clientMessageId: marker,
              eventSeq: 1,
              position: nextPosition++,
              name: slug.fileName,
              kind: "text",
              contentType: "text/markdown",
              size: put.value.size,
              sha256: put.value.sha256,
              blobId: put.value.blobId,
              boxPath: slug.boxPath,
              asImage: false,
              textState: "none",
              sentAt: now,
            },
            select: { id: true, size: true, contentType: true },
          });

    meetingNotes.push({
      meetingNoteId,
      title: note.title.slice(0, 200),
      meetingStartedAt: note.meetingStartedAt === null ? null : note.meetingStartedAt.getTime(),
      attendanceTrust,
      boxPath: slug.boxPath,
    });
    meetingFiles.push({
      fileId: messageFileIdSchema.parse(created.id),
      name: slug.fileName,
      kind: "text",
      size: created.size,
      contentType: created.contentType,
      asImage: false,
      origin: "meeting",
      text: "none",
    });
  }

  return { meetingNotes, meetingFiles };
};

/**
 * True when the project has at least one stored `MeetingNote` or at least one enabled
 * `MeetingSource`, meaning minor-13 MCP-capable tasks should expose the `meetings` tool set.
 */
export const projectHasMeetingsContext = async (
  db: Pick<Db, "meetingNote" | "meetingSource">,
  input: { readonly organizationId: OrganizationId; readonly projectId: ProjectId },
): Promise<boolean> => {
  const [note, source] = await Promise.all([
    db.meetingNote.findFirst({ where: { organizationId: input.organizationId, projectId: input.projectId }, select: { id: true } }),
    db.meetingSource.findFirst({ where: { organizationId: input.organizationId, projectId: input.projectId, enabled: true }, select: { id: true } }),
  ]);
  return note !== null || source !== null;
};
