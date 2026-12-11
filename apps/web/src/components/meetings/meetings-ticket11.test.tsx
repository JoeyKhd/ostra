import {
  agentProfileIdSchema,
  boardIdSchema,
  libraryItemIdSchema,
  meetingNoteIdSchema,
  meetingSourceIdSchema,
  projectIdSchema,
  taskIdSchema,
  ticketIdSchema,
} from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  DecisionsSection,
  MeetingDetailSidebar,
  NextStepsSection,
  OutsideAttendeesBanner,
  TranscriptSection,
} from "./meeting-detail-view";
import type { MeetingNoteDetailData } from "./meeting-detail-view";
import { PasteDocUrlTab, RecentMeetingsTab } from "./meeting-import-modal";
import type { GoogleConnectionOption, RecentConferenceItem } from "./meeting-import-modal";
import {
  describeSourceError,
  GoogleDocsMark,
  GoogleDriveMark,
  GoogleMeetMark,
  isPast30Days,
  outsideAttendeesSummary,
} from "./meeting-marks";
import {
  filterMeetingItems,
  MeetingPreviewPanel,
  MeetingsEmptyState,
  MeetingsListContent,
} from "./meetings-list-view";
import type { MeetingListItemView } from "./meetings-list-view";
import {
  AddMeetingSourceForm,
  AutoDraftSettingsSection,
  GoogleConnectionBar,
  MeetSourcesPropertiesPanel,
  SyncedSourcesList,
} from "./project-meet-sources-view";
import type { MeetingSourceRowView } from "./project-meet-sources-view";

// Milestone 17, ticket 11: component tests covering F-180 (c2, c3), F-181 (c3), F-182 (c2, c6),
// F-183 (c1, c2) and local inline SVG marks (zero third-party image URLs).

const noop = () => undefined;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const projectId = projectIdSchema.parse("proj_calc");
const connectionId = libraryItemIdSchema.parse("lib_google_1");
const sourceFolderId = meetingSourceIdSchema.parse("msrc_folder_1");
const sourceSpaceId = meetingSourceIdSchema.parse("msrc_space_1");
const noteInternalId = meetingNoteIdSchema.parse("mn_01");
const noteOutsideId = meetingNoteIdSchema.parse("mn_02");
const noteOldId = meetingNoteIdSchema.parse("mn_03");
const ticket1Id = ticketIdSchema.parse("tkt_1");
const ticket2Id = ticketIdSchema.parse("tkt_2");
const task1Id = taskIdSchema.parse("tsk_1");
const board1Id = boardIdSchema.parse("brd_calc");
const profile1Id = agentProfileIdSchema.parse("prof_refine");

const googleConnection: GoogleConnectionOption = {
  id: connectionId,
  name: "Google Workspace — Acme",
  healthState: "connected",
};

const noteInternal: MeetingListItemView = {
  id: noteInternalId,
  projectId,
  meetingSourceId: sourceFolderId,
  googleDocId: "doc_1",
  googleDocUrl: "https://docs.google.com/document/d/doc_1/edit",
  meetingCode: null,
  sourceKind: "gemini_notes",
  title: "Q1 Checkout & Rounding Kickoff",
  meetingStartedAt: NOW - 2 * 3_600_000,
  meetingEndedAt: NOW - 1 * 3_600_000,
  attendanceTrust: "internal_only",
  hasTranscript: true,
  decisionCount: 2,
  actionItemCount: 3,
  linkedTicketCount: 1,
  linkedTaskCount: 1,
  draftTicketCount: 3,
  createdDraftTicketCount: 0,
  linkedTickets: [{ ticketId: ticket1Id, key: "CALC-204", title: "Rounding rules", linkSource: "auto" }],
  autoRefineTriggeredAt: null,
  lastSyncedAt: NOW - 180_000,
  syncErrorCode: null,
  createdAt: NOW - 2 * 3_600_000,
  updatedAt: NOW - 180_000,
};

const noteOutside: MeetingListItemView = {
  id: noteOutsideId,
  projectId,
  meetingSourceId: sourceFolderId,
  googleDocId: "doc_2",
  googleDocUrl: "https://docs.google.com/document/d/doc_2/edit",
  meetingCode: null,
  sourceKind: "gemini_notes",
  title: "Globex Billing Handoff",
  meetingStartedAt: NOW - 24 * 3_600_000,
  meetingEndedAt: NOW - 23 * 3_600_000,
  attendanceTrust: "outside_attendees",
  hasTranscript: true,
  decisionCount: 3,
  actionItemCount: 3,
  linkedTicketCount: 2,
  linkedTaskCount: 1,
  draftTicketCount: 0,
  createdDraftTicketCount: 0,
  linkedTickets: [
    { ticketId: ticket2Id, key: "PROJ-14", title: "Globex webhooks", linkSource: "auto" },
    { ticketId: ticket1Id, key: "CALC-204", title: "Rounding rules", linkSource: "manual" },
  ],
  autoRefineTriggeredAt: null,
  lastSyncedAt: NOW - 180_000,
  syncErrorCode: null,
  createdAt: NOW - 24 * 3_600_000,
  updatedAt: NOW - 180_000,
};

const notePast30d: MeetingListItemView = {
  id: noteOldId,
  projectId,
  meetingSourceId: sourceSpaceId,
  googleDocId: "doc_3",
  googleDocUrl: null,
  meetingCode: "abc-defg-hij",
  sourceKind: "transcript",
  title: "November Architecture Sync",
  meetingStartedAt: NOW - 33 * 86_400_000,
  meetingEndedAt: NOW - 33 * 86_400_000 + 2_400_000,
  attendanceTrust: "internal_only",
  hasTranscript: true,
  decisionCount: 1,
  actionItemCount: 0,
  linkedTicketCount: 0,
  linkedTaskCount: 0,
  draftTicketCount: 0,
  createdDraftTicketCount: 1,
  linkedTickets: [],
  autoRefineTriggeredAt: null,
  lastSyncedAt: NOW - 33 * 86_400_000,
  syncErrorCode: null,
  createdAt: NOW - 33 * 86_400_000,
  updatedAt: NOW - 33 * 86_400_000,
};

const sampleDetail: MeetingNoteDetailData = {
  id: noteOutsideId,
  projectId,
  googleDocId: "doc_2",
  googleDocUrl: "https://docs.google.com/document/d/doc_2/edit",
  googleDocRevisionId: "rev_9",
  conferenceRecordName: "conferenceRecords/conf-2",
  meetingCode: "abc-defg-hij",
  sourceKind: "gemini_notes",
  title: "Globex Billing Handoff",
  meetingStartedAt: NOW - 24 * 3_600_000,
  meetingEndedAt: NOW - 23 * 3_600_000,
  attendanceTrust: "outside_attendees",
  quickNotesMarkdown: "Quick summary of billing handoff.",
  fullNotesMarkdown: "Walked Globex's finance team through Q1 rounding rules on PROJ-14.",
  decisions: [
    { index: 0, text: "JPY totals round to 0 decimal places.", status: "aligned" },
    { index: 1, text: "Globex webhook deliveries include X-Idempotency-Key.", status: "aligned" },
    { index: 2, text: "Per-customer rounding override rules.", status: "needs_further_discussion" },
  ],
  actionItems: [
    { text: "Lock JPY rounding to 0 decimals before Monday.", assigneeName: "Ana Ruiz", assigneeEmail: "ana@acme.dev" },
    { text: "Add KWD 3-decimal currency formatting.", assigneeName: "Sam Rivera", assigneeEmail: "sam@acme.dev" },
  ],
  participants: [
    { kind: "signedinUser", displayName: "Alex Kim", email: "alex@acme.dev", external: false },
    { kind: "signedinUser", displayName: "jordan@globex.io", email: "jordan@globex.io", external: true },
    { kind: "phoneUser", displayName: "+1 (415) •••-0192", email: null, external: true },
  ],
  transcript: {
    available: true,
    markdown: "**00:14 Alex Kim:** Let's keep all Google tokens in core's secret store.",
  },
  linkedTickets: [
    { ticketId: ticket2Id, key: "PROJ-14", title: "Globex webhooks", url: null, linkSource: "auto", createdAt: NOW },
    { ticketId: ticket1Id, key: "CALC-204", title: "Rounding rules", url: null, linkSource: "manual", createdAt: NOW },
  ],
  linkedTasks: [
    { taskId: task1Id, key: "CALC-204", title: "Multi-currency rounding", kind: "code", state: "running", attachedVia: "ticket_start", createdAt: NOW },
  ],
  draftTickets: [
    {
      id: "mdt_1",
      refineTaskId: task1Id,
      draftId: "drf_1",
      draftItemKey: "globex-webhooks",
      boardId: board1Id,
      externalTicketId: "ext_19",
      ticketKey: "PROJ-19",
      ticketUrl: "https://jira.example/browse/PROJ-19",
      createdAt: NOW,
    },
  ],
  refineTasks: [{ taskId: task1Id, state: "needs_you", createdAt: NOW }],
  autoRefineSkippedReason: "outside-attendees",
  lastSyncedAt: NOW - 180_000,
  syncErrorCode: null,
};

describe("Project › Meetings list, detail, import modal & Meet sources (M17 ticket 11)", () => {
  it("F-180/c2: lists linked Drive folders (with shortcut resolution) and recurring Meet codes, shows 403/404/ENDED errors cleanly, and enforces client isolation", () => {
    const sources: readonly MeetingSourceRowView[] = [
      {
        id: sourceFolderId,
        projectId,
        googleConnectionId: connectionId,
        googleConnectionName: googleConnection.name,
        googleConnectionHealthState: "connected",
        kind: "drive_folder",
        externalId: "folder_calc_1",
        label: "Calculator Meet Notes",
        enabled: true,
        hasPageToken: true,
        lastPolledAt: NOW - 180_000,
        lastErrorCode: null,
        noteCount: 4,
      },
      {
        id: sourceSpaceId,
        projectId,
        googleConnectionId: connectionId,
        googleConnectionName: googleConnection.name,
        googleConnectionHealthState: "connected",
        kind: "meet_space",
        externalId: "abc-defg-hij",
        label: "Weekly Calc Sync",
        enabled: true,
        hasPageToken: false,
        lastPolledAt: NOW - 180_000,
        lastErrorCode: "ENDED",
        noteCount: 2,
      },
    ];

    const connHtml = renderToStaticMarkup(<GoogleConnectionBar connections={[googleConnection]} orgAdmin />);
    expect(connHtml).toContain("Google Workspace — Acme");
    expect(connHtml).toContain(t("meetings.sources.connected"));
    expect(connHtml).toContain('href="/organization/skills"');

    const listHtml = renderToStaticMarkup(
      <SyncedSourcesList
        sources={sources}
        projectAdmin
        pollingId={null}
        removingId={null}
        onPollNow={noop}
        onRemove={noop}
        now={NOW}
      />,
    );
    expect(listHtml).toContain("Calculator Meet Notes");
    expect(listHtml).toContain("abc-defg-hij");
    expect(listHtml).toContain(t("meetings.sources.shortcutsNote"));
    expect(listHtml).toContain(t("meetings.sources.errorEndedBadge"));
    expect(listHtml).toContain('data-action="poll-source"');
    expect(listHtml).toContain('data-action="remove-source"');

    // Member read-only hides Poll now and Remove
    const memberHtml = renderToStaticMarkup(
      <SyncedSourcesList
        sources={sources}
        projectAdmin={false}
        pollingId={null}
        removingId={null}
        onPollNow={noop}
        onRemove={noop}
        now={NOW}
      />,
    );
    expect(memberHtml).not.toContain('data-action="poll-source"');
    expect(memberHtml).not.toContain('data-action="remove-source"');

    // Error translation covers 403, 404, ENDED
    expect(describeSourceError("403")?.badge).toBe(t("meetings.sources.error403Badge"));
    expect(describeSourceError("404")?.badge).toBe(t("meetings.sources.error404Badge"));
    expect(describeSourceError("ENDED")?.badge).toBe(t("meetings.sources.errorEndedBadge"));

    // Add source form carries explicit no-root-import client isolation note
    const formHtml = renderToStaticMarkup(
      <AddMeetingSourceForm
        connections={[googleConnection]}
        selectedConnectionId={connectionId}
        onSelectConnection={noop}
        kind="drive_folder"
        onKindChange={noop}
        label=""
        onLabelChange={noop}
        externalIdOrUrl=""
        onExternalIdOrUrlChange={noop}
        submitting={false}
        error={null}
        onSubmit={noop}
      />,
    );
    expect(formHtml).toContain(t("meetings.sources.kindDriveFolder"));
    expect(formHtml).toContain(t("meetings.sources.kindMeetCode"));
    expect(formHtml).toContain('data-action="add-meeting-source"');
    expect(formHtml).toContain("root &quot;Google Meet&quot; folder automatically");

    // Properties panel explains zero-Pub/Sub schedule, 30-day retention & client isolation
    const propsHtml = renderToStaticMarkup(
      <MeetSourcesPropertiesPanel projectName="calculator" pollIntervalMinutes={5} sources={sources} now={NOW} />,
    );
    expect(propsHtml).toContain(t("meetings.sources.panel.zeroPubSub"));
    expect(propsHtml).toContain("Every 5 min");
    expect(propsHtml).toContain("30-day retention");
  });

  it("F-180/c3: Import modal supports Recent meetings picker (checked/already-imported/generating) and Paste Doc URL or Meet code", () => {
    const conferences: readonly RecentConferenceItem[] = [
      {
        conferenceRecordName: "conferenceRecords/c-1",
        spaceName: "spaces/xyz-mnop-qrs",
        startTime: "2026-12-11T10:00:00Z",
        endTime: "2026-12-11T10:34:00Z",
        expireTime: "2027-01-10T10:34:00Z",
        alreadyImported: false,
        meetingNoteId: null,
      },
      {
        conferenceRecordName: "conferenceRecords/c-2",
        spaceName: "spaces/abc-defg-hij",
        startTime: "2026-12-10T10:00:00Z",
        endTime: "2026-12-10T10:42:00Z",
        expireTime: "2027-01-09T10:42:00Z",
        alreadyImported: true,
        meetingNoteId: noteInternalId,
      },
      {
        conferenceRecordName: "conferenceRecords/c-3",
        spaceName: "spaces/live-call-now",
        startTime: "2026-12-11T11:50:00Z",
        endTime: null,
        expireTime: null,
        alreadyImported: false,
        meetingNoteId: null,
      },
    ];

    const recentHtml = renderToStaticMarkup(
      <RecentMeetingsTab
        projectName="calculator"
        connectionName="Google Workspace — Acme"
        conferences={conferences}
        loading={false}
        error={null}
        filter=""
        onFilterChange={noop}
        selectedNames={new Set(["conferenceRecords/c-1"])}
        onToggleSelect={noop}
      />,
    );
    expect(recentHtml).toContain("xyz-mnop-qrs");
    expect(recentHtml).toContain(t("meetings.import.ready"));
    expect(recentHtml).toContain(t("meetings.import.alreadyImported"));
    expect(recentHtml).toContain(t("meetings.import.generatingNotes"));
    expect(recentHtml).toContain("Participants and transcripts are snapshotted into calculator at import time");

    const pasteHtml = renderToStaticMarkup(
      <PasteDocUrlTab
        urlOrMeetCode="https://docs.google.com/document/d/1x9K_q4mR8p/edit"
        onUrlOrMeetCodeChange={noop}
        error={null}
      />,
    );
    expect(pasteHtml).toContain("1x9K_q4mR8p");
    expect(pasteHtml).toContain("Attendance: Unknown (pasted Doc)");
  });

  it("F-181/c3 & F-183/c2: renders Outside attendees neutral badge, skip banner, and Auto-draft switch (off by default) with safeguard note", () => {
    expect(outsideAttendeesSummary(sampleDetail.participants)).toBe("1 external guest, 1 phone caller");

    const bannerHtml = renderToStaticMarkup(
      <OutsideAttendeesBanner participants={sampleDetail.participants} autoRefineSkipped />,
    );
    expect(bannerHtml).toContain("outside-attendees-banner");
    expect(bannerHtml).toContain("1 external guest, 1 phone caller");
    expect(bannerHtml).toContain("auto-drafting was paused");
    // Must stay neutral, never amber
    expect(bannerHtml).not.toContain("border-amber");

    const autoDraftHtml = renderToStaticMarkup(
      <AutoDraftSettingsSection
        enabled={false}
        defaultBoardId={board1Id}
        refineProfileId={profile1Id}
        boards={[{ id: board1Id, name: "Calculator", key: "CALC" }]}
        profiles={[{ profileId: profile1Id, name: "Refine", builtIn: true }]}
        projectAdmin
        saving={false}
        savedNotice={false}
        error={null}
        onChange={noop}
      />,
    );
    expect(autoDraftHtml).toContain("Off by default.");
    expect(autoDraftHtml).toContain("auto-draft-outside-safeguard");
    expect(autoDraftHtml).toContain("Skipped on Outside attendees.");
  });

  it("F-182/c2 & F-182/c6: filters meetings, displays 30d snapshot badge, linked tickets/tasks, attendees, folded Details, and Memory separation", () => {
    const all = [noteInternal, noteOutside, notePast30d];
    expect(isPast30Days(notePast30d.meetingStartedAt, NOW)).toBe(true);
    expect(isPast30Days(noteInternal.meetingStartedAt, NOW)).toBe(false);
    expect(filterMeetingItems(all, "outside_attendees").map((n) => n.id)).toEqual([noteOutsideId]);
    expect(filterMeetingItems(all, "transcript").map((n) => n.id)).toEqual([noteOldId]);

    const sourceMap = new Map<string, string>([[sourceFolderId, "Drive folder · Calculator Meet Notes"]]);
    const listHtml = renderToStaticMarkup(
      <MeetingsListContent
        projectId={projectId}
        projectName="calculator"
        notes={all}
        total={all.length}
        sourcesCount={2}
        sourceLabelById={sourceMap}
        search=""
        onSearchChange={noop}
        filter="all"
        onFilterChange={noop}
        selectedId={noteInternalId}
        onSelect={noop}
        onOpenImport={noop}
        loading={false}
        error={null}
        now={NOW}
      />,
    );
    expect(listHtml).toContain("Q1 Checkout &amp; Rounding Kickoff");
    expect(listHtml).toContain("Globex Billing Handoff");
    expect(listHtml).toContain("outside-attendees-badge");
    expect(listHtml).toContain("snapshot-preserved-badge");
    expect(listHtml).toContain("CALC-204");
    expect(listHtml).toContain("meetings-memory-separation-note");

    const emptyHtml = renderToStaticMarkup(
      <MeetingsEmptyState projectId={projectId} projectName="calculator" onOpenImport={noop} />,
    );
    expect(emptyHtml).toContain("No meeting notes in calculator yet");
    expect(emptyHtml).toContain(`/projects/${projectId}/settings/meetings`);

    const sidebarHtml = renderToStaticMarkup(
      <MeetingDetailSidebar
        note={sampleDetail}
        projectId={projectId}
        attachableTickets={[]}
        attachableTasks={[]}
        onAttachTicket={noop}
        onDetachTicket={noop}
        onAttachTask={noop}
        onDetachTask={noop}
        busyLink={false}
      />,
    );
    expect(sidebarHtml).toContain("PROJ-14");
    expect(sidebarHtml).toContain("CALC-204");
    expect(sidebarHtml).toContain("PROJ-19");
    expect(sidebarHtml).toContain("jordan@globex.io");
    expect(sidebarHtml).toContain("+1 (415) •••-0192");
    expect(sidebarHtml).toContain("Refine draft waiting");
    expect(sidebarHtml).toContain(t("meetings.detail.detailsSummary"));

    const transcriptHtml = renderToStaticMarkup(
      <TranscriptSection available markdown={sampleDetail.transcript.markdown} past30Days />,
    );
    expect(transcriptHtml).toContain("30-day Meet record expired · Snapshot preserved");
    expect(transcriptHtml).toContain("Alex Kim:");
  });

  it("F-183/c1: shows Draft tickets action, Propose memory only on Aligned decisions, Next steps @Person chips, and zero third-party image URLs", () => {
    const previewHtml = renderToStaticMarkup(
      <MeetingPreviewPanel
        note={noteInternal}
        projectId={projectId}
        projectName="calculator"
        sourceLabelById={new Map()}
        startingRefine={false}
        onStartRefine={noop}
      />,
    );
    expect(previewHtml).toContain('data-action="preview-draft-tickets"');
    expect(previewHtml).toContain(t("meetings.detail.draftTickets"));
    expect(previewHtml).toContain(`/projects/${projectId}/meetings/${noteInternalId}`);

    const decisionsHtml = renderToStaticMarkup(
      <DecisionsSection
        projectId={projectId}
        decisions={sampleDetail.decisions}
        proposedIndices={new Set([1])}
        proposingIndex={null}
        proposeError={null}
        onProposeMemory={noop}
      />,
    );
    // Decision 0 is Aligned & not yet proposed -> Propose memory button
    expect(decisionsHtml).toContain('data-action="propose-memory"');
    expect(decisionsHtml).toContain('data-decision-index="0"');
    // Decision 1 is Aligned & already proposed -> Proposed link
    expect(decisionsHtml).toContain("decision-proposed-1");
    // Decision 2 is Needs further discussions -> no Propose memory button for index 2
    expect(decisionsHtml).not.toContain('data-decision-index="2"');

    const nextStepsHtml = renderToStaticMarkup(<NextStepsSection actionItems={sampleDetail.actionItems} />);
    expect(nextStepsHtml).toContain("Ana Ruiz");
    expect(nextStepsHtml).toContain("ana@acme.dev");
    expect(nextStepsHtml).toContain("Sam Rivera");
    expect(nextStepsHtml).toContain("sam@acme.dev");

    // Local inline SVGs only — zero external image URLs
    const marksHtml = renderToStaticMarkup(
      <div>
        <GoogleMeetMark />
        <GoogleDocsMark />
        <GoogleDriveMark />
      </div>,
    );
    expect(marksHtml).toContain('data-meeting-mark="google-meet"');
    expect(marksHtml).toContain('data-meeting-mark="google-docs"');
    expect(marksHtml).toContain('data-meeting-mark="google-drive"');
    expect(marksHtml).not.toContain("<img");
    expect(marksHtml).not.toContain("http://");
    expect(marksHtml).not.toContain("https://");
  });
});
