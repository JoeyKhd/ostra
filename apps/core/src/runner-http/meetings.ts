import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { queryTerms } from "@ostra/domain";
import type { Clock } from "@ostra/domain";
import {
  meetingAttendanceTrustSchema,
  meetingNoteIdSchema,
  meetingNoteSourceKindSchema,
  meetingNotesReadInputSchema,
  meetingNotesReadResponseSchema,
  meetingNotesSearchInputSchema,
  meetingNotesSearchResponseSchema,
  RUNNER_PATH_PREFIX,
  runnerLimits,
  taskIdSchema,
  ticketKeySchema,
  truncateBytes,
} from "@ostra/protocol";
import type {
  MeetingNoteId,
  MeetingNotesReadNote,
  MeetingNotesReadResponse,
  MeetingNotesSearchResponse,
  MeetingNotesSearchResult,
  OrganizationId,
  ProjectId,
  TicketKey,
} from "@ostra/protocol";

import type { BlobService } from "../blobs/blob-service.ts";
import type { AccessTokens } from "../gateway/access-token.ts";
import type { TaskTokens } from "../gateway/task-token.ts";
import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from "../http.ts";
import { loadMeetingNoteMarkdown } from "../meetings/task-context.ts";
import { authorizeTaskCall } from "../memory/endpoints.ts";

// Milestone 17 (F-181/c5, F-182/c4, F-182/c5, ADR 0044, ADR 0080, ticket 07):
// Runner HTTP endpoints backing the sidecar's `meeting_notes_search` and `meeting_notes_read`
// MCP tools (`POST /runner/v1/tasks/:taskId/meetings/{search,read}`).
//
// Security invariants:
// - Authenticated by the task token (or host runner's access token on its active host lease)
//   via `authorizeTaskCall`; no Google credentials ever leave core.
// - Strictly project-scoped (`WHERE organizationId = $1 AND projectId = $2`): never org-wide.
// - Any cross-project, cross-org, or unknown meeting note ID answers `{ id, status: "not_found" }`
//   with zero leakage.
// - Every query term is a bound parameter; titles, snippets, queries, and markdown are never logged.

const meetingsPath = new RegExp(`^${RUNNER_PATH_PREFIX}/tasks/([^/]+)/meetings/(search|read)$`);

/** Minimum token length for prefix matching in Postgres FTS (aligned with `memory/store.ts`). */
const PREFIX_MIN_CHARS = 3;

export type MeetingsEndpointDeps = {
  readonly db: Db;
  readonly tokens: AccessTokens;
  readonly taskTokens: TaskTokens;
  readonly blobs: Pick<BlobService, "read">;
  readonly clock: Clock;
  readonly logger: Logger;
};

/** Selects the best-matching single line for a search snippet, capped at `meetingNoteSnippetMaxChars`. */
const bestMeetingSnippet = (
  title: string,
  quickNotes: string | null,
  fullNotes: string | null,
  terms: readonly string[],
): string => {
  const combined = [quickNotes ?? "", fullNotes ?? ""].filter((part) => part.trim() !== "").join("\n");
  let best = title.trim();
  let bestHits = 0;
  for (const rawLine of combined.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "") {
      continue;
    }
    const lower = trimmed.toLowerCase();
    const hits = terms.filter((term) => term !== "" && lower.includes(term)).length;
    if (hits > bestHits) {
      best = trimmed;
      bestHits = hits;
    }
  }
  const normalized = best.replace(/\s+/g, " ").trim();
  const maxChars = runnerLimits.meetingNoteSnippetMaxChars;
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars - 1)}…`;
};

/**
 * Ranked full-text search over one project's `MeetingNote` rows (`english` `searchVector` +
 * `simple` `vector` + code-ish substring fallback via `queryTerms`). Strictly scoped to
 * `(organizationId, projectId)` — never org-wide.
 */
export const searchProjectMeetingNotes = async (
  db: Db,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly query: string;
    readonly limit: number;
  },
): Promise<MeetingNotesSearchResponse> => {
  const { words, codes } = queryTerms(input.query);
  if (words.length === 0 && codes.length === 0) {
    return { notes: [] };
  }
  const cappedLimit = Math.max(1, Math.min(input.limit, runnerLimits.meetingSearchResultsMax));

  const rows = await db.$queryRaw<
    readonly {
      id: string;
      title: string;
      meetingStartedAt: Date | null;
      attendanceTrust: string;
      sourceKind: string;
      quickNotesMarkdown: string | null;
      fullNotesMarkdown: string | null;
      terms: readonly string[] | null;
    }[]
  >`
    WITH "terms" AS (
      SELECT DISTINCT ON (l."lexeme") l."lexeme", w."word",
        (quote_literal(l."lexeme") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*' ELSE '' END)::tsquery AS "anyQuery",
        (quote_literal(l."lexeme") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*A' ELSE ':A' END)::tsquery AS "titleQuery",
        (quote_literal(w."word") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*' ELSE '' END)::tsquery AS "simpleQuery"
      FROM unnest(${words}::text[]) AS w("word")
      CROSS JOIN LATERAL unnest(tsvector_to_array(to_tsvector('english', w."word"))) AS l("lexeme")
      ORDER BY l."lexeme", length(w."word")
    ),
    "codes" AS (SELECT c."code" FROM unnest(${codes}::text[]) AS c("code"))
    SELECT
      n."id",
      n."title",
      n."meetingStartedAt",
      n."attendanceTrust"::text AS "attendanceTrust",
      n."sourceKind"::text AS "sourceKind",
      n."quickNotesMarkdown",
      n."fullNotesMarkdown",
      ARRAY(SELECT t."lexeme" FROM "terms" t) || ARRAY(SELECT t."word" FROM "terms" t) AS "terms"
    FROM "meeting_note" n
    CROSS JOIN LATERAL (
      SELECT
        (SELECT count(*) FROM "codes" c
         WHERE strpos(lower(n."title" || ' ' || COALESCE(n."quickNotesMarkdown", '') || ' ' || COALESCE(n."fullNotesMarkdown", '')), c."code") > 0) AS "codeHits",
        (SELECT count(*) FROM "codes" c WHERE strpos(lower(n."title"), c."code") > 0) AS "codeTitleHits",
        (SELECT count(*) FROM "terms" t WHERE n."searchVector" @@ t."anyQuery" OR n."vector" @@ t."simpleQuery") AS "wordHits",
        (SELECT count(*) FROM "terms" t WHERE n."searchVector" @@ t."titleQuery") AS "titleHits",
        COALESCE(
          ts_rank_cd(n."searchVector", (SELECT string_agg(t."anyQuery"::text, ' & ') FROM "terms" t WHERE n."searchVector" @@ t."anyQuery")::tsquery, 1 | 32),
          0
        ) AS "closeness"
    ) s
    WHERE n."organizationId" = ${input.organizationId}
      AND n."projectId" = ${input.projectId}
      AND (s."codeHits" > 0 OR s."wordHits" > 0)
    ORDER BY
      s."codeHits" DESC,
      (s."wordHits" + 0.5 * (s."titleHits" + s."codeTitleHits") + s."closeness") DESC,
      COALESCE(n."meetingStartedAt", n."createdAt") DESC,
      n."id"
    LIMIT ${cappedLimit}`;

  if (rows.length === 0) {
    return { notes: [] };
  }

  const matchedIds = rows.map((row) => row.id);
  const ticketLinks = await db.meetingNoteTicketLink.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      meetingNoteId: { in: matchedIds },
    },
    select: { meetingNoteId: true, ticket: { select: { key: true } } },
    orderBy: { createdAt: "asc" },
  });

  const keysByNoteId = new Map<string, TicketKey[]>();
  for (const link of ticketLinks) {
    const parsedKey = ticketKeySchema.safeParse(link.ticket.key);
    if (!parsedKey.success) {
      continue;
    }
    const list = keysByNoteId.get(link.meetingNoteId) ?? [];
    if (list.length < runnerLimits.meetingLinkedTicketKeysMax && !list.includes(parsedKey.data)) {
      list.push(parsedKey.data);
      keysByNoteId.set(link.meetingNoteId, list);
    }
  }

  const notes: MeetingNotesSearchResult[] = rows.map((row) => {
    const snippet = bestMeetingSnippet(row.title, row.quickNotesMarkdown, row.fullNotesMarkdown, [
      ...(row.terms ?? []),
      ...codes,
    ]);
    return {
      id: meetingNoteIdSchema.parse(row.id),
      title: row.title.trim().slice(0, runnerLimits.meetingNoteTitleMaxChars) || "Untitled meeting",
      meetingStartedAt: row.meetingStartedAt === null ? null : row.meetingStartedAt.getTime(),
      attendanceTrust: meetingAttendanceTrustSchema.catch("unknown").parse(row.attendanceTrust),
      sourceKind: meetingNoteSourceKindSchema.catch("gemini_notes").parse(row.sourceKind),
      snippet,
      linkedTicketKeys: keysByNoteId.get(row.id) ?? [],
    };
  });

  return meetingNotesSearchResponseSchema.parse({ notes });
};

/**
 * Batch-reads up to 10 `MeetingNote` snapshots strictly scoped to `(organizationId, projectId)`.
 * Any ID outside this project (another project in the same org, another org, or nonexistent)
 * returns `{ id, status: "not_found" }` with zero metadata leakage.
 */
export const readProjectMeetingNotes = async (
  deps: { readonly db: Db; readonly blobs: Pick<BlobService, "read"> },
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly meetingNoteIds: readonly MeetingNoteId[];
  },
): Promise<MeetingNotesReadResponse> => {
  const uniqueIds = [...new Set(input.meetingNoteIds)].slice(0, runnerLimits.meetingReadNotesMax);
  const rows = await deps.db.meetingNote.findMany({
    where: {
      id: { in: uniqueIds },
      organizationId: input.organizationId,
      projectId: input.projectId,
    },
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
  });
  const byId = new Map(rows.map((row) => [row.id, row] as const));

  const notes: MeetingNotesReadNote[] = [];
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (row === undefined) {
      notes.push({ id, status: "not_found" });
      continue;
    }
    const { markdown } = await loadMeetingNoteMarkdown(deps.blobs, input.organizationId, row);
    const boundedMarkdown = truncateBytes(markdown, runnerLimits.meetingNoteMarkdownMaxBytes);
    notes.push({
      id,
      status: "ok",
      title: row.title.trim().slice(0, runnerLimits.meetingNoteTitleMaxChars) || "Untitled meeting",
      meetingStartedAt: row.meetingStartedAt === null ? null : row.meetingStartedAt.getTime(),
      attendanceTrust: meetingAttendanceTrustSchema.catch("unknown").parse(row.attendanceTrust),
      markdown: boundedMarkdown,
    });
  }

  return meetingNotesReadResponseSchema.parse({ notes });
};

export const handleMeetingsEndpoint =
  (deps: MeetingsEndpointDeps) =>
  async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const match = meetingsPath.exec(url.pathname);
    if (match === null) {
      return false;
    }
    const [, rawTaskId, which] = match;
    const decodedTaskId = safeDecodeURIComponent(rawTaskId ?? "");
    const taskId = decodedTaskId === null ? null : taskIdSchema.safeParse(decodedTaskId);
    if (taskId?.success !== true) {
      sendError(response, 404, "not-found", "no such task");
      return true;
    }
    const context = await authorizeTaskCall(deps, request, response, taskId.data);
    if (context === null) {
      return true;
    }
    const logger = deps.logger.child({ component: "meetings-endpoints", taskId: context.taskId });

    if (which === "search" && request.method === "POST") {
      const body = await readJsonBody(request, 8 * 1024);
      const parsed = body.ok ? meetingNotesSearchInputSchema.safeParse(body.value) : undefined;
      if (parsed?.success !== true) {
        sendError(response, 400, "bad-request", "the body is not a meeting notes search");
        return true;
      }
      const answer = await searchProjectMeetingNotes(deps.db, {
        organizationId: context.organizationId,
        projectId: context.projectId,
        query: parsed.data.query,
        limit: parsed.data.limit,
      });
      logger.info("meetings.searched", { results: answer.notes.length });
      sendJson(response, 200, answer);
      return true;
    }

    if (which === "read" && request.method === "POST") {
      const body = await readJsonBody(request, 8 * 1024);
      const parsed = body.ok ? meetingNotesReadInputSchema.safeParse(body.value) : undefined;
      if (parsed?.success !== true) {
        sendError(response, 400, "bad-request", "the body is not a meeting notes read request");
        return true;
      }
      const answer = await readProjectMeetingNotes(
        { db: deps.db, blobs: deps.blobs },
        {
          organizationId: context.organizationId,
          projectId: context.projectId,
          meetingNoteIds: parsed.data.meetingNoteIds,
        },
      );
      const found = answer.notes.filter((note) => note.status === "ok").length;
      logger.info("meetings.read", {
        asked: parsed.data.meetingNoteIds.length,
        found,
        notFound: answer.notes.length - found,
      });
      sendJson(response, 200, answer);
      return true;
    }

    sendError(response, 404, "not-found", "no such route");
    return true;
  };
