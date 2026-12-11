import type { MemberIdentities } from "@ostra/adapter-sdk";

import { parseBoardMapping } from "./board-mapping.ts";
import type { BoardMapping } from "./board-mapping.ts";

// Assigning the driver and resolving tracker identities (milestone 14, F-163, F-164; ADR 0077
// sections 5 and 7; Q390). Pure: core passes the member's verified addresses and GitHub link to
// `driverIdentity`, hands that to `TrackerAdapter.mentionFor`, and checks `shouldAssignDriver`
// before assigning on task start and takeover. Never logs emails or logins.

/** What a member's account holds for tracker identity matching (`mentionFor`, `assignTicket`). */
export type DriverIdentitySource = {
  /** Primary account email address, if any. */
  readonly email?: string | null;
  /** Additional verified email addresses (e.g. from `account_mail`). */
  readonly emails?: readonly (string | null | undefined)[];
  /** Verified GitHub link (`User.githubUserId`, `User.githubLogin`, F-119). */
  readonly githubUserId?: string | null;
  readonly githubLogin?: string | null;
};

/**
 * Builds the `MemberIdentities` passed to `TrackerAdapter.mentionFor` (F-163, F-164): deduplicated
 * verified email addresses (preserving order, case-insensitive dedupe) and the verified GitHub
 * link when both ID and login are present, else `null`. Never logs identities.
 */
export const driverIdentity = (member: DriverIdentitySource): MemberIdentities => {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const raw of [member.email, ...(member.emails ?? [])]) {
    if (raw === undefined || raw === null) {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === "") {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      emails.push(trimmed);
    }
  }
  const userId = member.githubUserId?.trim() ?? "";
  const login = member.githubLogin?.trim() ?? "";
  const github = userId !== "" && login !== "" ? { userId, login } : null;
  return { emails, github };
};

/** Events on which a board with `assignDriver` enabled assigns the ticket to the task's driver (F-164/c3). */
export type AssignDriverEvent = "start" | "takeover";

/**
 * Whether ostra should add the task's driver as an assignee on this board for `event` (F-164/c3,
 * Q390). Newly drafted boards set `assignDriver: true`; existing boards saved before milestone 14
 * have it absent, which reads as `false`.
 */
export const shouldAssignDriver = (
  board: Pick<BoardMapping, "assignDriver"> | { readonly statusMap: unknown } | null,
  event: AssignDriverEvent,
): boolean => {
  const mapping = board === null ? null : "statusMap" in board ? parseBoardMapping(board.statusMap) : board;
  if (mapping?.assignDriver !== true) {
    return false;
  }
  switch (event) {
    case "start":
    case "takeover":
      return true;
    default:
      return event satisfies never;
  }
};
