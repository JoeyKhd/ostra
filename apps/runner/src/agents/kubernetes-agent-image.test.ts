import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEgressPolicy, KubernetesExecutor, resolveImageDigest } from "@ostra/adapter-executor-kubernetes";
import type { BuildImageInput, ImageBuildResult, ImageDigestResult } from "@ostra/adapter-executor-kubernetes";
import { startFakeCluster } from "@ostra/adapter-executor-kubernetes/testing";
import { CLAUDE_CODE_INSTALL } from "@ostra/adapter-claude-code";
import { adapterError, agentImageLines, defaultAdapterContext, ok, silentLogger } from "@ostra/adapter-sdk";
import type { AdapterResult } from "@ostra/adapter-sdk";
import { startFakeOciRegistry } from "@ostra/adapter-sdk/testing/net";
import type { AgentImagePushRequest } from "@ostra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentImageTarget } from "../task-host/server-link.ts";
import { agentImageBuildName, kubernetesAgentImageSource } from "./kubernetes-agent-image.ts";
import type { KubernetesAgentImageSettings } from "./kubernetes-agent-image.ts";
import { CLAUDE_CODE_TERMS } from "./sources.ts";

// Claude Code's agent image on a `kubernetes` runner (F-018/c3, ADR 0062): the same Dockerfile as
// on `docker`, built by the executor's build pod with rootless BuildKit and pushed to the
// organization's registry with core's one-build push credential, or found there by digest. Against
// fakes of core's answer and the build first, then through the real executor on the fake cluster's
// process mode (its build steps, a stand-in BuildKit) and the fake registry. Rootless BuildKit
// itself, on kind, waits for the launch-gate Proof run.

const BASE = "ghcr.io/ostra/base:1.0.0";
const BASE_DIGEST = `sha256:${"b".repeat(64)}`;
const IMAGE = `sha256:${"a".repeat(64)}`;
const REF = "registry.example.com/ostra/ostra-agent-claude-code:0.116.0-bbbbbbbbbbbb";
const NPM = "https://npm.example.test/";
const PUSH = { registry: "registry.example.com", username: "pusher", token: "push-token-agent-image", expiresAt: Date.now() + 900_000 };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Built = Omit<BuildImageInput, "onOutput" | "signal">;

/** The executor's build, faked: it keeps what it was given, says `output`, and answers `result`. */
const fakeBuild =
  (builds: Built[], result: AdapterResult<ImageBuildResult> = ok({ outcome: "built", digest: IMAGE, durationMs: 1 }), output = "") =>
  (input: BuildImageInput): Promise<AdapterResult<ImageBuildResult>> => {
    builds.push({ name: input.name, dockerfile: input.dockerfile, buildArgs: input.buildArgs, push: input.push });
    if (output !== "") input.onOutput("stdout", output);
    return Promise.resolve(result);
  };

/** Core's answer, faked: what it was asked, and `answer`. */
const fakeTarget =
  (asked: AgentImagePushRequest[], answer: AgentImageTarget) =>
  (request: AgentImagePushRequest): Promise<AgentImageTarget> => {
    asked.push(request);
    return Promise.resolve(answer);
  };

const resolved = (digest: string) => (): Promise<ImageDigestResult> => Promise.resolve({ ok: true, digest });

const claudeCodeImage = (settings: Partial<KubernetesAgentImageSettings> & Pick<KubernetesAgentImageSettings, "build" | "target">) =>
  kubernetesAgentImageSource("claude-code", "Claude Code", CLAUDE_CODE_INSTALL, CLAUDE_CODE_TERMS, {
    resolveBase: resolved(BASE_DIGEST),
    baseImage: BASE,
    registry: NPM,
    logger: silentLogger,
    ...settings,
  });

const pushAnswer: AgentImageTarget = { ok: true, value: { state: "push", ref: REF, credential: PUSH } };

describe("Claude Code's agent image on kubernetes (F-018)", () => {
  it("F-018/c3: not in the registry yet, it's built from the docker runner's Dockerfile with the build pod's own architecture checked, and pushed where core says with its one-build credential", async () => {
    const builds: Built[] = [];
    const asked: AgentImagePushRequest[] = [];
    const source = claudeCodeImage({ build: fakeBuild(builds), target: fakeTarget(asked, pushAnswer) });
    // Not there before a preparation: nothing is built at start.
    expect(await source.find()).toBeNull();
    expect(builds).toEqual([]);

    const prepared = await source.prepare?.();
    expect(prepared).toMatchObject({ ok: true, digest: IMAGE, baseDigest: BASE_DIGEST, sizeBytes: null, fresh: true });
    expect(asked).toEqual([
      { agent: "claude-code", version: "0.116.0", baseDigest: BASE_DIGEST },
      { agent: "claude-code", version: "0.116.0", baseDigest: BASE_DIGEST },
    ]);
    const [build] = builds;
    const lines = agentImageLines("claude-code", CLAUDE_CODE_INSTALL, BASE_DIGEST);
    if (build === undefined || !lines.ok) throw new Error("no build");
    expect(build.name).toBe("claude-code-0-116-0-bbbbbbbbbbbb");
    expect(build.push).toEqual({ ref: REF, credential: PUSH });
    expect(build.buildArgs).toEqual({ OSTRA_NPM_REGISTRY: NPM });
    // The base by its digest, the adapter's constant lines, and the check of the node's own pinned binary.
    const binary = (platform: "linux-x64" | "linux-arm64") =>
      `/opt/ostra/agents/claude-code/0.116.0/node_modules/@anthropic-ai/claude-agent-sdk-${platform}/claude`;
    const x64 = CLAUDE_CODE_INSTALL.sha256ByPlatform["linux-x64"] ?? "";
    const arm64 = CLAUDE_CODE_INSTALL.sha256ByPlatform["linux-arm64"] ?? "";
    expect(build.dockerfile).toBe(
      [
        `FROM ${BASE}@${BASE_DIGEST}`,
        ...lines.value,
        `RUN case "$(uname -m)" in x86_64) l='${x64}  ${binary("linux-x64")}' ;; aarch64) l='${arm64}  ${binary("linux-arm64")}' ;; *) echo "no pinned build for $(uname -m)" >&2; exit 1 ;; esac; printf '%s\\n' "$l" | sha256sum -c -`,
        "",
      ].join("\n"),
    );
    // Ticket 10: a project's snapshot of Claude Code's tasks starts from the same base by digest and
    // the same lines (the build pod pulls with no registry credential, so not from the image itself).
    expect(prepared).toEqual({
      ok: true,
      digest: IMAGE,
      baseDigest: BASE_DIGEST,
      sizeBytes: null,
      fresh: true,
      snapshotBase: { from: `${BASE}@${BASE_DIGEST}`, lines: build.dockerfile.split("\n").slice(1, -1), buildArgs: { OSTRA_NPM_REGISTRY: NPM } },
    });
    // A build's name is a short DNS label whatever the version says.
    expect(agentImageBuildName("claude-code", "10.200.3000-rc.1+build.7", BASE_DIGEST)).toMatch(/^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/);
  });

  it("F-018/c3: an image the registry holds already is found by its digest at start, and nothing is built", async () => {
    const builds: Built[] = [];
    const ready: AgentImageTarget = { ok: true, value: { state: "ready", ref: REF, digest: IMAGE } };
    const source = claudeCodeImage({ build: fakeBuild(builds), target: fakeTarget([], ready) });
    expect(await source.find()).toMatchObject({ ok: true, digest: IMAGE, baseDigest: BASE_DIGEST, sizeBytes: null, fresh: false, snapshotBase: { from: `${BASE}@${BASE_DIGEST}` } });
    expect(await source.prepare?.()).toMatchObject({ ok: true, digest: IMAGE, baseDigest: BASE_DIGEST, sizeBytes: null, fresh: false, snapshotBase: { from: `${BASE}@${BASE_DIGEST}` } });
    expect(builds).toEqual([]);
  });

  it("F-018/c3: no registry, a personal runner core gives no push, a failed check, a failed build and an unknown base digest each say why, and push nothing", async () => {
    const builds: Built[] = [];
    const noRegistry = claudeCodeImage({ build: fakeBuild(builds), target: fakeTarget([], { ok: false, refusal: "no-registry", message: "no registry" }) });
    const refused = await noRegistry.find();
    expect(refused).toMatchObject({ ok: false, reason: "registry" });
    expect(refused?.ok === false ? refused.detail : "").toContain("Settings › Registry");
    const personal = claudeCodeImage({
      build: fakeBuild(builds),
      target: fakeTarget([], { ok: false, refusal: "not-a-builder", message: "only a pool runner on kubernetes builds an agent's image into the organization's registry" }),
    });
    expect(await personal.prepare?.()).toEqual({ ok: false, reason: "unsupported", detail: "only a pool runner on kubernetes builds an agent's image into the organization's registry" });
    // Core unreachable at start: not there yet, rather than failed.
    expect(await claudeCodeImage({ build: fakeBuild(builds), target: fakeTarget([], { ok: false, refusal: "unavailable", message: "offline" }) }).find()).toBeNull();
    expect(builds).toEqual([]);

    const mismatch = claudeCodeImage({
      build: fakeBuild(builds, ok({ outcome: "failed", detail: "the image build failed (exit 1)" }), "/opt/ostra/agents/claude-code/0.116.0/node_modules/x/claude: FAILED\nsha256sum: WARNING: 1 computed checksum did NOT match\n"),
      target: fakeTarget([], pushAnswer),
    });
    expect(await mismatch.prepare?.()).toEqual({ ok: false, reason: "checksum", detail: "Claude Code's binary in the agent image doesn't match its pinned SHA-256" });
    const broken = claudeCodeImage({ build: fakeBuild(builds, ok({ outcome: "failed", detail: "the image build failed (exit 2)" })), target: fakeTarget([], pushAnswer) });
    expect(await broken.prepare?.()).toEqual({ ok: false, reason: "build", detail: "the image build failed (exit 2)" });
    const noPolicy = claudeCodeImage({ build: fakeBuild(builds, adapterError("unavailable", "no NetworkPolicy restricting the egress of its agent image builds")), target: fakeTarget([], pushAnswer) });
    expect(await noPolicy.prepare?.()).toMatchObject({ ok: false, reason: "build" });

    const unknownBase = claudeCodeImage({
      build: fakeBuild(builds),
      target: fakeTarget([], pushAnswer),
      resolveBase: () => Promise.resolve({ ok: false, status: 401, message: "the registry answered 401 for the image's manifest" }),
    });
    expect(await unknownBase.find()).toBeNull();
    const why = await unknownBase.prepare?.();
    expect(why).toMatchObject({ ok: false, reason: "build" });
    expect(why?.ok === false ? why.detail : "").toContain("OSTRA_BOX_BASE_IMAGE");
    expect(builds).toHaveLength(3);
  });

  it("F-018/c3: through the executor on the fake cluster: the base's digest from its registry, the build pod in the build namespace, the push with core's credential; the registry holds the image under core's name, by the digest reported", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ostra-k8s-agent-image-"));
    cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const registry = await startFakeOciRegistry();
    cleanups.push(() => registry.close());
    const cluster = await startFakeCluster({
      namespaces: ["ostra-boxes"],
      processMode: {
        root: path.join(root, "pods"),
        commands: {
          ostra: [process.execPath, fileURLToPath(new URL("../../../../packages/adapters/adapter-executor-kubernetes/src/build-main.ts", import.meta.url))],
          "buildctl-daemonless.sh": [process.execPath, fileURLToPath(new URL("../../../../packages/adapters/adapter-executor-kubernetes/src/testing/fake-buildkit.ts", import.meta.url))],
        },
        log: () => undefined,
      },
    });
    cleanups.push(() => cluster.close());
    await cluster.createNamespace("ostra-boxes-builds");
    await cluster.applyPolicy("ostra-boxes-builds", buildEgressPolicy({ namespace: "ostra-boxes-builds", registry: { addresses: ["127.0.0.1"], port: 443 }, packageHosts: [], codeHosts: [] }));
    const base = `${registry.host}/${registry.seeded.name}:${registry.seeded.tag}`;
    const executor = new KubernetesExecutor(
      { kube: cluster.kube, namespace: "ostra-boxes", images: { runner: "ghcr.io/ostra/runner:1.0.0", base }, serverUrl: "https://ostra.example", pollMs: 50 },
      defaultAdapterContext,
    );
    const ref = `${registry.host}/ostra/ostra-agent-claude-code:0.116.0-${registry.seeded.digest.slice(7, 19)}`;
    const asked: AgentImagePushRequest[] = [];
    const source = claudeCodeImage({
      baseImage: base,
      // The fake registry wants a credential to read; a public base answers anonymous.
      resolveBase: (image) => resolveImageDigest(image, { username: registry.pull.username, token: registry.pull.password }),
      build: (input) => executor.buildImage(input),
      target: fakeTarget(asked, { ok: true, value: { state: "push", ref, credential: { ...PUSH, registry: registry.host, username: registry.push.username, token: registry.push.password } } }),
    });
    const prepared = await source.prepare?.();
    const held = registry.manifest("ostra/ostra-agent-claude-code", `0.116.0-${registry.seeded.digest.slice(7, 19)}`);
    expect(held).toBeDefined();
    expect(prepared).toMatchObject({ ok: true, digest: held?.digest, baseDigest: registry.seeded.digest, sizeBytes: null, fresh: true });
    expect(asked).toEqual([{ agent: "claude-code", version: "0.116.0", baseDigest: registry.seeded.digest }]);
    // Pushed with the push credential only, and nothing of the build is left.
    const pushes = registry.requests().filter((request) => request.action === "push");
    expect(new Set(pushes.map((request) => request.user))).toEqual(new Set([registry.push.username]));
    expect(cluster.fake.list("pods", "ostra-boxes-builds")).toEqual([]);
    expect(cluster.fake.list("secrets", "ostra-boxes-builds")).toEqual([]);
  }, 60_000);
});
