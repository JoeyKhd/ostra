import type { SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db, DbOrTx } from "@ostra/db";
import {
  memoryPathSchema,
  repoFullNameSchema,
  repoIdSchema,
  runnerLimits,
  taskIdSchema,
  utf8ByteLength,
} from "@ostra/protocol";
import type { MemberId, OrganizationId, ProjectId, RepoFullName, RepoId, RepoMemoryMapView, TaskId } from "@ostra/protocol";

import type { AuditLog, Clock } from "../ports.ts";
import { scanMemoryText, secretScanMessage } from "./secret-scan.ts";
import { organizationSecretValues } from "./store.ts";

// Living shared repository architecture maps (F-186, ADR 0082): stored centrally in Postgres per
// (organization, project, repo) so every session and runner starts with the codebase layout any
// prior agent or member mapped. Every write passes the secret + model-control-token scan and logs
// IDs and counts only.

export type RepoMapsDeps = {
  readonly db: Db;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly adapters: { readonly secretStore: Pick<SecretStoreAdapter, "get"> };
};

export type SaveRepoMapResult =
  | { readonly ok: true; readonly repoId: RepoId; readonly version: number; readonly verified: boolean }
  | { readonly ok: false; readonly error: "secret-found"; readonly message: string; readonly found: readonly string[] }
  | { readonly ok: false; readonly error: "unknown-repo" | "invalid"; readonly message: string };

export type SaveRepoMapInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly repoId: RepoId;
  readonly summary: string;
  readonly architecture: string;
  readonly commands?: string;
  readonly keyPaths?: readonly string[];
  readonly analyzedSha?: string | null;
  /** `true` when saved/verified by a member; `false` when recorded automatically by an agent task. */
  readonly verified: boolean;
  readonly sourceTaskId?: TaskId | null;
  readonly updatedByMemberId?: MemberId | null;
};

/** Normalizes and validates `keyPaths`, dropping blanks and capping to protocol limits. */
const normalizeKeyPaths = (paths: readonly string[] | undefined): readonly string[] => {
  if (paths === undefined) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const parsed = memoryPathSchema.safeParse(raw);
    if (parsed.success && !seen.has(parsed.data)) {
      seen.add(parsed.data);
      out.push(parsed.data);
    }
    if (out.length >= runnerLimits.memoryPathsMax) break;
  }
  return out;
};

/**
 * Saves or updates a repository's shared living architecture map in Postgres (F-186, ADR 0082).
 * Runs the organization secret & model-control-token scan before storing anything.
 */
export const saveRepoMemoryMap = async (deps: RepoMapsDeps, input: SaveRepoMapInput): Promise<SaveRepoMapResult> => {
  const summary = input.summary.trim();
  const architecture = input.architecture.trim();
  const commands = (input.commands ?? "").trim();
  const keyPaths = normalizeKeyPaths(input.keyPaths);
  if (summary === "" || architecture === "") {
    return { ok: false, error: "invalid", message: "A repository map requires a summary and architecture overview." };
  }
  const totalBytes = utf8ByteLength(summary) + utf8ByteLength(architecture) + utf8ByteLength(commands);
  if (totalBytes > runnerLimits.memoryRepoMapMaxBytes) {
    return { ok: false, error: "invalid", message: "A repository map must be at most 16 KiB." };
  }
  const analyzedSha = input.analyzedSha === undefined || input.analyzedSha === null || input.analyzedSha.trim() === "" ? null : input.analyzedSha.trim();
  if (analyzedSha !== null && !/^[0-9a-fA-F]{7,64}$/.test(analyzedSha)) {
    return { ok: false, error: "invalid", message: "The analyzed commit SHA must be a hex git commit hash." };
  }

  const repo = await deps.db.repo.findFirst({
    where: { id: input.repoId, organizationId: input.organizationId, projectId: input.projectId },
    select: { id: true },
  });
  if (repo === null) {
    return { ok: false, error: "unknown-repo", message: "That repository is not attached to this project." };
  }

  const secrets = await organizationSecretValues(deps.db, deps.adapters.secretStore, input.organizationId);
  const scan = scanMemoryText([summary, architecture, commands, ...keyPaths], secrets);
  if (!scan.ok) {
    return { ok: false, error: "secret-found", message: secretScanMessage(scan.found), found: scan.found };
  }

  const now = new Date(deps.clock.now());
  return deps.db.$transaction(async (tx) => {
    const existing = await tx.repoMemoryMap.findUnique({
      where: {
        organizationId_projectId_repoId: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          repoId: input.repoId,
        },
      },
      select: { id: true, version: true },
    });
    const nextVersion = existing === null ? 1 : existing.version + 1;
    const saved =
      existing === null
        ? await tx.repoMemoryMap.create({
            data: {
              organizationId: input.organizationId,
              projectId: input.projectId,
              repoId: input.repoId,
              summary,
              architecture,
              commands,
              keyPaths: [...keyPaths],
              analyzedSha,
              version: 1,
              verified: input.verified,
              sourceTaskId: input.sourceTaskId ?? null,
              updatedByMemberId: input.updatedByMemberId ?? null,
              createdAt: now,
              updatedAt: now,
            },
            select: { id: true, version: true, verified: true },
          })
        : await tx.repoMemoryMap.update({
            where: { id: existing.id },
            data: {
              summary,
              architecture,
              commands,
              keyPaths: [...keyPaths],
              analyzedSha,
              version: nextVersion,
              verified: input.verified,
              ...(input.sourceTaskId !== undefined ? { sourceTaskId: input.sourceTaskId } : {}),
              ...(input.updatedByMemberId !== undefined ? { updatedByMemberId: input.updatedByMemberId } : {}),
              updatedAt: now,
            },
            select: { id: true, version: true, verified: true },
          });

    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor:
        input.updatedByMemberId !== undefined && input.updatedByMemberId !== null
          ? { kind: "member", id: input.updatedByMemberId }
          : { kind: "system", id: null },
      action: "memory.repo-map-saved",
      entity: "repo-memory-map",
      entityId: input.repoId,
      data: {
        repoId: input.repoId,
        version: saved.version,
        verified: saved.verified,
        bytes: totalBytes,
        ...(input.sourceTaskId !== undefined && input.sourceTaskId !== null ? { taskId: input.sourceTaskId } : {}),
      },
    });
    return { ok: true, repoId: input.repoId, version: saved.version, verified: saved.verified } as const;
  });
};

/** Resolves a repository in a project by full name (case-insensitive) or unique short name. */
export const resolveProjectRepoByName = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId,
  repoName: string,
): Promise<{ readonly repoId: RepoId; readonly fullName: RepoFullName } | null> => {
  const repos = await db.repo.findMany({
    where: { organizationId, projectId },
    select: { id: true, fullName: true },
  });
  const needle = repoName.trim().toLowerCase();
  const exact = repos.find((r) => r.fullName.toLowerCase() === needle);
  if (exact !== undefined) {
    return { repoId: repoIdSchema.parse(exact.id), fullName: repoFullNameSchema.parse(exact.fullName) };
  }
  const byShort = repos.filter((r) => r.fullName.split("/").at(-1)?.toLowerCase() === needle);
  if (byShort.length === 1 && byShort[0] !== undefined) {
    return { repoId: repoIdSchema.parse(byShort[0].id), fullName: repoFullNameSchema.parse(byShort[0].fullName) };
  }
  return null;
};

/** Reads one repository's shared map for a task session, bumping `readCount` and `lastReadAt`. */
export const readRepoMemoryMapForTask = async (
  db: Db,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly repoFullName: string;
    readonly now: number;
  },
): Promise<{ readonly kind: "ok"; readonly map: RepoMemoryMapView | null } | { readonly kind: "unknown-repo" }> => {
  const resolved = await resolveProjectRepoByName(db, input.organizationId, input.projectId, input.repoFullName);
  if (resolved === null) {
    return { kind: "unknown-repo" };
  }
  const row = await db.repoMemoryMap.findUnique({
    where: {
      organizationId_projectId_repoId: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        repoId: resolved.repoId,
      },
    },
  });
  if (row === null) {
    return { kind: "ok", map: null };
  }
  await db.repoMemoryMap.update({
    where: { id: row.id },
    data: { lastReadAt: new Date(input.now), readCount: { increment: 1 } },
  });
  return {
    kind: "ok",
    map: {
      repoId: resolved.repoId,
      repo: resolved.fullName,
      summary: row.summary,
      architecture: row.architecture,
      commands: row.commands,
      keyPaths: row.keyPaths,
      analyzedSha: row.analyzedSha,
      version: row.version,
      verified: row.verified,
      sourceTaskId: row.sourceTaskId === null ? null : taskIdSchema.parse(row.sourceTaskId),
      updatedAt: row.updatedAt.getTime(),
    },
  };
};

export type TaskRepoMapDigest = {
  readonly repoId: RepoId;
  readonly fullName: RepoFullName;
  readonly summary: string;
  readonly architecture: string;
  readonly commands: string;
  readonly keyPaths: readonly string[];
  readonly analyzedSha: string | null;
  readonly currentHeadSha: string | null;
  readonly headMoved: boolean;
  readonly version: number;
  readonly verified: boolean;
  readonly updatedAt: number;
};

/** Loads living architecture maps for the repositories attached to a task. */
export const loadTaskRepoMaps = async (
  db: DbOrTx,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly taskRepos: readonly { readonly repoId: RepoId; readonly fullName: RepoFullName; readonly headSha?: string | null }[];
  },
): Promise<{ readonly maps: readonly TaskRepoMapDigest[]; readonly unmappedRepos: readonly RepoFullName[] }> => {
  if (input.taskRepos.length === 0) {
    return { maps: [], unmappedRepos: [] };
  }
  const rows = await db.repoMemoryMap.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      repoId: { in: input.taskRepos.map((repo) => repo.repoId) },
    },
  });
  const byRepoId = new Map(rows.map((row) => [row.repoId, row] as const));
  const maps: TaskRepoMapDigest[] = [];
  const unmappedRepos: RepoFullName[] = [];
  for (const repo of input.taskRepos) {
    const row = byRepoId.get(repo.repoId);
    if (row === undefined) {
      unmappedRepos.push(repo.fullName);
      continue;
    }
    const currentHeadSha = repo.headSha ?? null;
    const headMoved =
      row.analyzedSha !== null &&
      currentHeadSha !== null &&
      !currentHeadSha.toLowerCase().startsWith(row.analyzedSha.toLowerCase()) &&
      !row.analyzedSha.toLowerCase().startsWith(currentHeadSha.toLowerCase());
    maps.push({
      repoId: repo.repoId,
      fullName: repo.fullName,
      summary: row.summary,
      architecture: row.architecture,
      commands: row.commands,
      keyPaths: row.keyPaths,
      analyzedSha: row.analyzedSha,
      currentHeadSha,
      headMoved,
      version: row.version,
      verified: row.verified,
      updatedAt: row.updatedAt.getTime(),
    });
  }
  return { maps, unmappedRepos };
};
