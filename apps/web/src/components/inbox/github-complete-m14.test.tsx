import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TicketContextView, TicketRoundView } from "@ostra/api";
import { boardIdSchema, connectionIdSchema, projectIdSchema, ticketIdSchema, ticketWriteIdSchema } from "@ostra/protocol";

import { automationFieldCapabilities, conditionsOf, filterOf } from "@/components/automations/automation-draft";
import { availableAutomationFields } from "@/components/automations/automation-editor";
import { filterWords, noNames } from "@/components/automations/automation-words";
import { TicketContextMessage } from "@/components/tasks/attachments/ticket-context-message";
import { DriverAssignmentLine, IssueCommandOpener, UnlinkedMentionNote } from "@/components/tasks/github-command-thread";
import { TicketProperties } from "@/components/tasks/task-ticket";
import type { TaskDetail } from "@/components/tasks/task-ticket";
import { t } from "@/lib/messages";

import { TicketPanel, TicketRow } from "./inbox-view";
import type { StartFormProps } from "./inbox-view";
import { contextLine, filtered, filtersFrom, filtersToSearch, listInputOf } from "./inbox-words";
import type { InboxDetail, InboxSource, InboxTicket } from "./inbox-words";

// Milestone 14, ticket 12 (F-159/c1, F-160/c1, F-162/c5, F-163/c2, F-164/c2, F-165/c1):
// Inbox type, priority, assignees, picked fields & Project fields, Assigned to me filter,
// What the agent got structured fields & cross-repo links, Automation capability-gated conditions,
// /ostra issue command thread & hints, driver assignment rows, and unlinked mention notices.

const now = Date.UTC(2026, 11, 11, 12);
const plain = (html: string): string => html.replace(/<[^>]+>/g, "");

const projectId = projectIdSchema.parse("01900000-0000-7000-8000-000000000001");
const ghConn = { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c3"), kind: "github_issues" as const, name: "Acme Issues" };
const jiraConn = { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c2"), kind: "jira" as const, name: "Acme Jira" };
const linearConn = { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c1"), kind: "linear" as const, name: "Acme Linear" };

const ghBoard: InboxTicket["board"] = {
  id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b3"),
  name: "acme/app",
  key: "acme/app",
  connection: ghConn,
  paused: false,
  visibility: "public",
  labelFilter: null,
  statusSource: "labels",
};

const jiraBoard: InboxTicket["board"] = {
  id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b2"),
  name: "Acme Core",
  key: "ACME",
  connection: jiraConn,
  paused: false,
  visibility: null,
  labelFilter: null,
  statusSource: null,
};

const linearBoard: InboxTicket["board"] = {
  id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b1"),
  name: "Calculator",
  key: "CALC",
  connection: linearConn,
  paused: false,
  visibility: null,
  labelFilter: null,
  statusSource: null,
};

const ghTicket = (n: number, over: Partial<InboxTicket> = {}): InboxTicket => ({
  id: ticketIdSchema.parse(`01900000-0000-7000-8000-${String(n).padStart(12, "0")}`),
  key: `acme/app#${String(n)}`,
  title: "Handle expired OAuth tokens on reconnect",
  url: `https://github.com/acme/app/issues/${String(n)}`,
  board: ghBoard,
  author: { name: "Maya Patel", outside: false },
  status: { id: "label:in-progress", name: "In progress", category: "started" },
  type: { id: "t-bug", name: "Bug" },
  priority: 2,
  labels: ["auth"],
  assignee: { id: "u-1", name: "Maya Patel" },
  assignees: [{ id: "u-1", name: "Maya Patel" }],
  fields: [
    { name: "Effort", type: "single_select", value: "M" },
    { name: "Customer", type: "text", value: null, visible: false },
  ],
  projectFields: [
    { projectNumber: 4, field: "Sprint", value: "Sprint 24" },
    { projectNumber: 4, field: "Target release", value: "v2.8" },
  ],
  updatedAt: now - 5 * 60_000,
  task: null,
  subIssues: 0,
  codeStart: { tasks: 1, overLimit: false },
  ...over,
});

const sourceOf = (board: InboxTicket["board"]): InboxSource => ({
  boards: [{ ...board, lastPolledAt: now - 8000 }],
  connections:
    board.connection === null
      ? []
      : [{ id: board.connection.id, kind: board.connection.kind, name: board.connection.name, state: "active", mode: "webhooks" }],
  connected: true,
  pollSeconds: 60,
  cacheUpdatedAt: now - 8000,
  stale: false,
});

const detailOf = (ticket: InboxTicket, over: Partial<InboxDetail> = {}): InboxDetail => ({
  ...ticket,
  description: "Refresh tokens expire silently during reconnect.",
  parentKey: null,
  imageCount: 0,
  driver: null,
  allFields: ticket.fields,
  meetingNotes: [],
  source: sourceOf(ticket.board),
  ...over,
});

const startOf = (detail: InboxDetail): StartFormProps => ({
  detail,
  repos: [],
  profile: "OpenCode",
  runOn: "alex-mbp",
  onStart: () => undefined,
  starting: false,
  error: null,
});

const roundFixture = (over: Partial<TicketRoundView> = {}): TicketRoundView => ({
  round: 1,
  reason: "start",
  seq: 2,
  at: now - 60_000,
  description: "Refresh tokens expire silently during reconnect.",
  descriptionFiles: [],
  comments: [],
  commentsLeftOut: 0,
  links: [],
  attachments: [],
  failure: null,
  filesNotFetched: false,
  unreadable: false,
  nothingNew: false,
  messageSeq: 3,
  imagesNotSent: null,
  imagesAsFilesFor: null,
  ...over,
});

const contextFixture = (over: Partial<TicketContextView> = {}): TicketContextView => ({
  state: "read",
  ticketKey: "acme/app#142",
  connection: ghConn,
  limits: { maxFiles: 20, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 },
  prompt: "Work on acme/app#142.",
  model: { name: "Claude Sonnet", imageInput: "yes" },
  isDriver: true,
  canSendUpdates: true,
  canRetry: false,
  rounds: [roundFixture()],
  linkedDocs: [],
  meetingNotes: [],
  ...over,
});

const emptyFilter = {
  labels: null,
  excludeLabels: [],
  status: null,
  assignees: [],
  boardIds: [],
  trackerProjectIds: [],
};

describe("F-159/c1: GitHub issue fields and priority in Inbox, Context and Automations", () => {
  it("F-159/c1: shows priority on a prioritized GitHub issue, hides No priority when unset, and shows picked fields and restricted-field notices in Inbox Details and What the agent got", () => {
    const prioritized = ghTicket(142);
    const rowHtml = renderToStaticMarkup(
      <TicketRow ticket={prioritized} several={false} selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(rowHtml).toContain('title="High"');

    const unprioritized = ghTicket(143, { priority: null });
    const quietHtml = renderToStaticMarkup(
      <TicketRow ticket={unprioritized} several={false} selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(quietHtml).not.toContain('title="No priority"');

    const detail = detailOf(prioritized);
    const panelHtml = renderToStaticMarkup(<TicketPanel detail={detail} several={false} now={now} start={startOf(detail)} />);
    expect(panelHtml).toContain('data-testid="inbox-ticket-details"');
    expect(panelHtml).toContain("Effort");
    expect(panelHtml).toContain(">M<");
    expect(panelHtml).toContain('data-testid="field-hidden-public"');
    expect(panelHtml).toContain("Hidden on this public repo");
    expect(contextLine(detailOf(prioritized))).toContain("the type, the priority and every field");

    const ctxHtml = renderToStaticMarkup(
      <TicketContextMessage
        view={contextFixture()}
        tracker="GitHub"
        agent="OpenCode"
        now={now}
        retry={null}
        fileOf={() => undefined}
        onOpenImage={null}
        defaultOpen
        meta={{
          url: prioritized.url,
          type: prioritized.type,
          priority: prioritized.priority,
          status: prioritized.status,
          assignees: prioritized.assignees,
          fields: prioritized.fields,
          projectFields: prioritized.projectFields,
        }}
      />,
    );
    expect(ctxHtml).toContain('data-testid="context-ticket-priority"');
    expect(ctxHtml).toContain("High");
    expect(ctxHtml).toContain('data-testid="context-fields"');
    expect(ctxHtml).toContain("Effort");
    expect(ctxHtml).toContain('data-testid="context-field-hidden"');
    expect(ctxHtml).toContain("Hidden on this public repo");
  });

  it("F-159/c1: automation draft round-trips priorities and issue field conditions (is, any-of, set, not-set) into the filter and words", () => {
    const saved = {
      ...emptyFilter,
      priorities: [1 as const, 2 as const, "none" as const],
      fields: [
        { name: "Effort", op: "is" as const, values: ["M"] },
        { name: "Team", op: "any-of" as const, values: ["Core", "Auth"] },
        { name: "Target date", op: "set" as const, values: [] },
        { name: "Customer", op: "not-set" as const, values: [] },
      ],
    };
    const rows = conditionsOf(saved);
    expect(rows.map((r) => r.field)).toEqual(["priority", "field", "field", "field", "field"]);
    expect(filterOf(rows)).toEqual(saved);
    const words = filterWords(saved, noNames);
    expect(words).toContain("priority Urgent, High or No priority");
    expect(words).toContain("Effort is M");
    expect(words).toContain("Team is Core or Auth");
    expect(words).toContain("Target date is set");
    expect(words).toContain("Customer isn't set");
  });
});

describe("F-160/c1: Ticket types in Inbox, Context, Task panel and Automations", () => {
  it("F-160/c1: shows type dot and name on GitHub and Jira tickets, omits it on Linear, and gates automation Type conditions by board capability", () => {
    const ghHtml = renderToStaticMarkup(
      <TicketRow ticket={ghTicket(142)} several={false} wide selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(ghHtml).toContain('data-testid="ticket-type"');
    expect(ghHtml).toContain("Bug");

    const jiraTicket = ghTicket(144, { key: "ACME-12", board: jiraBoard, type: { id: "t-story", name: "Story" } });
    const jiraHtml = renderToStaticMarkup(
      <TicketRow ticket={jiraTicket} several={false} selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(jiraHtml).toContain('data-testid="ticket-type"');
    expect(jiraHtml).toContain("Story");

    const linearTicket = ghTicket(145, { key: "CALC-9", board: linearBoard, type: null });
    const linearHtml = renderToStaticMarkup(
      <TicketRow ticket={linearTicket} several={false} selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(linearHtml).not.toContain('data-testid="ticket-type"');

    // Automation capability gating: Linear omits types/fields/projectFields; Jira includes types; GitHub includes all.
    const linearCaps = automationFieldCapabilities([{ connection: linearConn }]);
    const jiraCaps = automationFieldCapabilities([{ connection: jiraConn }]);
    const ghCaps = automationFieldCapabilities([{ connection: ghConn }]);
    expect(linearCaps).toEqual({ types: false, priority: true, fields: false, projectFields: false, authors: false });
    expect(jiraCaps).toEqual({ types: true, priority: true, fields: false, projectFields: false, authors: false });
    expect(ghCaps).toEqual({ types: true, priority: true, fields: true, projectFields: true, authors: true });

    expect(availableAutomationFields(linearCaps, new Set(), 1)).not.toContain("types");
    expect(availableAutomationFields(jiraCaps, new Set(), 1)).toContain("types");
    expect(availableAutomationFields(ghCaps, new Set(), 1)).toContain("types");

    // Round-trip types and excludeTypes through automation draft and words.
    const typedFilter = { ...emptyFilter, types: ["Bug", "Incident"], excludeTypes: ["Epic"] };
    expect(filterOf(conditionsOf(typedFilter))).toEqual(typedFilter);
    const words = filterWords(typedFilter, noNames);
    expect(words).toContain("type Bug or Incident");
    expect(words).toContain("not type Epic");

    // Task panel shows Type when supplied.
    const taskTicket: NonNullable<TaskDetail["ticket"]> = {
      id: ticketIdSchema.parse("01900000-0000-7000-8000-000000000142"),
      key: "acme/app#142",
      title: "Handle expired OAuth tokens",
      url: "https://github.com/acme/app/issues/142",
      status: { name: "In progress", category: "started" },
      board: "acme/app",
      connection: ghConn,
      subIssues: { count: 0, done: 0 },
      labels: ["auth"],
      priority: 2,
      cachedAt: now,
      removed: false,
    };
    const propsHtml = renderToStaticMarkup(
      <TicketProperties
        task={{ ticket: taskTicket, sync: [], canRetry: false }}
        now={now}
        retry={{ run: () => undefined, pending: false }}
        createTicket={null}
        githubMeta={{ type: { name: "Bug" } }}
      />,
    );
    expect(propsHtml).toContain("Type");
    expect(propsHtml).toContain("Bug");
  });
});

describe("F-162/c5: /ostra issue command thread, panel hint and account copy", () => {
  it("F-162/c5: renders the /ostra comment opener and reopen divider, shows the On GitHub /ostra hint, and teaches /ostra in account and PR comment copy", () => {
    const startHtml = renderToStaticMarkup(
      <IssueCommandOpener
        kind="started"
        author="Maya Patel"
        ticketKey="acme/app#142"
        commentUrl="https://github.com/acme/app/issues/142#issuecomment-1"
        command="/ostra refine"
        body="split the refresh retry into its own helper"
        at={now - 30_000}
      />,
    );
    expect(startHtml).toContain('data-testid="issue-command-opener"');
    expect(startHtml).toContain("Maya Patel asked on acme/app#142");
    expect(startHtml).toContain("comment on GitHub");
    expect(startHtml).toContain('data-part="slash-command">/ostra refine<');
    expect(startHtml).toContain("split the refresh retry into its own helper");

    const reopenHtml = renderToStaticMarkup(
      <IssueCommandOpener
        kind="reopened"
        author="Maya Patel"
        ticketKey="acme/app#142"
        command="/ostra"
        body="also cover 401 from the refresh endpoint"
      />,
    );
    expect(reopenHtml).toContain("Maya Patel reopened this task from acme/app#142");

    const ghTaskTicket: NonNullable<TaskDetail["ticket"]> = {
      id: ticketIdSchema.parse("01900000-0000-7000-8000-000000000142"),
      key: "acme/app#142",
      title: "Handle expired OAuth tokens",
      url: "https://github.com/acme/app/issues/142",
      status: { name: "In progress", category: "started" },
      board: "acme/app",
      connection: ghConn,
      subIssues: { count: 0, done: 0 },
      labels: [],
      priority: 2,
      cachedAt: now,
      removed: false,
    };
    const panelHtml = renderToStaticMarkup(
      <TicketProperties
        task={{ ticket: ghTaskTicket, sync: [], canRetry: false }}
        now={now}
        retry={{ run: () => undefined, pending: false }}
        createTicket={null}
      />,
    );
    expect(panelHtml).toContain('data-testid="github-command-hint"');
    expect(plain(panelHtml)).toContain("Commenting /ostra again on acme/app#142 sends a message here, or reopens the task once it&#x27;s done.");

    expect(t("task.agentMessage.prComment")).toContain("/ostra");
    expect(t("account.github.note")).toContain("/ostra");
    expect(t("account.github.helpNotLinked")).toContain("/ostra");
    expect(t("account.github.unlinkBody")).toContain("/ostra");
  });
});

describe("F-163/c2: Quiet unlinked-mention notice on GitHub", () => {
  it("F-163/c2: names unlinked members quietly without an @ and never uses amber or red", () => {
    const standalone = renderToStaticMarkup(<UnlinkedMentionNote names={["Sam Lee"]} />);
    expect(standalone).toContain('data-testid="unlinked-mention-note"');
    expect(plain(standalone)).toContain("Sam Lee hasn&#x27;t linked a GitHub account, so ostra named them without an @.");
    expect(standalone).not.toContain("text-amber");
    expect(standalone).not.toContain("text-red");

    const ghTaskTicket: NonNullable<TaskDetail["ticket"]> = {
      id: ticketIdSchema.parse("01900000-0000-7000-8000-000000000142"),
      key: "acme/app#142",
      title: "Handle expired OAuth tokens",
      url: "https://github.com/acme/app/issues/142",
      status: { name: "In progress", category: "started" },
      board: "acme/app",
      connection: ghConn,
      subIssues: { count: 0, done: 0 },
      labels: [],
      priority: 2,
      cachedAt: now,
      removed: false,
    };
    const panelHtml = renderToStaticMarkup(
      <TicketProperties
        task={{
          ticket: ghTaskTicket,
          sync: [
            {
              id: ticketWriteIdSchema.parse("01900000-0000-7000-8000-0000000000a9"),
              kind: "comment",
              state: "done",
              attempts: 1,
              error: null,
              move: null,
              createdAt: now - 10_000,
              doneAt: now - 9000,
            },
          ],
          canRetry: false,
        }}
        now={now}
        retry={{ run: () => undefined, pending: false }}
        createTicket={null}
        githubMeta={{ unlinkedMentions: ["Sam Lee"] }}
      />,
    );
    expect(panelHtml).toContain('data-testid="unlinked-mention-note"');
    expect(plain(panelHtml)).toContain("Sam Lee hasn&#x27;t linked a GitHub account, so ostra named them without an @.");
  });
});

describe("F-164/c2: Assigned to me filter, multi-assignee avatars and driver assignment lines", () => {
  it("F-164/c2: round-trips ?me=1 through Inbox URL filters and listInputOf, renders +n assignee avatars, and shows assigned and unlinked driver assignment lines", () => {
    const parsed = filtersFrom(new URLSearchParams("me=1"));
    expect(parsed.assignedToMe).toBe(true);
    expect(filtered(parsed)).toBe(true);
    expect(filtersToSearch(parsed, new URLSearchParams())).toBe("?me=1");
    expect(listInputOf(projectId, parsed).assignedToMe).toBe(true);

    // Without me=1, assignedToMe is omitted so existing URLs and queries stay untouched.
    const plainFilters = filtersFrom(new URLSearchParams(""));
    expect(plainFilters.assignedToMe).toBeUndefined();
    expect(filtered(plainFilters)).toBe(false);

    const manyAssignees = ghTicket(150, {
      assignees: [
        { id: "u-1", name: "Maya Patel" },
        { id: "u-2", name: "Alex Kim" },
        { id: "u-3", name: "Priya Shah" },
        { id: "u-4", name: "Sam Lee" },
      ],
    });
    const rowHtml = renderToStaticMarkup(
      <TicketRow ticket={manyAssignees} several={false} wide selected={false} onSelect={() => undefined} now={now} />,
    );
    expect(rowHtml).toContain('data-testid="row-assignees"');
    expect(rowHtml).toContain("+1");

    const assignedHtml = renderToStaticMarkup(
      <DriverAssignmentLine
        outcome={{
          kind: "assigned",
          ticketKey: "acme/app#142",
          memberName: "Maya Patel",
          login: "mpatel",
          existingAssignees: ["Alex Kim"],
        }}
      />,
    );
    expect(assignedHtml).toContain("Assigned acme/app#142 to Maya Patel (@mpatel) on GitHub");
    expect(assignedHtml).toContain("Alex Kim stays assigned");

    const missHtml = renderToStaticMarkup(
      <DriverAssignmentLine
        outcome={{ kind: "unlinked", tracker: "GitHub", memberName: "Maya Patel" }}
      />,
    );
    expect(missHtml).toContain("Not assigned on GitHub: Maya Patel&#x27;s GitHub account isn&#x27;t linked");
    expect(missHtml).toContain('href="/account"');
    expect(missHtml).toContain("Link GitHub");
    expect(missHtml).not.toContain("text-amber");
  });
});

describe("F-165/c1: GitHub Project fields and cross-repo linked issues in Inbox, Context and Automations", () => {
  it("F-165/c1: groups Project fields in Inbox Details and What the agent got alongside cross-repo linked issues, and round-trips projectFields in automation filters", () => {
    const ticket = ghTicket(142);
    const detail = detailOf(ticket);
    const panelHtml = renderToStaticMarkup(<TicketPanel detail={detail} several={false} now={now} start={startOf(detail)} />);
    expect(panelHtml).toContain('data-testid="inbox-project-fields"');
    expect(panelHtml).toContain("Project #4");
    expect(panelHtml).toContain("Sprint 24");
    expect(panelHtml).toContain("Target release");

    const ctxHtml = renderToStaticMarkup(
      <TicketContextMessage
        view={contextFixture()}
        tracker="GitHub"
        agent="OpenCode"
        now={now}
        retry={null}
        fileOf={() => undefined}
        onOpenImage={null}
        defaultOpen
        meta={{
          url: ticket.url,
          type: ticket.type,
          priority: ticket.priority,
          status: ticket.status,
          assignees: ticket.assignees,
          fields: ticket.fields,
          projectFields: ticket.projectFields,
          linkedIssues: [
            { relation: "parent", key: "acme/app#90", title: "OAuth 2.1 migration" },
            { relation: "blocked_by", key: "acme/auth-sdk#17", title: "Expose token expiry", url: "https://github.com/acme/auth-sdk/issues/17" },
            { relation: "relates_to", key: "acme/docs#41", title: "Document reconnect retries" },
          ],
        }}
      />,
    );
    expect(ctxHtml).toContain('data-testid="context-project-fields"');
    expect(ctxHtml).toContain("Project #4");
    expect(ctxHtml).toContain("Sprint 24");
    expect(ctxHtml).toContain('data-testid="context-linked-issues"');
    expect(ctxHtml).toContain("Parent");
    expect(ctxHtml).toContain("Blocked by");
    expect(ctxHtml).toContain("acme/auth-sdk#17");
    expect(ctxHtml).toContain("Relates to");
    expect(ctxHtml).toContain("Saved for OpenCode with the issue&#x27;s fields, project fields and links");

    const pfFilter = {
      ...emptyFilter,
      projectFields: [
        { projectNumber: 4, field: "Sprint", op: "is" as const, values: ["Sprint 24"] },
        { projectNumber: 4, field: "Estimate", op: "set" as const, values: [] },
      ],
    };
    expect(filterOf(conditionsOf(pfFilter))).toEqual(pfFilter);
    const words = filterWords(pfFilter, noNames);
    expect(words).toContain("project #4 Sprint is Sprint 24");
    expect(words).toContain("project #4 Estimate is set");
  });
});
