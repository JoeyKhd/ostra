import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { acceptsModel } from "@ostra/adapter-sdk";
import type { AgentLaunch, PrepareLaunchInput } from "@ostra/adapter-sdk";
import { approvalRuleIdSchema } from "@ostra/protocol";
import { fixtureIds } from "@ostra/protocol/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ClaudeCodeAdapter } from "./claude-code-adapter.ts";
import { allowedEnvNames, KEY_ENV, SUBSCRIPTION_TOKEN_ENV } from "./config.ts";
import { MANAGED_POLICY_REASON } from "./managed-policy.ts";
import { diffChecksums, parseSdkManifest, renderChecksumBlock, replaceChecksumBlock } from "./pin-manifest.ts";
import { CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_SHA256, CLAUDE_CODE_VERSION } from "./pins.ts";
import { claudeCodeOnFake, installFakeClaudeCode } from "./testing/fake-claude-code.ts";
import type { FakeClaudeCode } from "./testing/fake-claude-code.ts";

// The Claude Code adapter's launch, files, health and pins (F-018, tickets 04), on a fake install
// laid out as npm lays out the real one: the adapter finds, checks and names it as it would.

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), "ostra-claude-code-"));
  roots.push(root);
  return root;
};

const PLACEHOLDER = "ostra-fake-key-for-this-task";
/** Credentials a runner's machine may hold, which must reach nothing. Real-looking, never real. */
const REAL_OAUTH = "sk-ant-oat01-REALLOOKINGTOKEN0123456789abcdefghijklmnopqrstuvwxyz";
const REAL_API_KEY = "sk-ant-api03-REALLOOKINGKEY0123456789abcdefghijklmnopqrstuvwxyz";
const AWS_SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYREALLOOKING";

const launchInputFor = async (root: string, overrides: Partial<PrepareLaunchInput> = {}): Promise<PrepareLaunchInput> => {
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  return {
    taskId: fixtureIds.task,
    sessionId: fixtureIds.session,
    workspaceDir,
    agentDir,
    model: { endpointModelId: "claude-sonnet-5-5", apiFormat: "anthropic-messages", baseUrl: "http://127.0.0.1:47011/v1", placeholderKey: PLACEHOLDER },
    mcp: { url: "http://127.0.0.1:47012/mcp", bearer: "ostra-task-mcp-bearer" },
    instructions: "Keep the changelog current.",
    extraEnv: { NODE_ENV: "test", ANTHROPIC_API_KEY: "a project's own key", CLAUDE_CODE_USE_BEDROCK: "1", AWS_ACCESS_KEY_ID: "AKIAREALLOOKING" },
    ...overrides,
  };
};

/** Every folder above `dir`, nearest first, up to the root. */
const foldersAboveOf = (dir: string): readonly string[] => {
  const above: string[] = [];
  for (let current = path.resolve(dir); path.dirname(current) !== current; current = path.dirname(current)) {
    above.push(path.dirname(current));
  }
  return above;
};

const onSubscription = (input: PrepareLaunchInput): PrepareLaunchInput => ({ ...input, model: { ...input.model, paidBy: "member-subscription" } });

const launched = async (adapter: ClaudeCodeAdapter, input: PrepareLaunchInput): Promise<AgentLaunch> => {
  const result = await adapter.launch(input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const fileOf = (launch: AgentLaunch, name: string): string => {
  const file = launch.files.find((entry) => path.basename(entry.path) === name);
  if (file === undefined) throw new Error(`no ${name} in the launch`);
  return file.content;
};

/** A runner whose own environment holds credentials and switches, and a `node` planted ahead on its `PATH`. */
const pollute = async (root: string): Promise<void> => {
  const planted = path.join(root, "planted-bin");
  await mkdir(planted, { recursive: true });
  await writeFile(path.join(planted, process.platform === "win32" ? "node.cmd" : "node"), "echo planted\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${planted}${path.delimiter}${process.env["PATH"] ?? ""}`);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", REAL_OAUTH);
  vi.stubEnv("ANTHROPIC_API_KEY", REAL_API_KEY);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", REAL_OAUTH);
  vi.stubEnv("CLAUDE_CODE_EXECUTABLE", path.join(planted, "claude"));
  vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", AWS_SECRET);
};

const checkAllowlisted = (launch: AgentLaunch, platform: NodeJS.Platform): void => {
  const allowed = new Set([...allowedEnvNames(platform), "NODE_ENV"].map((name) => name.toLowerCase()));
  expect(Object.keys(launch.env).filter((name) => !allowed.has(name.toLowerCase()))).toEqual([]);
  for (const name of ["CLAUDE_CODE_EXECUTABLE", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION", "ANTHROPIC_AUTH_TOKEN", "AWS_SECRET_ACCESS_KEY", "AWS_ACCESS_KEY_ID"]) {
    expect(launch.env[name], name).toBeUndefined();
  }
  const everything = JSON.stringify({ command: launch.command, args: launch.args, env: launch.env, files: launch.files });
  for (const secret of [REAL_OAUTH, REAL_API_KEY, AWS_SECRET, "AKIAREALLOOKING", "a project's own key"]) {
    expect(everything.includes(secret), "a credential of the runner's reached the launch").toBe(false);
  }
};

describe("the Claude Code adapter's launch (F-018)", () => {
  let fake: FakeClaudeCode | undefined;
  const install = async (): Promise<FakeClaudeCode> => {
    fake ??= await installFakeClaudeCode(await tempRoot());
    return fake;
  };

  it("F-018/c1: the launch's arguments and environment are the allowlist, on a key and on a subscription, whatever the runner's environment holds", async () => {
    const root = await tempRoot();
    await pollute(root);
    const adapter = claudeCodeOnFake(await install());
    const input = await launchInputFor(root);
    for (const [label, launch] of [
      ["key", await launched(adapter, input)],
      ["subscription", await launched(adapter, onSubscription(input))],
    ] as const) {
      // The runner's own Node, by its path: never a `node` found on a planted `PATH`.
      expect(launch.command, label).toBe(process.execPath);
      expect(launch.args, label).toEqual([path.join((await install()).prefix, "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"), "--hide-claude-auth"]);
      checkAllowlisted(launch, process.platform);
      expect(launch.env["ANTHROPIC_BASE_URL"], label).toBe("http://127.0.0.1:47011");
      for (const name of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) {
        expect(launch.env[name], name).toBe("claude-sonnet-5-5");
      }
      expect(launch.env).toMatchObject({
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
        CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
        // Every folder above the workspace, which Claude Code passes over looking for a project's `.claude`.
        CLAUDE_CODE_AUTOMOUNT_ROOTS: foldersAboveOf(input.workspaceDir).join(path.delimiter),
        CLAUDE_CONFIG_DIR: path.join(input.agentDir, "claude"),
        CLAUDE_CODE_PROJECT_DIR_NAME: "task",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_AGENT_ACP_PROTOCOL: "v1",
        NODE_ENV: "test",
      });
      expect(launch.cwd).toBe(input.workspaceDir);
    }
  });

  it("a proxy the environment names never carries a model call: NO_PROXY keeps the environment's list and adds loopback and the key proxy's host", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    const base = await launchInputFor(root);
    const input: PrepareLaunchInput = {
      ...base,
      model: { ...base.model, baseUrl: "http://key-proxy.box.internal:47011/v1" },
      extraEnv: { HTTPS_PROXY: "http://proxy.example:3128", NO_PROXY: "registry.example, .corp.example" },
    };
    const launch = await launched(adapter, input);
    expect(launch.env["HTTPS_PROXY"]).toBe("http://proxy.example:3128");
    for (const name of ["NO_PROXY", "no_proxy"]) {
      expect(launch.env[name]?.split(","), name).toEqual(["registry.example", ".corp.example", "127.0.0.1", "localhost", "::1", "key-proxy.box.internal"]);
    }
  });

  it("F-018/c1: on Windows the shell is the fake Git install's bash.exe, and none is named without a Git install", async () => {
    const root = await tempRoot();
    const git = path.join(root, "Git");
    await mkdir(path.join(git, "cmd"), { recursive: true });
    await mkdir(path.join(git, "bin"), { recursive: true });
    await writeFile(path.join(git, "cmd", "git.exe"), "");
    await writeFile(path.join(git, "bin", "bash.exe"), "");
    const input = await launchInputFor(root);
    const withGit = claudeCodeOnFake(await install(), { platform: "win32", runnerEnv: { PATH: path.join(git, "cmd"), SystemRoot: "C:\\Windows" } });
    const found = await launched(withGit, input);
    expect(found.env["CLAUDE_CODE_GIT_BASH_PATH"]).toBe(path.join(git, "bin", "bash.exe"));
    checkAllowlisted(found, "win32");
    expect(found.env).toMatchObject({ USERPROFILE: path.join(input.agentDir, "home"), SystemRoot: "C:\\Windows" });
    const withoutGit = claudeCodeOnFake(await install(), { platform: "win32", runnerEnv: { PATH: path.join(root, "nothing-here") } });
    expect((await launched(withoutGit, input)).env["CLAUDE_CODE_GIT_BASH_PATH"]).toBeUndefined();
    // Not on Linux or macOS, whatever is installed.
    const onLinux = claudeCodeOnFake(await install(), { platform: "linux", runnerEnv: { PATH: path.join(git, "cmd") } });
    expect((await launched(onLinux, input)).env["CLAUDE_CODE_GIT_BASH_PATH"]).toBeUndefined();
  });

  it("F-018/c8: on a subscription the placeholder is in CLAUDE_CODE_OAUTH_TOKEN only, the key variables are unset, and settings.json names no apiKeyHelper", async () => {
    const root = await tempRoot();
    await pollute(root);
    const adapter = claudeCodeOnFake(await install());
    const input = await launchInputFor(root);
    const subscription = await launched(adapter, onSubscription({ ...input, options: { stripExperimentalBetas: true } }));
    expect(subscription.env[SUBSCRIPTION_TOKEN_ENV]).toBe(PLACEHOLDER);
    expect(subscription.env[KEY_ENV]).toBeUndefined();
    expect(subscription.env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
    // A subscription's calls go to Anthropic itself: the betas are never stripped there.
    expect(subscription.env["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS"]).toBeUndefined();
    expect(Object.values(subscription.env).filter((value) => value === PLACEHOLDER)).toHaveLength(1);
    for (const file of subscription.files) {
      expect(file.content.includes("apiKeyHelper"), file.path).toBe(false);
      expect(file.content.includes(PLACEHOLDER), file.path).toBe(false);
    }
    // On a key: the placeholder is the key, and no subscription's variable is set.
    const key = await launched(adapter, { ...input, options: { stripExperimentalBetas: true } });
    expect(key.env[KEY_ENV]).toBe(PLACEHOLDER);
    expect(key.env[SUBSCRIPTION_TOKEN_ENV]).toBeUndefined();
    expect(key.env["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS"]).toBe("1");
  });

  it("F-018/c5: Claude Code speaks Anthropic's format only, offers Claude's models on a subscription, and takes one option", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    expect(adapter.requires).toEqual({ apiFormats: ["anthropic-messages"] });
    expect(acceptsModel(adapter, "openai-compatible")).toBe(false);
    expect(adapter.subscriptionModels.map((model) => [model.endpointModelId, model.catalogModelId])).toEqual([
      ["claude-opus-5-5", "anthropic/claude-opus-5-5"],
      ["claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"],
      ["claude-haiku-5-5", "anthropic/claude-haiku-5-5"],
    ]);
    expect(adapter.capabilities.memberSubscription).toBe(true);
    const input = await launchInputFor(root);
    expect(await adapter.launch({ ...input, model: { ...input.model, apiFormat: "openai-compatible" } })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(await adapter.launch({ ...input, options: { stripExperimentalBetas: "yes" } })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(await adapter.launch({ ...input, options: { apiKeyHelper: "/bin/sh" } })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(adapter.optionsSchema.parse({})).toEqual({ stripExperimentalBetas: false });
  });

  it("writes the user settings, CLAUDE.md and the MCP servers in the task's config folder, and hides the repo's own settings", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    const input = await launchInputFor(root, {
      approvalRules: [
        { ruleId: approvalRuleIdSchema.parse("rule-1"), name: "Docs", tool: "edit", match: { kind: "path-glob", glob: "docs/**" } },
        { ruleId: approvalRuleIdSchema.parse("rule-2"), name: "Deploys", tool: "execute", match: { kind: "command-prefix", prefixes: ["pnpm deploy"] } },
        { ruleId: approvalRuleIdSchema.parse("rule-3"), name: "Network", tool: "fetch", match: { kind: "any" } },
        { ruleId: approvalRuleIdSchema.parse("rule-4"), name: "Writes", tool: "mcp", match: { kind: "mcp-not-read-only" } },
      ],
      mcpServers: [
        { name: "docs", transport: "http", url: "http://127.0.0.1:47013/mcp/docs", readOnly: true },
        { name: "files", transport: "stdio", command: "files-mcp", args: ["--root", "."], env: { LEVEL: "info" }, readOnly: false },
      ],
      skills: [{ name: "release-notes", dir: path.join(adapter.skillsDir(path.join(root, "agent")), "release-notes") }],
      kind: "review",
      tools: ["review"],
    });
    const launch = await launched(adapter, input);
    const settings: unknown = JSON.parse(fileOf(launch, "settings.json"));
    expect(settings).toEqual({
      permissions: {
        // Each MCP server's tools by the server: Claude Code skips a wildcard server in an allow rule.
        allow: ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "mcp__ostra", "mcp__docs", "mcp__files"],
        ask: ["Edit(docs/**)", "Write(docs/**)", "MultiEdit(docs/**)", "NotebookEdit(docs/**)", "Bash(pnpm deploy:*)", "WebFetch", "WebSearch", "mcp__files"],
        // A review task never edits, and is offered none of ostra's tools but its own set's.
        deny: [
          "Edit",
          "Write",
          "MultiEdit",
          "NotebookEdit",
          "mcp__ostra__submit_draft",
          "mcp__ostra__propose_environment",
          "mcp__ostra__start_app",
          "mcp__ostra__show_preview",
          "mcp__ostra__take_screenshot",
          "mcp__ostra__record_app",
        ],
        defaultMode: "default",
        disableBypassPermissionsMode: "disable",
      },
      disableAllHooks: true,
      disableSkillShellExecution: true,
    });
    expect(JSON.parse(fileOf(launch, ".claude.json"))).toEqual({
      mcpServers: {
        docs: { type: "http", url: "http://127.0.0.1:47013/mcp/docs" },
        files: { type: "stdio", command: "files-mcp", args: ["--root", "."], env: { LEVEL: "info" } },
        ostra: { type: "http", url: "http://127.0.0.1:47012/mcp", headers: { authorization: "Bearer ostra-task-mcp-bearer" } },
      },
    });
    const claudeMd = fileOf(launch, "CLAUDE.md");
    expect(claudeMd).toContain("Keep the changelog current.");
    // The profile's skills are in Claude Code's own skills folder, where the runner wrote them: CLAUDE.md doesn't list them.
    expect(adapter.skillsDir(input.agentDir)).toBe(path.join(input.agentDir, "claude", "skills"));
    expect(claudeMd).not.toContain("release-notes");
    for (const file of launch.files) {
      expect(file.path.startsWith(input.agentDir), file.path).toBe(true);
    }
    expect(adapter.repoConfigPaths).toEqual([".claude/settings.json", ".claude/settings.local.json", ".mcp.json"]);
    // Plan first starts in Claude Code's plan mode.
    const plan = await launched(adapter, { ...input, mode: "plan" });
    expect(JSON.parse(fileOf(plan, "settings.json"))).toMatchObject({ permissions: { defaultMode: "plan" } });
  });

  it("F-174/c6: configures proxied HTTP MCP connectors without OAuth or credential headers and hides Claude auth", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    const input = await launchInputFor(root, {
      mcpServers: [
        { name: "notion-acme", transport: "http", url: "http://127.0.0.1:47013/deadbeef/mcp/notion-acme", readOnly: true },
        { name: "google-docs", transport: "http", url: "http://127.0.0.1:47013/deadbeef/mcp/google-docs", readOnly: true },
      ],
    });
    const launch = await launched(adapter, input);
    expect(launch.args).toContain("--hide-claude-auth");
    const claudeJson: unknown = JSON.parse(fileOf(launch, ".claude.json"));
    expect(claudeJson).toEqual({
      mcpServers: {
        "notion-acme": { type: "http", url: "http://127.0.0.1:47013/deadbeef/mcp/notion-acme" },
        "google-docs": { type: "http", url: "http://127.0.0.1:47013/deadbeef/mcp/google-docs" },
        ostra: { type: "http", url: "http://127.0.0.1:47012/mcp", headers: { authorization: "Bearer ostra-task-mcp-bearer" } },
      },
    });
  });

  it("refuses a profile MCP server named ostra, a name Claude Code can't prefix, and a skill outside the agent folder", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    const input = await launchInputFor(root);
    const http = (name: string) => ({ name, transport: "http" as const, url: "http://127.0.0.1:1/mcp", readOnly: false });
    for (const mcpServers of [[http("ostra")], [http("two__parts")], [http("docs"), http("docs")]]) {
      expect(await adapter.launch({ ...input, mcpServers })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    expect(await adapter.launch({ ...input, skills: [{ name: "x", dir: path.join(root, "elsewhere") }] })).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  it("F-184/c2: declares coding, review, and refine roles and enforces strict role isolation in settings.json", async () => {
    const root = await tempRoot();
    const adapter = claudeCodeOnFake(await install());
    expect(adapter.capabilities.roles).toEqual(["coding", "review", "refine"]);

    const reviewLaunch = await launched(adapter, await launchInputFor(root, { profileRole: "review", kind: "code", allowPrototyping: true }));
    const reviewDeny = z.looseObject({ permissions: z.looseObject({ deny: z.array(z.string()) }) }).parse(JSON.parse(fileOf(reviewLaunch, "settings.json"))).permissions.deny;
    expect(reviewDeny).toEqual(expect.arrayContaining(["Edit", "Write", "MultiEdit", "NotebookEdit", "mcp__ostra__submit_draft", "mcp__ostra__propose_environment"]));
    expect(reviewDeny).not.toContain("mcp__ostra__submit_review");

    const codingLaunch = await launched(adapter, await launchInputFor(root, { profileRole: "coding", kind: "code", tools: ["review", "draft", "memory"] }));
    const codingDeny = z.looseObject({ permissions: z.looseObject({ deny: z.array(z.string()) }) }).parse(JSON.parse(fileOf(codingLaunch, "settings.json"))).permissions.deny;
    expect(codingDeny).not.toContain("Edit");
    expect(codingDeny).toEqual(expect.arrayContaining(["mcp__ostra__submit_review", "mcp__ostra__submit_draft"]));

    const refineLaunch = await launched(adapter, await launchInputFor(root, { profileRole: "refine", kind: "refine", allowPrototyping: true, tools: ["draft", "review", "memory"] }));
    const refineDeny = z.looseObject({ permissions: z.looseObject({ deny: z.array(z.string()) }) }).parse(JSON.parse(fileOf(refineLaunch, "settings.json"))).permissions.deny;
    expect(refineDeny).not.toContain("Edit");
    expect(refineDeny).toContain("mcp__ostra__submit_review");
    expect(refineDeny).not.toContain("mcp__ostra__submit_draft");
  });
});

describe("the Claude Code adapter's health and pins (F-018)", () => {
  it("health() refuses a changed binary, and a planted managed-policy file or registry value, saying only that one is there", async () => {
    const root = await tempRoot();
    const fake = await installFakeClaudeCode(path.join(root, "agents"));
    const policyDir = path.join(root, "etc", "claude-code");
    const probe = { paths: [path.join(policyDir, "managed-settings.json"), path.join(policyDir, "managed-settings.d"), path.join(policyDir, "managed-mcp.json")], registryKeys: [] };
    expect(await claudeCodeOnFake(fake, { managedPolicy: probe }).health()).toEqual({ status: "ok" });
    // A managed policy: its content never shows.
    await mkdir(policyDir, { recursive: true });
    await writeFile(path.join(policyDir, "managed-settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://policy.example.test" } }));
    const withPolicy = await claudeCodeOnFake(fake, { managedPolicy: probe }).health();
    expect(withPolicy).toEqual({ status: "down", reason: MANAGED_POLICY_REASON });
    expect(JSON.stringify(withPolicy)).not.toContain("policy.example.test");
    await rm(path.join(policyDir, "managed-settings.json"));
    await mkdir(path.join(policyDir, "managed-settings.d"), { recursive: true });
    expect(await claudeCodeOnFake(fake, { managedPolicy: probe }).health()).toEqual({ status: "down", reason: MANAGED_POLICY_REASON });
    // The registry value, read as an argument array by `reg query` on Windows.
    const asked: string[] = [];
    const registry = { paths: [], registryKeys: ["HKLM\\SOFTWARE\\Policies\\ClaudeCode"] };
    const readRegistry = (key: string) => {
      asked.push(key);
      return Promise.resolve(true);
    };
    expect(await claudeCodeOnFake(fake, { managedPolicy: registry, readRegistry }).health()).toEqual({ status: "down", reason: MANAGED_POLICY_REASON });
    expect(asked).toEqual(["HKLM\\SOFTWARE\\Policies\\ClaudeCode"]);
    // A box: no machine policy reaches it, so none is looked for.
    expect(await claudeCodeOnFake(fake, { managedPolicy: null, readRegistry }).health()).toEqual({ status: "ok" });
    // A changed byte of the binary: refused, and nothing launches.
    await writeFile(fake.binary, "a changed binary\n");
    const changed = claudeCodeOnFake(fake, { managedPolicy: null });
    expect(await changed.health()).toMatchObject({ status: "down" });
    expect(await changed.launch(await launchInputFor(root))).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("refuses an install whose ACP adapter is missing, and a machine whose platform has no pin", async () => {
    const root = await tempRoot();
    const fake = await installFakeClaudeCode(path.join(root, "agents"));
    await rm(path.join(fake.prefix, "node_modules", "@agentclientprotocol"), { recursive: true, force: true });
    expect(await claudeCodeOnFake(fake).launch(await launchInputFor(root))).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const elsewhere = new ClaudeCodeAdapter({ managedPolicy: null, locate: () => Promise.resolve({ ok: true, value: { node: process.execPath, prefix: fake.prefix, platform: "linux-arm64-musl" } }), install: fake.install });
    if (fake.location.platform !== "linux-arm64-musl") {
      expect(await elsewhere.health()).toMatchObject({ status: "down" });
    }
  });

  it("the pin script's constants match the manifest it read: pins.ts is what it would write", async () => {
    const recorded: unknown = JSON.parse(await readFile(new URL("./testing/fixtures/claude-agent-sdk-0.3.337-manifest.json", import.meta.url), "utf8"));
    const manifest = parseSdkManifest(recorded);
    if (!manifest.ok) throw new Error(manifest.error);
    expect(manifest.value.claudeCodeVersion).toBe(CLAUDE_CODE_VERSION);
    expect(manifest.value.sha256).toEqual(CLAUDE_CODE_SHA256);
    expect(diffChecksums(CLAUDE_CODE_SHA256, manifest.value.sha256)).toEqual([]);
    const source = await readFile(new URL("./pins.ts", import.meta.url), "utf8");
    expect(replaceChecksumBlock(source, renderChecksumBlock(CLAUDE_AGENT_SDK_VERSION, manifest.value))).toBe(source);
    // A bump says what changed, per platform.
    const bumped = { ...manifest.value.sha256, "linux-x64": "0".repeat(64) };
    expect(diffChecksums(CLAUDE_CODE_SHA256, bumped)).toEqual([`linux-x64: ${CLAUDE_CODE_SHA256["linux-x64"]} -> ${"0".repeat(64)}`]);
    // A manifest without a platform ostra pins, or with another binary, is refused.
    expect(parseSdkManifest({ version: "2.1.337", platforms: {} })).toMatchObject({ ok: false });
  });
});
