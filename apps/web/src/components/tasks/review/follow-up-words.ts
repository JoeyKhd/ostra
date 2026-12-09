import { t } from "@/lib/messages";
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
      return `${pools} ${waitReasonText(reason, context)}`;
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
      return t("review.followUp.lineWaiting");
    default:
      return waits satisfies never;
  }
};

/**
 * The AI review's state on its code task's page: waiting (for a runner, or held by the budget or
 * its model), running, waiting for its driver, or its round's result. A round posted is the
 * result, whatever its review task does after (a member's message to it, answered in a turn of its
 * own): the stuck review (2026-11-23) said "running" for as long as that task ran.
 */
export const aiReviewLine = (review: AiReview): { readonly state: "waiting" | "running" | "result"; readonly text: string } | null => {
  if (review.run?.state === "posted") {
    return { state: "result", text: aiReviewWords(true, [review.run]) ?? t("review.followUp.lineStopped") };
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
    case "stopped": {
      if (review.run === null) return null;
      if (review.run.state === "running") return { state: "result", text: t("review.followUp.lineStopped") };
      return { state: "result", text: aiReviewWords(true, [review.run]) ?? t("review.followUp.lineStopped") };
    }
    default:
      return review.state satisfies never;
  }
};
