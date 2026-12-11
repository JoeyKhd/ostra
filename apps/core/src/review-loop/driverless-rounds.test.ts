import { randomBytes } from "node:crypto";

import { postgresChangeNotices, submitReview } from "@ostra/domain";
import { taskEventSchema, taskIdSchema } from "@ostra/protocol";
import type { Finding } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { checkRun, seedTaskInCi, startLoopHarness, stateOf } from "../testing/review-loop.ts";
import type { LoopHarness, LoopPr, LoopTask } from "../testing/review-loop.ts";

// The review loop's 2026-12-09 bug 1 (F-035, F-101, ADR 0058), against Postgres, the fake code host
// and core's real ingest. A task Linear or an automation started has no driver and no creator, so
// its rounds had no member to write their message as: `round.start` returned "not-found" before any
// move, item or round row, and the task stayed in "CI running" or "AI review" for good. A round's
// message is now credited as every automatic message is (the driver, the starter, the approver, the
// automation's owner, else the organization's first admin), and a round that still can't start
// needs the project's members, never nothing.

let h: LoopHarness;

beforeAll(async () => {
  h = await startLoopHarness();
});

afterAll(async () => {
  await h.stop();
});

beforeEach(async () => {
  h.jobs.jobs.length = 0;
  h.records.length = 0;
  h.limits = { ciRounds: 2, reviewRounds: 2, automaticTurns: 4 };
  await h.db.project.update({ where: { id: h.world.projectId }, data: { aiReview: true } });
});

const firstPr = (task: LoopTask): LoopPr => {
  const pr = task.prs[0];
  if (pr === undefined) throw new Error("the task has no PR");
  return pr;
};

/** A code task in "CI running" that nobody drives and nobody started: one Linear started, unapproved. */
const driverless = async (data: { readonly approvedByMemberId?: string } = {}): Promise<LoopTask> => {
  const task = await seedTaskInCi(h);
  await h.db.task.update({ where: { id: task.taskId }, data: { driverMemberId: null, creatorMemberId: null, origin: "tracker", ...data } });
  return task;
};

/** The task's newest `user.message`: its member and intent. */
const lastMessage = async (taskId: string) => {
  const row = await h.db.event.findFirstOrThrow({ where: { taskId, kind: "user.message" }, orderBy: { seq: "desc" } });
  const event = taskEventSchema.parse(row.payload);
  if (event.kind !== "user.message") throw new Error("not a message");
  return { memberId: event.memberId, intent: event.intent };
};

const failCi = async (task: LoopTask): Promise<void> => {
  checkRun(h, firstPr(task), `test-${randomBytes(2).toString("hex")}`, "failure");
  await h.drain(["ci.evaluate"]);
  await h.drain(["round.start"]);
};

const blocking = (task: LoopTask): Finding => ({
  repoId: firstPr(task).repoId,
  path: "src/index.ts",
  line: 5,
  side: "new",
  severity: "blocking",
  title: "The loop never ends",
  body: "`while (true)` has no exit.",
  suggestion: null,
});

describe("rounds on a task nobody drives (the review loop's bug 1)", () => {
  it("F-035/c1: a failing CI on a task Linear started starts its round, its message credited to the organization's first admin", async () => {
    const task = await driverless();
    await failCi(task);
    expect(await stateOf(h, task.taskId)).toBe("in_review/fixing_ci");
    expect(await h.db.taskRound.findFirst({ where: { taskId: task.taskId, kind: "ci" } })).toMatchObject({ state: "started" });
    expect(await lastMessage(task.taskId)).toEqual({ memberId: h.fixture.a.admin.id, intent: "fix-ci" });
    expect(JSON.stringify(h.records)).not.toContain("round.start-skipped");
  });

  it("F-035/c1: a task a member approved runs its rounds as that member", async () => {
    const task = await driverless({ approvedByMemberId: h.fixture.a.insider.id });
    await failCi(task);
    expect(await stateOf(h, task.taskId)).toBe("in_review/fixing_ci");
    expect(await lastMessage(task.taskId)).toEqual({ memberId: h.fixture.a.insider.id, intent: "fix-ci" });
  });

  it("F-101/c1: the AI review of a task nobody drives gets its first message, and its blocking findings start a round", async () => {
    const task = await driverless();
    const pr = firstPr(task);
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    const review = await h.db.task.findFirstOrThrow({ where: { reviewOfTaskId: task.taskId, kind: "review" } });
    // The round's prompt is in the review task's thread, so a resumed box reads it too.
    expect(await lastMessage(review.id)).toMatchObject({ memberId: h.fixture.a.admin.id });
    await h.db.task.update({ where: { id: review.id }, data: { state: "running" } });
    const submitted = await h.db.$transaction((tx) =>
      submitReview({ tx, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock }, { organizationId: h.world.organizationId, reviewTaskId: taskIdSchema.parse(review.id), review: { summary: "One.", findings: [blocking(task)] } }),
    );
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) throw new Error(submitted.message);
    expect(await stateOf(h, task.taskId)).toBe("in_review/awaiting_human");
    expect(await h.db.reviewRun.findUniqueOrThrow({ where: { id: submitted.reviewRunId } })).toMatchObject({ state: "ready", blocking: 1 });
    // Even if `round.start` is dispatched for a driverless task's findings while waiting in ai_review, it credits the organization's first admin.
    await h.db.task.update({ where: { id: task.taskId }, data: { subState: "ai_review" } });
    await h.db.$transaction((tx) =>
      h.jobs.enqueueInTx(tx, "round.start", { organizationId: h.world.organizationId, taskId: task.taskId, kind: "findings", causeRef: submitted.reviewRunId }),
    );
    await h.drain(["round.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/fixing_findings");
    expect(await lastMessage(task.taskId)).toEqual({ memberId: h.fixture.a.admin.id, intent: "fix-findings" });
  });

  it("F-101/c4: at its cap, a task nobody drives needs the project's members, not a driver it doesn't have", async () => {
    h.limits = { ciRounds: 0, reviewRounds: 2, automaticTurns: 4 };
    const task = await driverless();
    await failCi(task);
    expect(await stateOf(h, task.taskId)).toBe("needs_you/round_cap");
    expect(await h.db.needsYouItem.findFirst({ where: { taskId: task.taskId, reason: "round_cap", state: "open" } })).toMatchObject({ audience: "project_members" });
  });
});
