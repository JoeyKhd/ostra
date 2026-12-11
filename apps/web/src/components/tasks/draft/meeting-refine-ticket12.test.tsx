import type { LinkedMeetingNoteForTask, LinkedMeetingNoteForTicket, TicketContextView, TicketRoundView } from "@ostra/api";
import {
  boardIdSchema,
  draftItemKeySchema,
  meetingNoteIdSchema,
  memberIdSchema,
  projectIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  LinkedMeetingNotesSection,
  meetingNoteWorkspacePath,
  NewTaskMeetingPicker,
  TaskMeetingNotesGroup,
  TicketMeetingNotesSection,
} from "../attachments/linked-meetings-section";
import type { PickableProjectMeeting } from "../attachments/linked-meetings-section";
import { TicketContextMessage } from "../attachments/ticket-context-message";
import { headingOf } from "../task-heading";
import {
  buildApplyMeetingDraftItems,
  buildInitialDraftRows,
  MeetingRefineDraftContent,
  MeetingRefineProperties,
  trackerSupportsTicketType,
} from "./meeting-refine-draft-view";
import type {
  MeetingDraftBoardView,
  MeetingDraftItemView,
  MeetingDraftMeetingSummary,
  MeetingDraftMemberView,
} from "./meeting-refine-draft-view";

// Milestone 17, ticket 12: component tests covering F-182 (c2, c3) and F-183 (c4).

const noop = () => undefined;
const NOW = Date.UTC(2026, 11, 11, 14, 16, 0);
const projectId = projectIdSchema.parse("proj_calc");
const note1Id = meetingNoteIdSchema.parse("mn_01");
const note2Id = meetingNoteIdSchema.parse("mn_02");
const note3Id = meetingNoteIdSchema.parse("mn_03");
const boardLinearId = boardIdSchema.parse("brd_linear");
const boardGitHubId = boardIdSchema.parse("brd_github");
const boardJiraId = boardIdSchema.parse("brd_jira");
const anaId = memberIdSchema.parse("mem_ana");
const samId = memberIdSchema.parse("mem_sam");

const linkedTaskNotes: readonly LinkedMeetingNoteForTask[] = [
  {
    id: note1Id,
    title: "Q1 Checkout & Rounding Kickoff",
    meetingStartedAt: Date.UTC(2026, 11, 11, 10, 0, 0),
    attendanceTrust: "internal_only",
    sourceKind: "gemini_notes",
    attachedVia: "ticket_start",
    attachedAt: NOW,
  },
  {
    id: note2Id,
    title: "Globex Billing Handoff",
    meetingStartedAt: Date.UTC(2026, 11, 10, 15, 30, 0),
    attendanceTrust: "outside_attendees",
    sourceKind: "gemini_notes",
    attachedVia: "manual",
    attachedAt: NOW,
  },
];

const availableMeetings: readonly PickableProjectMeeting[] = [
  {
    id: note1Id,
    title: "Q1 Checkout & Rounding Kickoff",
    meetingStartedAt: Date.UTC(2026, 11, 11, 10, 0, 0),
    attendanceTrust: "internal_only",
    sourceKind: "gemini_notes",
  },
  {
    id: note2Id,
    title: "Globex Billing Handoff",
    meetingStartedAt: Date.UTC(2026, 11, 10, 15, 30, 0),
    attendanceTrust: "outside_attendees",
    sourceKind: "gemini_notes",
  },
  {
    id: note3Id,
    title: "API Rate Limits & Retry Standup",
    meetingStartedAt: Date.UTC(2026, 11, 9, 9, 30, 0),
    attendanceTrust: "internal_only",
    sourceKind: "transcript",
  },
];

const boards: readonly MeetingDraftBoardView[] = [
  { boardId: boardLinearId, name: "Calculator", key: "CALC", trackerKind: "linear", attached: true },
  { boardId: boardGitHubId, name: "acme/calculator", key: null, trackerKind: "github_issues", attached: true },
  { boardId: boardJiraId, name: "Globex Jira", key: "PROJ", trackerKind: "jira", attached: true },
];

const members: readonly MeetingDraftMemberView[] = [
  { memberId: anaId, displayName: "Ana Ruiz", email: "ana@acme.dev", githubLogin: "anaruiz" },
  { memberId: samId, displayName: "Sam Rivera", email: "sam@acme.dev", githubLogin: "samrivera" },
];

const meetingSummary: MeetingDraftMeetingSummary = {
  id: note2Id,
  title: "Globex Billing Handoff",
  meetingStartedAt: Date.UTC(2026, 11, 10, 15, 30, 0),
  attendanceTrust: "outside_attendees",
  sourceKind: "gemini_notes",
  googleDocUrl: "https://docs.google.com/document/d/doc_2/edit",
};

const draftItems: readonly MeetingDraftItemView[] = [
  {
    draftItemKey: draftItemKeySchema.parse("jpy-zero-decimal"),
    title: "Enforce JPY 0-decimal rounding in checkout totals",
    description: "Update packages/pricing/src/round.ts to apply 0-decimal half-even rounding for JPY.",
    acceptanceCriteria: [
      "Checkout and refund calculations return integer minor units for JPY.",
      "Regression tests cover half-even tie cases.",
    ],
    edgeCases: ["Negative refund amounts round half-even too."],
    openQuestions: [],
    sourceActionItem: "@Ana Ruiz — lock JPY rounding to 0 decimals in checkout totals before Monday.",
    suggestedAssigneeEmail: "ana@acme.dev",
    priority: 2,
    type: null,
    preMatchedAssignee: {
      memberId: anaId,
      email: "ana@acme.dev",
      displayName: "Ana Ruiz",
      trackerUserId: "lin_ana",
      githubLogin: "anaruiz",
    },
    createdTicket: null,
  },
  {
    draftItemKey: draftItemKeySchema.parse("kwd-invoice-pdf"),
    title: "Add KWD 3-decimal formatter to invoice PDFs",
    description: "Format KWD invoice totals with 3 fractional digits.",
    acceptanceCriteria: ["Invoice PDFs render KWD with 3 decimal places."],
    edgeCases: [],
    openQuestions: [],
    sourceActionItem: "@Sam Rivera — add KWD 3-decimal currency formatting to invoice PDF generation.",
    suggestedAssigneeEmail: "sam@acme.dev",
    priority: 3,
    type: "Feature",
    preMatchedAssignee: {
      memberId: samId,
      email: "sam@acme.dev",
      displayName: "Sam Rivera",
      trackerUserId: null,
      githubLogin: "samrivera",
    },
    createdTicket: null,
  },
  {
    draftItemKey: draftItemKeySchema.parse("globex-webhook-headers"),
    title: "Verify Globex webhook retry headers against staging",
    description: "Verify X-Idempotency-Key header on retries.",
    acceptanceCriteria: [],
    edgeCases: [],
    openQuestions: [],
    sourceActionItem: "@Alex Kim — verify Globex webhook retry headers on PROJ-14.",
    suggestedAssigneeEmail: null,
    priority: null,
    type: "Task",
    preMatchedAssignee: null,
    createdTicket: {
      boardId: boardJiraId,
      externalTicketId: "ext_19",
      ticketKey: ticketKeySchema.parse("PROJ-19"),
      ticketUrl: "https://jira.example/browse/PROJ-19",
    },
  },
];

describe("Task/Ticket meeting context & Meeting refine draft review (M17 ticket 12)", () => {
  it("F-182/c2: renders task sidebar meeting attach/detach picker, ticket meeting links, and New task meeting picker", () => {
    const taskGroupHtml = renderToStaticMarkup(
      <TaskMeetingNotesGroup
        projectId={projectId}
        attached={linkedTaskNotes}
        available={availableMeetings}
        busy={false}
        error={null}
        onAttach={noop}
        onDetach={noop}
        defaultPickerOpen
      />,
    );
    expect(taskGroupHtml).toContain("task-meeting-notes-group");
    expect(taskGroupHtml).toContain("Q1 Checkout &amp; Rounding Kickoff");
    expect(taskGroupHtml).toContain("Globex Billing Handoff");
    expect(taskGroupHtml).toContain(t("meetings.badges.outsideAttendees"));
    // Manual attachment has detach button; remaining project meeting appears in inline picker
    expect(taskGroupHtml).toContain('data-action="detach-task-meeting"');
    expect(taskGroupHtml).toContain("API Rate Limits &amp; Retry Standup");
    expect(taskGroupHtml).toContain(t("meetings.context.nextTurnHint"));

    const ticketLinks: readonly LinkedMeetingNoteForTicket[] = [
      {
        id: note2Id,
        title: "Globex Billing Handoff",
        meetingStartedAt: Date.UTC(2026, 11, 10, 15, 30, 0),
        attendanceTrust: "outside_attendees",
        sourceKind: "gemini_notes",
        linkSource: "auto",
        linkedAt: NOW,
      },
    ];
    const ticketHtml = renderToStaticMarkup(
      <TicketMeetingNotesSection
        projectId={projectId}
        linked={ticketLinks}
        available={availableMeetings}
        busy={false}
        onAttach={noop}
        onDetach={noop}
      />,
    );
    expect(ticketHtml).toContain("ticket-meeting-notes-section");
    expect(ticketHtml).toContain("Globex Billing Handoff");
    expect(ticketHtml).toContain("outside-attendees-badge");

    const newTaskHtml = renderToStaticMarkup(
      <NewTaskMeetingPicker
        projectName="calculator"
        available={availableMeetings}
        selectedIds={new Set([note1Id])}
        disabled={false}
        onToggle={noop}
        defaultOpen
      />,
    );
    expect(newTaskHtml).toContain("new-task-meeting-picker");
    expect(newTaskHtml).toContain(`data-selected-meeting="${note1Id}"`);
    expect(newTaskHtml).toContain("Search calculator&#x27;s meetings…");
  });

  it("F-182/c3: displays .ostra/meetings/<slug>.md rows and Outside attendees badge inside What the agent got", () => {
    const firstNote = linkedTaskNotes[0];
    expect(firstNote).toBeDefined();
    if (firstNote !== undefined) {
      expect(meetingNoteWorkspacePath(firstNote)).toBe(
        ".ostra/meetings/2026-12-11-q1-checkout-rounding-kickoff.md",
      );
    }

    const round: TicketRoundView = {
      round: 1,
      reason: "start",
      seq: 2,
      at: NOW,
      description: "Implement currency-specific rounding per this week's kickoff.",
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
    };
    const view: TicketContextView = {
      state: "read",
      ticketKey: "CALC-204",
      connection: null,
      limits: { maxFiles: 20, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 },
      prompt: "You are working on CALC-204.",
      model: { name: "Claude Sonnet 5.5", imageInput: "yes" },
      isDriver: true,
      canSendUpdates: true,
      canRetry: false,
      rounds: [round],
      linkedDocs: [],
      meetingNotes: linkedTaskNotes,
    };

    const html = renderToStaticMarkup(
      <TicketContextMessage
        view={view}
        tracker="Linear"
        agent="OpenCode"
        now={NOW}
        retry={null}
        fileOf={() => undefined}
        onOpenImage={null}
        projectId={projectId}
        defaultOpen
      />,
    );
    expect(html).toContain("linked-meetings-section");
    expect(html).toContain("2 saved in .ostra/meetings/");
    expect(html).toContain(".ostra/meetings/2026-12-11-q1-checkout-rounding-kickoff.md");
    expect(html).toContain(".ostra/meetings/2026-12-10-globex-billing-handoff.md");
    expect(html).toContain("outside-attendees-badge");
    expect(html).toContain("meeting_notes_search");
    expect(html).toContain("2 meeting notes");

    // Standalone LinkedMeetingNotesSection returns empty string when there are no linked notes
    expect(renderToStaticMarkup(<LinkedMeetingNotesSection meetingNotes={[]} />)).toBe("");
  });

  it("F-183/c4: renders multi-ticket draft review with editable fields, verbatim quotes, cross-tracker boards, ADR 0077 type gating, pre-matched assignees, already-created lock and retry", () => {
    expect(trackerSupportsTicketType("linear")).toBe(false);
    expect(trackerSupportsTicketType("jira")).toBe(true);
    expect(trackerSupportsTicketType("github_issues")).toBe(true);

    const initial = buildInitialDraftRows(draftItems, boardLinearId);
    // Assign item 2 to GitHub Issues board to prove cross-tracker parity + ticket type visibility
    const rows = initial.map((row, idx) => (idx === 1 ? { ...row, boardId: boardGitHubId } : row));

    // Verify apply payload skips already-created item & respects Linear no-type capability
    const payload = buildApplyMeetingDraftItems(rows, boards, boardLinearId);
    expect(payload).toHaveLength(3);
    expect(payload[0]?.selected).toBe(true);
    expect(payload[0]?.type).toBeNull();
    expect(payload[1]?.selected).toBe(true);
    expect(payload[1]?.boardId).toBe(boardGitHubId);
    expect(payload[1]?.type).toBe("Feature");
    // Item 3 is already created -> selected is forced false so retries never duplicate
    expect(payload[2]?.selected).toBe(false);

    const html = renderToStaticMarkup(
      <MeetingRefineDraftContent
        projectId={projectId}
        meetingNote={meetingSummary}
        needsYou
        rows={rows}
        boards={boards}
        members={members}
        submitting={false}
        applyError="GitHub returned 429 rate limit for kwd-invoice-pdf."
        createdSuccessCount={null}
        onUpdateRow={noop}
        onApplySelected={noop}
      />,
    );

    expect(html).toContain("meeting-refine-draft-review");
    expect(html).toContain("meeting-refine-source-banner");
    expect(html).toContain("Globex Billing Handoff");
    expect(html).toContain("outside-attendees-badge");
    expect(html).toContain("border-amber");
    expect(html).toContain("Create selected tickets (2)");
    expect(html).toContain("1 already created");
    // Verbatim sourceActionItem quote
    expect(html).toContain("source-action-quote-jpy-zero-decimal");
    expect(html).toContain("@Ana Ruiz — lock JPY rounding");
    // Pre-matched assignee chip
    expect(html).toContain("Ana Ruiz");
    expect(html).toContain("ana@acme.dev");
    // Linear item hides ticket type input; GitHub Issues item shows ticket type input (ADR 0077)
    expect(html).not.toContain('data-testid="type-input-jpy-zero-decimal"');
    expect(html).toContain('data-testid="type-input-kwd-invoice-pdf"');
    // Already-created item is locked with Created badge & link
    expect(html).toContain('data-draft-state="created"');
    expect(html).toContain("PROJ-19");
    expect(html).toContain('data-testid="created-ticket-link-globex-webhook-headers"');
    expect(html).toContain("skipped automatically on retry");
    // Partial failure retry action
    expect(html).toContain("meeting-draft-partial-error");
    expect(html).toContain("Retry remaining (2)");

    // Properties panel shows source meeting, memory proposals link & created tickets
    const propsHtml = renderToStaticMarkup(
      <MeetingRefineProperties
        projectId={projectId}
        meetingNote={meetingSummary}
        createdTickets={[
          {
            draftItemKey: draftItemKeySchema.parse("globex-webhook-headers"),
            ticketKey: ticketKeySchema.parse("PROJ-19"),
            ticketUrl: "https://jira.example/browse/PROJ-19",
          },
        ]}
        boards={boards}
      />,
    );
    expect(propsHtml).toContain("meeting-refine-properties");
    expect(propsHtml).toContain(".ostra/meetings/");
    expect(propsHtml).toContain(`/projects/${projectId}/memory/proposals`);
    expect(propsHtml).toContain("PROJ-19");

    // Heading for meeting_note source
    const heading = headingOf({
      key: "mn-1",
      title: "Draft tickets from Globex Billing Handoff",
      kind: "refine",
      source: "meeting_note",
      ticket: null,
      review: null,
      reviewOf: null,
      slackThread: null,
    });
    expect(heading.key).toBe(t("meetings.refine.headerKey"));
    expect(heading.source).toBe(t("meetings.refine.headerReadOnly"));
  });
});
