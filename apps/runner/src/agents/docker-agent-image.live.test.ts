import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngine, dockerCliBuilder, engineAddressFrom } from "@ostra/adapter-executor-docker";
import { CLAUDE_CODE_INSTALL } from "@ostra/adapter-claude-code";
import { silentLogger } from "@ostra/adapter-sdk";
import { afterAll, describe, expect, it } from "vitest";
import { dockerAgentImageSource } from "./docker-agent-image.ts";
import { CLAUDE_CODE_TERMS } from "./sources.ts";

// Ticket 05 (F-018/c3, its Linux half): Claude Code's agent image built on a real Docker Engine with
// BuildKit, FROM the base image by its digest, the binary checked against its pin by the build's
// last line. It runs in the launch-gate Proof run's `live-docker` job (`scripts/live/docker.sh`),
// only with `OSTRA_AGENT_IMAGE_LIVE=1` and `OSTRA_BOX_BASE_IMAGE` naming the base image built there,
// so `pnpm test` builds nothing.

const LIVE = process.env["OSTRA_AGENT_IMAGE_LIVE"] === "1" && (process.env["OSTRA_BOX_BASE_IMAGE"] ?? "") !== "";
const BASE = process.env["OSTRA_BOX_BASE_IMAGE"] ?? "";
const REGISTRY = process.env["OSTRA_RUNNER_NPM_REGISTRY"] ?? "https://registry.npmjs.org/";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

describe.skipIf(!LIVE)("Claude Code's agent image on a real Docker Engine (F-018/c3)", () => {
  it("F-018/c3: the agent image builds FROM the base image by digest, its binary checked against the pin, and is found again, not built again", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ostra-agent-image-live-"));
    roots.push(root);
    const settings = {
      engine: createEngine(engineAddressFrom(process.env["DOCKER_HOST"])),
      builder: dockerCliBuilder(),
      workDir: root,
      baseImage: BASE,
      registry: REGISTRY,
      logger: silentLogger,
    };
    const source = dockerAgentImageSource("claude-code", "Claude Code", CLAUDE_CODE_INSTALL, CLAUDE_CODE_TERMS, settings);
    const prepared = await source.prepare?.();
    if (prepared?.ok !== true) throw new Error(`the agent image wasn't built: ${JSON.stringify(prepared)}`);
    expect(prepared.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(prepared.baseDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(prepared.digest).not.toBe(prepared.baseDigest);
    expect(prepared.fresh).toBe(true);
    // A second runner start finds it by its tag (the agent, its version, the base) and builds nothing.
    const again = dockerAgentImageSource("claude-code", "Claude Code", CLAUDE_CODE_INSTALL, CLAUDE_CODE_TERMS, settings);
    expect(await again.find()).toEqual({ ok: true, digest: prepared.digest, baseDigest: prepared.baseDigest, sizeBytes: null, fresh: false, snapshotBase: prepared.snapshotBase });
  }, 900_000);
});
