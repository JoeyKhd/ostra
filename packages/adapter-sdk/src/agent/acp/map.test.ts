import path from "node:path";

import { optionIdSchema, sessionIdSchema, subagentIdSchema, taskIdSchema, toolCallIdSchema, turnIdSchema } from "@ostra/protocol";
import type { TaskEvent } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import type { AcpUpdate, MapContext } from "../base.ts";
import { createAcpMapper, toApprovalOptions } from "./map.ts";
import type { LiveTextDelta } from "./map.ts";

// One test per row of the table in `research/agent-ui-stream.md` that the mapping implements, and
// one for an update the table has no row for.

const context = (turn = "turn-1"): MapContext => ({
  taskId: taskIdSchema.parse("task-1"),
  sessionId: sessionIdSchema.parse("session-1"),
  turnId: turnIdSchema.parse(turn),
});

const run = (updates: readonly AcpUpdate[], options: Parameters<typeof createAcpMapper>[0] = {}): TaskEvent[] => {
  const mapper = createAcpMapper(options);
  const events: TaskEvent[] = [];
  for (const update of updates) {
    events.push(...mapper.map(update, context()));
  }
  events.push(...mapper.finishTurn(context()));
  return events;
};

const text = (kind: string, value: string, extra: Record<string, unknown> = {}): AcpUpdate => ({
  sessionUpdate: kind,
  content: { type: "text", text: value },
  ...extra,
});

describe("the ACP mapping", () => {
  it("row 2: drops user_message_chunk, because the server's user.message is authoritative", () => {
    expect(run([text("user_message_chunk", "hello")])).toEqual([]);
  });

  it("row 3: joins agent_message_chunk text into one segment, closed at the turn's end", () => {
    const events = run([text("agent_message_chunk", "Hel"), text("agent_message_chunk", "lo "), text("agent_message_chunk", "world")]);
    expect(events).toEqual([{ kind: "agent.message", turnId: "turn-1", segmentId: "turn-1-s1", text: "Hello world" }]);
  });

  it("row 3: closes the segment on a new messageId, and on any non-text update", () => {
    const events = run([
      text("agent_message_chunk", "one", { messageId: "m1" }),
      text("agent_message_chunk", "two", { messageId: "m2" }),
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", kind: "read", status: "pending" },
      text("agent_message_chunk", "three", { messageId: "m2" }),
    ]);
    expect(events.map((event) => event.kind)).toEqual(["agent.message", "agent.message", "tool.called", "agent.message"]);
    expect(events.flatMap((event) => (event.kind === "agent.message" ? [[event.segmentId, event.text]] : []))).toEqual([
      ["turn-1-s1", "one"],
      ["turn-1-s2", "two"],
      ["turn-1-s3", "three"],
    ]);
  });

  it("row 3: reports the partial text as live deltas, with offsets, never as events", () => {
    const deltas: LiveTextDelta[] = [];
    run([text("agent_message_chunk", "ab"), text("agent_message_chunk", "cd")], { onLiveText: (delta) => deltas.push(delta) });
    expect(deltas.map((delta) => [delta.segmentId, delta.kind, delta.offset, delta.text])).toEqual([
      ["turn-1-s1", "message", 0, "ab"],
      ["turn-1-s1", "message", 2, "cd"],
    ]);
  });

  it("row 4: maps an image and a resource link to agent.content", () => {
    const events = run([
      { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "aGk=", mimeType: "image/png" } },
      { sessionUpdate: "agent_message_chunk", content: { type: "resource_link", uri: "https://example.com/a", name: "A" } },
    ]);
    expect(events).toEqual([
      { kind: "agent.content", turnId: "turn-1", block: { type: "image", mediaType: "image/png", url: "data:image/png;base64,aGk=" } },
      { kind: "agent.content", turnId: "turn-1", block: { type: "resource_link", uri: "https://example.com/a", title: "A" } },
    ]);
  });

  it("row 5: maps agent_thought_chunk to agent.thought, apart from a message", () => {
    const events = run([text("agent_thought_chunk", "thinking"), text("agent_message_chunk", "answer")]);
    expect(events.map((event) => event.kind)).toEqual(["agent.thought", "agent.message"]);
  });

  it("row 6: maps tool_call to tool.called, normalising the kinds the panel draws itself", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "r", title: "Read a.ts", kind: "read", rawInput: { filePath: "a.ts" }, locations: [{ path: "a.ts" }] },
      { sessionUpdate: "tool_call", toolCallId: "e", title: "Edit", kind: "edit", locations: [{ path: "a.ts" }, { path: "b.ts" }] },
      { sessionUpdate: "tool_call", toolCallId: "x", title: "Run", kind: "execute", rawInput: { command: "npm test", workdir: "/w" } },
      { sessionUpdate: "tool_call", toolCallId: "s", title: "Search", kind: "search", rawInput: { query: "foo" } },
      { sessionUpdate: "tool_call", toolCallId: "o", title: "Odd", kind: "something-new", rawInput: { a: 1 } },
    ]);
    expect(events).toMatchObject([
      { kind: "tool.called", toolKind: "read", input: { path: "a.ts" } },
      { kind: "tool.called", toolKind: "edit", input: { paths: ["a.ts", "b.ts"] } },
      { kind: "tool.called", toolKind: "execute", input: { command: "npm test", cwd: "/w" } },
      { kind: "tool.called", toolKind: "search", input: { query: "foo" } },
      { kind: "tool.called", toolKind: "other", input: { a: 1 } },
    ]);
  });

  it("row 6: holds a pending shell call without its command until the update that brings it", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "x", title: "shell", kind: "execute", status: "pending", rawInput: {} },
      { sessionUpdate: "tool_call_update", toolCallId: "x", status: "in_progress", title: "git status", rawInput: { command: "git status", workdir: "/w" } },
      { sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed", rawOutput: { output: "clean", metadata: { exit: 0 } } },
    ]);
    expect(events).toMatchObject([
      { kind: "tool.called", toolCallId: "x", toolKind: "execute", title: "git status", input: { command: "git status", cwd: "/w" } },
      { kind: "tool.completed", toolCallId: "x" },
    ]);
  });

  it("row 6: shows paths inside the session's folder relative to it, and others as they are", () => {
    const cwd = path.resolve("work", "task-1");
    const inside = path.join(cwd, "test1", "README.md");
    const outside = path.resolve("elsewhere", "notes.md");
    const mapper = createAcpMapper();
    const withCwd = { ...context(), cwd };
    const events = [
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: "r", title: "read", kind: "read", locations: [{ path: inside }] }, withCwd),
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: "o", title: "read", kind: "read", locations: [{ path: outside }] }, withCwd),
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: "x", title: "ls", kind: "execute", rawInput: { command: "ls", cwd } }, withCwd),
      ...mapper.map({ sessionUpdate: "tool_call_update", toolCallId: "e", status: "completed", kind: "edit", content: [{ type: "diff", path: inside, newText: "a" }] }, withCwd),
    ];
    expect(events).toMatchObject([
      { kind: "tool.called", input: { path: "test1/README.md" } },
      { kind: "tool.called", input: { path: outside } },
      { kind: "tool.called", input: { command: "ls", cwd: "." } },
      { kind: "tool.completed", output: { files: [{ path: "test1/README.md" }] } },
    ]);
  });

  it("row 6: keeps two parallel shell calls held until each one's own update", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "a", title: "shell", kind: "execute", status: "pending", rawInput: {} },
      { sessionUpdate: "tool_call", toolCallId: "b", title: "shell", kind: "execute", status: "pending", rawInput: {} },
      { sessionUpdate: "tool_call_update", toolCallId: "b", status: "in_progress", rawInput: { command: "ls" } },
      { sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress", rawInput: { command: "pwd" } },
    ]);
    expect(events).toMatchObject([
      { kind: "tool.called", toolCallId: "b", input: { command: "ls" } },
      { kind: "tool.called", toolCallId: "a", input: { command: "pwd" } },
    ]);
  });

  it("row 6: releases a held call as it stands at the next other update, or at the turn's end, never dropping it", () => {
    const released = run([
      { sessionUpdate: "tool_call", toolCallId: "x", title: "shell", kind: "execute", status: "pending", rawInput: {} },
      text("agent_message_chunk", "meanwhile"),
    ]);
    expect(released.map((event) => event.kind)).toEqual(["tool.called", "agent.message"]);
    const atEnd = run([{ sessionUpdate: "tool_call", toolCallId: "y", title: "shell", kind: "execute", status: "pending" }]);
    expect(atEnd).toMatchObject([{ kind: "tool.called", toolCallId: "y", title: "shell" }]);
  });

  it("row 7: maps an in_progress update with content to tool.progress, and one with none to nothing", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "x", title: "Run", kind: "execute", rawInput: { command: "ls" } },
      { sessionUpdate: "tool_call_update", toolCallId: "x", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "x", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "partial" } }] },
      { sessionUpdate: "tool_call", toolCallId: "t", title: "Think", kind: "think" },
      { sessionUpdate: "tool_call_update", toolCallId: "t", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "hmm" } }] },
    ]);
    expect(events.filter((event) => event.kind === "tool.progress")).toMatchObject([
      { toolCallId: "x", output: { output: "partial", truncated: false, exitCode: null } },
      { toolCallId: "t", output: { text: "hmm" } },
    ]);
  });

  it("row 8: maps a completed update to tool.completed, per kind", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "e", title: "Edit", kind: "edit" },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "e",
        status: "completed",
        content: [{ type: "diff", path: "a.ts", oldText: "old", newText: "new1\nnew2" }],
      },
      { sessionUpdate: "tool_call", toolCallId: "x", title: "Run", kind: "execute" },
      { sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed", content: [{ type: "content", content: { type: "text", text: "ok" } }] },
      { sessionUpdate: "tool_call", toolCallId: "f", title: "Fetch", kind: "fetch" },
      { sessionUpdate: "tool_call_update", toolCallId: "f", status: "completed", rawOutput: { status: 200 } },
    ]);
    expect(events.filter((event) => event.kind === "tool.completed")).toMatchObject([
      { toolCallId: "e", output: { files: [{ path: "a.ts", added: 2, removed: 1 }] } },
      { toolCallId: "x", output: { output: "ok", truncated: false, exitCode: 0 } },
      { toolCallId: "f", output: { status: 200 } },
    ]);
  });

  it("row 9: maps a failed update to tool.failed with its text", () => {
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "r", title: "Read", kind: "read" },
      { sessionUpdate: "tool_call_update", toolCallId: "r", status: "failed", content: [{ type: "content", content: { type: "text", text: "no such file" } }] },
    ]);
    expect(events.at(-1)).toEqual({ kind: "tool.failed", toolCallId: "r", error: "no such file" });
  });

  it("row 14: maps plan to plan.updated, defaulting a priority or status it doesn't know", () => {
    const events = run([
      {
        sessionUpdate: "plan",
        entries: [
          { content: "a", priority: "high", status: "completed" },
          { content: "b", priority: "urgent", status: "someday" },
        ],
      },
    ]);
    expect(events).toEqual([
      {
        kind: "plan.updated",
        turnId: "turn-1",
        entries: [
          { content: "a", priority: "high", status: "completed" },
          { content: "b", priority: "medium", status: "pending" },
        ],
      },
    ]);
  });

  it("rows 15, 17, 19: ignores available_commands_update, session_info_update and notice", () => {
    expect(
      run([
        { sessionUpdate: "available_commands_update", availableCommands: [] },
        { sessionUpdate: "session_info_update", title: "A title" },
        { sessionUpdate: "notice", severity: "info", title: "Heads up" },
      ]),
    ).toEqual([]);
  });

  it("row 16: maps current_mode_update and config_option_update to session.config_changed, once per change", () => {
    const events = run([
      { sessionUpdate: "current_mode_update", currentModeId: "build" },
      { sessionUpdate: "current_mode_update", currentModeId: "build" },
      { sessionUpdate: "config_option_update", configOptions: [{ id: "model", currentValue: "p/m1" }, { id: "effort", currentValue: "high" }] },
      { sessionUpdate: "config_option_update", configOptions: [{ id: "model", currentValue: "p/m1" }, { id: "effort", currentValue: "low" }] },
    ]);
    expect(events).toEqual([
      { kind: "session.config_changed", key: "mode", value: "build" },
      { kind: "session.config_changed", key: "model", value: "p/m1" },
      { kind: "session.config_changed", key: "effort", value: "high" },
      { kind: "session.config_changed", key: "effort", value: "low" },
    ]);
  });

  it("row 18: reports usage_update once per turn, with the last figure", () => {
    const mapper = createAcpMapper();
    expect(mapper.map({ sessionUpdate: "usage_update", used: 100, size: 1000 }, context())).toEqual([]);
    expect(mapper.map({ sessionUpdate: "usage_update", used: 250, size: 1000 }, context())).toEqual([]);
    expect(mapper.finishTurn(context())).toEqual([{ kind: "session.usage", contextUsed: 250, contextSize: 1000 }]);
    expect(mapper.finishTurn(context("turn-2"))).toEqual([]);
  });

  it("row 20: maps compaction_update to compaction.updated, with the summary on its end", () => {
    const events = run([
      { sessionUpdate: "compaction_update", compactionId: "c", status: "running" },
      { sessionUpdate: "compaction_summary_chunk", compactionId: "c", content: { type: "text", text: "Part one. " } },
      { sessionUpdate: "compaction_summary_chunk", compactionId: "c", content: { type: "text", text: "Part two." } },
      { sessionUpdate: "compaction_update", compactionId: "c", status: "completed" },
    ]);
    expect(events).toEqual([
      { kind: "compaction.updated", turnId: "turn-1", status: "running" },
      { kind: "compaction.updated", turnId: "turn-1", status: "done", summary: "Part one. Part two." },
    ]);
  });

  it("anything else: becomes agent.unknown, with its kind and its payload capped, never dropped", () => {
    const huge = "x".repeat(10_000);
    const events = run([text("agent_message_chunk", "before"), { sessionUpdate: "future_feature", payload: huge }, text("agent_message_chunk", "after")]);
    expect(events.map((event) => event.kind)).toEqual(["agent.message", "agent.unknown", "agent.message"]);
    const unknown = events[1];
    expect(unknown).toMatchObject({ kind: "agent.unknown", acpKind: "future_feature" });
    expect(unknown?.kind === "agent.unknown" && unknown.raw.length).toBe(4000);
  });

  it("makes a malformed update visible too, instead of throwing", () => {
    const events = run([{ sessionUpdate: "tool_call" }, { sessionUpdate: "plan", entries: "nope" }, { sessionUpdate: "agent_message_chunk", content: 7 }]);
    expect(events.map((event) => event.kind)).toEqual(["agent.unknown", "agent.unknown", "agent.unknown"]);
  });

  it("restarts segment numbering with each turn, so segment IDs stay unique", () => {
    const mapper = createAcpMapper();
    const first = [...mapper.map(text("agent_message_chunk", "a"), context("turn-1")), ...mapper.finishTurn(context("turn-1"))];
    const second = [...mapper.map(text("agent_message_chunk", "b"), context("turn-2")), ...mapper.finishTurn(context("turn-2"))];
    expect([first, second].map((events) => events[0])).toMatchObject([{ segmentId: "turn-1-s1" }, { segmentId: "turn-2-s1" }]);
  });
});

describe("approval options", () => {
  it("maps ACP's four kinds to ostra's decisions", () => {
    const options = toApprovalOptions({
      toolCallId: toolCallIdSchema.parse("t"),
      title: "Edit",
      options: [
        { optionId: optionIdSchema.parse("a1"), name: "Allow once", kind: "allow_once" },
        { optionId: optionIdSchema.parse("a2"), name: "Allow for the task", kind: "allow_always" },
        { optionId: optionIdSchema.parse("r1"), name: "Reject", kind: "reject_once" },
        { optionId: optionIdSchema.parse("r2"), name: "Never", kind: "reject_always" },
      ],
    });
    expect(options.map((option) => [option.kind, option.decision])).toEqual([
      ["allow-once", "allow_once"],
      ["allow-always", "allow_task"],
      ["reject-once", "deny"],
      ["reject-always", "deny"],
    ]);
  });
});

// F-138: a subagent's updates, as the driver names them (`MapContext.subagent`).
describe("the ACP mapping of subagents (F-138)", () => {
  const child = { id: subagentIdSchema.parse("ses_child"), parentId: null, depth: 1 } as const;
  const grandchild = { id: subagentIdSchema.parse("ses_grandchild"), parentId: subagentIdSchema.parse("ses_child"), depth: 2 } as const;
  const main: MapContext = { ...context(), reportsSubagents: true };
  const of = (subagent: typeof child | typeof grandchild): MapContext => ({ ...main, subagent });
  const startCall = (id: string, input: Record<string, unknown>, sessionID: string): readonly AcpUpdate[] => [
    { sessionUpdate: "tool_call", toolCallId: id, title: "subagent", kind: "think", status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", rawInput: input },
    { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", rawOutput: { metadata: { sessionID, status: "running" } } },
  ];

  it("F-138: a call that starts a subagent is followed by subagent.started, with the main agent as its parent", () => {
    const mapper = createAcpMapper();
    const events = startCall("call-sub", { agent: "explore", description: "Find the version source", prompt: "Find it." }, "ses_child").flatMap((update) => mapper.map(update, main));
    expect(events.map((event) => event.kind)).toEqual(["tool.called", "tool.completed", "subagent.started"]);
    expect(events.at(-1)).toEqual({ kind: "subagent.started", toolCallId: "call-sub", subagentId: "ses_child", depth: 1, type: "explore", description: "Find the version source", prompt: "Find it." });
  });

  it("F-138: a subagent's own subagent names its parent and its depth", () => {
    const mapper = createAcpMapper();
    const events = startCall("ses_child:call-sub", { agent: "explore", description: "Find test helpers", prompt: "Find them." }, "ses_grandchild").flatMap((update) => mapper.map(update, of(child)));
    expect(events.at(0)).toMatchObject({ kind: "tool.called", subagentId: "ses_child" });
    expect(events.at(-1)).toMatchObject({ kind: "subagent.started", subagentId: "ses_grandchild", parentSubagentId: "ses_child", depth: 2 });
  });

  it("F-138: without the capability, the same call is the agent's own, flat: no subagent.started", () => {
    const mapper = createAcpMapper();
    const events = startCall("call-sub", { agent: "explore", description: "x", prompt: "y" }, "ses_child").flatMap((update) => mapper.map(update, context()));
    expect(events.map((event) => event.kind)).toEqual(["tool.called", "tool.completed"]);
  });

  it("F-138/c3: each subagent's words are its own segment, never streamed, and never cut by the main agent's updates", () => {
    const live: LiveTextDelta[] = [];
    const mapper = createAcpMapper({ onLiveText: (delta) => live.push(delta) });
    const events = [
      ...mapper.map(text("agent_message_chunk", "Main starts. "), main),
      ...mapper.map(text("agent_message_chunk", "Child says "), of(child)),
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: "main-read", title: "read", kind: "read", status: "pending", locations: [{ path: "README.md" }] }, main),
      ...mapper.map(text("agent_message_chunk", "its answer."), of(child)),
      ...mapper.map(text("agent_message_chunk", "Grandchild answers."), of(grandchild)),
      ...mapper.subagentStatus({ subagent: child, status: "completed" }, main),
      ...mapper.finishTurn(main),
    ];
    const said = events.flatMap((event) => (event.kind === "agent.message" ? [[event.text, event.subagentId ?? null]] : []));
    expect(said).toEqual([
      ["Main starts. ", null],
      ["Child says its answer.", "ses_child"],
      ["Grandchild answers.", "ses_grandchild"],
    ]);
    // The child's answer lands before its state.
    expect(events.findIndex((event) => event.kind === "subagent.status")).toBeGreaterThan(events.findIndex((event) => event.kind === "agent.message" && event.subagentId === "ses_child"));
    expect(live.map((delta) => delta.text)).toEqual(["Main starts. "]);
  });

  it("F-138: a subagent's plan is its own, and its mode, usage and compaction aren't the session's", () => {
    const mapper = createAcpMapper();
    const events = [
      ...mapper.map({ sessionUpdate: "plan", entries: [{ content: "Look", priority: "high", status: "pending" }] }, of(child)),
      ...mapper.map({ sessionUpdate: "current_mode_update", currentModeId: "plan" }, of(child)),
      ...mapper.map({ sessionUpdate: "usage_update", used: 10, size: 100 }, of(child)),
      ...mapper.map({ sessionUpdate: "compaction_update", status: "running" }, of(child)),
      ...mapper.finishTurn(main),
    ];
    expect(events).toEqual([{ kind: "plan.updated", turnId: "turn-1", entries: [{ content: "Look", priority: "high", status: "pending" }], subagentId: "ses_child" }]);
  });
});

// Milestone 12 (F-018): ACP's plan operations, and a subagent run inline, as Claude Code sends them.
describe("the ACP mapping of plan operations and inline subagents (F-018)", () => {
  const CALL = "toolu_task_1";
  const subagentId = subagentIdSchema.parse(CALL);
  const inline = (subagent?: string): MapContext => ({
    ...context(),
    reportsSubagents: true,
    inlineSubagents: true,
    ...(subagent === undefined ? {} : { subagent: { id: subagentIdSchema.parse(subagent), parentId: null, depth: 1 } }),
  });
  const items = (planId: string, ...entries: string[]): AcpUpdate => ({
    sessionUpdate: "plan_update",
    plan: { type: "items", planId, entries: entries.map((content) => ({ content, priority: "medium", status: "pending" })) },
  });
  const entry = (content: string) => ({ content, priority: "medium", status: "pending" });

  it("F-018/c2: plan_update and plan_removed map per planId: the session's own to the task's plan, a subagent's only when it's named, a markdown plan to a message", () => {
    const mapper = createAcpMapper();
    const events = [
      ...mapper.map(items("plan", "Read", "Fix"), context()),
      // A subagent's plan no subagent is named for never replaces the task's.
      ...mapper.map(items(`plan:${CALL}`, "Search"), context()),
      ...mapper.map(items(`plan:${CALL}`, "Search"), inline(CALL)),
      ...mapper.map({ sessionUpdate: "plan_removed", planId: "plan" }, context()),
      ...mapper.map({ sessionUpdate: "plan_update", plan: { type: "markdown", planId: "plan-mode", content: "# Plan\n1. Fix" } }, context()),
      // Removing a markdown plan takes nothing back: it was said.
      ...mapper.map({ sessionUpdate: "plan_removed", planId: "plan-mode" }, context()),
      ...mapper.finishTurn(context()),
    ];
    expect(events.filter((event) => event.kind === "agent.unknown")).toEqual([]);
    expect(events).toEqual([
      { kind: "plan.updated", turnId: "turn-1", entries: [entry("Read"), entry("Fix")] },
      { kind: "plan.updated", turnId: "turn-1", entries: [entry("Search")], subagentId },
      { kind: "plan.updated", turnId: "turn-1", entries: [] },
      { kind: "agent.message", turnId: "turn-1", segmentId: "turn-1-s1", text: "# Plan\n1. Fix" },
    ]);
  });

  it("F-018/c2: a plan operation that doesn't parse is visible as agent.unknown, never dropped", () => {
    const events = run([{ sessionUpdate: "plan_update", plan: { type: "items" } }]);
    expect(events).toEqual([expect.objectContaining({ kind: "agent.unknown", acpKind: "plan_update" })]);
  });

  it("F-018/c2: an inline subagent starts once its call carries its prompt; its thought, call, plan and answer carry its subagentId; its call's completion ends it", () => {
    const mapper = createAcpMapper();
    const stamp = { _meta: { claudeCode: { parentToolUseId: CALL } } };
    const events = [
      ...mapper.map(items("plan", "Find it"), inline()),
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: CALL, title: "Task", kind: "think", status: "pending", rawInput: {} }, inline()),
      ...mapper.map({ sessionUpdate: "tool_call_update", toolCallId: CALL, status: "in_progress", rawInput: { subagent_type: "Explore", description: "Find it", prompt: "Find the version." } }, inline()),
      ...mapper.map(text("agent_thought_chunk", "Looking.", stamp), inline(CALL)),
      ...mapper.map({ sessionUpdate: "tool_call", toolCallId: "toolu_read_1", title: "Read", kind: "read", status: "pending", rawInput: { file_path: "package.json" }, ...stamp }, inline(CALL)),
      ...mapper.map(items(`plan:${CALL}`, "Search"), inline(CALL)),
      ...mapper.map(text("agent_message_chunk", "In package.json.", stamp), inline(CALL)),
      ...mapper.map({ sessionUpdate: "tool_call_update", toolCallId: CALL, status: "completed" }, inline()),
      ...mapper.finishTurn(inline()),
    ];
    const kinds = events.map((event) => event.kind);
    expect(kinds).toEqual(["plan.updated", "tool.called", "subagent.started", "agent.thought", "tool.called", "plan.updated", "tool.completed", "agent.message", "subagent.status"]);
    expect(events[2]).toEqual({ kind: "subagent.started", toolCallId: CALL, subagentId, depth: 1, type: "Explore", description: "Find it", prompt: "Find the version." });
    for (const at of [3, 4, 5, 7]) {
      expect(events[at], kinds[at]).toMatchObject({ subagentId });
    }
    // The call that started it is the main agent's, and so is the task's plan.
    expect(events[0]).not.toHaveProperty("subagentId");
    expect(events[1]).not.toHaveProperty("subagentId");
    expect(events[8]).toEqual({ kind: "subagent.status", subagentId, status: "completed" });
  });

  it("F-018/c2: an inline subagent still running when the turn ends is interrupted; a failed call fails it", () => {
    const mapper = createAcpMapper();
    const start = (call: string): AcpUpdate => ({ sessionUpdate: "tool_call", toolCallId: call, title: "Task", kind: "think", status: "pending", rawInput: { subagent_type: "general-purpose", prompt: "Go." } });
    const events = [
      ...mapper.map(start("toolu_a"), inline()),
      ...mapper.map(start("toolu_b"), inline()),
      ...mapper.map({ sessionUpdate: "tool_call_update", toolCallId: "toolu_b", status: "failed", content: [{ type: "content", content: { type: "text", text: "no luck" } }] }, inline()),
      ...mapper.finishTurn(inline()),
    ];
    const states = events.flatMap((event) => (event.kind === "subagent.status" ? [[event.subagentId, event.status, event.error ?? null]] : []));
    expect(states).toEqual([
      ["toolu_b", "failed", "no luck"],
      ["toolu_a", "interrupted", null],
    ]);
  });

  it("F-018/c2: without inline subagents, the same Task call starts nothing", () => {
    const events = run([{ sessionUpdate: "tool_call", toolCallId: CALL, title: "Task", kind: "think", status: "pending", rawInput: { subagent_type: "Explore", prompt: "Go." } }]);
    expect(events.map((event) => event.kind)).toEqual(["tool.called"]);
  });
});
