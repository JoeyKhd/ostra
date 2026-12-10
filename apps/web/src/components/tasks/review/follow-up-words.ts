import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { waitReasonText } from "../task-waiting-words";
import type { Reason, WaitContext } from "../task-waiting-words";
import { aiReviewWords } from "./review-words";

// A follow-up and its code task on the task page (2026-11-21; F-100/c6, ADR 0059 amended): what a
// review task reviews, why it waits for a runner and where it may run, and on the code task's page
// how its AI review is doing. Every word from `messages/en.json`.

type Task = RouterOutputs["tasks"]["get"];
export type AiReview = NonNullable<Task["aiReview"]>;

/**
 * Why a review waits, when a runner is why: where it may run and what holds it. `null` for a wait
 * the page words in its own block (a model, a key, a budget, an installation, services).
 */
export const followUpWaitWords = (reason: Reason, context: WaitContext): string | null => {
  const pools = t("review.followUp.waitsPools", { project: context.project });
  switch (reason.code) {
    case "follow-up-waits": {
      const values = { runner: reason.runner.name, project: context.project };
      switch (reason.personal) {
        case "busy":
          return t("review.followUp.waitsBusy", values);
        case "offline":
          return t("review.followUp.waitsOffline", values);
        case "outdated":
          return t("review.followUp.waitsOutdated", values);
        case "not-allowed":
          return t("review.followUp.waitsNotAllowed", values);
        default:
          return reason.personal satisfies never;
      }
    }
    case "no-runner-online":
      return pools;
    case "queued":
    case "pool-full":
    case "project-share-reached":
    case "no-runner-with-labels":
    case "size-too-large":
    case "needs-registry":
    case "needs-protocol":
    case "personal-runner-unavailable":
    case "offer-declined":
    case "offer-timed-out":
    case "agent-preparing":
    case "agent-missing":
      return `${pools} ${waitReasonText(reason, context)}`;
    // Milestone 12 (F-018): a review its starter's Claude subscription pays for waits for it.
    case "subscription-limit":
    case "subscription-unavailable":
      return waitReasonText(reason, context);
    case "no-model":
    case "provider-held":
    case "provider-cap":
    case "personal-runner-not-allowed":
    case "needs-services":
    case "needs-services-runner":
    case "no-provider-for-model":
    case "provider-not-allowed":
    case "budget-reached":
    case "model-unpriced":
    case "installation-not-linked":
      return null;
    default:
      return reason satisfies never;
  }
};

/**
 * Why a queued AI review waits, in its code task's line (the review loop's 2026-12-09 bug 9): the
 * budget, its model's provider or the project's setup hold it as they'd hold any task; anything
 * else is a runner it waits for.
 */
const aiReviewWaitingWords = (waits: AiReview["waits"]): string => {
  if (waits === null) return t("review.followUp.lineWaiting");
  switch (waits) {
    case "budget-reached":
    case "model-unpriced":
      return t("review.followUp.lineHeldBudget");
    case "no-model":
    case "provider-held":
    case "provider-cap":
    case "no-provider-for-model":
    case "provider-not-allowed":
      return t("review.followUp.lineWaitingModel");
    case "installation-not-linked":
    case "needs-services":
    case "needs-services-runner":
    case "needs-registry":
    case "personal-runner-not-allowed":
      return t("review.followUp.lineWaitingSetup");
    case "no-runner-online":
    case "personal-runner-unavailable":
    case "offer-declined":
    case "offer-timed-out":
    case "needs-protocol":
    case "no-runner-with-labels":
    case "size-too-large":
    case "project-share-reached":
    case "pool-full":
    case "queued":
    case "follow-up-waits":
    case "agent-preparing":
    case "agent-missing":
      return t("review.followUp.lineWaiting");
    case "subscription-limit":
    case "subscription-unavailable":
      return t("review.followUp.lineWaitingSubscription");
    default:
      return waits satisfies never;
  }
};

/** The line's state: the offer (no review yet), waiting, running, or the newest round's result. */
export type AiReviewLineState = "offer" | "waiting" | "running" | "result";

/**
 * The AI review's state on its code task's page: the offer before any review (2026-12-09,
 * app-targets/ai-review-optional: `No AI review of PR #483 yet.`), waiting (for a runner, or held
 * by the budget or its model), running, waiting for its driver, or its round's result. A round
 * posted is the result, whatever its review task does after (a member's message to it, answered in
 * a turn of its own): the stuck review (2026-11-23) said "running" for as long as that task ran.
 */
export const aiReviewLine = (review: AiReview): { readonly state: AiReviewLineState; readonly text: string } | null => {
  if (review.run?.state === "posted") {
    return { state: "result", text: aiReviewWords(true, [review.run]) ?? t("review.followUp.lineStopped") };
  }
  if (review.taskId === null || review.run === null) {
    const [only] = review.prs;
    if (only === undefined) return null;
    return { state: "offer", text: review.prs.length === 1 ? t("review.followUp.noReviewOne", { n: only }) : t("review.followUp.noReviewMany", { n: review.prs.length }) };
  }
  switch (review.state) {
    case "queued":
      return { state: "waiting", text: aiReviewWaitingWords(review.waits) };
    case "needs_you":
      // Crashed, or its session ended without its review: one click on its page carries it on.
      return { state: "waiting", text: t("review.followUp.lineNeedsYou") };
    case "preparing":
    case "running":
    case "awaiting_approval":
      return { state: "running", text: t("review.followUp.lineRunning") };
    case "in_review":
    case "merged":
    case "done":
    case "stopped":
    case null: {
      if (review.run.state === "running") return { state: "result", text: t("review.followUp.lineStopped") };
      return { state: "result", text: aiReviewWords(true, [review.run]) ?? t("review.followUp.lineStopped") };
    }
    default:
      return review.state satisfies never;
  }
};

/**
 * What follows the line's words (app-targets/ai-review-optional, "The copy"): who asked, while an
 * asked-for review waits or runs (`, asked by Sam Rivera`); the pushes since a round
 * (`1 push since`); and its button: Review with AI on the offer, Review again after a round.
 * Whether the button shows is the server's (`capabilities.requestReview`); none while a review
 * waits or runs.
 */
export const aiReviewLineTail = (
  review: AiReview,
  state: AiReviewLineState,
): { readonly asker: string | null; readonly since: string | null; readonly action: "review" | "again" | null } => {
  switch (state) {
    case "offer":
      return { asker: null, since: null, action: "review" };
    case "waiting":
    case "running":
      return { asker: review.askedBy === null ? null : t("review.followUp.askedBy", { name: review.askedBy.name }), since: null, action: null };
    case "result":
      return { asker: null, since: review.pushesSince > 0 ? plural(review.pushesSince, "review.followUp.pushesSince.one", "review.followUp.pushesSince.other") : null, action: "again" };
    default:
      return state satisfies never;
  }
};

/**
 * The button's tooltip: what a press starts, on which profile and model, and where the blocking
 * findings go (`Starts a read-only review of PR #483 on the Review profile, Claude Sonnet 5.5. It
 * posts its findings on GitHub, and the blocking ones go to OpenCode.`). In three parts, the
 * profile's name in 500 between them; `profile` `null` with no profile or model to name.
 */
export const aiReviewTip = (review: AiReview, agent: string): { readonly before: string; readonly profile: string | null; readonly after: string } => {
  const [only] = review.prs;
  const prs = review.prs.length === 1 && only !== undefined ? t("review.followUp.prOne", { n: only }) : t("review.followUp.prMany", { n: review.prs.length });
  if (review.profile?.model === null || review.profile === null) {
    return { before: t("review.followUp.tipPlain", { prs, agent }), profile: null, after: "" };
  }
  const [before = "", after = ""] = t("review.followUp.tip", { prs, model: review.profile.model, agent }).split("{profile}");
  return { before, profile: review.profile.name, after };
};

/**
 * Whether the line ends the code task's thread (rules 1 and 2): while the task is in review or
 * needs you. The offer only once CI on the head has finished and the agent rests (waiting for a
 * reviewer, or a person at a limit); while CI runs or the agent works, the line isn't drawn.
 */
export const aiReviewLineShown = (state: AiReviewLineState, task: { readonly state: string; readonly subState: string | null }): boolean => {
  const resting = (task.state === "in_review" && task.subState === "waiting_for_reviewer") || task.state === "needs_you";
  const inLoop = task.state === "in_review" || task.state === "needs_you";
  return state === "offer" ? resting : inLoop;
};
