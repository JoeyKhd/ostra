import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";

import { readTar } from "@ostra/adapter-sdk";
import { z } from "zod";

import { diffChecksums, parseSdkManifest, renderChecksumBlock, replaceChecksumBlock } from "./pin-manifest.ts";
import { CLAUDE_AGENT_SDK_VERSION, CLAUDE_CODE_SHA256, CLAUDE_CODE_VERSION } from "./pins.ts";

// `pnpm --filter @ostra/adapter-claude-code pin` (spec section 5.4): fetches the pinned Agent SDK's
// tarball from the npm registry into a scratch folder, checks it against the registry's integrity,
// reads its `manifest.json`, writes each platform's checksum into `src/pins.ts`, and prints what
// changed. The checksums come from Anthropic's own manifest, never from a download being checked.

const REGISTRY = (process.env["OSTRA_NPM_REGISTRY"] ?? "https://registry.npmjs.org/").replace(/\/*$/, "/");
const PACKAGE = "@anthropic-ai/claude-agent-sdk";
const PINS = fileURLToPath(new URL("./pins.ts", import.meta.url));

const versionSchema = z.looseObject({ dist: z.looseObject({ tarball: z.url(), integrity: z.string().regex(/^sha512-/) }) });

const fail: (message: string) => never = (message) => {
  process.stderr.write(`pin-checksums: ${message}\n`);
  process.exit(1);
};

const scratch = await mkdtemp(path.join(tmpdir(), "ostra-claude-pin-"));
try {
  const meta = versionSchema.safeParse(await (await fetch(`${REGISTRY}${PACKAGE.replace("/", "%2f")}/${CLAUDE_AGENT_SDK_VERSION}`)).json());
  if (!meta.success) fail(`the registry has no ${PACKAGE}@${CLAUDE_AGENT_SDK_VERSION}`);
  const { dist } = meta.data;
  const tarball = path.join(scratch, "sdk.tgz");
  const response = await fetch(dist.tarball);
  if (!response.ok) fail(`the tarball answered ${String(response.status)}`);
  await writeFile(tarball, Buffer.from(await response.arrayBuffer()));
  const integrity = `sha512-${createHash("sha512").update(await readFile(tarball)).digest("base64")}`;
  if (integrity !== dist.integrity) fail("the tarball doesn't match the registry's integrity");

  const manifests: Uint8Array[] = [];
  const read = await readTar(createReadStream(tarball).pipe(createGunzip()), {
    entry: (entry) => (entry.path === "package/manifest.json" && entry.type === "file" ? "read" : "skip"),
    bytes: (_entry, bytes) => {
      manifests.push(bytes);
    },
  });
  if (!read.ok) fail(`the tarball couldn't be read: ${read.error}`);
  const bytes = manifests[0];
  if (bytes === undefined) fail("the tarball holds no package/manifest.json");
  const manifest = parseSdkManifest(JSON.parse(Buffer.from(bytes).toString("utf8")));
  if (!manifest.ok) fail(manifest.error);
  const { value } = manifest;
  if (value.claudeCodeVersion !== CLAUDE_CODE_VERSION) {
    fail(`the SDK bundles Claude Code ${value.claudeCodeVersion}, but pins.ts names ${CLAUDE_CODE_VERSION}: change CLAUDE_CODE_VERSION with the bump`);
  }
  const source = await readFile(PINS, "utf8");
  const next = replaceChecksumBlock(source, renderChecksumBlock(CLAUDE_AGENT_SDK_VERSION, value));
  if (next === null) fail("pins.ts has lost its checksum markers");
  if (next !== source) await writeFile(PINS, next);
  const changed = diffChecksums(CLAUDE_CODE_SHA256, value.sha256);
  process.stdout.write(changed.length === 0 ? "The checksums are unchanged.\n" : `${changed.join("\n")}\n`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
