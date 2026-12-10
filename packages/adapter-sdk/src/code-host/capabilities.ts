/** What a code host adapter can do (ADR 0025). */
export type CodeHostCapabilities = {
  /** The host has check runs ostra can write (`checks: write`, F-054): `publishCheckRun` and `updateCheckRun` (milestone 4). */
  readonly checkRuns: boolean;
  /** The host has PR templates the agent fills in (F-078). */
  readonly prTemplates: boolean;
  /**
   * The hosts an LFS batch answer may send the git proxy to (ADR 0030, Q119). Empty: the host has
   * no LFS, or the proxy refuses every LFS action.
   */
  readonly lfsActionHosts: readonly string[];
  /**
   * Milestone 2 (F-055, F-060): `readBranchRules` reads whether a branch is protected and requires
   * signed commits. Without it, `readBranchRules` answers `unsupported`, and the panel shows both checks as unknown.
   */
  readonly branchRules: boolean;
  // ---- milestone 3 (ADR 0051, ADR 0052) ----
  /** `compare` reads a base and a head's files and counts (F-027, F-070). */
  readonly compare: boolean;
  /** `setPullRequestDraft` makes a PR a draft and back (F-054). */
  readonly draftPullRequests: boolean;
  /** The webhooks carry PR comments, and `addReaction` reacts to one (F-053). */
  readonly prComments: boolean;
  /** `userAuthorizeUrl` and `exchangeUserCode` verify a member's own account (F-119). */
  readonly userLink: boolean;
  // ---- milestone 4 (F-104, ADR 0040) ----
  /** `listReviews` and the `pull_request_review` webhook. Check runs are `checkRuns`. */
  readonly reviews: boolean;
  // ---- milestone 4 (F-136, ADR 0065) ----
  /**
   * Accounts other than the App's owner can install it (a public App), `removeInstallation`
   * uninstalls one, and the webhooks carry `installation` and `installation_repositories`.
   */
  readonly installableByOtherAccounts: boolean;
  // ---- milestone 6 (F-035, F-100, F-102, F-105, ADR 0058) ----
  /** `listCiResults` reads a head's check runs and commit statuses, other apps' included. */
  readonly ciResults: boolean;
  /** `getCiLog` reads the tail of a check run's log (or a status's words). */
  readonly ciLogs: boolean;
  /** `createReview` posts a comment-type review with line comments, `diffLines` says where one may sit, and `listReviewComments` reads a review's. */
  readonly reviewComments: boolean;
  /** `listRequestedReviewers` reads a PR's requested people and teams. */
  readonly requestedReviewers: boolean;
  /** `readCodeOwners` reads the repo's `CODEOWNERS` file at a ref. */
  readonly codeOwners: boolean;
  // ---- milestone 8 (F-145, ADR 0069, ADR 0025 amended) ----
  /**
   * `resolveRef` and `readTree` read a repo's files at a commit, a public repo anonymously and a
   * private one through an installation, for the library's skills. Without it, both answer
   * `unsupported`, and an install from the host is refused with `readTreeRefusal`'s words.
   */
  readonly readTree: boolean;
  // ---- F-044 (Q344, 2026-11-22): what a missed webhook would have brought, read by the reconcile ----
  /**
   * `listPullRequestComments` reads a PR's conversation comments changed since a time, and
   * `listOpenPullRequests` a repo's open PRs updated since one, so with webhooks off the reconcile
   * brings a comment and a reopened PR. A review is `listReviews`, its line comments
   * `listReviewComments`. Without it, those arrive only by webhook.
   */
  readonly reconcileReads: boolean;
  // ---- F-155, F-156 (2026-12-10): the pull request bar ----
  /**
   * `requestReviewers` asks people for a review on a PR, as Ask for a review does (F-156). Without
   * it, it answers `unsupported` and the panel offers no Ask for a review.
   */
  readonly requestReviewers: boolean;
  /**
   * `readReviewSummary` reads a PR's review decision, whether the host can merge it and why not,
   * the approvals its base branch's rules require, and its unresolved review threads (F-155).
   * Without it, it answers `unsupported` and the bar shows the checks and the reviewers it knows.
   */
  readonly reviewSummary: boolean;
};
