import { GitHubIssuesAdapter } from "@ostra/adapter-github";
import { createFakeGitHub } from "@ostra/adapter-github/testing";
import type { FakeAccount, FakeGitHub, FakeRepo } from "@ostra/adapter-github/testing";
import type { TicketContext } from "@ostra/adapter-sdk";
import { seedInstallation } from "@ostra/db/testing";
import { noTicketFiles, parseBoardMapping, writeTicketStartInTx } from "@ostra/domain";
import type { GitHubIssuesAccessKit } from "@ostra/domain";
import { boardIdSchema, connectionIdSchema, externalTicketIdSchema, organizationIdSchema, ticketKeySchema } from "@ostra/protocol";
import type { BoardId, ConnectionId, ProjectId, TicketId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGitHubIssuesAccessKit } from "../services/github-issues-access.ts";
import { createApiHarness, seedTask, seedTicket, trpcFailure } from "../testing/index.ts";
import type { ApiHarness } from "../testing/index.ts";

// Milestone 13, ticket 09 (F-154; spec section 5.5): GitHub Issues through the API's procedures, as
// the panel calls them, on Postgres. The access kit is the API's own (`services/github-issues-access.ts`)
// and the connection's adapter is `GitHubIssuesAdapter`, both on the HTTP fake GitHub: the
// organization's App, made before milestone 13 (Issues read, no issues events), installed on `acme`
// with a public and a private repo.

const repo = (id: number, name: string, visibility: "public" | "private"): FakeRepo => ({
  id,
  name,
  owner: "acme",
  defaultBranch: "main",
  branches: ["main"],
  visibility,
  files: { "README.md": `# ${name}\n` },
});

let harness: ApiHarness;
let fake: FakeGitHub;
let kit: GitHubIssuesAccessKit | null = null;
/** ostra's ID of A's linked installation: what `trackers.create` takes. */
let installationRowId: string;
/** B's own installation, on B's own App. */
let installationOfB: string;
let connectionId: ConnectionId;
let boardId: BoardId;

const organizationId = () => organizationIdSchema.parse(harness.fixture.a.organization.id);
const projectId = (): ProjectId => harness.fixture.a.openProject.id;

/** A person's account that installs the same App on their own repo (F-154/c11): no GitHub Project reaches it. */
const PERSON: FakeAccount = { login: "ada", id: 9101, type: "User", installationId: 93 };

beforeAll(async () => {
  fake = await createFakeGitHub({
    org: "acme",
    repos: [repo(2001, "calculator", "public"), repo(2002, "vault", "private"), { ...repo(3001, "notes", "private"), owner: PERSON.login }],
    otherAccounts: [PERSON],
  });
  fake.issues.addLabels("acme/calculator", ["bug", "ostra"]);
  // Milestone 13's step-labels tests assume a repo without GitHub's planning statuses (m14 F-158 tests planning statuses).
  fake.issues.setPlanningStatuses("acme/calculator", null);
  // The kit reads through the App's key from the harness's own secret store, made below.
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
  const a = harness.fixture.a.organization.id;
  const key = await harness.fakes.secretStore.put({ organizationId: a, purpose: "github-app.private-key" }, fake.privateKey);
  const secret = await harness.fakes.secretStore.put({ organizationId: a, purpose: "github-app.webhook-secret" }, fake.webhookSecret);
  if (!key.ok || !secret.ok) throw new Error("the fake secret store refused");
  const app = await harness.test.db.connection.create({
    data: { organizationId: a, kind: "github", appId: fake.appId, slug: fake.appSlug, ownerLogin: "acme", privateKeySecretRef: key.value, webhookSecretSecretRef: secret.value },
  });
  await seedInstallation(harness.test.db, { organizationId: a, connectionId: app.id, installationId: fake.installationId, accountLogin: "acme" });
  installationRowId = (await harness.test.db.codeHostInstallation.findFirstOrThrow({ where: { connectionId: app.id } })).id;
  const b = harness.fixture.b.organization.id;
  const appOfB = await harness.test.db.connection.create({ data: { organizationId: b, kind: "github", appId: "b-app-77", slug: "ostra-globex", ownerLogin: "globex" } });
  await seedInstallation(harness.test.db, { organizationId: b, connectionId: appOfB.id, installationId: "990001", accountLogin: "globex" });
  installationOfB = (await harness.test.db.codeHostInstallation.findFirstOrThrow({ where: { connectionId: appOfB.id } })).id;
}, 120_000);

afterAll(async () => {
  await harness.dispose();
  await fake.close();
});

/** No output carries the App's key, its webhook secret, or a token the fake minted. */
const expectNoSecret = (outputs: readonly unknown[]): void => {
  const text = JSON.stringify(outputs);
  expect(text).not.toContain(fake.privateKey.slice(40, 120));
  expect(text).not.toContain(fake.webhookSecret);
  expect(text).not.toMatch(/ghs_|ghu_|-----BEGIN/);
};

describe("connecting GitHub Issues (F-154/c2, c1)", () => {
  it("F-154/c2: a pending connection's missing and links reach admins only; recheck activates it once the fake grants Issues write", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    // The App asks for Issues read only, as one made before milestone 13: the connection waits.
    const created = await admin.trackers.create({ kind: "github_issues", installationId: installationRowId });
    expect(created).toMatchObject({ kind: "github_issues", state: "pending", name: "acme Issues" });
    if (created.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
    expect(created.missing).toContain("issues-write");
    connectionId = created.connectionId;

    const asAdmin = await admin.trackers.get({ id: connectionId });
    if (asAdmin.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
    expect(asAdmin.state).toBe("pending");
    expect(asAdmin.githubIssues.missing).toContain("issues-write");
    // The walk's two links, on GitHub's website: the App's Permissions & events, and the installation's page.
    expect(asAdmin.githubIssues.links).toEqual({
      appPermissions: `https://github.com/organizations/acme/settings/apps/${fake.appSlug}/permissions`,
      installation: `https://github.com/organizations/acme/settings/installations/${fake.installationId}`,
    });
    const asMember = await member.trackers.get({ id: connectionId });
    if (asMember.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
    expect(asMember.githubIssues).toMatchObject({ account: { login: "acme" }, missing: null, links: null, granted: null });
    // The page's rows (ticket 10): when it was checked, and, for an admin, what GitHub granted by name.
    expect(asAdmin.githubIssues.checkedAt).toEqual(expect.any(Number));
    expect(asAdmin.githubIssues.granted).toContainEqual({ name: "issues", level: "read" });
    // Check again is an admin's.
    expect((await trpcFailure(member.trackers.githubIssues.recheck({ connectionId }))).code).toBe("FORBIDDEN");

    // Nothing changed on GitHub yet: Check again keeps it pending.
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "pending", applied: "unchanged" });
    // The App's owner asks for Issues write, the installation's owner approves: Check again activates it.
    fake.requestIssuesWrite();
    fake.approvePermissions();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toEqual({ connectionId, state: "active", applied: "activated", missing: [] });
    const active = await admin.trackers.get({ id: connectionId });
    expect(active).toMatchObject({ state: "active", githubIssues: { access: "ready", missing: [] } });
    expectNoSecret([created, asAdmin, asMember, active]);
  });

  it("F-154/c1: no output to anyone carries a token, key or secret; a member reads the connection's name, account, state and boards; an admin of another organization can't list this one's installations", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const adminOfB = await harness.as(harness.fixture.b.admin);
    // Each organization's admin lists its own installations only, with the connection holding each.
    const listed = await admin.trackers.githubIssues.installations();
    expect(listed.installations).toHaveLength(1);
    expect(listed.installations[0]).toMatchObject({
      id: installationRowId,
      installationId: fake.installationId,
      account: { id: String(fake.orgId), login: "acme", kind: "organization" },
      app: { slug: fake.appSlug },
      heldBy: { id: connectionId, name: "acme Issues" },
    });
    // When the App was installed there, for the connect page's "Installed" row.
    expect(typeof listed.installations[0]?.linkedAt).toBe("number");
    expect((await adminOfB.trackers.githubIssues.installations()).installations.map((row) => row.id)).toEqual([installationOfB]);
    expect((await trpcFailure(member.trackers.githubIssues.installations())).code).toBe("FORBIDDEN");
    // B's admin can't connect A's installation, and A's admin can't connect B's.
    expect((await trpcFailure(adminOfB.trackers.create({ kind: "github_issues", installationId: installationRowId }))).code).toBe("NOT_FOUND");
    expect((await trpcFailure(admin.trackers.create({ kind: "github_issues", installationId: installationOfB }))).code).toBe("NOT_FOUND");
    // A second connection to the same account is refused, naming the first.
    const again = await trpcFailure(admin.trackers.create({ kind: "github_issues", installationId: installationRowId, name: "Acme again" }));
    expect(again.code).toBe("CONFLICT");
    expect(again.message).toContain("acme Issues");
    // A member reads the name, the account, the state and the boards: no missing, no links, no bot.
    const list = await member.trackers.list();
    const row = list.connections.find((connection) => connection.id === connectionId);
    expect(row).toMatchObject({ kind: "github_issues", name: "acme Issues", state: "active", signsInAs: null, boards: [] });
    const view = await member.trackers.get({ id: connectionId });
    expect(view).toMatchObject({ kind: "github_issues", name: "acme Issues", state: "active", githubIssues: { account: { login: "acme", kind: "organization" }, missing: null, links: null } });
    // Nothing GitHub minted or ostra keeps reaches an output, nor the API's log.
    const adminView = await admin.trackers.get({ id: connectionId });
    expectNoSecret([listed, list, view, adminView, await admin.trackers.list()]);
    expect(JSON.stringify(harness.logs)).not.toContain(fake.privateKey.slice(40, 120));
    // The connection holds no secret of its own: its installation's App's key mints every token.
    const stored = await harness.test.db.connection.findFirstOrThrow({ where: { id: connectionId } });
    expect(stored).toMatchObject({ credentialKind: "github_installation", accessTokenSecretRef: null, webhookSecretSecretRef: null, privateKeySecretRef: null });
  });
});

describe("a repo as a board (F-154/c4, c7, c8)", () => {
  /** A ticket of the repo board, as core's ingest caches an issue. */
  const seedIssue = async (number: number, author: { readonly id: string; readonly name: string; readonly outside: boolean } | null): Promise<TicketId> => {
    const board = await harness.test.db.board.findFirstOrThrow({ where: { id: boardId }, select: { statusMap: true } });
    const open = parseBoardMapping(board.statusMap)?.open[0] ?? "open";
    const ticketId = await seedTicket(harness, { projectId: projectId(), boardId, connectionId, key: `acme/calculator#${String(number)}`, title: `Issue ${String(number)}`, statusId: open, statusName: "Open" });
    await harness.test.db.ticket.update({
      where: { id: ticketId },
      data: { url: `https://github.com/acme/calculator/issues/${String(number)}`, authorExternalId: author?.id ?? null, authorName: author?.name ?? null, authorOutside: author?.outside ?? null },
    });
    return ticketId;
  };

  it("F-154/c4: the attach picker lists the installation's repos with their visibility; a repo attaches with its label filter, and Create step labels makes the two labels", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const attachable = await admin.boards.attachable({ projectId: projectId() });
    const group = attachable.connections.find((connection) => connection.id === connectionId);
    expect(group?.kind).toBe("github_issues");
    expect(group?.items.map((item) => [item.externalId, item.key, item.visibility])).toEqual([
      ["2001", "acme/calculator", "public"],
      ["2002", "acme/vault", "private"],
    ]);
    const attached = await admin.boards.attach({ projectId: projectId(), connectionId, externalId: "2001", labelFilter: "ostra" });
    boardId = attached.boardId;
    expect(attached.mapping.labelFilter).toBe("ostra");
    const boards = await admin.boards.get({ projectId: projectId() });
    const board = boards.boards.find((candidate) => candidate.id === boardId);
    expect(board).toMatchObject({ key: "acme/calculator", visibility: "public", connection: { kind: "github_issues" }, mapping: { labelFilter: "ostra" } });
    const made = await admin.boards.createStepLabels({ boardId });
    expect([made.started.name, made.inReview.name]).toEqual(["ostra: in progress", "ostra: in review"]);
    // The mapping saves them as the board's step labels, with Comments from anyone.
    const saved = await admin.boards.saveMapping({
      boardId,
      mapping: { ...attached.mapping, started: made.started.id, inReview: made.inReview.id, commentsFromAnyone: false },
    });
    expect(saved.mapping).toMatchObject({ started: made.started.id, inReview: made.inReview.id, labelFilter: "ostra", commentsFromAnyone: false });
    // A member can't make labels on the repo.
    const member = await harness.as(harness.fixture.a.member);
    expect((await trpcFailure(member.boards.createStepLabels({ boardId }))).code).toBe("FORBIDDEN");
  });

  it("F-154/c7: the Inbox lists a repo board's issues with GitHub's kind; bulk start, Create ticket and the automations' procedures take a repo board", async () => {
    const member = await harness.as(harness.fixture.a.member);
    const admin = await harness.as(harness.fixture.a.admin);
    const first = await seedIssue(42, { id: "5001", name: "mlee", outside: false });
    const inbox = await member.inbox.list({ projectId: projectId(), boardId });
    const row = inbox.tickets.find((ticket) => ticket.id === first);
    expect(row).toMatchObject({ key: "acme/calculator#42", board: { id: boardId, key: "acme/calculator", connection: { kind: "github_issues", name: "acme Issues" }, paused: false, visibility: "public" } });
    expect(inbox.source.connections).toMatchObject([{ id: connectionId, kind: "github_issues", name: "acme Issues", state: "active" }]);

    // Bulk start takes the repo board's tickets.
    const bulk = await member.inbox.startMany({ projectId: projectId(), ticketIds: [first], kind: "code", agentProfileId: null, requestKey: "m13-bulk" });
    const items = await member.inbox.bulkStart({ projectId: projectId(), bulkStartId: bulk.bulkStartId });
    expect(items.items.map((item) => item.ticket.key)).toEqual(["acme/calculator#42"]);

    // Create ticket makes the prompt task's ticket on the repo board.
    const task = await seedTask(harness, { organizationId: organizationId(), projectId: projectId(), driverMemberId: harness.fixture.a.member.id, creatorMemberId: harness.fixture.a.member.id });
    const made = await member.tasks.createTicket({ taskId: task.taskId, boardId });
    const write = await harness.test.db.ticketWrite.findFirstOrThrow({ where: { id: made.ticketWriteId } });
    expect(write).toMatchObject({ boardId, kind: "create" });

    // An intake rule on the repo board, with its authors.
    const rule = await admin.automations.create({
      projectId: projectId(),
      settings: { kind: "intake_rule", name: "Bugs from anyone", taskKind: "code", agentProfileId: null, poolLabels: [], requireApproval: true, filter: { boardIds: [boardId], authors: "anyone" } },
    });
    const read = await member.automations.get({ automationId: rule.id });
    expect(read.filter).toMatchObject({ boardIds: [boardId], authors: "anyone" });
    const dry = await member.automations.dryRun({ projectId: projectId(), filter: { boardIds: [boardId], authors: "with-access" } });
    expect(JSON.stringify(dry)).toContain("acme/calculator#42");
  });

  it("F-154/c8: the Inbox's and a ticket's payload say an author is outside; What the agent got carries commentsLeftOut", async () => {
    const member = await harness.as(harness.fixture.a.member);
    // A GitHub user GitHub reports without access, and one linked to a member though GitHub reports them the same.
    const outsider = await seedIssue(57, { id: "6001", name: "octo-reader", outside: true });
    const linked = await seedIssue(58, { id: "6002", name: "mlee-gh", outside: true });
    await harness.test.db.user.update({ where: { id: harness.fixture.a.member.userId }, data: { githubUserId: "6002" } });
    const inbox = await member.inbox.list({ projectId: projectId(), boardId });
    expect(inbox.tickets.find((ticket) => ticket.id === outsider)?.author).toEqual({ name: "octo-reader", outside: true });
    expect(inbox.tickets.find((ticket) => ticket.id === linked)?.author).toEqual({ name: "mlee-gh", outside: false });
    const one = await member.inbox.get({ projectId: projectId(), ticketId: outsider });
    expect(one).toMatchObject({ author: { name: "octo-reader", outside: true }, board: { visibility: "public" } });

    // A task from the outsider's issue, its start read as core writes it: two comments left out.
    const task = await seedTask(harness, { organizationId: organizationId(), projectId: projectId(), driverMemberId: harness.fixture.a.member.id, creatorMemberId: harness.fixture.a.member.id });
    await harness.test.db.task.update({ where: { id: task.taskId }, data: { ticketId: outsider, boardId, ticketKey: "acme/calculator#57", source: "ticket" } });
    const context: TicketContext = {
      ticket: {
        externalId: externalTicketIdSchema.parse("9000057"),
        key: ticketKeySchema.parse("acme/calculator#57"),
        title: "Issue 57",
        description: "The body.",
        status: { id: "open", name: "Open", category: "open" },
        url: "https://github.com/acme/calculator/issues/57",
        priority: null,
        parentKey: null,
        parentExternalId: null,
        labels: [],
        updatedAt: 0,
      },
      comments: [{ id: "c1", body: "A member's note.", author: { id: "5001", name: "mlee" }, parentId: null, createdAt: 1_900_000_000_000, updatedAt: 1_900_000_000_000 }],
      attachments: [],
      images: [],
      files: [],
      parent: null,
      children: [],
      linked: [],
    };
    await harness.test.db.$transaction((tx) =>
      writeTicketStartInTx(tx, {}, {
        organizationId: organizationId(),
        projectId: projectId(),
        taskId: task.taskId,
        sessionId: task.sessionId,
        memberId: harness.fixture.a.member.id,
        prompt: "acme/calculator#57: Issue 57",
        context,
        ownUserId: null,
        files: noTicketFiles,
        now: Date.now(),
        commentsLeftOut: 2,
      }),
    );
    const got = await member.tasks.ticketContext({ taskId: task.taskId });
    expect(got?.connection).toMatchObject({ kind: "github_issues" });
    expect(got?.rounds[0]).toMatchObject({ round: 1, commentsLeftOut: 2, comments: [{ author: "mlee", body: "A member's note." }] });

    // An automation that takes anyone's issues started a task from the outsider's: it waits, and
    // Needs approval names the issue's author, outside, and its tracker, beside the automation.
    const admin = await harness.as(harness.fixture.a.admin);
    const rule = await admin.automations.create({
      projectId: projectId(),
      settings: { kind: "intake_rule", name: "Fix design bugs", taskKind: "code", agentProfileId: null, poolLabels: [], requireApproval: false, filter: { labels: { mode: "any", names: ["bug"] }, excludeLabels: [], status: null, assignees: [], boardIds: [], trackerProjectIds: [], authors: "anyone" } },
    });
    const another = await seedIssue(64, { id: "6001", name: "octo-reader", outside: true });
    const waiting = await seedTask(harness, { organizationId: organizationId(), projectId: projectId(), driverMemberId: harness.fixture.a.member.id, creatorMemberId: null });
    await harness.test.db.task.update({ where: { id: waiting.taskId }, data: { ticketId: another, boardId, ticketKey: "acme/calculator#64", source: "ticket", state: "awaiting_approval", automationId: rule.id, poolOnly: true } });
    const listed = (await member.tasks.needsApproval({ projectId: projectId() })).tasks.find((row) => row.taskId === waiting.taskId);
    expect(listed).toMatchObject({
      startedBy: { kind: "automation", name: "Fix design bugs" },
      ticket: { key: "acme/calculator#64", tracker: "github_issues", author: { name: "octo-reader", outside: true } },
    });
    expect(boardIdSchema.parse(boardId)).toBe(boardId);
    expect(connectionIdSchema.parse(connectionId)).toBe(connectionId);
  });
});

describe("a GitHub Project on a repo board (F-154/c11)", () => {
  it("F-154/c11: boards.projects lists the organization's projects and a project's Status; the mapping takes a project checked against GitHub; without the permission the board and the walk say what to grant; a personal account's board is refused a project", async () => {
    const admin = await harness.as(harness.fixture.a.admin);
    const member = await harness.as(harness.fixture.a.member);
    const roadmap = fake.projects.add({ org: "acme", title: "Roadmap" });
    // Before acme grants Projects: none are listed, and the board says what to grant.
    const before = await admin.boards.projects({ boardId });
    expect(before.availability).toBe("needs-permission");
    expect(JSON.stringify(before)).toContain("organization_projects: write");
    expect((await trpcFailure(member.boards.projects({ boardId }))).code).toBe("FORBIDDEN");

    // The App asks for Projects and acme approves it; Check again reads it.
    fake.requestProjectsWrite();
    fake.approvePermissions();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "active" });
    const status = fake.projects.statusField("acme", roadmap.number);
    const option = (name: string): string => {
      const found = status.options.find((candidate) => candidate.name === name);
      if (found === undefined) throw new Error(`no option ${name}`);
      return found.id;
    };
    expect(await admin.boards.projects({ boardId, projectNumber: roadmap.number })).toEqual({
      availability: "available",
      projects: [{ number: roadmap.number, nodeId: roadmap.nodeId, title: "Roadmap", closed: false }],
      fields: [{ id: String(status.id), name: "Status", options: ["Todo", "In Progress", "In Review", "Done"].map((name) => ({ id: option(name), name })) }],
    });

    // The mapping takes the project, checked against what GitHub lists; an option the field hasn't is refused.
    const boardOf = async (id: BoardId) => (await admin.boards.get({ projectId: projectId() })).boards.find((board) => board.id === id);
    const mapping = (await boardOf(boardId))?.mapping;
    if (mapping === null || mapping === undefined) throw new Error("the board has no mapping");
    const project = {
      projectNumber: roadmap.number,
      projectNodeId: roadmap.nodeId,
      statusFieldId: String(status.id),
      options: { started: option("In Progress"), inReview: option("In Review"), done: option("Done") },
    };
    expect((await trpcFailure(admin.boards.saveMapping({ boardId, mapping: { ...mapping, project: { ...project, options: { ...project.options, done: "not-an-option" } } } }))).code).toBe(
      "BAD_REQUEST",
    );
    expect((await admin.boards.saveMapping({ boardId, mapping: { ...mapping, project } })).mapping.project).toEqual(project);
    expect(await boardOf(boardId)).toMatchObject({ mapping: { project }, projectGrant: null });
    const granted = await admin.trackers.get({ id: connectionId });
    if (granted.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
    expect(granted.githubIssues.missing).not.toContain("organization-projects");

    // acme takes Projects back; Check again reads it: the connection stays ready, the board and the walk say what to grant.
    fake.revokeProjectsWrite();
    expect(await admin.trackers.githubIssues.recheck({ connectionId })).toMatchObject({ state: "active" });
    expect(await boardOf(boardId)).toMatchObject({ mapping: { project }, projectGrant: "organization-projects" });
    const revoked = await admin.trackers.get({ id: connectionId });
    if (revoked.kind !== "github_issues") throw new Error("not a GitHub Issues connection");
    expect(revoked.githubIssues).toMatchObject({ access: "ready" });
    expect(revoked.githubIssues.missing).toContain("organization-projects");

    // ada's own installation of the App: a personal account's repo board is refused a project, before GitHub is asked.
    const app = await harness.test.db.connection.findFirstOrThrow({ where: { organizationId: organizationId(), kind: "github" } });
    const personal = await harness.test.db.codeHostInstallation.create({
      data: { organizationId: organizationId(), connectionId: app.id, installationId: String(PERSON.installationId), accountLogin: PERSON.login, accountKind: "user" },
    });
    fake.approvePermissions(PERSON.installationId);
    harness.fakes.tracker.byConnection.set(
      String(PERSON.installationId),
      new GitHubIssuesAdapter({ app: { appId: fake.appId, privateKey: fake.privateKey }, installationId: String(PERSON.installationId), apiUrl: fake.apiUrl, userAgent: "ostra-test", appBotUserId: null }),
    );
    const created = await admin.trackers.create({ kind: "github_issues", installationId: personal.id });
    expect(created).toMatchObject({ kind: "github_issues", state: "active" });
    const notes = await admin.boards.attach({ projectId: projectId(), connectionId: created.connectionId, externalId: "3001" });
    const from = fake.requests.length;
    expect(await admin.boards.projects({ boardId: notes.boardId })).toMatchObject({ availability: "personal-account" });
    expect((await trpcFailure(admin.boards.saveMapping({ boardId: notes.boardId, mapping: { ...notes.mapping, project } }))).code).toBe("PRECONDITION_FAILED");
    expect(fake.requests.slice(from).filter((request) => request.path.startsWith("/orgs/"))).toEqual([]);
  });
});
