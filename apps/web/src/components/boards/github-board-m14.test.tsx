import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { boardIdSchema, connectionIdSchema, projectIdSchema } from "@ostra/protocol";

import { availableFieldGroups, conditionsOfRows, rowsOfConditions } from "@/components/tickets/ticket-conditions-editor";
import type { ConditionCatalog } from "@/components/tickets/ticket-conditions-editor";
import { GitHubIssuesBody } from "@/components/trackers/github/github-settings";
import type { GitHubIssuesDetail } from "@/components/trackers/github/github-words";
import { walkSteps } from "@/components/trackers/github/github-words";
import { t } from "@/lib/messages";

import { BoardProperties, MappingForm } from "./boards-view";
import type { BoardView, BoardsData, Mapping } from "./board-words";
import {
  acceptedNoOpsOf,
  githubBoardTabs,
  GitHubFieldsBody,
  GitHubFilterBody,
  GitHubPeopleBody,
  GitHubProjectsReadBody,
  mappingWithFilter,
} from "./github-board-tabs";
import type { BoardFieldsData, BoardProjectFieldsData, BoardTypesData } from "./github-board-tabs";
import { GitHubMapping, githubNextLines, withStatusSource } from "./github-mapping";
import { JiraMapping } from "./jira-mapping";

// Milestone 14, ticket 11 (`11-web-github-board-settings.md`): GitHub board's Statuses, Filter,
// Priority and fields, Projects and People tabs, adapter parity on Linear/Jira, and optional
// organization grant notices on the GitHub Issues tracker connection page.

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/p1/boards",
  useRouter: () => ({ replace: () => undefined, push: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const now = Date.UTC(2026, 11, 11, 14, 20);
const esc = (text: string): string => text.replaceAll("'", "&#x27;");
const plain = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const githubCaps = {
  agentSessions: false,
  subIssues: true,
  statusGraph: false,
  webhooks: true,
  commentEdit: true,
  attachments: false,
  transitions: false,
  mentions: true,
  agentScopes: [],
  agentSessionLink: false,
  ticketFields: { acceptanceCriteria: false },
  ticketFiles: "none" as const,
  magicWords: true,
  richText: "markdown" as const,
  jqlFilter: false,
  ticketTypes: true,
  boardFilter: true,
  assign: true,
  commentCommands: true,
};

const linearCaps = {
  ...githubCaps,
  agentSessions: true,
  attachments: true,
  ticketFields: { acceptanceCriteria: true },
  ticketFiles: "all" as const,
  ticketTypes: false,
  boardFilter: false,
  commentCommands: false,
};

const jiraCaps = {
  ...linearCaps,
  statusGraph: true,
  transitions: true,
  magicWords: false,
  agentSessions: false,
  richText: "adf" as const,
  jqlFilter: true,
  ticketTypes: true,
};

const connection = {
  id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c3"),
  kind: "github_issues" as const,
  name: "Acme Issues",
  state: "active" as const,
  mode: "webhooks" as const,
  agentMode: false,
};

const status = (id: string, name: string, vendorType: string, category: "open" | "started" | "done" | "cancelled", position: number) => ({
  id,
  name,
  vendorType,
  category,
  position,
});

const planningGroups = [
  {
    category: "open" as const,
    statuses: [
      status("status:1", "Draft", "", "open", 0),
      status("status:2", "Backlog", "backlog", "open", 1),
      status("status:3", "Todo", "planned", "open", 2),
    ],
  },
  {
    category: "started" as const,
    statuses: [
      status("status:4", "In progress", "started", "started", 3),
      status("status:5", "In review", "started", "started", 4),
    ],
  },
  { category: "done" as const, statuses: [status("status:6", "Done", "completed", "done", 5)] },
  {
    category: "cancelled" as const,
    statuses: [
      status("status:7", "Not planned", "not_planned", "cancelled", 6),
      status("status:8", "Duplicate", "duplicate", "cancelled", 7),
    ],
  },
];

const labelGroups = [
  { category: "open" as const, statuses: [status("open", "Open", "state", "open", 0)] },
  {
    category: "started" as const,
    statuses: [status("label:ostra: in progress", "ostra: in progress", "label", "started", 10)],
  },
  { category: "done" as const, statuses: [status("closed:completed", "Closed as completed", "state_reason", "done", 900)] },
];

const planningMapping: Mapping = {
  open: ["status:1", "status:2", "status:3"],
  started: "status:4",
  inReview: "status:5",
  done: "status:6",
  doneBy: "ostra",
  magicWord: "Closes",
  statusSource: "statuses",
  assignDriver: true,
};

const statusesBoard: BoardView = {
  id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b3"),
  name: "calculator",
  key: "acme/calculator",
  externalId: "2001",
  connection,
  state: { state: "attached" },
  capabilities: githubCaps,
  attachedAt: Date.UTC(2026, 11, 9),
  openTickets: 9,
  lastPolledAt: now - 40_000,
  lastEvent: { at: now - 40_000, type: "issues", ticketKey: "acme/calculator#42" },
  integration: "unknown",
  mapping: planningMapping,
  statusGroups: planningGroups,
  statusesError: null,
  missingStatuses: [],
  startFromLinear: false,
  ticketsForPromptTasks: false,
  visibility: "public",
  projectGrant: null,
  projectsReadGrant: null,
  issueFieldsGrant: null,
};

const walk = {
  appName: "ostra-acme",
  appPermissions: "https://github.com/organizations/acme/settings/apps/ostra-acme/permissions",
  installation: "https://github.com/organizations/acme/settings/installations/7",
};

const idle = { run: () => undefined, pending: false, error: null };

describe("M14 ticket 11: GitHub board statuses, filter, fields, Projects and people", () => {
  it("F-158/c6: shows GitHub statuses source toggle, fallback banner without disabled radio, and archived step label warning with GitHub link", () => {
    // 1. Repo with GitHub statuses available: offers both GitHub statuses and Step labels, plus preview note.
    const statusesHtml = renderToStaticMarkup(
      <GitHubMapping
        board={statusesBoard}
        mapping={planningMapping}
        canEdit
        onChange={() => undefined}
        createLabels={idle}
        showStatusSource
        statusesAvailable
        showComments={false}
      />,
    );
    expect(statusesHtml).toContain('data-status-source="statuses"');
    expect(statusesHtml).toContain(t("boards.github.statusSource.github"));
    expect(statusesHtml).toContain(t("boards.github.statusSource.labels"));
    expect(statusesHtml).toContain(esc(t("boards.github.statusSource.previewNote")));
    expect(statusesHtml).not.toContain('data-testid="step-labels-offer"');
    expect(githubNextLines(statusesBoard, planningMapping)[0]?.status).toBe("In progress");

    // Switching statusSource helper cleanly produces labels defaults.
    const switched = withStatusSource(statusesBoard, planningMapping, "labels");
    expect(switched.statusSource).toBe("labels");
    expect(switched.done).toBe("closed:completed");

    // 2. Fallback + archived step label (`ostra: in review` omitted from statusGroups as archived):
    // neutral grey fallback notice, single Step labels card (no disabled GitHub statuses radio),
    // and red archived warning naming the label with `Labels on GitHub ↗`.
    const fallbackMapping: Mapping = {
      open: ["open"],
      started: "label:ostra: in progress",
      inReview: "label:ostra: in review",
      done: "closed:completed",
      doneBy: "ostra",
      magicWord: "Closes",
      statusSource: "labels",
    };
    const fallbackBoard: BoardView = {
      ...statusesBoard,
      mapping: fallbackMapping,
      statusGroups: labelGroups,
      missingStatuses: ["label:ostra: in review"],
    };
    const fallbackHtml = renderToStaticMarkup(
      <GitHubMapping
        board={fallbackBoard}
        mapping={fallbackMapping}
        canEdit
        onChange={() => undefined}
        createLabels={idle}
        showStatusSource
        statusesAvailable={false}
        fallback={{ atText: "10 Dec at 16:40" }}
        showComments={false}
      />,
    );
    expect(fallbackHtml).toContain('data-testid="status-source-fallback"');
    expect(plain(fallbackHtml)).toContain("This board went back to step labels.");
    expect(plain(fallbackHtml)).toContain("10 Dec at 16:40");
    expect(fallbackHtml).toContain('data-testid="status-source-labels-only"');
    expect(fallbackHtml).not.toContain('id="status-source-statuses"');
    expect(fallbackHtml).toContain('data-testid="archived-step-label-warning"');
    expect(plain(fallbackHtml)).toContain("ostra: in review is archived on acme/calculator");
    expect(fallbackHtml).toContain('href="https://github.com/acme/calculator/labels"');
    expect(fallbackHtml).toContain(t("boards.github.statusSource.labelsOnGitHub"));
  });

  it("F-159/c3: priority field, Inbox fields, child type, seen-fields optional grant notice, defined-fields state, and tracker page optional grant notice", () => {
    const fieldsData: BoardFieldsData = {
      source: "seen",
      fields: [
        { name: "Priority", type: "single_select", options: ["Urgent", "High", "Medium", "Low"] },
        { name: "Effort", type: "single_select", options: ["Low", "Medium", "High"] },
        { name: "Target date", type: "date", options: [] },
        { name: "Customer", type: "text", options: [] },
      ],
    };
    const typesData: BoardTypesData = {
      types: [
        { id: "t-bug", name: "Bug" },
        { id: "t-task", name: "Task" },
      ],
    };
    const withFields: Mapping = {
      ...planningMapping,
      priorityField: { name: "Priority", options: { Urgent: 1, High: 2, Medium: 3, Low: 4 } },
      inboxFields: ["Effort", "Target date"],
      childType: "Task",
    };

    const seenHtml = renderToStaticMarkup(
      <GitHubFieldsBody
        board={statusesBoard}
        mapping={withFields}
        canEdit
        fieldsData={fieldsData}
        typesData={typesData}
        walk={walk}
        checkedAt={now - 120_000}
        now={now}
        onChange={() => undefined}
      />,
    );
    expect(seenHtml).toContain('data-testid="priority-options-map"');
    expect(seenHtml).toContain("Urgent");
    expect(seenHtml).toContain("Effort");
    expect(seenHtml).toContain("Target date");
    expect(seenHtml).toContain("Task");
    expect(seenHtml).toContain('data-testid="fields-seen-grant"');
    expect(plain(seenHtml)).toContain("Issue fields: Read-only");
    expect(plain(seenHtml)).toContain("Nothing needs it.");

    const definedHtml = renderToStaticMarkup(
      <GitHubFieldsBody
        board={statusesBoard}
        mapping={withFields}
        canEdit
        fieldsData={{ ...fieldsData, source: "defined" }}
        typesData={typesData}
        walk={walk}
        checkedAt={now - 120_000}
        now={now}
        onChange={() => undefined}
      />,
    );
    expect(definedHtml).toContain('data-testid="fields-defined"');
    expect(plain(definedHtml)).toContain("Reading all 4 of acme");

    // Tracker connection page surfaces optional grant notices (`issue-fields-read`, `organization-projects-read`)
    // on a ready connection without disturbing required-walk steps.
    expect(walkSteps(["issue-fields-read", "organization-projects-read"])).toEqual({ appDone: true, ownerDone: true, done: 2 });
    const detail: GitHubIssuesDetail = {
      id: connection.id,
      kind: "github_issues",
      name: "Acme Issues",
      site: "acme",
      state: "active",
      webhookMode: "webhooks",
      lastEventAt: now - 40_000,
      failedReason: null,
      silentSince: null,
      tokenExpiresAt: null,
      tokenExpiry: null,
      signsInAs: null,
      agentModeAt: null,
      boards: [
        {
          id: statusesBoard.id,
          name: "calculator",
          key: "acme/calculator",
          project: { id: projectIdSchema.parse("01900000-0000-7000-8000-0000000000p1"), name: "calculator" },
        },
      ],
      capabilities: githubCaps,
      createdAt: now - 3_600_000,
      githubIssues: {
        account: { login: "acme", kind: "organization" },
        appName: "ostra-acme",
        access: "ready",
        missing: ["issue-fields-read", "organization-projects-read"],
        links: { appPermissions: walk.appPermissions, installation: walk.installation },
        accountName: "Acme Corp",
        botLogin: "ostra-acme[bot]",
        checkedAt: now - 60_000,
        activatedAt: now - 3_600_000,
        reconcileMinutes: 5,
        granted: [{ name: "issues", level: "write" }],
      },
    };
    const connHtml = renderToStaticMarkup(
      <GitHubIssuesBody detail={detail} now={now} canManage justConnected={false} ops={{ recheck: idle, disconnect: idle }} />,
    );
    expect(connHtml).toContain('data-testid="github-optional-grants"');
    expect(connHtml).toContain('data-grant="issue-fields-read"');
    expect(connHtml).toContain('data-grant="organization-projects-read"');
    expect(connHtml).toContain(`href="${walk.appPermissions}"`);
  });

  it("F-161/c3: Paste a GitHub search refuses unsupported qualifiers inline and fills shared condition rows on valid search", () => {
    const catalog: ConditionCatalog = {
      repoName: "acme/calculator",
      labels: ["ostra", "blocked", "wontfix"],
      types: [
        { id: "t-bug", name: "Bug" },
        { id: "t-feat", name: "Feature" },
      ],
      statuses: [],
      milestones: ["v2.15"],
      assignees: [{ id: "u-ana", name: "Ana Ruiz" }],
      fields: [{ name: "Effort", type: "single_select", options: ["Low", "Medium", "High"] }],
      projects: [
        {
          number: 3,
          title: "Calculator roadmap",
          fields: [{ id: "f-status", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "o-ready", name: "Ready" }] }],
        },
      ],
    };

    const filteredMapping = mappingWithFilter(planningMapping, {
      labels: { mode: "all", names: ["ostra"] },
      excludeLabels: ["blocked"],
      status: null,
      assignees: [{ kind: "unassigned" }, { kind: "user", userId: "u-ana" }],
      types: ["Bug", "Feature"],
      milestones: { kind: "any", names: ["v2.15"] },
      fields: [{ name: "Effort", op: "any-of", values: ["Low", "Medium"] }],
      projectFields: [{ projectNumber: 3, field: "Status", op: "is", values: ["Ready"] }],
      authors: "with-access",
    });

    // Round-trip rows -> conditions -> rows preserves every clause.
    const rows = rowsOfConditions(filteredMapping.filter);
    expect(rows.map((r) => r.kind)).toEqual(["labels", "labels", "types", "milestone", "assignee", "field", "projectField", "authors"]);
    const roundTripped = conditionsOfRows(rows);
    expect(roundTripped.types).toEqual(["Bug", "Feature"]);
    expect(roundTripped.fields).toEqual([{ name: "Effort", op: "any-of", values: ["Low", "Medium"] }]);
    expect(roundTripped.projectFields).toEqual([{ projectNumber: 3, field: "Status", op: "is", values: ["Ready"] }]);

    // Refused qualifier inline state
    const refusedHtml = renderToStaticMarkup(
      <GitHubFilterBody
        board={statusesBoard}
        projectName="calculator"
        mapping={filteredMapping}
        canEdit
        catalog={catalog}
        query="is:open label:ostra sort:updated"
        onQueryChange={() => undefined}
        feedback={{ kind: "refused", refused: ["sort"], message: "ostra doesn't filter by sort: remove it to use this search." }}
        filling={false}
        onFill={() => undefined}
        onChange={() => undefined}
        totalOpen={23}
      />,
    );
    expect(refusedHtml).toContain('data-testid="search-refused"');
    expect(refusedHtml).toContain("decoration-wavy");
    expect(plain(refusedHtml)).toContain("sort");
    expect(plain(refusedHtml)).toContain("9 of acme/calculator");
    expect(refusedHtml).toContain('data-testid="condition-row-types"');
    expect(refusedHtml).toContain('data-testid="condition-row-field"');
    expect(refusedHtml).toContain('data-testid="condition-row-projectField"');

    // Accepted state noting `is:open` without blocking
    expect(acceptedNoOpsOf("is:open label:ostra type:Bug")).toEqual(["is:open"]);
    const acceptedHtml = renderToStaticMarkup(
      <GitHubFilterBody
        board={statusesBoard}
        projectName="calculator"
        mapping={filteredMapping}
        canEdit
        catalog={catalog}
        query="is:open label:ostra -label:blocked type:Bug,Feature"
        onQueryChange={() => undefined}
        feedback={{ kind: "accepted", count: 4, noOps: ["is:open"] }}
        filling={false}
        onFill={() => undefined}
        onChange={() => undefined}
      />,
    );
    expect(acceptedHtml).toContain('data-testid="search-accepted"');
    expect(plain(acceptedHtml)).toContain("Filled 4 conditions from your search.");
    expect(plain(acceptedHtml)).toContain("is:open changes nothing");
  });

  it("F-161/c5: only trackers declaring boardFilter offer the board Filter tab, and condition pickers omit unsupported capabilities", () => {
    expect(githubBoardTabs(statusesBoard).map((tab) => tab.id)).toEqual(["statuses", "filter", "fields", "projects", "people"]);
    const noFilterBoard: BoardView = { ...statusesBoard, capabilities: { ...githubCaps, boardFilter: false } };
    expect(githubBoardTabs(noFilterBoard).map((tab) => tab.id)).toEqual(["statuses", "fields", "projects", "people"]);

    const emptyCatalog: ConditionCatalog = {
      labels: [],
      types: [],
      statuses: [],
      milestones: [],
      assignees: [],
      fields: [],
      projects: [],
    };
    const linearGroups = availableFieldGroups(
      { labels: true, types: linearCaps.ticketTypes, priority: true, status: true, milestone: false, assignee: true, authorLogins: false, authorsRow: false, fields: false, projectFields: false },
      emptyCatalog,
    );
    expect(linearGroups.flatMap((g) => g.items.map((i) => i.kind))).toEqual(["labels", "priority", "status", "assignee"]);

    const jiraGroups = availableFieldGroups(
      { labels: true, types: jiraCaps.ticketTypes, priority: true, status: true, milestone: false, assignee: true, authorLogins: false, authorsRow: false, fields: false, projectFields: false },
      emptyCatalog,
    );
    expect(jiraGroups.flatMap((g) => g.items.map((i) => i.kind))).toEqual(["labels", "types", "priority", "status", "assignee"]);
  });

  it("F-164/c3: Assign the ticket to whoever drives the task shows on GitHub, Linear and Jira boards alike, with /ostra and link state on GitHub", () => {
    // GitHub People tab — unlinked viewer
    const peopleUnlinked = renderToStaticMarkup(
      <GitHubPeopleBody board={statusesBoard} mapping={planningMapping} canEdit viewerGitHubLogin={null} onChange={() => undefined} />,
    );
    expect(peopleUnlinked).toContain('data-testid="assign-driver-section"');
    expect(peopleUnlinked).toContain(t("boards.github.people.assignLabel"));
    expect(peopleUnlinked).toContain('aria-checked="true"');
    expect(peopleUnlinked).toContain('data-testid="github-commands-section"');
    expect(peopleUnlinked).toContain("/ostra");
    expect(peopleUnlinked).toContain("/ostra refine");
    expect(peopleUnlinked).toContain('data-testid="people-unlinked-banner"');
    expect(peopleUnlinked).toContain('href="/account"');
    expect(peopleUnlinked).toContain('data-testid="comments-from-anyone"');

    // Linked viewer
    const peopleLinked = renderToStaticMarkup(
      <GitHubPeopleBody board={statusesBoard} mapping={planningMapping} canEdit viewerGitHubLogin="alex-kim" onChange={() => undefined} />,
    );
    expect(peopleLinked).toContain('data-testid="people-linked-line"');
    expect(peopleLinked).toContain("alex-kim");
    expect(peopleLinked).not.toContain('data-testid="people-unlinked-banner"');

    // Linear board (`MappingForm`)
    const linearBoard: BoardView = {
      ...statusesBoard,
      connection: { ...connection, kind: "linear", name: "Acme Linear" },
      capabilities: linearCaps,
      statusGroups: [{ category: "open", statuses: [status("s-1", "Todo", "unstarted", "open", 0)] }],
      mapping: { open: ["s-1"], started: "s-1", inReview: "s-1", done: "s-1", doneBy: "ostra", magicWord: "Closes", assignDriver: true },
    };
    const linearHtml = renderToStaticMarkup(
      <MappingForm board={linearBoard} mapping={linearBoard.mapping ?? planningMapping} canEdit onChange={() => undefined} />,
    );
    expect(linearHtml).toContain('data-testid="assign-driver-row"');
    expect(linearHtml).toContain(t("boards.assign.label"));

    // Jira board (`JiraMapping`)
    const jiraBoard: BoardView = {
      ...linearBoard,
      connection: { ...connection, kind: "jira", name: "Globex Jira" },
      capabilities: jiraCaps,
    };
    const jiraHtml = renderToStaticMarkup(
      <JiraMapping board={jiraBoard} mapping={jiraBoard.mapping ?? planningMapping} canEdit onChange={() => undefined} workflow={undefined} workflowError={null} workflowUrl={null} />,
    );
    expect(jiraHtml).toContain('data-testid="assign-driver-row"');
    expect(jiraHtml).toContain(t("boards.assign.label"));
  });

  it("F-165/c1: Projects to read lists organization Projects with picked field chips, access check and 5-min poll note in panel", () => {
    const answer: BoardProjectFieldsData = {
      availability: "available",
      projects: [
        { number: 3, nodeId: "PVT_3", title: "Calculator roadmap", closed: false },
        { number: 7, nodeId: "PVT_7", title: "Q1 planning", closed: false },
      ],
      fields: null,
    };
    const fieldsByProject = new Map([
      [
        3,
        [
          { id: "f-status", name: "Status", dataType: "SINGLE_SELECT" },
          { id: "f-iter", name: "Iteration", dataType: "ITERATION" },
        ],
      ],
    ]);
    const mappingWithReads: Mapping = {
      ...planningMapping,
      projectsRead: [{ projectNumber: 3, projectNodeId: "PVT_3", fieldIds: ["f-status", "f-iter"] }],
    };

    const html = renderToStaticMarkup(
      <GitHubProjectsReadBody
        board={statusesBoard}
        mapping={mappingWithReads}
        canEdit
        answer={answer}
        fieldsByProject={fieldsByProject}
        walk={walk}
        checkedAt={now - 120_000}
        now={now}
        onChange={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="projects-read-list"');
    expect(html).toContain("Calculator roadmap");
    expect(html).toContain("Status");
    expect(html).toContain("Iteration");
    expect(html).toContain('data-testid="projects-read-ok"');
    expect(plain(html)).toContain("ostra can read acme");

    const view: BoardsData = {
      connections: [{ id: connection.id, kind: "github_issues", name: "Acme Issues", state: "active" }],
      pollSeconds: 60,
      canEdit: true,
      boards: [statusesBoard],
    };
    const panelHtml = renderToStaticMarkup(
      <BoardProperties view={view} board={statusesBoard} mapping={mappingWithReads} now={now} activeTab="projects" />,
    );
    expect(panelHtml).toContain('data-testid="github-project-properties"');
    expect(plain(panelHtml)).toContain("every 5 minutes");
  });

  it("F-165/c3: Projects to read shows grey permission walk when missing and plain explanation with no picker on personal accounts", () => {
    const missingHtml = renderToStaticMarkup(
      <GitHubProjectsReadBody
        board={{ ...statusesBoard, projectsReadGrant: "organization-projects-read" }}
        mapping={planningMapping}
        canEdit
        answer={{ availability: "needs-permission", message: "Needs Projects read" }}
        fieldsByProject={new Map()}
        walk={walk}
        checkedAt={now}
        now={now}
        onChange={() => undefined}
        onRecheck={() => undefined}
      />,
    );
    expect(missingHtml).toContain('data-testid="projects-read-missing"');
    expect(missingHtml).toContain(`href="${walk.appPermissions}"`);
    expect(missingHtml).toContain(`href="${walk.installation}"`);
    expect(plain(missingHtml)).toContain("Read-only");
    expect(plain(missingHtml)).toContain("Waiting for GitHub");
    expect(missingHtml).not.toContain('data-testid="projects-read-list"');

    const personalBoard: BoardView = { ...statusesBoard, key: "akim/notes", name: "notes" };
    const personalHtml = renderToStaticMarkup(
      <GitHubProjectsReadBody
        board={personalBoard}
        mapping={planningMapping}
        canEdit
        answer={{ availability: "personal-account", message: "Personal account" }}
        fieldsByProject={new Map()}
        walk={walk}
        checkedAt={now}
        now={now}
        onChange={() => undefined}
      />,
    );
    expect(personalHtml).toContain('data-testid="projects-read-personal"');
    expect(plain(personalHtml)).toContain("akim is a personal account");
    expect(personalHtml).not.toContain('data-testid="projects-read-list"');
  });

  it("F-165/c4: shows the status-sync agreement note when both GitHub statuses and a Project Status write are configured", () => {
    const bothMapping: Mapping = {
      ...planningMapping,
      project: {
        projectNumber: 3,
        projectNodeId: "PVT_3",
        statusFieldId: "f-status",
        options: { started: "o-prog", inReview: "o-rev", done: "o-done" },
      },
    };
    const html = renderToStaticMarkup(
      <GitHubProjectsReadBody
        board={statusesBoard}
        mapping={bothMapping}
        canEdit
        answer={{ availability: "available", projects: [{ number: 3, nodeId: "PVT_3", title: "Calculator roadmap", closed: false }], fields: null }}
        fieldsByProject={new Map()}
        walk={walk}
        checkedAt={now}
        now={now}
        onChange={() => undefined}
        statusWriteNames={{ number: 3, title: "Calculator roadmap", field: "Status", started: "In progress", inReview: "In review", done: "Done" }}
      />,
    );
    expect(html).toContain('data-testid="project-status-sync-note"');
    expect(plain(html)).toContain("If Calculator roadmap keeps its Status in step with issue statuses on GitHub");
    expect(plain(html)).toContain("In progress");
    expect(plain(html)).toContain("In review");
    expect(plain(html)).toContain("Done");

    // Not shown when using step labels instead of GitHub statuses
    const labelsOnly = renderToStaticMarkup(
      <GitHubProjectsReadBody
        board={statusesBoard}
        mapping={{ ...bothMapping, statusSource: "labels" }}
        canEdit
        answer={{ availability: "available", projects: [], fields: null }}
        fieldsByProject={new Map()}
        walk={walk}
        checkedAt={now}
        now={now}
        onChange={() => undefined}
      />,
    );
    expect(labelsOnly).not.toContain('data-testid="project-status-sync-note"');
  });
});
