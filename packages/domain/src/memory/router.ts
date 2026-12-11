import { runnerLimits } from "@ostra/protocol";
import type { MemoryKind, MemoryScope, RepoFullName, RepoId } from "@ostra/protocol";

// Deterministic Scope Router (F-185, ADR 0082): tells agents and members whether a memory belongs
// at the `organization`, `project`, or `repo` scope, and extracts repo-relative file/directory
// paths. Pure, zero LLM calls, never logs text.

export type ScopeRouterRepo = {
  readonly repoId: RepoId;
  readonly fullName: RepoFullName;
};

export type ScopeRouterInput = {
  readonly title: string;
  readonly body: string;
  readonly kind: MemoryKind;
  readonly paths?: readonly string[];
  readonly repos: readonly ScopeRouterRepo[];
  readonly requestedScope?: MemoryScope;
  readonly requestedRepo?: string | null;
  readonly requestedRepoId?: RepoId | null;
};

export type ScopeRoutingDecision = {
  readonly recommendedScope: MemoryScope;
  readonly recommendedRepoId: RepoId | null;
  readonly recommendedRepoFullName: RepoFullName | null;
  readonly extractedPaths: readonly string[];
  readonly confidence: "high" | "medium";
  readonly reason: string;
};

const PATH_PATTERN =
  /(?:^|[\s`"'([ ])((?:apps|packages|src|services|libs|lib|cmd|internal|prisma|docker|\.github|config|scripts|docs|context|tests|e2e)\/[A-Za-z0-9_.\-/]+|(?:Dockerfile|docker-compose\.ya?ml|tsconfig\.json|package\.json|pnpm-workspace\.yaml|AGENTS\.md|CLAUDE\.md))(?=$|[\s`"'),.;:\]])/g;

const ORG_WIDE_SIGNAL =
  /\b(?:all projects|every project|every repo|all repos|all repositories|organization-wide|org-wide|company-wide|across the organization|across the org|across all services)\b/i;

const cleanPath = (raw: string): string => raw.replace(/^\/+|\/+$/g, "").replace(/[.,;:]+$/, "").replaceAll(/\\/g, "/");

/** Extracts normalized repo-relative paths from explicit paths plus `title` and `body`. */
export const extractMemoryPaths = (title: string, body: string, explicit: readonly string[] = []): readonly string[] => {
  const seen = new Set<string>();
  const add = (candidate: string): void => {
    const cleaned = cleanPath(candidate.trim());
    if (cleaned.length > 0 && cleaned.length <= runnerLimits.memoryPathMaxChars && !cleaned.includes("..")) {
      seen.add(cleaned);
    }
  };
  for (const item of explicit) {
    add(item);
  }
  const combined = `${title}\n${body}`;
  for (const match of combined.matchAll(PATH_PATTERN)) {
    const captured = match[1];
    if (captured !== undefined) {
      add(captured);
    }
    if (seen.size >= runnerLimits.memoryPathsMax) {
      break;
    }
  }
  return [...seen].slice(0, runnerLimits.memoryPathsMax);
};

const shortRepoName = (fullName: string): string => {
  const slash = fullName.lastIndexOf("/");
  return slash === -1 ? fullName.toLowerCase() : fullName.slice(slash + 1).toLowerCase();
};

const matchRepoInList = (
  repos: readonly ScopeRouterRepo[],
  text: string,
  requestedRepoId?: RepoId | null,
  requestedRepo?: string | null,
): ScopeRouterRepo | null => {
  if (requestedRepoId !== undefined && requestedRepoId !== null) {
    const byId = repos.find((repo) => repo.repoId === requestedRepoId);
    if (byId !== undefined) return byId;
  }
  if (requestedRepo !== undefined && requestedRepo !== null && requestedRepo.trim() !== "") {
    const target = requestedRepo.trim().toLowerCase();
    const exact = repos.find((repo) => repo.fullName.toLowerCase() === target);
    if (exact !== undefined) return exact;
    const byShort = repos.filter((repo) => shortRepoName(repo.fullName) === target);
    if (byShort.length === 1 && byShort[0] !== undefined) return byShort[0];
  }
  const lower = text.toLowerCase();
  const fullMatches = repos.filter((repo) => lower.includes(repo.fullName.toLowerCase()));
  if (fullMatches.length === 1 && fullMatches[0] !== undefined) {
    return fullMatches[0];
  }
  if (fullMatches.length > 1) {
    return null;
  }
  const shortMatches = repos.filter((repo) => {
    const short = shortRepoName(repo.fullName);
    if (short.length < 3) return false;
    const escaped = short.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, "i").test(lower);
  });
  return shortMatches.length === 1 && shortMatches[0] !== undefined ? shortMatches[0] : null;
};

/**
 * Classifies where a memory belongs (`organization`, `project`, or `repo`) and extracts repo-relative
 * paths for path-aware retrieval (F-185, ADR 0082).
 */
export const classifyMemoryScope = (input: ScopeRouterInput): ScopeRoutingDecision => {
  const extractedPaths = extractMemoryPaths(input.title, input.body, input.paths ?? []);
  const combined = `${input.title}\n${input.body}`;
  const matchedRepo = matchRepoInList(input.repos, combined, input.requestedRepoId, input.requestedRepo);

  // 1. Explicit repo match or single-repo path/architecture/command/gotcha specificity.
  if (matchedRepo !== null) {
    return {
      recommendedScope: "repo",
      recommendedRepoId: matchedRepo.repoId,
      recommendedRepoFullName: matchedRepo.fullName,
      extractedPaths,
      confidence: "high",
      reason:
        extractedPaths.length > 0
          ? `References ${matchedRepo.fullName} and paths (${extractedPaths.slice(0, 2).join(", ")}).`
          : `Targets repository ${matchedRepo.fullName}.`,
    };
  }

  const singleRepo = input.repos.length === 1 ? input.repos[0] : undefined;
  const repoSpecificKind = input.kind === "architecture" || input.kind === "command" || input.kind === "gotcha";
  if (singleRepo !== undefined && (extractedPaths.length > 0 || input.kind === "architecture" || (repoSpecificKind && input.requestedScope === "repo"))) {
    return {
      recommendedScope: "repo",
      recommendedRepoId: singleRepo.repoId,
      recommendedRepoFullName: singleRepo.fullName,
      extractedPaths,
      confidence: extractedPaths.length > 0 || input.kind === "architecture" ? "high" : "medium",
      reason:
        extractedPaths.length > 0
          ? `Names code paths (${extractedPaths.slice(0, 2).join(", ")}) in ${singleRepo.fullName}.`
          : `Describes ${singleRepo.fullName} repository architecture.`,
    };
  }

  // 2. Cross-project organization standards & policies.
  if (extractedPaths.length === 0 && ORG_WIDE_SIGNAL.test(combined)) {
    return {
      recommendedScope: "organization",
      recommendedRepoId: null,
      recommendedRepoFullName: null,
      extractedPaths,
      confidence: "high",
      reason: "Applies across all projects and repositories in the organization.",
    };
  }

  if (input.requestedScope === "organization" && extractedPaths.length === 0 && input.kind !== "architecture") {
    return {
      recommendedScope: "organization",
      recommendedRepoId: null,
      recommendedRepoFullName: null,
      extractedPaths,
      confidence: "medium",
      reason: "Organization-wide rule or preference with no repo-specific paths.",
    };
  }

  // 3. Project-wide domain terms, product decisions, stakeholder preferences, or multi-repo guidance.
  const projectReason =
    input.kind === "decision" || input.kind === "preference"
      ? "Captures a product decision or team preference for this project."
      : input.kind === "term"
        ? "Defines a domain term shared across this project."
        : input.repos.length > 1 && extractedPaths.length > 0
          ? "Names code paths across a multi-repo project without naming one repository."
          : "Applies to this project as a whole.";

  return {
    recommendedScope: "project",
    recommendedRepoId: null,
    recommendedRepoFullName: null,
    extractedPaths,
    confidence: "medium",
    reason: projectReason,
  };
};
