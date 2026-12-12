import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

// The review loop's words (app-targets/m6/review-screen.md, task-rounds.md, review-settings.md;
// F-035, F-100, F-101, F-102, ticket 35): the round line, the stages, a round's card, the cap's
// needs-you and a reviewer's state. Pure, so each is tested on its own.

export type ReviewScreen = RouterOutputs["review"]["screen"];
export type ReviewPipeline = RouterOutputs["review"]["pipeline"];
export type ReviewPipelineState = ReviewPipeline["pipelineState"];
export type ReviewPipelinePr = ReviewPipeline["prs"][number];
export type ReviewPipelineFinding = ReviewPipelinePr["findings"][number];
export type ReviewMessageView = ReviewPipeline["messages"][number];
export type ReviewPr = ReviewScreen["prs"][number];
export type ReviewFinding = ReviewPr["findings"][number] & {
  readonly disposition?: "open" | "fix" | "dismissed";
  readonly addressedInRound?: number | null;
};
export type ReviewRun = ReviewScreen["reviewRuns"][number];
export type TaskRounds = RouterOutputs["tasks"]["rounds"];
export type TaskRound = TaskRounds["rounds"][number];
export type SubState = ReviewScreen["subState"];
export type CiState = NonNullable<ReviewPr["ci"]>["state"];
export type Limits = TaskRounds["limits"];

type Count = { readonly used: number; readonly limit: number };

/** The code host's CI counted in jobs: how many have a conclusion, of how many (F-151/c6, ticket 08). */
export type CiJobs = { readonly done: number; readonly total: number };

/** `2 of 4 jobs`: CI is counted in jobs everywhere (parts.md part 13); `checks` are only ostra's. */
export const jobsOfWords = (jobs: CiJobs): string => plural(jobs.total, "task.ci.jobsOf.one", "task.ci.jobsOf.other", { done: jobs.done, total: jobs.total });

/** The words a check run keeps while it runs, never a conclusion. */
const runningWords: readonly string[] = ["queued", "in_progress", "waiting", "requested", "pending"];

/** The sub-state in words: the stage the review loop is at. */
export const subStateWords = (subState: SubState, rounds: { readonly ci: Count; readonly review: Count }): string | null => {
  switch (subState) {
    case null:
      return null;
    case "ci_running":
      return t("review.stage.ciRunning");
    case "fixing_ci":
      return t("review.stage.fixingCi", { n: Math.max(1, rounds.ci.used), limit: rounds.ci.limit });
    case "ai_review":
      return t("review.stage.aiReview");
    case "awaiting_human":
      return t("review.stage.awaitingHuman");
    case "fixing_findings":
      return t("review.stage.fixingFindings", { n: Math.max(1, rounds.review.used), limit: rounds.review.limit });
    case "waiting_for_reviewer":
      return t("review.stage.waitingForReviewer");
    default:
      return subState satisfies never;
  }
};

const monthOf = (at: number): string => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(at);

/** How long a hold lasted: `9 min`, `2 h`, `1 d`. */
const heldFor = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t("units.minutes", { n: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("units.hours", { n: hours }) : t("units.days", { n: Math.round(hours / 24) });
};

/**
 * A released hold's line (task-rounds.md): `Held 9 min: the project's budget for November was
 * reached. Released when Alex Kim raised it.` (or `…when December began.`); `null` while it holds.
 */
export const releasedHoldText = (hold: NonNullable<TaskRound["hold"]>): string | null => {
  if (hold.releasedAt === null) return null;
  const month = monthOf(hold.heldAt);
  const head = hold.scope === "organization" ? t("review.round.releasedOrganization", { duration: heldFor(hold.releasedAt - hold.heldAt), month }) : t("review.round.releasedProject", { duration: heldFor(hold.releasedAt - hold.heldAt), month });
  const tail =
    hold.releasedByName !== null
      ? t("review.round.releasedBy", { name: hold.releasedByName })
      : monthOf(hold.releasedAt) !== month
        ? t("review.round.releasedMonth", { month: monthOf(hold.releasedAt) })
        : t("review.round.released");
  return `${head} ${tail}`;
};

/** The latest CI verdict on a PR's head. */
export const ciWords = (state: CiState | null): string | null => {
  switch (state) {
    case null:
      return null;
    case "pending":
      return t("review.ci.running");
    case "passed":
      return t("review.ci.passed");
    case "failed":
      return t("review.ci.failed");
    case "none":
      return t("review.ci.none");
    case "timed_out":
      return t("review.ci.timedOut");
    default:
      return state satisfies never;
  }
};

/** One code-host CI job's mark and words on the Checks tab (F-035, task-rounds.md). */
export type CiCheckMark = "queued" | "running" | "passed" | "failed";
export type CiCheckRow = { readonly mark: CiCheckMark; readonly words: string };

export const ciCheckRow = (conclusion: string | null): CiCheckRow => {
  switch (conclusion) {
    case null:
    case "in_progress":
    case "pending":
      return { mark: "running", words: t("review.checks.running") };
    case "queued":
      return { mark: "queued", words: t("review.checks.queued") };
    case "waiting":
    case "requested":
      return { mark: "queued", words: t("review.checks.waiting") };
    case "success":
      return { mark: "passed", words: t("review.checks.passed") };
    case "skipped":
      return { mark: "passed", words: t("review.checks.skipped") };
    case "neutral":
      return { mark: "passed", words: t("review.checks.neutral") };
    case "failure":
      return { mark: "failed", words: t("review.checks.failed") };
    case "timed_out":
      return { mark: "failed", words: t("review.checks.timedOut") };
    case "cancelled":
      return { mark: "failed", words: t("review.checks.cancelled") };
    case "action_required":
      return { mark: "failed", words: t("review.checks.actionRequired") };
    case "startup_failure":
      return { mark: "failed", words: t("review.checks.startupFailure") };
    case "stale":
      return { mark: "failed", words: t("review.checks.stale") };
    case "error":
      return { mark: "failed", words: t("review.checks.error") };
    default:
      return { mark: "failed", words: conclusion.replaceAll("_", " ") };
  }
};

/** The review screen's CI row: its mark and its words. `quiet` rows are `--faint`, with no mark. */
export type PrCiRow = { readonly mark: "passed" | "failed" | "running" | "quiet"; readonly words: string };

const passingConclusions: readonly string[] = ["success", "neutral", "skipped"];

/**
 * The PR group's CI row (F-102, F-151/c6): the code host's CI on the PR's head, counted in jobs
 * (`Passed · 3 jobs`, `Running · 2 of 4 jobs`), a failure naming its failing jobs (`Failed · e2e, lint`).
 */
export const prCiRow = (ci: ReviewPr["ci"]): PrCiRow => {
  if (ci === null) return { mark: "quiet", words: t("review.ci.none") };
  switch (ci.state) {
    case "passed":
      return { mark: "passed", words: plural(ci.checks.length, "review.panel.ciPassed.one", "review.panel.ciPassed.other") };
    case "failed": {
      const failing = ci.checks.filter((job) => job.conclusion !== null && !passingConclusions.includes(job.conclusion) && !runningWords.includes(job.conclusion));
      return { mark: "failed", words: t("review.panel.ciFailed", { jobs: failing.map((job) => job.name).join(", ") }) };
    }
    case "pending": {
      const done = ci.checks.filter((job) => job.conclusion !== null && !runningWords.includes(job.conclusion)).length;
      return { mark: "running", words: ci.checks.length === 0 ? t("review.ci.running") : t("review.panel.ciRunning", { jobs: jobsOfWords({ done, total: ci.checks.length }) }) };
    }
    case "none":
      return { mark: "quiet", words: t("review.ci.none") };
    case "timed_out":
      return { mark: "quiet", words: t("review.ci.timedOut") };
    default:
      return ci.state satisfies never;
  }
};

/** The AI review's part of the round line: off, running, or the newest round's result. */
export const aiReviewWords = (aiReview: boolean, runs: readonly Pick<ReviewRun, "round" | "state" | "blocking">[]): string | null => {
  if (!aiReview) return t("review.ai.off");
  const last = runs.at(-1);
  if (last === undefined) return null;
  if (last.state === "running") return t("review.ai.running");
  if (last.state === "failed") return t("review.ai.failed", { n: last.round });
  return last.blocking === 0 ? t("review.ai.nothingBlocking", { n: last.round }) : t("review.ai.blocking", { n: last.round, b: last.blocking });
};

/** Who the round line's dot speaks to: a reviewer still to review sees amber, one who approved green. */
export type ViewerReview = "to-review" | "approved" | "other";

export const viewerReview = (prs: readonly Pick<ReviewPr, "state" | "reviewers">[], meId: string | null): ViewerReview => {
  if (meId === null) return "other";
  const mine = prs.flatMap((pr) => pr.reviewers.filter((reviewer) => reviewer.member?.memberId === meId));
  if (mine.length === 0) return "other";
  return mine.every((reviewer) => reviewer.state === "approved") ? "approved" : "to-review";
};

/** A reviewer's state at the row's right. */
export const reviewerStateWords = (reviewer: Pick<ReviewPr["reviewers"][number], "state" | "team" | "source">): string => {
  if (reviewer.team !== null) return reviewer.source === "codeowners" ? t("review.reviewer.teamCodeowners") : t("review.reviewer.teamRequested");
  // A review state GitHub adds later reads as requested.
  if (reviewer.state === "approved") return t("review.reviewer.approved");
  if (reviewer.state === "changes_requested") return t("review.reviewer.changesRequested");
  if (reviewer.state === "commented") return t("review.reviewer.commented");
  return t("review.reviewer.requested");
};

/**
 * A finding's state chip: a resolved one names the round that found it fixed (`Resolved in round
 * 2`), one a later round reported again the round whose copy is open (`Found again in round 2`).
 */
export const findingStateWords = (finding: Pick<ReviewFinding, "state" | "resolvedInRound">): string => {
  switch (finding.state) {
    case "open":
      return t("review.finding.open");
    case "resolved":
      return finding.resolvedInRound === null ? t("review.finding.resolved") : t("review.finding.resolvedIn", { n: finding.resolvedInRound });
    case "outdated":
      return t("review.finding.outdated");
    case "superseded":
      // A later round reported it again (2026-12-09, F-102): that round's copy is the open one.
      return finding.resolvedInRound === null ? t("review.finding.foundAgain") : t("review.finding.foundAgainIn", { n: finding.resolvedInRound });
    default:
      return finding.state satisfies never;
  }
};

/**
 * The line above the diff while a new review runs (review-screen.md, "AI review running"): `A new
 * review is running on 3f9c21a. These findings are from round 2.`, with the head it runs on for the
 * PR's repo and the last finished round's number. `null` when no review runs on this PR, or none
 * finished before it (no findings to explain).
 */
export const reviewRunningText = (runs: readonly Pick<ReviewRun, "round" | "state" | "heads">[], repoId: string): string | null => {
  const last = runs.at(-1);
  if (last?.state !== "running") return null;
  const head = last.heads.find((one) => one.repoId === repoId);
  const finished = runs.findLast((run) => run.round < last.round && (run.state === "posted" || run.state === "submitted"));
  if (head === undefined || finished === undefined) return null;
  return t("review.ai.newRunning", { sha: head.headSha.slice(0, 7), n: finished.round });
};

/** The AI review's line in the PR's panel group: what's open and what's resolved. */
export const findingsSummary = (aiReview: boolean, findings: readonly Pick<ReviewFinding, "state" | "severity">[]): string => {
  if (!aiReview) return t("review.panel.aiOff");
  if (findings.length === 0) return t("review.panel.nothingFound");
  const open = findings.filter((finding) => finding.state === "open");
  const blocking = open.filter((finding) => finding.severity === "blocking").length;
  const nits = open.length - blocking;
  const resolved = findings.filter((finding) => finding.state === "resolved").length;
  const parts = [
    ...(blocking === 0 ? [] : [plural(blocking, "review.panel.blockingOpen.one", "review.panel.blockingOpen.other")]),
    ...(nits === 0 ? [] : [plural(nits, "review.panel.nitsOpen.one", "review.panel.nitsOpen.other")]),
    ...(resolved === 0 ? [] : [t("review.panel.resolved", { n: resolved })]),
  ];
  return parts.length === 0 ? t("review.panel.nothingOpen") : parts.join(" · ");
};

/** Human-readable refusal copy when `Run AI review` is unavailable. */
export const reviewRefusalWords = (refusal: NonNullable<ReviewPipeline["canRunAiReview"]["refusal"]>): string => {
  switch (refusal) {
    case "unsupported":
      return t("review.pipeline.refusal.unsupported");
    case "no-open-pr":
      return t("review.pipeline.refusal.noOpenPr");
    case "not-in-review":
      return t("review.pipeline.refusal.notInReview");
    case "needs-you":
      return t("review.pipeline.refusal.needsYou");
    case "ci-running":
      return t("review.pipeline.refusal.ciRunning");
    case "agent-working":
      return t("review.pipeline.refusal.agentWorking");
    case "already-reviewing":
      return t("review.pipeline.refusal.alreadyReviewing");
    case "no-model":
      return t("review.pipeline.refusal.noModel");
    default:
      return refusal satisfies never;
  }
};

/** Human-readable label for the separated Review Pipeline stage. */
export const pipelineStageWords = (state: ReviewPipelineState, reviewTaskState: ReviewPipeline["reviewTaskState"]): string => {
  switch (state) {
    case "none":
      return t("review.pipeline.stage.none");
    case "ai_reviewing":
      return reviewTaskState === "queued" || reviewTaskState === "preparing"
        ? t("review.pipeline.stage.starting")
        : t("review.pipeline.stage.aiReviewing");
    case "awaiting_human":
      return t("review.pipeline.stage.awaitingHuman");
    case "fixing":
      return t("review.pipeline.stage.fixing");
    case "completed":
      return t("review.pipeline.stage.completed");
    default:
      return state satisfies never;
  }
};

// ---------- the task page: rounds and the cap ----------

/** A round card's name. */
export const roundName = (round: Pick<TaskRound, "kind" | "number" | "cause">, limits: Limits): string => {
  switch (round.kind) {
    case "ci":
      return t("review.round.ci", { n: round.number, limit: limits.ciRounds });
    case "findings":
      return t("review.round.findings", { n: round.number, limit: limits.reviewRounds });
    case "changes-requested":
      return round.cause.kind === "changes-requested" && round.cause.by !== null ? t("review.round.changesBy", { name: round.cause.by.name }) : t("review.round.changes");
    default:
      return round.kind satisfies never;
  }
};

/** The findings round's one line: the blocking findings it sent, by title, and the nits it listed. */
export const findingsSentWords = (findings: readonly { readonly title: string; readonly severity: "blocking" | "nit" }[]): string => {
  const blocking = findings.filter((finding) => finding.severity === "blocking");
  const nits = findings.length - blocking.length;
  const titles = blocking.slice(0, 3).map((finding) => finding.title).join(", ");
  const more = blocking.length > 3 ? t("review.round.andMore", { n: blocking.length - 3 }) : "";
  const sent = blocking.length === 0 ? t("review.round.sentNone") : plural(blocking.length, "review.round.sent.one", "review.round.sent.other", { titles: `${titles}${more}` });
  return nits === 0 ? sent : `${sent} ${plural(nits, "review.round.nits.one", "review.round.nits.other")}`;
};

/** Which cap the task stopped at, from its rounds: the newest capped round's reason and kind. */
export type CapKind = "ci" | "findings" | "turns";

export const capOf = (rounds: readonly Pick<TaskRound, "kind" | "state" | "cappedReason">[]): CapKind | null => {
  const capped = rounds.findLast((round) => round.state === "capped");
  if (capped === undefined) return null;
  if (capped.cappedReason === "automatic-turns") return "turns";
  return capped.kind === "ci" ? "ci" : "findings";
};

export const capTitle = (cap: CapKind): string => {
  switch (cap) {
    case "ci":
      return t("review.cap.titleCi");
    case "findings":
      return t("review.cap.titleFindings");
    case "turns":
      return t("review.cap.titleTurns");
    default:
      return cap satisfies never;
  }
};

export const capBody = (cap: CapKind, input: { readonly agent: string; readonly limits: Limits; readonly failing: string | null; readonly blocking: number }): string => {
  switch (cap) {
    case "ci":
      return input.failing === null
        ? t("review.cap.bodyCi", { limit: input.limits.ciRounds, agent: input.agent })
        : t("review.cap.bodyCiCheck", { limit: input.limits.ciRounds, agent: input.agent, check: input.failing });
    case "findings":
      return t("review.cap.bodyFindings", { b: input.blocking, limit: input.limits.reviewRounds, agent: input.agent });
    case "turns":
      return t("review.cap.bodyTurns", { limit: input.limits.automaticTurns });
    default:
      return cap satisfies never;
  }
};
