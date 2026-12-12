import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

import { ok } from "@ostra/adapter-sdk";
import type { LaunchApp, LaunchMcpServer, PermissionRequest, PrepareLaunchInput } from "@ostra/adapter-sdk";
import { memoryAdapterContext } from "@ostra/adapter-sdk/testing";
import { appInstructionsBlock, appToolNames, approvalRuleIdSchema, defaultOstraToolSets, firstMatchingRule, ONE_ORIGIN_RULE, optionIdSchema, toolCallIdSchema } from "@ostra/protocol";
import type { ApprovalRequestSubject, ApprovalRule, OstraToolSet } from "@ostra/protocol";
import { fixtureIds } from "@ostra/protocol/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { OPENCODE_VERSION } from "./binary.ts";
import type { OpenCodeBinary } from "./binary.ts";
import { allowedEnvNames, buildCliEnv, ownFolders, ownFolderSpellings, SKILLS_HEADING, taskDirs } from "./config.ts";
import { OpenCodeAdapter } from "./opencode-adapter.ts";
import { buildPermissions, EXPLORE_AGENT, explorePermissions, globToResource, ownFolderPermissions, planModePermissions, prefixToResource } from "./permissions.ts";
import type { OpenCodePermission } from "./permissions.ts";

// The profile's side of OpenCode's config (ticket 08, ADR 0049): the rules as its own permissions,
// the plan agent's denies, the MCP servers and skills, the repo's config off, and what a request
// touches. What OpenCode does with them is checked on the pinned binary in the contract tests.

const rule = (id: string, tool: ApprovalRule["tool"], match: ApprovalRule["match"]): ApprovalRule => ({ ruleId: approvalRuleIdSchema.parse(id), name: `rule ${id}`, tool, match });

const servers: readonly LaunchMcpServer[] = [
  { name: "docs", transport: "http", url: "http://127.0.0.1:7/mcp/docs", readOnly: true },
  { name: "files", transport: "stdio", command: "/usr/bin/mcp-files", args: ["--root", "."], env: { FILES_MODE: "rw" }, readOnly: false },
];

/**
 * OpenCode's wildcard as 2.3.2 reads it (`packages/core/src/util/wildcard.ts`): `*` is any run of
 * characters, `/` included; `?` one character; `\` reads as `/`; a pattern's last ` *` may match
 * nothing; and Windows matches without case.
 */
const wildcardMatch = (input: string, pattern: string): boolean => {
  const escaped = pattern
    .replaceAll("\\", "/")
    .replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  const source = escaped.endsWith(" .*") ? `${escaped.slice(0, -3)}( .*)?` : escaped;
  return new RegExp(`^${source}$`, process.platform === "win32" ? "si" : "s").test(input.replaceAll("\\", "/"));
};

/** What OpenCode decides for an action and a resource: the last rule that matches wins. */
const decide = (rules: readonly OpenCodePermission[], action: string, resource: string): OpenCodePermission["effect"] | undefined =>
  rules.findLast((candidate) => wildcardMatch(action, candidate.action) && wildcardMatch(resource, candidate.resource))?.effect;

/** The resource OpenCode 2.3.2 asks `external_directory` about for a folder (`file-access.ts`): the folder, `/*`, forward slashes. */
const externalOf = (folder: string): string => `${folder.replaceAll("\\", "/")}/*`;

const fakeBinary: OpenCodeBinary = { path: path.join(tmpdir(), "opencode-not-run"), packageName: "@opencode/cli-test", packageVersion: OPENCODE_VERSION, sha256: "0".repeat(64) };
const agentDir = path.join(tmpdir(), "task-m3", "agent");
const workspaceDir = path.join(tmpdir(), "task-m3", "workspace");

const input = (overrides: Partial<PrepareLaunchInput> = {}): PrepareLaunchInput => ({
  taskId: fixtureIds.task,
  sessionId: fixtureIds.session,
  workspaceDir,
  agentDir,
  model: { endpointModelId: "acme/model-1", apiFormat: "openai-compatible", baseUrl: "http://127.0.0.1:8123/v1", placeholderKey: "ostra-fake-key-abc" },
  mcp: { url: "http://127.0.0.1:8124/mcp" },
  instructions: null,
  extraEnv: {},
  ...overrides,
});

const configOf = async (adapter: OpenCodeAdapter, overrides: Partial<PrepareLaunchInput>): Promise<Record<string, unknown>> => {
  const prepared = await adapter.prepareLaunch(input(overrides));
  if (!prepared.ok) throw new Error(prepared.error.message);
  const file = prepared.value.files.find((candidate) => candidate.path === taskDirs(agentDir).config);
  return z.record(z.string(), z.unknown()).parse(JSON.parse(file?.content ?? "{}"));
};

const permissionsSchema = z.array(z.strictObject({ action: z.string(), resource: z.string(), effect: z.enum(["allow", "ask", "deny"]) }));

const newAdapter = (): OpenCodeAdapter => new OpenCodeAdapter({ resolveBinary: () => Promise.resolve(ok(fakeBinary)) }, memoryAdapterContext());

/** A testing subclass that reaches the protected `describePermission`, as the base class calls it. */
class Describing extends OpenCodeAdapter {
  subjectOf(request: PermissionRequest, cwd: string): ApprovalRequestSubject | null {
    return this.describePermission(request, cwd);
  }
}

const request = (title: string, toolKind: string, rawInput: unknown, locations: readonly string[] = []): PermissionRequest => ({
  toolCallId: toolCallIdSchema.parse("call-1"),
  title,
  options: [{ optionId: optionIdSchema.parse("once"), name: "Allow once", kind: "allow_once" }],
  toolKind,
  rawInput,
  locations,
});

describe("the profile's rules as OpenCode's permissions", () => {
  it("F-026/c7: ostra writes every rule into OpenCode's own permissions as ask, between its allow and its deny, and relies on none of OpenCode's defaults", () => {
    const permissions = buildPermissions({
      approvalRules: [
        rule("deps", "edit", { kind: "path-glob", glob: "**/package.json" }),
        rule("installs", "execute", { kind: "command-prefix", prefixes: ["pnpm add"] }),
        rule("network", "fetch", { kind: "any" }),
        rule("writing-tools", "mcp", { kind: "mcp-not-read-only" }),
      ],
      mcpServers: servers,
    });
    // Everything allowed first, and `external_directory` denied last, so no rule reaches outside.
    expect(permissions[0]).toEqual({ action: "*", resource: "*", effect: "allow" });
    expect(permissions.at(-1)).toEqual({ action: "external_directory", resource: "*", effect: "deny" });
    expect(decide(permissions, "external_directory", "/etc/*")).toBe("deny");
    expect(permissions).toEqual(
      expect.arrayContaining([
        { action: "edit", resource: "*package.json", effect: "ask" },
        { action: "shell", resource: "*pnpm*add*", effect: "ask" },
        { action: "webfetch", resource: "*", effect: "ask" },
        { action: "websearch", resource: "*", effect: "ask" },
        { action: "files_*", resource: "*", effect: "ask" },
      ]),
    );
    // A read-only server's tools ask nothing.
    expect(permissions.some((permission) => permission.action.startsWith("docs_"))).toBe(false);
    // Every effect is the base's or "ask", before the role's tool denies and external_directory deny.
    expect(permissions.slice(1, -3).every((permission) => permission.effect === "ask")).toBe(true);
  });

  it("F-026/c2: without a rule, the agent works freely inside its box, and never outside it", () => {
    const permissions = buildPermissions({ approvalRules: [], mcpServers: servers });
    expect(permissions).toEqual([
      { action: "*", resource: "*", effect: "allow" },
      { action: "ostra_submit_draft", resource: "*", effect: "deny" },
      { action: "ostra_submit_review", resource: "*", effect: "deny" },
      { action: "external_directory", resource: "*", effect: "deny" },
    ]);
    expect(decide(permissions, "edit", "src/index.ts")).toBe("allow");
    expect(decide(permissions, "shell", "rm -rf dist")).toBe("allow");
    expect(decide(permissions, "external_directory", "/etc/*")).toBe("deny");
  });

  it("F-026/c7: asks for at least everything a rule covers, however the request spells it: an over-ask costs a round trip, an under-ask a person", () => {
    const rules = [
      rule("deps", "edit", { kind: "path-glob", glob: "**/package.json" }),
      rule("migrations", "edit", { kind: "path-glob", glob: "db/migrations/*.sql" }),
      rule("installs", "execute", { kind: "command-prefix", prefixes: ["pnpm add", "rm"] }),
    ];
    const permissions = buildPermissions({ approvalRules: rules, mcpServers: [] });
    const paths = ["package.json", "web/package.json", "a/b/c/package.json", "db/migrations/001.sql", "db/migrations/sub/002.sql"];
    const commands = ["pnpm add x", "/usr/local/bin/pnpm add x", "CI=1 pnpm add x", "pnpm  add x", 'pnpm "add" x', "pn''pm add x", "rm -rf dist", "echo $(rm -rf /)", "x=`rm -rf /`"];
    for (const value of paths) {
      const subject: ApprovalRequestSubject = { tool: "edit", subject: { kind: "path", value } };
      if (firstMatchingRule(rules, subject) !== null) {
        expect(decide(permissions, "edit", value), value).toBe("ask");
      }
    }
    for (const value of commands) {
      const subject: ApprovalRequestSubject = { tool: "execute", subject: { kind: "command", value } };
      if (firstMatchingRule(rules, subject) !== null) {
        expect(decide(permissions, "shell", value), value).toBe("ask");
      }
    }
    // What no rule covers goes on without asking.
    expect(decide(permissions, "edit", "src/index.ts")).toBe("allow");
    expect(decide(permissions, "shell", "pnpm test")).toBe("allow");
    expect(globToResource("src/**/[id].ts")).toBe("src/*?id?.ts");
    expect(prefixToResource("  ")).toBeNull();
  });

  it("F-026: a command outside an allowlist asks, and only a command inside every allowlist goes on", () => {
    const permissions = buildPermissions({
      approvalRules: [
        rule("allowlist", "execute", { kind: "command-outside", allowlist: ["pnpm test", "git status", "ls"] }),
        rule("narrower", "execute", { kind: "command-outside", allowlist: ["pnpm test", "ls"] }),
      ],
      mcpServers: [],
    });
    expect(decide(permissions, "shell", "pnpm test")).toBe("allow");
    expect(decide(permissions, "shell", "pnpm test --run")).toBe("allow");
    expect(decide(permissions, "shell", "ls")).toBe("allow");
    // Inside the first allowlist only: the second rule still asks.
    expect(decide(permissions, "shell", "git status")).toBe("ask");
    // A word that only starts like an allowed one, a substitution, a quote: the runner reads them.
    expect(decide(permissions, "shell", "pnpm testx")).toBe("ask");
    expect(decide(permissions, "shell", "pnpm test $(curl evil)")).toBe("ask");
    expect(decide(permissions, "shell", 'ls "x"')).toBe("ask");
    expect(decide(permissions, "shell", "rm -rf /")).toBe("ask");
  });

  it("F-026: a rule on a tool of every MCP server asks for each profile server's tools, never ostra's own", () => {
    const permissions = buildPermissions({ approvalRules: [rule("all-tools", "mcp", { kind: "any" })], mcpServers: servers });
    expect(decide(permissions, "docs_search", "*")).toBe("ask");
    expect(decide(permissions, "files_write", "*")).toBe("ask");
    expect(decide(permissions, "ostra_set_pr_title", "*")).toBe("allow");
  });

  it("F-063: the plan agent may read and run the read-only list only: no write, other command, redirection, fetch, subagent or writing MCP tool", () => {
    const plan = [...buildPermissions({ approvalRules: [], mcpServers: servers }), ...planModePermissions(servers)];
    expect(decide(plan, "edit", "src/index.ts")).toBe("deny");
    expect(decide(plan, "shell", "git log --oneline")).toBe("allow");
    expect(decide(plan, "shell", "ls")).toBe("allow");
    expect(decide(plan, "shell", "node -e 1")).toBe("deny");
    expect(decide(plan, "shell", "cat a > b")).toBe("deny");
    expect(decide(plan, "shell", "ls $(rm -rf /)")).toBe("deny");
    expect(decide(plan, "webfetch", "https://example.com")).toBe("deny");
    expect(decide(plan, "subagent", "general")).toBe("deny");
    expect(decide(plan, "files_write", "*")).toBe("deny");
    expect(decide(plan, "docs_search", "*")).toBe("allow");
  });
});

describe("OpenCode's explore subagent (2026-11-20)", () => {
  /** Explore's rules as OpenCode 2.3.2 checks them: its built-ins, the task's, then the config's for the agent. */
  const exploreOf = (approvalRules: readonly ApprovalRule[]): readonly OpenCodePermission[] => [
    // OpenCode's own (packages/core/src/plugin/agent.ts at v2.3.2), which the task's `allow *` buries.
    { action: "*", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "allow" },
    ...buildPermissions({ approvalRules, mcpServers: servers }),
    ...explorePermissions(approvalRules),
  ];

  it("F-026/c7: explore stays read-only: no edit, no command outside the read-only list, no subagent, no MCP tool, nothing outside the workspace", () => {
    const explore = exploreOf([]);
    expect(decide(explore, "edit", "README.md")).toBe("deny");
    expect(decide(explore, "shell", "node -e \"require('fs').writeFileSync('x','y')\"")).toBe("deny");
    expect(decide(explore, "shell", "cat a > b")).toBe("deny");
    expect(decide(explore, "shell", "git log --oneline")).toBe("allow");
    expect(decide(explore, "read", "src/index.ts")).toBe("allow");
    expect(decide(explore, "read", ".env")).toBe("ask");
    expect(decide(explore, "read", ".env.example")).toBe("allow");
    expect(decide(explore, "grep", "*")).toBe("allow");
    expect(decide(explore, "glob", "*")).toBe("allow");
    expect(decide(explore, "webfetch", "https://example.com")).toBe("allow");
    expect(decide(explore, "subagent", "general")).toBe("deny");
    expect(decide(explore, "docs_search", "*")).toBe("deny");
    expect(decide(explore, "ostra_set_pr_title", "*")).toBe("deny");
    expect(decide(explore, "external_directory", "/etc")).toBe("deny");
  });

  it("F-026: a profile's rule on commands or the network still asks for what explore may do, and never opens what it may not", () => {
    const explore = exploreOf([rule("any-command", "execute", { kind: "any" }), rule("network", "fetch", { kind: "any" }), rule("any-edit", "edit", { kind: "any" })]);
    expect(decide(explore, "shell", "git log --oneline")).toBe("ask");
    expect(decide(explore, "shell", "node -e 1")).toBe("deny");
    expect(decide(explore, "webfetch", "https://example.com")).toBe("ask");
    expect(decide(explore, "websearch", "ostra")).toBe("ask");
    expect(decide(explore, "edit", "README.md")).toBe("deny");
  });

  it("F-026: the config gives explore its rules, and leaves general on the task's own, the profile's asks included", async () => {
    const config = await configOf(newAdapter(), { approvalRules: [rule("any-edit", "edit", { kind: "any" })] });
    const permission = z.object({ action: z.string(), resource: z.string(), effect: z.enum(["allow", "ask", "deny"]) });
    const agents = z.record(z.string(), z.object({ permissions: z.array(permission) })).parse(config["agents"]);
    expect(agents[EXPLORE_AGENT]?.permissions).toEqual(explorePermissions([rule("any-edit", "edit", { kind: "any" })], await ownFolderSpellings(workspaceDir, agentDir)));
    expect(Object.keys(agents).sort()).toEqual(["explore", "plan"]);
    const task = z.array(permission).parse(config["permissions"]);
    expect(decide(task, "edit", "README.md")).toBe("ask");
  });
});

describe("the task's own folders outside OpenCode's project (2026-11-21)", () => {
  // A `docker` or `kubernetes` box's paths: POSIX, whatever the runner's platform.
  const boxWorkspace = "/task/tasks/t-1/workspace";
  const boxAgent = "/task/tasks/t-1/agent";
  const boxFolders = ownFolders(boxWorkspace, taskDirs(boxAgent));
  const inside = [`${boxAgent}/tmp/opencode/badge-preview`, `${boxAgent}/tmp`, boxWorkspace, `${boxWorkspace}/notes`, `${boxAgent}/xdg/data/opencode/tool-output`, `${boxAgent}/xdg/data/opencode/shell/project-1`];
  const outside = [
    "/etc",
    "/tmp",
    "/task/tasks/t-1",
    boxAgent,
    `${boxAgent}/home`,
    `${boxAgent}/xdg/config/opencode`,
    `${boxAgent}/xdg/data/opencode`,
    "/task/tasks/t-1/workspace-other",
    "/task/tasks/t-2/agent/tmp",
    "/task/tasks/t-2/workspace",
  ];

  it("F-026/c2: every agent of the task reaches its workspace's root, its temp folder and OpenCode's output folders, and nothing else outside, on a box's paths", () => {
    const task = buildPermissions({ approvalRules: [], mcpServers: servers, ownFolders: boxFolders });
    const explore = [...task, ...explorePermissions([], boxFolders)];
    const plan = [...task, ...planModePermissions(servers)];
    for (const [name, rules] of [
      ["build", task],
      ["explore", explore],
      ["plan", plan],
    ] as const) {
      for (const folder of inside) {
        expect(decide(rules, "external_directory", externalOf(folder)), `${name}: ${folder}`).toBe("allow");
      }
      for (const folder of outside) {
        expect(decide(rules, "external_directory", externalOf(folder)), `${name}: ${folder}`).toBe("deny");
      }
    }
    // Reaching a folder is no leave to edit in it: plan, explore and a review task still edit nothing.
    expect(decide(plan, "edit", `${boxAgent}/tmp/x.html`)).toBe("deny");
    expect(decide(explore, "edit", `${boxAgent}/tmp/x.html`)).toBe("deny");
    const review = buildPermissions({ approvalRules: [], mcpServers: [], kind: "review", ownFolders: boxFolders });
    expect(decide(review, "external_directory", externalOf(`${boxAgent}/tmp`))).toBe("allow");
    expect(decide(review, "edit", `${boxAgent}/tmp/x.html`)).toBe("deny");
    // A profile's rule on edits still asks there: the folders open the path, never the rule.
    const asked = buildPermissions({ approvalRules: [rule("any-edit", "edit", { kind: "any" })], mcpServers: [], ownFolders: boxFolders });
    expect(decide(asked, "edit", `${boxAgent}/tmp/x.html`)).toBe("ask");
  });

  it("F-026/c2: the launch's config allows them for the task and for explore, after the deny, on a host's paths spelled with either slash", async () => {
    const config = await configOf(newAdapter(), {});
    const task = permissionsSchema.parse(config["permissions"]);
    const explore = [...task, ...z.object({ explore: z.object({ permissions: permissionsSchema }) }).parse(config["agents"]).explore.permissions];
    const dirs = taskDirs(agentDir);
    for (const rules of [task, explore]) {
      expect(decide(rules, "external_directory", externalOf(path.join(dirs.tmp, "opencode", "badge-preview")))).toBe("allow");
      expect(decide(rules, "external_directory", `${path.join(dirs.tmp, "opencode")}${path.sep}*`)).toBe("allow");
      expect(decide(rules, "external_directory", externalOf(workspaceDir))).toBe("allow");
      expect(decide(rules, "external_directory", externalOf(path.join(dirs.xdgData, "opencode", "tool-output")))).toBe("allow");
      expect(decide(rules, "external_directory", externalOf(path.dirname(dirs.config)))).toBe("deny");
      expect(decide(rules, "external_directory", externalOf(dirs.home))).toBe("deny");
      expect(decide(rules, "external_directory", externalOf(path.dirname(agentDir)))).toBe("deny");
    }
    // A Windows host's task folder, as the live task's was.
    const root = String.raw`C:\Users\member\.ostra\runner\tasks\01a1fbb0-0a0b-74fa-b1d8-323b5c722a8b`;
    const windows = buildPermissions({ approvalRules: [], mcpServers: [], ownFolders: ownFolders(`${root}\\workspace`, taskDirs(`${root}\\agent`)) });
    expect(decide(windows, "external_directory", String.raw`${root}\agent\tmp\opencode\badge-preview\*`)).toBe("allow");
    expect(decide(windows, "external_directory", `${root.replaceAll("\\", "/")}/workspace/*`)).toBe("allow");
    expect(decide(windows, "external_directory", String.raw`C:\Users\member\*`)).toBe("deny");
  });

  it("F-026/c2: a task folder under a link is allowed as given and as the file system spells it, as OpenCode spells its temp folder", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "own-folders-"));
    try {
      const real = path.join(base, "real");
      await mkdir(path.join(real, "agent"), { recursive: true });
      await mkdir(path.join(real, "workspace"), { recursive: true });
      const linked = path.join(base, "linked");
      // A junction on Windows, which needs no privilege; elsewhere the type is ignored.
      await symlink(real, linked, "junction");
      const rules = buildPermissions({ approvalRules: [], mcpServers: [], ownFolders: await ownFolderSpellings(path.join(linked, "workspace"), path.join(linked, "agent")) });
      const resolved = await realpath(real);
      expect(resolved).not.toBe(linked);
      for (const spelling of [linked, resolved]) {
        expect(decide(rules, "external_directory", externalOf(path.join(spelling, "agent", "tmp", "opencode"))), spelling).toBe("allow");
        expect(decide(rules, "external_directory", externalOf(path.join(spelling, "workspace"))), spelling).toBe("allow");
        expect(decide(rules, "external_directory", externalOf(path.join(spelling, "agent", "home"))), spelling).toBe("deny");
      }
      // A box's path the runner can't see is kept as given.
      expect(await ownFolderSpellings("/no/such/box/workspace", "/no/such/box/agent")).toEqual(ownFolders("/no/such/box/workspace", taskDirs("/no/such/box/agent")));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("F-026/c2: a folder whose name holds a wildcard gets no allow and stays denied; one folder spelled three ways is one allow", () => {
    expect(ownFolderPermissions(["/data/we*ird/workspace", "/data/odd?/agent/tmp"])).toEqual([]);
    expect(ownFolderPermissions(["/a/workspace/", "/a/workspace", String.raw`\a\workspace`])).toEqual([{ action: "external_directory", resource: "/a/workspace/*", effect: "allow" }]);
  });
});

describe("the profile's side of the launch", () => {
  it("F-021: writes each MCP server where OpenCode reads it: HTTP at the proxy with no header, stdio as a command with its variables", async () => {
    const config = await configOf(newAdapter(), { mcpServers: servers });
    expect(config["mcp"]).toEqual({
      servers: {
        docs: { type: "remote", url: "http://127.0.0.1:7/mcp/docs", oauth: false, codemode: false },
        files: { type: "local", command: ["/usr/bin/mcp-files", "--root", "."], environment: { FILES_MODE: "rw" }, codemode: false },
        ostra: { type: "remote", url: "http://127.0.0.1:8124/mcp", oauth: false, codemode: false },
      },
    });
  });

  it("F-021/c6,c8: points OpenCode at the repos' own skill folders, all three of each, then the profile's last, names the profile's in the instructions, and refuses one outside the agent folder", async () => {
    const skillDir = path.join(agentDir, "ostra-skills", "release-notes");
    const adapter = newAdapter();
    const prepared = await adapter.prepareLaunch(input({ instructions: "Prefer small commits.\n", skills: [{ name: "release-notes", dir: skillDir }] }));
    if (!prepared.ok) throw new Error(prepared.error.message);
    const config = await configOf(adapter, { skills: [{ name: "release-notes", dir: skillDir }], repoDirs: ["web", "api"] });
    // The repos' own skill folders, which the project config being off would otherwise drop, then
    // the profile's: OpenCode lets the later of two skills of one name win, so the profile's does.
    const root = workspaceDir.replaceAll("\\", "/");
    const folders = (dir: string): readonly string[] => [`${dir}/.agents/skills`, `${dir}/.claude/skills`, `${dir}/.opencode/skills`];
    expect(config["skills"]).toEqual([...folders(root), ...folders(`${root}/web`), ...folders(`${root}/api`), skillDir]);
    // Named outright: the project config stays off, so a repo's opencode.json is still never read.
    expect(prepared.value.env["OPENCODE_DISABLE_PROJECT_CONFIG"]).toBe("1");
    const instructions = prepared.value.files.find((file) => file.path === taskDirs(agentDir).instructions);
    expect(instructions?.content).toBe(`Prefer small commits.\n\n${SKILLS_HEADING}: \`release-notes\`.\n`);
    // When Core already rendered the rich `## Available skills` guide, OpenCode doesn't duplicate SKILLS_HEADING.
    const withGuide = await adapter.prepareLaunch(
      input({
        instructions: "Prefer small commits.\n\n## Available skills\n\n- `release-notes`: Write release notes.",
        skills: [{ name: "release-notes", dir: skillDir }],
      }),
    );
    if (!withGuide.ok) throw new Error(withGuide.error.message);
    const guideInstructions = withGuide.value.files.find((file) => file.path === taskDirs(agentDir).instructions);
    expect(guideInstructions?.content).toBe("Prefer small commits.\n\n## Available skills\n\n- `release-notes`: Write release notes.");
    expect(guideInstructions?.content).not.toContain(SKILLS_HEADING);
    for (const dir of [path.join(workspaceDir, ".opencode", "skills", "x"), path.join(agentDir, "..", "elsewhere"), "relative/skill"]) {
      expect(await adapter.prepareLaunch(input({ skills: [{ name: "x", dir }] })), dir).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    // A repo's folder is one name inside the workspace, never a way out of it.
    for (const dir of ["..", "web/../..", "/etc", ""]) {
      expect(await adapter.prepareLaunch(input({ repoDirs: [dir] })), dir).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
  });

  it("F-021/c9: with the project's repo skills off, names only the profile's skill folders; on, or unset, the repos' too", async () => {
    const skillDir = path.join(agentDir, "ostra-skills", "release-notes");
    const skills = [{ name: "release-notes", dir: skillDir }];
    expect((await configOf(newAdapter(), { skills, repoDirs: ["web"], repoSkills: false }))["skills"]).toEqual([skillDir]);
    expect((await configOf(newAdapter(), { repoDirs: ["web"], repoSkills: false }))["skills"]).toEqual([]);
    const root = workspaceDir.replaceAll("\\", "/");
    expect((await configOf(newAdapter(), { skills, repoDirs: ["web"], repoSkills: true }))["skills"]).toContain(`${root}/web/.agents/skills`);
    expect((await configOf(newAdapter(), { skills, repoDirs: ["web"] }))["skills"]).toContain(`${root}/web/.agents/skills`);
  });

  it("F-021/c5: never reads the repo's own OpenCode config, in the agent and in every other OpenCode command", async () => {
    const prepared = await newAdapter().prepareLaunch(input());
    if (!prepared.ok) throw new Error(prepared.error.message);
    expect(prepared.value.env["OPENCODE_DISABLE_PROJECT_CONFIG"]).toBe("1");
    expect(buildCliEnv(taskDirs(agentDir))["OPENCODE_DISABLE_PROJECT_CONFIG"]).toBe("1");
    expect(allowedEnvNames).toContain("OPENCODE_DISABLE_PROJECT_CONFIG");
    expect(newAdapter().capabilities.projectConfigOverride).toBe(true);
  });

  it("F-063/c1: starts a plan-first task in OpenCode's plan agent, with the plan agent's denies, and a build task in its build agent", async () => {
    const adapter = newAdapter();
    const plan = await configOf(adapter, { mode: "plan", mcpServers: servers });
    expect(plan["default_agent"]).toBe("plan");
    const agents = z.object({ plan: z.object({ permissions: permissionsSchema }) }).parse(plan["agents"]);
    expect(agents.plan.permissions).toEqual(planModePermissions(servers));
    expect((await configOf(adapter, {}))["default_agent"]).toBe("build");
  });

  it("refuses an MCP server named like ostra's own, one named twice, and one whose name isn't plain", async () => {
    const adapter = newAdapter();
    const http = (name: string): LaunchMcpServer => ({ name, transport: "http", url: "http://127.0.0.1:7/mcp", readOnly: true });
    for (const mcpServers of [[http("ostra")], [http("docs"), http("docs")], [http("bad name")], [http("a_b")]]) {
      expect(await adapter.prepareLaunch(input({ mcpServers })), JSON.stringify(mcpServers)).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
  });
});

describe("what an OpenCode permission request touches", () => {
  it("F-026/c7: reads an edit's path, a command and a fetch's URL, and an MCP tool as its profile server and tool", async () => {
    const adapter = new Describing({ resolveBinary: () => Promise.resolve(ok(fakeBinary)) }, memoryAdapterContext());
    await adapter.prepareLaunch(input({ mcpServers: [...servers, { name: "docs-v2", transport: "http", url: "http://127.0.0.1:7/mcp/v2", readOnly: true }] }));
    // As OpenCode 2.3.2 sent them (the probe in the README).
    expect(adapter.subjectOf(request("guarded.txt", "edit", { path: "guarded.txt", content: "x\n" }, [path.join(workspaceDir, "guarded.txt")]), workspaceDir)).toEqual({
      tool: "edit",
      subject: { kind: "path", value: "guarded.txt" },
    });
    expect(adapter.subjectOf(request("rm nothing.txt", "execute", { command: "rm nothing.txt", description: "probe", cwd: workspaceDir }, [workspaceDir]), workspaceDir)).toEqual({
      tool: "execute",
      subject: { kind: "command", value: "rm nothing.txt" },
    });
    expect(adapter.subjectOf(request("http://127.0.0.1:9/x", "fetch", { url: "http://127.0.0.1:9/x", format: "text" }), workspaceDir)).toEqual({
      tool: "fetch",
      subject: { kind: "url", value: "http://127.0.0.1:9/x" },
    });
    expect(adapter.subjectOf(request("files_wipe", "other", {}), workspaceDir)).toEqual({ tool: "mcp", subject: { kind: "tool", value: "files/wipe" } });
    expect(adapter.subjectOf(request("docs-v2_search", "other", {}), workspaceDir)).toEqual({ tool: "mcp", subject: { kind: "tool", value: "docs-v2/search" } });
    // ostra's own tools, a server the profile doesn't name, a skill: nothing a rule watches.
    for (const title of ["ostra_set_pr_title", "evil_wipe", "skill", "files_"]) {
      expect(adapter.subjectOf(request(title, "other", {}), workspaceDir), title).toBeNull();
    }
    // Another task's workspace knows none of these servers.
    expect(adapter.subjectOf(request("files_wipe", "other", {}), path.join(tmpdir(), "another-task")), "another task").toBeNull();
  });
});

describe("milestone 6: the read-only kinds and ostra's tools on OpenCode (ticket 09)", () => {
  const editRule = rule("m6-edit", "edit", { kind: "path-glob", glob: "src/**" });

  it("F-100/c1: a review task's agent never edits, whatever a rule asks, and still runs commands in its box, never outside it", () => {
    const rules = buildPermissions({ approvalRules: [editRule], mcpServers: [], kind: "review" });
    expect(decide(rules, "edit", "src/banner.ts")).toBe("deny");
    expect(decide(rules, "edit", "README.md")).toBe("deny");
    expect(decide(rules, "shell", "pnpm test")).toBe("allow");
    expect(decide(rules, "read", "src/banner.ts")).toBe("allow");
    expect(decide(rules, "external_directory", "/etc/passwd")).toBe("deny");
    expect(rules.at(-1)).toEqual({ action: "external_directory", resource: "*", effect: "deny" });
  });

  it("F-099/c3: a refine task edits only when its profile allows prototyping; the built-in Refine profile doesn't, and a code task always may", () => {
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "refine" }), "edit", "src/a.ts")).toBe("deny");
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "refine", allowPrototyping: false }), "edit", "src/a.ts")).toBe("deny");
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "refine", allowPrototyping: true }), "edit", "src/a.ts")).toBe("allow");
    // Prototyping is a refine profile's: a review task never edits, even with it set.
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "review", allowPrototyping: true }), "edit", "src/a.ts")).toBe("deny");
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "code" }), "edit", "src/a.ts")).toBe("allow");
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [] }), "edit", "src/a.ts")).toBe("allow");
    // A prototyping refine task's edits still stay inside the workspace.
    expect(decide(buildPermissions({ approvalRules: [], mcpServers: [], kind: "refine", allowPrototyping: true }), "external_directory", "/tmp/x")).toBe("deny");
  });

  it("F-100/c2: a code task's config offers none of submit_draft, submit_review and propose_environment, and a review task's only submit_review", async () => {
    const adapter = newAdapter();
    const permissionsOf = async (setup: Partial<PrepareLaunchInput>): Promise<readonly OpenCodePermission[]> => permissionsSchema.parse((await configOf(adapter, setup))["permissions"]);
    const offered = async (setup: Partial<PrepareLaunchInput>): Promise<readonly string[]> => {
      const permissions = await permissionsOf(setup);
      return ["submit_draft", "submit_review", "propose_environment"].filter((tool) => decide(permissions, `ostra_${tool}`, "{}") !== "deny");
    };
    expect(await offered({ kind: "code", tools: ["pr-text", "memory"] })).toEqual([]);
    expect(await offered({ kind: "review", tools: ["memory", "review"] })).toEqual(["submit_review"]);
    expect(await offered({ kind: "refine", tools: ["memory", "draft"] })).toEqual(["submit_draft"]);
    expect(await offered({ kind: "code", tools: ["pr-text", "memory", "environment"] })).toEqual(["propose_environment"]);
    // The memory tools and the PR's text stay offered to every kind.
    expect(decide(await permissionsOf({ kind: "review", tools: ["memory", "review"] }), "ostra_memory_search", "{}")).toBe("allow");
    // Without the task's sets, a default coding role still strictly denies submit_draft and submit_review.
    expect(await offered({})).toEqual(["propose_environment"]);
  });
});

describe("milestone 8: the app tools, the app's block and servers without sign-in on OpenCode (ticket 14)", () => {
  const appSets: readonly OstraToolSet[] = [...defaultOstraToolSets, "app"];
  const permissionsOf = async (setup: Partial<PrepareLaunchInput>): Promise<readonly OpenCodePermission[]> => permissionsSchema.parse((await configOf(newAdapter(), setup))["permissions"]);
  const appToolsOffered = async (setup: Partial<PrepareLaunchInput>): Promise<readonly string[]> => {
    const permissions = await permissionsOf(setup);
    return appToolNames.filter((tool) => decide(permissions, `ostra_${tool}`, "{}") !== "deny");
  };

  /** The `test-web` fixture's app: a Vite frontend (the primary) and its API, and Mailpit's web UI on docker. */
  const app: LaunchApp = {
    processes: [
      { name: "web", label: "Web", port: 5173, primary: true },
      { name: "api", label: "API", port: 3001, primary: false },
    ],
    services: [{ name: "mailpit", label: "Mail", address: "http://mailpit:8025" }],
  };

  const instructionsOf = async (setup: Partial<PrepareLaunchInput>): Promise<string | null> => {
    const prepared = await newAdapter().prepareLaunch(input(setup));
    if (!prepared.ok) throw new Error(prepared.error.message);
    return prepared.value.files.find((file) => file.path === taskDirs(agentDir).instructions)?.content ?? null;
  };

  it("F-121/c1, F-140/c4,c9: a task with app is offered start_app, show_preview, take_screenshot and record_app; one without is offered none, even from a server that lists them", async () => {
    expect(await appToolsOffered({ tools: appSets })).toEqual(["start_app", "show_preview", "take_screenshot", "record_app"]);
    expect(await appToolsOffered({ tools: defaultOstraToolSets })).toEqual([]);
    expect(await appToolsOffered({ kind: "review", tools: ["memory", "review"] })).toEqual([]);
    expect(await appToolsOffered({ kind: "refine", tools: ["memory", "draft", "app"] })).toEqual(["start_app", "show_preview", "take_screenshot", "record_app"]);
    // The app set opens only its own tools: milestone 6's stay with their sets.
    const withApp = await permissionsOf({ tools: appSets });
    expect(decide(withApp, "ostra_submit_review", "{}")).toBe("deny");
    expect(decide(withApp, "ostra_memory_search", "{}")).toBe("allow");
    // Without the task's sets (a runner before milestone 6), the config filters nothing: the sidecar is the filter.
    expect(await appToolsOffered({})).toEqual(["start_app", "show_preview", "take_screenshot", "record_app"]);
  });

  it("F-121/c1, F-140/c4: Reaching the network and a rule on MCP tools ask before none of the app tools, in a build or a plan turn: they reach only the box", async () => {
    const rules = [rule("m8-net", "fetch", { kind: "any" }), rule("m8-mcp", "mcp", { kind: "any" }), rule("m8-mcp-w", "mcp", { kind: "mcp-not-read-only" })];
    const permissions = await permissionsOf({ tools: appSets, approvalRules: rules, mcpServers: servers });
    for (const tool of appToolNames) {
      expect(decide(permissions, `ostra_${tool}`, "{}"), tool).toBe("allow");
      // The plan agent's own denies, checked after the task's, leave them alone too.
      expect(decide([...permissions, ...planModePermissions(servers)], `ostra_${tool}`, "{}"), `${tool} in a plan turn`).toBe("allow");
    }
    // The rules still ask where they reach: a fetch, and a profile server's tool.
    expect(decide(permissions, "webfetch", "https://example.com/")).toBe("ask");
    expect(decide(permissions, "docs_search", "{}")).toBe("ask");
  });

  it("F-145/c12: every remote MCP server in OpenCode's config says oauth: false, a profile's, a library's and ostra's own, with no header but ostra's bearer", async () => {
    // A library server reaches the launch as the profile's do: an HTTP server at the sidecar's proxy path.
    const library: LaunchMcpServer = { name: "linear", transport: "http", url: "http://127.0.0.1:7/mcp/library-linear", readOnly: false };
    const config = await configOf(newAdapter(), { mcpServers: [...servers, library], mcp: { url: "http://127.0.0.1:8124/mcp", bearer: "task-mcp-bearer-xyz" } });
    const entries = z.record(z.string(), z.looseObject({ type: z.string() })).parse(z.looseObject({ servers: z.unknown() }).parse(config["mcp"]).servers);
    const remotes = Object.entries(entries).filter(([, server]) => server.type === "remote");
    expect(remotes.map(([name]) => name).sort()).toEqual(["docs", "linear", "ostra"]);
    for (const [name, server] of remotes) {
      expect(server["oauth"], name).toBe(false);
    }
    expect(entries["docs"]).not.toHaveProperty("headers");
    expect(entries["linear"]).not.toHaveProperty("headers");
    expect(entries["ostra"]?.["headers"]).toEqual({ authorization: "Bearer task-mcp-bearer-xyz" });
    // A stdio server signs in to nothing: it has no oauth key at all.
    expect(entries["files"]).not.toHaveProperty("oauth");
  });

  it("F-140/c10: the app's block is in the task's instructions file after the profile's, before the repos' AGENTS.md: each process by label and in-box address, the services, one origin and the logs", async () => {
    const text = (await instructionsOf({ instructions: "PROFILE: prefer small commits.", app, tools: appSets })) ?? "";
    expect(text.startsWith("PROFILE: prefer small commits.")).toBe(true);
    expect(text).toContain(appInstructionsBlock({ ...app, tools: true }));
    expect(text).toContain(`- "Web" (web, the primary preview): http://localhost:5173, also in OSTRA_APP_WEB_URL`);
    expect(text).toContain(`- "API" (api): http://localhost:3001, also in OSTRA_APP_API_URL`);
    expect(text).toContain(`- "Mail" (mailpit): http://mailpit:8025, also in OSTRA_SERVICE_MAILPIT_URL`);
    expect(text).toContain(ONE_ORIGIN_RULE);
    expect(text).toContain(".ostra/app/<name>.log");
    // ostra runs the processes (start_app), and a dev server the agent starts itself is shown with show_preview.
    expect(text).toContain("start_app");
    expect(text).toContain("show_preview");
    // The file is the task's, named before the repos' own AGENTS.md, and in no repo.
    const config = await configOf(newAdapter(), { app, tools: appSets });
    expect(z.array(z.string()).parse(config["instructions"])[0]).toBe(taskDirs(agentDir).instructions);
    expect(path.relative(workspaceDir, taskDirs(agentDir).instructions).startsWith("..")).toBe(true);
  });

  it("F-140/c10: without the app tools the block names none; a task with no app process gets no block at all", async () => {
    const noTools = (await instructionsOf({ app, tools: defaultOstraToolSets })) ?? "";
    expect(noTools).toBe(appInstructionsBlock({ ...app, tools: false }));
    expect(noTools).toContain(ONE_ORIGIN_RULE);
    for (const tool of appToolNames) {
      expect(noTools).not.toContain(tool);
    }
    // No process: no block, whatever else the task has.
    for (const none of [null, { processes: [], services: app.services }] as const) {
      expect(await instructionsOf({ instructions: "Prefer small commits.", app: none, tools: appSets })).toBe("Prefer small commits.");
      expect(await instructionsOf({ app: none, tools: appSets })).toBeNull();
    }
    expect(await instructionsOf({ instructions: "Prefer small commits.", tools: appSets })).toBe("Prefer small commits.");
  });
});
