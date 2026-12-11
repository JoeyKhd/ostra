import { access } from "node:fs/promises";
import path from "node:path";

import {
  adapterError,
  AGENT_IMAGE_PREFIX,
  agentBinaryPath,
  AgentAdapter,
  createAcpDriver,
  currentAgentPlatform,
  describeStandardPermission,
  effortModelOf,
  inlineSubagentId,
  ok,
  THOUGHT_LEVEL_CATEGORY,
  verifyAgentBinary,
} from "@ostra/adapter-sdk";
import type {
  AcpUpdate,
  AdapterContext,
  AdapterResult,
  AgentCapabilities,
  AgentLaunch,
  AgentNpmInstall,
  AgentPlatform,
  AgentRequirements,
  AgentSession,
  DriverPort,
  EffortModel,
  HealthReport,
  MappedUpdate,
  PermissionRequest,
  PrepareLaunchInput,
  ReplyHeaders,
  StartSessionInput,
  SubagentRef,
  SubscriptionModel,
  SubscriptionReading,
} from "@ostra/adapter-sdk";
import { checkoutDirSchema, mcpSubjectValue } from "@ostra/protocol";
import type { ApprovalRequestSubject, EffortLevel, TurnMode } from "@ostra/protocol";
import { z } from "zod";

import { claudeCodeCapabilities, VERIFIED_CASES } from "./capabilities.ts";
import type { ClaudeCodeCase } from "./capabilities.ts";
import { buildAgentEnv, CLAUDE_CODE_REPO_CONFIG_PATHS, launchFiles, OSTRA_MCP_SERVER, taskDirs } from "./config.ts";
import { claudeCodeEffortLevels } from "./effort.ts";
import { defaultGitInstallRoots, findGitBash } from "./git-bash.ts";
import { defaultManagedPolicyProbe, hasManagedPolicy, MANAGED_POLICY_REASON, queryRegistry } from "./managed-policy.ts";
import type { ManagedPolicyProbe, RegistryReader } from "./managed-policy.ts";
import { ACP_ENTRY, CLAUDE_CODE_ACP_VERSION, CLAUDE_CODE_INSTALL } from "./pins.ts";
import { CLAUDE_SUBSCRIPTION_MODELS, readClaudeSubscriptionReply } from "./subscription.ts";

// The Claude Code agent adapter (F-018, ADR 0062 as amended 2026-12-09): Claude Code through
// `@agentclientprotocol/claude-agent-acp` over ostra's ACP driver, installed on the runner at its
// pins and checked before every launch, with ADR 0062's environment allowlist and per-task user
// settings. It runs on a provider's key, or on the starting member's own Claude subscription, whose
// token only the key proxy ever holds.

/** Where Claude Code is installed for a task, as the runner sees it. */
export type ClaudeCodeInstallLocation = {
  /**
   * The Node that runs the ACP adapter: the runner's own `process.execPath` on `host`, the base
   * image's in a box. Never a `node` looked up on a `PATH`.
   */
  readonly node: string;
  /** The install's prefix: `<OSTRA_AGENTS_DIR>/claude-code/<version>` on `host`, the agent image's in a box. */
  readonly prefix: string;
  /** The platform the binary runs on. */
  readonly platform: AgentPlatform;
  /**
   * The binary was checked where this adapter can't read it: an agent image's, checked against the
   * pin when it was built and again before the runner said `ready` (ticket 06). Absent: checked here.
   */
  readonly checkedByRunner?: boolean;
};

export type ClaudeCodeAdapterOptions = {
  /** The ACP driver. Default: ostra's own. */
  readonly driver?: DriverPort;
  /** Where the install is. Default: the agent image's prefix, the runner's Node and platform. */
  readonly locate?: () => Promise<AdapterResult<ClaudeCodeInstallLocation>>;
  /** The pins. Default: `CLAUDE_CODE_INSTALL`. A test's fake install names its own checksum. */
  readonly install?: AgentNpmInstall;
  /** Where a managed Claude Code policy would be. `null`: not looked for (a box, which no machine policy reaches). Default: this platform's. */
  readonly managedPolicy?: ManagedPolicyProbe | null;
  /** Reads a registry value's presence. Default: `reg query` as an argument array. */
  readonly readRegistry?: RegistryReader;
  /** The runner's platform. Default: `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** The runner's own environment, read for the platform variables and to find Git. Default: `process.env`. */
  readonly runnerEnv?: Readonly<Record<string, string | undefined>>;
  /** Windows: Git for Windows' `bash.exe`. Default: found from `PATH` and the usual installs. */
  readonly gitBashPath?: () => Promise<string | null>;
  /** The cases that have passed on the real Claude Code. Default: `VERIFIED_CASES`. */
  readonly verifiedCases?: ReadonlySet<ClaudeCodeCase>;
};

/** The install folder for Claude Code at its pin under an agents folder (`OSTRA_AGENTS_DIR`, or the agent image's). */
export const claudeCodePrefix = (agentsDir: string, version: string = CLAUDE_CODE_ACP_VERSION): string => path.join(agentsDir, "claude-code", version);

/** The ACP adapter's entry under a prefix. */
export const claudeCodeEntry = (prefix: string): string => path.join(prefix, ...ACP_ENTRY);

/** The default location: the agent image's install, with the runner's own Node. */
const defaultLocate = (): Promise<AdapterResult<ClaudeCodeInstallLocation>> => {
  const platform = currentAgentPlatform();
  return Promise.resolve(
    platform === null
      ? adapterError("unsupported", `Claude Code has no build for ${process.platform}-${process.arch}`)
      : ok({ node: process.execPath, prefix: path.posix.join(AGENT_IMAGE_PREFIX, "claude-code", CLAUDE_CODE_ACP_VERSION), platform }),
  );
};

/** A profile MCP server's name as Claude Code prefixes its tools with it (`mcp__<name>__<tool>`): no `__` in it. */
const MCP_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

/**
 * A Claude Code MCP tool in a permission request's title: `<server>: <tool>`, as the ACP adapter at
 * its pin titles one (ticket 05, on the real Claude Code), or its name, `mcp__<server>__<tool>`.
 */
const MCP_TOOL_TITLES: readonly RegExp[] = [/^([A-Za-z0-9][A-Za-z0-9-]{0,63}): ([A-Za-z0-9_.-]{1,128})$/, /^mcp__([A-Za-z0-9][A-Za-z0-9-]{0,63})__([A-Za-z0-9_.-]{1,128})$/];

const isAbsolutePath = (value: string): boolean => path.posix.isAbsolute(value) || path.win32.isAbsolute(value);

/** Whether `child` is inside `parent`, by their resolved paths. */
const isInside = (parent: string, child: string): boolean => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** The launch's profile inputs, checked before any file is written (ADR 0049). */
const checkProfileInputs = (input: PrepareLaunchInput): string | null => {
  for (const skill of input.skills ?? []) {
    if (!isAbsolutePath(skill.dir) || !isInside(input.agentDir, skill.dir)) {
      return "a skill's folder is outside the task's agent folder";
    }
  }
  const names = new Set<string>();
  for (const server of input.mcpServers ?? []) {
    if (!MCP_SERVER_NAME.test(server.name) || server.name === OSTRA_MCP_SERVER || names.has(server.name)) {
      return "an MCP server's name is not a plain name, is ostra's own, or is given twice";
    }
    names.add(server.name);
  }
  if ((input.repoDirs ?? []).some((dir) => !checkoutDirSchema.safeParse(dir).success)) {
    return "a repo's folder is not one folder name inside the workspace";
  }
  return null;
};

/** Claude Code's one option (spec section 5.4): a gateway that refuses pre-release `anthropic-beta` values. */
export const claudeCodeOptionsSchema = z.strictObject({ stripExperimentalBetas: z.boolean().default(false) });

/** `_meta.claudeCode.parentToolUseId`, Claude Code's stamp on an inline subagent's update. */
const stampSchema = z.looseObject({ _meta: z.looseObject({ claudeCode: z.looseObject({ parentToolUseId: z.string().min(1) }) }) });
/** A plan operation's plan ID: on `plan_update`'s plan, or on `plan_removed` itself. */
const planIdSchema = z.union([
  z.looseObject({ plan: z.looseObject({ planId: z.string() }) }).transform((update) => update.plan.planId),
  z.looseObject({ planId: z.string() }).transform((update) => update.planId),
]);

/**
 * The Claude Code adapter. **Native memory** (ADR 0044, Q91): Claude Code's auto memory is off
 * (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`); project memory reaches it as the launch's memory block, in
 * the user-level `CLAUDE.md`, and as ostra's memory tools on ostra's MCP server.
 */
export class ClaudeCodeAdapter extends AgentAdapter {
  readonly name = "claude-code";
  readonly capabilities: AgentCapabilities;
  override readonly install: AgentNpmInstall;
  override readonly requires: AgentRequirements = { apiFormats: ["anthropic-messages"] };
  override readonly optionsSchema = claudeCodeOptionsSchema;
  override readonly repoConfigPaths: readonly string[] = CLAUDE_CODE_REPO_CONFIG_PATHS;
  /** Claude's models a member's subscription offers Claude Code (F-018). */
  override readonly subscriptionModels: readonly SubscriptionModel[] = CLAUDE_SUBSCRIPTION_MODELS;

  readonly #locate: () => Promise<AdapterResult<ClaudeCodeInstallLocation>>;
  readonly #managedPolicy: ManagedPolicyProbe | null;
  readonly #readRegistry: RegistryReader;
  readonly #platform: NodeJS.Platform;
  readonly #runnerEnv: Readonly<Record<string, string | undefined>>;
  readonly #gitBashPath: () => Promise<string | null>;
  /** The profile's MCP server names per workspace, so a tool's permission names its server (`describePermission`). */
  readonly #mcpServersByWorkspace = new Map<string, readonly string[]>();
  /** The model's allowed effort levels per workspace, so session config options match `effortLevels`. */
  readonly #effortLevelsByWorkspace = new Map<string, readonly EffortLevel[]>();

  constructor(options: ClaudeCodeAdapterOptions = {}, context?: AdapterContext) {
    super(options.driver ?? createAcpDriver(), context);
    this.capabilities = claudeCodeCapabilities(options.verifiedCases ?? VERIFIED_CASES);
    this.install = options.install ?? CLAUDE_CODE_INSTALL;
    this.#locate = options.locate ?? defaultLocate;
    this.#platform = options.platform ?? process.platform;
    this.#managedPolicy = options.managedPolicy === undefined ? defaultManagedPolicyProbe(this.#platform) : options.managedPolicy;
    this.#readRegistry = options.readRegistry ?? queryRegistry;
    this.#runnerEnv = options.runnerEnv ?? process.env;
    const runnerEnv = this.#runnerEnv;
    this.#gitBashPath =
      options.gitBashPath ?? (() => findGitBash({ pathValue: runnerEnv["PATH"] ?? runnerEnv["Path"], installRoots: defaultGitInstallRoots(runnerEnv) }));
  }

  /** The install, its binary checked against the pin unless the runner checked it where it lives. */
  async #checkedInstall(): Promise<AdapterResult<ClaudeCodeInstallLocation>> {
    const located = await this.#locate();
    if (!located.ok || located.value.checkedByRunner === true) {
      return located;
    }
    const { prefix, platform } = located.value;
    const binary = agentBinaryPath(this.install, prefix, platform);
    if (binary === null) {
      return adapterError("unsupported", `Claude Code has no pinned build for ${platform}`);
    }
    const verified = await verifyAgentBinary(this.install, platform, binary);
    if (!verified.ok) {
      this.plumbing.logger.error("claude-code.binary.refused", { code: verified.error.code, platform });
      return verified;
    }
    try {
      await access(claudeCodeEntry(prefix));
    } catch {
      return adapterError("unavailable", `Claude Code's ACP adapter ${this.install.version} isn't installed`);
    }
    return located;
  }

  /** Whether this machine has a managed Claude Code policy, which would reach a task on `host`. */
  async managedPolicyFound(): Promise<boolean> {
    return this.#managedPolicy === null ? false : hasManagedPolicy(this.#managedPolicy, this.#readRegistry);
  }

  async health(): Promise<HealthReport> {
    const install = await this.#checkedInstall();
    if (!install.ok) {
      return { status: "down", reason: install.error.message };
    }
    // Never its content: only that one is there.
    return (await this.managedPolicyFound()) ? { status: "down", reason: MANAGED_POLICY_REASON } : { status: "ok" };
  }

  async prepareLaunch(input: PrepareLaunchInput): Promise<AdapterResult<AgentLaunch>> {
    if (input.model.baseUrl === "" || input.model.placeholderKey === "") {
      return adapterError("invalid-input", "Claude Code needs the model base URL and the task's key");
    }
    const refused = checkProfileInputs(input);
    if (refused !== null) {
      return adapterError("invalid-input", refused);
    }
    const options = this.optionsSchema.safeParse(input.options ?? {});
    if (!options.success) {
      return adapterError("invalid-input", "the profile's options aren't ones claude-code takes");
    }
    const install = await this.#checkedInstall();
    if (!install.ok) {
      return install;
    }
    const dirs = taskDirs(input.agentDir);
    this.#mcpServersByWorkspace.set(path.resolve(input.workspaceDir), (input.mcpServers ?? []).map((server) => server.name));
    if (input.model.reasoning !== undefined) {
      this.#effortLevelsByWorkspace.set(path.resolve(input.workspaceDir), this.effortLevels(effortModelOf(input.model)));
    } else {
      this.#effortLevelsByWorkspace.delete(path.resolve(input.workspaceDir));
    }
    const gitBashPath = this.#platform === "win32" ? await this.#gitBashPath() : null;
    return ok({
      // The ACP adapter, run by a Node given by path: never one found on the agent's `PATH`.
      command: install.value.node,
      // `--hide-claude-auth`: the adapter offers no sign-in of its own (research §7).
      args: [claudeCodeEntry(install.value.prefix), "--hide-claude-auth"],
      env: buildAgentEnv(input, dirs, {
        platform: this.#platform,
        runnerEnv: this.#runnerEnv,
        gitBashPath,
        stripExperimentalBetas: options.data.stripExperimentalBetas,
      }),
      cwd: input.workspaceDir,
      files: launchFiles(input, dirs, this.capabilities.skills),
    });
  }

  /**
   * The profile's skills go where Claude Code reads a user's own: `skills/` in `CLAUDE_CONFIG_DIR`.
   * A user skill outranks a project skill of the same name, so the profile's wins over a repo's (F-021).
   */
  override skillsDir(agentDir: string): string {
    return path.join(taskDirs(agentDir).config, "skills");
  }

  /** Claude Code's own mode IDs: `plan`, and `default` for ostra's build mode (`session/set_mode`). */
  protected override modeIdFor(mode: TurnMode): string {
    switch (mode) {
      case "plan":
        return "plan";
      case "build":
        return "default";
      default:
        return mode satisfies never;
    }
  }

  /** ostra's own MCP server is in the task's `.claude.json` already, so the session names every other one. */
  override async startSession(input: StartSessionInput): Promise<AdapterResult<AgentSession>> {
    const started = await super.startSession({ ...input, mcpServers: input.mcpServers.filter((server) => server.name !== OSTRA_MCP_SERVER) });
    if (!started.ok) {
      return started;
    }
    const allowed = this.#effortLevelsByWorkspace.get(path.resolve(input.cwd));
    if (allowed === undefined) {
      return started;
    }
    const configOptions = started.value.configOptions.flatMap((option) => {
      if (option.category !== THOUGHT_LEVEL_CATEGORY) {
        return [option];
      }
      const values = option.values.filter((value) => allowed.some((level) => level === value));
      return values.length <= 1 ? [] : [{ ...option, values }];
    });
    return ok({ ...started.value, configOptions });
  }

  /** The levels Claude Code takes for `model`, `default` first (F-137, ADR 0062). */
  effortLevels(model: EffortModel): readonly EffortLevel[] {
    return this.capabilities.reasoningEffort === "none" ? ["default"] : claudeCodeEffortLevels(model);
  }

  /** What one reply of Anthropic's says of the member's subscription: its unified rate-limit headers. */
  override readSubscriptionReply(status: number, headers: ReplyHeaders): SubscriptionReading | null {
    return readClaudeSubscriptionReply(status, headers);
  }

  /** An inline subagent's update: by Claude Code's stamp, or by its plan ID's `plan:<call>`. */
  protected override subagentOf(update: AcpUpdate): SubagentRef | null {
    if (this.capabilities.subagents !== "inline") {
      return null;
    }
    const stamped = stampSchema.safeParse(update);
    const planId = planIdSchema.safeParse(update);
    const call = stamped.success ? stamped.data._meta.claudeCode.parentToolUseId : planId.success && planId.data.startsWith("plan:") ? planId.data.slice("plan:".length) : null;
    const id = call === null ? null : inlineSubagentId(call);
    return id === null ? null : { id, parentId: null, depth: 1 };
  }

  /**
   * What a Claude Code permission request touches (ADR 0049): its edits, commands and fetches in
   * ACP's standard kinds; an MCP tool by its title, `<server>: <tool>` (or its name,
   * `mcp__<server>__<tool>`), when the server is the profile's. ostra's own tools, and every other
   * request, touch nothing a rule watches.
   */
  protected override describePermission(request: PermissionRequest, cwd: string): ApprovalRequestSubject | null {
    const standard = describeStandardPermission(request, cwd);
    if (standard !== null) {
      return standard;
    }
    const title = request.title.trim();
    const named = MCP_TOOL_TITLES.map((pattern) => pattern.exec(title)).find((match) => match !== null);
    const server = named?.[1];
    const tool = named?.[2];
    if (server === undefined || tool === undefined || server === OSTRA_MCP_SERVER) {
      return null;
    }
    const known = this.#mcpServersByWorkspace.get(path.resolve(cwd)) ?? [];
    return known.includes(server) ? { tool: "mcp", subject: { kind: "tool", value: mcpSubjectValue(server, tool) } } : null;
  }

  protected mapUpdate(): MappedUpdate {
    return { handled: false };
  }
}
