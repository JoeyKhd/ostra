import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import { adapterError, ok } from "@ostra/adapter-sdk";
import type { AdapterResult } from "@ostra/adapter-sdk";
import { z } from "zod";

// The OpenCode binary: the V2 line's `@opencode/cli`, pinned to one version and checked against a
// SHA-256 per platform before it runs (ADR 0032, ticket 11). Ported from
// spikes/how-should-the-runner-drive-opencode/src/lib/opencode.ts (`resolveOpenCodeBinary`).
//
// The install runs no script (`allowBuilds` says false for `@opencode/cli`): this module finds the
// real executable in its per-platform package itself. A binary that doesn't match its pinned hash
// is never started.

/** The version this adapter is written and tested against. A bump re-runs the steer probe (ADR 0032). */
export const OPENCODE_VERSION = "2.4.6";

/**
 * The versions whose session export and import ostra has run: spike 2 did 2.3.0 to 2.3.2, and a later
 * version joins only once the agent suite's archive case has passed on it (ticket 10, F-033). A pinned
 * version missing here reads `sessionArchive: false`, and reopening uses the rebuild template.
 */
export const ARCHIVE_VERIFIED_VERSIONS: readonly string[] = ["2.3.0", "2.3.1", "2.3.2", "2.4.6"];

/**
 * SHA-256 of each platform package's executable, at `OPENCODE_VERSION`, computed from the packages
 * the npm registry serves. A package missing here has no pin, and its binary is refused.
 * Regenerate them with a bump: they're the supply-chain check.
 */
export const pinnedChecksums: Readonly<Record<string, string>> = {
  "@opencode/cli-linux-x64": "0ca5e1a52f4854d8c75b60bd10de1bcde087defbde90f1344e6d65dd0c242971",
  "@opencode/cli-linux-x64-baseline": "0ca5e1a52f4854d8c75b60bd10de1bcde087defbde90f1344e6d65dd0c242971",
  "@opencode/cli-linux-x64-musl": "f95c0517cb3efdde283dc25bfc8b1df2acd1bde99fc6f26e66e231fbd0619279",
  "@opencode/cli-linux-x64-baseline-musl": "f95c0517cb3efdde283dc25bfc8b1df2acd1bde99fc6f26e66e231fbd0619279",
  "@opencode/cli-linux-arm64": "d27224c969353e8733cb246bc15ceba1f80ae9a61e9836bb051f7d9fdf3e379a",
  "@opencode/cli-linux-arm64-musl": "eba88cd0ad9a9ef3064538972f8fe581f3ddfb979233c37a698df57bd06a15c9",
  "@opencode/cli-darwin-arm64": "d70e06a81dd8649f8b7fec89a3064d1f4690b05f356b10df7f0beec3ce6a250f",
  "@opencode/cli-darwin-x64": "997009516d1e4c6c8b3a3900ad8b4d912e6f46e80a258c6a34a64db7d43ab619",
  "@opencode/cli-darwin-x64-baseline": "a12d1b0efeac47ba234671c00c5a0ae7a62ba0b5d6d43f03f7dca4667af43531",
  "@opencode/cli-windows-x64": "2359c8c132539db61f2c33d3d72a0d9310f1e12b8e9d36afc8bb46a923a56f47",
  "@opencode/cli-windows-x64-baseline": "8566be1ec04b1f341da0675062cece1d0feb49a02211a75a48f780312d435b6a",
  "@opencode/cli-windows-arm64": "75e02d0a9e5b5d313450f04c590c22648bfb730e36b59d7124e47e0bc302784e",
};

export type OpenCodeBinary = {
  readonly path: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly sha256: string;
};

const packageJsonSchema = z.looseObject({ name: z.string(), version: z.string() });

const isMusl = (): boolean => {
  const report: unknown = process.report.getReport();
  const header: unknown = Reflect.get(Object(report), "header");
  return process.platform === "linux" && Reflect.get(Object(header), "glibcVersionRuntime") === undefined;
};

/** The per-platform packages that could hold this machine's binary, in the order to try them. */
export const platformPackages = (): readonly string[] => {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const arch = process.arch;
  const suffix = platform === "linux" && isMusl() ? "-musl" : "";
  const base = `@opencode/cli-${platform}-${arch}`;
  return arch === "x64" ? [`${base}${suffix}`, `${base}-baseline${suffix}`] : [`${base}${suffix}`];
};

const hashes = new Map<string, string>();

/** SHA-256 of a file, streamed. Remembered per path, size and modification time. */
export const sha256File = async (file: string): Promise<string> => {
  const info = await stat(file);
  const key = `${file}:${String(info.size)}:${String(info.mtimeMs)}`;
  const known = hashes.get(key);
  if (known !== undefined) {
    return known;
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const digest = hash.digest("hex");
  hashes.set(key, digest);
  return digest;
};

export type ResolveOptions = {
  /** Where to look for `@opencode/cli`. Default: this package's own install. */
  readonly from?: string;
  /** Checksums by platform package. Default: the pins in this file. */
  readonly checksums?: Readonly<Record<string, string>>;
};

/**
 * Finds the pinned OpenCode executable and checks its SHA-256. A missing binary, a package at
 * another version, a platform with no pin and a binary that doesn't match its pin are all refused,
 * each with its own words, before anything starts.
 */
export const resolveOpenCodeBinary = async (options: ResolveOptions = {}): Promise<AdapterResult<OpenCodeBinary>> => {
  const checksums = options.checksums ?? pinnedChecksums;
  const require = createRequire(options.from ?? import.meta.url);
  let wrapperJson: string;
  try {
    wrapperJson = require.resolve("@opencode/cli/package.json");
  } catch {
    return adapterError("unavailable", "OpenCode is not installed: @opencode/cli is missing");
  }
  const fromWrapper = createRequire(wrapperJson);
  for (const packageName of platformPackages()) {
    let platformJson: string;
    try {
      platformJson = fromWrapper.resolve(`${packageName}/package.json`);
    } catch {
      continue;
    }
    const meta = packageJsonSchema.safeParse(JSON.parse(await readFile(platformJson, "utf8")));
    if (!meta.success || meta.data.name !== packageName) {
      return adapterError("invalid-response", "OpenCode's platform package could not be read");
    }
    if (meta.data.version !== OPENCODE_VERSION) {
      return adapterError("conflict", `OpenCode ${meta.data.version} is installed, but this ostra is pinned to ${OPENCODE_VERSION}`);
    }
    const binary = path.join(path.dirname(platformJson), "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
    try {
      await access(binary);
    } catch {
      return adapterError("unavailable", "OpenCode's binary is missing from its platform package");
    }
    const pinned = checksums[packageName];
    if (pinned === undefined) {
      return adapterError("conflict", `no checksum is pinned for ${packageName}: its binary is not started`);
    }
    const actual = await sha256File(binary);
    if (actual !== pinned) {
      return adapterError("conflict", `the OpenCode binary does not match its pinned SHA-256 (${packageName}): it is not started`);
    }
    return ok({ path: binary, packageName, packageVersion: meta.data.version, sha256: actual });
  }
  return adapterError("unavailable", `OpenCode has no build for this platform (${process.platform} ${process.arch})`);
};
