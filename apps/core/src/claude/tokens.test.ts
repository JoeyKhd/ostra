import { randomBytes, randomUUID } from "node:crypto";

import { createLogger } from "@ostra/adapter-sdk";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  ensureClaudeCodeSubscriptionProfile,
  finishClaudeSignIn,
  issueTaskCredentials,
  pasteClaudeToken,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  recordTurnLimitedInTx,
  removeMember,
  renameSubscription,
  reorderSubscriptions,
  setSubscriptionUseFor,
  startClaudeSignIn,
  SUBSCRIPTION_TOKEN_LIFETIME_MS,
  systemClock,
} from "@ostra/domain";
import type { ClaudeSubscriptionDeps, MemberScope } from "@ostra/domain";
import { createFakeClaudeAccountKit, FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import { leaseEpochSchema, memberIdSchema, organizationIdSchema, projectIdSchema, sessionIdSchema, taskIdSchema } from "@ostra/protocol";
import type { AgentProfileId, ClaudeSubscriptionId, OrganizationId, ProjectId, RunnerId, SessionId, TaskId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildTaskSpec } from "../dispatch/task-spec.ts";
import type { RunnerRef } from "../gateway/context.ts";
import { createIngest } from "../ingest/ingest.ts";
import type { Ingest } from "../ingest/ingest.ts";
import { createLiveTextWriter } from "../ingest/live-text.ts";
import type { LiveTextWriter } from "../ingest/live-text.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { drive } from "../testing/turns.ts";
import { PROVIDER_TOKEN, seedOnlineRunner, seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";
import { createClaudeAccountKit } from "./account-kit.ts";

// Milestone 12, ticket 09 (F-018/c6, c7, c8, c15): a member's Claude subscriptions on Postgres, in
// core. Renew in place; the sign-in's refusals; the plan and a pasted token's year; the changes'
// audit entries without the name; the credentials' subscription branch (the token in use, to the
// lease holder of a task its member started, and nothing else), a move to another subscription
// and its `credentials.changed`; a refused token through ingest; a member's removal; and the
// account kit on the adapter against a fake `fetch`. Every token is searched for by value.

let test: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let world: World;
let ingest: Ingest;
let liveText: LiveTextWriter;
let organizationId: OrganizationId;
let projectId: ProjectId;
let runner: RunnerRef;
let otherRunner: RunnerRef;
let claudeProfileId: AgentProfileId;
const codeHost = new FakeCodeHost();
const secretStore = new FakeSecretStore();
const logger = createLogger(() => undefined);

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
  ingest = createIngest({ db: test.db, jobs, notices: postgresChangeNotices, clock: systemClock, liveText, logger, outbox: postgresCommandOutbox, audit: postgresAuditLog });
  runner = await seedOnlineRunner(test.db, organizationId, { kind: "personal", memberId: fixture.a.admin.id }, 50);
  otherRunner = await seedOnlineRunner(test.db, organizationId, { kind: "personal", memberId: fixture.a.admin.id }, 50);
  const made = await ensureClaudeCodeSubscriptionProfile(test.db, organizationId);
  if (made === null) {
    throw new Error("this build's catalog has no Claude Code");
  }
  claudeProfileId = made;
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

const deps = (scope: MemberScope): ClaudeSubscriptionDeps => ({
  db: test.db,
  scope,
  kit: fake.kit,
  adapters: { secretStore },
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
  outbox: postgresCommandOutbox,
  jobs,
});

const started = async (scope: MemberScope, authSessionId: string, renews: ClaudeSubscriptionId | null = null): Promise<string> => {
  const start = await startClaudeSignIn(deps(scope), { authSessionId, renews });
  if (!start.ok) {
    throw new Error(start.message);
  }
  return start.url;
};

const connect = async (scope: MemberScope, account: FakeClaudeAccount, renews: ClaudeSubscriptionId | null = null): Promise<ClaudeSubscriptionId> => {
  const authSessionId = `panel-${randomUUID()}`;
  const url = await started(scope, authSessionId, renews);
  const finished = await finishClaudeSignIn(deps(scope), { authSessionId, pasted: fake.approve(url, account) });
  if (!finished.ok) {
    throw new Error(finished.message);
  }
  return finished.subscriptionId;
};

type Seeded = { readonly taskId: TaskId; readonly sessionId: SessionId; readonly organizationId: OrganizationId };

/** A Claude Code task `creator` started, on `runner`'s lease, its session paid by `payer` on `subscriptionId`. */
const subscriptionTask = async (creator: MemberScope, subscriptionId: ClaudeSubscriptionId | null, payer: MemberScope = creator): Promise<Seeded> => {
  const task = await test.db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "code",
      source: "prompt",
      title: "Tidy the README",
      prompt: "Tidy the README",
      branchName: `ostra/${randomBytes(4).toString("hex")}-tidy`,
      state: "running",
      creatorMemberId: creator.memberId,
      driverMemberId: creator.memberId,
    },
  });
  const box = await test.db.box.create({ data: { organizationId, projectId, taskId: task.id, runnerId: runner.runnerId, executor: "docker", state: "ready" } });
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
      state: "running",
      paidByMemberId: payer.memberId,
      claudeSubscriptionId: subscriptionId,
      subscriptionModel: "claude-opus-5-5",
    },
  });
  return { taskId: taskIdSchema.parse(task.id), sessionId: sessionIdSchema.parse(session.id), organizationId };
};

const credentialsFor = (task: Seeded, runnerId: RunnerId = runner.runnerId) =>
  test.db.$transaction((tx) =>
    issueTaskCredentials(
      { tx, audit: postgresAuditLog, clock, adapters: { codeHost, secretStore, modelProvider: new FakeModelProvider() }, mcpToken: () => "ostra-mcp-test" },
      { taskId: task.taskId, leaseEpoch: leaseEpochSchema.parse(1), runnerId },
    ),
  );

const tokenOf = async (subscriptionId: ClaudeSubscriptionId): Promise<string> => {
  const row = await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { tokenSecretRef: true } });
  const read = secretStore.entries.get(row.tokenSecretRef)?.value;
  if (read === undefined) {
    throw new Error("no such secret");
  }
  return read;
};

/** Every row a token could leak into: events, audit entries, commands, jobs, notifications, and every subscription row. */
const storedRows = async (): Promise<string> =>
  JSON.stringify([
    await test.db.event.findMany({ where: { organizationId } }),
    await test.db.auditEntry.findMany({ where: { organizationId } }),
    await test.db.command.findMany({ where: { organizationId } }),
    await test.db.claudeSubscription.findMany({ where: { organizationId } }),
    await test.db.claudeSignIn.findMany({ where: { organizationId } }),
    await test.db.notification.findMany({ where: { organizationId } }),
    await test.db.session.findMany({ where: { organizationId } }),
    await test.db.$queryRaw`SELECT name, data FROM pgboss.job`,
  ]);

// ---------- connecting, Renew ----------

describe("connecting and renewing (F-018/c6)", () => {
  it("F-018/c6: Renew keeps the row, its name, place and Use for; a reused state, another member's or another panel session's state, and a used code are refused; the plan is kept only when named; a pasted token is kept a year", async () => {
    const sam = await newMember("sam-renew");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    expect(await renameSubscription(deps(sam), { subscriptionId: work, name: "Work" })).toEqual({ ok: true });
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: work, useFor: { kind: "chosen-projects", projectIds: [projectId] } })).toEqual({ ok: true });
    const before = await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work } });
    const oldToken = await tokenOf(work);
    // Renew Work a month later: the same row, name, place and Use for; a new token, a new end.
    current += 30 * 24 * 3_600_000;
    expect(await connect(sam, FAKE_CLAUDE_ACCOUNTS.work, work)).toBe(work);
    const after = await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work }, include: { projects: true } });
    expect([after.name, after.position, after.useFor, after.projects.map((row) => row.projectId)]).toEqual(["Work", 0, "chosen_projects", [projectId]]);
    expect(after.expiresAt.getTime()).toBe(current + 365 * 24 * 3_600_000);
    expect(after.tokenSecretRef).not.toBe(before.tokenSecretRef);
    expect(await tokenOf(work)).not.toBe(oldToken);
    // The old secret is gone from the store.
    expect([...secretStore.entries.values()].map((entry) => entry.value)).not.toContain(oldToken);
    // Renew signs in to the same account: Personal's code for Work is refused.
    const otherAccount = `panel-${randomUUID()}`;
    const renewUrl = await started(sam, otherAccount, work);
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: otherAccount, pasted: fake.approve(renewUrl, FAKE_CLAUDE_ACCOUNTS.personal) })).toMatchObject({ ok: false, error: "duplicate-account" });
    expect((await test.db.claudeSubscription.findMany({ where: { memberId: sam.memberId }, orderBy: { position: "asc" } })).map((row) => row.id)).toEqual([work, personal]);
    const audits = await test.db.auditEntry.findMany({ where: { organizationId, entityId: work, action: "claude.renewed" } });
    expect(audits.map((row) => row.data)).toEqual([{ method: "sign_in" }]);

    // The sign-in's refusals.
    const priya = await newMember("priya-renew");
    const session = `panel-${randomUUID()}`;
    const url = await started(sam, session);
    const code = fake.approve(url, { accountId: "acc-third-0003", email: "sam@third.example", plan: null });
    // Another member's paste of Sam's code, and Sam's on another panel session: unknown.
    expect(await finishClaudeSignIn(deps(priya), { authSessionId: session, pasted: code })).toMatchObject({ ok: false, error: "unknown-state" });
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: `panel-${randomUUID()}`, pasted: code })).toMatchObject({ ok: false, error: "unknown-state" });
    const third = await finishClaudeSignIn(deps(sam), { authSessionId: session, pasted: code });
    expect(third).toMatchObject({ ok: true, renewed: false });
    // The same state again: used.
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: session, pasted: code })).toMatchObject({ ok: false, error: "used" });
    // A used code on a fresh sign-in: Anthropic refuses it.
    const again = `panel-${randomUUID()}`;
    const againUrl = await started(sam, again);
    const [usedCode] = code.split("#");
    const state = new URL(againUrl).searchParams.get("state") ?? "";
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: again, pasted: `${usedCode ?? ""}#${state}` })).toMatchObject({ ok: false, error: "code-refused" });
    // The plan only when Claude names it: Work's "max", the third account's none.
    const plans = await test.db.claudeSubscription.findMany({ where: { memberId: sam.memberId }, orderBy: { position: "asc" }, select: { plan: true } });
    expect(plans.map((row) => row.plan)).toEqual(["max", "pro", null]);

    // A pasted token is kept a year from the paste; an unnamed account and plan stay unknown.
    const pasted = fake.newToken();
    fake.profile(pasted, { kind: "scope-refused" });
    const kept = await pasteClaudeToken(deps(priya), { token: pasted });
    expect(kept).toMatchObject({ ok: true, expiresAt: current + SUBSCRIPTION_TOKEN_LIFETIME_MS, planKnown: false });
    const pastedRow = await test.db.claudeSubscription.findFirstOrThrow({ where: { memberId: priya.memberId } });
    expect([pastedRow.name, pastedRow.method, pastedRow.accountId, pastedRow.plan, pastedRow.expiresAt.getTime()]).toEqual(["Pasted token", "pasted", null, null, current + SUBSCRIPTION_TOKEN_LIFETIME_MS]);
    expect(await storedRows()).not.toContain(pasted);
  });
});

// ---------- the member's changes ----------

describe("the member's changes (F-018/c7)", () => {
  it("F-018/c7: rename, reorder and Use for persist and are audited without the name", async () => {
    const sam = await newMember("sam-audit");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    expect(await renameSubscription(deps(sam), { subscriptionId: work, name: "Secret project Zebra" })).toEqual({ ok: true });
    expect(await reorderSubscriptions(deps(sam), { subscriptionIds: [personal, work] })).toEqual({ ok: true });
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: personal, useFor: { kind: "chosen-projects", projectIds: [projectId] } })).toEqual({ ok: true });
    const rows = await test.db.claudeSubscription.findMany({ where: { memberId: sam.memberId }, orderBy: { position: "asc" }, include: { projects: true } });
    expect(rows.map((row) => [row.id, row.name, row.useFor, row.projects.map((project) => project.projectId)])).toEqual([
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email, "chosen_projects", [projectId]],
      [work, "Secret project Zebra", "all_projects", []],
    ]);
    const changed = await test.db.auditEntry.findMany({ where: { organizationId, action: "claude.changed", entityId: { in: [work, personal] } } });
    expect(changed.length).toBeGreaterThanOrEqual(3);
    const audit = JSON.stringify(await test.db.auditEntry.findMany({ where: { organizationId, entityId: { in: [work, personal] } } }));
    for (const name of ["Secret project Zebra", FAKE_CLAUDE_ACCOUNTS.work.email, FAKE_CLAUDE_ACCOUNTS.personal.email]) {
      expect(audit).not.toContain(name);
    }
  });
});

// ---------- the credentials ----------

describe("the token in use, to the runner (F-018/c8)", () => {
  it("F-018/c8: issueTaskCredentials gives only the subscription in use to the lease holder of a task its member started; refuses another runner, another member's task and a key-paid session; a move sends credentials.changed and the next fetch answers the new token; no token in a row, event, command or job", async () => {
    const sam = await newMember("sam-credentials");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, work);
    const issued = await credentialsFor(task);
    if (!issued.ok) {
      throw new Error(issued.message);
    }
    expect(issued.credentials.model).toEqual({ baseUrl: "https://api.anthropic.com", apiFormat: "anthropic-messages", authScheme: "bearer", token: await tokenOf(work), subscriptionId: work });
    // Only Work's token: Personal's is nowhere in them.
    expect(JSON.stringify(issued.credentials)).not.toContain(await tokenOf(personal));
    const audit = await test.db.auditEntry.findMany({ where: { organizationId, action: "claude.token_issued", entityId: task.taskId } });
    expect(audit.map((row) => row.data)).toEqual([{ leaseEpoch: 1, runnerId: runner.runnerId, memberId: sam.memberId, subscriptionId: work }]);

    // Another runner, which holds no lease of the task: nothing.
    expect(await credentialsFor(task, otherRunner.runnerId)).toMatchObject({ ok: false, error: "not-found" });
    // A task another member started, its session paid by Sam: refused.
    const priya = await newMember("priya-credentials");
    const priyas = await subscriptionTask(priya, work, sam);
    expect(await credentialsFor(priyas)).toMatchObject({ ok: false, error: "subscription-unavailable" });
    // A key-paid session: the provider's key, never a subscription's token.
    const keyTask = await subscriptionTask(sam, null);
    const keyProfile = await test.db.agentProfile.findUniqueOrThrow({ where: { id: world.profileId }, select: { modelId: true } });
    await test.db.session.update({ where: { id: keyTask.sessionId }, data: { paidByMemberId: null, claudeSubscriptionId: null, subscriptionModel: null, agentProfileId: world.profileId, providerId: world.providerId, modelId: keyProfile.modelId } });
    const keyed = await credentialsFor(keyTask);
    if (!keyed.ok) {
      throw new Error(keyed.message);
    }
    expect(keyed.credentials.model.token).toBe(PROVIDER_TOKEN);
    expect(keyed.credentials.model.subscriptionId).toBeUndefined();

    // Work reaches its limit: the session moves to Personal, the runner is told by reference only.
    const before = await test.db.command.count({ where: { organizationId, kind: "credentials_changed" } });
    await test.db.$transaction((tx) =>
      recordTurnLimitedInTx(
        { audit: postgresAuditLog, notices: postgresChangeNotices, clock, outbox: postgresCommandOutbox, jobs },
        tx,
        { organizationId, taskId: task.taskId, subscriptionId: work, window: "five_hour", resetAt: current + 3_600_000 },
      ),
    );
    const changed = await test.db.command.findMany({ where: { organizationId, kind: "credentials_changed" }, orderBy: { seq: "asc" } });
    expect(changed).toHaveLength(before + 1);
    expect(changed.at(-1)?.body).toEqual({ taskId: task.taskId });
    expect(changed.at(-1)?.runnerId).toBe(runner.runnerId);
    const next = await credentialsFor(task);
    if (!next.ok) {
      throw new Error(next.message);
    }
    expect(next.credentials.model).toMatchObject({ token: await tokenOf(personal), subscriptionId: personal });

    // Nowhere else: every token this kit issued, searched for by value.
    const stored = await storedRows();
    for (const token of fake.issued) {
      expect(stored).not.toContain(token);
    }
  });

  it("F-018/c8: a subscription session's task spec says who pays and names Claude's model, with no provider, no model row and no token, and caps the task in tokens", async () => {
    const sam = await newMember("sam-spec");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(sam, work);
    await test.db.taskRepo.create({ data: { organizationId, projectId, taskId: task.taskId, repoId: world.repoId, branchName: `ostra/${randomBytes(4).toString("hex")}-spec`, baseBranch: "main" } });
    const built = await buildTaskSpec(
      { db: test.db, codeHost, secretStore, settings: { idleMinutes: 30, spendCap: { capMicroUsd: 5_000_000, capTokens: 2_000_000 } } },
      { taskId: task.taskId, runnerId: runner.runnerId, leaseEpoch: leaseEpochSchema.parse(1) },
    );
    if (!built.ok) {
      throw new Error(built.message);
    }
    expect(built.spec.agent).toMatchObject({
      adapter: "claude-code",
      paidBy: "member-subscription",
      providerId: null,
      modelId: null,
      endpointModelId: "claude-opus-5-5",
      apiFormat: "anthropic-messages",
    });
    expect(built.spec.limits.spendCap).toEqual({ capTokens: 2_000_000, spentTokens: 0 });
    const text = JSON.stringify(built.spec);
    for (const token of fake.issued) {
      expect(text).not.toContain(token);
    }
  });
});

// ---------- a subscription gone ----------

describe("a subscription gone (F-018/c15)", () => {
  it("F-018/c15: a refused token through ingest ends the subscription, audited claude.token_ended; the member's removal deletes all theirs and their secrets", async () => {
    const sam = await newMember("sam-gone");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, work);
    await test.db.task.update({ where: { id: task.taskId }, data: { claudeSubscriptionPinId: work } });
    // The key proxy's `subscription.refused`, through the real ingest.
    await drive(ingest, task, runner, 1).send({ kind: "subscription.refused", subscriptionId: work, status: 401 });
    const ended = await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work } });
    expect([ended.endedReason, ended.endedAt === null]).toEqual(["refused", false]);
    const audit = await test.db.auditEntry.findMany({ where: { organizationId, action: "claude.token_ended", entityId: work } });
    expect(audit.map((row) => row.data)).toEqual([{ reason: "refused", status: 401 }]);
    // subscriptionGone: the pin on it is cleared.
    expect((await test.db.task.findUniqueOrThrow({ where: { id: task.taskId } })).claudeSubscriptionPinId).toBeNull();
    // Another member's subscription named in a refusal on Sam's session: nothing.
    const priya = await newMember("priya-gone");
    const priyas = await connect(priya, FAKE_CLAUDE_ACCOUNTS.work);
    await drive(ingest, task, runner, 1, 1).send({ kind: "subscription.refused", subscriptionId: priyas, status: 403 });
    expect((await test.db.claudeSubscription.findUniqueOrThrow({ where: { id: priyas } })).endedAt).toBeNull();

    // Sam's removal: every subscription and its secret deleted, the task waits for the project's members.
    const refs = (await test.db.claudeSubscription.findMany({ where: { memberId: sam.memberId }, select: { tokenSecretRef: true } })).map((row) => row.tokenSecretRef);
    expect(refs).toHaveLength(2);
    const admin: MemberScope = { organizationId, memberId: memberIdSchema.parse(fixture.a.admin.id), role: "admin", projectRoles: new Map() };
    const removed = await removeMember(
      { db: test.db, notices: postgresChangeNotices, audit: postgresAuditLog, clock, jobs, outbox: postgresCommandOutbox, adapters: { codeHost, secretStore, modelProvider: new FakeModelProvider() } },
      admin,
      { memberId: sam.memberId },
    );
    expect(removed).toMatchObject({ ok: true });
    expect(await test.db.claudeSubscription.count({ where: { memberId: sam.memberId } })).toBe(0);
    for (const ref of refs) {
      expect(secretStore.entries.has(ref)).toBe(false);
    }
    expect(await test.db.claudeSubscription.count({ where: { id: { in: [work, personal] } } })).toBe(0);
    const memberRemoved = await test.db.auditEntry.findFirstOrThrow({ where: { organizationId, action: "member.removed", entityId: sam.memberId } });
    expect(memberRemoved.data).toMatchObject({ claudeSubscriptions: 2 });
  });
});

// ---------- the account kit on the adapter ----------

describe("the account kit on the adapter (F-018/c6)", () => {
  it("F-018/c6: the exchange and the profile read map Claude's answers to the domain's, and the token's end is the clock's plus its life", async () => {
    const answers: Response[] = [];
    const calls: string[] = [];
    const kit = createClaudeAccountKit({
      clock: { now: () => 1_000_000 },
      fetcher: (url) => {
        calls.push(url);
        const answer = answers.shift();
        return answer === undefined ? Promise.reject(new Error("offline")) : Promise.resolve(answer);
      },
    });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    answers.push(json(200, { access_token: "sk-ant-oat01-real", expires_in: 3600, account: { uuid: "acc-1", email_address: "a@b.example" } }));
    expect(await kit.exchangeCode({ code: "c".repeat(20), verifier: "v", state: "s" })).toEqual({ ok: true, token: "sk-ant-oat01-real", accountId: "acc-1", accountEmail: "a@b.example", expiresAt: 1_000_000 + 3_600_000 });
    answers.push(json(400, { error: "invalid_grant" }));
    expect(await kit.exchangeCode({ code: "c".repeat(20), verifier: "v", state: "s" })).toEqual({ ok: false, error: "refused" });
    expect(await kit.exchangeCode({ code: "c".repeat(20), verifier: "v", state: "s" })).toEqual({ ok: false, error: "unreachable" });
    answers.push(json(200, { account: { uuid: "acc-1" }, organization: { organization_type: "claude_max" } }));
    expect(await kit.readProfile("sk-ant-oat01-real")).toEqual({ kind: "ok", plan: "max", accountId: "acc-1", accountEmail: null });
    answers.push(json(403, {}));
    expect(await kit.readProfile("sk-ant-oat01-real")).toEqual({ kind: "scope-refused" });
    answers.push(json(401, {}));
    expect(await kit.readProfile("sk-ant-oat01-real")).toEqual({ kind: "invalid" });
    expect(await kit.readProfile("sk-ant-oat01-real")).toEqual({ kind: "unreachable" });
    expect(kit.parsePastedCode(`${"c".repeat(20)}#${"s".repeat(20)}`)).toEqual({ ok: true, code: "c".repeat(20), state: "s".repeat(20) });
    expect(kit.parsePastedCode("http://localhost:54545/callback?code=x")).toEqual({ ok: false });
    expect(new URL(kit.authorizeUrl({ challenge: "ch", state: "st" })).searchParams.get("code_challenge_method")).toBe("S256");
    expect(calls.every((url) => url.startsWith("https://"))).toBe(true);
  });
});
