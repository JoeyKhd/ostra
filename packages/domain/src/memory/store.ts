import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db, DbOrTx, Tx } from "@ostra/db";
import { Prisma } from "@ostra/db";
import {
  memberIdSchema,
  memoryPathSchema,
  memoryStakeholderSchema,
  memoryTagSchema,
  noteIdSchema,
  organizationIdSchema,
  projectIdSchema,
  proposalIdSchema,
  repoFullNameSchema,
  repoIdSchema,
  runnerLimits,
  sessionIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { MemoryKind, MemoryNote, MemoryScope, MemorySearchResult, NoteId, OrganizationId, ProjectId, ProposalId, RepoId, TaskSpecMemory } from "@ostra/protocol";

import { storedServerInputsSchema } from "../library/stored.ts";
import type { AuditLog, Clock } from "../ports.ts";
import { appendServerEvent } from "../use-cases/server-events.ts";
import type { BuildMemoryBlock, ProposeNote, RecordMemoryUse, SearchNotes } from "../use-cases/m4-signatures.ts";
import { buildMemoryIndex, defaultMemoryLimits, renderMemoryBlock } from "./block.ts";
import type { BlockNote, MemoryLimits, NoteSource } from "./block.ts";
import { loadTaskRepoMaps, resolveProjectRepoByName } from "./repo-maps.ts";
import { classifyMemoryScope } from "./router.ts";
import { scanMemoryText } from "./secret-scan.ts";

// Memory's store (F-110, F-111, ADR 0044 amended, Q91; extended ADR 0082, F-185..F-188): what a
// session starts with, what the memory tools read, and what an agent proposes. Every query is
// scoped to one organization and, for project/repo notes, one project, with text as bound
// parameters. A note's text, a query and a proposal's text never reach a log line.

/** The active, non-superseded, non-expired notes a session of `projectId` may see. */
const visibleNotes = (
  organizationId: OrganizationId,
  projectId: ProjectId | null,
  options?: { readonly now?: number; readonly repoIds?: readonly RepoId[] },
) => {
  const nowDate = new Date(options?.now ?? Date.now());
  const scopeFilter =
    projectId === null
      ? [{ projectId: null }]
      : options?.repoIds !== undefined && options.repoIds.length > 0
        ? [
            { projectId: null },
            { projectId, repoId: null },
            { projectId, repoId: { in: [...options.repoIds] } },
          ]
        : [{ projectId: null }, { projectId }];
  return {
    organizationId,
    status: "active" as const,
    supersededByNoteId: null,
    AND: [
      { OR: scopeFilter },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: nowDate } }] },
    ],
  };
};

const sourceOf = (
  row: { readonly sourceKind: string; readonly sourceTaskId: string | null; readonly authorMemberId: string | null },
  names: ReadonlyMap<string, string>,
  titles: ReadonlyMap<string, string>,
): NoteSource => {
  const author = row.authorMemberId === null ? "a former member" : (names.get(row.authorMemberId) ?? "a former member");
  switch (row.sourceKind) {
    case "task":
      return row.sourceTaskId === null
        ? { kind: "member", memberName: author }
        : { kind: "task", taskId: taskIdSchema.parse(row.sourceTaskId), taskTitle: titles.get(row.sourceTaskId) ?? "an earlier task" };
    case "diff_comment":
      return { kind: "diff_comment", memberName: author };
    case "pr_comment":
      return { kind: "pr_comment", memberName: author };
    case "proposal":
      return { kind: "proposal", approvedBy: author };
    default:
      return { kind: "member", memberName: author };
  }
};

/**
 * The active notes of a project (including its attached repos) and its organization, as the index
 * builder reads them; with no project, the organization's own notes (its Memory page's index line).
 */
export const loadBlockNotes = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId | null,
  options?: { readonly now?: number; readonly repoIds?: readonly RepoId[] },
): Promise<readonly BlockNote[]> => {
  const rows = await db.memoryNote.findMany({
    where: visibleNotes(organizationId, projectId, options),
    select: {
      id: true,
      scope: true,
      kind: true,
      title: true,
      body: true,
      always: true,
      lastUsedAt: true,
      updatedAt: true,
      sourceKind: true,
      sourceTaskId: true,
      authorMemberId: true,
      repoId: true,
      paths: true,
      tags: true,
      stakeholder: true,
      supersedesNoteId: true,
      expiresAt: true,
    },
  });
  const memberIds = [...new Set(rows.flatMap((row) => (row.authorMemberId === null ? [] : [row.authorMemberId])))];
  const taskIds = [...new Set(rows.flatMap((row) => (row.sourceTaskId === null ? [] : [row.sourceTaskId])))];
  const repoIds = [...new Set(rows.flatMap((row) => (row.repoId === null ? [] : [row.repoId])))];
  const supersededIds = [...new Set(rows.flatMap((row) => (row.supersedesNoteId === null ? [] : [row.supersedesNoteId])))];
  const [members, tasks, repos, supersededNotes] = await Promise.all([
    memberIds.length === 0
      ? []
      : db.member.findMany({ where: { id: { in: memberIds }, organizationId }, select: { id: true, user: { select: { name: true } } } }),
    taskIds.length === 0 ? [] : db.task.findMany({ where: { id: { in: taskIds }, organizationId }, select: { id: true, title: true } }),
    repoIds.length === 0 ? [] : db.repo.findMany({ where: { id: { in: repoIds }, organizationId }, select: { id: true, fullName: true } }),
    supersededIds.length === 0 ? [] : db.memoryNote.findMany({ where: { id: { in: supersededIds }, organizationId }, select: { id: true, title: true } }),
  ]);
  const names = new Map(members.map((member) => [member.id, member.user.name]));
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const repoNames = new Map(repos.map((repo) => [repo.id, repoFullNameSchema.parse(repo.fullName)]));
  const supersededTitles = new Map(supersededNotes.map((note) => [note.id, note.title]));
  return rows.map((row) => ({
    noteId: noteIdSchema.parse(row.id),
    scope: row.scope,
    kind: row.kind,
    title: row.title,
    body: row.body,
    always: row.always,
    lastUsedAt: row.lastUsedAt?.getTime() ?? null,
    updatedAt: row.updatedAt.getTime(),
    source: sourceOf(row, names, titles),
    authorMemberId: row.authorMemberId === null ? null : memberIdSchema.parse(row.authorMemberId),
    repoId: row.repoId === null ? null : repoIdSchema.parse(row.repoId),
    repoFullName: row.repoId === null ? null : (repoNames.get(row.repoId) ?? null),
    paths: row.paths,
    tags: row.tags,
    stakeholder: row.stakeholder,
    supersedesTitle: row.supersedesNoteId === null ? null : (supersededTitles.get(row.supersedesNoteId) ?? null),
    expiresAt: row.expiresAt?.getTime() ?? null,
  }));
};

/**
 * The spec's `memory` section (F-110; extended ADR 0082, F-186, F-188): the "always" notes in full,
 * living repository architecture map digests for attached repos, top task-matched notes dynamically
 * recalled from `taskQuery`, and the index in ADR 0044/0082 order. `null` when the project and its
 * organization have no active notes and no repository maps.
 */
export const buildMemoryBlock = (async (db: Db, input, limits: MemoryLimits = defaultMemoryLimits): Promise<TaskSpecMemory | null> => {
  const now = input.now ?? Date.now();
  const taskRepos = input.taskRepos ?? [];
  const taskRepoIds = taskRepos.map((repo) => repo.repoId);
  const [notes, repoMapState] = await Promise.all([
    loadBlockNotes(db, input.organizationId, input.projectId, {
      now,
      ...(taskRepoIds.length > 0 ? { repoIds: taskRepoIds } : {}),
    }),
    taskRepos.length > 0
      ? loadTaskRepoMaps(db, { organizationId: input.organizationId, projectId: input.projectId, taskRepos })
      : Promise.resolve({ maps: [], unmappedRepos: [] }),
  ]);
  if (notes.length === 0 && repoMapState.maps.length === 0) {
    return null;
  }
  const built = buildMemoryIndex(notes, limits);
  let matched: readonly BlockNote[] = [];
  if (input.taskQuery !== undefined && input.taskQuery.trim() !== "" && notes.length > 0) {
    const ranked = await rankNotes(
      db,
      {
        kind: "visible",
        organizationId: input.organizationId,
        projectId: input.projectId,
        ...(taskRepoIds.length > 0 ? { repoIds: taskRepoIds } : {}),
        now,
      },
      input.taskQuery,
      runnerLimits.memoryMatchedMaxNotes + built.always.length,
    );
    const byId = new Map(built.index.map((note) => [note.noteId, note] as const));
    matched = ranked.flatMap((hit) => {
      const note = byId.get(hit.noteId);
      return note === undefined || note.always ? [] : [note];
    });
  }
  return renderMemoryBlock(built, input.tools, {
    repoMaps: repoMapState.maps,
    matched,
    unmappedRepos: repoMapState.unmappedRepos,
  });
}) satisfies BuildMemoryBlock;

// ---------- the memory tools (the sidecar's endpoints) ----------

/** A character a word doesn't hold: a term with one inside or in front is code-ish (`OSTRA_CORE_URL`, `--frozen-lockfile`, `a/b.ts`). */
const CODE_CHARACTER = /[_\-/.:@$=\\#~+]/u;
/** The sentence's punctuation around a term, which isn't part of it: quotes and brackets, and a trailing stop or colon. */
const AROUND_TERM = /^["'`“”‘’()[\]{}<>,;!?]+|["'`“”‘’()[\]{}<>,;!?.:]+$/gu;
/** The most code-ish terms one search matches as written. */
const CODE_TERMS_MAX = 8;

/**
 * A query's terms for `memory_search` (F-110/c9): its words (letters and digits, the parts of a
 * code-ish term among them), which Postgres stems and drops the stop words of, and its code-ish
 * terms, lower-cased, which match a note's text as written.
 */
export const queryTerms = (query: string): { readonly words: readonly string[]; readonly codes: readonly string[] } => {
  const codes = new Set<string>();
  for (const raw of query.toLowerCase().split(/\s+/u)) {
    const term = raw.replaceAll(AROUND_TERM, "");
    if (codes.size < CODE_TERMS_MAX && CODE_CHARACTER.test(term) && /[\p{L}\p{N}]/u.test(term)) {
      codes.add(term);
    }
  }
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 32);
  return { words, codes: [...codes] };
};

/** A word this long or longer matches as a prefix ("migr" finds "migration", `api` finds "APIs"); a shorter one, whole. */
const PREFIX_MIN_CHARS = 3;

/** The note's line that holds most of the query's words: what a result shows instead of the body. */
const bestLine = (title: string, body: string, words: readonly string[]): string => {
  let best = title;
  let bestHits = 0;
  for (const line of body.split(/\r?\n/)) {
    const lower = line.toLowerCase();
    const hits = words.filter((word) => lower.includes(word)).length;
    if (hits > bestHits && line.trim() !== "") {
      best = line.trim();
      bestHits = hits;
    }
  }
  const chars: string[] = [];
  for (const char of best) {
    chars.push(char);
  }
  return chars.length <= runnerLimits.memoryQueryMaxChars ? best : `${chars.slice(0, runnerLimits.memoryQueryMaxChars - 1).join("")}…`;
};

/** Which notes a ranked search reads: always one organization's, and only these. */
export type NoteSearchScope =
  /**
   * `memory_search`'s, and a proposal's related notes': the active, non-expired, non-superseded
   * notes of the organization and, when given, of its project (optionally filtered by scope, kind,
   * or repo), less the one `excluding` names.
   */
  | {
      readonly kind: "visible";
      readonly organizationId: OrganizationId;
      readonly projectId: ProjectId | null;
      readonly excluding?: NoteId | null;
      readonly scope?: MemoryScope;
      readonly memoryKind?: MemoryKind;
      readonly repoId?: RepoId | null;
      readonly repoIds?: readonly RepoId[];
      readonly now?: number;
    }
  /** The Memory page's: one scope's notes (the organization's own, or one project's + its repos'), of one status. */
  | {
      readonly kind: "scope";
      readonly organizationId: OrganizationId;
      readonly scope: MemoryScope;
      readonly projectId: ProjectId | null;
      readonly repoId?: RepoId | null;
      readonly includeRepoNotes?: boolean;
      readonly status: "active" | "archived";
    };

/** One ranked note, best first: its line is the one that holds most of the query's terms. */
export type RankedNote = {
  readonly noteId: NoteId;
  readonly title: string;
  readonly version: number;
  readonly kind: MemoryKind;
  readonly scope: MemoryScope;
  readonly line: string;
  readonly repoId: RepoId | null;
  readonly stakeholder: string | null;
  readonly paths: readonly string[];
};

const noteSearchWhere = (where: NoteSearchScope): Prisma.Sql => {
  switch (where.kind) {
    case "visible": {
      const nowDate = new Date(where.now ?? Date.now());
      const parts: Prisma.Sql[] = [
        Prisma.sql`n."organizationId" = ${where.organizationId}`,
        Prisma.sql`n."status" = 'active'`,
        Prisma.sql`n."supersededByNoteId" IS NULL`,
        Prisma.sql`(n."expiresAt" IS NULL OR n."expiresAt" > ${nowDate})`,
        Prisma.sql`(n."projectId" IS NULL OR n."projectId" = ${where.projectId})`,
        Prisma.sql`n."id" <> ${where.excluding ?? ""}`,
      ];
      if (where.scope !== undefined) {
        parts.push(Prisma.sql`n."scope"::text = ${where.scope}`);
      }
      if (where.memoryKind !== undefined) {
        parts.push(Prisma.sql`n."kind"::text = ${where.memoryKind}`);
      }
      if (where.repoId !== undefined && where.repoId !== null) {
        parts.push(Prisma.sql`n."repoId" = ${where.repoId}`);
      } else if (where.repoIds !== undefined && where.repoIds.length > 0) {
        parts.push(Prisma.sql`(n."repoId" IS NULL OR n."repoId" = ANY(${[...where.repoIds]}::text[]))`);
      }
      return Prisma.join(parts, " AND ");
    }
    case "scope": {
      const parts: Prisma.Sql[] = [
        Prisma.sql`n."organizationId" = ${where.organizationId}`,
        Prisma.sql`n."projectId" IS NOT DISTINCT FROM ${where.projectId}`,
        Prisma.sql`n."status"::text = ${where.status}`,
      ];
      if (where.scope === "project" && where.includeRepoNotes === true) {
        parts.push(Prisma.sql`n."scope"::text IN ('project', 'repo')`);
        if (where.repoId !== undefined && where.repoId !== null) {
          parts.push(Prisma.sql`n."repoId" = ${where.repoId}`);
        }
      } else {
        parts.push(Prisma.sql`n."scope"::text = ${where.scope}`);
        if (where.repoId !== undefined) {
          parts.push(Prisma.sql`n."repoId" IS NOT DISTINCT FROM ${where.repoId}`);
        }
      }
      return Prisma.join(parts, " AND ");
    }
    default:
      return where satisfies never;
  }
};

/**
 * Hybrid full-text + path + tag + reinforcement ranking over the notes `where` names (F-110/c8,
 * ADR 0044; extended ADR 0082, F-188). Keeps stock Postgres with zero external vector service.
 */
export const rankNotes = async (db: DbOrTx, where: NoteSearchScope, query: string, limit: number): Promise<readonly RankedNote[]> => {
  const { words, codes } = queryTerms(query);
  if (words.length === 0 && codes.length === 0) {
    return [];
  }
  const rows = await db.$queryRaw<
    readonly {
      id: string;
      title: string;
      body: string;
      version: number;
      kind: MemoryKind;
      scope: MemoryScope;
      repoId: string | null;
      stakeholder: string | null;
      paths: readonly string[];
      terms: readonly string[] | null;
    }[]
  >`
    WITH "terms" AS (
      SELECT DISTINCT ON (l."lexeme") l."lexeme", w."word",
        (quote_literal(l."lexeme") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*' ELSE '' END)::tsquery AS "anyQuery",
        (quote_literal(l."lexeme") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*A' ELSE ':A' END)::tsquery AS "titleQuery",
        (quote_literal(l."lexeme") || CASE WHEN length(w."word") >= ${PREFIX_MIN_CHARS} THEN ':*' ELSE '' END)::tsquery AS "simpleQuery"
      FROM unnest(${words}::text[]) AS w("word")
      CROSS JOIN LATERAL unnest(tsvector_to_array(to_tsvector('english', w."word"))) AS l("lexeme")
      ORDER BY l."lexeme", length(w."word")
    ),
    "codes" AS (SELECT c."code" FROM unnest(${codes}::text[]) AS c("code"))
    SELECT n."id", n."title", n."body", n."version", n."kind"::text AS "kind", n."scope"::text AS "scope",
      n."repoId", n."stakeholder", n."paths",
      ARRAY(SELECT t."lexeme" FROM "terms" t) || ARRAY(SELECT t."word" FROM "terms" t) AS "terms"
    FROM "memory_note" n
    CROSS JOIN LATERAL (
      SELECT
        (SELECT count(*) FROM "codes" c WHERE strpos(lower(n."title" || ' ' || n."body" || ' ' || array_to_string(n."paths", ' ')), c."code") > 0) AS "codeHits",
        (SELECT count(*) FROM "codes" c WHERE strpos(lower(n."title"), c."code") > 0) AS "codeTitleHits",
        (SELECT count(*) FROM "codes" c WHERE strpos(lower(array_to_string(n."paths", ' ')), c."code") > 0) AS "pathHits",
        (SELECT count(*) FROM "terms" t WHERE strpos(lower(array_to_string(n."tags", ' ')), t."word") > 0) AS "tagHits",
        (SELECT count(*) FROM "terms" t WHERE n."searchVector" @@ t."anyQuery" OR n."vector" @@ t."simpleQuery") AS "wordHits",
        (SELECT count(*) FROM "terms" t WHERE n."searchVector" @@ t."titleQuery") AS "titleHits",
        COALESCE(
          ts_rank_cd(n."searchVector", (SELECT string_agg(t."anyQuery"::text, ' & ') FROM "terms" t WHERE n."searchVector" @@ t."anyQuery")::tsquery, 1 | 32),
          0
        ) AS "closeness"
    ) s
    WHERE ${noteSearchWhere(where)}
      AND (s."codeHits" > 0 OR s."wordHits" > 0 OR s."pathHits" > 0 OR s."tagHits" > 0)
    ORDER BY
      s."codeHits" DESC,
      (
        s."wordHits"
        + 0.5 * (s."titleHits" + s."codeTitleHits")
        + 0.4 * s."pathHits"
        + 0.35 * s."tagHits"
        + s."closeness"
        + (CASE n."scope"::text WHEN 'repo' THEN 0.12 WHEN 'project' THEN 0.06 ELSE 0 END)
        + LEAST(0.25, ln(1 + n."useCount") * 0.06)
      ) DESC,
      n."updatedAt" DESC,
      n."id"
    LIMIT ${Math.max(1, limit)}`;
  return rows.map((row) => ({
    noteId: noteIdSchema.parse(row.id),
    title: row.title,
    version: row.version,
    kind: row.kind,
    scope: row.scope,
    line: bestLine(row.title, row.body, [...(row.terms ?? []), ...codes]),
    repoId: row.repoId === null ? null : repoIdSchema.parse(row.repoId),
    stakeholder: row.stakeholder,
    paths: row.paths,
  }));
};

/** `memory_search` (F-110/c8, c9; extended ADR 0082): the active notes of the organization, project and repos, ranked, at most 20. */
export const searchNotes = (async (db, input): Promise<readonly MemorySearchResult[]> => {
  const limit = Math.max(1, Math.min(input.limit, runnerLimits.memorySearchResultsMax));
  const found = await rankNotes(
    db,
    {
      kind: "visible",
      organizationId: input.organizationId,
      projectId: input.projectId,
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.kind === undefined ? {} : { memoryKind: input.kind }),
      ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
      ...(input.now === undefined ? {} : { now: input.now }),
    },
    input.query,
    limit,
  );
  const repoIds = [...new Set(found.flatMap((note) => (note.repoId === null ? [] : [note.repoId])))];
  const repos =
    repoIds.length === 0
      ? []
      : await db.repo.findMany({ where: { id: { in: repoIds }, organizationId: input.organizationId }, select: { id: true, fullName: true } });
  const repoNames = new Map(repos.map((repo) => [repo.id, repoFullNameSchema.parse(repo.fullName)]));
  return found.map((note) => {
    const repoName = note.repoId === null ? undefined : repoNames.get(note.repoId);
    return {
      noteId: note.noteId,
      title: note.title,
      line: note.line,
      kind: note.kind,
      scope: note.scope,
      ...(repoName === undefined ? {} : { repo: repoName }),
      ...(note.stakeholder === null ? {} : { stakeholder: note.stakeholder }),
      ...(note.paths.length === 0 ? {} : { paths: [...note.paths] }),
    };
  });
}) satisfies SearchNotes;

/** One active note of the project or its organization (`memory_read`), or `null` for any other. */
export const readNote = async (
  db: DbOrTx,
  input: { readonly organizationId: OrganizationId; readonly projectId: ProjectId; readonly noteId: NoteId; readonly now?: number },
): Promise<MemoryNote | null> => {
  const row = await db.memoryNote.findFirst({
    where: { id: input.noteId, ...visibleNotes(input.organizationId, input.projectId, input.now === undefined ? undefined : { now: input.now }) },
    select: {
      id: true,
      title: true,
      body: true,
      kind: true,
      scope: true,
      version: true,
      repoId: true,
      paths: true,
      tags: true,
      stakeholder: true,
      supersedesNoteId: true,
      expiresAt: true,
    },
  });
  if (row === null) {
    return null;
  }
  const [repo, superseded] = await Promise.all([
    row.repoId === null ? null : db.repo.findFirst({ where: { id: row.repoId, organizationId: input.organizationId }, select: { fullName: true } }),
    row.supersedesNoteId === null
      ? null
      : db.memoryNote.findFirst({ where: { id: row.supersedesNoteId, organizationId: input.organizationId }, select: { id: true, title: true } }),
  ]);
  return {
    noteId: noteIdSchema.parse(row.id),
    title: row.title,
    body: row.body,
    kind: row.kind,
    scope: row.scope,
    version: row.version,
    ...(repo === null ? {} : { repo: repoFullNameSchema.parse(repo.fullName) }),
    ...(row.paths.length === 0 ? {} : { paths: row.paths }),
    ...(row.tags.length === 0 ? {} : { tags: row.tags }),
    ...(row.stakeholder === null ? {} : { stakeholder: row.stakeholder }),
    ...(superseded === null ? {} : { supersedesNoteId: noteIdSchema.parse(superseded.id), supersedesTitle: superseded.title }),
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt.getTime() }),
  };
};

/**
 * `memory.used` (F-110, ADR 0044, Q91): one row per session, note and way, every one of them. Only
 * `read` and `search` move a note's `lastUsedAt` and `useCount`, once per session: a note listed in
 * the index, or carried in full, isn't "used" by being shown, so the index doesn't keep its own
 * notes in it. A note ID of another organization, or of another project, is dropped.
 */
export const recordMemoryUse = (async (tx: Tx, input): Promise<void> => {
  const task = await tx.task.findFirst({ where: { id: input.taskId, organizationId: input.organizationId }, select: { projectId: true } });
  if (task === null || input.noteIds.length === 0) {
    return;
  }
  const projectId = projectIdSchema.parse(task.projectId);
  const known = await tx.memoryNote.findMany({
    where: { id: { in: [...new Set(input.noteIds)] }, organizationId: input.organizationId, OR: [{ projectId: null }, { projectId }] },
    select: { id: true },
  });
  if (known.length === 0) {
    return;
  }
  const ids = known.map((note) => note.id);
  const already = await tx.memoryUse.findMany({ where: { sessionId: input.sessionId, via: input.via, noteId: { in: ids } }, select: { noteId: true } });
  const seen = new Set(already.map((row) => row.noteId));
  const fresh = ids.filter((id) => !seen.has(id));
  if (fresh.length === 0) {
    return;
  }
  const at = new Date(input.at);
  await tx.memoryUse.createMany({
    data: fresh.map((noteId) => ({
      organizationId: input.organizationId,
      projectId,
      taskId: input.taskId,
      sessionId: input.sessionId,
      noteId,
      via: input.via,
      at,
    })),
    skipDuplicates: true,
  });
  switch (input.via) {
    case "read":
    case "search":
      await tx.memoryNote.updateMany({
        where: { id: { in: fresh }, organizationId: input.organizationId },
        data: { lastUsedAt: at, useCount: { increment: 1 } },
      });
      return;
    case "index":
    case "always":
      return;
    default:
      return input.via satisfies never;
  }
}) satisfies RecordMemoryUse;

// ---------- proposals (F-111; extended ADR 0082) ----------

/**
 * The organization's stored secret values, for the scan: its environments' secrets, model
 * providers' tokens, OAuth grants and client secrets, Claude subscriptions, Slack installations,
 * tracker/code-host connections, and library server secret inputs. Read through the secret store;
 * never logged, never returned.
 */
export const organizationSecretValues = async (
  db: DbOrTx,
  secretStore: Pick<SecretStoreAdapter, "get">,
  organizationId: OrganizationId,
): Promise<readonly string[]> => {
  const [
    entries,
    providers,
    oauthGrants,
    oauthClients,
    claudeSubscriptions,
    slackInstallations,
    connections,
    libraryVersions,
  ] = await Promise.all([
    db.environmentEntry.findMany({ where: { organizationId, kind: "secret", secretRef: { not: null } }, select: { secretRef: true } }),
    db.modelProvider.findMany({ where: { organizationId }, select: { tokenSecretRef: true } }),
    db.oAuthGrant.findMany({ where: { organizationId }, select: { accessTokenSecretRef: true, refreshTokenSecretRef: true } }),
    db.oAuthClientRegistration.findMany({ where: { organizationId, clientSecretRef: { not: null } }, select: { clientSecretRef: true } }),
    db.claudeSubscription.findMany({ where: { organizationId }, select: { tokenSecretRef: true } }),
    db.slackInstallation.findMany({
      where: { organizationId },
      select: {
        clientSecretSecretRef: true,
        botTokenSecretRef: true,
        refreshTokenSecretRef: true,
        appTokenSecretRef: true,
        appTokenRefreshSecretRef: true,
        signingSecretSecretRef: true,
      },
    }),
    db.connection.findMany({
      where: { organizationId },
      select: {
        privateKeySecretRef: true,
        webhookSecretSecretRef: true,
        clientSecretSecretRef: true,
        accessTokenSecretRef: true,
        refreshTokenSecretRef: true,
      },
    }),
    db.libraryItemVersion.findMany({ where: { organizationId }, select: { serverInputs: true } }),
  ]);
  const serverInputRefs: string[] = [];
  for (const version of libraryVersions) {
    const parsed = storedServerInputsSchema.safeParse(version.serverInputs);
    if (!parsed.success) {
      continue;
    }
    for (const input of [...Object.values(parsed.data.variables), ...Object.values(parsed.data.headers)]) {
      if (input.kind === "secret") {
        serverInputRefs.push(input.ref);
      }
    }
  }
  const refs = [
    ...new Set([
      ...entries.map((entry) => entry.secretRef),
      ...providers.map((provider) => provider.tokenSecretRef),
      ...oauthGrants.flatMap((grant) => [grant.accessTokenSecretRef, grant.refreshTokenSecretRef]),
      ...oauthClients.map((client) => client.clientSecretRef),
      ...claudeSubscriptions.map((sub) => sub.tokenSecretRef),
      ...slackInstallations.flatMap((install) => [
        install.clientSecretSecretRef,
        install.botTokenSecretRef,
        install.refreshTokenSecretRef,
        install.appTokenSecretRef,
        install.appTokenRefreshSecretRef,
        install.signingSecretSecretRef,
      ]),
      ...connections.flatMap((conn) => [
        conn.privateKeySecretRef,
        conn.webhookSecretSecretRef,
        conn.clientSecretSecretRef,
        conn.accessTokenSecretRef,
        conn.refreshTokenSecretRef,
      ]),
      ...serverInputRefs,
    ]),
  ];
  const values: string[] = [];
  for (const raw of refs) {
    const ref = secretRefSchema.safeParse(raw);
    if (!ref.success) {
      continue;
    }
    const value = await secretStore.get(organizationId, ref.data);
    if (value.ok) {
      values.push(value.value);
    }
  }
  return values;
};

/** `proposeNote`'s answer: a secret refusal names each kind found (never the value), for the agent's words. */
export type ProposeNoteResult =
  | { readonly ok: true; readonly proposalId: ProposalId; readonly recommendedScope?: MemoryScope; readonly routingReason?: string }
  | { readonly ok: false; readonly error: "secret-found"; readonly message: string; readonly found: readonly string[] }
  | { readonly ok: false; readonly error: "limit-reached" | "invalid" | "not-found"; readonly message: string };

export type ProposeNoteDeps = {
  readonly db: Db;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly adapters: { readonly secretStore: Pick<SecretStoreAdapter, "get"> };
  /** `OSTRA_MEMORY_PROPOSALS_PER_TASK`. */
  readonly proposalsPerTask?: number;
};

/**
 * An agent's proposal (`memory_propose`, or the closing turn): the secret scan, scope routing
 * (`classifyMemoryScope`, ADR 0082), the task's cap, then a `MemoryProposal` with the task and
 * session, `memory.proposed` in the thread and an audit entry, in one transaction. A refusal
 * stores nothing. It reaches no spec until a member approves it.
 */
export const proposeNote = (async (deps: ProposeNoteDeps, input): Promise<ProposeNoteResult> => {
  const cleanPaths = (input.paths ?? []).flatMap((p) => {
    const parsed = memoryPathSchema.safeParse(p);
    return parsed.success ? [parsed.data] : [];
  });
  const cleanTags = (input.tags ?? []).flatMap((tag) => {
    const parsed = memoryTagSchema.safeParse(tag);
    return parsed.success ? [parsed.data] : [];
  });
  const cleanStakeholder =
    input.stakeholder === undefined ? null : (memoryStakeholderSchema.safeParse(input.stakeholder).data ?? null);
  const secrets = await organizationSecretValues(deps.db, deps.adapters.secretStore, input.organizationId);
  const scan = scanMemoryText(
    [input.title, input.body, ...cleanPaths, ...cleanTags, ...(cleanStakeholder === null ? [] : [cleanStakeholder])],
    secrets,
  );
  if (!scan.ok) {
    return { ok: false, error: "secret-found", message: `The proposal holds ${scan.found.join(", ")}.`, found: scan.found } as const;
  }
  const cap = deps.proposalsPerTask ?? runnerLimits.memoryProposalsPerTask;
  return deps.db.$transaction(async (tx) => {
    // The task's lock: two proposals at once can't both take the last place under the cap.
    const locked = await tx.$queryRaw<readonly { projectId: string }[]>`
      SELECT "projectId" FROM "task" WHERE "id" = ${input.taskId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
    const projectRow = locked[0];
    if (projectRow === undefined) {
      return { ok: false, error: "not-found", message: "No such task" } as const;
    }
    const projectId = projectIdSchema.parse(projectRow.projectId);
    const made = await tx.memoryProposal.count({ where: { organizationId: input.organizationId, taskId: input.taskId, sourceKind: { in: ["agent", "closing_turn"] } } });
    if (made >= cap) {
      return { ok: false, error: "limit-reached", message: `This task has made its ${String(cap)} proposals.` } as const;
    }
    if (input.relatesTo !== null) {
      const related = await tx.memoryNote.findFirst({
        where: { id: input.relatesTo, organizationId: input.organizationId, OR: [{ projectId: null }, { projectId }] },
        select: { id: true },
      });
      if (related === null) {
        return { ok: false, error: "invalid", message: "The note it relates to isn't one this task can see." } as const;
      }
    }
    const projectRepos = await tx.repo.findMany({
      where: { organizationId: input.organizationId, projectId },
      select: { id: true, fullName: true },
    });
    const routerRepos = projectRepos.map((repo) => ({
      repoId: repoIdSchema.parse(repo.id),
      fullName: repoFullNameSchema.parse(repo.fullName),
    }));
    let explicitRepoId: RepoId | null = null;
    if (input.repo !== undefined) {
      const resolved = await resolveProjectRepoByName(tx, input.organizationId, projectId, input.repo);
      if (resolved === null) {
        return { ok: false, error: "invalid", message: "That repository does not belong to this project." } as const;
      }
      explicitRepoId = resolved.repoId;
    }
    const routing = classifyMemoryScope({
      title: input.title,
      body: input.body,
      kind: input.kind,
      paths: cleanPaths,
      repos: routerRepos,
      requestedScope: input.scope,
      requestedRepoId: explicitRepoId,
      ...(input.repo === undefined ? {} : { requestedRepo: input.repo }),
    });
    let finalRepoId: RepoId | null = null;
    if (input.scope === "repo") {
      finalRepoId = explicitRepoId ?? routing.recommendedRepoId ?? (routerRepos.length === 1 ? (routerRepos[0]?.repoId ?? null) : null);
      if (finalRepoId === null) {
        return { ok: false, error: "invalid", message: "A repo-scoped proposal must name one of this project's repositories." } as const;
      }
    }
    const storedPaths = cleanPaths.length > 0 ? cleanPaths : routing.extractedPaths;
    const session =
      input.sessionId ??
      (await tx.session.findFirst({ where: { taskId: input.taskId }, orderBy: { startedAt: "desc" }, select: { id: true } }).then((row) =>
        row === null ? null : sessionIdSchema.parse(row.id),
      ));
    const now = deps.clock.now();
    const proposal = await tx.memoryProposal.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.scope === "organization" ? null : projectId,
        repoId: input.scope === "repo" ? finalRepoId : null,
        scope: input.scope,
        recommendedScope: routing.recommendedScope,
        recommendedRepoId: routing.recommendedRepoId,
        routingReason: routing.reason,
        title: input.title,
        body: input.body,
        kind: input.kind,
        paths: [...storedPaths],
        tags: [...cleanTags],
        stakeholder: cleanStakeholder,
        expiresAt: input.expiresAt === undefined ? null : new Date(input.expiresAt),
        sourceKind: input.source,
        taskId: input.taskId,
        sessionId: session,
        relatesToNoteId: input.relatesTo,
        relation: input.relation,
        createdAt: new Date(now),
      },
      select: { id: true },
    });
    const proposalId = proposalIdSchema.parse(proposal.id);
    if (session !== null) {
      await appendServerEvent(tx, {
        organizationId: organizationIdSchema.parse(input.organizationId),
        projectId,
        taskId: input.taskId,
        sessionId: session,
        at: now,
        event: { kind: "memory.proposed", proposalId, title: input.title },
      });
    }
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId,
      actor: { kind: "system", id: null },
      action: "memory.proposal-created",
      entity: "memory-proposal",
      entityId: proposalId,
      data: { taskId: input.taskId, source: input.source, scope: input.scope, recommendedScope: routing.recommendedScope },
    });
    return {
      ok: true,
      proposalId,
      ...(routing.recommendedScope !== input.scope ? { recommendedScope: routing.recommendedScope, routingReason: routing.reason } : {}),
    } as const;
  });
}) satisfies ProposeNote;
