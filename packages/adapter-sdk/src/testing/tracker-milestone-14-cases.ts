import { ticketKeySchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import type { AdapterResult } from "../common/result.ts";
import { ticketStatusCategories } from "../tracker/base.ts";
import type { BoardFilter, BoardRef, Ticket, TicketStatusCategory, TicketType, TrackerAdapter, TrackerUserMatch } from "../tracker/base.ts";
import { useSubject } from "./common-cases.ts";
import type { ContractSuiteOptions } from "./common-cases.ts";
import type { SeededTicket, SeedTicketInput } from "./tracker-suite.ts";

// Milestone 14's cases of the tracker contract suite (spec section 5.2, ADR 0077 section 10): a
// board's own statuses (F-158/c2), ticket types (F-160/c1), every assignee and assigning (F-164/c1,
// c3), a board's filter (F-161/c5) and commands in a comment (F-162/c6). `mentionFor` (F-163/c1)
// is with the mention cases, in `tracker-suite.ts`. Every subject runs them: one that doesn't
// declare a capability shows it answers `unsupported`, or reports nothing, or ignores what a board
// carries for it; one that declares it and whose fixture gives the hooks shows it works; one that
// declares it before its fixture has the hooks (an adapter whose reads come in a later ticket) is
// skipped there.

/** F-158/c2: a board on the tracker's own statuses, and the category each must map to. */
export type TrackerStatusSourceHooks = {
  /** `fixture.board`, reading the tracker's own statuses. */
  readonly board: BoardRef & { readonly statusSource: "statuses" };
  /**
   * The category each status maps to, by its `vendorType` (the tracker's own category, such as
   * GitHub's `backlog` or `not_planned`). A status whose category isn't named here maps to open.
   */
  readonly categories: Readonly<Record<string, TicketStatusCategory>>;
};

/** F-160/c1: a ticket of one of the board's types, as a person makes it. */
export type TrackerTypeHooks = {
  /** A person makes a ticket on `board` of one of its types: the ticket, and its type as the tracker names it. */
  readonly seedTyped: () => Promise<{ readonly ticket: SeededTicket; readonly type: TicketType }>;
};

/** F-164/c1, c3: people a board's tickets can be assigned to, and tickets assigned to them. */
export type TrackerPeopleHooks = {
  /** How many assignees a ticket takes: 1 on Linear and Jira, 10 on GitHub. */
  readonly maxAssignees: number;
  /** Adds a person `board`'s tickets can be assigned to, as `mentionFor` would match them. */
  readonly seedAssignable: () => Promise<TrackerUserMatch>;
  /** A person makes a ticket on `board` assigned to these users, in this order (none: unassigned). */
  readonly seedAssigned: (assignees: readonly TrackerUserMatch[]) => Promise<SeededTicket>;
};

/** F-162/c6: what the tracker shows of a comment's reactions. */
export type TrackerCommandHooks = {
  /** The reactions on a ticket's comment, each by its content (`eyes`), one entry per reaction. */
  readonly reactionsOn: (ticket: SeededTicket, commentId: string) => Promise<readonly string[]>;
};

/**
 * What milestone 14's cases run on: a board, and, to go past the capability checks, tickets and
 * each capability's hooks. The full suite's fixture fits it; an adapter the full suite doesn't run
 * (the tiny tracker) gives a board alone.
 */
export type TrackerMilestone14Fixture = {
  readonly board: BoardRef;
  /** A person makes a ticket on `board`. Absent: only what needs no ticket runs. */
  readonly seedTicket?: (input: SeedTicketInput) => Promise<SeededTicket>;
  /** An adapter on another organization's workspace, which must reach none of this one's. */
  readonly other?: TrackerAdapter;
  /** F-158/c2: the tracker's own statuses beside its step labels. Absent: it has none (Linear, Jira). */
  readonly statuses?: TrackerStatusSourceHooks;
  /** F-160/c1: absent on a subject that declares no `ticketTypes`. */
  readonly types?: TrackerTypeHooks;
  /** F-164/c1, c3: absent on a subject that doesn't report assignees yet. */
  readonly people?: TrackerPeopleHooks;
  /** F-162/c6: absent on a subject that declares no `commentCommands`. */
  readonly commands?: TrackerCommandHooks;
};

type Subject = () => { readonly adapter: TrackerAdapter; readonly fixture: TrackerMilestone14Fixture };

const UNSUPPORTED = { ok: false, error: { code: "unsupported" } } as const;

/** A ref no tracker holds, for the calls a subject must refuse before reaching the tracker. */
const NO_TICKET = { key: ticketKeySchema.parse("NONE-1") };

/** Someone `assignTicket` is asked to add where it can't: it never reaches the tracker. */
const SOMEONE: TrackerUserMatch = { userId: "someone", name: null, mention: "@someone" };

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

const listedOne = async (adapter: TrackerAdapter, board: BoardRef, ticket: SeededTicket): Promise<Ticket | undefined> =>
  (await everyTicket(adapter, board)).find((one) => one.externalId === ticket.externalId);

/** The IDs of a ticket's assignees as `getTicket`, `getTicketContext` and `listTickets` report them. */
const assigneeIds = async (adapter: TrackerAdapter, board: BoardRef, ticket: SeededTicket): Promise<readonly (readonly string[] | undefined)[]> => {
  const ref = { externalId: ticket.externalId };
  const read = must(await adapter.getTicket(board, ref), "getTicket");
  const context = must(await adapter.getTicketContext(board, ref), "getTicketContext");
  const listed = await listedOne(adapter, board, ticket);
  return [read, context.ticket, listed].map((one) => one?.assignees?.map((person) => person.id));
};

export const defineTrackerMilestone14Cases = (subject: Subject): void => {
  it("declares milestone 14's capabilities: ticketTypes, boardFilter, assign and commentCommands", () => {
    const { capabilities } = subject().adapter;
    expect(typeof capabilities.ticketTypes).toBe("boolean");
    expect(typeof capabilities.boardFilter).toBe("boolean");
    expect(typeof capabilities.assign).toBe("boolean");
    expect(typeof capabilities.commentCommands).toBe("boolean");
  });

  it("F-158/c2: a subject with the tracker's own statuses probes them and lists each by its category, never by its name, an unknown one as open; one without answers the probe unsupported and ignores a board's status source", async () => {
    const { adapter, fixture } = subject();
    const hooks = fixture.statuses;
    if (hooks === undefined) {
      expect(await adapter.probeStatuses(fixture.board)).toMatchObject(UNSUPPORTED);
      const sourced: BoardRef = { ...fixture.board, statusSource: "statuses" };
      expect(await adapter.listStatuses(sourced)).toEqual(await adapter.listStatuses(fixture.board));
      return;
    }
    const probe = must(await adapter.probeStatuses(hooks.board), "probeStatuses");
    expect(probe.available, "the fixture's statuses board has statuses").toBe(true);
    if (!probe.available) return;
    const listed = must(await adapter.listStatuses(hooks.board), "listStatuses on a statuses board");
    // The probe's statuses are the board's, mapped the same way: what attaching a board drafts from.
    expect(probe.statuses.map((status) => ({ id: status.id, category: status.category }))).toEqual(listed.map((status) => ({ id: status.id, category: status.category })));
    for (const status of listed) {
      expect(ticketStatusCategories).toContain(status.category);
      // By the tracker's category alone (its `vendorType`), whatever the status is called.
      expect(status.category, `a status of the tracker's category "${status.vendorType}"`).toBe(hooks.categories[status.vendorType] ?? "open");
    }
    // A mapping drafts started and in review from the started ones, and done from a completed one.
    expect(listed.some((status) => status.category === "started")).toBe(true);
    expect(listed.some((status) => status.category === "done")).toBe(true);
    expect((await fixture.other?.probeStatuses(hooks.board))?.ok ?? false, "another organization probes nothing of the board").toBe(false);
  });

  it("F-160/c1: a subject declaring ticketTypes reports each ticket's type, read, listed and in its context, and lists the board's types; one that doesn't reports none and answers listTicketTypes unsupported", async (context) => {
    const { adapter, fixture } = subject();
    if (!adapter.capabilities.ticketTypes) {
      expect(await adapter.listTicketTypes(fixture.board)).toMatchObject(UNSUPPORTED);
      if (fixture.seedTicket === undefined) return;
      const seeded = await fixture.seedTicket({ title: "No type here" });
      const ref = { externalId: seeded.externalId };
      expect(must(await adapter.getTicket(fixture.board, ref), "getTicket").type ?? null).toBeNull();
      expect(must(await adapter.getTicketContext(fixture.board, ref), "getTicketContext").ticket.type ?? null).toBeNull();
      expect((await listedOne(adapter, fixture.board, seeded))?.type ?? null).toBeNull();
      return;
    }
    const hooks = fixture.types;
    if (hooks === undefined) {
      // Declared before the fixture seeds a typed ticket: the adapter's reads come in a later ticket.
      context.skip();
      return;
    }
    const { ticket, type } = await hooks.seedTyped();
    const ref = { externalId: ticket.externalId };
    expect(must(await adapter.getTicket(fixture.board, ref), "getTicket").type).toEqual(type);
    expect(must(await adapter.getTicketContext(fixture.board, ref), "getTicketContext").ticket.type).toEqual(type);
    expect((await listedOne(adapter, fixture.board, ticket))?.type).toEqual(type);
    const types = must(await adapter.listTicketTypes(fixture.board), "listTicketTypes");
    expect(types.map((one) => ({ id: one.id, name: one.name }))).toContainEqual(type);
    expect((await fixture.other?.listTicketTypes(fixture.board))?.ok ?? false, "another organization lists none of the board's types").toBe(false);
  });

  it("F-164/c1: reports every assignee in the tracker's order, the first also as assignee, nobody as none, alike when read, listed and in the context", async (context) => {
    const { adapter, fixture } = subject();
    const hooks = fixture.people;
    if (hooks === undefined) {
      if (fixture.seedTicket === undefined) {
        context.skip();
        return;
      }
      // A subject that doesn't report assignees yet: what it does report holds together.
      const seeded = await fixture.seedTicket({ title: "Assignees unsaid" });
      const read = must(await adapter.getTicket(fixture.board, { externalId: seeded.externalId }), "getTicket");
      if (read.assignees !== undefined) {
        expect(read.assignee ?? null).toEqual(read.assignees[0] ?? null);
      }
      return;
    }
    expect(hooks.maxAssignees, "a ticket takes from one to GitHub's ten assignees").toBeGreaterThanOrEqual(1);
    expect(hooks.maxAssignees).toBeLessThanOrEqual(10);
    const users: TrackerUserMatch[] = [];
    for (let count = 0; count < Math.min(hooks.maxAssignees, 2); count += 1) {
      users.push(await hooks.seedAssignable());
    }
    const assigned = await hooks.seedAssigned(users);
    const ids = users.map((user) => user.userId);
    expect(await assigneeIds(adapter, fixture.board, assigned)).toEqual([ids, ids, ids]);
    const read = must(await adapter.getTicket(fixture.board, { externalId: assigned.externalId }), "getTicket");
    expect(read.assignee?.id).toBe(ids[0]);
    expect(read.assignees?.map((person) => person.name.length > 0)).toEqual(ids.map(() => true));
    const nobody = await hooks.seedAssigned([]);
    expect(await assigneeIds(adapter, fixture.board, nobody)).toEqual([[], [], []]);
    expect(must(await adapter.getTicket(fixture.board, { externalId: nobody.externalId }), "getTicket unassigned").assignee ?? null).toBeNull();
  });

  it("F-164/c3: a subject declaring assign adds an assignee without removing anyone, reads it back, and says already, or kept on a one-assignee ticket unless asked to replace; one that doesn't answers unsupported", async (context) => {
    const { adapter, fixture } = subject();
    if (!adapter.capabilities.assign) {
      expect(await adapter.assignTicket(fixture.board, NO_TICKET, { add: [SOMEONE] })).toMatchObject(UNSUPPORTED);
      return;
    }
    const hooks = fixture.people;
    if (hooks === undefined) {
      // Declared before the fixture seeds assignable people: the adapter's writes come in a later ticket.
      context.skip();
      return;
    }
    const first = await hooks.seedAssignable();
    const second = await hooks.seedAssignable();
    const seeded = await hooks.seedAssigned([]);
    const ref = { externalId: seeded.externalId };
    const idsNow = async (): Promise<readonly string[] | undefined> => must(await adapter.getTicket(fixture.board, ref), "getTicket").assignees?.map((person) => person.id);

    const added = must(await adapter.assignTicket(fixture.board, ref, { add: [first] }), "assignTicket");
    expect(added.outcomes).toEqual([{ userId: first.userId, outcome: "added" }]);
    expect(added.assignees.map((person) => person.id)).toEqual([first.userId]);
    expect(await idsNow()).toEqual([first.userId]);
    // Asked again, nothing is written, and nobody is assigned twice.
    const again = must(await adapter.assignTicket(fixture.board, ref, { add: [first] }), "assignTicket again");
    expect(again.outcomes).toEqual([{ userId: first.userId, outcome: "already" }]);
    expect(await idsNow()).toEqual([first.userId]);

    const more = must(await adapter.assignTicket(fixture.board, ref, { add: [second] }), "assignTicket a second person");
    if (hooks.maxAssignees === 1) {
      // One assignee: the one there stays, unless the call says to replace them.
      expect(more.outcomes).toEqual([{ userId: second.userId, outcome: "kept" }]);
      expect(await idsNow()).toEqual([first.userId]);
      const replaced = must(await adapter.assignTicket(fixture.board, ref, { add: [second], replace: true }), "assignTicket with replace");
      expect(replaced.outcomes).toEqual([{ userId: second.userId, outcome: "added" }]);
      expect(await idsNow()).toEqual([second.userId]);
    } else {
      // Several: added beside the one there, never in their place, replace or not.
      expect(more.outcomes).toEqual([{ userId: second.userId, outcome: "added" }]);
      expect([...((await idsNow()) ?? [])].sort()).toEqual([first.userId, second.userId].sort());
      if (hooks.maxAssignees > 2) {
        const third = await hooks.seedAssignable();
        expect(must(await adapter.assignTicket(fixture.board, ref, { add: [third], replace: true }), "assignTicket with replace").outcomes).toEqual([{ userId: third.userId, outcome: "added" }]);
        expect([...((await idsNow()) ?? [])].sort()).toEqual([first.userId, second.userId, third.userId].sort());
      }
    }
    expect((await fixture.other?.assignTicket(fixture.board, ref, { add: [first] }))?.ok ?? false, "another organization assigns nothing here").toBe(false);
  });

  it("F-161/c5: a subject declaring boardFilter reads and lists a ticket its board's filter takes; one that doesn't ignores a filter: a ref carrying one reads, lists and has statuses the same", async () => {
    const { adapter, fixture } = subject();
    const filter: BoardFilter = { labels: { mode: "all", names: ["bug"] } };
    const filtered: BoardRef = { ...fixture.board, filter };
    if (!adapter.capabilities.boardFilter) {
      expect(await adapter.listStatuses(filtered)).toEqual(await adapter.listStatuses(fixture.board));
    }
    if (fixture.seedTicket === undefined) return;
    const matching = await fixture.seedTicket({ title: "The filter takes it", labels: ["bug"] });
    const other = await fixture.seedTicket({ title: "The filter leaves it", labels: ["docs"] });
    // A ticket the filter takes is the board's, whoever evaluates the rest.
    expect(must(await adapter.getTicket(filtered, { externalId: matching.externalId }), "getTicket a match").externalId).toBe(matching.externalId);
    const listed = (await everyTicket(adapter, filtered)).map((ticket) => ticket.externalId);
    expect(listed).toContain(matching.externalId);
    if (adapter.capabilities.boardFilter) {
      // ostra evaluates the filter: what the adapter does with a ticket it leaves is the adapter's (F-161/c2).
      return;
    }
    expect(listed).toContain(other.externalId);
    expect(must(await adapter.getTicket(filtered, { externalId: other.externalId }), "getTicket through a filter")).toEqual(
      must(await adapter.getTicket(fixture.board, { externalId: other.externalId }), "getTicket"),
    );
  });

  it("F-162/c6: a subject declaring commentCommands reacts 👀 to a person's comment, once however often asked; one that doesn't answers react unsupported", async (context) => {
    const { adapter, fixture } = subject();
    if (!adapter.capabilities.commentCommands) {
      expect(await adapter.react(fixture.board, { ticket: NO_TICKET, commentId: "comment-1" }, "eyes")).toMatchObject(UNSUPPORTED);
      return;
    }
    const hooks = fixture.commands;
    const { seedTicket } = fixture;
    if (hooks === undefined || seedTicket === undefined) {
      // Declared before the fixture reads reactions: the adapter's reaction comes in a later ticket.
      context.skip();
      return;
    }
    const seeded = await seedTicket({ title: "A command", comments: ["/ostra fix the flaky login test"] });
    const ref = { externalId: seeded.externalId };
    const comment = must(await adapter.getTicketContext(fixture.board, ref), "getTicketContext").comments[0];
    if (comment === undefined) throw new Error("the seeded ticket has no comment");
    const target = { ticket: ref, commentId: comment.id };
    must(await adapter.react(fixture.board, target, "eyes"), "react");
    must(await adapter.react(fixture.board, target, "eyes"), "react again");
    expect((await hooks.reactionsOn(seeded, comment.id)).filter((reaction) => reaction === "eyes")).toEqual(["eyes"]);
    expect((await fixture.other?.react(fixture.board, target, "eyes"))?.ok ?? false, "another organization reacts to nothing here").toBe(false);
  });
};

/** Milestone 14's cases alone, for an adapter the full suite doesn't run (the tiny tracker). */
export const defineTrackerMilestone14Suite = (options: ContractSuiteOptions<TrackerAdapter, TrackerMilestone14Fixture>): void => {
  describe(`tracker contract (milestone 14): ${options.name}`, () => {
    defineTrackerMilestone14Cases(useSubject(options));
  });
};
