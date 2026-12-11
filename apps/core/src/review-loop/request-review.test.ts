import { postgresChangeNotices, postgresCommandOutbox, publishReviewToGithub, requestAiReview, sendReviewFixes, submitReview, utcDayOf } from "@ostra/domain";
import type { MemberScope } from "@ostra/domain";
import { readAgentMessage } from "@ostra/domain/agent-message";
import { memberIdSchema, taskEventSchema, taskIdSchema } from "@ostra/protocol";
import type { Finding, MemberId, RepoId, TaskId } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { agentPushes, checkRun, recorded, seedTaskInCi, startLoopHarness, stateOf } from "../testing/review-loop.ts";
import type { LoopHarness, LoopPr, LoopTask } from "../testing/review-loop.ts";

// An AI review a member asks for (2026-12-09, F-100/c7, F-101; ADR 0058 amended; the maintainer:
// "make it optional"), against Postgres, core's real ingest and the loop's jobs. Automatic review
// is off by default; a member who can drive the task asks on its page once CI on its heads has
// finished and the agent is idle. The ask is a person acting, runs as an automatic round, names who
// asked, and its blocking findings go back to the agent once, with no review of the fix by itself.

let h: LoopHarness;
let reviewProfileId: string;

beforeAll(async () => {
  h = await startLoopHarness();
  const model = await h.db.model.create({ data: { organizationId: h.world.organizationId, providerId: h.world.providerId, endpointModelId: "review-model-asked" } });
  const profile = await h.db.agentProfile.create({
    data: { organizationId: h.world.organizationId, name: "Review", role: "review", adapter: "opencode", modelId: model.id, builtIn: true, builtInKind: "review" },
  });
  reviewProfileId = profile.id;
});

afterAll(async () => {
  await h.stop();
});

beforeEach(async () => {
  h.jobs.jobs.length = 0;
  h.records.length = 0;
  // Automatic review off, as on every project by default.
  await h.db.project.update({ where: { id: h.world.projectId }, data: { aiReview: false, defaultReviewProfileId: reviewProfileId } });
  await h.db.lease.updateMany({ where: { state: "active" }, data: { state: "ended", endedAt: new Date(), endReason: "test-reset" } });
  await h.db.box.updateMany({ where: { state: { in: ["creating", "preparing", "ready", "idle"] } }, data: { state: "released" } });
});

/** A member of the organization who doesn't drive the task (the harness's tasks are `a.member`'s). */
const asker = (): MemberScope => ({ organizationId: h.world.organizationId, memberId: memberIdSchema.parse(h.fixture.a.insider.id), role: "member", projectRoles: new Map() });

const ask = (taskId: TaskId) => requestAiReview({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost }, logger: h.logger }, asker(), { taskId });

const firstPr = (task: LoopTask): LoopPr => {
  const pr = task.prs[0];
  if (pr === undefined) throw new Error("the task has no PR");
  return pr;
};

/** A code task whose CI passed, waiting for its reviewer: automatic review is off. */
const waitingForReviewer = async (): Promise<{ readonly task: LoopTask; readonly pr: LoopPr }> => {
  const task = await seedTaskInCi(h);
  const pr = firstPr(task);
  checkRun(h, pr, "test", "success");
  await h.drain(["ci.evaluate"]);
  expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
  expect(recorded(h, "review.start")).toEqual([]);
  return { task, pr };
};

const blocking = (repoId: RepoId): Finding => ({ repoId, path: "src/index.ts", line: 5, side: "new", severity: "blocking", title: "The loop never ends", body: "`while (true)` has no exit.", suggestion: null });

const submit = (reviewTaskId: TaskId, findings: readonly Finding[]) =>
  h.db.$transaction((tx) =>
    submitReview({ tx, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock, logger: h.logger }, { organizationId: h.world.organizationId, reviewTaskId, review: { summary: "One thing to fix.", findings: [...findings] } }),
  );

/** The review task's first messages, as the thread reads them, with who each is credited to. */
const roundMessages = async (reviewTaskId: string): Promise<readonly { readonly memberId: MemberId; readonly round: unknown }[]> =>
  (await h.db.event.findMany({ where: { taskId: reviewTaskId, kind: "user.message" }, orderBy: { seq: "asc" } })).flatMap((row) => {
    const event = taskEventSchema.parse(row.payload);
    if (event.kind !== "user.message") return [];
    const message = readAgentMessage({ text: event.text, intent: event.intent });
    return message?.kind === "ai-review" ? [{ memberId: event.memberId, round: message.round }] : [];
  });

describe("F-100/c7: a member asks for an AI review (2026-12-09)", () => {
  it("F-100/c7: a member who doesn't drive the task asks once CI has finished: the review runs as an automatic round, with no round limit, credited to who asked, and the round counts start again", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    // CI on the head still running: nothing to ask for yet.
    expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "ci-running" });

    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
    expect(recorded(h, "review.start")).toEqual([]);
    await h.db.task.update({ where: { id: task.taskId }, data: { ciRounds: 1, automaticTurns: 2 } });

    const before = new Date(h.clock.now());
    expect(await ask(task.taskId)).toEqual({ ok: true, round: 1 });
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    const counted = await h.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { ciRounds: true, reviewRounds: true, automaticTurns: true, lastPersonActionAt: true, driverMemberId: true } });
    expect(counted).toMatchObject({ ciRounds: 0, reviewRounds: 0, automaticTurns: 0, driverMemberId: h.fixture.a.member.id });
    expect(counted.lastPersonActionAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(recorded(h, "review.start")).toEqual([{ organizationId: h.world.organizationId, codeTaskId: task.taskId, round: 1, askedBy: h.fixture.a.insider.id }]);
    // A second press while it's queued is refused.
    expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "already-reviewing" });

    await h.drain(["review.start"]);
    const review = await h.db.task.findFirstOrThrow({ where: { reviewOfTaskId: task.taskId, kind: "review" } });
    expect(review).toMatchObject({ state: "queued", agentProfileId: reviewProfileId });
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { codeTaskId: task.taskId } })).toMatchObject({ round: 1, state: "running", askedByMemberId: h.fixture.a.insider.id });
    expect(await roundMessages(review.id)).toEqual([{ memberId: h.fixture.a.insider.id, round: { number: 1, of: null } }]);
    expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "already-reviewing" });
  });

  it("F-100/c7: its blocking findings go back to the agent once, as one findings round, and nothing reviews the fix by itself until a member asks again", async () => {
    const { task, pr } = await waitingForReviewer();
    expect((await ask(task.taskId)).ok).toBe(true);
    await h.drain(["review.start"]);
    const reviewTaskId = taskIdSchema.parse((await h.db.task.findFirstOrThrow({ where: { reviewOfTaskId: task.taskId, kind: "review" } })).id);
    await h.db.task.update({ where: { id: reviewTaskId }, data: { state: "running" } });
    const handedIn = await submit(reviewTaskId, [blocking(pr.repoId)]);
    expect(handedIn.ok).toBe(true);
    expect(await stateOf(h, task.taskId)).toBe("in_review/awaiting_human");
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { codeTaskId: task.taskId } })).toMatchObject({ state: "ready", blocking: 1 });

    // Optional explicit GitHub publish posts the review without starting a coding turn automatically.
    h.codeHost.ci.setDiff(pr.repo, pr.number, [{ path: "src/index.ts", new: [{ start: 1, end: 20 }], old: [] }]);
    const published = await publishReviewToGithub(
      { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost }, logger: h.logger },
      asker(),
      { taskId: task.taskId },
    );
    expect(published).toMatchObject({ ok: true, enqueued: 1 });
    await h.drain(["review.post"]);
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { codeTaskId: task.taskId } })).toMatchObject({ state: "posted", blocking: 1 });

    // Member sends selected fixes to the coding agent (automatic: false, manual review-pipeline handoff).
    const sentFix = await sendReviewFixes(
      { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, logger: h.logger },
      asker(),
      { taskId: task.taskId },
    );
    expect(sentFix).toMatchObject({ ok: true, round: 1 });
    expect(await stateOf(h, task.taskId)).toBe("in_review/fixing_findings");
    expect(await h.db.taskRound.findMany({ where: { taskId: task.taskId }, select: { kind: true, number: true } })).toEqual([{ kind: "findings", number: 1 }]);
    // The agent works on it: nothing to ask for meanwhile.
    expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "agent-working" });

    // The fix is pushed and CI passes: returns to awaiting_human without starting an unrequested AI review.
    await agentPushes(h, task);
    expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "ci-running" });
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/awaiting_human");
    expect(await h.db.reviewRun.count({ where: { codeTaskId: task.taskId } })).toBe(1);

    // Review again: the member asks for the next one, on the new head.
    expect(await ask(task.taskId)).toEqual({ ok: true, round: 2 });
    await h.drain(["review.start"]);
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { codeTaskId: task.taskId, round: 2 } })).toMatchObject({ state: "running", askedByMemberId: h.fixture.a.insider.id, heads: [{ repoId: pr.repoId, headSha: pr.head }] });
    expect(await roundMessages(reviewTaskId)).toMatchObject([{ round: { number: 1, of: null } }, { round: { number: 2, of: null } }]);
  });

  it("F-100/c7: a member asks past the round limit, from the round cap's needs you", async () => {
    const { task } = await waitingForReviewer();
    await h.db.task.update({ where: { id: task.taskId }, data: { state: "needs_you", subState: null, needsYouReason: "round_cap", reviewRounds: 2 } });
    const item = await h.db.needsYouItem.create({ data: { organizationId: h.world.organizationId, projectId: h.world.projectId, taskId: task.taskId, reason: "round_cap", audience: "driver" } });
    expect(await ask(task.taskId)).toEqual({ ok: true, round: 1 });
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    expect(await h.db.needsYouItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ state: "dismissed", resolvedByMemberId: h.fixture.a.insider.id });
  });

  it("F-100/c7: a press the budget would hold is refused with why, and the task stays as it was", async () => {
    const { task } = await waitingForReviewer();
    const model = await h.db.agentProfile.findUniqueOrThrow({ where: { id: reviewProfileId }, select: { modelId: true } });
    if (model.modelId === null) throw new Error("the review profile has no model");
    await h.db.model.update({ where: { id: model.modelId }, data: { inputPricePerMTok: 3, outputPricePerMTok: 15 } });
    const budget = await h.db.budget.create({ data: { organizationId: h.world.organizationId, projectId: h.world.projectId, monthlyMicroUsd: 1_000_000n } });
    const spend = await h.db.spendDaily.create({
      data: { organizationId: h.world.organizationId, projectId: h.world.projectId, day: utcDayOf(h.clock.now()), modelId: model.modelId, spentMicroUsd: 1_000_000n },
    });
    try {
      expect(await ask(task.taskId)).toMatchObject({ ok: false, error: "budget-reached" });
      expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
      expect(recorded(h, "review.start")).toEqual([]);
    } finally {
      await h.db.spendDaily.delete({ where: { id: spend.id } });
      await h.db.budget.delete({ where: { id: budget.id } });
    }
  });

  it("F-100/c7, F-184/c1: a code host without reviewComments still allows an in-app AI review ask, while publishToGithub refuses unsupported", async () => {
    const { task } = await waitingForReviewer();
    h.codeHost.reviewLoop = false;
    try {
      const ask2 = await requestAiReview({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost } }, asker(), { taskId: task.taskId });
      expect(ask2).toEqual({ ok: true, round: 1 });
      const pub = await publishReviewToGithub(
        { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost } },
        asker(),
        { taskId: task.taskId },
      );
      expect(pub).toMatchObject({ ok: false, error: "unsupported" });
    } finally {
      h.codeHost.reviewLoop = true;
    }
  });
});
