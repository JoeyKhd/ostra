import type { BuildImageInput, ImageBuildResult, ImageDigestResult } from "@ostra/adapter-executor-kubernetes";
import type { AdapterResult, AgentNpmInstall, Logger, SnapshotAgentBase } from "@ostra/adapter-sdk";
import { agentNameSchema, agentVersionSchema, imageDigestSchema } from "@ostra/protocol";
import type { AgentImagePushRequest } from "@ostra/protocol";
import type { AgentImageTarget } from "../task-host/server-link.ts";
import type { AgentPrepareOutcome, AgentSource, ImageDigest } from "./agent-supply.ts";
import { agentImageBuildLines, agentImageDockerfile } from "./docker-agent-image.ts";
import { describeNpmAgent } from "./sources.ts";

// An agent's image on a `kubernetes` runner (F-018, ADR 0062, spec section 5.5): the `docker`
// runner's Dockerfile (the base image by its digest, the agent's exact pins under
// `/opt/ostra/agents/<agent>/<version>`, no install scripts, the binary checked against its pinned
// SHA-256 before the build can finish), built the way the cluster builds snapshots, in a build pod
// with rootless BuildKit in the build namespace, and pushed to the organization's registry by core's
// one-build push credential. Kept there once per agent, version and base digest: core answers with
// its digest when the registry holds it already, so a second runner, or this one after a restart,
// builds nothing. A box of a task on that agent is then made from it by digest (core names it).
//
// The base's digest is its reference's own, or the registry's for its tag, as a kubelet pulling it
// would resolve it. The build runs on whatever node the build pod lands on: the check reads that
// node's architecture, and a node the pins have no build for fails the build.

export type KubernetesAgentImageSettings = {
  /** The executor's `buildImage`: the build pod, BuildKit, and the push. */
  readonly build: (input: BuildImageInput) => Promise<AdapterResult<ImageBuildResult>>;
  /** The base image's digest by its reference (the executor's `resolveImageDigest`). */
  readonly resolveBase: (ref: string) => Promise<ImageDigestResult>;
  /** Core's answer (`fetchAgentImagePush`): the image's digest in the registry, or a push credential. */
  readonly target: (request: AgentImagePushRequest) => Promise<AgentImageTarget>;
  /** The runner's base image (`OSTRA_BOX_BASE_IMAGE`), which the agent image is built on. */
  readonly baseImage: string;
  /** `OSTRA_RUNNER_NPM_REGISTRY`, the build's argument. */
  readonly registry: string;
  readonly logger: Logger;
  readonly signal?: AbortSignal;
};

const failed = (reason: "build" | "checksum" | "registry" | "unsupported", detail: string): AgentPrepareOutcome => ({ ok: false, reason, detail: detail.slice(0, 2000) });

/** How long the look at start (before `hello`) may take: past it, the agent is "not there yet". */
const FIND_WAIT_MS = 15_000;

/** `work`'s answer, or `fallback` once `ms` have passed: the runner's start never waits longer. */
const within = <T>(work: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
    timer.unref();
    void work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

/** The build's name: a short DNS label of the agent, its version and the base digest, short. */
export const agentImageBuildName = (agent: string, version: string, baseDigest: ImageDigest): string => {
  const base = baseDigest.slice("sha256:".length, "sha256:".length + 12);
  const head = `${agent}-${version}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42 - base.length - 1)
    .replace(/-+$/, "");
  return `${head}-${base}`;
};

/** The base image as the Dockerfile names it: by its digest, whatever its reference said. */
const baseFromOf = (ref: string, digest: ImageDigest): string => {
  const at = ref.indexOf("@");
  return `${at === -1 ? ref : ref.slice(0, at)}@${digest}`;
};

/** Core's refusal as the agent's state: the reason and the words the runner's page shows. */
const refusedOutcome = (display: string, target: Extract<AgentImageTarget, { readonly ok: false }>): AgentPrepareOutcome => {
  switch (target.refusal) {
    case "no-registry":
      return failed("registry", `A kubernetes runner keeps ${display}'s agent image in the organization's registry, and none is set: add one in Settings › Registry, then Prepare now.`);
    case "not-a-builder":
      return failed("unsupported", target.message);
    case "unavailable":
      return failed("registry", `ostra didn't say where ${display}'s agent image goes: ${target.message}`);
    default:
      return target.refusal satisfies never;
  }
};

/** The agent image as a source of the agent supply: found in the registry, or built and pushed there. */
export const kubernetesAgentImageSource = (agent: string, display: string, install: AgentNpmInstall, terms: string | null, settings: KubernetesAgentImageSettings): AgentSource => {
  const log = settings.logger.child({ component: "agent-image", agent, version: install.version });
  const name = agentNameSchema.parse(agent);
  const version = agentVersionSchema.parse(install.version);

  const baseDigestOf = async (): Promise<{ readonly ok: true; readonly digest: ImageDigest } | { readonly ok: false; readonly outcome: AgentPrepareOutcome }> => {
    const resolved = await settings.resolveBase(settings.baseImage).catch((): ImageDigestResult => ({ ok: false, status: 0, message: "the registry didn't answer" }));
    const digest = resolved.ok ? imageDigestSchema.safeParse(resolved.digest) : null;
    if (digest?.success === true) {
      return { ok: true, digest: digest.data };
    }
    log.warn("the base image's digest is unknown", { status: resolved.ok ? 0 : resolved.status });
    return {
      ok: false,
      outcome: failed("build", `the base image's digest couldn't be read from its registry (${resolved.ok ? "no digest" : resolved.message}): name it by its digest in OSTRA_BOX_BASE_IMAGE`),
    };
  };

  /**
   * Where a project's snapshot of this agent's tasks starts (ticket 10): the agent image's own base
   * by digest and its lines, built in the same pod. The build pod pulls with no registry credential
   * (only its push step holds one), so it can't start from the agent image in the organization's
   * registry; its snapshot holds the same install, pinned and checked the same way.
   */
  const snapshotBaseOf = (baseDigest: ImageDigest): SnapshotAgentBase | null => {
    const lines = agentImageBuildLines({ agent, install, baseDigest, platform: "linux" });
    return lines.ok ? { from: baseFromOf(settings.baseImage, baseDigest), lines: lines.lines, buildArgs: { OSTRA_NPM_REGISTRY: settings.registry } } : null;
  };

  /** What's there before any build: the registry's image, or nothing yet. A refusal is the agent's state. */
  const existing = async (): Promise<AgentPrepareOutcome | null> => {
    const base = await baseDigestOf();
    if (!base.ok) {
      return null;
    }
    const target = await settings.target({ agent: name, version, baseDigest: base.digest });
    if (!target.ok) {
      return target.refusal === "unavailable" ? null : refusedOutcome(display, target);
    }
    return target.value.state === "ready"
      ? { ok: true, digest: target.value.digest, baseDigest: base.digest, sizeBytes: null, fresh: false, snapshotBase: snapshotBaseOf(base.digest) }
      : null;
  };

  const build = async (): Promise<AgentPrepareOutcome> => {
    const base = await baseDigestOf();
    if (!base.ok) {
      return base.outcome;
    }
    const target = await settings.target({ agent: name, version, baseDigest: base.digest });
    if (!target.ok) {
      return refusedOutcome(display, target);
    }
    if (target.value.state === "ready") {
      return { ok: true, digest: target.value.digest, baseDigest: base.digest, sizeBytes: null, fresh: false, snapshotBase: snapshotBaseOf(base.digest) };
    }
    const dockerfile = agentImageDockerfile({ agent, install, baseFrom: baseFromOf(settings.baseImage, base.digest), baseDigest: base.digest, platform: "linux" });
    if (!dockerfile.ok) {
      return failed("build", dockerfile.detail);
    }
    const seen = { mismatch: false };
    const built = await settings.build({
      name: agentImageBuildName(agent, install.version, base.digest),
      dockerfile: dockerfile.text,
      buildArgs: { OSTRA_NPM_REGISTRY: settings.registry },
      push: { ref: target.value.ref, credential: target.value.credential },
      // npm's and BuildKit's own words: only whether the check failed is read.
      onOutput: (_stream, text) => {
        if (/did NOT match|: FAILED/.test(text)) {
          seen.mismatch = true;
        }
      },
      ...(settings.signal === undefined ? {} : { signal: settings.signal }),
    });
    if (!built.ok) {
      log.warn("the agent image's build couldn't start", { code: built.error.code });
      return failed(built.error.code === "unsupported" ? "unsupported" : "build", built.error.message);
    }
    if (built.value.outcome === "failed") {
      log.warn("the agent image's build failed", { mismatch: seen.mismatch });
      return seen.mismatch ? failed("checksum", `${display}'s binary in the agent image doesn't match its pinned SHA-256`) : failed("build", built.value.detail);
    }
    const digest = imageDigestSchema.safeParse(built.value.digest);
    if (!digest.success) {
      return failed("registry", "the registry named no digest for the agent image");
    }
    log.info("agent image pushed", { digest: digest.data, durationMs: built.value.durationMs });
    return { ok: true, digest: digest.data, baseDigest: base.digest, sizeBytes: null, fresh: true, snapshotBase: snapshotBaseOf(base.digest) };
  };

  return {
    name: agent,
    version: install.version,
    find: () => within(existing(), FIND_WAIT_MS, null),
    prepare: build,
    describe: describeNpmAgent(display, install, terms),
  };
};
