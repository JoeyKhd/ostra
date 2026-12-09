import { describe, expect, it } from "vitest";

import { dispatchWaitSchema } from "@ostra/domain";
import { memberIdSchema, poolIdSchema, taskIdSchema } from "@ostra/protocol";

import { t } from "@/lib/messages";
import { reviewStatusWords } from "@/task/thread/words";

import { headingOf, reviewedOf } from "../task-heading";
import type { Reason, WaitContext } from "../task-waiting-words";
import { aiReviewLine, aiReviewLineShown, aiReviewLineTail, aiReviewTip, followUpWaitWords } from "./follow-up-words";
import type { AiReview } from "./follow-up-words";

// F-100/c6 (2026-11-21, ADR 0059 amended): what a waiting review says, and how its code task's
// page names the AI review's state. The maintainer saw a review queued for 45 minutes that said
// only "No runner of test1's pools is online with a free slot", and nothing on its code task.

const pool = poolIdSchema.parse("01900000-0000-7000-8000-000000000001");
const context: WaitContext = { project: "test1", poolNames: [], poolName: (poolId) => (poolId === pool ? "default" : ""), personal: null };
const reason = (value: object): Reason => dispatchWaitSchema.parse(value);
const runner = { id: "01900000-0000-7000-8000-0000000000aa", name: "santi-laptop" };
const reviewTaskId = taskIdSchema.parse("01a1f173-8696-70be-a85a-8522396470aa");
/** What 2026-12-09 added to the view (F-100/c7), as a code task with one open PR and an automatic review has it. */
const extras = { prs: [483], askedBy: null, pushesSince: 0, profile: { name: "Review", model: "Claude Sonnet 5.5" } } as const;

describe("a follow-up's words (F-100/c6)", () => {
  it("F-100/c6: a waiting review says where it may run and why none can take it now", () => {
    const waits = (personal: string) => followUpWaitWords(reason({ code: "follow-up-waits", runner, personal }), context);
    expect(waits("busy")).toBe("AI review runs on santi-laptop, the runner its code task ran on, or on one of test1's pools; none is free right now.");
    expect(waits("offline")).toBe("AI review runs on santi-laptop, the runner its code task ran on, or on one of test1's pools. santi-laptop is offline, and no pool runner is free.");
    expect(waits("outdated")).toBe("AI review runs on santi-laptop, the runner its code task ran on, or on one of test1's pools. santi-laptop needs an update to run reviews, and no pool runner is free.");
    expect(waits("not-allowed")).toBe("AI review runs on one of test1's pools: its model provider isn't allowed on personal runners, so it can't use santi-laptop. None is free right now.");
    // With no runner of its member's to use, the pools alone, with their own reason when it says more.
    expect(followUpWaitWords(reason({ code: "no-runner-online" }), context)).toBe("AI review runs on one of test1's pools; none is free right now.");
    expect(followUpWaitWords(reason({ code: "pool-full", poolId: pool }), context)).toBe("AI review runs on one of test1's pools; none is free right now. default is at its cap of boxes.");
    // A wait that isn't for a runner keeps the page's own block.
    expect(followUpWaitWords(reason({ code: "budget-reached", scope: "project" }), context)).toBeNull();
    expect(followUpWaitWords(reason({ code: "no-model" }), context)).toBeNull();
  });

  it("F-100/c6: a review names its PR, and its round's result once it has one", () => {
    // Milestone 10 (ticket 15, F-151/c7): in its key line, title and top bar, and on its status line.
    const codeTaskId = taskIdSchema.parse("01a1f173-8696-70be-a85a-8522396470ab");
    const pr = { repo: "fake-org/test1", number: 14, url: "https://github.com/fake-org/test1/pull/14" };
    const waiting = { kind: "review" as const, key: "396470aa", title: "Review: Add a simple index.html", source: "prompt" as const, ticket: null, review: null, reviewOf: { taskId: codeTaskId, key: "396470ab", title: "Add a simple index.html", prs: [pr], run: null } };
    expect(headingOf(waiting)).toEqual({ key: "396470ab", source: "AI review", title: "Review of PR #14", crumb: "Review of PR #14" });
    expect(reviewedOf(waiting)).toEqual({ codeTask: { id: codeTaskId, key: "396470ab", title: "Add a simple index.html" }, prNumber: 14, prs: [{ number: 14, href: pr.url, repo: "fake-org/test1" }] });
    expect(reviewStatusWords({ round: 1, limit: 3, state: "running", blocking: 0, nits: 0 }, t)).toBe("round 1 of 3");
    expect(reviewStatusWords({ round: 2, limit: 3, state: "posted", blocking: 0, nits: 3 }, t)).toBe("round 2 of 3: nothing blocking, 3 nits");
    expect(reviewStatusWords({ round: 1, limit: 3, state: "posted", blocking: 2, nits: 0 }, t)).toBe("round 1 of 3: 2 blocking, no nits");
  });

  it("F-100/c6: the code task's page says its AI review is waiting for a runner, running, or how its round went", () => {
    const review = (state: AiReview["state"], run: AiReview["run"] = { round: 1, state: "running", blocking: 0, nits: 0 }): AiReview => ({ taskId: reviewTaskId, state, run, waits: null, ...extras });
    expect(aiReviewLine(review("queued"))).toEqual({ state: "waiting", text: "AI review: waiting for a runner" });
    expect(aiReviewLine(review("preparing"))).toEqual({ state: "running", text: "AI review: running" });
    expect(aiReviewLine(review("running"))).toEqual({ state: "running", text: "AI review: running" });
    expect(aiReviewLine(review("done", { round: 2, state: "posted", blocking: 0, nits: 1 }))).toEqual({ state: "result", text: "AI review round 2: nothing blocking" });
    expect(aiReviewLine(review("done", { round: 1, state: "posted", blocking: 1, nits: 0 }))).toEqual({ state: "result", text: "AI review round 1: 1 blocking" });
    expect(aiReviewLine(review("stopped"))).toEqual({ state: "result", text: "AI review: stopped" });
    // A review task that ended before any run (2026-12-09): the line offers one again while a PR is open, and says nothing without one.
    expect(aiReviewLine(review("stopped", null))).toEqual({ state: "offer", text: "No AI review of PR #483 yet." });
    expect(aiReviewLine({ ...review("stopped", null), prs: [] })).toBeNull();
  });

  it("F-100/c6: a queued AI review says what holds it: the budget, its model's provider or the project's setup, else a runner", () => {
    // The review loop's fixes (2026-12-09, bug 9): a review the budget held read "waiting for a runner".
    const queued = (waits: AiReview["waits"]): AiReview => ({ taskId: reviewTaskId, state: "queued", run: { round: 1, state: "running", blocking: 0, nits: 0 }, waits, ...extras });
    expect(aiReviewLine(queued("budget-reached"))).toEqual({ state: "waiting", text: "AI review: held by the budget" });
    expect(aiReviewLine(queued("model-unpriced"))).toEqual({ state: "waiting", text: "AI review: held by the budget" });
    expect(aiReviewLine(queued("provider-held"))).toEqual({ state: "waiting", text: "AI review: waiting for its model's provider" });
    expect(aiReviewLine(queued("installation-not-linked"))).toEqual({ state: "waiting", text: "AI review: waiting for the project's setup" });
    expect(aiReviewLine(queued("pool-full"))).toEqual({ state: "waiting", text: "AI review: waiting for a runner" });
    expect(aiReviewLine(queued(null))).toEqual({ state: "waiting", text: "AI review: waiting for a runner" });
  });

  it("F-100/c6: a posted round is the AI review's result while a member talks to its review task, and a review that needs its driver says so, never running", () => {
    // The stuck review (2026-11-23): a member's message reopened a review whose round had posted,
    // and its code task said "AI review: running" for as long as that task ran.
    const posted = { round: 1, state: "posted", blocking: 0, nits: 1 } as const;
    for (const state of ["queued", "preparing", "running", "needs_you", "done", "stopped"] as const) {
      expect(aiReviewLine({ taskId: reviewTaskId, state, run: posted, waits: null, ...extras })).toEqual({ state: "result", text: "AI review round 1: nothing blocking" });
    }
    // Crashed, or its session ended without its review: it waits for its driver's one click.
    expect(aiReviewLine({ taskId: reviewTaskId, state: "needs_you", run: { round: 1, state: "running", blocking: 0, nits: 0 }, waits: null, ...extras })).toEqual({ state: "waiting", text: "AI review: needs you" });
  });

  it("F-100/c7: before any review the line offers one, and while a member's review waits or runs it names who asked", () => {
    // 2026-12-09 (app-targets/ai-review-optional, "The copy"): automatic review is off by default.
    const offer: AiReview = { taskId: null, state: null, run: null, waits: null, ...extras };
    expect(aiReviewLine(offer)).toEqual({ state: "offer", text: "No AI review of PR #483 yet." });
    expect(aiReviewLine({ ...offer, prs: [483, 12] })).toEqual({ state: "offer", text: "No AI review of 2 PRs yet." });
    expect(aiReviewLine({ ...offer, prs: [] })).toBeNull();
    expect(aiReviewLineTail(offer, "offer")).toEqual({ asker: null, since: null, action: "review" });
    const asked: AiReview = { taskId: reviewTaskId, state: "queued", run: { round: 1, state: "running", blocking: 0, nits: 0 }, waits: null, ...extras, askedBy: { memberId: memberIdSchema.parse("01900000-0000-7000-8000-0000000000bb"), name: "Sam Rivera" } };
    expect(aiReviewLine(asked)).toEqual({ state: "waiting", text: "AI review: waiting for a runner" });
    expect(aiReviewLineTail(asked, "waiting")).toEqual({ asker: ", asked by Sam Rivera", since: null, action: null });
    expect(aiReviewLineTail({ ...asked, state: "running" }, "running")).toMatchObject({ asker: ", asked by Sam Rivera", action: null });
  });

  it("F-100/c7: after a round the line counts the pushes since and asks again; the button says what it starts", () => {
    const posted: AiReview = { taskId: reviewTaskId, state: "done", run: { round: 1, state: "posted", blocking: 1, nits: 0 }, waits: null, ...extras, pushesSince: 1 };
    expect(aiReviewLine(posted)).toEqual({ state: "result", text: "AI review round 1: 1 blocking" });
    expect(aiReviewLineTail(posted, "result")).toEqual({ asker: null, since: "1 push since", action: "again" });
    expect(aiReviewLineTail({ ...posted, pushesSince: 3 }, "result")).toMatchObject({ since: "3 pushes since" });
    expect(aiReviewLineTail({ ...posted, pushesSince: 0 }, "result")).toMatchObject({ since: null });
    expect(aiReviewTip(posted, "OpenCode")).toEqual({
      before: "Starts a read-only review of PR #483 on the ",
      profile: "Review",
      after: " profile, Claude Sonnet 5.5. It posts its findings on GitHub, and the blocking ones go to OpenCode.",
    });
    expect(aiReviewTip({ ...posted, prs: [483, 12], profile: null }, "OpenCode")).toEqual({ before: "Starts a read-only review of 2 PRs. It posts its findings on GitHub, and the blocking ones go to OpenCode.", profile: null, after: "" });
  });

  it("F-100/c7: the offer shows once CI has finished and the agent rests, never while CI runs; the rest while the task is in review or needs you", () => {
    expect(aiReviewLineShown("offer", { state: "in_review", subState: "waiting_for_reviewer" })).toBe(true);
    expect(aiReviewLineShown("offer", { state: "needs_you", subState: null })).toBe(true);
    expect(aiReviewLineShown("offer", { state: "in_review", subState: "ci_running" })).toBe(false);
    expect(aiReviewLineShown("offer", { state: "in_review", subState: "fixing_findings" })).toBe(false);
    expect(aiReviewLineShown("result", { state: "in_review", subState: "ci_running" })).toBe(true);
    expect(aiReviewLineShown("running", { state: "merged", subState: null })).toBe(false);
  });

  it("F-100/c7: a review a member asked for names its round without a limit", () => {
    expect(reviewStatusWords({ round: 2, limit: null, state: "running", blocking: 0, nits: 0 }, t)).toBe("round 2");
    expect(reviewStatusWords({ round: 2, limit: null, state: "posted", blocking: 0, nits: 1 }, t)).toBe("round 2: nothing blocking, 1 nit");
  });
});
