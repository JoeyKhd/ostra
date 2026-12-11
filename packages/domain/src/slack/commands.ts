import {
  needsYouItemIdSchema,
  projectIdSchema,
  questionIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { MemberId, ProjectId, QuestionId, TaskId } from "@ostra/protocol";
import { z } from "zod";

import { requireProjectAccess, visibleProjects } from "../access.ts";
import type { ProjectAccessInfo } from "../access.ts";
import type { TaskStateName } from "../lifecycles/task.ts";
import { isLiveTaskState } from "../use-cases/issue-commands.ts";
import type { SlackActorResolution } from "../use-cases/slack-links.ts";

// Milestone 15, ticket 04 (F-168..F-172, ADR 0078): pure Slack text decoding, command parsing,
// message routing decisions, and strict opaque-ID Zod codecs for Block Kit interactive payloads.
// All Slack message text is untrusted data: parsed in linear time with zero code execution,
// code fences respected, and never logged.

// ---------- 1. Untrusted Slack markup decoding (F-169/c5) ----------

const decodeEntities = (text: string): string =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/**
 * Decodes Slack's mrkdwn link/mention tokens (`<@U123>`, `<@U123|sam>`, `<#C123|backend>`,
 * `<!subteam^S123|@eng>`, `<!here>`, `<https://example.com|label>`, `<https://example.com>`) and
 * HTML entities (`&amp;`, `&lt;`, `&gt;`) into plain text (F-169/c5). Pure, linear time on any
 * input including 64 KiB bodies; treats shell metacharacters and markdown as literal data.
 */
export const decodeSlackMarkup = (raw: string): string => {
  const out: string[] = [];
  let cursor = 0;
  const len = raw.length;

  while (cursor < len) {
    const open = raw.indexOf("<", cursor);
    if (open === -1) {
      out.push(decodeEntities(raw.slice(cursor)));
      break;
    }
    if (open > cursor) {
      out.push(decodeEntities(raw.slice(cursor, open)));
    }
    const close = raw.indexOf(">", open + 1);
    if (close === -1) {
      out.push(decodeEntities(raw.slice(open)));
      break;
    }
    const inner = raw.slice(open + 1, close);
    // Reject angle tokens containing newlines or inner `<` so malformed text stays literal.
    if (inner === "" || inner.includes("\n") || inner.includes("<")) {
      out.push("<");
      cursor = open + 1;
      continue;
    }
    const pipe = inner.indexOf("|");
    const target = pipe === -1 ? inner : inner.slice(0, pipe);
    const label = pipe === -1 ? null : decodeEntities(inner.slice(pipe + 1));

    if (target.startsWith("@")) {
      const id = target.slice(1);
      if (/^[UW][A-Z0-9_]+$/.test(id)) {
        out.push(label !== null && label !== "" ? `@${label.replace(/^@/, "")}` : `@${id}`);
        cursor = close + 1;
        continue;
      }
    } else if (target.startsWith("#")) {
      const id = target.slice(1);
      if (/^[CG][A-Z0-9_]+$/.test(id)) {
        out.push(label !== null && label !== "" ? `#${label.replace(/^#/, "")}` : `#${id}`);
        cursor = close + 1;
        continue;
      }
    } else if (target.startsWith("!")) {
      const special = target.slice(1);
      if (label !== null && label !== "") {
        out.push(label);
      } else if (special === "here" || special === "channel" || special === "everyone") {
        out.push(`@${special}`);
      } else {
        out.push(decodeEntities(special));
      }
      cursor = close + 1;
      continue;
    } else if (/^(?:https?:\/\/|mailto:)/i.test(target)) {
      const decodedTarget = decodeEntities(target);
      out.push(label !== null && label !== "" && label !== decodedTarget ? `${label} (${decodedTarget})` : decodedTarget);
      cursor = close + 1;
      continue;
    }

    // Not a Slack token: preserve literal `<...>`.
    out.push("<");
    cursor = open + 1;
  }

  return out.join("");
};

// ---------- 2. Command parsing (F-169/c2, c4, c5; F-171/c1) ----------

export type SlackCommandVerb = "code" | "refine";
export type SlackSteerMode = "default" | "interrupt";

export type ParsedSlackCommand = {
  /** Whether an explicit `@ostra`, `/ostra`, or `@<botUserId>` invocation was present outside code fences. */
  readonly explicitMention: boolean;
  /** `refine` when the prompt begins with `refine`, else `code`. */
  readonly verb: SlackCommandVerb;
  /** `interrupt` when prefixed with `stop:` or `interrupt:`, else `default`. */
  readonly steerMode: SlackSteerMode;
  /** Optional DM project prefix from `[project-slug]` or `in <project>:`. */
  readonly projectHint: string | null;
  /** The prompt text after stripping mention, project hint, steer prefix and leading `refine`. Untrusted: never log. */
  readonly prompt: string;
  /** The full text after stripping only the leading mention (for steering/answering threads). Untrusted: never log. */
  readonly rawText: string;
};

const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})/;
const OSTRA_TRIGGER = /^[ \t]*([/@])ostra(?![\w-])[ \t:,]*(.*)$/i;
const LEADING_REFINE = /^refine(?![\w-])[ \t:,]*(.*)$/is;
const LEADING_INTERRUPT = /^(?:stop|interrupt)[ \t]*:[ \t]*(.*)$/is;
const DM_BRACKET_PROJECT = /^\[([a-z0-9][a-z0-9 _.-]{0,79})\][ \t:,]*(.*)$/is;
const DM_IN_PROJECT = /^in[ \t]+([a-z0-9][a-z0-9 _.-]{0,79})[ \t]*:[ \t]*(.*)$/is;

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const extractTriggerBody = (
  text: string,
  botUserId: string | null,
): { readonly explicitMention: boolean; readonly body: string } => {
  const botPattern =
    botUserId !== null && /^[UW][A-Z0-9_]+$/.test(botUserId)
      ? new RegExp(`^[ \\t]*@${escapeRegex(botUserId)}(?![\\w-])[ \\t:,]*(.*)$`, "i")
      : null;

  const lines = text.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (fenceChar !== null) {
      const trimmed = line.replace(/^[ ]{0,3}/, "");
      if (trimmed.startsWith(fenceChar.repeat(fenceLen))) {
        let count = 0;
        while (count < trimmed.length && trimmed[count] === fenceChar) {
          count += 1;
        }
        if (trimmed.slice(count).trim() === "") {
          fenceChar = null;
          fenceLen = 0;
        }
      }
      continue;
    }

    const open = FENCE_OPEN.exec(line);
    if (open?.[1] !== undefined) {
      const marker = open[1];
      const ch = marker.startsWith("~") ? "~" : "`";
      const info = line.slice(open[0].length);
      if (ch === "~" || !info.includes("`")) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
    }

    const ostraMatch = OSTRA_TRIGGER.exec(line);
    const botMatch = ostraMatch === null && botPattern !== null ? botPattern.exec(line) : null;
    const match = ostraMatch ?? botMatch;
    if (match === null) {
      continue;
    }
    const rest = ostraMatch !== null ? (ostraMatch[2] ?? "") : (botMatch?.[1] ?? "");
    const after = [rest, ...lines.slice(i + 1)].join("\n").trim();
    const before = lines.slice(0, i).join("\n").trim();
    const body = after === "" ? before : after;
    return { explicitMention: true, body };
  }

  return { explicitMention: false, body: text.trim() };
};

/**
 * Parses a decoded Slack message (F-169/c2, c4, c5; F-171/c1): recognizes `@ostra`, `/ostra`, or
 * `@<botUserId>` outside fenced code blocks, leading `stop:` / `interrupt:` steer prefixes, DM
 * project prefixes `[project-slug]` and `in <project>:`, and `@ostra refine <prompt>`.
 * Linear time on any input including 64 KiB payloads. Pure.
 */
export const parseSlackCommand = (
  decodedText: string,
  options: { readonly botUserId?: string | null } = {},
): ParsedSlackCommand => {
  const { explicitMention, body } = extractTriggerBody(decodedText, options.botUserId ?? null);

  let working = body;
  let steerMode: SlackSteerMode = "default";
  const interruptMatch = LEADING_INTERRUPT.exec(working);
  if (interruptMatch !== null) {
    steerMode = "interrupt";
    working = (interruptMatch[1] ?? "").trim();
  }

  let projectHint: string | null = null;
  const bracketMatch = DM_BRACKET_PROJECT.exec(working);
  if (bracketMatch?.[1] !== undefined) {
    projectHint = bracketMatch[1].trim();
    working = (bracketMatch[2] ?? "").trim();
  } else {
    const inMatch = DM_IN_PROJECT.exec(working);
    if (inMatch?.[1] !== undefined) {
      projectHint = inMatch[1].trim();
      working = (inMatch[2] ?? "").trim();
    }
  }

  let verb: SlackCommandVerb = "code";
  const refineMatch = LEADING_REFINE.exec(working);
  if (refineMatch !== null) {
    verb = "refine";
    working = (refineMatch[1] ?? "").trim();
  }

  return {
    explicitMention,
    verb,
    steerMode,
    projectHint,
    prompt: working,
    rawText: body,
  };
};

// ---------- 3. Pure Slack message routing decision (F-168..F-171) ----------

export type SlackAccessibleProject = ProjectAccessInfo & {
  readonly name: string;
  readonly slug: string;
};

export type SlackThreadTaskInfo = {
  readonly id: TaskId;
  readonly state: TaskStateName;
  readonly driverMemberId: MemberId | null;
};

export type SlackProjectPickerCandidate = {
  readonly projectId: ProjectId;
  readonly name: string;
  readonly slug: string;
  readonly lastUsed: boolean;
};

export type SlackMessageIgnoreReason =
  | "installation-not-active"
  | "bot"
  | "outsider"
  | "deleted"
  | "already-prompted-connect"
  | "already-prompted-bind"
  | "no-project-access"
  | "no-accessible-projects"
  | "unrelated-channel-message"
  | "empty-prompt"
  | "not-driver";

export type SlackMessageDecision =
  | { readonly kind: "start-code"; readonly projectId: ProjectId; readonly memberId: MemberId; readonly prompt: string }
  | { readonly kind: "start-refine"; readonly projectId: ProjectId; readonly memberId: MemberId; readonly prompt: string }
  | {
      readonly kind: "pick-project";
      readonly memberId: MemberId;
      readonly prompt: string;
      readonly taskKind: SlackCommandVerb;
      readonly candidates: readonly SlackProjectPickerCandidate[];
    }
  | {
      readonly kind: "steer";
      readonly taskId: TaskId;
      readonly memberId: MemberId;
      readonly prompt: string;
      readonly mode: SlackSteerMode;
      readonly needsTakeover: boolean;
    }
  | { readonly kind: "reopen"; readonly taskId: TaskId; readonly memberId: MemberId; readonly prompt: string }
  | {
      readonly kind: "answer-question";
      readonly taskId: TaskId;
      readonly questionId: QuestionId;
      readonly memberId: MemberId;
      readonly answer: string;
    }
  | { readonly kind: "prompt-connect"; readonly slackUserId: string }
  | { readonly kind: "prompt-bind"; readonly slackChannelId: string }
  | { readonly kind: "ignore"; readonly reason: SlackMessageIgnoreReason };

export type DecideSlackMessageInput = {
  readonly installation: {
    readonly state: "pending" | "active" | "failed" | "revoked";
    readonly botUserId: string | null;
  };
  readonly actor: SlackActorResolution;
  readonly slackUserId: string;
  readonly channel: { readonly id: string; readonly kind: "channel" | "dm" };
  /** Present when the message arrived inside an existing `SlackTaskThread`. */
  readonly thread: { readonly threadTs: string } | null;
  /** The project bound to the channel or thread, or `null` for an unbound channel / new DM. */
  readonly project: ProjectAccessInfo | null;
  /** The task tied to `thread`, when `thread !== null`. */
  readonly liveTask: SlackThreadTaskInfo | null;
  /** An open question on `liveTask` that a thread reply can answer directly (F-172/c5). */
  readonly openQuestion?: { readonly questionId: QuestionId } | null;
  /** Projects in the organization (filtered by `visibleProjects` for DM starts, Q400). */
  readonly accessibleProjects?: readonly SlackAccessibleProject[];
  /** The member's most recently used project ID, placed first in the DM picker (Q400). */
  readonly lastProjectId?: ProjectId | null;
  /** Raw Slack message text (untrusted; decoded inside `decideSlackMessage`). */
  readonly rawText: string;
  /** True if Slack delivered this via `app_mention` (even if bot mention is stripped). */
  readonly isAppMention?: boolean;
  readonly alreadyPromptedConnect?: boolean;
  readonly alreadyPromptedBind?: boolean;
};

const findProjectByHint = (
  projects: readonly SlackAccessibleProject[],
  hint: string,
): SlackAccessibleProject | null => {
  const needle = hint.trim().toLowerCase();
  if (needle === "") {
    return null;
  }
  const bySlug = projects.find((project) => project.slug.toLowerCase() === needle);
  if (bySlug !== undefined) {
    return bySlug;
  }
  const byName = projects.filter((project) => project.name.toLowerCase() === needle);
  return byName.length === 1 ? (byName[0] ?? null) : null;
};

const orderPickerCandidates = (
  projects: readonly SlackAccessibleProject[],
  lastProjectId: ProjectId | null,
): readonly SlackProjectPickerCandidate[] => {
  const sorted = [...projects].sort((a, b) => {
    const aLast = lastProjectId !== null && a.id === lastProjectId ? 0 : 1;
    const bLast = lastProjectId !== null && b.id === lastProjectId ? 0 : 1;
    if (aLast !== bLast) {
      return aLast - bLast;
    }
    return a.name.localeCompare(b.name);
  });
  return sorted.map((project) => ({
    projectId: project.id,
    name: project.name,
    slug: project.slug,
    lastUsed: lastProjectId !== null && project.id === lastProjectId,
  }));
};

/**
 * Pure routing decision for an inbound Slack message (F-168..F-172, ADR 0078): handles bots,
 * outsiders, unlinked users (one Connect prompt), unbound channels (one Bind prompt), DM project
 * disambiguation (last project first), channel `@ostra` / `@ostra refine` starts, thread steering
 * (`stop:`/`interrupt:` and takeover), thread reopening, and free-text question answers.
 */
export const decideSlackMessage = (input: DecideSlackMessageInput): SlackMessageDecision => {
  if (input.installation.state !== "active") {
    return { kind: "ignore", reason: "installation-not-active" };
  }
  if (input.actor.kind === "ignored") {
    return { kind: "ignore", reason: input.actor.reason };
  }

  const decoded = decodeSlackMarkup(input.rawText);
  const parsed = parseSlackCommand(decoded, { botUserId: input.installation.botUserId });
  const mentioned = parsed.explicitMention || input.isAppMention === true;

  // Unrelated chatter in a channel (neither in a tracked task thread nor mentioning ostra): drop immediately.
  if (input.channel.kind === "channel" && input.thread === null && !mentioned) {
    return { kind: "ignore", reason: "unrelated-channel-message" };
  }

  // Unlinked workspace member: at most one Connect prompt (F-168/c5).
  if (input.actor.kind === "unlinked") {
    return input.alreadyPromptedConnect === true
      ? { kind: "ignore", reason: "already-prompted-connect" }
      : { kind: "prompt-connect", slackUserId: input.slackUserId };
  }

  const { memberId, scope } = input.actor;

  // ---------- Existing task thread: steer, answer open question, or reopen (F-171, F-172/c5) ----------
  if (input.thread !== null) {
    if (input.project === null || !requireProjectAccess(scope, input.project, "read").ok) {
      return { kind: "ignore", reason: "no-project-access" };
    }
    if (input.liveTask === null) {
      return { kind: "ignore", reason: "unrelated-channel-message" };
    }
    const replyText = parsed.steerMode === "interrupt" ? parsed.prompt : parsed.rawText;
    if (replyText === "") {
      return { kind: "ignore", reason: "empty-prompt" };
    }
    if (isLiveTaskState(input.liveTask.state)) {
      const needsTakeover = input.liveTask.driverMemberId !== null && input.liveTask.driverMemberId !== memberId;
      if (input.openQuestion !== undefined && input.openQuestion !== null && parsed.steerMode === "default") {
        if (needsTakeover) {
          return { kind: "ignore", reason: "not-driver" };
        }
        return {
          kind: "answer-question",
          taskId: input.liveTask.id,
          questionId: input.openQuestion.questionId,
          memberId,
          answer: replyText,
        };
      }
      return {
        kind: "steer",
        taskId: input.liveTask.id,
        memberId,
        prompt: replyText,
        mode: parsed.steerMode,
        needsTakeover,
      };
    }
    return {
      kind: "reopen",
      taskId: input.liveTask.id,
      memberId,
      prompt: replyText,
    };
  }

  // ---------- Bound or unbound channel starter (F-169/c2) ----------
  if (input.channel.kind === "channel") {
    if (input.project === null) {
      return input.alreadyPromptedBind === true
        ? { kind: "ignore", reason: "already-prompted-bind" }
        : { kind: "prompt-bind", slackChannelId: input.channel.id };
    }
    if (!requireProjectAccess(scope, input.project, "read").ok) {
      return { kind: "ignore", reason: "no-project-access" };
    }
    if (parsed.prompt === "") {
      return { kind: "ignore", reason: "empty-prompt" };
    }
    return parsed.verb === "refine"
      ? { kind: "start-refine", projectId: input.project.id, memberId, prompt: parsed.prompt }
      : { kind: "start-code", projectId: input.project.id, memberId, prompt: parsed.prompt };
  }

  // ---------- DM starter (F-169/c4, Q400) ----------
  const visible = visibleProjects(scope, input.accessibleProjects ?? []);
  if (visible.length === 0) {
    return { kind: "ignore", reason: "no-accessible-projects" };
  }
  if (parsed.prompt === "") {
    return { kind: "ignore", reason: "empty-prompt" };
  }

  if (parsed.projectHint !== null) {
    const matched = findProjectByHint(visible, parsed.projectHint);
    if (matched !== null) {
      return parsed.verb === "refine"
        ? { kind: "start-refine", projectId: matched.id, memberId, prompt: parsed.prompt }
        : { kind: "start-code", projectId: matched.id, memberId, prompt: parsed.prompt };
    }
  }

  if (visible.length === 1) {
    const only = visible[0];
    if (only !== undefined) {
      return parsed.verb === "refine"
        ? { kind: "start-refine", projectId: only.id, memberId, prompt: parsed.prompt }
        : { kind: "start-code", projectId: only.id, memberId, prompt: parsed.prompt };
    }
  }

  return {
    kind: "pick-project",
    memberId,
    prompt: parsed.prompt,
    taskKind: parsed.verb,
    candidates: orderPickerCandidates(visible, input.lastProjectId ?? null),
  };
};

// ---------- 4. Opaque-ID Block Kit action & modal payload codecs (F-172/c3, c5; slack-thread-cards.md) ----------

/** Slack's hard limit for Block Kit button `value` and modal `private_metadata` strings. */
export const SLACK_BLOCK_VALUE_MAX_CHARS = 2000;

/**
 * Opaque payload carried in Block Kit needs-you action buttons (F-172/c3, slack-thread-cards.md:
 * `{"item":"ny_8k2p","act":"approve"}`). Rejects unknown fields; never carries secrets or prompt text.
 */
export const slackNeedsYouActionPayloadSchema = z.strictObject({
  item: needsYouItemIdSchema,
  act: z.enum(["approve", "allow_task", "deny", "option", "answer_modal", "approve_plan", "revise_plan"]),
  opt: z.string().min(1).max(128).optional(),
});
export type SlackNeedsYouActionPayload = z.infer<typeof slackNeedsYouActionPayloadSchema>;

/** Opaque payload carried in DM project-picker buttons (F-169/c4, Q400). */
export const slackProjectPickPayloadSchema = z.strictObject({
  kind: z.literal("pick_project"),
  projectId: projectIdSchema,
  taskKind: z.enum(["code", "refine"]),
  /** Reference to the saved DM draft / inbound message `ts`, never the raw prompt body. */
  draftKey: z.string().min(1).max(128),
});
export type SlackProjectPickPayload = z.infer<typeof slackProjectPickPayloadSchema>;

/** Opaque `private_metadata` carried by the free-text "Answer in ostra" modal (F-172/c5). */
export const slackAnswerModalMetadataSchema = z.strictObject({
  item: needsYouItemIdSchema,
  taskId: taskIdSchema,
  questionId: questionIdSchema,
});
export type SlackAnswerModalMetadata = z.infer<typeof slackAnswerModalMetadataSchema>;

/** Serializes a validated opaque Slack action payload to JSON within Slack's 2000-char budget. */
export const encodeSlackActionPayload = (
  payload: SlackNeedsYouActionPayload | SlackProjectPickPayload | SlackAnswerModalMetadata,
): string => {
  const encoded = JSON.stringify(payload);
  if (encoded.length > SLACK_BLOCK_VALUE_MAX_CHARS) {
    throw new Error("Slack action payload exceeds Slack's 2000-character limit");
  }
  return encoded;
};

const parseJsonWith = <T,>(schema: z.ZodType<T>, raw: string): { readonly ok: true; readonly value: T } | { readonly ok: false } => {
  if (raw.length > SLACK_BLOCK_VALUE_MAX_CHARS) {
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  const checked = schema.safeParse(parsed);
  return checked.success ? { ok: true, value: checked.data } : { ok: false };
};

export const parseSlackNeedsYouActionPayload = (raw: string) => parseJsonWith(slackNeedsYouActionPayloadSchema, raw);
export const parseSlackProjectPickPayload = (raw: string) => parseJsonWith(slackProjectPickPayloadSchema, raw);
export const parseSlackAnswerModalMetadata = (raw: string) => parseJsonWith(slackAnswerModalMetadataSchema, raw);
