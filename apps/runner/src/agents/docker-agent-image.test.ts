import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDockerBoxes, createEngine } from "@ostra/adapter-executor-docker";
import type { DockerSnapshots, SnapshotBuilder } from "@ostra/adapter-executor-docker";
import { startFakeEngine } from "@ostra/adapter-executor-docker/testing";
import type { FakeEngine } from "@ostra/adapter-executor-docker/testing";
import { CLAUDE_CODE_INSTALL } from "@ostra/adapter-claude-code";
import { agentImageLines, ok, silentLogger } from "@ostra/adapter-sdk";
import type { BuildSnapshotInput } from "@ostra/adapter-sdk";
import { boxIdSchema, imageDigestSchema, projectIdSchema, repoIdSchema, sessionIdSchema, sha256HexSchema, snapshotCredentialsSchema, snapshotIdSchema } from "@ostra/protocol";
import type { CommandKind, CommandOf, TaskEvent, TaskSpec } from "@ostra/protocol";
import { makeCommand } from "../testing/fake-gateway.ts";
import { taskSpecFixture } from "@ostra/protocol/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBoxDispatcher } from "../box-dispatcher.ts";
import { createAgentSupply } from "./agent-supply.ts";
import { agentImageTag, dockerAgentImageSource } from "./docker-agent-image.ts";
import type { DockerAgentImageSettings } from "./docker-agent-image.ts";
import { CLAUDE_CODE_TERMS, openCodeSource } from "./sources.ts";

// Ticket 06 (F-018/c3): Claude Code's agent image on a `docker` runner, against the fake Engine and
// a fake BuildKit that leaves the image the Dockerfile names, as a build would. The real build
// waits for the launch-gate Proof run's Linux job.

let root = "";
let engine: FakeEngine | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "ostra-agent-image-"));
  engine = await startFakeEngine();
});

afterEach(async () => {
  await engine?.close();
  engine = undefined;
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const BASE = "ostra/base:test";
const REGISTRY = "https://npm.example.test/";

type Build = { readonly dockerfile: string; readonly contextFiles: readonly string[]; readonly tag: string; readonly buildArgs: Readonly<Record<string, string>> | undefined };

/** A fake BuildKit: it keeps what it was given and leaves the image, unless `output` says the check failed. */
const fakeBuilder = (fake: FakeEngine, builds: Build[], output: { readonly exitCode: number; readonly text: string } = { exitCode: 0, text: "" }): SnapshotBuilder =>
  async (input) => {
    builds.push({ dockerfile: await readFile(input.dockerfile, "utf8"), contextFiles: await readdir(input.contextDir), tag: input.tag, buildArgs: input.buildArgs });
    if (output.text !== "") input.onOutput("stderr", output.text);
    if (output.exitCode === 0) fake.addImage({ tag: input.tag, labels: { "dev.ostra.agent": "claude-code" }, archive: Buffer.from(input.tag) });
    return { exitCode: output.exitCode };
  };

const fakeEngine = (): FakeEngine => {
  if (engine === undefined) throw new Error("no engine");
  return engine;
};

const settingsOf = (builder: SnapshotBuilder, overrides: Partial<DockerAgentImageSettings> = {}): DockerAgentImageSettings => ({
  engine: createEngine(fakeEngine().address),
  builder,
  workDir: root,
  baseImage: BASE,
  registry: REGISTRY,
  logger: silentLogger,
  ...overrides,
});

const claudeCodeImage = (settings: DockerAgentImageSettings) => dockerAgentImageSource("claude-code", "Claude Code", CLAUDE_CODE_INSTALL, CLAUDE_CODE_TERMS, settings);

/** A command of `kind`, as the gateway sends it. */
const commandOf = <K extends CommandKind>(kind: K, seq: number, body: unknown): CommandOf<K> => {
  const command = makeCommand({ seq, id: `${kind}-${String(seq)}`, notAfter: Date.now() + 60_000, kind, body });
  const isKind = (value: typeof command): value is CommandOf<K> => value.kind === kind;
  if (!isKind(command)) throw new Error(`not a ${kind}`);
  return command;
};

const waitFor = (check: () => boolean, what: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const deadline = Date.now() + 20_000;
    const poll = (): void => {
      if (check()) resolve();
      else if (Date.now() > deadline) reject(new Error(`timed out: ${what}`));
      else setTimeout(poll, 20);
    };
    poll();
  });

describe("Claude Code's agent image on docker (F-018)", () => {
  it("F-018/c3: the agent image's Dockerfile holds only constants and the base digest, builds with the fake BuildKit, and is found again, not built again", async () => {
    const fake = fakeEngine();
    const base = fake.addImage({ tag: BASE, labels: {}, archive: Buffer.from("the base image") });
    const builds: Build[] = [];
    const source = claudeCodeImage(settingsOf(fakeBuilder(fake, builds)));
    expect(await source.find()).toBeNull();

    const prepared = await source.prepare?.();
    const tag = agentImageTag("claude-code", "0.116.0", base.id);
    const made = [...fake.images.values()].find((image) => image.tags.includes(tag));
    expect(made).toBeDefined();
    // Ticket 10: a project's snapshot of Claude Code's tasks is built from this image, by its tag here.
    const onImage = { from: tag, lines: [], buildArgs: {} };
    expect(prepared).toEqual({ ok: true, digest: made?.id, baseDigest: base.id, sizeBytes: null, fresh: true, snapshotBase: onImage });
    expect(tag).toBe(`ostra-agent-claude-code:0.116.0-${base.id.slice(7, 19)}`);

    // The Dockerfile: the base by its digest, the adapter's constant lines, and the pinned binary's check. No context.
    expect(builds).toHaveLength(1);
    const [build] = builds;
    const lines = agentImageLines("claude-code", CLAUDE_CODE_INSTALL, base.id);
    expect(lines.ok).toBe(true);
    if (!lines.ok || build === undefined) return;
    const binary = `/opt/ostra/agents/claude-code/0.116.0/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`;
    expect(build.dockerfile).toBe(
      [`FROM ${BASE}`, ...lines.value, `RUN printf '%s  %s\\n' '${CLAUDE_CODE_INSTALL.sha256ByPlatform["linux-x64"] ?? ""}' '${binary}' | sha256sum -c -`, ""].join("\n"),
    );
    expect(build.dockerfile).toContain(base.id);
    expect(build.contextFiles).toEqual([]);
    expect(build.buildArgs).toEqual({ OSTRA_NPM_REGISTRY: REGISTRY });
    expect(await readdir(path.join(root, "agent-images"))).toEqual([]);

    // A second runner start finds it; a second preparation builds nothing.
    const again = claudeCodeImage(settingsOf(fakeBuilder(fake, builds)));
    expect(await again.find()).toEqual({ ok: true, digest: made?.id, baseDigest: base.id, sizeBytes: null, fresh: false, snapshotBase: onImage });
    expect(await again.prepare?.()).toEqual({ ok: true, digest: made?.id, baseDigest: base.id, sizeBytes: null, fresh: false, snapshotBase: onImage });
    expect(builds).toHaveLength(1);
  });

  it("F-018/c3: a build whose binary check fails reports failed: checksum, and any other failed build failed: build", async () => {
    const fake = fakeEngine();
    fake.addImage({ tag: BASE, labels: {}, archive: Buffer.from("the base image") });
    const mismatch = claudeCodeImage(settingsOf(fakeBuilder(fake, [], { exitCode: 1, text: "/opt/ostra/agents/claude-code/0.116.0/node_modules/x/claude: FAILED\nsha256sum: WARNING: 1 computed checksum did NOT match\n" })));
    expect(await mismatch.prepare?.()).toEqual({ ok: false, reason: "checksum", detail: "Claude Code's binary in the agent image doesn't match its pinned SHA-256" });
    const broken = claudeCodeImage(settingsOf(fakeBuilder(fake, [], { exitCode: 1, text: "npm ERR! code E404\n" })));
    expect(await broken.prepare?.()).toEqual({ ok: false, reason: "build", detail: "the agent image's build exited with code 1" });
    const noBase = claudeCodeImage(settingsOf(fakeBuilder(fake, []), { baseImage: "ostra/no-such-base:test" }));
    expect(await noBase.prepare?.()).toEqual({ ok: false, reason: "build", detail: "the base image isn't on this Docker Engine: pull or build it first" });
  });

  it("F-018/c3: OSTRA_AGENT_IMAGE_CLAUDE_CODE with a wrong binary is refused, checked in a throwaway container with no network; the right one is ready; a missing one is a registry failure", async () => {
    const fake = fakeEngine();
    const given = fake.addImage({ tag: "registry.example.test/agents/claude-code:mine", labels: {}, archive: Buffer.from("a given agent image") });
    const builds: Build[] = [];
    fake.exec = () => ({ exitCode: 1, output: "claude: FAILED" });
    const wrong = claudeCodeImage(settingsOf(fakeBuilder(fake, builds), { givenImage: "registry.example.test/agents/claude-code:mine" }));
    expect(await wrong.find()).toEqual({ ok: false, reason: "checksum", detail: "the agent image's Claude Code binary doesn't match its pinned SHA-256" });
    const [check] = fake.execs;
    expect(check?.cmd).toEqual([
      "sh",
      "-c",
      `printf '%s  %s\\n' '${CLAUDE_CODE_INSTALL.sha256ByPlatform["linux-x64"] ?? ""}' '/opt/ostra/agents/claude-code/0.116.0/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude' | sha256sum -c -`,
    ]);
    const checker = [...fake.containers.values()].find((container) => container.name === check?.container);
    expect(checker).toBeUndefined();
    expect(fake.calls.some((call) => call.startsWith("DELETE /containers/"))).toBe(true);
    expect(builds).toEqual([]);

    fake.exec = () => ({ exitCode: 0, output: "claude: OK" });
    const right = claudeCodeImage(settingsOf(fakeBuilder(fake, builds), { givenImage: "registry.example.test/agents/claude-code:mine" }));
    // A given image is its own base: core keys its AgentImage by it.
    expect(await right.find()).toEqual({
      ok: true,
      digest: given.id,
      baseDigest: given.id,
      sizeBytes: null,
      fresh: false,
      snapshotBase: { from: "registry.example.test/agents/claude-code:mine", lines: [], buildArgs: {} },
    });

    const missing = claudeCodeImage(settingsOf(fakeBuilder(fake, builds), { givenImage: "registry.example.test/agents/claude-code:gone" }));
    expect(await missing.prepare?.()).toEqual({
      ok: false,
      reason: "registry",
      detail: "the agent image registry.example.test/agents/claude-code:gone isn't on this Docker Engine: pull it first",
    });
    expect(builds).toEqual([]);
  });

  it("F-018/c3: two Claude Code tasks' boxes start from the one agent image, in the base image's place, and nothing is built or downloaded when a box starts", async () => {
    const fake = fakeEngine();
    fake.addImage({ tag: BASE, labels: {}, archive: Buffer.from("the base image") });
    const builds: Build[] = [];
    const supply = createAgentSupply({
      sources: [openCodeSource(), claudeCodeImage(settingsOf(fakeBuilder(fake, builds)))],
      mode: "manual",
      report: () => undefined,
      statusChanged: () => undefined,
      say: () => undefined,
      logger: silentLogger,
    });
    await supply.start();
    const prepared = await supply.prepare("claude-code");
    expect(prepared.ok).toBe(true);
    const digest = supply.imageOf("claude-code");
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const spec: TaskSpec = { ...taskSpecFixture, agent: { ...taskSpecFixture.agent, adapter: "claude-code" } };
    const dispatcher = createBoxDispatcher({
      boxes: createDockerBoxes(createEngine(fake.address), { images: { base: BASE, runner: "ostra/runner:test" } }),
      link: { fetchSpec: () => Promise.resolve({ ok: true, value: spec }), statusChanged: () => undefined },
      taskToken: () => Promise.resolve({ ok: true, value: "task-token" }),
      dataDir: root,
      serverUrl: "http://ostra-server:8787",
      capacity: 2,
      labels: [],
      logger: silentLogger,
      tokenAccess: { kind: "group", gid: 4242 },
      agentSupply: supply,
    });
    for (const [seq, box] of [
      [1, "box-claude-one"],
      [2, "box-claude-two"],
    ] as const) {
      const dispatch = commandOf("dispatch", seq, { taskId: spec.taskId, sessionId: sessionIdSchema.parse(`session-${box}`), boxId: boxIdSchema.parse(box), leaseEpoch: spec.leaseEpoch, agent: "claude-code" });
      expect(await dispatcher.handlers.dispatch(dispatch)).toEqual({ result: "accepted" });
    }
    await waitFor(() => [...fake.containers.values()].filter((container) => container.status === "running").length >= 4, "both boxes running");
    const images = [...fake.containers.values()].map((container) => container.body["Image"]);
    expect(images.filter((image) => image === digest)).toHaveLength(2);
    expect(images).not.toContain(BASE);
    expect(builds).toHaveLength(1);
    expect(fake.pulls).toEqual([]);
    for (const container of fake.containers.values()) container.status = "exited";
    await Promise.all(dispatcher.boxes());
  }, 30_000);

  it("F-018/c3: a Claude Code task on a docker runner with no agent image is declined agent-missing, and no box is made", async () => {
    const fake = fakeEngine();
    const supply = createAgentSupply({
      sources: [openCodeSource(), claudeCodeImage(settingsOf(fakeBuilder(fake, [])))],
      mode: "manual",
      report: () => undefined,
      statusChanged: () => undefined,
      say: () => undefined,
      logger: silentLogger,
    });
    await supply.start();
    const dispatcher = createBoxDispatcher({
      boxes: createDockerBoxes(createEngine(fake.address), { images: { base: BASE, runner: "ostra/runner:test" } }),
      link: { fetchSpec: () => Promise.resolve({ ok: true, value: taskSpecFixture }), statusChanged: () => undefined },
      taskToken: () => Promise.resolve({ ok: true, value: "task-token" }),
      dataDir: root,
      serverUrl: "http://ostra-server:8787",
      capacity: 2,
      labels: [],
      logger: silentLogger,
      tokenAccess: { kind: "group", gid: 4242 },
      agentSupply: supply,
    });
    const dispatch = commandOf("dispatch", 1, { taskId: taskSpecFixture.taskId, sessionId: sessionIdSchema.parse("session-no-image"), boxId: boxIdSchema.parse("box-no-image"), leaseEpoch: taskSpecFixture.leaseEpoch, agent: "claude-code" });
    expect(await dispatcher.handlers.dispatch(dispatch)).toEqual({ result: "rejected", reason: "agent-missing" });
    expect(fake.containers.size).toBe(0);
    expect(supply.agents().map((agent) => [agent.name, agent.state])).toEqual([
      ["opencode", "ready"],
      ["claude-code", "available"],
    ]);
  });
});

describe("a project's snapshot of Claude Code's tasks on docker (ticket 10, F-018)", () => {
  const snapshotId = snapshotIdSchema.parse("0196f1a0-snapshot-claude-code");
  const SNAPSHOT_DIGEST = imageDigestSchema.parse(`sha256:${"5".repeat(64)}`);
  const credentials = snapshotCredentialsSchema.parse({ snapshotId, repos: [], secrets: [] });

  const buildOn = (seq: number, agent: { readonly name: string; readonly version: string } | undefined) =>
    commandOf("snapshot-build", seq, {
      snapshotId,
      projectId: projectIdSchema.parse(taskSpecFixture.projectId),
      environment: {
        baseImage: "ghcr.io/acme/project-base:1",
        setupScript: "pnpm install\n",
        repos: [
          {
            repoId: repoIdSchema.parse("repo-web"),
            fullName: "ostra-test/test1",
            cloneUrl: "https://github.com/ostra-test/test1.git",
            defaultBranch: "main",
            checkoutDir: "test1",
            variables: [],
            files: [],
            envFile: ".env",
            setupSecrets: { variables: [], files: [] },
          },
        ],
        inputsHash: sha256HexSchema.parse("e".repeat(64)),
      },
      ...(agent === undefined ? {} : { agent }),
    });

  it("F-018/c3: the snapshot of Claude Code's tasks is built on this runner's Claude Code image, at the version core planned; a version not ready here fails without building, and a Claude Code box starts from the snapshot", async () => {
    const fake = fakeEngine();
    const base = fake.addImage({ tag: BASE, labels: {}, archive: Buffer.from("the base image") });
    const supply = createAgentSupply({
      sources: [openCodeSource(), claudeCodeImage(settingsOf(fakeBuilder(fake, [])))],
      mode: "manual",
      report: () => undefined,
      statusChanged: () => undefined,
      say: () => undefined,
      logger: silentLogger,
    });
    await supply.start();
    expect((await supply.prepare("claude-code")).ok).toBe(true);
    const agentImage = supply.imageOf("claude-code");
    // The executor's build, as the runner hands it over: what it was given, and the image it leaves.
    const builds: Omit<BuildSnapshotInput, "onOutput" | "signal">[] = [];
    const snapshots: DockerSnapshots = {
      hasSnapshot: (id) => Promise.resolve(ok(id === snapshotId ? { imageRef: "ostra-snapshot/project:claude-code", imageDigest: SNAPSHOT_DIGEST } : null)),
      buildSnapshot: (input) => {
        builds.push({ snapshotId: input.snapshotId, projectId: input.projectId, environment: input.environment, credentials: input.credentials, ...(input.agent === undefined ? {} : { agent: input.agent }) });
        return Promise.resolve(ok({ outcome: "built", imageRef: "ostra-snapshot/project:claude-code", imageDigest: SNAPSHOT_DIGEST, durationMs: 900 }));
      },
    };
    const events: TaskEvent[] = [];
    const spec: TaskSpec = {
      ...taskSpecFixture,
      agent: { ...taskSpecFixture.agent, adapter: "claude-code" },
      snapshot: { kind: "image", snapshotId, imageRef: "ostra-snapshot/project:claude-code", digest: SNAPSHOT_DIGEST },
    };
    const dispatcher = createBoxDispatcher({
      boxes: createDockerBoxes(createEngine(fake.address), { images: { base: BASE, runner: "ostra/runner:test" } }),
      link: { fetchSpec: () => Promise.resolve({ ok: true, value: spec }), statusChanged: () => undefined },
      taskToken: () => Promise.resolve({ ok: true, value: "task-token" }),
      dataDir: root,
      serverUrl: "http://ostra-server:8787",
      capacity: 2,
      labels: [],
      logger: silentLogger,
      tokenAccess: { kind: "group", gid: 4242 },
      agentSupply: supply,
      snapshots,
      snapshotCredentials: () => Promise.resolve({ ok: true, value: credentials }),
      reportRunnerEvent: (event) => events.push(event),
    });

    // At the version this runner has ready: built FROM its agent image, by its tag here, with no lines of its own.
    expect(await dispatcher.handlers["snapshot-build"](buildOn(1, { name: "claude-code", version: "0.116.0" }))).toEqual({ result: "accepted" });
    await dispatcher.builds();
    expect(builds).toHaveLength(1);
    expect(builds[0]?.agent).toEqual({ from: agentImageTag("claude-code", "0.116.0", base.id), lines: [], buildArgs: {} });
    expect(events).toEqual([{ kind: "snapshot.built", snapshotId, imageDigest: SNAPSHOT_DIGEST, durationMs: 900 }]);

    // Another version (the runner's pins moved since core planned it): nothing is built, and core hears why.
    expect(await dispatcher.handlers["snapshot-build"](buildOn(2, { name: "claude-code", version: "0.115.0" }))).toEqual({ result: "accepted" });
    await dispatcher.builds();
    expect(builds).toHaveLength(1);
    expect(events.at(-1)).toEqual({
      kind: "snapshot.failed",
      snapshotId,
      reason: "build-failed",
      detail: "This runner has no image of claude-code 0.115.0 ready, so it couldn't build the snapshot on it.",
    });

    // OpenCode's snapshot (no agent) is on the environment's base image, as before.
    expect(await dispatcher.handlers["snapshot-build"](buildOn(3, undefined))).toEqual({ result: "accepted" });
    await dispatcher.builds();
    expect(builds).toHaveLength(2);
    expect(builds[1] !== undefined && "agent" in builds[1]).toBe(false);

    // A Claude Code box whose spec names that snapshot starts from it, not from the bare agent image.
    const dispatch = commandOf("dispatch", 4, { taskId: spec.taskId, sessionId: sessionIdSchema.parse("session-claude-snapshot"), boxId: boxIdSchema.parse("box-claude-snapshot"), leaseEpoch: spec.leaseEpoch, agent: "claude-code" });
    expect(await dispatcher.handlers.dispatch(dispatch)).toEqual({ result: "accepted" });
    await waitFor(() => [...fake.containers.values()].filter((container) => container.status === "running").length >= 2, "the box running");
    const images = [...fake.containers.values()].map((container) => container.body["Image"]);
    expect(images).toContain(SNAPSHOT_DIGEST);
    expect(images).not.toContain(agentImage);
    for (const container of fake.containers.values()) container.status = "exited";
    await Promise.all(dispatcher.boxes());
  }, 30_000);
});
