import { randomUUID } from "node:crypto";

import { mapMember } from "@ostra/db";
import type { SeededMember } from "@ostra/db/testing";
import { modelNameSchema, reopenCarryOnText, SUBSCRIPTION_PROFILE_WORDS } from "@ostra/domain";
import { FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { agentProfileIdSchema, clientMessageIdSchema, organizationIdSchema, projectIdSchema, turnIdSchema } from "@ostra/protocol";
import type { AgentProfileId, ClaudeSubscriptionId, OrganizationId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NEARLY_USED } from "./new-task.ts";
import { UNSEEN_SUBSCRIPTION_ID } from "./task-paid-by.ts";
import { appendEvent, createApiHarness, seedLease, seedPersonalRunner, seedTask, trpcFailure } from "../testing/index.ts";
import type { ApiHarness, AppCaller } from "../testing/index.ts";

// Milestone 12, ticket 13 (F-018/c5, c9, c11, c13, c14, c18): Claude Code through the task and
// profile APIs against Postgres, with the Claude account kit in memory. Sam starts tasks on his own
// Claude subscriptions; Lee, a colleague on the same project, and an organization admin see who pays
// and nothing of which subscription, its figures, its limits or its resets.

let harness: ApiHarness;
let organizationId: OrganizationId;
let openProject: ProjectId;
let restrictedProject: ProjectId;
let sam: SeededMember;
let lee: SeededMember;
let asSam: AppCaller;
let asLee: AppCaller;
let asAdmin: AppCaller;
/** The built-in "Claude Code" profile the first connect made, paid by members' subscriptions. */
let subscriptionProfile: AgentProfileId;
/** An OpenCode profile paid by a key. */
let keyProfile: AgentProfileId;
/** Sam's three, in his order: the third kept to the restricted project. */
let acme: ClaudeSubscriptionId;
let home: ClaudeSubscriptionId;
let northwind: ClaudeSubscriptionId;

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** A new member of organization A, with their own Claude list. */
const newMember = async (label: string): Promise<SeededMember> => {
  const user = await harness.test.db.user.create({ data: { id: randomUUID(), name: label, email: `${label.toLowerCase()}-${randomUUID()}@example.com`, username: `${label.toLowerCase()}-${randomUUID().slice(0, 8)}` } });
  return mapMember(await harness.test.db.member.create({ data: { id: randomUUID(), organizationId, userId: user.id, role: "member", createdAt: new Date() } }));
};

/** Lists a member on the restricted project, so Use for may keep a subscription to it. */
const listOnRestricted = async (member: SeededMember): Promise<void> => {
  await harness.test.db.projectMember.create({ data: { organizationId, projectId: restrictedProject, memberId: member.id, role: "member" } });
};

/** Sign in with Claude, start to finish, as one account, then names it. */
const connect = async (caller: AppCaller, account: FakeClaudeAccount, name: string): Promise<ClaudeSubscriptionId> => {
  const started = await caller.claude.signIn.start({ renews: null });
  const finished = await caller.claude.signIn.finish({ pasted: harness.fakes.claude.approve(started.url, account) });
  await caller.claude.rename({ subscriptionId: finished.subscriptionId, name });
  return finished.subscriptionId;
};

/** A plain profile for `agentProfiles.save`, the fields each case changes on top. */
const profileInput = (name: string) => ({
  name,
  adapter: "opencode",
  modelId: null,
  instructions: null,
  approvalRules: [],
  planFirst: false,
  access: { kind: "everyone" as const },
  mcpServers: [],
  skills: [],
});

const stepOf = async (caller: AppCaller) => (await caller.setup.status()).steps.find((step) => step.id === "model-provider");

beforeAll(async () => {
  harness = await createApiHarness();
  organizationId = organizationIdSchema.parse(harness.fixture.a.organization.id);
  openProject = projectIdSchema.parse(harness.fixture.a.openProject.id);
  restrictedProject = projectIdSchema.parse(harness.fixture.a.restrictedProject.id);
  sam = await newMember("Sam");
  lee = await newMember("Lee");
  await listOnRestricted(sam);
  asSam = await harness.as(sam);
  asLee = await harness.as(lee);
  asAdmin = await harness.as(harness.fixture.a.admin);
});

afterAll(async () => {
  await harness.dispose();
});

describe("the checklist's model step (F-018/c18)", () => {
  it("F-018/c18: the checklist's step reads done by a subscription, and names the profile it made", async () => {
    // A fresh organization: no model provider, no subscription.
    expect(await stepOf(asAdmin)).toMatchObject({ state: "open", claude: null });

    acme = await connect(asSam, FAKE_CLAUDE_ACCOUNTS.work, "Acme seat");
    const made = await harness.test.db.agentProfile.findFirstOrThrow({
      where: { organizationId, builtIn: true, adapter: "claude-code", paidBy: "member_subscription" },
      select: { id: true, name: true },
    });
    subscriptionProfile = agentProfileIdSchema.parse(made.id);
    expect(await stepOf(asAdmin)).toMatchObject({ state: "done", claude: { profileId: subscriptionProfile, profileName: "Claude Code" } });
    // Every member reads the same step.
    expect(await stepOf(asLee)).toMatchObject({ state: "done", claude: { profileId: subscriptionProfile } });
    // Organization B's checklist holds nothing of A's.
    expect(await stepOf(await harness.as(harness.fixture.b.admin))).toMatchObject({ state: "open", claude: null });

    home = await connect(asSam, FAKE_CLAUDE_ACCOUNTS.personal, "Home seat");
    northwind = await connect(asSam, { accountId: "acc-northwind-0003", email: "sam@northwind.example", plan: null }, "Northwind seat");
    await asSam.claude.useFor({ subscriptionId: northwind, useFor: { kind: "chosen-projects", projectIds: [restrictedProject] } });
  });
});

describe("profiles and agents (F-018/c5)", () => {
  it("F-018/c5: agentProfiles.save returns each refusal as its typed error; agents.list gives Claude's models for a subscription profile", async () => {
    const agents = await asLee.agents.list();
    const claude = agents.find((agent) => agent.adapter === "claude-code");
    const opencode = agents.find((agent) => agent.adapter === "opencode");
    if (claude === undefined || opencode === undefined) {
      throw new Error("the catalog ships OpenCode and Claude Code");
    }
    expect(agents.map((agent) => agent.adapter)).toEqual(["opencode", "claude-code"]);
    expect({ memberSubscription: claude.memberSubscription, models: claude.subscriptionModels.map((model) => model.displayName) }).toEqual({
      memberSubscription: true,
      models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5"],
    });
    expect(claude.subscriptionModels.map((model) => model.name)).toContainEqual(modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" }));
    expect({ memberSubscription: opencode.memberSubscription, models: opencode.subscriptionModels }).toEqual({ memberSubscription: false, models: [] });

    // The built-in profile names one of those models, and pays by members' subscriptions.
    const builtIn = await asAdmin.agentProfiles.get({ profileId: subscriptionProfile });
    expect(builtIn).toMatchObject({ paidBy: "member-subscription", provider: null, agentOptions: {} });
    expect(claude.subscriptionModels.map((model) => model.name)).toContainEqual(builtIn.modelName);
    // The editor's line: how many members connected one, to an admin; to a member, nothing.
    expect(builtIn.memberSubscriptions).toMatchObject({ on: true, membersConnected: 1, organizationName: harness.fixture.a.organization.name });
    expect((await asLee.agentProfiles.get({ profileId: subscriptionProfile })).memberSubscriptions).toBeNull();

    // Each refusal, typed and saying what to change.
    expect(await trpcFailure(asAdmin.agentProfiles.save({ ...profileInput("Subscribed OpenCode"), paidBy: "member-subscription" }))).toEqual({
      code: "BAD_REQUEST",
      message: `${opencode.name} is paid by a provider's key only.`,
    });
    expect(
      await trpcFailure(
        asAdmin.agentProfiles.save({ ...profileInput("Claude on GPT"), adapter: "claude-code", paidBy: "member-subscription", modelName: modelNameSchema.parse({ kind: "catalog", catalogId: "openai/gpt-5" }) }),
      ),
    ).toEqual({ code: "BAD_REQUEST", message: `On a subscription, ${claude.name} offers Claude Opus 5.5, Claude Sonnet 5.5, Claude Haiku 5.5.` });
    const keyless = await trpcFailure(asAdmin.agentProfiles.save({ ...profileInput("Claude on no key"), adapter: "claude-code", paidBy: "key" }));
    expect(keyless.code).toBe("BAD_REQUEST");
    expect(keyless.message).toMatch(new RegExp(`^${claude.name} needs a provider that speaks `));
    // A member can't save at all.
    expect((await trpcFailure(asLee.agentProfiles.save({ ...profileInput("Lee's"), adapter: "claude-code", paidBy: "member-subscription", modelName: claude.subscriptionModels[0]?.name ?? null }))).code).toBe("FORBIDDEN");

    // A valid one of each, round-tripped with its options.
    const sonnet = claude.subscriptionModels[1]?.name ?? null;
    const saved = await asAdmin.agentProfiles.save({ ...profileInput("Claude Sonnet, subscribed"), adapter: "claude-code", paidBy: "member-subscription", modelName: sonnet, agentOptions: {} });
    expect(await asAdmin.agentProfiles.get({ profileId: saved.profileId })).toMatchObject({ adapter: "claude-code", paidBy: "member-subscription", modelName: sonnet });
    keyProfile = agentProfileIdSchema.parse((await asAdmin.agentProfiles.save(profileInput("OpenCode on a key"))).profileId);
    expect((await asAdmin.agentProfiles.get({ profileId: keyProfile })).paidBy).toBe("key");

    // The picker's facts: a subscription profile says why an automation can't use it.
    const picker = await asLee.agentProfiles.forStart({ projectId: openProject, kind: "code" });
    expect(picker.find((row) => row.profileId === subscriptionProfile)).toMatchObject({ paidBy: "member-subscription", providerName: null, automationRefusal: SUBSCRIPTION_PROFILE_WORDS });
    expect(picker.find((row) => row.profileId === keyProfile)).toMatchObject({ paidBy: "key", automationRefusal: null });
  });
});

describe("New task's Claude line (F-018/c9, c11, c13)", () => {
  const lineFor = (caller: AppCaller, projectId: ProjectId, pin: ClaudeSubscriptionId | null = null) => caller.newTask.claudeLine({ projectId, profileId: subscriptionProfile, pin });
  /** When Sam's task would start, from a line that must be ready. */
  const startsOf = async (projectId: ProjectId, pin: ClaudeSubscriptionId | null = null) => {
    const line = await lineFor(asSam, projectId, pin);
    if (line.state !== "ready") {
      throw new Error(`expected a ready line, got ${line.state}`);
    }
    return line.starts;
  };

  it("F-018/c9: newTask.claudeLine says why a start can't happen (none connected, none allowed for the project, ended); a key's profile has no line", async () => {
    const kim = await newMember("Kim");
    await listOnRestricted(kim);
    const asKim = await harness.as(kim);
    const names = { organizationName: harness.fixture.a.organization.name, projectName: harness.fixture.a.openProject.name };
    expect(await lineFor(asKim, openProject)).toEqual({ state: "unavailable", reason: "none-connected", ...names, endedAt: null });

    const kept = await connect(asKim, { accountId: "acc-kim-0005", email: "kim@example.org", plan: null }, "Kim's seat");
    await asKim.claude.useFor({ subscriptionId: kept, useFor: { kind: "chosen-projects", projectIds: [restrictedProject] } });
    expect(await lineFor(asKim, openProject)).toEqual({ state: "unavailable", reason: "none-for-project", ...names, endedAt: null });
    expect(await lineFor(asKim, restrictedProject)).toMatchObject({ state: "ready", allowed: [{ id: kept, name: "Kim's seat" }], showPaidBy: false });

    const endedAt = Date.now() - HOUR;
    await harness.test.db.claudeSubscription.update({ where: { id: kept }, data: { endedAt: new Date(endedAt), endedReason: "expired" } });
    expect(await lineFor(asKim, restrictedProject)).toEqual({
      state: "unavailable",
      reason: "all-ended",
      organizationName: harness.fixture.a.organization.name,
      projectName: harness.fixture.a.restrictedProject.name,
      endedAt,
    });

    expect(await asKim.newTask.claudeLine({ projectId: openProject, profileId: keyProfile, pin: null })).toEqual({ state: "key" });
    // A project the caller can't open, or another organization's profile, is not found.
    expect((await trpcFailure(lineFor(asLee, restrictedProject))).code).toBe("NOT_FOUND");
    const elsewhere = await (await harness.as(harness.fixture.b.admin)).agentProfiles.save(profileInput("B's own"));
    expect((await trpcFailure(asSam.newTask.claudeLine({ projectId: openProject, profileId: elsewhere.profileId, pin: null }))).code).toBe("NOT_FOUND");
  });

  it("F-018/c11, c13: the line gives the caller's own figures only, amber from 90% where the task may pause; Paid by's choices appear with two or more allowed and not with one", async () => {
    const db = harness.test.db;
    const now = Date.now();
    const acmeReset = now + 2 * HOUR + 1111;
    await db.claudeSubscription.update({ where: { id: acme }, data: { fiveHourUsed: 0.62, fiveHourResetAt: new Date(acmeReset), sevenDayUsed: 0.3, sevenDayResetAt: new Date(now + 3 * DAY), usageAt: new Date(now) } });
    await db.claudeSubscription.update({ where: { id: home }, data: { fiveHourUsed: 0.18, fiveHourResetAt: new Date(now + 4 * HOUR), usageAt: new Date(now) } });

    // Automatic: the first one, its nearer window, and where it moves at the limit.
    expect(await lineFor(asSam, openProject)).toEqual({
      state: "ready",
      projectName: harness.fixture.a.openProject.name,
      allowed: [
        { id: acme, name: "Acme seat", nearer: { window: "five_hour", used: 0.62, resetAt: acmeReset }, limit: null },
        { id: home, name: "Home seat", nearer: { window: "five_hour", used: 0.18, resetAt: now + 4 * HOUR }, limit: null },
      ],
      notAllowed: ["Northwind seat"],
      showPaidBy: true,
      pin: null,
      starts: { kind: "now", on: acme, nearlyUsed: false, amber: false, next: home, passed: [] },
    });

    // From 90%: on Automatic with another to move to it's plain; pinned there, amber.
    await db.claudeSubscription.update({ where: { id: acme }, data: { fiveHourUsed: NEARLY_USED } });
    expect(await startsOf(openProject)).toMatchObject({ kind: "now", on: acme, nearlyUsed: true, amber: false, next: home });
    expect(await lineFor(asSam, openProject, acme)).toMatchObject({ pin: acme, starts: { kind: "now", on: acme, nearlyUsed: true, amber: true, next: null } });
    await db.claudeSubscription.update({ where: { id: acme }, data: { fiveHourUsed: 0.8999 } });
    expect(await startsOf(openProject, acme)).toMatchObject({ nearlyUsed: false, amber: false });

    // Acme at its limit: Automatic starts on Home now; pinned to Acme, it starts at the reset, and Automatic would start it now.
    const acmeUntil = now + HOUR + 2222;
    await db.claudeSubscription.update({ where: { id: acme }, data: { limitedUntil: new Date(acmeUntil), limitWindow: "five_hour" } });
    expect(await lineFor(asSam, openProject)).toMatchObject({
      allowed: [{ id: acme, limit: { until: acmeUntil, window: "five_hour" } }, { id: home, limit: null }],
      starts: { kind: "now", on: home, nearlyUsed: false, amber: false, next: null, passed: [acme] },
    });
    expect(await startsOf(openProject, acme)).toEqual({ kind: "later", on: acme, resetAt: acmeUntil, window: "five_hour", automaticNow: home });

    // Both at their limits: the earliest reset, on the one that resets first.
    const homeUntil = now + 30 * 60_000;
    await db.claudeSubscription.update({ where: { id: home }, data: { limitedUntil: new Date(homeUntil), limitWindow: "seven_day" } });
    expect(await startsOf(openProject)).toEqual({ kind: "later", on: home, resetAt: homeUntil, window: "seven_day", automaticNow: null });
    await db.claudeSubscription.updateMany({ where: { id: { in: [acme, home] } }, data: { limitedUntil: null, limitWindow: null } });

    // A pin to one the project may not use reads as Automatic.
    expect(await lineFor(asSam, openProject, northwind)).toMatchObject({ pin: null, starts: { kind: "now", on: acme } });

    // One allowed: no Paid by.
    await asSam.claude.useFor({ subscriptionId: home, useFor: { kind: "chosen-projects", projectIds: [restrictedProject] } });
    expect(await lineFor(asSam, openProject)).toMatchObject({ showPaidBy: false, allowed: [{ id: acme }], notAllowed: ["Home seat", "Northwind seat"], starts: { kind: "now", on: acme, next: null } });
    await asSam.claude.useFor({ subscriptionId: home, useFor: { kind: "all-projects" } });

    // Another member's line, on the same project and profile, holds nothing of Sam's.
    const lees = JSON.stringify(await lineFor(asLee, openProject));
    expect(["Acme seat", "Home seat", "Northwind seat", acme, home, northwind, "0.8999", String(acmeReset)].filter((value) => lees.includes(value))).toEqual([]);
  });

  it("F-018/c9: New task's start check and runner choices read a subscription profile as the start does: no key to find, and the member's own runner may run it", async () => {
    // No provider serves Claude's models here, so a key's check would say "no key": a subscription needs none.
    expect(await asSam.tasks.startCheck({ projectId: openProject, profileId: subscriptionProfile })).toEqual({ kind: "open", providerName: "" });
    const runnerId = await seedPersonalRunner(harness, sam.id, "sams-laptop");
    const choices = await asSam.tasks.runnerChoices({ projectId: openProject, profileId: subscriptionProfile });
    expect(choices.personal.find((one) => one.runnerId === runnerId)?.reason).not.toBe("provider-not-allowed");
  });
});

describe("a task on Sam's subscriptions, to Sam and to others (F-018/c9, c11, c13, c14)", () => {
  /** Sam's running task on the subscription profile: two turns, one on each of two subscriptions, a limit and a move between them. */
  const seedSamsTask = async () => {
    const db = harness.test.db;
    const task = await seedTask(harness, { organizationId, projectId: openProject, creatorMemberId: sam.id, driverMemberId: sam.id, state: "running" });
    await db.task.update({ where: { id: task.taskId }, data: { agentProfileId: subscriptionProfile } });
    await db.session.update({ where: { id: task.sessionId }, data: { paidByMemberId: sam.id, claudeSubscriptionId: acme } });
    const at = { organizationId, projectId: openProject };
    const turn = (ordinal: number, subscription: ClaudeSubscriptionId, name: string) =>
      db.turn.create({
        data: { organizationId, projectId: openProject, taskId: task.taskId, sessionId: task.sessionId, ordinal, startSeq: ordinal, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 4, claudeSubscriptionId: subscription, claudeSubscriptionName: name },
        select: { id: true },
      });
    const first = await turn(1, acme, "Acme seat");
    const usageReset = Date.now() + 2 * HOUR + 1234;
    const limitReset = Date.now() + 3 * HOUR + 4321;
    await appendEvent(harness, task, at, { kind: "subscription.usage", subscriptionId: acme, fiveHour: { used: 0.8731, resetAt: usageReset }, sevenDay: null, status: "allowed_warning", overageInUse: false });
    await appendEvent(harness, task, at, { kind: "turn.limited", turnId: turnIdSchema.parse(first.id), subscriptionId: acme, window: "five_hour", resetAt: limitReset });
    await appendEvent(harness, task, at, { kind: "subscription.moved", change: "moved-on", fromSubscriptionId: acme, toSubscriptionId: home, window: "five_hour", resetAt: limitReset, unavailable: null });
    await db.session.update({ where: { id: task.sessionId }, data: { claudeSubscriptionId: home } });
    const second = await turn(2, home, "Home seat");
    return { task, first: turnIdSchema.parse(first.id), second: turnIdSchema.parse(second.id), usageReset, limitReset };
  };

  it("F-018/c9, c11, c14: paidBy names the starter to every viewer; which subscription, its figures, limits and resets reach the payer and no one else; Spend is none", async () => {
    const { task, first, second, usageReset, limitReset } = await seedSamsTask();

    // Sam: his own view, every turn's subscription by the name it ran under, every event as stored.
    const moved = await harness.test.db.event.findFirstOrThrow({ where: { taskId: task.taskId, kind: "subscription.moved" }, select: { occurredAt: true } });
    const own = await asSam.tasks.get({ taskId: task.taskId });
    expect(own.paidBy).toEqual({
      kind: "member-subscription",
      payer: { memberId: sam.id, name: "Sam" },
      yours: true,
      held: 0,
      own: {
        pin: null,
        inUse: { id: home, name: "Home seat", since: moved.occurredAt.getTime() },
        order: [
          { id: acme, name: "Acme seat" },
          { id: home, name: "Home seat" },
        ],
        names: { [acme]: "Acme seat", [home]: "Home seat", [northwind]: "Northwind seat" },
        wait: null,
      },
    });
    expect(own.spend.paidBySubscription).toBe(true);
    expect(own.usage?.turns.map((turn) => [turn.turnId, turn.onSubscription, turn.subscription])).toEqual([
      [first, true, { id: acme, name: "Acme seat" }],
      [second, true, { id: home, name: "Home seat" }],
    ]);
    const ownHistory = (await asSam.tasks.history({ taskId: task.taskId })).events.map((stored) => stored.event);
    expect(ownHistory).toContainEqual(expect.objectContaining({ kind: "subscription.usage", subscriptionId: acme }));
    expect(ownHistory).toContainEqual(expect.objectContaining({ kind: "turn.limited", subscriptionId: acme, resetAt: limitReset }));
    expect(ownHistory).toContainEqual(expect.objectContaining({ kind: "subscription.moved", fromSubscriptionId: acme, toSubscriptionId: home }));

    // Lee, on the same project, and an organization admin: who pays, and nothing of which.
    for (const caller of [asLee, asAdmin]) {
      const seen = await caller.tasks.get({ taskId: task.taskId });
      expect(seen.paidBy).toEqual({ kind: "member-subscription", payer: { memberId: sam.id, name: "Sam" }, yours: false, held: 0, own: null });
      expect(seen.spend.paidBySubscription).toBe(true);
      expect(seen.usage?.turns.map((turn) => [turn.onSubscription, turn.subscription])).toEqual([
        [true, null],
        [true, null],
      ]);
      const history = (await caller.tasks.history({ taskId: task.taskId })).events.map((stored) => stored.event);
      expect(history.filter((event) => event.kind === "subscription.usage")).toEqual([]);
      expect(history).toContainEqual(expect.objectContaining({ kind: "turn.limited", subscriptionId: UNSEEN_SUBSCRIPTION_ID, window: "five_hour", resetAt: null }));
      expect(history).toContainEqual(expect.objectContaining({ kind: "subscription.moved", change: "moved-on", fromSubscriptionId: null, toSubscriptionId: null, window: "five_hour", resetAt: null }));
    }

    // Searched by value: every answer Lee and the admin got, the admin's Insights and runners too.
    const answers: unknown[] = [];
    for (const caller of [asLee, asAdmin]) {
      answers.push(
        await caller.tasks.get({ taskId: task.taskId }),
        await caller.tasks.history({ taskId: task.taskId }),
        await caller.tasks.eventLog({ taskId: task.taskId }),
      );
    }
    answers.push(
      await asAdmin.insights.subscriptions({ projectId: null, period: { kind: "preset", days: 30 } }),
      await asAdmin.insights.get({ projectId: openProject, period: { kind: "preset", days: 30 } }),
      await asAdmin.runners.list(),
    );
    const text = JSON.stringify(answers);
    const values = [
      "Acme seat",
      "Home seat",
      "Northwind seat",
      acme,
      home,
      northwind,
      "0.8731",
      "87.31",
      String(usageReset),
      new Date(usageReset).toISOString(),
      String(limitReset),
      new Date(limitReset).toISOString(),
      FAKE_CLAUDE_ACCOUNTS.work.email,
      FAKE_CLAUDE_ACCOUNTS.personal.email,
      "allowed_warning",
    ];
    expect(values.filter((value) => text.includes(value))).toEqual([]);
  });

  it("F-018/c14: insights.subscriptions sums turns and tokens per member across their subscriptions, by project, for admins only", async () => {
    // Kai pays for one task in the restricted project, on his only subscription.
    const kai = await newMember("Kai");
    await listOnRestricted(kai);
    const kais = await connect(await harness.as(kai), { accountId: "acc-kai-0006", email: "kai@example.org", plan: null }, "Kai's seat");
    const task = await seedTask(harness, { organizationId, projectId: restrictedProject, creatorMemberId: kai.id, driverMemberId: kai.id });
    await harness.test.db.session.update({ where: { id: task.sessionId }, data: { paidByMemberId: kai.id, claudeSubscriptionId: kais } });
    await harness.test.db.turn.create({
      data: { organizationId, projectId: restrictedProject, taskId: task.taskId, sessionId: task.sessionId, ordinal: 1, startSeq: 1, inputTokens: 600, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, claudeSubscriptionId: kais, claudeSubscriptionName: "Kai's seat" },
    });

    const period = { kind: "preset", days: 30 } as const;
    const all = await asAdmin.insights.subscriptions({ projectId: null, period });
    // Sam: the previous test's task, two turns on two subscriptions, 1234 tokens each.
    expect(all.members).toEqual([
      { memberId: sam.id, name: "Sam", tasks: 1, turns: 2, tokens: 2468, shareOfTokens: 2468 / 3168 },
      { memberId: kai.id, name: "Kai", tasks: 1, turns: 1, tokens: 700, shareOfTokens: 700 / 3168 },
    ]);
    expect(all.tokens).toBe(3168);
    expect((await asAdmin.insights.subscriptions({ projectId: restrictedProject, period })).members.map((row) => [row.memberId, row.tokens])).toEqual([[kai.id, 700]]);
    expect((await trpcFailure(asLee.insights.subscriptions({ projectId: null, period }))).code).toBe("FORBIDDEN");
    expect((await trpcFailure(asSam.insights.subscriptions({ projectId: openProject, period }))).code).toBe("FORBIDDEN");
    // Organization B's admin sees none of A's members.
    expect((await (await harness.as(harness.fixture.b.admin)).insights.subscriptions({ projectId: null, period })).members).toEqual([]);
  });

  it("F-018/c13: tasks.setSubscriptionPin is the starter's alone and refuses a subscription not allowed for the project", async () => {
    const { task } = await seedSamsTask();
    const pinOf = async () => (await harness.test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { claudeSubscriptionPinId: true } })).claudeSubscriptionPinId;

    expect(await trpcFailure(asLee.tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: home }))).toMatchObject({ code: "FORBIDDEN" });
    expect(await trpcFailure(asAdmin.tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: null }))).toMatchObject({ code: "FORBIDDEN" });
    expect(await trpcFailure(asSam.tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: northwind }))).toEqual({
      code: "BAD_REQUEST",
      message: "That Claude subscription isn't used for this project, or it ended.",
    });
    expect((await trpcFailure((await harness.as(harness.fixture.b.admin)).tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: null }))).code).toBe("NOT_FOUND");
    expect(await pinOf()).toBeNull();

    expect(await asSam.tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: home })).toEqual({ subscriptionId: home });
    expect(await pinOf()).toBe(home);
    expect((await asSam.tasks.get({ taskId: task.taskId })).paidBy).toMatchObject({ own: { pin: { id: home, name: "Home seat" } } });
    // To others, still nothing of which.
    expect((await asLee.tasks.get({ taskId: task.taskId })).paidBy).toMatchObject({ yours: false, own: null });

    await asSam.tasks.setSubscriptionPin({ taskId: task.taskId, subscriptionId: null });
    expect(await pinOf()).toBeNull();
    expect(await harness.test.db.auditEntry.count({ where: { organizationId, action: "claude.pin_changed", entityId: task.taskId } })).toBe(2);
  });

  it("F-018/c9: a task its subscriptions can't pay for reopens on a profile paid by a key; an archived profile is refused", async () => {
    const stopped = await seedTask(harness, { organizationId, projectId: openProject, creatorMemberId: sam.id, driverMemberId: sam.id, state: "stopped", sessionState: "ended" });
    await harness.test.db.task.update({ where: { id: stopped.taskId }, data: { agentProfileId: subscriptionProfile } });
    const archived = await asAdmin.agentProfiles.save(profileInput("Archived OpenCode"));
    await asAdmin.agentProfiles.archive({ profileId: archived.profileId });
    const reopen = (agentProfileId: AgentProfileId) =>
      asSam.tasks.reopen({ taskId: stopped.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: "Carry on with the key", intent: "message", agentProfileId });
    const stateOf = () => harness.test.db.task.findUniqueOrThrow({ where: { id: stopped.taskId }, select: { state: true, agentProfileId: true } });

    expect((await trpcFailure(reopen(archived.profileId))).code).toBe("FORBIDDEN");
    expect(await stateOf()).toEqual({ state: "stopped", agentProfileId: subscriptionProfile });
    await reopen(keyProfile);
    expect(await stateOf()).toMatchObject({ agentProfileId: keyProfile });
    expect((await stateOf()).state).not.toBe("stopped");
  });
});

describe("Reopen on a profile paid by a key, as one call (F-018/c15, Q366)", () => {
  it("F-018/c15: a task none of its starter's subscriptions can pay stops and reopens on a key's profile in one call; a refused profile leaves it working, never stopped", async () => {
    const db = harness.test.db;
    // Sam's task waits between turns: none of his subscriptions can pay, and a runner holds it.
    const task = await seedTask(harness, { organizationId, projectId: openProject, creatorMemberId: sam.id, driverMemberId: sam.id, state: "running", sessionState: "idle" });
    await db.task.update({ where: { id: task.taskId }, data: { agentProfileId: subscriptionProfile } });
    await db.session.update({ where: { id: task.sessionId }, data: { paidByMemberId: sam.id } });
    const runner = await seedPersonalRunner(harness, sam.id, "sams-desktop");
    await seedLease(harness, task, organizationId, openProject, runner);
    const item = await db.needsYouItem.create({ data: { organizationId, projectId: openProject, taskId: task.taskId, reason: "subscription_unavailable", audience: "driver" }, select: { id: true } });
    const archived = await asAdmin.agentProfiles.save(profileInput("Archived key profile"));
    await asAdmin.agentProfiles.archive({ profileId: archived.profileId });
    const stateOf = () => db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { state: true, agentProfileId: true, driverMemberId: true } });
    const stops = () => db.auditEntry.count({ where: { organizationId, action: "task.stopped", entityId: task.taskId } });
    const call = (caller: AppCaller, agentProfileId: AgentProfileId) => caller.tasks.reopenOnProfile({ taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), agentProfileId });

    // Refused: the task is as it was, still running on Sam's profile, never stopped, its item open.
    expect(await trpcFailure(call(asLee, archived.profileId))).toEqual({ code: "FORBIDDEN", message: "You may not use that agent profile, or it's archived: pick another" });
    expect(await stateOf()).toEqual({ state: "running", agentProfileId: subscriptionProfile, driverMemberId: sam.id });
    expect(await stops()).toBe(0);
    expect(await db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { state: true } })).toEqual({ state: "idle" });
    expect(await db.needsYouItem.findUniqueOrThrow({ where: { id: item.id }, select: { state: true } })).toEqual({ state: "open" });
    expect(await db.lease.count({ where: { taskId: task.taskId, state: "active" } })).toBe(1);
    expect((await trpcFailure((await harness.as(harness.fixture.b.admin)).tasks.reopenOnProfile({ taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), agentProfileId: keyProfile }))).code).toBe("NOT_FOUND");

    // Lee moves it to the key's profile: stopped, then reopened on it, with no words of his own. (This
    // harness's outbox is in memory, outside the transaction; core's test, `limits.test.ts`, shows a
    // refused call leaves no command for the runner in Postgres.)
    harness.fakes.outbox.clear();
    const moved = await call(asLee, keyProfile);
    expect(moved.stopped).toBe(true);
    const after = await stateOf();
    expect(after).toMatchObject({ agentProfileId: keyProfile, driverMemberId: lee.id });
    expect(after.state).not.toBe("stopped");
    expect(await stops()).toBe(1);
    expect(await db.session.findUniqueOrThrow({ where: { id: moved.sessionId }, select: { agentProfileId: true, paidByMemberId: true, claudeSubscriptionId: true } })).toEqual({
      agentProfileId: keyProfile,
      paidByMemberId: null,
      claudeSubscriptionId: null,
    });
    expect(await db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { state: true } })).not.toEqual({ state: "idle" });
    expect(await db.lease.count({ where: { taskId: task.taskId, state: "active" } })).toBe(0);
    expect(harness.fakes.outbox.commands).toMatchObject([{ runnerId: runner, kind: "stop", body: { taskId: task.taskId, sessionId: task.sessionId } }]);
    expect(await db.needsYouItem.findUniqueOrThrow({ where: { id: item.id }, select: { state: true } })).toEqual({ state: "dismissed" });
    const message = await db.event.findFirstOrThrow({ where: { taskId: task.taskId, sessionId: moved.sessionId, kind: "user.message" }, select: { payload: true } });
    expect(message.payload).toMatchObject({ memberId: lee.id, text: reopenCarryOnText, reopen: true });

    // A task that's already stopped just reopens: nothing to stop.
    const stopped = await seedTask(harness, { organizationId, projectId: openProject, creatorMemberId: sam.id, driverMemberId: sam.id, state: "stopped", sessionState: "ended" });
    await db.task.update({ where: { id: stopped.taskId }, data: { agentProfileId: subscriptionProfile } });
    const again = await asSam.tasks.reopenOnProfile({ taskId: stopped.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), agentProfileId: keyProfile, text: "Carry on with the key" });
    expect(again.stopped).toBe(false);
    expect((await db.task.findUniqueOrThrow({ where: { id: stopped.taskId }, select: { agentProfileId: true } })).agentProfileId).toBe(keyProfile);
  });
});

describe("a runner's agents (F-018)", () => {
  it("F-018/c3: runners.get lists a runner's agents at their pins, their images by name, and History's agent; prepareAgent is an admin's or the runner's owner's", async () => {
    const runner = await seedPersonalRunner(harness, sam.id, "sams-laptop");
    await harness.test.db.runner.update({
      where: { id: runner },
      data: { minor: 11, agents: [{ name: "claude-code", version: "0.116.0", state: "available", image: null }, { name: "opencode", version: "1.0.0", state: "ready", image: null }] },
    });
    const view = await asAdmin.runners.get({ runnerId: runner });
    const claudePackages = [
      { name: "@agentclientprotocol/claude-agent-acp", version: "0.116.0" },
      { name: "@anthropic-ai/claude-agent-sdk", version: "0.3.337" },
      { name: "@agentclientprotocol/sdk", version: "2.13.2" },
    ];
    expect(view.agents).toEqual([
      { name: "claude-code", displayName: "Claude Code", bundled: false, pin: "0.116.0", packages: claudePackages, version: "0.116.0", state: "available", imageDigest: null, progress: null, failure: null, declined: false },
      { name: "opencode", displayName: "OpenCode", bundled: true, pin: null, packages: [], version: "1.0.0", state: "ready", imageDigest: null, progress: null, failure: null, declined: false },
    ]);
    expect(view.agentImages).toEqual([]);

    // An image built here is named by the tag the runner gives it; one the install named is its own base.
    const base = `sha256:${"9c41e2a07d3b".padEnd(64, "0")}`;
    const built = `sha256:${"4be17d0".padEnd(64, "1")}`;
    await harness.test.db.agentImage.create({ data: { organizationId, runnerId: runner, agent: "claude-code", agentVersion: "0.116.0", baseDigest: base, digest: built, state: "ready", builtAt: new Date() } });
    await harness.test.db.agentImage.create({ data: { organizationId, runnerId: runner, agent: "claude-code", agentVersion: "0.115.0", baseDigest: built, digest: built, state: "ready", builtAt: new Date() } });
    // History names the agent from the audit entry: its version, and why it failed.
    await harness.test.db.auditEntry.create({ data: { organizationId, actorKind: "runner", actorId: runner, action: "agent.prepare_failed", entity: "runner", entityId: runner, data: { agent: "claude-code", version: "0.116.0", reason: "build" } } });
    await harness.test.db.auditEntry.create({ data: { organizationId, actorKind: "runner", actorId: runner, action: "agent.prepared", entity: "runner", entityId: runner, data: { agent: "claude-code", version: "0.116.0", digest: built } } });
    const again = await asSam.runners.get({ runnerId: runner });
    expect(again.agentImages.map((image) => ({ name: image.name, given: image.given }))).toEqual(
      expect.arrayContaining([
        { name: "ostra-agent-claude-code:0.116.0-9c41e2a07d3b", given: false },
        { name: "ostra-agent-claude-code:0.115.0-4be17d011111", given: true },
      ]),
    );
    expect(again.audit.filter((entry) => entry.agent !== null).map((entry) => entry.agent)).toEqual(
      expect.arrayContaining([
        { name: "claude-code", displayName: "Claude Code", version: "0.116.0", reason: "build" },
        { name: "claude-code", displayName: "Claude Code", version: "0.116.0", reason: null },
      ]),
    );

    harness.fakes.outbox.clear();
    expect((await trpcFailure(asLee.runners.prepareAgent({ runnerId: runner, agent: "claude-code" }))).code).toBe("NOT_FOUND");
    expect(await asSam.runners.prepareAgent({ runnerId: runner, agent: "claude-code" })).toEqual({ sent: true });
    expect(harness.fakes.outbox.commands).toMatchObject([{ runnerId: runner, kind: "agent.prepare", body: { agent: "claude-code", version: "0.116.0" } }]);
    // Ready already: nothing to send.
    expect(await asAdmin.runners.prepareAgent({ runnerId: runner, agent: "opencode" })).toEqual({ sent: false });
    expect((await trpcFailure(asSam.runners.prepareAgent({ runnerId: runner, agent: "codex" }))).code).toBe("BAD_REQUEST");
    await harness.test.db.runner.update({ where: { id: runner }, data: { minor: 10 } });
    expect((await trpcFailure(asSam.runners.prepareAgent({ runnerId: runner, agent: "claude-code" }))).code).toBe("PRECONDITION_FAILED");
    expect(harness.fakes.outbox.commands).toHaveLength(1);
  });
});
