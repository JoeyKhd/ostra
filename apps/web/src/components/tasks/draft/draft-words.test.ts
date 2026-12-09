import { memberIdSchema, ticketKeySchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { subTicketWords, ticketTracker } from "@/components/trackers/ticket-tracker-words";

import { draftTracker, footnote, lineCount, markItems, moveItem, onTrackerRows, partlyAppliedText, shownChips, siblingUrl, versionChip } from "./draft-words";

// F-099 (ticket 34): the refine draft's pure parts. Whose words each item is decides the "edited by
// you · the agent's: …" lines, the footnote names what "Update ticket" writes, and the On <tracker>
// rows follow what core wrote. The words name the ticket's own tracker, Linear or Jira (F-152/c4).

const linear = ticketTracker("linear");
const jira = ticketTracker("jira");

describe("the refine draft's words (F-099, ticket 34)", () => {
  it("F-099/c6: marks an edited item with the agent's words, an added one, and the agent's removed ones, whatever moved", () => {
    const agent = ["The footer shows the version", "GET /version returns the version", "The About dialog shows it"];
    const { marks, removed } = markItems(["The footer shows the version", "GET /version returns the version and the SHA", "The About dialog shows it"], agent);
    expect(marks).toEqual([{ kind: "same" }, { kind: "edited", agent: "GET /version returns the version" }, { kind: "same" }]);
    expect(removed).toEqual([]);

    // Moved, one removed, one added.
    const second = markItems(["The About dialog shows it", "A new one"], agent);
    expect(second.marks).toEqual([{ kind: "same" }, { kind: "edited", agent: "GET /version returns the version" }]);
    expect(second.removed).toEqual([{ index: 0, text: "The footer shows the version" }]);
    expect(markItems(["a", "b", "c"], ["a"]).marks).toEqual([{ kind: "same" }, { kind: "added" }, { kind: "added" }]);
    // No agent version: nothing is marked.
    expect(markItems(["a"], null)).toEqual({ marks: [{ kind: "same" }], removed: [] });
  });

  it("F-099: names each version by who made it, and the applied one as applied", () => {
    const base = { version: 3, appliedAt: null };
    expect(versionChip({ ...base, version: 1, source: "agent", editedBy: null }, "m1")).toBe("v1 · agent");
    expect(versionChip({ ...base, source: "member", editedBy: { memberId: memberIdSchema.parse("m1"), name: "Alex Kim" } }, "m1")).toBe("v3 · your edit");
    expect(versionChip({ ...base, source: "member", editedBy: { memberId: memberIdSchema.parse("m2"), name: "Sam Rivera" } }, "m1")).toBe("v3 · Sam Rivera");
    expect(versionChip({ ...base, appliedAt: 1, source: "member", editedBy: { memberId: memberIdSchema.parse("m1"), name: "Alex Kim" } }, "m1")).toBe("v3 · applied");
    expect(shownChips([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3, 4, 5], more: [] });
    expect(shownChips([1, 2, 3, 4, 5, 6, 7])).toEqual({ shown: [4, 5, 6, 7], more: [1, 2, 3] });
  });

  it("F-099: the footnote names the version, the ticket, the sub-issues and the ready status", () => {
    expect(footnote({ version: 3, ticketKey: "CALC-180", boardName: "Calculator", subTickets: 2, subIssues: true, readyStatus: "Todo", tracker: linear })).toBe(
      "Update ticket writes version 3 to CALC-180 on Linear and creates 2 sub-issues. Mark ready moves it to Todo.",
    );
    expect(footnote({ version: 1, ticketKey: "CALC-180", boardName: null, subTickets: 1, subIssues: false, readyStatus: null, tracker: linear })).toBe(
      "Update ticket writes version 1 to CALC-180 on Linear and creates 1 linked ticket.",
    );
    expect(footnote({ version: 2, ticketKey: "CALC-180", boardName: null, subTickets: 0, subIssues: true, readyStatus: null, tracker: linear })).toBe("Update ticket writes version 2 to CALC-180 on Linear.");
    expect(footnote({ version: 2, ticketKey: null, boardName: "Calculator", subTickets: 2, subIssues: true, readyStatus: null, tracker: linear })).toBe(
      "Create ticket makes a new ticket on Calculator from version 2, with 2 sub-issues.",
    );
  });

  it("F-099: the On <tracker> rows are pending until core wrote the version, and the move follows its write", () => {
    const applied = { appliedAt: 1, images: [{ attachedAt: null }], subTickets: 2, createdTicket: false, sub: linear.sub };
    expect(onTrackerRows({ ...applied, written: null, move: null }).map((row) => [row.label, row.state])).toEqual([
      ["Updated the description", "pending"],
      ["Attached 1 image", "pending"],
      ["Created 2 sub-issues", "pending"],
    ]);
    const written = onTrackerRows({ ...applied, images: [{ attachedAt: 2 }], written: { ticketKey: ticketKeySchema.parse("CALC-180"), subTickets: [ticketKeySchema.parse("CALC-181"), ticketKeySchema.parse("CALC-182")] }, move: { state: "failed", status: "Todo" } });
    expect(written.map((row) => [row.label, row.state])).toEqual([
      ["Updated the description", "done"],
      ["Attached 1 image", "done"],
      ["Created 2 sub-issues", "done"],
      ["Moved to Todo", "failed"],
    ]);
    expect(onTrackerRows({ appliedAt: null, written: null, images: [], subTickets: 0, createdTicket: false, move: null, sub: linear.sub })).toEqual([]);
  });

  it("F-099/c6: a write that stopped partway shows its part failed, the parts before it done, and the partly-applied line", () => {
    const applied = { appliedAt: 1, images: [{ attachedAt: 2 }], subTickets: 2, createdTicket: false, written: null, move: null, sub: linear.sub };
    expect(onTrackerRows({ ...applied, failed: "sub_tickets" }).map((row) => [row.id, row.state])).toEqual([
      ["description", "done"],
      ["images", "done"],
      ["sub-issues", "failed"],
    ]);
    expect(onTrackerRows({ ...applied, images: [{ attachedAt: null }], failed: "images" }).map((row) => [row.id, row.state])).toEqual([
      ["description", "pending"],
      ["images", "failed"],
      ["sub-issues", "pending"],
    ]);
    expect(onTrackerRows({ ...applied, failed: "description" }).map((row) => row.state)).toEqual(["failed", "done", "pending"]);
    expect(partlyAppliedText(3, "CALC-180", "images", linear.sub)).toBe("Version 3 is partly on CALC-180: the image wasn't attached.");
    expect(partlyAppliedText(3, "CALC-180", "sub_tickets", linear.sub)).toBe("Version 3 is partly on CALC-180: the sub-issues weren't all created.");
  });

  it("F-152/c4: a Jira ticket's draft is written to Jira, not Linear: the footnote and the tracker the words name", () => {
    expect(footnote({ version: 2, ticketKey: "OJ-7", boardName: "Ops", subTickets: 2, subIssues: true, readyStatus: "Ready", tracker: jira })).toBe(
      "Update ticket writes version 2 to OJ-7 on Jira and creates 2 sub-tasks. Mark ready moves it to Ready.",
    );
    // The ticket's own tracker first; a prompt refine task's, from the project's boards; else the tracker.
    expect(draftTracker("jira", ["linear"]).name).toBe("Jira");
    expect(draftTracker("linear", []).name).toBe("Linear");
    expect(draftTracker(null, ["jira", "jira"]).name).toBe("Jira");
    expect(draftTracker(null, ["linear", "jira"]).name).toBe("the tracker");
    expect(draftTracker(null, []).name).toBe("the tracker");
    // A sub-issue's link sits beside its parent's, on Jira's `/browse/` as on Linear's `/issue/`.
    expect(siblingUrl({ key: "OJ-7", url: "https://acme.atlassian.net/browse/OJ-7" }, "OJ-8")).toBe("https://acme.atlassian.net/browse/OJ-8");
  });

  it("F-008/c6: a Jira ticket's draft counts its sub-tasks where a Linear one counts sub-issues, and ostra's sub-tickets where the tracker isn't known", () => {
    const applied = { appliedAt: 1, images: [], subTickets: 2, createdTicket: false, written: null, move: null };
    expect(onTrackerRows({ ...applied, sub: jira.sub }).map((row) => row.label)).toEqual(["Updated the description", "Created 2 sub-tasks"]);
    expect(onTrackerRows({ ...applied, sub: linear.sub }).map((row) => row.label)).toEqual(["Updated the description", "Created 2 sub-issues"]);
    expect(partlyAppliedText(3, "OJ-7", "sub_tickets", jira.sub)).toBe("Version 3 is partly on OJ-7: the sub-tasks weren't all created.");
    expect(footnote({ version: 1, ticketKey: null, boardName: "Ops", subTickets: 1, subIssues: true, readyStatus: null, tracker: draftTracker(null, ["jira"]) })).toBe(
      "Create ticket makes a new ticket on Ops from version 1, with 1 sub-task.",
    );
    expect(footnote({ version: 1, ticketKey: null, boardName: "Ops", subTickets: 2, subIssues: true, readyStatus: null, tracker: draftTracker(null, ["linear", "jira"]) })).toBe(
      "Create ticket makes a new ticket on Ops from version 1, with 2 sub-tickets.",
    );
    expect(subTicketWords("jira").title).toBe("Sub-tasks");
    expect(subTicketWords("linear").one).toBe("sub-issue");
  });

  it("moves an item up and down, and not past an end; counts a sub-ticket's lines; finds a sub-issue's address", () => {
    expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(lineCount("one\ntwo\nthree\n")).toBe(3);
    expect(lineCount("  ")).toBe(0);
    expect(siblingUrl({ key: "OST-1", url: "https://linear.app/ostra-test/issue/OST-1/the-title" }, "OST-2")).toBe("https://linear.app/ostra-test/issue/OST-2");
    expect(siblingUrl({ key: "OST-1", url: "https://tracker.example/x" }, "OST-2")).toBeNull();
  });
});
