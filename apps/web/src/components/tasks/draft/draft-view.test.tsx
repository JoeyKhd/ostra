import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AppRouter } from "@ostra/api";
import { boardIdSchema, draftIdSchema, memberIdSchema, taskIdSchema, ticketKeySchema } from "@ostra/protocol";

import { ticketTracker } from "@/components/trackers/ticket-tracker-words";
import type { TicketTracker } from "@/components/trackers/ticket-tracker-words";
import { t } from "@/lib/messages";
import { TRPCProvider } from "@/lib/trpc";

import { DraftPreview } from "./draft-preview";
import { DraftProperties } from "./draft-properties";
import { DraftView } from "./draft-view";
import type { DraftView as DraftData } from "./draft-words";

// F-152/c4 (ticket-chips.md: every place a ticket shows names its tracker): a refine task's Draft
// tab and its panel group name the tracker the draft is written to, the ticket's own. A Jira
// ticket's draft says Jira where it once said Linear: the footnote, the On Jira group, the preview's
// note, and the applied state; and it counts sub-tasks where Linear's counts sub-issues (F-008/c6).
// The components read `drafts.get` from the cache, never the network.

const jira = ticketTracker("jira");
const linear = ticketTracker("linear");

const now = Date.UTC(2026, 11, 9, 10);
const taskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000d1");
const key = ticketKeySchema.parse("OJ-7");
const alex = { memberId: memberIdSchema.parse("01900000-0000-7000-8000-0000000000d2"), name: "Alex Kim" };
const fields = {
  description: "Show the version in the footer.",
  acceptanceCriteria: ["The footer shows the version"],
  edgeCases: [],
  openQuestions: [],
  subTickets: [],
};

/** A Jira ticket's refine draft, version 1 by the agent, as `drafts.get` answers it. */
const draftOf = (over: Partial<DraftData> = {}): DraftData => ({
  taskId,
  title: "Show the version",
  state: "needs_you",
  done: false,
  source: "ticket",
  ticket: { key, title: "Show the version", url: "https://acme.atlassian.net/browse/OJ-7" },
  readyStatus: false,
  board: { boardId: boardIdSchema.parse("01900000-0000-7000-8000-0000000000d3"), name: "Ops", readyStatusId: null },
  latestVersion: 1,
  versions: [{ version: 1, source: "agent", editedBy: null, createdAt: now - 60_000, appliedAt: null, appliedBy: null, readyAt: null }],
  draft: { draftId: draftIdSchema.parse("01900000-0000-7000-8000-0000000000d4"), version: 1, source: "agent", fields, images: [] },
  preview: { description: "Show the version in the footer.\n\n## Acceptance criteria\n- The footer shows the version", acceptanceCriteria: null, subTickets: [], attachments: [] },
  agentDraft: { version: 1, fields },
  written: null,
  applyFailed: null,
  createdTicketKey: null,
  subIssues: true,
  meetingNote: null,
  meetingDraftTickets: [],
  imagesMax: 10,
  imageMaxBytes: 10 * 1024 * 1024,
  ...over,
});

/** The same draft once version 1 was written to OJ-7, with its sub-task OJ-8. */
const withSubTicket = { ...fields, subTickets: [{ title: "Show it in the About dialog", description: "" }] };
const appliedDraft = draftOf({
  state: "done",
  done: true,
  versions: [{ version: 1, source: "agent", editedBy: null, createdAt: now - 60_000, appliedAt: now - 30_000, appliedBy: alex, readyAt: null }],
  draft: { draftId: draftIdSchema.parse("01900000-0000-7000-8000-0000000000d4"), version: 1, source: "agent", fields: withSubTicket, images: [] },
  written: { ticketKey: key, subTickets: [ticketKeySchema.parse("OJ-8")] },
});

/** The node with `drafts.get` for the task in the cache; nothing else is fetched. */
const withDraft = (data: DraftData, node: ReactNode): string => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
  const trpcClient = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.drafts.get.queryKey({ taskId, version: null }), data);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {node}
      </TRPCProvider>
    </QueryClientProvider>,
  );
};

const draftTab = (data: DraftData, tracker: TicketTracker): string =>
  withDraft(
    data,
    <DraftView taskId={taskId} meId={alex.memberId} needsYou={false} running={false} ticket={data.ticket} tracker={tracker} boards={[]} readyStatusName={null} newRefineHref="/tasks/new?kind=refine" now={now} />,
  );

const panel = (data: DraftData, tracker: TicketTracker): string =>
  withDraft(data, <DraftProperties taskId={taskId} meId={alex.memberId} tracker={tracker} readyStatusName={null} moveState={null} now={now} />);

describe("a refine draft names its ticket's tracker (F-152/c4)", () => {
  it("F-152/c4: a Jira ticket's footnote says Update ticket writes to Jira, and its panel group is On Jira", () => {
    const tab = draftTab(draftOf(), jira);
    expect(tab).toContain("Update ticket writes version 1 to OJ-7 on Jira.");
    const group = panel(draftOf(), jira);
    expect(group).toContain(t("taskPage.onTracker", { tracker: "Jira" }));
    expect(group).toContain("Nothing written yet. A draft reaches Jira only when someone presses Update ticket.");
    expect(`${tab}${group}`).not.toContain("Linear");
  });

  it("F-152/c4: once applied, a Jira ticket is updated on Jira and its edits happen in Jira", () => {
    const tab = draftTab(appliedDraft, jira);
    expect(tab).toContain("OJ-7 is updated on Jira.");
    expect(tab).toContain("Edits now happen in Jira. To draft another revision,");
    expect(tab).not.toContain("Linear");
    // A Linear ticket keeps Linear's words.
    expect(draftTab({ ...appliedDraft, ticket: { key: ticketKeySchema.parse("CALC-180"), title: "Show the version", url: "https://linear.app/acme/issue/CALC-180" }, written: { ticketKey: ticketKeySchema.parse("CALC-180"), subTickets: [] } }, linear)).toContain(
      "CALC-180 is updated on Linear.",
    );
  });

  it("F-152/c4: the preview's note says the criteria go in the description because the ticket's tracker has no field for them", () => {
    const preview = draftOf().preview;
    if (preview === null) throw new Error("the fixture has a preview");
    const shown = renderToStaticMarkup(<DraftPreview preview={preview} criteriaInDescription criteriaCount={1} tracker={jira} />);
    expect(shown).toContain("The criteria go in the description: Jira has no field for them.");
    expect(shown).not.toContain("Linear");
    // A prompt refine task on boards of both kinds can't tell yet: the tracker.
    expect(renderToStaticMarkup(<DraftPreview preview={preview} criteriaInDescription criteriaCount={1} tracker={ticketTracker(null)} />)).toContain(
      "The criteria go in the description: the tracker has no field for them.",
    );
  });

  it("F-008/c6: a Jira ticket's applied draft counts its sub-tasks and links each as a sub-task, beside the parent on Jira", () => {
    const tab = draftTab(appliedDraft, jira);
    expect(tab).toContain("1 sub-task created.");
    expect(tab).toContain('href="https://acme.atlassian.net/browse/OJ-8"');
    expect(tab).toContain("sub-task ↗");
    expect(tab).not.toContain("sub-issue");
    // The panel's row says what was made, in Jira's word.
    expect(panel(appliedDraft, jira)).toContain("Created 1 sub-task");
    // Linear's keeps its sub-issues.
    expect(panel(appliedDraft, linear)).toContain("Created 1 sub-issue");
  });

  it("F-099/c8: before anything is written, the panel names the button the member sees: Update ticket on a ticket, Create ticket on a prompt", () => {
    expect(panel(draftOf(), jira)).toContain("A draft reaches Jira only when someone presses Update ticket.");
    const prompt = draftOf({ source: "prompt", ticket: null, board: null });
    const group = panel(prompt, ticketTracker(null));
    expect(group).toContain("Nothing written yet. A draft reaches the tracker only when someone presses Create ticket.");
    expect(group).not.toContain("Update ticket");
    // The tab beside it shows Create ticket, the button the line names.
    expect(withDraft(prompt, <DraftView taskId={taskId} meId={alex.memberId} needsYou={false} running={false} ticket={null} tracker={ticketTracker(null)} boards={[{ boardId: boardIdSchema.parse("01900000-0000-7000-8000-0000000000d3"), name: "Ops" }]} readyStatusName={null} newRefineHref="/tasks/new?kind=refine" now={now} />)).toContain(
      t("draft.createTicket"),
    );
  });
});
