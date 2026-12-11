import type { BoardRef, TrackerAdapter } from "../tracker/base.ts";
import type { TrackerRichText } from "../tracker/capabilities.ts";

// Adapter parity for trackers (milestone 11, spec section 6; AGENTS.md, "Adapter parity"): the
// rows milestone 11 adds, and for each tracker adapter and fake what it declares on each and how
// `readWorkflow` answers. The panel reads these from the connection's adapter, never from its
// kind, so a tracker that declares one differently from this table, or whose workflow read answers
// otherwise, fails its package's parity test. A new tracker adds its entry here. Milestone 14
// (its spec's section 6, ADR 0077 section 10) adds the rows of its four capabilities.

export const trackerParityRows = [
  "F-008 The magic word",
  "F-008 Rich text",
  "F-008 The JQL filter",
  "F-008 The workflow read",
  "F-160 Ticket types",
  "F-161 Board filters",
  "F-164 Assigning",
  "F-162 Commands in a comment",
] as const;
export type TrackerParityRow = (typeof trackerParityRows)[number];

/** One tracker's answers to the rows: what it declares, and how its `readWorkflow` answers. */
export type TrackerParityEntry = {
  readonly magicWords: boolean;
  readonly richText: TrackerRichText;
  readonly jqlFilter: boolean;
  /** `reads`: the board's workflow (needs `statusGraph`); `unsupported`: no workflow read. */
  readonly readWorkflow: "reads" | "unsupported";
  readonly ticketTypes: boolean;
  readonly boardFilter: boolean;
  readonly assign: boolean;
  readonly commentCommands: boolean;
};

/** Milestone 14's spec, section 6: GitHub Issues has all four; Jira types and assigning; Linear assigning; the tiny tracker none. */
const LINEAR_MILESTONE_14 = { ticketTypes: false, boardFilter: false, assign: true, commentCommands: false } as const;
const JIRA_MILESTONE_14 = { ticketTypes: true, boardFilter: false, assign: true, commentCommands: false } as const;
const NONE_OF_MILESTONE_14 = { ticketTypes: false, boardFilter: false, assign: false, commentCommands: false } as const;

/** Spec section 6's parity tables, milestone 11's rows and milestone 14's, by adapter name. */
export const trackerParityTable: Readonly<Record<string, TrackerParityEntry>> = {
  linear: { magicWords: true, richText: "markdown", jqlFilter: false, readWorkflow: "unsupported", ...LINEAR_MILESTONE_14 },
  jira: { magicWords: false, richText: "adf", jqlFilter: true, readWorkflow: "reads", ...JIRA_MILESTONE_14 },
  "jira-fake": { magicWords: false, richText: "adf", jqlFilter: true, readWorkflow: "reads", ...JIRA_MILESTONE_14 },
  "tiny-tracker": { magicWords: false, richText: "markdown", jqlFilter: false, readWorkflow: "unsupported", ...NONE_OF_MILESTONE_14 },
  // Milestone 13 (F-154, ADR 0076): `Closes owner/repo#N`, Markdown, no query filter, no workflow
  // graph; milestone 14 (ADR 0077): types, the board's filter, assignees and `/ostra` in a comment.
  "github-issues": { magicWords: true, richText: "markdown", jqlFilter: false, readWorkflow: "unsupported", ticketTypes: true, boardFilter: true, assign: true, commentCommands: true },
};

/** Milestone 14's rows: each capability, and its row's name. */
const milestone14Rows = [
  ["ticketTypes", "F-160 Ticket types"],
  ["boardFilter", "F-161 Board filters"],
  ["assign", "F-164 Assigning"],
  ["commentCommands", "F-162 Commands in a comment"],
] as const satisfies readonly (readonly [keyof TrackerParityEntry & keyof TrackerAdapter["capabilities"], TrackerParityRow])[];

/** What doesn't hold of an adapter against the table: empty when it declares and answers as its entry says. */
export const checkTrackerParity = async (
  adapter: TrackerAdapter,
  board: BoardRef,
  table: Readonly<Record<string, TrackerParityEntry>> = trackerParityTable,
): Promise<readonly string[]> => {
  const entry = table[adapter.name];
  if (entry === undefined) {
    return [`${adapter.name}: no entry in the tracker parity table`];
  }
  const problems: string[] = [];
  const { capabilities } = adapter;
  if (capabilities.magicWords !== entry.magicWords) problems.push(`${adapter.name}: F-008 The magic word: declares ${String(capabilities.magicWords)}, the table says ${String(entry.magicWords)}`);
  if (capabilities.richText !== entry.richText) problems.push(`${adapter.name}: F-008 Rich text: declares ${capabilities.richText}, the table says ${entry.richText}`);
  if (capabilities.jqlFilter !== entry.jqlFilter) problems.push(`${adapter.name}: F-008 The JQL filter: declares ${String(capabilities.jqlFilter)}, the table says ${String(entry.jqlFilter)}`);
  const read = await adapter.readWorkflow(board);
  const answered = read.ok ? "reads" : read.error.code === "unsupported" ? "unsupported" : `fails (${read.error.code})`;
  if (answered !== entry.readWorkflow) problems.push(`${adapter.name}: F-008 The workflow read: answers ${answered}, the table says ${entry.readWorkflow}`);
  if (entry.readWorkflow === "reads" && !capabilities.statusGraph) problems.push(`${adapter.name}: F-008 The workflow read: reads a workflow without declaring statusGraph`);
  for (const [capability, row] of milestone14Rows) {
    if (capabilities[capability] !== entry[capability]) problems.push(`${adapter.name}: ${row}: declares ${String(capabilities[capability])}, the table says ${String(entry[capability])}`);
  }
  return problems;
};
