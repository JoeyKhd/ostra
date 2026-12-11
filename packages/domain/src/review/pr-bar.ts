import type { MergeState, ReviewDecision } from "@ostra/adapter-sdk";
import type { DbEnum } from "@ostra/db";
import type { MemberId } from "@ostra/protocol";

// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`): the pull request bar's state. Pure:
// `tasks.get` gathers the facts, this says the step each PR is on, the one furthest behind (rule 3:
// checks, then the AI review when it's on or ran, then people's reviews, then the merge), and the
// bar's one button (rule 4). The panel words it; nothing here is a sentence.

/** A reviewer as the bar reads them: a person (a member, or a GitHub login no member links) or a team. */
export type PrBarReviewer = {
  readonly kind: "person" | "team";
  readonly memberId: MemberId | null;
  /** The member's name, `null` for a login no member links, or a team. */
  readonly name: string | null;
  readonly login: string | null;
  readonly teamSlug: string | null;
  /** Their latest review: `waiting` before any, or after a dismissal. A comment isn't drawn (`commented`). */
  readonly state: "waiting" | "approved" | "changes_requested" | "commented";
};

/** The code host's checks on a PR's head, as the bar counts them. */
export type PrBarChecks = {
  readonly state: "none" | "running" | "passed" | "failed";
  readonly failed: number;
  /** The first failing check's name, for `test (ubuntu) failed on GitHub`. */
  readonly firstFailed: string | null;
};

export type PrBarSummary = {
  readonly decision: ReviewDecision | null;
  readonly merge: MergeState | null;
  readonly requiredApprovals: number | null;
  readonly unresolvedThreads: number | null;
};

export type PrBarPrFacts = {
  readonly repoName: string;
  readonly number: number;
  readonly url: string;
  readonly state: "open" | "merged" | "closed";
  readonly closedAt: number | null;
  readonly checks: PrBarChecks;
  readonly reviewers: readonly PrBarReviewer[];
  /** The code host's review summary, `null` when it was never read or the host has none. */
  readonly summary: PrBarSummary | null;
};

/** The task's AI review, as the bar reads it: `none` before any, else its newest round's/pipeline's state. */
export type PrBarAiReview = {
  readonly state: "none" | "waiting" | "running" | "awaiting_human" | "fixing" | "completed" | "done";
  readonly blocking: number;
};

export type PrBarFacts = {
  readonly viewer: MemberId;
  readonly taskState: DbEnum.TaskState;
  /** Every member credited with driving the task (F-104's drivers): their approval can't be the only one. */
  readonly drivers: ReadonlySet<MemberId>;
  /** Whether the project's automatic AI review is on. */
  readonly aiReviewOn: boolean;
  readonly aiReview: PrBarAiReview;
  /** Whether the code host asks reviewers for ostra (F-156), so `Ask for a review` can be the button. */
  readonly canAsk: boolean;
  readonly prs: readonly PrBarPrFacts[];
};

export const prBarSteps = [
  "checks-running",
  "checks-fixing",
  "checks-stuck",
  "checks-failed",
  "changes-asked",
  "ai-review-waiting",
  "ai-review-running",
  "ai-review-needs-you",
  "ai-review-fixing",
  "nobody-asked",
  "waiting-person",
  "waiting-people",
  "waiting-team",
  "waiting-you",
  "driver-only",
  "approved",
  "blocked",
  "merged",
  "closed",
] as const;
export type PrBarStep = (typeof prBarSteps)[number];

/** The bar's one button: Ask for a review, or one of the three that go to GitHub (`open` is a menu with several PRs). */
export type PrBarAction = "ask" | "review" | "merge" | "see-why" | "open";

export type PrBarPr = PrBarPrFacts & {
  readonly step: PrBarStep;
  /** Who the step names: the person or team waited for, or who asked for changes; `null` otherwise. */
  readonly who: PrBarReviewer | null;
  /** How many people and teams it waits for. */
  readonly waiting: number;
  /** Approvals that count (not a driver's), of those needed: the branch rule's, else the people asked. */
  readonly approvals: { readonly count: number; readonly of: number };
  /** Members whose approval is a driver's own: the row's `drove the task`. */
  readonly driverApprovals: readonly MemberId[];
};

export type PrBar = {
  readonly step: PrBarStep;
  readonly action: PrBarAction;
  /** The PR furthest behind, whose step the bar says. */
  readonly lead: number;
  readonly prs: readonly PrBarPr[];
  /** The AI reviewer's row in the summary: only when automatic review is on or a review ran (rule 8). */
  readonly aiRow: boolean;
};

/** How far along a step is: the bar says the PR with the lowest (rule 3). */
export const prBarStepRank = (step: PrBarStep): number => {
  switch (step) {
    case "checks-running":
    case "checks-fixing":
    case "checks-stuck":
    case "checks-failed":
    case "changes-asked":
      return 0;
    case "ai-review-waiting":
    case "ai-review-running":
    case "ai-review-needs-you":
    case "ai-review-fixing":
      return 1;
    case "nobody-asked":
    case "waiting-person":
    case "waiting-people":
    case "waiting-team":
    case "waiting-you":
    case "driver-only":
      return 2;
    case "approved":
    case "blocked":
      return 3;
    case "merged":
    case "closed":
      return 4;
    default:
      return step satisfies never;
  }
};

const working = (state: DbEnum.TaskState): boolean => state === "running" || state === "queued" || state === "preparing";

const blockedMerges: ReadonlySet<MergeState> = new Set<MergeState>(["blocked", "behind", "conflicts"]);

/** One PR's step, and what its words need. */
export const prStepOf = (pr: PrBarPrFacts, facts: Omit<PrBarFacts, "prs">): PrBarPr => {
  const counted = pr.reviewers.filter((reviewer) => reviewer.state === "approved" && (reviewer.memberId === null || !facts.drivers.has(reviewer.memberId)));
  const driverApprovals = pr.reviewers.flatMap((reviewer) => (reviewer.state === "approved" && reviewer.memberId !== null && facts.drivers.has(reviewer.memberId) ? [reviewer.memberId] : []));
  const asked = pr.reviewers.filter((reviewer) => reviewer.kind === "team" || reviewer.memberId === null || !facts.drivers.has(reviewer.memberId));
  const needed = pr.summary?.requiredApprovals ?? Math.max(1, asked.length);
  const pending = asked.filter((reviewer) => reviewer.kind === "team" || reviewer.state !== "approved");
  const base = { ...pr, who: null, waiting: pending.length, approvals: { count: counted.length, of: needed }, driverApprovals };
  const at = (step: PrBarStep, who: PrBarReviewer | null = null): PrBarPr => ({ ...base, step, who });

  if (pr.state === "merged") return at("merged");
  if (pr.state === "closed") return at("closed");
  if (pr.checks.state === "running") return at("checks-running");
  if (pr.checks.state === "failed") {
    if (working(facts.taskState)) return at("checks-fixing");
    return at(facts.taskState === "needs_you" ? "checks-stuck" : "checks-failed");
  }
  const asker = pr.reviewers.find((reviewer) => reviewer.state === "changes_requested");
  if (asker !== undefined && working(facts.taskState)) return at("changes-asked", asker);
  switch (facts.aiReview.state) {
    case "waiting":
      return at("ai-review-waiting");
    case "running":
      return at("ai-review-running");
    case "awaiting_human":
      return at("ai-review-needs-you");
    case "fixing":
      return at("ai-review-fixing");
    case "completed":
      break;
    case "done":
      if (facts.aiReview.blocking > 0 && working(facts.taskState)) return at("ai-review-fixing");
      break;
    case "none":
      break;
    default:
      return facts.aiReview.state satisfies never;
  }
  if (counted.length === 0 && driverApprovals.length > 0) return at("driver-only");
  if (pr.summary?.decision === "approved" || (counted.length > 0 && counted.length >= needed)) {
    return at(pr.summary?.merge !== null && pr.summary?.merge !== undefined && blockedMerges.has(pr.summary.merge) ? "blocked" : "approved");
  }
  if (pending.length === 0) return at("nobody-asked");
  const you = pending.find((reviewer) => reviewer.kind === "person" && reviewer.memberId === facts.viewer);
  if (you !== undefined) return at("waiting-you", you);
  const [only] = pending;
  if (pending.length === 1 && only !== undefined) return at(only.kind === "team" ? "waiting-team" : "waiting-person", only);
  return at("waiting-people");
};

/** The bar: each PR's step, the one furthest behind, and the one button. `null` with no PR: no bar (rule 1). */
export const prBarOf = (facts: PrBarFacts): PrBar | null => {
  if (facts.prs.length === 0) return null;
  const prs = facts.prs.map((pr) => prStepOf(pr, facts));
  let lead = 0;
  prs.forEach((pr, i) => {
    const leading = prs[lead];
    if (leading !== undefined && prBarStepRank(pr.step) < prBarStepRank(leading.step)) lead = i;
  });
  const step = prs[lead]?.step ?? "closed";
  return { step, action: prBarActionOf(step, facts.canAsk), lead, prs, aiRow: facts.aiReviewOn || facts.aiReview.state !== "none" };
};

export const prBarActionOf = (step: PrBarStep, canAsk: boolean): PrBarAction => {
  switch (step) {
    case "nobody-asked":
      return canAsk ? "ask" : "open";
    case "waiting-you":
      return "review";
    case "approved":
      return "merge";
    case "blocked":
      return "see-why";
    case "checks-running":
    case "checks-fixing":
    case "checks-stuck":
    case "checks-failed":
    case "changes-asked":
    case "ai-review-waiting":
    case "ai-review-running":
    case "ai-review-needs-you":
    case "ai-review-fixing":
    case "waiting-person":
    case "waiting-people":
    case "waiting-team":
    case "driver-only":
    case "merged":
    case "closed":
      return "open";
    default:
      return step satisfies never;
  }
};

/** A reviewer's latest review, as `TaskReviewer.lastReviewState` keeps it, in the bar's words. */
export const prBarReviewerStateOf = (lastReviewState: string | null): PrBarReviewer["state"] => {
  switch (lastReviewState) {
    case "approved":
      return "approved";
    case "changes_requested":
      return "changes_requested";
    case "commented":
      return "commented";
    case null:
      return "waiting";
    default:
      // A state the code host adds later reads as waiting, as a dismissal does.
      return "waiting";
  }
};
