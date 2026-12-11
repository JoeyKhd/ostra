// Milestone 17 (ticket 03, ADR 0080): types, filter parsers, serializers and fault helpers for
// the loopback fake Google Meet REST v2, Docs v1 and Drive v3 server.

export const GOOGLE_SCOPE_MEET_READONLY = "https://www.googleapis.com/auth/meetings.space.readonly";
export const GOOGLE_SCOPE_MEET_CREATED = "https://www.googleapis.com/auth/meetings.space.created";
export const GOOGLE_SCOPE_CALENDAR_EVENTS_READONLY = "https://www.googleapis.com/auth/calendar.events.readonly";
export const GOOGLE_SCOPE_DRIVE_METADATA_READONLY = "https://www.googleapis.com/auth/drive.metadata.readonly";
export const GOOGLE_SCOPE_DRIVE_MEET_READONLY = "https://www.googleapis.com/auth/drive.meet.readonly";

export const GOOGLE_MIME_DOCUMENT = "application/vnd.google-apps.document";
export const GOOGLE_MIME_FOLDER = "application/vnd.google-apps.folder";
export const GOOGLE_MIME_SHORTCUT = "application/vnd.google-apps.shortcut";
export const GOOGLE_MIME_VID = "application/vnd.google-apps.vid";

export const FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS: Readonly<Record<string, unknown>> = {
  xGoogleVendorFutureFlag: true,
  xGoogleVendorMeta: { rolloutCohort: "canary-2026", schemaRevision: 99 },
};

export type FakeMeetArtifactState = "STATE_UNSPECIFIED" | "STARTED" | "ENDED" | "FILE_GENERATED";

export type FakeMeetDocsDestination = {
  readonly document: string;
  readonly exportUri?: string;
};

export type FakeMeetSmartNote = {
  readonly id: string;
  readonly state: FakeMeetArtifactState;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly docsDestination?: FakeMeetDocsDestination;
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeMeetTranscriptEntry = {
  readonly id: string;
  /** Either a bare participant ID or full `conferenceRecords/{id}/participants/{pid}` name. */
  readonly participant: string;
  readonly text: string;
  readonly languageCode?: string;
  readonly startTime: string;
  readonly endTime?: string;
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeMeetTranscript = {
  readonly id: string;
  readonly state: FakeMeetArtifactState;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly docsDestination?: FakeMeetDocsDestination;
  readonly entries?: readonly FakeMeetTranscriptEntry[];
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeMeetParticipantIdentity =
  | {
      readonly kind: "signedinUser";
      readonly user: string;
      readonly displayName: string;
    }
  | {
      readonly kind: "anonymousUser";
      readonly displayName: string;
    }
  | {
      readonly kind: "phoneUser";
      readonly displayName: string;
    };

export type FakeMeetParticipant = {
  readonly id: string;
  readonly identity: FakeMeetParticipantIdentity;
  readonly earliestStartTime?: string;
  readonly latestEndTime?: string;
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeMeetConferenceRecord = {
  readonly id: string;
  /** Space ID (e.g. `"space-1"`) or full resource name `"spaces/space-1"`. */
  readonly spaceName: string;
  /** Recurring or one-off meeting code (e.g. `"abc-defg-hij"`). */
  readonly meetingCode: string;
  readonly startTime: string;
  readonly endTime?: string;
  /** Defaults to 30 days after `endTime ?? startTime`. */
  readonly expireTime?: string;
  /** When true, simulates Meet's 30-day API deletion (omitted from list, 404 on get & sub-resources). */
  readonly expired?: boolean;
  readonly allowedPrincipals?: readonly string[];
  readonly smartNotes?: readonly FakeMeetSmartNote[];
  readonly transcripts?: readonly FakeMeetTranscript[];
  readonly participants?: readonly FakeMeetParticipant[];
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeGoogleDriveShortcutDetails = {
  readonly targetId: string;
  readonly targetMimeType: string;
};

export type FakeGoogleDriveFile = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly parents?: readonly string[];
  readonly trashed?: boolean;
  readonly sharedDrive?: boolean;
  readonly driveId?: string;
  readonly modifiedTime?: string;
  readonly webViewLink?: string;
  readonly shortcutDetails?: FakeGoogleDriveShortcutDetails;
  readonly allowedPrincipals?: readonly string[];
  readonly forbidden?: boolean;
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeGooglePersonChip = {
  readonly name: string;
  readonly email: string;
  readonly personId?: string;
};

export type FakeGoogleRichLink = {
  readonly title: string;
  readonly uri: string;
  readonly mimeType?: string;
  readonly richLinkId?: string;
};

export type FakeGoogleParagraphElement =
  | { readonly kind: "text"; readonly text: string; readonly linkUrl?: string }
  | { readonly kind: "person"; readonly person: FakeGooglePersonChip }
  | { readonly kind: "richLink"; readonly richLink: FakeGoogleRichLink };

export type FakeGoogleFault = {
  /** Optional HTTP method filter (case-insensitive, e.g. `"GET"`). Omit to match any method. */
  readonly method?: string;
  /** Exact pathname or RegExp matched against `url.pathname`. */
  readonly pathMatch: string | RegExp;
  /** HTTP status code to emit (e.g. `403`, `404`, `429`, `500`, `200`). */
  readonly status: number;
  /** Optional `Retry-After` response header value (for `429` or `503`). */
  readonly retryAfter?: string;
  /** Optional custom JSON response body. */
  readonly body?: unknown;
  /** Optional raw string response body (simulates malformed non-JSON vendor payloads). */
  readonly rawBody?: string;
  /** Number of matching requests this fault fires on before expiring. Default: `1`. */
  readonly times?: number;
};

export type MutableSmartNote = {
  readonly id: string;
  state: FakeMeetArtifactState;
  startTime: string;
  endTime: string | null;
  docsDestination: FakeMeetDocsDestination | null;
  readonly extraFields: Readonly<Record<string, unknown>> | null;
};

export type MutableTranscript = {
  readonly id: string;
  state: FakeMeetArtifactState;
  startTime: string;
  endTime: string | null;
  docsDestination: FakeMeetDocsDestination | null;
  entries: FakeMeetTranscriptEntry[];
  readonly extraFields: Readonly<Record<string, unknown>> | null;
};

export type MutableConferenceRecord = {
  readonly id: string;
  readonly spaceName: string;
  readonly meetingCode: string;
  readonly startTime: string;
  readonly endTime: string | null;
  readonly expireTime: string;
  expired: boolean;
  readonly allowedPrincipals: readonly string[] | null;
  readonly smartNotes: Map<string, MutableSmartNote>;
  readonly transcripts: Map<string, MutableTranscript>;
  readonly participants: Map<string, FakeMeetParticipant>;
  readonly extraFields: Readonly<Record<string, unknown>> | null;
};

export type MutableDriveFile = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly parents: readonly string[];
  readonly trashed: boolean;
  readonly sharedDrive: boolean;
  readonly driveId: string | null;
  readonly modifiedTime: string;
  readonly webViewLink: string;
  readonly shortcutDetails: FakeGoogleDriveShortcutDetails | null;
  readonly allowedPrincipals: readonly string[] | null;
  readonly forbidden: boolean;
  readonly extraFields: Readonly<Record<string, unknown>> | null;
};

export type DriveChangeEntry = {
  readonly seq: number;
  readonly time: string;
  readonly fileId: string;
  readonly removed: boolean;
  readonly sharedDrive: boolean;
  readonly allowedPrincipals: readonly string[] | null;
  readonly fileSnapshot: Readonly<Record<string, unknown>> | null;
};

export type ActiveFault = {
  readonly fault: FakeGoogleFault;
  remaining: number;
};

const THIRTY_DAYS_MS = 30 * 86_400_000;

export const normalizeSpaceName = (spaceName: string): string => (spaceName.startsWith("spaces/") ? spaceName : `spaces/${spaceName}`);

export const computeDefaultExpireTime = (startTime: string, endTime: string | undefined): string => {
  const baseMs = Date.parse(endTime ?? startTime);
  if (Number.isNaN(baseMs)) {
    return new Date(Date.now() + THIRTY_DAYS_MS).toISOString();
  }
  return new Date(baseMs + THIRTY_DAYS_MS).toISOString();
};

export const toMutableConferenceRecord = (record: FakeMeetConferenceRecord): MutableConferenceRecord => {
  const smartNotes = new Map<string, MutableSmartNote>();
  for (const note of record.smartNotes ?? []) {
    smartNotes.set(note.id, {
      id: note.id,
      state: note.state,
      startTime: note.startTime ?? record.startTime,
      endTime: note.endTime ?? record.endTime ?? null,
      docsDestination: note.docsDestination ?? null,
      extraFields: note.extraFields ?? null,
    });
  }

  const transcripts = new Map<string, MutableTranscript>();
  for (const transcript of record.transcripts ?? []) {
    transcripts.set(transcript.id, {
      id: transcript.id,
      state: transcript.state,
      startTime: transcript.startTime ?? record.startTime,
      endTime: transcript.endTime ?? record.endTime ?? null,
      docsDestination: transcript.docsDestination ?? null,
      entries: [...(transcript.entries ?? [])],
      extraFields: transcript.extraFields ?? null,
    });
  }

  const participants = new Map<string, FakeMeetParticipant>();
  for (const participant of record.participants ?? []) {
    participants.set(participant.id, participant);
  }

  return {
    id: record.id,
    spaceName: normalizeSpaceName(record.spaceName),
    meetingCode: record.meetingCode,
    startTime: record.startTime,
    endTime: record.endTime ?? null,
    expireTime: record.expireTime ?? computeDefaultExpireTime(record.startTime, record.endTime),
    expired: record.expired ?? false,
    allowedPrincipals: record.allowedPrincipals ?? null,
    smartNotes,
    transcripts,
    participants,
    extraFields: record.extraFields ?? null,
  };
};

export const toMutableDriveFile = (file: FakeGoogleDriveFile): MutableDriveFile => ({
  id: file.id,
  name: file.name,
  mimeType: file.mimeType,
  parents: [...(file.parents ?? [])],
  trashed: file.trashed ?? false,
  sharedDrive: file.sharedDrive ?? false,
  driveId: file.sharedDrive === true ? (file.driveId ?? "0ADriveSharedFake") : null,
  modifiedTime: file.modifiedTime ?? "2026-12-11T00:00:00.000Z",
  webViewLink:
    file.webViewLink ??
    (file.mimeType === GOOGLE_MIME_FOLDER
      ? `https://drive.google.com/drive/folders/${file.id}`
      : `https://drive.google.com/file/d/${file.id}/view`),
  shortcutDetails: file.shortcutDetails ?? null,
  allowedPrincipals: file.allowedPrincipals ?? null,
  forbidden: file.forbidden ?? false,
  extraFields: file.extraFields ?? null,
});

const withVendorExtras = (
  payload: Record<string, unknown>,
  extraFields: Readonly<Record<string, unknown>> | null,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> => ({
  ...payload,
  ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
  ...(extraFields ?? {}),
});

export const serializeConferenceRecord = (
  record: MutableConferenceRecord,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> =>
  withVendorExtras(
    {
      name: `conferenceRecords/${record.id}`,
      startTime: record.startTime,
      ...(record.endTime === null ? {} : { endTime: record.endTime }),
      expireTime: record.expireTime,
      space: record.spaceName,
    },
    record.extraFields,
    injectUnknownVendorFields,
  );

const serializeDocsDestination = (dest: FakeMeetDocsDestination): Record<string, unknown> => ({
  document: dest.document,
  exportUri: dest.exportUri ?? `https://docs.google.com/document/d/${dest.document}/view`,
});

export const serializeSmartNote = (
  conferenceId: string,
  note: MutableSmartNote,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> =>
  withVendorExtras(
    {
      name: `conferenceRecords/${conferenceId}/smartNotes/${note.id}`,
      state: note.state,
      startTime: note.startTime,
      ...(note.endTime === null ? {} : { endTime: note.endTime }),
      ...(note.state === "FILE_GENERATED" && note.docsDestination !== null
        ? { docsDestination: serializeDocsDestination(note.docsDestination) }
        : {}),
    },
    note.extraFields,
    injectUnknownVendorFields,
  );

export const serializeTranscript = (
  conferenceId: string,
  transcript: MutableTranscript,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> =>
  withVendorExtras(
    {
      name: `conferenceRecords/${conferenceId}/transcripts/${transcript.id}`,
      state: transcript.state,
      startTime: transcript.startTime,
      ...(transcript.endTime === null ? {} : { endTime: transcript.endTime }),
      ...(transcript.state === "FILE_GENERATED" && transcript.docsDestination !== null
        ? { docsDestination: serializeDocsDestination(transcript.docsDestination) }
        : {}),
    },
    transcript.extraFields,
    injectUnknownVendorFields,
  );

export const serializeTranscriptEntry = (
  conferenceId: string,
  transcriptId: string,
  entry: FakeMeetTranscriptEntry,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> => {
  const participantName = entry.participant.startsWith("conferenceRecords/")
    ? entry.participant
    : `conferenceRecords/${conferenceId}/participants/${entry.participant}`;
  return withVendorExtras(
    {
      name: `conferenceRecords/${conferenceId}/transcripts/${transcriptId}/entries/${entry.id}`,
      participant: participantName,
      text: entry.text,
      languageCode: entry.languageCode ?? "en-US",
      startTime: entry.startTime,
      ...(entry.endTime === undefined ? {} : { endTime: entry.endTime }),
    },
    entry.extraFields ?? null,
    injectUnknownVendorFields,
  );
};

export const serializeParticipant = (
  conferenceId: string,
  participant: FakeMeetParticipant,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> => {
  const identityField = ((): Record<string, unknown> => {
    switch (participant.identity.kind) {
      case "signedinUser":
        return {
          signedinUser: {
            user: participant.identity.user,
            displayName: participant.identity.displayName,
          },
        };
      case "anonymousUser":
        return {
          anonymousUser: {
            displayName: participant.identity.displayName,
          },
        };
      case "phoneUser":
        return {
          phoneUser: {
            displayName: participant.identity.displayName,
          },
        };
      default: {
        participant.identity satisfies never;
        return {};
      }
    }
  })();

  return withVendorExtras(
    {
      name: `conferenceRecords/${conferenceId}/participants/${participant.id}`,
      ...identityField,
      ...(participant.earliestStartTime === undefined ? {} : { earliestStartTime: participant.earliestStartTime }),
      ...(participant.latestEndTime === undefined ? {} : { latestEndTime: participant.latestEndTime }),
    },
    participant.extraFields ?? null,
    injectUnknownVendorFields,
  );
};

export const serializeDriveFile = (
  file: MutableDriveFile,
  injectUnknownVendorFields: boolean,
): Record<string, unknown> =>
  withVendorExtras(
    {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      modifiedTime: file.modifiedTime,
      webViewLink: file.webViewLink,
      trashed: file.trashed,
      ...(file.parents.length > 0 ? { parents: [...file.parents] } : {}),
      ...(file.driveId === null ? {} : { driveId: file.driveId }),
      ...(file.shortcutDetails === null
        ? {}
        : {
            shortcutDetails: {
              targetId: file.shortcutDetails.targetId,
              targetMimeType: file.shortcutDetails.targetMimeType,
            },
          }),
    },
    file.extraFields,
    injectUnknownVendorFields,
  );

// ---------------------------------------------------------------------------
// Offset pagination helper (used by Meet REST v2 and Drive v3)
// ---------------------------------------------------------------------------

export type PageResult<T> = {
  readonly items: readonly T[];
  readonly nextPageToken: string | undefined;
};

export type PageParamError = { readonly ok: false; readonly message: string };
export type PageParamOk = { readonly ok: true; readonly offset: number; readonly pageSize: number };

export const parseOffsetPagination = (
  searchParams: URLSearchParams,
  defaults: { readonly defaultSize: number; readonly maxSize: number },
): PageParamOk | PageParamError => {
  const rawSize = searchParams.get("pageSize");
  let pageSize = defaults.defaultSize;
  if (rawSize !== null && rawSize !== "") {
    const parsedSize = Number(rawSize);
    if (!Number.isInteger(parsedSize) || parsedSize <= 0) {
      return { ok: false, message: "Invalid pageSize parameter" };
    }
    pageSize = Math.min(parsedSize, defaults.maxSize);
  }

  const rawToken = searchParams.get("pageToken");
  let offset = 0;
  if (rawToken !== null && rawToken !== "") {
    try {
      const decoded = Buffer.from(rawToken, "base64url").toString("utf8");
      const match = /^offset:(\d+)$/.exec(decoded);
      if (match === null) {
        return { ok: false, message: "Invalid pageToken" };
      }
      offset = Number(match[1]);
    } catch {
      return { ok: false, message: "Invalid pageToken" };
    }
  }
  return { ok: true, offset, pageSize };
};

export const slicePage = <T,>(items: readonly T[], offset: number, pageSize: number): PageResult<T> => {
  const page = items.slice(offset, offset + pageSize);
  const nextOffset = offset + pageSize;
  const nextPageToken = nextOffset < items.length ? Buffer.from(`offset:${String(nextOffset)}`, "utf8").toString("base64url") : undefined;
  return { items: page, nextPageToken };
};

// ---------------------------------------------------------------------------
// Meet REST v2 EBNF filter parser for `conferenceRecords.list`
// Supports: space.meeting_code, space.name, start_time, end_time (incl. IS NULL / IS NOT NULL),
// comparison operators (=, !=, <, <=, >, >=), AND, OR, parentheses.
// ---------------------------------------------------------------------------

type MeetFilterToken =
  | { readonly kind: "lparen" }
  | { readonly kind: "rparen" }
  | { readonly kind: "op"; readonly value: "=" | "!=" | "<" | "<=" | ">" | ">=" }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "ident"; readonly value: string };

type MeetFilterExpr =
  | { readonly kind: "and"; readonly left: MeetFilterExpr; readonly right: MeetFilterExpr }
  | { readonly kind: "or"; readonly left: MeetFilterExpr; readonly right: MeetFilterExpr }
  | { readonly kind: "is_null"; readonly field: "end_time"; readonly negated: boolean }
  | {
      readonly kind: "compare";
      readonly field: "space.meeting_code" | "space.name" | "start_time" | "end_time";
      readonly op: "=" | "!=" | "<" | "<=" | ">" | ">=";
      readonly value: string;
    };

const tokenizeMeetFilter = (input: string): { readonly ok: true; readonly tokens: readonly MeetFilterToken[] } | { readonly ok: false; readonly message: string } => {
  const tokens: MeetFilterToken[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (ch === "=" || ch === "<" || ch === ">") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let val = "";
      let closed = false;
      while (i < input.length) {
        const cur = input[i] ?? "";
        if (cur === "\\" && i + 1 < input.length) {
          val += input[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        val += cur;
        i += 1;
      }
      if (!closed) {
        return { ok: false, message: "Unterminated string literal in filter" };
      }
      tokens.push({ kind: "string", value: val });
      continue;
    }
    if (/[A-Za-z0-9_.:-]/.test(ch)) {
      let ident = "";
      while (i < input.length && /[A-Za-z0-9_.:-]/.test(input[i] ?? "")) {
        ident += input[i] ?? "";
        i += 1;
      }
      tokens.push({ kind: "ident", value: ident });
      continue;
    }
    return { ok: false, message: `Unexpected character '${ch}' in filter` };
  }
  return { ok: true, tokens };
};

const parseMeetFilterField = (
  raw: string,
): "space.meeting_code" | "space.name" | "start_time" | "end_time" | null => {
  switch (raw) {
    case "space.meeting_code":
    case "space.name":
    case "start_time":
    case "end_time":
      return raw;
    default:
      return null;
  }
};

export const compileMeetConferenceFilter = (
  rawFilter: string,
):
  | { readonly ok: true; readonly matches: (record: MutableConferenceRecord) => boolean }
  | { readonly ok: false; readonly message: string } => {
  const trimmed = rawFilter.trim();
  if (trimmed === "") {
    return { ok: true, matches: () => true };
  }
  const tokenized = tokenizeMeetFilter(trimmed);
  if (!tokenized.ok) {
    return tokenized;
  }
  const tokens = tokenized.tokens;
  let pos = 0;

  const peek = (): MeetFilterToken | undefined => tokens[pos];
  const consume = (): MeetFilterToken | undefined => {
    const token = tokens[pos];
    pos += 1;
    return token;
  };

  const parseOr = (): MeetFilterExpr | string => {
    let left = parseAnd();
    if (typeof left === "string") {
      return left;
    }
    while (pos < tokens.length) {
      const next = peek();
      if (next?.kind === "ident" && next.value.toUpperCase() === "OR") {
        consume();
        const right = parseAnd();
        if (typeof right === "string") {
          return right;
        }
        left = { kind: "or", left, right };
      } else {
        break;
      }
    }
    return left;
  };

  const parseAnd = (): MeetFilterExpr | string => {
    let left = parsePrimary();
    if (typeof left === "string") {
      return left;
    }
    while (pos < tokens.length) {
      const next = peek();
      if (next?.kind === "ident" && next.value.toUpperCase() === "AND") {
        consume();
        const right = parsePrimary();
        if (typeof right === "string") {
          return right;
        }
        left = { kind: "and", left, right };
      } else {
        break;
      }
    }
    return left;
  };

  const parsePrimary = (): MeetFilterExpr | string => {
    const first = peek();
    if (first === undefined) {
      return "Unexpected end of filter";
    }
    if (first.kind === "lparen") {
      consume();
      const inner = parseOr();
      if (typeof inner === "string") {
        return inner;
      }
      const closing = consume();
      if (closing?.kind !== "rparen") {
        return "Missing closing ')' in filter";
      }
      return inner;
    }
    if (first.kind !== "ident") {
      return "Expected field name in filter";
    }
    consume();
    const field = parseMeetFilterField(first.value);
    if (field === null) {
      return `Unsupported filter field: ${first.value}`;
    }

    const second = peek();
    if (second?.kind === "ident" && second.value.toUpperCase() === "IS") {
      consume();
      let negated = false;
      const maybeNot = peek();
      if (maybeNot?.kind === "ident" && maybeNot.value.toUpperCase() === "NOT") {
        negated = true;
        consume();
      }
      const nullTok = consume();
      if (nullTok?.kind !== "ident" || nullTok.value.toUpperCase() !== "NULL") {
        return "Expected NULL after IS in filter";
      }
      if (field !== "end_time") {
        return `IS NULL is only supported for end_time, not ${field}`;
      }
      return { kind: "is_null", field: "end_time", negated };
    }

    const opTok = consume();
    if (opTok?.kind !== "op") {
      return `Expected comparison operator after ${field}`;
    }
    const valTok = consume();
    if (valTok === undefined || (valTok.kind !== "string" && valTok.kind !== "ident")) {
      return `Expected value after ${field} ${opTok.value}`;
    }
    if ((field === "space.meeting_code" || field === "space.name") && opTok.value !== "=" && opTok.value !== "!=") {
      return `Operator ${opTok.value} is not valid for ${field}`;
    }
    return { kind: "compare", field, op: opTok.value, value: valTok.value };
  };

  const ast = parseOr();
  if (typeof ast === "string") {
    return { ok: false, message: ast };
  }
  if (pos < tokens.length) {
    return { ok: false, message: "Unexpected trailing tokens in filter" };
  }

  const compareTimestamps = (lhsIso: string | null, rhsIso: string, op: "=" | "!=" | "<" | "<=" | ">" | ">="): boolean => {
    if (lhsIso === null) {
      return false;
    }
    const lhs = Date.parse(lhsIso);
    const rhs = Date.parse(rhsIso);
    if (Number.isNaN(lhs) || Number.isNaN(rhs)) {
      return false;
    }
    switch (op) {
      case "=":
        return lhs === rhs;
      case "!=":
        return lhs !== rhs;
      case "<":
        return lhs < rhs;
      case "<=":
        return lhs <= rhs;
      case ">":
        return lhs > rhs;
      case ">=":
        return lhs >= rhs;
      default: {
        op satisfies never;
        return false;
      }
    }
  };

  const evaluate = (expr: MeetFilterExpr, record: MutableConferenceRecord): boolean => {
    switch (expr.kind) {
      case "and":
        return evaluate(expr.left, record) && evaluate(expr.right, record);
      case "or":
        return evaluate(expr.left, record) || evaluate(expr.right, record);
      case "is_null":
        return expr.negated ? record.endTime !== null : record.endTime === null;
      case "compare": {
        const field = expr.field;
        switch (field) {
          case "space.meeting_code":
            return expr.op === "=" ? record.meetingCode === expr.value : record.meetingCode !== expr.value;
          case "space.name": {
            const target = normalizeSpaceName(expr.value);
            return expr.op === "=" ? record.spaceName === target : record.spaceName !== target;
          }
          case "start_time":
            return compareTimestamps(record.startTime, expr.value, expr.op);
          case "end_time":
            return compareTimestamps(record.endTime, expr.value, expr.op);
          default: {
            field satisfies never;
            return false;
          }
        }
      }
      default: {
        expr satisfies never;
        return false;
      }
    }
  };

  return { ok: true, matches: (record) => evaluate(ast, record) };
};

// ---------------------------------------------------------------------------
// Drive v3 `q` query matcher
// Supports: `'FOLDER_ID' in parents`, `trashed = false|true`, `mimeType = '...'`,
// `mimeType != '...'`, `name contains '...'`, `name = '...'`, `and`, `or`, `(...)`.
// ---------------------------------------------------------------------------

export type DriveQueryableItem = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly parents: readonly string[];
  readonly trashed: boolean;
};

type DriveQueryToken =
  | { readonly kind: "lparen" }
  | { readonly kind: "rparen" }
  | { readonly kind: "op"; readonly value: "=" | "!=" }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "ident"; readonly value: string };

type DriveQueryExpr =
  | { readonly kind: "and"; readonly left: DriveQueryExpr; readonly right: DriveQueryExpr }
  | { readonly kind: "or"; readonly left: DriveQueryExpr; readonly right: DriveQueryExpr }
  | { readonly kind: "in_parents"; readonly folderId: string }
  | { readonly kind: "trashed"; readonly value: boolean }
  | { readonly kind: "mime_type"; readonly op: "=" | "!="; readonly value: string }
  | { readonly kind: "name_contains"; readonly needle: string }
  | { readonly kind: "name_equals"; readonly op: "=" | "!="; readonly value: string };

const tokenizeDriveQuery = (input: string): readonly DriveQueryToken[] | null => {
  const tokens: DriveQueryToken[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i] ?? "";
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (input.slice(i, i + 2) === "!=") {
      tokens.push({ kind: "op", value: "!=" });
      i += 2;
      continue;
    }
    if (ch === "=") {
      tokens.push({ kind: "op", value: "=" });
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let val = "";
      let closed = false;
      while (i < input.length) {
        const cur = input[i] ?? "";
        if (cur === "\\" && i + 1 < input.length) {
          val += input[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        val += cur;
        i += 1;
      }
      if (!closed) {
        return null;
      }
      tokens.push({ kind: "string", value: val });
      continue;
    }
    if (/[A-Za-z0-9_.-]/.test(ch)) {
      let ident = "";
      while (i < input.length && /[A-Za-z0-9_.-]/.test(input[i] ?? "")) {
        ident += input[i] ?? "";
        i += 1;
      }
      tokens.push({ kind: "ident", value: ident });
      continue;
    }
    return null;
  }
  return tokens;
};

export const compileDriveFilesQuery = (
  rawQ: string,
): { readonly ok: true; readonly matches: (item: DriveQueryableItem) => boolean } | { readonly ok: false; readonly message: string } => {
  const trimmed = rawQ.trim();
  if (trimmed === "") {
    return { ok: true, matches: () => true };
  }
  const tokens = tokenizeDriveQuery(trimmed);
  if (tokens === null) {
    return { ok: false, message: "Invalid Drive query syntax" };
  }
  let pos = 0;
  const peek = (): DriveQueryToken | undefined => tokens[pos];
  const consume = (): DriveQueryToken | undefined => {
    const token = tokens[pos];
    pos += 1;
    return token;
  };

  const parseOr = (): DriveQueryExpr | string => {
    let left = parseAnd();
    if (typeof left === "string") {
      return left;
    }
    while (pos < tokens.length) {
      const next = peek();
      if (next?.kind === "ident" && next.value.toLowerCase() === "or") {
        consume();
        const right = parseAnd();
        if (typeof right === "string") {
          return right;
        }
        left = { kind: "or", left, right };
      } else {
        break;
      }
    }
    return left;
  };

  const parseAnd = (): DriveQueryExpr | string => {
    let left = parsePrimary();
    if (typeof left === "string") {
      return left;
    }
    while (pos < tokens.length) {
      const next = peek();
      if (next?.kind === "ident" && next.value.toLowerCase() === "and") {
        consume();
        const right = parsePrimary();
        if (typeof right === "string") {
          return right;
        }
        left = { kind: "and", left, right };
      } else {
        break;
      }
    }
    return left;
  };

  const parsePrimary = (): DriveQueryExpr | string => {
    const first = peek();
    if (first === undefined) {
      return "Unexpected end of Drive query";
    }
    if (first.kind === "lparen") {
      consume();
      const inner = parseOr();
      if (typeof inner === "string") {
        return inner;
      }
      const closing = consume();
      if (closing?.kind !== "rparen") {
        return "Missing ')' in Drive query";
      }
      return inner;
    }
    if (first.kind === "string") {
      consume();
      const inTok = consume();
      const parentsTok = consume();
      if (
        inTok?.kind !== "ident" ||
        inTok.value.toLowerCase() !== "in" ||
        parentsTok?.kind !== "ident" ||
        parentsTok.value.toLowerCase() !== "parents"
      ) {
        return "Expected `'FOLDER_ID' in parents`";
      }
      return { kind: "in_parents", folderId: first.value };
    }
    if (first.kind !== "ident") {
      return "Unexpected token in Drive query";
    }
    consume();
    const field = first.value.toLowerCase();
    if (field === "trashed") {
      const op = consume();
      const val = consume();
      if (op?.kind !== "op" || val?.kind !== "ident") {
        return "Expected `trashed = false` or `trashed = true`";
      }
      const boolVal = val.value.toLowerCase() === "true";
      if (val.value.toLowerCase() !== "true" && val.value.toLowerCase() !== "false") {
        return "Invalid boolean for trashed";
      }
      return { kind: "trashed", value: op.value === "=" ? boolVal : !boolVal };
    }
    if (field === "mimetype") {
      const op = consume();
      const val = consume();
      if (op?.kind !== "op" || val?.kind !== "string") {
        return "Expected `mimeType = '...'` or `mimeType != '...'`";
      }
      return { kind: "mime_type", op: op.value, value: val.value };
    }
    if (field === "name") {
      const next = consume();
      if (next?.kind === "ident" && next.value.toLowerCase() === "contains") {
        const needle = consume();
        if (needle?.kind !== "string") {
          return "Expected string after `name contains`";
        }
        return { kind: "name_contains", needle: needle.value.toLowerCase() };
      }
      if (next?.kind === "op") {
        const val = consume();
        if (val?.kind !== "string") {
          return "Expected string after `name =`";
        }
        return { kind: "name_equals", op: next.value, value: val.value };
      }
      return "Expected `contains` or `=` after `name`";
    }
    return `Unsupported Drive query field: ${first.value}`;
  };

  const ast = parseOr();
  if (typeof ast === "string") {
    return { ok: false, message: ast };
  }
  if (pos < tokens.length) {
    return { ok: false, message: "Unexpected trailing tokens in Drive query" };
  }

  const evaluate = (expr: DriveQueryExpr, item: DriveQueryableItem): boolean => {
    switch (expr.kind) {
      case "and":
        return evaluate(expr.left, item) && evaluate(expr.right, item);
      case "or":
        return evaluate(expr.left, item) || evaluate(expr.right, item);
      case "in_parents":
        return item.parents.includes(expr.folderId);
      case "trashed":
        return item.trashed === expr.value;
      case "mime_type":
        return expr.op === "=" ? item.mimeType === expr.value : item.mimeType !== expr.value;
      case "name_contains":
        return item.name.toLowerCase().includes(expr.needle);
      case "name_equals":
        return expr.op === "=" ? item.name === expr.value : item.name !== expr.value;
      default: {
        expr satisfies never;
        return false;
      }
    }
  };

  return { ok: true, matches: (item) => evaluate(ast, item) };
};

// ---------------------------------------------------------------------------
// Fault matching helper
// ---------------------------------------------------------------------------

export const consumeMatchingFault = (
  faults: ActiveFault[],
  method: string,
  pathname: string,
): FakeGoogleFault | null => {
  for (let i = 0; i < faults.length; i += 1) {
    const active = faults[i];
    if (active === undefined) {
      continue;
    }
    const { fault } = active;
    if (fault.method !== undefined && fault.method.toUpperCase() !== method.toUpperCase()) {
      continue;
    }
    const pathMatches =
      typeof fault.pathMatch === "string" ? pathname === fault.pathMatch : fault.pathMatch.test(pathname);
    if (!pathMatches) {
      continue;
    }
    if (Number.isFinite(active.remaining)) {
      active.remaining -= 1;
      if (active.remaining <= 0) {
        faults.splice(i, 1);
      }
    }
    return fault;
  }
  return null;
};
