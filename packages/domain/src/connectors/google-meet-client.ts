import { z } from "zod";

import { callOut, jsonOf } from "../library/outbound.ts";
import type { OutboundDeps } from "../library/outbound.ts";
import {
  classifyGoogleHttpFailure,
  escapeDriveQueryLiteral,
  getGoogleDriveFileMetadata,
  GOOGLE_CLIENT_DEFAULT_DEADLINE_MS,
  GOOGLE_CLIENT_MAX_BODY_BYTES,
  resolveGoogleEndpoints,
} from "./google-docs-client.ts";
import type { GoogleApiFailure, GoogleApiResult } from "./google-docs-client.ts";

// Milestone 17 (F-180, F-181, ADR 0080, ticket 04): pure, strictly typed Google Meet REST v2
// client and Drive v3 folder, shortcut and incremental changes reader built on Node `fetch` (via
// `outbound.ts` SSRF guards) and tolerant Zod boundary schemas. Zero new npm dependencies.
// Never logs or returns tokens, meeting titles, transcript text, or attendee emails in errors.

export const GOOGLE_MEET_READ_RATE_LIMIT_PER_MINUTE = 600;
export const GOOGLE_MEET_RATE_WINDOW_MS = 60_000;

export const GOOGLE_MIME_DOCUMENT = "application/vnd.google-apps.document";
export const GOOGLE_MIME_FOLDER = "application/vnd.google-apps.folder";
export const GOOGLE_MIME_SHORTCUT = "application/vnd.google-apps.shortcut";
export const GOOGLE_MIME_VID = "application/vnd.google-apps.vid";

const DRIVE_FOLDER_ITEM_FIELDS =
  "files(id,name,mimeType,modifiedTime,webViewLink,driveId,parents,trashed,shortcutDetails(targetId,targetMimeType)),nextPageToken";
const DRIVE_CHANGES_FIELDS =
  "kind,nextPageToken,newStartPageToken,changes(fileId,removed,time,file(id,name,mimeType,modifiedTime,webViewLink,driveId,parents,trashed,shortcutDetails(targetId,targetMimeType)))";

const DEFAULT_MAX_PAGES = 50;
const MEET_CODE_PATTERN = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

// --- Rate budget tracker (600 read requests/min/user, research §2 + 429 Retry-After cooldown) ---

export type RateBudgetDecision =
  | { readonly allowed: true; readonly remaining: number; readonly resetAtMs: number }
  | { readonly allowed: false; readonly remaining: 0; readonly retryAfterSeconds: number; readonly resetAtMs: number };

export type GoogleMeetRateBudget = {
  readonly limit: number;
  readonly windowMs: number;
  readonly consume: (key?: string, cost?: number) => RateBudgetDecision;
  readonly recordRateLimited: (key: string, retryAfterSeconds: number | null) => void;
  readonly remaining: (key?: string) => number;
};

type BudgetBucket = {
  timestamps: number[];
  cooldownUntilMs: number;
};

/**
 * Sliding-window per-user rate budget tracker for Google Meet REST v2 (default 600 read req/min,
 * ADR 0080 / research §2) and `429 Retry-After` server cooldowns.
 */
export const createGoogleMeetRateBudget = (
  options: {
    readonly limit?: number;
    readonly windowMs?: number;
    readonly nowMs?: () => number;
  } = {},
): GoogleMeetRateBudget => {
  const limit = Math.max(1, Math.floor(options.limit ?? GOOGLE_MEET_READ_RATE_LIMIT_PER_MINUTE));
  const windowMs = Math.max(1_000, Math.floor(options.windowMs ?? GOOGLE_MEET_RATE_WINDOW_MS));
  const nowFn = options.nowMs ?? (() => Date.now());
  const buckets = new Map<string, BudgetBucket>();

  const getBucket = (key: string): BudgetBucket => {
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { timestamps: [], cooldownUntilMs: 0 };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  const prune = (bucket: BudgetBucket, now: number): void => {
    const cutoff = now - windowMs;
    if (bucket.timestamps.length > 0 && (bucket.timestamps[0] ?? now) <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    }
  };

  return {
    limit,
    windowMs,
    consume: (key = "default", cost = 1): RateBudgetDecision => {
      const now = nowFn();
      const units = Math.max(1, Math.floor(cost));
      const bucket = getBucket(key);
      prune(bucket, now);

      if (bucket.cooldownUntilMs > now) {
        const retryAfterSeconds = Math.max(1, Math.ceil((bucket.cooldownUntilMs - now) / 1000));
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds,
          resetAtMs: bucket.cooldownUntilMs,
        };
      }

      if (bucket.timestamps.length + units > limit) {
        const oldest = bucket.timestamps[0] ?? now;
        const resetAtMs = oldest + windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds,
          resetAtMs,
        };
      }

      for (let i = 0; i < units; i += 1) {
        bucket.timestamps.push(now);
      }
      const oldest = bucket.timestamps[0] ?? now;
      return {
        allowed: true,
        remaining: Math.max(0, limit - bucket.timestamps.length),
        resetAtMs: oldest + windowMs,
      };
    },
    recordRateLimited: (key: string, retryAfterSeconds: number | null): void => {
      const now = nowFn();
      const bucket = getBucket(key);
      const waitMs = Math.max(1, retryAfterSeconds ?? 1) * 1000;
      bucket.cooldownUntilMs = Math.max(bucket.cooldownUntilMs, now + waitMs);
    },
    remaining: (key = "default"): number => {
      const now = nowFn();
      const bucket = buckets.get(key);
      if (bucket === undefined) {
        return limit;
      }
      prune(bucket, now);
      if (bucket.cooldownUntilMs > now) {
        return 0;
      }
      return Math.max(0, limit - bucket.timestamps.length);
    },
  };
};

// --- URL, Meet code & resource path helpers ---

/**
 * Normalizes a recurring Google Meet code (`abc-defg-hij`, `ABC-DEFG-HIJ`, or
 * `https://meet.google.com/abc-defg-hij?...`) to lowercase `abc-defg-hij`, or `null` if invalid.
 */
export const normalizeMeetCode = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  let candidate = trimmed;
  if (/^https?:\/\//i.test(trimmed) && URL.canParse(trimmed)) {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "meet.google.com") {
      return null;
    }
    const firstSegment = parsed.pathname.split("/").find((seg) => seg.length > 0);
    if (firstSegment === undefined) {
      return null;
    }
    candidate = firstSegment;
  }
  const normalized = candidate.toLowerCase();
  return MEET_CODE_PATTERN.test(normalized) ? normalized : null;
};

/**
 * Extracts a Google Docs document ID from a Google Docs URL
 * (`https://docs.google.com/document/d/<id>/edit...` or `/u/0/d/<id>`) or a bare document ID.
 */
export const extractGoogleDocIdFromInput = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!URL.canParse(trimmed)) {
      return null;
    }
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "docs.google.com" && host !== "drive.google.com") {
      return null;
    }
    const docMatch = /\/(?:document\/(?:u\/\d+\/)?d|file\/d)\/([A-Za-z0-9_-]{8,128})(?:\/|$)/.exec(parsed.pathname);
    if (docMatch?.[1] !== undefined) {
      return docMatch[1];
    }
    const idParam = parsed.searchParams.get("id");
    if (idParam !== null && DOC_ID_PATTERN.test(idParam)) {
      return idParam;
    }
    return null;
  }
  return DOC_ID_PATTERN.test(trimmed) ? trimmed : null;
};

const normalizeSafePathSegments = (raw: string): readonly string[] | null => {
  const trimmed = raw.trim().replace(/^\/+/, "");
  if (trimmed === "") {
    return null;
  }
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === ".." || segment.includes("\\") || segment.includes("?") || segment.includes("#")) {
      return null;
    }
  }
  return segments;
};

/** Normalizes a conference record ID or resource name into `conferenceRecords/{id}`. */
export const normalizeConferenceRecordName = (nameOrId: string): string | null => {
  const segments = normalizeSafePathSegments(nameOrId);
  if (segments === null) {
    return null;
  }
  if (segments.length === 1 && segments[0] !== undefined) {
    return `conferenceRecords/${encodeURIComponent(segments[0])}`;
  }
  if (segments.length === 2 && segments[0] === "conferenceRecords" && segments[1] !== undefined) {
    return `conferenceRecords/${encodeURIComponent(segments[1])}`;
  }
  return null;
};

const normalizeSubResourcePath = (
  resourceName: string,
  expectedShape: "smartNote" | "transcript",
): string | null => {
  const segments = normalizeSafePathSegments(resourceName);
  if (segments?.length !== 4) {
    return null;
  }
  const [root, confId, collection, itemId] = segments;
  const expectedCollection = expectedShape === "smartNote" ? "smartNotes" : "transcripts";
  if (root !== "conferenceRecords" || collection !== expectedCollection || confId === undefined || itemId === undefined) {
    return null;
  }
  return `conferenceRecords/${encodeURIComponent(confId)}/${expectedCollection}/${encodeURIComponent(itemId)}`;
};

// --- Meet REST v2 EBNF filter builder ---

export type MeetConferenceFilter = {
  /** Recurring or one-off meeting code (`abc-defg-hij` or `https://meet.google.com/abc-defg-hij`). */
  readonly meetingCode?: string;
  /** Space name (`spaces/<id>` or bare `<id>`). */
  readonly spaceName?: string;
  /** Inclusive lower bound on `start_time` (`start_time >= "..."`). */
  readonly startTimeAfter?: string;
  /** Inclusive upper bound on `start_time` (`start_time <= "..."`). */
  readonly startTimeBefore?: string;
  /** Strict lower bound on `start_time` (`start_time > "..."`). */
  readonly startTimeGt?: string;
  /** Strict upper bound on `start_time` (`start_time < "..."`). */
  readonly startTimeLt?: string;
  /** When `true`, filters ongoing calls (`end_time IS NULL`); when `false`, ended calls (`end_time IS NOT NULL`). */
  readonly endTimeIsNull?: boolean;
};

const escapeMeetEbnfString = (value: string): string => value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

/** Builds a Google Meet REST v2 EBNF `filter` expression for `conferenceRecords.list`. */
export const buildMeetConferenceFilter = (filter: MeetConferenceFilter): string => {
  const clauses: string[] = [];

  if (filter.meetingCode !== undefined && filter.meetingCode.trim() !== "") {
    const normalized = normalizeMeetCode(filter.meetingCode) ?? filter.meetingCode.trim().toLowerCase();
    clauses.push(`space.meeting_code = "${escapeMeetEbnfString(normalized)}"`);
  }

  if (filter.spaceName !== undefined && filter.spaceName.trim() !== "") {
    const trimmedSpace = filter.spaceName.trim();
    const fullSpace = trimmedSpace.startsWith("spaces/") ? trimmedSpace : `spaces/${trimmedSpace}`;
    clauses.push(`space.name = "${escapeMeetEbnfString(fullSpace)}"`);
  }

  if (filter.startTimeAfter !== undefined && filter.startTimeAfter.trim() !== "") {
    clauses.push(`start_time >= "${escapeMeetEbnfString(filter.startTimeAfter.trim())}"`);
  }

  if (filter.startTimeGt !== undefined && filter.startTimeGt.trim() !== "") {
    clauses.push(`start_time > "${escapeMeetEbnfString(filter.startTimeGt.trim())}"`);
  }

  if (filter.startTimeBefore !== undefined && filter.startTimeBefore.trim() !== "") {
    clauses.push(`start_time <= "${escapeMeetEbnfString(filter.startTimeBefore.trim())}"`);
  }

  if (filter.startTimeLt !== undefined && filter.startTimeLt.trim() !== "") {
    clauses.push(`start_time < "${escapeMeetEbnfString(filter.startTimeLt.trim())}"`);
  }

  if (filter.endTimeIsNull === true) {
    clauses.push("end_time IS NULL");
  } else if (filter.endTimeIsNull === false) {
    clauses.push("end_time IS NOT NULL");
  }

  return clauses.join(" AND ");
};

// --- Shared GET helper with rate budget tracking & tolerant JSON parsing ---

type MeetRequestOptions = {
  readonly apiBaseUrlOverride?: string | null;
  readonly deadlineMs?: number;
  readonly rateBudget?: GoogleMeetRateBudget;
  readonly rateBudgetKey?: string;
};

const performGoogleGet = async <T,>(
  deps: OutboundDeps,
  accessToken: string,
  url: string,
  schema: z.ZodType<T>,
  options: MeetRequestOptions,
): Promise<GoogleApiResult<T>> => {
  const budgetKey = options.rateBudgetKey ?? "default";
  if (options.rateBudget !== undefined) {
    const decision = options.rateBudget.consume(budgetKey, 1);
    if (!decision.allowed) {
      return {
        ok: false,
        error: {
          kind: "rate-limited",
          status: 429,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      };
    }
  }

  const res = await callOut(deps, url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(options.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });

  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    const failure = classifyGoogleHttpFailure(res.answer.status, res.answer.headers);
    if (failure.kind === "rate-limited" && options.rateBudget !== undefined) {
      options.rateBudget.recordRateLimited(budgetKey, failure.retryAfterSeconds);
    }
    return { ok: false, error: failure };
  }
  const parsed = schema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: parsed.data };
};

// --- Meet REST v2 tolerant Zod boundary schemas & domain types ---

export const MEET_ARTIFACT_STATES = ["STATE_UNSPECIFIED", "STARTED", "ENDED", "FILE_GENERATED"] as const;
export type MeetArtifactState = (typeof MEET_ARTIFACT_STATES)[number];

const meetArtifactStateSchema = z.enum(MEET_ARTIFACT_STATES);

const meetDocsDestinationSchema = z.looseObject({
  document: z.string().min(1),
  exportUri: z.string().optional(),
});

const meetConferenceRecordSchema = z.looseObject({
  name: z.string().min(1),
  startTime: z.string().min(1),
  endTime: z.string().optional(),
  expireTime: z.string().optional(),
  space: z.string().min(1),
});

const meetConferenceRecordsListSchema = z.looseObject({
  conferenceRecords: z.array(meetConferenceRecordSchema).optional(),
  nextPageToken: z.string().optional(),
});

const meetSmartNoteSchema = z.looseObject({
  name: z.string().min(1),
  state: meetArtifactStateSchema,
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  docsDestination: meetDocsDestinationSchema.optional(),
});

const meetSmartNotesListSchema = z.looseObject({
  smartNotes: z.array(meetSmartNoteSchema).optional(),
  nextPageToken: z.string().optional(),
});

const meetTranscriptSchema = z.looseObject({
  name: z.string().min(1),
  state: meetArtifactStateSchema,
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  docsDestination: meetDocsDestinationSchema.optional(),
});

const meetTranscriptsListSchema = z.looseObject({
  transcripts: z.array(meetTranscriptSchema).optional(),
  nextPageToken: z.string().optional(),
});

const meetTranscriptEntrySchema = z.looseObject({
  name: z.string().min(1),
  participant: z.string().min(1),
  text: z.string(),
  languageCode: z.string().optional(),
  startTime: z.string().min(1),
  endTime: z.string().optional(),
});

const meetTranscriptEntriesListSchema = z.looseObject({
  transcriptEntries: z.array(meetTranscriptEntrySchema).optional(),
  nextPageToken: z.string().optional(),
});

const meetParticipantSchema = z.looseObject({
  name: z.string().min(1),
  earliestStartTime: z.string().optional(),
  latestEndTime: z.string().optional(),
  signedinUser: z
    .looseObject({
      user: z.string().optional(),
      displayName: z.string().optional(),
    })
    .optional(),
  anonymousUser: z
    .looseObject({
      displayName: z.string().optional(),
    })
    .optional(),
  phoneUser: z
    .looseObject({
      displayName: z.string().optional(),
    })
    .optional(),
});

const meetParticipantsListSchema = z.looseObject({
  participants: z.array(meetParticipantSchema).optional(),
  nextPageToken: z.string().optional(),
});

export type GoogleMeetDocsDestination = {
  readonly document: string;
  readonly exportUri: string | null;
};

export type GoogleMeetConferenceRecord = {
  readonly name: string;
  readonly id: string;
  readonly startTime: string;
  readonly endTime: string | null;
  readonly expireTime: string | null;
  readonly space: string;
};

export type GoogleMeetConferenceRecordsPage = {
  readonly conferenceRecords: readonly GoogleMeetConferenceRecord[];
  readonly nextPageToken: string | null;
};

export type GoogleMeetSmartNote = {
  readonly name: string;
  readonly state: MeetArtifactState;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly docsDestination: GoogleMeetDocsDestination | null;
};

export type GoogleMeetSmartNotesPage = {
  readonly smartNotes: readonly GoogleMeetSmartNote[];
  readonly nextPageToken: string | null;
};

export type GoogleMeetTranscript = {
  readonly name: string;
  readonly state: MeetArtifactState;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly docsDestination: GoogleMeetDocsDestination | null;
};

export type GoogleMeetTranscriptsPage = {
  readonly transcripts: readonly GoogleMeetTranscript[];
  readonly nextPageToken: string | null;
};

export type GoogleMeetTranscriptEntry = {
  readonly name: string;
  readonly participant: string;
  readonly text: string;
  readonly languageCode: string | null;
  readonly startTime: string;
  readonly endTime: string | null;
};

export type GoogleMeetTranscriptEntriesPage = {
  readonly transcriptEntries: readonly GoogleMeetTranscriptEntry[];
  readonly nextPageToken: string | null;
};

export type GoogleMeetParticipantIdentity =
  | { readonly kind: "signedinUser"; readonly user: string | null; readonly displayName: string }
  | { readonly kind: "anonymousUser"; readonly displayName: string }
  | { readonly kind: "phoneUser"; readonly displayName: string }
  | { readonly kind: "unknown"; readonly displayName: string };

export type GoogleMeetParticipant = {
  readonly name: string;
  readonly identity: GoogleMeetParticipantIdentity;
  readonly earliestStartTime: string | null;
  readonly latestEndTime: string | null;
};

export type GoogleMeetParticipantsPage = {
  readonly participants: readonly GoogleMeetParticipant[];
  readonly nextPageToken: string | null;
};

const extractConferenceId = (name: string): string => {
  const parts = name.split("/");
  return parts[parts.length - 1] ?? name;
};

const toConferenceRecord = (raw: z.infer<typeof meetConferenceRecordSchema>): GoogleMeetConferenceRecord => ({
  name: raw.name,
  id: extractConferenceId(raw.name),
  startTime: raw.startTime,
  endTime: raw.endTime ?? null,
  expireTime: raw.expireTime ?? null,
  space: raw.space,
});

const toDocsDestination = (
  raw: z.infer<typeof meetDocsDestinationSchema> | undefined,
): GoogleMeetDocsDestination | null =>
  raw === undefined
    ? null
    : {
        document: raw.document,
        exportUri: raw.exportUri ?? null,
      };

const toSmartNote = (raw: z.infer<typeof meetSmartNoteSchema>): GoogleMeetSmartNote => ({
  name: raw.name,
  state: raw.state,
  startTime: raw.startTime ?? null,
  endTime: raw.endTime ?? null,
  docsDestination: toDocsDestination(raw.docsDestination),
});

const toTranscript = (raw: z.infer<typeof meetTranscriptSchema>): GoogleMeetTranscript => ({
  name: raw.name,
  state: raw.state,
  startTime: raw.startTime ?? null,
  endTime: raw.endTime ?? null,
  docsDestination: toDocsDestination(raw.docsDestination),
});

const toTranscriptEntry = (raw: z.infer<typeof meetTranscriptEntrySchema>): GoogleMeetTranscriptEntry => ({
  name: raw.name,
  participant: raw.participant,
  text: raw.text,
  languageCode: raw.languageCode ?? null,
  startTime: raw.startTime,
  endTime: raw.endTime ?? null,
});

const toParticipantIdentity = (raw: z.infer<typeof meetParticipantSchema>): GoogleMeetParticipantIdentity => {
  if (raw.signedinUser !== undefined) {
    return {
      kind: "signedinUser",
      user: raw.signedinUser.user ?? null,
      displayName: raw.signedinUser.displayName ?? "",
    };
  }
  if (raw.anonymousUser !== undefined) {
    return {
      kind: "anonymousUser",
      displayName: raw.anonymousUser.displayName ?? "",
    };
  }
  if (raw.phoneUser !== undefined) {
    return {
      kind: "phoneUser",
      displayName: raw.phoneUser.displayName ?? "",
    };
  }
  return { kind: "unknown", displayName: "" };
};

const toParticipant = (raw: z.infer<typeof meetParticipantSchema>): GoogleMeetParticipant => ({
  name: raw.name,
  identity: toParticipantIdentity(raw),
  earliestStartTime: raw.earliestStartTime ?? null,
  latestEndTime: raw.latestEndTime ?? null,
});

/** Whether a Meet conference record has reached its 30-day API `expireTime` (ADR 0080 / research §2). */
export const isConferenceRecordExpired = (
  record: Pick<GoogleMeetConferenceRecord, "expireTime">,
  nowMs: number = Date.now(),
): boolean => {
  if (record.expireTime === null) {
    return false;
  }
  const expireMs = Date.parse(record.expireTime);
  return Number.isFinite(expireMs) && expireMs <= nowMs;
};

/** Whether a Google API failure indicates an expired 30-day Meet resource or deleted Doc (`404`). */
export const isGoogleMeetNotFoundOrExpired = (error: GoogleApiFailure): boolean => error.kind === "not-found";

// --- Meet REST v2 API methods ---

/** Lists Meet `conferenceRecords` in descending `startTime` order with optional EBNF `filter` and pagination. */
export const listConferenceRecords = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly filter?: string | MeetConferenceFilter;
    readonly pageSize?: number;
    readonly pageToken?: string;
  } = {},
): Promise<GoogleApiResult<GoogleMeetConferenceRecordsPage>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.meetBaseUrl}/v2/conferenceRecords`);
  const filterStr =
    input.filter === undefined
      ? ""
      : typeof input.filter === "string"
        ? input.filter.trim()
        : buildMeetConferenceFilter(input.filter);
  if (filterStr !== "") {
    url.searchParams.set("filter", filterStr);
  }
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), meetConferenceRecordsListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      conferenceRecords: (res.data.conferenceRecords ?? []).map(toConferenceRecord),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

/** Fetches a single Meet `conferenceRecord` by ID or `conferenceRecords/{id}` name. */
export const getConferenceRecord = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly conferenceRecordName: string;
  },
): Promise<GoogleApiResult<GoogleMeetConferenceRecord>> => {
  const normalizedPath = normalizeConferenceRecordName(input.conferenceRecordName);
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const res = await performGoogleGet(
    deps,
    accessToken,
    `${endpoints.meetBaseUrl}/v2/${normalizedPath}`,
    meetConferenceRecordSchema,
    input,
  );
  if (!res.ok) {
    return res;
  }
  return { ok: true, data: toConferenceRecord(res.data) };
};

/** Lists Gemini `smartNotes` for a conference record (`STARTED` → `ENDED` → `FILE_GENERATED`). */
export const listSmartNotes = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly conferenceRecordName: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
  },
): Promise<GoogleApiResult<GoogleMeetSmartNotesPage>> => {
  const normalizedPath = normalizeConferenceRecordName(input.conferenceRecordName);
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.meetBaseUrl}/v2/${normalizedPath}/smartNotes`);
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), meetSmartNotesListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      smartNotes: (res.data.smartNotes ?? []).map(toSmartNote),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

/** Fetches a single Gemini `smartNote` resource (`conferenceRecords/{id}/smartNotes/{noteId}`). */
export const getSmartNote = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly name: string;
  },
): Promise<GoogleApiResult<GoogleMeetSmartNote>> => {
  const normalizedPath = normalizeSubResourcePath(input.name, "smartNote");
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const res = await performGoogleGet(
    deps,
    accessToken,
    `${endpoints.meetBaseUrl}/v2/${normalizedPath}`,
    meetSmartNoteSchema,
    input,
  );
  if (!res.ok) {
    return res;
  }
  return { ok: true, data: toSmartNote(res.data) };
};

/** Lists standard Meet `transcripts` for a conference record (Enterprise Starter / short call fallback). */
export const listTranscripts = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly conferenceRecordName: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
  },
): Promise<GoogleApiResult<GoogleMeetTranscriptsPage>> => {
  const normalizedPath = normalizeConferenceRecordName(input.conferenceRecordName);
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.meetBaseUrl}/v2/${normalizedPath}/transcripts`);
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), meetTranscriptsListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      transcripts: (res.data.transcripts ?? []).map(toTranscript),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

/** Fetches a single Meet `transcript` resource (`conferenceRecords/{id}/transcripts/{transcriptId}`). */
export const getTranscript = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly name: string;
  },
): Promise<GoogleApiResult<GoogleMeetTranscript>> => {
  const normalizedPath = normalizeSubResourcePath(input.name, "transcript");
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const res = await performGoogleGet(
    deps,
    accessToken,
    `${endpoints.meetBaseUrl}/v2/${normalizedPath}`,
    meetTranscriptSchema,
    input,
  );
  if (!res.ok) {
    return res;
  }
  return { ok: true, data: toTranscript(res.data) };
};

/** Lists one page of speaker-attributed `transcripts.entries` for a transcript resource. */
export const listTranscriptEntries = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly transcriptName: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
  },
): Promise<GoogleApiResult<GoogleMeetTranscriptEntriesPage>> => {
  const normalizedPath = normalizeSubResourcePath(input.transcriptName, "transcript");
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.meetBaseUrl}/v2/${normalizedPath}/entries`);
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), meetTranscriptEntriesListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      transcriptEntries: (res.data.transcriptEntries ?? []).map(toTranscriptEntry),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

/** Collects all pages of `transcripts.entries` up to `maxPages` for pre-30-day snapshotting. */
export const listAllTranscriptEntries = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly transcriptName: string;
    readonly pageSize?: number;
    readonly maxPages?: number;
  },
): Promise<GoogleApiResult<{ readonly entries: readonly GoogleMeetTranscriptEntry[]; readonly truncated: boolean }>> => {
  const maxPages = Math.max(1, Math.floor(input.maxPages ?? DEFAULT_MAX_PAGES));
  const entries: GoogleMeetTranscriptEntry[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await listTranscriptEntries(deps, accessToken, {
      ...input,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    if (!res.ok) {
      return res;
    }
    entries.push(...res.data.transcriptEntries);
    if (res.data.nextPageToken === null) {
      return { ok: true, data: { entries, truncated: false } };
    }
    pageToken = res.data.nextPageToken;
  }
  return { ok: true, data: { entries, truncated: true } };
};

/** Lists one page of conference `participants`, preserving `signedinUser`, `anonymousUser` and `phoneUser`. */
export const listParticipants = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly conferenceRecordName: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
  },
): Promise<GoogleApiResult<GoogleMeetParticipantsPage>> => {
  const normalizedPath = normalizeConferenceRecordName(input.conferenceRecordName);
  if (normalizedPath === null) {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.meetBaseUrl}/v2/${normalizedPath}/participants`);
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 250)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), meetParticipantsListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      participants: (res.data.participants ?? []).map(toParticipant),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

/** Collects all pages of conference `participants` up to `maxPages` for pre-30-day snapshotting. */
export const listAllParticipants = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly conferenceRecordName: string;
    readonly pageSize?: number;
    readonly maxPages?: number;
  },
): Promise<GoogleApiResult<{ readonly participants: readonly GoogleMeetParticipant[]; readonly truncated: boolean }>> => {
  const maxPages = Math.max(1, Math.floor(input.maxPages ?? 20));
  const participants: GoogleMeetParticipant[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await listParticipants(deps, accessToken, {
      ...input,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    if (!res.ok) {
      return res;
    }
    participants.push(...res.data.participants);
    if (res.data.nextPageToken === null) {
      return { ok: true, data: { participants, truncated: false } };
    }
    pageToken = res.data.nextPageToken;
  }
  return { ok: true, data: { participants, truncated: true } };
};

// --- Drive REST v3 folder, shortcut & incremental changes helpers ---

const driveShortcutDetailsSchema = z.looseObject({
  targetId: z.string().min(1),
  targetMimeType: z.string().optional(),
});

const driveFolderItemSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  mimeType: z.string().optional(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
  driveId: z.string().optional(),
  parents: z.array(z.string()).optional(),
  trashed: z.boolean().optional(),
  shortcutDetails: driveShortcutDetailsSchema.optional(),
});

const driveFolderItemsListSchema = z.looseObject({
  files: z.array(driveFolderItemSchema).optional(),
  nextPageToken: z.string().optional(),
});

const driveStartPageTokenSchema = z.looseObject({
  startPageToken: z.string().min(1),
});

const driveChangeSchema = z.looseObject({
  fileId: z.string().min(1),
  removed: z.boolean().optional(),
  time: z.string().optional(),
  file: driveFolderItemSchema.optional(),
});

const driveChangesListSchema = z.looseObject({
  changes: z.array(driveChangeSchema).optional(),
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
});

export type GoogleDriveShortcutDetails = {
  readonly targetId: string;
  readonly targetMimeType: string | null;
};

export type GoogleDriveFolderItem = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string | null;
  readonly modifiedTime: string | null;
  readonly webViewLink: string | null;
  readonly driveId: string | null;
  readonly parents: readonly string[];
  readonly trashed: boolean;
  readonly shortcutDetails: GoogleDriveShortcutDetails | null;
};

export type GoogleDriveFolderItemsPage = {
  readonly files: readonly GoogleDriveFolderItem[];
  readonly nextPageToken: string | null;
};

export type ResolvedFolderMeetDoc = {
  readonly docId: string;
  readonly name: string;
  readonly modifiedTime: string | null;
  readonly webViewLink: string | null;
  readonly driveId: string | null;
  /** Shortcut file ID when discovered via `application/vnd.google-apps.shortcut`, else `null`. */
  readonly viaShortcutId: string | null;
  /** Folder ID where this Doc or shortcut lived. */
  readonly folderId: string;
};

export type SkippedFolderShortcut = {
  readonly shortcutId: string;
  readonly targetId: string;
  readonly reason: "forbidden" | "not-found" | "error";
  readonly status: number | null;
};

export type FolderMeetDocsResult = {
  readonly docs: readonly ResolvedFolderMeetDoc[];
  readonly subfolders: readonly GoogleDriveFolderItem[];
  readonly skippedShortcuts: readonly SkippedFolderShortcut[];
  readonly truncated: boolean;
};

export type GoogleDriveChange = {
  readonly fileId: string;
  readonly removed: boolean;
  readonly time: string | null;
  readonly file: GoogleDriveFolderItem | null;
};

export type GoogleDriveChangesPage = {
  readonly changes: readonly GoogleDriveChange[];
  readonly nextPageToken: string | null;
  readonly newStartPageToken: string | null;
};

const toDriveFolderItem = (raw: z.infer<typeof driveFolderItemSchema>): GoogleDriveFolderItem => ({
  id: raw.id,
  name: raw.name,
  mimeType: raw.mimeType ?? null,
  modifiedTime: raw.modifiedTime ?? null,
  webViewLink: raw.webViewLink ?? null,
  driveId: raw.driveId ?? null,
  parents: raw.parents ?? [],
  trashed: raw.trashed ?? false,
  shortcutDetails:
    raw.shortcutDetails === undefined
      ? null
      : {
          targetId: raw.shortcutDetails.targetId,
          targetMimeType: raw.shortcutDetails.targetMimeType ?? null,
        },
});

/**
 * Lists one page of non-trashed children in a Google Drive folder (including Shared Drives via
 * `supportsAllDrives=true&includeItemsFromAllDrives=true`), preserving `shortcutDetails`.
 */
export const listDriveFolderItems = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly folderId: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
    readonly orderBy?: string;
  },
): Promise<GoogleApiResult<GoogleDriveFolderItemsPage>> => {
  const folderId = input.folderId.trim();
  if (folderId === "") {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files`);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  url.searchParams.set("corpora", "allDrives");
  url.searchParams.set("fields", DRIVE_FOLDER_ITEM_FIELDS);
  url.searchParams.set("q", `'${escapeDriveQueryLiteral(folderId)}' in parents and trashed = false`);
  if (input.orderBy !== undefined && input.orderBy.trim() !== "") {
    url.searchParams.set("orderBy", input.orderBy.trim());
  }
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 1000)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), driveFolderItemsListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      files: (res.data.files ?? []).map(toDriveFolderItem),
      nextPageToken: res.data.nextPageToken ?? null,
    },
  };
};

const classifySkippedShortcutReason = (error: GoogleApiFailure): { readonly reason: "forbidden" | "not-found" | "error"; readonly status: number | null } => {
  switch (error.kind) {
    case "forbidden":
      return { reason: "forbidden", status: 403 };
    case "not-found":
      return { reason: "not-found", status: 404 };
    case "unauthorized":
    case "rate-limited":
    case "bad-request":
    case "http-error":
    case "invalid-response":
      return { reason: "error", status: error.status };
    case "unavailable":
      return { reason: "error", status: null };
    default: {
      error satisfies never;
      return { reason: "error", status: null };
    }
  }
};

/**
 * Lists Google Docs in a linked Drive folder (`'FOLDER_ID' in parents and trashed = false`),
 * resolving `application/vnd.google-apps.shortcut` entries whose `targetMimeType` is
 * `application/vnd.google-apps.document`, ignoring `.vid` and trashed items, and recording
 * broken (`404`) or unshared (`403`) shortcut targets without failing the whole folder.
 * Set `includeSubfolders: true` to also walk `"Google Meet/<subfolder>"` children up to `maxDepth`.
 */
export const listFolderMeetDocs = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly folderId: string;
    readonly pageSize?: number;
    readonly maxPages?: number;
    /** Verify shortcut target Docs via `files.get?supportsAllDrives=true` to catch broken/unshared targets. Default: `true`. */
    readonly verifyShortcutTargets?: boolean;
    /** Walk nested child folders (e.g. `"Google Meet/<subfolder>"`). Default: `false`. */
    readonly includeSubfolders?: boolean;
    /** Maximum subfolder nesting depth when `includeSubfolders` is `true`. Default: `1`. */
    readonly maxDepth?: number;
  },
): Promise<GoogleApiResult<FolderMeetDocsResult>> => {
  const rootFolderId = input.folderId.trim();
  if (rootFolderId === "") {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const maxPages = Math.max(1, Math.floor(input.maxPages ?? 20));
  const verifyShortcutTargets = input.verifyShortcutTargets ?? true;
  const includeSubfolders = input.includeSubfolders ?? false;
  const maxDepth = includeSubfolders ? Math.max(1, Math.floor(input.maxDepth ?? 1)) : 0;

  const docsById = new Map<string, ResolvedFolderMeetDoc>();
  const directSubfolders: GoogleDriveFolderItem[] = [];
  const skippedShortcuts: SkippedFolderShortcut[] = [];
  const visitedFolders = new Set<string>();
  let truncated = false;

  const scanFolder = async (folderId: string, depth: number): Promise<GoogleApiFailure | null> => {
    if (visitedFolders.has(folderId)) {
      return null;
    }
    visitedFolders.add(folderId);

    const childFolders: GoogleDriveFolderItem[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < maxPages; page += 1) {
      const pageRes = await listDriveFolderItems(deps, accessToken, {
        ...input,
        folderId,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      if (!pageRes.ok) {
        return pageRes.error;
      }

      for (const item of pageRes.data.files) {
        if (item.trashed) {
          continue;
        }
        if (item.mimeType === GOOGLE_MIME_FOLDER) {
          if (depth === 0) {
            directSubfolders.push(item);
          }
          childFolders.push(item);
          continue;
        }
        if (item.mimeType === GOOGLE_MIME_DOCUMENT) {
          if (!docsById.has(item.id)) {
            docsById.set(item.id, {
              docId: item.id,
              name: item.name,
              modifiedTime: item.modifiedTime,
              webViewLink: item.webViewLink,
              driveId: item.driveId,
              viaShortcutId: null,
              folderId,
            });
          }
          continue;
        }
        if (
          item.mimeType === GOOGLE_MIME_SHORTCUT &&
          item.shortcutDetails !== null &&
          item.shortcutDetails.targetMimeType === GOOGLE_MIME_DOCUMENT
        ) {
          const targetId = item.shortcutDetails.targetId;
          if (docsById.has(targetId)) {
            continue;
          }
          if (!verifyShortcutTargets) {
            docsById.set(targetId, {
              docId: targetId,
              name: item.name,
              modifiedTime: item.modifiedTime,
              webViewLink: `https://docs.google.com/document/d/${encodeURIComponent(targetId)}/edit`,
              driveId: item.driveId,
              viaShortcutId: item.id,
              folderId,
            });
            continue;
          }

          const targetRes = await getGoogleDriveFileMetadata(deps, accessToken, {
            fileId: targetId,
            ...(input.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: input.apiBaseUrlOverride }),
            ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
          });
          if (!targetRes.ok) {
            const skipped = classifySkippedShortcutReason(targetRes.error);
            skippedShortcuts.push({
              shortcutId: item.id,
              targetId,
              reason: skipped.reason,
              status: skipped.status,
            });
            continue;
          }
          docsById.set(targetRes.data.id, {
            docId: targetRes.data.id,
            name: targetRes.data.name,
            modifiedTime: targetRes.data.modifiedTime ?? item.modifiedTime,
            webViewLink: targetRes.data.webViewLink,
            driveId: targetRes.data.driveId ?? item.driveId,
            viaShortcutId: item.id,
            folderId,
          });
        }
      }

      if (pageRes.data.nextPageToken === null) {
        break;
      }
      if (page + 1 >= maxPages) {
        truncated = true;
        break;
      }
      pageToken = pageRes.data.nextPageToken;
    }

    if (depth < maxDepth) {
      for (const child of childFolders) {
        const childErr = await scanFolder(child.id, depth + 1);
        if (childErr !== null) {
          // A forbidden or missing subfolder does not fail sibling subfolders.
          if (childErr.kind === "forbidden" || childErr.kind === "not-found") {
            continue;
          }
          return childErr;
        }
      }
    }

    return null;
  };

  const failure = await scanFolder(rootFolderId, 0);
  if (failure !== null) {
    return { ok: false, error: failure };
  }

  return {
    ok: true,
    data: {
      docs: [...docsById.values()],
      subfolders: directSubfolders,
      skippedShortcuts,
      truncated,
    },
  };
};

/** Gets the initial Drive v3 `changes/startPageToken` cursor (`supportsAllDrives=true`). */
export const getChangesStartPageToken = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly driveId?: string;
  } = {},
): Promise<GoogleApiResult<{ readonly startPageToken: string }>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/changes/startPageToken`);
  url.searchParams.set("supportsAllDrives", "true");
  if (input.driveId !== undefined && input.driveId.trim() !== "") {
    url.searchParams.set("driveId", input.driveId.trim());
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), driveStartPageTokenSchema, input);
  if (!res.ok) {
    return res;
  }
  return { ok: true, data: { startPageToken: res.data.startPageToken } };
};

/** Lists incremental Drive v3 `changes` from `pageToken`, always sending `supportsAllDrives=true&includeItemsFromAllDrives=true`. */
export const listDriveChanges = async (
  deps: OutboundDeps,
  accessToken: string,
  input: MeetRequestOptions & {
    readonly pageToken: string;
    readonly pageSize?: number;
    readonly driveId?: string;
  },
): Promise<GoogleApiResult<GoogleDriveChangesPage>> => {
  const pageToken = input.pageToken.trim();
  if (pageToken === "") {
    return { ok: false, error: { kind: "bad-request", status: 400 } };
  }
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/changes`);
  url.searchParams.set("pageToken", pageToken);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  url.searchParams.set("includeRemoved", "true");
  url.searchParams.set("fields", DRIVE_CHANGES_FIELDS);
  if (input.driveId !== undefined && input.driveId.trim() !== "") {
    url.searchParams.set("driveId", input.driveId.trim());
  }
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 1000)));
  }
  const res = await performGoogleGet(deps, accessToken, url.toString(), driveChangesListSchema, input);
  if (!res.ok) {
    return res;
  }
  return {
    ok: true,
    data: {
      changes: (res.data.changes ?? []).map((change) => ({
        fileId: change.fileId,
        removed: change.removed ?? false,
        time: change.time ?? null,
        file: change.file === undefined ? null : toDriveFolderItem(change.file),
      })),
      nextPageToken: res.data.nextPageToken ?? null,
      newStartPageToken: res.data.newStartPageToken ?? null,
    },
  };
};
