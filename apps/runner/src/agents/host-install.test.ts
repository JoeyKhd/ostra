import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLogger, currentAgentPlatform, silentLogger } from "@ostra/adapter-sdk";
import type { AgentNpmInstall, AgentPlatform, LogRecord } from "@ostra/adapter-sdk";
import { packNpmPackage, startFakeNpmRegistry } from "@ostra/adapter-sdk/testing/net";
import type { FakeNpmRegistry, PackedPackage } from "@ostra/adapter-sdk/testing/net";
import { afterEach, describe, expect, it } from "vitest";
import { exitCodes, runCli } from "../cli/cli.ts";
import { createCapturingTerminal } from "../cli/terminal.ts";
import { createAgentSupply } from "./agent-supply.ts";
import type { AgentPrepareMode, AgentSource } from "./agent-supply.ts";
import { hostAgentPrefix, installAgentOnHost } from "./host-install.ts";
import type { HostInstallInput } from "./host-install.ts";
import { npmRunner, runNpm } from "./npm.ts";
import { hostClaudeCodeAdapter, hostClaudeCodeSource, openCodeSource } from "./sources.ts";

// Ticket 06 (F-018/c3, c4): Claude Code installed on a `host` runner by npm's real install, from
// the fake npm registry, with packages that stand in for the pinned ones under their real names:
// the ACP adapter with its entry, the Agent SDK whose optional dependency is this platform's
// binary package, and the ACP library. The binary's SHA-256 is the test's own pin.

const folders: string[] = [];
const registries: FakeNpmRegistry[] = [];
afterEach(async () => {
  await Promise.all(registries.splice(0).map((registry) => registry.close()));
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));
});

const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ostra-agents-"));
  folders.push(dir);
  return dir;
};

const PLATFORM: AgentPlatform = currentAgentPlatform() ?? "linux-x64";
const BINARY_PACKAGE = `@anthropic-ai/claude-agent-sdk-${PLATFORM}`;
const BINARY_FILE = PLATFORM.startsWith("win32-") ? "claude.exe" : "claude";
const BINARY = "#!/bin/sh\necho 'a stand-in for Claude Code'\n";
const BINARY_SHA256 = createHash("sha256").update(BINARY).digest("hex");

/** This platform's entry, typed as the pins' per-platform records are. */
const forPlatform = <T,>(value: T): Partial<Record<AgentPlatform, T>> => {
  const record: Partial<Record<AgentPlatform, T>> = {};
  record[PLATFORM] = value;
  return record;
};

/** The pins of the stand-in packages, as `CLAUDE_CODE_INSTALL` names the real ones. */
const testInstall = (sha256 = BINARY_SHA256): AgentNpmInstall => ({
  kind: "npm",
  version: "0.116.0",
  packages: [
    { name: "@agentclientprotocol/claude-agent-acp", version: "0.116.0" },
    { name: "@anthropic-ai/claude-agent-sdk", version: "0.3.337" },
    { name: "@agentclientprotocol/sdk", version: "2.13.2" },
  ],
  binary: { packageByPlatform: forPlatform(BINARY_PACKAGE), path: "claude" },
  sha256ByPlatform: forPlatform(sha256),
});

/** The stand-in packages; `withBinary: false` leaves the platform package out of the SDK's optional dependencies. */
const packages = async (options: { readonly withBinary?: boolean } = {}): Promise<readonly PackedPackage[]> => [
  await packNpmPackage(
    {
      name: "@agentclientprotocol/claude-agent-acp",
      version: "0.116.0",
      main: "dist/index.js",
      license: "Apache-2.0",
      dependencies: { "@anthropic-ai/claude-agent-sdk": "0.3.337", "@agentclientprotocol/sdk": "2.13.2" },
    },
    { "dist/index.js": "process.exit(0);\n" },
  ),
  await packNpmPackage(
    {
      name: "@anthropic-ai/claude-agent-sdk",
      version: "0.3.337",
      license: "SEE LICENSE IN README.md",
      ...(options.withBinary === false ? {} : { optionalDependencies: { [BINARY_PACKAGE]: "0.3.337" } }),
    },
    { "index.js": "module.exports = {};\n" },
  ),
  await packNpmPackage({ name: "@agentclientprotocol/sdk", version: "2.13.2", license: "Apache-2.0" }, { "index.js": "module.exports = {};\n" }),
  await packNpmPackage({ name: BINARY_PACKAGE, version: "0.3.337", license: "SEE LICENSE IN README.md" }, { [BINARY_FILE]: BINARY }),
];

const registryOf = async (packed: readonly PackedPackage[]): Promise<FakeNpmRegistry> => {
  const registry = await startFakeNpmRegistry(packed);
  registries.push(registry);
  return registry;
};

const inputOf = (agentsDir: string, registry: string, overrides: Partial<HostInstallInput> = {}): HostInstallInput => ({
  agent: "claude-code",
  install: testInstall(),
  agentsDir,
  registry,
  platform: PLATFORM,
  npm: runNpm,
  logger: silentLogger,
  ...overrides,
});

/** What's left in the agent's folder: only finished installs, never a staging folder. */
const leftIn = async (agentsDir: string): Promise<readonly string[]> => readdir(path.join(agentsDir, "claude-code")).catch((): string[] => []);

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);

const tarballsFetched = (registry: FakeNpmRegistry): number => registry.requests().filter((request) => request.path.endsWith(".tgz")).length;

describe("Claude Code installed on a host runner (F-018)", () => {
  it("F-018/c3: an install against the fake registry is reported ready: the pinned packages, no install scripts, the binary checked, moved into place, and found again without a download", async () => {
    const registry = await registryOf(await packages());
    const agentsDir = await tempDir();
    const installed = await installAgentOnHost(inputOf(agentsDir, registry.url));
    expect(installed).toMatchObject({ ok: true, digest: null, fresh: true });
    expect(installed.ok && (installed.sizeBytes ?? 0) > 0).toBe(true);
    const prefix = hostAgentPrefix(agentsDir, "claude-code", "0.116.0");
    expect(await exists(path.join(prefix, "node_modules", ...BINARY_PACKAGE.split("/"), BINARY_FILE))).toBe(true);
    expect(await exists(path.join(prefix, "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"))).toBe(true);
    expect(await leftIn(agentsDir)).toEqual(["0.116.0"]);
    // Only the four packages were asked for, at the pinned versions' tarballs.
    const names = new Set(registry.requests().map((request) => request.path.replace(/\/-\/.*$/, "")));
    expect([...names].sort()).toEqual(["/@agentclientprotocol/claude-agent-acp", "/@agentclientprotocol/sdk", "/@anthropic-ai/claude-agent-sdk", `/${BINARY_PACKAGE}`].sort());
    expect(tarballsFetched(registry)).toBe(4);

    const again = await installAgentOnHost(inputOf(agentsDir, registry.url));
    expect(again).toMatchObject({ ok: true, fresh: false });
    expect(tarballsFetched(registry)).toBe(4);
  }, 180_000);

  it("F-018/c3: a binary that doesn't match its pin reports failed: checksum, and leaves nothing installed", async () => {
    const registry = await registryOf(await packages());
    const agentsDir = await tempDir();
    const outcome = await installAgentOnHost(inputOf(agentsDir, registry.url, { install: testInstall("0".repeat(64)) }));
    expect(outcome).toEqual({ ok: false, reason: "checksum", detail: `claude-code's binary for ${PLATFORM} doesn't match its pinned SHA-256` });
    expect(await leftIn(agentsDir)).toEqual([]);
  }, 180_000);

  it("F-018/c3: a missing platform package reports failed: install, naming the package, and leaves nothing installed", async () => {
    const registry = await registryOf(await packages({ withBinary: false }));
    const agentsDir = await tempDir();
    const outcome = await installAgentOnHost(inputOf(agentsDir, registry.url));
    expect(outcome).toEqual({ ok: false, reason: "install", detail: `the platform package ${BINARY_PACKAGE} wasn't installed` });
    expect(await leftIn(agentsDir)).toEqual([]);
  }, 180_000);

  it("F-018/c3: a registry without the pinned packages reports failed: install, with npm's exit and never the registry's address", async () => {
    const registry = await registryOf([]);
    const agentsDir = await tempDir();
    const records: LogRecord[] = [];
    const outcome = await installAgentOnHost(inputOf(agentsDir, registry.url, { logger: createLogger((record) => records.push(record)) }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe("install");
    expect(outcome.detail).toMatch(/^npm install exited with code \d+: the npm registry didn't answer, or doesn't have the pinned packages$/);
    expect(JSON.stringify(records)).not.toContain(registry.url);
    expect(await leftIn(agentsDir)).toEqual([]);
  }, 180_000);

  it("F-018/c3: no npm reports failed: unsupported, npm not found, and leaves nothing installed", async () => {
    const agentsDir = await tempDir();
    const outcome = await installAgentOnHost(inputOf(agentsDir, "http://127.0.0.1:1", { npm: npmRunner(() => Promise.resolve(["ostra-no-such-npm-here"])) }));
    expect(outcome).toEqual({ ok: false, reason: "unsupported", detail: "npm not found: install Node.js with npm, or put npm on the runner's PATH" });
    expect(await leftIn(agentsDir)).toEqual([]);
  });

  it("F-018/c3: two tasks share one install: their preparations are one, and the first prints the package, its version and its size, never a path", async () => {
    const registry = await registryOf(await packages());
    const agentsDir = await tempDir();
    const said: string[] = [];
    const records: LogRecord[] = [];
    const logger = createLogger((record) => records.push(record));
    const source = hostClaudeCodeSource(hostClaudeCodeAdapter(agentsDir, { install: testInstall(), managedPolicy: null }), {
      agentsDir,
      registry: registry.url,
      npm: runNpm,
      logger,
      platform: PLATFORM,
    });
    const supply = createAgentSupply({ sources: [openCodeSource(), source], mode: "manual", report: () => undefined, statusChanged: () => undefined, say: (line) => said.push(line), logger });
    await supply.start();
    const [first, second] = await Promise.all([supply.prepare("claude-code"), supply.prepare("claude-code")]);
    expect(first).toMatchObject({ ok: true, fresh: true });
    expect(second).toBe(first);
    expect(tarballsFetched(registry)).toBe(4);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Claude Code: installed @agentclientprotocol\/claude-agent-acp 0\.116\.0 from npm \([\d.]+ (?:bytes|KB|MB) on disk\)\. Claude Code is Anthropic's, used under Anthropic's terms\.$/);
    expect(said[0]).not.toContain(agentsDir);
    expect(records.find((record) => record.message === "agent prepared")?.fields).toMatchObject({ agent: "claude-code", version: "0.116.0" });
    expect(JSON.stringify(records)).not.toContain(agentsDir);
    expect(supply.agents().find((agent) => agent.name === "claude-code")).toMatchObject({ state: "ready", image: null });
  }, 180_000);
});

describe("ostra agents (F-018)", () => {
  it("F-018/c3: ostra agents install claude-code installs the pins from the runner's registry into its agents folder, and ostra agents list says it's ready", async () => {
    const registry = await registryOf(await packages());
    const agentsDir = await tempDir();
    const cli = (args: readonly string[]) => {
      const terminal = createCapturingTerminal();
      const done = runCli([...args, "--agents-dir", agentsDir, "--npm-registry", registry.url], {
        env: { PATH: process.env["PATH"] },
        terminal,
        signal: new AbortController().signal,
        install: "source",
        runSignedIn: () => Promise.resolve(exitCodes.ok),
        runSidecar: () => Promise.resolve(exitCodes.usage),
        agents: { platform: PLATFORM, claudeCode: (dir) => hostClaudeCodeAdapter(dir, { install: testInstall(), managedPolicy: null }) },
      });
      return done.then((code) => ({ code, out: terminal.lines().join("") }));
    };
    const before = await cli(["agents", "list"]);
    expect(before.code).toBe(exitCodes.ok);
    expect(before.out).toMatch(/opencode +\S+ +ready \(bundled with the runner\)/);
    expect(before.out).toMatch(/claude-code +0\.116\.0 +not installed/);

    const installed = await cli(["agents", "install", "claude-code"]);
    expect(installed.code).toBe(exitCodes.ok);
    expect(installed.out).toContain("Claude Code: installed @agentclientprotocol/claude-agent-acp 0.116.0 from npm (");
    expect(await leftIn(agentsDir)).toEqual(["0.116.0"]);

    const after = await cli(["agents", "list"]);
    expect(after.out).toMatch(/claude-code +0\.116\.0 +ready, [\d.]+ (?:bytes|KB|MB) on disk/);
    const again = await cli(["agents", "install", "claude-code"]);
    expect(again.out).toContain("Claude Code 0.116.0 is installed already, its binary checked against the pin.");
    expect(tarballsFetched(registry)).toBe(4);

    const unknown = await cli(["agents", "install", "an-agent"]);
    expect(unknown.code).toBe(exitCodes.usage);
  }, 180_000);
});

describe("a machine Claude Code can't run on (F-018)", () => {
  const plantedPolicy = async (): Promise<{ readonly agentsDir: string; readonly policy: string }> => {
    const agentsDir = await tempDir();
    const policy = path.join(agentsDir, "managed-settings.json");
    await writeFile(policy, "{}\n");
    return { agentsDir, policy };
  };

  const supplyWith = (source: AgentSource, mode: AgentPrepareMode) =>
    createAgentSupply({ sources: [openCodeSource(), source], mode, report: () => undefined, statusChanged: () => undefined, say: () => undefined, logger: silentLogger });

  it("F-018/c4: a planted managed-policy file reports failed: unsupported, and installs nothing", async () => {
    const { agentsDir, policy } = await plantedPolicy();
    const npmCalls: string[] = [];
    const source = hostClaudeCodeSource(hostClaudeCodeAdapter(agentsDir, { install: testInstall(), managedPolicy: { paths: [policy], registryKeys: [] } }), {
      agentsDir,
      registry: "http://127.0.0.1:1",
      npm: (args) => {
        npmCalls.push(args[0] ?? "");
        return Promise.resolve({ code: 1, stderr: "" });
      },
      logger: silentLogger,
      platform: PLATFORM,
    });
    const supply = supplyWith(source, "auto");
    await supply.start();
    expect(supply.agents().find((agent) => agent.name === "claude-code")).toEqual({ name: "claude-code", version: "0.116.0", state: "failed", image: null });
    expect(await supply.prepare("claude-code")).toEqual({
      ok: false,
      reason: "unsupported",
      detail: "this machine's managed Claude Code policy would apply to its tasks, so this runner can't run it",
    });
    expect(supply.offer("claude-code")).toBe("agent-missing");
    expect(supply.offer(undefined)).toBeNull();
    expect(npmCalls).toEqual([]);
  });
});
