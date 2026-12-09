import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { agentBinaryPath, currentAgentPlatform, ok } from "@ostra/adapter-sdk";
import type { AgentNpmInstall, AgentPlatform } from "@ostra/adapter-sdk";

import { ClaudeCodeAdapter, claudeCodeEntry, claudeCodePrefix } from "../claude-code-adapter.ts";
import type { ClaudeCodeAdapterOptions, ClaudeCodeInstallLocation } from "../claude-code-adapter.ts";
import { CLAUDE_CODE_INSTALL, CLAUDE_CODE_VERSION } from "../pins.ts";

// `FakeClaudeCode` (spec section 8): a fake install of Claude Code at its pins, laid out as npm lays
// out the real one, in a test's own folder. The ACP adapter's entry runs `fake-claude-code-main.ts`;
// the platform package holds a stand-in binary whose SHA-256 the install's pins name. So the adapter
// under test finds, checks and launches it exactly as it would the real one: only the program differs.

const MAIN = fileURLToPath(new URL("./fake-claude-code-main.ts", import.meta.url));

/** A fake install: where it is, its pins (the stand-in binary's checksum), and where the runner would say it is. */
export type FakeClaudeCode = {
  readonly prefix: string;
  readonly install: AgentNpmInstall;
  readonly location: ClaudeCodeInstallLocation;
  /** The stand-in binary, whose bytes a test may change to see the check refuse it. */
  readonly binary: string;
};

/** The stand-in binary's bytes. */
const BINARY_CONTENT = `fake Claude Code ${CLAUDE_CODE_VERSION}\n`;

/**
 * Lays a fake install out under `<agentsDir>/claude-code/<version>`: the ACP adapter's package
 * (`type: module`, its `dist/index.js` importing the fake's program) and the SDK's platform package
 * with the stand-in binary.
 */
export const installFakeClaudeCode = async (agentsDir: string, platform: AgentPlatform | null = currentAgentPlatform()): Promise<FakeClaudeCode> => {
  if (platform === null) {
    throw new Error("this machine has no platform Claude Code is built for");
  }
  const prefix = claudeCodePrefix(agentsDir);
  const entry = claudeCodeEntry(prefix);
  const acpPackage = path.dirname(path.dirname(entry));
  await mkdir(path.dirname(entry), { recursive: true });
  await writeFile(
    path.join(acpPackage, "package.json"),
    `${JSON.stringify({ name: "@agentclientprotocol/claude-agent-acp", version: CLAUDE_CODE_INSTALL.version, type: "module" }, null, 2)}\n`,
  );
  await writeFile(entry, `await import(${JSON.stringify(pathToFileURL(MAIN).href)});\n`);
  const sha256 = createHash("sha256").update(BINARY_CONTENT, "utf8").digest("hex");
  const install: AgentNpmInstall = { ...CLAUDE_CODE_INSTALL, sha256ByPlatform: { [platform]: sha256 } };
  const binary = agentBinaryPath(install, prefix, platform);
  if (binary === null) {
    throw new Error(`Claude Code's pins name no package for ${platform}`);
  }
  await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(binary, BINARY_CONTENT, { mode: 0o755 });
  return { prefix, install, location: { node: process.execPath, prefix, platform }, binary };
};

/** The adapter, on a fake install, with no machine policy looked for: what the contract suite runs. */
export const claudeCodeOnFake = (fake: FakeClaudeCode, options: Omit<ClaudeCodeAdapterOptions, "install" | "locate"> = {}): ClaudeCodeAdapter =>
  new ClaudeCodeAdapter({ managedPolicy: null, ...options, install: fake.install, locate: () => Promise.resolve(ok(fake.location)) });
