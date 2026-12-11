import { ticketKeySchema } from "@ostra/protocol";
import type { BoardId, TicketKey } from "@ostra/protocol";

import type { TrackerKind } from "../use-cases/tracker-connections.ts";

// Milestone 17 (F-182/c1, Q413, ADR 0080, ticket 05): deterministic zero-LLM ticket-key and URL
// matcher over a meeting note's text against a project's attached boards:
// - Linear / Jira: `PREFIX-123` for each attached Linear/Jira board's prefix (case-normalized);
// - GitHub Issues: `owner/repo#123` and `https://github.com/owner/repo/issues/123` for attached
//   GitHub Issues boards;
// - Bare `#123`: matched ONLY when the project has exactly one attached GitHub Issues board,
//   ignoring fenced code blocks, CSS hex colors and URL fragments.
// Results are deduplicated by `(boardId, ticketKey)` in first-seen order.

/** One attached board of the project, with its tracker kind and key (`ENG` or `owner/repo`). */
export type AttachedBoardForMatching = {
  readonly boardId: BoardId;
  readonly trackerKind: TrackerKind;
  /** Team/project prefix (`ENG`, `CALC`) for Linear/Jira, or `owner/repo` for GitHub Issues. */
  readonly key: string | null;
  /** Optional explicit `owner/repo` fallback for GitHub Issues boards when `key` is absent. */
  readonly repoFullName?: string | null;
  /** Optional GitHub Enterprise host (defaults to `github.com`). */
  readonly githubHost?: string | null;
};

/** One deterministic ticket-key match against an attached project board. */
export type LinkedTicketMatch = {
  readonly boardId: BoardId;
  readonly trackerKind: TrackerKind;
  readonly ticketKey: TicketKey;
  readonly rawMatch: string;
};

const PREFIX_BOARD_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const GITHUB_REPO_SLUG = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?)\/([A-Za-z0-9._-]+)$/;

/** Replaces fenced code blocks (` ``` ` / `~~~`) with spaces to prevent false-positive matches. */
const stripFencedCodeBlocks = (text: string): string =>
  text.replace(/(^|\r?\n)[ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*\2[ \t]*(?=\r?\n|$)|$)/g, "$1 ");

/** Strips URLs from text before scanning for bare `#123` so URL fragments (`https://x/#123`) never match. */
const stripUrls = (text: string): string => text.replace(/https?:\/\/[^\s<>"'`)]+/gi, " ");

/** Escapes a string for literal interpolation into a `RegExp`. */
const escapeRegex = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** CSS color properties that commonly precede numeric 3- or 6-digit hex colors (`color: #123456`). */
const CSS_COLOR_CONTEXT =
  /(?:color|background(?:-color)?|border(?:-[a-z]+)?(?:-color)?|fill|stroke|outline(?:-color)?|shadow|accent(?:-color)?|caret(?:-color)?)\s*[:=]\s*$/i;

const githubRepoSlugOf = (board: AttachedBoardForMatching): string | null => {
  const candidate = (board.repoFullName ?? board.key ?? "").trim();
  return GITHUB_REPO_SLUG.test(candidate) ? candidate : null;
};

const githubHostOf = (board: AttachedBoardForMatching): string =>
  (board.githubHost?.trim().toLowerCase() ?? "") || "github.com";

type IndexedMatch = LinkedTicketMatch & { readonly index: number };

/**
 * Deterministically extracts unique ticket keys mentioned in `text` that belong to `attachedBoards`
 * (zero LLM calls, F-182/c1, Q413). Deduplicated by `(boardId, ticketKey)` in first-seen order.
 */
export const extractLinkedTicketKeys = (
  text: string,
  attachedBoards: readonly AttachedBoardForMatching[],
): readonly LinkedTicketMatch[] => {
  if (text.trim() === "" || attachedBoards.length === 0) {
    return [];
  }

  const withoutFences = stripFencedCodeBlocks(text);
  const matches: IndexedMatch[] = [];

  // 1. Linear and Jira `PREFIX-123` keys for attached boards.
  const prefixBoards = new Map<string, readonly { readonly boardId: BoardId; readonly trackerKind: TrackerKind; readonly canonicalPrefix: string }[]>();
  for (const board of attachedBoards) {
    if (board.trackerKind !== "linear" && board.trackerKind !== "jira") {
      continue;
    }
    const rawKey = board.key?.trim() ?? "";
    if (!PREFIX_BOARD_KEY.test(rawKey)) {
      continue;
    }
    const canonicalPrefix = rawKey.toUpperCase();
    const list = prefixBoards.get(canonicalPrefix) ?? [];
    prefixBoards.set(canonicalPrefix, [...list, { boardId: board.boardId, trackerKind: board.trackerKind, canonicalPrefix }]);
  }

  if (prefixBoards.size > 0) {
    // Longest prefixes first so e.g. `ENG_FE` matches before `ENG` when both are attached.
    const sortedPrefixes = [...prefixBoards.keys()].sort((a, b) => b.length - a.length);
    const prefixPattern = new RegExp(
      `(?<![A-Za-z0-9_-])(${sortedPrefixes.map(escapeRegex).join("|")})-([1-9][0-9]{0,7})(?![A-Za-z0-9_])`,
      "gi",
    );
    for (const found of withoutFences.matchAll(prefixPattern)) {
      const matchedPrefix = found[1]?.toUpperCase();
      const issueNumber = found[2];
      const matchIndex = found.index;
      if (matchedPrefix === undefined || issueNumber === undefined) {
        continue;
      }
      const targets = prefixBoards.get(matchedPrefix) ?? [];
      const ticketKey = ticketKeySchema.parse(`${matchedPrefix}-${issueNumber}`);
      for (const target of targets) {
        matches.push({
          boardId: target.boardId,
          trackerKind: target.trackerKind,
          ticketKey,
          rawMatch: found[0],
          index: matchIndex,
        });
      }
    }
  }

  // 2. GitHub Issues boards: `owner/repo#123`, `https://<host>/owner/repo/issues/123`, and bare `#123` (single-repo only).
  const githubBoards: {
    readonly boardId: BoardId;
    readonly canonicalRepo: string;
    readonly lowerRepo: string;
    readonly host: string;
  }[] = [];

  for (const board of attachedBoards) {
    if (board.trackerKind !== "github_issues") {
      continue;
    }
    const repo = githubRepoSlugOf(board);
    if (repo === null) {
      continue;
    }
    githubBoards.push({
      boardId: board.boardId,
      canonicalRepo: repo,
      lowerRepo: repo.toLowerCase(),
      host: githubHostOf(board),
    });
  }

  if (githubBoards.length > 0) {
    const byLowerRepo = new Map<string, readonly (typeof githubBoards)[number][]>();
    for (const board of githubBoards) {
      const list = byLowerRepo.get(board.lowerRepo) ?? [];
      byLowerRepo.set(board.lowerRepo, [...list, board]);
    }

    // 2a. Explicit `owner/repo#123` references.
    const repoRefPattern = /(?<![A-Za-z0-9._/-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?\/[A-Za-z0-9._-]+)#([1-9][0-9]{0,7})(?![A-Za-z0-9_])/g;
    for (const found of withoutFences.matchAll(repoRefPattern)) {
      const repoSlug = found[1]?.toLowerCase();
      const issueNumber = found[2];
      const matchIndex = found.index;
      if (repoSlug === undefined || issueNumber === undefined) {
        continue;
      }
      const targets = byLowerRepo.get(repoSlug) ?? [];
      for (const target of targets) {
        matches.push({
          boardId: target.boardId,
          trackerKind: "github_issues",
          ticketKey: ticketKeySchema.parse(`${target.canonicalRepo}#${issueNumber}`),
          rawMatch: found[0],
          index: matchIndex,
        });
      }
    }

    // 2b. Full GitHub issue URLs: `https://github.com/owner/repo/issues/123` (or configured GHES host).
    const allowedHosts = new Set(githubBoards.map((board) => board.host));
    const urlPattern = /https?:\/\/([A-Za-z0-9.-]+)\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?\/[A-Za-z0-9._-]+)\/issues\/([1-9][0-9]{0,7})(?=[/?#)\]\s.,;:!?"']|$)/gi;
    for (const found of withoutFences.matchAll(urlPattern)) {
      const host = found[1]?.toLowerCase();
      const repoSlug = found[2]?.toLowerCase();
      const issueNumber = found[3];
      const matchIndex = found.index;
      if (host === undefined || repoSlug === undefined || issueNumber === undefined || !allowedHosts.has(host)) {
        continue;
      }
      const targets = (byLowerRepo.get(repoSlug) ?? []).filter((target) => target.host === host);
      for (const target of targets) {
        matches.push({
          boardId: target.boardId,
          trackerKind: "github_issues",
          ticketKey: ticketKeySchema.parse(`${target.canonicalRepo}#${issueNumber}`),
          rawMatch: found[0],
          index: matchIndex,
        });
      }
    }

    // 2c. Bare `#123` ONLY when the project has exactly one attached GitHub Issues board.
    if (githubBoards.length === 1) {
      const soleBoard = githubBoards[0];
      if (soleBoard !== undefined) {
        const bareScanText = stripUrls(withoutFences);
        const barePattern = /(?<![A-Za-z0-9_/#&-])#([1-9][0-9]{0,7})(?![A-Za-z0-9_])/g;
        for (const found of bareScanText.matchAll(barePattern)) {
          const issueNumber = found[1];
          const matchIndex = found.index;
          if (issueNumber === undefined) {
            continue;
          }
          // Ignore 3- or 6-digit numeric CSS hex colors like `color: #123456` or `background: #333`.
          const before = bareScanText.slice(Math.max(0, matchIndex - 32), matchIndex);
          if ((issueNumber.length === 3 || issueNumber.length === 6) && CSS_COLOR_CONTEXT.test(before)) {
            continue;
          }
          matches.push({
            boardId: soleBoard.boardId,
            trackerKind: "github_issues",
            ticketKey: ticketKeySchema.parse(`${soleBoard.canonicalRepo}#${issueNumber}`),
            rawMatch: found[0],
            index: matchIndex,
          });
        }
      }
    }
  }

  // Sort by position in source text and deduplicate by `(boardId, ticketKey)`.
  matches.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const unique: LinkedTicketMatch[] = [];
  for (const item of matches) {
    const key = `${item.boardId}:${item.ticketKey}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push({
      boardId: item.boardId,
      trackerKind: item.trackerKind,
      ticketKey: item.ticketKey,
      rawMatch: item.rawMatch,
    });
  }
  return unique;
};
