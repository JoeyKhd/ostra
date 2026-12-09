import { externalTicketIdSchema, ticketKeySchema } from "@ostra/protocol";
import { expect, it } from "vitest";

import type { AdapterResult } from "../common/result.ts";
import type { BoardRef, Ticket, TrackerAdapter } from "../tracker/base.ts";
import type { TrackerSuiteFixture } from "./tracker-suite.ts";

// Milestone 13's cases of the tracker contract suite (spec section 5.2, ADR 0076): a board narrowed
// by a label and whose steps are labels (F-154/c4), the access of a ticket's and its comments'
// authors (F-154/c8), and the capabilities a subject doesn't declare (F-154/c9). Every adapter runs
// them: one that has no label filter, step labels or authors' access shows it ignores the first
// two and reports none of the third.

type Subject = () => { readonly adapter: TrackerAdapter; readonly fixture: TrackerSuiteFixture };

const must = <T,>(result: AdapterResult<T>, what: string): T => {
  if (!result.ok) {
    throw new Error(`${what}: ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
};

/** Every ticket of a board updated since the epoch, across its pages. */
const everyTicket = async (adapter: TrackerAdapter, board: BoardRef): Promise<Ticket[]> => {
  const tickets: Ticket[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const listed = must(await adapter.listTickets({ board, updatedSince: 0, order: "updatedAt", pageSize: 50, ...(cursor === undefined ? {} : { cursor }) }), "listTickets");
    tickets.push(...listed.tickets);
    if (listed.nextCursor === null) {
      return tickets;
    }
    cursor = listed.nextCursor;
  }
  throw new Error("listTickets never ended");
};

/** F-154/c4: a label filter and step labels, applied by a subject that has them, ignored by one that doesn't. */
export const defineTrackerLabelCases = (subject: Subject): void => {
  it("F-154/c4: a board with a label filter lists, reads and makes only tickets carrying the label; one without it is not-found", async (context) => {
    const { adapter, fixture } = subject();
    const hooks = fixture.labels;
    if (hooks === undefined) {
      context.skip();
      return;
    }
    const board = hooks.board;
    const carrying = await fixture.seedTicket({ title: "Filtered in", labels: [board.labelFilter, "docs"] });
    const without = await fixture.seedTicket({ title: "Filtered out", labels: ["docs"] });
    const listed = (await everyTicket(adapter, board)).map((ticket) => ticket.externalId);
    expect(listed).toContain(carrying.externalId);
    expect(listed).not.toContain(without.externalId);
    // The plain board holds both.
    expect((await everyTicket(adapter, fixture.board)).map((ticket) => ticket.externalId)).toEqual(expect.arrayContaining([carrying.externalId, without.externalId]));
    expect(must(await adapter.getTicket(board, { externalId: carrying.externalId }), "getTicket carrying the label").title).toBe("Filtered in");
    expect(await adapter.getTicket(board, { externalId: without.externalId })).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(await adapter.getTicket(board, without.key)).toMatchObject({ ok: false, error: { code: "not-found" } });
    // A ticket made on the board carries the label, so it's the board's.
    const created = must(await adapter.createTicket(board, { title: "Made on the filtered board", description: null }), "createTicket");
    expect(created.labels).toContain(board.labelFilter);
    expect(must(await adapter.getTicket(board, { externalId: created.externalId }), "getTicket of the made ticket").externalId).toBe(created.externalId);
  });

  it("F-154/c4: an open ticket's status is the last step label it carries, in step order, else the board's open status", async (context) => {
    const { adapter, fixture } = subject();
    const hooks = fixture.labels;
    if (hooks === undefined) {
      context.skip();
      return;
    }
    const [first, second] = hooks.board.stepLabels;
    // The board's step labels without its label filter: the tickets here don't carry it.
    const stepBoard: BoardRef = { externalId: hooks.board.externalId, stepLabels: hooks.board.stepLabels };
    const none = await fixture.seedTicket({ title: "No step yet", labels: ["bug"] });
    const started = await fixture.seedTicket({ title: "Started", labels: [first] });
    // The order of a ticket's labels doesn't matter: the later step wins.
    const both = await fixture.seedTicket({ title: "Both steps", labels: [second, first] });
    const statusOf = async (externalId: Ticket["externalId"]): Promise<string> => must(await adapter.getTicket(stepBoard, { externalId }), "getTicket").status.id;
    expect(await statusOf(none.externalId)).toBe(hooks.openStatusId);
    expect(await statusOf(started.externalId)).toBe(hooks.mapping.started);
    expect(await statusOf(both.externalId)).toBe(hooks.mapping.inReview);
    // The list reports what the read does.
    const listed = new Map((await everyTicket(adapter, stepBoard)).map((ticket) => [ticket.externalId, ticket.status.id]));
    expect([listed.get(none.externalId), listed.get(started.externalId), listed.get(both.externalId)]).toEqual([hooks.openStatusId, hooks.mapping.started, hooks.mapping.inReview]);
    // Each step label is one of the board's statuses, in the started category.
    const statuses = must(await adapter.listStatuses(hooks.board), "listStatuses");
    expect(statuses.filter((status) => status.id === hooks.mapping.started || status.id === hooks.mapping.inReview).map((status) => status.category)).toEqual(["started", "started"]);
  });

  it("F-154/c4: a move to a step label writes it and drops the other step labels; a move to done closes the ticket and drops them all; other labels stay", async (context) => {
    const { adapter, fixture } = subject();
    const hooks = fixture.labels;
    if (hooks === undefined) {
      context.skip();
      return;
    }
    const board = hooks.board;
    const [first, second] = board.stepLabels;
    const seeded = await fixture.seedTicket({ title: "Step through", labels: [board.labelFilter, "bug", second] });
    const ref = { externalId: seeded.externalId };
    const labelsOf = async (): Promise<readonly string[]> => must(await adapter.getTicket(board, ref), "getTicket").labels;

    const toStarted = must(await adapter.moveTicket(board, ref, "started", hooks.mapping), "moveTicket started");
    expect(toStarted).toMatchObject({ moved: true, via: [], status: { id: hooks.mapping.started } });
    expect(await labelsOf()).toEqual(expect.arrayContaining([board.labelFilter, "bug", first]));
    expect(await labelsOf()).not.toContain(second);

    expect(must(await adapter.moveTicket(board, ref, "in-review", hooks.mapping), "moveTicket in-review")).toMatchObject({ moved: true, status: { id: hooks.mapping.inReview } });
    expect(await labelsOf()).toEqual(expect.arrayContaining([board.labelFilter, "bug", second]));
    expect(await labelsOf()).not.toContain(first);

    const done = must(await adapter.moveTicket(board, ref, "done", hooks.mapping), "moveTicket done");
    expect(done).toMatchObject({ moved: true, status: { id: hooks.mapping.done } });
    expect(["done", "cancelled"]).toContain(done.status.category);
    const closed = await labelsOf();
    expect(closed).toEqual(expect.arrayContaining([board.labelFilter, "bug"]));
    expect(closed.filter((label) => label === first || label === second)).toEqual([]);
    expect(must(await adapter.moveTicket(board, ref, "done", hooks.mapping), "moveTicket done again")).toMatchObject({ moved: false, via: [] });
    // And back to a step: the ticket opens again with that label.
    expect(must(await adapter.moveTicket(board, ref, "started", hooks.mapping), "moveTicket started again")).toMatchObject({ moved: true, status: { id: hooks.mapping.started, category: "started" } });
  });

  it("F-154/c4: a subject without label filters or step labels ignores both: a ref carrying them reads and lists the same", async () => {
    const { adapter, fixture } = subject();
    if (fixture.labels !== undefined) {
      // The cases above show it applies them.
      return;
    }
    const seeded = await fixture.seedTicket({ title: "Labels ignored", labels: ["docs"] });
    const own = must(await adapter.getTicket(fixture.board, { externalId: seeded.externalId }), "getTicket without the label settings");
    const carrying: BoardRef = { ...fixture.board, labelFilter: "not-on-it", stepLabels: ["docs"] };
    expect(must(await adapter.getTicket(carrying, { externalId: seeded.externalId }), "getTicket with the label settings")).toEqual(own);
    expect(must(await adapter.listStatuses(carrying), "listStatuses with the label settings")).toEqual(must(await adapter.listStatuses(fixture.board), "listStatuses"));
  });
};

/** F-154/c8: what a tracker says of authors' access, as its fixture says, or nothing. */
export const defineTrackerAuthorCases = (subject: Subject): void => {
  it("F-154/c8: reports outside on a ticket's author and each comment's exactly as its fixture says, or leaves it absent", async () => {
    const { adapter, fixture } = subject();
    const hooks = fixture.authors;
    if (hooks === undefined) {
      const seeded = await fixture.seedTicket({ title: "Authors unsaid", comments: ["A person's comment"] });
      const read = must(await adapter.getTicketContext(fixture.board, { externalId: seeded.externalId }), "getTicketContext");
      expect(read.ticket.author?.outside ?? null).toBeNull();
      expect(read.comments.map((comment) => comment.author?.outside ?? null)).toEqual(read.comments.map(() => null));
      return;
    }
    const authored = await hooks.seedAuthored();
    expect(authored.length, "the fixture seeds at least one ticket whose author is outside, and one whose isn't").toBeGreaterThan(1);
    expect(new Set(authored.map((one) => one.outside))).toEqual(new Set([true, false]));
    for (const one of authored) {
      const ref = { externalId: one.ticket.externalId };
      const read = must(await adapter.getTicketContext(one.board, ref), "getTicketContext");
      expect(read.ticket.author).toMatchObject({ id: one.authorId, outside: one.outside });
      expect(must(await adapter.getTicket(one.board, ref), "getTicket").author).toMatchObject({ id: one.authorId, outside: one.outside });
      expect(read.comments.map((comment) => ({ body: comment.body, outside: comment.author?.outside }))).toEqual(one.comments);
    }
  });
};

/** F-154/c9: every capability a subject doesn't declare answers `unsupported`, and a parent is taken exactly when it declares sub-issues. */
export const defineTrackerCapabilityAbsenceCases = (subject: Subject): void => {
  it("F-154/c9: answers unsupported for every capability it doesn't declare, and takes a parent exactly when it declares subIssues", async () => {
    const { adapter, fixture } = subject();
    const { capabilities } = adapter;
    const ref = { key: ticketKeySchema.parse("NONE-1") };
    if (!capabilities.agentSessions) {
      expect(capabilities.agentScopes).toEqual([]);
      expect(adapter.parseAgentSessionEvent({ action: "created" })).toMatchObject({ ok: false, error: { code: "unsupported" } });
    }
    if (!capabilities.statusGraph) {
      expect(await adapter.readWorkflow(fixture.board)).toMatchObject({ ok: false, error: { code: "unsupported" } });
    }
    if (!capabilities.mentions) {
      expect(await adapter.findUsersByEmail(fixture.board, ["a@example.com"])).toMatchObject({ ok: false, error: { code: "unsupported" } });
    }
    if (!capabilities.attachments) {
      expect(await adapter.listAttachments(fixture.board, ref)).toMatchObject({ ok: false, error: { code: "unsupported" } });
    }
    if (!capabilities.webhookRegistration) {
      expect(await adapter.ensureBoardWebhook(fixture.board, fixture.callbackUrl)).toMatchObject({ ok: false, error: { code: "unsupported" } });
    }
    if (!capabilities.transitions) {
      // A move writes the status at once: nothing to route, so no transition is ever named.
      const seeded = await fixture.seedTicket({ title: "No transitions" });
      expect(must(await adapter.moveTicket(fixture.board, { externalId: seeded.externalId }, "started", fixture.mapping), "moveTicket").via).toEqual([]);
    }
    if (!capabilities.subIssues) {
      const parent = await fixture.seedTicket({ title: "No sub-issues here" });
      expect((await adapter.createTicket(fixture.board, { title: "Child", description: null, parent: { externalId: parent.externalId } })).ok).toBe(false);
    } else {
      // A parent that isn't the tracker's is refused, never made into a ticket without one.
      expect((await adapter.createTicket(fixture.board, { title: "Orphan", description: null, parent: { externalId: externalTicketIdSchema.parse("no-such-parent") } })).ok).toBe(false);
    }
  });
};
