import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseServerSettings } from "./settings.ts";

const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

const extractServerEnv = (composeText: string): Readonly<Record<string, string>> => {
  const lines = composeText.split(/\r?\n/);
  let inServer = false;
  let inEnvironment = false;
  const env: Record<string, string> = {};

  for (const line of lines) {
    if (/^  server:\s*$/.test(line)) {
      inServer = true;
      continue;
    }
    if (inServer && /^  [a-z0-9_-]+:\s*$/.test(line)) {
      break;
    }
    if (!inServer) {
      continue;
    }
    if (/^    environment:\s*$/.test(line)) {
      inEnvironment = true;
      continue;
    }
    if (inEnvironment && /^    [a-z0-9_-]+:/.test(line)) {
      break;
    }
    if (!inEnvironment) {
      continue;
    }
    const match = /^      ([A-Z0-9_]+):\s*(.*)$/.exec(line);
    if (match !== null) {
      const key = match[1];
      const value = match[2];
      if (key !== undefined && value !== undefined) {
        env[key] = value.trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  return env;
};

const parseEnvFile = (text: string): Readonly<Record<string, string>> => {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const equals = line.indexOf("=");
    if (equals <= 0) {
      continue;
    }
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    result[key] = value;
  }
  return result;
};

const resolveInterpolation = (
  value: string,
  overrides: Readonly<Record<string, string>> = {},
): string =>
  value.replace(/\$\{([A-Z0-9_]+):-([^}]*)\}/g, (_match, name: string, fallback: string) => {
    const override = overrides[name];
    return override !== undefined && override !== "" ? override : fallback;
  });

describe("root docker-compose.yml server settings", () => {
  it("parses cleanly with default compose interpolations", async () => {
    const composeText = await readFile(path.join(repoRoot, "docker-compose.yml"), "utf8");
    const rawEnv = extractServerEnv(composeText);
    expect(Object.keys(rawEnv).length).toBeGreaterThan(0);

    const resolved: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawEnv)) {
      resolved[key] = resolveInterpolation(value);
    }

    const parsed = parseServerSettings(resolved);
    expect(parsed.ok, parsed.ok ? "" : parsed.errors.join("; ")).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(resolved["OSTRA_PANEL_BIND_ADDRESS"]).toBe("0.0.0.0");
    expect(parsed.settings.mode).toBe("production");
    expect(parsed.settings.webPort).toBe(3000);
    expect(parsed.settings.corePort).toBe(8787);
    expect(parsed.settings.trustedProxies).toEqual(["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]);
    expect(parsed.settings.registryPrivateHosts).toEqual(["127.0.0.1:5050", "localhost:5050", "registry:5000"]);
  });

  it("parses cleanly when .env.example is loaded into Dokploy or .env", async () => {
    const composeText = await readFile(path.join(repoRoot, "docker-compose.yml"), "utf8");
    const envExampleText = await readFile(path.join(repoRoot, ".env.example"), "utf8");
    const envOverrides = parseEnvFile(envExampleText);
    const rawEnv = extractServerEnv(composeText);

    // Compose loads env_file (.env) first, then applies `environment:` with `${VAR:-...}` resolved.
    const combined: Record<string, string> = { ...envOverrides };
    for (const [key, value] of Object.entries(rawEnv)) {
      combined[key] = resolveInterpolation(value, envOverrides);
    }

    const parsed = parseServerSettings(combined);
    expect(parsed.ok, parsed.ok ? "" : parsed.errors.join("; ")).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.settings.publicUrl).toBe("https://ostra.example.com");
    expect(parsed.settings.corePublicUrl).toBe("https://core.ostra.example.com");
    expect(parsed.settings.firstAdmin.email).toBe("admin@example.com");
    expect(parsed.settings.firstAdmin.username).toBe("admin");
    expect(parsed.settings.firstAdmin.password).toBe("change-me-before-first-deploy");
    expect(parsed.settings.firstAdmin.organizationName).toBe("Acme");
  });
});
