import { readFile } from "node:fs/promises";
import path from "node:path";

import { redactTokens } from "@ostra/adapter-sdk";
import { parseBoxSubnetPool, parseRunnerConfig } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { readDeployFiles } from "./deploy-files.ts";
import { checkImages, DIGEST_PINNED } from "./image-checks.ts";
import { repoRoot } from "./repo.ts";
import { isYamlList, parseYaml, yamlAt, yamlPairs, yamlScalars } from "./yaml.ts";
import type { Yaml } from "./yaml.ts";

const resolveComposeInterpolation = (
  value: string,
  overrides: Readonly<Record<string, string>> = {},
): string =>
  value.replace(/\$\{([A-Z0-9_]+):-([^}]*)\}/g, (_match, name: string, fallback: string) => {
    const override = overrides[name];
    return override !== undefined && override !== "" ? override : fallback;
  });

const envMapOf = (service: Yaml | undefined): Readonly<Record<string, string>> => {
  const raw = service === undefined ? undefined : yamlAt(service, "environment");
  if (raw === undefined || typeof raw !== "object" || isYamlList(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      result[key] = value;
    }
  }
  return result;
};

const listOf = (value: Yaml | undefined): readonly string[] => {
  if (value === undefined || !isYamlList(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
};

describe("root docker-compose.yml (full-stack Dokploy bundle)", () => {
  it("keeps deploy/compose.yaml and .dockerignore deploy checks green", async () => {
    const problems = checkImages(await readDeployFiles(repoRoot));
    expect(problems).toEqual([]);
  });

  it("parses cleanly, pins third-party images by digest, builds base automatically, and exposes server ports 3000 & 8787", async () => {
    const composeText = await readFile(path.join(repoRoot, "docker-compose.yml"), "utf8");
    const envExampleText = await readFile(path.join(repoRoot, ".env.example"), "utf8");

    const parsed = parseYaml(composeText);
    for (const [key, value] of yamlPairs(parsed)) {
      if (/PASSWORD|SECRET|TOKEN$|_KEY$/i.test(key)) {
        expect(
          /^\$\{[A-Z0-9_]+(?::-[^}]*)?\}$|^\//.test(value),
          `${key} holds a hardcoded value: ${value}`,
        ).toBe(true);
      }
    }
    // Paths and URLs are long runs of token characters; check the rest (same rule as image-checks.ts).
    for (const value of yamlScalars(parsed).filter((item) => !item.includes("/"))) {
      expect(redactTokens(value), `compose scalar looks like a secret: ${value}`).toBe(value);
    }
    for (const rawLine of envExampleText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "" || line.startsWith("#")) {
        continue;
      }
      const equals = line.indexOf("=");
      if (equals > 0) {
        const value = line.slice(equals + 1).trim();
        if (!value.includes("/")) {
          expect(redactTokens(value), `.env.example value looks like a secret: ${line}`).toBe(value);
        }
      }
    }
    const services = yamlAt(parsed, "services");
    expect(services).toBeDefined();
    if (services === undefined || typeof services !== "object" || isYamlList(services)) {
      throw new Error("services must be a map");
    }

    const expectedServices = [
      "postgres",
      "registry",
      "base",
      "server",
      "runner-1",
      "runner-2",
      "runner-3",
      "runner-4",
    ] as const;
    for (const name of expectedServices) {
      expect(services[name], `missing service ${name}`).toBeDefined();
    }

    const postgresImage = yamlAt(services, "postgres", "image");
    const registryImage = yamlAt(services, "registry", "image");
    expect(typeof postgresImage === "string" && DIGEST_PINNED.test(postgresImage)).toBe(true);
    expect(typeof registryImage === "string" && DIGEST_PINNED.test(registryImage)).toBe(true);

    // `base` builds automatically on `docker compose up -d --build` (no profiles gate).
    expect(yamlAt(services, "base", "image")).toBe("ostra/base:0.0.0");
    expect(yamlAt(services, "base", "build", "context")).toBe(".");
    expect(yamlAt(services, "base", "build", "dockerfile")).toBe("deploy/Dockerfile.base");
    expect(yamlAt(services, "base", "profiles")).toBeUndefined();

    // `server` builds from repo root and exposes & publishes 3000 (panel) and 8787 (core) on 0.0.0.0.
    expect(yamlAt(services, "server", "image")).toBe("ostra/server:0.0.0");
    expect(yamlAt(services, "server", "build", "context")).toBe(".");
    expect(yamlAt(services, "server", "build", "dockerfile")).toBe("deploy/Dockerfile.server");
    expect(listOf(yamlAt(services, "server", "expose"))).toEqual(expect.arrayContaining(["3000", "8787"]));

    const resolvedPorts = listOf(yamlAt(services, "server", "ports")).map((entry) =>
      resolveComposeInterpolation(entry),
    );
    expect(resolvedPorts).toContain("0.0.0.0:3000:3000");
    expect(resolvedPorts).toContain("0.0.0.0:8787:8787");
  });

  it("configures four valid docker pool runners with unique names, matched data dirs, and disjoint subnet pools", async () => {
    const composeText = await readFile(path.join(repoRoot, "docker-compose.yml"), "utf8");
    const parsed = parseYaml(composeText);
    const runnerServices = ["runner-1", "runner-2", "runner-3", "runner-4"] as const;

    const names = new Set<string>();
    const dataDirs = new Set<string>();
    const ranges: { readonly start: number; readonly end: number }[] = [];
    let totalSubnets = 0;

    for (const serviceName of runnerServices) {
      const service = yamlAt(parsed, "services", serviceName);
      expect(service).toBeDefined();
      expect(yamlAt(parsed, "services", serviceName, "image")).toBe("ostra/runner:0.0.0");
      if (serviceName === "runner-1") {
        expect(yamlAt(parsed, "services", serviceName, "build", "context")).toBe(".");
        expect(yamlAt(parsed, "services", serviceName, "build", "dockerfile")).toBe("deploy/Dockerfile.runner");
      } else {
        expect(yamlAt(parsed, "services", serviceName, "pull_policy")).toBe("never");
      }

      const rawEnv = envMapOf(service);
      const resolvedEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(rawEnv)) {
        resolvedEnv[key] = resolveComposeInterpolation(value);
      }

      const result = parseRunnerConfig({ flags: {}, env: resolvedEnv });
      expect(result.ok, `${serviceName}: ${result.ok ? "" : result.errors.join("; ")}`).toBe(true);
      if (!result.ok) {
        continue;
      }

      expect(result.config.executor).toBe("docker");
      expect(result.config.slots).toBe(4);
      expect(result.config.name).toBeDefined();
      expect(result.config.dataDir).toBeDefined();
      if (result.config.name === undefined || result.config.dataDir === undefined) {
        throw new Error(`${serviceName} must define name and dataDir`);
      }

      expect(names.has(result.config.name)).toBe(false);
      names.add(result.config.name);

      expect(dataDirs.has(result.config.dataDir)).toBe(false);
      dataDirs.add(result.config.dataDir);

      // Host path must match container path so box token mounts resolve on the host Docker Engine.
      const volumes = listOf(yamlAt(parsed, "services", serviceName, "volumes"));
      expect(volumes).toContain("/var/run/docker.sock:/var/run/docker.sock");
      expect(volumes).toContain(`${result.config.dataDir}:${result.config.dataDir}`);
      expect(volumes).toContain("server-data:/var/lib/ostra-server:ro");

      const pool = parseBoxSubnetPool(result.config.boxSubnetPool);
      expect(pool).not.toBeNull();
      if (pool === null) {
        throw new Error(`invalid subnet pool on ${serviceName}`);
      }
      totalSubnets += pool.size;
      const start = pool.first;
      const end = pool.first + pool.size * 256 - 1;
      for (const prior of ranges) {
        const overlaps = start <= prior.end && prior.start <= end;
        expect(overlaps, `${serviceName} subnet pool overlaps an earlier runner`).toBe(false);
      }
      ranges.push({ start, end });
    }

    expect(names.size).toBe(4);
    expect(dataDirs.size).toBe(4);
    expect(totalSubnets).toBe(256);
  });
});
