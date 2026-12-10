import { taskIdSchema } from "@ostra/protocol";
import type { OrganizationId, ProjectId, RepoId } from "@ostra/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createApiHarness, seedConnectionAndModel, seedProject, seedTask } from "../testing/index.ts";
import type { ApiHarness, SeededTask } from "../testing/index.ts";
import type { AiReviewView } from "./task-follow-up.ts";
import { prBarAiReviewOf } from "./task-pr-bar.ts";

// F-155 and F-156 (2026-12-10, `brand/app-targets/task-review-simpler/`): what the pull request bar
// reads from `tasks.get` through the real router: the bar's state with its reviewers by member
// name, the member's two remembered disclosures, and whether Ask for a review is offered, which
// follows the code host's optional `requestReviewers` capability.

let harness: ApiHarness;
let projectId: ProjectId;
let repoId: RepoId;

const orgA = (): OrganizationId => harness.fixture.a.organization.id;
const HEAD = "4be21c0aa1b2c3d4e5f60718293a4b5c6d7e8f90";

beforeAll(async () => {
  harness = await createApiHarness();
  const world = await seedConnectionAndModel(harness);
  ({ projectId, repoId } = await seedProject(harness, world, "pr-bar"));
});

afterAll(async () => {
  await harness.dispose();
});

afterEach(() => {
  harness.fakes.codeHost.capabilities = { ...harness.fakes.codeHost.capabilities, requestReviewers: false };
});

/** A code task in review, driven by `a.member`, with its PR on `HEAD` whose checks passed. */
const seedWithPr = async (): Promise<{ readonly task: SeededTask; readonly taskRepoId: string }> => {
  const member = harness.fixture.a.member.id;
  const task = await seedTask(harness, { organizationId: orgA(), projectId, title: "Add a history panel", state: "in_review", driverMemberId: member, creatorMemberId: member, sessionState: "idle" });
  const db = harness.test.db;
  await db.taskCoAuthor.create({ data: { organizationId: orgA(), projectId, taskId: task.taskId, memberId: member, name: "Sam Rivera", email: "sam@example.com" } });
  const repo = await db.taskRepo.create({
    data: { organizationId: orgA(), projectId, taskId: task.taskId, repoId, branchName: `ostra/calc-${task.taskId.slice(-8)}`, baseBranch: "main", headSha: HEAD, prNumber: 483, prUrl: "https://github.example/acme/calculator-web/pull/483", state: "pr_open" },
  });
  await db.taskPullRequest.create({ data: { organizationId: orgA(), projectId, taskRepoId: repo.id, number: 483, url: "https://github.example/acme/calculator-web/pull/483", branchName: repo.branchName } });
  await db.ciRun.create({ data: { organizationId: orgA(), projectId, taskRepoId: repo.id, headSha: HEAD, state: "passed", checks: [{ name: "test", conclusion: "success", externalId: "1" }] } });
  return { task, taskRepoId: repo.id };
};

describe("the pull request bar on tasks.get", () => {
  it("F-155/c1: a code task has no bar before its first PR, and one once it has one", async () => {
    const member = await harness.as(harness.fixture.a.member);
    const bare = await seedTask(harness, { organizationId: orgA(), projectId, state: "running", driverMemberId: harness.fixture.a.member.id, creatorMemberId: harness.fixture.a.member.id });
    expect((await member.tasks.get({ taskId: bare.taskId })).prBar).toBeNull();
    const { task } = await seedWithPr();
    const bar = (await member.tasks.get({ taskId: task.taskId })).prBar;
    expect(bar).toMatchObject({ step: "nobody-asked", lead: 0, prs: [{ number: 483, state: "open", checks: { state: "passed" } }] });
    expect(bar?.prs[0]?.repoName.length).toBeGreaterThan(0);
  });

  it("F-155/c4: the reviewers come from the task's reviewers, by member name, a team as one row, an unlinked person by login", async () => {
    const { task, taskRepoId } = await seedWithPr();
    const db = harness.test.db;
    const base = { organizationId: orgA(), projectId, taskRepoId };
    await db.taskReviewer.create({ data: { ...base, githubUserId: "2001", login: "alexk", memberId: harness.fixture.a.admin.id, source: "requested" } });
    await db.taskReviewer.create({ data: { ...base, githubUserId: "2002", login: "priya", memberId: harness.fixture.a.insider.id, source: "requested", lastReviewState: "approved" } });
    await db.taskReviewer.create({ data: { ...base, githubUserId: "2003", login: "mchen", source: "codeowners" } });
    await db.taskReviewer.create({ data: { ...base, teamSlug: "frontend", source: "team" } });
    const bar = (await (await harness.as(harness.fixture.a.member)).tasks.get({ taskId: task.taskId })).prBar;
    const admin = await db.member.findUniqueOrThrow({ where: { id: harness.fixture.a.admin.id }, select: { user: { select: { name: true } } } });
    expect(bar?.prs[0]?.reviewers).toEqual(
      expect.arrayContaining([
        { kind: "person", memberId: harness.fixture.a.admin.id, name: admin.user.name, login: "alexk", teamSlug: null, state: "waiting" },
        expect.objectContaining({ kind: "person", memberId: harness.fixture.a.insider.id, login: "priya", state: "approved" }),
        { kind: "person", memberId: null, name: null, login: "mchen", teamSlug: null, state: "waiting" },
        { kind: "team", memberId: null, name: null, login: null, teamSlug: "frontend", state: "waiting" },
      ]),
    );
    expect(bar).toMatchObject({ step: "waiting-people", prs: [{ approvals: { count: 1, of: 4 }, waiting: 3 }] });
    // The admin, asked, sees it's their turn, and the button is Review on GitHub.
    expect((await (await harness.as(harness.fixture.a.admin)).tasks.get({ taskId: task.taskId })).prBar).toMatchObject({ step: "waiting-you", action: "review" });
  });

  it("F-155/c5: the summary and Details start closed for each member and stay as they set them", async () => {
    const { task } = await seedWithPr();
    const member = await harness.as(harness.fixture.a.member);
    const admin = await harness.as(harness.fixture.a.admin);
    expect((await member.tasks.get({ taskId: task.taskId })).prefs).toEqual({ prSummaryOpen: false, taskDetailsOpen: false });
    expect(await member.me.setTaskPagePrefs({ prSummaryOpen: true })).toEqual({ prSummaryOpen: true, taskDetailsOpen: false });
    expect(await member.me.setTaskPagePrefs({ taskDetailsOpen: true })).toEqual({ prSummaryOpen: true, taskDetailsOpen: true });
    expect((await member.tasks.get({ taskId: task.taskId })).prefs).toEqual({ prSummaryOpen: true, taskDetailsOpen: true });
    expect((await admin.tasks.get({ taskId: task.taskId })).prefs).toEqual({ prSummaryOpen: false, taskDetailsOpen: false });
    await member.me.setTaskPagePrefs({ prSummaryOpen: false, taskDetailsOpen: false });
  });

  it("F-156/c5: Ask for a review is offered only where the code host asks for ostra", async () => {
    const { task, taskRepoId } = await seedWithPr();
    const member = await harness.as(harness.fixture.a.member);
    const without = await member.tasks.get({ taskId: task.taskId });
    expect(without.capabilities.askForReview).toBe(false);
    expect(without.prBar).toMatchObject({ step: "nobody-asked", action: "open", canAsk: false });
    await expect(member.tasks.askForReview({ taskId: task.taskId, taskRepoId, memberId: harness.fixture.a.admin.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    harness.fakes.codeHost.capabilities = { ...harness.fakes.codeHost.capabilities, requestReviewers: true };
    const withIt = await member.tasks.get({ taskId: task.taskId });
    expect(withIt.capabilities.askForReview).toBe(true);
    expect(withIt.prBar).toMatchObject({ step: "nobody-asked", action: "ask", canAsk: true, taskRepoIds: [taskRepoId] });
  });

  it("F-156/c4: another organization's member can't list or ask reviewers on the task", async () => {
    const { task, taskRepoId } = await seedWithPr();
    const stranger = await harness.as(harness.fixture.b.admin);
    await expect(stranger.tasks.reviewerChoices({ taskId: task.taskId, taskRepoId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(stranger.tasks.askForReview({ taskId: task.taskId, taskRepoId, memberId: harness.fixture.a.admin.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the AI review as the bar reads it", () => {
  const view = (state: AiReviewView["state"], run: AiReviewView["run"]): AiReviewView => ({
    taskId: taskIdSchema.parse("01900000-0000-7000-8000-0000000000f9"),
    state,
    run,
    waits: null,
    prs: [483],
    askedBy: null,
    pushesSince: 0,
    profile: null,
  });

  it("F-100/c6: the bar says its AI review's state, waiting, running or the round's result, and a posted round stays the result while its review task runs again", () => {
    expect(prBarAiReviewOf(null)).toEqual({ state: "none", blocking: 0 });
    expect(prBarAiReviewOf(view("queued", null))).toEqual({ state: "waiting", blocking: 0 });
    expect(prBarAiReviewOf(view("running", { round: 1, state: "running", blocking: 0, nits: 0 }))).toEqual({ state: "running", blocking: 0 });
    expect(prBarAiReviewOf(view("done", { round: 1, state: "posted", blocking: 2, nits: 1 }))).toEqual({ state: "done", blocking: 2 });
    expect(prBarAiReviewOf(view("running", { round: 1, state: "posted", blocking: 0, nits: 1 }))).toEqual({ state: "done", blocking: 0 });
    // A posted round whose review task is gone is still the result; with neither, there's none.
    expect(prBarAiReviewOf({ ...view(null, { round: 2, state: "posted", blocking: 0, nits: 1 }), taskId: null })).toEqual({ state: "done", blocking: 0 });
    expect(prBarAiReviewOf({ ...view(null, null), taskId: null })).toEqual({ state: "none", blocking: 0 });
  });
});
