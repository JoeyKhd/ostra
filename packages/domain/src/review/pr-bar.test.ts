import { memberIdSchema } from "@ostra/protocol";
import type { MemberId } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { prBarActionOf, prBarOf, prBarSteps, prBarStepRank } from "./pr-bar.ts";
import type { PrBarFacts, PrBarPrFacts, PrBarReviewer, PrBarStep } from "./pr-bar.ts";

// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/` rules 3, 4, 7 and 8): the pull request
// bar's step for each PR, the one furthest behind, and its one button. Pure.

const member = (n: number): MemberId => memberIdSchema.parse(`01900000-0000-7000-8000-00000000000${String(n)}`);
const sam = member(1);
const alex = member(2);
const priya = member(3);

const person = (memberId: MemberId, name: string, state: PrBarReviewer["state"] = "waiting"): PrBarReviewer => ({ kind: "person", memberId, name, login: name.toLowerCase().replace(" ", ""), teamSlug: null, state });
const team = (slug: string): PrBarReviewer => ({ kind: "team", memberId: null, name: null, login: null, teamSlug: slug, state: "waiting" });

const pr = (over: Partial<PrBarPrFacts> = {}): PrBarPrFacts => ({
  repoName: "calculator-web",
  number: 483,
  url: "https://github.com/acme/calculator-web/pull/483",
  state: "open",
  closedAt: null,
  checks: { state: "passed", failed: 0, firstFailed: null },
  reviewers: [],
  summary: null,
  ...over,
});

const facts = (over: Partial<PrBarFacts> = {}): PrBarFacts => ({
  viewer: sam,
  taskState: "in_review",
  drivers: new Set([sam]),
  aiReviewOn: false,
  aiReview: { state: "none", blocking: 0 },
  canAsk: true,
  prs: [pr()],
  ...over,
});

const stepOf = (over: Partial<PrBarFacts>): PrBarStep | undefined => prBarOf(facts(over))?.step;

describe("the pull request bar's state", () => {
  it("F-155/c1: there is no bar before the first PR", () => {
    expect(prBarOf(facts({ prs: [] }))).toBeNull();
  });

  it("F-155/c2: the headline says the step furthest behind: checks, then the AI review, then people, then the merge", () => {
    const waiting = pr({ reviewers: [person(alex, "Alex Kim")] });
    expect(stepOf({ prs: [{ ...waiting, checks: { state: "running", failed: 0, firstFailed: null } }], aiReview: { state: "running", blocking: 0 } })).toBe("checks-running");
    expect(stepOf({ prs: [waiting], aiReview: { state: "running", blocking: 0 } })).toBe("ai-review-running");
    expect(stepOf({ prs: [waiting], aiReview: { state: "awaiting_human", blocking: 1 } })).toBe("ai-review-needs-you");
    expect(stepOf({ prs: [waiting], aiReview: { state: "fixing", blocking: 1 } })).toBe("ai-review-fixing");
    expect(stepOf({ prs: [waiting], aiReview: { state: "completed", blocking: 0 } })).toBe("waiting-person");
    expect(stepOf({ prs: [waiting], aiReview: { state: "waiting", blocking: 0 } })).toBe("ai-review-waiting");
    expect(stepOf({ prs: [waiting], aiReview: { state: "done", blocking: 0 } })).toBe("waiting-person");
    expect(stepOf({ prs: [pr({ reviewers: [person(alex, "Alex Kim", "approved")] })] })).toBe("approved");
    expect(stepOf({ prs: [pr({ state: "merged", closedAt: 1 })] })).toBe("merged");
    // With several PRs, the one furthest behind.
    const bar = prBarOf(facts({ prs: [pr({ reviewers: [person(alex, "Alex Kim", "approved")] }), pr({ repoName: "calculator-api", number: 96, reviewers: [person(priya, "Priya Shah")] })] }));
    expect(bar?.step).toBe("waiting-person");
    expect(bar?.lead).toBe(1);
    expect(bar?.prs.map((one) => one.step)).toEqual(["approved", "waiting-person"]);
    // Every step has a rank, in the rule's order.
    expect(prBarSteps.map(prBarStepRank).every((rank) => rank >= 0 && rank <= 4)).toBe(true);
  });

  it("F-155/c2: a failed check while the agent fixes it, after its tries, and the changes a person asked for while it works", () => {
    const failed = pr({ checks: { state: "failed", failed: 1, firstFailed: "test (ubuntu)" } });
    expect(stepOf({ prs: [failed], taskState: "running" })).toBe("checks-fixing");
    expect(stepOf({ prs: [failed], taskState: "needs_you" })).toBe("checks-stuck");
    const asked = pr({ reviewers: [person(alex, "Alex Kim", "changes_requested")] });
    const working = prBarOf(facts({ prs: [asked], taskState: "running" }));
    expect(working?.step).toBe("changes-asked");
    expect(working?.prs[0]?.who?.name).toBe("Alex Kim");
    // Once the agent rests, it waits for them again.
    expect(stepOf({ prs: [asked], taskState: "in_review" })).toBe("waiting-person");
    // The AI review's blocking findings, while the agent fixes them.
    expect(stepOf({ prs: [pr({ reviewers: [person(alex, "Alex Kim")] })], aiReview: { state: "done", blocking: 2 }, taskState: "running" })).toBe("ai-review-fixing");
  });

  it("F-155/c2: who it waits for: one person, a team, several, or the viewer", () => {
    expect(prBarOf(facts({ prs: [pr({ reviewers: [person(alex, "Alex Kim"), person(priya, "Priya Shah", "approved")] })] }))?.prs[0]).toMatchObject({ step: "waiting-person", who: { name: "Alex Kim" }, approvals: { count: 1, of: 2 } });
    expect(stepOf({ prs: [pr({ reviewers: [team("frontend")] })] })).toBe("waiting-team");
    expect(prBarOf(facts({ prs: [pr({ reviewers: [person(alex, "Alex Kim"), person(priya, "Priya Shah")] })] }))?.prs[0]).toMatchObject({ step: "waiting-people", waiting: 2 });
    expect(stepOf({ viewer: alex, prs: [pr({ reviewers: [person(alex, "Alex Kim"), person(priya, "Priya Shah")] })] })).toBe("waiting-you");
  });

  it("F-155/c4: Approvals count the branch rule's required approvals when it sets them, otherwise the people asked", () => {
    const reviewers = [person(alex, "Alex Kim", "approved")];
    expect(prBarOf(facts({ prs: [pr({ reviewers })] }))?.prs[0]?.approvals).toEqual({ count: 1, of: 1 });
    const ruled = prBarOf(facts({ prs: [pr({ reviewers, summary: { decision: "review_required", merge: "blocked", requiredApprovals: 2, unresolvedThreads: 0 } })] }));
    expect(ruled?.prs[0]?.approvals).toEqual({ count: 1, of: 2 });
    expect(ruled?.step).toBe("nobody-asked");
  });

  it("F-155/c3: one button per state: Ask for a review, Review, Merge, See why, else Open", () => {
    expect(prBarOf(facts())?.action).toBe("ask");
    expect(prBarOf(facts({ canAsk: false }))?.action).toBe("open");
    expect(prBarOf(facts({ viewer: alex, prs: [pr({ reviewers: [person(alex, "Alex Kim")] })] }))?.action).toBe("review");
    expect(prBarOf(facts({ prs: [pr({ reviewers: [person(alex, "Alex Kim", "approved")] })] }))?.action).toBe("merge");
    const blocked = prBarOf(facts({ prs: [pr({ reviewers: [person(alex, "Alex Kim", "approved")], summary: { decision: "approved", merge: "conflicts", requiredApprovals: null, unresolvedThreads: 0 } })] }));
    expect(blocked).toMatchObject({ step: "blocked", action: "see-why" });
    for (const step of ["checks-running", "waiting-person", "merged", "closed", "driver-only"] as const) {
      expect(prBarActionOf(step, true)).toBe("open");
    }
  });

  it("F-155/c6: when the only approval is the driver's own, it needs an approval from someone else", () => {
    const bar = prBarOf(facts({ prs: [pr({ reviewers: [person(sam, "Sam Rivera", "approved")] })] }));
    expect(bar?.step).toBe("driver-only");
    expect(bar?.prs[0]?.driverApprovals).toEqual([sam]);
    expect(bar?.prs[0]?.approvals.count).toBe(0);
  });

  it("F-155/c4: the AI reviewer's row shows only when automatic review is on or a review ran", () => {
    expect(prBarOf(facts())?.aiRow).toBe(false);
    expect(prBarOf(facts({ aiReviewOn: true }))?.aiRow).toBe(true);
    expect(prBarOf(facts({ aiReview: { state: "done", blocking: 0 } }))?.aiRow).toBe(true);
  });
});
