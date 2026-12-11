import { z } from "zod";

import {
  approvalIdSchema,
  approvalRuleIdSchema,
  attachmentIdSchema,
  automationIdSchema,
  blobIdSchema,
  boxIdSchema,
  budgetIdSchema,
  checkIdSchema,
  claudeSubscriptionIdSchema,
  clientMessageIdSchema,
  diffCommentIdSchema,
  draftIdSchema,
  environmentProposalIdSchema,
  memberIdSchema,
  messageFileIdSchema,
  modelIdSchema,
  noteIdSchema,
  optionIdSchema,
  previewLinkIdSchema,
  previewViewIdSchema,
  proposalIdSchema,
  providerIdSchema,
  questionIdSchema,
  repoIdSchema,
  reviewRunIdSchema,
  runnerIdSchema,
  screenshotRequestIdSchema,
  segmentIdSchema,
  sessionIdSchema,
  snapshotIdSchema,
  subagentIdSchema,
  taskApprovalRuleIdSchema,
  taskIdSchema,
  ticketKeySchema,
  toolCallIdSchema,
  turnIdSchema,
} from "../ids.ts";
import {
  branchNameSchema,
  epochMsSchema,
  gitShaSchema,
  httpUrlSchema,
  imageDigestSchema,
  leaseEpochSchema,
  serviceNameSchema,
  sessionSeqSchema,
  taskSeqSchema,
} from "../common.ts";
import { effortLevelSchema } from "../agent/effort.ts";
import { approvalSubjectSchema, taskRuleSchema } from "../agent/rules.ts";
import { subscriptionRefusalStatusSchema, subscriptionUsageSchema, subscriptionWindowSchema } from "../agent/subscription.ts";
import { memoryNoteTitleSchema, memoryUseViaSchema } from "../memory/notes.ts";
import { blobRefSchema } from "../runner/blobs.ts";
import {
  appLabelSchema,
  appPathSchema,
  appPortSchema,
  appProcessNameSchema,
  appProcessReasonSchema,
  appProcessStateSchema,
  attachmentKindSchema,
  attachmentSkipReasonSchema,
  attachmentSourceSchema,
  boxBrowserSchema,
  captionSchema,
  noBrowserReasonSchema,
  previewKeySchema,
  previewSourceSchema,
  previewTargetSchema,
} from "../task/app.ts";
import { runnerLimits } from "../runner/limits.ts";
import { previewOpenRefusalSchema } from "../runner/preview.ts";
import {
  fileNotesSchema,
  fileSkipReasonSchema,
  imagesAsFilesReasonSchema,
  imagesNotSentSchema,
  ticketContextReadSchema,
  userMessageFileSchema,
} from "../task/files.ts";
import { prTitleSchema } from "./pr-title.ts";
import { toolKindSchema } from "./tools.ts";

// ostra's event union (ADR 0018, ADR 0035, ADR 0036): one thing the agent or ostra did in a
// session. The runner, the server and the panel all import it. ostra owns this format, so every
// object refuses unknown fields. Vendor formats (ACP) are mapped into it by the runner, which
// tolerates unknown fields on its side (ticket 09). Ported from
// spikes/live-stream-and-task-view/src/shared/events.ts, with milestone 1's kinds added.

/** Why a turn ended, as ACP reports it. */
export const stopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
export type StopReason = z.infer<typeof stopReasonSchema>;

/** ACP's kinds of permission option. */
export const approvalOptionKindSchema = z.enum([
  "allow-once",
  "allow-always",
  "reject-once",
  "reject-always",
]);
export type ApprovalOptionKind = z.infer<typeof approvalOptionKindSchema>;

/** The three answers a member sees (ADR 0036, F-026). The agent is always answered "once". */
export const approvalDecisionSchema = z.enum(["allow_once", "allow_task", "deny"]);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

export const approvalOptionSchema = z.strictObject({
  optionId: optionIdSchema,
  label: z.string().max(500),
  kind: approvalOptionKindSchema,
  decision: approvalDecisionSchema,
});
export type ApprovalOption = z.infer<typeof approvalOptionSchema>;

export const planEntrySchema = z.strictObject({
  content: z.string(),
  priority: z.enum(["high", "medium", "low"]),
  status: z.enum(["pending", "in_progress", "completed"]),
});
export type PlanEntry = z.infer<typeof planEntrySchema>;

/** A question field's ID, as its agent names it. */
const questionFieldIdSchema = z.string().min(1).max(200);

/** The most fields of one answer given in a member's own words (`question.answered`'s `other`, minor 9). */
export const QUESTION_OTHER_MAX = 100;

/** One field of a question the agent asked (ACP `elicitation.form`). */
export const questionFieldSchema = z.strictObject({
  id: questionFieldIdSchema,
  label: z.string().max(2000),
  type: z.enum(["text", "select"]),
  options: z.array(z.string().max(500)).max(100).optional(),
});
export type QuestionField = z.infer<typeof questionFieldSchema>;

/** How a member's message reached the agent (ADR 0036). */
export const messageDeliverySchema = z.enum(["immediate", "queued", "after-interrupt"]);
export type MessageDelivery = z.infer<typeof messageDeliverySchema>;

/** A block of agent output that isn't text. */
export const contentBlockSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("image"), mediaType: z.string(), url: z.string() }),
  z.strictObject({ type: z.literal("resource_link"), uri: z.string(), title: z.string() }),
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

/** Whether a session ended with changes to push, which decides PR or needs-you (F-030, F-065). */
export const sessionOutcomeSchema = z.enum(["with-changes", "without-changes"]);
export type SessionOutcome = z.infer<typeof sessionOutcomeSchema>;

const tokenCount = z.number().int().nonnegative();

/** The longest a provider's rate limit holds new dispatches, whatever its `Retry-After` said. */
export const RATE_LIMIT_HOLD_MAX_SECONDS = 3600;
/** The hold when the provider answered with a rate limit but didn't say for how long. */
export const RATE_LIMIT_HOLD_DEFAULT_SECONDS = 30;

/** The largest piece of setup output in one event; longer output is split. */
export const SETUP_OUTPUT_MAX_CHARS = 16_384;

// ---------- protocol minor 1's vocabularies (milestone 2) ----------

/**
 * How a reopened session came back (ADR 0039's three steps): the same box (`resumed`), a fresh box
 * from the session archive and the hidden ref (`restored`), or the rebuild template (`rebuilt`).
 */
export const restoreOriginSchema = z.enum(["resumed", "restored", "rebuilt"]);
export type RestoreOrigin = z.infer<typeof restoreOriginSchema>;

/** What happened to the saved work in progress on a restore (ADR 0039, Q150). */
export const hiddenRefOutcomeSchema = z.enum([
  /** The hidden ref was restored, and the branch's newer commits merged in. */
  "applied",
  /** There was no hidden ref to restore. */
  "none",
  /** Merging the branch's newer commits conflicted: nothing restored, the branch's head checked out. */
  "conflict",
]);
export type HiddenRefOutcome = z.infer<typeof hiddenRefOutcomeSchema>;

/** What became of the box the task ran on before, so the thread can say why it moved. */
export const previousBoxSchema = z.enum(["kept", "released", "lost"]);
export type PreviousBox = z.infer<typeof previousBoxSchema>;

/** Why a session crashed (F-047): the agent's process died, or the box itself went away. */
export const crashCauseSchema = z.enum(["agent_exited", "box_lost"]);
export type CrashCause = z.infer<typeof crashCauseSchema>;

/** The runaway limits (F-068). Core times the first two; the runner's key proxy enforces the third. */
export const sessionLimitSchema = z.enum(["max-duration", "stall", "spend-cap"]);
export type SessionLimit = z.infer<typeof sessionLimitSchema>;

/** A file name inside the ticket folder: one segment, no `..`, no separators. */
export const ticketFileNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!\.{1,2}$)[A-Za-z0-9._ -]+$/, "one file name inside the ticket folder");

/** The workspace folder ticket files are written to; the workspace's git excludes it (spec section 11, item 9). */
export const TICKET_FILES_DIR = ".ostra/ticket";

/**
 * The content types a ticket file is written for (spec section 11, item 9, a working value), and
 * each one's extension: images and PDFs. Anything else is skipped.
 */
export const TICKET_FILE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
};

/**
 * A ticket file's name in `TICKET_FILES_DIR` (ticket 26): made from its blob ID and content type,
 * never from the ticket's text, so core names the same file in the prompt (`contextFiles[].path`)
 * as the runner writes. `null` for a type that isn't written.
 */
export const ticketFileNameFor = (blobId: string, contentType: string): string | null => {
  const extension = TICKET_FILE_EXTENSIONS[contentType.toLowerCase()];
  if (extension === undefined) {
    return null;
  }
  const stem = blobId.replace(/[^A-Za-z0-9-]/g, "-").replace(/^-+/, "").slice(0, 120);
  return `${stem === "" ? "file" : stem}.${extension}`;
};

/** Why a ticket file wasn't written (minor 2, on `ticket.files_ready`). */
export const ticketFileSkipReasonSchema = z.enum([
  /** Not an image or a PDF. */
  "type-not-allowed",
  /** The bulk path didn't give it. */
  "download-failed",
  /** Its bytes didn't match their digest or their size. */
  "digest-mismatch",
  /** It couldn't be written into the workspace. */
  "write-failed",
]);
export type TicketFileSkipReason = z.infer<typeof ticketFileSkipReasonSchema>;

/** One repo's state after a turn, in `session.saved`. */
export const savedRepoSchema = z.strictObject({
  repoId: repoIdSchema,
  /** The branch's head after the push, or `null` when nothing was ever committed or the push failed. */
  headSha: gitShaSchema.nullable(),
  /** Whether the branch is ahead of its base. */
  ahead: z.boolean(),
  /** The commit `refs/ostra/wip/<taskId>` points at, or `null` when the save failed. */
  hiddenRefSha: gitShaSchema.nullable(),
});
export type SavedRepo = z.infer<typeof savedRepoSchema>;

// ---------- the events whose shape changed in minor 1 ----------

const userMessageV0 = z.strictObject({
  kind: z.literal("user.message"),
  memberId: memberIdSchema,
  clientMessageId: clientMessageIdSchema,
  /** The member's text. Never logged. */
  text: z.string(),
  delivery: messageDeliverySchema,
});

const userMessage = userMessageV0.extend({
  /** Minor 1: the member's message a lost box never answered, replayed as a new session's first prompt. */
  replayed: z.literal(true).optional(),
  /** Minor 1: the message a reopen wrote, for the thread's reopen tag. */
  reopen: z.literal(true).optional(),
});

const sessionRestoredV0 = z.strictObject({ kind: z.literal("session.restored") });

const sessionRestored = sessionRestoredV0.extend({
  /** Minor 1: which of ADR 0039's steps brought the session back. Missing on a minor-0 event. */
  origin: restoreOriginSchema.optional(),
  /** Minor 1: how many `session/load` updates were replay, never stored as new events. */
  replayedUpdates: z.number().int().nonnegative().optional(),
  /** Minor 1: what became of the saved work in progress. */
  hiddenRef: hiddenRefOutcomeSchema.optional(),
  /** Minor 1: what became of the box before this one. */
  previousBox: previousBoxSchema.optional(),
});

const sessionCrashedV0 = z.strictObject({ kind: z.literal("session.crashed"), error: z.string().max(4000) });

const sessionCrashed = sessionCrashedV0.extend({
  /** Minor 1: whether the agent died or the box went away. */
  cause: crashCauseSchema.optional(),
});

// ---------- the events new in minor 1 ----------

const sessionSaved = z.strictObject({
  kind: z.literal("session.saved"),
  /** The turn this save followed, from 1 within the session. */
  turnOrdinal: z.number().int().positive(),
  repos: z.array(savedRepoSchema),
  /** The uploaded session archive, or `null` when its export or upload failed. That never fails the turn. */
  archive: blobRefSchema.nullable(),
});

const sessionLimitReached = z.strictObject({
  kind: z.literal("session.limit_reached"),
  limit: sessionLimitSchema,
  /** What was measured: minutes, micro-USD or tokens. A number, never content. */
  observed: z.number().nonnegative(),
});

const ticketFilesReady = z.strictObject({
  kind: z.literal("ticket.files_ready"),
  /** Each file written under `TICKET_FILES_DIR`, by its name there and its blob. */
  files: z
    .array(z.strictObject({ path: ticketFileNameSchema, blobId: blobIdSchema }))
    .max(runnerLimits.ticketFilesMax),
});

/**
 * One name in the workspace root (Q133, milestone 2's ticket 44): a file or a folder beside the
 * repos' checkouts, top level only, never a path that climbs or descends.
 */
export const workspaceEntryNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => name !== "." && name !== ".." && !/[/\\\u0000]/.test(name), "a name in the workspace root, with no separator");

/**
 * Files the agent left in the workspace root, outside every repo (Q133): no branch, hidden ref or
 * PR carries them. At most `filesOutsideReposMax` names, and how many more there were. Sent when
 * the set changes, an empty list when they're gone. The names are content: never logged.
 */
const workspaceFilesOutsideRepos = z.strictObject({
  kind: z.literal("workspace.files_outside_repos"),
  paths: z.array(workspaceEntryNameSchema).max(runnerLimits.filesOutsideReposMax),
  more: z.number().int().nonnegative(),
});

// ---------- protocol minor 2's vocabularies (milestone 3) ----------

/** How a turn runs (ADR 0049, F-063): a plan turn reads and never writes; a build turn works. */
export const turnModeSchema = z.enum(["plan", "build"]);
export type TurnMode = z.infer<typeof turnModeSchema>;

/**
 * Why a member's message was written, minors 2 to 4 (milestone 3): typed in the composer, or
 * rendered by ostra from diff comments, "Update branch", a plan revision, an `@ostra` comment,
 * "Ask the agent to fix" or "Keep working". Kept for the codecs of a minor-4 peer.
 */
export const messageIntentSchemaV4 = z.enum([
  "message",
  "diff-comments",
  "update-branch",
  "plan-revision",
  "pr-comment",
  "fix-checks",
  "keep-working",
]);

/**
 * Why a message was written, minors 5 to 7: minor 2's, with milestone 6's rounds and follow-ups
 * (ADR 0041, ADR 0057, ADR 0058): a failing CI's round (`fix-ci`), an AI review's blocking findings
 * (`fix-findings`), a reviewer's "changes requested" on the code host (`changes-requested`), and a
 * member's follow-up from the tracker's agent session (`linear-follow-up`). The thread draws each
 * with its own marker. A minor-4 peer is sent none of the new four: its `steer` loses the intent,
 * which reads as `message`. Kept for the codecs of a minor-7 peer.
 */
export const messageIntentSchemaV7 = z.enum([
  ...messageIntentSchemaV4.options,
  "fix-ci",
  "fix-findings",
  "changes-requested",
  "linear-follow-up",
]);

/**
 * Why a message was written, at the current minor (8): minor 5's, with a ticket's changes since
 * the agent last read it (`ticket-update`, F-149, ADR 0070): ostra's words around the ticket's new
 * text, on a reopen or a member's "Send ticket updates". A minor-7 peer is sent it as `message`.
 */
export const messageIntentSchema = z.enum([...messageIntentSchemaV7.options, "ticket-update"]);
export type MessageIntent = z.infer<typeof messageIntentSchema>;

/** Whether a peer at `minor` knows an intent: milestone 6's four are new in minor 5, `ticket-update` in minor 8. */
export const messageIntentSupportedAt = (intent: MessageIntent, minor: number): boolean =>
  minor >= 8 || (minor >= 5 && messageIntentSchemaV7.safeParse(intent).success) || messageIntentSchemaV4.safeParse(intent).success;

/** A check's result (ADR 0052, F-054). */
export const checkStatusSchema = z.enum(["passed", "failed", "timed-out", "error"]);
export type CheckStatus = z.infer<typeof checkStatusSchema>;

/** Why a snapshot build failed (F-051, ADR 0038). `secret-found`: the image scan found a setup secret's value. */
export const snapshotFailureReasonSchema = z.enum(["setup-failed", "secret-found", "build-failed"]);
export type SnapshotFailureReason = z.infer<typeof snapshotFailureReasonSchema>;

/** The rule that asked for an approval, for the card and the receipt (ADR 0049). */
export const approvalRuleRefSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("profile"), ruleId: approvalRuleIdSchema, name: z.string().min(1).max(200) }),
  z.strictObject({ source: z.literal("task"), ruleId: taskApprovalRuleIdSchema, name: z.string().min(1).max(200) }),
]);
export type ApprovalRuleRef = z.infer<typeof approvalRuleRefSchema>;

/** A plan's entries, at most `planEntriesMax`. */
export const planEntriesSchema = z.array(planEntrySchema).max(runnerLimits.planEntriesMax);

/** A plan turn's message or an approved plan's text: capped (64 KiB), never logged. */
export const planTextSchema = z.string().max(runnerLimits.planMessageMaxBytes);

/** A deny's reason (ADR 0049): shown to the project's members, never logged, never in the audit entry. */
export const denyReasonSchema = z.string().trim().min(1).max(runnerLimits.denyReasonMaxChars);

/** A check's result as `session.saved` carries it, for the PR opener. */
export const savedCheckSchema = z.strictObject({ checkId: checkIdSchema, status: checkStatusSchema });
export type SavedCheck = z.infer<typeof savedCheckSchema>;

// ---------- the events whose shape changed in minor 2 ----------

const turnStartedV1 = z.strictObject({ kind: z.literal("turn.started"), turnId: turnIdSchema });

const turnStartedV2 = turnStartedV1.extend({
  /** Minor 2: a plan turn or a build turn. Missing means `build`. */
  mode: turnModeSchema.optional(),
});

/** `turn.started` at the current minor (3): minor 2's, with the level the turn ran at (F-137). */
const turnStarted = turnStartedV2.extend({
  /** Minor 3: the reasoning level the turn ran at. Missing means `default`, or a turn before minor 3. */
  effort: effortLevelSchema.optional(),
  /** Minor 3: the level asked for, when the clamp changed it (ADR 0066). */
  adjustedFrom: effortLevelSchema.optional(),
});

const approvalRequestedV1 = z.strictObject({
  kind: z.literal("approval.requested"),
  turnId: turnIdSchema,
  approvalId: approvalIdSchema,
  toolCallId: toolCallIdSchema,
  options: z.array(approvalOptionSchema).min(1),
});

/** `approval.requested` at minors 2 to 5: minor 1's, with the rule and the subject. */
const approvalRequestedV5 = approvalRequestedV1.extend({
  /** Minor 2: the rule that asked, or `null` when the agent asked on its own. */
  rule: approvalRuleRefSchema.nullable().optional(),
  /** Minor 2: what the request touches, which the card shows and "for this task" narrows. Never logged. */
  subject: approvalSubjectSchema.optional(),
});

const approvalAnsweredV1 = z.strictObject({
  kind: z.literal("approval.answered"),
  approvalId: approvalIdSchema,
  optionId: optionIdSchema,
  decision: approvalDecisionSchema,
  memberId: memberIdSchema,
});

const approvalAnswered = approvalAnsweredV1.extend({
  /** Minor 2: a deny's reason. Never logged, never in the audit entry. */
  reason: denyReasonSchema.optional(),
  /** Minor 2: the task rule "Approve for this task" wrote, or `null`. */
  taskRule: taskRuleSchema.nullable().optional(),
});

/** `user.message` at minors 2 to 4: minor 1's, with milestone 3's intents. */
const userMessageV2 = userMessage.extend({
  /** Minor 2: why the message was written. Missing means `message`. */
  intent: messageIntentSchemaV4.optional(),
});

/** `user.message` at minors 5 to 7: minor 2's, with milestone 6's intents. */
const userMessageV5 = userMessage.extend({
  /** Minor 2: why the message was written. Missing means `message`. Minor 5 adds four intents. */
  intent: messageIntentSchemaV7.optional(),
});

/**
 * `user.message` at the current minor (8): minor 5's, with `ticket-update` and the message's files
 * (F-148, F-149, ADR 0070): each as the thread shows it, those left out with why, and why its
 * images went as files only. A message with files may have no text. Names are safe names, never
 * logged.
 */
const userMessageV8 = userMessage.extend({
  /** Minor 2: why the message was written. Missing means `message`. Minor 8 adds `ticket-update`. */
  intent: messageIntentSchema.optional(),
  /** Minor 8: the message's files, in its order. Missing means none. */
  files: z.array(userMessageFileSchema).max(runnerLimits.ticketContextFilesMax).optional(),
  /** Minor 8: the files left out at send (over a limit), or a ticket's not given, with why. */
  filesLeftOut: fileNotesSchema.optional(),
  /** Minor 8: why the message's images went as files only, or `null` when none did. */
  imagesNotSent: imagesNotSentSchema.nullable().optional(),
});

const sessionRestoredV2 = sessionRestored.extend({
  /** Minor 2: why a restore fell back to the rebuild template, in words (ticket 24). Never content. */
  fallbackReason: z.string().min(1).max(500).optional(),
});

const ticketFilesReadyV2 = ticketFilesReady.extend({
  /** Minor 2: the files that weren't written, each with why (ticket 26). The turn starts anyway. */
  skipped: z
    .array(z.strictObject({ blobId: blobIdSchema, reason: ticketFileSkipReasonSchema }))
    .max(runnerLimits.ticketFilesMax)
    .optional(),
});

const setupFinishedV1 = z.strictObject({
  kind: z.literal("environment.setup_finished"),
  /** `null` when the script was killed by a signal or a timeout. */
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
});

const setupFinished = setupFinishedV1.extend({
  /** Minor 2, `host`: whether the project's dependency cache was there already (F-051, ADR 0038). */
  dependencyCache: z.enum(["warm", "cold"]).optional(),
  /**
   * Minor 2, `docker`: whether the box started from the spec's snapshot image, or fell back to a
   * full setup because this runner doesn't hold it (F-051, ADR 0038).
   */
  snapshot: z.enum(["used", "fell-back"]).optional(),
});

const sessionSavedV2 = sessionSaved.extend({
  /** Minor 2: the checks run after the turn, in order, for the PR opener (ADR 0052). */
  checks: z.array(savedCheckSchema).max(runnerLimits.checksMax).optional(),
});

/** `usage.recorded` at minors 0 to 2 (F-089, ADR 0042, ADR 0036). */
const usageRecordedV2 = z.strictObject({
  kind: z.literal("usage.recorded"),
  providerId: providerIdSchema,
  modelId: modelIdSchema,
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  cacheReadTokens: tokenCount,
  cacheWriteTokens: tokenCount,
  /** True when the endpoint reported no usage and the key proxy estimated it. */
  estimated: z.boolean(),
});

/** `usage.recorded` at minors 3 to 10: minor 2's, with the reasoning subset (F-137). */
const usageRecordedV10 = usageRecordedV2.extend({
  /** Minor 3: the reasoning tokens, a part of `outputTokens`, where the endpoint reports them. Missing means 0. */
  reasoningTokens: tokenCount.optional(),
});

/**
 * `usage.recorded` at the current minor (11): minor 3's, and from minor 11 with no provider and no
 * ostra model (both `null`, never one alone) when a member's subscription paid the call (F-018,
 * ADR 0062): its tokens are counted, and priced at nothing (Q365). A minor-10 reader refuses a
 * `null`, and is never offered such a task.
 */
const usageRecorded = usageRecordedV10
  .extend({
    providerId: providerIdSchema.nullable(),
    modelId: modelIdSchema.nullable(),
  })
  .refine((event) => (event.providerId === null) === (event.modelId === null), {
    error: "a provider and its model, or neither (a member's subscription)",
    path: ["modelId"],
  });

// ---------- the events new in minor 2 ----------

const minor2NewEventOptions = [
  // ---- plan first (F-063) ----
  z.strictObject({
    kind: z.literal("plan.proposed"),
    turnId: turnIdSchema,
    entries: planEntriesSchema,
    /** The plan turn's last agent message. Never logged. */
    message: planTextSchema,
  }),
  z.strictObject({
    kind: z.literal("plan.answered"),
    decision: z.enum(["approve", "revise"]),
    /** The plan as approved, or the driver's request for changes. Never logged. */
    text: planTextSchema,
    memberId: memberIdSchema,
    /** On an approve: the plan as approved, structured, for the receipt's `edited` marks. */
    entries: planEntriesSchema.optional(),
    /** On an approve: the plan's message as approved. Never logged. */
    message: planTextSchema.optional(),
  }),

  // ---- checks (F-054, ADR 0052) ----
  z.strictObject({
    kind: z.literal("check.started"),
    checkId: checkIdSchema,
    /** The repo the check runs in, or `null` for the workspace root (Q188). */
    repoId: repoIdSchema.nullable(),
    name: z.string().min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal("check.finished"),
    checkId: checkIdSchema,
    status: checkStatusSchema,
    /** `null` when the check was killed (a timeout) or never started (an error). */
    exitCode: z.number().int().nullable(),
    durationMs: z.number().int().nonnegative(),
    /** The output's end, at most 16 KiB. Never logged. */
    outputTail: z.string().max(runnerLimits.checkOutputTailMaxBytes),
    /** The full output as a blob, or `null` when its upload failed. */
    outputBlobId: blobIdSchema.nullable(),
  }),

  // ---- snapshots and services (F-051, F-094) ----
  z.strictObject({
    kind: z.literal("snapshot.built"),
    snapshotId: snapshotIdSchema,
    imageDigest: imageDigestSchema,
    durationMs: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("snapshot.failed"),
    snapshotId: snapshotIdSchema,
    reason: snapshotFailureReasonSchema,
    /** Words for the panel, never a secret's value or the build's output. */
    detail: z.string().max(2000),
  }),
  z.strictObject({
    kind: z.literal("service.healthy"),
    name: serviceNameSchema,
    afterMs: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("service.failed"),
    name: serviceNameSchema,
    /** Words for the panel, never the service's output. */
    reason: z.string().max(2000),
  }),

  // ---- server-only (milestone 3) ----
  z.strictObject({
    kind: z.literal("diff.comments_sent"),
    /** The drafts the member message carried (F-072). */
    commentIds: z.array(diffCommentIdSchema).min(1).max(runnerLimits.diffCommentsPerSendMax),
    count: z.number().int().positive().max(runnerLimits.diffCommentsPerSendMax),
  }),
  z.strictObject({
    kind: z.literal("ticket.closed"),
    /** The ticket's new status, as the tracker names it. */
    status: z.string().min(1).max(200),
    category: z.enum(["done", "cancelled"]),
  }),
  z.strictObject({
    kind: z.literal("pr.comment_received"),
    /** The `@ostra` comment's URL. Its text is in the member message, never here. */
    url: httpUrlSchema,
    /** The commenter's code host login. */
    login: z.string().min(1).max(100),
    /** For a line comment, its file and line; `null` for a PR comment. */
    path: z.string().min(1).max(1024).nullable(),
    line: z.number().int().positive().nullable(),
  }),
] as const;

// ---------- protocol minor 3's vocabularies (milestone 4) ----------

/**
 * What starts a turn, for the budget gate (F-037, ADR 0055): one closed list, so every origin
 * passes the same gate and a new one can't skip it.
 */
export const turnOriginSchema = z.enum([
  "dispatch",
  "reopen",
  "message",
  "diff-comments",
  "update-branch",
  "pr-comment",
  "keep-working",
  "closing-turn",
  "automatic-round",
  // Milestone 6 (F-105, F-012): a reviewer's "changes requested" and a member's follow-up from
  // Linear. Only `turn.held`, a server-only kind, carries an origin, so no peer reads them.
  "changes-requested",
  "linear-follow-up",
  // Milestone 9 (F-149, ADR 0070): a ticket's changes, sent on a reopen or a member's "Send ticket
  // updates". Server-only as the two above.
  "ticket-update",
]);
export type TurnOrigin = z.infer<typeof turnOriginSchema>;

/** Whose budget held a turn: the organization's or the project's (ADR 0055). */
export const budgetScopeSchema = z.enum(["organization", "project"]);
export type BudgetScope = z.infer<typeof budgetScopeSchema>;

/** The independent-review check's result on one head (F-104, ADR 0040). */
export const reviewCheckStatusSchema = z.enum(["pending", "passed"]);
export type ReviewCheckStatus = z.infer<typeof reviewCheckStatusSchema>;

const prNumberSchema = z.number().int().positive();

/** A PR of another repo of the same task, for a PR's "Related" section (F-098). */
export const relatedPullRequestSchema = z.strictObject({ repoId: repoIdSchema, prNumber: prNumberSchema });
export type RelatedPullRequest = z.infer<typeof relatedPullRequestSchema>;

// ---------- the events new in minor 3 ----------

const minor3NewEventOptions = [
  // ---- memory (F-110, F-111, ADR 0044) ----
  z.strictObject({
    kind: z.literal("memory.used"),
    /** The notes the session saw this way. IDs only, never a note's text. */
    noteIds: z.array(noteIdSchema).min(1).max(runnerLimits.memoryIndexMaxNotes * 2),
    via: memoryUseViaSchema,
  }),
  // ---- server-only (milestone 4) ----
  z.strictObject({
    kind: z.literal("memory.proposed"),
    proposalId: proposalIdSchema,
    /** The proposal's title, for the thread. Never logged. */
    title: memoryNoteTitleSchema,
  }),
  z.strictObject({
    kind: z.literal("turn.held"),
    origin: turnOriginSchema,
    budgetId: budgetIdSchema,
    scope: budgetScopeSchema,
  }),
  z.strictObject({ kind: z.literal("turn.released"), budgetId: budgetIdSchema }),
  z.strictObject({
    kind: z.literal("review.check_updated"),
    repoId: repoIdSchema,
    prNumber: prNumberSchema,
    headSha: gitShaSchema,
    status: reviewCheckStatusSchema,
    /** The member whose approval passed it, or `null` while it's pending. */
    approverMemberId: memberIdSchema.nullable(),
    /** Words for the thread, never a review's text. */
    reason: z.string().max(2000),
  }),
  z.strictObject({
    kind: z.literal("pr.related_updated"),
    repoId: repoIdSchema,
    prNumber: prNumberSchema,
    related: z.array(relatedPullRequestSchema).max(runnerLimits.projectReposMax),
  }),
  // ---- reasoning effort (F-137, ADR 0066), server-only ----
  z.strictObject({
    kind: z.literal("effort.changed"),
    from: effortLevelSchema,
    to: effortLevelSchema,
    /** The driver who changed it. */
    memberId: memberIdSchema,
  }),
] as const;

// ---------- protocol minor 4's vocabularies (milestone 5) ----------

/**
 * Why a box is still being made (F-093, ADR 0060): the cluster has no node for its pod yet (the
 * autoscaler is adding one), or its image is still being pulled.
 */
export const boxWaitingReasonSchema = z.enum(["node", "image-pull"]);
export type BoxWaitingReason = z.infer<typeof boxWaitingReasonSchema>;

// ---------- the events new in minor 4 ----------

const minor4NewEventOptions = [
  // ---- a box on its way (F-093) ----
  z.strictObject({
    kind: z.literal("box.waiting"),
    boxId: boxIdSchema,
    reason: boxWaitingReasonSchema,
    /** When the wait started, in ms since the epoch, by the runner's clock. */
    since: epochMsSchema,
  }),
  z.strictObject({
    kind: z.literal("box.scheduled"),
    boxId: boxIdSchema,
    /** How long the box waited before it was scheduled. */
    afterMs: z.number().int().nonnegative(),
  }),
  // ---- server-only (milestone 5) ----
  /** A queued task an admin cancelled from its pool's queue (F-067). */
  z.strictObject({ kind: z.literal("task.cancelled"), memberId: memberIdSchema }),
  /** The task's runner was drained by an admin (F-092): it finishes this task and takes no new one. */
  z.strictObject({ kind: z.literal("runner.drained"), memberId: memberIdSchema }),
  /** The task's runner was resumed by an admin (F-092). */
  z.strictObject({ kind: z.literal("runner.resumed"), memberId: memberIdSchema }),
] as const;

// ---------- protocol minor 5's vocabularies (milestone 6) ----------

/**
 * A head's CI result (F-035, ADR 0058): still running, passed, failed, `none` (no check appeared
 * within `OSTRA_CI_NONE_SECONDS` of the push) or `timed_out` (still pending after
 * `OSTRA_CI_WAIT_MINUTES`). ostra's own checks are left out.
 */
export const ciStateSchema = z.enum(["pending", "passed", "failed", "none", "timed_out"]);
export type CiState = z.infer<typeof ciStateSchema>;

/** A failing check of a head, by its name and the code host's own conclusion word. Never its log. */
export const failingCheckSchema = z.strictObject({
  name: z.string().min(1).max(200),
  conclusion: z.string().min(1).max(64),
});
export type FailingCheck = z.infer<typeof failingCheckSchema>;

/**
 * What a fixing round answers (ADR 0041, ADR 0058): a failing CI, an AI review's blocking findings,
 * or a reviewer's "changes requested".
 */
export const roundKindSchema = z.enum(["ci", "findings", "changes-requested"]);
export type RoundKind = z.infer<typeof roundKindSchema>;

/** Why a round didn't start: its kind's rounds are used, or the automatic turns are (ADR 0041). */
export const roundCapReasonSchema = z.enum(["rounds", "automatic-turns"]);
export type RoundCapReason = z.infer<typeof roundCapReasonSchema>;

/**
 * What a tracker's agent session sent (F-012, ADR 0013, ADR 0057): a delegation or a mention
 * (`created`), a follow-up in its thread, or a person's stop.
 */
export const trackerSessionActionSchema = z.enum(["created", "follow-up", "stop"]);
export type TrackerSessionAction = z.infer<typeof trackerSessionActionSchema>;

/** A name as the tracker gave it: shown in the thread, never matched on. */
const trackerNameSchema = z.string().min(1).max(200);

/** A repo-relative path, as `commit.filtered` lists it. */
const filteredPathSchema = z.string().min(1).max(1024);

const prNumberSchemaV5 = z.number().int().positive();

// ---------- the events new in minor 5 ----------

const minor5NewEventOptions = [
  // ---- automatic turns (F-101, ADR 0041, Q160) ----
  /**
   * The runner answered an agent's question in an automatic turn with the fixed neutral reply
   * (`NEUTRAL_REPLY`), and the turn carried on. The reply is ostra's own words.
   */
  z.strictObject({
    kind: z.literal("question.auto_answered"),
    questionId: questionIdSchema,
    reply: z.string().min(1).max(2000),
  }),
  // ---- the onboarding commit (F-113, ADR 0038) ----
  /**
   * A turn's commit kept only the task's `commitPaths`: the paths it committed, and at most
   * `commitFilteredPathsMax` of the paths it left uncommitted, with their count.
   */
  z.strictObject({
    kind: z.literal("commit.filtered"),
    repoId: repoIdSchema,
    kept: z.array(filteredPathSchema).max(runnerLimits.commitFilteredPathsMax),
    dropped: z.array(filteredPathSchema).max(runnerLimits.commitFilteredPathsMax),
    droppedCount: z.number().int().nonnegative(),
  }),
  // ---- server-only (milestone 6) ----
  /** An automation started this task (F-011, F-106): an occurrence's time, or `null` for a rule's match. */
  z.strictObject({
    kind: z.literal("automation.started"),
    automationId: automationIdSchema,
    occurrenceAt: epochMsSchema.nullable(),
  }),
  /** A task from outside waits for a member's approval (F-040, ADR 0057). */
  z.strictObject({
    kind: z.literal("task.approval_requested"),
    by: z.strictObject({ kind: z.literal("tracker-user"), name: trackerNameSchema }),
  }),
  z.strictObject({ kind: z.literal("task.approved"), memberId: memberIdSchema }),
  /** The member's reason is shown to the project's members, and never logged. */
  z.strictObject({ kind: z.literal("task.rejected"), memberId: memberIdSchema, reason: z.string().max(2000) }),
  /**
   * The tracker's agent session sent something (F-012). `action` is the session event's kind (the
   * spec's `kind`, renamed: `kind` names the event). A member's follow-up is a `user.message` of
   * its own; its text is never in this event and never logged.
   */
  z.strictObject({
    kind: z.literal("tracker.session_event"),
    action: trackerSessionActionSchema,
    byName: trackerNameSchema,
    matchedMemberId: memberIdSchema.nullable(),
  }),
  /** A refine task's agent handed in a draft (F-099). Its text is the draft's row, never the event's. */
  z.strictObject({
    kind: z.literal("draft.submitted"),
    draftId: draftIdSchema,
    version: z.number().int().positive(),
    /**
     * Minor 9 (F-151): how many acceptance criteria and sub-tickets the draft holds, for its result
     * line (`4 acceptance criteria, 2 sub-tickets`). Counts only. Missing on an older event, whose
     * line shows the version alone.
     */
    acceptanceCriteria: z.number().int().nonnegative().max(runnerLimits.draftAcceptanceCriteriaMax).optional(),
    subTickets: z.number().int().nonnegative().max(runnerLimits.draftSubTicketsMax).optional(),
  }),
  /** A member wrote the draft to the ticket (F-099): the ticket and the sub-tickets it created. */
  z.strictObject({
    kind: z.literal("draft.applied"),
    draftId: draftIdSchema,
    ticketKey: ticketKeySchema,
    subTickets: z.array(ticketKeySchema).max(runnerLimits.draftSubTicketsMax),
  }),
  /** A head's CI result changed (F-035). The failing checks by name, never their logs. */
  z.strictObject({
    kind: z.literal("ci.updated"),
    repoId: repoIdSchema,
    prNumber: prNumberSchemaV5,
    headSha: gitShaSchema,
    state: ciStateSchema,
    failing: z.array(failingCheckSchema).max(50),
  }),
  /**
   * A fixing round started (F-035, F-101, F-105): its kind (`round`, the spec's `kind`), its number
   * within its kind, and whether it's automatic.
   */
  z.strictObject({
    kind: z.literal("round.started"),
    round: roundKindSchema,
    number: z.number().int().positive(),
    automatic: z.boolean(),
  }),
  /** A round didn't start: a cap was reached, and the task needs a person (F-101). */
  z.strictObject({ kind: z.literal("round.capped"), round: roundKindSchema, reason: roundCapReasonSchema }),
  /** The review task handed in its review (F-100): the findings' counts, never their text. */
  z.strictObject({
    kind: z.literal("review.submitted"),
    reviewRunId: reviewRunIdSchema,
    blocking: z.number().int().nonnegative(),
    nits: z.number().int().nonnegative(),
    /**
     * Minor 9 (F-151): a second hand-in for a round whose review was already in. Nothing changed:
     * `blocking` and `nits` are the round's as first handed in, and nothing is posted again.
     */
    repeat: z.literal(true).optional(),
    /** F-184 (ADR 0081): `submit_review(revision: true)` revised an active round's findings during review conversation. */
    revised: z.literal(true).optional(),
  }),
  /** ostra posted the review on one PR, as a comment-type review (F-100). */
  z.strictObject({
    kind: z.literal("review.posted"),
    reviewRunId: reviewRunIdSchema,
    repoId: repoIdSchema,
    prNumber: prNumberSchemaV5,
    url: httpUrlSchema,
  }),
  /** A PR's reviewers changed (F-102): the matched members, and the code host's logins. */
  z.strictObject({
    kind: z.literal("reviewers.updated"),
    repoId: repoIdSchema,
    prNumber: prNumberSchemaV5,
    memberIds: z.array(memberIdSchema).max(100),
    logins: z.array(z.string().min(1).max(100)).max(100),
  }),
  /** The onboarding task proposed an environment (F-113). Its scripts are the proposal's row, never the event's. */
  z.strictObject({ kind: z.literal("environment.proposed"), proposalId: environmentProposalIdSchema }),
] as const;

// ---------- protocol minor 6's vocabularies (milestone 7, F-138) ----------

/**
 * A subagent's state, as its agent reports it (OpenCode's child-session states, ADR 0067):
 * `created` and `running` while it works, then `completed`, `failed` (with its error) or
 * `interrupted` (stopped by a cancel, the turn's wait, or the box's end).
 */
export const subagentStatusSchema = z.enum(["created", "running", "completed", "failed", "interrupted"]);
export type SubagentStatus = z.infer<typeof subagentStatusSchema>;

/**
 * Minor 6: the subagent whose work an event is, on `agent.message`, `agent.thought`, `tool.called`,
 * `plan.updated` and `approval.requested`. Missing means the main agent's own: what every event of
 * a peer below minor 6 is, so the page shows its calls flat.
 */
const subagentField = { subagentId: subagentIdSchema.optional() };

// ---------- the events whose shape changed in minor 6 ----------

const agentMessageV5 = z.strictObject({
  kind: z.literal("agent.message"),
  turnId: turnIdSchema,
  segmentId: segmentIdSchema,
  text: z.string(),
});
const agentMessage = agentMessageV5.extend(subagentField);

const agentThoughtV5 = z.strictObject({
  kind: z.literal("agent.thought"),
  turnId: turnIdSchema,
  segmentId: segmentIdSchema,
  text: z.string(),
});
const agentThought = agentThoughtV5.extend(subagentField);

// ---- tool calls, by ACP's tool kind ----
const toolCalledV5 = z.strictObject({
  kind: z.literal("tool.called"),
  turnId: turnIdSchema,
  toolCallId: toolCallIdSchema,
  toolKind: toolKindSchema,
  title: z.string().max(2000),
  input: z.json(),
});
const toolCalled = toolCalledV5.extend(subagentField);

const planUpdatedV5 = z.strictObject({ kind: z.literal("plan.updated"), turnId: turnIdSchema, entries: z.array(planEntrySchema) });
const planUpdated = planUpdatedV5.extend(subagentField);

/** `approval.requested` at the current minor (6): minor 2's, with the subagent whose call asks. */
const approvalRequested = approvalRequestedV5.extend(subagentField);

/** The agent's output at minors 0 to 5, without the subagent. */
const agentOutputOptionsV5 = [agentMessageV5, agentThoughtV5, toolCalledV5, planUpdatedV5] as const;
/** The agent's output at the current minor (6). */
const agentOutputOptions = [agentMessage, agentThought, toolCalled, planUpdated] as const;

// ---------- the events new in minor 6 ----------

const minor6NewEventOptions = [
  // ---- subagents (F-138, ADR 0067) ----
  /**
   * The agent started a subagent: the call that started it (the main agent's, or its parent
   * subagent's), its ID, its parent (missing: the main agent), its depth from 1, and its type,
   * description and prompt as the starting call gave them. The agent's own words: data, never
   * logged. A second start of the same `subagentId` is a follow-up round.
   */
  z.strictObject({
    kind: z.literal("subagent.started"),
    toolCallId: toolCallIdSchema,
    subagentId: subagentIdSchema,
    parentSubagentId: subagentIdSchema.optional(),
    depth: z.number().int().positive().max(64),
    /** The agent's own name for the subagent's kind (OpenCode's `explore`, `general`). */
    type: z.string().min(1).max(200),
    description: z.string().max(runnerLimits.subagentDescriptionMaxChars),
    prompt: z.string().max(runnerLimits.subagentPromptMaxChars),
  }),
  /** A subagent's state changed, with its error when it `failed`. The time is the event's `at`. */
  z.strictObject({
    kind: z.literal("subagent.status"),
    subagentId: subagentIdSchema,
    status: subagentStatusSchema,
    error: z.string().max(4000).optional(),
  }),
] as const;

// ---------- protocol minor 7's vocabularies (milestone 8, ADR 0068) ----------

/**
 * How a view was opened (F-141, F-143, F-144): the browser view (`stream`), the native preview
 * through core's proxy (`native`), `ostra preview` (`cli`), or a tunnel core opened for itself.
 */
export const previewViewModeSchema = z.enum(["stream", "tunnel", "native", "cli"]);
export type PreviewViewMode = z.infer<typeof previewViewModeSchema>;

/** A preview's level below its links (F-142): the project's members (the default), or named people. */
export const previewLevelSchema = z.enum(["members", "named"]);
export type PreviewLevel = z.infer<typeof previewLevelSchema>;

/** A link's kind (F-142): one that expires, or a public one where an organization admin allows it. */
export const previewLinkKindSchema = z.enum(["expiring", "public"]);
export type PreviewLinkKind = z.infer<typeof previewLinkKindSchema>;

/** Who opened a view: a member, or someone with a link. */
export const previewViewerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("member"), memberId: memberIdSchema }),
  z.strictObject({ kind: z.literal("link"), linkId: previewLinkIdSchema }),
]);
export type PreviewViewer = z.infer<typeof previewViewerSchema>;

/** One preview of a task, as `preview.list` lists it, primary first. */
export const previewListItemSchema = z.strictObject({
  key: previewKeySchema,
  target: previewTargetSchema,
  port: appPortSchema,
  label: appLabelSchema,
  primary: z.boolean(),
  /** The path it opens on. */
  path: appPathSchema,
  source: previewSourceSchema,
});
export type PreviewListItem = z.infer<typeof previewListItemSchema>;

// ---------- the events new in minor 7 ----------

const minor7NewEventOptions = [
  // ---- the app's processes (F-140) ----
  /**
   * An app process's state changed in the box: `starting`, `ready`, then `exited`, `failed` or
   * `stopped`. A process that exits or fails names its log's tail as a blob of the task. The log
   * and the command are never in the event and never logged.
   */
  z.strictObject({
    kind: z.literal("app.process"),
    name: appProcessNameSchema,
    state: appProcessStateSchema,
    port: appPortSchema,
    exitCode: z.number().int().nullable(),
    reason: appProcessReasonSchema.nullable(),
    logBlobId: blobIdSchema.nullable(),
  }),
  /** The box's browser, once per box: its name and version, or why there's none. */
  z.strictObject({
    kind: z.literal("app.browser"),
    browser: z.discriminatedUnion("available", [
      z.strictObject({ available: z.literal(true), name: boxBrowserSchema.shape.name, version: boxBrowserSchema.shape.version }),
      z.strictObject({ available: z.literal(false), reason: noBrowserReasonSchema }),
    ]),
  }),
  // ---- screenshots and recordings (F-121) ----
  /**
   * A screenshot or a recording, uploaded as a blob of the task on the bulk path: what it shows,
   * at which path and size, the browser that took it, and who asked (`memberId` and `requestId`
   * for a member's, from `screenshot.take`). `attachmentKind` is the spec's `kind`, renamed:
   * `kind` names the event. The caption is the agent's words: never logged.
   */
  z.strictObject({
    kind: z.literal("attachment.added"),
    attachmentId: attachmentIdSchema,
    attachmentKind: attachmentKindSchema,
    blobId: blobIdSchema,
    source: attachmentSourceSchema,
    target: previewTargetSchema,
    path: appPathSchema,
    width: z.number().int().positive().max(runnerLimits.screenshotMaxWidthPx),
    height: z.number().int().positive().max(runnerLimits.screenshotMaxHeightPx),
    /** A recording's length; `null` for a screenshot. */
    durationMs: z.number().int().nonnegative().max(runnerLimits.recordingMaxSeconds * 1000).nullable(),
    /** A recording's frames; `null` for a screenshot. */
    frameCount: z
      .number()
      .int()
      .nonnegative()
      .max(runnerLimits.recordingMaxSeconds * runnerLimits.recordingFramesPerSecond)
      .nullable(),
    caption: captionSchema.nullable(),
    browser: boxBrowserSchema,
    memberId: memberIdSchema.nullable(),
    requestId: screenshotRequestIdSchema.nullable(),
  }),
  /**
   * Ticket 13: pictures ostra was to take itself weren't taken: the after-turn screenshots (how
   * many, and why), or a member's from the pane (its `requestId`), so the thread and the pane can
   * say so (`attachmentSkippedWords`). The agent's own tools answer it in words instead.
   */
  z.strictObject({
    kind: z.literal("attachment.skipped"),
    source: z.enum(["after-turn", "member"]),
    reason: attachmentSkipReasonSchema,
    count: z
      .number()
      .int()
      .positive()
      .max(runnerLimits.screenshotRoutesMax * runnerLimits.screenshotWidthsMax),
    requestId: screenshotRequestIdSchema.nullable(),
  }),
  // ---- previews (F-141) ----
  /** The task's previews, primary first: sent when the box starts and whenever the list changes. */
  z.strictObject({
    kind: z.literal("preview.list"),
    previews: z
      .array(previewListItemSchema)
      .max(runnerLimits.appProcessesMax + runnerLimits.servicesMax + runnerLimits.announcedPreviewsMax),
  }),
  /**
   * A view the box took (its `preview.open` accepted) and dropped before it connected (added
   * 2026-11-21, before minor 7's release): its app never got ready, the box has no browser, its
   * page didn't open, or its connection didn't reach core. Core closes the view at once with the
   * reason, as it does a refused open, instead of leaving it to the sweep.
   */
  z.strictObject({ kind: z.literal("preview.dropped"), viewId: previewViewIdSchema, refusal: previewOpenRefusalSchema }),
  // ---- server-only (milestone 8) ----
  /** A view of a preview opened (F-141): its mode, and the member or the link that opened it. */
  z.strictObject({
    kind: z.literal("preview.opened"),
    viewId: previewViewIdSchema,
    key: previewKeySchema,
    mode: previewViewModeSchema,
    by: previewViewerSchema,
  }),
  z.strictObject({ kind: z.literal("preview.closed"), viewId: previewViewIdSchema }),
  /** A member set a preview's level (F-142). */
  z.strictObject({ kind: z.literal("preview.level_changed"), key: previewKeySchema, level: previewLevelSchema, memberId: memberIdSchema }),
  /** A member made a link to a preview (F-142). `linkKind` is the spec's `kind`, renamed. Never its token. */
  z.strictObject({
    kind: z.literal("preview.link_created"),
    linkId: previewLinkIdSchema,
    key: previewKeySchema,
    linkKind: previewLinkKindSchema,
    allowInput: z.boolean(),
    expiresAt: epochMsSchema.nullable(),
    memberId: memberIdSchema,
  }),
  z.strictObject({ kind: z.literal("preview.link_revoked"), linkId: previewLinkIdSchema, memberId: memberIdSchema }),
  /** A member pressed "Start the app" (F-141, Q300): a lease with the purpose `app`, and no agent turn. */
  z.strictObject({ kind: z.literal("app.started_by"), memberId: memberIdSchema }),
] as const;

// ---------- the events new in minor 8 ----------

const minor8NewEventOptions = [
  /**
   * The runner's (F-148, ADR 0070): the files it wrote under the workspace root's `.ostra/` (each
   * with whether its text was written beside it), those it skipped with why, how many images went
   * to the agent as images, and why they went as files only although core marked them. Once per
   * prompt that carried files, and once per fresh box. File IDs only: never a name.
   */
  z.strictObject({
    kind: z.literal("files.written"),
    files: z.array(z.strictObject({ fileId: messageFileIdSchema, textWritten: z.boolean() })).max(runnerLimits.taskFilesMax),
    skipped: z.array(z.strictObject({ fileId: messageFileIdSchema, reason: fileSkipReasonSchema })).max(runnerLimits.taskFilesMax),
    imagesSent: z.number().int().nonnegative().max(runnerLimits.promptImagesMax),
    imagesAsFiles: imagesAsFilesReasonSchema.nullable(),
  }),
  /**
   * A pool runner's word on a box it made that went away while its task was still on it (F-047,
   * added 2026-11-22 before minor 8's release): a `docker` box whose sidecar exited with an error
   * or vanished, a `kubernetes` pod deleted, failed or whose sidecar ended with an error, none of
   * it by a `release`. Sent in a `runner-event` frame, since the box's sidecar held the session and
   * can't say it any more. Core records the session crashed with the cause `box_lost`, and a
   * reopen restores on a fresh box. `exitCode`: the sidecar's, `null` when the box went without one.
   */
  z.strictObject({ kind: z.literal("box.lost"), boxId: boxIdSchema, exitCode: z.number().int().nullable() }),
  // ---- server-only (milestone 9) ----
  /**
   * What one read of the ticket gave the agent (F-149): its round and reason, the description (or
   * `null` when unchanged), comments, links, files, and those left out and failed. The ticket's
   * text: never logged.
   */
  z.strictObject({ kind: z.literal("ticket.context_read"), ...ticketContextReadSchema.shape }),
] as const;

// ---------- the events new in minor 10 ----------

/**
 * The reason an egress proxy refused a destination (F-052, ADR 0073): it is in none of the
 * environment's network rules (`not-listed`), its resolved address is inside the egress baseline
 * and not in `OSTRA_EGRESS_ALLOW` (`baseline`), or its name did not resolve (`unresolvable`).
 */
export const egressBlockedReasonSchema = z.enum(["not-listed", "baseline", "unresolvable"]);
export type EgressBlockedReason = z.infer<typeof egressBlockedReasonSchema>;

const minor10NewEventOptions = [
  /**
   * The runner's (F-052): one destination its egress proxy refused, once per host and port per
   * task. `host` is the name, or the literal address, exactly as the client asked for it — never a
   * resolved address and never the client's. It carries no path, query, header or client address.
   */
  z.strictObject({
    kind: z.literal("egress.blocked"),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65_535),
    reason: egressBlockedReasonSchema,
  }),
] as const;

// ---------- the events new in minor 11 ----------

/** What every minor-11 subscription event leaves out. */
const NO_TOKEN_NO_CONTENT =
  "Numbers, enums and the subscription's ID only: never a token, a placeholder, a Claude account, a subscription's name or email, a header's value or a reply's content.";

const minor11NewEventOptions = [
  /**
   * The runner's (F-018): a member's subscription's figures, read by the key proxy from a reply's
   * headers through the agent's adapter, sent when a figure changes. `subscriptionId` is the one the
   * credentials named for the token that made the request.
   */
  z
    .strictObject({
      kind: z.literal("subscription.usage"),
      subscriptionId: claudeSubscriptionIdSchema,
      ...subscriptionUsageSchema.shape,
    })
    .describe(`A subscription's usage figures. ${NO_TOKEN_NO_CONTENT}`),
  /**
   * The runner's (F-018): the turn ended at that subscription's usage limit, never failed. `window`
   * binds until `resetAt` (ms since the epoch, `null` when the reply named none). Core moves the task
   * to the payer's next subscription, or makes it wait.
   */
  z
    .strictObject({
      kind: z.literal("turn.limited"),
      turnId: turnIdSchema,
      subscriptionId: claudeSubscriptionIdSchema,
      window: subscriptionWindowSchema,
      resetAt: epochMsSchema.nullable(),
    })
    .describe(`A turn ended at a subscription's usage limit. ${NO_TOKEN_NO_CONTENT}`),
  /** The runner's (F-018): the vendor refused that subscription's token (401 or 403). Core ends the subscription. */
  z
    .strictObject({
      kind: z.literal("subscription.refused"),
      subscriptionId: claudeSubscriptionIdSchema,
      status: subscriptionRefusalStatusSchema,
    })
    .describe(`The vendor refused a subscription's token. ${NO_TOKEN_NO_CONTENT}`),
  /**
   * Core's, server-only (F-018, spec section 5.6): the thread's line when the subscription paying a
   * task changes. `moved-on`: from one at its limit (`window`) to the payer's next; `waiting`: every
   * allowed one (or the pinned one) is at its limit until `resetAt`; `continued`: the reset came and
   * the next turn starts on `toSubscriptionId`; `pin-cleared`: the pinned one is gone, so the task is
   * Automatic (Q379); `unavailable`: none is left (`unavailable` says why), and the task waits. IDs
   * only: the API names them, to the payer alone.
   */
  z
    .strictObject({
      kind: z.literal("subscription.moved"),
      change: z.enum(["moved-on", "waiting", "continued", "pin-cleared", "unavailable"]),
      fromSubscriptionId: claudeSubscriptionIdSchema.nullable(),
      toSubscriptionId: claudeSubscriptionIdSchema.nullable(),
      window: subscriptionWindowSchema.nullable(),
      resetAt: epochMsSchema.nullable(),
      unavailable: z.enum(["switch-off", "no-payer", "none-connected", "all-ended", "none-for-project"]).nullable(),
    })
    .describe(`The subscription paying a task changed, or none can. ${NO_TOKEN_NO_CONTENT}`),
] as const;

/** A person's review state on a PR, as `pr.reviewed` records it (F-155). */
export const prReviewStateSchema = z.enum(["approved", "changes_requested", "dismissed"]);
export type PrReviewState = z.infer<typeof prReviewStateSchema>;

/**
 * The server's events new in minor 11 beside milestone 12's (F-155, 2026-12-10). Server-only: no
 * runner sends or receives them.
 */
const minor11ServerEventOptions = [
  /**
   * A person handed in a review on a task's PR on the code host, or theirs was dismissed (F-155):
   * the thread's `Priya Shah approved on GitHub`. `memberId` is the member their verified link
   * names (F-119), `null` for a person no member links; `login` is their login on the host. One
   * per change of their latest review's state.
   */
  z.strictObject({
    kind: z.literal("pr.reviewed"),
    repoId: repoIdSchema,
    prNumber: prNumberSchemaV5,
    memberId: memberIdSchema.nullable(),
    login: z.string().min(1).max(100),
    state: prReviewStateSchema,
  }),
] as const;

// ---------- the events every minor shares ----------

const sharedEventOptions = [
  // ---- members and turns ----
  z.strictObject({ kind: z.literal("turn.ended"), turnId: turnIdSchema, stopReason: stopReasonSchema }),
  z.strictObject({ kind: z.literal("turn.failed"), turnId: turnIdSchema, error: z.string().max(4000) }),
  z.strictObject({ kind: z.literal("turn.cancel_requested"), memberId: memberIdSchema }),

  // ---- the agent's output (`agent.message`, `agent.thought` and `tool.called` grew in minor 6:
  // `agentOutputOptions` and `agentOutputOptionsV5` above) ----
  z.strictObject({ kind: z.literal("agent.content"), turnId: turnIdSchema, block: contentBlockSchema }),

  // ---- tool calls, by ACP's tool kind ----
  z.strictObject({ kind: z.literal("tool.progress"), toolCallId: toolCallIdSchema, output: z.json() }),
  z.strictObject({ kind: z.literal("tool.completed"), toolCallId: toolCallIdSchema, output: z.json() }),
  z.strictObject({ kind: z.literal("tool.failed"), toolCallId: toolCallIdSchema, error: z.string().max(4000) }),

  // ---- approvals and questions ----
  z.strictObject({
    kind: z.literal("approval.auto_answered"),
    approvalId: approvalIdSchema,
    ruleId: z.string().min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal("approval.closed"),
    approvalId: approvalIdSchema,
    reason: z.enum(["cancelled", "expired"]),
  }),
  z.strictObject({
    kind: z.literal("question.asked"),
    turnId: turnIdSchema,
    questionId: questionIdSchema,
    message: z.string(),
    fields: z.array(questionFieldSchema),
  }),
  z
    .strictObject({
      kind: z.literal("question.answered"),
      questionId: questionIdSchema,
      /** Each field's answer, by field ID: the member's words, never logged. */
      answers: z.record(z.string(), z.string()),
      memberId: memberIdSchema,
      /**
       * Minor 9 (F-151): the fields answered in the member's own words (`Something else…`), by ID,
       * each once. IDs only: the words are the field's answer in `answers`. Missing: none was.
       */
      other: z
        .array(questionFieldIdSchema)
        .max(QUESTION_OTHER_MAX)
        .refine((ids) => new Set(ids).size === ids.length, "each field at most once")
        .optional(),
    })
    .refine((event) => (event.other ?? []).every((id) => Object.hasOwn(event.answers, id)), {
      error: "a field answered in words is one of the answers",
      path: ["other"],
    }),
  z.strictObject({
    kind: z.literal("question.closed"),
    questionId: questionIdSchema,
    reason: z.enum(["cancelled", "expired", "declined"]),
  }),

  // ---- the session (`plan.updated` grew in minor 6) ----
  z.strictObject({
    kind: z.literal("compaction.updated"),
    turnId: turnIdSchema,
    status: z.enum(["running", "done"]),
    summary: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("session.config_changed"),
    key: z.string().min(1).max(200),
    value: z.string().max(2000),
  }),
  // `memberId: null`: nobody drives now, as when the driver is removed from the organization (ADR 0053).
  z.strictObject({ kind: z.literal("driver.changed"), memberId: memberIdSchema.nullable(), byMemberId: memberIdSchema }),
  z.strictObject({ kind: z.literal("runner.connected"), runnerId: runnerIdSchema }),
  z.strictObject({ kind: z.literal("runner.lost"), runnerId: runnerIdSchema }),
  z.strictObject({
    kind: z.literal("pr.opened"),
    repoId: repoIdSchema,
    url: z.url(),
    number: z.number().int().positive(),
  }),
  // ADR 0018: an agent update the mapping has no kind for. The raw payload is capped.
  z.strictObject({ kind: z.literal("agent.unknown"), acpKind: z.string().max(200), raw: z.string().max(4000) }),

  // ---- milestone 1: the environment's setup (F-050) ----
  z.strictObject({ kind: z.literal("environment.setup_started") }),
  z.strictObject({
    kind: z.literal("environment.setup_output"),
    stream: z.enum(["stdout", "stderr"]),
    text: z.string().max(SETUP_OUTPUT_MAX_CHARS),
  }),
  // `environment.setup_finished` grew in minor 2: `setupFinished` and `setupFinishedV1` above.

  // ---- milestone 1: git and the PR (F-030, F-065, F-078) ----
  z.strictObject({
    kind: z.literal("git.pushed"),
    repoId: repoIdSchema,
    branch: branchNameSchema,
    headSha: gitShaSchema,
    /** The full ref pushed: `refs/heads/<branch>` or the hidden `refs/ostra/wip/<taskId>`. */
    ref: z.string().regex(/^refs\/[^\s]+$/, "a full ref"),
  }),
  z.strictObject({
    kind: z.literal("pr.text_set"),
    repoId: repoIdSchema,
    /** The agent's summary of the change (F-030/c2): untrusted, read as one clean line (`prTitleSchema`). */
    title: prTitleSchema,
    body: z.string().max(65_536),
  }),
  z.strictObject({
    kind: z.literal("session.ended"),
    outcome: sessionOutcomeSchema,
    /** Per repo of the task: whether its branch is ahead of its base after the final push. */
    repos: z.array(z.strictObject({ repoId: repoIdSchema, ahead: z.boolean() })),
  }),

  // ---- milestone 1: usage (F-089, ADR 0042, ADR 0036) ----
  // `usage.recorded` grew in minor 3: `usageRecorded` and `usageRecordedV2` above.
  z.strictObject({
    kind: z.literal("provider.rate_limited"),
    /** The key proxy saw the model provider answer with a rate limit (F-088, F-089). */
    providerId: providerIdSchema,
    /** How long the server holds new dispatches on the provider; the runner clamps it. */
    retryAfterSeconds: z.number().int().positive().max(RATE_LIMIT_HOLD_MAX_SECONDS),
  }),
  z.strictObject({
    kind: z.literal("session.usage"),
    /** The agent's own figure for its context window, once per turn: the context meter only. */
    contextUsed: tokenCount,
    contextSize: tokenCount,
  }),
] as const;

/**
 * The event union at the current minor (11). Minor 9 added only server events' optional fields
 * (`question.answered`'s `other`, `review.submitted`'s `repeat`, `draft.submitted`'s counts), which
 * no runner sends: the older unions take them too, and a runner's frame refuses every server kind
 * (`runnerEventSchema`). Minor 10 added `egress.blocked`; minor 11 the subscription's three events
 * and a `usage.recorded` with no provider (F-018).
 */
export const taskEventSchema = z.discriminatedUnion("kind", [
  userMessageV8,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecorded,
  approvalRequested,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...minor4NewEventOptions,
  ...minor5NewEventOptions,
  ...minor6NewEventOptions,
  ...minor7NewEventOptions,
  ...minor8NewEventOptions,
  ...minor10NewEventOptions,
  ...minor11NewEventOptions,
  ...minor11ServerEventOptions,
  ...agentOutputOptions,
  ...sharedEventOptions,
]);

/**
 * Minor 10's event union, kept for the codecs (ADR 0034): a minor-10 peer's events parse with it,
 * and it refuses minor 11's kinds and a `usage.recorded` with no provider (F-018).
 */
export const taskEventSchemaV10 = taskEventSchema.refine((event) => eventMinMinor(event) < 11, {
  error: "an event a minor-10 runner doesn't have",
});

/**
 * Minor 9's event union, kept for the codecs (ADR 0034): a minor-9 peer's events parse with it,
 * and it refuses minor 10's `egress.blocked` (F-052) and minor 11's events.
 */
export const taskEventSchemaV9 = taskEventSchema.refine((event) => eventMinMinor(event) < 10, {
  error: "an event a minor-9 runner doesn't have",
});

/**
 * Minor 7's event union, kept for the codecs (ADR 0034): a minor-7 peer's events parse with it,
 * and it refuses minor 8's kinds, `ticket-update` and a message's files.
 */
export const taskEventSchemaV7 = z.discriminatedUnion("kind", [
  userMessageV5,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecordedV10,
  approvalRequested,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...minor4NewEventOptions,
  ...minor5NewEventOptions,
  ...minor6NewEventOptions,
  ...minor7NewEventOptions,
  ...agentOutputOptions,
  ...sharedEventOptions,
]);

/**
 * Minor 6's event union, kept for the codecs (ADR 0034): a minor-6 peer's events parse with it,
 * and it refuses minor 7's kinds.
 */
export const taskEventSchemaV6 = z.discriminatedUnion("kind", [
  userMessageV5,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecordedV10,
  approvalRequested,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...minor4NewEventOptions,
  ...minor5NewEventOptions,
  ...minor6NewEventOptions,
  ...agentOutputOptions,
  ...sharedEventOptions,
]);

/**
 * Minor 5's event union, kept for the codecs (ADR 0034): a minor-5 peer's events parse with it,
 * and it refuses minor 6's kinds and the subagent on the agent's output.
 */
export const taskEventSchemaV5 = z.discriminatedUnion("kind", [
  userMessageV5,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecordedV10,
  approvalRequestedV5,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...minor4NewEventOptions,
  ...minor5NewEventOptions,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

/**
 * Minor 4's event union, kept for the codecs (ADR 0034): a minor-4 peer's events parse with it,
 * and it refuses minor 5's kinds and intents.
 */
export const taskEventSchemaV4 = z.discriminatedUnion("kind", [
  userMessageV2,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecordedV10,
  approvalRequestedV5,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...minor4NewEventOptions,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

/**
 * Minor 3's event union, kept for the codecs (ADR 0034): a minor-3 peer's events parse with it,
 * and it refuses minor 4's kinds.
 */
export const taskEventSchemaV3 = z.discriminatedUnion("kind", [
  userMessageV2,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStarted,
  usageRecordedV10,
  approvalRequestedV5,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...minor3NewEventOptions,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

/**
 * Minor 2's event union, kept for the codecs (ADR 0034): a minor-2 peer's events parse with it,
 * and it refuses minor 3's kinds.
 */
export const taskEventSchemaV2 = z.discriminatedUnion("kind", [
  userMessageV2,
  sessionRestoredV2,
  sessionCrashed,
  sessionSavedV2,
  sessionLimitReached,
  ticketFilesReadyV2,
  workspaceFilesOutsideRepos,
  turnStartedV2,
  usageRecordedV2,
  approvalRequestedV5,
  approvalAnswered,
  setupFinished,
  ...minor2NewEventOptions,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

/**
 * Minor 1's event union, kept for the codecs (ADR 0034): a minor-1 peer's events parse with it,
 * and it refuses minor 2's kinds and fields.
 */
export const taskEventSchemaV1 = z.discriminatedUnion("kind", [
  userMessage,
  sessionRestored,
  sessionCrashed,
  sessionSaved,
  sessionLimitReached,
  ticketFilesReady,
  workspaceFilesOutsideRepos,
  turnStartedV1,
  usageRecordedV2,
  approvalRequestedV1,
  approvalAnsweredV1,
  setupFinishedV1,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

/**
 * Minor 0's event union, kept for the codecs (ADR 0034): a minor-0 peer's events parse with it,
 * and it refuses minor 1's kinds and fields.
 */
export const taskEventSchemaV0 = z.discriminatedUnion("kind", [
  userMessageV0,
  sessionRestoredV0,
  sessionCrashedV0,
  turnStartedV1,
  usageRecordedV2,
  approvalRequestedV1,
  approvalAnsweredV1,
  setupFinishedV1,
  ...agentOutputOptionsV5,
  ...sharedEventOptions,
]);

export type TaskEvent = z.infer<typeof taskEventSchema>;
export type TaskEventKind = TaskEvent["kind"];
export type TaskEventOf<K extends TaskEventKind> = Extract<TaskEvent, { kind: K }>;

/**
 * The kinds that are never a row of a task's event log (task-event-log.md, "The kinds"): streaming
 * deltas and thoughts (the finished `agent.message` is the row), a tool call's progress, and its
 * end, which folds into its `tool.called` row. The Event log tab's count is every other event.
 */
export const eventLogFoldedKinds = ["agent.content", "agent.thought", "tool.progress", "tool.completed", "tool.failed"] as const satisfies readonly TaskEventKind[];

/**
 * The kinds minor 1 added. A sender never makes one for a peer at a lower minor: the runner
 * checks the negotiated minor before it records one, so its session numbers stay gap-free.
 */
export const minor1EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>([
  "session.saved",
  "session.limit_reached",
  "ticket.files_ready",
  "workspace.files_outside_repos",
]);

/** The kinds minor 2 added (milestone 3). As with minor 1's, a sender checks the minor first. */
export const minor2EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor2NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 3 added (milestone 4). A minor-3 runner talking to a minor-2 server sends no
 * `memory.used`; the rest are the server's own.
 */
export const minor3EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor3NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 4 added (milestone 5). A minor-4 runner talking to a minor-3 server sends no
 * `box.waiting` or `box.scheduled`; the rest are the server's own.
 */
export const minor4EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor4NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 5 added (milestone 6). A minor-5 runner talking to a minor-4 server sends no
 * `question.auto_answered` or `commit.filtered`: a minor-4 server gives it no automatic turn and
 * no `commitPaths`. The rest are the server's own.
 */
export const minor5EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor5NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds a runner may also send outside a task, in a `runner-event` frame: a snapshot build's
 * result when no task triggered the build (F-051), (minor 4) a box's wait before its sidecar holds
 * the task's session (F-093): `box.waiting` and `box.scheduled`, and (minor 8) a box that went away
 * with its sidecar while its task was on it (F-047): `box.lost`.
 */
export const runnerScopedEventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>([
  "snapshot.built",
  "snapshot.failed",
  "box.waiting",
  "box.scheduled",
  "box.lost",
]);

/**
 * The kinds minor 6 added (milestone 7, F-138): a subagent's start and its states. A minor-6 runner
 * talking to a minor-5 server sends neither, and its subagents' calls go flat.
 */
export const minor6EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor6NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 7 added (milestone 8, ADR 0068): an app process's state, the box's browser, a
 * picture, the previews' list, and the server's view, sharing and "Start the app" events. A
 * minor-7 runner talking to a minor-6 server sends none: that server gives it no app process, no
 * app tools and no view.
 */
export const minor7EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor7NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 8 added (milestone 9, ADR 0070): the runner's `files.written` and `box.lost`,
 * and the server's `ticket.context_read`. A minor-8 runner talking to a minor-7 server sends no
 * `files.written` (that server gives it no file) and no `box.lost` (that server learns of a lost
 * box from its sidecar's grace, as before).
 */
export const minor8EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor8NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 10 added (F-052, ADR 0073): the runner's `egress.blocked`, one per refused
 * destination. A minor-9 runner sends none and receives none.
 */
export const minor10EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor10NewEventOptions.map((option) => option.shape.kind.value),
);

/**
 * The kinds minor 11 added (F-018, ADR 0062): the runner's `subscription.usage`, `turn.limited` and
 * `subscription.refused`, for a task a member's subscription pays. A minor-10 runner sends none and
 * receives none: it's never offered such a task.
 */
export const minor11EventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor11NewEventOptions.map((option) => option.shape.kind.value),
);

/** The server's kinds new in minor 11 (F-155): `pr.reviewed`. No runner sends or receives them. */
export const minor11ServerEventKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>(
  minor11ServerEventOptions.map((option) => option.shape.kind.value),
);

/** The lowest minor that carries an event kind. */
export const eventKindMinMinor = (kind: TaskEventKind): number => {
  if (minor11EventKinds.has(kind) || minor11ServerEventKinds.has(kind)) {
    return 11;
  }
  if (minor10EventKinds.has(kind)) {
    return 10;
  }
  if (minor8EventKinds.has(kind)) {
    return 8;
  }
  if (minor7EventKinds.has(kind)) {
    return 7;
  }
  if (minor6EventKinds.has(kind)) {
    return 6;
  }
  if (minor5EventKinds.has(kind)) {
    return 5;
  }
  if (minor4EventKinds.has(kind)) {
    return 4;
  }
  if (minor3EventKinds.has(kind)) {
    return 3;
  }
  if (minor2EventKinds.has(kind)) {
    return 2;
  }
  return minor1EventKinds.has(kind) ? 1 : 0;
};

/** Whether a peer at `minor` can read an event of `kind`. */
export const eventKindSupportedAt = (kind: TaskEventKind, minor: number): boolean =>
  eventKindMinMinor(kind) <= minor;

/**
 * The lowest minor that carries this event: its kind's, or 11 for a `usage.recorded` with no
 * provider (a member's subscription paid it, F-018), which a minor-10 reader refuses.
 */
export const eventMinMinor = (event: TaskEvent): number =>
  event.kind === "usage.recorded" && event.providerId === null ? Math.max(11, eventKindMinMinor(event.kind)) : eventKindMinMinor(event.kind);

/** Whether a peer at `minor` can read this event, value and all: a sender checks it before it records one. */
export const eventSupportedAt = (event: TaskEvent, minor: number): boolean => eventMinMinor(event) <= minor;

// Minor 1's shapes of the events that grew in minor 2, as stripping objects: parsing a current
// event with one keeps minor 1's fields and drops the rest.
const userMessageStripV1 = z.object(userMessage.shape);
const turnStartedStripV1 = z.object(turnStartedV1.shape);
const approvalRequestedStripV1 = z.object(approvalRequestedV1.shape);
const approvalAnsweredStripV1 = z.object(approvalAnsweredV1.shape);
const sessionSavedStripV1 = z.object(sessionSaved.shape);
const sessionRestoredStripV1 = z.object(sessionRestored.shape);
const ticketFilesReadyStripV1 = z.object(ticketFilesReady.shape);
const setupFinishedStripV1 = z.object(setupFinishedV1.shape);

/** The fields minor 8 added to `user.message`. */
const minor8UserMessageKeys = ["files", "filesLeftOut", "imagesNotSent"] as const;

/**
 * An event without what minor 8 added to an existing kind: a `user.message` loses its files, and
 * a `ticket-update` intent, which a minor-7 reader reads as `message`.
 */
const dropMinor8Fields = (event: TaskEvent): TaskEvent => {
  if (event.kind !== "user.message") {
    return event;
  }
  const grown = minor8UserMessageKeys.some((key) => key in event) || event.intent === "ticket-update";
  if (!grown) {
    return event;
  }
  const minor7 = { ...event };
  for (const key of minor8UserMessageKeys) {
    Reflect.deleteProperty(minor7, key);
  }
  if (minor7.intent !== undefined && !messageIntentSupportedAt(minor7.intent, 7)) {
    Reflect.deleteProperty(minor7, "intent");
  }
  return minor7;
};

/**
 * An event without what minor 6 added to an existing kind: the subagent on the agent's output and
 * on an approval's request. A minor-5 reader shows the call as the main agent's, flat.
 */
const dropMinor6Fields = (event: TaskEvent): TaskEvent => {
  const grown =
    event.kind === "agent.message" || event.kind === "agent.thought" || event.kind === "tool.called" || event.kind === "plan.updated" || event.kind === "approval.requested";
  if (!grown || event.subagentId === undefined) {
    return event;
  }
  const minor5 = { ...event };
  Reflect.deleteProperty(minor5, "subagentId");
  return minor5;
};

/**
 * An event without what minor 5 added to an existing kind: a `user.message` whose intent is one of
 * milestone 6's loses it, which a minor-4 reader reads as `message`.
 */
const dropMinor5Fields = (event: TaskEvent): TaskEvent => {
  if (event.kind === "user.message" && event.intent !== undefined && !messageIntentSupportedAt(event.intent, 4)) {
    const minor4 = { ...event };
    Reflect.deleteProperty(minor4, "intent");
    return minor4;
  }
  return event;
};

// Minor 2's shapes of the events that grew in minor 3, as stripping objects.
const turnStartedStripV2 = z.object(turnStartedV2.shape);
const usageRecordedStripV2 = z.object(usageRecordedV2.shape);

/** An event without the fields minor 3 added: what a minor-2 peer reads. */
const dropMinor3Fields = (event: TaskEvent): TaskEvent => {
  if (event.kind === "turn.started") {
    return turnStartedStripV2.parse(event);
  }
  if (event.kind === "usage.recorded") {
    return usageRecordedStripV2.parse(event);
  }
  return event;
};

/** An event without the fields minor 2 added: what a minor-1 peer reads. */
const dropMinor2Fields = (event: TaskEvent): TaskEvent => {
  if (event.kind === "user.message") {
    return userMessageStripV1.parse(event);
  }
  if (event.kind === "turn.started") {
    return turnStartedStripV1.parse(event);
  }
  if (event.kind === "approval.requested") {
    return approvalRequestedStripV1.parse(event);
  }
  if (event.kind === "approval.answered") {
    return approvalAnsweredStripV1.parse(event);
  }
  if (event.kind === "session.saved") {
    return sessionSavedStripV1.parse(event);
  }
  if (event.kind === "session.restored") {
    return sessionRestoredStripV1.parse(event);
  }
  if (event.kind === "ticket.files_ready") {
    return ticketFilesReadyStripV1.parse(event);
  }
  if (event.kind === "environment.setup_finished") {
    return setupFinishedStripV1.parse(event);
  }
  return event;
};

/**
 * An event as a peer at `minor` reads it: below minor 2, the fields minor 2 added are dropped;
 * below minor 1, minor 1's too. Below minor 3, `turn.started` loses its level and
 * `usage.recorded` its reasoning tokens (F-137). Below minor 6, the agent's output and an
 * approval's request lose their subagent (F-138). Below minor 8, a `user.message` loses its files
 * and a `ticket-update` intent (ADR 0070). A kind the minor lacks is returned as it is, and that
 * peer refuses it: senders check `eventKindSupportedAt` first. So is a `usage.recorded` with no
 * provider (minor 11, F-018), which a minor-10 peer refuses: senders check `eventSupportedAt`.
 */
export const encodeEventForMinor = (event: TaskEvent, minor: number): TaskEvent => {
  if (minor >= 8) {
    return event;
  }
  const v7 = dropMinor8Fields(event);
  // Minor 7 added kinds only, no field to an existing kind: a minor-6 reader reads every event it
  // has a kind for as minor 7 does.
  if (minor >= 6) {
    return v7;
  }
  const v5 = dropMinor6Fields(v7);
  if (minor >= 5) {
    return v5;
  }
  const v4 = dropMinor5Fields(v5);
  if (minor >= 3) {
    return v4;
  }
  const v2 = dropMinor3Fields(v4);
  if (minor >= 2) {
    return v2;
  }
  const v1 = dropMinor2Fields(v2);
  if (minor >= 1) {
    return v1;
  }
  if (v1.kind === "user.message") {
    return {
      kind: v1.kind,
      memberId: v1.memberId,
      clientMessageId: v1.clientMessageId,
      text: v1.text,
      delivery: v1.delivery,
    };
  }
  if (v1.kind === "session.restored") {
    return { kind: v1.kind };
  }
  if (v1.kind === "session.crashed") {
    return { kind: v1.kind, error: v1.error };
  }
  return v1;
};

export const taskEventKinds: readonly TaskEventKind[] = taskEventSchema.options.map(
  (option) => option.shape.kind.value,
);

const knownKinds: ReadonlySet<string> = new Set(taskEventKinds);

/** Whether a string names an event kind this build knows. */
export const isTaskEventKind = (kind: string): kind is TaskEventKind => knownKinds.has(kind);

/**
 * Kinds only the server writes. A runner can never forge a member's message or answer, a runner's
 * connection or a PR (ADR 0036). The gateway refuses a batch that holds one.
 */
export const serverOnlyKinds: ReadonlySet<TaskEventKind> = new Set<TaskEventKind>([
  "user.message",
  "turn.cancel_requested",
  "approval.answered",
  "question.answered",
  "driver.changed",
  "runner.connected",
  "runner.lost",
  "pr.opened",
  // Minor 2 (milestone 3):
  "plan.answered",
  "diff.comments_sent",
  "ticket.closed",
  "pr.comment_received",
  // Minor 3 (milestone 4):
  "memory.proposed",
  "turn.held",
  "turn.released",
  "review.check_updated",
  "pr.related_updated",
  "effort.changed",
  // Minor 4 (milestone 5):
  "task.cancelled",
  "runner.drained",
  "runner.resumed",
  // Minor 5 (milestone 6):
  "automation.started",
  "task.approval_requested",
  "task.approved",
  "task.rejected",
  "tracker.session_event",
  "draft.submitted",
  "draft.applied",
  "ci.updated",
  "round.started",
  "round.capped",
  "review.submitted",
  "review.posted",
  "reviewers.updated",
  "environment.proposed",
  // Minor 7 (milestone 8):
  "preview.opened",
  "preview.closed",
  "preview.level_changed",
  "preview.link_created",
  "preview.link_revoked",
  "app.started_by",
  // Minor 8 (milestone 9):
  "ticket.context_read",
  // Minor 11 (milestone 12): core's line when the subscription paying a task changes.
  "subscription.moved",
  // Minor 11 (F-155):
  "pr.reviewed",
]);

// ---------- the read side ----------

/**
 * What a reader gets for a stored event whose kind this build doesn't know (an older panel reading
 * a newer server). The fold shows it as a visible "unsupported event" row, never a silent drop.
 */
export type UnsupportedEvent = { readonly kind: "unsupported"; readonly rawKind: string };

const unsupportedEventSchema = z
  .looseObject({
    kind: z.string().refine((kind) => !knownKinds.has(kind), "a known kind must match its schema"),
  })
  .transform((raw): UnsupportedEvent => ({ kind: "unsupported", rawKind: raw.kind }));

/**
 * The read side's event schema. A known kind must match its schema exactly, unknown fields
 * refused. An unknown kind reads as `unsupported`.
 */
export const readEventSchema = z.union([taskEventSchema, unsupportedEventSchema]);
export type ReadEvent = z.infer<typeof readEventSchema>;

/** An event as the server stores it and the panel reads it, with both its numbers (ADR 0035). */
export const storedEventSchema = z.strictObject({
  taskId: taskIdSchema,
  /** The server's number within the task: the browser's cursor. */
  seq: taskSeqSchema,
  sessionId: sessionIdSchema,
  /**
   * The peer's number within the session: what makes saving idempotent. `null` for an event the
   * server wrote itself (the server-only kinds), which no peer numbered.
   */
  sessionSeq: sessionSeqSchema.nullable(),
  /** When the peer recorded it (the server, for its own events), in ms since the epoch. */
  at: epochMsSchema,
  event: readEventSchema,
});
export type StoredEvent = z.infer<typeof storedEventSchema>;

/**
 * An event as a peer sends it up, in an `events` frame (ADR 0034). Server-only kinds are refused
 * here, so the gateway never has to remember to.
 */
export const runnerEventSchema = z.strictObject({
  sessionId: sessionIdSchema,
  sessionSeq: sessionSeqSchema,
  leaseEpoch: leaseEpochSchema,
  /** When the peer recorded it, in ms since the epoch, by the peer's clock. */
  at: epochMsSchema,
  event: taskEventSchema.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});
export type RunnerEvent = z.infer<typeof runnerEventSchema>;

/** Minor 10's `runnerEventSchema`, for the up codec of a minor-10 peer: it refuses minor 11's events. */
export const runnerEventSchemaV10 = runnerEventSchema.extend({
  event: taskEventSchemaV10.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 9's `runnerEventSchema`, for the up codec of a minor-9 peer: it refuses minor 10's kinds. */
export const runnerEventSchemaV9 = runnerEventSchema.extend({
  event: taskEventSchemaV9.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 7's `runnerEventSchema`, for the up codec of a minor-7 peer. */
export const runnerEventSchemaV7 = runnerEventSchema.extend({
  event: taskEventSchemaV7.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 6's `runnerEventSchema`, for the up codec of a minor-6 peer. */
export const runnerEventSchemaV6 = runnerEventSchema.extend({
  event: taskEventSchemaV6.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 5's `runnerEventSchema`, for the up codec of a minor-5 peer. */
export const runnerEventSchemaV5 = runnerEventSchema.extend({
  event: taskEventSchemaV5.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 4's `runnerEventSchema`, for the up codec of a minor-4 peer. */
export const runnerEventSchemaV4 = runnerEventSchema.extend({
  event: taskEventSchemaV4.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 3's `runnerEventSchema`, for the up codec of a minor-3 peer. */
export const runnerEventSchemaV3 = runnerEventSchema.extend({
  event: taskEventSchemaV3.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 2's `runnerEventSchema`, for the up codec of a minor-2 peer. */
export const runnerEventSchemaV2 = runnerEventSchema.extend({
  event: taskEventSchemaV2.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 1's `runnerEventSchema`, for the up codec of a minor-1 peer. */
export const runnerEventSchemaV1 = runnerEventSchema.extend({
  event: taskEventSchemaV1.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});

/** Minor 0's `runnerEventSchema`, for the up codec of a minor-0 peer. */
export const runnerEventSchemaV0 = runnerEventSchema.extend({
  event: taskEventSchemaV0.refine((event) => !serverOnlyKinds.has(event.kind), {
    error: "only the server writes this kind",
  }),
});
