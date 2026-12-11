import type {
  BoardId,
  LibraryItemId,
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  MeetingSourceId,
  TaskId,
  TicketId,
} from "@ostra/protocol";

import type { AuditInput } from "../ports.ts";
import type { AutoRefineSkipReason } from "./refine.ts";

// Milestone 17 (F-180/c7, ADR 0054, ADR 0080, ticket 05): typed audit data builders and strict
// allowlist sanitizer for `meeting.*` audit entries. Guarantees only IDs, counts, kinds, status
// codes and booleans ever enter the audit log — NEVER meeting titles, note bodies, transcripts,
// action items, or attendee emails.

export type AuditScalar = string | number | boolean | null;
export type AuditData = Readonly<Record<string, AuditScalar>>;

/** Closed allowlist of safe field keys permitted in `meeting.*` audit payloads (IDs, counts, codes only). */
export const ALLOWED_MEETING_AUDIT_KEYS = [
  "sourceId",
  "sourceKind",
  "googleConnectionId",
  "meetingNoteId",
  "noteSourceKind",
  "attendanceTrust",
  "ticketId",
  "taskId",
  "boardId",
  "linkSource",
  "attachedVia",
  "reason",
  "errorCode",
  "httpStatus",
  "importedCount",
  "updatedCount",
  "linkedTicketsCount",
  "createdCount",
  "skippedCount",
  "failedCount",
  "participantCount",
  "outsideAttendeeCount",
  "decisionCount",
  "actionItemCount",
  "hasTranscript",
  "manual",
] as const;

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set<string>(ALLOWED_MEETING_AUDIT_KEYS);

const MAX_AUDIT_STRING_LENGTH = 128;

/**
 * Strips any key outside `ALLOWED_MEETING_AUDIT_KEYS` (such as `title`, `markdown`, `transcript`,
 * `email`, `participants`, `text`, `body`, `snippet`) and keeps only bounded scalars (`string`,
 * `number`, `boolean`, `null`). Guarantees zero meeting content ever leaks into an audit entry.
 */
export const sanitizeMeetingAuditData = (raw: Readonly<Record<string, unknown>>): AuditData => {
  const clean: Record<string, AuditScalar> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_KEY_SET.has(key)) {
      continue;
    }
    if (value === null || typeof value === "boolean") {
      clean[key] = value;
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = value;
      continue;
    }
    if (typeof value === "string") {
      clean[key] = value.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_AUDIT_STRING_LENGTH);
    }
  }
  return clean;
};

/** Safe audit payload for `meeting.source_added` / `meeting.source_removed`. */
export const meetingSourceAuditData = (input: {
  readonly sourceId: MeetingSourceId;
  readonly sourceKind: "drive_folder" | "meet_space";
  readonly googleConnectionId: LibraryItemId;
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    sourceId: input.sourceId,
    sourceKind: input.sourceKind,
    googleConnectionId: input.googleConnectionId,
  });

/** Safe audit payload for `meeting.source_poll_failed`. */
export const meetingSourcePollFailedAuditData = (input: {
  readonly sourceId: MeetingSourceId;
  readonly sourceKind: "drive_folder" | "meet_space";
  readonly errorCode: string;
  readonly httpStatus?: number | null;
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    sourceId: input.sourceId,
    sourceKind: input.sourceKind,
    errorCode: input.errorCode,
    ...(input.httpStatus === undefined ? {} : { httpStatus: input.httpStatus }),
  });

/** Safe audit payload for `meeting.note_imported`. */
export const meetingNoteImportedAuditData = (input: {
  readonly meetingNoteId: MeetingNoteId;
  readonly sourceId?: MeetingSourceId | null;
  readonly noteSourceKind: MeetingNoteSourceKind;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly linkedTicketsCount: number;
  readonly participantCount: number;
  readonly outsideAttendeeCount: number;
  readonly decisionCount: number;
  readonly actionItemCount: number;
  readonly hasTranscript: boolean;
  readonly manual: boolean;
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    meetingNoteId: input.meetingNoteId,
    ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
    noteSourceKind: input.noteSourceKind,
    attendanceTrust: input.attendanceTrust,
    linkedTicketsCount: input.linkedTicketsCount,
    participantCount: input.participantCount,
    outsideAttendeeCount: input.outsideAttendeeCount,
    decisionCount: input.decisionCount,
    actionItemCount: input.actionItemCount,
    hasTranscript: input.hasTranscript,
    manual: input.manual,
  });

/** Safe audit payload for `meeting.note_linked` / `meeting.note_unlinked`. */
export const meetingNoteLinkAuditData = (input: {
  readonly meetingNoteId: MeetingNoteId;
  readonly ticketId?: TicketId | null;
  readonly taskId?: TaskId | null;
  readonly linkSource?: "auto" | "manual" | "draft_created";
  readonly attachedVia?: "ticket_start" | "manual" | "refine_source";
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    meetingNoteId: input.meetingNoteId,
    ...(input.ticketId === undefined ? {} : { ticketId: input.ticketId }),
    ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input.linkSource === undefined ? {} : { linkSource: input.linkSource }),
    ...(input.attachedVia === undefined ? {} : { attachedVia: input.attachedVia }),
  });

/** Safe audit payload for `meeting.auto_refine_skipped`. */
export const meetingAutoRefineSkippedAuditData = (input: {
  readonly meetingNoteId: MeetingNoteId;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly reason: AutoRefineSkipReason;
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    meetingNoteId: input.meetingNoteId,
    attendanceTrust: input.attendanceTrust,
    reason: input.reason,
  });

/** Safe audit payload for `meeting.draft_tickets_created`. */
export const meetingDraftTicketsCreatedAuditData = (input: {
  readonly meetingNoteId: MeetingNoteId;
  readonly taskId: TaskId;
  readonly boardId?: BoardId | null;
  readonly createdCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}): NonNullable<AuditInput["data"]> =>
  sanitizeMeetingAuditData({
    meetingNoteId: input.meetingNoteId,
    taskId: input.taskId,
    ...(input.boardId === undefined ? {} : { boardId: input.boardId }),
    createdCount: input.createdCount,
    skippedCount: input.skippedCount,
    failedCount: input.failedCount,
  });
