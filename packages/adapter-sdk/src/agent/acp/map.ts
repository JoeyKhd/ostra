import path from "node:path";

import { runnerLimits, segmentIdSchema, subagentIdSchema, toolCallIdSchema } from "@ostra/protocol";
import type { ApprovalOption, ContentBlock, PlanEntry, SegmentId, TaskEvent, ToolCallId, ToolKind } from "@ostra/protocol";
import { z } from "zod";

import { inlineSubagentId } from "../base.ts";
import type { AcpUpdate, MapContext, PermissionRequest, SubagentNotice, SubagentRef } from "../base.ts";

// The ACP-to-ostra event mapping every agent shares (ADR 0018, ADR 0036, Q124), by the table in
// `research/agent-ui-stream.md`. Ported from spikes/live-stream-and-task-view/src/producer/
// acp-map.ts, reshaped to the driver's seam: one update in, events out, with the mapper keeping
// the open text segment per session.
//
// ACP is vendor-owned, so every schema here tolerates unknown fields (AGENTS.md). Nothing an
// agent sends is dropped silently: an update the table has no row for becomes `agent.unknown`.
// An ACP type never leaves this file: the events are ostra's own.
//
// The rows it implements (the table's numbers):
//   2   user_message_chunk             ignored: the server's `user.message` is authoritative
//   3   agent_message_chunk, text      buffered into one segment, `agent.message` when it closes
//   4   agent_message_chunk, non-text  `agent.content`
//   5   agent_thought_chunk            as 3, `agent.thought`
//   6   tool_call                      `tool.called`. A call that comes without its input (OpenCode
//                                      sends a command or a path in the call's first update) is held
//                                      until that update, and no longer than the next update that
//                                      isn't about a tool call, or the turn's end
//   7   tool_call_update in_progress   `tool.progress`, for any tool with content
//   8   tool_call_update completed     `tool.completed`
//   9   tool_call_update failed        `tool.failed`
//   14  plan                           `plan.updated`
//   -   plan_update, plan_removed      milestone 12 (F-018): ACP's plan operations, per `planId`. An
//                                      `items` plan is `plan.updated`: the session's own (`plan`) the
//                                      task's, a subagent's (`plan:<call>`) that subagent's, or nothing
//                                      when no subagent is named for it; removed, an empty one. A
//                                      `markdown` plan (Claude Code's `plan-mode`) is an `agent.message`
//                                      of its own, which F-063's plan card reads
//   15  available_commands_update      ignored (task state, not a message)
//   16  current_mode_update,           `session.config_changed`
//       config_option_update
//   17  session_info_update            ignored (task state)
//   18  usage_update                   `session.usage`, once per turn, when the turn ends
//   19  notice                         ignored (display only, "not part of session history")
//   20  compaction_update              `compaction.updated`; its summary chunks join the summary
//   -   anything else                  `agent.unknown`
// Rows 10 to 13 (permissions and questions) are the driver's callbacks, and 21 to 22 (the turn's
// end) are the base class's.
//
// Subagents (F-138, protocol minor 6). An update the driver names a subagent's (`MapContext.subagent`)
// maps as above, with the subagent on its `agent.message`, `agent.thought`, `tool.called` and
// `plan.updated`, and its own text segment, so a subagent's answer is never the main agent's and
// never streams into the thread. Its mode, config, usage and compaction updates aren't the
// session's and are left out. A call whose input names a subagent (OpenCode's `subagent` tool:
// `agent`, `description`, `prompt`) and whose output names the session it started
// (`rawOutput.metadata.sessionID`) is followed by `subagent.started`.
//
// Inline subagents (milestone 12, F-018, `MapContext.inlineSubagents`). A subagent runs inside the
// call that started it (Claude Code's Task tool: `subagent_type`, `description`, `prompt`), its
// updates stamped with that call, which the adapter reads into `MapContext.subagent`. Once the call
// carries the subagent's prompt it's followed by `subagent.started`, named `inlineSubagentId` of the
// call; its completion or failure by `subagent.status`; and a turn that ends first, by `interrupted`.

// ---------- the ACP shapes ostra reads ----------

const location = z.looseObject({ path: z.string() });
const textContent = z.looseObject({ type: z.string(), text: z.string().optional() });
const toolContent = z.looseObject({
  type: z.string(),
  content: textContent.optional(),
  path: z.string().optional(),
  oldText: z.string().nullish(),
  newText: z.string().optional(),
});

const toolCallFields = z.looseObject({
  toolCallId: z.string().min(1),
  title: z.string().nullish(),
  kind: z.string().nullish(),
  status: z.string().nullish(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
  locations: z.array(location).nullish(),
  content: z.array(toolContent).nullish(),
});
type ToolCallFields = z.infer<typeof toolCallFields>;

const chunkFields = z.looseObject({ content: z.looseObject({ type: z.string() }), messageId: z.string().nullish() });

const planEntries = z.array(
  z.looseObject({
    content: z.string(),
    priority: z.enum(["high", "medium", "low"]).catch("medium"),
    status: z.enum(["pending", "in_progress", "completed"]).catch("pending"),
  }),
);
const planFields = z.looseObject({ entries: planEntries });

/** Milestone 12 (F-018): ACP's plan operations, which an agent sends a client that advertises `plan`. */
const planUpdateFields = z.looseObject({
  plan: z.union([
    z.looseObject({ type: z.literal("items"), planId: z.string().min(1), entries: planEntries }),
    z.looseObject({ type: z.literal("markdown"), planId: z.string().min(1), content: z.string() }),
  ]),
});
const planRemovedFields = z.looseObject({ planId: z.string().min(1) });

/** A subagent's plan ID: `plan:<the call that started it>`. The session's own is `plan`. */
const SUBAGENT_PLAN_PREFIX = "plan:";

const modeFields = z.looseObject({ currentModeId: z.string().min(1) });

const configFields = z.looseObject({
  configOptions: z.array(z.looseObject({ id: z.string().min(1), currentValue: z.unknown().optional() })),
});

const usageFields = z.looseObject({ used: z.number().nonnegative(), size: z.number().nonnegative() });

const compactionFields = z.looseObject({ status: z.string().nullish() });
const summaryFields = z.looseObject({ content: textContent.optional() });

const imageContent = z.looseObject({
  type: z.literal("image"),
  data: z.string().optional(),
  mimeType: z.string().optional(),
  uri: z.string().nullish(),
});
const resourceLinkContent = z.looseObject({
  type: z.literal("resource_link"),
  uri: z.string(),
  name: z.string().nullish(),
  title: z.string().nullish(),
});

/** A call that starts a subagent, by its input (OpenCode's `subagent` tool). */
const subagentInput = z.looseObject({ agent: z.string().min(1), description: z.string().nullish(), prompt: z.string() });
/** Its output, once it ended: the session it started. */
const startedOutput = z.looseObject({ metadata: z.looseObject({ sessionID: z.string().min(1) }) });

/** Milestone 12 (F-018): a call that starts an inline subagent, by its input (Claude Code's Task tool). */
const inlineSubagentInput = z
  .looseObject({
    subagent_type: z.string().min(1).optional().catch(undefined),
    agent: z.string().min(1).optional().catch(undefined),
    description: z.string().nullish().catch(null),
    prompt: z.string(),
  })
  .refine((input) => input.subagent_type !== undefined || input.agent !== undefined);

/** What an update the table doesn't place carries away, capped (the event schema allows 4000). */
const RAW_MAX_CHARS = 4000;
const TOOL_TEXT_MAX_CHARS = 20_000;
const PATCH_MAX_CHARS = 20_000;
const SUMMARY_MAX_CHARS = 20_000;

// JSON.stringify returns undefined for a value JSON can't hold: the types say string, the run time
// does not.
const stringify: (value: unknown) => string | undefined = JSON.stringify;

const rawText = (raw: unknown): string => (stringify(raw) ?? "null").slice(0, RAW_MAX_CHARS);

/** A value as JSON, for an event's `input` and `output`: anything JSON can't hold becomes `null`. */
const toJson = (value: unknown): z.infer<ReturnType<typeof z.json>> => {
  const parsed = z.json().safeParse(value);
  return parsed.success ? parsed.data : null;
};

const countLines = (text: string | null | undefined): number =>
  text === null || text === undefined || text === "" ? 0 : text.split("\n").length;

const toolKinds = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode"] as const;

const toToolKind = (kind: string | null | undefined): ToolKind => {
  const found = toolKinds.find((known) => known === kind);
  return found ?? "other";
};

const textOf = (call: ToolCallFields): string =>
  (call.content ?? [])
    .map((entry) => entry.content?.text ?? "")
    .filter((text) => text.length > 0)
    .join("\n");

const recordOf = (value: unknown): Record<string, unknown> => {
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  return parsed.success ? parsed.data : {};
};

const firstString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value === "string" && value !== "") {
      return value;
    }
  }
  return undefined;
};

/**
 * A path inside the session's folder, as the panel shows it: relative to that folder, with forward
 * slashes. Other paths stay as they are. A runner's own folders never need to reach the panel.
 */
const shownPath = (value: string, sessionCwd: string | undefined): string => {
  if (sessionCwd === undefined || !path.isAbsolute(value)) {
    return value;
  }
  const relative = path.relative(sessionCwd, value);
  if (relative === "") {
    return ".";
  }
  return relative.startsWith("..") || path.isAbsolute(relative) ? value : relative.split(path.sep).join("/");
};

/** Normalises a tool call's input for the kinds the panel draws itself (`typedToolSchemas`). */
const normalizeInput = (kind: ToolKind, call: ToolCallFields, sessionCwd: string | undefined): z.infer<ReturnType<typeof z.json>> => {
  const raw = recordOf(call.rawInput);
  const first = call.locations?.[0]?.path ?? firstString(raw["filePath"], raw["path"], raw["file_path"]);
  switch (kind) {
    case "read":
      return first === undefined ? toJson(call.rawInput) : { path: shownPath(first, sessionCwd) };
    case "edit": {
      const paths = (call.locations ?? []).map((entry) => shownPath(entry.path, sessionCwd));
      if (paths.length === 0 && first !== undefined) {
        paths.push(shownPath(first, sessionCwd));
      }
      return paths.length === 0 ? toJson(call.rawInput) : { paths };
    }
    case "execute": {
      const command = firstString(raw["command"], raw["cmd"]);
      const cwd = firstString(raw["cwd"], raw["workdir"]);
      return command === undefined ? toJson(call.rawInput) : { command, ...(cwd === undefined ? {} : { cwd: shownPath(cwd, sessionCwd) }) };
    }
    case "delete":
    case "move":
    case "search":
    case "think":
    case "fetch":
    case "switch_mode":
    case "other":
      return toJson(call.rawInput ?? {});
    default:
      return kind satisfies never;
  }
};

/** Normalises a finished (or progressing) tool call's output for the kinds the panel draws itself. */
const normalizeOutput = (kind: ToolKind, call: ToolCallFields, exitCode: number | null, sessionCwd: string | undefined): z.infer<ReturnType<typeof z.json>> => {
  switch (kind) {
    case "edit": {
      const files = (call.content ?? [])
        .filter((entry) => entry.type === "diff" && entry.path !== undefined)
        .map((entry) => ({
          path: shownPath(entry.path ?? "", sessionCwd),
          added: countLines(entry.newText),
          removed: countLines(entry.oldText),
          patch: `${(entry.oldText ?? "").split("\n").map((line) => `-${line}`).join("\n")}\n${(entry.newText ?? "")
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")}`.slice(0, PATCH_MAX_CHARS),
        }));
      return { files };
    }
    case "execute": {
      const text = textOf(call);
      return { output: text.slice(0, TOOL_TEXT_MAX_CHARS), truncated: text.length > TOOL_TEXT_MAX_CHARS, exitCode };
    }
    case "read": {
      const text = textOf(call);
      return text === "" ? {} : { lineCount: countLines(text) };
    }
    case "delete":
    case "move":
    case "search":
    case "think":
    case "fetch":
    case "switch_mode":
    case "other":
      return toJson(call.rawOutput ?? (textOf(call) === "" ? {} : { text: textOf(call).slice(0, TOOL_TEXT_MAX_CHARS) }));
    default:
      return kind satisfies never;
  }
};

/**
 * A call that came without its input: nothing but a working folder, and no location. OpenCode sends
 * a shell call's command, and a read's path, in the call's first update.
 */
const lacksInput = (call: ToolCallFields): boolean => {
  const raw = recordOf(call.rawInput);
  if (toToolKind(call.kind) === "execute") {
    // A shell call's location is the folder it runs in, not what it runs.
    return firstString(raw["command"], raw["cmd"]) === undefined;
  }
  return (call.locations ?? []).length === 0 && Object.keys(raw).every((key) => key === "cwd");
};

/** Held while it lacks its input and nothing has happened yet that the panel must show. */
const stillWaiting = (call: ToolCallFields): boolean =>
  lacksInput(call) && call.status !== "completed" && call.status !== "failed" && (call.content ?? []).length === 0;

/** A held call with what its update added: later fields win, and the input's keys are merged. */
const mergeCallFields = (first: ToolCallFields, next: ToolCallFields): ToolCallFields => ({
  ...first,
  title: next.title ?? first.title,
  kind: next.kind ?? first.kind,
  status: next.status ?? first.status,
  rawInput: { ...recordOf(first.rawInput), ...recordOf(next.rawInput) },
  rawOutput: next.rawOutput ?? first.rawOutput,
  locations: next.locations ?? first.locations,
  content: next.content ?? first.content,
});

// ---------- the mapper ----------

type Open = { readonly part: "message" | "thought"; readonly messageId: string | null; readonly segmentId: SegmentId; text: string };

/** Whose text a segment is: the main agent's (`""`) or a subagent's ID. */
const speakerOf = (context: MapContext): string => context.subagent?.id ?? "";

/** The subagent field of an event, when the update is a subagent's. */
const subagentOf = (context: MapContext): { readonly subagentId?: NonNullable<MapContext["subagent"]>["id"] } =>
  context.subagent === undefined ? {} : { subagentId: context.subagent.id };

/** A delta of the text still being written: what live-text frames are made of (ADR 0035). */
export type LiveTextDelta = {
  readonly turnId: MapContext["turnId"];
  readonly segmentId: SegmentId;
  readonly kind: "message" | "thought";
  /** Where in the segment this text starts, in UTF-16 code units. 0 is a new segment. */
  readonly offset: number;
  readonly text: string;
};

export type AcpMapper = {
  /** One update in, events out. It never throws on vendor data. */
  readonly map: (update: AcpUpdate, context: MapContext) => readonly TaskEvent[];
  /** The turn ended: closes the open segment and reports the usage the agent last gave. */
  readonly finishTurn: (context: MapContext) => readonly TaskEvent[];
  /** F-138: a subagent's state, after what it said so far. */
  readonly subagentStatus: (notice: SubagentNotice, context: MapContext) => readonly TaskEvent[];
};

/** One mapper per session: it holds that session's open text segment, tool kinds and config. */
export const createAcpMapper = (options: { readonly onLiveText?: (delta: LiveTextDelta) => void } = {}): AcpMapper => {
  /** The open text segment of each speaker: the main agent's, and each subagent's (F-138). */
  const opens = new Map<string, Open>();
  let turnKey = "";
  let segments = 0;
  let usage: { readonly used: number; readonly size: number } | undefined;
  let compactionSummary = "";
  const kindsById = new Map<string, ToolKind>();
  const config = new Map<string, string>();
  /** Calls waiting for their input: emitted with the next update, whichever it is. */
  const held = new Map<string, { readonly context: MapContext; readonly fields: ToolCallFields }>();
  /** F-138: the calls that start a subagent, with what they asked, until their output names it. */
  const subagentCalls = new Map<string, z.infer<typeof subagentInput>>();
  /** F-018: an inline agent's calls this turn, their input as it came so far, and the subagent that made each. */
  const inlineCalls = new Map<string, { readonly input: Record<string, unknown>; readonly caller: SubagentRef | undefined }>();
  /** F-018: the inline subagents started, and those still running. */
  const inlineStarted = new Set<string>();
  const inlineOpen = new Set<string>();
  /** F-018: the plan IDs the agent wrote a markdown plan under: their removal takes nothing back. */
  const markdownPlans = new Set<string>();

  const calledEvent = (context: MapContext, toolCallId: z.infer<typeof toolCallIdSchema>, fields: ToolCallFields): TaskEvent => {
    const toolKind = kindsById.get(toolCallId) ?? toToolKind(fields.kind);
    return {
      kind: "tool.called",
      turnId: context.turnId,
      toolCallId,
      toolKind,
      title: (fields.title ?? toolKind).slice(0, 2000),
      input: normalizeInput(toolKind, fields, context.cwd),
      ...subagentOf(context),
    };
  };

  /** F-018: an inline agent's call, its input merged as it streams in, and the subagent that made it. */
  const noteInlineCall = (context: MapContext, fields: ToolCallFields): void => {
    const known = inlineCalls.get(fields.toolCallId);
    inlineCalls.set(fields.toolCallId, {
      input: { ...(known?.input ?? {}), ...recordOf(fields.rawInput) },
      caller: known === undefined ? context.subagent : known.caller,
    });
  };

  /** F-138: remembers a call that starts a subagent, by its input. */
  const noteSubagentCall = (context: MapContext, fields: ToolCallFields): void => {
    if (context.inlineSubagents === true) {
      noteInlineCall(context, fields);
      return;
    }
    if (context.reportsSubagents !== true) {
      return;
    }
    const input = subagentInput.safeParse(fields.rawInput);
    if (input.success) {
      subagentCalls.set(fields.toolCallId, input.data);
    }
  };

  /** F-138: a subagent call's output named the session it started: `subagent.started`. */
  const startedEvent = (context: MapContext, toolCallId: ToolCallId, fields: ToolCallFields): TaskEvent | undefined => {
    const input = subagentCalls.get(toolCallId);
    const output = startedOutput.safeParse(fields.rawOutput);
    const subagentId = subagentIdSchema.safeParse(output.success ? output.data.metadata.sessionID : undefined);
    if (input === undefined || !subagentId.success) {
      return undefined;
    }
    // A follow-up to the same subagent starts it again: another round, with this call's prompt.
    subagentCalls.delete(toolCallId);
    const parent = context.subagent;
    return {
      kind: "subagent.started",
      toolCallId,
      subagentId: subagentId.data,
      ...(parent === undefined ? {} : { parentSubagentId: parent.id }),
      depth: Math.min(64, (parent?.depth ?? 0) + 1),
      type: input.agent.slice(0, 200),
      description: (input.description ?? "").slice(0, runnerLimits.subagentDescriptionMaxChars),
      prompt: input.prompt.slice(0, runnerLimits.subagentPromptMaxChars),
    };
  };

  /** Emits every held call as it stands. */
  const releaseHeld = (out: TaskEvent[]): void => {
    for (const [id, call] of held) {
      held.delete(id);
      const toolCallId = toolCallIdSchema.safeParse(id);
      if (toolCallId.success) {
        out.push(calledEvent(call.context, toolCallId.data, call.fields));
        inlineStart(toolCallId.data, out);
      }
    }
  };

  const startTurnIfNew = (context: MapContext): void => {
    if (turnKey !== context.turnId) {
      turnKey = context.turnId;
      segments = 0;
    }
  };

  /** Closes a speaker's open segment: the main agent's (`""`), or a subagent's. */
  const flushSpeaker = (speaker: string, turnId: MapContext["turnId"], out: TaskEvent[]): void => {
    const text = opens.get(speaker);
    opens.delete(speaker);
    if (text === undefined || text.text === "") {
      return;
    }
    const subagentId = subagentIdSchema.safeParse(speaker);
    const owner = speaker !== "" && subagentId.success ? { subagentId: subagentId.data } : {};
    out.push(
      text.part === "message"
        ? { kind: "agent.message", turnId, segmentId: text.segmentId, text: text.text, ...owner }
        : { kind: "agent.thought", turnId, segmentId: text.segmentId, text: text.text, ...owner },
    );
  };

  /** Closes the open segment of the update's speaker: the main agent's, or the subagent's the context names. */
  const flush = (context: MapContext, out: TaskEvent[]): void => {
    flushSpeaker(speakerOf(context), context.turnId, out);
  };

  /**
   * F-018: an inline agent's call that carries a subagent's prompt starts the subagent, once, after
   * its `tool.called`. `named`: the subagent's own update came first, so it starts with what its
   * call asked so far.
   */
  const inlineStart = (toolCallId: ToolCallId, out: TaskEvent[], named = false): void => {
    const subagentId = inlineSubagentId(toolCallId);
    const call = inlineCalls.get(toolCallId);
    if (subagentId === null || call === undefined || inlineStarted.has(subagentId)) {
      return;
    }
    const input = inlineSubagentInput.safeParse(call.input);
    if (!input.success && !named) {
      return;
    }
    const raw = recordOf(call.input);
    inlineStarted.add(subagentId);
    inlineOpen.add(subagentId);
    const parent = call.caller;
    out.push({
      kind: "subagent.started",
      toolCallId,
      subagentId,
      ...(parent === undefined ? {} : { parentSubagentId: parent.id }),
      depth: Math.min(64, (parent?.depth ?? 0) + 1),
      type: (input.success ? (input.data.subagent_type ?? input.data.agent ?? "subagent") : (firstString(raw["subagent_type"], raw["agent"]) ?? "subagent")).slice(0, 200),
      description: (input.success ? (input.data.description ?? "") : (firstString(raw["description"]) ?? "")).slice(0, runnerLimits.subagentDescriptionMaxChars),
      prompt: (input.success ? input.data.prompt : (firstString(raw["prompt"]) ?? "")).slice(0, runnerLimits.subagentPromptMaxChars),
    });
  };

  /** F-018: an inline subagent's call ended: its last words, then its state. */
  const inlineEnd = (context: MapContext, toolCallId: ToolCallId, status: "completed" | "failed", error: string | undefined, out: TaskEvent[]): void => {
    const subagentId = inlineSubagentId(toolCallId);
    if (subagentId === null || !inlineOpen.has(subagentId)) {
      return;
    }
    inlineOpen.delete(subagentId);
    flushSpeaker(subagentId, context.turnId, out);
    out.push({ kind: "subagent.status", subagentId, status, ...(error === undefined ? {} : { error: error.slice(0, 4000) }) });
  };

  /** F-018: whether a plan operation is the one the context names: the task's own, or the subagent's it's stamped with. */
  const plansFor = (context: MapContext, planId: string): boolean => context.subagent !== undefined || !planId.startsWith(SUBAGENT_PLAN_PREFIX);

  /** F-018: a plan the agent wrote out, said whole as a message of its own: F-063's plan card reads the turn's last one. */
  const planMessage = (context: MapContext, text: string, out: TaskEvent[]): void => {
    if (text.trim() === "") {
      return;
    }
    startTurnIfNew(context);
    segments += 1;
    out.push({ kind: "agent.message", turnId: context.turnId, segmentId: segmentIdSchema.parse(`${context.turnId}-s${String(segments)}`), text, ...subagentOf(context) });
  };

  /** The one way an update the table has no row for leaves: visible, never dropped (ADR 0018). */
  const unknown = (context: MapContext, out: TaskEvent[], acpKind: string, raw: unknown): void => {
    flush(context, out);
    out.push({ kind: "agent.unknown", acpKind: acpKind.slice(0, 200), raw: rawText(raw) });
  };

  const setConfig = (key: string, value: string, out: TaskEvent[]): void => {
    if (config.get(key) === value) {
      return;
    }
    config.set(key, value);
    out.push({ kind: "session.config_changed", key: key.slice(0, 200), value: value.slice(0, 2000) });
  };

  const text = (part: "message" | "thought", update: AcpUpdate, context: MapContext, out: TaskEvent[]): void => {
    const chunk = chunkFields.safeParse(update);
    if (!chunk.success) {
      unknown(context, out, update.sessionUpdate, update);
      return;
    }
    const content = chunk.data.content;
    const messageId = chunk.data.messageId ?? null;
    if (content.type !== "text") {
      flush(context, out);
      if (context.subagent !== undefined) {
        // F-138: a subagent's image or link has no place in its window yet, and `agent.content`
        // would show it as the main agent's: its text answer is what the window shows.
        return;
      }
      const block = part === "message" ? toContentBlock(content) : undefined;
      if (block === undefined) {
        unknown(context, out, `${update.sessionUpdate}:${content.type}`, update);
      } else {
        out.push({ kind: "agent.content", turnId: context.turnId, block });
      }
      return;
    }
    const piece = textContent.safeParse(content);
    if (!piece.success || piece.data.text === undefined) {
      unknown(context, out, `${update.sessionUpdate}:text`, update);
      return;
    }
    startTurnIfNew(context);
    const speaker = speakerOf(context);
    const current = opens.get(speaker);
    // A new message ID, a switch between message and thought, or a new turn closes the segment.
    if (current !== undefined && (current.part !== part || current.messageId !== messageId)) {
      flush(context, out);
    }
    let open = opens.get(speaker);
    if (open === undefined) {
      segments += 1;
      open = { part, messageId, segmentId: segmentIdSchema.parse(`${context.turnId}-s${String(segments)}`), text: "" };
      opens.set(speaker, open);
    }
    const offset = open.text.length;
    open.text += piece.data.text;
    // A subagent's words stay out of the thread's live text: its answer shows in its window when it's said.
    if (context.subagent === undefined) {
      options.onLiveText?.({ turnId: context.turnId, segmentId: open.segmentId, kind: part, offset, text: piece.data.text });
    }
  };

  const map = (update: AcpUpdate, context: MapContext): readonly TaskEvent[] => {
    const out: TaskEvent[] = [];
    const kind = update.sessionUpdate;
    // A subagent's update closes the main agent's open words, as any other update did before
    // subagents had their own (its run went on past them). Never the other way: a subagent's
    // answer is cut only by its own updates.
    if (context.subagent !== undefined) {
      flushSpeaker("", context.turnId, out);
    }
    // Tool calls run in parallel: only an update that isn't about tools releases the held ones.
    if (kind !== "tool_call" && kind !== "tool_call_update") {
      releaseHeld(out);
    }
    // F-018: an inline subagent whose own update comes before its call carried its prompt starts now.
    if (context.inlineSubagents === true && context.subagent !== undefined) {
      const startedBy = toolCallIdSchema.safeParse(context.subagent.id);
      if (startedBy.success) {
        inlineStart(startedBy.data, out, true);
      }
    }
    switch (kind) {
      case "agent_message_chunk":
        text("message", update, context, out);
        return out;
      case "agent_thought_chunk":
        text("thought", update, context, out);
        return out;
      case "tool_call": {
        const call = toolCallFields.safeParse(update);
        const toolCallId = toolCallIdSchema.safeParse(call.success ? call.data.toolCallId : undefined);
        if (!call.success || !toolCallId.success) {
          unknown(context, out, kind, update);
          return out;
        }
        flush(context, out);
        const toolKind = toToolKind(call.data.kind);
        kindsById.set(toolCallId.data, toolKind);
        noteSubagentCall(context, call.data);
        if (stillWaiting(call.data)) {
          held.set(toolCallId.data, { context, fields: call.data });
          return out;
        }
        out.push(calledEvent(context, toolCallId.data, call.data));
        inlineStart(toolCallId.data, out);
        return out;
      }
      case "tool_call_update": {
        const call = toolCallFields.safeParse(update);
        const toolCallId = toolCallIdSchema.safeParse(call.success ? call.data.toolCallId : undefined);
        if (!call.success || !toolCallId.success) {
          unknown(context, out, kind, update);
          return out;
        }
        noteSubagentCall(context, call.data);
        const waiting = held.get(toolCallId.data);
        if (waiting !== undefined) {
          held.delete(toolCallId.data);
          const merged = mergeCallFields(waiting.fields, call.data);
          if (stillWaiting(merged)) {
            held.set(toolCallId.data, { context: waiting.context, fields: merged });
            return out;
          }
          out.push(calledEvent(waiting.context, toolCallId.data, merged));
        }
        inlineStart(toolCallId.data, out);
        const toolKind = kindsById.get(toolCallId.data) ?? toToolKind(call.data.kind);
        if (call.data.status === "completed") {
          out.push({ kind: "tool.completed", toolCallId: toolCallId.data, output: normalizeOutput(toolKind, call.data, 0, context.cwd) });
          const started = startedEvent(context, toolCallId.data, call.data);
          if (started !== undefined) {
            out.push(started);
          }
          inlineEnd(context, toolCallId.data, "completed", undefined, out);
        } else if (call.data.status === "failed") {
          const error = (textOf(call.data) || "tool failed").slice(0, 4000);
          out.push({ kind: "tool.failed", toolCallId: toolCallId.data, error });
          inlineEnd(context, toolCallId.data, "failed", error, out);
        } else if (call.data.status === "in_progress" && (call.data.content?.length ?? 0) > 0) {
          out.push({ kind: "tool.progress", toolCallId: toolCallId.data, output: normalizeOutput(toolKind, call.data, null, context.cwd) });
        }
        // `pending`, and `in_progress` with nothing new to show: a status change, not an event.
        return out;
      }
      case "plan": {
        const plan = planFields.safeParse(update);
        if (!plan.success) {
          unknown(context, out, kind, update);
          return out;
        }
        flush(context, out);
        const entries: PlanEntry[] = plan.data.entries.map((entry) => ({
          content: entry.content,
          priority: entry.priority,
          status: entry.status,
        }));
        out.push({ kind: "plan.updated", turnId: context.turnId, entries, ...subagentOf(context) });
        return out;
      }
      case "plan_update": {
        const parsed = planUpdateFields.safeParse(update);
        if (!parsed.success) {
          unknown(context, out, kind, update);
          return out;
        }
        flush(context, out);
        const plan = parsed.data.plan;
        if (plan.type === "markdown") {
          markdownPlans.add(plan.planId);
          planMessage(context, plan.content, out);
          return out;
        }
        if (plansFor(context, plan.planId)) {
          const entries: PlanEntry[] = plan.entries.map((entry) => ({ content: entry.content, priority: entry.priority, status: entry.status }));
          out.push({ kind: "plan.updated", turnId: context.turnId, entries, ...subagentOf(context) });
        }
        return out;
      }
      case "plan_removed": {
        const parsed = planRemovedFields.safeParse(update);
        if (!parsed.success) {
          unknown(context, out, kind, update);
          return out;
        }
        flush(context, out);
        // A markdown plan was said as a message, which stays said.
        if (!markdownPlans.delete(parsed.data.planId) && plansFor(context, parsed.data.planId)) {
          out.push({ kind: "plan.updated", turnId: context.turnId, entries: [], ...subagentOf(context) });
        }
        return out;
      }
      case "current_mode_update":
      case "config_option_update":
      case "usage_update":
      case "compaction_update":
      case "compaction_summary_chunk":
        if (context.subagent !== undefined) {
          // F-138: a subagent's mode, config, context and compaction are its own, not the session's.
          return out;
        }
        return sessionWide(kind, update, context, out);
      case "user_message_chunk":
      case "available_commands_update":
      case "session_info_update":
      case "notice":
        // Task state or display only: not a message, and not unknown (rows 2, 15, 17, 19).
        return out;
      default:
        unknown(context, out, kind, update);
        return out;
    }
  };

  /** The updates about the session as a whole (rows 16, 18 and 20): the main agent's only. */
  const sessionWide = (kind: string, update: AcpUpdate, context: MapContext, out: TaskEvent[]): TaskEvent[] => {
    switch (kind) {
      case "current_mode_update": {
        const mode = modeFields.safeParse(update);
        if (!mode.success) {
          unknown(context, out, kind, update);
          return out;
        }
        setConfig("mode", mode.data.currentModeId, out);
        return out;
      }
      case "config_option_update": {
        const options = configFields.safeParse(update);
        if (!options.success) {
          unknown(context, out, kind, update);
          return out;
        }
        for (const option of options.data.configOptions) {
          const value = option.currentValue;
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            setConfig(option.id, String(value), out);
          }
        }
        return out;
      }
      case "usage_update": {
        const parsed = usageFields.safeParse(update);
        if (!parsed.success) {
          unknown(context, out, kind, update);
          return out;
        }
        // Once per turn: the last figure the agent gave, reported when the turn ends.
        usage = { used: parsed.data.used, size: parsed.data.size };
        return out;
      }
      case "compaction_update": {
        const parsed = compactionFields.safeParse(update);
        const status = parsed.success ? (parsed.data.status ?? "running") : undefined;
        if (status === undefined || !["running", "completed", "done"].includes(status)) {
          unknown(context, out, kind, update);
          return out;
        }
        flush(context, out);
        if (status === "running") {
          compactionSummary = "";
          out.push({ kind: "compaction.updated", turnId: context.turnId, status: "running" });
        } else {
          out.push({
            kind: "compaction.updated",
            turnId: context.turnId,
            status: "done",
            ...(compactionSummary === "" ? {} : { summary: compactionSummary }),
          });
          compactionSummary = "";
        }
        return out;
      }
      case "compaction_summary_chunk": {
        const parsed = summaryFields.safeParse(update);
        if (!parsed.success) {
          unknown(context, out, kind, update);
          return out;
        }
        compactionSummary = `${compactionSummary}${parsed.data.content?.text ?? ""}`.slice(0, SUMMARY_MAX_CHARS);
        return out;
      }
      default:
        unknown(context, out, kind, update);
        return out;
    }
  };

  const finishTurn = (context: MapContext): readonly TaskEvent[] => {
    const out: TaskEvent[] = [];
    releaseHeld(out);
    // F-018: an inline subagent still running when its turn ended was cut short with it.
    for (const subagentId of [...inlineOpen]) {
      inlineOpen.delete(subagentId);
      flushSpeaker(subagentId, context.turnId, out);
      const id = subagentIdSchema.safeParse(subagentId);
      if (id.success) {
        out.push({ kind: "subagent.status", subagentId: id.data, status: "interrupted" });
      }
    }
    inlineCalls.clear();
    // Each subagent's open words first, as their own, then the main agent's.
    for (const speaker of [...opens.keys()]) {
      if (speaker !== "") {
        flushSpeaker(speaker, context.turnId, out);
      }
    }
    flushSpeaker("", context.turnId, out);
    if (usage !== undefined) {
      out.push({
        kind: "session.usage",
        contextUsed: Math.round(usage.used),
        contextSize: Math.round(usage.size),
      });
      usage = undefined;
    }
    return out;
  };

  const subagentStatus = (notice: SubagentNotice, context: MapContext): readonly TaskEvent[] => {
    const out: TaskEvent[] = [];
    // Its last words land before its state: a `completed` subagent's answer is already said.
    releaseHeld(out);
    flush({ ...context, subagent: notice.subagent }, out);
    out.push({
      kind: "subagent.status",
      subagentId: notice.subagent.id,
      status: notice.status,
      ...(notice.error === undefined ? {} : { error: notice.error.slice(0, 4000) }),
    });
    return out;
  };

  return { map, finishTurn, subagentStatus };
};

const toContentBlock = (content: { readonly type: string }): ContentBlock | undefined => {
  const image = imageContent.safeParse(content);
  if (image.success) {
    const mediaType = image.data.mimeType ?? "image/*";
    const url = image.data.data === undefined ? image.data.uri : `data:${mediaType};base64,${image.data.data}`;
    return url === undefined || url === null ? undefined : { type: "image", mediaType, url };
  }
  const link = resourceLinkContent.safeParse(content);
  if (link.success) {
    return { type: "resource_link", uri: link.data.uri, title: link.data.title ?? link.data.name ?? link.data.uri };
  }
  return undefined;
};

/**
 * An ACP permission request's options as the approval card shows them (ADR 0036, F-026): ACP's
 * four kinds become ostra's, and `allow_always` is "allow for this task". The driver has
 * already left out an option whose ID can't be an ID; none left means no card.
 */
export const toApprovalOptions = (request: PermissionRequest): readonly ApprovalOption[] => {
  const options: ApprovalOption[] = [];
  for (const option of request.options) {
    const label = option.name.slice(0, 500);
    switch (option.kind) {
      case "allow_once":
        options.push({ optionId: option.optionId, label, kind: "allow-once", decision: "allow_once" });
        break;
      case "allow_always":
        options.push({ optionId: option.optionId, label, kind: "allow-always", decision: "allow_task" });
        break;
      case "reject_always":
        options.push({ optionId: option.optionId, label, kind: "reject-always", decision: "deny" });
        break;
      default:
        options.push({ optionId: option.optionId, label, kind: "reject-once", decision: "deny" });
        break;
    }
  }
  return options;
};
