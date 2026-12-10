import { adapterError, currentAgentPlatform, ok } from "@ostra/adapter-sdk";
import type { AgentNpmInstall, AgentPlatform, Logger } from "@ostra/adapter-sdk";
import { CLAUDE_CODE_ACP_VERSION, ClaudeCodeAdapter, MANAGED_POLICY_REASON } from "@ostra/adapter-claude-code";
import { OPENCODE_VERSION } from "@ostra/adapter-opencode";
import type { AgentPrepared, AgentPrepareOutcome, AgentSource } from "./agent-supply.ts";
import { findHostInstall, hostAgentPrefix, installAgentOnHost } from "./host-install.ts";
import type { NpmRun } from "./npm.ts";

// Where each agent comes from on each executor (F-018): OpenCode is bundled everywhere (ADR 0032);
// Claude Code is installed at its pins on `host`, built into an agent image on `docker`
// (`docker-agent-image.ts`), and not yet on `kubernetes`.

/** A size for a person: `231.4 MB`. */
export const formatSize = (bytes: number | null): string => {
  if (bytes === null) {
    return "its size unknown";
  }
  const units = ["bytes", "KB", "MB", "GB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return unit === 0 ? `${String(value)} bytes` : `${value.toFixed(1)} ${units[unit] ?? "GB"}`;
};

/** The first preparation's line: the package, its version and its size, never a path. */
export const describeNpmAgent =
  (display: string, install: AgentNpmInstall, terms: string | null) =>
  (prepared: AgentPrepared): string => {
    const [main] = install.packages;
    const what = main === undefined ? `${display} ${install.version}` : `${main.name} ${main.version}`;
    const where = prepared.digest === null ? `${formatSize(prepared.sizeBytes)} on disk` : `its agent image ${prepared.digest.slice(0, 19)}`;
    return `${display}: installed ${what} from npm (${where}).${terms === null ? "" : ` ${terms}`}`;
  };

/** Claude Code comes from Anthropic's own npm packages, under its terms (ADR 0062). */
export const CLAUDE_CODE_TERMS = "Claude Code is Anthropic's, used under Anthropic's terms.";

/** OpenCode, bundled with the runner: always ready, never prepared. */
export const openCodeSource = (): AgentSource => ({
  name: "opencode",
  version: OPENCODE_VERSION,
  find: () => Promise.resolve({ ok: true, digest: null, baseDigest: null, sizeBytes: null, fresh: false }),
  prepare: null,
  describe: () => "",
});

export type HostAgentSettings = {
  /** `OSTRA_AGENTS_DIR`, or `<dataDir>/agents`. */
  readonly agentsDir: string;
  /** `OSTRA_RUNNER_NPM_REGISTRY`. */
  readonly registry: string;
  readonly npm: NpmRun;
  readonly logger: Logger;
  /** Default: this machine's. */
  readonly platform?: AgentPlatform | null;
};

/**
 * Claude Code's adapter on `host`, at its install under the agents folder, launched by the runner's
 * own Node, its binary checked before every launch. `adapter` makes it for each task.
 */
export const hostClaudeCodeAdapter = (agentsDir: string, options: ConstructorParameters<typeof ClaudeCodeAdapter>[0] = {}): ClaudeCodeAdapter => {
  const platform = currentAgentPlatform();
  return new ClaudeCodeAdapter({
    locate: () =>
      Promise.resolve(
        platform === null
          ? adapterError("unsupported", `Claude Code has no build for ${process.platform}-${process.arch}`)
          : ok({ node: process.execPath, prefix: hostAgentPrefix(agentsDir, "claude-code", options.install?.version ?? CLAUDE_CODE_ACP_VERSION), platform }),
      ),
    ...options,
  });
};

/**
 * Claude Code on `host`: installed at its pins into the agents folder. A machine with a managed
 * Claude Code policy can't run it (Q267): that policy would reach the task.
 */
export const hostClaudeCodeSource = (adapter: ClaudeCodeAdapter, settings: HostAgentSettings): AgentSource => {
  const input = {
    agent: "claude-code",
    install: adapter.install,
    agentsDir: settings.agentsDir,
    registry: settings.registry,
    platform: settings.platform === undefined ? currentAgentPlatform() : settings.platform,
    npm: settings.npm,
    logger: settings.logger,
  };
  const blocked = async (): Promise<AgentPrepareOutcome | null> =>
    (await adapter.managedPolicyFound()) ? { ok: false, reason: "unsupported", detail: `${MANAGED_POLICY_REASON}, so this runner can't run it` } : null;
  return {
    name: "claude-code",
    version: adapter.install.version,
    find: async () => (await blocked()) ?? (await findHostInstall(input)),
    prepare: async () => {
      const refused = await blocked();
      if (refused !== null) {
        return refused;
      }
      const installed = await installAgentOnHost(input);
      if (!installed.ok) {
        return installed;
      }
      // The adapter's own check, as a launch makes it: the binary at its pin, the ACP adapter there.
      const health = await adapter.health();
      return health.status === "ok" ? installed : { ok: false, reason: "install", detail: health.reason };
    },
    describe: describeNpmAgent("Claude Code", adapter.install, CLAUDE_CODE_TERMS),
  };
};

/** An agent this executor can't prepare yet: reported `failed: unsupported`, with why. */
export const unsupportedSource = (name: string, version: string, detail: string): AgentSource => ({
  name,
  version,
  find: () => Promise.resolve({ ok: false, reason: "unsupported", detail }),
  prepare: () => Promise.resolve({ ok: false, reason: "unsupported", detail }),
  describe: () => "",
});
