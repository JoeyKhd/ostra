import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { automationIdSchema, boardIdSchema, connectionIdSchema, projectIdSchema, taskIdSchema, ticketIdSchema } from "@ostra/protocol";

import { outsideAuthorOf, StartedInLinear, starterName } from "@/components/approvals/approval-block";
import type { WaitingTask } from "@/components/approvals/approval-block";
import { AuthorsChoice } from "@/components/automations/automation-editor";
import { conditionsOf, filterOf, newDraft, settingsOf } from "@/components/automations/automation-draft";
import { subTicketWords, ticketTracker } from "@/components/trackers/ticket-tracker-words";
import { t } from "@/lib/messages";

import { BulkOutsideLine } from "./bulk-start";
import { TicketPanel, TicketRow } from "./inbox-view";
import type { StartFormProps } from "./inbox-view";
import { isOutside, outsideCount, priorityText } from "./inbox-words";
import type { InboxDetail, InboxSource, InboxTicket } from "./inbox-words";

// Milestone 13, ticket 10 (F-154/c8's panel part, and c10's ticket words): GitHub issues in the
// Inbox, the Outside mark, the start's lines for an outside author, and an automation's Authors.

const now = Date.UTC(2026, 11, 10, 12);
const esc = (text: string): string => text.replaceAll("'", "&#x27;");
const plain = (html: string): string => html.replace(/<[^>]+>/g, "");

const connection = { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c3"), kind: "github_issues" as const, name: "Acme Issues" };
const board: InboxTicket["board"] = { id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b3"), name: "acme/calculator", key: "acme/calculator", connection, paused: false, visibility: "public", labelFilter: "ostra", statusSource: null };

const issue = (n: number, over: Partial<InboxTicket> = {}): InboxTicket => ({
  id: ticketIdSchema.parse(`01900000-0000-7000-8000-${String(n).padStart(12, "0")}`),
  key: `acme/calculator#${String(n)}`,
  title: "Add a keyboard shortcut to clear the history",
  url: `https://github.com/acme/calculator/issues/${String(n)}`,
  board,
  author: { name: "octo-reader", outside: true },
  status: { id: "open", name: "Open", category: "open" },
  type: null,
  priority: null,
  labels: ["enhancement"],
  assignee: null,
  assignees: [],
  fields: [],
  projectFields: [],
  updatedAt: now - 5 * 60_000,
  task: null,
  subIssues: 0,
  codeStart: { tasks: 1, overLimit: false },
  ...over,
});

const source: InboxSource = {
  boards: [{ ...board, lastPolledAt: now - 8000 }],
  connections: [{ id: connection.id, kind: "github_issues", name: "Acme Issues", state: "active", mode: "webhooks" }],
  connected: true,
  pollSeconds: 60,
  cacheUpdatedAt: now - 8000,
  stale: false,
};

const detailOf = (ticket: InboxTicket): InboxDetail => ({ ...ticket, description: "Pressing Escape should clear it.", parentKey: null, imageCount: 0, driver: null, allFields: [], meetingNotes: [], source });
const start: StartFormProps = { detail: detailOf(issue(57)), repos: [], profile: "OpenCode", runOn: "alex-mbp", onStart: () => undefined, starting: false, error: null };
const panel = (detail: InboxDetail) => renderToStaticMarkup(<TicketPanel detail={detail} several={false} now={now} start={{ ...start, detail }} />);
const row = (ticket: InboxTicket) => renderToStaticMarkup(<TicketRow ticket={ticket} several={false} selected={false} onSelect={() => undefined} now={now} />);

describe("GitHub issues in the Inbox (inbox-github)", () => {
  it("F-154/c10: a row shows GitHub's mark and owner/repo#N, and a parent counts its sub-issues in GitHub's word", () => {
    const html = row(issue(57, { author: { name: "dana", outside: false }, subIssues: 3 }));
    expect(html).toContain('data-tracker-mark="github_issues"');
    expect(html).toContain("acme/calculator#57");
    expect(html).toContain("3 sub-issues");
    // GitHub has no priority: the row says nothing of one.
    expect(html).not.toContain(`title="${priorityText(null)}"`);
    expect(subTicketWords("github_issues").count(1)).toBe("1 sub-issue");
    expect(ticketTracker("github_issues").name).toBe("GitHub Issues");
  });

  it("F-154/c8: an issue opened by someone outside its repo carries the Outside mark, with the repo in its tooltip; one from inside doesn't", () => {
    const outside = row(issue(57));
    expect(outside).toContain('data-testid="outside-chip"');
    expect(outside).toContain(t("inbox.panel.outside"));
    expect(outside).toContain(`title="${t("inbox.panel.outsideTip", { repo: "acme/calculator" })}"`);
    expect(row(issue(39, { author: { name: "dana", outside: false } }))).not.toContain("outside-chip");
    expect(row(issue(40, { author: null }))).not.toContain("outside-chip");
    expect(isOutside(issue(57))).toBe(true);
  });

  it("F-154/c8: the panel names the author with the mark, and the start says the text came from outside the repo", () => {
    const html = panel(detailOf(issue(57)));
    expect(html).toContain(t("inbox.panel.author"));
    expect(html).toContain("octo-reader");
    expect(html).toContain('data-testid="outside-line"');
    const line = plain(html.slice(html.indexOf('data-testid="outside-line"')));
    expect(line).toContain(esc(t("inbox.panel.outsideLead")));
    expect(line).toContain(esc(t("inbox.panel.outsideLine", { lead: t("inbox.panel.outsideLead"), name: "octo-reader", repo: "acme/calculator" })));
    // A member's issue, or one on a tracker that doesn't say, has no such line.
    expect(panel(detailOf(issue(39, { author: { name: "dana", outside: false } })))).not.toContain("outside-line");
    expect(panel(detailOf(issue(40, { author: null })))).not.toContain("outside-line");
  });

  it("F-154/c8: bulk start counts the outsiders' issues once, in one line, and says nothing when there are none", () => {
    const ticked = [issue(57), issue(64), issue(39, { author: { name: "dana", outside: false } })];
    expect(outsideCount(ticked)).toBe(2);
    const html = renderToStaticMarkup(<BulkOutsideLine tickets={ticked} />);
    expect(html).toContain('data-testid="bulk-outside"');
    expect(plain(html)).toContain(`${t("bulkStart.outside.other", { n: 2 })} ${t("bulkStart.outsideNote")}`);
    expect(renderToStaticMarkup(<BulkOutsideLine tickets={[issue(39, { author: { name: "dana", outside: false } })]} />)).toBe("");
  });
});

describe("an outside task from a GitHub issue (needs approval)", () => {
  const issue64 = { id: ticketIdSchema.parse("01900000-0000-7000-8000-000000000064"), key: "acme/calculator#64", title: "History list is hard to read in the dark theme", url: "https://github.com/acme/calculator/issues/64", tracker: "github_issues" as const, author: { name: "octo-reader", outside: true } };
  const waiting = (over: Partial<WaitingTask> = {}): WaitingTask => ({
    taskId: taskIdSchema.parse("01900000-0000-7000-9000-000000000064"),
    shortId: "00000064",
    title: "History list is hard to read in the dark theme",
    kind: "code",
    createdAt: now - 2 * 3_600_000,
    project: { id: projectIdSchema.parse("01900000-0000-7000-8000-000000000010"), name: "calculator" },
    startedBy: { kind: "automation", automationId: automationIdSchema.parse("01900000-0000-7000-8000-0000000000a1"), name: "Fix design bugs" },
    ticket: issue64,
    profile: null,
    pools: ["default"],
    poolOnly: true,
    ...over,
  });

  it("F-154/c8: an automation's task from an outsider's issue names the outsider, not the rule, and says it was opened on GitHub", () => {
    const task = waiting();
    expect(outsideAuthorOf(task)).toBe("octo-reader");
    expect(starterName(task)).toBe("octo-reader");
    const line = renderToStaticMarkup(<StartedInLinear task={task} />);
    expect(line).toContain('data-testid="started-on-github"');
    expect(line).toContain(t("approvals.startedByGitHub", { name: "octo-reader", automation: "Fix design bugs" }));
    // A rule's own approval, from a member's issue, stays the rule's.
    const member = waiting({ ticket: { ...issue64, author: { name: "dana", outside: false } } });
    expect(outsideAuthorOf(member)).toBeNull();
    expect(starterName(member)).toBe(t("approvals.byRule", { name: "Fix design bugs" }));
    expect(renderToStaticMarkup(<StartedInLinear task={member} />)).toBe("");
  });
});

describe("an automation's Authors on a GitHub board", () => {
  const bug = conditionsOf({ labels: { mode: "any", names: ["bug"] }, excludeLabels: [], status: null, assignees: [], boardIds: [], trackerProjectIds: [] });

  it("F-154/c8: people with access by default, left out of the filter, and Anyone saved as its authors, on a rule and a schedule", () => {
    const rule = { ...newDraft("match", true), name: "Fix design bugs", conditions: bug };
    expect(rule.authors).toBe("with-access");
    expect(filterOf(rule.conditions, rule.authors)).not.toHaveProperty("authors");
    const saved = settingsOf({ ...rule, authors: "anyone" });
    expect(saved.ok && saved.settings.kind === "intake_rule" && saved.settings.filter.authors).toBe("anyone");
    const schedule = settingsOf({ ...newDraft("schedule", true), name: "Weekly bugs", conditions: bug, authors: "anyone" });
    expect(schedule.ok && schedule.settings.kind === "schedule" && schedule.settings.does.kind === "filter" && schedule.settings.does.filter.authors).toBe("anyone");
  });

  it("F-154/c8: the choice reads People with access to the repo or Anyone, with what Anyone also takes", () => {
    const html = renderToStaticMarkup(<AuthorsChoice value="with-access" disabled={false} onChange={() => undefined} />);
    expect(html).toContain(t("automations.editor.authors.label"));
    expect(html).toContain(t("automations.editor.authors.withAccess"));
    expect(html).toContain(t("automations.editor.authors.anyone"));
    expect(html).toMatch(/data-state="on"[^>]*>People with access to the repo/);
    expect(plain(html)).toContain(t("automations.editor.authors.help", { anyone: t("automations.editor.authors.anyone") }));
  });
});
