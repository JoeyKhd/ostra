import type { AgentNpmInstall, AgentPlatform } from "@ostra/adapter-sdk";

// Claude Code's pins (F-018, ADR 0062, `research/claude-code-acp.md` §7): the ACP adapter, the Agent
// SDK under it (which bundles Claude Code) and the ACP library the adapter uses, each at an exact
// version, so npm resolves no other. A bump moves all of them, re-runs the agent suite and the steer
// probe on the real agent, and rewrites the checksums below with `pnpm --filter
// @ostra/adapter-claude-code pin`, in one commit.

/** The ACP adapter's version: the agent's pin, which names its install folder and its image. */
export const CLAUDE_CODE_ACP_VERSION = "0.116.0";
/** The Agent SDK the adapter pins exactly, and the Claude Code it bundles. */
export const CLAUDE_AGENT_SDK_VERSION = "0.3.337";
export const CLAUDE_CODE_VERSION = "2.1.337";
/** The ACP library the adapter uses. ostra's own driver keeps its own pin (spec section 10). */
export const CLAUDE_CODE_ACP_SDK_VERSION = "2.13.2";

/** The SDK's platform package that holds the binary, per platform; on Linux without glibc, the musl one. */
export const CLAUDE_CODE_BINARY_PACKAGES: Readonly<Record<AgentPlatform, string>> = {
  "linux-x64": "@anthropic-ai/claude-agent-sdk-linux-x64",
  "linux-arm64": "@anthropic-ai/claude-agent-sdk-linux-arm64",
  "linux-x64-musl": "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "linux-arm64-musl": "@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "darwin-x64": "@anthropic-ai/claude-agent-sdk-darwin-x64",
  "darwin-arm64": "@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "win32-x64": "@anthropic-ai/claude-agent-sdk-win32-x64",
  "win32-arm64": "@anthropic-ai/claude-agent-sdk-win32-arm64",
};

// The block below is written by `src/pin-checksums-main.ts` (`pnpm --filter @ostra/adapter-claude-code pin`) from the Agent SDK release's own
// `manifest.json` (its `platforms.<platform>.checksum`), never from a download being checked.
// ---- pinned checksums: begin ----
/** Claude Code 2.1.337's binary, SHA-256 per platform, from `@anthropic-ai/claude-agent-sdk@0.3.337`'s `manifest.json`. */
export const CLAUDE_CODE_SHA256: Readonly<Record<AgentPlatform, string>> = {
  "linux-x64": "e102f5752019657477a0f39f9c8eed2bab7bf99e6adbbe4be10f939a8990e282",
  "linux-arm64": "1159d8c5981163c3c988f8f543f0314ae2decee19d9c97926bad203ce93fb5ca",
  "linux-x64-musl": "cd423eaa2cbb6d52e20439213bb2c8828676bd4caad652f824b8b931f157470e",
  "linux-arm64-musl": "7ba572ed08c0ff12023ac1e21a5f774b2a6b07b092594514b7e6ba03c53b017d",
  "darwin-x64": "c42fbaf51be2563b983cc7ec7926688fa1dc994857c1c550220b0099fcdf4d8f",
  "darwin-arm64": "75b51a9f6ec341865954479a8ea2096e4831222816712b51bb32ace1ee45657f",
  "win32-x64": "22c67de30d21ccd540329b9c81d045f023338be79ebfbce700be8656bae44a9a",
  "win32-arm64": "09e6e34667b9e6454ae6fb09c36c133a93f2253182f649c3e7951d16abb785ff",
};
// ---- pinned checksums: end ----

/** How Claude Code reaches a runner (ADR 0062): from npm at the pins, never in a published image. */
export const CLAUDE_CODE_INSTALL: AgentNpmInstall = {
  kind: "npm",
  version: CLAUDE_CODE_ACP_VERSION,
  packages: [
    { name: "@agentclientprotocol/claude-agent-acp", version: CLAUDE_CODE_ACP_VERSION },
    { name: "@anthropic-ai/claude-agent-sdk", version: CLAUDE_AGENT_SDK_VERSION },
    { name: "@agentclientprotocol/sdk", version: CLAUDE_CODE_ACP_SDK_VERSION },
  ],
  binary: { packageByPlatform: CLAUDE_CODE_BINARY_PACKAGES, path: "claude" },
  sha256ByPlatform: CLAUDE_CODE_SHA256,
};

/** The ACP adapter's entry under an install's prefix, which the runner's Node runs. */
export const ACP_ENTRY = ["node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"] as const;
