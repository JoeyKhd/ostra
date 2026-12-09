import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { taskIdSchema } from "@ostra/protocol";

import type { Child } from "./parent-progress";
import { ticketTracker } from "@/components/trackers/ticket-tracker-words";

import { ElsewhereRow, nowText, parentKeyLine, refinedLine } from "./ticket-parent-view";

// Milestone 6's review follow-ups (ticket 41, F-077): the parent ticket's page against
// `ticket-parent.md`: where a child on no board of the project is, and the Refined row's line.

const child = (over: Partial<Child> = {}): Child => ({
  key: "OPS-12",
  title: "Rotate the keys",
  url: "https://linear.app/acme/issue/OPS-12",
  open: true,
  depth: 1,
  parentKey: "CALC-180",
  ticketId: null,
  place: "elsewhere",
  leaf: true,
  skipped: "not-on-a-board",
  task: null,
  elsewhere: { board: "Operations", project: "platform" },
  ...over,
});

const jira = ticketTracker("jira");
const linear = ticketTracker("linear");

const refineTask = { id: taskIdSchema.parse("01900000-0000-7000-9000-0000000000a1"), shortId: "000000a1", state: "done" as const };

describe("a parent ticket's page (ticket-parent.md)", () => {
  it("F-077/c2: a child on no board of the project names the board and project that have it, or says no project's board does", () => {
    const there = renderToStaticMarkup(<ElsewhereRow child={child()} />);
    expect(there).toContain("Board Operations");
    expect(there).toContain(`in <span class="font-mono">platform</span>`);
    expect(there).toContain("Open in the tracker");
    const nowhere = renderToStaticMarkup(<ElsewhereRow child={child({ elsewhere: null })} />);
    expect(nowhere).toContain("on no project&#x27;s board");
  });

  it("F-077/c2: the Refined row says the draft applied, by whom and when, with its sub-issues; else ready, or stopped", () => {
    const at = Date.UTC(2026, 10, 18, 9);
    expect(refinedLine({ ...refineTask, draft: { kind: "applied", version: 3, byName: "Alex Kim", at, subTickets: 2 } }, linear.sub)).toBe("Draft v3 applied by Alex Kim, 18 Nov · 2 sub-issues created");
    expect(refinedLine({ ...refineTask, draft: { kind: "applied", version: 1, byName: null, at, subTickets: 1 } }, linear.sub)).toBe("Draft v1 applied by someone, 18 Nov · 1 sub-issue created");
    expect(refinedLine({ ...refineTask, state: "needs_you", draft: { kind: "ready", version: 2 } }, linear.sub)).toBe("Draft ready, not applied yet");
    expect(refinedLine({ ...refineTask, state: "stopped", draft: null }, linear.sub)).toBe("Stopped");
    expect(refinedLine({ ...refineTask, state: "running", draft: null }, linear.sub)).toBeNull();
  });

  it("F-152/c4: the key line and a closed sub-issue name the parent's own tracker, Jira's as Linear's", () => {
    expect(parentKeyLine("OJ-4", jira)).toBe("OJ-4 · from Jira · parent ticket");
    expect(parentKeyLine("CALC-180", linear)).toBe("CALC-180 · from Linear · parent ticket");
    const closed = child({ key: "OJ-5", url: "https://acme.atlassian.net/browse/OJ-5", open: false, place: "board", elsewhere: null });
    expect(nowText(closed, false, jira)).toBe("Closed on Jira");
    expect(nowText(closed, false, ticketTracker(null))).toBe("Closed on the tracker");
  });

  it("F-008/c6: a Jira parent's page says sub-tasks where a Linear one's says sub-issues", () => {
    const at = Date.UTC(2026, 10, 18, 9);
    expect(refinedLine({ ...refineTask, draft: { kind: "applied", version: 2, byName: "Alex Kim", at, subTickets: 3 } }, jira.sub)).toBe("Draft v2 applied by Alex Kim, 18 Nov · 3 sub-tasks created");
    const nested = child({ key: "OJ-6", place: "board", elsewhere: null, leaf: false });
    expect(nowText(nested, false, jira)).toBe("Has sub-tasks of its own");
    expect(nowText(nested, false, linear)).toBe("Has sub-issues of its own");
  });
});
