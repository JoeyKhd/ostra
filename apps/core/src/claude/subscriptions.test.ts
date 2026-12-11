import { randomBytes, randomUUID } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import { createApiHarness } from "@ostra/api/testing";
import type { ApiHarness } from "@ostra/api/testing";
import type { DbEnum } from "@ostra/db";
import {
  agentProfileIdSchema,
  claudeSubscriptionIdSchema,
  clientMessageIdSchema,
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  providerIdSchema,
  sessionIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { AgentProfileId, ClaudeSubscriptionId, OrganizationId, ProjectId, RunnerId, SessionId, TaskId } from "@ostra/protocol";
import {
  afterSubscriptionTurnInTx,
  allowedSubscriptionsInTx,
  checkBudget,
  chooseForTaskInTx,
  clearLimitWaitInTx,
  CONTINUE_LINE,
  continueAfterLimitInTx,
  createPromptTask,
  disconnectSubscription,
  duplicateAccountWords,
  ensureClaudeCodeSubscriptionProfile,
  finishClaudeSignIn,
  intakeFilterSchema,
  memberSubscriptionsOnInTx,
  modelNameSchema,
  modelStepDoneInTx,
  newProjectCodeProfileInTx,
  pasteClaudeToken,
  postgresAuditLog,
  postgresChangeNotices,
  recordSubscriptionRefusedInTx,
  recordTurnLimitedInTx,
  removeMemberSubscriptionsInTx,
  renameSubscription,
  reopenPlanInTx,
  reorderSubscriptions,
  saveAgentProfile,
  saveAutomation,
  sendMemberMessageInTx,
  setSubscriptionUseFor,
  setTaskSubscriptionPin,
  startClaudeSignIn,
} from "@ostra/domain";
import type { AutomationSettings, ClaudeSubscriptionDeps, MemberScope, SaveAgentProfileInput } from "@ostra/domain";
import { createFakeClaudeAccountKit, FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeCodeHost, FakeSecretStore } from "../testing/fake-adapters.ts";
import { seedOnlineRunner, seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

// Milestone 12, ticket 08 (F-018; spec sections 4, 5.6 and 15): a member's Claude subscriptions on
// Postgres, through the domain's use cases: connecting several (Sign in with Claude and a pasted
// token), the order and Use for, the payer and the choice before every turn, moving on at a limit,
// the wait and its continuation, a pin, a subscription gone, the organization's switch, a reopen on
// another agent and the setup step. Each scenario has its own members, so their orders never mix.

let api: ApiHarness;
let world: World;
let organizationId: OrganizationId;
let runnerId: RunnerId;
let claudeProfileId: AgentProfileId;
/** A second open project, for Use for. */
let otherProject: ProjectId;
let openProject: ProjectId;

const HOUR = 3_600_000;
let current = Date.now();
const clock = { now: () => current };
const fake = createFakeClaudeAccountKit({ now: clock.now });

beforeAll(async () => {
  api = await createApiHarness();
  const { a } = api.fixture;
  organizationId = organizationIdSchema.parse(a.organization.id);
  openProject = projectIdSchema.parse(a.openProject.id);
  world = await seedWorld(api.test.db, { codeHost: new FakeCodeHost(), secretStore: new FakeSecretStore() }, organizationId, openProject);
  ({ runnerId } = await seedOnlineRunner(api.test.db, organizationId, { kind: "personal", memberId: a.admin.id }));
  const made = await ensureClaudeCodeSubscriptionProfile(api.test.db, organizationId);
  if (made === null) {
    throw new Error("this build's catalog has no Claude Code");
  }
  claudeProfileId = made;
  const project = await api.test.db.project.create({ data: { organizationId, name: "Billing", slug: `billing-${randomUUID().slice(0, 8)}`, access: "open" } });
  otherProject = projectIdSchema.parse(project.id);
});

beforeEach(async () => {
  await api.test.db.claudeSubscription.deleteMany({ where: { organizationId } });
});

afterAll(async () => {
  await api.dispose();
});

// ---------- seeds ----------

/** A fresh member of organization A, the scope their own calls run in. */
const newMember = async (label: string, organization: OrganizationId = organizationId): Promise<MemberScope> => {
  const suffix = randomUUID().slice(0, 8);
  const user = await api.test.db.user.create({ data: { id: randomUUID(), name: label, email: `${label}-${suffix}@example.com`, username: `${label}-${suffix}` } });
  const member = await api.test.db.member.create({ data: { id: randomUUID(), organizationId: organization, userId: user.id, role: "member", createdAt: new Date() } });
  return { organizationId: organization, memberId: memberIdSchema.parse(member.id), role: "member", projectRoles: new Map() };
};

const deps = (scope: MemberScope): ClaudeSubscriptionDeps => ({
  db: api.test.db,
  scope,
  kit: fake.kit,
  adapters: { secretStore: api.fakes.secretStore },
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
  outbox: api.fakes.outbox,
  jobs: api.fakes.jobs,
});

/** Sign in with Claude, start to finish, approved on claude.ai as `account` (or an outcome). */
const signIn = async (scope: MemberScope, account: FakeClaudeAccount | "refused" | "unreachable", renews: ClaudeSubscriptionId | null = null) => {
  const authSessionId = `panel-${randomUUID()}`;
  const started = await startClaudeSignIn(deps(scope), { authSessionId, renews });
  if (!started.ok) {
    throw new Error(started.message);
  }
  return finishClaudeSignIn(deps(scope), { authSessionId, pasted: fake.approve(started.url, account) });
};

/** A connected subscription's ID, by Sign in with Claude as `account`. */
const connected = async (scope: MemberScope, account: FakeClaudeAccount): Promise<ClaudeSubscriptionId> => {
  const result = await signIn(scope, account);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.subscriptionId;
};

/** A pasted token of an account the profile read can't name (a scope refusal keeps it, plan unknown). */
const pastedUnknown = async (scope: MemberScope): Promise<ClaudeSubscriptionId> => {
  const token = fake.newToken();
  fake.profile(token, { kind: "scope-refused" });
  const result = await pasteClaudeToken(deps(scope), { token });
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.subscriptionId;
};

type Seeded = { readonly taskId: TaskId; readonly sessionId: SessionId; readonly projectId: ProjectId };

/** A Claude Code task its payer started, on a lease, its session on `subscriptionId`. */
const subscriptionTask = async (
  payer: MemberScope,
  options: {
    readonly subscriptionId: ClaudeSubscriptionId | null;
    readonly projectId?: ProjectId;
    readonly sessionState?: DbEnum.SessionState;
    readonly pinId?: ClaudeSubscriptionId;
    readonly origin?: DbEnum.TaskOrigin;
  },
): Promise<Seeded> => {
  const db = api.test.db;
  const projectId = options.projectId ?? openProject;
  const task = await db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "code",
      source: "prompt",
      title: "Tidy the README",
      prompt: "Tidy the README",
      branchName: `ostra/${randomBytes(4).toString("hex")}-tidy-the-readme`,
      state: "running",
      creatorMemberId: payer.memberId,
      driverMemberId: payer.memberId,
      claudeSubscriptionPinId: options.pinId ?? null,
      ...(options.origin === undefined ? {} : { origin: options.origin }),
    },
  });
  const session = await db.session.create({
    data: {
      organizationId,
      projectId,
      taskId: task.id,
      agentProfileId: claudeProfileId,
      origin: "new",
      state: options.sessionState ?? "running",
      paidByMemberId: payer.memberId,
      claudeSubscriptionId: options.subscriptionId,
      subscriptionModel: "claude-opus-5-5",
    },
  });
  const box = await db.box.create({ data: { organizationId, projectId, taskId: task.id, runnerId, executor: "host", state: "ready" } });
  await db.lease.create({ data: { organizationId, projectId, taskId: task.id, epoch: 1, runnerId, boxId: box.id, state: "active" } });
  await db.task.update({ where: { id: task.id }, data: { leaseEpoch: 1 } });
  await db.session.update({ where: { id: session.id }, data: { boxId: box.id } });
  return { taskId: taskIdSchema.parse(task.id), sessionId: sessionIdSchema.parse(session.id), projectId };
};

const sessionSubscription = async (task: Seeded): Promise<string | null> =>
  (await api.test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { claudeSubscriptionId: true } })).claudeSubscriptionId;

const movedLines = async (task: Seeded) =>
  (await api.test.db.event.findMany({ where: { taskId: task.taskId, kind: "subscription.moved" }, orderBy: { seq: "asc" }, select: { payload: true } })).map((row) => row.payload);

const commandsFor = (task: Seeded) =>
  api.fakes.outbox.commands.filter((command) => {
    const body: unknown = command.body;
    return (
      (typeof body === "object" && body !== null && "taskId" in body && body.taskId === task.taskId) ||
      (typeof body === "object" && body !== null && "sessionId" in body && body.sessionId === task.sessionId)
    );
  });

const limited = (task: Seeded, subscriptionId: ClaudeSubscriptionId, resetAt: number | null, window: "five_hour" | "seven_day" = "five_hour") =>
  api.test.db.$transaction((tx) => recordTurnLimitedInTx(movesDeps(), tx, { organizationId, taskId: task.taskId, subscriptionId, window, resetAt }));

/** A refusal with this error, whose words carry `words`. */
const expectRefused = (result: { readonly ok: boolean; readonly error?: string; readonly message?: string }, error: string, words: string) => {
  expect(result).toMatchObject({ ok: false, error });
  expect(result.message ?? "").toContain(words);
};

const movesDeps = () => ({ audit: postgresAuditLog, notices: postgresChangeNotices, clock, outbox: api.fakes.outbox, jobs: api.fakes.jobs });

const choiceOf = (payer: MemberScope, task: Seeded, pinId: ClaudeSubscriptionId | null = null) =>
  api.test.db.$transaction((tx) => chooseForTaskInTx(tx, organizationId, { payer: payer.memberId, pinId, projectId: task.projectId }, current));

const subscriptionRows = (scope: MemberScope) =>
  api.test.db.claudeSubscription.findMany({ where: { organizationId: scope.organizationId, memberId: scope.memberId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, position: true, accountId: true } });

// ---------- the account: connecting several ----------

describe("a member's Claude subscriptions (F-018/c6, c7)", () => {
  it("F-018/c6: a second subscription is added last; a known account twice for one member is refused, naming the first; two pasted tokens of unknown accounts are both kept; the same account for two members is kept for each (Q378)", async () => {
    const sam = await newMember("sam");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connected(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    expect((await subscriptionRows(sam)).map((row) => [row.id, row.name, row.position])).toEqual([
      [work, FAKE_CLAUDE_ACCOUNTS.work.email, 0],
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email, 1],
    ]);
    // The same account again: refused, naming the one already connected.
    const again = await signIn(sam, FAKE_CLAUDE_ACCOUNTS.work);
    expect(again).toEqual({ ok: false, error: "duplicate-account", message: duplicateAccountWords(FAKE_CLAUDE_ACCOUNTS.work.email) });
    // Two pasted tokens of accounts nobody can name: both kept, last in the order, "Pasted token".
    const first = await pastedUnknown(sam);
    const second = await pastedUnknown(sam);
    expect((await subscriptionRows(sam)).map((row) => [row.id, row.name, row.accountId])).toEqual([
      [work, FAKE_CLAUDE_ACCOUNTS.work.email, FAKE_CLAUDE_ACCOUNTS.work.accountId],
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email, FAKE_CLAUDE_ACCOUNTS.personal.accountId],
      [first, "Pasted token", null],
      [second, "Pasted token", null],
    ]);
    // Another member in the same org can't add the same Claude account twice; another org can.
    const priya = await newMember("priya");
    expect(await signIn(priya, FAKE_CLAUDE_ACCOUNTS.work)).toEqual({
      ok: false,
      error: "duplicate-account",
      message: duplicateAccountWords(FAKE_CLAUDE_ACCOUNTS.work.email),
    });
    const orgBMember = await newMember("priya-b", organizationIdSchema.parse(api.fixture.b.organization.id));
    const orgBWork = await connected(orgBMember, FAKE_CLAUDE_ACCOUNTS.work);
    expect((await subscriptionRows(orgBMember)).map((row) => row.id)).toEqual([orgBWork]);
    await api.test.db.claudeSubscription.delete({ where: { id: orgBWork } });
    // No token reached a row: only references.
    const rows = await api.test.db.claudeSubscription.findMany({ where: { organizationId } });
    for (const token of fake.issued) {
      expect(JSON.stringify(rows)).not.toContain(token);
    }
  });

  it("F-018/c6: Sign in with Claude's refusals and a pasted token's outcomes (Q376)", async () => {
    const sam = await newMember("sam-refusals");
    expect(await signIn(sam, "refused")).toMatchObject({ ok: false, error: "code-refused" });
    expect(await signIn(sam, "unreachable")).toMatchObject({ ok: false, error: "unreachable" });
    // A code that isn't `code#state`, and one from a sign-in on another panel session.
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: "panel-x", pasted: "not a code" })).toMatchObject({ ok: false, error: "malformed" });
    const started = await startClaudeSignIn(deps(sam), { authSessionId: "panel-one", renews: null });
    if (!started.ok) {
      throw new Error(started.message);
    }
    const code = fake.approve(started.url, FAKE_CLAUDE_ACCOUNTS.work);
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: "panel-two", pasted: code })).toMatchObject({ ok: false, error: "unknown-state" });
    // Ten minutes on, the sign-in has lapsed.
    current += 11 * 60_000;
    expect(await finishClaudeSignIn(deps(sam), { authSessionId: "panel-one", pasted: code })).toMatchObject({ ok: false, error: "expired" });
    // A pasted token: the wrong shape, refused by Anthropic, Anthropic unreachable, and kept with its plan.
    expect(await pasteClaudeToken(deps(sam), { token: "sk-ant-api03-not-a-subscription" })).toMatchObject({ ok: false, error: "not-a-token" });
    const refusedToken = fake.newToken();
    fake.profile(refusedToken, { kind: "invalid" });
    expect(await pasteClaudeToken(deps(sam), { token: refusedToken })).toMatchObject({ ok: false, error: "token-refused" });
    const offline = fake.newToken();
    fake.profile(offline, { kind: "unreachable" });
    expect(await pasteClaudeToken(deps(sam), { token: offline })).toMatchObject({ ok: false, error: "unreachable" });
    const known = fake.newToken();
    fake.profile(known, { kind: "ok", plan: "max", accountId: null, accountEmail: null });
    expect(await pasteClaudeToken(deps(sam), { token: known })).toMatchObject({ ok: true, planKnown: true });
    expect(await subscriptionRows(sam)).toHaveLength(1);
  });

  it("F-018/c7: rename, reorder and Use for are the member's alone and change the choice's order and scope; another member's or an admin's call is refused", async () => {
    const sam = await newMember("sam-order");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connected(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const task = await subscriptionTask(sam, { subscriptionId: work });
    expect(await choiceOf(sam, task)).toEqual({ kind: "use", subscriptionId: work });
    // Rename: 1 to 40 characters, trimmed.
    expect(await renameSubscription(deps(sam), { subscriptionId: work, name: "  Work  " })).toEqual({ ok: true });
    expect(await renameSubscription(deps(sam), { subscriptionId: work, name: "x".repeat(41) })).toMatchObject({ ok: false, error: "invalid-input" });
    expect(await renameSubscription(deps(sam), { subscriptionId: work, name: "   " })).toMatchObject({ ok: false, error: "invalid-input" });
    // Reorder: the member's whole list, each once. Personal first changes the choice.
    expect(await reorderSubscriptions(deps(sam), { subscriptionIds: [personal] })).toMatchObject({ ok: false, error: "invalid-input" });
    expect(await reorderSubscriptions(deps(sam), { subscriptionIds: [personal, work] })).toEqual({ ok: true });
    expect((await subscriptionRows(sam)).map((row) => [row.id, row.name])).toEqual([
      [personal, FAKE_CLAUDE_ACCOUNTS.personal.email],
      [work, "Work"],
    ]);
    expect(await choiceOf(sam, task)).toEqual({ kind: "use", subscriptionId: personal });
    // Use for: Personal for another project only, so this one's task uses Work.
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: personal, useFor: { kind: "chosen-projects", projectIds: [otherProject] } })).toEqual({ ok: true });
    expect(await choiceOf(sam, task)).toEqual({ kind: "use", subscriptionId: work });
    // A project the member can't open is refused.
    const restricted = projectIdSchema.parse(api.fixture.a.restrictedProject.id);
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: personal, useFor: { kind: "chosen-projects", projectIds: [restricted] } })).toMatchObject({ ok: false, error: "invalid-input" });
    // Another organization can't touch organization A's subscriptions; within organization A, admins share the pool.
    const otherOrg = await newMember("other-org", organizationIdSchema.parse(api.fixture.b.organization.id));
    expect(await renameSubscription(deps(otherOrg), { subscriptionId: work, name: "Mine" })).toMatchObject({ ok: false, error: "not-found" });
    expect(await reorderSubscriptions(deps(otherOrg), { subscriptionIds: [work, personal] })).toMatchObject({ ok: false, error: "invalid-input" });
    expect(await setSubscriptionUseFor(deps(otherOrg), { subscriptionId: work, useFor: { kind: "all-projects" } })).toMatchObject({ ok: false, error: "not-found" });
    expect(await disconnectSubscription(deps(otherOrg), { subscriptionId: work })).toMatchObject({ ok: false, error: "not-found" });
    expect((await subscriptionRows(sam)).map((row) => row.name)).toEqual([FAKE_CLAUDE_ACCOUNTS.personal.email, "Work"]);
  });
});

// ---------- profiles and starts ----------

const profileInput = (overrides: Partial<SaveAgentProfileInput>): SaveAgentProfileInput => ({
  profileId: null,
  name: `Profile ${randomUUID().slice(0, 6)}`,
  adapter: "claude-code",
  modelId: null,
  instructions: null,
  approvalRules: [],
  planFirst: false,
  access: { kind: "everyone" },
  mcpServers: [],
  skills: [],
  ...overrides,
});

const adminScope = (): MemberScope => ({ organizationId, memberId: memberIdSchema.parse(api.fixture.a.admin.id), role: "admin", projectRoles: new Map() });

describe("Paid by and the start (F-018/c5, c9, c10)", () => {
  it("F-018/c5: each refusal of saveAgentProfile: Paid by on OpenCode, a key in another format naming its provider, a subscription with a provider or a model it doesn't offer", async () => {
    const profileDeps = { db: api.test.db, ...api.deps.ports };
    const opus = modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-opus-5-5" });
    expect(await saveAgentProfile(profileDeps, adminScope(), profileInput({ adapter: "opencode", paidBy: "member-subscription", modelName: opus }))).toMatchObject({ ok: false, error: "paid-by-unsupported" });
    const gateway = await api.test.db.modelProvider.create({
      data: { organizationId, name: "Gateway", baseUrl: "https://gateway.example/v1", apiFormat: "openai_compatible", authScheme: "bearer", tokenSecretRef: "ref-gateway" },
    });
    const format = await saveAgentProfile(profileDeps, adminScope(), profileInput({ paidBy: "key", providerId: providerIdSchema.parse(gateway.id), modelName: opus }));
    expect(format).toMatchObject({ ok: false, error: "model-format" });
    expect(format.ok ? "" : format.message).toContain("Gateway");
    expect(await saveAgentProfile(profileDeps, adminScope(), profileInput({ paidBy: "member-subscription", providerId: world.providerId, modelName: opus }))).toMatchObject({ ok: false, error: "invalid-input" });
    const notOffered = await saveAgentProfile(profileDeps, adminScope(), profileInput({ paidBy: "member-subscription", modelName: modelNameSchema.parse({ kind: "catalog", catalogId: "openai/gpt-5" }) }));
    expect(notOffered).toMatchObject({ ok: false, error: "model-not-offered" });
    expect(notOffered.ok ? "" : notOffered.message).toContain("Claude Opus 5.5");
    // A model a subscription offers, with no provider, saves.
    expect(await saveAgentProfile(profileDeps, adminScope(), profileInput({ paidBy: "member-subscription", modelName: modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" }) }))).toMatchObject({ ok: true });
  });

  it("F-018/c9: the starter pays for the whole task; each turn uses their first allowed, usable subscription not at a limit; none can't start, with its reason; each automation kind refuses a subscription profile", async () => {
    const sam = await newMember("sam-payer");
    const prompt = (scope: MemberScope) =>
      api.test.db.$transaction((tx) => createPromptTask({ tx, scope, ...api.deps.ports }, { projectId: openProject, prompt: "Tidy the README", agentProfileId: claudeProfileId }));
    // None connected: it can't start, and says why.
    expectRefused(await prompt(sam), "subscription-unavailable", "Organization › Models");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connected(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const started = await prompt(sam);
    if (!started.ok) {
      throw new Error(started.message);
    }
    const session = await api.test.db.session.findUniqueOrThrow({ where: { id: started.sessionId }, select: { paidByMemberId: true, claudeSubscriptionId: true, providerId: true, subscriptionModel: true } });
    expect(session).toEqual({ paidByMemberId: sam.memberId, claudeSubscriptionId: work, providerId: null, subscriptionModel: "claude-opus-5-5" });
    // Another member steers: the starter still pays; Work at its limit, the next turn is Personal's.
    const task = await subscriptionTask(sam, { subscriptionId: work, sessionState: "idle" });
    const priya = await newMember("priya-steers");
    await api.test.db.task.update({ where: { id: task.taskId }, data: { driverMemberId: priya.memberId } });
    await api.test.db.claudeSubscription.update({ where: { id: work }, data: { limitedUntil: new Date(current + HOUR), limitWindow: "five_hour" } });
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
    expect(await sessionSubscription(task)).toBe(personal);
    const row = await api.test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { paidByMemberId: true } });
    expect(row.paidByMemberId).toBe(sam.memberId);
    // Both ended: none usable, all-ended.
    await api.test.db.claudeSubscription.updateMany({ where: { id: { in: [work, personal] } }, data: { endedAt: new Date(current), endedReason: "expired" } });
    expectRefused(await prompt(sam), "subscription-unavailable", "sign in with Claude again");
    // Each automation kind can use a shared organization Claude subscription profile.
    const filter = intakeFilterSchema.parse({ labels: { mode: "any", names: ["agent"] } });
    const base = { taskKind: "code", agentProfileId: claudeProfileId, poolLabels: [], requireApproval: false } as const;
    const kinds: readonly AutomationSettings[] = [
      { ...base, name: `Intake ${randomUUID().slice(0, 4)}`, kind: "intake_rule", filter },
      { ...base, name: `Nightly ${randomUUID().slice(0, 4)}`, kind: "schedule", schedule: "0 3 * * *", timeZone: "UTC", skipWhileOpen: true, does: { kind: "prompt", title: "Nightly", prompt: "Check the build" } },
      { ...base, name: `Hook ${randomUUID().slice(0, 4)}`, kind: "webhook", auth: "signature", skipWhileOpen: false, filter: [], idempotencyField: null, title: "Alert", prompt: "Look at {{body.alert}}" },
    ];
    for (const settings of kinds) {
      const saved = await saveAutomation({ db: api.test.db, ...api.deps.ports, secretStore: api.fakes.secretStore }, adminScope(), { projectId: openProject, automationId: null, settings });
      expect(saved, settings.kind).toMatchObject({ ok: true });
    }
  });

  it("F-018/c10: no switch row reads on; off refuses a start, makes a running task wait after its turn, and keeps the tokens", async () => {
    const organization = await api.test.db.organization.create({ data: { id: randomUUID(), name: "fresh", slug: `fresh-${randomUUID().slice(0, 8)}`, createdAt: new Date() } });
    expect(await memberSubscriptionsOnInTx(api.test.db, organizationIdSchema.parse(organization.id))).toBe(true);
    const sam = await newMember("sam-switch");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(sam, { subscriptionId: work });
    await api.test.db.organizationSetting.upsert({ where: { organizationId }, create: { organizationId, memberClaudeSubscriptions: false }, update: { memberClaudeSubscriptions: false } });
    try {
      const refused = await api.test.db.$transaction((tx) => createPromptTask({ tx, scope: sam, ...api.deps.ports }, { projectId: openProject, prompt: "Tidy", agentProfileId: claudeProfileId }));
      expectRefused(refused, "subscription-unavailable", "turned off");
      // The running turn finishes; after it, the task waits with a needs-you for its starter.
      await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
      const items = await api.test.db.needsYouItem.findMany({ where: { taskId: task.taskId, reason: "subscription_unavailable", state: "open" }, select: { audience: true } });
      expect(items).toEqual([{ audience: "driver" }]);
      const gate = await api.test.db.$transaction((tx) => checkBudget(tx, { organizationId, projectId: openProject, modelId: null, origin: "message", now: current, payment: { taskId: task.taskId } }));
      expect(gate).toMatchObject({ kind: "held", reason: "subscription-unavailable", unavailable: "switch-off" });
      // The token is still there, in the secret store.
      const row = await api.test.db.claudeSubscription.findUniqueOrThrow({ where: { id: work }, select: { tokenSecretRef: true, endedAt: true } });
      expect(row.endedAt).toBeNull();
      expect((await api.fakes.secretStore.get(organizationId, secretRefSchema.parse(row.tokenSecretRef))).ok).toBe(true);
    } finally {
      await api.test.db.organizationSetting.update({ where: { organizationId }, data: { memberClaudeSubscriptions: true } });
    }
  });
});

// ---------- at a limit ----------

const steerTexts = (task: Seeded): readonly string[] =>
  commandsFor(task).flatMap((command) => {
    const body: unknown = command.body;
    return command.kind === "steer" && typeof body === "object" && body !== null && "text" in body && typeof body.text === "string" ? [body.text] : [];
  });

const kindsFor = (task: Seeded): readonly string[] => commandsFor(task).map((command) => command.kind);

describe("moving on at a limit, and the wait (F-018/c12, c13)", () => {
  it("F-018/c12: a limited turn on Work moves an Automatic task to Personal with the thread's line and starts the next turn at once; with Personal at its limit too it waits until the earlier reset, a message meanwhile is held and sent then, a queued task of the same member waits only when its own choice does, and the continuation goes back to Work once Work has reset; Stop clears the wait", async () => {
    const sam = await newMember("sam-limits");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connected(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    // A third, used only for the other project: a task there has a choice of its own.
    const spare = await pastedUnknown(sam);
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: spare, useFor: { kind: "chosen-projects", projectIds: [otherProject] } })).toEqual({ ok: true });
    const task = await subscriptionTask(sam, { subscriptionId: work });

    // Work's 5-hour limit: on to Personal at once, the line, credentials.changed, and ostra's continue line.
    const workReset = current + HOUR;
    expect(await limited(task, work, workReset)).toBe("moved-on");
    expect(await sessionSubscription(task)).toBe(personal);
    expect(kindsFor(task)).toEqual(["credentials.changed", "steer"]);
    expect(steerTexts(task)).toEqual([CONTINUE_LINE]);
    expect(await movedLines(task)).toEqual([expect.objectContaining({ kind: "subscription.moved", change: "moved-on", fromSubscriptionId: work, toSubscriptionId: personal, window: "five_hour" })]);
    const audit = await api.test.db.auditEntry.findMany({ where: { entityId: { in: [task.taskId, work] }, action: { in: ["claude.moved_on", "claude.limit_reached"] } }, select: { action: true } });
    expect(audit.map((entry) => entry.action).sort()).toEqual(["claude.limit_reached", "claude.moved_on"]);

    // Personal's weekly limit too: the task waits for the earlier reset, Work's, on Work.
    expect(await limited(task, personal, current + 4 * HOUR, "seven_day")).toBe("waiting");
    const waiting = await api.test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { limitResetAt: true, limitWindow: true } });
    expect(waiting).toEqual({ limitResetAt: new Date(workReset), limitWindow: "five_hour" });
    expect(await sessionSubscription(task)).toBe(work);
    const continuation = api.fakes.jobs.jobs.find((job) => job.job === "claude.continue" && job.key.includes(task.taskId));
    expect(continuation?.options?.startAfterMs).toBe(HOUR);
    expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "waiting", toSubscriptionId: work, resetAt: workReset }));

    // The turn ends; a message meanwhile is held, not sent.
    await api.test.db.session.update({ where: { id: task.sessionId }, data: { state: "idle" } });
    const before = commandsFor(task).length;
    const sent = await api.test.db.$transaction((tx) =>
      sendMemberMessageInTx({ ...movesDeps() }, tx, sam, { taskId: task.taskId, clientMessageId: clientMessageIdSchema.parse(randomUUID()), text: "Also fix the typo in the title", intent: "message", sender: "driver" }),
    );
    expect(sent).toMatchObject({ ok: true, held: true });
    expect(commandsFor(task)).toHaveLength(before);
    expect(await api.test.db.usageLimitHeldTurn.count({ where: { taskId: task.taskId, releasedAt: null } })).toBe(1);

    // A queued task of Sam's in the other project has Spare: it doesn't wait.
    const elsewhere = await subscriptionTask(sam, { subscriptionId: null, projectId: otherProject });
    const elsewhereGate = await api.test.db.$transaction((tx) => checkBudget(tx, { organizationId, projectId: otherProject, modelId: null, origin: "dispatch", now: current, payment: { taskId: elsewhere.taskId } }));
    expect(elsewhereGate).toEqual({ kind: "open" });
    const hereGate = await api.test.db.$transaction((tx) => checkBudget(tx, { organizationId, projectId: openProject, modelId: null, origin: "dispatch", now: current, payment: { taskId: task.taskId } }));
    expect(hereGate).toMatchObject({ kind: "held", reason: "usage-limit", resetAt: workReset });

    // Work resets: the continuation goes back to Work, and sends the held message, not the continue line.
    current = workReset + 1_000;
    const continued = await api.test.db.$transaction((tx) => continueAfterLimitInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
    expect(continued).toBe("continued");
    expect(await sessionSubscription(task)).toBe(work);
    expect(steerTexts(task)).toEqual([CONTINUE_LINE, "Also fix the typo in the title"]);
    expect((await api.test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { limitResetAt: true } })).limitResetAt).toBeNull();
    expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "continued", toSubscriptionId: work }));

    // Both at their limits again; Stop clears the wait and its held turns.
    await limited(task, work, current + HOUR);
    await limited(task, personal, current + 2 * HOUR);
    await api.test.db.$transaction((tx) => clearLimitWaitInTx(tx, task.taskId));
    expect((await api.test.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { limitResetAt: true } })).limitResetAt).toBeNull();
    expect(await api.test.db.usageLimitHeldTurn.count({ where: { taskId: task.taskId, releasedAt: null } })).toBe(0);
  });

  it("F-018/c13: a pinned task waits at its subscription's limit instead of moving on; a pin changed mid-task applies from the next turn; a pin to a subscription not allowed for the project is refused", async () => {
    const sam = await newMember("sam-pins");
    const work = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    const personal = await connected(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const spare = await pastedUnknown(sam);
    expect(await setSubscriptionUseFor(deps(sam), { subscriptionId: spare, useFor: { kind: "chosen-projects", projectIds: [otherProject] } })).toEqual({ ok: true });

    // Pinned to Personal: at Personal's limit it waits, though Work is free.
    const pinned = await subscriptionTask(sam, { subscriptionId: personal, pinId: personal });
    expect(await limited(pinned, personal, current + 2 * HOUR)).toBe("waiting");
    expect(await sessionSubscription(pinned)).toBe(personal);
    expect((await api.test.db.task.findUniqueOrThrow({ where: { id: pinned.taskId }, select: { limitResetAt: true } })).limitResetAt).toEqual(new Date(current + 2 * HOUR));
    await api.test.db.claudeSubscription.update({ where: { id: personal }, data: { limitedUntil: null, limitWindow: null } });

    // A running task's pin changes: the turn going stays on Work; the next turn is Personal's.
    const running = await subscriptionTask(sam, { subscriptionId: work });
    const pinDeps = { db: api.test.db, ...movesDeps() };
    expect(await setTaskSubscriptionPin(pinDeps, sam, { taskId: running.taskId, subscriptionId: personal })).toEqual({ ok: true });
    expect(await sessionSubscription(running)).toBe(work);
    expect(kindsFor(running)).toEqual([]);
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: running.taskId }));
    expect(await sessionSubscription(running)).toBe(personal);
    expect(kindsFor(running)).toEqual(["credentials.changed"]);
    expect(await api.test.db.auditEntry.count({ where: { entityId: running.taskId, action: "claude.pin_changed" } })).toBe(1);

    // Spare isn't used for this project; a member who can open the project can change the pin, another org can't.
    expect(await setTaskSubscriptionPin(pinDeps, sam, { taskId: running.taskId, subscriptionId: spare })).toMatchObject({ ok: false, error: "not-allowed" });
    const other = await newMember("other-pins");
    expect(await setTaskSubscriptionPin(pinDeps, other, { taskId: running.taskId, subscriptionId: null })).toEqual({ ok: true });
    const outsider = await newMember("outsider-pins", organizationIdSchema.parse(api.fixture.b.organization.id));
    expect(await setTaskSubscriptionPin(pinDeps, outsider, { taskId: running.taskId, subscriptionId: null })).toMatchObject({ ok: false, error: "not-found" });
    // A start may pin one of two allowed, and refuses one not allowed.
    const start = (pin: ClaudeSubscriptionId) =>
      api.test.db.$transaction((tx) => createPromptTask({ tx, scope: sam, ...api.deps.ports }, { projectId: openProject, prompt: "Tidy", agentProfileId: claudeProfileId, claudeSubscriptionPinId: pin }));
    expect(await start(spare)).toMatchObject({ ok: false, error: "subscription-not-allowed" });
    const withPin = await start(personal);
    expect(withPin.ok).toBe(true);
    if (withPin.ok) {
      expect((await api.test.db.task.findUniqueOrThrow({ where: { id: withPin.taskId }, select: { claudeSubscriptionPinId: true } })).claudeSubscriptionPinId).toBe(personal);
    }
  });
});

// ---------- a subscription gone ----------

describe("a subscription gone (F-018/c15)", () => {
  it("F-018/c15: disconnecting the one in use moves the task on at once; ended, refused and descoped move it at the next turn; a pinned one gone clears the pin; with none left the task waits with the needs-you for the right audience and never moves to another member or a key", async () => {
    const priya = await newMember("priya-gone");
    const first = await connected(priya, FAKE_CLAUDE_ACCOUNTS.work);
    const second = await connected(priya, FAKE_CLAUDE_ACCOUNTS.personal);
    const third = await pastedUnknown(priya);
    const fourth = await pastedUnknown(priya);
    // Another organization's subscription, which Priya's task must never reach.
    const samOtherOrg = await newMember("sam-bystander", organizationIdSchema.parse(api.fixture.b.organization.id));
    const sams = await connected(samOtherOrg, FAKE_CLAUDE_ACCOUNTS.work);
    const task = await subscriptionTask(priya, { subscriptionId: first });
    const pinnedOnThird = await subscriptionTask(priya, { subscriptionId: third, pinId: third, sessionState: "idle" });

    // Disconnected while in use: on to the next at once.
    expect(await disconnectSubscription(deps(priya), { subscriptionId: first })).toEqual({ ok: true });
    expect(await sessionSubscription(task)).toBe(second);
    expect(kindsFor(task)).toEqual(["credentials.changed"]);

    // Refused (a 401 from the key proxy): ended now, the session moves at its next turn.
    await api.test.db.$transaction((tx) => recordSubscriptionRefusedInTx(movesDeps(), tx, { organizationId, payer: priya.memberId, subscriptionId: second, status: 401 }));
    expect(await sessionSubscription(task)).toBe(second);
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
    expect(await sessionSubscription(task)).toBe(third);

    // Ended by its date: at the next turn.
    await api.test.db.claudeSubscription.update({ where: { id: third }, data: { expiresAt: new Date(current - 1_000) } });
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
    expect(await sessionSubscription(task)).toBe(fourth);
    // The task pinned on the ended one goes Automatic, the thread saying so.
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: pinnedOnThird.taskId }));
    expect(await sessionSubscription(pinnedOnThird)).toBe(fourth);

    // Descoped: the project taken out of the last one's Use for; a pin on it is cleared at once.
    const pinnedOnFourth = await subscriptionTask(priya, { subscriptionId: fourth, pinId: fourth });
    expect(await setSubscriptionUseFor(deps(priya), { subscriptionId: fourth, useFor: { kind: "chosen-projects", projectIds: [otherProject] } })).toEqual({ ok: true });
    expect((await api.test.db.task.findUniqueOrThrow({ where: { id: pinnedOnFourth.taskId }, select: { claudeSubscriptionPinId: true } })).claudeSubscriptionPinId).toBeNull();
    expect(await movedLines(pinnedOnFourth)).toEqual([expect.objectContaining({ change: "pin-cleared", fromSubscriptionId: fourth })]);
    expect(await sessionSubscription(task)).toBe(fourth);
    // Its next turn: none left. The needs-you is the payer's own, and nothing moved it to Sam or a key.
    await api.test.db.$transaction((tx) => afterSubscriptionTurnInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }));
    const items = await api.test.db.needsYouItem.findMany({ where: { taskId: task.taskId, reason: "subscription_unavailable", state: "open" }, select: { audience: true } });
    expect(items).toEqual([{ audience: "driver" }]);
    const session = await api.test.db.session.findUniqueOrThrow({ where: { id: task.sessionId }, select: { claudeSubscriptionId: true, providerId: true, paidByMemberId: true } });
    expect(session.claudeSubscriptionId).not.toBe(sams);
    expect(session.providerId).toBeNull();
    expect(session.paidByMemberId).toBe(priya.memberId);
    expect((await movedLines(task)).at(-1)).toEqual(expect.objectContaining({ change: "unavailable", unavailable: "none-for-project" }));

    // Connecting one again resolves it through the continuation.
    const back = await connected(priya, FAKE_CLAUDE_ACCOUNTS.work);
    expect(api.fakes.jobs.jobs.some((job) => job.job === "claude.continue" && job.key.includes(task.taskId))).toBe(true);
    expect(await api.test.db.$transaction((tx) => continueAfterLimitInTx(movesDeps(), tx, { organizationId, taskId: task.taskId }))).toBe("continued");
    expect(await sessionSubscription(task)).toBe(back);
    expect(await api.test.db.needsYouItem.count({ where: { taskId: task.taskId, reason: "subscription_unavailable", state: "open" } })).toBe(0);

    // When the member who connected a shared subscription leaves while an active org admin remains,
    // the organization's shared subscriptions are reassigned to an active admin so tasks keep working.
    await api.test.db.member.update({ where: { id: priya.memberId }, data: { state: "removed", removedAt: new Date(current) } });
    const removedRefs = await api.test.db.$transaction((tx) => removeMemberSubscriptionsInTx(movesDeps(), tx, organizationId, priya.memberId));
    expect(removedRefs).toEqual([]);
    expect(await api.test.db.claudeSubscription.count({ where: { id: back, organizationId } })).toBe(1);
    expect(await api.test.db.claudeSubscription.count({ where: { organizationId, memberId: priya.memberId } })).toBe(0);
    await api.test.db.claudeSubscription.delete({ where: { id: sams } });
  });
});

// ---------- reopen on another agent, setup, isolation ----------

describe("a reopen on another agent, the setup step, and what stays unseen (F-018/c17, c18)", () => {
  it("F-018/c17: a reopen from Claude Code to OpenCode and back starts from the rebuild template, never the archive", async () => {
    const sam = await newMember("sam-reopen");
    const task = await subscriptionTask(sam, { subscriptionId: null });
    await api.test.db.session.update({ where: { id: task.sessionId }, data: { state: "ended", outcome: "with_changes", endedAt: new Date(current) } });
    const reopen = async (profileId: string) => {
      const session = await api.test.db.session.create({ data: { organizationId, projectId: openProject, taskId: task.taskId, agentProfileId: profileId, origin: "rebuilt", state: "starting", startedAt: new Date((current += 1_000)) } });
      const adapter = (await api.test.db.agentProfile.findUniqueOrThrow({ where: { id: profileId }, select: { adapter: true } })).adapter;
      const plan = await api.test.db.$transaction((tx) => reopenPlanInTx(tx, { id: task.taskId, organizationId }, { id: session.id, agentProfileId: profileId }, adapter, undefined, current));
      await api.test.db.session.update({ where: { id: session.id }, data: { state: "ended", outcome: "with_changes", endedAt: new Date(current) } });
      return plan;
    };
    expect(await reopen(world.profileId)).toEqual({ step: "rebuilt", reason: "other-agent" });
    expect(await reopen(claudeProfileId)).toEqual({ step: "rebuilt", reason: "other-agent" });
  });

  it("F-018/c18: connecting a subscription with no provider ticks the model step and makes the \"Claude Code\" profile the new projects' default", async () => {
    const organizationB = organizationIdSchema.parse(api.fixture.b.organization.id);
    await api.test.db.claudeSubscription.deleteMany({ where: { organizationId: organizationB } });
    await api.test.db.agentProfile.deleteMany({ where: { organizationId: organizationB, adapter: "claude-code" } });
    expect(await modelStepDoneInTx(api.test.db, organizationB)).toBe(false);
    const fallback = agentProfileIdSchema.parse((await api.test.db.agentProfile.create({ data: { organizationId: organizationB, name: "OpenCode", adapter: "opencode", builtIn: true } })).id);
    expect(await newProjectCodeProfileInTx(api.test.db, organizationB, fallback)).toBe(fallback);
    const bAdmin: MemberScope = { organizationId: organizationB, memberId: memberIdSchema.parse(api.fixture.b.admin.id), role: "admin", projectRoles: new Map() };
    await connected(bAdmin, FAKE_CLAUDE_ACCOUNTS.personal);
    expect(await modelStepDoneInTx(api.test.db, organizationB)).toBe(true);
    const profile = await api.test.db.agentProfile.findFirstOrThrow({ where: { organizationId: organizationB, adapter: "claude-code", builtIn: true }, select: { id: true, name: true, paidBy: true, modelCatalogId: true, providerId: true } });
    expect(profile).toEqual({ id: profile.id, name: "Claude Code", paidBy: "member_subscription", modelCatalogId: "anthropic/claude-opus-5-5", providerId: null });
    expect(await newProjectCodeProfileInTx(api.test.db, organizationB, fallback)).toBe(profile.id);
    // Organization A has a provider: its new projects keep the key-paid default.
    expect(await newProjectCodeProfileInTx(api.test.db, organizationId, agentProfileIdSchema.parse(world.profileId))).toBe(world.profileId);
    // With the switch off, a subscription doesn't do the step.
    await api.test.db.organizationSetting.upsert({ where: { organizationId: organizationB }, create: { organizationId: organizationB, memberClaudeSubscriptions: false }, update: { memberClaudeSubscriptions: false } });
    expect(await modelStepDoneInTx(api.test.db, organizationB)).toBe(false);
  });

  it("F-018: another organization's rows stay unseen in every new read, while org members share the org pool", async () => {
    const organizationB = organizationIdSchema.parse(api.fixture.b.organization.id);
    await api.test.db.claudeSubscription.deleteMany({ where: { organizationId: organizationB } });
    const bMember = await newMember("b-member", organizationB);
    const theirs = await connected(bMember, FAKE_CLAUDE_ACCOUNTS.work);
    const sam = await newMember("sam-isolation");
    const mine = await connected(sam, FAKE_CLAUDE_ACCOUNTS.work);
    // The choice and allowed list read only the caller's organization's shared pool.
    const allowed = await api.test.db.$transaction((tx) => allowedSubscriptionsInTx(tx, organizationId, openProject, current));
    expect(allowed.map((row) => row.id)).toEqual([mine]);
    const crossed = await api.test.db.$transaction((tx) => allowedSubscriptionsInTx(tx, organizationB, openProject, current));
    expect(crossed.map((row) => row.id)).not.toContain(mine);
    for (const call of [
      renameSubscription(deps(sam), { subscriptionId: theirs, name: "Mine" }),
      setSubscriptionUseFor(deps(sam), { subscriptionId: theirs, useFor: { kind: "all-projects" } }),
      disconnectSubscription(deps(sam), { subscriptionId: theirs }),
    ]) {
      expect(await call).toMatchObject({ ok: false, error: "not-found" });
    }
    // A runner's report naming another organization's subscription changes nothing.
    expect(await api.test.db.$transaction((tx) => recordSubscriptionRefusedInTx(movesDeps(), tx, { organizationId, payer: sam.memberId, subscriptionId: theirs, status: 401 }))).toBe(false);
    expect((await api.test.db.claudeSubscription.findUniqueOrThrow({ where: { id: theirs }, select: { endedAt: true } })).endedAt).toBeNull();
    expect(claudeSubscriptionIdSchema.safeParse(theirs).success).toBe(true);
  });
});
