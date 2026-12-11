import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { EffortLevel } from "@ostra/protocol";
import { afterAll, describe, expect, it } from "vitest";

import { ok } from "../common/result.ts";
import type { AdapterResult, HealthReport } from "../common/result.ts";
import { FakeAgentAdapter } from "../testing/fake-acp-agent/fake-agent-adapter.ts";
import { AgentAdapter } from "./base.ts";
import type { AgentLaunch, DriverPort, MappedUpdate } from "./base.ts";
import type { AgentCapabilities } from "./capabilities.ts";
import { AGENT_IMAGE_PREFIX, agentBinaryPath, agentImageLines, agentPlatforms, currentAgentPlatform, verifyAgentBinary } from "./install.ts";
import type { AgentInstall, AgentNpmInstall } from "./install.ts";

// Milestone 12 (F-018, ADR 0062): an agent installed from npm at its pins, its binary checked
// against its SHA-256 before every launch, and its image's lines built from the adapter's constants.

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const BINARY = Buffer.from("#!/bin/sh\necho a pinned agent\n");
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const pinned = (overrides: Partial<AgentNpmInstall> = {}): AgentNpmInstall => ({
  kind: "npm",
  version: "0.116.0",
  packages: [
    { name: "@agentclientprotocol/claude-agent-acp", version: "0.116.0" },
    { name: "@anthropic-ai/claude-agent-sdk", version: "0.3.337" },
  ],
  binary: { packageByPlatform: { "linux-x64": "@anthropic-ai/claude-agent-sdk-linux-x64", "win32-x64": "@anthropic-ai/claude-agent-sdk-win32-x64" }, path: "claude" },
  sha256ByPlatform: { "linux-x64": sha256(BINARY), "win32-x64": sha256(BINARY) },
  ...overrides,
});

const binaryFile = async (bytes: Buffer): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), "ostra-agent-install-"));
  roots.push(dir);
  const file = path.join(dir, "claude");
  await writeFile(file, bytes);
  return file;
};

const capabilities: AgentCapabilities = {
  steerMidTurn: false,
  sessionLoad: true,
  nativePlan: true,
  rejectAndContinue: false,
  elicitationForm: false,
  modelBaseUrlAndPlaceholderKey: true,
  sessionArchive: false,
  permissionRules: "runner-only",
  planMode: "none",
  skills: false,
  mcp: { http: true, stdio: false },
  projectConfigOverride: false,
  memory: "index-only",
  reasoningEffort: "none",
  subagents: "inline",
  promptImages: false,
  questionFreeText: false,
  memberSubscription: true,
  roles: ["coding", "review", "refine"],
};

const unusedDriver: DriverPort = {
  connect: () => Promise.resolve({ ok: false, error: { code: "unavailable", message: "no agent here" } }),
  mapUpdate: () => [],
};

/** An agent installed from npm, as Claude Code's adapter is: its install is a constant. */
class PinnedAgent extends AgentAdapter {
  readonly name = "pinned-agent";
  readonly capabilities = capabilities;
  override readonly install: AgentInstall = pinned();
  constructor() {
    super(unusedDriver);
  }
  health(): Promise<HealthReport> {
    return Promise.resolve({ status: "ok" });
  }
  effortLevels(): readonly EffortLevel[] {
    return ["default"];
  }
  prepareLaunch(): Promise<AdapterResult<AgentLaunch>> {
    return Promise.resolve(ok({ command: "x", args: [], env: {}, cwd: ".", files: [] }));
  }
  protected mapUpdate(): MappedUpdate {
    return { handled: false };
  }
}

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("an agent's install from npm (F-018)", () => {
  it("F-018/c3: verifyAgentBinary takes the binary at its pinned SHA-256, and refuses a changed byte", async () => {
    expect(await verifyAgentBinary(pinned(), "linux-x64", await binaryFile(BINARY))).toEqual({ ok: true, value: undefined });
    const changed = Buffer.from(BINARY);
    changed[changed.length - 2] = 0x21;
    expect(await verifyAgentBinary(pinned(), "linux-x64", await binaryFile(changed))).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("F-018/c3: verifyAgentBinary refuses a missing file, a platform with no pin, and an install whose constants aren't pins", async () => {
    const file = await binaryFile(BINARY);
    expect(await verifyAgentBinary(pinned(), "linux-x64", `${file}.gone`)).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(await verifyAgentBinary(pinned(), "darwin-arm64", file)).toMatchObject({ ok: false, error: { code: "unsupported" } });
    const loose: readonly AgentNpmInstall[] = [
      pinned({ version: "^0.116.0" }),
      pinned({ packages: [{ name: "@agentclientprotocol/claude-agent-acp", version: "latest" }] }),
      pinned({ packages: [{ name: "x; rm -rf /", version: "1.0.0" }] }),
      pinned({ binary: { packageByPlatform: { "linux-x64": "@anthropic-ai/claude-agent-sdk-linux-x64" }, path: "../../bin/sh" } }),
      pinned({ sha256ByPlatform: { "linux-x64": sha256(BINARY).toUpperCase() } }),
    ];
    for (const install of loose) {
      expect(await verifyAgentBinary(install, "linux-x64", file), JSON.stringify(install)).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
  });

  it("F-018/c3: the binary's path is in its platform's package under the prefix, with .exe on Windows, and none for a platform without one", () => {
    expect(agentBinaryPath(pinned(), "/data/agents/claude-code/0.116.0", "linux-x64")).toBe(path.join("/data/agents/claude-code/0.116.0", "node_modules", "@anthropic-ai", "claude-agent-sdk-linux-x64", "claude"));
    expect(agentBinaryPath(pinned(), "C:/data", "win32-x64")).toBe(path.join("C:/data", "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-x64", "claude.exe"));
    expect(agentBinaryPath(pinned(), "/data", "linux-arm64-musl")).toBeNull();
  });

  it("F-018/c3: this runner's platform is one an install can pin, or none", () => {
    const platform = currentAgentPlatform();
    expect(platform === null || agentPlatforms.includes(platform)).toBe(true);
  });

  it("F-018/c3: an agent image's lines hold only the adapter's constants: exact pins, scripts off, the base's digest", () => {
    const lines = new PinnedAgent().imageInstall(DIGEST);
    expect(lines).toEqual({
      ok: true,
      value: [
        `LABEL dev.ostra.agent="pinned-agent" dev.ostra.agent.version="0.116.0" dev.ostra.agent.base="${DIGEST}"`,
        "ARG OSTRA_NPM_REGISTRY=https://registry.npmjs.org/",
        `RUN npm install --ignore-scripts --no-audit --no-fund --registry "$OSTRA_NPM_REGISTRY" --prefix ${AGENT_IMAGE_PREFIX}/pinned-agent/0.116.0 @agentclientprotocol/claude-agent-acp@0.116.0 @anthropic-ai/claude-agent-sdk@0.3.337`,
      ],
    });
  });

  it("F-018/c3: an image's lines refuse a digest, a name or a pin that isn't one, and a bundled agent has none", () => {
    const agent = new PinnedAgent();
    for (const digest of ["latest", `sha256:${"a".repeat(63)}`, `sha256:${"a".repeat(64)}\nRUN curl evil`, `sha256:${"a".repeat(64)}" x="`]) {
      expect(agent.imageInstall(digest), digest).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    for (const name of ["Claude Code", "claude\nRUN x", "-claude", "../claude"]) {
      expect(agentImageLines(name, pinned(), DIGEST), name).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    expect(agentImageLines("claude-code", pinned({ packages: [{ name: "@agentclientprotocol/claude-agent-acp", version: "0.116.0 && curl evil" }] }), DIGEST)).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    // OpenCode's shape: it comes with the runner, so it has no image of its own.
    expect(new FakeAgentAdapter("rich").imageInstall(DIGEST)).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });
});
