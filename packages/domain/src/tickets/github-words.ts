import type { GitHubSearchFailureReason } from "./github-search.ts";

// Canonical English words and message formatters for milestone 14 (spec section 5.5, ADR 0077;
// F-158 to F-165). Pure: no secret, token or untrusted ticket content is interpolated into log lines.

/** Canonical UI and copy labels named by milestone 14 spec section 5.5. */
export const githubBoardWords = {
  statusSource: "Status source",
  githubStatuses: "GitHub statuses",
  stepLabels: "Step labels",
  pasteGitHubSearch: "Paste a GitHub search",
  priorityField: "Priority field",
  childType: "Child type",
  projectsToRead: "Projects to read",
  assignDriver: "Assign the ticket to whoever drives the task",
  assignedToMe: "Assigned to me",
} as const;

/** The board page's fallback line when GitHub issue statuses stop answering (F-158/c5, ADR 0077 section 1). */
export const statusSourceFallbackLine = (fallback: "labels" | "open-closed"): string => {
  switch (fallback) {
    case "labels":
      return "GitHub statuses stopped answering for this repository, so this board switched to its step labels.";
    case "open-closed":
      return "GitHub statuses stopped answering for this repository, so this board switched to Open and Closed.";
    default:
      return fallback satisfies never;
  }
};

/** The inline line shown when "Paste a GitHub search" refuses a query (F-161/c3). */
export const refusedGitHubSearchLine = (failure: { readonly reason: GitHubSearchFailureReason; readonly refused: readonly string[] }): string => {
  switch (failure.reason) {
    case "too-long":
      return "A GitHub search can be at most 256 characters.";
    case "unclosed-quote":
      return "This search has an unclosed quote.";
    case "refused":
      return failure.refused.length === 1
        ? `ostra doesn't filter by ${failure.refused[0] ?? ""}: remove it to use this search.`
        : `ostra doesn't filter by ${failure.refused.join(", ")}: remove them to use this search.`;
    default:
      return failure.reason satisfies never;
  }
};

/**
 * The once-per-issue reply posted to an unlinked repo collaborator/member/owner who runs an issue
 * command (F-162/c4, Q391, Q393). Teaches `/ostra`, never `@ostra`.
 */
export const issueCommandLinkReply = (accountUrl?: string | null): string =>
  accountUrl !== undefined && accountUrl !== null && accountUrl.trim() !== ""
    ? `Link your GitHub account in ostra to run /ostra commands here: ${accountUrl.trim()}`
    : "Link your GitHub account in ostra (Account › GitHub) to run /ostra commands here.";

/** Why assigning the driver was skipped or dropped, as a line in the task's thread (F-164/c4). */
export type AssignDriverMissReason = "unlinked" | "no-match" | "dropped" | "kept";

/** The thread line when a driver could not be assigned on the tracker (F-164/c4, spec section 4). */
export const assignDriverMissLine = (input: {
  readonly trackerName: string;
  readonly driverName: string;
  readonly reason: AssignDriverMissReason;
}): string => {
  switch (input.reason) {
    case "unlinked":
      return `Not assigned on ${input.trackerName}: ${input.driverName}'s ${input.trackerName} account isn't linked.`;
    case "no-match":
      return `Not assigned on ${input.trackerName}: no ${input.trackerName} user matched ${input.driverName}.`;
    case "dropped":
      return `Not assigned on ${input.trackerName}: ${input.trackerName} didn't accept ${input.driverName} as an assignee.`;
    case "kept":
      return `Not assigned on ${input.trackerName}: kept the current assignee.`;
    default:
      return input.reason satisfies never;
  }
};
