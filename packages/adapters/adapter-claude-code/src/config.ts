import path from "node:path";

import { composeLaunchInstructions, deniedOstraToolSets, GIT_GUARD_ENV_NAMES, roleAllowsEdits } from "@ostra/adapter-sdk";
import type { LaunchFile, LaunchMcpServer, PrepareLaunchInput } from "@ostra/adapter-sdk";
import { appToolNames, PROPOSE_ENVIRONMENT_TOOL, SUBMIT_DRAFT_TOOL, SUBMIT_REVIEW_TOOL } from "@ostra/protocol";
import type { AgentProfileRole, ApprovalRule, OstraToolSet, TaskKind } from "@ostra/protocol";

import { claudeCodeModelCapabilities } from "./effort.ts";

// What ostra writes and sets for Claude Code, per task (ADR 0062 as amended 2026-12-09, spec
// section 5.4, `research/claude-code-acp.md` §2 and §7). The agent's environment is an allowlist
// (ADR 0030): every value comes from the launch's input or a constant, and from the runner's own
// environment only the few platform variables a program needs to run at all.

/** The ACP adapter's own name for ostra's MCP server, as Claude Code prefixes its tools (`mcp__ostra__<tool>`). */
export const OSTRA_MCP_SERVER = "ostra";

/** The fixed name of the session's transcript folder, so it doesn't depend on the workspace's path. */
export const PROJECT_DIR_NAME = "task";

/** The task's folders under its agent folder: nothing shared with the runner's user or another task. */
export const taskDirs = (agentDir: string) => ({
  /** `CLAUDE_CONFIG_DIR`: the user settings, `CLAUDE.md`, `skills/` and the transcripts. */
  config: path.join(agentDir, "claude"),
  home: path.join(agentDir, "home"),
  tmp: path.join(agentDir, "tmp"),
});
export type TaskDirs = ReturnType<typeof taskDirs>;

/**
 * The repo files Claude Code reads its project and local settings from, which can't be outranked
 * by the user settings ostra writes (ADR 0062): the runner hides them for the task and puts them
 * back before every commit (ADR 0049, Q171). `.claude/settings.local.json` is also where its
 * "always allow" writes its rule, so that rule lives only as long as the task.
 */
export const CLAUDE_CODE_REPO_CONFIG_PATHS: readonly string[] = [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"];

/** Variables a program needs to run at all, passed from the runner's own. None is a secret. */
const passthroughNames = (platform: NodeJS.Platform): readonly string[] =>
  platform === "win32"
    ? ["PATH", "Path", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"]
    : ["PATH", "LANG", "LC_ALL"];

/** Claude Code's own variables that turn off what a task has no use for (ADR 0021, ADR 0044, ADR 0046). */
const QUIET = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
} as const;

/** The five variables that name the model, so background calls and subagents ask for one the endpoint serves. */
export const MODEL_ENV_NAMES = ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"] as const;

/** Where the placeholder goes: a key's as `x-api-key`, a member's subscription's as `Authorization: Bearer`. */
export const KEY_ENV = "ANTHROPIC_API_KEY";
export const SUBSCRIPTION_TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
/** Per-model capability declaration for Claude Code 2.1.337 on key-paid models (F-137). */
export const MODEL_CAPABILITIES_ENV = "ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES";

/** Git never asks the agent's terminal for a credential. The rest of the git guard comes from the task run. */
const GIT_TERMINAL_PROMPT_OFF = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } as const;

/**
 * Names a repo's variables may not set, whatever the project says: Claude Code's and Anthropic's
 * own (a project's `ANTHROPIC_API_KEY` would outrank a subscription's placeholder, and its
 * `CLAUDE_CODE_USE_BEDROCK` route the model elsewhere), the cloud providers' credentials and
 * switches, and the git guard. ADR 0062: none of them is ever set but by this adapter.
 */
const RESERVED_ENV = /^(?:ANTHROPIC_|CLAUDE_|AWS_|VERTEX_|CLOUD_ML_|GOOGLE_|GCLOUD_|AZURE_|FOUNDRY_|DISABLE_)/;
const isReserved = (name: string): boolean => RESERVED_ENV.test(name) || GIT_GUARD_ENV_NAMES.some((guarded) => guarded === name);

/** The model's base URL as Claude Code reads it: it adds `/v1/messages` itself, so a trailing `/v1` goes. */
export const anthropicBaseUrl = (baseUrl: string): string => baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");

/**
 * Every folder above the workspace, for `CLAUDE_CODE_AUTOMOUNT_ROOTS`. Claude Code 2.1.337 looks
 * for a project's `.claude/skills`, `agents`, `commands` and `workflows` in each folder from the
 * working folder up, stopping at the home folder or the git root. The task's workspace is in
 * neither, so on `host` the walk reached the folders of the runner's account, `~/.claude/skills`
 * among them (ticket 05, on the real Claude Code). The folders this variable lists are passed over.
 */
const foldersAbove = (workspaceDir: string, platform: NodeJS.Platform): readonly string[] => {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const above: string[] = [];
  let current = paths.resolve(workspaceDir);
  for (let parent = paths.dirname(current); parent !== current; parent = paths.dirname(current)) {
    above.push(parent);
    current = parent;
  }
  return above;
};

/** The loopback names, which no proxy can reach on the agent's behalf. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;

/**
 * `NO_PROXY` for the agent: the environment's own list, the loopback names and the key proxy's
 * host. Claude Code sends every call through `HTTPS_PROXY` when the environment sets one, the key
 * proxy's included, and a proxy can't reach the runner's own key proxy (F-089: every model call
 * goes straight to it). OpenCode adds the loopback names itself; Claude Code doesn't.
 */
const noProxyFor = (baseUrl: string, extraEnv: Readonly<Record<string, string>>): string => {
  const own = [extraEnv["NO_PROXY"], extraEnv["no_proxy"]].flatMap((list) => (list === undefined ? [] : list.split(/[\s,]+/)));
  const keyProxyHost = URL.parse(baseUrl)?.hostname.replace(/^\[(.*)\]$/, "$1");
  const hosts = [...own, ...LOOPBACK_HOSTS, ...(keyProxyHost === undefined ? [] : [keyProxyHost])].filter((host) => host !== "");
  return [...new Set(hosts)].join(",");
};

export type ClaudeCodeEnvOptions = {
  /** The runner's platform, which names its platform variables and `CLAUDE_CODE_GIT_BASH_PATH`. */
  readonly platform: NodeJS.Platform;
  /** The runner's own environment, read only for the platform variables. */
  readonly runnerEnv: Readonly<Record<string, string | undefined>>;
  /** Windows: the `bash.exe` of Git for Windows, or `null` when there's none (Claude Code then uses PowerShell). */
  readonly gitBashPath: string | null;
  /** The profile's options, parsed. */
  readonly stripExperimentalBetas: boolean;
};

/**
 * The agent's whole environment (ADR 0062's allowlist). On a key the placeholder is in
 * `ANTHROPIC_API_KEY`; on a member's subscription in `CLAUDE_CODE_OAUTH_TOKEN`, with
 * `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` unset, since each outranks it (research §8.2).
 * `CLAUDE_CODE_EXECUTABLE`, `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`, every
 * `CLAUDE_CODE_USE_*` and every cloud credential are never set.
 */
export const buildAgentEnv = (input: PrepareLaunchInput, dirs: TaskDirs, options: ClaudeCodeEnvOptions): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const name of passthroughNames(options.platform)) {
    const value = options.runnerEnv[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  // The environment's own variables, which are not secrets (secrets go to each repo's checkout
  // only). Never one of the names above.
  for (const [name, value] of Object.entries(input.extraEnv)) {
    if (!isReserved(name)) {
      env[name] = value;
    }
  }
  const subscription = input.model.paidBy === "member-subscription";
  const model = input.model.endpointModelId;
  const noProxy = noProxyFor(input.model.baseUrl, input.extraEnv);
  const maxOutput = input.model.limits?.maxOutputTokens ?? null;
  Object.assign(env, {
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    HOME: dirs.home,
    TMP: dirs.tmp,
    TEMP: dirs.tmp,
    TMPDIR: dirs.tmp,
    ...(options.platform === "win32"
      ? { USERPROFILE: dirs.home, APPDATA: path.join(dirs.home, "AppData", "Roaming"), LOCALAPPDATA: path.join(dirs.home, "AppData", "Local") }
      : {}),
    ANTHROPIC_BASE_URL: anthropicBaseUrl(input.model.baseUrl),
    [subscription ? SUBSCRIPTION_TOKEN_ENV : KEY_ENV]: input.model.placeholderKey,
    ...Object.fromEntries(MODEL_ENV_NAMES.map((name) => [name, model])),
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
    // The Task tools, its to-do list (`nativePlan`), on every model: Claude Code 2.1.337 offers them
    // by itself only to the model IDs it knows, and the subscriptions' newer models aren't among them.
    CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
    // The model's real output limit (F-137), which Claude Code keeps within the limit it knows for
    // the model; without one it asks for its own default (32,000 on Claude Code 2.1.337).
    ...(maxOutput === null ? {} : { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutput) }),
    // The model's reasoning capabilities (F-137), so Claude Code advertises the model's own effort levels on key-paid models.
    ...(!subscription && input.model.reasoning !== undefined ? { [MODEL_CAPABILITIES_ENV]: claudeCodeModelCapabilities(input.model.reasoning).join(",") } : {}),
    CLAUDE_CONFIG_DIR: dirs.config,
    CLAUDE_CODE_AUTOMOUNT_ROOTS: foldersAbove(input.workspaceDir, options.platform).join(options.platform === "win32" ? ";" : ":"),
    CLAUDE_CODE_PROJECT_DIR_NAME: PROJECT_DIR_NAME,
    ...QUIET,
    CLAUDE_AGENT_ACP_PROTOCOL: "v1",
    // A gateway that refuses pre-release `anthropic-beta` values: never on a subscription, whose
    // calls go to Anthropic itself.
    ...(options.stripExperimentalBetas && !subscription ? { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1" } : {}),
    ...(options.platform === "win32" && options.gitBashPath !== null ? { CLAUDE_CODE_GIT_BASH_PATH: options.gitBashPath } : {}),
    ...GIT_TERMINAL_PROMPT_OFF,
  });
  return env;
};

/** Every name the agent's environment may hold (the agent contract suite checks it), the repo's own variables aside. */
export const allowedEnvNames = (platform: NodeJS.Platform): readonly string[] => [
  ...passthroughNames(platform),
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TMP",
  "TEMP",
  "TMPDIR",
  "ANTHROPIC_BASE_URL",
  "NO_PROXY",
  "no_proxy",
  KEY_ENV,
  SUBSCRIPTION_TOKEN_ENV,
  ...MODEL_ENV_NAMES,
  "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  "CLAUDE_CODE_ENABLE_TODO_TOOLS",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  MODEL_CAPABILITIES_ENV,
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_AUTOMOUNT_ROOTS",
  "CLAUDE_CODE_PROJECT_DIR_NAME",
  ...Object.keys(QUIET),
  "CLAUDE_AGENT_ACP_PROTOCOL",
  "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS",
  "CLAUDE_CODE_GIT_BASH_PATH",
  "GIT_TERMINAL_PROMPT",
  "GCM_INTERACTIVE",
  ...GIT_GUARD_ENV_NAMES,
  // The task's containment marker: the host executor overlays it on the launch. Not a secret.
  "OSTRA_TASK_UNIT",
];

// ---------- settings.json ----------

/** Claude Code's tools that edit a file: denied together for a task that may not edit. */
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;

/** Milestone 6's and 8's tools of ostra's server, each with the tool set that serves it. */
const SET_TOOLS: readonly { readonly set: OstraToolSet; readonly tool: string }[] = [
  { set: "draft", tool: SUBMIT_DRAFT_TOOL },
  { set: "review", tool: SUBMIT_REVIEW_TOOL },
  { set: "environment", tool: PROPOSE_ENVIRONMENT_TOOL },
  ...appToolNames.map((tool) => ({ set: "app" as const, tool })),
];

const ALL_SET_TOOL_SETS: readonly OstraToolSet[] = ["draft", "review", "environment", "app"];

/** Whether a task's agent may edit files (ADR 0028, ADR 0081): a review role/kind never does, refine only when prototyping. */
export const editsAllowed = (kind: TaskKind, allowPrototyping: boolean, profileRole?: AgentProfileRole): boolean =>
  roleAllowsEdits({ kind, allowPrototyping, ...(profileRole === undefined ? {} : { profileRole }) });

/** An MCP server's tools, as a Claude Code permission rule names them. */
const mcpRule = (server: string): string => `mcp__${server}`;

/** The servers an `mcp` rule covers: every server, or those not marked read-only. */
const serversFor = (rule: ApprovalRule, servers: readonly LaunchMcpServer[]): readonly string[] =>
  servers.filter((server) => rule.match.kind === "any" || !server.readOnly).map((server) => server.name);

/**
 * The profile's approval rules as Claude Code's own `ask` rules (ADR 0049). Claude Code checks
 * deny, then ask, then allow, so a command outside an allowlist can't be written as "ask all but
 * these": every command asks, and the runner, which checks every request either way, answers the
 * allowlisted ones itself.
 */
export const askRules = (rules: readonly ApprovalRule[], servers: readonly LaunchMcpServer[]): readonly string[] => {
  const asks: string[] = [];
  for (const rule of rules) {
    switch (rule.tool) {
      case "edit":
        asks.push(...EDIT_TOOLS.map((tool) => (rule.match.kind === "path-glob" ? `${tool}(${rule.match.glob})` : tool)));
        break;
      case "execute":
        if (rule.match.kind === "command-prefix") {
          asks.push(...rule.match.prefixes.map((prefix) => `Bash(${prefix.trim()}:*)`));
        } else {
          asks.push("Bash");
        }
        break;
      case "fetch":
        asks.push("WebFetch", "WebSearch");
        break;
      case "mcp":
        asks.push(...serversFor(rule, servers).map(mcpRule));
        break;
      default:
        rule.tool satisfies never;
    }
  }
  return [...new Set(asks)];
};

/**
 * The `deny` rules: role-isolated edits (ADR 0028, ADR 0081), and each of ostra's tools forbidden
 * for the role or omitted from the task's tool sets. Deny outranks every other source of an allow.
 */
export const denyRules = (input: Pick<PrepareLaunchInput, "kind" | "profileRole" | "allowPrototyping" | "tools">): readonly string[] => {
  const deniedSets = new Set(deniedOstraToolSets(input, ALL_SET_TOOL_SETS));
  return [
    ...(roleAllowsEdits(input) ? [] : EDIT_TOOLS),
    ...SET_TOOLS.filter((entry) => deniedSets.has(entry.set)).map((entry) => `mcp__${OSTRA_MCP_SERVER}__${entry.tool}`),
  ];
};

/**
 * An MCP server of the profile as Claude Code's settings name it, beside ostra's own.
 *
 * Milestone 16 (F-174, ADR 0079): proxied HTTP connectors carry no `oauth` config and no
 * credentials. Unlike OpenCode (`oauth: false`), Claude Code's `.claude.json` schema has no
 * per-server `oauth: false` toggle; omitting `oauth`, launching with `--hide-claude-auth`, and
 * having the sidecar's MCP proxy inject/refresh tokens and strip `WWW-Authenticate` ensures
 * Claude Code never starts an interactive OAuth sign-in inside the box.
 */
const mcpServerConfig = (server: LaunchMcpServer): Record<string, unknown> =>
  server.transport === "http"
    ? // At the sidecar's MCP proxy, which adds the server's secret: the address holds none.
      { type: "http", url: server.url }
    : { type: "stdio", command: server.command, args: [...server.args], env: { ...server.env } };

/**
 * The task's MCP servers, as Claude Code's user-scope MCP config names them (`.claude.json` in
 * `CLAUDE_CONFIG_DIR`; `settings.json` takes no servers): the profile's, then ostra's own with the
 * task's bearer, as OpenCode's config file holds them. A profile can't name a server `ostra`. The
 * session names every server but ostra's (`ClaudeCodeAdapter.startSession`), so it isn't twice.
 */
export const mcpConfig = (input: PrepareLaunchInput): { readonly mcpServers: Record<string, Record<string, unknown>> } => ({
  mcpServers: {
    ...Object.fromEntries((input.mcpServers ?? []).map((server) => [server.name, mcpServerConfig(server)])),
    [OSTRA_MCP_SERVER]: {
      type: "http",
      url: input.mcp.url,
      ...(input.mcp.bearer === undefined ? {} : { headers: { authorization: `Bearer ${input.mcp.bearer}` } }),
    },
  },
});

/**
 * The tools every task may use without asking, before the profile's `ask` and the kind's `deny`;
 * each MCP server's tools are allowed by the server's own rule (`allowRules`).
 */
const ALLOWED_TOOLS = ["Bash", ...EDIT_TOOLS, "Read", "Glob", "Grep", "WebFetch", "WebSearch"] as const;

/**
 * The `allow` rules: the tools above, and every tool of ostra's MCP server and of each of the
 * profile's, by its server. Claude Code 2.1.337 skips a wildcard server (`mcp__*`) in an allow
 * rule, and says so in the turn's first message (ticket 05, on the real Claude Code).
 */
export const allowRules = (servers: readonly LaunchMcpServer[]): readonly string[] => [...ALLOWED_TOOLS, ...[OSTRA_MCP_SERVER, ...servers.map((server) => server.name)].map(mcpRule)];

/**
 * The user settings in `CLAUDE_CONFIG_DIR` (ADR 0062): everything allowed, the profile's rules as
 * `ask`, the kind's and the tool sets' `deny`, and the three hardening keys: no hooks, no shell
 * from a skill, no bypass mode. Never an `apiKeyHelper`, which would outrank a subscription's token
 * (research §8.2).
 */
export const buildSettings = (input: PrepareLaunchInput): Record<string, unknown> => ({
  permissions: {
    allow: allowRules(input.mcpServers ?? []),
    ask: askRules(input.approvalRules ?? [], input.mcpServers ?? []),
    deny: denyRules(input),
    defaultMode: input.mode === "plan" ? "plan" : "default",
    disableBypassPermissionsMode: "disable",
  },
  disableAllHooks: true,
  disableSkillShellExecution: true,
});

/** The line that names the profile's skills in `CLAUDE.md`, when the agent doesn't read `skills/` itself. */
export const SKILLS_HEADING = "Skills this task's profile adds (each is a folder; read its SKILL.md before you use it)";

/**
 * The user-level `CLAUDE.md` in `CLAUDE_CONFIG_DIR`, never in a repo: the profile's instructions,
 * the repos side by side, the memory block and the app's block (milestones 4, 8), and, while
 * `skills` reads false, the profile's skills by their folders. The repo's own `CLAUDE.md` or
 * `AGENTS.md` still loads as the repo's (F-078).
 */
export const instructionsText = (input: PrepareLaunchInput, nativeSkills: boolean): string | null => {
  const skills = nativeSkills ? [] : (input.skills ?? []);
  const index = skills.length === 0 ? null : `${SKILLS_HEADING}:\n${skills.map((skill) => `- \`${skill.name}\`: ${skill.dir}`).join("\n")}\n`;
  const profile = index === null ? input.instructions : input.instructions === null ? index : `${input.instructions.replace(/\n*$/, "")}\n\n${index}`;
  return composeLaunchInstructions({ ...input, instructions: profile });
};

/** Every file ostra writes before Claude Code starts. The folders they sit in are made with them. */
export const launchFiles = (input: PrepareLaunchInput, dirs: TaskDirs, nativeSkills: boolean): readonly LaunchFile[] => {
  const instructions = instructionsText(input, nativeSkills);
  return [
    { path: path.join(dirs.config, "settings.json"), content: `${JSON.stringify(buildSettings(input), null, 2)}\n` },
    { path: path.join(dirs.config, ".claude.json"), content: `${JSON.stringify(mcpConfig(input), null, 2)}\n` },
    ...(instructions === null ? [] : [{ path: path.join(dirs.config, "CLAUDE.md"), content: instructions.endsWith("\n") ? instructions : `${instructions}\n` }]),
    // Empty marker files, so the folders the agent expects exist when it starts.
    { path: path.join(dirs.home, ".ostra-keep"), content: "" },
    { path: path.join(dirs.tmp, ".ostra-keep"), content: "" },
  ];
};
