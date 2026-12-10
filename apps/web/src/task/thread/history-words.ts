import { plural, t } from "@/lib/messages";

// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`, "The thread's history lines"): the
// words of the history lines the pull request's reviews add to a code task's thread.

/** A code task's AI review (F-100/c6, replaced): `AI review: nothing to fix, 1 suggestion`, `AI review: 2 to fix`. */
export const aiReviewHistoryText = (blocking: number, nits: number): string => {
  if (blocking > 0) return t("task.system.aiReview.blocking", { n: blocking });
  return nits === 0 ? t("task.system.aiReview.clean") : plural(nits, "task.system.aiReview.nits.one", "task.system.aiReview.nits.other");
};
