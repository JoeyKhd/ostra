import { describe, expect, it } from "vitest";

import { TinyTracker } from "../test-adapters/tiny-adapters.ts";
import { FakeAgentAdapter } from "./fake-acp-agent/fake-agent-adapter.ts";
import { createJiraSite, JiraFakeAdapter } from "./jira-fake.ts";
import { capabilityCases, checkParity, declares, parityFeatures, parityTable, pendingParity, suiteCases } from "./parity.ts";
import type { ParitySubject } from "./parity.ts";
import { checkTrackerParity, trackerParityRows, trackerParityTable } from "./tracker-parity.ts";

// Adapter parity for the scripted fakes (milestone 7, ticket 03; spec section 6): each fake the
// agent suite runs has an entry for every row, and each entry names cases that exist and run the
// way the fake declares its capabilities. OpenCode's entry is checked in its own package's tests.

/** The fakes exactly as `fake-agent.test.ts` runs the suite on them. */
const fakes: readonly ParitySubject[] = [
  new FakeAgentAdapter("rich"),
  new FakeAgentAdapter("plain"),
  new FakeAgentAdapter("plain", undefined, undefined, "index-only", "none", { unknownNotification: true }),
  new FakeAgentAdapter("rich", undefined, undefined, "mcp", "session-option"),
  new FakeAgentAdapter("plain", undefined, undefined, "index-only", "none", { noMcp: true }),
  new FakeAgentAdapter("rich", undefined, undefined, "mcp", "none", { subscription: true }),
];

describe("adapter parity, the scripted fakes", () => {
  it("F-019/c3: every scripted fake has an entry for every row, naming cases that exist and run the way it declares each capability", async () => {
    expect(fakes.map((fake) => fake.name)).toEqual([
      "fake-acp-agent-rich",
      "fake-acp-agent-plain",
      "fake-acp-agent-plain-index-only-unknown-notification",
      "fake-acp-agent-rich-effort",
      "fake-acp-agent-plain-index-only-no-mcp",
      "fake-acp-agent-rich-subscription",
    ]);
    expect(await checkParity(fakes)).toEqual([]);
    // What still waits is milestone 6's rows alone, each naming its ticket.
    expect(pendingParity().every((line) => line.includes("milestone 6"))).toBe(true);
    // OpenCode, the agent v1 ships, waits for none of milestone 8's rows.
    expect(pendingParity().filter((line) => line.startsWith("opencode:") && line.includes("milestone 8"))).toEqual([]);
  });

  it("F-121/c1, F-140/c10: spec section 6's milestone 8 rows name a case on every fake, or the fallback of the capability it lacks", () => {
    const rows = ["F-121, F-140 The app tools", "F-140 The app's block", "F-145 Library skills", "F-145 Library MCP servers"] as const;
    for (const fake of fakes) {
      for (const row of rows) {
        expect(parityTable[fake.name]?.[row]?.kind, `${fake.name}: ${row}`).toMatch(/^(cases|fallback)$/);
      }
    }
    // A fake with ostra's tools calls them; the fakes without ostra's MCP server prove the fallback.
    expect(parityTable["fake-acp-agent-rich"]?.["F-121, F-140 The app tools"]).toEqual({ kind: "cases", cases: [suiteCases.appTools, suiteCases.appScreenshot] });
    expect(parityTable["fake-acp-agent-plain-index-only-unknown-notification"]?.["F-121, F-140 The app tools"]).toEqual({ kind: "fallback", capability: "memory", cases: [suiteCases.appWithoutMcp] });
    expect(parityTable["fake-acp-agent-plain-index-only-no-mcp"]?.["F-121, F-140 The app tools"]).toEqual({ kind: "fallback", capability: "mcp", cases: [suiteCases.appWithoutMcp] });
  });

  it("F-019/c3: the check fails when a row is deleted from an adapter's entry, a case doesn't exist, or a declared capability has only its fallback", async () => {
    const [rich, plain] = fakes;
    if (rich === undefined || plain === undefined) throw new Error("the fakes are listed");
    const richEntries = parityTable[rich.name] ?? {};
    const withoutSteer = Object.fromEntries(Object.entries(richEntries).filter(([feature]) => feature !== "F-024 Steer"));
    expect(await checkParity([rich], { [rich.name]: withoutSteer })).toEqual(
      expect.arrayContaining([`${rich.name}: no entry for F-024 Steer`]),
    );
    // A case renamed in the table but not in the suite.
    const renamed = { ...richEntries, "F-025 Stop": { kind: "cases" as const, cases: [{ ...suiteCases.cancel, title: `${suiteCases.cancel.title}, renamed` }] } };
    expect(await checkParity([rich], { [rich.name]: renamed })).toEqual([
      `${rich.name}: packages/adapter-sdk/src/testing/agent-suite.ts has no case "${suiteCases.cancel.title}, renamed"`,
    ]);
    // The rich fake steers: naming only the fallback for steering is refused, and so is leaving steering's case out.
    const fallbackOnly = { ...richEntries, "F-024 Steer": { kind: "fallback" as const, capability: "steerMidTurn" as const, cases: [suiteCases.steerGuard] } };
    expect(await checkParity([rich], { [rich.name]: fallbackOnly })).toEqual([
      `${rich.name}: F-024 Steer names a fallback for steerMidTurn, which it declares: it must prove the capability itself`,
      `${rich.name}: declares steerMidTurn on, and no case among its entries runs that way`,
    ]);
    // An adapter the table doesn't know.
    expect(await checkParity([{ name: "another-agent", capabilities: plain.capabilities }])).toEqual(["another-agent: no entry in the parity table"]);
  });

  it("F-148/c5: the images row proves images in a prompt and a steer on a fake with promptImages, and the files fallback on one without", async () => {
    const row = "F-148 Images and files in a prompt";
    for (const fake of fakes) {
      const proof = parityTable[fake.name]?.[row];
      if (fake.capabilities.promptImages) {
        expect(proof, fake.name).toEqual({ kind: "cases", cases: [suiteCases.imagesInPrompt, suiteCases.imagesInSteer, suiteCases.imagesAsFiles, suiteCases.filesOnDisk] });
      } else {
        expect(proof, fake.name).toEqual({ kind: "fallback", capability: "promptImages", cases: [suiteCases.imagesAsFiles, suiteCases.filesOnDisk] });
      }
    }
    expect(fakes.filter((fake) => fake.capabilities.promptImages).map((fake) => fake.name)).toEqual(["fake-acp-agent-rich", "fake-acp-agent-rich-effort", "fake-acp-agent-rich-subscription"]);
    // A fake that takes images but names only the fallback is refused.
    const [rich] = fakes;
    if (rich === undefined) throw new Error("the fakes are listed");
    const fallbackOnly = { ...(parityTable[rich.name] ?? {}), [row]: { kind: "fallback" as const, capability: "promptImages" as const, cases: [suiteCases.imagesAsFiles] } };
    expect(await checkParity([rich], { [rich.name]: fallbackOnly })).toEqual([
      `${rich.name}: ${row} names a fallback for promptImages, which it declares: it must prove the capability itself`,
      `${rich.name}: declares promptImages on, and no case among its entries runs that way`,
    ]);
  });

  it("F-151/c5: the free-text row proves an enum field answered in words on a fake with questionFreeText, and milestone 3's form on one without", async () => {
    const row = "F-151 An enum question answered in words";
    for (const fake of fakes) {
      const proof = parityTable[fake.name]?.[row];
      if (fake.capabilities.questionFreeText) {
        expect(proof, fake.name).toEqual({ kind: "cases", cases: [suiteCases.freeText] });
      } else {
        expect(proof, fake.name).toEqual({ kind: "fallback", capability: "questionFreeText", cases: [suiteCases.question] });
      }
    }
    // The scripted fakes come with it and without it.
    expect(fakes.filter((fake) => fake.capabilities.questionFreeText).map((fake) => fake.name)).toEqual(["fake-acp-agent-rich", "fake-acp-agent-rich-effort", "fake-acp-agent-rich-subscription"]);
    // A fake that takes words but names only milestone 3's form is refused.
    const [rich] = fakes;
    if (rich === undefined) throw new Error("the fakes are listed");
    const optionsOnly = { ...(parityTable[rich.name] ?? {}), [row]: { kind: "fallback" as const, capability: "questionFreeText" as const, cases: [suiteCases.question] } };
    expect(await checkParity([rich], { [rich.name]: optionsOnly })).toEqual([
      `${rich.name}: ${row} names a fallback for questionFreeText, which it declares: it must prove the capability itself`,
      `${rich.name}: declares questionFreeText on, and no case among its entries runs that way`,
    ]);
  });

  it("F-018/c2: the table names every capability and feature for each fake, memberSubscription and inline subagents included, and a fake shaped as Claude Code proves them", async () => {
    expect(parityFeatures).toContain("F-018 A member's subscription");
    expect(Object.keys(capabilityCases)).toContain("memberSubscription");
    expect(await checkParity(fakes)).toEqual([]);
    const row = "F-018 A member's subscription";
    for (const fake of fakes) {
      const proof = parityTable[fake.name]?.[row];
      if (fake.capabilities.memberSubscription) {
        expect(proof, fake.name).toEqual({ kind: "cases", cases: [suiteCases.subscriptionLaunch, suiteCases.replyReadings, suiteCases.limited] });
      } else {
        expect(proof, fake.name).toEqual({ kind: "fallback", capability: "memberSubscription", cases: [suiteCases.subscriptionRefused] });
      }
      // Plan operations and a reopen on another agent are proved on every fake.
      const live = parityTable[fake.name]?.["F-023 Live activity"];
      expect(live?.kind === "waits" ? [] : live?.cases, fake.name).toContain(suiteCases.planOperations);
      const reopen = parityTable[fake.name]?.["F-032, F-033, F-096 Reopen anywhere"];
      expect(reopen?.kind === "waits" ? [] : reopen?.cases, fake.name).toContain(suiteCases.otherAgent);
    }
    // The fake shaped as Claude Code runs its subagents inline, which counts as reporting them.
    const shaped = fakes.filter((fake) => fake.capabilities.memberSubscription);
    expect(shaped.map((fake) => [fake.name, fake.capabilities.subagents])).toEqual([["fake-acp-agent-rich-subscription", "inline"]]);
    const [claudeShaped] = shaped;
    if (claudeShaped === undefined) throw new Error("the fake is listed");
    expect(declares(claudeShaped.capabilities, "subagents")).toBe(true);
    // Without its inline case, the shaped fake proves nothing of its subagents; without its
    // subscription cases, nothing of the capability.
    const entries = parityTable[claudeShaped.name] ?? {};
    const withoutInline = { ...entries, "F-023 Live activity": { kind: "cases" as const, cases: [suiteCases.turn, suiteCases.plan, suiteCases.planOperations] } };
    expect(await checkParity([claudeShaped], { [claudeShaped.name]: withoutInline })).toEqual([
      `${claudeShaped.name}: declares subagents on, and no case among its entries runs that way`,
    ]);
    const refusedOnly = { ...entries, [row]: { kind: "fallback" as const, capability: "memberSubscription" as const, cases: [suiteCases.subscriptionRefused] } };
    expect(await checkParity([claudeShaped], { [claudeShaped.name]: refusedOnly })).toEqual([
      `${claudeShaped.name}: ${row} names a fallback for memberSubscription, which it declares: it must prove the capability itself`,
      `${claudeShaped.name}: declares memberSubscription on, and no case among its entries runs that way`,
    ]);
  });

  it("lists every row of spec section 6 once", () => {
    expect(new Set(parityFeatures).size).toBe(parityFeatures.length);
    expect(parityFeatures).toHaveLength(35);
  });
});

// Milestone 11 (spec section 6): the tracker rows, for the in-memory Jira fake and the tiny tracker
// here; Linear's, Jira's and GitHub Issues' entries are checked in their own packages' tests.
describe("adapter parity, the tracker fakes", () => {
  const site = createJiraSite();
  const board = { externalId: site.projects[0]?.id ?? "" };

  it("F-008/c5: the Jira fake and the tiny tracker declare magicWords, richText and jqlFilter, and answer readWorkflow, as their entries say", async () => {
    expect(trackerParityRows.slice(0, 4)).toEqual(["F-008 The magic word", "F-008 Rich text", "F-008 The JQL filter", "F-008 The workflow read"]);
    expect(Object.keys(trackerParityTable).sort()).toEqual(["github-issues", "jira", "jira-fake", "linear", "tiny-tracker"]);
    expect(await checkTrackerParity(new JiraFakeAdapter({ site }), board)).toEqual([]);
    expect(await checkTrackerParity(new TinyTracker(), { externalId: "tiny-board" })).toEqual([]);
    // The Jira fake reads its workflow; without workflow access, it still answers, not readable.
    expect(await new JiraFakeAdapter({ site, workflowAccess: false }).readWorkflow(board)).toMatchObject({ ok: true, value: { readable: false, transitions: [] } });
  });

  it("F-008/c5: the check fails when a declared word or the workflow read differs from the table, or an adapter has no entry", async () => {
    const fake = new JiraFakeAdapter({ site });
    const jiraFake = trackerParityTable["jira-fake"];
    if (jiraFake === undefined) throw new Error("the Jira fake has an entry");
    expect(await checkTrackerParity(fake, board, { "jira-fake": { ...jiraFake, magicWords: true, readWorkflow: "unsupported" } })).toEqual([
      "jira-fake: F-008 The magic word: declares false, the table says true",
      "jira-fake: F-008 The workflow read: answers reads, the table says unsupported",
    ]);
    expect(await checkTrackerParity(fake, board, { "jira-fake": { ...jiraFake, richText: "markdown", jqlFilter: false } })).toEqual([
      "jira-fake: F-008 Rich text: declares adf, the table says markdown",
      "jira-fake: F-008 The JQL filter: declares true, the table says false",
    ]);
    expect(await checkTrackerParity(fake, board, {})).toEqual(["jira-fake: no entry in the tracker parity table"]);
  });

  it("F-160/c1: every tracker's entry declares ticketTypes, boardFilter, assign and commentCommands as milestone 14's section 6 says, and the check names a difference", async () => {
    expect(trackerParityRows.slice(4)).toEqual(["F-160 Ticket types", "F-161 Board filters", "F-164 Assigning", "F-162 Commands in a comment"]);
    const row = (name: string) => {
      const entry = trackerParityTable[name];
      return entry === undefined ? undefined : { ticketTypes: entry.ticketTypes, boardFilter: entry.boardFilter, assign: entry.assign, commentCommands: entry.commentCommands };
    };
    // GitHub Issues has all four; Jira (and its fake) types and assigning; Linear assigning alone.
    expect(row("github-issues")).toEqual({ ticketTypes: true, boardFilter: true, assign: true, commentCommands: true });
    expect(row("jira")).toEqual({ ticketTypes: true, boardFilter: false, assign: true, commentCommands: false });
    expect(row("jira-fake")).toEqual(row("jira"));
    expect(row("linear")).toEqual({ ticketTypes: false, boardFilter: false, assign: true, commentCommands: false });
    expect(row("tiny-tracker")).toEqual({ ticketTypes: false, boardFilter: false, assign: false, commentCommands: false });
    const fake = new JiraFakeAdapter({ site });
    const jiraFake = trackerParityTable["jira-fake"];
    if (jiraFake === undefined) throw new Error("the Jira fake has an entry");
    expect(await checkTrackerParity(fake, board, { "jira-fake": { ...jiraFake, ticketTypes: false, boardFilter: true, assign: false, commentCommands: true } })).toEqual([
      "jira-fake: F-160 Ticket types: declares true, the table says false",
      "jira-fake: F-161 Board filters: declares false, the table says true",
      "jira-fake: F-164 Assigning: declares true, the table says false",
      "jira-fake: F-162 Commands in a comment: declares false, the table says true",
    ]);
  });
});
