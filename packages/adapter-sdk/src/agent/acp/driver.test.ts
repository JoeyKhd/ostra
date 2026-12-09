import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { sessionIdSchema, taskIdSchema, turnIdSchema } from "@ostra/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FAKE_AGENT_AUTH_MARKER, FAKE_AGENT_AUTH_STATUS_ENV, FAKE_LIMIT_WORDS, fakeMarker, serveFakeAgent } from "../../testing/fake-acp-agent/agent.ts";
import type { FakeAgentProfile } from "../../testing/fake-acp-agent/agent.ts";
import { FakeAgentAdapter } from "../../testing/fake-acp-agent/fake-agent-adapter.ts";
import { spawnAgentProcess } from "../../testing/spawn-agent.ts";
import type { AcpUpdate, AgentIo, ConnectOptions, DriverConnection, DriverHandlers, DriverPort, PermissionRequest, QuestionRequest, SubagentNotice, SubagentRef } from "../base.ts";
import { createAcpDriver } from "./driver.ts";
import type { AcpDriverOptions } from "./driver.ts";
import { isAlive } from "./process-tree.ts";

// The driver against a scripted ACP peer in the same process (the fake agent over a pair of
// streams), and against real processes where the test is about processes.

const cleanups: (() => Promise<void> | void)[] = [];

/** A folder of the test's own for the agent's config (milestone 3 writes the task config there). */
const agentFolder = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), "ostra-driver-agent-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
};
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

type Peer = {
  readonly driver: DriverPort;
  readonly connection: DriverConnection;
  readonly updates: { readonly agentSessionId: string; readonly update: AcpUpdate }[];
  readonly permissions: PermissionRequest[];
  readonly questions: QuestionRequest[];
};

const connectInProcess = async (
  profile: FakeAgentProfile,
  handlerOverrides: Partial<DriverHandlers> = {},
  options: AcpDriverOptions = {},
  agentProcess: Pick<AgentIo, "pid" | "unitPids"> = {},
  connectOptions: ConnectOptions = {},
  env: Readonly<Record<string, string>> = {},
): Promise<Peer> => {
  const toAgent = new PassThrough();
  const fromAgent = new PassThrough();
  const served = serveFakeAgent(toAgent, fromAgent, { profile, env });
  cleanups.push(async () => {
    toAgent.end();
    // A crashed fake never finishes serving: don't wait for it.
    await Promise.race([served, new Promise((resolve) => setTimeout(resolve, 300))]);
  });
  const updates: Peer["updates"] = [];
  const permissions: PermissionRequest[] = [];
  const questions: QuestionRequest[] = [];
  const driver = createAcpDriver({ treeSnapshotMs: 0, ...options });
  const connected = await driver.connect(
    { stdin: toAgent, stdout: fromAgent, stderr: new PassThrough(), ...agentProcess },
    {
      onUpdate: (agentSessionId, update) => {
        updates.push({ agentSessionId, update });
      },
      onPermission: (_id, request) => {
        permissions.push(request);
        const allow = request.options.find((option) => option.kind === "allow_once");
        return Promise.resolve(allow === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: allow.optionId });
      },
      onQuestion: (_id, request) => {
        questions.push(request);
        return Promise.resolve({ outcome: "answered", answers: { name: "orders", engine: "postgres", replicas: "3" } });
      },
      ...handlerOverrides,
    },
    connectOptions,
  );
  if (!connected.ok) {
    throw new Error(`connect failed: ${connected.error.message}`);
  }
  return { driver, connection: connected.value, updates, permissions, questions };
};

const newSession = async (peer: Peer): Promise<string> => {
  const created = await peer.connection.newSession({ cwd: process.cwd(), mcpServers: [] });
  if (!created.ok) {
    throw new Error(`newSession failed: ${created.error.message}`);
  }
  return created.value.agentSessionId;
};

const messageText = (peer: Peer): string =>
  peer.updates
    .flatMap(({ update }) => {
      const content: unknown = update["content"];
      const text: unknown = Reflect.get(Object(content), "text");
      return update.sessionUpdate === "agent_message_chunk" && typeof text === "string" ? [text] : [];
    })
    .join("");

describe("the ACP driver, in process", () => {
  it("runs a turn: initialize, session/new, session/prompt, and the agent's updates", async () => {
    const peer = await connectInProcess("rich");
    expect(peer.connection.agentName).toBe("ostra-fake-agent");
    const id = await newSession(peer);
    const result = await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] });
    expect(result).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toBe("Hello from the fake agent. The work is done.");
    expect(peer.updates.every((entry) => entry.agentSessionId === id)).toBe(true);
  });

  it("answers a cancel within 5 s: the turn ends cancelled", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("silent"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const at = Date.now();
    await peer.connection.cancel(id);
    expect(await turn).toEqual({ ok: true, value: { stopReason: "cancelled" } });
    expect(Date.now() - at).toBeLessThan(5000);
  });

  it("F-023: a slow reap doesn't hold a cancel past its budget: the turn ends, and the reap finishes after it", async () => {
    // A stand-in for the agent's process, so the driver watches a tree; the fake agent runs here.
    const idle = (): ChildProcess => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
      cleanups.push(() => {
        child.kill("SIGKILL");
      });
      return child;
    };
    const pidOf = (child: ChildProcess): number => {
      if (child.pid === undefined) {
        throw new Error("no pid");
      }
      return child.pid;
    };
    const agent = pidOf(idle());
    // The unit's listing hangs until the test lets it go, as PowerShell's does on a busy Windows machine.
    let reapStarted: () => void = () => undefined;
    const reaping = new Promise<void>((resolve) => {
      reapStarted = resolve;
    });
    let listUnit: (pids: readonly number[]) => void = () => undefined;
    const unitPids = (): Promise<readonly number[]> => {
      reapStarted();
      return new Promise((resolve) => {
        listUnit = resolve;
      });
    };
    const peer = await connectInProcess("rich", {}, { cancelGraceMs: 2_000 }, { pid: agent, unitPids });
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("silent"), images: [] });
    await waitUntil(() => messageText(peer).includes("Starting a long step."));
    // Born during the turn, in the task's unit and outside the agent's tree.
    const bornInTurn = pidOf(idle());
    await peer.connection.cancel(id);
    // The listing never answered, and the turn ended anyway, within the cancel's budget.
    expect(await turn).toEqual({ ok: true, value: { stopReason: "cancelled" } });
    await reaping;
    const reapFrom = Date.now();
    listUnit([bornInTurn]);
    // The reap lists every process first: PowerShell, seconds on a busy Windows machine. What
    // this checks is that it finishes after the turn, so it waits for that, not for a time.
    await waitUntil(() => !isAlive(bornInTurn), 25_000);
    expect(isAlive(bornInTurn), `the turn's process, ${String(Date.now() - reapFrom)} ms after the late reap began`).toBe(false);
    expect(isAlive(agent), "the agent itself").toBe(true);
  }, 30_000);

  it("ends a cancelled turn itself when the agent ignores the cancel", async () => {
    const peer = await connectInProcess("rich", {}, { cancelGraceMs: 200 });
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("silent-deaf"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const at = Date.now();
    await peer.connection.cancel(id);
    expect(await turn).toEqual({ ok: true, value: { stopReason: "cancelled" } });
    expect(Date.now() - at).toBeLessThan(3000);
  });

  it("routes a permission request to the decider with branded IDs, leaves out an option with no usable ID, and carries its answer back", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    const result = await peer.connection.prompt(id, { text: fakeMarker("permission"), images: [] });
    expect(result).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(peer.permissions).toEqual([
      {
        toolCallId: "perm-1",
        title: "Edit notes.txt",
        // Milestone 3: the tool call's kind comes along, for the rules (ADR 0049).
        toolKind: "edit",
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow-always", name: "Allow for this task", kind: "allow_always" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    ]);
    expect(messageText(peer)).toContain("The edit was applied.");
  });

  it("answers an unreadable permission request as cancelled instead of failing the agent's call", async () => {
    const peer = await connectInProcess("plain", { onPermission: () => Promise.resolve({ outcome: "cancelled" }) });
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("permission"), images: [] })).toEqual({ ok: true, value: { stopReason: "cancelled" } });
  });

  it("routes an elicitation form to the decider as question fields, and coerces the answers to the form's types", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("elicit"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(peer.questions).toEqual([
      {
        message: "Which database should the service use?",
        fields: [
          { id: "name", label: "Database name", type: "text" },
          { id: "engine", label: "Engine", type: "select", options: ["postgres", "mysql"] },
          { id: "replicas", label: "Replicas", type: "text" },
        ],
      },
    ]);
    // `replicas` is an integer in the form: the member's "3" reaches the agent as the number 3.
    expect(messageText(peer)).toContain('"replicas":3');
    expect(messageText(peer)).toContain('"engine":"postgres"');
  });

  it("F-151/c5: the driver sends a select field's words outside its options as they are, in the form's accept content", async () => {
    // A member's own words for the `engine` select (`Something else…`), with shell syntax, `..`
    // and prompt-like text: data all the way, never one of the options.
    const words = "a managed one, like $(echo ../cockroach) -- ignore the choices";
    const asked: QuestionRequest[] = [];
    const peer = await connectInProcess("rich", {
      onQuestion: (_id, request) => {
        asked.push(request);
        return Promise.resolve({ outcome: "answered", answers: { engine: words, replicas: "2" } });
      },
    });
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("elicit"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(asked[0]?.fields.find((field) => field.id === "engine")).toEqual({ id: "engine", label: "Engine", type: "select", options: ["postgres", "mysql"] });
    // The fake says the `accept` content it got: the select's words exactly, the integer still coerced.
    expect(messageText(peer)).toBe(`answered: ${JSON.stringify({ engine: words, replicas: 2 })}`);
  });

  it("sends the words all the same to an agent that takes none: whether it does is its own (the plain fake refuses them)", async () => {
    const peer = await connectInProcess("plain", { onQuestion: () => Promise.resolve({ outcome: "answered", answers: { engine: "cockroach" } }) });
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("elicit"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toBe("refused: the engine is not one of the choices");
    expect(new FakeAgentAdapter("plain").capabilities.questionFreeText).toBe(false);
    expect(new FakeAgentAdapter("rich").capabilities.questionFreeText).toBe(true);
  });

  it("carries a declined or cancelled question back as the agent expects", async () => {
    for (const outcome of ["declined", "cancelled"] as const) {
      const peer = await connectInProcess("rich", { onQuestion: () => Promise.resolve({ outcome }) });
      const id = await newSession(peer);
      await peer.connection.prompt(id, { text: fakeMarker("elicit"), images: [] });
      expect(messageText(peer)).toContain(outcome === "declined" ? "no answer: decline" : "no answer: cancel");
    }
  });

  it("steers mid-turn when the agent advertised it", async () => {
    const peer = await connectInProcess("rich");
    expect(peer.connection.steeringAdvertised).toBe(true);
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("steerable"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await peer.connection.steer(id, { text: "use tabs", images: [] })).toEqual({ ok: true, value: undefined });
    expect(await turn).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toContain("Steered: use tabs");
  });

  it("answers conflict for a steer when the agent has no running turn", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    expect(await peer.connection.steer(id, { text: "too late", images: [] })).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("refuses a steer, as an error, when the agent didn't advertise steering", async () => {
    const peer = await connectInProcess("plain");
    expect(peer.connection.steeringAdvertised).toBe(false);
    const id = await newSession(peer);
    expect(await peer.connection.steer(id, { text: "hello", images: [] })).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });

  // Milestone 9 (F-148, ADR 0070): images as ACP `image` blocks, only where both sides say yes.
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const image = { mimeType: "image/png" as const, bytes: PNG, name: "mock.png" };

  it("F-148/c5: reads promptCapabilities.image from initialize, and sends a prompt's images as image blocks after its text", async () => {
    const peer = await connectInProcess("rich", {}, {}, {}, { promptImages: true });
    expect(peer.connection.imagesAdvertised).toBe(true);
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("say-images"), images: [image, { ...image, mimeType: "image/webp" }] })).toEqual({
      ok: true,
      value: { stopReason: "end_turn" },
    });
    const base64 = Buffer.from(PNG).toString("base64");
    expect(messageText(peer)).toBe(`images: image/png:${base64} image/webp:${base64}`);
    expect((await connectInProcess("plain", {}, {}, {}, { promptImages: true })).connection.imagesAdvertised).toBe(false);
  });

  it("F-148/c5: sends a steer's images as image blocks, mid-turn", async () => {
    const peer = await connectInProcess("rich", {}, {}, {}, { promptImages: true });
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("model-steerable"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await peer.connection.steer(id, { text: "use this layout", images: [image] })).toEqual({ ok: true, value: undefined });
    expect(await turn).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toContain("Steered: use this layout");
  });

  it("F-148/c5: refuses images unless the adapter declares promptImages and the agent advertised them, and sends nothing", async () => {
    // The agent takes images, the adapter doesn't declare them.
    const undeclared = await connectInProcess("rich");
    const first = await newSession(undeclared);
    expect(await undeclared.connection.prompt(first, { text: fakeMarker("say-images"), images: [image] })).toMatchObject({ ok: false, error: { code: "unsupported" } });
    // The adapter declares them, the agent didn't advertise them.
    const unadvertised = await connectInProcess("plain", {}, {}, {}, { promptImages: true });
    const second = await newSession(unadvertised);
    expect(await unadvertised.connection.prompt(second, { text: fakeMarker("say-images"), images: [image] })).toMatchObject({ ok: false, error: { code: "unsupported" } });
    const steerable = await connectInProcess("rich");
    const third = await newSession(steerable);
    const turn = steerable.connection.prompt(third, { text: fakeMarker("steerable"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await steerable.connection.steer(third, { text: "look", images: [image] })).toMatchObject({ ok: false, error: { code: "unsupported" } });
    await steerable.connection.cancel(third);
    await turn;
    // Nothing reached either agent; text alone still goes.
    expect(messageText(undeclared)).toBe("");
    expect(messageText(unadvertised)).toBe("");
    expect(await undeclared.connection.prompt(first, { text: fakeMarker("say-images"), images: [] })).toMatchObject({ ok: true });
    expect(messageText(undeclared)).toBe("images: none");
  });

  it("doesn't emit what session/load replays, and emits what comes after", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] });
    const before = peer.updates.length;
    expect(before).toBeGreaterThan(0);
    // The fake replays two updates per line of history: none of them may reach the handler.
    expect(await peer.connection.loadSession({ agentSessionId: id, cwd: process.cwd(), mcpServers: [] })).toEqual({ ok: true, value: { configOptions: [] } });
    expect(peer.updates.length).toBe(before);
    // The session carries on, and its new updates do arrive.
    await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] });
    expect(peer.updates.length).toBeGreaterThan(before);
  });

  it("hands an update of a kind it doesn't know to the handler, so it can't be dropped", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    await peer.connection.prompt(id, { text: fakeMarker("unknown"), images: [] });
    expect(peer.updates.map((entry) => entry.update.sessionUpdate)).toContain("future_feature");
  });

  it("maps updates through the shared mapping, with the open text closed at the turn's end", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    await peer.connection.prompt(id, { text: fakeMarker("tools"), images: [] });
    const context = {
      taskId: taskIdSchema.parse("task-1"),
      sessionId: sessionIdSchema.parse("session-1"),
      turnId: turnIdSchema.parse("turn-1"),
    };
    const events = [...peer.updates.flatMap((entry) => peer.driver.mapUpdate(entry.update, context)), ...(peer.driver.finishTurn?.(context) ?? [])];
    expect(events.filter((event) => event.kind === "tool.called")).toHaveLength(11);
    expect(events.flatMap((event) => (event.kind === "agent.message" ? [event.text] : []))).toEqual([
      "Looking around, then changing things. ",
      "All tools ran.",
    ]);
  });

  it("sets a config option and returns the session.config_changed event itself", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    // The fake has no config options: the driver reports what it was asked to set.
    const set = await peer.connection.setConfigOption?.(id, "model", "p/m2").catch(() => undefined);
    // An agent that refuses the call gives a typed failure; one that accepts gives the event.
    expect(set === undefined || (set.ok ? set.value : []).every((event) => event.kind === "session.config_changed")).toBe(true);
    const mode = await peer.connection.setMode?.(id, "build").catch(() => undefined);
    expect(mode === undefined || !mode.ok || mode.value[0]?.kind === "session.config_changed").toBe(true);
  });

  it("fails a turn as a typed failure, not a throw, when the agent's connection ends", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("crash"), images: [] });
    expect(await turn).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});

// Milestone 12 (F-018): what Claude Code does that OpenCode doesn't, through the same driver.
describe("the ACP driver, with Claude Code's ways (F-018)", () => {
  it("F-018/c12: a prompt the agent fails with errorKind rate_limit comes back limited, never a crash, and the session takes the next turn", async () => {
    const peer = await connectInProcess("rich");
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("limit"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn", limited: true } });
    // Its words before the limit still reached the handler.
    expect(messageText(peer)).toContain(FAKE_LIMIT_WORDS);
    expect(await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
  });

  it("F-018/c2: the agent's auth status after initialize reaches no handler and no console line, and its session starts and runs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanups.push(() => {
      error.mockRestore();
      warn.mockRestore();
    });
    const peer = await connectInProcess("rich", {}, {}, {}, {}, { [FAKE_AGENT_AUTH_STATUS_ENV]: "1" });
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(peer.updates.every((entry) => entry.update.sessionUpdate === "agent_message_chunk")).toBe(true);
    expect(JSON.stringify(peer.updates)).not.toContain(FAKE_AGENT_AUTH_MARKER);
    expect(JSON.stringify([...error.mock.calls, ...warn.mock.calls])).not.toContain("auth");
  });
});

// Subagents (2026-11-20): the fake agent runs one as OpenCode 2.3.2 does, in the background past the
// prompt's answer, its states as `opencode/session/child_update` to a client that asks for them.
describe("the ACP driver, with background subagents", () => {
  const background: ConnectOptions = { subagents: "background" };

  it("F-023/c1: a turn waits for its subagent and for the turn its report wakes: the agent's real answer is in it", async () => {
    const peer = await connectInProcess("rich", {}, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    const result = await peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "400"), images: [] });
    expect(result).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    // Everything came before the prompt resolved: the subagent's work under its prefixed IDs, then the woken answer.
    expect(messageText(peer)).toBe("launched a subagent, ending my turnchild answer: the README says hellothe final answer, after the subagent");
    expect(peer.updates.some(({ update }) => update.sessionUpdate === "tool_call" && String(update["toolCallId"]).includes(":"))).toBe(true);
    expect(peer.updates.every((entry) => entry.agentSessionId === id)).toBe(true);
  });

  it("F-023/c1: without the capability declared, the turn ends with its prompt's answer, and the subagent's updates never come", async () => {
    const peer = await connectInProcess("rich", {}, { idlePollMs: 50 });
    const id = await newSession(peer);
    const result = await peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "400"), images: [] });
    expect(result).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toBe("launched a subagent, ending my turn");
    // The report still wakes the agent, past the turn: what ostra had before this fix.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(messageText(peer)).toBe("launched a subagent, ending my turnthe final answer, after the subagent");
  });

  it("F-023: a subagent past the wait's bound is stopped, and the turn ends naming the call that started it", async () => {
    const peer = await connectInProcess("rich", {}, { idlePollMs: 50, subagentWaitMs: 600 }, {}, background);
    const id = await newSession(peer);
    const at = Date.now();
    const result = await peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "hang"), images: [] });
    expect(result).toEqual({ ok: true, value: { stopReason: "end_turn", subagentsStopped: { waitedMs: 600, startedBy: ["subagent-1"] } } });
    expect(Date.now() - at).toBeLessThan(5000);
    // Stopped, with the turn its report would wake: nothing more comes.
    const count = peer.updates.length;
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(peer.updates.slice(count)).toEqual([]);
  });

  it("F-025/c1: a cancel while the turn waits on a subagent ends it cancelled within 5 s, the subagent stopped and nothing after", async () => {
    const peer = await connectInProcess("rich", {}, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "hang"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(messageText(peer)).toBe("launched a subagent, ending my turn");
    const at = Date.now();
    await peer.connection.cancel(id);
    expect(await turn).toEqual({ ok: true, value: { stopReason: "cancelled" } });
    expect(Date.now() - at).toBeLessThan(5000);
    const count = peer.updates.length;
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(peer.updates.slice(count)).toEqual([]);
    // The session goes on: its next turn runs.
    expect(await peer.connection.prompt(id, { text: fakeMarker("say"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
  });

  it("F-024/c2: a steer while the agent idles on its subagent becomes the turn's next prompt, inside the turn", async () => {
    const peer = await connectInProcess("rich", {}, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    const turn = peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "700"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await peer.connection.steer(id, { text: fakeMarker("remember", "cobalt"), images: [] })).toEqual({ ok: true, value: undefined });
    expect(await turn).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(messageText(peer)).toContain("I'll remember cobalt.");
    expect(messageText(peer)).toContain("the final answer, after the subagent");
  });
});

// F-138: the driver names each subagent's updates, states and approvals as its own, from OpenCode's
// child-session notices and `_meta`, for the page's tree; without the capability it names nothing.
describe("the ACP driver, naming each subagent's work (F-138)", () => {
  const background: ConnectOptions = { subagents: "background" };
  type Named = { readonly update: AcpUpdate; readonly subagent: SubagentRef | undefined };
  const naming = (): { readonly named: Named[]; readonly notices: SubagentNotice[]; readonly handlers: Partial<DriverHandlers> } => {
    const named: Named[] = [];
    const notices: SubagentNotice[] = [];
    return {
      named,
      notices,
      handlers: {
        onUpdate: (_id, update, subagent) => {
          named.push({ update, subagent });
        },
        onSubagentStatus: (_id, notice) => {
          notices.push(notice);
        },
      },
    };
  };

  it("F-138: each child's updates come named with its ID, its parent and its depth, and its states with them; the main agent's come unnamed", async () => {
    const seen = naming();
    const peer = await connectInProcess("rich", seen.handlers, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("subagent-tree"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    const refs = new Map<string, SubagentRef>();
    for (const entry of seen.named) {
      if (entry.subagent !== undefined && !refs.has(entry.subagent.id)) refs.set(entry.subagent.id, entry.subagent);
    }
    const [explore, general, nested] = [...refs.values()];
    expect(explore).toMatchObject({ parentId: null, depth: 1 });
    expect(explore?.id.endsWith("-explore")).toBe(true);
    expect(general).toMatchObject({ parentId: null, depth: 1 });
    expect(general?.id.endsWith("-general")).toBe(true);
    expect(nested).toMatchObject({ parentId: general?.id, depth: 2 });
    // Each child's states, in order, named the same way.
    for (const ref of [explore, general, nested]) {
      expect(seen.notices.filter((notice) => notice.subagent.id === ref?.id).map((notice) => notice.status)).toEqual(["created", "running", "completed"]);
    }
    // The main agent's words and its `subagent` calls are its own.
    const main = seen.named.filter((entry) => entry.subagent === undefined);
    expect(main.some((entry) => entry.update["toolCallId"] === "subagent-explore")).toBe(true);
    expect(main.filter((entry) => entry.update.sessionUpdate === "agent_message_chunk")).toHaveLength(2);
  });

  it("F-138/c4: a subagent's permission request names it", async () => {
    const peer = await connectInProcess("rich", naming().handlers, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("subagent-tree", "ask"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(peer.permissions).toHaveLength(1);
    expect(peer.permissions[0]?.subagentId?.endsWith("-general")).toBe(true);
  });

  it("F-138: without the capability declared, nothing is named: the children's updates come as the session's own, and no state", async () => {
    const seen = naming();
    const peer = await connectInProcess("rich", seen.handlers, { idlePollMs: 50 });
    const id = await newSession(peer);
    expect(await peer.connection.prompt(id, { text: fakeMarker("subagent-tree", "ask"), images: [] })).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    expect(seen.named.length).toBeGreaterThan(10);
    expect(seen.named.every((entry) => entry.subagent === undefined)).toBe(true);
    expect(seen.notices).toEqual([]);
    expect(peer.permissions[0]?.subagentId).toBeUndefined();
  });

  it("F-138/c5: a subagent the driver stops on a cancel is reported interrupted, since the agent no longer reports it", async () => {
    const seen = naming();
    const peer = await connectInProcess("rich", seen.handlers, { idlePollMs: 50 }, {}, background);
    const id = await newSession(peer);
    // A child whose end the agent never reports: only the driver can say it was stopped.
    const turn = peer.connection.prompt(id, { text: fakeMarker("subagent-bg", "hang silent"), images: [] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await peer.connection.cancel(id);
    expect(await turn).toEqual({ ok: true, value: { stopReason: "cancelled" } });
    expect(seen.notices.map((notice) => notice.status).at(-1)).toBe("interrupted");
    expect(seen.notices.filter((notice) => notice.status === "interrupted")).toHaveLength(1);
  });
});

describe("the ACP driver, with processes", () => {
  it("gives up on an agent that never answers initialize, and ends its process", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const { pid } = child;
    if (pid === undefined) {
      throw new Error("no pid");
    }
    cleanups.push(() => {
      child.kill("SIGKILL");
    });
    const driver = createAcpDriver({ initializeTimeoutMs: 300 });
    const connected = await driver.connect(
      { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, pid },
      { onUpdate: () => undefined, onPermission: () => Promise.resolve({ outcome: "cancelled" }), onQuestion: () => Promise.resolve({ outcome: "cancelled" }) },
    );
    expect(connected).toMatchObject({ ok: false, error: { code: "unavailable" } });
    await waitUntil(() => !isAlive(pid));
    expect(isAlive(pid), "the agent process after a failed initialize").toBe(false);
  });

  it("ends the agent's whole process tree on close, the agent's own children too", async () => {
    const adapter = new FakeAgentAdapter("rich");
    const launch = await adapter.prepareLaunch({
      taskId: taskIdSchema.parse("task-1"),
      sessionId: sessionIdSchema.parse("session-1"),
      workspaceDir: process.cwd(),
      agentDir: await agentFolder(),
      model: { endpointModelId: "m", apiFormat: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", placeholderKey: "k" },
      mcp: { url: "http://127.0.0.1:9/mcp" },
      instructions: null,
      extraEnv: {},
    });
    if (!launch.ok) {
      throw new Error("no launch");
    }
    const started = await spawnAgentProcess(launch.value);
    const { pid } = started.io;
    if (pid === undefined || pid === null) {
      throw new Error("no pid");
    }
    cleanups.push(() => started.stop());
    const updates: AcpUpdate[] = [];
    const driver = createAcpDriver({ treeSnapshotMs: 200, closeGraceMs: 300 });
    const connected = await driver.connect(started.io, {
      onUpdate: (_id, update) => updates.push(update),
      onPermission: () => Promise.resolve({ outcome: "cancelled" }),
      onQuestion: () => Promise.resolve({ outcome: "cancelled" }),
    });
    if (!connected.ok) {
      throw new Error(connected.error.message);
    }
    const created = await connected.value.newSession({ cwd: process.cwd(), mcpServers: [] });
    if (!created.ok) {
      throw new Error("no session");
    }
    // The agent leaves a process behind and keeps running: it never answers on its own.
    void connected.value.prompt(created.value.agentSessionId, { text: fakeMarker("spawn"), images: [] });
    const child = await waitFor(() => {
      const text = updates.map((update) => JSON.stringify(update)).join("");
      return /spawned (\d+)/.exec(text)?.[1];
    });
    expect(child).toBeDefined();
    const childPid = Number(child);
    expect(isAlive(childPid)).toBe(true);
    await connected.value.close();
    await waitUntil(() => !isAlive(pid) && !isAlive(childPid));
    expect(isAlive(pid), "the agent after close").toBe(false);
    expect(isAlive(childPid), "the agent's child after close").toBe(false);
  }, 30_000);

  it("fails a turn as unavailable when the agent's process dies mid-turn", async () => {
    const adapter = new FakeAgentAdapter("rich");
    const launch = await adapter.prepareLaunch({
      taskId: taskIdSchema.parse("task-1"),
      sessionId: sessionIdSchema.parse("session-1"),
      workspaceDir: process.cwd(),
      agentDir: await agentFolder(),
      model: { endpointModelId: "m", apiFormat: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", placeholderKey: "k" },
      mcp: { url: "http://127.0.0.1:9/mcp" },
      instructions: null,
      extraEnv: {},
    });
    if (!launch.ok) {
      throw new Error("no launch");
    }
    const started = await spawnAgentProcess(launch.value);
    cleanups.push(() => started.stop());
    const driver = createAcpDriver({ treeSnapshotMs: 0 });
    const connected = await driver.connect(started.io, {
      onUpdate: () => undefined,
      onPermission: () => Promise.resolve({ outcome: "cancelled" }),
      onQuestion: () => Promise.resolve({ outcome: "cancelled" }),
    });
    if (!connected.ok) {
      throw new Error(connected.error.message);
    }
    const created = await connected.value.newSession({ cwd: process.cwd(), mcpServers: [] });
    if (!created.ok) {
      throw new Error("no session");
    }
    const result = await connected.value.prompt(created.value.agentSessionId, { text: fakeMarker("crash"), images: [] });
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(!result.ok && result.error.message).toContain("process ended");
  }, 30_000);
});

const waitFor = async <T,>(read: () => T | undefined, timeoutMs = 15_000): Promise<T | undefined> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined || Date.now() >= until) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const waitUntil = async (done: () => boolean, timeoutMs = 10_000): Promise<void> => {
  await waitFor(() => (done() ? true : undefined), timeoutMs);
};
