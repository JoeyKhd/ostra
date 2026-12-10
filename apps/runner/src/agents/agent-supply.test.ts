import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HostExecutor } from "@ostra/adapter-executor-host";
import { OPENCODE_VERSION } from "@ostra/adapter-opencode";
import { silentLogger } from "@ostra/adapter-sdk";
import { boxIdSchema, runnerIdSchema, sessionIdSchema } from "@ostra/protocol";
import type { CommandKind, CommandOf, RunnerAgentEvent } from "@ostra/protocol";
import { taskSpecFixture } from "@ostra/protocol/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startConnection } from "../connection/peer.ts";
import type { RunnerConnection } from "../connection/peer.ts";
import { createAgentRegistry } from "../task-host/agents.ts";
import { runnerServerLink } from "../task-host/server-link.ts";
import { createTaskHost } from "../task-host/task-host.ts";
import type { TaskHost } from "../task-host/task-host.ts";
import { makeCommand, startFakeGateway } from "../testing/fake-gateway.ts";
import type { FakeGateway } from "../testing/fake-gateway.ts";
import { startFakeServer } from "../testing/fake-server.ts";
import type { FakeServer } from "../testing/fake-server.ts";
import { createAgentSupply } from "./agent-supply.ts";
import type { AgentPrepareMode, AgentPrepareOutcome, AgentSource, AgentSupply } from "./agent-supply.ts";
import { hostClaudeCodeAdapter, hostClaudeCodeSource, openCodeSource } from "./sources.ts";

// Ticket 06 (F-018/c3, c4): what a runner says of its agents, and how it answers an offer for one.
// The personal runner's task host answers the offers here, its agents reported through the real
// connection to the fake gateway, whose parser is the server's own. It has no slot, so an offer
// that passes the agent's check is refused `no-capacity` and no task runs.

const TOKEN = "ostra-agent-supply-access-token";
const runnerId = runnerIdSchema.parse("runner-agent-supply");
/** An agent image's digest, and the base it was built on. */
const IMAGE = `sha256:${"d".repeat(64)}`;
const BASE_IMAGE = `sha256:${"e".repeat(64)}`;

let root = "";
let server: FakeServer | undefined;
let gateway: FakeGateway | undefined;
const connections: RunnerConnection[] = [];
const hosts: TaskHost[] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "ostra-agent-supply-"));
});

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.shutdown()));
  await Promise.all(connections.splice(0).map((connection) => connection.stop()));
  await gateway?.close();
  await server?.close();
  gateway = undefined;
  server = undefined;
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A command of `kind`, as the gateway sends it. */
const commandOf = <K extends CommandKind>(kind: K, seq: number, body: unknown): CommandOf<K> => {
  const command = makeCommand({ seq, id: `${kind}-${String(seq)}`, notAfter: Date.now() + 60_000, kind, body });
  const isKind = (value: typeof command): value is CommandOf<K> => value.kind === kind;
  if (!isKind(command)) throw new Error(`not a ${kind}`);
  return command;
};

const dispatchOf = (seq: number, agent?: string): CommandOf<"dispatch"> =>
  commandOf("dispatch", seq, {
    taskId: taskSpecFixture.taskId,
    sessionId: sessionIdSchema.parse(`session-agents-${String(seq)}`),
    boxId: boxIdSchema.parse(`box-agents-${String(seq)}`),
    leaseEpoch: taskSpecFixture.leaseEpoch,
    ...(agent === undefined ? {} : { agent }),
  });

/** A source whose preparation the test finishes, counting how often it was started. */
const heldSource = (): AgentSource & { readonly started: () => number; readonly finish: (outcome: AgentPrepareOutcome) => void } => {
  let started = 0;
  const finishers: ((outcome: AgentPrepareOutcome) => void)[] = [];
  return {
    name: "claude-code",
    version: "0.116.0",
    find: () => Promise.resolve(null),
    prepare: () => {
      started += 1;
      return new Promise((resolve) => finishers.push(resolve));
    },
    describe: () => "Claude Code: installed for the test.",
    started: () => started,
    finish: (outcome) => {
      for (const finish of finishers.splice(0)) finish(outcome);
    },
  };
};

type Wired = { readonly supply: AgentSupply; readonly host: TaskHost; readonly gateway: FakeGateway; readonly events: RunnerAgentEvent[] };

/** A personal runner's task host with `sources`, connected to the fake gateway, its agents in hello and status. */
const wire = async (sources: readonly AgentSource[], mode: AgentPrepareMode): Promise<Wired> => {
  server = await startFakeServer();
  server.accessTokens.set(TOKEN, runnerId);
  gateway = startFakeGateway(server);
  const tokens = { get: () => Promise.resolve({ ok: true as const, token: TOKEN, expiresAt: Date.now() + 600_000 }), invalidate: () => undefined };
  const holder: { connection: RunnerConnection | undefined } = { connection: undefined };
  const events: RunnerAgentEvent[] = [];
  const supply = createAgentSupply({
    sources,
    mode,
    report: (event) => {
      events.push(event);
      holder.connection?.sendRunnerEvent(event);
    },
    statusChanged: () => {
      holder.connection?.statusChanged();
    },
    say: () => undefined,
    logger: silentLogger,
  });
  await supply.start();
  const dataDir = path.join(root, "runner");
  const host = createTaskHost({
    link: runnerServerLink({
      serverUrl: server.url,
      tokens,
      connection: {
        openSession: () => {
          throw new Error("no session in this test");
        },
        statusChanged: () => undefined,
      },
    }),
    executor: new HostExecutor({ dataDir }, { logger: silentLogger, clock: { now: () => Date.now() } }),
    agents: createAgentRegistry({}),
    logger: silentLogger,
    listenHost: "127.0.0.1",
    stopGraceMs: 1_000,
    // No slot: an offer whose agent is ready gets as far as the slots, and no run starts.
    capacity: 0,
    executorKind: "host",
    labels: [],
    agentSupply: supply,
  });
  hosts.push(host);
  const connection = await startConnection({
    serverUrl: server.url,
    peer: { kind: "runner", runnerId },
    tokens,
    dataDir,
    handlers: host.handlers,
    status: host.status,
    logger: silentLogger,
    timers: { backoffMinMs: 5, backoffMaxMs: 20, checkMs: 10 },
  });
  holder.connection = connection;
  connections.push(connection);
  supply.announce();
  const fake = gateway;
  await fake.waitFor(() => fake.connected());
  return { supply, host, gateway: fake, events };
};

const agentEventKinds = (fake: FakeGateway): readonly string[] =>
  fake.runnerEvents.map((frame) => frame.event.kind).filter((kind) => kind.startsWith("agent."));

describe("a runner's agents (F-018)", () => {
  it("F-018/c3: hello and status carry the agents, a preparing agent's progress, and agent.preparing then agent.ready reach the gateway, which parses them", async () => {
    const source = heldSource();
    const { gateway: fake, supply } = await wire([openCodeSource(), source], "manual");
    expect(fake.hellos[0]?.agents).toEqual([
      { name: "opencode", version: OPENCODE_VERSION, state: "ready", image: null },
      { name: "claude-code", version: "0.116.0", state: "available", image: null },
    ]);

    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 1, { agent: "claude-code", version: "0.116.0" }))).toEqual({ result: "accepted" });
    await fake.waitFor(() => fake.statuses.some((status) => status.agents?.some((agent) => agent.state === "preparing") === true));
    const preparing = fake.statuses.flatMap((status) => status.agents ?? []).find((agent) => agent.state === "preparing");
    expect(preparing).toMatchObject({ name: "claude-code", progress: { step: 1, of: 1 } });
    // A second Prepare now while it prepares starts nothing more.
    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 2, { agent: "claude-code", version: "0.116.0" }))).toEqual({ result: "accepted" });
    expect(source.started()).toBe(1);

    source.finish({ ok: true, digest: IMAGE, baseDigest: BASE_IMAGE, sizeBytes: 1234, fresh: true, snapshotBase: { from: "ostra-agent-claude-code:0.116.0-base", lines: [], buildArgs: {} } });
    await fake.waitFor(() => agentEventKinds(fake).includes("agent.ready"));
    expect(agentEventKinds(fake)).toEqual(["agent.preparing", "agent.ready"]);
    // The agent image's digest and the base it was built on: core keys its AgentImage by both.
    const ready = { kind: "agent.ready", agent: "claude-code", version: "0.116.0", digest: IMAGE, baseDigest: BASE_IMAGE };
    expect(fake.runnerEvents.map((frame) => frame.event).find((event) => event.kind === "agent.ready")).toEqual(ready);
    await fake.waitFor(() => fake.statuses.at(-1)?.agents?.find((agent) => agent.name === "claude-code")?.state === "ready");
    expect(fake.protocolErrors).toEqual([]);

    // Once ready, its offer passes the agent's check, and a Prepare now says ready again at once.
    expect(await host().handlers.dispatch(dispatchOf(3, "claude-code"))).toEqual({ result: "rejected", reason: "no-capacity" });
    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 4, { agent: "claude-code", version: "0.116.0" }))).toEqual({ result: "done" });
    await fake.waitFor(() => agentEventKinds(fake).length === 3);
    expect(agentEventKinds(fake)).toEqual(["agent.preparing", "agent.ready", "agent.ready"]);
    expect(fake.runnerEvents.at(-1)?.event).toEqual(ready);
    // Ticket 10: a project's snapshot of its tasks is built on its image, at the version it has ready only.
    expect(supply.snapshotBaseOf("claude-code", "0.116.0")).toEqual({ from: "ostra-agent-claude-code:0.116.0-base", lines: [], buildArgs: {} });
    expect(supply.snapshotBaseOf("claude-code", "0.115.0")).toBeNull();
    expect(supply.snapshotBaseOf("opencode", "1.0.0")).toBeNull();
    // A version this runner doesn't pin is refused.
    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 5, { agent: "claude-code", version: "0.115.0" }))).toEqual({ result: "rejected", reason: "unknown-agent" });
  }, 30_000);

  it("F-018/c3: a preparation that fails reports agent.failed with its reason, and the agent's state says failed", async () => {
    const source = heldSource();
    const { gateway: fake, supply } = await wire([openCodeSource(), source], "manual");
    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 1, { agent: "claude-code", version: "0.116.0" }))).toEqual({ result: "accepted" });
    await fake.waitFor(() => source.started() === 1);
    source.finish({ ok: false, reason: "checksum", detail: "claude-code's binary for linux-x64 doesn't match its pinned SHA-256" });
    await fake.waitFor(() => agentEventKinds(fake).includes("agent.failed"));
    const failed = fake.runnerEvents.map((frame) => frame.event).find((event) => event.kind === "agent.failed");
    expect(failed).toEqual({ kind: "agent.failed", agent: "claude-code", version: "0.116.0", reason: "checksum", detail: "claude-code's binary for linux-x64 doesn't match its pinned SHA-256" });
    expect(supply.agents().find((agent) => agent.name === "claude-code")?.state).toBe("failed");
    expect(fake.protocolErrors).toEqual([]);
  }, 30_000);

  it("F-018/c4: on auto, an offer for an agent not ready is declined agent-missing and starts its preparation, once; a task with no agent named is OpenCode's", async () => {
    const source = heldSource();
    const { gateway: fake } = await wire([openCodeSource(), source], "auto");
    expect(await host().handlers.dispatch(dispatchOf(1, "claude-code"))).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(await host().handlers.dispatch(dispatchOf(2, "claude-code"))).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(source.started()).toBe(1);
    await fake.waitFor(() => agentEventKinds(fake).includes("agent.preparing"));
    expect(await host().handlers.dispatch(dispatchOf(3, "an-agent-it-has-not"))).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(await host().handlers.dispatch(dispatchOf(4))).toEqual({ result: "rejected", reason: "no-capacity" });
    source.finish({ ok: true, digest: null, baseDigest: null, sizeBytes: null, fresh: false, snapshotBase: null });
  }, 30_000);

  it("F-018/c4: with OSTRA_AGENT_PREPARE=off, an offer for a missing agent is declined agent-missing, its state is failed: unsupported, and Prepare now is refused", async () => {
    const source = heldSource();
    const { gateway: fake } = await wire([openCodeSource(), source], "off");
    expect(fake.hellos[0]?.agents?.find((agent) => agent.name === "claude-code")).toEqual({ name: "claude-code", version: "0.116.0", state: "failed", image: null });
    await fake.waitFor(() => agentEventKinds(fake).includes("agent.failed"));
    expect(fake.runnerEvents.map((frame) => frame.event).find((event) => event.kind === "agent.failed")).toMatchObject({ reason: "unsupported", detail: "OSTRA_AGENT_PREPARE is off on this runner" });

    expect(await host().handlers.dispatch(dispatchOf(1, "claude-code"))).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(await host().handlers["agent.prepare"](commandOf("agent.prepare", 2, { agent: "claude-code", version: "0.116.0" }))).toEqual({ result: "rejected", reason: "agent-prepare-off" });
    expect(source.started()).toBe(0);
    expect(fake.protocolErrors).toEqual([]);
  }, 30_000);

  it("F-018/c4: a planted managed-policy file reports failed: unsupported to core, and the offer is declined agent-missing", async () => {
    const agentsDir = path.join(root, "agents");
    const policy = path.join(root, "managed-settings.json");
    await writeFile(policy, "{}\n");
    const npmCalls: string[][] = [];
    const source = hostClaudeCodeSource(hostClaudeCodeAdapter(agentsDir, { managedPolicy: { paths: [policy], registryKeys: [] } }), {
      agentsDir,
      registry: "http://127.0.0.1:1",
      npm: (args) => {
        npmCalls.push([...args]);
        return Promise.resolve({ code: 1, stderr: "" });
      },
      logger: silentLogger,
    });
    const { gateway: fake } = await wire([openCodeSource(), source], "auto");
    expect(fake.hellos[0]?.agents?.find((agent) => agent.name === "claude-code")?.state).toBe("failed");
    await fake.waitFor(() => agentEventKinds(fake).includes("agent.failed"));
    expect(fake.runnerEvents.map((frame) => frame.event).find((event) => event.kind === "agent.failed")).toMatchObject({
      agent: "claude-code",
      reason: "unsupported",
      detail: "this machine's managed Claude Code policy would apply to its tasks, so this runner can't run it",
    });
    expect(await host().handlers.dispatch(dispatchOf(1, "claude-code"))).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(npmCalls).toEqual([]);
    expect(fake.protocolErrors).toEqual([]);
  }, 30_000);
});

/** The task host the test wired. */
const host = (): TaskHost => {
  const [only] = hosts;
  if (only === undefined) throw new Error("no task host wired");
  return only;
};
