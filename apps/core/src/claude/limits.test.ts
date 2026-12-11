import { randomBytes, randomUUID } from "node:crypto";

import { createLogger } from "@ostra/adapter-sdk";
import type { DbEnum } from "@ostra/db";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  checkBudget,
  CONTINUE_AFTER_RESET_LINE,
  CONTINUE_LINE,
  disconnectSubscription,
  dispatchTask,
  ensureClaudeCodeSubscriptionProfile,
  finishClaudeSignIn,
  issueTaskCredentials,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  reopenOnProfile,
  reopenPlanInTx,
  reopenTask,
  sendMemberMessageInTx,
  setMemberSubscriptionsSwitch,
  setTaskSubscriptionPin,
  startClaudeSignIn,
} from "@ostra/domain";
import type { ClaudeSubscriptionDeps, MemberScope } from "@ostra/domain";
import { createFakeClaudeAccountKit, FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import { agentProfileIdSchema, clientMessageIdSchema, leaseEpochSchema, memberIdSchema, organizationIdSchema, projectIdSchema, sessionIdSchema, taskIdSchema, turnIdSchema } from "@ostra/protocol";
import type { AgentProfileId, ClaudeSubscriptionId, EventsFrame, MessageIntent, OrganizationId, ProjectId, SessionId, TaskEvent, TaskEventOf, TaskId, TurnId } from "@ostra/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { RunnerRef } from "../gateway/context.ts";
import { createIngest } from "../ingest/ingest.ts";
import type { Ingest } from "../ingest/ingest.ts";
import { createLiveTextWriter } from "../ingest/live-text.ts";
import type { LiveTextWriter } from "../ingest/live-text.ts";
import { claudeContinueHandler } from "../reactions/claude.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { jobContext } from "../testing/turns.ts";
import { dispatchPayload, seedOnlineRunner, seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

// Milestone 12, ticket 11 (F-018/c9 to c15, c17): a subscription task's turns through core's real
// ingest and its `claude.continue` handler on Postgres. The usage figures; a limit, moving on and the
// wait; the held turns; the continuation on a warm session and in a fresh box from the saved work;
// a queued task at its limits; a pin; the organization's switch; spend outside budgets; a
// subscription disconnected mid-turn; a reopen on another agent, and by another member.

let test: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let world: World;
let ingest: Ingest;
let liveText: LiveTextWriter;
let organizationId: OrganizationId;
let projectId: ProjectId;
let runner: RunnerRef;
let claudeProfileId: AgentProfileId;
const codeHost = new FakeCodeHost();
const secretStore = new FakeSecretStore();
const logged: string[] = [];
const logger = createLogger((record) => {
  logged.push(JSON.stringify(record));
});

const HOUR = 3_600_000;
let current = Date.now();
const clock = { now: () => current };
const fake = createFakeClaudeAccountKit({ now: clock.now });

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
  organizationId = organizationIdSchema.parse(fixture.a.organization.id);
  projectId = projectIdSchema.parse(fixture.a.openProject.id);
  jobs = createJobs({ databaseUrl: test.url, role: "worker", pollingIntervalSeconds: 0.5 });
  await jobs.start();
  world = await seedWorld(test.db, { codeHost, secretStore }, organizationId, projectId);
  liveText = createLiveTextWriter({ db: test.db, logger });
  ingest = createIngest({ db: test.db, jobs, notices: postgresChangeNotices, clock, liveText, logger, outbox: postgresCommandOutbox, audit: postgresAuditLog });
  runner = await seedOnlineRunner(test.db, organizationId, { kind: "personal", memberId: fixture.a.admin.id }, 50);
  const made = await ensureClaudeCodeSubscriptionProfile(test.db, organizationId);
  if (made === null) {
    throw new Error("this build's catalog has no Claude Code");
  }
  claudeProfileId = made;
});

beforeEach(async () => {
  await test.db.claudeSubscription.deleteMany({ where: { organizationId } });
});

afterAll(async () => {
  await liveText.stop();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await test.dispose();
});

// ---------- seeds ----------

const newMember = async (label: string): Promise<MemberScope> => {
  const suffix = randomUUID().slice(0, 8);
  const user = await test.db.user.create({ data: { id: randomUUID(), name: label, email: `${label}-${suffix}@example.com`, username: `${label}-${suffix}` } });
  const member = await test.db.member.create({ data: { id: randomUUID(), organizationId, userId: user.id, role: "member", createdAt: new Date() } });
  return { organizationId, memberId: memberIdSchema.parse(member.id), role: "member", projectRoles: new Map() };
};

const adminScope = (): MemberScope => ({ organizationId, memberId: memberIdSchema.parse(fixture.a.admin.id), role: "admin", projectRoles: new Map() });

const ports = () => ({ jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock });

const deps = (scope: MemberScope): ClaudeSubscriptionDeps => ({ db: test.db, scope, kit: fake.kit, adapters: { secretStore }, ...ports() });

const connect = async (scope: MemberScope, account: FakeClaudeAccount): Promise<ClaudeSubscriptionId> => {
  const authSessionId = `panel-${randomUUID()}`;
  const start = await startClaudeSignIn(deps(scope), { authSessionId, renews: null });
  if (!start.ok) {
    throw new Error(start.message);
  }
  const finished = await finishClaudeSignIn(deps(scope), { authSessionId, pasted: fake.approve(start.url, account) });
  if (!finished.ok) {
    throw new Error(finished.message);
  }
  return finished.subscriptionId;
};

type Seeded = { readonly taskId: TaskId; readonly sessionId: SessionId; readonly organizationId: OrganizationId; readonly boxId: string };

/** A running Claude Code task its payer started, on the runner's lease in a host worktree (one ordered command queue), its session paid by them on `subscriptionId`. */
const subscriptionTask = async (
  payer: MemberScope,
  subscriptionId: ClaudeSubscriptionId | null,
  options: { readonly pinId?: ClaudeSubscriptionId; readonly taskState?: DbEnum.TaskState; readonly sessionState?: DbEnum.SessionState } = {},
): Promise<Seeded> => {
  const task = await test.db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "code",
      source: "prompt",
      title: "Tidy the README",
      prompt: "Tidy the README",
      branchName: `ostra/${randomBytes(4).toString("hex")}-tidy`,
      state: options.taskState ?? "running",
      creatorMemberId: payer.memberId,
      driverMemberId: payer.memberId,
      claudeSubscriptionPinId: options.pinId ?? null,
    },
  });
  const box = await test.db.box.create({ data: { organizationId, projectId, taskId: task.id, runnerId: runner.runnerId, executor: "host", state: "ready" } });
  await test.db.lease.create({ data: { organizationId, projectId, taskId: task.id, epoch: 1, runnerId: runner.runnerId, boxId: box.id, state: "active" } });
  await test.db.task.update({ where: { id: task.id }, data: { leaseEpoch: 1 } });
  const session = await test.db.session.create({
    data: {
      organizationId,
      projectId,
      taskId: task.id,
      boxId: box.id,
      agentProfileId: claudeProfileId,
      origin: "new",
      state: options.sessionState ?? "running",
      paidByMemberId: payer.memberId,
      claudeSubscriptionId: subscriptionId,
      subscriptionModel: "claude-opus-5-5",
    },
  });
  return { taskId: taskIdSchema.parse(task.id), sessionId: sessionIdSchema.parse(session.id), organizationId, boxId: box.id };
};

// ---------- the runner's events, through the real ingest ----------

const turnId = (n: number): TurnId => turnIdSchema.parse(`turn-${String(n)}`);
const started = (n: number): TaskEvent => ({ kind: "turn.started", turnId: turnId(n) });
const ended = (n: number): TaskEvent => ({ kind: "turn.ended", turnId: turnId(n), stopReason: "end_turn" });
const limitedAt = (n: number, subscriptionId: ClaudeSubscriptionId, window: "five_hour" | "seven_day", resetAt: number | null): TaskEvent => ({
  kind: "turn.limited",
  turnId: turnId(n),
  subscriptionId,
  window,
  resetAt,
});

type Driver = { readonly send: (...events: TaskEvent[]) => Promise<void>; readonly sendAt: (at: number, ...events: TaskEvent[]) => Promise<void> };

/** Sends a session's events as its runner does, numbered from 1, at the lease's epoch 1. */
const driver = (task: { readonly sessionId: SessionId }): Driver => {
  let seq = 0;
  const sendAt = async (at: number, ...events: TaskEvent[]): Promise<void> => {
    const frame: EventsFrame = {
      type: "events",
      events: events.map((event) => {
        seq += 1;
        return { sessionId: task.sessionId, sessionSeq: seq, leaseEpoch: 1, at, event };
      }),
    };
    for (const reply of await ingest(runner, frame)) {
      if (reply.type !== "ack" || reply.resendFrom !== undefined) {
        throw new Error(`the batch wasn't saved: ${JSON.stringify(reply)}`);
      }
    }
  };
  return { sendAt, send: (...events) => sendAt(current, ...events) };
};

// ---------- reads ----------

const sessionSubscription = async (task: Seeded): Promise<string | null> =>
  (await test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { claudeSubscriptionId: true } })).claudeSubscriptionId;

const commandsOf = (task: Seeded) => test.db.command.findMany({ where: { taskId: task.taskId }, orderBy: { seq: "asc" }, select: { kind: true, body: true } });

const kindsOf = async (task: Seeded): Promise<readonly string[]> => (await commandsOf(task)).map((command) => command.kind);

const steerBodySchema = z.object({ text: z.string(), intent: z.string() });
const steersOf = async (task: Seeded): Promise<readonly { readonly text: string; readonly intent: string }[]> =>
  (await commandsOf(task)).flatMap((command) => {
    const body = steerBodySchema.safeParse(command.body);
    return command.kind === "steer" && body.success ? [{ text: body.data.text, intent: body.data.intent }] : [];
  });

const movedLines = async (task: Seeded) =>
  (await test.db.event.findMany({ where: { taskId: task.taskId, kind: "subscription.moved" }, orderBy: { seq: "asc" }, select: { payload: true } })).map((row) => row.payload);

const waitOf = (task: Seeded) => test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { limitResetAt: true, limitWindow: true } });

const openItems = (task: Seeded) =>
  test.db.needsYouItem.findMany({ where: { taskId: task.taskId, reason: "subscription_unavailable", state: "open" }, select: { audience: true } });

const continuationsSchema = z.array(z.object({ created_on: z.date(), start_after: z.date() }));
/** The `claude.continue` jobs queued for a task, each with its delay (the queue schedules on the database's own clock). */
const continuations = async (task: Seeded) =>
  continuationsSchema.parse(await test.db.$queryRaw`SELECT created_on, start_after FROM pgboss.job WHERE name = 'claude.continue' AND data->>'taskId' = ${task.taskId} ORDER BY created_on`);

/** The queue's `claude.continue` for a task, run by core's handler as the queue would. */
const runContinue = (task: Seeded): Promise<void> =>
  claudeContinueHandler({ db: test.db, ...ports() })(jobContext("claude.continue", { organizationId, taskId: task.taskId, at: current }, logger));

/** A member's message, PR comment or keep working, as their panel or the comment's webhook sends it. */
const message = (scope: MemberScope, task: Seeded, text: string, intent: MessageIntent = "message") =>
  test.db.$transaction((tx) =>
    sendMemberMessageInTx(ports(), tx, scope, { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text, intent, sender: intent === "pr-comment" ? "anyone" : "driver" }),
  );

const heldTurns = (task: Seeded) => test.db.usageLimitHeldTurn.count({ where: { taskId: task.taskId, releasedAt: null } });

/** The idle rule: the warm box stops after its idle minutes, its session ends with the work saved, and the task is in review. */
const idleStop = async (task: Seeded): Promise<void> => {
  await test.db.session.update({ where: { id: task.sessionId }, data: { state: "ended", outcome: "with_changes", endedAt: new Date(current) } });
  await test.db.lease.updateMany({ where: { taskId: task.taskId, state: "active" }, data: { state: "ended", endedAt: new Date(current), endReason: "session_ended" } });
  await test.db.box.update({ where: { id: task.boxId }, data: { state: "released", releasedAt: new Date(current) } });
  await test.db.task.update({ where: { id: task.taskId }, data: { state: "in_review", subState: "waiting_for_reviewer" } });
};

const usage = (subscriptionId: ClaudeSubscriptionId, fiveHour: number, sevenDay: number, status: TaskEventOf<"subscription.usage">["status"] = "allowed"): TaskEventOf<"subscription.usage"> => ({
  kind: "subscription.usage",
  subscriptionId,
  fiveHour: { used: fiveHour, resetAt: current + 2 * HOUR },
  sevenDay: { used: sevenDay, resetAt: current + 72 * HOUR },
  status,
  overageInUse: false,
});

const figuresOf = (subscriptionId: ClaudeSubscriptionId) =>
  test.db.claudeSubscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { fiveHourUsed: true, sevenDayUsed: true, usageStatus: true, usageAt: true } });

// ---------- the usage figures ----------

describe("a subscription's usage figures (F-018/c11)", () => {
  it("F-018/c11: scripted subscription.usage events for two subscriptions update only each one's figures, the latest by time; an older event doesn't overwrite, and no figure reaches a log line", async () => {
    const sam = await newMember("sam-usage");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, work);
    const events = driver(task);
    const at = current;
    await events.sendAt(at, usage(work, 0.42, 0.18));
    await events.sendAt(at + 1_000, usage(personal, 0.07, 0.61, "allowed_warning"));
    expect(await figuresOf(work)).toEqual({ fiveHourUsed: 0.42, sevenDayUsed: 0.18, usageStatus: "allowed", usageAt: new Date(at) });
    expect(await figuresOf(personal)).toEqual({ fiveHourUsed: 0.07, sevenDayUsed: 0.61, usageStatus: "allowed_warning", usageAt: new Date(at + 1_000) });
    // A newer reply for Work, then an older one arriving late: the newer stands, and Personal's are untouched.
    await events.sendAt(at + 5_000, usage(work, 0.55, 0.2));
    await events.sendAt(at + 2_000, usage(work, 0.1, 0.1));
    expect(await figuresOf(work)).toEqual({ fiveHourUsed: 0.55, sevenDayUsed: 0.2, usageStatus: "allowed", usageAt: new Date(at + 5_000) });
    expect(await figuresOf(personal)).toEqual({ fiveHourUsed: 0.07, sevenDayUsed: 0.61, usageStatus: "allowed_warning", usageAt: new Date(at + 1_000) });
    // The figures are Sam's alone: no log line carries one.
    expect(logged.filter((line) => /fiveHour|sevenDay|0\.55|0\.61/.test(line))).toEqual([]);
  });
});

// ---------- at a limit: moving on, the wait, the continuation ----------

describe("moving on at a limit, the wait and the continuation (F-018/c12, c13, c9)", () => {
  it("F-018/c12: a turn.limited on Work moves an Automatic task to Personal (the line, credentials.changed, the next turn at once); with both at their limits it waits until the earlier reset; a message, a PR comment and keep working are held and sent at the reset in order; the continuation runs on a warm session, and from saved work in a fresh box, back on Work once it reset; a queued task of the same member starts when its choice allows; a null reset falls back to the window's known reset", async () => {
    const sam = await newMember("sam-limit");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, work);
    const events = driver(task);

    // Turn 1 meets Work's 5-hour limit: on to Personal at once, with ostra's line as the next turn.
    const workReset = current + HOUR;
    await events.send(started(1), limitedAt(1, work, "five_hour", workReset));
    expect(await sessionSubscription(task)).toBe(personal);
    expect(await kindsOf(task)).toEqual(["credentials_changed", "steer"]);
    expect(await steersOf(task)).toEqual([{ text: CONTINUE_LINE, intent: "message" }]);
    expect(await movedLines(task)).toEqual([expect.objectContaining({ change: "moved-on", fromSubscriptionId: work, toSubscriptionId: personal, window: "five_hour" })]);
    const first = await test.db.turn.findFirstOrThrow({ where: { sessionId: task.sessionId, ordinal: 1 }, select: { stopReason: true, claudeSubscriptionId: true } });
    expect(first).toEqual({ stopReason: "limited", claudeSubscriptionId: work });

    // Turn 2 meets Personal's weekly limit with no reset named: its latest known weekly reset binds.
    const personalWeekly = current + 4 * HOUR;
    await events.send({ ...usage(personal, 0.9, 0.99), sevenDay: { used: 0.99, resetAt: personalWeekly } }, started(2), limitedAt(2, personal, "seven_day", null));
    expect((await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: personal }, select: { limitedUntil: true } })).limitedUntil).toEqual(new Date(personalWeekly));
    // Both at their limits: the task waits for the earlier reset, Work's, on Work.
    expect(await waitOf(task)).toEqual({ limitResetAt: new Date(workReset), limitWindow: "five_hour" });
    expect(await sessionSubscription(task)).toBe(work);
    const [continuation] = await continuations(task);
    expect(Math.abs((continuation === undefined ? 0 : continuation.start_after.getTime() - continuation.created_on.getTime()) - HOUR)).toBeLessThan(5_000);
    expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "waiting", toSubscriptionId: work, resetAt: workReset }));

    // Meanwhile a message, a PR comment and keep working are held, and nothing is sent.
    const before = (await commandsOf(task)).length;
    expect(await message(sam, task, "Also fix the typo in the title")).toMatchObject({ ok: true, held: true });
    expect(await message(sam, task, "@ostra please rename the helper", "pr-comment")).toMatchObject({ ok: true, held: true });
    expect(await message(sam, task, "Keep working on it", "keep-working")).toMatchObject({ ok: true, held: true });
    expect(await heldTurns(task)).toBe(3);
    expect(await commandsOf(task)).toHaveLength(before);

    // Work resets: the continuation runs on the warm session, on Work, the held turns in order.
    current = workReset + 1_000;
    await runContinue(task);
    expect(await sessionSubscription(task)).toBe(work);
    expect((await steersOf(task)).slice(1)).toEqual([
      { text: "Also fix the typo in the title", intent: "message" },
      { text: "@ostra please rename the helper", intent: "pr-comment" },
      { text: "Keep working on it", intent: "keep-working" },
    ]);
    expect(await waitOf(task)).toEqual({ limitResetAt: null, limitWindow: null });
    expect(await heldTurns(task)).toBe(0);
    expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "continued", toSubscriptionId: work }));

    // A queued task of Sam's while Work is at its limit again and Personal still is: it waits for Work's reset, then starts.
    const nextReset = current + HOUR;
    await events.send(started(3), limitedAt(3, work, "five_hour", nextReset));
    expect(await waitOf(task)).toEqual({ limitResetAt: new Date(nextReset), limitWindow: "five_hour" });
    const queued = await subscriptionTask(sam, work, { taskState: "queued", sessionState: "starting" });
    await test.db.lease.updateMany({ where: { taskId: queued.taskId }, data: { state: "ended", endedAt: new Date(current), endReason: "superseded" } });
    await test.db.task.update({ where: { id: queued.taskId }, data: { leaseEpoch: 0 } });
    const offered = await test.db.$transaction((tx) => dispatchTask({ tx, ...ports() }, dispatchPayload(queued, 1)));
    expect(offered).toMatchObject({ ok: false, error: "no-runner", message: "subscription-limit" });
    const [queuedContinuation] = await continuations(queued);
    expect(Math.abs((queuedContinuation === undefined ? 0 : queuedContinuation.start_after.getTime() - queuedContinuation.created_on.getTime()) - HOUR)).toBeLessThan(5_000);

    // A message held before the idle rule stops the box; the box stops while the task waits.
    expect(await message(sam, task, "And update the changelog")).toMatchObject({ ok: true, held: true });
    await idleStop(task);

    // Work resets: the continuation reopens the task from its saved work in a fresh box, on Work,
    // with the held message replayed, as Sam's; the queued task is offered again.
    current = nextReset + 1_000;
    await runContinue(task);
    const fresh = await test.db.session.findFirstOrThrow({ where: { taskId: task.taskId, id: { not: task.sessionId } }, select: { id: true, state: true, paidByMemberId: true, claudeSubscriptionId: true } });
    expect(fresh).toEqual({ id: fresh.id, state: "starting", paidByMemberId: sam.memberId, claudeSubscriptionId: work });
    const replayed = await test.db.event.findMany({ where: { taskId: task.taskId, sessionId: fresh.id, kind: "user.message" }, select: { payload: true } });
    expect(replayed.map((row) => row.payload)).toEqual([expect.objectContaining({ text: "And update the changelog", replayed: true, memberId: sam.memberId })]);
    const reopened = await test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { state: true, driverMemberId: true, limitResetAt: true } });
    expect(reopened).toEqual({ state: "queued", driverMemberId: sam.memberId, limitResetAt: null });
    const audit = await test.db.auditEntry.findFirstOrThrow({ where: { entityId: task.taskId, action: "task.reopened" }, select: { actorKind: true } });
    expect(audit.actorKind).toBe("system");
    const plan = await test.db.$transaction((tx) => reopenPlanInTx(tx, { id: task.taskId, organizationId }, { id: fresh.id, agentProfileId: claudeProfileId }, "claude-code", undefined, current));
    expect(plan.step).not.toBe("resumed");
    expect(await test.db.$queryRaw`SELECT 1 FROM pgboss.job WHERE name = 'task.dispatch' AND data->>'sessionId' = ${fresh.id}`).toHaveLength(1);

    await runContinue(queued);
    expect(await test.db.$queryRaw`SELECT 1 FROM pgboss.job WHERE name = 'task.dispatch' AND data->>'taskId' = ${queued.taskId}`).toHaveLength(1);
  });

  it("F-018/c13: a pinned task waits at its subscription's limit and continues on it at its reset; a pin changed in Properties applies from the next turn", async () => {
    const sam = await newMember("sam-pin");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, personal, { pinId: personal });
    const events = driver(task);

    // Pinned to Personal: at its limit the task waits, though Work is free.
    const reset = current + 2 * HOUR;
    await events.send(started(1), limitedAt(1, personal, "five_hour", reset));
    expect(await sessionSubscription(task)).toBe(personal);
    expect(await waitOf(task)).toEqual({ limitResetAt: new Date(reset), limitWindow: "five_hour" });
    expect(await kindsOf(task)).toEqual([]);

    // At the reset it continues on Personal, with ostra's line.
    current = reset + 1_000;
    await runContinue(task);
    expect(await sessionSubscription(task)).toBe(personal);
    expect(await steersOf(task)).toEqual([{ text: CONTINUE_AFTER_RESET_LINE, intent: "message" }]);

    // The next turn runs; the pin changes to Work in Properties: this turn stays on Personal, the next is Work's.
    await events.send(started(2));
    expect(await setTaskSubscriptionPin({ db: test.db, ...ports() }, sam, { taskId: task.taskId, subscriptionId: work })).toEqual({ ok: true });
    expect(await sessionSubscription(task)).toBe(personal);
    expect(await kindsOf(task)).toEqual(["steer"]);
    await events.send(ended(2));
    expect(await sessionSubscription(task)).toBe(work);
    expect(await kindsOf(task)).toEqual(["steer", "credentials_changed"]);
    await events.send(started(3));
    const turns = await test.db.turn.findMany({ where: { sessionId: task.sessionId }, orderBy: { ordinal: "asc" }, select: { claudeSubscriptionId: true } });
    expect(turns.map((turn) => turn.claudeSubscriptionId)).toEqual([personal, personal, work]);
  });

  it("F-018/c9: a move, the continuation and a reopen by another member still bill the starter", async () => {
    const sam = await newMember("sam-bills");
    const priya = await newMember("priya-steers");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    // Another organization's subscription, which org A's task must never reach.
    const orgBScope: MemberScope = { organizationId: organizationIdSchema.parse(fixture.b.organization.id), memberId: memberIdSchema.parse(fixture.b.admin.id), role: "admin", projectRoles: new Map() };
    const priyas = await connect(orgBScope, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(sam, work);
    await test.db.task.update({ where: { id: task.taskId }, data: { driverMemberId: priya.memberId } });
    const events = driver(task);

    // A move at Work's limit: on to Sam's Personal.
    await events.send(started(1), limitedAt(1, work, "five_hour", current + HOUR));
    expect(await sessionSubscription(task)).toBe(personal);
    // Personal at its limit too: the wait, then the continuation at Work's reset, on Work.
    await events.send(started(2), limitedAt(2, personal, "five_hour", current + 3 * HOUR));
    current += HOUR + 1_000;
    await runContinue(task);
    expect(await sessionSubscription(task)).toBe(work);
    expect((await test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { paidByMemberId: true } })).paidByMemberId).toBe(sam.memberId);

    // Priya reopens it once it stopped: the new session is still Sam's, on Sam's subscription.
    await idleStop(task);
    const reopened = await test.db.$transaction((tx) =>
      reopenTask({ tx, scope: priya, ...ports() }, { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: "Rename the helper too" }),
    );
    if (!reopened.ok) {
      throw new Error(reopened.message);
    }
    const session = await test.db.session.findUniqueOrThrow({ where: { id: reopened.sessionId }, select: { paidByMemberId: true, claudeSubscriptionId: true, subscriptionModel: true } });
    expect(session).toEqual({ paidByMemberId: sam.memberId, claudeSubscriptionId: work, subscriptionModel: "claude-opus-5-5" });
    expect(session.claudeSubscriptionId).not.toBe(priyas);
  });
});

// ---------- the switch, spend, a subscription gone, a reopen on another agent ----------

describe("the switch, spend, a subscription gone and a reopen on another agent (F-018/c10, c14, c15, c17)", () => {
  it("F-018/c14: each turn records the subscription that paid it; a subscription task's turns leave SpendDaily and every budget unchanged, and its spend cap stops it on tokens", async () => {
    const sam = await newMember("sam-spend");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    // A project budget already spent: a subscription turn never meets it.
    const budget = await test.db.budget.create({ data: { organizationId, projectId, monthlyMicroUsd: 1n } });
    try {
      const task = await subscriptionTask(sam, work);
      const spendBefore = await test.db.spendDaily.findMany({ where: { organizationId } });
      const call: TaskEvent = { kind: "usage.recorded", providerId: null, modelId: null, inputTokens: 1_200, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
      await driver(task).send(started(1), call, call, ended(1));
      const name = (await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work }, select: { name: true } })).name;
      const turn = await test.db.turn.findFirstOrThrow({ where: { sessionId: task.sessionId }, select: { claudeSubscriptionId: true, claudeSubscriptionName: true, inputTokens: true, outputTokens: true, spentMicroUsd: true } });
      expect(turn).toEqual({ claudeSubscriptionId: work, claudeSubscriptionName: name, inputTokens: 2_400, outputTokens: 600, spentMicroUsd: 0 });
      expect((await test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { spentMicroUsd: true } })).spentMicroUsd).toBe(0);
      expect((await test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { spentMicroUsd: true } })).spentMicroUsd).toBe(0);
      expect(await test.db.spendDaily.findMany({ where: { organizationId } })).toEqual(spendBefore);
      expect(await test.db.budgetNotice.count({ where: { budgetId: budget.id } })).toBe(0);
      // The spent budget holds no turn of the task.
      const gate = await test.db.$transaction((tx) => checkBudget(tx, { organizationId, projectId, modelId: null, origin: "message", now: current, payment: { taskId: task.taskId } }));
      expect(gate).toEqual({ kind: "open" });
      // The spend cap counts its tokens: past the token cap, a reopen is refused.
      await idleStop(task);
      const reopen = (capTokens: number) =>
        test.db.$transaction((tx) =>
          reopenTask(
            { tx, scope: sam, ...ports(), spendCap: { capMicroUsd: 1_000_000_000, capTokens } },
            { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: "Carry on" },
          ),
        );
      expect(await reopen(2_000)).toMatchObject({ ok: false, error: "spend-cap-reached" });
      expect(await reopen(10_000)).toMatchObject({ ok: true });
    } finally {
      await test.db.budget.delete({ where: { id: budget.id } });
    }
  });

  it("F-018/c15: disconnecting the subscription in use mid-turn moves the task to the next at once and the old token is in no later request; disconnecting the last one lets the turn finish, then the task waits and nothing moves it; connecting one again continues it", async () => {
    const priya = await newMember("priya-disconnect");
    const work = await connect(priya, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(priya, FAKE_CLAUDE_ACCOUNTS.personal);
    const workRef = (await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work }, select: { tokenSecretRef: true } })).tokenSecretRef;
    const workToken = secretStore.entries.get(workRef)?.value ?? "";
    expect(workToken).not.toBe("");
    const task = await subscriptionTask(priya, work);
    const events = driver(task);
    await events.send(started(1));

    // Work disconnected mid-turn: the session moves to Personal at once, and the runner is told.
    expect(await disconnectSubscription(deps(priya), { subscriptionId: work })).toEqual({ ok: true });
    expect(await sessionSubscription(task)).toBe(personal);
    expect(await kindsOf(task)).toEqual(["credentials_changed"]);
    // The next fetch answers Personal's token; Work's is in nothing it gets, and is gone from the store.
    const issued = await test.db.$transaction((tx) =>
      issueTaskCredentials(
        { tx, audit: postgresAuditLog, clock, adapters: { codeHost, secretStore, modelProvider: new FakeModelProvider() }, mcpToken: () => "ostra-mcp-test" },
        { taskId: task.taskId, leaseEpoch: leaseEpochSchema.parse(1), runnerId: runner.runnerId },
      ),
    );
    if (!issued.ok) {
      throw new Error(issued.message);
    }
    expect(issued.credentials.model.subscriptionId).toBe(personal);
    expect(JSON.stringify(issued.credentials)).not.toContain(workToken);
    expect(secretStore.entries.has(workRef)).toBe(false);

    // The last one disconnected mid-turn: nothing stops the turn, and it finishes.
    expect(await disconnectSubscription(deps(priya), { subscriptionId: personal })).toEqual({ ok: true });
    expect(await kindsOf(task)).toEqual(["credentials_changed"]);
    await events.send(ended(1));
    expect((await test.db.turn.findFirstOrThrow({ where: { sessionId: task.sessionId }, select: { stopReason: true } })).stopReason).toBe("end_turn");
    // Then it waits with Priya's needs-you; a message is held, and nothing moves it to another member or a key.
    expect(await openItems(task)).toEqual([{ audience: "driver" }]);
    expect(await message(priya, task, "Then add a test")).toMatchObject({ ok: true, held: true });
    const waiting = await test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { claudeSubscriptionId: true, providerId: true, paidByMemberId: true } });
    expect(waiting).toEqual({ claudeSubscriptionId: null, providerId: null, paidByMemberId: priya.memberId });
    expect(await kindsOf(task)).toEqual(["credentials_changed"]);

    // Connecting one again continues it: the held message goes, on the new subscription.
    const back = await connect(priya, FAKE_CLAUDE_ACCOUNTS.personal);
    expect(await continuations(task)).not.toHaveLength(0);
    await runContinue(task);
    expect(await sessionSubscription(task)).toBe(back);
    expect(await openItems(task)).toEqual([]);
    expect(await kindsOf(task)).toEqual(["credentials_changed", "credentials_changed", "steer"]);
    expect(await steersOf(task)).toEqual([{ text: "Then add a test", intent: "message" }]);
  });

  it("F-018/c15: with none left, Reopen on a profile paid by a key stops and reopens the task in one transaction; a refused one sends the runner nothing and leaves it waiting", async () => {
    const sam = await newMember("sam-none-left");
    const priya = await newMember("priya-none-left");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(sam, work, { sessionState: "idle" });
    // Sam's last one is gone between turns: the task waits with his needs-you.
    expect(await disconnectSubscription(deps(sam), { subscriptionId: work })).toEqual({ ok: true });
    expect(await openItems(task)).toEqual([{ audience: "driver" }]);
    const before = await kindsOf(task);
    const archived = await test.db.agentProfile.create({ data: { organizationId, name: `Archived ${randomUUID()}`, adapter: "opencode", archivedAt: new Date(current) }, select: { id: true } });
    const reopenOn = (profileId: string) =>
      test.db.$transaction((tx) =>
        reopenOnProfile({ tx, scope: priya, ...ports() }, { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), agentProfileId: agentProfileIdSchema.parse(profileId) }),
      );
    const stateOf = () => test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { state: true, agentProfileId: true } });

    // Refused: the stop is rolled back with the reopen, so the runner is sent nothing and the task waits as before.
    expect(await reopenOn(archived.id)).toMatchObject({ ok: false, error: "profile-not-allowed" });
    expect(await kindsOf(task)).toEqual(before);
    expect(await stateOf()).toEqual({ state: "running", agentProfileId: null });
    expect((await test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { state: true } })).state).toBe("idle");
    expect(await openItems(task)).toEqual([{ audience: "driver" }]);
    expect(await test.db.auditEntry.count({ where: { action: "task.stopped", entityId: task.taskId } })).toBe(0);

    // Moved to OpenCode on a key: the runner's stop and the reopen commit together; nobody's subscription pays.
    const moved = await reopenOn(world.profileId);
    if (!moved.ok) {
      throw new Error(moved.message);
    }
    expect(moved.stopped).toBe(true);
    expect(await kindsOf(task)).toEqual([...before, "stop"]);
    const after = await stateOf();
    expect(after.agentProfileId).toBe(world.profileId);
    expect(after.state).not.toBe("stopped");
    expect(await test.db.session.findUniqueOrThrow({ where: { id: moved.sessionId }, select: { agentProfileId: true, paidByMemberId: true, claudeSubscriptionId: true } })).toEqual({
      agentProfileId: world.profileId,
      paidByMemberId: null,
      claudeSubscriptionId: null,
    });
    expect(await openItems(task)).toEqual([]);
    expect(await test.db.auditEntry.count({ where: { action: "task.stopped", entityId: task.taskId } })).toBe(1);
  });

  it("F-018/c17: a Claude Code task reopened on an OpenCode profile, and back, starts in a fresh box from the rebuild template", async () => {
    const sam = await newMember("sam-agents");
    const priya = await newMember("priya-agents");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(sam, work);
    await test.db.session.update({ where: { id: task.sessionId }, data: { archiveBlobId: null } });
    await idleStop(task);
    const reopenOn = async (profileId: string) => {
      await test.db.task.update({ where: { id: task.taskId }, data: { agentProfileId: profileId } });
      const reopened = await test.db.$transaction((tx) =>
        reopenTask({ tx, scope: priya, ...ports() }, { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: "Carry on with the other agent" }),
      );
      if (!reopened.ok) {
        throw new Error(reopened.message);
      }
      const adapter = (await test.db.agentProfile.findUniqueOrThrow({ where: { id: profileId }, select: { adapter: true } })).adapter;
      const plan = await test.db.$transaction((tx) => reopenPlanInTx(tx, { id: task.taskId, organizationId }, { id: reopened.sessionId, agentProfileId: profileId }, adapter, undefined, current));
      const session = await test.db.session.findUniqueOrThrow({ where: { id: reopened.sessionId }, select: { paidByMemberId: true, claudeSubscriptionId: true } });
      // The idle rule again, so the next reopen has something to reopen.
      await test.db.session.update({ where: { id: reopened.sessionId }, data: { state: "ended", outcome: "with_changes", endedAt: new Date((current += 1_000)) } });
      await test.db.task.update({ where: { id: task.taskId }, data: { state: "in_review", subState: "waiting_for_reviewer" } });
      return { plan, session };
    };
    // On to OpenCode: a key pays, and the box is the template's.
    const onOpenCode = await reopenOn(world.profileId);
    expect(onOpenCode.plan).toEqual({ step: "rebuilt", reason: "other-agent" });
    expect(onOpenCode.session).toEqual({ paidByMemberId: null, claudeSubscriptionId: null });
    // Back to Claude Code: the template again, and Sam pays though Priya reopened it.
    const back = await reopenOn(claudeProfileId);
    expect(back.plan).toEqual({ step: "rebuilt", reason: "other-agent" });
    expect(back.session).toEqual({ paidByMemberId: sam.memberId, claudeSubscriptionId: work });
  });

  it("F-018/c10: turning the switch off with three running subscription tasks lets each finish its turn, then wait with the needs-you; only an admin turns it, audited; on again continues them", async () => {
    const sam = await newMember("sam-switch");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const tasks = [await subscriptionTask(sam, work), await subscriptionTask(sam, work), await subscriptionTask(sam, work)];
    const drivers = tasks.map((task) => driver(task));
    for (const events of drivers) {
      await events.send(started(1));
    }
    expect(await setMemberSubscriptionsSwitch({ db: test.db, ...ports() }, sam, { on: false })).toMatchObject({ ok: false, error: "forbidden" });
    try {
      const off = await setMemberSubscriptionsSwitch({ db: test.db, ...ports() }, adminScope(), { on: false });
      expect(off).toMatchObject({ ok: true, on: false });
      expect(off.ok && off.runningTasks).toBeGreaterThanOrEqual(3);
      const audit = await test.db.auditEntry.findMany({ where: { organizationId, action: "claude.subscriptions_switched" }, select: { actorId: true, data: true } });
      expect(audit).toEqual([{ actorId: fixture.a.admin.id, data: { on: false, runningTasks: off.ok ? off.runningTasks : -1 } }]);
      // Each turn goes on: no stop, no item yet.
      for (const task of tasks) {
        expect(await kindsOf(task)).toEqual([]);
        expect(await openItems(task)).toEqual([]);
      }
      // Each finishes its turn, then waits with its starter's needs-you.
      for (const events of drivers) {
        await events.send(ended(1));
      }
      for (const task of tasks) {
        expect(await openItems(task)).toEqual([{ audience: "driver" }]);
        expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "unavailable", unavailable: "switch-off" }));
      }
      const [first] = tasks;
      if (first === undefined) {
        throw new Error("no task");
      }
      expect(await message(sam, first, "One more thing")).toMatchObject({ ok: true, held: true });
      // Sam's subscription is still connected, its token still stored.
      const row = await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work }, select: { endedAt: true, tokenSecretRef: true } });
      expect(row.endedAt).toBeNull();
      expect(secretStore.entries.has(row.tokenSecretRef)).toBe(true);

      // On again: each continues, and the held message goes.
      expect(await setMemberSubscriptionsSwitch({ db: test.db, ...ports() }, adminScope(), { on: true })).toMatchObject({ ok: true, on: true });
      for (const task of tasks) {
        expect(await continuations(task)).not.toHaveLength(0);
        await runContinue(task);
        expect(await openItems(task)).toEqual([]);
      }
      expect(await steersOf(first)).toEqual([{ text: "One more thing", intent: "message" }]);
    } finally {
      await test.db.organizationSetting.upsert({ where: { organizationId }, create: { organizationId, memberClaudeSubscriptions: true }, update: { memberClaudeSubscriptions: true } });
    }
  });
});
