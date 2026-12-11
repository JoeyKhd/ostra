import { formatClock } from "@/lib/format";
import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { aiReviewLine } from "../review/follow-up-words";

// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`, "The copy"): the pull request bar's
// words. The step is the server's (`tasks.get`'s `prBar`, the domain's `prBarOf`); this says it as a
// product manager reads it, and names GitHub wherever the next move happens there. Every word from
// `messages/en.json`.

type Task = RouterOutputs["tasks"]["get"];
export type PrBarView = NonNullable<Task["prBar"]>;
export type PrBarPr = PrBarView["prs"][number];
export type PrBarReviewer = PrBarPr["reviewers"][number];
export type PrBarStep = PrBarView["step"];
export type PrBarAction = PrBarView["action"];
type AiReview = NonNullable<Task["aiReview"]>;

/** What the words read beyond the bar: the coding agent's name, and the checks' tries so far. */
export type PrBarContext = {
  readonly agent: string;
  readonly tries: { readonly used: number; readonly limit: number };
};

/** The PR the bar speaks for: the one furthest behind (rule 3). */
export const leadOf = (bar: PrBarView): PrBarPr | undefined => bar.prs[bar.lead] ?? bar.prs[0];

/** A team's word in a sentence: `frontend` for `acme/frontend`. */
export const teamWord = (slug: string): string => slug.split("/").at(-1) ?? slug;

/** A reviewer's name: the member's, else the GitHub login, else the team's (`Frontend team`). */
export const reviewerName = (reviewer: PrBarReviewer): string => {
  if (reviewer.kind === "team") {
    const word = teamWord(reviewer.teamSlug ?? "");
    return t("task.prBar.team", { team: word.charAt(0).toUpperCase() + word.slice(1) });
  }
  return reviewer.name ?? reviewer.login ?? "";
};

/** Who the step names, as a sentence names them: a team as `frontend`, a person by name or login. */
const whoWord = (pr: PrBarPr): string => (pr.who === null ? "" : pr.who.kind === "team" ? teamWord(pr.who.teamSlug ?? "") : reviewerName(pr.who));

/** Names joined as a sentence lists them: `Priya Shah`, `Priya Shah and Alex Kim`, `A, B and C`. */
export const namesWords = (names: readonly string[]): string => {
  if (names.length <= 1) return names[0] ?? "";
  return t("task.prBar.say.and", { a: names.slice(0, -1).join(", "), b: names.at(-1) ?? "" });
};

/** The bar's headline (rule 3), the same words as the summary's (choice 3). */
export const headlineOf = (pr: PrBarPr, context: PrBarContext, aiBlocking: number): string => {
  const { agent } = context;
  switch (pr.step) {
    case "checks-running":
      return t("task.prBar.head.checksRunning");
    case "checks-fixing":
      return t("task.prBar.head.checksFixing", { agent });
    case "checks-stuck":
      return t("task.prBar.head.checksStuck", { agent });
    case "checks-failed":
      return t("task.prBar.head.checksFailed");
    case "changes-asked":
      return t("task.prBar.head.changesAsked", { name: whoWord(pr) });
    case "ai-review-waiting":
      return t("task.prBar.head.aiReviewWaiting");
    case "ai-review-running":
      return t("task.prBar.head.aiReviewRunning");
    case "ai-review-needs-you":
      return t("task.prBar.head.aiReviewNeedsYou");
    case "ai-review-fixing":
      return plural(Math.max(1, aiBlocking), "task.prBar.head.aiReviewFixing.one", "task.prBar.head.aiReviewFixing.other");
    case "nobody-asked":
      return t("task.prBar.head.nobodyAsked");
    case "waiting-person":
      return t("task.prBar.head.waitingPerson", { name: whoWord(pr) });
    case "waiting-people":
      return t("task.prBar.head.waitingPeople", { n: pr.waiting });
    case "waiting-team":
      return t("task.prBar.head.waitingTeam", { team: whoWord(pr) });
    case "waiting-you":
      return t("task.prBar.head.waitingYou");
    case "driver-only":
      return t("task.prBar.head.driverOnly");
    case "approved":
      return t("task.prBar.head.approved");
    case "blocked":
      return t("task.prBar.head.blocked");
    case "merged":
      return t("task.prBar.head.merged");
    case "closed":
      return t("task.prBar.head.closed");
    default:
      return pr.step satisfies never;
  }
};

/** The phone's row: the waiting steps shorter, so they fit 390px; the others as the headline. */
export const shortHeadlineOf = (pr: PrBarPr, context: PrBarContext, aiBlocking: number): string => {
  switch (pr.step) {
    case "waiting-person":
      return t("task.prBar.short.waitingPerson", { name: whoWord(pr) });
    case "waiting-people":
      return t("task.prBar.short.waitingPeople", { n: pr.waiting });
    case "waiting-team":
      return t("task.prBar.short.waitingTeam", { team: whoWord(pr) });
    case "waiting-you":
      return t("task.prBar.short.waitingYou");
    case "checks-running":
    case "checks-fixing":
    case "checks-stuck":
    case "checks-failed":
    case "changes-asked":
    case "ai-review-waiting":
    case "ai-review-running":
    case "ai-review-needs-you":
    case "ai-review-fixing":
    case "nobody-asked":
    case "driver-only":
    case "approved":
    case "blocked":
    case "merged":
    case "closed":
      return headlineOf(pr, context, aiBlocking);
    default:
      return pr.step satisfies never;
  }
};

/** A sentence, with the failing check's name apart, since the panel sets it in mono. */
export type Sentence = { readonly before: string; readonly mono: string | null; readonly after: string };

const plain = (text: string): Sentence => ({ before: text, mono: null, after: "" });

/** A sentence that names the failing check (`test (ubuntu) failed on GitHub. …`), the name in mono. */
const withCheck = (template: string, check: string | null): Sentence => {
  const at = template.indexOf("{check}");
  if (at === -1) return plain(template);
  if (check === null) return plain(template.replace("{check}", t("task.prBar.say.aCheck")));
  return { before: template.slice(0, at), mono: check, after: template.slice(at + "{check}".length) };
};

const approvedNames = (pr: PrBarPr): string[] =>
  pr.reviewers.filter((reviewer) => reviewer.state === "approved" && (reviewer.memberId === null || !pr.driverApprovals.includes(reviewer.memberId))).map(reviewerName);

/**
 * The summary's sentence (the copy's examples): what it waits for, and what happens next. With
 * several PRs it says how many are approved, since all of them have to merge.
 */
export const sentenceOf = (bar: PrBarView, context: PrBarContext): Sentence => {
  const pr = leadOf(bar);
  if (pr === undefined) return plain("");
  const { agent } = context;
  if (bar.prs.length > 1 && pr.step !== "merged" && pr.step !== "closed") {
    const approved = bar.prs.filter((one) => one.step === "approved" || one.step === "blocked" || one.step === "merged").length;
    return plain(t("task.prBar.say.several", { k: approved, n: bar.prs.length }));
  }
  const approved = approvedNames(pr);
  switch (pr.step) {
    case "checks-running":
      return plain(t("task.prBar.say.checksRunning", { agent }));
    case "checks-fixing":
      return context.tries.limit > 0 && context.tries.used > 0
        ? withCheck(t("task.prBar.say.checksFixing", { agent, try: Math.min(context.tries.used, context.tries.limit), limit: context.tries.limit }), pr.checks.firstFailed)
        : withCheck(t("task.prBar.say.checksFixingPlain", { agent }), pr.checks.firstFailed);
    case "checks-stuck":
      return withCheck(t("task.prBar.say.checksStuck", { agent }), pr.checks.firstFailed);
    case "checks-failed":
      return withCheck(t("task.prBar.say.checksFailed", { agent }), pr.checks.firstFailed);
    case "changes-asked": {
      const comments = pr.summary?.unresolvedThreads ?? null;
      return comments === null || comments === 0
        ? plain(t("task.prBar.say.changesAsked", { agent, name: whoWord(pr) }))
        : plain(plural(comments, "task.prBar.say.changesAskedCount.one", "task.prBar.say.changesAskedCount.other", { agent, name: whoWord(pr) }));
    }
    case "ai-review-waiting":
      return plain(t("task.prBar.say.aiReviewWaiting"));
    case "ai-review-running": {
      const people = pr.reviewers.filter((reviewer) => reviewer.state !== "approved").map(reviewerName);
      return plain(people.length === 0 ? t("task.prBar.say.aiReviewRunning") : t("task.prBar.say.aiReviewRunningThen", { names: namesWords(people) }));
    }
    case "ai-review-needs-you":
      return plain(t("task.prBar.say.aiReviewNeedsYou"));
    case "ai-review-fixing":
      return plain(t("task.prBar.say.aiReviewFixing", { agent }));
    case "nobody-asked":
      return plain(t("task.prBar.say.nobodyAsked"));
    case "waiting-person": {
      if (pr.who !== null && pr.who.memberId === null && pr.who.login !== null) return plain(t("task.prBar.say.waitingUnlinked", { login: pr.who.login }));
      const after = pr.approvals.count + 1 >= pr.approvals.of;
      if (after) return plain(approved.length === 0 ? t("task.prBar.say.waitingOne", { name: whoWord(pr) }) : t("task.prBar.say.waitingOneAfter", { approved: namesWords(approved), name: whoWord(pr) }));
      const more = pr.approvals.of - pr.approvals.count;
      return plain(approved.length === 0 ? t("task.prBar.say.waitingMore", { n: more }) : t("task.prBar.say.waitingMoreAfter", { approved: namesWords(approved), n: more }));
    }
    case "waiting-people": {
      const more = Math.max(1, pr.approvals.of - pr.approvals.count);
      return plain(approved.length === 0 ? t("task.prBar.say.waitingMore", { n: more }) : t("task.prBar.say.waitingMoreAfter", { approved: namesWords(approved), n: more }));
    }
    case "waiting-team":
      return plain(t("task.prBar.say.waitingTeam"));
    case "waiting-you":
      return plain(t("task.prBar.say.waitingYou", { agent }));
    case "driver-only": {
      const driver = pr.reviewers.find((reviewer) => reviewer.memberId !== null && pr.driverApprovals.includes(reviewer.memberId));
      return plain(t("task.prBar.say.driverOnly", { name: driver === undefined ? "" : reviewerName(driver) }));
    }
    case "approved":
      return plain(approved.length === 0 ? t("task.prBar.say.approvedPlain") : t("task.prBar.say.approved", { approved: namesWords(approved) }));
    case "blocked": {
      const merge = pr.summary?.merge ?? null;
      switch (merge) {
        case "conflicts":
          return plain(t("task.prBar.say.blockedConflicts", { agent }));
        case "behind":
          return plain(t("task.prBar.say.blockedBehind"));
        case "blocked":
        case "clean":
        case "unstable":
        case "draft":
        case "unknown":
        case null:
          return plain(t("task.prBar.say.blockedRule"));
        default:
          return merge satisfies never;
      }
    }
    case "merged":
    case "closed":
      return plain("");
    default:
      return pr.step satisfies never;
  }
};

/** When a merged or closed PR closed: `16:40` today, else `Tue 8 Dec`. */
export const closedAtWords = (at: number | null, now: number): string | null => {
  if (at === null) return null;
  const when = new Date(at);
  const today = new Date(now);
  if (when.toDateString() === today.toDateString()) return formatClock(at);
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(when).replace(",", "");
};

/** What ⋮ holds (choice 8), in its order. */
export type MoreItem = "review-with-ai" | "read-changes" | "review-again-with-ai" | "open" | "copy-link";

/**
 * ⋮'s items: Review with AI when the AI reviewer has no row (automatic review off and none ran,
 * F-100/c7 as 2026-12-10 placed it), Read the changes in ostra, Review again with AI after a
 * review ran, Open on GitHub unless the one button already opens it, and Copy link. Asking for an
 * AI review needs the server's `capabilities.requestReview`.
 */
export const moreItemsOf = (bar: PrBarView, ai: AiReview | null, input: { readonly canAskAi: boolean; readonly primaryOpens: boolean; readonly hasLink: boolean }): readonly MoreItem[] => {
  const ran = ai !== null && ai.run !== null;
  const items: MoreItem[] = [];
  if (input.canAskAi && !ran && !bar.aiRow) items.push("review-with-ai");
  items.push("read-changes");
  if (input.canAskAi && ran) items.push("review-again-with-ai");
  if (!input.primaryOpens && input.hasLink) items.push("open");
  if (input.hasLink) items.push("copy-link");
  return items;
};

/** The one button's words (rule 4): it names GitHub whenever it goes there. */
export const actionWords = (action: PrBarAction): string => {
  switch (action) {
    case "ask":
      return t("task.prBar.action.ask");
    case "review":
      return t("task.prBar.action.review");
    case "merge":
      return t("task.prBar.action.merge");
    case "see-why":
      return t("task.prBar.action.seeWhy");
    case "open":
      return t("task.prBar.action.open");
    default:
      return action satisfies never;
  }
};

/** The mark a step shows (the copy: a machine at work spins, a person awaited is a ring, your turn amber, done green, wrong red). */
export type PrBarMark = "run" | "wait" | "you" | "done" | "bad" | "merged" | "shut";

export const markOf = (step: PrBarStep): PrBarMark => {
  switch (step) {
    case "checks-running":
    case "changes-asked":
    case "ai-review-waiting":
    case "ai-review-running":
    case "ai-review-needs-you":
    case "ai-review-fixing":
      return "run";
    case "checks-fixing":
    case "checks-stuck":
    case "checks-failed":
    case "blocked":
      return "bad";
    case "nobody-asked":
    case "waiting-person":
    case "waiting-people":
    case "waiting-team":
    case "driver-only":
      return "wait";
    case "waiting-you":
    case "ai-review-needs-you":
      return "you";
    case "approved":
      return "done";
    case "merged":
      return "merged";
    case "closed":
      return "shut";
    default:
      return step satisfies never;
  }
};

/** A reviewer's state at the row's right (choice 9): `Waiting`, `Waiting for you`, `Approved`, `Asked for changes`. */
export const reviewerStateWords = (reviewer: PrBarReviewer, meId: string | null): string => {
  switch (reviewer.state) {
    case "waiting":
      return reviewer.kind === "person" && reviewer.memberId !== null && reviewer.memberId === meId ? t("task.prBar.state.you") : t("task.prBar.state.waiting");
    case "approved":
      return t("task.prBar.state.approved");
    case "changes_requested":
      return t("task.prBar.state.changes");
    case "commented":
      return t("task.prBar.state.commented");
    default:
      return reviewer.state satisfies never;
  }
};

/** A meter's words and its bar's parts, each a share of 100 in a tone. */
export type Meter = {
  readonly words: string;
  readonly parts: readonly { readonly share: number; readonly tone: "green" | "amber" | "red" | "empty" }[];
};

/** Checks: `Passed`, `Running` or `1 failed`, from the code host's checks on the head. */
export const checksMeter = (checks: PrBarPr["checks"]): Meter => {
  switch (checks.state) {
    case "passed":
      return { words: t("task.prBar.meter.passed"), parts: [{ share: 100, tone: "green" }] };
    case "running":
      return { words: t("task.prBar.meter.running"), parts: [{ share: 50, tone: "green" }, { share: 50, tone: "empty" }] };
    case "failed":
      return { words: t("task.prBar.meter.failed", { n: Math.max(1, checks.failed) }), parts: [{ share: 75, tone: "green" }, { share: 25, tone: "red" }] };
    case "none":
      return { words: t("task.prBar.meter.none"), parts: [{ share: 100, tone: "empty" }] };
    default:
      return checks.state satisfies never;
  }
};

/** Approvals: `1 of 2`: the ones that count (not a driver's), of the branch rule's or the people asked. */
export const approvalsMeter = (approvals: PrBarPr["approvals"]): Meter => {
  const of = Math.max(1, approvals.of);
  const share = Math.min(100, (approvals.count / of) * 100);
  return {
    words: t("task.prBar.meter.of", { count: approvals.count, of }),
    parts: share >= 100 ? [{ share: 100, tone: "green" }] : share === 0 ? [{ share: 100, tone: "empty" }] : [{ share, tone: "green" }, { share: 100 - share, tone: "empty" }],
  };
};

/** Comments: `2 unresolved`, only while some are (choice 11); `null` otherwise. */
export const commentsMeter = (summary: PrBarPr["summary"]): Meter | null => {
  const n = summary?.unresolvedThreads ?? 0;
  return n === 0 ? null : { words: t("task.prBar.meter.unresolved", { n }), parts: [{ share: 100, tone: "amber" }] };
};

/** The AI reviewer's row words (the copy): `Nothing to fix · 1 suggestion`, `Running`, `2 to fix · sent to OpenCode`. */
export const aiRowWords = (ai: AiReview | null, agent: string): { readonly state: "waiting" | "running" | "done"; readonly words: string; readonly tail: string | null } => {
  const waiting = { state: "waiting", words: t("task.prBar.ai.waiting"), tail: null } as const;
  // The state is F-100/c6's: a posted round is the result whatever its review task does after, and
  // a review whose session ended without its review waits for its driver, never "running".
  const line = ai === null ? null : aiReviewLine(ai);
  if (ai === null || line === null) return waiting;
  switch (line.state) {
    case "offer":
      return waiting;
    case "waiting":
      return ai.state === "needs_you" ? { state: "waiting", words: t("task.prBar.ai.needsYou"), tail: null } : waiting;
    case "running":
      return { state: "running", words: t("task.prBar.ai.running"), tail: null };
    case "result": {
      const run = ai.run;
      if (run?.state !== "posted" && run?.state !== "ready") return { state: "done", words: t("task.prBar.ai.stopped"), tail: null };
      if (run.state === "ready") {
        if (run.blocking > 0) return { state: "done", words: t("task.prBar.ai.toFix", { n: run.blocking }), tail: t("task.prBar.ai.ready") };
        return { state: "done", words: t("task.prBar.ai.clean"), tail: run.nits === 0 ? t("task.prBar.ai.ready") : plural(run.nits, "task.prBar.ai.suggestions.one", "task.prBar.ai.suggestions.other") };
      }
      if (run.blocking > 0) return { state: "done", words: t("task.prBar.ai.toFix", { n: run.blocking }), tail: t("task.prBar.ai.sentTo", { agent }) };
      return { state: "done", words: t("task.prBar.ai.clean"), tail: run.nits === 0 ? null : plural(run.nits, "task.prBar.ai.suggestions.one", "task.prBar.ai.suggestions.other") };
    }
    default:
      return line.state satisfies never;
  }
};

/** A refused ask, in red under the bar (rule 9): GitHub's reason, in ostra's words. */
export const refusalWords = (refusal: { readonly error: "refused" | "host-failed"; readonly refusal: "not-collaborator" | "author" | "other" | null }, name: string, repo: string): string => {
  if (refusal.error === "host-failed") return t("task.prBar.refused.hostFailed");
  switch (refusal.refusal) {
    case "not-collaborator":
      return t("task.prBar.refused.notCollaborator", { name, repo });
    case "author":
      return t("task.prBar.refused.author", { name });
    case "other":
    case null:
      return t("task.prBar.refused.other", { name });
    default:
      return refusal.refusal satisfies never;
  }
};

/**
 * The header's status while the task has a pull request (choice 14): it follows the bar and names
 * GitHub. `null` where the state's own words stand (a task at work, stopped, or needing its driver).
 */
export const statusOf = (bar: PrBarView, taskState: Task["state"]): string | null => {
  const pr = leadOf(bar);
  if (pr === undefined) return null;
  if (taskState === "merged") return pr.step === "merged" ? t("task.prBar.status.merged") : null;
  if (pr.step === "changes-asked" && taskState === "running") return t("task.prBar.status.changesAsked", { name: whoWord(pr) });
  if (taskState !== "in_review") return null;
  switch (pr.step) {
    case "checks-running":
      return t("task.prBar.status.checksRunning");
    case "nobody-asked":
      return t("task.prBar.status.nobodyAsked");
    case "waiting-person":
      return t("task.prBar.status.waitingPerson", { name: whoWord(pr) });
    case "waiting-people":
      return t("task.prBar.status.waitingPeople", { n: pr.waiting });
    case "waiting-team":
      return t("task.prBar.status.waitingTeam", { team: whoWord(pr) });
    case "waiting-you":
      return t("task.prBar.status.waitingYou");
    case "driver-only":
      return t("task.prBar.status.driverOnly");
    case "approved":
      return t("task.prBar.status.approved");
    case "blocked":
      return t("task.prBar.status.blocked");
    case "ai-review-needs-you":
      return t("task.prBar.status.aiReviewNeedsYou");
    case "checks-fixing":
    case "checks-stuck":
    case "checks-failed":
    case "changes-asked":
    case "ai-review-waiting":
    case "ai-review-running":
    case "ai-review-needs-you":
    case "ai-review-fixing":
    case "merged":
    case "closed":
      return null;
    default:
      return pr.step satisfies never;
  }
};

/** A phone's top bar has room for the step alone: `Waiting for Alex Kim on GitHub`. */
export const phoneStatusOf = (status: string): string => {
  const at = status.indexOf(" · ");
  if (at < 0) return status;
  const step = status.slice(at + 3);
  return `${step.charAt(0).toUpperCase()}${step.slice(1)}`;
};

/** The message box's placeholder (choice 15): where a change goes. `null` without an open PR. */
export const placeholderOf = (bar: PrBarView | null): string | null => {
  if (bar === null) return null;
  const open = bar.prs.filter((pr) => pr.state === "open");
  const [only] = open;
  if (only === undefined) return null;
  return open.length === 1 ? t("task.prBar.placeholder", { n: only.number }) : t("task.prBar.placeholderMany", { n: open.length });
};
