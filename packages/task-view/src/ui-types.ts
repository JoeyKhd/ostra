import type { UIMessage } from "ai";
import { z } from "zod";

import {
  approvalDecisionSchema,
  approvalIdSchema,
  approvalOptionSchema,
  memberIdSchema,
  optionIdSchema,
} from "@ostra/protocol";
import type {
  AppProcessReason,
  AppProcessState,
  AttachmentId,
  AttachmentKind,
  AttachmentSkipReason,
  AttachmentSource,
  BlobId,
  BudgetScope,
  DraftId,
  EffortLevel,
  FileLeftOutReason,
  FileSkipReason,
  FileTextFailureReason,
  ImagesNotSent,
  MemberId,
  MessageFileId,
  MessageDelivery,
  MessageDeliveryState,
  MessageIntent,
  SubscriptionWindow,
  NoBrowserReason,
  PlanEntry,
  PreviewTarget,
  QuestionField,
  QuestionId,
  RepoId,
  ReviewRunId,
  SessionId,
  SessionOutcome,
  StopReason,
  TaskEventOf,
  ToolInput,
  ToolOutput,
  TurnId,
  TurnMode,
  TurnOrigin,
  TypedToolKind,
  UserMessageFile,
} from "@ostra/protocol";

// The AI SDK's UIMessage with ostra's generics, derived from the protocol's Zod schemas and never
// typed again by hand (ADR 0036). `ai` is an `import type` dependency only, so it's erased.
// Ported from spikes/live-stream-and-task-view/src/shared/ui-types.ts, with milestone 1's parts.

/** The tools with a typed part: `tool-read`, `tool-edit`, `tool-execute`. Every other kind is a `dynamic-tool`. */
export type TaskUITools = {
  [K in TypedToolKind]: { input: ToolInput<K>; output: ToolOutput<K> };
};

/**
 * An approval's settled state. It rides in `toolMetadata` of the tool part, so a request that
 * closed without a decision still shows its receipt (spike 7, surprise 5).
 */
export const approvalReceiptSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("answered"),
    decision: approvalDecisionSchema,
    optionId: optionIdSchema,
    by: memberIdSchema,
    /** Milestone 10 (F-151): a deny gave a reason (`, with a reason` on its run's line). Only that it did: the words stay in the log. */
    withReason: z.literal(true).optional(),
  }),
  z.strictObject({ state: z.literal("auto"), ruleId: z.string() }),
  z.strictObject({ state: z.literal("closed"), reason: z.enum(["cancelled", "expired"]) }),
]);
export type ApprovalReceipt = z.infer<typeof approvalReceiptSchema>;

export type ApprovalStatus = { readonly state: "pending" } | ApprovalReceipt;

export const approvalDescriptorSchema = z.strictObject({
  options: z.array(approvalOptionSchema),
  receipt: approvalReceiptSchema.optional(),
});
export type ApprovalDescriptor = z.infer<typeof approvalDescriptorSchema>;

/** What a tool part's `toolMetadata` holds when the call asked for an approval. */
export const approvalMetadataSchema = z.strictObject({
  approval: z.strictObject({ id: approvalIdSchema, descriptor: approvalDescriptorSchema }),
});
export type ApprovalMetadata = z.infer<typeof approvalMetadataSchema>;

/**
 * The events the thread shows as a one-line system row. Milestone 10 (F-151): `runner.connected`
 * and `session.config_changed` stay in the type but no fold makes their row: they're bookkeeping,
 * kept in the Event log.
 */
export type SystemEvent = TaskEventOf<
  | "runner.connected"
  | "runner.lost"
  | "session.restored"
  | "session.crashed"
  | "session.config_changed"
  | "turn.cancel_requested"
  // F-155 (2026-12-10): history lines outside the turns: a person's approval on the code host, and
  // a code task's AI review result.
  | "pr.reviewed"
  | "review.submitted"
>;

export type QuestionStatus =
  | { readonly state: "open" }
  | {
      readonly state: "answered";
      readonly answers: Readonly<Record<string, string>>;
      readonly answeredBy: MemberId;
    }
  | { readonly state: "closed"; readonly closedReason: "cancelled" | "expired" | "declined" };

export type QuestionData = {
  readonly questionId: QuestionId;
  readonly message: string;
  readonly fields: readonly QuestionField[];
  readonly status: QuestionStatus;
};

export type SetupOutputLine = { readonly stream: "stdout" | "stderr"; readonly text: string };

/** The environment's setup script for one session (F-050), as one row. */
export type SetupData = {
  readonly sessionId: SessionId;
  readonly state: "running" | "succeeded" | "failed";
  readonly output: readonly SetupOutputLine[];
  readonly exitCode?: number | null;
  readonly durationMs?: number;
  /** Milestone 3 (F-051): on `host`, whether the project's dependency cache was warm or cold for this box. */
  readonly dependencyCache?: "warm" | "cold";
};

export type PullRequestData = {
  readonly repoId: RepoId;
  readonly url: string;
  readonly number: number;
  /** The title the agent set through the MCP tool, when it set one. */
  readonly title?: string;
};

/** Milestone 10 (F-151): ostra's checks in the box after a turn, counted. `failed` holds every one that didn't pass (timed out or errored too). */
export type CheckCounts = { readonly passed: number; readonly failed: number; readonly total: number };

export type PushedData = {
  readonly repoId: RepoId;
  readonly branch: string;
  readonly headSha: string;
  readonly ref: string;
  /**
   * True for the hidden `refs/ostra/wip/<taskId>` ref that holds unfinished work. Since milestone 10
   * that push is no part (its commit is the turn's `meta.saved.hiddenRefs`), so a part reads false.
   */
  readonly hidden: boolean;
  /**
   * Milestone 10 (F-151): the turn's checks in the box, counted from its `session.saved`, which ran
   * before this push; `null` when no check ran, or the push stands outside any turn.
   */
  readonly checks: CheckCounts | null;
  /** Milestone 10 (F-151): the PR this push opened, when `pr.opened` for its repo follows it in the turn. */
  readonly firstPr: PullRequestData | null;
};

export type PullRequestTextData = {
  readonly repoId: RepoId;
  readonly title: string;
  readonly body: string;
};

export type SessionEndData = {
  readonly sessionId: SessionId;
  readonly outcome: SessionOutcome;
  readonly repos: readonly { readonly repoId: RepoId; readonly ahead: boolean }[];
};

/** `memberId: null`: nobody drives now (a removed member's tasks, ADR 0053). */
export type DriverChangeData = { readonly memberId: MemberId | null; readonly byMemberId: MemberId };

/** The driver changed the task's reasoning level (F-137, `effort.changed`). */
export type EffortChangeData = {
  readonly from: EffortLevel;
  readonly to: EffortLevel;
  readonly memberId: MemberId;
  /** A turn was running, so the change applies from the next one (ADR 0066). */
  readonly duringTurn: boolean;
  /** When it was recorded, in ms since the epoch. */
  readonly at: number;
};

/** Files the agent left outside every repo (Q133): their names, and how many more. Empty: they're gone. */
export type FilesOutsideReposData = { readonly paths: readonly string[]; readonly more: number };

/**
 * Work saved after a turn (`session.saved`): the archive's size, and the hidden refs. Milestone 10
 * (F-151): no fold makes this part any more; the facts are the turn's `meta.saved` (`TurnSaved`).
 */
export type SavedData = {
  readonly turnOrdinal: number;
  /** The session archive's size in bytes, or `null` when its upload failed. */
  readonly archiveBytes: number | null;
  /** The hidden ref's commit per repo that has one. */
  readonly hiddenRefs: readonly string[];
  /** Repos whose unfinished work wasn't saved. */
  readonly unsaved: number;
};

/** A runaway limit that stopped the session (`session.limit_reached`, F-068). */
export type LimitData = { readonly limit: "max-duration" | "stall" | "spend-cap"; readonly observed: number };

/**
 * Minor 3 (F-037, ADR 0055): the budget gate held a turn (`turn.held`), or the held turns went
 * (`turn.released`). The thread words it with the task's project and the month it was held in.
 */
export type HeldData = {
  readonly origin: TurnOrigin;
  readonly scope: BudgetScope;
  /** When it was recorded, in ms since the epoch: the month it names. */
  readonly at: number;
};
export type ReleasedData = { readonly at: number };

/** Minor 3 (F-111): the agent proposed a note for memory (`memory.proposed`); nothing reaches an agent until a member decides. */
export type MemoryProposedData = { readonly proposalId: string; readonly title: string };

/** Minor 2 (F-053, F-111): an accepted `@ostra` PR comment (`pr.comment_received`), by its seq; its text is the member message's. */
export type PrCommentData = { readonly seq: number; readonly url: string; readonly login: string; readonly path: string | null; readonly line: number | null };

/** The ticket's files, written into the workspace for the agent (`ticket.files_ready`). */
export type TicketFilesData = { readonly paths: readonly string[] };

/** Milestone 10 (F-151): where ostra posted a review (`review.posted`): the PR and the review's address. */
export type ReviewPostData = { readonly repoId: RepoId; readonly prNumber: number; readonly url: string };

/**
 * Milestone 10 (F-151): a review task's hand-in (`review.submitted`), in the turn that handed it in:
 * the findings' counts and where ostra posted it. A second hand-in for a round already in is
 * `repeat: true`, with the round's counts as first handed in and the same posts: nothing changed.
 */
export type ReviewData = {
  readonly reviewRunId: ReviewRunId;
  readonly blocking: number;
  readonly nits: number;
  readonly repeat: boolean;
  readonly posted: readonly ReviewPostData[];
};

/**
 * Milestone 10 (F-151): a refine task's draft (`draft.submitted`), in the turn that handed it in.
 * The counts are `null` on an event written before protocol minor 9.
 */
export type DraftData = {
  readonly draftId: DraftId;
  readonly version: number;
  readonly acceptanceCriteria: number | null;
  readonly subTickets: number | null;
};

/**
 * Milestone 8 (F-121): one screenshot or recording, as its `attachment.added` event names it. The
 * panel shows it only once the task's attachments list it too (core stores a row for a valid one).
 * The caption is the agent's words: text, never markup, and never logged.
 */
export type AttachmentItem = {
  readonly attachmentId: AttachmentId;
  readonly kind: AttachmentKind;
  readonly source: AttachmentSource;
  readonly target: PreviewTarget;
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number | null;
  readonly frameCount: number | null;
  readonly caption: string | null;
  /** The browser and the version that took it (F-121). */
  readonly browser: { readonly name: string; readonly version: string };
  /** A member's from the pane. */
  readonly memberId: MemberId | null;
  /** When it was recorded, in ms since the epoch. */
  readonly at: number;
};

/**
 * F-121: pictures at their place in a turn: a run of screenshots one after another, or one
 * recording. The after-turn screenshots come at the turn's end; a member's from the pane is a row
 * of its own, outside any turn.
 */
export type AttachmentsData = {
  readonly kind: AttachmentKind;
  readonly source: AttachmentSource;
  readonly items: readonly AttachmentItem[];
  /** The turn's last run: the line saying where they're kept goes under it. */
  readonly lastInTurn: boolean;
  /** The turn they were taken in, and when it started; `null` for a member's. */
  readonly turnId: TurnId | null;
  readonly turnAt: number | null;
};

/** Ticket 13: pictures ostra was to take itself weren't taken (`attachment.skipped`). */
export type AttachmentSkippedData = { readonly source: "after-turn" | "member"; readonly reason: AttachmentSkipReason; readonly count: number };

/**
 * F-140: an app process in the box, one line per start that updates in place (`app.process`):
 * starting, ready, then exited, failed or stopped. A failed one names its log's tail, a blob of the
 * task; the log itself is never in the event.
 */
export type AppProcessData = {
  readonly name: string;
  readonly port: number;
  readonly state: AppProcessState;
  readonly exitCode: number | null;
  readonly reason: AppProcessReason | null;
  readonly logBlobId: BlobId | null;
  /** How long it took from `starting` to `ready`, in ms; `null` until it's ready. */
  readonly readyAfterMs: number | null;
};

/** F-121: the box has no browser (`app.browser`), shown once per task. */
export type NoBrowserData = { readonly reason: NoBrowserReason };

/**
 * Milestone 9 (F-148, F-150, ticket 14): one of a message's files as the thread draws it: what its
 * `user.message` recorded (`UserMessageFile`: its safe name, kind, detected type, size, whose, and
 * whether it went as an image), where it downloads (`null` once its blob is gone), and its text's
 * words (`ready`) or why it has none (`failed`), `null` otherwise.
 */
export type MessageFileView = Omit<UserMessageFile, "textWords" | "textReason"> & {
  readonly downloadPath: string | null;
  readonly textWords: number | null;
  readonly textReason: FileTextFailureReason | null;
};

/** A file the limits left out of a message, by its safe name, with why, and its size when known. */
export type MessageFileLeftOut = { readonly name: string; readonly reason: FileLeftOutReason; readonly size: number | null };

/** A file the runner couldn't write into the box (`files.written`'s `skipped`), by its safe name, with why. */
export type MessageFileSkipped = { readonly fileId: MessageFileId; readonly name: string; readonly reason: FileSkipReason };

/**
 * Milestone 9 (F-148, ticket 14): a member's message's files, under its text: the files in its
 * order, what the limits left out, why its images went as files only (the model, or the agent:
 * the event's, or the runner's word that the agent advertised no images), and what the runner
 * couldn't write into the box. `seq` is the message's number in the task's log: its files' folder,
 * `.ostra/attachments/<seq>/`.
 */
export type MessageFilesData = {
  readonly seq: number;
  readonly files: readonly MessageFileView[];
  readonly leftOut: readonly MessageFileLeftOut[];
  readonly imagesNotSent: ImagesNotSent | null;
  readonly skipped: readonly MessageFileSkipped[];
};

export type TaskDataParts = {
  plan: { entries: PlanEntry[] };
  question: QuestionData;
  compaction: { status: "running" | "done"; summary?: string };
  setup: SetupData;
  pushed: PushedData;
  "pr-text": PullRequestTextData;
  pr: PullRequestData;
  "session-end": SessionEndData;
  driver: DriverChangeData;
  effort: EffortChangeData;
  "files-outside": FilesOutsideReposData;
  saved: SavedData;
  limit: LimitData;
  held: HeldData;
  released: ReleasedData;
  "memory-proposed": MemoryProposedData;
  "pr-comment": PrCommentData;
  "ticket-files": TicketFilesData;
  attachments: AttachmentsData;
  "attachment-skipped": AttachmentSkippedData;
  "app-process": AppProcessData;
  "no-browser": NoBrowserData;
  "message-files": MessageFilesData;
  review: ReviewData;
  draft: DraftData;
  system: { seq: number; event: SystemEvent };
  unsupported: { seq: number; rawKind: string; acp: boolean };
  problem: { seq: number; text: string };
};

export type TokenCounts = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** True when any count in the sum was the key proxy's estimate. */
  readonly estimated: boolean;
  /** Minor 3 (F-137): the reasoning tokens inside `outputTokens`, when the endpoint reported any. */
  readonly reasoningTokens?: number;
};

/**
 * F-138: a subagent's state on the page, from its agent's reports: at work, waiting on a person
 * for one of its calls, done, failed, or stopped (interrupted, or its box ended).
 */
export type SubagentState = "running" | "needs-approval" | "done" | "failed" | "stopped";

/** A tool call's part, as the thread draws it: what a subagent's calls are, in its window. */
export type TaskToolPart = Extract<TaskUIPart, { toolCallId: string }>;

/** One round of a subagent: what it was asked, its calls and its answer. A follow-up adds one. */
export type SubagentRound = {
  /** The call that asked it, or `null` when its start never arrived. */
  readonly toolCallId: string | null;
  readonly prompt: string;
  /** When it was asked, in ms since the epoch. */
  readonly askedAt: number | null;
  readonly calls: readonly TaskToolPart[];
  /** Its last message: the answer. `null` until it says one. */
  readonly answer: string | null;
};

/** One subagent of a turn, for the badge and the window (F-138). */
export type SubagentNode = {
  readonly id: string;
  /** The subagent that started it; `null`: the main agent. */
  readonly parentId: string | null;
  readonly depth: number;
  /** The agent's own name for its kind (`explore`, `general`); `null` when its start never arrived. */
  readonly type: string | null;
  readonly description: string;
  readonly state: SubagentState;
  /** A failed subagent's error, in its agent's words. */
  readonly error?: string;
  readonly startedAt: number | null;
  /** When it ended; `null` while it runs. */
  readonly endedAt: number | null;
  /** The call that started it (its first round's). */
  readonly startedBy: string | null;
  readonly rounds: readonly SubagentRound[];
  /** Its calls, every round's. */
  readonly callCount: number;
  /** The subagents it started, in start order. */
  readonly children: readonly string[];
  /** Its start never arrived: it shows under the main agent, with a note, so nothing is lost. */
  readonly orphan: boolean;
};

/** A turn's subagents, nested ones included, as one tree under the main agent. */
export type SubagentTree = {
  /** Depth first, each parent before its children, in start order: the window's order. */
  readonly nodes: readonly SubagentNode[];
  /** The main agent's own calls in the turn. */
  readonly rootCalls: number;
  readonly counts: {
    readonly total: number;
    readonly running: number;
    readonly needsApproval: number;
    readonly failed: number;
    readonly stopped: number;
    readonly done: number;
  };
};

export type TaskMessageMeta = {
  firstSeq: number;
  lastSeq: number;
  sessionId?: SessionId;
  /** When its first event was recorded, in ms since the epoch: the time in the message's header. */
  at?: number;
  turnId?: TurnId;
  turnState?: "running" | "ended" | "failed";
  /** Milestone 3 (F-063): a plan turn's mode, so its header reads "Planning". Missing means a build turn. */
  turnMode?: TurnMode;
  /** Minor 3 (F-137): the reasoning level the turn ran at. Missing means `default`. */
  effort?: EffortLevel;
  /** Minor 3: the level asked for, when the clamp changed it (ADR 0066). */
  adjustedFrom?: EffortLevel;
  stopReason?: StopReason;
  error?: string;
  author?: {
    memberId: MemberId;
    delivery: MessageDelivery;
    /** Where the message stands now, from the log (ticket 19): a queued one reads "delivered after the turn" once its turn starts. Missing on an optimistic message. */
    deliveryState?: MessageDeliveryState;
    /** Minor 3 (F-037): the budget gate holds the turn this message would start, until a raise releases it. */
    held?: boolean;
    reopen?: boolean;
    replayed?: boolean;
    /** A replayed message: the sequence of the message it sends again, which names what that one carried. */
    replayOf?: number;
    /** Milestone 3 (ticket 46): why ostra sent it for the member (diff comments, update branch, a PR comment, fix checks, keep working). A replay keeps the first's. */
    intent?: MessageIntent;
  };
  optimistic?: boolean;
  /** The key proxy's counts for this turn (F-089): what spend comes from. */
  usage?: TokenCounts;
  /** The agent's own context figure, once per turn: the context meter only (Q124). */
  context?: { used: number; size: number };
  /** When the turn ended, in ms since the epoch: its time in the subagents' window (F-138). */
  endedAt?: number;
  /**
   * Milestone 12 (F-018): the turn ended at a member's subscription's usage limit, never failed:
   * the window that binds, and its reset (`null` when the reply named none). Core moves on or waits.
   */
  limit?: { window: SubscriptionWindow; resetAt: number | null };
  /** F-138: the subagents the turn started, as a tree. Missing when it started none. */
  subagents?: SubagentTree;
  /**
   * Milestone 10 (F-151): the task's turn number, from 1, in `turn.started` order across all its
   * sessions, so a reopen's turn continues the count. Missing on a turn whose start never came.
   */
  ordinal?: number;
  /** Milestone 10 (F-151): the turn's spend, as `tasks.get` priced it (`FoldOptions.turnSpend`). Missing until it's priced. */
  spend?: TurnSpend;
  /** Milestone 10 (F-151): the work saved after the turn (its `session.saved`). Missing until it's saved. */
  saved?: TurnSaved;
  /** Milestone 10 (F-151): on the session's last turn, how the session ended (`session.ended`). */
  ended?: TurnEnded;
  /**
   * Milestone 10 (F-151): each step's start and end, by a tool part's `toolCallId` (the main agent's
   * and its subagents', so the subagents' window finds theirs too) and by `thoughtTimeKey(n)` for
   * the turn's n-th reasoning part (0-based). Missing on a turn with no step.
   */
  stepTimes?: Readonly<Record<string, StepTime>>;
};

/** Milestone 10 (F-151): a turn's spend in micro-USD, priced in core; `estimated` when the key proxy estimated some of its tokens. */
export type TurnSpend = { readonly microUsd: number; readonly estimated: boolean };

/** Milestone 10 (F-151): what `session.saved` says of its turn, for the footer, the tooltip and the panel. */
export type TurnSaved = {
  /** The session archive's size in bytes, or `null` when its upload failed. */
  readonly archiveBytes: number | null;
  /** The hidden ref's commit per repo that has one. */
  readonly hiddenRefs: readonly string[];
  /** Repos whose unfinished work wasn't saved. */
  readonly unsaved: number;
  /** The checks run in the box after the turn, counted; `null` when none ran. */
  readonly checks: CheckCounts | null;
};

/** Milestone 10 (F-151): how a session ended (`session.ended`): with changes to push or without, and each repo's branch. */
export type TurnEnded = {
  readonly outcome: SessionOutcome;
  readonly repos: readonly { readonly repoId: RepoId; readonly ahead: boolean }[];
};

/**
 * Milestone 10 (F-151): when a step started and ended, in ms since the epoch (each peer's clock, as
 * it stored the events). `endedAt` is `null` while it runs or waits on an approval; a call that was
 * denied or closed ends when that happened, and one its turn left open ends with the turn (ended,
 * cancelled or failed, or its session ended or crashed). Never before it started: an end on core's
 * clock is held at the start. A thought's start and end are both its runner's times.
 */
export type StepTime = {
  readonly startedAt: number;
  readonly endedAt: number | null;
  /**
   * When its approval let it run (a member's answer or a rule's, on core's clock), never before its
   * start: how long it ran leaves out the wait. Missing on a call no approval held.
   */
  readonly answeredAt?: number;
};

/** The `stepTimes` key of a turn's reasoning part, by its place among the turn's reasoning parts (from 0). */
export const thoughtTimeKey = (index: number): string => `thought:${String(index)}`;

export type TaskUIMessage = UIMessage<TaskMessageMeta, TaskDataParts, TaskUITools>;
export type TaskUIPart = TaskUIMessage["parts"][number];
export type TaskDataPart = Extract<TaskUIPart, { type: `data-${string}` }>;
