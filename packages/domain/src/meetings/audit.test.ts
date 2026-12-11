import {
  boardIdSchema,
  libraryItemIdSchema,
  meetingNoteIdSchema,
  meetingSourceIdSchema,
  taskIdSchema,
  ticketIdSchema,
} from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { auditActions, isAuditAction, meetingAuditActions } from "../audit/actions.ts";
import type { EntityId } from "../ports.ts";
import {
  meetingAutoRefineSkippedAuditData,
  meetingDraftTicketsCreatedAuditData,
  meetingNoteImportedAuditData,
  meetingNoteLinkAuditData,
  meetingSourceAuditData,
  meetingSourcePollFailedAuditData,
  sanitizeMeetingAuditData,
} from "./audit.ts";

describe("meeting audit actions and payload sanitization (F-180/c7)", () => {
  it("F-180/c7: registers all meeting.* audit actions on existing AuditEntityKinds and accepts MeetingNoteId/MeetingSourceId as EntityId", () => {
    const expectedActions = [
      "meeting.source_added",
      "meeting.source_removed",
      "meeting.source_poll_failed",
      "meeting.note_imported",
      "meeting.note_linked",
      "meeting.note_unlinked",
      "meeting.auto_refine_skipped",
      "meeting.draft_tickets_created",
    ] as const;

    expect(Object.values(meetingAuditActions).sort()).toEqual([...expectedActions].sort());
    for (const action of expectedActions) {
      expect(isAuditAction(action)).toBe(true);
      expect(["project", "task"]).toContain(auditActions[action]);
    }

    // Type-level check: MeetingNoteId and MeetingSourceId are assignable to EntityId.
    const entityIds: readonly EntityId[] = [
      meetingNoteIdSchema.parse("mn-1"),
      meetingSourceIdSchema.parse("ms-1"),
    ];
    expect(entityIds).toHaveLength(2);
  });

  it("F-180/c7: strips titles, note bodies, transcripts, action items, and attendee emails from audit payloads, keeping only IDs, counts and codes", () => {
    const sanitized = sanitizeMeetingAuditData({
      meetingNoteId: "mn-1",
      sourceId: "ms-1",
      linkedTicketsCount: 2,
      errorCode: "forbidden_doc",
      // Sensitive / untrusted fields that must NEVER enter the audit log:
      title: "Confidential Board Call",
      quickNotesMarkdown: "Secret M&A details",
      fullNotesMarkdown: "Secret roadmap",
      transcript: "Ana said secret things",
      email: "ana@acme.example",
      assigneeEmail: "ben@acme.example",
      participants: [{ email: "guest@external.example" }],
      text: "Action item body",
    });

    expect(sanitized).toEqual({
      meetingNoteId: "mn-1",
      sourceId: "ms-1",
      linkedTicketsCount: 2,
      errorCode: "forbidden_doc",
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("Confidential");
    expect(serialized).not.toContain("Secret");
    expect(serialized).not.toContain("@acme.example");
    expect(serialized).not.toContain("@external.example");

    const sourceData = meetingSourceAuditData({
      sourceId: meetingSourceIdSchema.parse("ms-1"),
      sourceKind: "drive_folder",
      googleConnectionId: libraryItemIdSchema.parse("lib-google-1"),
    });
    expect(sourceData).toEqual({
      sourceId: "ms-1",
      sourceKind: "drive_folder",
      googleConnectionId: "lib-google-1",
    });

    expect(
      meetingSourcePollFailedAuditData({
        sourceId: meetingSourceIdSchema.parse("ms-1"),
        sourceKind: "meet_space",
        errorCode: "rate_limited",
        httpStatus: 429,
      }),
    ).toEqual({
      sourceId: "ms-1",
      sourceKind: "meet_space",
      errorCode: "rate_limited",
      httpStatus: 429,
    });

    expect(
      meetingNoteImportedAuditData({
        meetingNoteId: meetingNoteIdSchema.parse("mn-1"),
        sourceId: meetingSourceIdSchema.parse("ms-1"),
        noteSourceKind: "gemini_notes",
        attendanceTrust: "outside_attendees",
        linkedTicketsCount: 1,
        participantCount: 4,
        outsideAttendeeCount: 2,
        decisionCount: 3,
        actionItemCount: 2,
        hasTranscript: true,
        manual: false,
      }),
    ).toMatchObject({
      meetingNoteId: "mn-1",
      noteSourceKind: "gemini_notes",
      attendanceTrust: "outside_attendees",
      outsideAttendeeCount: 2,
    });

    expect(
      meetingNoteLinkAuditData({
        meetingNoteId: meetingNoteIdSchema.parse("mn-1"),
        ticketId: ticketIdSchema.parse("tkt-1"),
        linkSource: "auto",
      }),
    ).toEqual({
      meetingNoteId: "mn-1",
      ticketId: "tkt-1",
      linkSource: "auto",
    });

    expect(
      meetingAutoRefineSkippedAuditData({
        meetingNoteId: meetingNoteIdSchema.parse("mn-1"),
        attendanceTrust: "outside_attendees",
        reason: "outside-attendees",
      }),
    ).toEqual({
      meetingNoteId: "mn-1",
      attendanceTrust: "outside_attendees",
      reason: "outside-attendees",
    });

    expect(
      meetingDraftTicketsCreatedAuditData({
        meetingNoteId: meetingNoteIdSchema.parse("mn-1"),
        taskId: taskIdSchema.parse("task-1"),
        boardId: boardIdSchema.parse("board-1"),
        createdCount: 2,
        skippedCount: 1,
        failedCount: 0,
      }),
    ).toEqual({
      meetingNoteId: "mn-1",
      taskId: "task-1",
      boardId: "board-1",
      createdCount: 2,
      skippedCount: 1,
      failedCount: 0,
    });
  });
});
