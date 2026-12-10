import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { boardIdSchema, connectionIdSchema } from "@ostra/protocol";

import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";

import { RepoAttachForm, VisibilityTag, groupWord, pendingLine, pickedBoard } from "./attach-picker";
import { AttachedRows, BoardProperties, NextTask } from "./boards-view";
import type { AttachableConnection, BoardView, BoardsData, Mapping } from "./board-words";
import { GitHubAttachPanel } from "./github-board-panel";
import { GitHubMapping, githubNextLines, needsStepLabels } from "./github-mapping";

// Milestone 13, ticket 10 (F-154/c10; targets `boards-attach-repo`, `-menu` and
// `boards-github-mapping`, revised 2026-12-10 for product people): attaching a GitHub repo, with its
// visibility, the label filter and the public-repo line; and a repo board's mapping, with its step
// labels, Create step labels, Comments from anyone and the closing under Details.

const now = Date.UTC(2026, 11, 9, 14, 20);
const esc = (text: string): string => text.replaceAll("'", "&#x27;");
const text = (node: ReturnType<typeof tNodes>): string => renderToStaticMarkup(<>{node}</>).replace(/<[^>]+>/g, "");

const caps = {
  agentSessions: false,
  subIssues: true,
  statusGraph: false,
  webhooks: true,
  commentEdit: true,
  attachments: false,
  transitions: false,
  mentions: false,
  agentScopes: [],
  agentSessionLink: false,
  ticketFields: { acceptanceCriteria: false },
  ticketFiles: "none" as const,
  magicWords: true,
  richText: "markdown" as const,
  jqlFilter: false,
};

const connection = { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c3"), kind: "github_issues" as const, name: "Acme Issues", state: "active" as const, mode: "webhooks" as const, agentMode: false };

const status = (id: string, name: string, vendorType: string, category: "open" | "started" | "done" | "cancelled", position: number) => ({ id, name, vendorType, category, position });
const open = status("open", "Open", "state", "open", 0);
const progress = status("label:1", "ostra: in progress", "label", "started", 10);
const review = status("label:2", "ostra: in review", "label", "started", 11);
const bug = status("label:3", "bug", "label", "started", 12);
const completed = status("closed:completed", "Closed as completed", "state_reason", "done", 900);
const notPlanned = status("closed:not_planned", "Closed as not planned", "state_reason", "cancelled", 901);

const mapping: Mapping = { open: ["open"], started: "label:1", inReview: "label:2", done: "closed:completed", doneBy: "ostra", magicWord: "Closes", labelFilter: "ostra" };

const repoBoard: BoardView = {
  id: boardIdSchema.parse("01900000-0000-7000-8000-0000000000b3"),
  name: "calculator",
  key: "acme/calculator",
  externalId: "2001",
  connection,
  state: { state: "attached" },
  capabilities: caps,
  attachedAt: Date.UTC(2026, 11, 9),
  openTickets: 9,
  lastPolledAt: now - 60_000,
  lastEvent: { at: now - 40_000, type: "issues", ticketKey: null },
  integration: "unknown",
  mapping,
  statusGroups: [
    { category: "open", statuses: [open] },
    { category: "started", statuses: [progress, review, bug] },
    { category: "done", statuses: [completed] },
    { category: "cancelled", statuses: [notPlanned] },
  ],
  statusesError: null,
  missingStatuses: [],
  startFromLinear: false,
  ticketsForPromptTasks: false,
  visibility: "public",
  projectGrant: null,
};

const view: BoardsData = { connections: [{ id: connection.id, kind: "github_issues", name: "Acme Issues", state: "active" }], pollSeconds: 60, canEdit: true, boards: [repoBoard] };

const attachable: readonly AttachableConnection[] = [
  {
    id: connection.id,
    kind: "github_issues",
    name: "Acme Issues",
    state: "active",
    error: null,
    items: [
      { externalId: "2001", key: "acme/calculator", name: "calculator", attachedHere: false, alsoOn: [], visibility: "public" },
      { externalId: "2002", key: "acme/vault", name: "vault", attachedHere: false, alsoOn: [], visibility: "private" },
    ],
  },
  { id: connectionIdSchema.parse("01900000-0000-7000-8000-0000000000c4"), kind: "github_issues", name: "Globex Issues", state: "pending", error: null, items: [] },
];

const idle = { run: () => undefined, pending: false, error: null };
const mappingHtml = (board: BoardView, value: Mapping, canEdit = true) =>
  renderToStaticMarkup(<GitHubMapping board={board} mapping={value} canEdit={canEdit} onChange={() => undefined} createLabels={idle} />);

describe("a GitHub repo on a project's Boards", () => {
  it("F-154/c10: the attach picker lists a connection's repos with their visibility, and a pending connection's plain line", () => {
    // The Select's items render in a portal, so the picker's parts are read here as it draws them.
    const [acmeIssues, globexIssues] = attachable;
    if (acmeIssues === undefined || globexIssues === undefined) throw new Error("no connections");
    expect(groupWord(acmeIssues)).toBe(t("boards.github.repos"));
    expect(pendingLine(globexIssues)).toBe(t("boards.github.pendingLine"));
    expect(renderToStaticMarkup(<VisibilityTag visibility="public" />)).toContain(t("boards.github.visibility.public"));
    expect(renderToStaticMarkup(<VisibilityTag visibility="private" />)).toContain(t("boards.github.visibility.private"));
    expect(pickedBoard(attachable, `${connection.id}:2001`)).toMatchObject({ kind: "github_issues", key: "acme/calculator", visibility: "public", connectionName: "Acme Issues" });
  });

  it("F-154/c10: a picked repo takes a label filter, says which issues come, and a public repo says what ostra does about people outside it", () => {
    const picked = pickedBoard(attachable, `${connection.id}:2001`);
    if (picked === undefined) throw new Error("no repo picked");
    const empty = renderToStaticMarkup(<RepoAttachForm picked={picked} label="" onLabel={() => undefined} />);
    expect(empty).toContain(t("boards.github.labelFilter"));
    expect(empty).toContain(esc(t("boards.github.labelHelpNone")));
    expect(empty).toContain('data-testid="attach-public"');
    expect(empty.replace(/<[^>]+>/g, "")).toContain(esc(text(tNodes("boards.github.publicLine", { repo: "acme/calculator", public: t("boards.github.visibility.public") }))));
    const labelled = renderToStaticMarkup(<RepoAttachForm picked={picked} label="ostra" onLabel={() => undefined} />);
    expect(labelled).toContain('value="ostra"');
    expect(labelled.replace(/<[^>]+>/g, "")).toContain(esc(text(tNodes("boards.github.labelHelp", { label: "ostra" }))));
    // A private repo has no public line.
    const vault = pickedBoard(attachable, `${connection.id}:2002`);
    if (vault === undefined) throw new Error("no repo picked");
    expect(renderToStaticMarkup(<RepoAttachForm picked={vault} label="" onLabel={() => undefined} />)).not.toContain('data-testid="attach-public"');
    // The panel while attaching: the repo, its visibility, and that nothing is created on GitHub unless asked.
    const panel = renderToStaticMarkup(<GitHubAttachPanel picked={picked} />);
    expect(panel).toContain(t("boards.github.panelAttach"));
    expect(panel).toContain(esc(t("boards.github.afterBody")));
  });

  it("F-154/c10: an attached repo's row shows GitHub's mark, the repo, its visibility and its label", () => {
    const html = renderToStaticMarkup(<AttachedRows view={view} selectedId={repoBoard.id} onSelect={() => undefined} onDetach={() => undefined} detaching={false} now={now} />);
    expect(html).toContain('data-tracker-mark="github_issues"');
    expect(html).toContain("acme/calculator");
    expect(html).toContain(t("boards.github.visibility.public"));
    expect(html).toContain(t("boards.github.labelWord", { label: "ostra" }));
  });

  it("F-154/c10: the mapping picks step labels for Started and In review, Done as a closed reason, with Comments from anyone on a public repo and the closing under Details", () => {
    const html = mappingHtml(repoBoard, mapping);
    expect(html).toContain('data-testid="github-mapping"');
    expect(html).toContain("ostra: in progress");
    expect(html).toContain("ostra: in review");
    expect(html).toContain("Closed as completed");
    expect(html).toContain(esc(t("boards.github.startedEffect")));
    expect(html).toContain('data-testid="comments-from-anyone"');
    expect(html.replace(/<[^>]+>/g, "")).toContain(esc(text(tNodes("boards.github.commentsOff", { off: t("boards.github.off"), repo: "acme/calculator" }))));
    // Who closes the issue and the PR's line wait under a folded Details.
    expect(html).toMatch(/data-testid="github-mapping-details" data-open="false"/);
    expect(html).toContain(esc(t("boards.github.keyword")));
    expect(html).toContain("Closes acme/calculator#142");
    // Step labels picked: no offer to create them.
    expect(needsStepLabels(repoBoard, mapping)).toBe(false);
    expect(html).not.toContain('data-testid="step-labels-offer"');
    // A private repo has no Comments from anyone.
    expect(mappingHtml({ ...repoBoard, visibility: "private" }, mapping)).not.toContain('data-testid="comments-from-anyone"');
    // The next task's three steps on the issue.
    expect(githubNextLines(repoBoard, mapping).map((line) => line.status)).toEqual(["ostra: in progress", "ostra: in review", "completed"]);
    const next = renderToStaticMarkup(<NextTask board={repoBoard} mapping={mapping} />);
    expect(next).toContain(t("boards.github.nextTitle"));
  });

  it("F-154/c10: before the repo has step labels, the mapping offers Create step labels", () => {
    const bare: BoardView = { ...repoBoard, statusGroups: [{ category: "open", statuses: [open] }, { category: "done", statuses: [completed] }] };
    const drafted: Mapping = { ...mapping, started: "open", inReview: "open" };
    expect(needsStepLabels(bare, drafted)).toBe(true);
    const html = mappingHtml(bare, drafted);
    expect(html).toContain('data-testid="step-labels-offer"');
    expect(html).toContain(t("boards.github.createLabels"));
    // A member reads the mapping without the offer.
    expect(mappingHtml(bare, drafted, false)).not.toContain('data-testid="step-labels-offer"');
  });

  it("F-154/c10: a repo board's panel shows the repo, its visibility, the label filter, and each status with its step", () => {
    const html = renderToStaticMarkup(<BoardProperties view={view} board={repoBoard} mapping={mapping} now={now} />);
    expect(html).toContain('data-testid="github-board-properties"');
    expect(html).toContain("acme/calculator");
    expect(html).toContain(t("boards.github.visibilityName.public"));
    expect(html).toContain(t("boards.github.statusesOn", { repo: "acme/calculator" }));
    expect(html).toContain(t("boards.github.stepLabel", { step: t("boards.mapping.started") }));
    expect(html).toContain(t("trackers.panel.notIn", { kind: "GitHub Issues" }));
  });
});
