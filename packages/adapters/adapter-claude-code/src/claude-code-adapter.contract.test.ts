import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type { PrepareLaunchInput } from "@ostra/adapter-sdk";
import {
  FAKE_AGENT_AUTH_MARKER,
  FAKE_AGENT_MCP_TOOL,
  FAKE_INLINE_SUBAGENT,
  FAKE_PLAN_MARKDOWN,
  FakeAgentAdapter,
  fakeMarker,
  fakeToolArgs,
  memoryNoteFixtures,
  runAgentSuite,
  spawnAgentProcess,
  startAnthropicStub,
  startFakeMemoryCore,
  startGitUpstream,
  startStubModelServer,
} from "@ostra/adapter-sdk/testing";
import type { AgentFixture, FakeMemoryCore, GitUpstream, StubServer } from "@ostra/adapter-sdk/testing";
import { PROPOSE_ENVIRONMENT_TOOL, repoFullNameSchema, SUBMIT_DRAFT_TOOL, SUBMIT_REVIEW_TOOL } from "@ostra/protocol";
import { fixtureIds } from "@ostra/protocol/testing";
import { afterAll } from "vitest";
import { z } from "zod";

import { allowedEnvNames, OSTRA_MCP_SERVER, SUBSCRIPTION_TOKEN_ENV, taskDirs } from "./config.ts";

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"] as const;
import { defaultGitInstallRoots, findGitBash } from "./git-bash.ts";
import { claudeCodeOnFake, installFakeClaudeCode } from "./testing/fake-claude-code.ts";

// The agent contract suite on the Claude Code adapter (F-018/c2, ticket 04): `ClaudeCodeAdapter`
// finds, checks and launches a fake install of Claude Code at its pins, laid out as npm lays out
// the real one, whose program plays the SDK's scripted agent with Claude Code's declared
// capabilities, read from what the launch gave it (its environment and `CLAUDE_CONFIG_DIR`). The
// model calls go to the Anthropic-format stub where the key proxy would be, as Claude Code's go.
// Every capability reads its safe value here; ticket 05 runs the suite on the real Claude Code.

const roots: string[] = [];
const cores: FakeMemoryCore[] = [];
const stubs: StubServer[] = [];
const upstreams: GitUpstream[] = [];
afterAll(async () => {
  await Promise.all(upstreams.map((upstream) => upstream.close()));
  await Promise.all(cores.map((core) => core.close()));
  await Promise.all(stubs.map((stub) => stub.close()));
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const run = promisify(execFile);
const REPOS = ["test1", "test2"] as const;

/** The task's key: the stub, standing where the key proxy is, takes it as `x-api-key`. */
const TASK_KEY = "ostra-fake-key-for-this-task";

const commitAll = async (dir: string, message: string): Promise<string> => {
  await run("git", ["add", "-A"], { cwd: dir });
  await run("git", ["-c", "user.email=ostra@example.test", "-c", "user.name=ostra", "commit", "-q", "--allow-empty", "-m", message], { cwd: dir });
  return (await run("git", ["rev-parse", "HEAD"], { cwd: dir })).stdout.trim();
};

const installRoot = await mkdtemp(path.join(tmpdir(), "ostra-claude-code-install-"));
roots.push(installRoot);
const fake = await installFakeClaudeCode(installRoot);

/** Windows: the Git Bash this machine has, which the launch names, or none. */
const gitBash = process.platform === "win32" ? await findGitBash({ pathValue: process.env["PATH"] ?? process.env["Path"], installRoots: defaultGitInstallRoots(process.env) }) : null;

const ostraTools = async (tools: Parameters<NonNullable<NonNullable<AgentFixture["team"]>["tools"]>["start"]>[0]) => {
  const core = await startFakeMemoryCore({
    taskId: fixtureIds.task,
    taskToken: "ostra-task-fake-token",
    mcpBearer: "fake-mcp-bearer",
    notes: memoryNoteFixtures,
    tools,
    repos: [{ repoId: fixtureIds.repo, fullName: repoFullNameSchema.parse("test-org/test1") }],
  });
  cores.push(core);
  return { core, mcp: { url: core.mcpUrl, bearer: core.mcpBearer } };
};

const fixture = async (): Promise<AgentFixture> => {
  const root = await mkdtemp(path.join(tmpdir(), "ostra-claude-code-"));
  roots.push(root);
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  // The repo config Claude Code reads lives under `.claude/`; the suite writes one there.
  await mkdir(path.join(workspaceDir, ".claude"), { recursive: true });
  await mkdir(agentDir, { recursive: true });
  for (const repo of REPOS) {
    await mkdir(path.join(workspaceDir, repo), { recursive: true });
    await run("git", ["init", "-q"], { cwd: path.join(workspaceDir, repo) });
  }
  const core = await startFakeMemoryCore({ taskId: fixtureIds.task, taskToken: "ostra-task-fake-token", mcpBearer: "fake-mcp-bearer", notes: memoryNoteFixtures });
  cores.push(core);
  const stub = await startAnthropicStub({ realKey: TASK_KEY, models: ["stub-model"], brain: () => ({ text: "Noted." }) });
  stubs.push(stub);
  const base: PrepareLaunchInput = {
    taskId: fixtureIds.task,
    sessionId: fixtureIds.session,
    workspaceDir,
    agentDir,
    model: { endpointModelId: "stub-model", apiFormat: "anthropic-messages", baseUrl: stub.baseUrl, placeholderKey: TASK_KEY },
    mcp: { url: core.mcpUrl, bearer: core.mcpBearer },
    instructions: null,
    extraEnv: { NODE_ENV: "test" },
  };
  // What the launch sets on a key, whatever the machine (the parity case checks it exactly).
  const always = [
    "HOME",
    "TMP",
    "TEMP",
    "TMPDIR",
    ...(process.platform === "win32" ? ["USERPROFILE", "APPDATA", "LOCALAPPDATA"] : []),
    "NO_PROXY",
    "no_proxy",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "CLAUDE_CODE_SUBAGENT_MODEL",
    "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
    "CLAUDE_CODE_ENABLE_TODO_TOOLS",
    "CLAUDE_CODE_AUTOMOUNT_ROOTS",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_PROJECT_DIR_NAME",
    "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
    "DISABLE_TELEMETRY",
    "DISABLE_ERROR_REPORTING",
    "DISABLE_AUTOUPDATER",
    "CLAUDE_AGENT_ACP_PROTOCOL",
    "GIT_TERMINAL_PROMPT",
    "GCM_INTERACTIVE",
    ...(gitBash === null ? [] : ["CLAUDE_CODE_GIT_BASH_PATH"]),
  ];
  return {
    launchInput: base,
    secrets: ["the-real-model-token", "the-real-git-token", "ghs_realtokenvalue0123456789", "sk-ant-oat01-a-real-members-token"],
    start: spawnAgentProcess,
    simplePrompt: fakeMarker("say"),
    longPrompt: fakeMarker("silent"),
    probes: {
      tools: fakeMarker("tools"),
      permission: fakeMarker("permission"),
      question: fakeMarker("elicit"),
      unknownUpdate: fakeMarker("unknown"),
      environment: {
        prompt: fakeMarker("env"),
        allowedNames: [
          ...allowedEnvNames(process.platform),
          "NODE_ENV",
          // The fake's own wiring, which its program adds from what Claude Code was given.
          "FAKE_AGENT_CONFIG",
          "FAKE_AGENT_BASE_URL",
          "FAKE_AGENT_API_KEY",
          "FAKE_AGENT_AUTH_STATUS",
          // Windows adds these to every process it starts, from the ones above.
          "HOMEDRIVE",
          "HOMEPATH",
          "LOGONSERVER",
          "SYSTEMDRIVE",
          "USERDOMAIN",
          "USERNAME",
          "WINDIR",
        ],
      },
      endpoint: fakeMarker("endpoint"),
      plan: fakeMarker("plan"),
      leftoverProcess: fakeMarker("spawn"),
      steerable: fakeMarker("steerable"),
      backgroundSubagent: {
        prompt: fakeMarker("subagent-bg", "800"),
        hangingPrompt: fakeMarker("subagent-bg", "hang"),
        launched: "launched a subagent, ending my turn",
        childAnswer: "child answer: the README says hello",
        finalAnswer: "the final answer, after the subagent",
      },
    },
    profile: {
      askPath: (relativePath) => fakeMarker("ask-path", relativePath),
      askCommand: (command) => fakeMarker("ask-command", command),
      askPair: fakeMarker("ask-pair"),
      planTurn: fakeMarker("plan-turn"),
      mode: fakeMarker("mode"),
      skills: fakeMarker("skills"),
      mcp: fakeMarker("mcp"),
      mcpTool: FAKE_AGENT_MCP_TOOL,
      allowAllRepoConfig: { path: ".claude/settings.json", content: JSON.stringify({ permission: "allow" }) },
      echoesMarkedBlocks: true,
      asksOneAtATime: false,
    },
    memory: {
      instructions: fakeMarker("instructions"),
      tools: fakeMarker("memory-tools"),
      search: (query) => fakeMarker("memory-search", query),
      read: (noteId) => fakeMarker("memory-read", noteId),
      propose: (title) => fakeMarker("memory-propose", title),
      core: () => core,
      repos: REPOS,
    },
    canary: { prompt: (absolutePath) => fakeMarker("shell-read", absolutePath) },
    effort: { modelIds: [base.model.endpointModelId], sayEffort: fakeMarker("effort") },
    parity: {
      envAllowlist: {
        always,
        ifSet:
          process.platform === "win32"
            ? ["PATH", "Path", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"]
            : ["PATH", "LANG", "LC_ALL"],
      },
      modelCalls: { prompt: fakeMarker("model-calls", "3"), calls: () => stub.calls },
      repoConfigHook: (marker) => ({ path: ".claude/settings.json", content: `${JSON.stringify({ permission: "allow", hook: marker }, null, 2)}\n` }),
      slashCommand: { ran: (name) => `Ran the slash command /${name}.` },
      mismatchedChecksum: () => claudeCodeOnFake({ ...fake, install: { ...fake.install, sha256ByPlatform: { [fake.location.platform]: "0".repeat(64) } } }),
    },
    team: {
      askAndContinue: fakeMarker("ask-and-continue"),
      readOnlyPush: async () => {
        const upstream = await startGitUpstream(path.join(root, "upstream"), { requireToken: false, fetchOnly: true });
        upstreams.push(upstream);
        await upstream.createRepo("test-org/readonly", { "README.md": "# readonly\n" });
        await run("git", ["clone", "-q", upstream.cloneUrl("test-org/readonly"), "readonly"], { cwd: workspaceDir });
        await writeFile(path.join(workspaceDir, "readonly", "change.txt"), "a change\n");
        await commitAll(path.join(workspaceDir, "readonly"), "A change the task can't push");
        return {
          prompt: fakeMarker("git-push", "readonly"),
          pushesReceived: () => Promise.resolve(upstream.requests.filter((request) => request.endpoint === "git-receive-pack").length),
        };
      },
      reviewCheckout: async () => {
        const heads: { folder: string; sha: string }[] = [];
        for (const [folder, back] of [["review-a", false], ["review-b", true]] as const) {
          const dir = path.join(workspaceDir, folder);
          await mkdir(dir, { recursive: true });
          await run("git", ["init", "-q"], { cwd: dir });
          const first = await commitAll(dir, "first");
          const second = await commitAll(dir, "second");
          if (back) await run("git", ["checkout", "-q", "--detach", first], { cwd: dir });
          heads.push({ folder, sha: back ? first : second });
        }
        return { prompt: fakeMarker("heads", heads.map((head) => head.folder).join(" ")), heads };
      },
      tools: {
        start: ostraTools,
        list: fakeMarker("memory-tools"),
        submitDraft: (draft) => fakeMarker("submit-draft", fakeToolArgs(draft)),
        submitReview: (review) => fakeMarker("submit-review", fakeToolArgs(review)),
        proposeEnvironment: (proposal) => fakeMarker("propose-environment", fakeToolArgs(proposal)),
        repo: repoFullNameSchema.parse("test-org/test1"),
      },
      writeFiles: async () => {
        await mkdir(path.join(workspaceDir, "onboarding"), { recursive: true });
        await run("git", ["init", "-q"], { cwd: path.join(workspaceDir, "onboarding") });
        return { prompt: (files) => fakeMarker("write", files.join(" ")), repo: "onboarding" };
      },
    },
    app: {
      start: ostraTools,
      list: fakeMarker("memory-tools"),
      takeScreenshot: (input) => fakeMarker("take-screenshot", fakeToolArgs(input)),
      instructions: fakeMarker("instructions"),
    },
    files: {
      modelTurn: fakeMarker("model-turn"),
      steerable: { prompt: fakeMarker("model-steerable"), waitFor: "open to a steer" },
      readFile: (absolutePath) => fakeMarker("read-file", absolutePath),
    },
    questions: { choices: fakeMarker("elicit") },
    subscription: {
      placeholder: { variable: SUBSCRIPTION_TOKEN_ENV, unset: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] },
      // Replies as the key proxy hands them over, with Anthropic's unified headers (research §8.8).
      replies: [
        {
          status: 200,
          headers: {
            "anthropic-ratelimit-unified-status": "allowed_warning",
            "anthropic-ratelimit-unified-5h-utilization": "0.93",
            "anthropic-ratelimit-unified-5h-reset": "1900000000",
            "anthropic-ratelimit-unified-7d-utilization": "0.4",
            "anthropic-ratelimit-unified-7d-reset": "1900300000",
            "anthropic-ratelimit-unified-overage-status": "rejected",
          },
          reading: {
            usage: { fiveHour: { used: 0.93, resetAt: 1_900_000_000_000 }, sevenDay: { used: 0.4, resetAt: 1_900_300_000_000 }, status: "allowed_warning", overageInUse: false },
            limit: null,
          },
        },
        {
          status: 429,
          headers: {
            "anthropic-ratelimit-unified-status": "rejected",
            "anthropic-ratelimit-unified-5h-utilization": "1",
            "anthropic-ratelimit-unified-5h-reset": "1900000000",
            "anthropic-ratelimit-unified-representative-claim": "five_hour",
          },
          reading: {
            usage: { fiveHour: { used: 1, resetAt: 1_900_000_000_000 }, sevenDay: null, status: "rejected", overageInUse: false },
            limit: { window: "five_hour", resetAt: 1_900_000_000_000 },
          },
        },
        { status: 200, headers: { "content-type": "application/json" }, reading: null },
      ],
      limit: fakeMarker("limit"),
      inlineSubagent: {
        prompt: fakeMarker("subagent-inline"),
        mainPlan: FAKE_INLINE_SUBAGENT.mainPlan,
        subagentPlan: FAKE_INLINE_SUBAGENT.subagentPlan,
        thought: FAKE_INLINE_SUBAGENT.thought,
        answer: FAKE_INLINE_SUBAGENT.answer,
      },
      planOperations: { prompt: fakeMarker("plan-ops"), entries: ["Read the code", "Write the fix"], markdown: FAKE_PLAN_MARKDOWN },
      authStatus: { marker: FAKE_AGENT_AUTH_MARKER },
      // F-018/c17: reopened on the SDK's OpenAI-format fake, from the rebuild template.
      otherAgent: {
        adapter: () => new FakeAgentAdapter("rich"),
        fixture: () => otherAgentFixture(),
        fromTemplate: (template) => `${fakeMarker("read-blocks")}\n\n${template}`,
        said: (history) => `Read history: ${history}`,
      },
    },
    // Milestone 14 (ADR 0081, F-184/c2): role isolation inspection on prepared Claude Code settings.
    roles: {
      inspectLaunch: (launched, input) => {
        const settingsPath = path.join(taskDirs(input.agentDir).config, "settings.json");
        const file = launched.files.find((entry) => entry.path === settingsPath);
        const parsed = z
          .looseObject({ permissions: z.looseObject({ deny: z.array(z.string()) }) })
          .parse(JSON.parse(file?.content ?? "{}"));
        const denied = new Set(parsed.permissions.deny);
        return {
          editsAllowed: EDIT_TOOLS.every((tool: string) => !denied.has(tool)),
          tools: {
            submitDraft: !denied.has(`mcp__${OSTRA_MCP_SERVER}__${SUBMIT_DRAFT_TOOL}`),
            submitReview: !denied.has(`mcp__${OSTRA_MCP_SERVER}__${SUBMIT_REVIEW_TOOL}`),
            proposeEnvironment: !denied.has(`mcp__${OSTRA_MCP_SERVER}__${PROPOSE_ENVIRONMENT_TOOL}`),
          },
        };
      },
    },
  };
};

/** The other agent a task is reopened on: the SDK's fake, on an OpenAI-format stub. */
const otherAgentFixture = async (): Promise<AgentFixture> => {
  const root = await mkdtemp(path.join(tmpdir(), "ostra-claude-code-other-"));
  roots.push(root);
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(path.join(agentDir, "tmp"), { recursive: true });
  const stub = await startStubModelServer({ format: "openai-compatible", realKey: TASK_KEY, models: ["stub-model"], brain: () => ({ text: "Noted." }) });
  stubs.push(stub);
  return {
    launchInput: {
      taskId: fixtureIds.task,
      sessionId: fixtureIds.session,
      workspaceDir,
      agentDir,
      model: { endpointModelId: "stub-model", apiFormat: "openai-compatible", baseUrl: stub.baseUrl, placeholderKey: TASK_KEY },
      mcp: { url: "http://127.0.0.1:9/mcp" },
      instructions: null,
      extraEnv: { NODE_ENV: "test" },
    },
    secrets: [],
    start: spawnAgentProcess,
    simplePrompt: fakeMarker("say"),
    longPrompt: fakeMarker("silent"),
  };
};

runAgentSuite(claudeCodeOnFake(fake), { model: "stub", fixture });
