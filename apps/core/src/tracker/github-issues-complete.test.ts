import { randomUUID } from "node:crypto";

import { createFakeGitHub } from "@ostra/adapter-github/testing";
import type { FakeGitHub, FakeIssue, FakePlanningStatus, FakeRepo } from "@ostra/adapter-github/testing";
import { createLogger, ok, systemClock as adapterClock } from "@ostra/adapter-sdk";
import type { AssignRequest, AssignResult, BoardRef, LogRecord, TicketRef, TrackerUser } from "@ostra/adapter-sdk";
import { TinyTracker } from "@ostra/adapter-sdk/testing";
import { createTestDatabase, seedInstallation, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  attachBoard,
  connectGitHubIssues,
  draftBoardMapping,
  fanOutNotification,
  parseBoardMapping,
  parseCachedAssignees,
  parseCachedFields,
  parseCachedProjectFields,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  saveAutomation,
  saveBoardMapping,
  startTicketTask,
  systemClock,
} from "@ostra/domain";
import type { BoardMapping, GitHubIssuesAccessKit, MemberScope } from "@ostra/domain";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import {
  agentProfileIdSchema,
  connectionIdSchema,
  draftIdSchema,
  needsYouItemIdSchema,
  notificationDeliveryIdSchema,
  sessionIdSchema,
  taskEventSchema,
  taskIdSchema,
  ticketIdSchema,
  ticketKeySchema,
  ticketWriteIdSchema,
  webhookDeliveryIdSchema,
} from "@ostra/protocol";
import type { BoardId, ConnectionId, OrganizationId, SessionId, TaskId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { intakeMatchHandler } from "../automations/automations.ts";
import { createBlobService } from "../blobs/blob-service.ts";
import type { BlobService } from "../blobs/blob-service.ts";
import type { DocumentTextReader } from "../files/text/index.ts";
import { createNotificationChannels, mailOffChannel, notifyDeliverHandler } from "../notifications/index.ts";
import { draftApplyHandler } from "../refine/apply.ts";
import { automationJobDeps, scopeOf } from "../testing/automations.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { testFileSettings, testTextReader } from "../testing/files.ts";
import { jobContext } from "../testing/turns.ts";
import { seedOnlineRunner, seedWorld } from "../testing/world.ts";
import type { World } from "../testing/world.ts";
import { toPayload } from "../webhooks/inbox.ts";
import { recordOnlyHandler, webhookProcessHandler } from "../webhooks/process.ts";
import type { WebhookHandler } from "../webhooks/process.ts";
import { assignDriverToTicket } from "./assign-driver.ts";
import { createConnectionTrackers } from "./connections.ts";
import type { ConnectionTrackers } from "./connections.ts";
import { fetchContextHandler } from "./context.ts";
import { githubIssuesAccessKit } from "./github-issues-access.ts";
import { githubAppWebhookHandler } from "./github-issues-events.ts";
import { pollBoard, pollProjectItems } from "./ingest.ts";
import type { TrackerIngestDeps } from "./ingest.ts";
import type { IssueCommandDeps } from "./issue-commands.ts";
import { ticketSyncHandler } from "./writer.ts";

// Milestone 14 ticket 08 (F-158..F-166): GitHub Issues complete through core on the HTTP fake
// GitHub and Postgres (plus TinyTracker subclasses for cross-tracker Linear/Jira driver assignment
// parity). Exercises real webhooks, polling, project-items polling, status fallback, issue
// commands, refine draft writes, driver assignment, mentions, artifacts and ticket context.

const PUBLIC_URL = "http://localhost:3000";
const MiB = 1024 * 1024;
const SECRET_COMMENT = "super-secret-command-body-never-logged";
const SECRET_FIELD_VAL = "secret-field-value-never-logged";

const repo = (id: number, name: string, visibility: "public" | "private"): FakeRepo => ({
  id,
  owner: "acme",
  name,
  defaultBranch: "main",
  files: { "README.md": `# ${name}\n` },
  branches: ["main"],
  visibility,
});

const PLANNING_STATUSES: readonly FakePlanningStatus[] = [
  { id: 101, name: "Backlog", category: "backlog" },
  { id: 102, name: "In Progress", category: "started" },
  { id: 103, name: "In Review", category: "started" },
  { id: 104, name: "Done", category: "completed" },
];

/** Minimal email-based tracker stand-in for Linear/Jira driver-assignment parity tests (F-164/c3,c4). */
const createAssignableStubTracker = (
  name: string,
  match: { readonly email: string; readonly userId: string; readonly name: string },
): { readonly tracker: TinyTracker; readonly assignedIds: readonly string[] } => {
  const assignedIds: string[] = [];
  const tracker = new TinyTracker();
  const matchedEmail = match.email.toLowerCase();
  Object.defineProperty(tracker, "name", { value: name });
  Object.defineProperty(tracker, "capabilities", { value: { ...tracker.capabilities, assign: true, mentions: true } });
  tracker.findUsersByEmail = (_board: BoardRef, emails: readonly string[]) => {
    const found: TrackerUser[] = emails
      .filter((email) => email.toLowerCase() === matchedEmail)
      .map((email) => ({ email, userId: match.userId, mention: `@${match.userId}` }));
    return Promise.resolve(ok(found));
  };
  tracker.assignTicket = (_board: BoardRef, _ticket: TicketRef, request: AssignRequest) => {
    const id = request.add[0]?.userId ?? "";
    assignedIds.push(id);
    const result: AssignResult = {
      assignees: [{ id, name: match.name }],
      outcomes: [{ userId: id, outcome: "added" }],
    };
    return Promise.resolve(ok(result));
  };
  return { tracker, assignedIds };
};

let test: TestDatabase;
let fixture: IsolationFixture;
let jobs: Jobs;
let world: World;
let blobs: BlobService;
let text: DocumentTextReader;
let fake: FakeGitHub;
let organizationId: OrganizationId;
let appConnectionId: ConnectionId;
let issuesConnectionId: ConnectionId;
let trackers: ConnectionTrackers;
let kit: GitHubIssuesAccessKit;
let admin: MemberScope;
let member: MemberScope;
let publicBoardId: BoardId;
let privateBoardId: BoardId;
let linkedGitHubUserId: number;
let linkedGitHubLogin: string;
const codeHost = new FakeCodeHost();
const secretStore = new FakeSecretStore();
const records: LogRecord[] = [];
const logger = createLogger((record) => records.push(record));

const codeHostHandler: WebhookHandler = () => Promise.resolve({ outcome: "ignored", reason: "code-host" });

const ingestDeps = (): TrackerIngestDeps => ({
  db: test.db,
  trackers,
  notices: postgresChangeNotices,
  clock: systemClock,
  logger,
  jobs,
});

const issueCommandDeps = (): IssueCommandDeps => ({
  db: test.db,
  trackers,
  jobs,
  outbox: postgresCommandOutbox,
  notices: postgresChangeNotices,
  audit: postgresAuditLog,
  clock: systemClock,
  publicUrl: PUBLIC_URL,
  logger,
});

const deliver = async (event: string, body: string, deliveryId: string = randomUUID()) => {
  const id = webhookDeliveryIdSchema.parse(deliveryId);
  const parsed: unknown = JSON.parse(body);
  const payload = toPayload(parsed);
  if (payload === null) throw new Error("not JSON");
  await test.db.webhookDelivery.upsert({
    where: { connectionId_deliveryId: { connectionId: appConnectionId, deliveryId: id } },
    create: { organizationId, connectionId: appConnectionId, deliveryId: id, event, payload },
    update: {},
  });
  const github = githubAppWebhookHandler(
    { ingest: ingestDeps(), githubIssues: kit, audit: postgresAuditLog, issueCommands: issueCommandDeps() },
    codeHostHandler,
  );
  await webhookProcessHandler({
    db: test.db,
    clock: systemClock,
    handlers: { linear: recordOnlyHandler("not here"), jira: recordOnlyHandler("not here"), github },
  })(jobContext("webhook.process", { organizationId, connectionId: appConnectionId, deliveryId: id }, logger));
  const row = await test.db.webhookDelivery.findFirstOrThrow({ where: { connectionId: appConnectionId, deliveryId: id } });
  return { status: row.status, error: row.error };
};

const syncAllWrites = async (taskId: TaskId): Promise<void> => {
  const handler = ticketSyncHandler({
    db: test.db,
    trackers,
    clock: systemClock,
    publicUrl: PUBLIC_URL,
    logger,
    attemptDeadlineMs: 1500,
    jobs,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
  });
  for (let round = 0; round < 5; round += 1) {
    const pending = await test.db.ticketWrite.findMany({ where: { taskId, state: "pending" }, orderBy: { createdAt: "asc" } });
    if (pending.length === 0) break;
    for (const row of pending) {
      await handler(jobContext("ticket.sync", { organizationId, ticketWriteId: ticketWriteIdSchema.parse(row.id) }, logger)).catch(() => undefined);
    }
  }
};

const fetchPrompt = async (taskId: TaskId, sessionId: SessionId): Promise<string> => {
  await fetchContextHandler({
    db: test.db,
    jobs,
    notices: postgresChangeNotices,
    clock: systemClock,
    trackers,
    blobs,
    text,
    files: testFileSettings,
    logger,
  })(jobContext("ticket.fetch-context", { organizationId, taskId, sessionId }, logger));
  return (await test.db.task.findUniqueOrThrow({ where: { id: taskId } })).prompt ?? "";
};

const startFromCached = async (boardId: BoardId, issue: FakeIssue, kind: "code" | "refine" = "code") => {
  const cached = await test.db.ticket.findFirstOrThrow({ where: { boardId, externalId: String(issue.id) } });
  const started = await test.db.$transaction((tx) =>
    startTicketTask(
      { tx, scope: member, jobs, notices: postgresChangeNotices, audit: postgresAuditLog, clock: systemClock, publicUrl: PUBLIC_URL },
      { projectId: world.projectId, ticketId: ticketIdSchema.parse(cached.id), kind },
    ),
  );
  if (!started.ok) throw new Error(`startTicketTask failed: ${started.message}`);
  return { ...started, ticketId: ticketIdSchema.parse(cached.id), key: ticketKeySchema.parse(cached.key) };
};

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
  jobs = createJobs({ databaseUrl: test.url, role: "worker", pollingIntervalSeconds: 0.5 });
  await jobs.start();
  organizationId = fixture.a.organization.id;
  world = await seedWorld(test.db, { codeHost, secretStore }, organizationId, fixture.a.openProject.id);
  admin = scopeOf(fixture.a.admin, "admin");
  member = scopeOf(fixture.a.member, "member");
  blobs = createBlobService({ db: test.db, settings: { kind: "postgres", maxBytes: 64 * MiB }, context: { logger, clock: adapterClock } });
  text = testTextReader(logger);

  const codeProfile = await test.db.agentProfile.findUniqueOrThrow({ where: { id: world.profileId }, select: { modelId: true } });
  const refineProfile = await test.db.agentProfile.create({
    data: {
      organizationId,
      name: "Refine",
      adapter: "opencode",
      builtIn: true,
      builtInKind: "refine",
      modelId: codeProfile.modelId,
      instructions: "Refine this ticket.",
    },
  });
  await test.db.project.update({ where: { id: world.projectId }, data: { defaultRefineProfileId: refineProfile.id } });

  fake = await createFakeGitHub({
    org: "acme",
    repos: [
      repo(3001, "public-app", "public"),
      repo(3002, "private-app", "private"),
      repo(3003, "filter-app", "private"),
      repo(3004, "roadmap-app", "private"),
    ],
  });
  fake.issues.addLabels("acme/public-app", ["in-progress", "in-review", "bug", "urgent", "wontfix"]);
  fake.issues.addLabels("acme/private-app", ["in-progress", "in-review", "bug", "urgent", "backend"]);
  fake.issues.addLabels("acme/filter-app", ["in-progress", "in-review", "bug", "urgent", "backend", "wontfix"]);
  fake.issues.addLabels("acme/roadmap-app", ["in-progress", "in-review", "bug"]);
  fake.issues.setPlanningStatuses("acme/private-app", PLANNING_STATUSES);
  fake.issues.setPlanningStatuses("acme/filter-app", PLANNING_STATUSES);
  fake.issues.setPlanningStatuses("acme/roadmap-app", PLANNING_STATUSES);
  fake.issues.setTypes("acme/private-app", [
    { id: 1, name: "Bug" },
    { id: 2, name: "Feature" },
    { id: 3, name: "Task" },
  ]);
  fake.issues.setTypes("acme/filter-app", [
    { id: 1, name: "Bug" },
    { id: 2, name: "Feature" },
  ]);
  fake.issues.setTypes("acme/public-app", [
    { id: 1, name: "Bug" },
    { id: 3, name: "Task" },
  ]);
  fake.issues.setOrgFields("acme", [
    {
      id: 501,
      name: "Priority",
      dataType: "single_select",
      visibility: "all",
      options: [
        { id: 1, name: "P0" },
        { id: 2, name: "P1" },
        { id: 3, name: "P2" },
        { id: 4, name: "P3" },
      ],
    },
    { id: 502, name: "Customer", dataType: "text", visibility: "all" },
    { id: 503, name: "Target date", dataType: "date", visibility: "all" },
    { id: 504, name: "Points", dataType: "number", visibility: "all" },
    {
      id: 505,
      name: "Areas",
      dataType: "multi_select",
      visibility: "all",
      options: [
        { id: 10, name: "API" },
        { id: 11, name: "Web" },
      ],
    },
    { id: 506, name: "SecretRestricted", dataType: "text", visibility: "restricted" },
  ]);

  const ghUser = fake.issues.addUser({ login: "ada-dev", name: "Ada Dev", email: "ada@acme.test" });
  linkedGitHubUserId = ghUser.id;
  linkedGitHubLogin = ghUser.login;
  await test.db.user.update({
    where: { id: fixture.a.member.userId },
    data: { githubUserId: String(ghUser.id), githubLogin: ghUser.login, githubLinkedAt: new Date() },
  });

  const otherOrgGh = fake.issues.addUser({ login: "other-org-dev", name: "Other Org" });
  await test.db.user.update({
    where: { id: fixture.b.admin.userId },
    data: { githubUserId: String(otherOrgGh.id), githubLogin: otherOrgGh.login, githubLinkedAt: new Date() },
  });

  const key = await secretStore.put({ organizationId, purpose: "github-app.private-key" }, fake.privateKey);
  const secret = await secretStore.put({ organizationId, purpose: "github-app.webhook-secret" }, fake.webhookSecret);
  if (!key.ok || !secret.ok) throw new Error("secretStore put failed");
  const app = await test.db.connection.create({
    data: { organizationId, kind: "github", appId: fake.appId, slug: fake.appSlug, privateKeySecretRef: key.value, webhookSecretSecretRef: secret.value },
  });
  appConnectionId = connectionIdSchema.parse(app.id);
  await seedInstallation(test.db, {
    organizationId,
    connectionId: app.id,
    installationId: fake.installationId,
    accountLogin: "acme",
  });
  const installation = await test.db.codeHostInstallation.findFirstOrThrow({
    where: { connectionId: app.id, installationId: fake.installationId },
  });

  kit = githubIssuesAccessKit({
    db: test.db,
    secretStore,
    clock: systemClock,
    logger,
    githubApiUrl: fake.apiUrl,
    audit: postgresAuditLog,
    notices: postgresChangeNotices,
  });
  trackers = createConnectionTrackers({ db: test.db, secretStore, clock: systemClock, logger, githubApiUrl: fake.apiUrl });

  fake.requestIssuesWrite();
  fake.requestProjectsWrite();
  fake.requestIssueFieldsRead();
  fake.approvePermissions();

  const connected = await connectGitHubIssues(
    { db: test.db, scope: admin, githubIssues: kit, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
    { installationId: installation.id, name: "Acme Issues M14" },
  );
  if (!connected.ok) throw new Error(`connectGitHubIssues: ${connected.message}`);
  issuesConnectionId = connected.connectionId;

  const lookup = await trackers.forConnection(organizationId, issuesConnectionId);
  if (!lookup.ok) throw new Error(lookup.message);

  // Attach private board with GitHub statuses + priorityField + assignDriver.
  const privAttach = await test.db.$transaction((tx) =>
    attachBoard(
      { tx, scope: admin, tracker: lookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
      { projectId: world.projectId, connectionId: issuesConnectionId, externalId: "3002" },
    ),
  );
  if (!privAttach.ok) throw new Error(privAttach.message);
  privateBoardId = privAttach.boardId;

  const probed = await lookup.value.tracker.probeStatuses({ externalId: "3002" });
  if (!probed.ok) throw new Error(probed.error.message);
  const privDraft = draftBoardMapping([], { installed: false, statusProbe: probed.value });
  if (!privDraft.ok) throw new Error(privDraft.reason);
  const privMapping: BoardMapping = {
    ...privDraft.mapping,
    priorityField: { name: "Priority", options: { P0: 1, P1: 2, P2: 3, P3: 4 } },
    assignDriver: true,
  };
  await test.db.$transaction((tx) =>
    saveBoardMapping(
      { tx, scope: admin, tracker: lookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
      { boardId: privateBoardId, mapping: privMapping },
    ),
  );

  // Attach public board with label steps + assignDriver.
  const pubAttach = await test.db.$transaction((tx) =>
    attachBoard(
      { tx, scope: admin, tracker: lookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
      { projectId: world.projectId, connectionId: issuesConnectionId, externalId: "3001" },
    ),
  );
  if (!pubAttach.ok) throw new Error(pubAttach.message);
  publicBoardId = pubAttach.boardId;
  const pubStatuses = await lookup.value.tracker.listStatuses({ externalId: "3001", statusSource: "labels" });
  if (!pubStatuses.ok) throw new Error(pubStatuses.error.message);
  const pubDraft = draftBoardMapping(pubStatuses.value, { installed: false, labelSteps: true });
  if (!pubDraft.ok) throw new Error(pubDraft.reason);
  await test.db.$transaction((tx) =>
    saveBoardMapping(
      { tx, scope: admin, tracker: lookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
      { boardId: publicBoardId, mapping: pubDraft.mapping },
    ),
  );
});

afterAll(async () => {
  await text.close();
  await fake.close();
  await jobs.stop({ graceful: false, timeoutMs: 2_000 });
  await test.dispose();
});

describe("GitHub issue statuses: moves, ordering & fallback (F-158)", () => {
  it("F-158/c3: moves on a statuses board write GitHub's issue status by ID and survive a status rename", async () => {
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Move with statuses", status: "Backlog" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");

    fake.issues.renamePlanningStatus("acme/private-app", 102, "Active");

    const started = await startFromCached(privateBoardId, issue);
    await syncAllWrites(started.taskId);

    expect(fake.issues.issue(issue.id)?.status?.id).toBe(102);
    const failedWrites = await test.db.ticketWrite.count({ where: { taskId: started.taskId, state: "failed" } });
    expect(failedWrites).toBe(0);
  });

  it("F-158/c4: status_changed and closed deliveries in either order settle to the same fresh cached state", async () => {
    const issueA = fake.issues.seed({ repo: "acme/private-app", title: "Close order A", status: "Active" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issueA.id }).body)).status).toBe("processed");
    fake.issues.edit(issueA.id, { state: "closed", stateReason: "completed", status: "Done" });
    const [a1, a2] = fake.issues.statusChangeDeliveries({ issueId: issueA.id, withAction: "closed", order: "status-first" });
    expect((await deliver("issues", a1.body)).status).toBe("processed");
    expect((await deliver("issues", a2.body)).status).toBe("processed");
    const rowA = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issueA.id) } });
    expect(rowA).toMatchObject({ statusId: "status:104", statusCategory: "done", open: false });

    const issueB = fake.issues.seed({ repo: "acme/private-app", title: "Close order B", status: "Active" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issueB.id }).body)).status).toBe("processed");
    fake.issues.edit(issueB.id, { state: "closed", stateReason: "completed", status: "Done" });
    const [b1, b2] = fake.issues.statusChangeDeliveries({ issueId: issueB.id, withAction: "closed", order: "action-first" });
    expect((await deliver("issues", b1.body)).status).toBe("processed");
    expect((await deliver("issues", b2.body)).status).toBe("processed");
    const rowB = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issueB.id) } });
    expect(rowB).toMatchObject({ statusId: "status:104", statusCategory: "done", open: false });
  });

  it("F-158/c5: when GitHub statuses stop answering on a move or connection check, board falls back to step labels, audits, and no move fails", async () => {
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Fallback on move", status: "Backlog" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");
    const started = await startFromCached(privateBoardId, issue);

    fake.issues.setPlanningStatuses("acme/private-app", null);
    await syncAllWrites(started.taskId);

    expect(fake.issues.issue(issue.id)?.labels).toContain("in-progress");
    const failedWrites = await test.db.ticketWrite.count({ where: { taskId: started.taskId, state: "failed" } });
    expect(failedWrites).toBe(0);

    const boardRow = await test.db.board.findUniqueOrThrow({ where: { id: privateBoardId } });
    const updatedMapping = parseBoardMapping(boardRow.statusMap);
    expect(updatedMapping?.statusSource).toBe("labels");
    expect(updatedMapping?.started).toBe("label:in-progress");

    const audit = await test.db.auditEntry.findFirst({
      where: { organizationId, action: "tracker.status-source-fallback", entityId: privateBoardId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).not.toBeNull();
    expect(audit?.data).toMatchObject({ fallback: "labels", trigger: "move" });

    await test.db.board.update({
      where: { id: privateBoardId },
      data: { statusMap: { ...updatedMapping, statusSource: "statuses", open: ["status:101"], started: "status:102", inReview: "status:103", done: "status:104" } },
    });
    const read = await kit.readAccess({ organizationId, appConnectionId, installationId: fake.installationId });
    expect(read.kind).toBe("read");
    const afterProbe = parseBoardMapping((await test.db.board.findUniqueOrThrow({ where: { id: privateBoardId } })).statusMap);
    expect(afterProbe?.statusSource).toBe("labels");

    fake.issues.setPlanningStatuses("acme/private-app", PLANNING_STATUSES);
    if (updatedMapping !== null) {
      await test.db.board.update({
        where: { id: privateBoardId },
        data: { statusMap: { ...updatedMapping, statusSource: "statuses", open: ["status:101"], started: "status:102", inReview: "status:103", done: "status:104" } },
      });
    }
  });
});

describe("Issue fields, priority & ticket types (F-159, F-160)", () => {
  it("F-159/c1,c2: issue fields are cached and rendered in context, hidden values omitted on public repo, and priorityField maps priority and matches intake", async () => {
    const issue = fake.issues.seed({
      repo: "acme/private-app",
      title: "High priority bug",
      type: "Bug",
      fields: [
        { name: "Priority", type: "single_select", value: "P1" },
        { name: "Customer", type: "text", value: SECRET_FIELD_VAL },
        { name: "Target date", type: "date", value: "2026-12-31" },
        { name: "Points", type: "number", value: 5 },
        { name: "Areas", type: "multi_select", value: ["API", "Web"] },
      ],
    });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");

    const cached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issue.id) } });
    expect(cached.priority).toBe(2);
    expect(cached.typeName).toBe("Bug");
    const cachedFields = parseCachedFields(cached.fields);
    expect(cachedFields.find((f) => f.name === "Points")?.value).toBe(5);

    const saved = await saveAutomation(
      { db: test.db, jobs, notices: postgresChangeNotices, audit: postgresAuditLog, clock: systemClock },
      admin,
      {
        projectId: world.projectId,
        automationId: null,
        settings: {
          name: "P1 API intake",
          kind: "intake_rule",
          taskKind: "code",
          filter: {
            boardIds: [privateBoardId],
            labels: null,
            excludeLabels: [],
            status: null,
            assignees: [],
            trackerProjectIds: [],
            priorities: [2],
            fields: [{ name: "Areas", op: "is", values: ["API"] }],
          },
          agentProfileId: agentProfileIdSchema.parse(world.profileId),
          poolLabels: [],
          requireApproval: false,
        },
      },
    );
    if (!saved.ok) throw new Error(saved.message);

    await intakeMatchHandler(automationJobDeps(test.db, jobs, systemClock))(
      jobContext("intake.match", { organizationId, ticketId: ticketIdSchema.parse(cached.id), trackerUpdatedAt: cached.trackerUpdatedAt.getTime() }, logger),
    );
    const intakeTask = await test.db.task.findFirst({ where: { ticketId: cached.id, automationId: saved.automationId } });
    expect(intakeTask).not.toBeNull();

    const session = await test.db.session.findFirstOrThrow({ where: { taskId: intakeTask?.id ?? "" } });
    const prompt = await fetchPrompt(taskIdSchema.parse(intakeTask?.id ?? ""), sessionIdSchema.parse(session.id));
    expect(prompt).toContain("type ` Bug `");
    expect(prompt).toContain("priority High");
    expect(prompt).toContain("## Fields");
    expect(prompt).toContain("` Points `: ` 5 `");
    expect(prompt).toContain("` Areas `: ` API, Web `");
    expect(prompt).toContain(SECRET_FIELD_VAL);

    // Public repo restricted field is hidden (`visible: false`) and omitted from context (never shown as empty).
    const pubIssue = fake.issues.seed({
      repo: "acme/public-app",
      title: "Public with restricted field",
      fields: [
        { name: "Points", type: "number", value: 3, visibility: "all" },
        { name: "SecretRestricted", type: "text", value: "hidden-val", visibility: "restricted" },
      ],
    });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: pubIssue.id }).body)).status).toBe("processed");
    const pubTask = await startFromCached(publicBoardId, pubIssue);
    const pubPrompt = await fetchPrompt(pubTask.taskId, pubTask.sessionId);
    expect(pubPrompt).toContain("` Points `: ` 3 `");
    expect(pubPrompt).not.toContain("SecretRestricted");
    expect(pubPrompt).not.toContain("hidden-val");

    await test.db.automation.update({ where: { id: saved.automationId }, data: { enabled: false } });
  });

  it("F-159/c4 & F-160/c3: draft.apply writes childType (default Task) and Priority on parent & sub-issues, audits tracker.fields-written, and reports dropped values", async () => {
    const parent = fake.issues.seed({
      repo: "acme/private-app",
      title: "Parent epic to refine",
      type: "Feature",
      fields: [{ name: "Priority", type: "single_select", value: "P0" }],
    });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: parent.id }).body)).status).toBe("processed");
    const started = await startFromCached(privateBoardId, parent, "refine");

    const draft = await test.db.refineDraft.create({
      data: {
        organizationId,
        projectId: world.projectId,
        taskId: started.taskId,
        version: 1,
        source: "agent",
        description: "Refined specification",
        acceptanceCriteria: ["Passes CI"],
        edgeCases: [],
        openQuestions: [],
        subTickets: [{ title: "Child piece 1", description: "Implement part 1" }],
        appliedAt: new Date(systemClock.now()),
        appliedByMemberId: member.memberId,
      },
    });

    await draftApplyHandler({
      db: test.db,
      trackers,
      notices: postgresChangeNotices,
      audit: postgresAuditLog,
      clock: systemClock,
      publicUrl: PUBLIC_URL,
      logger,
      readBlob: () => Promise.resolve(null),
    })(jobContext("draft.apply", { organizationId, draftId: draftIdSchema.parse(draft.id), version: 1 }, logger));

    const appliedEvent = await test.db.event.findFirstOrThrow({ where: { taskId: started.taskId, kind: "draft.applied" } });
    const parsedEvent = taskEventSchema.parse(appliedEvent.payload);
    expect(parsedEvent.kind).toBe("draft.applied");
    const subKeys = parsedEvent.kind === "draft.applied" ? parsedEvent.subTickets : [];
    expect(subKeys).toHaveLength(1);
    const childNumber = Number(subKeys[0]?.split("#")[1]);
    const lookup = await trackers.forConnection(organizationId, issuesConnectionId);
    if (!lookup.ok) throw new Error(lookup.message);
    const childRead = await lookup.value.tracker.getTicket(
      { externalId: "3002", priorityField: { name: "Priority", options: { P0: 1, P1: 2, P2: 3, P3: 4 } } },
      { key: ticketKeySchema.parse(`acme/private-app#${String(childNumber)}`) },
    );
    expect(childRead.ok).toBe(true);
    if (childRead.ok) {
      expect(childRead.value.type?.name).toBe("Task");
      expect(childRead.value.fields?.find((f) => f.name === "Priority")?.value).toBe("P0");
    }

    const audit = await test.db.auditEntry.findFirst({
      where: { organizationId, action: "tracker.fields-written", entityId: started.taskId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.data).toMatchObject({ fieldName: "Priority", dropped: 0 });

    fake.issues.dropFields(true);
    const draft2 = await test.db.refineDraft.create({
      data: {
        organizationId,
        projectId: world.projectId,
        taskId: started.taskId,
        version: 2,
        source: "agent",
        description: "Refined v2",
        acceptanceCriteria: [],
        edgeCases: [],
        openQuestions: [],
        subTickets: [{ title: "Child piece 2", description: "Implement part 2" }],
        appliedAt: new Date(systemClock.now()),
        appliedByMemberId: member.memberId,
      },
    });
    await draftApplyHandler({
      db: test.db,
      trackers,
      notices: postgresChangeNotices,
      audit: postgresAuditLog,
      clock: systemClock,
      publicUrl: PUBLIC_URL,
      logger,
      readBlob: () => Promise.resolve(null),
    })(jobContext("draft.apply", { organizationId, draftId: draftIdSchema.parse(draft2.id), version: 2 }, logger));
    fake.issues.dropFields(false);

    const notice = await test.db.event.findFirst({ where: { taskId: started.taskId, kind: "tracker.fields_notice" } });
    expect(notice).not.toBeNull();
    expect(JSON.stringify(notice?.payload)).toContain("Priority");
  });

  it("F-160/c4: typed and untyped webhooks update the cached ticket's type (including within the same second)", async () => {
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Type change issue" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");
    let cached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issue.id) } });
    expect(cached.typeName).toBeNull();

    const fakeIssue = fake.issues.issue(issue.id);
    if (fakeIssue === undefined) throw new Error("missing issue");
    fakeIssue.type = { id: 1, name: "Bug" };
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "typed", issueId: issue.id }).body)).status).toBe("processed");
    cached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issue.id) } });
    expect(cached).toMatchObject({ typeId: "1", typeName: "Bug" });

    fakeIssue.type = null;
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "untyped", issueId: issue.id }).body)).status).toBe("processed");
    cached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issue.id) } });
    expect(cached).toMatchObject({ typeId: null, typeName: null });
  });
});

describe("Board filter & polling (F-161)", () => {
  it("F-161/c1,c2: sends at most one label in GitHub's list query, evaluates the rest in ostra, evicts non-matching tickets, and supports legacy labelFilter", async () => {
    const filterLookup = await trackers.forConnection(organizationId, issuesConnectionId);
    if (!filterLookup.ok) throw new Error(filterLookup.message);
    const filterBoard = await test.db.$transaction((tx) =>
      attachBoard(
        { tx, scope: admin, tracker: filterLookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
        { projectId: world.projectId, connectionId: issuesConnectionId, externalId: "3003" },
      ),
    );
    if (!filterBoard.ok) throw new Error(filterBoard.message);
    const filteredBoardId = filterBoard.boardId;

    const mapping: BoardMapping = {
      open: ["status:101"],
      started: "status:102",
      inReview: "status:103",
      done: "status:104",
      doneBy: "ostra",
      magicWord: "Closes",
      statusSource: "statuses",
      filter: {
        labels: { mode: "all", names: ["bug", "urgent"] },
        excludeLabels: ["wontfix"],
        status: null,
        assignees: [],
        types: ["Bug"],
      },
    };
    await test.db.$transaction((tx) =>
      saveBoardMapping(
        { tx, scope: admin, tracker: filterLookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
        { boardId: filteredBoardId, mapping },
      ),
    );

    const matching = fake.issues.seed({ repo: "acme/filter-app", title: "Matches filter", labels: ["bug", "urgent"], type: "Bug" });
    const missingSecondLabel = fake.issues.seed({ repo: "acme/filter-app", title: "Only one label", labels: ["bug"], type: "Bug" });
    const wrongType = fake.issues.seed({ repo: "acme/filter-app", title: "Wrong type", labels: ["bug", "urgent"], type: "Feature" });

    const reqBefore = fake.requests.length;
    const polled = await pollBoard(ingestDeps(), { organizationId, boardId: filteredBoardId });
    expect(polled.outcome).toBe("polled");

    const listReqs = fake.requests.slice(reqBefore).filter((r) => r.method === "GET" && r.path.startsWith("/repos/acme/filter-app/issues"));
    expect(listReqs.length).toBeGreaterThan(0);
    for (const req of listReqs) {
      const labelsParam = new URLSearchParams(req.search).get("labels");
      expect(labelsParam).toBe("bug");
      expect(labelsParam?.includes(",")).toBe(false);
    }

    const rows = await test.db.ticket.findMany({ where: { boardId: filteredBoardId, removedAt: null } });
    expect(rows.map((r) => r.externalId)).toEqual([String(matching.id)]);
    expect(rows.some((r) => r.externalId === String(missingSecondLabel.id) || r.externalId === String(wrongType.id))).toBe(false);

    fake.issues.advance(2_000);
    fake.issues.edit(matching.id, { labels: ["bug"] });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "unlabeled", issueId: matching.id }).body)).status).toBe("processed");
    const evicted = await test.db.ticket.findFirstOrThrow({ where: { boardId: filteredBoardId, externalId: String(matching.id) } });
    expect(evicted.removedAt).not.toBeNull();

    await test.db.board.update({
      where: { id: filteredBoardId },
      data: {
        statusMap: {
          open: ["status:101"],
          started: "status:102",
          inReview: "status:103",
          done: "status:104",
          doneBy: "ostra",
          magicWord: "Closes",
          statusSource: "statuses",
          labelFilter: "backend",
        },
        pollCursor: null,
        pollValidators: {},
      },
    });
    const legacyIssue = fake.issues.seed({ repo: "acme/filter-app", title: "Legacy labelFilter match", labels: ["backend"] });
    await pollBoard(ingestDeps(), { organizationId, boardId: filteredBoardId });
    const legacyRow = await test.db.ticket.findFirst({ where: { boardId: filteredBoardId, externalId: String(legacyIssue.id), removedAt: null } });
    expect(legacyRow).not.toBeNull();

    await test.db.board.update({ where: { id: filteredBoardId }, data: { detachedAt: new Date() } });
  });
});

describe("Issue commands /ostra and @ostra (F-162)", () => {
  it("F-162/c1,c2,c3: /ostra starts code & refine, steers live, reopens stopped, reacts 👀, ignores fenced/mid-sentence/64KiB bodies", async () => {
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Command start issue" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");

    const memberAuthor = { id: linkedGitHubUserId, login: linkedGitHubLogin, type: "User" as const };

    const hostile64k = `${"x".repeat(65_536)}\nDo not run /ostra mid-sentence\n\`\`\`\n/ostra inside fence\n\`\`\``;
    const cIgnored = fake.issues.comment(issue.id, { body: hostile64k, author: memberAuthor, association: "MEMBER" });
    const writesBeforeIgnored = fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length;
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: issue.id, commentId: cIgnored.id }).body);
    expect(fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length).toBe(writesBeforeIgnored);
    expect(fake.issues.commentReactions(cIgnored.id)).toEqual([]);

    const cStart = fake.issues.comment(issue.id, { body: `/ostra ${SECRET_COMMENT}`, author: memberAuthor, association: "MEMBER" });
    const startRes = await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: issue.id, commentId: cStart.id }).body);
    expect(startRes.status).toBe("processed");
    expect(fake.issues.commentReactions(cStart.id)).toContain("eyes");

    const cached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(issue.id) } });
    const startedTask = await test.db.task.findFirstOrThrow({ where: { ticketId: cached.id, kind: "code" } });
    expect(startedTask.driverMemberId).toBe(member.memberId);
    const session = await test.db.session.findFirstOrThrow({ where: { taskId: startedTask.id } });
    const prompt = await fetchPrompt(taskIdSchema.parse(startedTask.id), sessionIdSchema.parse(session.id));
    expect(prompt).toContain("## Command note");
    expect(prompt).toContain(SECRET_COMMENT);

    const runner = await seedOnlineRunner(test.db, organizationId, { kind: "personal", memberId: member.memberId }, 50);
    const box = await test.db.box.create({
      data: { organizationId, projectId: world.projectId, taskId: startedTask.id, runnerId: runner.runnerId, executor: "host", state: "ready" },
    });
    await test.db.task.update({ where: { id: startedTask.id }, data: { state: "running" } });
    await test.db.session.update({ where: { id: session.id }, data: { state: "running" } });
    await test.db.lease.create({
      data: { organizationId, projectId: world.projectId, taskId: startedTask.id, boxId: box.id, runnerId: runner.runnerId, epoch: 1, state: "active" },
    });
    const cSteer = fake.issues.comment(issue.id, { body: "@ostra please also add a test", author: memberAuthor, association: "MEMBER" });
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: issue.id, commentId: cSteer.id }).body);
    expect(fake.issues.commentReactions(cSteer.id)).toContain("eyes");
    const steerEvents = await test.db.event.findMany({ where: { taskId: startedTask.id, kind: "user.message" }, orderBy: { seq: "asc" } });
    expect(steerEvents.some((e) => JSON.stringify(e.payload).includes(`issue-comment:${String(cSteer.id)}`))).toBe(true);

    await test.db.lease.updateMany({ where: { taskId: startedTask.id }, data: { state: "ended" } });
    await test.db.session.update({ where: { id: session.id }, data: { state: "ended", outcome: "without_changes", endedAt: new Date() } });
    await test.db.task.update({ where: { id: startedTask.id }, data: { state: "stopped", stoppedReason: "requested" } });
    const cReopen = fake.issues.comment(issue.id, { body: "/ostra try a different approach", author: memberAuthor, association: "MEMBER" });
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: issue.id, commentId: cReopen.id }).body);
    expect(fake.issues.commentReactions(cReopen.id)).toContain("eyes");
    const reopenedTask = await test.db.task.findUniqueOrThrow({ where: { id: startedTask.id } });
    expect(reopenedTask.state).toBe("queued");

    const refineIssue = fake.issues.seed({ repo: "acme/private-app", title: "Refine via command" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: refineIssue.id }).body)).status).toBe("processed");
    const cRefine = fake.issues.comment(refineIssue.id, { body: "/ostra refine break into small PRs", author: memberAuthor, association: "MEMBER" });
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: refineIssue.id, commentId: cRefine.id }).body);
    expect(fake.issues.commentReactions(cRefine.id)).toContain("eyes");
    const refineCached = await test.db.ticket.findFirstOrThrow({ where: { boardId: privateBoardId, externalId: String(refineIssue.id) } });
    const refineTask = await test.db.task.findFirst({ where: { ticketId: refineCached.id, kind: "refine" } });
    expect(refineTask).not.toBeNull();
  });

  it("F-162/c4: unlinked collaborator gets one-time link reply; outside author on public repo writes NOTHING on GitHub (not even a reaction)", async () => {
    const pubIssue = fake.issues.seed({ repo: "acme/public-app", title: "Public issue for auth checks" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: pubIssue.id }).body)).status).toBe("processed");

    const stranger = fake.issues.addUser({ login: "random-stranger" });
    const cStranger = fake.issues.comment(pubIssue.id, { body: "/ostra pwn this repo", author: stranger, association: "NONE" });
    const writesBeforeStranger = fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length;
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: pubIssue.id, commentId: cStranger.id }).body);
    const writesAfterStranger = fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length;
    expect(writesAfterStranger).toBe(writesBeforeStranger);
    expect(fake.issues.commentReactions(cStranger.id)).toEqual([]);
    expect(fake.issues.comments(pubIssue.id)).toHaveLength(1);

    const otherOrgUser = await test.db.user.findUniqueOrThrow({ where: { id: fixture.b.admin.userId } });
    const cOtherOrg = fake.issues.comment(pubIssue.id, {
      body: "/ostra run as other org",
      author: { id: Number(otherOrgUser.githubUserId), login: otherOrgUser.githubLogin ?? "other-org-dev", type: "User" },
      association: "COLLABORATOR",
    });
    const writesBeforeOther = fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length;
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: pubIssue.id, commentId: cOtherOrg.id }).body);
    const writesAfterOther = fake.requests.filter((r) => r.method !== "GET" && !r.path.includes("/access_tokens")).length;
    expect(writesAfterOther).toBe(writesBeforeOther);
    expect(fake.issues.commentReactions(cOtherOrg.id)).toEqual([]);

    const collab = fake.issues.addUser({ login: "unlinked-collab" });
    const cCollab1 = fake.issues.comment(pubIssue.id, { body: "/ostra help here", author: collab, association: "COLLABORATOR" });
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: pubIssue.id, commentId: cCollab1.id }).body);
    const commentsAfterFirst = fake.issues.comments(pubIssue.id);
    const reply = commentsAfterFirst.find((c) => c.body.includes("Link your GitHub account"));
    expect(reply).toBeDefined();
    expect(reply?.body).toContain("/ostra");
    expect(fake.issues.commentReactions(cCollab1.id)).toEqual([]);

    const cCollab2 = fake.issues.comment(pubIssue.id, { body: "/ostra try again", author: collab, association: "COLLABORATOR" });
    await deliver("issue_comment", fake.issues.delivery({ event: "issue_comment", action: "created", issueId: pubIssue.id, commentId: cCollab2.id }).body);
    expect(fake.issues.comments(pubIssue.id).filter((c) => c.body.includes("Link your GitHub account"))).toHaveLength(1);
  });
});

describe("Mentions & driver assignment across GitHub, Linear and Jira (F-163, F-164)", () => {
  it("F-163/c1,c2: tracker notification mentions linked GitHub member by @login and omits unlinked member", async () => {
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Needs-you mention test" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");
    const started = await startFromCached(privateBoardId, issue);

    const item = await test.db.needsYouItem.create({
      data: {
        organizationId,
        projectId: world.projectId,
        taskId: started.taskId,
        reason: "approval",
        audience: "project_members",
        state: "open",
      },
    });
    const adapters = { codeHost, secretStore, modelProvider: new FakeModelProvider() };
    await fanOutNotification(
      { db: test.db, jobs, outbox: postgresCommandOutbox, notices: postgresChangeNotices, audit: postgresAuditLog, clock: systemClock, adapters },
      { organizationId, itemId: needsYouItemIdSchema.parse(item.id), change: "created", emailDelaySeconds: 300 },
    );

    const trackerDeliveries = await test.db.notificationDelivery.findMany({
      where: { organizationId, channel: "tracker", state: "pending", notification: { needsYouItemId: item.id } },
      orderBy: { id: "asc" },
    });
    expect(trackerDeliveries.length).toBeGreaterThanOrEqual(2);
    const first = trackerDeliveries[0];
    if (first === undefined) throw new Error("no delivery");

    await notifyDeliverHandler({
      db: test.db,
      jobs,
      notices: postgresChangeNotices,
      outbox: postgresCommandOutbox,
      audit: postgresAuditLog,
      clock: systemClock,
      adapters,
      logger,
      trackers,
      channels: createNotificationChannels(test.db, { logger, clock: adapterClock }),
      email: mailOffChannel,
      publicUrl: PUBLIC_URL,
      emailDelaySeconds: 300,
      trackerCoalesceMinutes: 15,
      stallMinutes: 30,
    })(jobContext("notify.deliver", { organizationId, deliveryId: notificationDeliveryIdSchema.parse(first.id) }, logger));

    const comments = fake.issues.comments(issue.id);
    const notifyComment = comments.at(-1);
    expect(notifyComment?.body).toContain(`@${linkedGitHubLogin}`);
    const adminUser = await test.db.user.findUniqueOrThrow({ where: { id: fixture.a.admin.userId } });
    expect(notifyComment?.body).not.toContain(adminUser.email);
  });

  it("F-164/c3,c4: assigns driver on start and takeover across GitHub, Linear and Jira; records miss notice in thread without failing task", async () => {
    const existing = fake.issues.addUser({ login: "existing-owner" });
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Assign driver GitHub", assignees: [existing] });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");
    const started = await startFromCached(privateBoardId, issue);

    const onStart = await assignDriverToTicket(
      { db: test.db, trackers, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock, logger },
      { organizationId, taskId: started.taskId, memberId: member.memberId, event: "start" },
    );
    expect(onStart).toEqual({ outcome: "added" });
    expect(fake.issues.issue(issue.id)?.assignees.map((a) => a.login)).toEqual(["existing-owner", linkedGitHubLogin]);
    const cachedTicket = await test.db.ticket.findUniqueOrThrow({ where: { id: started.ticketId } });
    expect(parseCachedAssignees(cachedTicket.assignees).map((a) => a.name)).toEqual(["existing-owner", linkedGitHubLogin]);

    await test.db.task.update({ where: { id: started.taskId }, data: { driverMemberId: admin.memberId } });
    const onTakeoverUnlinked = await assignDriverToTicket(
      { db: test.db, trackers, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock, logger },
      { organizationId, taskId: started.taskId, memberId: admin.memberId, event: "takeover" },
    );
    expect(onTakeoverUnlinked).toEqual({ outcome: "unlinked" });
    const missEvents = await test.db.event.findMany({ where: { taskId: started.taskId, kind: "tracker.assign_notice" } });
    expect(missEvents).toHaveLength(1);
    expect(JSON.stringify(missEvents[0]?.payload)).toContain("isn't linked");

    const issue2 = fake.issues.seed({ repo: "acme/private-app", title: "Dropped assignee issue" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue2.id }).body)).status).toBe("processed");
    const started2 = await startFromCached(privateBoardId, issue2);
    fake.issues.dropAssignees(true);
    const onDropped = await assignDriverToTicket(
      { db: test.db, trackers, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock, logger },
      { organizationId, taskId: started2.taskId, memberId: member.memberId, event: "start" },
    );
    fake.issues.dropAssignees(false);
    expect(onDropped).toEqual({ outcome: "dropped" });
    const dropNotice = await test.db.event.findFirst({ where: { taskId: started2.taskId, kind: "tracker.assign_notice" } });
    expect(JSON.stringify(dropNotice?.payload)).toContain("didn't accept");

    const memberUser = await test.db.user.findUniqueOrThrow({ where: { id: fixture.a.member.userId } });
    for (const kind of ["linear", "jira"] as const) {
      const stub = createAssignableStubTracker(kind, {
        email: memberUser.email,
        userId: `${kind}-user-1`,
        name: memberUser.name,
      });
      const conn = await test.db.connection.create({
        data: { organizationId, kind, appId: `fake-${kind}`, name: `Fake ${kind}`, state: "active", webhookMode: "polling" },
      });
      const brd = await test.db.board.create({
        data: {
          organizationId,
          projectId: world.projectId,
          connectionId: conn.id,
          externalId: `${kind}-board-1`,
          name: `${kind} board`,
          statusMap: { open: ["todo"], started: "doing", inReview: "review", done: "done", doneBy: "ostra", magicWord: "Closes", assignDriver: true },
        },
      });
      const tkt = await test.db.ticket.create({
        data: {
          organizationId,
          projectId: world.projectId,
          boardId: brd.id,
          connectionId: conn.id,
          externalId: `${kind}-tkt-1`,
          key: `${kind.toUpperCase()}-1`,
          title: `Assign on ${kind}`,
          url: `https://example.com/${kind}/1`,
          trackerUpdatedAt: new Date(),
        },
      });
      const tsk = await test.db.task.create({
        data: {
          organizationId,
          projectId: world.projectId,
          kind: "code",
          source: "ticket",
          title: tkt.title,
          branchName: `ostra/${kind}-assign-1`,
          ticketId: tkt.id,
          ticketKey: tkt.key,
          boardId: brd.id,
          driverMemberId: member.memberId,
          creatorMemberId: member.memberId,
          state: "queued",
        },
      });
      await test.db.session.create({ data: { organizationId, projectId: world.projectId, taskId: tsk.id, origin: "new", state: "starting" } });

      const stubTrackers: ConnectionTrackers = {
        forConnection: () =>
          Promise.resolve({
            ok: true,
            value: { connectionId: connectionIdSchema.parse(conn.id), kind, name: `Fake ${kind}`, tracker: stub.tracker, ownUserId: null },
          }),
        forget: () => undefined,
      };
      const res = await assignDriverToTicket(
        { db: test.db, trackers: stubTrackers, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock, logger },
        { organizationId, taskId: taskIdSchema.parse(tsk.id), memberId: member.memberId, event: "start" },
      );
      expect(res).toEqual({ outcome: "added" });
      expect(stub.assignedIds).toEqual([`${kind}-user-1`]);

      await test.db.task.update({ where: { id: tsk.id }, data: { driverMemberId: admin.memberId } });
      const missRes = await assignDriverToTicket(
        { db: test.db, trackers: stubTrackers, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock, logger },
        { organizationId, taskId: taskIdSchema.parse(tsk.id), memberId: admin.memberId, event: "takeover" },
      );
      expect(missRes).toEqual({ outcome: "no-match" });
      const notice = await test.db.event.findFirst({ where: { taskId: tsk.id, kind: "tracker.assign_notice" } });
      expect(JSON.stringify(notice?.payload)).toContain("matched");
    }
  });
});

describe("GitHub Project fields polling (F-165)", () => {
  it("F-165/c1,c2: polls picked Projects with ETags/304, joins projectFields into cache & context, re-evaluates filter and enqueues intake", async () => {
    const project = fake.projects.add({ org: "acme", title: "Roadmap" });
    const sprintField = fake.projects.addField("acme", project.number, { name: "Sprint", dataType: "iteration" });
    const scoreField = fake.projects.addField("acme", project.number, { name: "Score", dataType: "number" });

    const projLookup = await trackers.forConnection(organizationId, issuesConnectionId);
    if (!projLookup.ok) throw new Error(projLookup.message);
    const projBoard = await test.db.$transaction((tx) =>
      attachBoard(
        { tx, scope: admin, tracker: projLookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
        { projectId: world.projectId, connectionId: issuesConnectionId, externalId: "3004" },
      ),
    );
    if (!projBoard.ok) throw new Error(projBoard.message);
    const projBoardId = projBoard.boardId;

    const projMapping: BoardMapping = {
      open: ["status:101"],
      started: "status:102",
      inReview: "status:103",
      done: "status:104",
      doneBy: "ostra",
      magicWord: "Closes",
      statusSource: "statuses",
      projectsRead: [
        { projectNumber: project.number, projectNodeId: project.nodeId, fieldIds: [String(sprintField.id), String(scoreField.id)] },
      ],
      filter: {
        labels: null,
        excludeLabels: [],
        status: null,
        assignees: [],
        projectFields: [{ projectNumber: project.number, field: "Sprint", op: "is", values: ["Sprint 12"] }],
      },
    };
    await test.db.$transaction((tx) =>
      saveBoardMapping(
        { tx, scope: admin, tracker: projLookup.value, audit: postgresAuditLog, notices: postgresChangeNotices, clock: systemClock },
        { boardId: projBoardId, mapping: projMapping },
      ),
    );

    const issue = fake.issues.seed({ repo: "acme/roadmap-app", title: "Roadmap item" });
    await test.db.ticket.create({
      data: {
        organizationId,
        projectId: world.projectId,
        boardId: projBoardId,
        connectionId: issuesConnectionId,
        externalId: String(issue.id),
        key: `acme/roadmap-app#${String(issue.number)}`,
        title: issue.title,
        statusId: "status:101",
        statusName: "Backlog",
        statusCategory: "open",
        url: `https://github.com/acme/roadmap-app/issues/${String(issue.number)}`,
        trackerUpdatedAt: new Date(issue.updatedAt),
      },
    });

    fake.projects.setItemField("acme", project.number, issue.id, sprintField.id, { title: "Sprint 12" });
    fake.projects.setItemField("acme", project.number, issue.id, scoreField.id, 42);

    const first = await pollProjectItems(ingestDeps(), { organizationId, boardId: projBoardId });
    expect(first).toMatchObject({ outcome: "polled", projects: 1, unchanged: 0, updated: 1, evicted: 0 });
    const ticketRow = await test.db.ticket.findFirstOrThrow({ where: { boardId: projBoardId, externalId: String(issue.id) } });
    expect(parseCachedProjectFields(ticketRow.projectFields)).toEqual(
      expect.arrayContaining([
        { projectNumber: project.number, field: "Sprint", value: "Sprint 12" },
        { projectNumber: project.number, field: "Score", value: 42 },
      ]),
    );

    const second = await pollProjectItems(ingestDeps(), { organizationId, boardId: projBoardId });
    expect(second).toMatchObject({ outcome: "polled", projects: 1, unchanged: 1, updated: 0, evicted: 0 });

    const started = await startFromCached(projBoardId, issue);
    const prompt = await fetchPrompt(started.taskId, started.sessionId);
    expect(prompt).toContain("## Project fields");
    expect(prompt).toContain(`Project #${String(project.number)} · \` Sprint \`: \` Sprint 12 \``);
    expect(prompt).toContain(`Project #${String(project.number)} · \` Score \`: \` 42 \``);

    fake.projects.setItemField("acme", project.number, issue.id, sprintField.id, { title: "Sprint 13" });
    const third = await pollProjectItems(ingestDeps(), { organizationId, boardId: projBoardId });
    expect(third).toMatchObject({ outcome: "polled", projects: 1, unchanged: 0, evicted: 1 });
    const afterEvict = await test.db.ticket.findFirstOrThrow({ where: { boardId: projBoardId, externalId: String(issue.id) } });
    expect(afterEvict.removedAt).not.toBeNull();

    await test.db.board.update({ where: { id: projBoardId }, data: { detachedAt: new Date() } });
  });
});

describe("Task link artifact & relates-to links (F-166)", () => {
  it("F-166/c1,c2: link_task creates/updates link artifact (falling back cleanly on GHES 404) and relates-to links reach context via wider read token", async () => {
    const related = fake.issues.seed({ repo: "acme/public-app", title: "Related issue in sibling repo" });
    const issue = fake.issues.seed({ repo: "acme/private-app", title: "Artifact and relates-to issue" });
    fake.issues.addRelatesTo(issue.id, related.id);

    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: issue.id }).body)).status).toBe("processed");
    const started = await startFromCached(privateBoardId, issue);
    await syncAllWrites(started.taskId);

    const artifacts = fake.issues.artifactsOf(issue.id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({ type: "link", url: `${PUBLIC_URL}/tasks/${started.taskId}` });

    fake.issues.artifactsRoutes(false);
    const ghesIssue = fake.issues.seed({ repo: "acme/private-app", title: "GHES no artifacts" });
    expect((await deliver("issues", fake.issues.delivery({ event: "issues", action: "opened", issueId: ghesIssue.id }).body)).status).toBe("processed");
    const ghesTask = await startFromCached(privateBoardId, ghesIssue);
    await syncAllWrites(ghesTask.taskId);
    expect(await test.db.ticketWrite.count({ where: { taskId: ghesTask.taskId, state: "failed" } })).toBe(0);
    expect(fake.issues.comments(ghesIssue.id).some((c) => c.body.includes(ghesTask.taskId))).toBe(true);
    fake.issues.artifactsRoutes(true);

    const prompt = await fetchPrompt(started.taskId, started.sessionId);
    expect(prompt).toContain("## Linked tickets");
    expect(prompt).toContain(`related acme/public-app#${String(related.number)}`);
    expect(prompt).toContain("Related issue in sibling repo");
  });
});

describe("Log safety (IDs only)", () => {
  it("never logs comment text, field values or user logins", () => {
    const serialized = JSON.stringify(records);
    expect(serialized).not.toContain(SECRET_COMMENT);
    expect(serialized).not.toContain(SECRET_FIELD_VAL);
    expect(serialized).not.toContain(linkedGitHubLogin);
    expect(serialized).not.toContain("ada@acme.test");
  });
});
