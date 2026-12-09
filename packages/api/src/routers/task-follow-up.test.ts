import { dispatchWaitColumns } from "@ostra/domain";
import type { ProjectId, RepoId, RunnerId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApiHarness, seedConnectionAndModel, seedPersonalRunner, seedProject, seedTask } from "../testing/index.ts";
import type { ApiHarness, SeededTask } from "../testing/index.ts";

// 2026-11-21 (F-100, F-147, ADR 0059 amended): the task page of a follow-up and of its code task.
// A review task says which task and PR it reviews, how its newest round went, and why it waits
// (the runner its task ran on, by name); a code task says how its AI review is doing; the task
// list and Home's board name a follow-up's code task, so a live list nests it there.

let harness: ApiHarness;
let projectId: ProjectId;
let repoId: RepoId;
let runnerId: RunnerId;

beforeAll(async () => {
  harness = await createApiHarness();
  const world = await seedConnectionAndModel(harness);
  ({ projectId, repoId } = await seedProject(harness, world, "follow-ups"));
  runnerId = await seedPersonalRunner(harness, harness.fixture.a.member.id, "santi-laptop");
});

afterAll(async () => {
  await harness.dispose();
});

const place = () => ({ organizationId: harness.fixture.a.organization.id, projectId });

/** A code task in its AI review with its PR open, and the review task `review.start` made for it. */
const seedFamily = async (): Promise<{ readonly code: SeededTask; readonly review: SeededTask }> => {
  const member = harness.fixture.a.member.id;
  const code = await seedTask(harness, { ...place(), title: "Add a simple index.html", state: "in_review", creatorMemberId: member, driverMemberId: member, runnerId, sessionState: "idle" });
  await harness.test.db.task.update({ where: { id: code.taskId }, data: { subState: "ai_review" } });
  await harness.test.db.taskRepo.create({
    data: { ...place(), taskId: code.taskId, repoId, branchName: "ostra/index-html", baseBranch: "main", prNumber: 12, prUrl: "https://github.example/ostra-test/test1/pull/12", state: "pr_open" },
  });
  const review = await seedTask(harness, { ...place(), title: "Review: Add a simple index.html", state: "queued", creatorMemberId: member, driverMemberId: member, sessionState: "starting" });
  await harness.test.db.task.update({
    where: { id: review.taskId },
    data: { kind: "review", reviewOfTaskId: code.taskId, origin: "pr_review", ...dispatchWaitColumns({ code: "follow-up-waits", runner: { id: runnerId, name: "santi-laptop" }, personal: "busy" }) },
  });
  await harness.test.db.reviewRun.create({ data: { ...place(), codeTaskId: code.taskId, reviewTaskId: review.taskId, round: 1, heads: [], state: "running" } });
  return { code, review };
};

describe("a follow-up and its code task (ADR 0059 amended 2026-11-21)", () => {
  it("F-100/c6: a review task names the task and PR it reviews and why it waits; its code task names its AI review and its state", async () => {
    const { code, review } = await seedFamily();
    const caller = await harness.as(harness.fixture.a.insider);
    const shown = await caller.tasks.get({ taskId: review.taskId });
    expect(shown.reviewOf).toMatchObject({
      taskId: code.taskId,
      title: "Add a simple index.html",
      prs: [{ repo: "ostra-test/test1", number: 12, url: "https://github.example/ostra-test/test1/pull/12" }],
      run: { round: 1, state: "running", blocking: 0, nits: 0 },
    });
    expect(shown.aiReview).toBeNull();
    expect(shown.waiting).toEqual({ kind: "no-runner", reason: { code: "follow-up-waits", runner: { id: runnerId, name: "santi-laptop" }, personal: "busy" } });

    const parent = await caller.tasks.get({ taskId: code.taskId });
    expect(parent.reviewOf).toBeNull();
    expect(parent.aiReview).toEqual({
      taskId: review.taskId,
      state: "queued",
      run: { round: 1, state: "running", blocking: 0, nits: 0 },
      waits: "follow-up-waits",
      prs: [],
      askedBy: null,
      pushesSince: 0,
      // No review profile in this world: a review runs on the code task's.
      profile: { name: "OpenCode", model: "World model" },
    });

    // Once it's handed in and posted, the code task reads the round's result.
    await harness.test.db.reviewRun.updateMany({ where: { reviewTaskId: review.taskId }, data: { state: "posted", blocking: 0, nits: 2 } });
    await harness.test.db.task.update({ where: { id: review.taskId }, data: { state: "done", ...dispatchWaitColumns(null) } });
    expect((await caller.tasks.get({ taskId: code.taskId })).aiReview).toMatchObject({ state: "done", run: { state: "posted", blocking: 0, nits: 2 } });
  });

  it("F-147/c8: the task list and Home's board name a follow-up's code task, and no other task's", async () => {
    const { code, review } = await seedFamily();
    const caller = await harness.as(harness.fixture.a.member);
    const rows = (await caller.tasks.list({ projectId })).flatMap((group) => group.tasks);
    expect(rows.find((row) => row.id === review.taskId)?.reviewOf).toBe(code.taskId);
    expect(rows.find((row) => row.id === code.taskId)?.reviewOf).toBeNull();

    await harness.test.db.task.update({ where: { id: review.taskId }, data: { state: "running", ...dispatchWaitColumns(null) } });
    await harness.test.db.session.updateMany({ where: { taskId: review.taskId }, data: { state: "running" } });
    const board = await caller.home.board({ column: "running" });
    const card = board.columns.flatMap((column) => column.cards).find((one) => one.taskId === review.taskId);
    expect(card?.reviewOf).toEqual({ taskId: code.taskId, key: null, title: "Add a simple index.html" });
  });
});

describe("asking for an AI review on the task's page (2026-12-09, F-100/c7)", () => {
  const head = "c".repeat(40);

  // A code host that takes comment-type reviews and reads CI, as the real one does.
  beforeAll(() => {
    harness.fakes.codeHost.capabilities = { ...harness.fakes.codeHost.capabilities, reviewComments: true, ciResults: true };
  });
  afterAll(() => {
    harness.fakes.codeHost.capabilities = { ...harness.fakes.codeHost.capabilities, reviewComments: false, ciResults: false };
  });

  /** A code task waiting for its reviewer: its PR open at `head`, CI passed on it, no review yet. */
  const seedWaiting = async (): Promise<SeededTask> => {
    const member = harness.fixture.a.member.id;
    const code = await seedTask(harness, { ...place(), title: "Add a history panel", state: "in_review", creatorMemberId: member, driverMemberId: member, sessionState: "idle" });
    await harness.test.db.task.update({ where: { id: code.taskId }, data: { subState: "waiting_for_reviewer", ciRounds: 1 } });
    const taskRepo = await harness.test.db.taskRepo.create({
      data: { ...place(), taskId: code.taskId, repoId, branchName: "ostra/history-panel", baseBranch: "main", prNumber: 483, prUrl: "https://github.example/ostra-test/test1/pull/483", state: "pr_open", headSha: head },
    });
    await harness.test.db.ciRun.create({ data: { ...place(), taskRepoId: taskRepo.id, headSha: head, state: "passed", completedAt: new Date() } });
    return code;
  };

  it("F-100/c7: a code task with an open PR and no review offers one to any member who can drive it, then runs it naming who asked", async () => {
    const code = await seedWaiting();
    const driver = await harness.as(harness.fixture.a.member);
    const other = await harness.as(harness.fixture.a.insider);
    const shown = await driver.tasks.get({ taskId: code.taskId });
    expect(shown.aiReview).toMatchObject({ taskId: null, state: null, run: null, prs: [483], askedBy: null, pushesSince: 0 });
    expect(shown.capabilities.requestReview).toBe(true);
    // A member who isn't the driver may ask too, without taking over.
    const seen = await other.tasks.get({ taskId: code.taskId });
    expect(seen.capabilities).toMatchObject({ requestReview: true, takeOver: true });

    expect(await other.tasks.requestReview({ taskId: code.taskId })).toEqual({ round: 1 });
    const after = await harness.test.db.task.findUniqueOrThrow({ where: { id: code.taskId } });
    expect(after).toMatchObject({ state: "in_review", subState: "ai_review", ciRounds: 0, driverMemberId: harness.fixture.a.member.id });
    expect((await driver.tasks.get({ taskId: code.taskId })).capabilities.requestReview).toBe(false);
    // A second press is refused with why.
    await expect(other.tasks.requestReview({ taskId: code.taskId })).rejects.toMatchObject({ code: "CONFLICT", message: "An AI review of the task is already waiting or running." });
  });

  it("F-100/c7: the line reads who asked for the newest round and the pushes since it", async () => {
    const code = await seedWaiting();
    const insider = harness.fixture.a.insider;
    await harness.test.db.reviewRun.create({
      data: { ...place(), codeTaskId: code.taskId, round: 1, heads: [{ repoId, prNumber: 483, baseSha: "b".repeat(40), headSha: "a".repeat(40) }], state: "posted", askedByMemberId: insider.id },
    });
    const caller = await harness.as(harness.fixture.a.member);
    const shown = await caller.tasks.get({ taskId: code.taskId });
    expect(shown.aiReview).toMatchObject({ run: { round: 1, state: "posted" }, askedBy: { memberId: insider.id }, pushesSince: 1, prs: [483] });
    expect(shown.capabilities.requestReview).toBe(true);
  });

  it("F-100/c7: no button while CI on the head runs", async () => {
    const code = await seedWaiting();
    await harness.test.db.ciRun.updateMany({ where: { taskRepo: { taskId: code.taskId } }, data: { state: "pending", completedAt: null } });
    const caller = await harness.as(harness.fixture.a.member);
    expect((await caller.tasks.get({ taskId: code.taskId })).capabilities.requestReview).toBe(false);
    await expect(caller.tasks.requestReview({ taskId: code.taskId })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
