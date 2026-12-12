import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db, Prisma } from "@ostra/db";
import {
  canAutoRefineMeeting,
  classifyAttendanceDetailed,
  extractGoogleDocIdFromInput,
  extractLinkedTicketKeys,
  formatTranscriptEntriesMarkdown,
  getConferenceRecord,
  getGoogleDocument,
  listAllParticipants,
  listAllTranscriptEntries,
  listConferenceRecords,
  listSmartNotes,
  listTranscripts,
  meetingAuditActions,
  meetingAutoRefineSkippedAuditData,
  meetingNoteImportedAuditData,
  meetingNoteLinkAuditData,
  normalizeConferenceRecordName,
  normalizeMeetCode,
  parseGeminiMeetingDoc,
  renderMeetingNoteForAgent,
} from "@ostra/domain";
import type {
  AttachedBoardForMatching,
  AttendanceParticipantInput,
  AuditLog,
  Clock,
  GoogleApiFailure,
  GoogleMeetConferenceRecord,
  GoogleMeetParticipant,
  GoogleMeetRateBudget,
  GoogleMeetTranscriptEntry,
  MeetingActionItem,
  MeetingDecision,
  OutboundDeps,
} from "@ostra/domain";
import {
  blobIdSchema,
  boardIdSchema,
  meetingNoteIdSchema,
  ticketIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type {
  LibraryItemId,
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  MeetingSourceId,
  MemberId,
  OrganizationId,
  ProjectId,
  TicketId,
  TicketKey,
} from "@ostra/protocol";

import type { BlobService } from "../blobs/blob-service.ts";
import { resolveGoogleConnectionToken } from "./auth.ts";
import type { MeetingOAuthBroker } from "./auth.ts";

// Milestone 17 (F-180, F-181, F-182/c1, F-183/c2, ADR 0080, ticket 06): unified idempotent
// ingestion pipeline shared by Drive folder polling, Meet space polling, manual pasted Doc URL or
// Meet code import, and the recent-meetings picker.
// - Always reads Docs via `documents.get?includeTabsContent=true` (M16 reader).
// - Snapshots `conferenceRecords.participants` and `transcripts.entries` before Google Meet's
//   30-day API expiry into `MeetingNote.participants` and `BlobStore` (`meeting_transcript`).
// - Stores canonical fenced untrusted Markdown snapshot in `BlobStore` (`meeting_note_snapshot`).
// - Upserts `MeetingNote` keyed by `(projectId, googleDocId)` (or `(projectId, conferenceRecordName)`
//   for entries-only transcript fallback), skipping rewrites when `googleDocRevisionId` is unchanged.
// - Never inserts into `MemoryNote` (ADR 0044).
// - Deterministically links ticket keys against attached project boards (`MeetingNoteTicketLink`).
// - Evaluates `canAutoRefineMeeting` (never auto-starting on `Outside attendees`).
// - Logs IDs, counts and status codes ONLY — never Doc titles, note bodies, transcripts or emails.

const encoder = new TextEncoder();

export type AutoRefineTriggerInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly meetingNoteId: MeetingNoteId;
};

export type MeetingIngestDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly blobs: Pick<BlobService, "put" | "read"> & Partial<Pick<BlobService, "delete">>;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly outbound: OutboundDeps;
  readonly oauthBroker?: MeetingOAuthBroker;
  readonly apiBaseUrlOverride?: string | null;
  readonly rateBudget?: GoogleMeetRateBudget;
  /** Optional fallback Workspace domains when `externalIdentity` does not list one. */
  readonly workspaceDomains?: readonly string[];
  /** Invoked at most once per note when `canAutoRefineMeeting` allows and `autoRefineTriggeredAt` is claimed. */
  readonly onAutoRefine?: (input: AutoRefineTriggerInput) => Promise<boolean> | Promise<void>;
};

export type AutoRefineOutcome =
  | { readonly status: "triggered" }
  | {
      readonly status: "skipped";
      readonly reason: "disabled" | "outside-attendees" | "already-triggered" | "no-content" | "trigger-failed";
    };

export type IngestNoteOutcome =
  | {
      readonly ok: true;
      readonly meetingNoteId: MeetingNoteId;
      readonly action: "created" | "updated" | "unchanged";
      readonly sourceKind: MeetingNoteSourceKind;
      readonly attendanceTrust: MeetingAttendanceTrust;
      readonly linkedTicketIds: readonly TicketId[];
      readonly autoRefine: AutoRefineOutcome;
    }
  | {
      readonly ok: false;
      readonly error:
        | "forbidden"
        | "not-found"
        | "unauthorized"
        | "rate-limited"
        | "invalid-response"
        | "unavailable"
        | "bad-request"
        | "connection-unavailable";
      readonly status: number | null;
      readonly retryAfterSeconds?: number | null;
    };

export type IngestConferenceOutcome =
  | { readonly kind: "ingested"; readonly result: Extract<IngestNoteOutcome, { readonly ok: true }> }
  | {
      readonly kind: "pending";
      readonly conferenceRecordName: string;
      readonly reason: "smart_note_pending" | "transcript_pending";
    }
  | { readonly kind: "no-artifacts"; readonly conferenceRecordName: string }
  | { readonly kind: "failed"; readonly result: Extract<IngestNoteOutcome, { readonly ok: false }> };

const mapGoogleFailure = (error: GoogleApiFailure): Extract<IngestNoteOutcome, { readonly ok: false }> => {
  switch (error.kind) {
    case "forbidden":
      return { ok: false, error: "forbidden", status: 403 };
    case "not-found":
      return { ok: false, error: "not-found", status: 404 };
    case "unauthorized":
      return { ok: false, error: "unauthorized", status: 401 };
    case "rate-limited":
      return { ok: false, error: "rate-limited", status: 429, retryAfterSeconds: error.retryAfterSeconds };
    case "bad-request":
      return { ok: false, error: "bad-request", status: 400 };
    case "invalid-response":
      return { ok: false, error: "invalid-response", status: error.status };
    case "http-error":
      return { ok: false, error: "unavailable", status: error.status };
    case "unavailable":
      return { ok: false, error: "unavailable", status: null };
    default: {
      error satisfies never;
      return { ok: false, error: "unavailable", status: null };
    }
  }
};

const syncErrorCodeFor = (error: Extract<IngestNoteOutcome, { readonly ok: false }>["error"]): string => {
  switch (error) {
    case "forbidden":
      return "doc_forbidden_403";
    case "not-found":
      return "doc_not_found_404";
    case "unauthorized":
      return "unauthorized_401";
    case "rate-limited":
      return "rate_limited_429";
    case "invalid-response":
      return "invalid_response";
    case "bad-request":
      return "bad_request_400";
    case "connection-unavailable":
      return "connection_unavailable";
    case "unavailable":
      return "unavailable";
    default:
      return error satisfies never;
  }
};

const toAttendanceParticipants = (
  meetParticipants: readonly GoogleMeetParticipant[],
): readonly AttendanceParticipantInput[] =>
  meetParticipants.map((participant): AttendanceParticipantInput => {
    switch (participant.identity.kind) {
      case "signedinUser": {
        const maybeEmail = participant.identity.displayName.includes("@") ? participant.identity.displayName : null;
        const displayName =
          participant.identity.displayName.trim() !== ""
            ? participant.identity.displayName
            : (participant.identity.user ?? "Signed-in participant");
        return {
          kind: "signedinUser",
          displayName,
          ...(maybeEmail === null ? {} : { email: maybeEmail }),
        };
      }
      case "anonymousUser":
        return {
          kind: "anonymousUser",
          displayName: participant.identity.displayName || "Anonymous caller",
        };
      case "phoneUser":
        return {
          kind: "phoneUser",
          displayName: participant.identity.displayName || "Phone caller",
        };
      case "unknown":
        // Fail safe: unknown participant kind is treated as external/anonymous.
        return {
          kind: "anonymousUser",
          displayName: participant.identity.displayName || "Unknown participant",
        };
      default: {
        participant.identity satisfies never;
        return { kind: "anonymousUser", displayName: "Unknown participant" };
      }
    }
  });

const emailDomainOf = (email: string | null | undefined): string | null => {
  if (email === null || email === undefined) {
    return null;
  }
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return null;
  }
  const domain = trimmed.slice(at + 1).trim();
  return domain.includes(".") && !/\s/.test(domain) ? domain : null;
};

const hasExternalDocEmail = (
  actionItems: readonly MeetingActionItem[],
  workspaceDomains: readonly string[],
): boolean => {
  if (workspaceDomains.length === 0) {
    return false;
  }
  const allowed = new Set(workspaceDomains.map((d) => d.trim().toLowerCase().replace(/^@+/, "")));
  for (const item of actionItems) {
    const domain = emailDomainOf(item.assigneeEmail);
    if (domain !== null && !allowed.has(domain)) {
      return true;
    }
  }
  return false;
};

const loadProjectAttachedBoards = async (
  db: Db,
  organizationId: OrganizationId,
  projectId: ProjectId,
): Promise<readonly AttachedBoardForMatching[]> => {
  const boards = await db.board.findMany({
    where: {
      organizationId,
      projectId,
      detachedAt: null,
    },
    select: {
      id: true,
      key: true,
      name: true,
      externalId: true,
      connection: {
        select: {
          kind: true,
        },
      },
    },
  });

  const out: AttachedBoardForMatching[] = [];
  for (const board of boards) {
    const kind = board.connection.kind;
    if (kind !== "linear" && kind !== "jira" && kind !== "github_issues") {
      continue;
    }
    const repoFallback =
      kind === "github_issues"
        ? (board.key ?? (board.name.includes("/") ? board.name : board.externalId.includes("/") ? board.externalId : null))
        : null;
    out.push({
      boardId: boardIdSchema.parse(board.id),
      trackerKind: kind,
      key: board.key,
      ...(repoFallback === null ? {} : { repoFullName: repoFallback }),
    });
  }
  return out;
};

const linkMatchedTickets = async (
  deps: Pick<MeetingIngestDeps, "db" | "audit" | "clock">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly meetingNoteId: MeetingNoteId;
    readonly searchableText: string;
    readonly attachedBoards: readonly AttachedBoardForMatching[];
  },
): Promise<{ readonly linkedTicketIds: readonly TicketId[]; readonly linkedTicketKeys: readonly TicketKey[] }> => {
  const matches = extractLinkedTicketKeys(input.searchableText, input.attachedBoards);
  if (matches.length === 0) {
    return { linkedTicketIds: [], linkedTicketKeys: [] };
  }

  const matchedBoardIds = [...new Set(matches.map((m) => m.boardId))];
  const tickets = await deps.db.ticket.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      boardId: { in: matchedBoardIds },
    },
    select: {
      id: true,
      boardId: true,
      key: true,
    },
  });

  const ticketByBoardAndKey = new Map<string, { readonly id: TicketId; readonly key: TicketKey }>();
  for (const ticket of tickets) {
    const parsedKey = ticketKeySchema.safeParse(ticket.key);
    if (!parsedKey.success) {
      continue;
    }
    ticketByBoardAndKey.set(`${ticket.boardId}:${ticket.key.toLowerCase()}`, {
      id: ticketIdSchema.parse(ticket.id),
      key: parsedKey.data,
    });
  }

  const linkedTicketIds: TicketId[] = [];
  const linkedTicketKeys: TicketKey[] = [];
  const seenTicketIds = new Set<string>();

  for (const match of matches) {
    const found = ticketByBoardAndKey.get(`${match.boardId}:${match.ticketKey.toLowerCase()}`);
    if (found === undefined || seenTicketIds.has(found.id)) {
      continue;
    }
    seenTicketIds.add(found.id);
    linkedTicketIds.push(found.id);
    linkedTicketKeys.push(found.key);

    const existingLink = await deps.db.meetingNoteTicketLink.findUnique({
      where: {
        meetingNoteId_ticketId: {
          meetingNoteId: input.meetingNoteId,
          ticketId: found.id,
        },
      },
      select: { id: true },
    });
    if (existingLink === null) {
      await deps.db.$transaction(async (tx) => {
        await tx.meetingNoteTicketLink.upsert({
          where: {
            meetingNoteId_ticketId: {
              meetingNoteId: input.meetingNoteId,
              ticketId: found.id,
            },
          },
          create: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            meetingNoteId: input.meetingNoteId,
            ticketId: found.id,
            linkSource: "auto",
          },
          update: {},
        });
        await deps.audit.recordInTx(tx, {
          organizationId: input.organizationId,
          projectId: input.projectId,
          actor: { kind: "system", id: null },
          action: meetingAuditActions.noteLinked,
          entity: "project",
          entityId: input.projectId,
          data: meetingNoteLinkAuditData({
            meetingNoteId: input.meetingNoteId,
            ticketId: found.id,
            linkSource: "auto",
          }),
        });
      });
    }
  }

  return { linkedTicketIds, linkedTicketKeys };
};

const evaluateAndTriggerAutoRefine = async (
  deps: Pick<MeetingIngestDeps, "db" | "audit" | "clock" | "logger" | "onAutoRefine">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly meetingNoteId: MeetingNoteId;
    readonly attendanceTrust: MeetingAttendanceTrust;
    readonly autoRefineTriggeredAt: Date | null;
    readonly quickNotesMarkdown: string | null;
    readonly fullNotesMarkdown: string | null;
    readonly decisions: readonly MeetingDecision[];
    readonly actionItems: readonly MeetingActionItem[];
    readonly transcriptMarkdown: string | null;
    readonly hasTranscriptBlob: boolean;
  },
): Promise<AutoRefineOutcome> => {
  const project = await deps.db.project.findFirst({
    where: { id: input.projectId, organizationId: input.organizationId },
    select: { meetingAutoRefine: true },
  });
  const decision = canAutoRefineMeeting(
    { meetingAutoRefine: project?.meetingAutoRefine ?? false },
    {
      attendanceTrust: input.attendanceTrust,
      autoRefineTriggeredAt: input.autoRefineTriggeredAt,
      quickNotesMarkdown: input.quickNotesMarkdown,
      fullNotesMarkdown: input.fullNotesMarkdown,
      decisions: input.decisions,
      actionItems: input.actionItems,
      transcriptMarkdown: input.transcriptMarkdown,
      hasTranscriptBlob: input.hasTranscriptBlob,
    },
  );

  if (!decision.allow) {
    if (decision.reason === "outside-attendees") {
      await deps.db.$transaction(async (tx) => {
        await deps.audit.recordInTx(tx, {
          organizationId: input.organizationId,
          projectId: input.projectId,
          actor: { kind: "system", id: null },
          action: meetingAuditActions.autoRefineSkipped,
          entity: "project",
          entityId: input.projectId,
          data: meetingAutoRefineSkippedAuditData({
            meetingNoteId: input.meetingNoteId,
            attendanceTrust: input.attendanceTrust,
            reason: decision.reason,
          }),
        });
      });
      deps.logger.info("meetings.auto_refine_skipped", {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingNoteId: input.meetingNoteId,
        reason: decision.reason,
      });
    }
    return { status: "skipped", reason: decision.reason };
  }

  // Atomically claim auto-refine so concurrent polls can trigger it at most once per note.
  const claimedAt = new Date(deps.clock.now());
  const claimed = await deps.db.meetingNote.updateMany({
    where: {
      id: input.meetingNoteId,
      organizationId: input.organizationId,
      projectId: input.projectId,
      autoRefineTriggeredAt: null,
    },
    data: {
      autoRefineTriggeredAt: claimedAt,
    },
  });

  if (claimed.count === 0) {
    return { status: "skipped", reason: "already-triggered" };
  }

  const releaseClaim = async (): Promise<void> => {
    await deps.db.meetingNote.updateMany({
      where: {
        id: input.meetingNoteId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        autoRefineTriggeredAt: claimedAt,
      },
      data: {
        autoRefineTriggeredAt: null,
      },
    });
  };

  if (deps.onAutoRefine !== undefined) {
    let triggered: boolean;
    try {
      const outcome = await deps.onAutoRefine({
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingNoteId: input.meetingNoteId,
      });
      triggered = outcome !== false;
    } catch (error: unknown) {
      await releaseClaim();
      deps.logger.warn("meetings.auto_refine_failed", {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingNoteId: input.meetingNoteId,
        error: error instanceof Error ? error.name : "unknown",
      });
      return { status: "skipped", reason: "trigger-failed" };
    }
    if (!triggered) {
      await releaseClaim();
      deps.logger.warn("meetings.auto_refine_refused", {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingNoteId: input.meetingNoteId,
      });
      return { status: "skipped", reason: "trigger-failed" };
    }
  }

  deps.logger.info("meetings.auto_refine_triggered", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId: input.meetingNoteId,
  });

  return { status: "triggered" };
};

const deleteSupersededBlobBestEffort = async (
  deps: Pick<MeetingIngestDeps, "blobs" | "logger">,
  organizationId: OrganizationId,
  oldBlobId: string | null,
  newBlobId: string | null,
): Promise<void> => {
  if (deps.blobs.delete === undefined || oldBlobId === null || newBlobId === null || oldBlobId === newBlobId) {
    return;
  }
  const parsed = blobIdSchema.safeParse(oldBlobId);
  if (!parsed.success) {
    return;
  }
  try {
    await deps.blobs.delete(organizationId, parsed.data);
  } catch (error: unknown) {
    deps.logger.warn("meetings.blob_cleanup_failed", {
      organizationId,
      blobId: parsed.data,
      error: error instanceof Error ? error.name : "unknown",
    });
  }
};

const parseIsoDateOrNull = (iso: string | null | undefined): Date | null => {
  if (iso === null || iso === undefined || iso.trim() === "") {
    return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
};

const participantsToJson = (
  participants: readonly {
    readonly kind: string;
    readonly displayName: string;
    readonly email?: string | null | undefined;
    readonly external: boolean;
  }[],
): Prisma.InputJsonValue =>
  participants.map((p) => ({
    kind: p.kind,
    displayName: p.displayName,
    ...(p.email === undefined ? {} : { email: p.email }),
    external: p.external,
  }));

const decisionsToJson = (decisions: readonly MeetingDecision[]): Prisma.InputJsonValue =>
  decisions.map((d) => ({ text: d.text, status: d.status }));

const actionItemsToJson = (items: readonly MeetingActionItem[]): Prisma.InputJsonValue =>
  items.map((item) => ({
    text: item.text,
    assigneeName: item.assigneeName,
    assigneeEmail: item.assigneeEmail,
  }));

export type IngestGoogleDocInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly accessToken: string;
  readonly documentId: string;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly manual: boolean;
  readonly meetingSourceId?: MeetingSourceId | null;
  readonly googleDocUrl?: string | null;
  readonly conferenceRecord?: GoogleMeetConferenceRecord | null;
  readonly smartNoteName?: string | null;
  readonly meetingCode?: string | null;
  readonly participants?: readonly GoogleMeetParticipant[];
  readonly transcriptEntries?: readonly GoogleMeetTranscriptEntry[];
  readonly workspaceDomains?: readonly string[];
  readonly actorMemberId?: MemberId | null;
};

/**
 * Unified idempotent ingestion for one Google Doc (Gemini two-tab notes, transcript Doc, or pasted
 * non-conference Doc). Always fetches `documents.get?includeTabsContent=true`.
 */
export const ingestGoogleDoc = async (
  deps: MeetingIngestDeps,
  input: IngestGoogleDocInput,
): Promise<IngestNoteOutcome> => {
  const nowMs = deps.clock.now();
  const docRes = await getGoogleDocument(deps.outbound, input.accessToken, {
    documentId: input.documentId,
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
  });

  if (!docRes.ok) {
    const failed = mapGoogleFailure(docRes.error);
    if (failed.error === "forbidden" || failed.error === "not-found") {
      // Mark existing note cleanly without erasing previously snapshotted content or crashing the poll.
      await deps.db.meetingNote.updateMany({
        where: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          googleDocId: input.documentId,
        },
        data: {
          syncErrorCode: syncErrorCodeFor(failed.error),
          lastSyncedAt: new Date(nowMs),
        },
      });
    }
    deps.logger.warn("meetings.doc_read_failed", {
      organizationId: input.organizationId,
      projectId: input.projectId,
      sourceId: input.meetingSourceId ?? null,
      error: failed.error,
      httpStatus: failed.status,
    });
    return failed;
  }

  const parsed = parseGeminiMeetingDoc(docRes.data);
  const existing = await deps.db.meetingNote.findFirst({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      googleDocId: input.documentId,
    },
    select: {
      id: true,
      googleDocRevisionId: true,
      attendanceTrust: true,
      sourceKind: true,
      transcriptBlobId: true,
      snapshotBlobId: true,
      autoRefineTriggeredAt: true,
    },
  });

  const hasNewTranscriptSnapshot =
    (input.transcriptEntries?.length ?? 0) > 0 && existing?.transcriptBlobId === null;
  const hasNewConferenceMetadata = input.conferenceRecord !== undefined && input.conferenceRecord !== null;

  if (
    existing !== null &&
    parsed.revisionId !== null &&
    existing.googleDocRevisionId === parsed.revisionId &&
    !hasNewTranscriptSnapshot &&
    existing.snapshotBlobId !== null &&
    (!hasNewConferenceMetadata || existing.attendanceTrust !== "unknown")
  ) {
    const meetingNoteId = meetingNoteIdSchema.parse(existing.id);
    await deps.db.meetingNote.updateMany({
      where: { id: meetingNoteId, organizationId: input.organizationId, projectId: input.projectId },
      data: { lastSyncedAt: new Date(nowMs), syncErrorCode: null },
    });
    const attachedBoards = await loadProjectAttachedBoards(deps.db, input.organizationId, input.projectId);
    const { linkedTicketIds } = await linkMatchedTickets(deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      meetingNoteId,
      searchableText: parsed.searchableText,
      attachedBoards,
    });
    deps.logger.info("meetings.note_unchanged", {
      organizationId: input.organizationId,
      projectId: input.projectId,
      meetingNoteId,
      linkedCount: linkedTicketIds.length,
    });
    return {
      ok: true,
      meetingNoteId,
      action: "unchanged",
      sourceKind: existing.sourceKind,
      attendanceTrust: existing.attendanceTrust,
      linkedTicketIds,
      autoRefine: { status: "skipped", reason: existing.autoRefineTriggeredAt !== null ? "already-triggered" : "disabled" },
    };
  }

  const workspaceDomains = input.workspaceDomains ?? deps.workspaceDomains ?? [];
  const rawParticipants = input.participants ?? [];
  const attendance = classifyAttendanceDetailed(
    rawParticipants.length > 0 ? toAttendanceParticipants(rawParticipants) : null,
    workspaceDomains,
  );
  let attendanceTrust: MeetingAttendanceTrust = attendance.trust;
  if (attendanceTrust === "internal_only" && hasExternalDocEmail(parsed.actionItems, workspaceDomains)) {
    attendanceTrust = "outside_attendees";
  }

  // Snapshot `transcripts.entries` into BlobStore (`purpose: meeting_transcript`) before 30-day expiry.
  let transcriptMarkdown: string | null = null;
  let transcriptBlobId: string | null = existing?.transcriptBlobId ?? null;
  if ((input.transcriptEntries?.length ?? 0) > 0) {
    const formatted = formatTranscriptEntriesMarkdown(input.transcriptEntries ?? [], rawParticipants);
    if (formatted.trim() !== "") {
      transcriptMarkdown = formatted;
      const putTranscript = await deps.blobs.put(
        { organizationId: input.organizationId, task: null, projectId: input.projectId },
        {
          purpose: "meeting_transcript",
          contentType: "text/markdown",
          bytes: encoder.encode(formatted),
        },
      );
      if (putTranscript.ok) {
        transcriptBlobId = putTranscript.value.blobId;
      }
    }
  } else if (input.sourceKind === "transcript" && parsed.searchableText.trim() !== "") {
    transcriptMarkdown = parsed.fullNotesMarkdown ?? parsed.quickNotesMarkdown ?? parsed.searchableText;
    const putTranscript = await deps.blobs.put(
      { organizationId: input.organizationId, task: null, projectId: input.projectId },
      {
        purpose: "meeting_transcript",
        contentType: "text/markdown",
        bytes: encoder.encode(transcriptMarkdown),
      },
    );
    if (putTranscript.ok) {
      transcriptBlobId = putTranscript.value.blobId;
    }
  }

  const combinedSearchText = [parsed.searchableText, transcriptMarkdown ?? ""].filter((s) => s !== "").join("\n\n");
  const attachedBoards = await loadProjectAttachedBoards(deps.db, input.organizationId, input.projectId);
  const preMatchedKeys = extractLinkedTicketKeys(combinedSearchText, attachedBoards).map((m) => m.ticketKey);

  const meetingStartedAt = parseIsoDateOrNull(input.conferenceRecord?.startTime);
  const meetingEndedAt = parseIsoDateOrNull(input.conferenceRecord?.endTime);

  const renderedSnapshot = renderMeetingNoteForAgent({
    title: parsed.title,
    meetingStartedAt,
    attendanceTrust,
    sourceKind: input.sourceKind,
    meetingCode: input.meetingCode ?? null,
    linkedTicketKeys: preMatchedKeys,
    quickNotesMarkdown: parsed.quickNotesMarkdown,
    fullNotesMarkdown: parsed.fullNotesMarkdown,
    decisions: parsed.decisions,
    actionItems: parsed.actionItems,
    transcriptMarkdown,
    hasTranscriptBlob: transcriptBlobId !== null,
  });

  const putSnapshot = await deps.blobs.put(
    { organizationId: input.organizationId, task: null, projectId: input.projectId },
    {
      purpose: "meeting_note_snapshot",
      contentType: "text/markdown",
      bytes: encoder.encode(renderedSnapshot.markdown),
    },
  );
  const snapshotBlobId = putSnapshot.ok ? putSnapshot.value.blobId : (existing?.snapshotBlobId ?? null);

  const docUrl =
    input.googleDocUrl ?? `https://docs.google.com/document/d/${encodeURIComponent(input.documentId)}/edit`;
  const participantsJson = participantsToJson(attendance.participants);
  const decisionsJson = decisionsToJson(parsed.decisions);
  const actionItemsJson = actionItemsToJson(parsed.actionItems);

  let meetingNoteId: MeetingNoteId;
  let action: "created" | "updated";
  let currentAutoRefineTriggeredAt: Date | null;

  if (existing === null) {
    const created = await deps.db.meetingNote.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingSourceId: input.meetingSourceId ?? null,
        googleDocId: input.documentId,
        googleDocUrl: docUrl,
        googleDocRevisionId: parsed.revisionId,
        conferenceRecordName: input.conferenceRecord?.name ?? null,
        smartNoteName: input.smartNoteName ?? null,
        meetingCode: input.meetingCode ?? null,
        sourceKind: input.sourceKind,
        title: parsed.title,
        meetingStartedAt,
        meetingEndedAt,
        attendanceTrust,
        participants: participantsJson,
        decisions: decisionsJson,
        actionItems: actionItemsJson,
        quickNotesMarkdown: parsed.quickNotesMarkdown,
        fullNotesMarkdown: parsed.fullNotesMarkdown,
        snapshotBlobId,
        transcriptBlobId,
        lastSyncedAt: new Date(nowMs),
        syncErrorCode: null,
      },
      select: { id: true, autoRefineTriggeredAt: true },
    });
    meetingNoteId = meetingNoteIdSchema.parse(created.id);
    currentAutoRefineTriggeredAt = created.autoRefineTriggeredAt;
    action = "created";
  } else {
    const updated = await deps.db.meetingNote.update({
      where: { id: existing.id },
      data: {
        ...(input.meetingSourceId !== undefined ? { meetingSourceId: input.meetingSourceId } : {}),
        googleDocUrl: docUrl,
        googleDocRevisionId: parsed.revisionId,
        ...(input.conferenceRecord !== undefined && input.conferenceRecord !== null
          ? { conferenceRecordName: input.conferenceRecord.name }
          : {}),
        ...(input.smartNoteName !== undefined && input.smartNoteName !== null
          ? { smartNoteName: input.smartNoteName }
          : {}),
        ...(input.meetingCode !== undefined && input.meetingCode !== null ? { meetingCode: input.meetingCode } : {}),
        sourceKind: input.sourceKind,
        title: parsed.title,
        ...(meetingStartedAt !== null ? { meetingStartedAt } : {}),
        ...(meetingEndedAt !== null ? { meetingEndedAt } : {}),
        ...(rawParticipants.length > 0 || attendanceTrust === "outside_attendees"
          ? { attendanceTrust, participants: participantsJson }
          : {}),
        decisions: decisionsJson,
        actionItems: actionItemsJson,
        quickNotesMarkdown: parsed.quickNotesMarkdown,
        fullNotesMarkdown: parsed.fullNotesMarkdown,
        snapshotBlobId,
        ...(transcriptBlobId !== null ? { transcriptBlobId } : {}),
        lastSyncedAt: new Date(nowMs),
        syncErrorCode: null,
      },
      select: { id: true, autoRefineTriggeredAt: true },
    });
    await deleteSupersededBlobBestEffort(deps, input.organizationId, existing.snapshotBlobId, snapshotBlobId);
    await deleteSupersededBlobBestEffort(deps, input.organizationId, existing.transcriptBlobId, transcriptBlobId);
    meetingNoteId = meetingNoteIdSchema.parse(updated.id);
    currentAutoRefineTriggeredAt = updated.autoRefineTriggeredAt;
    action = "updated";
  }

  const { linkedTicketIds } = await linkMatchedTickets(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    searchableText: combinedSearchText,
    attachedBoards,
  });

  await deps.db.$transaction(async (tx) => {
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor:
        input.actorMemberId !== undefined && input.actorMemberId !== null
          ? { kind: "member", id: input.actorMemberId }
          : { kind: "system", id: null },
      action: meetingAuditActions.noteImported,
      entity: "project",
      entityId: input.projectId,
      data: meetingNoteImportedAuditData({
        meetingNoteId,
        sourceId: input.meetingSourceId ?? null,
        noteSourceKind: input.sourceKind,
        attendanceTrust,
        linkedTicketsCount: linkedTicketIds.length,
        participantCount: attendance.participants.length,
        outsideAttendeeCount: attendance.outsideCount,
        decisionCount: parsed.decisions.length,
        actionItemCount: parsed.actionItems.length,
        hasTranscript: transcriptBlobId !== null,
        manual: input.manual,
      }),
    });
  });

  const autoRefine = await evaluateAndTriggerAutoRefine(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    attendanceTrust,
    autoRefineTriggeredAt: currentAutoRefineTriggeredAt,
    quickNotesMarkdown: parsed.quickNotesMarkdown,
    fullNotesMarkdown: parsed.fullNotesMarkdown,
    decisions: parsed.decisions,
    actionItems: parsed.actionItems,
    transcriptMarkdown,
    hasTranscriptBlob: transcriptBlobId !== null,
  });

  deps.logger.info("meetings.note_imported", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    sourceId: input.meetingSourceId ?? null,
    sourceKind: input.sourceKind,
    attendanceTrust,
    action,
    linkedCount: linkedTicketIds.length,
    hasTranscript: transcriptBlobId !== null,
  });

  return {
    ok: true,
    meetingNoteId,
    action,
    sourceKind: input.sourceKind,
    attendanceTrust,
    linkedTicketIds,
    autoRefine,
  };
};

/**
 * Ingests an entries-only Meet transcript (no Google Doc destination) keyed uniquely by
 * `(projectId, conferenceRecordName)` with `googleDocId: null`.
 */
const ingestEntriesOnlyTranscript = async (
  deps: MeetingIngestDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly conferenceRecord: GoogleMeetConferenceRecord;
    readonly meetingSourceId?: MeetingSourceId | null;
    readonly meetingCode?: string | null;
    readonly participants: readonly GoogleMeetParticipant[];
    readonly entries: readonly GoogleMeetTranscriptEntry[];
    readonly workspaceDomains: readonly string[];
    readonly manual: boolean;
    readonly actorMemberId?: MemberId | null;
  },
): Promise<Extract<IngestNoteOutcome, { readonly ok: true }>> => {
  const nowMs = deps.clock.now();
  const attendance = classifyAttendanceDetailed(
    input.participants.length > 0 ? toAttendanceParticipants(input.participants) : null,
    input.workspaceDomains,
  );
  const transcriptMarkdown = formatTranscriptEntriesMarkdown(input.entries, input.participants);
  const dateLabel = input.conferenceRecord.startTime.slice(0, 10);
  const title =
    input.meetingCode !== undefined && input.meetingCode !== null
      ? `Meet transcript (${input.meetingCode}) - ${dateLabel}`
      : `Meet transcript - ${dateLabel}`;

  const putTranscript = await deps.blobs.put(
    { organizationId: input.organizationId, task: null, projectId: input.projectId },
    {
      purpose: "meeting_transcript",
      contentType: "text/markdown",
      bytes: encoder.encode(transcriptMarkdown),
    },
  );
  const transcriptBlobId = putTranscript.ok ? putTranscript.value.blobId : null;

  const attachedBoards = await loadProjectAttachedBoards(deps.db, input.organizationId, input.projectId);
  const preMatchedKeys = extractLinkedTicketKeys(`${title}\n\n${transcriptMarkdown}`, attachedBoards).map(
    (m) => m.ticketKey,
  );

  const meetingStartedAt = parseIsoDateOrNull(input.conferenceRecord.startTime);
  const meetingEndedAt = parseIsoDateOrNull(input.conferenceRecord.endTime);

  const renderedSnapshot = renderMeetingNoteForAgent({
    title,
    meetingStartedAt,
    attendanceTrust: attendance.trust,
    sourceKind: "transcript",
    meetingCode: input.meetingCode ?? null,
    linkedTicketKeys: preMatchedKeys,
    quickNotesMarkdown: null,
    fullNotesMarkdown: null,
    decisions: [],
    actionItems: [],
    transcriptMarkdown,
    hasTranscriptBlob: transcriptBlobId !== null,
  });

  const putSnapshot = await deps.blobs.put(
    { organizationId: input.organizationId, task: null, projectId: input.projectId },
    {
      purpose: "meeting_note_snapshot",
      contentType: "text/markdown",
      bytes: encoder.encode(renderedSnapshot.markdown),
    },
  );
  const snapshotBlobId = putSnapshot.ok ? putSnapshot.value.blobId : null;

  const existing = await deps.db.meetingNote.findFirst({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      conferenceRecordName: input.conferenceRecord.name,
      googleDocId: null,
    },
    select: {
      id: true,
      autoRefineTriggeredAt: true,
      snapshotBlobId: true,
      transcriptBlobId: true,
    },
  });

  const participantsJson = participantsToJson(attendance.participants);
  let meetingNoteId: MeetingNoteId;
  let action: "created" | "updated";
  let autoRefineTriggeredAt: Date | null;

  if (existing === null) {
    const created = await deps.db.meetingNote.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingSourceId: input.meetingSourceId ?? null,
        googleDocId: null,
        googleDocUrl: null,
        googleDocRevisionId: null,
        conferenceRecordName: input.conferenceRecord.name,
        smartNoteName: null,
        meetingCode: input.meetingCode ?? null,
        sourceKind: "transcript",
        title,
        meetingStartedAt,
        meetingEndedAt,
        attendanceTrust: attendance.trust,
        participants: participantsJson,
        decisions: [],
        actionItems: [],
        quickNotesMarkdown: null,
        fullNotesMarkdown: transcriptMarkdown,
        snapshotBlobId,
        transcriptBlobId,
        lastSyncedAt: new Date(nowMs),
        syncErrorCode: null,
      },
      select: { id: true, autoRefineTriggeredAt: true },
    });
    meetingNoteId = meetingNoteIdSchema.parse(created.id);
    autoRefineTriggeredAt = created.autoRefineTriggeredAt;
    action = "created";
  } else {
    const nextSnapshotBlobId = snapshotBlobId ?? existing.snapshotBlobId;
    const nextTranscriptBlobId = transcriptBlobId ?? existing.transcriptBlobId;
    const updated = await deps.db.meetingNote.update({
      where: { id: existing.id },
      data: {
        ...(input.meetingSourceId !== undefined ? { meetingSourceId: input.meetingSourceId } : {}),
        meetingCode: input.meetingCode ?? null,
        title,
        meetingStartedAt,
        meetingEndedAt,
        attendanceTrust: attendance.trust,
        participants: participantsJson,
        fullNotesMarkdown: transcriptMarkdown,
        snapshotBlobId: nextSnapshotBlobId,
        transcriptBlobId: nextTranscriptBlobId,
        lastSyncedAt: new Date(nowMs),
        syncErrorCode: null,
      },
      select: { id: true, autoRefineTriggeredAt: true },
    });
    await deleteSupersededBlobBestEffort(deps, input.organizationId, existing.snapshotBlobId, nextSnapshotBlobId);
    await deleteSupersededBlobBestEffort(deps, input.organizationId, existing.transcriptBlobId, nextTranscriptBlobId);
    meetingNoteId = meetingNoteIdSchema.parse(updated.id);
    autoRefineTriggeredAt = updated.autoRefineTriggeredAt;
    action = "updated";
  }

  const { linkedTicketIds } = await linkMatchedTickets(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    searchableText: `${title}\n\n${transcriptMarkdown}`,
    attachedBoards,
  });

  await deps.db.$transaction(async (tx) => {
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor:
        input.actorMemberId !== undefined && input.actorMemberId !== null
          ? { kind: "member", id: input.actorMemberId }
          : { kind: "system", id: null },
      action: meetingAuditActions.noteImported,
      entity: "project",
      entityId: input.projectId,
      data: meetingNoteImportedAuditData({
        meetingNoteId,
        sourceId: input.meetingSourceId ?? null,
        noteSourceKind: "transcript",
        attendanceTrust: attendance.trust,
        linkedTicketsCount: linkedTicketIds.length,
        participantCount: attendance.participants.length,
        outsideAttendeeCount: attendance.outsideCount,
        decisionCount: 0,
        actionItemCount: 0,
        hasTranscript: transcriptBlobId !== null,
        manual: input.manual,
      }),
    });
  });

  const autoRefine = await evaluateAndTriggerAutoRefine(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    attendanceTrust: attendance.trust,
    autoRefineTriggeredAt,
    quickNotesMarkdown: null,
    fullNotesMarkdown: transcriptMarkdown,
    decisions: [],
    actionItems: [],
    transcriptMarkdown,
    hasTranscriptBlob: transcriptBlobId !== null,
  });

  deps.logger.info("meetings.transcript_imported", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId,
    sourceId: input.meetingSourceId ?? null,
    attendanceTrust: attendance.trust,
    action,
    entryCount: input.entries.length,
    linkedCount: linkedTicketIds.length,
  });

  return {
    ok: true,
    meetingNoteId,
    action,
    sourceKind: "transcript",
    attendanceTrust: attendance.trust,
    linkedTicketIds,
    autoRefine,
  };
};

export type IngestConferenceRecordInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly accessToken: string;
  readonly conferenceRecord: GoogleMeetConferenceRecord;
  readonly manual: boolean;
  readonly meetingSourceId?: MeetingSourceId | null;
  readonly meetingCode?: string | null;
  readonly workspaceDomains?: readonly string[];
  readonly actorMemberId?: MemberId | null;
  readonly rateBudgetKey?: string;
};

/**
 * Inspects one Google Meet `conferenceRecord` (`smartNotes`, `transcripts`, `participants`),
 * returning `pending` when artifacts are still `STARTED`/`ENDED`, or ingesting the Gemini Doc (with
 * pre-30-day transcript + participant snapshots) or falling back to standard Meet transcripts.
 */
export const ingestConferenceRecord = async (
  deps: MeetingIngestDeps,
  input: IngestConferenceRecordInput,
): Promise<IngestConferenceOutcome> => {
  const reqOpts = {
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    ...(input.rateBudgetKey === undefined ? {} : { rateBudgetKey: input.rateBudgetKey }),
  };

  const smartNotesRes = await listSmartNotes(deps.outbound, input.accessToken, {
    ...reqOpts,
    conferenceRecordName: input.conferenceRecord.name,
  });
  if (!smartNotesRes.ok) {
    return { kind: "failed", result: mapGoogleFailure(smartNotesRes.error) };
  }

  const transcriptsRes = await listTranscripts(deps.outbound, input.accessToken, {
    ...reqOpts,
    conferenceRecordName: input.conferenceRecord.name,
  });
  if (!transcriptsRes.ok) {
    return { kind: "failed", result: mapGoogleFailure(transcriptsRes.error) };
  }

  const smartNotes = smartNotesRes.data.smartNotes;
  const transcripts = transcriptsRes.data.transcripts;

  const readySmartNote = smartNotes.find(
    (note) => note.state === "FILE_GENERATED" && note.docsDestination !== null,
  );
  const pendingSmartNote = smartNotes.find((note) => note.state === "STARTED" || note.state === "ENDED");

  if (readySmartNote === undefined && pendingSmartNote !== undefined) {
    return {
      kind: "pending",
      conferenceRecordName: input.conferenceRecord.name,
      reason: "smart_note_pending",
    };
  }

  const readyTranscript = transcripts.find((tr) => tr.state === "FILE_GENERATED");
  const pendingTranscript = transcripts.find((tr) => tr.state === "STARTED" || tr.state === "ENDED");

  if (readySmartNote === undefined && readyTranscript === undefined && pendingTranscript !== undefined) {
    return {
      kind: "pending",
      conferenceRecordName: input.conferenceRecord.name,
      reason: "transcript_pending",
    };
  }

  if (readySmartNote === undefined && readyTranscript === undefined) {
    return { kind: "no-artifacts", conferenceRecordName: input.conferenceRecord.name };
  }

  // Snapshot participants before Meet's 30-day API expiry (§2, Q411).
  const participantsRes = await listAllParticipants(deps.outbound, input.accessToken, {
    ...reqOpts,
    conferenceRecordName: input.conferenceRecord.name,
  });
  const participants = participantsRes.ok ? participantsRes.data.participants : [];

  // Snapshot speaker-attributed transcript entries whenever a transcript exists (even alongside Gemini notes).
  let transcriptEntries: readonly GoogleMeetTranscriptEntry[] = [];
  if (readyTranscript !== undefined) {
    const entriesRes = await listAllTranscriptEntries(deps.outbound, input.accessToken, {
      ...reqOpts,
      transcriptName: readyTranscript.name,
    });
    if (entriesRes.ok) {
      transcriptEntries = entriesRes.data.entries;
    }
  }

  const workspaceDomains = input.workspaceDomains ?? deps.workspaceDomains ?? [];

  if (readySmartNote?.docsDestination !== undefined && readySmartNote.docsDestination !== null) {
    const ingested = await ingestGoogleDoc(deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      accessToken: input.accessToken,
      documentId: readySmartNote.docsDestination.document,
      googleDocUrl: readySmartNote.docsDestination.exportUri,
      sourceKind: "gemini_notes",
      manual: input.manual,
      meetingSourceId: input.meetingSourceId ?? null,
      conferenceRecord: input.conferenceRecord,
      smartNoteName: readySmartNote.name,
      meetingCode: input.meetingCode ?? null,
      participants,
      transcriptEntries,
      workspaceDomains,
      actorMemberId: input.actorMemberId ?? null,
    });
    return ingested.ok
      ? { kind: "ingested", result: ingested }
      : { kind: "failed", result: ingested };
  }

  // Transcript fallback (Enterprise Starter, calls <15m, manual transcription): Doc if available, else entries-only.
  if (readyTranscript !== undefined) {
    if (readyTranscript.docsDestination !== null) {
      const docIngest = await ingestGoogleDoc(deps, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        accessToken: input.accessToken,
        documentId: readyTranscript.docsDestination.document,
        googleDocUrl: readyTranscript.docsDestination.exportUri,
        sourceKind: "transcript",
        manual: input.manual,
        meetingSourceId: input.meetingSourceId ?? null,
        conferenceRecord: input.conferenceRecord,
        smartNoteName: null,
        meetingCode: input.meetingCode ?? null,
        participants,
        transcriptEntries,
        workspaceDomains,
        actorMemberId: input.actorMemberId ?? null,
      });
      if (docIngest.ok) {
        return { kind: "ingested", result: docIngest };
      }
      // If the transcript Doc itself is 403/404 but we still have entries, preserve the entries snapshot!
      if (transcriptEntries.length === 0) {
        return { kind: "failed", result: docIngest };
      }
    }

    if (transcriptEntries.length > 0) {
      const entriesResult = await ingestEntriesOnlyTranscript(deps, {
        organizationId: input.organizationId,
        projectId: input.projectId,
        conferenceRecord: input.conferenceRecord,
        meetingSourceId: input.meetingSourceId ?? null,
        meetingCode: input.meetingCode ?? null,
        participants,
        entries: transcriptEntries,
        workspaceDomains,
        manual: input.manual,
        actorMemberId: input.actorMemberId ?? null,
      });
      return { kind: "ingested", result: entriesResult };
    }
  }

  return { kind: "no-artifacts", conferenceRecordName: input.conferenceRecord.name };
};

// ---------- Manual paste & recent-meetings picker (F-180/c3) ----------

export type ImportByUrlInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly googleConnectionId: LibraryItemId;
  /** Google Docs URL/ID (including non-conference Docs) OR Meet URL/code (`abc-defg-hij`). */
  readonly urlOrCode: string;
  readonly actorMemberId?: MemberId | null;
};

export type ImportByUrlResult =
  | { readonly ok: true; readonly result: Extract<IngestNoteOutcome, { readonly ok: true }> }
  | { readonly ok: false; readonly error: string; readonly status?: number | null };

/**
 * Direct member import by pasted Google Docs URL / ID (including in-person or third-party Docs
 * without a `conferenceRecord`) or Google Meet URL / recurring code (`abc-defg-hij`).
 */
export const importMeetingByUrl = async (
  deps: MeetingIngestDeps,
  input: ImportByUrlInput,
): Promise<ImportByUrlResult> => {
  const auth = await resolveGoogleConnectionToken(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    googleConnectionId: input.googleConnectionId,
  });
  if (!auth.ok) {
    return { ok: false, error: auth.errorCode };
  }

  const meetCode = normalizeMeetCode(input.urlOrCode);
  if (meetCode !== null) {
    const listed = await listConferenceRecords(deps.outbound, auth.accessToken, {
      filter: { meetingCode: meetCode },
      pageSize: 10,
      ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
      ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
      rateBudgetKey: auth.connectionId,
    });
    if (!listed.ok) {
      const mapped = mapGoogleFailure(listed.error);
      return { ok: false, error: mapped.error, status: mapped.status };
    }
    const latest = listed.data.conferenceRecords[0];
    if (latest === undefined) {
      return { ok: false, error: "no_conferences_found", status: 404 };
    }
    const outcome = await ingestConferenceRecord(deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      accessToken: auth.accessToken,
      conferenceRecord: latest,
      manual: true,
      meetingCode: meetCode,
      workspaceDomains: auth.workspaceDomains,
      actorMemberId: input.actorMemberId ?? null,
      rateBudgetKey: auth.connectionId,
    });
    switch (outcome.kind) {
      case "ingested":
        return { ok: true, result: outcome.result };
      case "pending":
        return { ok: false, error: outcome.reason };
      case "no-artifacts":
        return { ok: false, error: "no_artifacts" };
      case "failed":
        return { ok: false, error: outcome.result.error, status: outcome.result.status };
      default:
        return outcome satisfies never;
    }
  }

  const docId = extractGoogleDocIdFromInput(input.urlOrCode);
  if (docId !== null) {
    const docUrl = /^https?:\/\//i.test(input.urlOrCode.trim())
      ? input.urlOrCode.trim()
      : `https://docs.google.com/document/d/${encodeURIComponent(docId)}/edit`;
    const ingested = await ingestGoogleDoc(deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      accessToken: auth.accessToken,
      documentId: docId,
      googleDocUrl: docUrl,
      sourceKind: "pasted_doc",
      manual: true,
      workspaceDomains: auth.workspaceDomains,
      actorMemberId: input.actorMemberId ?? null,
    });
    return ingested.ok
      ? { ok: true, result: ingested }
      : { ok: false, error: ingested.error, status: ingested.status };
  }

  return { ok: false, error: "invalid_url_or_code", status: 400 };
};

export type RecentConferenceSummary = {
  readonly name: string;
  readonly id: string;
  readonly space: string;
  readonly startTime: string;
  readonly endTime: string | null;
  readonly expireTime: string | null;
};

/** Lists recent Google Meet conferences over the last `days` (default 30) without importing anything. */
export const listRecentConferences = async (
  deps: MeetingIngestDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly googleConnectionId: LibraryItemId;
    readonly days?: number;
    readonly pageSize?: number;
  },
): Promise<
  | { readonly ok: true; readonly conferences: readonly RecentConferenceSummary[] }
  | { readonly ok: false; readonly error: string; readonly status?: number | null }
> => {
  const auth = await resolveGoogleConnectionToken(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    googleConnectionId: input.googleConnectionId,
  });
  if (!auth.ok) {
    return { ok: false, error: auth.errorCode };
  }

  const days = Math.min(Math.max(1, Math.floor(input.days ?? 30)), 30);
  const cutoffIso = new Date(deps.clock.now() - days * 86_400_000).toISOString();
  const listed = await listConferenceRecords(deps.outbound, auth.accessToken, {
    filter: { startTimeAfter: cutoffIso },
    pageSize: input.pageSize ?? 25,
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    rateBudgetKey: auth.connectionId,
  });
  if (!listed.ok) {
    const mapped = mapGoogleFailure(listed.error);
    return { ok: false, error: mapped.error, status: mapped.status };
  }

  return {
    ok: true,
    conferences: listed.data.conferenceRecords.map((rec) => ({
      name: rec.name,
      id: rec.id,
      space: rec.space,
      startTime: rec.startTime,
      endTime: rec.endTime,
      expireTime: rec.expireTime,
    })),
  };
};

/** Imports one user-selected conference record from the recent-meetings picker into the project. */
export const importRecentConference = async (
  deps: MeetingIngestDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly googleConnectionId: LibraryItemId;
    readonly conferenceRecordName: string;
    readonly meetingCode?: string | null;
    readonly actorMemberId?: MemberId | null;
  },
): Promise<ImportByUrlResult> => {
  const normalized = normalizeConferenceRecordName(input.conferenceRecordName);
  if (normalized === null) {
    return { ok: false, error: "invalid_conference_record", status: 400 };
  }
  const auth = await resolveGoogleConnectionToken(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    googleConnectionId: input.googleConnectionId,
  });
  if (!auth.ok) {
    return { ok: false, error: auth.errorCode };
  }

  const fetched = await getConferenceRecord(deps.outbound, auth.accessToken, {
    conferenceRecordName: normalized,
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    rateBudgetKey: auth.connectionId,
  });
  if (!fetched.ok) {
    const mapped = mapGoogleFailure(fetched.error);
    return { ok: false, error: mapped.error, status: mapped.status };
  }

  const outcome = await ingestConferenceRecord(deps, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    accessToken: auth.accessToken,
    conferenceRecord: fetched.data,
    manual: true,
    meetingCode: input.meetingCode ?? null,
    workspaceDomains: auth.workspaceDomains,
    actorMemberId: input.actorMemberId ?? null,
    rateBudgetKey: auth.connectionId,
  });

  switch (outcome.kind) {
    case "ingested":
      return { ok: true, result: outcome.result };
    case "pending":
      return { ok: false, error: outcome.reason };
    case "no-artifacts":
      return { ok: false, error: "no_artifacts" };
    case "failed":
      return { ok: false, error: outcome.result.error, status: outcome.result.status };
    default:
      return outcome satisfies never;
  }
};
