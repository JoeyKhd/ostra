import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { silentLogger } from "@ostra/adapter-sdk";
import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import { dispatchWaitFromDb, parseServerSettings, runnerAgentsFromDb } from "@ostra/domain";
import type { StoredRunnerAgent } from "@ostra/domain";
import type { DownFrame, RunnerAgent, RunnerCapabilities, RunnerId, UpFrame } from "@ostra/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startCore } from "../core.ts";
import type { RunningCore } from "../core.ts";
import { FakeCodeHost, FakeModelProvider, FakeSecretStore } from "../testing/fake-adapters.ts";
import { connectPeer } from "../testing/fake-peer.ts";
import type { ConnectOptions, FakePeer } from "../testing/fake-peer.ts";
import { seedOnlineRunner, seedQueuedTask, seedWorld } from "../testing/world.ts";
import type { QueuedTask, World } from "../testing/world.ts";

// Milestone 12, ticket 10 (F-018/c3, c4): Claude Code on runners, through the whole of core as
// `startCore` runs it (the gateway, the runner events, the dispatch and admission workers, the
// queue's sweep), with fake peers for the pool runners, each answering as the runner's agent supply
// does: an offer for an agent not ready is declined `agent-missing`, after `agent.preparing` when
// the runner prepares it (`OSTRA_AGENT_PREPARE=auto`) and without it when it doesn't (`manual`).
// Only the external services are fakes.

let test: TestDatabase;
let fixture: IsolationFixture;
let world: World;
let claudeWorld: World;
let core: RunningCore;
let dataDir: string;
let url: string;
const codeHost = new FakeCodeHost();
const secretStore = new FakeSecretStore();
const peers: FakePeer[] = [];

const CLAUDE_VERSION = "0.116.0";
const BASE = `sha256:${"b".repeat(64)}`;
const OTHER_BASE = `sha256:${"c".repeat(64)}`;
const IMAGE = `sha256:${"a".repeat(64)}`;
const OTHER_IMAGE = `sha256:${"d".repeat(64)}`;

const opencode: RunnerAgent = { name: "opencode", version: "1.0.0", state: "ready", image: null };
const claude = (state: RunnerAgent["state"], digest: string | null = null): RunnerAgent => ({
  name: "claude-code",
  version: CLAUDE_VERSION,
  state,
  image: digest === null ? null : { digest },
});

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
  world = await seedWorld(test.db, { codeHost, secretStore }, fixture.a.organization.id, fixture.a.openProject.id);
  // A Claude Code profile paid by the world's key (an `anthropic-messages` provider).
  const openCode = await test.db.agentProfile.findUniqueOrThrow({ where: { id: world.profileId } });
  const claudeProfile = await test.db.agentProfile.create({
    data: { organizationId: world.organizationId, name: "Claude Code", adapter: "claude-code", modelId: openCode.modelId, paidBy: "key" },
  });
  claudeWorld = { ...world, profileId: claudeProfile.id };
  dataDir = await mkdtemp(path.join(tmpdir(), "ostra-runner-agents-"));
  const parsed = parseServerSettings({ DATABASE_URL: test.url, OSTRA_DATA_DIR: dataDir, OSTRA_CATALOG_FETCH: "false" });
  if (!parsed.ok) {
    throw new Error(parsed.errors.join("\n"));
  }
  core = await startCore({ ...parsed.settings, corePort: 0 }, silentLogger, {
    host: "127.0.0.1",
    adapters: { codeHost, secretStore, modelProvider: new FakeModelProvider() },
  });
  url = `http://127.0.0.1:${String(core.port)}`;
});

/** Closes every peer and waits for each to be closed, so core has their close before what comes next. */
const closePeers = async (): Promise<void> => {
  const closing = peers.splice(0);
  for (const peer of closing) peer.close();
  await Promise.all(closing.map((peer) => peer.closed));
};

beforeEach(async () => {
  // Each case has its own pool: the project uses it alone, and nothing else is queued.
  await test.db.task.updateMany({ where: { organizationId: world.organizationId, state: "queued" }, data: { state: "stopped", stoppedReason: "requested" } });
  await test.db.projectPool.deleteMany({ where: { organizationId: world.organizationId } });
  await closePeers();
});

afterAll(async () => {
  // The peers close while core still runs, so nothing of theirs reaches the database after it stops.
  await closePeers();
  await core.stop();
  await test.dispose();
  await rm(dataDir, { recursive: true, force: true });
});

const waitFor = async (what: string, check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> => {
  const until = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > until) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

/** A pool the project uses alone, with `count` docker runners of two slots each. */
const poolWith = async (count: number): Promise<readonly RunnerId[]> => {
  const pool = await test.db.runnerPool.create({ data: { organizationId: world.organizationId, name: `pool-${String(Date.now())}-${String(Math.random()).slice(2, 6)}` } });
  await test.db.projectPool.create({ data: { organizationId: world.organizationId, projectId: world.projectId, poolId: pool.id, position: 0 } });
  const runners: RunnerId[] = [];
  for (let index = 0; index < count; index += 1) {
    runners.push((await seedOnlineRunner(test.db, world.organizationId, { kind: "pool", poolId: pool.id }, 2)).runnerId);
  }
  return runners;
};

/** Connects a runner, hello carrying `options` (its minor, its agents), and waits for core's welcome. */
const connect = async (runnerId: RunnerId, options: ConnectOptions): Promise<FakePeer> => {
  const token = core.gateway.context.tokens.issue(runnerId, world.organizationId, Date.now()).accessToken;
  const peer = await connectPeer(url, token, runnerId, { executor: "docker", ...options });
  peers.push(peer);
  await peer.next("welcome");
  return peer;
};

/** The runner's status, with its agents. */
const status = (agents: readonly RunnerAgent[]): UpFrame => ({
  type: "status",
  executor: "docker",
  capacity: 2,
  freeSlots: 2,
  labels: [],
  version: "0.0.0",
  running: [],
  spoolBytes: 0,
  agents: [...agents],
});

const agentsOf = async (runnerId: RunnerId): Promise<readonly StoredRunnerAgent[]> =>
  runnerAgentsFromDb((await test.db.runner.findUniqueOrThrow({ where: { id: runnerId } })).agents, 11);

const claudeOn = async (runnerId: RunnerId): Promise<StoredRunnerAgent | undefined> => (await agentsOf(runnerId)).find((agent) => agent.name === "claude-code");

const waitOf = async (task: QueuedTask): Promise<unknown> => dispatchWaitFromDb((await test.db.task.findUniqueOrThrow({ where: { id: task.taskId } })).dispatchWait);

const dispatchesOf = (task: QueuedTask): Promise<number> => test.db.command.count({ where: { taskId: task.taskId, kind: "dispatch" } });

/** The next dispatch offered to `peer` (acking any other command as done). */
const nextOffer = async (peer: FakePeer, timeoutMs = 20_000): Promise<Extract<DownFrame, { type: "command"; kind: "dispatch" }>> => {
  for (;;) {
    const command = await peer.next("command", timeoutMs);
    if (command.kind === "dispatch") {
      return command;
    }
    peer.send({ type: "command-ack", upTo: command.seq, results: [{ id: command.id, seq: command.seq, result: "done" }] });
  }
};

const answer = (peer: FakePeer, offer: Extract<DownFrame, { type: "command" }>, result: "accepted" | "rejected", reason?: string): void => {
  peer.send({ type: "command-ack", upTo: offer.seq, results: [{ id: offer.id, seq: offer.seq, result, ...(reason === undefined ? {} : { reason }) }] });
};

const accepted = async (peer: FakePeer, task: QueuedTask): Promise<void> => {
  const offer = await nextOffer(peer);
  expect(offer.body.taskId).toBe(task.taskId);
  answer(peer, offer, "accepted");
  await waitFor("the offer's acceptance", async () => (await test.db.task.findUniqueOrThrow({ where: { id: task.taskId } })).state === "preparing");
};

const agentEvent = (peer: FakePeer, event: Extract<UpFrame, { type: "runner-event" }>["event"]): void => {
  peer.send({ type: "runner-event", at: Date.now(), event });
};

describe("Claude Code on runners (F-018, ticket 10)", () => {
  it("F-018/c4: a Claude Code task waits \"Preparing Claude Code on this runner\" while a runner prepares and is dispatched once it's ready; F-018/c3: an AgentImage row per base digest and version, reused", async () => {
    const [runnerId] = await poolWith(1);
    if (runnerId === undefined) {
      throw new Error("no runner");
    }
    const peer = await connect(runnerId, { agents: [opencode, claude("available")] });
    // F-018/c3: what hello reports reaches the runner's record.
    await waitFor("the runner's agents", async () => (await claudeOn(runnerId))?.state === "available");
    expect(await agentsOf(runnerId)).toEqual([
      { name: "opencode", version: "1.0.0", state: "ready", image: null },
      { name: "claude-code", version: CLAUDE_VERSION, state: "available", image: null },
    ]);

    // The task is offered there, with its agent: the runner can prepare it.
    const task = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    const first = await nextOffer(peer);
    expect(first.body).toMatchObject({ taskId: task.taskId, agent: "claude-code" });
    // As the runner's supply does on `auto`: it starts preparing, then declines the offer.
    agentEvent(peer, { kind: "agent.preparing", agent: "claude-code", version: CLAUDE_VERSION });
    answer(peer, first, "rejected", "agent-missing");
    await waitFor("the task's wait", async () => JSON.stringify(await waitOf(task)) === JSON.stringify({ code: "agent-preparing", agent: "Claude Code" }));
    expect(await claudeOn(runnerId)).toMatchObject({ state: "preparing" });
    expect(await test.db.box.findFirstOrThrow({ where: { taskId: task.taskId } })).toMatchObject({ state: "failed", failedReason: "the runner doesn't have the task's agent ready" });
    // No hot loop while it prepares: no offer past the queue's sweep.
    await expect(peer.next("command", 6_000)).rejects.toThrow(/no command frame/);
    expect(await dispatchesOf(task)).toBe(1);

    // Ready, with its agent image on the base it was built from: the task is offered again, and runs there.
    agentEvent(peer, { kind: "agent.ready", agent: "claude-code", version: CLAUDE_VERSION, digest: IMAGE, baseDigest: BASE });
    await accepted(peer, task);
    expect(await claudeOn(runnerId)).toEqual({ name: "claude-code", version: CLAUDE_VERSION, state: "ready", image: { digest: IMAGE } });
    const prepared = await test.db.auditEntry.findMany({ where: { organizationId: world.organizationId, action: "agent.prepared", entityId: runnerId } });
    expect(prepared.map((entry) => entry.data)).toEqual([{ agent: "claude-code", version: CLAUDE_VERSION, digest: IMAGE }]);
    const images = () => test.db.agentImage.findMany({ where: { organizationId: world.organizationId, agent: "claude-code" }, orderBy: { createdAt: "asc" } });
    expect(await images()).toMatchObject([{ runnerId, registryId: null, agentVersion: CLAUDE_VERSION, baseDigest: BASE, digest: IMAGE, state: "ready" }]);

    // Reused: a second task goes straight to it; the runner saying it again keeps one row and one audit entry.
    const second = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    await accepted(peer, second);
    agentEvent(peer, { kind: "agent.ready", agent: "claude-code", version: CLAUDE_VERSION, digest: IMAGE, baseDigest: BASE });
    peer.send(status([opencode, claude("ready", IMAGE)]));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await images()).toHaveLength(1);
    expect(await test.db.auditEntry.count({ where: { organizationId: world.organizationId, action: "agent.prepared", entityId: runnerId } })).toBe(1);
    // A new base image is a new agent image: a row of its own.
    agentEvent(peer, { kind: "agent.ready", agent: "claude-code", version: CLAUDE_VERSION, digest: OTHER_IMAGE, baseDigest: OTHER_BASE });
    await waitFor("the second image", async () => (await images()).length === 2);
    expect((await images()).map((image) => [image.baseDigest, image.digest])).toEqual([
      [BASE, IMAGE],
      [OTHER_BASE, OTHER_IMAGE],
    ]);
    // On `host` there is no image: an install's `ready` keeps none.
    agentEvent(peer, { kind: "agent.ready", agent: "claude-code", version: CLAUDE_VERSION, digest: null, baseDigest: null });
    await waitFor("the install's ready", async () => (await claudeOn(runnerId))?.image === null);
    expect(await images()).toHaveLength(2);
  }, 120_000);

  it("F-018/c4: a minor-10 runner and a runner whose Claude Code is failed: unsupported are never chosen; a pool with no runner that can run it waits agent-missing; an OpenCode task is unchanged; F-018/c3: agent.failed keeps its reason", async () => {
    const [older, unsupported] = await poolWith(2);
    if (older === undefined || unsupported === undefined) {
      throw new Error("no runners");
    }
    const olderPeer = await connect(older, { minor: 10 });
    const unsupportedPeer = await connect(unsupported, { agents: [opencode, claude("available")] });
    await waitFor("the runner's agents", async () => (await claudeOn(unsupported))?.state === "available");
    // A minor-10 runner reports no agents: OpenCode only.
    expect(await agentsOf(older)).toEqual([]);

    // F-018/c3: the failure's reason is kept on the record, and a status that says `failed` keeps it.
    agentEvent(unsupportedPeer, { kind: "agent.failed", agent: "claude-code", version: CLAUDE_VERSION, reason: "unsupported", detail: "a managed Claude Code policy" });
    await waitFor("the failure", async () => (await claudeOn(unsupported))?.state === "failed");
    unsupportedPeer.send(status([opencode, claude("failed")]));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await claudeOn(unsupported)).toEqual({
      name: "claude-code",
      version: CLAUDE_VERSION,
      state: "failed",
      image: null,
      failure: { reason: "unsupported", detail: "a managed Claude Code policy" },
    });
    // Audited with its reason, never the runner's line.
    const failed = await test.db.auditEntry.findMany({ where: { organizationId: world.organizationId, action: "agent.prepare_failed", entityId: unsupported } });
    expect(failed.map((entry) => entry.data)).toEqual([{ agent: "claude-code", version: CLAUDE_VERSION, reason: "unsupported" }]);

    // Neither runner can run Claude Code: the task waits `agent-missing`, and is offered nowhere.
    const task = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    await waitFor("the task's wait", async () => JSON.stringify(await waitOf(task)) === JSON.stringify({ code: "agent-missing", agent: "Claude Code" }), 20_000);
    expect(await dispatchesOf(task)).toBe(0);

    // An OpenCode task runs as before, on either runner; the minor-11 one is told its agent.
    const openCodeTask = await seedQueuedTask(test.db, world, fixture.a.member, null);
    await waitFor("the OpenCode offer", async () => (await dispatchesOf(openCodeTask)) === 1);
    const command = await test.db.command.findFirstOrThrow({ where: { taskId: openCodeTask.taskId, kind: "dispatch" } });
    expect(command.body).toMatchObject({ agent: "opencode" });
    const offeredTo = command.runnerId === older ? olderPeer : unsupportedPeer;
    const offer = await nextOffer(offeredTo);
    // A minor-10 runner is sent no `agent`: the outbox encodes the offer down.
    expect("agent" in offer.body).toBe(command.runnerId !== older);
    answer(offeredTo, offer, "accepted");
    await waitFor("the OpenCode task's acceptance", async () => (await test.db.task.findUniqueOrThrow({ where: { id: openCodeTask.taskId } })).state === "preparing");
    expect(await dispatchesOf(task)).toBe(0);
  }, 120_000);

  it("F-018/c4: a runner that declines Claude Code without preparing it isn't offered it again until it connects again, and the task waits agent-missing", async () => {
    const [manual] = await poolWith(1);
    if (manual === undefined) {
      throw new Error("no runner");
    }
    const peer = await connect(manual, { agents: [opencode, claude("available")] });
    await waitFor("the runner's agents", async () => (await claudeOn(manual))?.state === "available");
    const task = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    // As the runner's supply does on `manual`: declined, with no preparation.
    answer(peer, await nextOffer(peer), "rejected", "agent-missing");
    await waitFor("the task's wait", async () => JSON.stringify(await waitOf(task)) === JSON.stringify({ code: "agent-missing", agent: "Claude Code" }));
    expect(await claudeOn(manual)).toMatchObject({ state: "available", declined: true });
    // No loop: no other offer, past the queue's sweep, and its status saying `available` changes nothing.
    peer.send(status([opencode, claude("available")]));
    await expect(peer.next("command", 6_000)).rejects.toThrow(/no command frame/);
    expect(await dispatchesOf(task)).toBe(1);

    // Connected again (its setting may have changed): it's offered the task once more.
    peer.close();
    await peer.closed;
    const again = await connect(manual, { agents: [opencode, claude("available")] });
    await waitFor("the decline cleared", async () => (await claudeOn(manual))?.declined === undefined);
    const offer = await nextOffer(again);
    expect(offer.body).toMatchObject({ taskId: task.taskId, agent: "claude-code" });
  }, 120_000);
});

describe("Claude Code's agent image on a box (F-018, ADR 0062)", () => {
  const SNAPSHOT = `sha256:${"e".repeat(64)}`;
  const kubernetesCaps: RunnerCapabilities = { isolation: "container", services: true, boxSizes: true, snapshots: "image", registry: "required", nodeWait: true };
  const dockerCaps: RunnerCapabilities = { isolation: "container", services: true, boxSizes: true, snapshots: "image", registry: "optional", nodeWait: false };

  /** The organization's registry, with a ready snapshot of the project pushed to it. */
  const withRegistry = async (): Promise<{ readonly registryId: string; readonly snapshotRef: string }> => {
    const registry = await test.db.registry.create({ data: { organizationId: world.organizationId, url: "registry.example.com", repositoryPrefix: "ostra", auth: "node" }, select: { id: true } });
    const environment = await test.db.environment.findUniqueOrThrow({ where: { projectId: world.projectId } });
    const snapshot = await test.db.snapshot.create({
      data: {
        organizationId: world.organizationId,
        projectId: world.projectId,
        environmentId: environment.id,
        reason: "environment-changed",
        state: "ready",
        registryId: registry.id,
        builder: "docker",
        digest: SNAPSHOT,
        imageRef: `registry.example.com/ostra/${world.projectId}:pushed`,
        pushedAt: new Date(),
        readyAt: new Date(),
      },
      select: { id: true },
    });
    return { registryId: registry.id, snapshotRef: `registry.example.com/ostra/${world.projectId}:${snapshot.id}` };
  };

  afterEach(async () => {
    await test.db.agentImage.deleteMany({ where: { organizationId: world.organizationId } });
    await test.db.snapshot.deleteMany({ where: { organizationId: world.organizationId } });
    await test.db.registry.deleteMany({ where: { organizationId: world.organizationId } });
  });

  it("F-018/c3: on kubernetes a Claude Code task's box starts from the agent image the runner pushed to the organization's registry, by digest, never the project's snapshot; one the registry has no row for waits", async () => {
    const { registryId, snapshotRef } = await withRegistry();
    const [runnerId] = await poolWith(1);
    if (runnerId === undefined) {
      throw new Error("no runner");
    }
    // Ready with an image the registry has no row for: the task waits, and nothing is offered.
    const peer = await connect(runnerId, { executor: "kubernetes", capabilities: kubernetesCaps, agents: [opencode, claude("ready", OTHER_IMAGE)] });
    await waitFor("the runner's agents", async () => (await claudeOn(runnerId))?.state === "ready");
    const task = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    await waitFor("the task's wait", async () => JSON.stringify(await waitOf(task)) === JSON.stringify({ code: "agent-missing", agent: "Claude Code" }));
    expect(await dispatchesOf(task)).toBe(0);

    // The runner built its image and pushed it: ready, by its digest, on the base it was built from.
    agentEvent(peer, { kind: "agent.ready", agent: "claude-code", version: CLAUDE_VERSION, digest: IMAGE, baseDigest: BASE });
    const ref = `registry.example.com/ostra/ostra-agent-claude-code:${CLAUDE_VERSION}-${"b".repeat(12)}`;
    const offer = await nextOffer(peer);
    expect(await test.db.agentImage.findFirstOrThrow({ where: { registryId } })).toMatchObject({ runnerId: null, imageRef: ref, baseDigest: BASE, digest: IMAGE, state: "ready" });
    expect(offer.body).toMatchObject({ taskId: task.taskId, agent: "claude-code", box: { image: { ref, digest: IMAGE } } });
    answer(peer, offer, "accepted");
    // The lease's box names it, so the pull credential follows it.
    expect(await test.db.box.findFirstOrThrow({ where: { taskId: task.taskId, state: { not: "failed" } } })).toMatchObject({ imageRef: ref, imageDigest: IMAGE });

    // An OpenCode task on the same runner starts from the project's snapshot, as before.
    const openTask = await seedQueuedTask(test.db, world, fixture.a.member, null);
    const openOffer = await nextOffer(peer);
    expect(openOffer.body).toMatchObject({ taskId: openTask.taskId, box: { image: { ref: snapshotRef, digest: SNAPSHOT } } });
    answer(peer, openOffer, "accepted");
  }, 120_000);

  it("F-018/c3: on docker a Claude Code task's box starts from the runner's own agent image: core names no registry image, not even the project's snapshot", async () => {
    const { snapshotRef } = await withRegistry();
    const [runnerId] = await poolWith(1);
    if (runnerId === undefined) {
      throw new Error("no runner");
    }
    const peer = await connect(runnerId, { executor: "docker", capabilities: dockerCaps, agents: [opencode, claude("ready", IMAGE)] });
    await waitFor("the runner's agents", async () => (await claudeOn(runnerId))?.state === "ready");
    const task = await seedQueuedTask(test.db, claudeWorld, fixture.a.member, null);
    const offer = await nextOffer(peer);
    expect(offer.body).toMatchObject({ taskId: task.taskId, agent: "claude-code" });
    expect(offer.body.box?.image ?? null).toBeNull();
    answer(peer, offer, "accepted");
    expect(await test.db.box.findFirstOrThrow({ where: { taskId: task.taskId } })).toMatchObject({ imageRef: null, imageDigest: null });

    const openTask = await seedQueuedTask(test.db, world, fixture.a.member, null);
    const openOffer = await nextOffer(peer);
    expect(openOffer.body).toMatchObject({ taskId: openTask.taskId, box: { image: { ref: snapshotRef, digest: SNAPSHOT } } });
    answer(peer, openOffer, "accepted");
  }, 120_000);
});
