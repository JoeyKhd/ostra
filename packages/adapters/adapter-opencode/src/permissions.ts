import { deniedOstraToolSets, PLAN_MODE_READ_ONLY_COMMANDS, roleAllowsEdits } from "@ostra/adapter-sdk";
import type { LaunchMcpServer } from "@ostra/adapter-sdk";
import { appToolNames, commandOutsideAllowlist, parseCommandLine, PROPOSE_ENVIRONMENT_TOOL, SUBMIT_DRAFT_TOOL, SUBMIT_REVIEW_TOOL } from "@ostra/protocol";
import type { AgentProfileRole, ApprovalRule, OstraToolSet, TaskKind, TurnMode } from "@ostra/protocol";

// The profile's approval rules as OpenCode's own permissions (ADR 0049, ADR 0031, F-026), for
// OpenCode 2.3.2's V2 config: an ordered list of `{ action, resource, effect }` where the last rule
// that matches wins. Each was checked against the pinned binary (the adapter's README):
//
// - `edit` covers the `edit`, `write` and `patch` tools, and its resource is the path relative to
//   the workspace. `*` in a resource matches any characters, `/` included.
// - `shell` is checked for each simple command of a line on its own: `node *` allowed doesn't
//   allow `node x && echo hi`. Its resource is the command's text.
// - `webfetch` has the URL as its resource. An MCP tool's action is `<server>_<tool>`.
//
// The rules only ever say "ask": the runner checks every request it gets against the same rules
// with the protocol's matcher, so an `ask` here that covers more than the rule (an over-ask) costs
// one round trip and no person, while one that covers less would let a request through that a
// person should see. Every translation below is therefore a superset of its rule.
//
// Task rules ("for this task") are not written here as `allow`: the runner answers them itself
// and records `approval.auto_answered` (milestone 3's spec, section 4), which it can only do for a
// request that reaches it. A task rule only answers what a profile rule asks about, which reaches
// the runner already, so it adds no ask of its own.
//
// `external_directory` is denied after every ask and allow, so nothing a rule adds reaches outside
// the workspace. Only the task's own folders are allowed after it (`ownFolderPermissions`).

/** One of OpenCode's permission rules. */
export type OpenCodePermission = {
  readonly action: string;
  readonly resource: string;
  readonly effect: "allow" | "ask" | "deny";
};

/** The base every task starts from: the agent works freely in its workspace, and never outside it. */
export const permissionRules: readonly [allowAll: OpenCodePermission, denyOutside: OpenCodePermission] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "external_directory", resource: "*", effect: "deny" },
];

/**
 * The task's own folders outside OpenCode's project, reached as the project is (the maintainer's
 * task of 2026-11-21). Read from OpenCode 2.3.2's source (tag v2.3.2, `packages/core/src`):
 *
 * - A path is the project's when it's inside the session's folder or its git checkout
 *   (`file-access.ts`, `resolve`). Any other path asks `external_directory`, with its folder as
 *   the resource: `<folder>/*`, with forward slashes. With one repo the session's folder is the
 *   repo's checkout, so the workspace's root, which holds it, is outside, and so is the agent folder.
 * - The shell tool asks it for the command's working folder (`workdir`) and each folder a `cd` or
 *   `pushd` names (`tool/plugin/shell.ts`, `prepare`; `shell/parse.ts`): `python --version` run in
 *   the temp folder is refused although it names no path.
 * - OpenCode tells the model to prefer `<TMPDIR>/opencode`, "pre-created and approved for external
 *   access" (`instructions/builtins.ts`), which only its default `allow *` approves, and the deny
 *   overrides it. It saves a long tool output under `<XDG_DATA_HOME>/opencode/tool-output`, and a
 *   background command's under `.../opencode/shell`, and names the file to the model to read
 *   (`tool-output.ts`, `shell.ts`).
 * - The last rule that matches wins (`permission.ts`, `evaluate`), so these go after the deny. A
 *   resource's `*` crosses `/`, `\` reads as `/`, and Windows matches without case (`util/wildcard.ts`).
 *
 * A folder whose name holds a wildcard can't be written literally, so it gets no allow and stays
 * denied. Everything else outside the workspace stays denied: the agent's home, its config, the runner's
 * folders, another task's. On `docker` and `kubernetes` the box is the boundary (ADR 0031); on
 * `host` this is a guard on the file tools, not on the shell (ADR 0029).
 */
export const ownFolderPermissions = (folders: readonly string[]): readonly OpenCodePermission[] => {
  const resources = folders.filter((folder) => !/[*?]/.test(folder)).map((folder) => `${folder.replaceAll("\\", "/").replace(/\/+$/, "")}/*`);
  return [...new Set(resources)].map((resource) => ({ action: "external_directory", resource, effect: "allow" as const }));
};

/** ostra's own MCP server for the task (the PR's title and body): never a profile server, never under a rule. */
export const OSTRA_MCP_SERVER = "ostra";

/** OpenCode's wildcard characters, which a literal resource can't hold. */
const WILDCARDS = /[*?[\]]/g;
const HAS_WILDCARD = /[*?[\]]/;

/**
 * An ostra path glob as an OpenCode resource that matches at least what the glob does. OpenCode's
 * `*` crosses `/`, so `*` and `**` both become `*`, and `**\/` becomes `*` too (it may match no
 * folder at all). A bracket, which ostra reads literally, becomes `?`.
 */
export const globToResource = (glob: string): string => {
  const slashed = glob.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  return slashed
    .replaceAll("**/", "*")
    .replaceAll("**", "*")
    .replaceAll(/[[\]]/g, "?")
    .replaceAll(/\*+/g, "*");
};

/**
 * A command prefix as a shell resource that matches every simple command the matcher says starts
 * with it, however it's spelled: its words in order with anything between and around them, so a
 * program's path, an assignment before it, extra spaces and quotes all still ask.
 */
export const prefixToResource = (prefix: string): string | null => {
  const words = parseCommandLine(prefix).segments[0] ?? [];
  if (words.length === 0) {
    return null;
  }
  return `*${words.map((word) => word.replaceAll(WILDCARDS, "*")).join("*")}*`;
};

/**
 * What a shell line can hide from a pattern: a substitution, a backtick, a process substitution,
 * an escape or a quote inside a word. Asked about whenever a rule watches commands, after the
 * allowlist's allows, so the runner's matcher reads the line itself.
 */
const UNREADABLE_SHELL: readonly string[] = ["*$(*", "*`*", "*<(*", "*>(*", "*\\*", '*"*', "*'*"];

/** The literal command an allowlist entry allows: the words alone, and the words with arguments. */
const allowsFor = (prefix: string): readonly string[] => {
  const words = parseCommandLine(prefix).segments[0] ?? [];
  if (words.length === 0 || words.some((word) => HAS_WILDCARD.test(word) || word.includes(" "))) {
    return [];
  }
  const line = words.join(" ");
  return [line, `${line} *`];
};

/** The MCP servers a rule covers: every profile server for `any`, the ones not read-only for `mcp-not-read-only`. */
const serversFor = (rule: ApprovalRule, servers: readonly LaunchMcpServer[]): readonly string[] => {
  switch (rule.match.kind) {
    case "any":
      return servers.map((server) => server.name);
    case "mcp-not-read-only":
      return servers.filter((server) => !server.readOnly).map((server) => server.name);
    case "path-glob":
    case "command-prefix":
    case "command-outside":
      return [];
    default:
      return rule.match satisfies never;
  }
};

export type PermissionInput = {
  readonly approvalRules: readonly ApprovalRule[];
  readonly mcpServers: readonly LaunchMcpServer[];
  /** Milestone 6: the task's kind. Absent: `code`. */
  readonly kind?: TaskKind;
  /** Milestone 14: the agent profile's role. Falls back to `profileRoleOfTaskKind(kind ?? "code")`. */
  readonly profileRole?: AgentProfileRole;
  /** Milestone 6: a refine profile that allows prototyping inside the box. Absent: `false`. */
  readonly allowPrototyping?: boolean;
  /** Milestone 6: the tool sets of ostra's MCP server for the task. Absent: no filter, as before milestone 6. */
  readonly tools?: readonly OstraToolSet[];
  /** The task's own folders outside OpenCode's project (`ownFolderPermissions`). Absent: none. */
  readonly ownFolders?: readonly string[];
};

/**
 * Milestone 6 (ADR 0028): whether a task's agent may edit files. A review task's never does; a
 * refine task's only when its profile allows prototyping (the built-in Refine profile doesn't); a
 * code task's always. The shell stays allowed for every kind: the box contains it (ADR 0031), and
 * a read-only kind's git proxy takes no push.
 */
export const editsAllowed = (kind: TaskKind, allowPrototyping: boolean, profileRole?: AgentProfileRole): boolean =>
  roleAllowsEdits({ kind, allowPrototyping, ...(profileRole === undefined ? {} : { profileRole }) });

/** Milestone 6's tools of ostra's server, each with the tool set that serves it (protocol minor 5). */
export const teamTools: readonly { readonly set: OstraToolSet; readonly tool: string }[] = [
  { set: "draft", tool: SUBMIT_DRAFT_TOOL },
  { set: "review", tool: SUBMIT_REVIEW_TOOL },
  { set: "environment", tool: PROPOSE_ENVIRONMENT_TOOL },
];

/**
 * Milestone 8's app tools (protocol minor 7, ADR 0068): `start_app`, `show_preview`,
 * `take_screenshot` and `record_app`, all of the `app` set. Like every tool of ostra's server they're
 * under no approval rule: "Reaching the network" asks before none of them, since they reach only
 * the box (its processes and its browser at the app's `localhost`), never a host outside it.
 */
export const appTools: readonly { readonly set: OstraToolSet; readonly tool: string }[] = appToolNames.map((tool) => ({ set: "app", tool }));

/** The tools of ostra's server that a tool set must name to be offered: milestone 6's and milestone 8's. */
export const setTools: readonly { readonly set: OstraToolSet; readonly tool: string }[] = [...teamTools, ...appTools];

/**
 * The deny for each of ostra's tools the task's tool sets don't name (`ostra_<tool>`): OpenCode then
 * offers it to no agent of the task, so a code task never sees `submit_review`, and a task whose
 * spec has no `"app"` never sees `take_screenshot`, even if a server lists them. The sidecar serves
 * only the task's sets too; this is the adapter's own half.
 */
const ALL_SET_TOOL_SETS: readonly OstraToolSet[] = ["draft", "review", "environment", "app"];

/**
 * The deny for each of ostra's tools the role or task's tool sets forbid (`ostra_<tool>`):
 * OpenCode then offers it to no agent of the task.
 */
export const toolFilterPermissions = (
  tools: readonly OstraToolSet[],
  options?: { readonly kind?: TaskKind; readonly profileRole?: AgentProfileRole },
): readonly OpenCodePermission[] => {
  const deniedSets = new Set(deniedOstraToolSets({ ...options, tools }, ALL_SET_TOOL_SETS));
  return setTools.filter((entry) => deniedSets.has(entry.set)).map((entry) => ({ action: `${OSTRA_MCP_SERVER}_${entry.tool}`, resource: "*", effect: "deny" as const }));
};

const roleToolFilterPermissions = (input: Pick<PermissionInput, "kind" | "profileRole" | "tools">): readonly OpenCodePermission[] => {
  const deniedSets = new Set(deniedOstraToolSets(input, ALL_SET_TOOL_SETS));
  return setTools.filter((entry) => deniedSets.has(entry.set)).map((entry) => ({ action: `${OSTRA_MCP_SERVER}_${entry.tool}`, resource: "*", effect: "deny" as const }));
};

/**
 * The task's permissions in OpenCode's order (ADR 0049): everything allowed, then each rule as
 * `ask`, then `external_directory` denied, so it wins over all of them, and last the task's own
 * folders allowed (`ownFolderPermissions`).
 */
export const buildPermissions = (input: PermissionInput): readonly OpenCodePermission[] => {
  const { approvalRules, mcpServers } = input;
  const asks: OpenCodePermission[] = [];
  // "A command outside an allowlist": every command asks, then the allowlist goes on. With several
  // such rules a command must be inside all of them, so only a prefix every allowlist holds is allowed.
  const allowlists = approvalRules.flatMap((rule) => (rule.tool === "execute" && rule.match.kind === "command-outside" ? [rule.match.allowlist] : []));
  const allowlisted: OpenCodePermission[] = [];
  if (allowlists.length > 0) {
    allowlisted.push({ action: "shell", resource: "*", effect: "ask" });
    const prefixes = [...new Set(allowlists.flat())];
    for (const prefix of prefixes) {
      if (allowlists.every((allowlist) => !commandOutsideAllowlist(prefix, allowlist))) {
        for (const resource of allowsFor(prefix)) {
          allowlisted.push({ action: "shell", resource, effect: "allow" });
        }
      }
    }
  }
  let watchesCommands = allowlists.length > 0;
  for (const rule of approvalRules) {
    switch (rule.tool) {
      case "edit":
        asks.push({ action: "edit", resource: rule.match.kind === "path-glob" ? globToResource(rule.match.glob) : "*", effect: "ask" });
        break;
      case "execute":
        watchesCommands = true;
        if (rule.match.kind === "command-prefix") {
          for (const prefix of rule.match.prefixes) {
            const resource = prefixToResource(prefix);
            if (resource !== null) {
              asks.push({ action: "shell", resource, effect: "ask" });
            }
          }
        } else if (rule.match.kind === "any") {
          asks.push({ action: "shell", resource: "*", effect: "ask" });
        }
        break;
      case "fetch":
        // The network: a page, and a web search, which reaches it too.
        asks.push({ action: "webfetch", resource: "*", effect: "ask" }, { action: "websearch", resource: "*", effect: "ask" });
        break;
      case "mcp":
        for (const server of serversFor(rule, mcpServers)) {
          asks.push({ action: `${server}_*`, resource: "*", effect: "ask" });
        }
        break;
      default:
        rule.tool satisfies never;
    }
  }
  const unreadable: OpenCodePermission[] = watchesCommands ? UNREADABLE_SHELL.map((resource) => ({ action: "shell", resource, effect: "ask" })) : [];
  // Milestone 6 & Milestone 14: role-isolated edits denied after every ask, so no rule's ask lets one
  // through; and ostra's tools forbidden for the role or omitted from the task's tool sets.
  const readOnly: OpenCodePermission[] = editsAllowed(input.kind ?? "code", input.allowPrototyping ?? false, input.profileRole)
    ? []
    : [{ action: "edit", resource: "*", effect: "deny" }];
  const filtered = roleToolFilterPermissions(input);
  const [allowAll, denyOutside] = permissionRules;
  return [allowAll, ...allowlisted, ...asks, ...unreadable, ...readOnly, ...filtered, denyOutside, ...ownFolderPermissions(input.ownFolders ?? [])];
};

/**
 * A shell that runs the read-only list alone (`PLAN_MODE_READ_ONLY_COMMANDS`): every other command
 * denied, and so is anything a listed command could still be made to do (write a file through a
 * redirection, run another command). `listed` is what the listed commands get: `allow`, or `ask`.
 */
const readOnlyShell = (listed: "allow" | "ask"): readonly OpenCodePermission[] => [
  { action: "shell", resource: "*", effect: "deny" },
  ...PLAN_MODE_READ_ONLY_COMMANDS.flatMap((command) => allowsFor(command).map((resource) => ({ action: "shell", resource, effect: listed }))),
  ...["*>*", "*$(*", "*`*", "*<(*"].map((resource) => ({ action: "shell", resource, effect: "deny" as const })),
];

/**
 * What OpenCode's plan agent may not do, on top of its own refusal of edits (ADR 0049, F-063): a
 * command outside the read-only list, a write through a redirection, a fetch, a web search, a
 * subagent (which could edit), and a tool of an MCP server that isn't read-only. Written as the
 * plan agent's own permissions, which OpenCode checks after the task's.
 */
export const planModePermissions = (mcpServers: readonly LaunchMcpServer[]): readonly OpenCodePermission[] => [
  { action: "edit", resource: "*", effect: "deny" },
  ...readOnlyShell("allow"),
  { action: "webfetch", resource: "*", effect: "deny" },
  { action: "websearch", resource: "*", effect: "deny" },
  { action: "subagent", resource: "*", effect: "deny" },
  ...mcpServers.filter((server) => !server.readOnly).map((server) => ({ action: `${server.name}_*`, resource: "*", effect: "deny" as const })),
];

/** OpenCode's read-only subagent, by its ID. */
export const EXPLORE_AGENT = "explore";

/**
 * OpenCode 2.3.2's own rules for its read-only `explore` subagent (`packages/core/src/plugin/agent.ts`
 * at tag v2.3.2), written as the agent's permissions in ostra's config, which OpenCode checks after
 * the task's: without them the task's `allow *` would win over its built-in denies, and explore
 * could edit (`research/opencode-subagents.md`, section 3). Mirrored rule for rule, with two
 * differences. OpenCode allows explore any command and asks it, in its prompt, to run read-only
 * ones; ostra allows the read-only list alone, as the plan agent has it, since any other command
 * could write. And `external_directory` stays denied but for the task's own folders, as for every
 * agent of a task. A profile's rule still reaches what explore may do: with a rule on commands,
 * each listed command asks, and with a rule on the network, a fetch or a web search asks; the
 * runner answers the requests no rule covers, as for any over-ask.
 */
export const explorePermissions = (approvalRules: readonly ApprovalRule[], ownFolders: readonly string[] = []): readonly OpenCodePermission[] => {
  const watchesCommands = approvalRules.some((rule) => rule.tool === "execute");
  const watchesFetches = approvalRules.some((rule) => rule.tool === "fetch");
  const [, denyOutside] = permissionRules;
  return [
    { action: "*", resource: "*", effect: "deny" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "webfetch", resource: "*", effect: watchesFetches ? "ask" : "allow" },
    { action: "websearch", resource: "*", effect: watchesFetches ? "ask" : "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
    { action: "subagent", resource: "*", effect: "deny" },
    ...readOnlyShell(watchesCommands ? "ask" : "allow"),
    denyOutside,
    ...ownFolderPermissions(ownFolders),
  ];
};

/** The OpenCode agent a mode runs as: its own plan agent, with the denies above, or its build agent. Their IDs are ostra's mode names. */
export const agentForMode = (mode: TurnMode): string => mode;
