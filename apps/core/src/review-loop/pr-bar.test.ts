import { randomUUID } from "node:crypto";

import { askForReview, postgresChangeNotices, refreshReviewSummary, reviewerChoices } from "@ostra/domain";
import type { MemberScope } from "@ostra/domain";
import { memberIdSchema, organizationIdSchema, taskEventSchema } from "@ostra/protocol";
import type { MemberId, TaskId } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { recorded, seedTaskInCi, startLoopHarness } from "../testing/review-loop.ts";
import type { LoopHarness, LoopPr, LoopTask } from "../testing/review-loop.ts";

// F-155 and F-156 (2026-12-10, `brand/app-targets/task-review-simpler/`), against Postgres and the
// fake code host: Ask for a review asks a member of the project on the PR through the code host and
// keeps them as a requested reviewer; the PR's review summary is read on `review.evaluate` and kept
// on its row; an approval on the code host is one `pr.reviewed`, the thread's history line.

let h: LoopHarness;

beforeAll(async () => {
  h = await startLoopHarness();
  // The verified links (F-119): the admin is `alice` (1001), the insider is `bob` (1002). The
  // driver, `a.member`, isn't linked.
  await h.db.user.update({ where: { id: h.fixture.a.admin.userId }, data: { githubUserId: "1001", githubLogin: "alice" } });
  await h.db.user.update({ where: { id: h.fixture.a.insider.userId }, data: { githubUserId: "1002", githubLogin: "bob" } });
  await h.db.project.update({ where: { id: h.world.projectId }, data: { aiReview: false } });
});

afterAll(async () => {
  await h.stop();
});

beforeEach(() => {
  h.jobs.jobs.length = 0;
  h.records.length = 0;
});

const scopeOf = (memberId: string, role: "admin" | "member" = "member"): MemberScope => ({
  organizationId: h.world.organizationId,
  memberId: memberIdSchema.parse(memberId),
  role,
  projectRoles: new Map(),
});

const deps = () => ({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore }, logger: h.logger });

const ask = (scope: MemberScope, taskId: TaskId, taskRepoId: string, memberId: string) => askForReview(deps(), scope, { taskId, taskRepoId, memberId: memberIdSchema.parse(memberId) });

const firstPr = (task: LoopTask): LoopPr => {
  const pr = task.prs[0];
  if (pr === undefined) throw new Error("the task has no PR");
  return pr;
};

const admin = (): MemberId => memberIdSchema.parse(h.fixture.a.admin.id);
const insider = (): MemberId => memberIdSchema.parse(h.fixture.a.insider.id);

describe("F-156: Ask for a review", () => {
  it("F-156/c1: lists the project's members who linked GitHub, by name and login, without the driver", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    const choices = await reviewerChoices(h.db, scopeOf(h.fixture.a.member.id), { taskId: task.taskId, taskRepoId: pr.taskRepoId });
    expect(choices?.map((choice) => choice.login).sort()).toEqual(["alice", "bob"]);
    expect(choices?.some((choice) => choice.memberId === h.fixture.a.member.id)).toBe(false);
    expect(choices?.every((choice) => !choice.asked)).toBe(true);
    // Another organization's member can't open the task.
    expect(await reviewerChoices(h.db, { ...scopeOf(h.fixture.b.admin.id, "admin"), organizationId: organizationIdSchema.parse(h.fixture.b.organization.id) }, { taskId: task.taskId, taskRepoId: pr.taskRepoId })).toBeNull();
  });

  it("F-156/c2: asks the member on the PR through the code host, and keeps them as a requested reviewer at once", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    h.codeHost.ci.setUser("bob", "1002");
    const before = h.codeHost.reviewerAsks.length;
    expect(await ask(scopeOf(h.fixture.a.member.id), task.taskId, pr.taskRepoId, insider())).toEqual({ ok: true, memberId: insider() });
    expect(h.codeHost.reviewerAsks.slice(before)).toEqual([{ repo: pr.repo, number: pr.number, logins: ["bob"] }]);
    expect(h.codeHost.ci.requestedReviewers(pr.repo, pr.number).users.map((user) => user.login)).toContain("bob");
    expect(await h.db.taskReviewer.findFirst({ where: { taskRepoId: pr.taskRepoId, githubUserId: "1002" }, select: { memberId: true, source: true, lastReviewState: true } })).toEqual({
      memberId: insider(),
      source: "requested",
      lastReviewState: null,
    });
    expect(recorded(h, "reviewers.refresh")).toHaveLength(1);
    const choices = await reviewerChoices(h.db, scopeOf(h.fixture.a.member.id), { taskId: task.taskId, taskRepoId: pr.taskRepoId });
    expect(choices?.find((choice) => choice.login === "bob")?.asked).toBe(true);
  });

  it("F-156/c3: a reviewer the code host refuses comes back with its reason, and nothing is kept", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    h.codeHost.ci.setUser("alice", "1001", "not-collaborator");
    expect(await ask(scopeOf(h.fixture.a.member.id), task.taskId, pr.taskRepoId, admin())).toMatchObject({ ok: false, error: "refused", refusal: "not-collaborator" });
    expect(await h.db.taskReviewer.findFirst({ where: { taskRepoId: pr.taskRepoId, githubUserId: "1001" } })).toBeNull();
    expect(recorded(h, "reviewers.refresh")).toEqual([]);
  });

  it("F-156/c4: the driver, a member outside the organization, a repo with no open PR and a member who can't open the task are refused, asking nobody", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    const before = h.codeHost.reviewerAsks.length;
    const member = scopeOf(h.fixture.a.member.id);
    expect(await ask(member, task.taskId, pr.taskRepoId, h.fixture.a.member.id)).toMatchObject({ ok: false, error: "is-driver" });
    expect(await ask(member, task.taskId, pr.taskRepoId, h.fixture.b.admin.id)).toMatchObject({ ok: false, error: "not-eligible" });
    expect(await ask(member, task.taskId, randomUUID(), insider())).toMatchObject({ ok: false, error: "not-open" });
    const stranger = { ...scopeOf(h.fixture.b.admin.id, "admin"), organizationId: organizationIdSchema.parse(h.fixture.b.organization.id) };
    expect(await ask(stranger, task.taskId, pr.taskRepoId, insider())).toMatchObject({ ok: false, error: "not-found" });
    expect(h.codeHost.reviewerAsks.length).toBe(before);
  });
});

describe("F-155: the pull request bar's reads", () => {
  it("F-155/c11: the review summary is read on review.evaluate and kept on the PR; a failed read keeps what it knew", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    h.codeHost.ci.setReviewSummary(pr.repo, pr.number, { decision: "review_required", merge: "blocked", requiredApprovals: 2, unresolvedThreads: 1 });
    h.jobs.record("review.evaluate", { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, prNumber: pr.number, headSha: pr.head });
    await h.drain(["review.evaluate"]);
    const read = () =>
      h.db.taskPullRequest.findFirstOrThrow({ where: { taskRepoId: pr.taskRepoId, number: pr.number }, select: { reviewDecision: true, mergeState: true, requiredApprovals: true, unresolvedThreads: true } });
    expect(await read()).toEqual({ reviewDecision: "review_required", mergeState: "blocked", requiredApprovals: 2, unresolvedThreads: 1 });
    h.codeHost.ci.setReviewSummary(pr.repo, pr.number, { decision: "approved", merge: "clean", requiredApprovals: 2, unresolvedThreads: 0 });
    h.codeHost.failReviewSummaries = 1;
    expect(await refreshReviewSummary({ ...deps(), clock: h.clock }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, prNumber: pr.number })).toBe("failed");
    expect(await read()).toEqual({ reviewDecision: "review_required", mergeState: "blocked", requiredApprovals: 2, unresolvedThreads: 1 });
    expect(await refreshReviewSummary({ ...deps(), clock: h.clock }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, prNumber: pr.number })).toBe("refreshed");
    expect(await read()).toEqual({ reviewDecision: "approved", mergeState: "clean", requiredApprovals: 2, unresolvedThreads: 0 });
  });

  it("F-155/c8: an approval on the code host is one pr.reviewed for the thread, and a second read writes none", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    h.codeHost.reviewsAndChecks.addReview(pr.repo, pr.number, { userId: "1002", login: "bob", isBot: false, state: "approved", commitId: pr.head, submittedAt: h.clock.now() });
    const evaluate = async () => {
      h.jobs.record("review.evaluate", { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, prNumber: pr.number, headSha: pr.head });
      await h.drain(["review.evaluate"]);
    };
    await evaluate();
    await evaluate();
    const reviewed = (await h.db.event.findMany({ where: { taskId: task.taskId, kind: "pr.reviewed" }, orderBy: { seq: "asc" } })).map((row) => taskEventSchema.parse(row.payload));
    expect(reviewed).toEqual([{ kind: "pr.reviewed", repoId: pr.repoId, prNumber: pr.number, memberId: insider(), login: "bob", state: "approved" }]);
  });
});
