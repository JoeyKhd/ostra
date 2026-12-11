import { GitHubIssuesAdapter } from "@ostra/adapter-github";
import { createFakeGitHub } from "@ostra/adapter-github/testing";
import type { FakeAccount, FakeGitHub, FakeRepo } from "@ostra/adapter-github/testing";
import { ok } from "@ostra/adapter-sdk";
import type { BoardRef } from "@ostra/adapter-sdk";
import { TinyTracker } from "@ostra/adapter-sdk/testing";
import { seedInstallation } from "@ostra/db/testing";
import { parseBoardMapping } from "@ostra/domain";
import type { GitHubIssuesAccessKit } from "@ostra/domain";
import { boardIdSchema, connectionIdSchema, organizationIdSchema } from "@ostra/protocol";
import type { BoardId, ConnectionId, ProjectId, TicketId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGitHubIssuesAccessKit } from "../services/github-issues-access.ts";
import { createApiHarness, seedTicket, trpcFailure } from "../testing/index.ts";
import type { ApiHarness } from "../testing/index.ts";

// Milestone 14, ticket 09 (F-158/c1, F-159/c3, F-160/c1, F-161/c3, F-164/c2, F-165/c3; spec
// section 5.6): GitHub board settings, search parser, fields/types/projectFields lists, Inbox &
// ticket detail payloads, assignedToMe across GitHub/Linear/Jira, connection walk optional grants,
// automations' grown conditions, and member/admin access & secret-leak boundaries.

const repo = (id: number, name: string, visibility: "public" | "private", owner = "acme"): FakeRepo => ({
  id,
  name,
  owner,
  defaultBranch: "main",
  branches: ["main"],
  visibility,
  files: { "README.md": `# ${name}\n` },
});

const PERSON: FakeAccount = { login: "ada", id: 9101, type: "User", installationId: 93 };

let harness: ApiHarness;
let fake: FakeGitHub;
let kit: GitHubIssuesAccessKit | null = null;
let installationRowId: string;
let personalInstallationRowId: string;
let connectionId: ConnectionId;
let personalConnectionId: ConnectionId;
let statusesBoardId: BoardId;
let labelsBoardId: BoardId;
let personalBoardId: BoardId;

const organizationId = () => organizationIdSchema.parse(harness.fixture.a.organization.id);
const projectId = (): ProjectId => harness.fixture.a.openProject.id;

const expectNoSecret = (outputs: readonly unknown[]): void => {
  const text = JSON.stringify(outputs);
  expect(text).not.toContain(fake.privateKey.slice(40, 120));
  expect(text).not.toContain(fake.webhookSecret);
  expect(text).not.toMatch(/ghs_|ghu_|-----BEGIN/);
};

beforeAll(async () => {
  fake = await createFakeGitHub({
    org: "acme",
    issuesWrite: true,
    repos: [
      repo(2001, "calculator", "public"),
      repo(2002, "legacy", "private"),
      repo(3001, "notes", "private", PERSON.login),
    ],
    otherAccounts: [PERSON],
  });
  fake.issues.addLabels("acme/calculator", ["epic", "blocked", "bug"]);
  fake.issues.addLabels("acme/legacy", ["bug"]);
  // `acme/calculator` keeps default GitHub planning statuses; `acme/legacy` has none (404).
  fake.issues.setPlanningStatuses("acme/legacy", null);
  fake.issues.setTypes("acme/calculator", [
    { id: 1, name: "Bug" },
    { id: 2, name: "Task" },
    { id: 3, name: "Retired", enabled: false },
  ]);
  fake.issues.setOrgFields("acme", [
    {
      id: 501,
      name: "Priority",
      dataType: "single_select",
      visibility: "all",
      options: [
        { id: 1, name: "Urgent" },
        { id: 2, name: "High" },
        { id: 3, name: "Medium" },
        { id: 4, name: "Low" },
      ],
    },
    { id: 502, name: "Effort", dataType: "number", visibility: "organization_members_only" },
    { id: 503, name: "Start date", dataType: "date", visibility: "restricted" },
  ]);

  harness = await createApiHarness({
    githubIssues: {
      readAccess: (input) => {
        if (kit === null) throw new Error("the kit isn't made yet");
        return kit.readAccess(input);
      },
    },
  });
  kit = createGitHubIssuesAccessKit({ db: harness.test.db, secretStore: harness.fakes.secretStore, apiUrl: fake.apiUrl });
  harness.fakes.tracker.byConnection.set(
    fake.installationId,
    new GitHubIssuesAdapter({ app: { appId: fake.appId, privateKey: fake.privateKey }, installationId: fake.installationId, apiUrl: fake.apiUrl, userAgent: "ostra-test", appBotUserId: null }),
  );
  harness.fakes.tracker.byConnection.set(
    String(PERSON.installationId),
    new GitHubIssuesAdapter({ app: { appId: fake.appId, privateKey: fake.privateKey }, installationId: String(PERSON.installationId), apiUrl: fake.apiUrl, userAgent: "ostra-test", appBotUserId: null }),
  );

  const a = harness.fixture.a.organization.id;
  const key = await harness.fakes.secretStore.put({ organizationId: a, purpose: "github-app.private-key" }, fake.privateKey);
  const secret = await harness.fakes.secretStore.put({ organizationId: a, purpose: "github-app.webhook-secret" }, fake.webhookSecret);
  if (!key.ok || !secret.ok) throw new Error("the fake secret store refused");
  const app = await harness.test.db.connection.create({
    data: { organizationId: a, kind: "github", appId: fake.appId, slug: fake.appSlug, ownerLogin: "acme", privateKeySecretRef: key.value, webhookSecretSecretRef: secret.value },
  });
  await seedInstallation(harness.test.db, { organizationId: a, connectionId: app.id, installationId: fake.installationId, accountLogin: "acme" });
  installationRowId = (await harness.test.db.codeHostInstallation.findFirstOrThrow({ where: { connectionId: app.id, installationId: fake.installationId } })).id;
  const personal = await harness.test.db.codeHostInstallation.create({
    data: { organizationId: a, connectionId: app.id, installationId: String(PERSON.installationId), accountLogin: PERSON.login, accountKind: "user" },
  });
  personalInstallationRowId = personal.id;

  const admin = await harness.as(harness.fixture.a.admin);
  const created = await admin.trackers.create({ kind: "github_issues", installationId: installationRowId });
  if (created.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
  connectionId = created.connectionId;

  const personalConn = await admin.trackers.create({ kind: "github_issues", installationId: personalInstallationRowId });
  if (personalConn.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
  personalConnectionId = personalConn.connectionId;
}, 120_000);

afterAll(async () => {
  await harness.dispose();
  await fake.close();
});

describe("GitHub issue statuses and attachable probe (F-158/c1)", () => {
  it("F-158/c1: boards.attachable reports each repo's statuses availability; attaching drafts statusSource and capabilities", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);

    const attachable = await admin.boards.attachable({ projectId: projectId() });
    const acmeGroup = attachable.connections.find((conn) => conn.id === connectionId);
    expect(acmeGroup?.items.map((item) => [item.key, item.statuses])).toEqual([
      ["acme/calculator", true],
      ["acme/legacy", false],
    ]);
    expect((await trpcFailure(member.boards.attachable({ projectId: projectId() }))).code).toBe("FORBIDDEN");

    const calc = await admin.boards.attach({ projectId: projectId(), connectionId, externalId: "2001" });
    statusesBoardId = calc.boardId;
    expect(calc.mapping.statusSource).toBe("statuses");
    expect(calc.mapping.assignDriver).toBe(true);
    expect(calc.mapping.started).toMatch(/^status:/);
    expect(calc.mapping.inReview).toMatch(/^status:/);
    expect(calc.mapping.done).toMatch(/^status:/);

    const legacy = await admin.boards.attach({ projectId: projectId(), connectionId, externalId: "2002" });
    labelsBoardId = legacy.boardId;
    expect(legacy.mapping.statusSource).toBe("labels");
    expect(legacy.mapping.assignDriver).toBe(true);

    const personal = await admin.boards.attach({ projectId: projectId(), connectionId: personalConnectionId, externalId: "3001" });
    personalBoardId = personal.boardId;

    // boards.get lists GitHub's planning statuses on a statuses board with no missing statuses, and exposes M14 capabilities.
    const view = await member.boards.get({ projectId: projectId() });
    const calcBoard = view.boards.find((board) => board.id === statusesBoardId);
    expect(calcBoard?.missingStatuses).toEqual([]);
    expect(calcBoard?.statusGroups?.flatMap((group) => group.statuses.map((status) => status.name))).toContain("Backlog");
    expect(calcBoard?.capabilities).toMatchObject({ ticketTypes: true, boardFilter: true, assign: true, commentCommands: true, mentions: true });
    expectNoSecret([attachable, calc, legacy, view]);
  });
});

describe("issue fields, ticket types and optional walk grant (F-159/c3, F-160/c1)", () => {
  it("F-159/c3: boards.fields answers seen from cached tickets before the org grant, then defined after Issue Fields: read, without leaking definitions or tokens", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const boardRow = await harness.test.db.board.findFirstOrThrow({ where: { id: statusesBoardId }, select: { statusMap: true } });
    const mapping = parseBoardMapping(boardRow.statusMap);
    if (mapping === null) throw new Error("no mapping");
    const openStatus = mapping.open[0] ?? "status:1";

    const seeded = await seedTicket(harness, {
      projectId: projectId(),
      boardId: statusesBoardId,
      connectionId,
      key: "acme/calculator#10",
      title: "Fix login",
      statusId: openStatus,
      statusName: "Backlog",
    });
    await harness.test.db.ticket.update({
      where: { id: seeded },
      data: {
        fields: [
          { name: "Priority", type: "single_select", value: "High" },
          { name: "Effort", type: "number", value: 3 },
        ],
      },
    });

    // Before Issue Fields: read is granted, both admin and member see cached ("seen") fields.
    const seenAdmin = await admin.boards.fields({ boardId: statusesBoardId });
    const seenMember = await member.boards.fields({ boardId: statusesBoardId });
    expect(seenAdmin).toEqual({
      source: "seen",
      fields: [
        { name: "Priority", type: "single_select", options: ["High"] },
        { name: "Effort", type: "number", options: [] },
      ],
    });
    expect(seenMember).toEqual(seenAdmin);

    // Validating priorityField against listed fields: unknown field or unknown option is refused.
    expect(
      (await trpcFailure(admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, priorityField: { name: "Unknown", options: { High: 2 } } } }))).code,
    ).toBe("BAD_REQUEST");
    expect(
      (await trpcFailure(admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, priorityField: { name: "Priority", options: { P0: 1 } } } }))).code,
    ).toBe("BAD_REQUEST");

    // Validating childType against boards.types (F-160/c1): disabled types omitted, unknown refused, valid accepted.
    const types = await member.boards.types({ boardId: statusesBoardId });
    expect(types.types).toEqual([
      { id: "1", name: "Bug" },
      { id: "2", name: "Task" },
    ]);
    expect((await trpcFailure(admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, childType: "Epic" } }))).code).toBe("BAD_REQUEST");

    // Save seen priorityField, inboxFields and childType.
    const savedBefore = await admin.boards.saveMapping({
      boardId: statusesBoardId,
      mapping: { ...mapping, priorityField: { name: "Priority", options: { High: 2 } }, inboxFields: ["Effort"], childType: "Task" },
    });
    expect(savedBefore.mapping).toMatchObject({ priorityField: { name: "Priority", options: { High: 2 } }, inboxFields: ["Effort"], childType: "Task" });

    // The connection walk surfaces optional `issue-fields-read` to admins only while access stays `ready`.
    const walkBeforeAdmin = await admin.trackers.get({ id: connectionId });
    if (walkBeforeAdmin.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkBeforeAdmin.githubIssues.access).toBe("ready");
    expect(walkBeforeAdmin.githubIssues.missing).toContain("issue-fields-read");
    expect(walkBeforeAdmin.githubIssues.links?.appPermissions).toContain(fake.appSlug);

    const walkBeforeMember = await member.trackers.get({ id: connectionId });
    if (walkBeforeMember.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkBeforeMember.githubIssues).toMatchObject({ missing: null, links: null, granted: null });

    const boardViewBefore = (await admin.boards.get({ projectId: projectId() })).boards.find((b) => b.id === statusesBoardId);
    expect(boardViewBefore?.issueFieldsGrant).toBe("issue-fields-read");

    // Grant Issue Fields: read on GitHub and recheck: boards.fields switches to `defined` with full options.
    fake.requestIssueFieldsRead();
    fake.approvePermissions();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "active" });

    const defined = await member.boards.fields({ boardId: statusesBoardId });
    expect(defined).toEqual({
      source: "defined",
      fields: [
        { name: "Priority", type: "single_select", options: ["Urgent", "High", "Medium", "Low"] },
        { name: "Effort", type: "number", options: [] },
        { name: "Start date", type: "date", options: [] },
      ],
    });
    // No internal field definition metadata (visibility, numeric field ID) leaks.
    expect(JSON.stringify(defined)).not.toContain("organization_members_only");
    expect(JSON.stringify(defined)).not.toContain("restricted");
    expect(JSON.stringify(defined)).not.toContain("501");

    // Now all four priority options validate and save cleanly, and `issue-fields-read` clears from the walk.
    const savedAfter = await admin.boards.saveMapping({
      boardId: statusesBoardId,
      mapping: { ...savedBefore.mapping, priorityField: { name: "Priority", options: { Urgent: 1, High: 2, Medium: 3, Low: 4 } } },
    });
    expect(savedAfter.mapping.priorityField?.options).toEqual({ Urgent: 1, High: 2, Medium: 3, Low: 4 });

    const walkAfterAdmin = await admin.trackers.get({ id: connectionId });
    if (walkAfterAdmin.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkAfterAdmin.githubIssues.missing).not.toContain("issue-fields-read");
    const boardViewAfter = (await admin.boards.get({ projectId: projectId() })).boards.find((b) => b.id === statusesBoardId);
    expect(boardViewAfter?.issueFieldsGrant).toBeNull();
    expectNoSecret([seenAdmin, defined, savedBefore, savedAfter, walkBeforeAdmin, walkBeforeMember, walkAfterAdmin]);
  });
});

describe("GitHub search parser and grown automation filters (F-161/c3)", () => {
  it("F-161/c3: boards.parseGitHubSearch parses supported qualifiers, refuses unknown qualifiers or >256 chars, is admin-only, and automations take the grown conditions", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);

    const parsed = await admin.boards.parseGitHubSearch({
      projectId: projectId(),
      text: 'is:issue is:open label:epic -label:blocked type:Bug milestone:"v1.0" assignee:octocat field.Priority:High author:dana',
    });
    expect(parsed).toEqual({
      ok: true,
      conditions: {
        labels: { mode: "all", names: ["epic"] },
        excludeLabels: ["blocked"],
        status: null,
        assignees: [{ kind: "user", userId: "octocat" }],
        types: ["Bug"],
        milestones: { kind: "any", names: ["v1.0"] },
        fields: [{ name: "Priority", op: "is", values: ["High"] }],
        authorLogins: ["dana"],
      },
    });

    const refused = await admin.boards.parseGitHubSearch({ projectId: projectId(), text: "label:epic linked:pr" });
    expect(refused).toEqual({
      ok: false,
      reason: "refused",
      refused: ["linked"],
      message: "ostra doesn't filter by linked: remove it to use this search.",
    });

    const tooLong = await admin.boards.parseGitHubSearch({ projectId: projectId(), text: `label:${"a".repeat(251)}` });
    expect(tooLong).toEqual({
      ok: false,
      reason: "too-long",
      refused: [],
      message: "A GitHub search can be at most 256 characters.",
    });

    expect((await trpcFailure(member.boards.parseGitHubSearch({ projectId: projectId(), text: "label:epic" }))).code).toBe("FORBIDDEN");

    // Save the parsed filter onto the GitHub board mapping.
    const boardRow = await harness.test.db.board.findFirstOrThrow({ where: { id: statusesBoardId }, select: { statusMap: true } });
    const mapping = parseBoardMapping(boardRow.statusMap);
    if (mapping === null || !parsed.ok) throw new Error("missing mapping or parsed filter");
    const saved = await admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, filter: parsed.conditions } });
    expect(saved.mapping.filter).toEqual(parsed.conditions);

    // Automations accept, return and dry-run the grown intakeFilterSchema conditions (types, priorities, fields, projectFields).
    const openStatus = mapping.open[0] ?? "status:1";
    const matchingIssue = await seedTicket(harness, {
      projectId: projectId(),
      boardId: statusesBoardId,
      connectionId,
      key: "acme/calculator#22",
      title: "High priority bug in Sprint 4",
      statusId: openStatus,
      statusName: "Backlog",
    });
    await harness.test.db.ticket.update({
      where: { id: matchingIssue },
      data: {
        typeId: "1",
        typeName: "Bug",
        priority: 2,
        fields: [{ name: "Effort", type: "number", value: 3 }],
        projectFields: [{ projectNumber: 1, field: "Iteration", value: "Sprint 4" }],
        authorExternalId: "5001",
        authorName: "dana",
        authorOutside: false,
      },
    });
    const grownFilter = {
      boardIds: [statusesBoardId],
      types: ["Bug"],
      priorities: [1 as const, 2 as const],
      fields: [{ name: "Effort", op: "is" as const, values: ["3"] }],
      projectFields: [{ projectNumber: 1, field: "Iteration", op: "is" as const, values: ["Sprint 4"] }],
    };
    const rule = await admin.automations.create({
      projectId: projectId(),
      settings: {
        kind: "intake_rule",
        name: "Urgent Sprint 4 bugs",
        taskKind: "code",
        agentProfileId: null,
        poolLabels: [],
        requireApproval: true,
        filter: grownFilter,
      },
    });
    const loaded = await member.automations.get({ automationId: rule.id });
    expect(loaded.filter).toMatchObject(grownFilter);
    const dry = await member.automations.dryRun({ projectId: projectId(), automationId: rule.id });
    expect(dry.rows.map((row) => row.key)).toEqual(["acme/calculator#22"]);
    expectNoSecret([parsed, refused, tooLong, saved, rule, loaded, dry]);
  });
});

describe("Inbox payloads and Assigned to me across trackers (F-164/c2)", () => {
  it("F-164/c2: Inbox and ticket payloads carry type, priority, assignees, picked fields, projectFields and GitHub status; assignedToMe matches linked accounts across GitHub, Linear and Jira", async () => {
    const member = await harness.as(harness.fixture.a.member);
    const admin = await harness.as(harness.fixture.a.admin);
    const orgId = organizationId();

    // Link member's verified GitHub account.
    await harness.test.db.user.update({
      where: { id: harness.fixture.a.member.userId },
      data: { githubUserId: "7701", githubLogin: "Mlee-GH", githubLinkedAt: new Date() },
    });
    const memberUser = await harness.test.db.user.findUniqueOrThrow({ where: { id: harness.fixture.a.member.userId }, select: { email: true } });

    // Seed an active Linear connection + board and an active Jira connection + board in the same project.
    const linSecret = await harness.fakes.secretStore.put({ organizationId: orgId, purpose: "linear.token" }, "lin-fake-tok");
    const jiraSecret = await harness.fakes.secretStore.put({ organizationId: orgId, purpose: "jira.token" }, "jira-fake-tok");
    if (!linSecret.ok || !jiraSecret.ok) throw new Error("secret store failed");

    const linConn = await harness.test.db.connection.create({
      data: {
        organizationId: orgId,
        kind: "linear",
        name: "Acme Linear",
        appId: "lin-app-m14",
        state: "active",
        credentialKind: "api_key",
        externalWorkspaceId: "lin-ws-m14",
        externalWorkspaceKey: "acme",
        accessTokenSecretRef: linSecret.value,
      },
    });
    const jiraConn = await harness.test.db.connection.create({
      data: {
        organizationId: orgId,
        kind: "jira",
        name: "Acme Jira",
        appId: "jira-cloud-m14",
        state: "active",
        credentialKind: "service_account_token",
        externalWorkspaceId: "jira-cloud-m14",
        externalWorkspaceKey: "acme.atlassian.net",
        accountEmail: "bot@acme.test",
        accessTokenSecretRef: jiraSecret.value,
      },
    });

    const linearFake = new TinyTracker();
    linearFake.findUsersByEmail = (_board: BoardRef, emails: readonly string[]) =>
      Promise.resolve(
        ok(
          emails
            .filter((email) => email.toLowerCase() === memberUser.email.toLowerCase())
            .map((email) => ({ email, userId: "lin-user-1", mention: "@mlee" })),
        ),
      );
    const jiraFake = new TinyTracker();
    jiraFake.findUsersByEmail = (_board: BoardRef, emails: readonly string[]) =>
      Promise.resolve(
        ok(
          emails
            .filter((email) => email.toLowerCase() === memberUser.email.toLowerCase())
            .map((email) => ({ email, userId: "jira-acct-1", mention: "[~accountid:jira-acct-1]" })),
        ),
      );
    harness.fakes.tracker.byConnection.set("lin-fake-tok", linearFake);
    harness.fakes.tracker.byConnection.set("acme.atlassian.net", jiraFake);

    const linBoard = await harness.test.db.board.create({
      data: {
        organizationId: orgId,
        projectId: projectId(),
        connectionId: linConn.id,
        externalId: "team-calc",
        name: "Linear Calc",
        key: "LIN",
        statusMap: { open: ["lin-open"], started: "lin-started", inReview: "lin-review", done: "lin-done", doneBy: "ostra", magicWord: "Closes" },
      },
    });
    const jiraBoard = await harness.test.db.board.create({
      data: {
        organizationId: orgId,
        projectId: projectId(),
        connectionId: jiraConn.id,
        externalId: "10001",
        name: "Jira Ops",
        key: "OPS",
        statusMap: { open: ["jira-open"], started: "jira-started", inReview: "jira-review", done: "jira-done", doneBy: "ostra", magicWord: "Closes" },
      },
    });

    // Seed tickets across all three trackers.
    const boardRow = await harness.test.db.board.findFirstOrThrow({ where: { id: statusesBoardId }, select: { statusMap: true } });
    const mapping = parseBoardMapping(boardRow.statusMap);
    if (mapping === null) throw new Error("no mapping");
    const openStatus = mapping.open[0] ?? "status:1";

    const ghMine: TicketId = await seedTicket(harness, {
      projectId: projectId(),
      boardId: statusesBoardId,
      connectionId,
      key: "acme/calculator#101",
      title: "Multi-assignee issue",
      statusId: openStatus,
      statusName: "Backlog",
    });
    await harness.test.db.ticket.update({
      where: { id: ghMine },
      data: {
        typeId: "1",
        typeName: "Bug",
        priority: 2,
        assigneeId: "9999",
        assigneeName: "other-dev",
        // Member is the SECOND assignee (matched by verified GitHub userId/login).
        assignees: [
          { id: "9999", name: "other-dev" },
          { id: "7701", name: "mlee-gh" },
        ],
        fields: [
          { name: "Priority", type: "single_select", value: "High" },
          { name: "Effort", type: "number", value: 5 },
          { name: "Start date", type: "date", value: null, visible: false },
        ],
        projectFields: [{ projectNumber: 1, field: "Iteration", value: "Sprint 4" }],
      },
    });

    const ghOther = await seedTicket(harness, {
      projectId: projectId(),
      boardId: statusesBoardId,
      connectionId,
      key: "acme/calculator#102",
      title: "Someone else's issue",
      statusId: openStatus,
      statusName: "Backlog",
    });
    await harness.test.db.ticket.update({
      where: { id: ghOther },
      data: { assigneeId: "8888", assigneeName: "stranger", assignees: [{ id: "8888", name: "stranger" }] },
    });

    const linBoardId = boardIdSchema.parse(linBoard.id);
    const linConnId = connectionIdSchema.parse(linConn.id);
    const jiraBoardId = boardIdSchema.parse(jiraBoard.id);
    const jiraConnId = connectionIdSchema.parse(jiraConn.id);

    const linMine = await seedTicket(harness, {
      projectId: projectId(),
      boardId: linBoardId,
      connectionId: linConnId,
      key: "LIN-1",
      title: "Linear task for member",
      statusId: "lin-open",
      statusName: "Todo",
    });
    await harness.test.db.ticket.update({
      where: { id: linMine },
      data: { assigneeId: "lin-user-1", assigneeName: "Member Lee", assignees: [{ id: "lin-user-1", name: "Member Lee" }] },
    });

    const linOther = await seedTicket(harness, {
      projectId: projectId(),
      boardId: linBoardId,
      connectionId: linConnId,
      key: "LIN-2",
      title: "Linear task for other",
      statusId: "lin-open",
      statusName: "Todo",
    });
    await harness.test.db.ticket.update({ where: { id: linOther }, data: { assigneeId: "lin-other", assigneeName: "Other" } });

    const jiraMine = await seedTicket(harness, {
      projectId: projectId(),
      boardId: jiraBoardId,
      connectionId: jiraConnId,
      key: "OPS-1",
      title: "Jira task for member",
      statusId: "jira-open",
      statusName: "To Do",
    });
    await harness.test.db.ticket.update({
      where: { id: jiraMine },
      data: { typeId: "10001", typeName: "Story", assigneeId: "jira-acct-1", assigneeName: "Member Lee" },
    });

    const jiraOther = await seedTicket(harness, {
      projectId: projectId(),
      boardId: jiraBoardId,
      connectionId: jiraConnId,
      key: "OPS-2",
      title: "Jira unassigned",
      statusId: "jira-open",
      statusName: "To Do",
    });
    expect(jiraOther).toBeTruthy();

    // Inbox row payload: type, priority, assignees, ONLY board's picked inboxFields ("Effort"), projectFields, GitHub status.
    const allInbox = await member.inbox.list({ projectId: projectId() });
    const row = allInbox.tickets.find((ticket) => ticket.id === ghMine);
    expect(row).toMatchObject({
      key: "acme/calculator#101",
      board: { statusSource: "statuses" },
      status: { id: openStatus, name: "Backlog", category: "open" },
      type: { id: "1", name: "Bug" },
      priority: 2,
      assignees: [
        { id: "9999", name: "other-dev" },
        { id: "7701", name: "mlee-gh" },
      ],
      fields: [{ name: "Effort", type: "number", value: 5 }],
      projectFields: [{ projectNumber: 1, field: "Iteration", value: "Sprint 4" }],
    });

    // Ticket detail payload carries picked fields + allFields (including restricted `visible: false`).
    const detail = await member.inbox.get({ projectId: projectId(), ticketId: ghMine });
    expect(detail).toMatchObject({
      type: { id: "1", name: "Bug" },
      priority: 2,
      assignees: [
        { id: "9999", name: "other-dev" },
        { id: "7701", name: "mlee-gh" },
      ],
      fields: [{ name: "Effort", type: "number", value: 5 }],
      allFields: [
        { name: "Priority", type: "single_select", value: "High" },
        { name: "Effort", type: "number", value: 5 },
        { name: "Start date", type: "date", value: null, visible: false },
      ],
      projectFields: [{ projectNumber: 1, field: "Iteration", value: "Sprint 4" }],
    });

    // `assignedToMe: true` matches member across GitHub (2nd assignee), Linear (email match), and Jira (email match).
    const mine = await member.inbox.list({ projectId: projectId(), assignedToMe: true });
    expect(mine.total).toBe(3);
    expect(mine.tickets.map((ticket) => ticket.key).sort()).toEqual(["LIN-1", "OPS-1", "acme/calculator#101"]);

    // Admin has no GitHub link and no email match on Linear/Jira -> 0 tickets assigned to admin.
    const admins = await admin.inbox.list({ projectId: projectId(), assignedToMe: true });
    expect(admins.total).toBe(0);
    expect(admins.tickets).toEqual([]);

    // `inbox.filters` lists second assignees from `assignees` JSON too.
    const filters = await member.inbox.filters({ projectId: projectId() });
    expect(filters.assignees).toContainEqual({ id: "7701", name: "mlee-gh" });
    expectNoSecret([allInbox, detail, mine, admins, filters]);
  });
});

describe("GitHub Project fields to read, optional read grant and personal account refusal (F-165/c3)", () => {
  it("F-165/c3: boards.projectFields lists all field dataTypes after organization_projects: read; walk names organization-projects-read when needed; personal account boards are refused before asking GitHub", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const roadmap = fake.projects.add({ org: "acme", title: "Roadmap" });
    const iteration = fake.projects.addField("acme", roadmap.number, { name: "Iteration", dataType: "iteration" });
    const targetDate = fake.projects.addField("acme", roadmap.number, { name: "Target date", dataType: "date" });
    const points = fake.projects.addField("acme", roadmap.number, { name: "Points", dataType: "number" });

    // Before `organization_projects: read` is granted: projectFields asks for read permission.
    const before = await member.boards.projectFields({ boardId: statusesBoardId });
    expect(before.availability).toBe("needs-permission");
    expect(JSON.stringify(before)).toContain("organization_projects: read");

    const boardRow = await harness.test.db.board.findFirstOrThrow({ where: { id: statusesBoardId }, select: { statusMap: true } });
    const mapping = parseBoardMapping(boardRow.statusMap);
    if (mapping === null) throw new Error("no mapping");
    const pickedProject = { projectNumber: roadmap.number, projectNodeId: roadmap.nodeId, fieldIds: [String(iteration.id), String(points.id)] };
    expect(
      (await trpcFailure(admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, projectsRead: [pickedProject] } }))).code,
    ).toBe("PRECONDITION_FAILED");

    // Grant `organization_projects: read` (NOT write!) and recheck.
    fake.requestProjectsRead();
    fake.approvePermissions();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "active" });

    // Both admin and member read every field dataType via boards.projectFields.
    const fieldsAsMember = await member.boards.projectFields({ boardId: statusesBoardId, projectNumber: roadmap.number });
    expect(fieldsAsMember.availability).toBe("available");
    if (fieldsAsMember.availability !== "available") throw new Error("expected available");
    expect(fieldsAsMember.fields?.map((field) => [field.name, field.dataType])).toEqual([
      ["Title", "title"],
      ["Notes", "text"],
      ["Status", "single_select"],
      ["Iteration", "iteration"],
      ["Target date", "date"],
      ["Points", "number"],
    ]);
    expect(targetDate.id).toBeGreaterThan(0);

    // Unknown project field ID is refused with BAD_REQUEST.
    expect(
      (
        await trpcFailure(
          admin.boards.saveMapping({
            boardId: statusesBoardId,
            mapping: { ...mapping, projectsRead: [{ projectNumber: roadmap.number, projectNodeId: roadmap.nodeId, fieldIds: ["999999"] }] },
          }),
        )
      ).code,
    ).toBe("BAD_REQUEST");

    // Valid projectsRead saves cleanly; read grant is satisfied.
    const saved = await admin.boards.saveMapping({ boardId: statusesBoardId, mapping: { ...mapping, projectsRead: [pickedProject] } });
    expect(saved.mapping.projectsRead).toEqual([pickedProject]);
    const walkGranted = await admin.trackers.get({ id: connectionId });
    if (walkGranted.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkGranted.githubIssues.missing).not.toContain("organization-projects-read");
    expect((await admin.boards.get({ projectId: projectId() })).boards.find((b) => b.id === statusesBoardId)?.projectsReadGrant).toBeNull();

    // Revoke `organization_projects`: connection stays ready, walk names `organization-projects-read` to admins only, board reports grant needed.
    fake.revokeProjectsWrite();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "active" });
    const walkRevokedAdmin = await admin.trackers.get({ id: connectionId });
    if (walkRevokedAdmin.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkRevokedAdmin.githubIssues.access).toBe("ready");
    expect(walkRevokedAdmin.githubIssues.missing).toContain("organization-projects-read");
    const walkRevokedMember = await member.trackers.get({ id: connectionId });
    if (walkRevokedMember.kind !== "github_issues") throw new Error("not github_issues");
    expect(walkRevokedMember.githubIssues).toMatchObject({ missing: null, links: null, granted: null });
    expect((await member.boards.get({ projectId: projectId() })).boards.find((b) => b.id === statusesBoardId)?.projectsReadGrant).toBe("organization-projects-read");

    // Personal account board: refused before GitHub is asked anything.
    const personalRow = await harness.test.db.board.findFirstOrThrow({ where: { id: personalBoardId }, select: { statusMap: true } });
    const personalMapping = parseBoardMapping(personalRow.statusMap);
    if (personalMapping === null) throw new Error("no personal mapping");
    const from = fake.requests.length;
    expect(await member.boards.projectFields({ boardId: personalBoardId })).toMatchObject({ availability: "personal-account" });
    expect(
      (await trpcFailure(admin.boards.saveMapping({ boardId: personalBoardId, mapping: { ...personalMapping, projectsRead: [pickedProject] } }))).code,
    ).toBe("PRECONDITION_FAILED");
    expect(fake.requests.slice(from).filter((request) => request.path.startsWith("/orgs/"))).toEqual([]);

    // No token, key or secret leaked into any API output or log.
    expectNoSecret([before, fieldsAsMember, saved, walkGranted, walkRevokedAdmin, walkRevokedMember]);
    expect(JSON.stringify(harness.logs)).not.toContain(fake.privateKey.slice(40, 120));
    expect(labelsBoardId).toBeTruthy();
    expect(connectionIdSchema.parse(connectionId)).toBe(connectionId);
  });
});
