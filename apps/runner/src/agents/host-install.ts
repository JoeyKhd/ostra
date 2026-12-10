import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { agentBinaryPath, verifyAgentBinary } from "@ostra/adapter-sdk";
import type { AgentNpmInstall, AgentPlatform, Logger } from "@ostra/adapter-sdk";
import type { AgentPrepareOutcome } from "./agent-supply.ts";
import type { NpmRun } from "./npm.ts";

// An agent installed on a `host` runner (F-018, ADR 0062, spec section 5.5): npm installs its exact
// pins, with no install scripts, into a staging folder beside `<agentsDir>/<agent>/<version>`;
// its binary is checked against the pinned SHA-256; only then is the folder renamed into place. So
// a half-done install never sits where a launch looks, and a failed one leaves nothing behind.

export type HostInstallInput = {
  readonly agent: string;
  readonly install: AgentNpmInstall;
  /** `OSTRA_AGENTS_DIR`, or `<dataDir>/agents`. */
  readonly agentsDir: string;
  /** `OSTRA_RUNNER_NPM_REGISTRY`. */
  readonly registry: string;
  /** This machine's platform, or `null` for one no agent pins. */
  readonly platform: AgentPlatform | null;
  readonly npm: NpmRun;
  readonly logger: Logger;
};

/** An agent's install folder at its pin. */
export const hostAgentPrefix = (agentsDir: string, agent: string, version: string): string => path.join(agentsDir, agent, version);

/** npm's words for a registry it couldn't reach, read from its error output; never passed on. */
const UNREACHABLE = /\b(?:ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|E404|E5\d\d)\b/;

/** The bytes a folder holds, every file under it. */
export const sizeOnDisk = async (dir: string): Promise<number> => {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      total += (await stat(path.join(entry.parentPath, entry.name))).size;
    }
  }
  return total;
};

const failed = (reason: "checksum" | "install" | "unsupported", detail: string): AgentPrepareOutcome => ({ ok: false, reason, detail });

/** The install's binary checked at `prefix`: `null` when it's right, else why not. */
const checkBinary = async (input: HostInstallInput, prefix: string): Promise<AgentPrepareOutcome | null> => {
  if (input.platform === null) {
    return failed("unsupported", `${input.agent} has no build for ${process.platform}-${process.arch}`);
  }
  const binary = agentBinaryPath(input.install, prefix, input.platform);
  if (binary === null) {
    return failed("unsupported", `${input.agent} has no pinned build for ${input.platform}`);
  }
  const verified = await verifyAgentBinary(input.install, input.platform, binary);
  if (verified.ok) {
    return null;
  }
  const code = verified.error.code;
  if (code === "conflict") {
    return failed("checksum", `${input.agent}'s binary for ${input.platform} doesn't match its pinned SHA-256`);
  }
  if (code === "not-found") {
    return failed("install", `the platform package ${input.install.binary.packageByPlatform[input.platform] ?? ""} wasn't installed`);
  }
  return failed(code === "unsupported" ? "unsupported" : "install", verified.error.message);
};

/** The install already in place, checked: `null` when there's none. */
export const findHostInstall = async (input: HostInstallInput): Promise<AgentPrepareOutcome | null> => {
  const prefix = hostAgentPrefix(input.agentsDir, input.agent, input.install.version);
  if (!(await stat(prefix).then((found) => found.isDirectory(), () => false))) {
    return null;
  }
  const refused = await checkBinary(input, prefix);
  return refused ?? { ok: true, digest: null, baseDigest: null, sizeBytes: await sizeOnDisk(prefix), fresh: false, snapshotBase: null };
};

/**
 * Installs the agent at its pins, or answers the install already there. An install whose binary
 * no longer matches its pin is removed and made again.
 */
export const installAgentOnHost = async (input: HostInstallInput): Promise<AgentPrepareOutcome> => {
  const log = input.logger.child({ component: "agent-install", agent: input.agent, version: input.install.version });
  const found = await findHostInstall(input);
  if (found?.ok === true) {
    return found;
  }
  const prefix = hostAgentPrefix(input.agentsDir, input.agent, input.install.version);
  if (found !== null) {
    log.warn("the install in place failed its check: installing again", { reason: found.reason });
    await rm(prefix, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (input.platform === null) {
    return failed("unsupported", `${input.agent} has no build for ${process.platform}-${process.arch}`);
  }
  const staging = path.join(input.agentsDir, input.agent, `.staging-${input.install.version}-${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(staging, { recursive: true });
    const pins = input.install.packages.map((pkg) => `${pkg.name}@${pkg.version}`);
    const ran = await input.npm(
      [
        "install",
        "--prefix",
        staging,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-update-notifier",
        "--registry",
        input.registry,
        "--cache",
        path.join(input.agentsDir, ".npm-cache"),
        ...pins,
      ],
      staging,
    );
    if (ran.notFound === true) {
      return failed("unsupported", "npm not found: install Node.js with npm, or put npm on the runner's PATH");
    }
    if (ran.code !== 0) {
      // npm's output can name the registry's address: only whether it answered is passed on.
      const unreachable = UNREACHABLE.test(ran.stderr);
      log.warn("npm install failed", { code: ran.code, unreachable });
      return failed("install", `npm install exited with code ${String(ran.code)}${unreachable ? ": the npm registry didn't answer, or doesn't have the pinned packages" : ""}`);
    }
    const refused = await checkBinary(input, staging);
    if (refused !== null) {
      return refused;
    }
    try {
      await rename(staging, prefix);
    } catch {
      // Another process of this runner's data folder put it there first: that one is checked.
      const other = await findHostInstall(input);
      if (other?.ok !== true) {
        return failed("install", "the install couldn't be moved into place");
      }
      return other;
    }
    return { ok: true, digest: null, baseDigest: null, sizeBytes: await sizeOnDisk(prefix), fresh: true, snapshotBase: null };
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};
