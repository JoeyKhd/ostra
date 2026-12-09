import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { imageDigestSchema } from "@ostra/protocol";

import { adapterError, ok } from "../common/result.ts";
import type { AdapterResult } from "../common/result.ts";

// How an agent gets onto a runner (F-018, ADR 0062, milestone 12): bundled with the runner
// (OpenCode), or installed from npm at exact pins into the runner's data folder on `host`, and
// into an agent image on `docker` and `kubernetes`. The pins are the adapter's constants: nothing a
// task, a profile or a ticket says reaches an install, an image's lines or a path.

/** A runner's platform as an install pins it: the OS, the CPU and, on Linux, musl when there's no glibc. */
export const agentPlatforms = [
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "win32-arm64",
] as const;
export type AgentPlatform = (typeof agentPlatforms)[number];

/** One npm package at its exact version. */
export type AgentNpmPackage = { readonly name: string; readonly version: string };

/** An agent installed from npm: its exact packages, the platform binary it runs, and that binary's SHA-256 per platform. */
export type AgentNpmInstall = {
  readonly kind: "npm";
  /** The agent's pin: the version that names its install folder and its image (the adapter package's version). */
  readonly version: string;
  /** Every package at an exact version, so npm resolves no other for them. */
  readonly packages: readonly AgentNpmPackage[];
  /**
   * The native binary the agent runs: the package that holds it on each platform, and its file in
   * that package (`claude`; on Windows the file is `<path>.exe`).
   */
  readonly binary: { readonly packageByPlatform: Readonly<Partial<Record<AgentPlatform, string>>>; readonly path: string };
  /** The binary's SHA-256, hex, per platform, from the vendor's own manifest. A platform without one can't run the agent. */
  readonly sha256ByPlatform: Readonly<Partial<Record<AgentPlatform, string>>>;
};

/** How an agent reaches a runner: with the runner itself, or from npm at its pins. */
export type AgentInstall = { readonly kind: "bundled" } | AgentNpmInstall;

/** Where an agent image holds its agents: `<prefix>/<agent>/<version>`. */
export const AGENT_IMAGE_PREFIX = "/opt/ostra/agents";

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const AGENT_NAME = /^[a-z0-9][a-z0-9-]*$/;
const BINARY_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * The runner's platform, or `null` for one no agent pins. On Linux, musl is read from Node's own
 * report: a build without glibc names no glibc version.
 */
export const currentAgentPlatform = (): AgentPlatform | null => {
  const arch = process.arch === "x64" || process.arch === "arm64" ? process.arch : null;
  if (arch === null) {
    return null;
  }
  if (process.platform === "linux") {
    const header: unknown = Reflect.get(Object(process.report.getReport()), "header");
    const glibc: unknown = Reflect.get(Object(header), "glibcVersionRuntime");
    return typeof glibc === "string" && glibc !== "" ? `linux-${arch}` : `linux-${arch}-musl`;
  }
  if (process.platform === "darwin" || process.platform === "win32") {
    return `${process.platform}-${arch}`;
  }
  // Every other OS: no agent pins a binary for it.
  return null;
};

/** Whether an install's constants are what they must be: exact pins, plain names, hex checksums. */
const checkNpmInstall = (install: AgentNpmInstall): string | null => {
  if (!EXACT_VERSION.test(install.version)) {
    return `the agent's version ${JSON.stringify(install.version)} isn't an exact version`;
  }
  for (const pkg of install.packages) {
    if (!NPM_NAME.test(pkg.name) || !EXACT_VERSION.test(pkg.version)) {
      return `the package ${JSON.stringify(pkg.name)} isn't pinned to an exact version`;
    }
  }
  if (!BINARY_PATH.test(install.binary.path) || install.binary.path.split("/").includes("..")) {
    return "the binary's path isn't a plain path inside its package";
  }
  for (const name of Object.values(install.binary.packageByPlatform)) {
    if (!NPM_NAME.test(name)) {
      return `the binary's package ${JSON.stringify(name)} isn't an npm name`;
    }
  }
  for (const sha of Object.values(install.sha256ByPlatform)) {
    if (!SHA256_HEX.test(sha)) {
      return "a pinned SHA-256 isn't 64 lower-case hex digits";
    }
  }
  return null;
};

/** The binary's file under an install's prefix on a platform, or `null` when the platform has no package. */
export const agentBinaryPath = (install: AgentNpmInstall, prefix: string, platform: AgentPlatform): string | null => {
  const pkg = install.binary.packageByPlatform[platform];
  if (pkg === undefined) {
    return null;
  }
  const file = platform.startsWith("win32-") ? `${install.binary.path}.exe` : install.binary.path;
  return path.join(prefix, "node_modules", ...pkg.split("/"), ...file.split("/"));
};

/**
 * Checks an installed agent's binary against its pin (F-018): its SHA-256, hashed as a stream.
 * A changed byte, a missing file, a platform with no pin or an install whose constants aren't
 * pins refuses, and the agent isn't launched.
 */
export const verifyAgentBinary = async (install: AgentNpmInstall, platform: AgentPlatform, file: string): Promise<AdapterResult<void>> => {
  const invalid = checkNpmInstall(install);
  if (invalid !== null) {
    return adapterError("invalid-input", invalid);
  }
  const pinned = install.sha256ByPlatform[platform];
  if (pinned === undefined) {
    return adapterError("unsupported", `the agent has no pinned binary for ${platform}`);
  }
  const hash = createHash("sha256");
  try {
    await pipeline(createReadStream(file), hash);
  } catch {
    return adapterError("not-found", "the agent's binary isn't there to check");
  }
  const actual = hash.digest("hex");
  return actual === pinned ? ok(undefined) : adapterError("conflict", `the agent's binary for ${platform} doesn't match its pinned SHA-256`);
};

/**
 * The lines an agent image adds on its base, by the base's digest (F-018, ADR 0062): the agent's
 * exact packages installed into `AGENT_IMAGE_PREFIX/<agent>/<version>`, the install scripts off,
 * from the registry the runner names at build time. Built from the adapter's constants only: a
 * name, a version or a digest that isn't one is refused, so no task field can reach the lines.
 */
export const agentImageLines = (agentName: string, install: AgentInstall, baseDigest: string): AdapterResult<readonly string[]> => {
  if (install.kind === "bundled") {
    return adapterError("unsupported", "a bundled agent has no image of its own");
  }
  if (!AGENT_NAME.test(agentName)) {
    return adapterError("invalid-input", "the agent's name isn't a plain name");
  }
  const digest = imageDigestSchema.safeParse(baseDigest);
  if (!digest.success) {
    return adapterError("invalid-input", "the base image's digest isn't sha256:<hex>");
  }
  const invalid = checkNpmInstall(install);
  if (invalid !== null) {
    return adapterError("invalid-input", invalid);
  }
  const prefix = `${AGENT_IMAGE_PREFIX}/${agentName}/${install.version}`;
  const pins = install.packages.map((pkg) => `${pkg.name}@${pkg.version}`).join(" ");
  return ok([
    `LABEL dev.ostra.agent="${agentName}" dev.ostra.agent.version="${install.version}" dev.ostra.agent.base="${digest.data}"`,
    "ARG OSTRA_NPM_REGISTRY=https://registry.npmjs.org/",
    `RUN npm install --ignore-scripts --no-audit --no-fund --registry "$OSTRA_NPM_REGISTRY" --prefix ${prefix} ${pins}`,
  ]);
};
