import path from "node:path";
import { describeIssues, runnerConfigFields, runnerConfigSchema } from "@ostra/protocol";
import type { ClaudeCodeAdapter } from "@ostra/adapter-claude-code";
import type { AgentPlatform } from "@ostra/adapter-sdk";
import { runNpm } from "../agents/npm.ts";
import type { NpmRun } from "../agents/npm.ts";
import { formatSize, hostClaudeCodeAdapter, hostClaudeCodeSource, openCodeSource } from "../agents/sources.ts";
import { defaultDataDir } from "../identity/store.ts";
import type { CliOutcome } from "./login.ts";
import type { Terminal } from "./terminal.ts";

// `ostra agents list` and `ostra agents install <agent>` (F-018, spec section 5.5): the agents a
// `host` runner on this machine has, and installing one at its pins ahead of its first task, with
// the runner's own settings (`OSTRA_AGENTS_DIR`, `OSTRA_RUNNER_NPM_REGISTRY`). `docker` runners build
// their agent images themselves, when a task or the panel's Prepare now asks.

export type AgentsCliDeps = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly flags: Readonly<Record<string, string>>;
  readonly terminal: Terminal;
  /** For tests: npm, the platform, and Claude Code's adapter (its pins and its policy probe). */
  readonly npm?: NpmRun;
  readonly platform?: AgentPlatform | null;
  readonly claudeCode?: (agentsDir: string) => ClaudeCodeAdapter;
};

const SETTINGS = ["dataDir", "agentsDir", "npmRegistry"] as const;

/** The agents' settings, as `ostra runner` reads them: a flag wins over its variable. */
const settingsOf = (deps: AgentsCliDeps): { readonly ok: true; readonly agentsDir: string; readonly registry: string } | { readonly ok: false; readonly error: string } => {
  const raw: Record<string, string> = {};
  for (const key of SETTINGS) {
    const field = runnerConfigFields[key];
    const value = deps.flags[field.flag] ?? deps.env[field.env];
    if (value !== undefined && value !== "") {
      raw[key] = value;
    }
  }
  const parsed = runnerConfigSchema.pick({ dataDir: true, agentsDir: true, npmRegistry: true }).safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: describeIssues(parsed.error) };
  }
  const dataDir = path.resolve(parsed.data.dataDir ?? defaultDataDir());
  return { ok: true, agentsDir: parsed.data.agentsDir ?? path.join(dataDir, "agents"), registry: parsed.data.npmRegistry };
};

export const runAgents = async (sub: string | undefined, rest: readonly string[], deps: AgentsCliDeps): Promise<CliOutcome> => {
  const settings = settingsOf(deps);
  if (!settings.ok) {
    deps.terminal.warn(`ostra agents: ${settings.error}`);
    return { ok: false, usage: true };
  }
  const adapter = (deps.claudeCode ?? ((dir: string) => hostClaudeCodeAdapter(dir)))(settings.agentsDir);
  const source = hostClaudeCodeSource(adapter, {
    agentsDir: settings.agentsDir,
    registry: settings.registry,
    npm: deps.npm ?? runNpm,
    logger: deps.terminal.logger,
    ...(deps.platform === undefined ? {} : { platform: deps.platform }),
  });
  if (sub === "list" && rest.length === 0) {
    const opencode = openCodeSource();
    deps.terminal.say(`opencode     ${opencode.version.padEnd(10)} ready (bundled with the runner)`);
    const found = await source.find();
    const state =
      found === null
        ? `not installed (ostra agents install claude-code, or the runner installs it when a task needs it)`
        : found.ok
          ? `ready, ${formatSize(found.sizeBytes)} on disk`
          : `failed: ${found.reason}: ${found.detail}`;
    deps.terminal.say(`claude-code  ${source.version.padEnd(10)} ${state}`);
    return { ok: true };
  }
  if (sub === "install" && rest.length === 1) {
    const [agent] = rest;
    if (agent === "opencode") {
      deps.terminal.say("OpenCode is bundled with the runner: there's nothing to install.");
      return { ok: true };
    }
    if (agent !== "claude-code") {
      deps.terminal.warn(`ostra agents install: no agent "${(agent ?? "").slice(0, 64)}". The agents: opencode, claude-code.`);
      return { ok: false, usage: true };
    }
    deps.terminal.say(`Installing Claude Code ${source.version} from ${settings.registry} into ${settings.agentsDir}…`);
    const prepared = source.prepare === null ? null : await source.prepare();
    if (!prepared?.ok) {
      deps.terminal.warn(`Claude Code wasn't installed: ${prepared === null ? "no install for it" : `${prepared.reason}: ${prepared.detail}`}.`);
      return { ok: false };
    }
    deps.terminal.say(prepared.fresh ? source.describe(prepared) : `Claude Code ${source.version} is installed already, its binary checked against the pin.`);
    return { ok: true };
  }
  deps.terminal.warn("ostra agents: `ostra agents list`, or `ostra agents install <agent>`.");
  return { ok: false, usage: true };
};
