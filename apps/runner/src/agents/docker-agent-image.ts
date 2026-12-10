import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Engine, SnapshotBuilder } from "@ostra/adapter-executor-docker";
import { AGENT_IMAGE_PREFIX, agentImageLines } from "@ostra/adapter-sdk";
import type { AgentNpmInstall, AgentPlatform, Logger, SnapshotAgentBase } from "@ostra/adapter-sdk";
import { imageDigestSchema } from "@ostra/protocol";
import type { AgentPrepareOutcome, AgentSource, ImageDigest } from "./agent-supply.ts";
import { z } from "zod";
import { describeNpmAgent } from "./sources.ts";

// An agent's image on a `docker` runner (F-018, ADR 0062, spec section 5.5): the base image, by its
// digest, with the agent's exact pins installed under `/opt/ostra/agents/<agent>/<version>`, no
// install scripts, and the binary checked against its pinned SHA-256 by `sha256sum -c` before the
// build can finish. The Dockerfile holds constants and the base's digest only; nothing a task says
// reaches it. Built once per agent version and base digest with BuildKit (milestone 3's builder),
// tagged `ostra-agent-<agent>:<version>-<base>`, and kept on this host: a box of a task on that
// agent starts from it, and downloads nothing. `OSTRA_AGENT_IMAGE_CLAUDE_CODE` names one instead,
// whose binary the runner checks in a throwaway container before it reports it ready.

/** The label the agent image's lines set: the agent's name. */
export const AGENT_IMAGE_LABEL = "dev.ostra.agent";

export type DockerAgentImageSettings = {
  readonly engine: Engine;
  readonly builder: SnapshotBuilder;
  /** Where builds are staged: `<workDir>/agent-images/<build>/`. */
  readonly workDir: string;
  /** The runner's base image (`OSTRA_BOX_BASE_IMAGE`), which the agent image is built on. */
  readonly baseImage: string;
  /** `OSTRA_RUNNER_NPM_REGISTRY`, the build's argument. */
  readonly registry: string;
  readonly logger: Logger;
  /** `OSTRA_AGENT_IMAGE_CLAUDE_CODE`: an image to use instead of building one. */
  readonly givenImage?: string;
};

const inspectSchema = z.looseObject({
  Id: z.string(),
  RepoTags: z.array(z.string()).nullish(),
  RepoDigests: z.array(z.string()).nullish(),
  Architecture: z.string().optional(),
});
const createdSchema = z.looseObject({ Id: z.string().min(1) });
const anySchema = z.unknown();

/** The agent image's tag: the agent, its version and the base's digest, short. */
export const agentImageTag = (agent: string, version: string, baseDigest: ImageDigest): string => `ostra-agent-${agent}:${version}-${baseDigest.slice("sha256:".length, "sha256:".length + 12)}`;

/** The image's platform as the agent's pins name it: glibc Linux on the Engine's architecture. */
const platformOf = (architecture: string | undefined): AgentPlatform | null => (architecture === "amd64" ? "linux-x64" : architecture === "arm64" ? "linux-arm64" : null);

/** The binary's file in the image, and its pinned SHA-256: `null` for a platform the pins lack. */
const pinnedBinary = (agent: string, install: AgentNpmInstall, platform: AgentPlatform): { readonly file: string; readonly sha256: string } | null => {
  const pkg = install.binary.packageByPlatform[platform];
  const sha256 = install.sha256ByPlatform[platform];
  return pkg === undefined || sha256 === undefined ? null : { file: `${AGENT_IMAGE_PREFIX}/${agent}/${install.version}/node_modules/${pkg}/${install.binary.path}`, sha256 };
};

/** `sha256sum -c` of the pinned binary, as an argument array: the build's last line, and the given image's check. */
const checkCommand = (binary: { readonly file: string; readonly sha256: string }): readonly string[] => ["sh", "-c", `printf '%s  %s\\n' '${binary.sha256}' '${binary.file}' | sha256sum -c -`];

/** `uname -m` on each Linux platform the pins name. */
const UNAME_OF: Readonly<Record<"linux-x64" | "linux-arm64", string>> = { "linux-x64": "x86_64", "linux-arm64": "aarch64" };

/**
 * The check of a build whose platform isn't known beforehand (a `kubernetes` build pod's node): the
 * pinned binary of the platform `uname -m` names, and a failure on one the pins lack.
 */
const archCheckScript = (agent: string, install: AgentNpmInstall): string | null => {
  const arms = (["linux-x64", "linux-arm64"] as const).flatMap((platform) => {
    const binary = pinnedBinary(agent, install, platform);
    return binary === null ? [] : [`${UNAME_OF[platform]}) l='${binary.sha256}  ${binary.file}' ;;`];
  });
  return arms.length === 0
    ? null
    : `case "$(uname -m)" in ${arms.join(" ")} *) echo "no pinned build for $(uname -m)" >&2; exit 1 ;; esac; printf '%s\\n' "$l" | sha256sum -c -`;
};

/**
 * An agent image's lines after its `FROM`: the agent's install at its pins, and the binary's check.
 * Constants only. `linux`: the build's own architecture, which the check reads (`kubernetes`). A
 * project's snapshot of the agent's tasks on `kubernetes` starts with the same lines (ticket 10).
 */
export const agentImageBuildLines = (input: {
  readonly agent: string;
  readonly install: AgentNpmInstall;
  readonly baseDigest: ImageDigest;
  readonly platform: AgentPlatform | "linux";
}): { readonly ok: true; readonly lines: readonly string[] } | { readonly ok: false; readonly detail: string } => {
  const lines = agentImageLines(input.agent, input.install, input.baseDigest);
  if (!lines.ok) {
    return { ok: false, detail: lines.error.message };
  }
  if (input.platform === "linux") {
    const script = archCheckScript(input.agent, input.install);
    return script === null ? { ok: false, detail: `${input.agent} has no pinned Linux build` } : { ok: true, lines: [...lines.value, `RUN ${script}`] };
  }
  const binary = pinnedBinary(input.agent, input.install, input.platform);
  if (binary === null) {
    return { ok: false, detail: `${input.agent} has no pinned build for ${input.platform}` };
  }
  return { ok: true, lines: [...lines.value, `RUN ${checkCommand(binary)[2] ?? ""}`] };
};

/** The Dockerfile of an agent image: the base by digest, then `agentImageBuildLines`. */
export const agentImageDockerfile = (input: {
  readonly agent: string;
  readonly install: AgentNpmInstall;
  readonly baseFrom: string;
  readonly baseDigest: ImageDigest;
  readonly platform: AgentPlatform | "linux";
}): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly detail: string } => {
  const lines = agentImageBuildLines(input);
  return lines.ok ? { ok: true, text: [`FROM ${input.baseFrom}`, ...lines.lines, ""].join("\n") } : lines;
};

/** A project's snapshot of the agent's tasks on `docker` starts from the agent's image, by its name here (ticket 10). */
const fromAgentImage = (ref: string): SnapshotAgentBase => ({ from: ref, lines: [], buildArgs: {} });

const failed = (reason: "build" | "checksum" | "registry" | "unsupported", detail: string): AgentPrepareOutcome => ({ ok: false, reason, detail });

/** The base image, inspected: its digest (the registry's when it has one, else its ID), how to name it in `FROM`, and its platform. */
const inspectBase = async (
  settings: DockerAgentImageSettings,
): Promise<{ readonly ok: true; readonly digest: ImageDigest; readonly from: string; readonly platform: AgentPlatform } | { readonly ok: false; readonly outcome: AgentPrepareOutcome }> => {
  const inspected = await settings.engine.call("GET", `/images/${encodeURIComponent(settings.baseImage)}/json`, inspectSchema);
  if (!inspected.ok) {
    return { ok: false, outcome: failed("build", inspected.error.status === 404 ? "the base image isn't on this Docker Engine: pull or build it first" : "the Docker Engine didn't describe the base image") };
  }
  const platform = platformOf(inspected.value.Architecture);
  if (platform === null) {
    return { ok: false, outcome: failed("unsupported", "the base image's architecture has no pinned agent build") };
  }
  const repoDigest = inspected.value.RepoDigests?.find((each) => imageDigestSchema.safeParse(each.split("@")[1]).success);
  const fromRegistry = repoDigest === undefined ? null : imageDigestSchema.safeParse(repoDigest.split("@")[1]);
  if (repoDigest !== undefined && fromRegistry?.success === true) {
    return { ok: true, digest: fromRegistry.data, from: repoDigest, platform };
  }
  // A base built on this host has no registry digest: its ID names it, and its tag is what BuildKit reads.
  const id = imageDigestSchema.safeParse(inspected.value.Id);
  return id.success ? { ok: true, digest: id.data, from: settings.baseImage, platform } : { ok: false, outcome: failed("build", "the base image has no digest") };
};

/** An image's ID by a reference, or `null` when this host has none. */
const imageId = async (engine: Engine, ref: string): Promise<{ readonly id: ImageDigest; readonly platform: AgentPlatform | null } | null> => {
  const inspected = await engine.call("GET", `/images/${encodeURIComponent(ref)}/json`, inspectSchema);
  if (!inspected.ok) {
    return null;
  }
  const id = imageDigestSchema.safeParse(inspected.value.Id);
  return id.success ? { id: id.data, platform: platformOf(inspected.value.Architecture) } : null;
};

/** Checks an image's binary against the pin in a throwaway container with no network. */
const checkImageBinary = async (engine: Engine, image: string, binary: { readonly file: string; readonly sha256: string }): Promise<boolean> => {
  const created = await engine.call("POST", `/containers/create?name=ostra-agent-check-${randomUUID().slice(0, 8)}`, createdSchema, {
    Image: image,
    Entrypoint: ["sleep"],
    Cmd: ["300"],
    Labels: { "ostra.agent-check": "true" },
    HostConfig: { NetworkMode: "none" },
  });
  if (!created.ok) {
    return false;
  }
  try {
    const started = await engine.call("POST", `/containers/${created.value.Id}/start`, anySchema);
    if (!started.ok) {
      return false;
    }
    const checked = await engine.exec(created.value.Id, checkCommand(binary));
    return checked.ok && checked.value.exitCode === 0;
  } finally {
    await engine.call("DELETE", `/containers/${created.value.Id}?force=true`, anySchema);
  }
};

/** The agent image as a source of the agent supply: found, built, or the given one checked. */
export const dockerAgentImageSource = (agent: string, display: string, install: AgentNpmInstall, terms: string | null, settings: DockerAgentImageSettings): AgentSource => {
  const log = settings.logger.child({ component: "agent-image", agent, version: install.version });

  const given = async (ref: string): Promise<AgentPrepareOutcome> => {
    const found = await imageId(settings.engine, ref);
    if (found === null) {
      return failed("registry", `the agent image ${ref.slice(0, 200)} isn't on this Docker Engine: pull it first`);
    }
    const binary = found.platform === null ? null : pinnedBinary(agent, install, found.platform);
    if (binary === null) {
      return failed("unsupported", "the agent image's architecture has no pinned build");
    }
    if (!(await checkImageBinary(settings.engine, found.id, binary))) {
      log.warn("the given agent image's binary isn't the pinned one");
      return failed("checksum", `the agent image's ${display} binary doesn't match its pinned SHA-256`);
    }
    // An image given ready-made is its own base: core keys its `AgentImage` by it.
    return { ok: true, digest: found.id, baseDigest: found.id, sizeBytes: null, fresh: false, snapshotBase: fromAgentImage(ref) };
  };

  const existing = async (): Promise<AgentPrepareOutcome | null> => {
    const base = await inspectBase(settings);
    if (!base.ok) {
      return null;
    }
    const tag = agentImageTag(agent, install.version, base.digest);
    const found = await imageId(settings.engine, tag);
    return found === null ? null : { ok: true, digest: found.id, baseDigest: base.digest, sizeBytes: null, fresh: false, snapshotBase: fromAgentImage(tag) };
  };

  const build = async (): Promise<AgentPrepareOutcome> => {
    const base = await inspectBase(settings);
    if (!base.ok) {
      return base.outcome;
    }
    const tag = agentImageTag(agent, install.version, base.digest);
    const there = await imageId(settings.engine, tag);
    if (there !== null) {
      return { ok: true, digest: there.id, baseDigest: base.digest, sizeBytes: null, fresh: false, snapshotBase: fromAgentImage(tag) };
    }
    const dockerfile = agentImageDockerfile({ agent, install, baseFrom: base.from, baseDigest: base.digest, platform: base.platform });
    if (!dockerfile.ok) {
      return failed("build", dockerfile.detail);
    }
    const staging = path.join(settings.workDir, "agent-images", `${agent}-${install.version}-${randomUUID().slice(0, 8)}`);
    const context = path.join(staging, "context");
    try {
      await mkdir(context, { recursive: true });
      const file = path.join(staging, "Dockerfile");
      await writeFile(file, dockerfile.text);
      const seen = { mismatch: false };
      const built = await settings.builder({
        contextDir: context,
        dockerfile: file,
        tag,
        secrets: [],
        buildArgs: { OSTRA_NPM_REGISTRY: settings.registry },
        // npm's and BuildKit's own words: only whether the check failed is read.
        onOutput: (_stream, text) => {
          if (/did NOT match|: FAILED/.test(text)) {
            seen.mismatch = true;
          }
        },
      });
      if (built.exitCode !== 0) {
        log.warn("the agent image's build failed", { exitCode: built.exitCode, mismatch: seen.mismatch });
        return seen.mismatch
          ? failed("checksum", `${display}'s binary in the agent image doesn't match its pinned SHA-256`)
          : failed("build", `the agent image's build exited with code ${String(built.exitCode)}`);
      }
      const made = await imageId(settings.engine, tag);
      if (made === null) {
        return failed("build", "the agent image's build left no image");
      }
      return { ok: true, digest: made.id, baseDigest: base.digest, sizeBytes: null, fresh: true, snapshotBase: fromAgentImage(tag) };
    } finally {
      await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };

  const givenImage = settings.givenImage;
  return {
    name: agent,
    version: install.version,
    find: () => (givenImage === undefined ? existing() : given(givenImage)),
    prepare: () => (givenImage === undefined ? build() : given(givenImage)),
    describe: describeNpmAgent(display, install, terms),
  };
};
