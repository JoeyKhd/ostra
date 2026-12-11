import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import type { TrackerDetail } from "../tracker-words";

// GitHub Issues' words (milestone 13, F-154; app-targets/m13-github-issues, revised 2026-12-10 for
// product people): the connect page's installations, the connection's three states, and the walk's
// steps. Pure, so the tests read every state without a browser.

export type GitHubIssuesDetail = Extract<TrackerDetail, { readonly kind: "github_issues" }>;
export type Installation = RouterOutputs["trackers"]["githubIssues"]["installations"]["installations"][number];
export type AccessGap = NonNullable<GitHubIssuesDetail["githubIssues"]["missing"]>[number];

/** `Organization` or `Personal account`; nothing while GitHub hasn't said. */
export const accountKindWord = (kind: "organization" | "user" | null): string | null =>
  kind === null ? null : kind === "organization" ? t("trackers.github.organization") : t("trackers.github.personal");

/** The name Connect prefills: `Acme Issues` for `acme`. */
export const defaultIssuesName = (login: string): string => t("trackers.github.nameDefault", { account: login.charAt(0).toUpperCase() + login.slice(1) });

/** The first installation no connection holds yet: the one the list starts on. */
export const firstFree = (installations: readonly Installation[]): Installation | undefined => installations.find((row) => row.heldBy === null);

/** `2 boards`. */
export const boardsWord = (n: number): string => plural(n, "trackers.github.ready.boards.one", "trackers.github.ready.boards.other");

/** The page a connection draws: ready, the walk, or a failure with its line. */
export type GitHubIssuesView =
  | { readonly kind: "ready" }
  | { readonly kind: "access" }
  | { readonly kind: "failed"; readonly line: string };

const failureLine = (detail: GitHubIssuesDetail): string => {
  const params = { account: detail.githubIssues.account.login, name: detail.name, boards: boardsWord(detail.boards.length) };
  switch (detail.failedReason) {
    case "issues-access-lost":
      return t("trackers.github.failure.issues-access-lost", params);
    case "installation-removed":
      return t("trackers.github.failure.installation-removed", params);
    case "installation-suspended":
      return t("trackers.github.failure.installation-suspended", params);
    case "github-disconnected":
      return t("trackers.github.failure.github-disconnected", params);
    // No reason kept, or one this panel doesn't know yet (the API sends a string): the general line.
    case null:
    default:
      return t("trackers.github.failure.unknown", params);
  }
};

/**
 * Which page a connection draws: a failed one says why and what fixes it (lost Issues access goes
 * back to the walk below its line); GitHub gone says so; a pending one, or one without Issues write,
 * walks; otherwise ready.
 */
export const githubIssuesView = (detail: GitHubIssuesDetail): GitHubIssuesView => {
  if (detail.state === "failed") return { kind: "failed", line: failureLine(detail) };
  switch (detail.githubIssues.access) {
    case "github-not-connected":
      return { kind: "failed", line: t("trackers.github.failure.github-disconnected", { account: detail.githubIssues.account.login, name: detail.name, boards: boardsWord(detail.boards.length) }) };
    case "needs-issues-access":
      return { kind: "access" };
    case "ready":
      return { kind: "ready" };
    default:
      return detail.githubIssues.access satisfies never;
  }
};

/** Optional grants surfaced on the tracker connection page when a board's settings use them (F-159/c3, F-165/c3). */
export const optionalGrantsOf = (missing: readonly AccessGap[] | null): readonly ("issue-fields-read" | "organization-projects-read")[] =>
  (missing ?? []).filter((gap): gap is "issue-fields-read" | "organization-projects-read" => gap === "issue-fields-read" || gap === "organization-projects-read");

/** The walk's two steps, each done from what ostra read back: the App asks for it (1), the owner accepted (2). */
export const walkSteps = (missing: readonly AccessGap[]): { readonly appDone: boolean; readonly ownerDone: boolean; readonly done: number } => {
  // ostra reads the installation's grant: once Issues write is granted the owner accepted, which
  // means the App asked for it too; the events are the App's own settings (step 1).
  // Optional grants (`issue-fields-read`, `organization-projects-read`) never block the required walk.
  const ownerDone = !missing.includes("issues-write");
  const appDone = ownerDone && !missing.includes("issues-event") && !missing.includes("sub-issues-event");
  return { appDone, ownerDone, done: (appDone ? 1 : 0) + (ownerDone ? 1 : 0) };
};

/** `14:06`. */
export const clock = (at: number): string => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** `9 Dec`. */
export const shortDay = (at: number): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(at);
