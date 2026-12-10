import { randomUUID } from "node:crypto";

import { mapMember } from "@ostra/db";
import type { SeededMember } from "@ostra/db/testing";
import { claudeConnectWords, duplicateAccountWords, PASTED_TOKEN_NAME, SUBSCRIPTION_TOKEN_LIFETIME_MS } from "@ostra/domain";
import { FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { claudeSubscriptionIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, OrganizationId, ProjectId } from "@ostra/protocol";
import { organizationIdSchema } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CLAUDE_TEXT_INPUT_MAX } from "./claude.ts";
import { shortKeyOf } from "./task-follow-up.ts";
import { createApiHarness, trpcFailure } from "../testing/index.ts";
import type { ApiHarness, AppCaller } from "../testing/index.ts";

// Milestone 12, ticket 12 (F-018/c6, c7, c10, c11): Account › Claude and Models › Keys' switch
// through the panel's API against Postgres, with the Claude account kit in memory. Every call's
// answer and every refusal is kept, so the last test can search them, the log lines and the audit
// entries for each token and code this file made.

let harness: ApiHarness;
let organizationId: OrganizationId;
let openProject: ProjectId;
let restrictedProject: ProjectId;

/** Every answer and refusal the calls below gave, as text. */
const seen: string[] = [];
/** Every token and code this file made: none may reach an answer, an error, a log line or an audit entry. */
const secrets: string[] = [];

beforeAll(async () => {
  harness = await createApiHarness();
  organizationId = organizationIdSchema.parse(harness.fixture.a.organization.id);
  openProject = projectIdSchema.parse(harness.fixture.a.openProject.id);
  restrictedProject = projectIdSchema.parse(harness.fixture.a.restrictedProject.id);
});

afterAll(async () => {
  await harness.dispose();
});

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** A new member of organization A, so each test keeps under the connect limit and its own list. */
const newMember = async (label: string, role: "admin" | "member" = "member"): Promise<SeededMember> => {
  const user = await harness.test.db.user.create({ data: { id: randomUUID(), name: label, email: `${label}-${randomUUID()}@example.com`, username: `${label}-${randomUUID().slice(0, 8)}` } });
  return mapMember(await harness.test.db.member.create({ data: { id: randomUUID(), organizationId, userId: user.id, role, createdAt: new Date() } }));
};

/** Keeps a call's answer, or its refusal, as text for the search at the end. */
const keep = async <T,>(call: Promise<T>): Promise<T> => {
  try {
    const output = await call;
    seen.push(JSON.stringify(output));
    return output;
  } catch (error) {
    seen.push(error instanceof Error ? `${error.message} ${JSON.stringify(error)}` : "unknown error");
    throw error;
  }
};

const refusal = (call: Promise<unknown>) => trpcFailure(keep(call));

/** Approves a started sign-in as an account (or an outcome) and remembers the code. */
const approve = (url: string, outcome: FakeClaudeAccount | "refused" | "unreachable"): string => {
  const code = harness.fakes.claude.approve(url, outcome);
  secrets.push(code, code.split("#")[0] ?? code);
  return code;
};

/** Sign in with Claude, start to finish, as one account. */
const connect = async (caller: AppCaller, account: FakeClaudeAccount): Promise<ClaudeSubscriptionId> => {
  const started = await keep(caller.claude.signIn.start({ renews: null }));
  const finished = await keep(caller.claude.signIn.finish({ pasted: approve(started.url, account) }));
  expect(finished.renewed).toBe(false);
  return finished.subscriptionId;
};

const listOf = async (caller: AppCaller) => (await keep(caller.claude.list())).subscriptions;

describe("Account › Claude (F-018)", () => {
  it("F-018/c6: Sign in with Claude twice gives two subscriptions; the same account again is refused, naming the one it is; a pasted token connects; each refusal says why", async () => {
    const sam = await newMember("sam");
    const caller = await harness.as(sam);
    const work = await connect(caller, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(caller, FAKE_CLAUDE_ACCOUNTS.personal);
    expect((await listOf(caller)).map((row) => [row.id, row.name, row.method, row.email, row.plan])).toEqual([
      [work, FAKE_CLAUDE_ACCOUNTS.work.email, "sign-in", FAKE_CLAUDE_ACCOUNTS.work.email, "max"],
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email, "sign-in", FAKE_CLAUDE_ACCOUNTS.personal.email, "pro"],
    ]);

    // The same account a second time: refused, naming the one it is, and nothing kept.
    const again = await keep(caller.claude.signIn.start({ renews: null }));
    expect(await refusal(caller.claude.signIn.finish({ pasted: approve(again.url, FAKE_CLAUDE_ACCOUNTS.work) }))).toEqual({
      code: "CONFLICT",
      message: duplicateAccountWords(FAKE_CLAUDE_ACCOUNTS.work.email),
    });

    // A pasted `claude setup-token` token: kept a year, the plan known from the profile read.
    const token = harness.fakes.claude.newToken();
    secrets.push(token);
    harness.fakes.claude.profile(token, { kind: "ok", plan: "pro", accountId: "acc-pasted-0003", accountEmail: null });
    const before = Date.now();
    const pasted = await keep(caller.claude.paste({ token }));
    expect(pasted.planKnown).toBe(true);
    expect(pasted.expiresAt).toBeGreaterThanOrEqual(before + SUBSCRIPTION_TOKEN_LIFETIME_MS);
    const rows = await listOf(caller);
    expect(rows.map((row) => row.id)).toEqual([work, personal, pasted.subscriptionId]);
    expect(rows[2]).toMatchObject({ name: PASTED_TOKEN_NAME, method: "pasted", email: null, plan: "pro" });

    // Renew signs in to the same account: another one is refused.
    const renew = await keep(caller.claude.signIn.start({ renews: work }));
    expect(await refusal(caller.claude.signIn.finish({ pasted: approve(renew.url, { accountId: "acc-third-0004", email: "third@example.com", plan: null }) }))).toEqual({
      code: "CONFLICT",
      message: claudeConnectWords["other-account"],
    });

    // Each refusal, by another member (the limit counts per member).
    const robin = await newMember("robin");
    const asRobin = await harness.as(robin);
    expect(await refusal(asRobin.claude.signIn.finish({ pasted: "not the code" }))).toEqual({ code: "BAD_REQUEST", message: claudeConnectWords.malformed });

    // A code from a sign-in started on another of the member's sessions.
    const started = await keep(asRobin.claude.signIn.start({ renews: null }));
    const code = approve(started.url, FAKE_CLAUDE_ACCOUNTS.work);
    const elsewhere = harness.callerFor(await harness.contextOf(robin, "another-session-of-robin"));
    expect(await refusal(elsewhere.claude.signIn.finish({ pasted: code }))).toEqual({ code: "BAD_REQUEST", message: claudeConnectWords["unknown-state"] });
    // Two members may hold the same account (Q378): Robin's own finish connects it, once.
    await keep(asRobin.claude.signIn.finish({ pasted: code }));
    expect(await refusal(asRobin.claude.signIn.finish({ pasted: code }))).toEqual({ code: "CONFLICT", message: claudeConnectWords.used });

    const late = await keep(asRobin.claude.signIn.start({ renews: null }));
    await harness.test.db.claudeSignIn.updateMany({ where: { memberId: robin.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await refusal(asRobin.claude.signIn.finish({ pasted: approve(late.url, FAKE_CLAUDE_ACCOUNTS.personal) }))).toEqual({ code: "BAD_REQUEST", message: claudeConnectWords.expired });

    const refused = await keep(asRobin.claude.signIn.start({ renews: null }));
    expect(await refusal(asRobin.claude.signIn.finish({ pasted: approve(refused.url, "refused") }))).toEqual({ code: "BAD_GATEWAY", message: claudeConnectWords["code-refused"] });
    const away = await keep(asRobin.claude.signIn.start({ renews: null }));
    expect(await refusal(asRobin.claude.signIn.finish({ pasted: approve(away.url, "unreachable") }))).toEqual({ code: "BAD_GATEWAY", message: claudeConnectWords.unreachable });

    expect(await refusal(asRobin.claude.paste({ token: "hello" }))).toEqual({ code: "BAD_REQUEST", message: claudeConnectWords["not-a-token"] });
    const unknown = harness.fakes.claude.newToken();
    secrets.push(unknown);
    expect(await refusal(asRobin.claude.paste({ token: unknown }))).toEqual({ code: "BAD_GATEWAY", message: claudeConnectWords["token-refused"] });
    const unanswered = harness.fakes.claude.newToken();
    secrets.push(unanswered);
    harness.fakes.claude.profile(unanswered, { kind: "unreachable" });
    expect(await refusal(asRobin.claude.paste({ token: unanswered }))).toEqual({ code: "BAD_GATEWAY", message: claudeConnectWords.unreachable });

    // Past 64 KiB: refused before it's read, and never echoed.
    const long = `${harness.fakes.claude.newToken()}${"q".repeat(CLAUDE_TEXT_INPUT_MAX)}`;
    for (const failure of [await refusal(asRobin.claude.paste({ token: long })), await refusal(asRobin.claude.signIn.finish({ pasted: long }))]) {
      expect(failure.code).toBe("BAD_REQUEST");
      expect(failure.message).not.toContain("qqqqqqqq");
      expect(failure.message).not.toContain(long.slice(0, 24));
    }
    // Renew of another member's: not found, as if it weren't there.
    expect(await refusal(asRobin.claude.signIn.start({ renews: work }))).toEqual({ code: "NOT_FOUND", message: claudeConnectWords["not-found"] });

    // None of the refusals kept anything: Sam's three, and Robin's one.
    expect((await listOf(caller)).map((row) => row.id)).toEqual([work, personal, pasted.subscriptionId]);
    expect(await listOf(asRobin)).toHaveLength(1);
  });

  it("F-018/c6: sign-in starts, finishes and pastes are limited per member, as other credential inputs are", async () => {
    const lee = await newMember("lee");
    const caller = await harness.as(lee);
    for (let i = 0; i < 20; i += 1) {
      await keep(caller.claude.signIn.start({ renews: null }));
    }
    expect((await refusal(caller.claude.signIn.start({ renews: null }))).code).toBe("TOO_MANY_REQUESTS");
    expect((await refusal(caller.claude.paste({ token: "hello" }))).code).toBe("TOO_MANY_REQUESTS");
    // Another member isn't held by Lee's tries.
    const other = await harness.as(await newMember("lee-colleague"));
    await keep(other.claude.signIn.start({ renews: null }));
  });

  it("F-018/c7: the list is the caller's own, in their order, each row with its fields; rename, reorder and Use for round-trip; a partial reorder, a project the caller can't open and another member's ID are refused", async () => {
    const kim = await newMember("kim");
    const caller = await harness.as(kim);
    const work = await connect(caller, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(caller, FAKE_CLAUDE_ACCOUNTS.personal);
    const now = Date.now();
    // Claude's figures from a reply, and the second at its limit.
    await harness.test.db.claudeSubscription.update({
      where: { id: work },
      data: { fiveHourUsed: 0.62, sevenDayUsed: 0.38, fiveHourResetAt: new Date(now + 2 * HOUR_MS), sevenDayResetAt: new Date(now + 3 * DAY_MS), usageStatus: "allowed", overageInUse: false, usageAt: new Date(now - 60_000) },
    });
    await harness.test.db.claudeSubscription.update({ where: { id: personal }, data: { limitedUntil: new Date(now + HOUR_MS), limitWindow: "five_hour" } });

    const list = await keep(caller.claude.list());
    expect(list.switchOn).toBe(true);
    expect(list.organizationName).toBe(harness.fixture.a.organization.name);
    const [first, second] = list.subscriptions;
    expect(first).toMatchObject({
      id: work,
      name: FAKE_CLAUDE_ACCOUNTS.work.email,
      method: "sign-in",
      email: FAKE_CLAUDE_ACCOUNTS.work.email,
      plan: "max",
      state: { kind: "ready" },
      useFor: { kind: "all-projects" },
      figures: { fiveHour: { used: 0.62, resetAt: now + 2 * HOUR_MS }, sevenDay: { used: 0.38, resetAt: now + 3 * DAY_MS }, status: "allowed", overageInUse: false, at: now - 60_000 },
      limit: null,
      share: { turns: 0, tokens: 0, tasks: 0, top: [] },
    });
    expect(first?.expiresAt).toBeGreaterThan(now + 360 * DAY_MS);
    expect(second).toMatchObject({ id: personal, state: { kind: "limited", until: now + HOUR_MS, window: "five_hour" }, limit: { until: now + HOUR_MS, window: "five_hour" }, figures: null });

    // Rename, reorder and Use for, each read back.
    await keep(caller.claude.rename({ subscriptionId: work, name: "Work" }));
    await keep(caller.claude.reorder({ subscriptionIds: [personal, work] }));
    await keep(caller.claude.useFor({ subscriptionId: work, useFor: { kind: "chosen-projects", projectIds: [openProject] } }));
    const after = await listOf(caller);
    expect(after.map((row) => [row.id, row.name])).toEqual([
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email],
      [work, "Work"],
    ]);
    expect(after[1]?.useFor).toEqual({ kind: "chosen-projects", projects: [{ id: openProject, name: harness.fixture.a.openProject.name }] });
    await keep(caller.claude.useFor({ subscriptionId: work, useFor: { kind: "all-projects" } }));
    expect((await listOf(caller))[1]?.useFor).toEqual({ kind: "all-projects" });

    // Refused, and nothing changed.
    expect((await refusal(caller.claude.reorder({ subscriptionIds: [work] }))).code).toBe("BAD_REQUEST");
    expect((await refusal(caller.claude.reorder({ subscriptionIds: [work, work] }))).code).toBe("BAD_REQUEST");
    expect((await refusal(caller.claude.useFor({ subscriptionId: work, useFor: { kind: "chosen-projects", projectIds: [restrictedProject] } }))).code).toBe("BAD_REQUEST");
    expect((await refusal(caller.claude.rename({ subscriptionId: work, name: " " }))).code).toBe("BAD_REQUEST");
    const other = await harness.as(await newMember("kim-colleague"));
    const theirs = await connect(other, FAKE_CLAUDE_ACCOUNTS.work);
    const notFound = { code: "NOT_FOUND", message: claudeConnectWords["not-found"] };
    expect(await refusal(caller.claude.rename({ subscriptionId: theirs, name: "Mine now" }))).toEqual(notFound);
    expect(await refusal(caller.claude.useFor({ subscriptionId: theirs, useFor: { kind: "all-projects" } }))).toEqual(notFound);
    expect(await refusal(caller.claude.disconnect.preview({ subscriptionId: theirs }))).toEqual(notFound);
    expect(await refusal(caller.claude.disconnect.confirm({ subscriptionId: theirs }))).toEqual(notFound);
    expect((await refusal(caller.claude.reorder({ subscriptionIds: [personal, work, theirs] }))).code).toBe("BAD_REQUEST");
    expect((await listOf(caller)).map((row) => [row.id, row.name])).toEqual([
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email],
      [work, "Work"],
    ]);
    expect((await listOf(other)).map((row) => [row.id, row.name])).toEqual([[theirs, FAKE_CLAUDE_ACCOUNTS.work.email]]);

    // Disconnect: the dialog names the tasks using it and where each goes next; then it's gone, its token with it.
    const task = await harness.test.db.task.create({
      data: { organizationId, projectId: openProject, kind: "code", source: "prompt", title: "Fix the invoice totals", prompt: "p", branchName: `ostra/${randomUUID().slice(0, 8)}-fix`, state: "running", creatorMemberId: kim.id, driverMemberId: kim.id, claudeSubscriptionPinId: personal },
      select: { id: true },
    });
    const preview = await keep(caller.claude.disconnect.preview({ subscriptionId: personal }));
    expect(preview.tasks).toEqual([{ taskId: task.id, projectId: openProject, title: "Fix the invoice totals", key: shortKeyOf(task.id), next: { kind: "subscription", subscriptionId: work, name: "Work" } }]);
    const ref = (await harness.test.db.claudeSubscription.findUniqueOrThrow({ where: { id: personal }, select: { tokenSecretRef: true } })).tokenSecretRef;
    expect(harness.fakes.secretStore.entries.has(ref)).toBe(true);
    await keep(caller.claude.disconnect.confirm({ subscriptionId: personal }));
    expect((await listOf(caller)).map((row) => row.id)).toEqual([work]);
    expect(harness.fakes.secretStore.entries.has(ref)).toBe(false);
    expect((await harness.test.db.task.findUniqueOrThrow({ where: { id: task.id }, select: { claudeSubscriptionPinId: true } })).claudeSubscriptionPinId).toBeNull();
  });
});

describe("Models › Keys' switch (F-018/c10, c11)", () => {
  it("F-018/c10: the switch reads on for an organization with no row; only an admin turns it, audited with the tasks it stops", async () => {
    // Organization B has never had a setting row.
    expect(await harness.test.db.organizationSetting.findUnique({ where: { organizationId: harness.fixture.b.organization.id } })).toBeNull();
    const adminB = await harness.as(harness.fixture.b.admin);
    expect((await keep(adminB.models.subscriptions.get())).on).toBe(true);

    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    expect((await refusal(member.models.subscriptions.get())).code).toBe("FORBIDDEN");
    expect((await refusal(member.models.subscriptions.set({ on: false }))).code).toBe("FORBIDDEN");

    // A task running on a member's subscription: turning it off says it stops after its turn.
    const payer = await newMember("ari");
    const subscription = await connect(await harness.as(payer), FAKE_CLAUDE_ACCOUNTS.work);
    const task = await harness.test.db.task.create({
      data: { organizationId, projectId: openProject, kind: "code", source: "prompt", title: "A task", prompt: "p", branchName: `ostra/${randomUUID().slice(0, 8)}-a`, state: "running", creatorMemberId: payer.id, driverMemberId: payer.id },
      select: { id: true },
    });
    await harness.test.db.session.create({ data: { organizationId, projectId: openProject, taskId: task.id, origin: "new", state: "running", paidByMemberId: payer.id, claudeSubscriptionId: subscription } });
    const running = (await keep(admin.models.subscriptions.get())).runningTasks;
    expect(running).toBeGreaterThanOrEqual(1);

    const off = await keep(admin.models.subscriptions.set({ on: false }));
    expect(off).toEqual({ on: false, runningTasks: running });
    expect((await keep(admin.models.subscriptions.get())).on).toBe(false);
    expect((await keep((await harness.as(payer)).claude.list())).switchOn).toBe(false);
    // The same again changes nothing and audits nothing.
    await keep(admin.models.subscriptions.set({ on: false }));
    const on = await keep(admin.models.subscriptions.set({ on: true }));
    expect(on.on).toBe(true);
    const entries = await harness.test.db.auditEntry.findMany({ where: { organizationId, action: "claude.subscriptions_switched" }, orderBy: { createdAt: "asc" }, select: { actorId: true, entityId: true, data: true } });
    expect(entries).toEqual([
      { actorId: harness.fixture.a.admin.id, entityId: organizationId, data: { on: false, runningTasks: running } },
      { actorId: harness.fixture.a.admin.id, entityId: organizationId, data: { on: true, runningTasks: running } },
    ]);
    // Every member's subscriptions stayed connected through it.
    expect(await harness.test.db.claudeSubscription.count({ where: { id: subscription, endedAt: null } })).toBe(1);
  });

  it("F-018/c11: an admin's calls never return a member's percentage, limit, reset, subscription name or email, or how many they have; the member's own list does", async () => {
    // Organization B, so the counts below are this test's alone.
    const bOrganization = organizationIdSchema.parse(harness.fixture.b.organization.id);
    const user = await harness.test.db.user.create({ data: { id: randomUUID(), name: "Noor", email: `noor-${randomUUID()}@example.com`, username: `noor-${randomUUID().slice(0, 8)}` } });
    const noor = mapMember(await harness.test.db.member.create({ data: { id: randomUUID(), organizationId: bOrganization, userId: user.id, role: "member", createdAt: new Date() } }));
    const asNoor = await harness.as(noor);
    const work = await connect(asNoor, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(asNoor, FAKE_CLAUDE_ACCOUNTS.personal);
    await keep(asNoor.claude.rename({ subscriptionId: work, name: "Noor's Work" }));
    const now = Date.now();
    const fiveHourReset = now + 2 * HOUR_MS + 1234;
    const sevenDayReset = now + 3 * DAY_MS + 5678;
    const limitedUntil = now + HOUR_MS + 4321;
    await harness.test.db.claudeSubscription.update({
      where: { id: work },
      data: { fiveHourUsed: 0.8731, sevenDayUsed: 0.4129, fiveHourResetAt: new Date(fiveHourReset), sevenDayResetAt: new Date(sevenDayReset), usageStatus: "allowed_warning", usageAt: new Date(now) },
    });
    await harness.test.db.claudeSubscription.update({ where: { id: personal }, data: { limitedUntil: new Date(limitedUntil), limitWindow: "seven_day" } });
    // A week's turn on it: ostra's turns and tokens are what an admin sees.
    const project = projectIdSchema.parse(harness.fixture.b.project.id);
    const task = await harness.test.db.task.create({
      data: { organizationId: bOrganization, projectId: project, kind: "code", source: "prompt", title: "Noor's task", prompt: "p", branchName: `ostra/${randomUUID().slice(0, 8)}-n`, state: "running", creatorMemberId: noor.id, driverMemberId: noor.id },
      select: { id: true },
    });
    const session = await harness.test.db.session.create({ data: { organizationId: bOrganization, projectId: project, taskId: task.id, origin: "new", state: "running", paidByMemberId: noor.id, claudeSubscriptionId: work }, select: { id: true } });
    await harness.test.db.turn.create({
      data: { organizationId: bOrganization, projectId: project, taskId: task.id, sessionId: session.id, ordinal: 1, startSeq: 1, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 4, claudeSubscriptionId: work, claudeSubscriptionName: "Noor's Work" },
    });

    const admin = await harness.as(harness.fixture.b.admin);
    const answers: string[] = [];
    const tryCall = async (call: Promise<unknown>): Promise<void> => {
      try {
        answers.push(JSON.stringify(await keep(call)));
      } catch (error) {
        answers.push(error instanceof Error ? error.message : "error");
      }
    };
    const view = await keep(admin.models.subscriptions.get());
    answers.push(JSON.stringify(view));
    const { week, ...counts } = view;
    expect(counts).toEqual({
      on: true,
      membersConnected: 1,
      members: await harness.test.db.member.count({ where: { organizationId: bOrganization, state: "active" } }),
      profilesPaid: 1,
      runningTasks: 1,
    });
    expect({ turns: week.turns, tokens: week.tokens, days: (week.end - week.start) / DAY_MS }).toEqual({ turns: 1, tokens: 1234, days: 7 });
    expect(week.end).toBeGreaterThan(now);
    await tryCall(admin.claude.list());
    for (const subscriptionId of [work, personal]) {
      await tryCall(admin.claude.disconnect.preview({ subscriptionId }));
      await tryCall(admin.claude.rename({ subscriptionId, name: "Taken" }));
      await tryCall(admin.claude.useFor({ subscriptionId, useFor: { kind: "all-projects" } }));
      await tryCall(admin.claude.signIn.start({ renews: subscriptionId }));
    }
    await tryCall(admin.claude.reorder({ subscriptionIds: [work, personal] }));
    expect(JSON.parse(answers[1] ?? "null")).toEqual({ subscriptions: [], switchOn: true, organizationName: harness.fixture.b.organization.name });

    // Searched by value: each figure, limit and reset, as a number and as a date; the names and emails.
    const values = [
      "0.8731",
      "87.31",
      "0.4129",
      "41.29",
      String(fiveHourReset),
      new Date(fiveHourReset).toISOString(),
      String(sevenDayReset),
      new Date(sevenDayReset).toISOString(),
      String(limitedUntil),
      new Date(limitedUntil).toISOString(),
      "Noor's Work",
      FAKE_CLAUDE_ACCOUNTS.work.email,
      FAKE_CLAUDE_ACCOUNTS.personal.email,
      "allowed_warning",
      "seven_day",
    ];
    const adminText = answers.join("\n");
    expect(values.filter((value) => adminText.includes(value))).toEqual([]);
    // The member's own list carries them.
    const own = JSON.stringify(await keep(asNoor.claude.list()));
    expect(["0.8731", "0.4129", String(fiveHourReset), String(sevenDayReset), String(limitedUntil), "Noor's Work", FAKE_CLAUDE_ACCOUNTS.work.email, FAKE_CLAUDE_ACCOUNTS.personal.email, "seven_day"].filter((value) => !own.includes(value))).toEqual([]);
    // Nothing the admin tried changed Noor's.
    expect((await listOf(asNoor)).map((row) => [row.id, row.name])).toEqual([
      [work, "Noor's Work"],
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email],
    ]);
  });

  it("F-018/c6, c11: no answer, refusal, log line or audit entry carries a token or a code (searched by value)", async () => {
    const issued = [...harness.fakes.claude.issued];
    expect(issued.length).toBeGreaterThan(0);
    const all = [...new Set([...secrets, ...issued])].filter((value) => value.length >= 12);
    expect(all.length).toBeGreaterThan(issued.length);
    const answers = seen.join("\n");
    const logs = JSON.stringify(harness.logs);
    const audit = JSON.stringify(await harness.test.db.auditEntry.findMany({ where: { action: { startsWith: "claude." } }, select: { data: true, entityId: true } }));
    const rows = JSON.stringify(await harness.test.db.claudeSubscription.findMany());
    const signIns = JSON.stringify(await harness.test.db.claudeSignIn.findMany());
    expect(all.filter((value) => answers.includes(value))).toEqual([]);
    expect(all.filter((value) => logs.includes(value))).toEqual([]);
    expect(all.filter((value) => audit.includes(value))).toEqual([]);
    expect(all.filter((value) => rows.includes(value) || signIns.includes(value))).toEqual([]);
    // The tokens are in the secret store, and only there.
    const stored = [...harness.fakes.secretStore.entries.values()].map((entry) => entry.value);
    expect(issued.filter((token) => stored.includes(token)).length).toBeGreaterThan(0);
    // An ID this file made shows the search would see one: the subscriptions' IDs are in the answers.
    const ids = (await harness.test.db.claudeSubscription.findMany({ select: { id: true } })).map((row) => claudeSubscriptionIdSchema.parse(row.id));
    expect(ids.some((id) => answers.includes(id))).toBe(true);
  });
});
