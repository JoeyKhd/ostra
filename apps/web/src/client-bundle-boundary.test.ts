import { glob, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

// Client Component bundle boundary check: a `"use client"` component (and every local module it
// reaches) must never value-import server-only packages (`@ostra/domain` root barrel, `@ostra/db`,
// `@ostra/api`, `@ostra/jobs`, `@ostra/adapter-*`, or Node built-ins), and every browser subpath
// exported by `@ostra/domain` must remain free of those server-only imports too. Without this
// boundary, Turbopack fails in the browser with `Module not found: Can't resolve 'dns'` (via `pg`).

const webSrcDir = import.meta.dirname;
const repoRoot = path.resolve(webSrcDir, "..", "..", "..");
const domainDir = path.join(repoRoot, "packages", "domain");

const FORBIDDEN_PACKAGES = new Set([
  "@ostra/domain",
  "@ostra/domain/testing",
  "@ostra/db",
  "@ostra/api",
  "@ostra/jobs",
  "fs",
  "path",
  "dns",
  "net",
  "tls",
  "crypto",
  "child_process",
  "http",
  "https",
  "stream",
  "os",
]);

const isForbiddenSpecifier = (specifier: string): boolean =>
  FORBIDDEN_PACKAGES.has(specifier) ||
  specifier.startsWith("node:") ||
  specifier.startsWith("@ostra/db/") ||
  specifier.startsWith("@ostra/adapter-");

const exists = (file: string): Promise<boolean> =>
  stat(file).then(
    (info) => info.isFile(),
    () => false,
  );

/** Strips block and line comments so commented-out imports are ignored. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Extracts runtime (non-`import type` / non-`export type`) module specifiers from TS/TSX source. */
const runtimeSpecifiersOf = (source: string): readonly string[] => {
  const clean = stripComments(source);
  const specifiers: string[] = [];

  for (const match of clean.matchAll(/(?:^|\n)\s*(import|export)\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g)) {
    const clause = (match[2] ?? "").trim();
    const specifier = match[3];
    if (specifier === undefined) {
      continue;
    }
    if (clause.startsWith("type ") || clause.startsWith("type{")) {
      continue;
    }
    specifiers.push(specifier);
  }

  for (const match of clean.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier !== undefined) {
      specifiers.push(specifier);
    }
  }

  return specifiers;
};

const resolveLocalModule = async (fromFile: string, specifier: string, aliasRoot: string | null): Promise<string | null> => {
  let base: string | null = null;
  if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (aliasRoot !== null && specifier.startsWith("@/")) {
    base = path.join(aliasRoot, specifier.slice(2));
  }
  if (base === null) {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }
  return null;
};

const domainPkgSchema = z.looseObject({
  exports: z.record(z.string(), z.string()),
});

describe("apps/web client bundle boundary", () => {
  it("keeps every Client Component and its transitive local imports free of server-only packages", async () => {
    const clientEntries: string[] = [];
    for await (const rel of glob("**/*.{ts,tsx}", { cwd: webSrcDir })) {
      if (/\.test\.tsx?$/.test(rel)) {
        continue;
      }
      const full = path.join(webSrcDir, rel);
      const text = await readFile(full, "utf8");
      if (/^\s*["']use client["'];?/m.test(text.slice(0, 200))) {
        clientEntries.push(full);
      }
    }

    expect(clientEntries.length).toBeGreaterThan(20);

    const visited = new Set<string>();
    const queue = [...clientEntries];
    const violations: string[] = [];

    while (queue.length > 0) {
      const current = queue.pop();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      visited.add(current);

      const text = await readFile(current, "utf8");
      for (const specifier of runtimeSpecifiersOf(text)) {
        if (isForbiddenSpecifier(specifier)) {
          violations.push(`${path.relative(repoRoot, current).replaceAll("\\", "/")} -> ${specifier}`);
          continue;
        }
        const local = await resolveLocalModule(current, specifier, webSrcDir);
        if (local !== null && !visited.has(local)) {
          queue.push(local);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("keeps every browser subpath exported by @ostra/domain free of @ostra/db, @ostra/adapter-* and node:* runtime imports", async () => {
    const pkgRaw: unknown = JSON.parse(await readFile(path.join(domainDir, "package.json"), "utf8"));
    const pkg = domainPkgSchema.parse(pkgRaw);
    const browserExports = Object.entries(pkg.exports).filter(([key]) => key !== "." && key !== "./testing");
    expect(browserExports.length).toBeGreaterThanOrEqual(10);

    const violations: string[] = [];

    for (const [subpath, target] of browserExports) {
      const entryFile = path.resolve(domainDir, target);
      expect(await exists(entryFile), `missing target for ${subpath}: ${target}`).toBe(true);

      const visited = new Set<string>();
      const queue = [entryFile];
      while (queue.length > 0) {
        const current = queue.pop();
        if (current === undefined || visited.has(current)) {
          continue;
        }
        visited.add(current);

        const text = await readFile(current, "utf8");
        for (const specifier of runtimeSpecifiersOf(text)) {
          if (isForbiddenSpecifier(specifier)) {
            violations.push(`@ostra/domain/${subpath.slice(2)} (${path.relative(repoRoot, current).replaceAll("\\", "/")}) -> ${specifier}`);
            continue;
          }
          const local = await resolveLocalModule(current, specifier, null);
          if (local !== null && !visited.has(local)) {
            queue.push(local);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
