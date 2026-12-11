import { randomBytes, randomUUID } from "node:crypto";

import { ResendEmailAdapter } from "@ostra/adapter-email-resend";
import { SmtpEmailAdapter } from "@ostra/adapter-email-smtp";
import { createLogger, systemClock as adapterClock } from "@ostra/adapter-sdk";
import { startFakeResendApi } from "@ostra/adapter-sdk/testing";
import type { FakeResendApi } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  claudeSubscriptionStateOf,
  claudeTokenExpiryPass,
  finishClaudeSignIn,
  loadClaudeTokenNoticeView,
  mailDate,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  saveEmailSettings,
  startClaudeSignIn,
  SUBSCRIPTION_ENDING_NOTICE_MS,
} from "@ostra/domain";
import type { ClaudeSubscriptionDeps, MemberScope } from "@ostra/domain";
import { createFakeClaudeAccountKit, FAKE_CLAUDE_ACCOUNTS } from "@ostra/domain/testing";
import type { FakeClaudeAccount } from "@ostra/domain/testing";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import { memberIdSchema, organizationIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, OrganizationId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createNotificationChannels } from "../notifications/channels.ts";
import { notifyDeliverHandler } from "../notifications/deliver.ts";
import type { NotifyDeps } from "../notifications/deliver.ts";
import { createEmailChannel } from "../notifications/email.ts";
import type { EmailAdapterFactories } from "../notifications/email.ts";
import { claudeTokenExpiryHandler } from "../reactions/claude.ts";
import type { ClaudeJobDeps } from "../reactions/claude.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { queuedDeliveries } from "../testing/notify.ts";
import { jobContext } from "../testing/turns.ts";
import { createConnectionTrackers } from "../tracker/connections.ts";

// Milestone 12, ticket 09 (F-018/c16, Q374's default): a Claude token's end. The daily
// `claude.token-expiry` pass, on a moving clock against a real database and queue: 14 days before
// a subscription's own end it's `ending`, and its member is told once, in the panel and by mail
// (the real Resend adapter on its fake), naming the subscription and nothing of its token; at its
// end it's `ended: expired`, audited, and `subscriptionGone` clears a pin on it. A Renew in the
// meantime makes the notice moot.

let test: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let resend: FakeResendApi;
let organizationId: OrganizationId;
let projectId: ProjectId;
const codeHost = new FakeCodeHost();
const secretStore = new FakeSecretStore();
const logger = createLogger(() => undefined);
const PUBLIC_URL = "https://ostra.example";
const DAY = 24 * 3_600_000;
const taken = new Set<string>();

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
  resend = await startFakeResendApi();
});

afterAll(async () => {
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await resend.close();
  await test.dispose();
});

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

const connect = async (scope: MemberScope, account: FakeClaudeAccount, renews: ClaudeSubscriptionId | null = null): Promise<ClaudeSubscriptionId> => {
  const authSessionId = `panel-${randomUUID()}`;
  const started = await startClaudeSignIn(deps(scope), { authSessionId, renews });
  if (!started.ok) {
    throw new Error(started.message);
  }
  const finished = await finishClaudeSignIn(deps(scope), { authSessionId, pasted: fake.approve(started.url, account) });
  if (!finished.ok) {
    throw new Error(finished.message);
  }
  return finished.subscriptionId;
};

const jobDeps = (): ClaudeJobDeps => ({ db: test.db, jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock, emailDelaySeconds: 0 });

const pass = () => claudeTokenExpiryPass(jobDeps());

const factories: EmailAdapterFactories = {
  resend: (options, context) => new ResendEmailAdapter({ ...options, baseUrl: resend.url }, context),
  smtp: (options, context) => new SmtpEmailAdapter(options, context),
};

const notifyDeps = (): NotifyDeps & { readonly close: () => void } => {
  const email = createEmailChannel({ db: test.db, secretStore, clock, logger, publicUrl: PUBLIC_URL, stallMinutes: 30, fromSettings: { source: "panel", fromName: "ostra" }, factories });
  return {
    db: test.db,
    jobs,
    notices: postgresChangeNotices,
    outbox: postgresCommandOutbox,
    audit: postgresAuditLog,
    clock,
    adapters: { codeHost, modelProvider: new FakeModelProvider(), secretStore },
    logger,
    trackers: createConnectionTrackers({ db: test.db, secretStore, clock, logger }),
    channels: createNotificationChannels(test.db, { logger, clock: adapterClock }),
    email,
    publicUrl: PUBLIC_URL,
    emailDelaySeconds: 0,
    trackerCoalesceMinutes: 10,
    stallMinutes: 30,
    close: email.close,
  };
};

const deliverQueued = async (notify: NotifyDeps): Promise<void> => {
  for (const job of await queuedDeliveries(test.db, taken)) {
    await notifyDeliverHandler(notify)(jobContext("notify.deliver", { organizationId: job.organizationId, deliveryId: job.deliveryId }, logger));
  }
};

const subscription = (id: ClaudeSubscriptionId) =>
  test.db.claudeSubscription.findUniqueOrThrow({ where: { id }, select: { name: true, position: true, expiresAt: true, endedAt: true, endedReason: true, expiryNoticeAt: true } });

const noticesOf = (scope: MemberScope) =>
  test.db.notification.findMany({ where: { organizationId, memberId: scope.memberId, kind: "claude_token_expiring" }, include: { deliveries: true } });

describe("a Claude token's end (F-018/c16)", () => {
  it("F-018/c16: the job moves each subscription to ending 14 days before its own end and sends its notice once, then to ended: expired at the end", async () => {
    const notify = notifyDeps();
    const admin = { userId: fixture.a.admin.userId, memberId: memberIdSchema.parse(fixture.a.admin.id), instanceAdmin: true, organizationId };
    expect(await saveEmailSettings(notify, admin, { provider: "resend", fromAddress: "ostra@mail.example", fromName: "ostra", apiKey: resend.apiKey })).toMatchObject({ ok: true });
    const sam = await newMember("sam-expiry");
    const work = await connect(sam, FAKE_CLAUDE_ACCOUNTS.work);
    // A week later, Personal: its own end is a week after Work's.
    current += 7 * DAY;
    const personal = await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal);
    const workEnd = (await subscription(work)).expiresAt.getTime();
    const personalEnd = (await subscription(personal)).expiresAt.getTime();
    expect(personalEnd - workEnd).toBe(7 * DAY);
    // A task pinned to Work: its pin goes when Work ends.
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
        creatorMemberId: sam.memberId,
        driverMemberId: sam.memberId,
        claudeSubscriptionPinId: work,
      },
    });

    // A day before Work's 14 days: nothing.
    current = workEnd - SUBSCRIPTION_ENDING_NOTICE_MS - DAY;
    expect(await pass()).toEqual({ ending: 0, ended: 0 });
    expect(await noticesOf(sam)).toEqual([]);

    // Inside Work's 14 days, not Personal's: Work is ending, and Sam is told once.
    current = workEnd - SUBSCRIPTION_ENDING_NOTICE_MS + 3_600_000;
    const before = resend.received.length;
    await claudeTokenExpiryHandler(jobDeps())(jobContext("claude.token-expiry", {}, logger));
    const workRow = await subscription(work);
    expect(claudeSubscriptionStateOf(workRow, current)).toEqual({ state: "ending", expiresAt: workEnd });
    expect(workRow.expiryNoticeAt?.getTime()).toBe(current);
    expect(claudeSubscriptionStateOf(await subscription(personal), current)).toEqual({ state: "connected", expiresAt: personalEnd });
    const [notice, ...others] = await noticesOf(sam);
    expect(others).toEqual([]);
    expect(notice?.deliveries.map((row) => row.channel).sort()).toEqual(["email", "panel"]);
    await deliverQueued(notify);
    const mails = resend.received.slice(before);
    const address = (await test.db.user.findFirstOrThrow({ where: { members: { some: { id: sam.memberId } } }, select: { email: true } })).email;
    expect(mails.map((mail) => mail.to)).toEqual([[address]]);
    const [mail] = mails;
    expect(mail?.subject).toBe(`Your Claude token ${FAKE_CLAUDE_ACCOUNTS.work.email} ends on ${mailDate(workEnd)}`);
    expect(mail?.text).toContain(`Renew it: ${PUBLIC_URL}/organization/models`);
    const delivered = (await noticesOf(sam)).flatMap((row) => row.deliveries);
    expect(delivered.every((row) => row.state === "sent")).toBe(true);
    // Once: the next day's pass sends nothing more.
    current += DAY;
    expect(await pass()).toEqual({ ending: 0, ended: 0 });
    expect(await noticesOf(sam)).toHaveLength(1);

    // Inside Personal's 14 days: its own notice, once.
    current = personalEnd - SUBSCRIPTION_ENDING_NOTICE_MS + 3_600_000;
    expect(await pass()).toEqual({ ending: 1, ended: 0 });
    expect(await noticesOf(sam)).toHaveLength(2);

    // Work's end: ended, expired, audited, and the pin on it is cleared (Q379).
    current = workEnd + 60_000;
    expect(await pass()).toEqual({ ending: 0, ended: 1 });
    expect(await subscription(work)).toMatchObject({ endedReason: "expired", endedAt: new Date(current) });
    expect(claudeSubscriptionStateOf(await subscription(work), current)).toEqual({ state: "ended", reason: "expired", endedAt: current });
    expect((await test.db.task.findUniqueOrThrow({ where: { id: task.id } })).claudeSubscriptionPinId).toBeNull();
    const ended = await test.db.auditEntry.findMany({ where: { organizationId, action: "claude.token_ended", entityId: work } });
    expect(ended.map((entry) => entry.data)).toEqual([{ reason: "expired" }]);
    expect(await pass()).toEqual({ ending: 0, ended: 0 });

    // A Renew of Personal before its end: back to connected, and its notice says nothing any more.
    const personalNotice = (await noticesOf(sam)).find((row) => row.deliveries.some((delivery) => delivery.idempotencyKey.includes(personal)));
    const key = personalNotice?.deliveries[0]?.idempotencyKey ?? "";
    expect(await loadClaudeTokenNoticeView(test.db, { organizationId, memberId: sam.memberId, key })).toMatchObject({ subscriptionName: FAKE_CLAUDE_ACCOUNTS.personal.email, expiresAt: personalEnd });
    expect(await connect(sam, FAKE_CLAUDE_ACCOUNTS.personal, personal)).toBe(personal);
    const renewed = await subscription(personal);
    expect(renewed).toMatchObject({ position: 1, expiryNoticeAt: null, endedAt: null });
    expect(claudeSubscriptionStateOf(renewed, current).state).toBe("connected");
    expect(await loadClaudeTokenNoticeView(test.db, { organizationId, memberId: sam.memberId, key })).toBeNull();

    // No token anywhere: not in a notification, a delivery, a mail, an audit entry or a job.
    const stored = JSON.stringify([
      await test.db.notification.findMany({ where: { organizationId }, include: { deliveries: true } }),
      await test.db.auditEntry.findMany({ where: { organizationId } }),
      await test.db.$queryRaw`SELECT data FROM pgboss.job WHERE name IN ('notify.deliver', 'claude.token-expiry')`,
      resend.received,
    ]);
    for (const token of fake.issued) {
      expect(stored).not.toContain(token);
    }
    notify.close();
  });
});
