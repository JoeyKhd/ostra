import { agentPlatforms } from "@ostra/adapter-sdk";
import type { AgentPlatform } from "@ostra/adapter-sdk";
import { z } from "zod";

// What `src/pin-checksums-main.ts` (`pnpm --filter @ostra/adapter-claude-code pin`) does with the Agent SDK release's own `manifest.json` (spec section
// 5.4, `research/claude-code-acp.md` §7 [N4]): read each platform's checksum, write them into
// `pins.ts` between its markers, and say what changed. Pure, so the test checks the pins against a
// recorded manifest without the network.

/** The markers `pins.ts` keeps the checksums between. */
export const CHECKSUMS_BEGIN = "// ---- pinned checksums: begin ----";
export const CHECKSUMS_END = "// ---- pinned checksums: end ----";

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The manifest, as Anthropic ships it in the SDK's tarball: loose, since its format is theirs. */
const manifestSchema = z.looseObject({
  version: z.string(),
  platforms: z.record(z.string(), z.looseObject({ binary: z.string(), checksum: z.string().regex(SHA256_HEX) })),
});

/** The Claude Code version a manifest is for, and its binary's SHA-256 on each platform ostra pins. */
export type SdkManifest = { readonly claudeCodeVersion: string; readonly sha256: Readonly<Record<AgentPlatform, string>> };

/** Reads a manifest. A platform ostra pins that it doesn't name, or a binary under another name, refuses it. */
export const parseSdkManifest = (json: unknown): { readonly ok: true; readonly value: SdkManifest } | { readonly ok: false; readonly error: string } => {
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: "the manifest isn't the SDK's: no version, or a platform without a SHA-256" };
  }
  const sha256: Partial<Record<AgentPlatform, string>> = {};
  for (const platform of agentPlatforms) {
    const entry = parsed.data.platforms[platform];
    if (entry === undefined) {
      return { ok: false, error: `the manifest names no build for ${platform}` };
    }
    if (entry.binary !== (platform.startsWith("win32-") ? "claude.exe" : "claude")) {
      return { ok: false, error: `the manifest's ${platform} binary isn't named claude` };
    }
    sha256[platform] = entry.checksum;
  }
  const complete = z.record(z.enum(agentPlatforms), z.string()).safeParse(sha256);
  return complete.success ? { ok: true, value: { claudeCodeVersion: parsed.data.version, sha256: complete.data } } : { ok: false, error: "the manifest's platforms are incomplete" };
};

/** The block `pins.ts` holds between its markers, for an SDK version and its manifest. */
export const renderChecksumBlock = (sdkVersion: string, manifest: SdkManifest): string =>
  [
    CHECKSUMS_BEGIN,
    `/** Claude Code ${manifest.claudeCodeVersion}'s binary, SHA-256 per platform, from \`@anthropic-ai/claude-agent-sdk@${sdkVersion}\`'s \`manifest.json\`. */`,
    "export const CLAUDE_CODE_SHA256: Readonly<Record<AgentPlatform, string>> = {",
    ...agentPlatforms.map((platform) => `  "${platform}": "${manifest.sha256[platform]}",`),
    "};",
    CHECKSUMS_END,
  ].join("\n");

/** `pins.ts` with its block replaced, or `null` when its markers aren't there once each. */
export const replaceChecksumBlock = (source: string, block: string): string | null => {
  const begin = source.indexOf(CHECKSUMS_BEGIN);
  const end = source.indexOf(CHECKSUMS_END);
  if (begin === -1 || end === -1 || end < begin || source.includes(CHECKSUMS_BEGIN, begin + 1)) {
    return null;
  }
  return `${source.slice(0, begin)}${block}${source.slice(end + CHECKSUMS_END.length)}`;
};

/** The platforms whose checksum changed: each with its old and new value, for the bump's commit. */
export const diffChecksums = (before: Readonly<Record<AgentPlatform, string>>, after: Readonly<Record<AgentPlatform, string>>): readonly string[] =>
  agentPlatforms.filter((platform) => before[platform] !== after[platform]).map((platform) => `${platform}: ${before[platform]} -> ${after[platform]}`);
