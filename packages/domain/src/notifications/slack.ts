import type { ApprovalSubject } from "@ostra/protocol";

import { cut, hostOf, oneLine } from "./email-parts.ts";
import { ONE_LINE_MAX_CHARS } from "./email.ts";
import type { MomentDetail } from "./email.ts";
import { momentHeading, teamMomentHeading } from "./moments.ts";

// One-way Slack notification DMs (F-057, ADR 0050, ADR 0078 Q401; slack-thread-cards.md):
// strictly metadata-only plain text (`mrkdwn: false`, no link or media unfurls). Carries the
// heading, organization, project, task title & key, one safe summary line and the panel URL —
// never ticket bodies, diffs, logs, plans, questions' text or raw commands.

export type SlackDmState =
  | { readonly kind: "open" }
  | {
      readonly kind: "answered" | "dismissed";
      /** The resolving member's display name, or `null` when resolved by ostra/system. */
      readonly byName: string | null;
      /** Optional wall-clock `HH:MM` label (e.g. `14:07`), matching `slack-thread-cards.md`. */
      readonly atTime?: string | null;
    };

export type SlackDmInput = {
  readonly detail: MomentDetail;
  readonly organizationName: string;
  /** The project's name; `null` for a test DM. */
  readonly projectName: string | null;
  /** The task: its title, its ticket's key or `null`, and its panel page URL. `null` for a test DM. */
  readonly task: { readonly title: string; readonly key: string | null; readonly url: string } | null;
  /** `OSTRA_PUBLIC_URL`, without a trailing slash. */
  readonly publicUrl: string;
  /** Where the moment stands: `open` by default, or `answered`/`dismissed` when editing in place. */
  readonly state?: SlackDmState;
};

/** What `renderSlackDm` returns: plain text with Slack formatting and unfurling unconditionally off. */
export type RenderedSlackDm = {
  readonly text: string;
  readonly mrkdwn: false;
  readonly unfurlLinks: false;
  readonly unfurlMedia: false;
};

const approvalKindLine = (subject: ApprovalSubject): string => {
  switch (subject.kind) {
    case "path":
      return "Approval requested: edit a file.";
    case "command":
      // Q401 / ADR 0050: never put raw command text in a one-way F-057 DM.
      return "Approval requested: run a command.";
    case "url":
      return `Approval requested: reach ${cut(hostOf(subject.value), 80)}.`;
    case "tool":
      return "Approval requested: use a tool.";
    default:
      return subject.kind satisfies never;
  }
};

const momentWords = (detail: MomentDetail): { readonly heading: string; readonly line: string } => {
  switch (detail.kind) {
    case "approval":
      return { heading: momentHeading.approval, line: approvalKindLine(detail.subject) };
    case "question":
      return { heading: momentHeading.question, line: `Asked at ${oneLine(detail.askedAt)} — waits until answered.` };
    case "plan":
      return {
        heading: momentHeading.plan,
        line: `Plan proposed (${String(detail.steps)} step${detail.steps === 1 ? "" : "s"}).`,
      };
    case "pr_ready":
      return {
        heading: momentHeading.pr_ready,
        line: `${String(detail.pullRequests)} pull request${detail.pullRequests === 1 ? "" : "s"} ready for review.`,
      };
    case "no_changes":
      return { heading: momentHeading.no_changes, line: "The agent ended without changes." };
    case "stalled":
      return { heading: momentHeading.stalled, line: `No progress for ${String(detail.minutes)} minutes.` };
    case "spend_cap":
      return { heading: momentHeading.spend_cap, line: `Reached the task's spend cap (${oneLine(detail.spent)}).` };
    case "crashed":
      return { heading: momentHeading.crashed, line: "The agent stopped unexpectedly; its work so far was saved." };
    case "setup_failed":
      return { heading: momentHeading.setup_failed, line: "The environment's setup script failed." };
    case "ticket_closed":
      return { heading: momentHeading.ticket_closed, line: `Ticket status changed to ${cut(detail.status, 60)}.` };
    case "draft_ready":
      return {
        heading: teamMomentHeading.draft_ready,
        line: `${String(detail.acceptanceCriteria)} acceptance criteri${detail.acceptanceCriteria === 1 ? "on" : "a"}, ${String(detail.subTickets)} sub-ticket${detail.subTickets === 1 ? "" : "s"}.`,
      };
    case "review_requested":
      return {
        heading: teamMomentHeading.review_requested,
        line: `${String(detail.pullRequests)} pull request${detail.pullRequests === 1 ? "" : "s"} passed checks and waits for your review.`,
      };
    case "task_approval":
      return {
        heading: teamMomentHeading.task_approval,
        line: `Started from outside by ${cut(oneLine(detail.startedBy), 80)}; waits for approval.`,
      };
    case "round_cap":
      return {
        heading: teamMomentHeading.round_cap,
        line: `${String(detail.turns)} automatic turn${detail.turns === 1 ? "" : "s"} since a person last acted.`,
      };
    case "automation_paused":
      return {
        heading: teamMomentHeading.automation_paused,
        line: `Paused after ${String(detail.starts)} starts this hour.`,
      };
    case "test":
      return { heading: "Slack notifications work", line: "This is a test message from ostra. Nothing needs you." };
    default:
      return detail satisfies never;
  }
};

const resolvedLine = (state: Extract<SlackDmState, { readonly kind: "answered" | "dismissed" }>): string => {
  const verb = state.kind === "answered" ? "Answered" : "Dismissed";
  const by = state.byName === null ? null : cut(oneLine(state.byName), 80);
  const at = state.atTime === undefined || state.atTime === null || oneLine(state.atTime) === "" ? null : oneLine(state.atTime);
  if (by === null) {
    return at === null ? `${verb}.` : `${verb} at ${at}.`;
  }
  return at === null ? `${verb} by ${by}.` : `${verb} by ${by} at ${at}.`;
};

/**
 * Renders one F-057 notification DM (ADR 0050, ADR 0078 Q401). Plain text only (`mrkdwn: false`),
 * unfurls disabled, carrying only the heading, organization, project, task title & key, one safe
 * line, and the panel URL — never ticket bodies, diffs, logs, plans or raw commands.
 */
export const renderSlackDm = (input: SlackDmInput): RenderedSlackDm => {
  const w = momentWords(input.detail);
  const publicUrl = input.publicUrl.replace(/\/+$/, "");
  const organization = cut(oneLine(input.organizationName), 100);
  const project = input.projectName === null ? null : cut(oneLine(input.projectName), 100);
  const key = input.task?.key === null || input.task?.key === undefined ? null : cut(oneLine(input.task.key), 40);
  const title = input.task === null ? null : cut(oneLine(input.task.title), 160);
  const link = input.task?.url ?? publicUrl;

  const contextParts = [organization, project, key].filter((part): part is string => part !== null && part !== "");
  const headerLine = contextParts.length === 0 ? w.heading : `${w.heading} · ${contextParts.join(" · ")}`;
  const taskLine = title === null || title === "" ? null : title;
  const detailLine =
    input.state !== undefined && input.state.kind !== "open"
      ? resolvedLine(input.state)
      : cut(oneLine(w.line), ONE_LINE_MAX_CHARS);

  const lines = [headerLine, taskLine, detailLine, `Open in ostra: ${link}`].filter((part): part is string => part !== null && part !== "");

  return {
    text: lines.join("\n"),
    mrkdwn: false,
    unfurlLinks: false,
    unfurlMedia: false,
  };
};
