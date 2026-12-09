import { plural, t } from "@/lib/messages";

import { trackerName } from "./tracker-mark";
import type { TrackerKind } from "./tracker-words";

// A ticket's tracker in the words of the pages that show the ticket (F-152/c4; ticket-chips.md;
// m11 spec, "Capabilities": the panel takes its words, never its capabilities, from a connection's
// kind): its name, and its own word for a ticket's children: Jira's sub-tasks, Linear's
// sub-issues. Where the page can't tell the tracker, `the tracker` and ostra's own sub-tickets.

/** A tracker's word for a ticket's children. */
export type SubTicketWords = {
  /** `sub-task`, in running text. */
  readonly one: string;
  /** `sub-tasks`. */
  readonly other: string;
  /** `Sub-tasks`: a heading, a group's title, a row's label. */
  readonly title: string;
  /** `1 sub-task`, `2 sub-tasks`. */
  readonly count: (n: number) => string;
};

export const subTicketWords = (kind: TrackerKind | null): SubTicketWords => {
  switch (kind) {
    case "jira":
      return {
        one: t("subTicketWords.jira.one"),
        other: t("subTicketWords.jira.other"),
        title: t("taskPage.subTasks"),
        count: (n) => plural(n, "inbox.subTasks.one", "inbox.subTasks.other"),
      };
    // GitHub says sub-issues too.
    case "linear":
    case "github_issues":
      return {
        one: t("subTicketWords.linear.one"),
        other: t("subTicketWords.linear.other"),
        title: t("taskPage.subIssues"),
        count: (n) => plural(n, "bulkStart.subIssueChip.one", "bulkStart.subIssueChip.other"),
      };
    case null:
      return {
        one: t("subTicketWords.unknown.one"),
        other: t("subTicketWords.unknown.other"),
        title: t("draft.subTickets"),
        count: (n) => plural(n, "task.result.subTickets.one", "task.result.subTickets.other"),
      };
    default:
      return kind satisfies never;
  }
};

/** A ticket's tracker, as the pages that show the ticket name it: `Jira` and its sub-tasks. */
export type TicketTracker = { readonly name: string; readonly sub: SubTicketWords };

export const ticketTracker = (kind: TrackerKind | null): TicketTracker => ({
  name: kind === null ? t("inbox.panel.theTracker") : trackerName[kind],
  sub: subTicketWords(kind),
});
