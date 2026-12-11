import {
  getChangesStartPageToken,
  getConferenceRecord,
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_MIME_SHORTCUT,
  GOOGLE_MIME_VID,
  listConferenceRecords,
  listDriveChanges,
  listFolderMeetDocs,
  meetingAuditActions,
  meetingSourceAuditData,
  meetingSourcePollFailedAuditData,
} from "@ostra/domain";
import type { GoogleApiFailure, JobQueue } from "@ostra/domain";
import type { JobHandler, Jobs } from "@ostra/jobs";
import {
  libraryItemIdSchema,
  meetingSourceIdSchema,
  organizationIdSchema,
  projectIdSchema,
} from "@ostra/protocol";
import type {
  LibraryItemId,
  MeetingSourceId,
  MemberId,
  OrganizationId,
  ProjectId,
} from "@ostra/protocol";

import { resolveGoogleConnectionToken } from "./auth.ts";
import { ingestConferenceRecord, ingestGoogleDoc } from "./ingest.ts";
import type { MeetingIngestDeps } from "./ingest.ts";

// Milestone 17 (F-180, ADR 0080, ticket 06): zero-Pub/Sub `pg-boss` meeting source poller.
// - `meetings.poll-sources`: ticks every `OSTRA_MEETINGS_POLL_MINUTES` (default 5, clamped 1..60);
//   when zero enabled `MeetingSource` rows exist, returns immediately making ZERO outbound calls.
// - `drive_folder`: uses incremental `listDriveChanges` with stored `drivePageToken`, falling back
//   to `listFolderMeetDocs` (with subfolder & shortcut resolution) on initial sync or expired token.
// - `meet_space`: polls `conferenceRecords.list` by recurring `meetingCode` and enqueues
//   `meetings.poll-conference` with bounded backoff (2m, 5m, 10m, 20m, 40m up to 2h) while
//   `smartNotes` or `transcripts` are `STARTED` / `ENDED`.
// - Disconnecting a Google connection or removing a `MeetingSource` halts future polls while
//   preserving already-ingested `MeetingNote` rows.
// - Logs IDs, counts and HTTP status codes ONLY — never Doc titles, note bodies, transcripts or emails.

/** Bounded exponential backoff schedule in seconds while Meet generates notes/transcripts (spec §6). */
export const MEETING_CONFERENCE_BACKOFF_SECONDS = [120, 300, 600, 1200, 2400] as const;

/** Maximum retry window for `meetings.poll-conference` (2 hours, spec §6). */
export const MEETING_CONFERENCE_MAX_WINDOW_MS = 2 * 60 * 60 * 1000;

export const MEETINGS_POLL_MINUTES_DEFAULT = 5;
export const MEETINGS_POLL_MINUTES_MIN = 1;
export const MEETINGS_POLL_MINUTES_MAX = 60;

export type MeetingPollerDeps = MeetingIngestDeps & {
  readonly jobs: JobQueue;
};

/** Clamps `OSTRA_MEETINGS_POLL_MINUTES` to `1..60` (default `5`). */
export const clampMeetingsPollMinutes = (rawMinutes: number | undefined): number => {
  if (rawMinutes === undefined || !Number.isFinite(rawMinutes)) {
    return MEETINGS_POLL_MINUTES_DEFAULT;
  }
  return Math.min(MEETINGS_POLL_MINUTES_MAX, Math.max(MEETINGS_POLL_MINUTES_MIN, Math.floor(rawMinutes)));
};

/** Builds the 5-field cron expression for `meetings.poll-sources`. */
export const meetingsPollCron = (pollMinutes: number | undefined): string => {
  const clamped = clampMeetingsPollMinutes(pollMinutes);
  if (clamped === 1) {
    return "* * * * *";
  }
  if (clamped === 60) {
    return "0 * * * *";
  }
  return `*/${String(clamped)} * * * *`;
};

/** Computes the next backoff delay in ms for `attempt`, or `null` if the 2-hour window has expired. */
export const nextConferenceBackoffDelayMs = (
  attempt: number,
  startedAtMs: number,
  nowMs: number,
): number | null => {
  const clampedIdx = Math.min(Math.max(0, attempt), MEETING_CONFERENCE_BACKOFF_SECONDS.length - 1);
  const seconds = MEETING_CONFERENCE_BACKOFF_SECONDS[clampedIdx] ?? 2400;
  const delayMs = seconds * 1000;
  const elapsedMs = Math.max(0, nowMs - startedAtMs);
  if (elapsedMs + delayMs > MEETING_CONFERENCE_MAX_WINDOW_MS) {
    return null;
  }
  return delayMs;
};

const errorCodeAndStatusOf = (
  failure: GoogleApiFailure,
): { readonly errorCode: string; readonly httpStatus: number | null } => {
  switch (failure.kind) {
    case "forbidden":
      return { errorCode: "forbidden_403", httpStatus: 403 };
    case "not-found":
      return { errorCode: "not_found_404", httpStatus: 404 };
    case "unauthorized":
      return { errorCode: "unauthorized_401", httpStatus: 401 };
    case "rate-limited":
      return { errorCode: "rate_limited_429", httpStatus: 429 };
    case "bad-request":
      return { errorCode: "bad_request_400", httpStatus: 400 };
    case "invalid-response":
      return { errorCode: "invalid_response", httpStatus: failure.status };
    case "http-error":
      return { errorCode: `http_${String(failure.status)}`, httpStatus: failure.status };
    case "unavailable":
      return { errorCode: "unavailable", httpStatus: null };
    default: {
      failure satisfies never;
      return { errorCode: "unavailable", httpStatus: null };
    }
  }
};

const recordSourcePollFailure = async (
  deps: Pick<MeetingPollerDeps, "db" | "audit" | "clock" | "logger">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly sourceId: MeetingSourceId;
    readonly sourceKind: "drive_folder" | "meet_space";
    readonly errorCode: string;
    readonly httpStatus: number | null;
  },
): Promise<void> => {
  const nowMs = deps.clock.now();
  await deps.db.$transaction(async (tx) => {
    await tx.meetingSource.updateMany({
      where: { id: input.sourceId, organizationId: input.organizationId, projectId: input.projectId },
      data: { lastPolledAt: new Date(nowMs), lastErrorCode: input.errorCode },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor: { kind: "system", id: null },
      action: meetingAuditActions.sourcePollFailed,
      entity: "project",
      entityId: input.projectId,
      data: meetingSourcePollFailedAuditData({
        sourceId: input.sourceId,
        sourceKind: input.sourceKind,
        errorCode: input.errorCode,
        httpStatus: input.httpStatus,
      }),
    });
  });
  deps.logger.warn("meetings.source_poll_failed", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    sourceId: input.sourceId,
    sourceKind: input.sourceKind,
    errorCode: input.errorCode,
    httpStatus: input.httpStatus,
  });
};

export type PollSourceResult = {
  readonly sourceId: MeetingSourceId;
  readonly status: "ok" | "skipped" | "failed";
  readonly ingestedCount: number;
  readonly unchangedCount: number;
  readonly pendingScheduledCount: number;
  readonly failedDocCount: number;
  readonly errorCode: string | null;
};

const scheduleConferenceBackoff = async (
  deps: Pick<MeetingPollerDeps, "db" | "jobs" | "clock" | "logger">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly sourceId: MeetingSourceId;
    readonly conferenceRecordName: string;
    readonly attempt: number;
    readonly startedAtMs: number;
  },
): Promise<boolean> => {
  const nowMs = deps.clock.now();
  const delayMs = nextConferenceBackoffDelayMs(input.attempt, input.startedAtMs, nowMs);
  if (delayMs === null) {
    deps.logger.info("meetings.conference_backoff_expired", {
      organizationId: input.organizationId,
      projectId: input.projectId,
      sourceId: input.sourceId,
      attempt: input.attempt,
    });
    return false;
  }
  await deps.db.$transaction(async (tx) => {
    await deps.jobs.enqueueInTx(
      tx,
      "meetings.poll-conference",
      {
        organizationId: input.organizationId,
        projectId: input.projectId,
        sourceId: input.sourceId,
        conferenceRecordName: input.conferenceRecordName,
        attempt: input.attempt,
        startedAtMs: input.startedAtMs,
      },
      { startAfterMs: delayMs },
    );
  });
  deps.logger.info("meetings.conference_backoff_scheduled", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    sourceId: input.sourceId,
    attempt: input.attempt,
    delaySeconds: Math.round(delayMs / 1000),
  });
  return true;
};

/** Polls one `drive_folder` source (incremental changes with full folder+shortcut fallback). */
const pollDriveFolderSource = async (
  deps: MeetingPollerDeps,
  source: {
    readonly id: MeetingSourceId;
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly externalId: string;
    readonly drivePageToken: string | null;
  },
  auth: {
    readonly accessToken: string;
    readonly workspaceDomains: readonly string[];
    readonly connectionId: LibraryItemId;
  },
): Promise<PollSourceResult> => {
  const nowMs = deps.clock.now();
  const reqOpts = {
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    rateBudgetKey: auth.connectionId,
  };

  let docEntries: readonly { readonly docId: string; readonly webViewLink: string | null }[] = [];
  let nextPageToken: string | null = source.drivePageToken;
  let needFullScan = source.drivePageToken === null;

  if (!needFullScan && source.drivePageToken !== null) {
    const collected = new Map<string, string | null>();
    let cursor: string | null = source.drivePageToken;
    let newStartToken: string | null = null;
    let changesFailed: GoogleApiFailure | null = null;

    for (let page = 0; page < 20 && cursor !== null; page += 1) {
      const pageRes = await listDriveChanges(deps.outbound, auth.accessToken, {
        ...reqOpts,
        pageToken: cursor,
      });
      if (!pageRes.ok) {
        changesFailed = pageRes.error;
        break;
      }
      for (const change of pageRes.data.changes) {
        if (change.removed || change.file === null || change.file.trashed) {
          continue;
        }
        const file = change.file;
        if (file.mimeType === GOOGLE_MIME_VID) {
          continue;
        }
        // Only process items directly in this project's linked folder (strict ADR 0065 scoping).
        if (!file.parents.includes(source.externalId)) {
          continue;
        }
        if (file.mimeType === GOOGLE_MIME_DOCUMENT) {
          collected.set(file.id, file.webViewLink);
        } else if (
          file.mimeType === GOOGLE_MIME_SHORTCUT &&
          file.shortcutDetails !== null &&
          file.shortcutDetails.targetMimeType === GOOGLE_MIME_DOCUMENT
        ) {
          collected.set(file.shortcutDetails.targetId, null);
        }
      }
      if (pageRes.data.newStartPageToken !== null) {
        newStartToken = pageRes.data.newStartPageToken;
        break;
      }
      cursor = pageRes.data.nextPageToken;
    }

    if (changesFailed !== null) {
      // Expired or invalid page token falls back to a clean full folder scan + fresh startPageToken.
      if (
        changesFailed.kind === "bad-request" ||
        changesFailed.kind === "not-found" ||
        (changesFailed.kind === "http-error" && changesFailed.status === 410)
      ) {
        needFullScan = true;
      } else {
        const { errorCode, httpStatus } = errorCodeAndStatusOf(changesFailed);
        await recordSourcePollFailure(deps, {
          organizationId: source.organizationId,
          projectId: source.projectId,
          sourceId: source.id,
          sourceKind: "drive_folder",
          errorCode,
          httpStatus,
        });
        return {
          sourceId: source.id,
          status: "failed",
          ingestedCount: 0,
          unchangedCount: 0,
          pendingScheduledCount: 0,
          failedDocCount: 0,
          errorCode,
        };
      }
    } else {
      docEntries = [...collected.entries()].map(([docId, webViewLink]) => ({ docId, webViewLink }));
      if (newStartToken !== null) {
        nextPageToken = newStartToken;
      }
    }
  }

  if (needFullScan) {
    const startTokenRes = await getChangesStartPageToken(deps.outbound, auth.accessToken, reqOpts);
    const folderRes = await listFolderMeetDocs(deps.outbound, auth.accessToken, {
      ...reqOpts,
      folderId: source.externalId,
      includeSubfolders: true,
      maxDepth: 2,
      verifyShortcutTargets: true,
    });
    if (!folderRes.ok) {
      const { errorCode, httpStatus } = errorCodeAndStatusOf(folderRes.error);
      await recordSourcePollFailure(deps, {
        organizationId: source.organizationId,
        projectId: source.projectId,
        sourceId: source.id,
        sourceKind: "drive_folder",
        errorCode,
        httpStatus,
      });
      return {
        sourceId: source.id,
        status: "failed",
        ingestedCount: 0,
        unchangedCount: 0,
        pendingScheduledCount: 0,
        failedDocCount: 0,
        errorCode,
      };
    }

    docEntries = folderRes.data.docs.map((doc) => ({
      docId: doc.docId,
      webViewLink: doc.webViewLink,
    }));
    if (startTokenRes.ok) {
      nextPageToken = startTokenRes.data.startPageToken;
    }
    if (folderRes.data.skippedShortcuts.length > 0) {
      deps.logger.info("meetings.folder_shortcuts_skipped", {
        organizationId: source.organizationId,
        projectId: source.projectId,
        sourceId: source.id,
        skippedCount: folderRes.data.skippedShortcuts.length,
      });
    }
  }

  let ingestedCount = 0;
  let unchangedCount = 0;
  let failedDocCount = 0;

  for (const entry of docEntries) {
    const result = await ingestGoogleDoc(deps, {
      organizationId: source.organizationId,
      projectId: source.projectId,
      accessToken: auth.accessToken,
      documentId: entry.docId,
      googleDocUrl: entry.webViewLink,
      sourceKind: "gemini_notes",
      manual: false,
      meetingSourceId: source.id,
      workspaceDomains: auth.workspaceDomains,
    });
    if (result.ok) {
      if (result.action === "unchanged") {
        unchangedCount += 1;
      } else {
        ingestedCount += 1;
      }
    } else {
      failedDocCount += 1;
    }
  }

  await deps.db.meetingSource.updateMany({
    where: { id: source.id, organizationId: source.organizationId, projectId: source.projectId },
    data: {
      drivePageToken: nextPageToken,
      lastPolledAt: new Date(nowMs),
      lastErrorCode: null,
    },
  });

  deps.logger.info("meetings.folder_polled", {
    organizationId: source.organizationId,
    projectId: source.projectId,
    sourceId: source.id,
    docsChecked: docEntries.length,
    ingestedCount,
    unchangedCount,
    failedDocCount,
  });

  return {
    sourceId: source.id,
    status: "ok",
    ingestedCount,
    unchangedCount,
    pendingScheduledCount: 0,
    failedDocCount,
    errorCode: null,
  };
};

/** Polls one `meet_space` recurring Meet code source. */
const pollMeetSpaceSource = async (
  deps: MeetingPollerDeps,
  source: {
    readonly id: MeetingSourceId;
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly externalId: string;
  },
  auth: {
    readonly accessToken: string;
    readonly workspaceDomains: readonly string[];
    readonly connectionId: LibraryItemId;
  },
): Promise<PollSourceResult> => {
  const nowMs = deps.clock.now();
  const listed = await listConferenceRecords(deps.outbound, auth.accessToken, {
    filter: { meetingCode: source.externalId },
    pageSize: 25,
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    rateBudgetKey: auth.connectionId,
  });

  if (!listed.ok) {
    const { errorCode, httpStatus } = errorCodeAndStatusOf(listed.error);
    await recordSourcePollFailure(deps, {
      organizationId: source.organizationId,
      projectId: source.projectId,
      sourceId: source.id,
      sourceKind: "meet_space",
      errorCode,
      httpStatus,
    });
    return {
      sourceId: source.id,
      status: "failed",
      ingestedCount: 0,
      unchangedCount: 0,
      pendingScheduledCount: 0,
      failedDocCount: 0,
      errorCode,
    };
  }

  let ingestedCount = 0;
  let unchangedCount = 0;
  let pendingScheduledCount = 0;
  let failedDocCount = 0;

  for (const conference of listed.data.conferenceRecords) {
    const outcome = await ingestConferenceRecord(deps, {
      organizationId: source.organizationId,
      projectId: source.projectId,
      accessToken: auth.accessToken,
      conferenceRecord: conference,
      manual: false,
      meetingSourceId: source.id,
      meetingCode: source.externalId,
      workspaceDomains: auth.workspaceDomains,
      rateBudgetKey: auth.connectionId,
    });

    switch (outcome.kind) {
      case "ingested":
        if (outcome.result.action === "unchanged") {
          unchangedCount += 1;
        } else {
          ingestedCount += 1;
        }
        break;
      case "pending": {
        const scheduled = await scheduleConferenceBackoff(deps, {
          organizationId: source.organizationId,
          projectId: source.projectId,
          sourceId: source.id,
          conferenceRecordName: conference.name,
          attempt: 0,
          startedAtMs: nowMs,
        });
        if (scheduled) {
          pendingScheduledCount += 1;
        }
        break;
      }
      case "no-artifacts":
        break;
      case "failed":
        failedDocCount += 1;
        break;
      default:
        outcome satisfies never;
    }
  }

  await deps.db.meetingSource.updateMany({
    where: { id: source.id, organizationId: source.organizationId, projectId: source.projectId },
    data: {
      lastPolledAt: new Date(nowMs),
      lastErrorCode: null,
    },
  });

  deps.logger.info("meetings.space_polled", {
    organizationId: source.organizationId,
    projectId: source.projectId,
    sourceId: source.id,
    conferencesChecked: listed.data.conferenceRecords.length,
    ingestedCount,
    unchangedCount,
    pendingScheduledCount,
    failedDocCount,
  });

  return {
    sourceId: source.id,
    status: "ok",
    ingestedCount,
    unchangedCount,
    pendingScheduledCount,
    failedDocCount,
    errorCode: null,
  };
};

/** Polls a single `MeetingSource` by ID (used both by `meetings.poll-sources` and manual `pollNow`). */
export const pollMeetingSource = async (
  deps: MeetingPollerDeps,
  sourceId: MeetingSourceId,
): Promise<PollSourceResult> => {
  const row = await deps.db.meetingSource.findUnique({
    where: { id: sourceId },
    select: {
      id: true,
      organizationId: true,
      projectId: true,
      googleConnectionId: true,
      kind: true,
      externalId: true,
      drivePageToken: true,
      enabled: true,
    },
  });

  if (row?.enabled !== true) {
    return {
      sourceId,
      status: "skipped",
      ingestedCount: 0,
      unchangedCount: 0,
      pendingScheduledCount: 0,
      failedDocCount: 0,
      errorCode: null,
    };
  }

  const organizationId = organizationIdSchema.parse(row.organizationId);
  const projectId = projectIdSchema.parse(row.projectId);
  const parsedSourceId = meetingSourceIdSchema.parse(row.id);
  const googleConnectionId = libraryItemIdSchema.parse(row.googleConnectionId);

  const auth = await resolveGoogleConnectionToken(deps, {
    organizationId,
    projectId,
    googleConnectionId,
  });

  if (!auth.ok) {
    // Disconnected or needs_reauth connections are skipped without making outbound Google calls.
    if (auth.reason === "disconnected" || auth.reason === "needs-reauth" || auth.reason === "not-found") {
      return {
        sourceId: parsedSourceId,
        status: "skipped",
        ingestedCount: 0,
        unchangedCount: 0,
        pendingScheduledCount: 0,
        failedDocCount: 0,
        errorCode: auth.errorCode,
      };
    }
    await recordSourcePollFailure(deps, {
      organizationId,
      projectId,
      sourceId: parsedSourceId,
      sourceKind: row.kind,
      errorCode: auth.errorCode,
      httpStatus: null,
    });
    return {
      sourceId: parsedSourceId,
      status: "failed",
      ingestedCount: 0,
      unchangedCount: 0,
      pendingScheduledCount: 0,
      failedDocCount: 0,
      errorCode: auth.errorCode,
    };
  }

  switch (row.kind) {
    case "drive_folder":
      return pollDriveFolderSource(
        deps,
        {
          id: parsedSourceId,
          organizationId,
          projectId,
          externalId: row.externalId,
          drivePageToken: row.drivePageToken,
        },
        auth,
      );
    case "meet_space":
      return pollMeetSpaceSource(
        deps,
        {
          id: parsedSourceId,
          organizationId,
          projectId,
          externalId: row.externalId,
        },
        auth,
      );
    default:
      return row.kind satisfies never;
  }
};

export type PollAllSourcesSummary = {
  readonly sourcesFound: number;
  readonly results: readonly PollSourceResult[];
};

/**
 * Iterates all enabled `MeetingSource` rows whose Google connection is active.
 * When zero such sources exist, returns immediately making ZERO outbound requests (F-180/c6).
 */
export const pollAllMeetingSources = async (deps: MeetingPollerDeps): Promise<PollAllSourcesSummary> => {
  const activeSources = await deps.db.meetingSource.findMany({
    where: {
      enabled: true,
      googleConnection: {
        removedAt: null,
        healthState: "active",
      },
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });

  if (activeSources.length === 0) {
    return { sourcesFound: 0, results: [] };
  }

  const results: PollSourceResult[] = [];
  for (const row of activeSources) {
    const sourceId = meetingSourceIdSchema.parse(row.id);
    const result = await pollMeetingSource(deps, sourceId);
    results.push(result);
  }

  return { sourcesFound: activeSources.length, results };
};

export type PollConferencePayload = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly sourceId: MeetingSourceId;
  readonly conferenceRecordName: string;
  readonly attempt: number;
  readonly startedAtMs: number;
};

export type PollConferenceOutcome =
  | { readonly status: "ingested"; readonly meetingNoteId: string }
  | { readonly status: "requeued"; readonly nextAttempt: number }
  | { readonly status: "expired-window" }
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "failed"; readonly error: string; readonly httpStatus: number | null };

/**
 * Executes one backoff check for a conference whose artifacts were `STARTED` or `ENDED`,
 * re-scheduling until `FILE_GENERATED` or the 2-hour window expires.
 */
export const runPollConference = async (
  deps: MeetingPollerDeps,
  payload: PollConferencePayload,
): Promise<PollConferenceOutcome> => {
  const source = await deps.db.meetingSource.findFirst({
    where: {
      id: payload.sourceId,
      organizationId: payload.organizationId,
      projectId: payload.projectId,
      enabled: true,
      googleConnection: {
        removedAt: null,
        healthState: "active",
      },
    },
    select: {
      id: true,
      googleConnectionId: true,
      externalId: true,
    },
  });

  if (source === null) {
    return { status: "skipped", reason: "source-inactive" };
  }

  const auth = await resolveGoogleConnectionToken(deps, {
    organizationId: payload.organizationId,
    projectId: payload.projectId,
    googleConnectionId: libraryItemIdSchema.parse(source.googleConnectionId),
  });
  if (!auth.ok) {
    return { status: "skipped", reason: auth.errorCode };
  }

  const fetched = await getConferenceRecord(deps.outbound, auth.accessToken, {
    conferenceRecordName: payload.conferenceRecordName,
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    ...(deps.rateBudget === undefined ? {} : { rateBudget: deps.rateBudget }),
    rateBudgetKey: auth.connectionId,
  });

  if (!fetched.ok) {
    const { errorCode, httpStatus } = errorCodeAndStatusOf(fetched.error);
    deps.logger.warn("meetings.poll_conference_failed", {
      organizationId: payload.organizationId,
      projectId: payload.projectId,
      sourceId: payload.sourceId,
      errorCode,
      httpStatus,
    });
    return { status: "failed", error: errorCode, httpStatus };
  }

  const outcome = await ingestConferenceRecord(deps, {
    organizationId: payload.organizationId,
    projectId: payload.projectId,
    accessToken: auth.accessToken,
    conferenceRecord: fetched.data,
    manual: false,
    meetingSourceId: payload.sourceId,
    meetingCode: source.externalId,
    workspaceDomains: auth.workspaceDomains,
    rateBudgetKey: auth.connectionId,
  });

  switch (outcome.kind) {
    case "ingested":
      return { status: "ingested", meetingNoteId: outcome.result.meetingNoteId };
    case "pending": {
      const nextAttempt = payload.attempt + 1;
      const scheduled = await scheduleConferenceBackoff(deps, {
        organizationId: payload.organizationId,
        projectId: payload.projectId,
        sourceId: payload.sourceId,
        conferenceRecordName: payload.conferenceRecordName,
        attempt: nextAttempt,
        startedAtMs: payload.startedAtMs,
      });
      return scheduled ? { status: "requeued", nextAttempt } : { status: "expired-window" };
    }
    case "no-artifacts":
      return { status: "skipped", reason: "no-artifacts" };
    case "failed":
      return { status: "failed", error: outcome.result.error, httpStatus: outcome.result.status };
    default:
      return outcome satisfies never;
  }
};

/** Disconnect hook: marks a Google connection disconnected & disables its meeting sources while keeping all `MeetingNote` rows. */
export const disconnectGoogleMeetingConnection = async (
  deps: Pick<MeetingPollerDeps, "db" | "clock" | "logger">,
  input: {
    readonly organizationId: OrganizationId;
    readonly googleConnectionId: LibraryItemId;
  },
): Promise<{ readonly sourcesDisabled: number }> => {
  const nowMs = deps.clock.now();
  const result = await deps.db.$transaction(async (tx) => {
    await tx.libraryItem.updateMany({
      where: { id: input.googleConnectionId, organizationId: input.organizationId },
      data: { healthState: "disconnected", lastHealthCheckAt: new Date(nowMs) },
    });
    const updated = await tx.meetingSource.updateMany({
      where: {
        organizationId: input.organizationId,
        googleConnectionId: input.googleConnectionId,
        enabled: true,
      },
      data: { enabled: false },
    });
    return updated.count;
  });
  deps.logger.info("meetings.connection_disconnected", {
    organizationId: input.organizationId,
    googleConnectionId: input.googleConnectionId,
    sourcesDisabled: result,
  });
  return { sourcesDisabled: result };
};

/** Removes a `MeetingSource` while preserving all already-ingested `MeetingNote` rows (`onDelete: SetNull`). */
export const removeMeetingSource = async (
  deps: Pick<MeetingPollerDeps, "db" | "audit" | "clock" | "logger">,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly sourceId: MeetingSourceId;
    readonly actorMemberId?: MemberId | null;
  },
): Promise<{ readonly removed: boolean }> => {
  const existing = await deps.db.meetingSource.findFirst({
    where: {
      id: input.sourceId,
      organizationId: input.organizationId,
      projectId: input.projectId,
    },
    select: { id: true, kind: true, googleConnectionId: true },
  });
  if (existing === null) {
    return { removed: false };
  }
  await deps.db.$transaction(async (tx) => {
    await tx.meetingSource.delete({
      where: { id: existing.id },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor:
        input.actorMemberId !== undefined && input.actorMemberId !== null
          ? { kind: "member", id: input.actorMemberId }
          : { kind: "system", id: null },
      action: meetingAuditActions.sourceRemoved,
      entity: "project",
      entityId: input.projectId,
      data: meetingSourceAuditData({
        sourceId: input.sourceId,
        sourceKind: existing.kind,
        googleConnectionId: libraryItemIdSchema.parse(existing.googleConnectionId),
      }),
    });
  });
  deps.logger.info("meetings.source_removed", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    sourceId: input.sourceId,
  });
  return { removed: true };
};

/** `meetings.poll-sources` pg-boss worker handler. */
export const pollSourcesHandler =
  (deps: MeetingPollerDeps): JobHandler<"meetings.poll-sources"> =>
  async (context) => {
    if ("sourceId" in context.payload) {
      await pollMeetingSource(deps, context.payload.sourceId);
      return;
    }
    await pollAllMeetingSources(deps);
  };

/** `meetings.poll-conference` pg-boss worker handler. */
export const pollConferenceHandler =
  (deps: MeetingPollerDeps): JobHandler<"meetings.poll-conference"> =>
  async (context) => {
    await runPollConference(deps, context.payload);
  };

/** Schedules `meetings.poll-sources` every `OSTRA_MEETINGS_POLL_MINUTES` (default 5, clamped 1..60). */
export const ensureMeetingsPollSchedule = async (
  jobs: Pick<Jobs, "schedule">,
  pollMinutes?: number,
): Promise<void> => {
  await jobs.schedule("meetings.poll-sources", "meetings-poll-sources", meetingsPollCron(pollMinutes), {});
};
