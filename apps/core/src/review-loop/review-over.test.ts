import { randomBytes, randomUUID } from "node:crypto";

import {
  acceptOffer,
  completeReview,
  dispatchTask,
  dispatchWaitFromDb,
  jobPayloadSchemas,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  publishReviewToGithub,
  recordPullRequestState,
  sendMemberMessageInTx,
  sendReviewFixes,
  stopTask,
  reviewHeadsSchema,
  submitReview,
  utcDayOf,
} from "@ostra/domain";
import type { MemberScope } from "@ostra/domain";
import { clientMessageIdSchema, connectionIdSchema, memberIdSchema, questionIdSchema, reviewRunIdSchema, sessionIdSchema, taskIdSchema, turnIdSchema } from "@ostra/protocol";
import type { Finding, RepoId, SessionId, TaskId } from "@ostra/protocol";
import { queueSettings } from "@ostra/jobs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { RunnerRef } from "../gateway/context.ts";
import { agentPushes, checkRun, followFreshSession, newHead, recorded, seedTaskInCi, startLoopHarness, stateOf } from "../testing/review-loop.ts";
import type { LoopHarness, LoopPr, LoopTask } from "../testing/review-loop.ts";
import { drive, jobContext } from "../testing/turns.ts";
import type { DrivenTask } from "../testing/turns.ts";
import { recordTaskPrHead } from "./ci.ts";
import { reviewPostHandler } from "./review.ts";

// The end of an AI review round (the review loop's fixes, 2026-12-09: bugs 4 and 5, suspicions S2
// and S3), against Postgres, core's real ingest and the loop's jobs. Nothing ended a review when
// its code task left "AI review": a member's message, a stop, a merge or a moved head left the
// review task reviewing (or queued, to start later on a merged PR), its run `running`, and the
// next review counted as a rerun. A review that rested kept its box warm, and a question after its
// round opened an item on a done task.

let h: LoopHarness;
/** The project's review profile, on a model of its own. */
let reviewProfileId: string;

beforeAll(async () => {
  h = await startLoopHarness();
  const model = await h.db.model.create({ data: { organizationId: h.world.organizationId, providerId: h.world.providerId, endpointModelId: "review-model-over" } });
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
  h.codeHost.refuseReviewsWith = null;
  h.codeHost.refuseComparesWith = null;
  await h.db.project.update({ where: { id: h.world.projectId }, data: { aiReview: true, defaultReviewProfileId: reviewProfileId } });
  // The earlier tests' boxes give their runner's slots back, as their runner's stops would.
  await h.db.lease.updateMany({ where: { state: "active" }, data: { state: "ended", endedAt: new Date(), endReason: "test-reset" } });
  await h.db.box.updateMany({ where: { state: { in: ["creating", "preparing", "ready", "idle"] } }, data: { state: "released" } });
});

const firstPr = (task: LoopTask): LoopPr => {
  const pr = task.prs[0];
  if (pr === undefined) throw new Error("the task has no PR");
  return pr;
};

const scope = (): MemberScope => ({ organizationId: h.world.organizationId, memberId: memberIdSchema.parse(h.fixture.a.member.id), role: "member", projectRoles: new Map() });

/** The review task's queued dispatch for its newest session, offered to and accepted by the harness's runner. */
const acceptReviewDispatch = async (reviewTaskId: TaskId): Promise<DrivenTask> => {
  const session = await h.db.session.findFirstOrThrow({ where: { taskId: reviewTaskId }, orderBy: { startedAt: "desc" } });
  const sessionId: SessionId = sessionIdSchema.parse(session.id);
  const index = h.jobs.jobs.findIndex((job) => job.job === "task.dispatch" && jobPayloadSchemas["task.dispatch"].parse(job.payload).sessionId === sessionId);
  const job = h.jobs.jobs[index];
  if (job === undefined) throw new Error("the review task has no dispatch for its session");
  h.jobs.jobs.splice(index, 1);
  const deps = { jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock };
  const offered = await h.db.$transaction((tx) => dispatchTask({ tx, ...deps }, jobPayloadSchemas["task.dispatch"].parse(job.payload)));
  if (!offered.ok) throw new Error(`the review's dispatch failed: ${offered.message}`);
  const command = await h.db.command.findUniqueOrThrow({ where: { id: offered.commandId } });
  const runner: RunnerRef = { runnerId: offered.runnerId, organizationId: h.world.organizationId };
  const accepted = await h.db.$transaction((tx) => acceptOffer({ tx, ...deps, logger: h.logger }, { runnerId: runner.runnerId, commandId: offered.commandId, seq: command.seq, result: "accepted" }));
  if (!accepted.ok) throw new Error(`the review's offer wasn't accepted: ${accepted.error}`);
  return drive(h.ingest, { taskId: reviewTaskId, sessionId, organizationId: h.world.organizationId }, runner, offered.leaseEpoch);
};

type Reviewing = { readonly task: LoopTask; readonly pr: LoopPr; readonly reviewTaskId: TaskId };

/** A code task whose CI passed, in its AI review, its review task queued for a runner. */
const reviewQueued = async (repos: 1 | 2 = 1): Promise<Reviewing> => {
  const task = await seedTaskInCi(h, { repos });
  const pr = firstPr(task);
  for (const one of task.prs) checkRun(h, one, "test", "success");
  await h.drain(["ci.evaluate"]);
  await h.drain(["review.start"]);
  expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
  const row = await h.db.task.findFirstOrThrow({ where: { reviewOfTaskId: task.taskId, kind: "review" } });
  h.codeHost.ci.setDiff(pr.repo, pr.number, [{ path: "src/index.ts", new: [{ start: 1, end: 20 }], old: [] }]);
  return { task, pr, reviewTaskId: taskIdSchema.parse(row.id) };
};

/** The same, the review task's first turn started on the harness's runner. */
const reviewing = async (repos: 1 | 2 = 1): Promise<Reviewing & { readonly review: DrivenTask }> => {
  const queued = await reviewQueued(repos);
  const review = await acceptReviewDispatch(queued.reviewTaskId);
  await review.send({ kind: "turn.started", turnId: turnIdSchema.parse(`turn-${randomBytes(3).toString("hex")}`) });
  expect(await stateOf(h, queued.reviewTaskId)).toBe("running");
  return { ...queued, review };
};

const nit = (repoId: RepoId): Finding => ({ repoId, path: "src/index.ts", line: 5, side: "new", severity: "nit", title: "A clearer name", body: "`x` says little.", suggestion: null });

const submit = (reviewTaskId: TaskId, findings: readonly Finding[]) =>
  h.db.$transaction((tx) =>
    submitReview({ tx, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock, logger: h.logger }, { organizationId: h.world.organizationId, reviewTaskId, review: { summary: "One small thing.", findings: [...findings] } }),
  );

const stopsFor = async (taskId: string): Promise<readonly string[]> =>
  [
    ...(await h.db.command.findMany({ where: { taskId, kind: "stop" }, select: { body: true } })),
    ...(await h.db.sidecarCommand.findMany({ where: { taskId, kind: "stop" }, select: { body: true } })),
  ].flatMap((row) => {
    const body = row.body;
    return typeof body === "object" && body !== null && !Array.isArray(body) && typeof body["sessionId"] === "string" ? [body["sessionId"]] : [];
  });

const openItemsOf = async (taskId: string): Promise<readonly string[]> => (await h.db.needsYouItem.findMany({ where: { taskId, state: "open" }, select: { reason: true } })).map((item) => item.reason);

/** The newest first message of the review task's sessions: the round's prompt. */
const roundPromptOf = async (reviewTaskId: TaskId): Promise<string> => {
  const event = await h.db.event.findFirstOrThrow({ where: { taskId: reviewTaskId, kind: "user.message" }, orderBy: { seq: "desc" } });
  const payload = event.payload;
  return typeof payload === "object" && payload !== null && !Array.isArray(payload) && typeof payload["text"] === "string" ? payload["text"] : "";
};

const memberMessage = (taskId: TaskId, text: string) =>
  h.db.$transaction((tx) =>
    sendMemberMessageInTx({ jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock: h.clock }, tx, scope(), {
      taskId,
      clientMessageId: clientMessageIdSchema.parse(randomUUID()),
      text,
      intent: "message",
      sender: "driver",
    }),
  );

describe("the review loop's fixes (2026-12-09): a review ends when its code task leaves it", () => {
  it("F-101/c5: a member's message while the AI review runs ends that review, and the next review is the first since the person acted, not a rerun", async () => {
    const { task, reviewTaskId, review } = await reviewing();
    const sent = await memberMessage(task.taskId, "Rename the helper before the review.");
    expect(sent.ok).toBe(true);
    // The review is over: its run void, its review task rested, its runner told to stop its session.
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId }, orderBy: { round: "desc" } })).toMatchObject({ state: "failed", endReason: "left_review" });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stopsFor(reviewTaskId)).toEqual([review.sessionId]);
    // Its hand-in, if the agent still makes one, is refused.
    expect(await submit(reviewTaskId, [nit(firstPr(task).repoId)])).toMatchObject({ ok: false, error: "not-in-review" });

    // The message's turn pushes, CI passes, and the review that starts is the loop's first.
    await followFreshSession(h, task);
    await agentPushes(h, task);
    checkRun(h, firstPr(task), "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    expect(await h.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { reviewRounds: true } })).toMatchObject({ reviewRounds: 0 });
    expect(await roundPromptOf(reviewTaskId)).toContain("round 1 of 3");
    expect(await stateOf(h, reviewTaskId)).toBe("queued");
  });

  it("F-100/c1: a PR merged while its review waits for a runner ends the review: the review task never goes to a runner", async () => {
    const { task, pr, reviewTaskId } = await reviewQueued();
    const session = await h.db.session.findFirstOrThrow({ where: { taskId: reviewTaskId }, orderBy: { startedAt: "desc" } });
    const repo = await h.db.repo.findUniqueOrThrow({ where: { id: pr.repoId }, select: { connectionId: true, hostRepoId: true } });
    const merged = await h.db.$transaction((tx) =>
      recordPullRequestState(
        { tx, jobs: h.jobs, notices: postgresChangeNotices, clock: h.clock, audit: postgresAuditLog },
        { organizationId: h.world.organizationId, connectionId: connectionIdSchema.parse(repo.connectionId), hostRepoId: repo.hostRepoId, prNumber: pr.number, state: "merged", headSha: pr.head, changedAt: h.clock.now(), source: "webhook" },
      ),
    );
    expect(merged).toMatchObject({ ok: true, taskOutcome: "merged" });
    expect(await stateOf(h, task.taskId)).toBe("merged");
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "left_review" });
    // Its session never reached a runner: it ends here, and its dispatch finds nothing to send.
    expect(await h.db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ state: "stopped" });
    const dispatch = recorded(h, "task.dispatch")
      .map((one) => jobPayloadSchemas["task.dispatch"].parse(one))
      .find((one) => one.taskId === reviewTaskId);
    if (dispatch === undefined) throw new Error("the review had no dispatch");
    const offered = await h.db.$transaction((tx) => dispatchTask({ tx, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock }, dispatch));
    expect(offered.ok).toBe(false);
    expect(await h.db.command.count({ where: { taskId: reviewTaskId, kind: "dispatch" } })).toBe(0);
  });

  it("F-100/c1: stopping a code task in its AI review stops the review too", async () => {
    const { task, reviewTaskId, review } = await reviewing();
    const stopped = await h.db.$transaction((tx) =>
      stopTask({ tx, scope: scope(), outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock: h.clock, jobs: h.jobs }, { taskId: task.taskId }),
    );
    expect(stopped.ok).toBe(true);
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "left_review" });
    expect(await stopsFor(reviewTaskId)).toEqual([review.sessionId]);
  });

  it("F-101/c5: a head that moves while the review runs stops its session at once, and the review of the new head is a rerun", async () => {
    const { task, pr, reviewTaskId, review } = await reviewing();
    pr.head = newHead(h.codeHost, pr.repo);
    h.codeHost.pushHead(pr.repo, pr.number, pr.head);
    await recordTaskPrHead({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore } }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, headSha: pr.head });
    expect(await stateOf(h, task.taskId)).toBe("in_review/ci_running");
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "head_moved" });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stopsFor(reviewTaskId)).toEqual([review.sessionId]);
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await h.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { reviewRounds: true } })).toMatchObject({ reviewRounds: 1 });
    expect(await roundPromptOf(reviewTaskId)).toContain("round 2 of 3");
  });
});

describe("the review loop's fixes (2026-12-09): a rested review lets go and asks nobody", () => {
  it("F-100/c1: a review that rests as done after hand-in lets its box go at once: its runner is told to stop its session", async () => {
    const { pr, reviewTaskId, review } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stopsFor(reviewTaskId)).toEqual([review.sessionId]);
  });

  it("F-100/c1: a question the review agent asks after its round finished opens no item on the done review", async () => {
    const { pr, reviewTaskId, review } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    // The agent's turn goes on after its hand-in, and asks something.
    const turnId = turnIdSchema.parse(`turn-${randomBytes(3).toString("hex")}`);
    await review.send({ kind: "question.asked", turnId, questionId: questionIdSchema.parse(`q-${randomBytes(3).toString("hex")}`), message: "Allow a web search?", fields: [] });
    expect(await openItemsOf(reviewTaskId)).toEqual([]);
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stopsFor(reviewTaskId)).toEqual([review.sessionId]);
  });

  it("F-100/c1: a new round's review closes the items its review task kept from the round before", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    // Simulate an open item kept on the review task from an earlier conversational turn / approval.
    await h.db.needsYouItem.create({
      data: { organizationId: h.world.organizationId, projectId: h.world.projectId, taskId: reviewTaskId, reason: "stalled", audience: "driver", state: "open" },
    });
    expect(await openItemsOf(reviewTaskId)).toEqual(["stalled"]);
    // A person pushes: the round is over, and a new one starts on the new head.
    pr.head = newHead(h.codeHost, pr.repo);
    h.codeHost.pushHead(pr.repo, pr.number, pr.head);
    await recordTaskPrHead({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore } }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, headSha: pr.head });
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    expect(await stateOf(h, reviewTaskId)).toBe("queued");
    expect(await openItemsOf(reviewTaskId)).toEqual([]);
  });
});

describe("the review loop's fixes (2026-12-09): each round reviews on the project's review profile as it is then", () => {
  it("F-100/c1: a project admin's new review profile is the one a task's later round reviews on", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    expect(await h.db.task.findUniqueOrThrow({ where: { id: reviewTaskId }, select: { agentProfileId: true } })).toEqual({ agentProfileId: reviewProfileId });
    // An admin points the project's reviews at another profile.
    const model = await h.db.model.create({ data: { organizationId: h.world.organizationId, providerId: h.world.providerId, endpointModelId: `review-model-${randomBytes(3).toString("hex")}` } });
    const other = await h.db.agentProfile.create({ data: { organizationId: h.world.organizationId, name: "Strict review", role: "review", adapter: "opencode", modelId: model.id } });
    await h.db.project.update({ where: { id: h.world.projectId }, data: { defaultReviewProfileId: other.id } });
    // A person pushes: the next round reviews the new head, on the new profile.
    pr.head = newHead(h.codeHost, pr.repo);
    h.codeHost.pushHead(pr.repo, pr.number, pr.head);
    await recordTaskPrHead({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore } }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, headSha: pr.head });
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    expect(await h.db.task.findUniqueOrThrow({ where: { id: reviewTaskId }, select: { agentProfileId: true } })).toEqual({ agentProfileId: other.id });
    const session = await h.db.session.findFirstOrThrow({ where: { taskId: reviewTaskId }, orderBy: { startedAt: "desc" } });
    expect(session.agentProfileId).toBe(other.id);
  });
});

/** Simulates an in-flight `review.post` job on a `submitted` run for post-worker failure/void tests. */
const enqueueSubmittedPost = async (codeTaskId: string, reviewTaskId: TaskId, repoId: RepoId): Promise<string> => {
  const run = await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId }, orderBy: { round: "desc" } });
  await h.db.reviewRun.update({ where: { id: run.id }, data: { state: "submitted" } });
  await h.db.task.update({ where: { id: reviewTaskId }, data: { state: "running" } });
  await h.db.task.update({ where: { id: codeTaskId }, data: { subState: "ai_review" } });
  await h.db.$transaction((tx) => h.jobs.enqueueInTx(tx, "review.post", { organizationId: h.world.organizationId, reviewRunId: reviewRunIdSchema.parse(run.id), repoId }));
  return run.id;
};

describe("the review loop's fixes (2026-12-09): a post never brings a void round back", () => {
  it("F-100/c3: a review posted while its PR's head moved stays void: the run isn't marked posted, and the code task follows CI on the new head", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    await enqueueSubmittedPost(task.taskId, reviewTaskId, pr.repoId);
    // A person pushes while the review's post is in flight.
    h.codeHost.beforeCreateReview = async () => {
      h.codeHost.beforeCreateReview = null;
      pr.head = newHead(h.codeHost, pr.repo);
      h.codeHost.pushHead(pr.repo, pr.number, pr.head);
      await recordTaskPrHead({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore } }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, headSha: pr.head });
    };
    await h.drain(["review.post"]);
    // The review reached the PR, but its round is void: it isn't the round's result.
    expect(h.codeHost.ci.reviews(pr.repo, pr.number)).toHaveLength(1);
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "head_moved", postedAt: null });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stateOf(h, task.taskId)).toBe("in_review/ci_running");
    expect(recorded(h, "round.start")).toEqual([]);
  });
});

describe("the review loop's fixes (2026-12-09): a review is of the PRs' heads as they are", () => {
  /** A code task whose CI passed, in its AI review, its `review.start` recorded and not yet run. */
  const ciPassed = async (): Promise<{ readonly task: LoopTask; readonly pr: LoopPr }> => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    return { task, pr };
  };

  const headsOfRun = async (codeTaskId: string): Promise<readonly string[]> => {
    const run = await h.db.reviewRun.findFirstOrThrow({ where: { codeTaskId }, orderBy: { round: "desc" } });
    return reviewHeadsSchema.parse(run.heads).map((head) => head.headSha);
  };

  it("F-100/c1: a push while the review reads the PR sends the code task back to CI on the new head, and the review that then runs is of the new head", async () => {
    const { task, pr } = await ciPassed();
    h.codeHost.beforeCompare = async () => {
      h.codeHost.beforeCompare = null;
      pr.head = newHead(h.codeHost, pr.repo);
      h.codeHost.pushHead(pr.repo, pr.number, pr.head);
      await recordTaskPrHead({ db: h.db, jobs: h.jobs, notices: postgresChangeNotices, adapters: { codeHost: h.codeHost, secretStore: h.secretStore } }, { organizationId: h.world.organizationId, taskRepoId: pr.taskRepoId, headSha: pr.head });
    };
    await h.drain(["review.start"]);
    // No review of the old head: CI on the new head is waited for first.
    expect(await stateOf(h, task.taskId)).toBe("in_review/ci_running");
    expect(await h.db.reviewRun.count({ where: { codeTaskId: task.taskId } })).toBe(0);
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    expect(await headsOfRun(task.taskId)).toEqual([pr.head]);
  });

  it("F-100/c1: a head that changes while the review reads the PR is read again, so the run is of the head the PR has", async () => {
    const { task, pr } = await ciPassed();
    h.codeHost.beforeCompare = async () => {
      h.codeHost.beforeCompare = null;
      pr.head = newHead(h.codeHost, pr.repo);
      await h.db.taskRepo.update({ where: { id: pr.taskRepoId }, data: { headSha: pr.head } });
    };
    await h.drain(["review.start"]);
    expect(await headsOfRun(task.taskId)).toEqual([pr.head]);
  });

  it("F-100/c3: a handed-in review of a head the PR no longer has is void at its post, and its code task goes back to CI on the new head", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    await enqueueSubmittedPost(task.taskId, reviewTaskId, pr.repoId);
    pr.head = newHead(h.codeHost, pr.repo);
    await h.db.taskRepo.update({ where: { id: pr.taskRepoId }, data: { headSha: pr.head } });
    await h.drain(["review.post"]);
    expect(h.codeHost.ci.reviews(pr.repo, pr.number)).toHaveLength(0);
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "head_moved" });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stateOf(h, task.taskId)).toBe("in_review/ci_running");
    expect(recorded(h, "ci.evaluate")).toContainEqual(expect.objectContaining({ taskRepoId: pr.taskRepoId, headSha: pr.head }));
  });
});

describe("the review loop's fixes (2026-12-09): a review that can't post or start ends its round", () => {
  /** The reviewers' open item on the code task: what it says. */
  const reviewerItemOf = async (taskId: string): Promise<string | null> =>
    (await h.db.needsYouItem.findFirst({ where: { taskId, reason: "waiting_for_reviewer", state: "open" }, select: { summary: true } }))?.summary ?? null;

  it("F-100/c3: a review the code host refuses for good ends its round at once: the run failed, the review task rested, the code task on to its reviewers with the reason", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    await enqueueSubmittedPost(task.taskId, reviewTaskId, pr.repoId);
    // The PR was closed on the host, say: every review is refused, as every retry's would be.
    h.codeHost.refuseReviewsWith = "forbidden";
    const before = h.codeHost.reviewCalls.length;
    await h.drain(["review.post"]);
    // Once with its line comment, once with every finding in the body: no retry after that.
    expect(h.codeHost.reviewCalls.length - before).toBe(2);
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "post_failed" });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
    expect(await reviewerItemOf(task.taskId)).toContain("couldn't post round 1's AI review");
    expect(await reviewerItemOf(task.taskId)).toContain("forbidden");
  });

  it("F-100/c3: a post the code host can't take right now is retried, and the queue's last try ends the round", async () => {
    const { task, pr, reviewTaskId } = await reviewing();
    expect(await submit(reviewTaskId, [nit(pr.repoId)])).toMatchObject({ ok: true });
    await enqueueSubmittedPost(task.taskId, reviewTaskId, pr.repoId);
    h.codeHost.refuseReviewsWith = "unavailable";
    const [recordedPost] = recorded(h, "review.post");
    const payload = jobPayloadSchemas["review.post"].parse(recordedPost);
    const handler = reviewPostHandler({
      db: h.db,
      jobs: h.jobs,
      outbox: postgresCommandOutbox,
      notices: postgresChangeNotices,
      audit: postgresAuditLog,
      clock: h.clock,
      adapters: { codeHost: h.codeHost, secretStore: h.secretStore },
    });
    // A try before the last throws, so the queue tries again; the round waits.
    await expect(handler(jobContext("review.post", payload, h.logger))).rejects.toThrow("unavailable");
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "submitted" });
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    // The last try ends it.
    await handler({ ...jobContext("review.post", payload, h.logger), retryCount: queueSettings["review.post"].retryLimit });
    expect(await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId } })).toMatchObject({ state: "failed", endReason: "post_failed" });
    expect(await stateOf(h, reviewTaskId)).toBe("done");
    expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
  });

  it("F-100/c1: a review the code host won't let ostra read sends the code task on to its reviewers with the reason, not into a review that never starts", async () => {
    const task = await seedTaskInCi(h);
    const pr = firstPr(task);
    checkRun(h, pr, "test", "success");
    await h.drain(["ci.evaluate"]);
    expect(await stateOf(h, task.taskId)).toBe("in_review/ai_review");
    h.codeHost.refuseComparesWith = "forbidden";
    await h.drain(["review.start"]);
    expect(await h.db.reviewRun.count({ where: { codeTaskId: task.taskId } })).toBe(0);
    expect(await stateOf(h, task.taskId)).toBe("in_review/waiting_for_reviewer");
    expect(await reviewerItemOf(task.taskId)).toContain("couldn't start the AI review");
  });
});

describe("the review loop's fixes (2026-12-09): a finding is one finding across rounds, judged on its own PR's diff", () => {
  const blocking = (repoId: RepoId, line: number, title: string): Finding => ({ repoId, path: "src/index.ts", line, side: "new", severity: "blocking", title, body: "It matters.", suggestion: null });

  /** Round 1's review ready & posted, its fixes sent on a new head, CI passed, and round 2's review task running. */
  const toRoundTwo = async (round1: (repoId: RepoId) => readonly Finding[], repos: 1 | 2 = 1) => {
    const { task, pr, reviewTaskId } = await reviewing(repos);
    expect(await submit(reviewTaskId, round1(pr.repoId))).toMatchObject({ ok: true });
    expect(
      await publishReviewToGithub(
        { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost } },
        scope(),
        { taskId: task.taskId },
      ),
    ).toMatchObject({ ok: true });
    await h.drain(["review.post"]);
    expect(
      await sendReviewFixes({ db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock }, scope(), { taskId: task.taskId }),
    ).toMatchObject({ ok: true });
    expect(await stateOf(h, task.taskId)).toBe("in_review/fixing_findings");
    await agentPushes(h, task);
    for (const one of task.prs) checkRun(h, one, "test", "success");
    await h.drain(["ci.evaluate"]);
    await h.drain(["review.start"]);
    const second = await acceptReviewDispatch(reviewTaskId);
    await second.send({ kind: "turn.started", turnId: turnIdSchema.parse(`turn-${randomBytes(3).toString("hex")}`) });
    const first = await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId, round: 1 } });
    return { task, pr, reviewTaskId, firstRunId: first.id };
  };

  it("F-102/c1: a finding the next round reports again a line away, or on the same line, is that round's finding: neither resolved nor counted twice", async () => {
    const { task, pr, reviewTaskId, firstRunId } = await toRoundTwo((repoId) => [blocking(repoId, 5, "Declare the Node >= 20 requirement"), blocking(repoId, 12, "Check the token's expiry")]);
    expect(await submit(reviewTaskId, [blocking(pr.repoId, 4, "Declare the Node >= 20  requirement"), blocking(pr.repoId, 12, "Check the token's expiry")])).toMatchObject({ ok: true });
    expect(
      await publishReviewToGithub(
        { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost } },
        scope(),
        { taskId: task.taskId },
      ),
    ).toMatchObject({ ok: true });
    await h.drain(["review.post"]);
    const second = await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId, round: 2 } });
    // Round 1's copies are superseded by round 2's, which are the open ones.
    expect((await h.db.finding.findMany({ where: { reviewRunId: firstRunId }, orderBy: { line: "asc" } })).map((one) => [one.state, one.resolvedInRunId])).toEqual([
      ["superseded", second.id],
      ["superseded", second.id],
    ]);
    expect(await h.db.finding.count({ where: { reviewRun: { reviewTaskId }, state: "open" } })).toBe(2);
  });

  it("F-102/c1: each PR's earlier findings are judged against that PR's own diff, whichever PR's review posts last", async () => {
    const { task, pr, reviewTaskId, firstRunId } = await toRoundTwo((repoId) => [blocking(repoId, 5, "Declare the Node >= 20 requirement")], 2);
    const other = task.prs[1];
    if (other === undefined) throw new Error("the task has no second PR");
    // The second PR's diff has none of the first PR's files.
    h.codeHost.ci.setDiff(pr.repo, pr.number, [{ path: "src/index.ts", new: [{ start: 1, end: 20 }], old: [] }]);
    h.codeHost.ci.setDiff(other.repo, other.number, [{ path: "lib/other.ts", new: [{ start: 1, end: 5 }], old: [] }]);
    expect(await submit(reviewTaskId, [])).toMatchObject({ ok: true });
    expect(
      await publishReviewToGithub(
        { db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock, adapters: { codeHost: h.codeHost } },
        scope(),
        { taskId: task.taskId },
      ),
    ).toMatchObject({ ok: true });
    await h.drain(["review.post"]);
    // Not reported again, and still on its own PR's diff: resolved, not outdated.
    const second = await h.db.reviewRun.findFirstOrThrow({ where: { reviewTaskId, round: 2 } });
    expect(await h.db.finding.findFirstOrThrow({ where: { reviewRunId: firstRunId } })).toMatchObject({ state: "resolved", resolvedInRunId: second.id });
    expect(await completeReview({ db: h.db, jobs: h.jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, clock: h.clock }, scope(), { taskId: task.taskId })).toMatchObject({ ok: true });
    // With 0 GitHub reviewers, completing AI review marks pipeline completed while leaving subState in awaiting_human.
    expect(await stateOf(h, task.taskId)).toBe("in_review/awaiting_human");
    expect((await h.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { reviewPipelineState: true } })).reviewPipelineState).toBe("completed");
  });
});

describe("the review loop's fixes (2026-12-09): a review the budget holds says so", () => {
  it("F-100/c6: an AI review held at 100% of the budget records the budget as what it waits for, which its code task's line reads", async () => {
    const model = await h.db.agentProfile.findUniqueOrThrow({ where: { id: reviewProfileId }, select: { modelId: true } });
    if (model.modelId === null) throw new Error("the review profile has no model");
    await h.db.model.update({ where: { id: model.modelId }, data: { inputPricePerMTok: 3, outputPricePerMTok: 15 } });
    const budget = await h.db.budget.create({ data: { organizationId: h.world.organizationId, projectId: h.world.projectId, monthlyMicroUsd: 1_000_000n } });
    const spend = await h.db.spendDaily.create({
      data: { organizationId: h.world.organizationId, projectId: h.world.projectId, day: utcDayOf(h.clock.now()), modelId: model.modelId, spentMicroUsd: 1_000_000n },
    });
    try {
      const { reviewTaskId } = await reviewQueued();
      expect(await h.db.heldTurn.count({ where: { taskId: reviewTaskId, releasedAt: null } })).toBe(1);
      const row = await h.db.task.findUniqueOrThrow({ where: { id: reviewTaskId }, select: { state: true, dispatchWait: true } });
      expect(row.state).toBe("queued");
      expect(dispatchWaitFromDb(row.dispatchWait)?.code).toBe("budget-reached");
    } finally {
      await h.db.spendDaily.delete({ where: { id: spend.id } });
      await h.db.budget.delete({ where: { id: budget.id } });
    }
  });
});
