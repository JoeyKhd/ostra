import { repoFullNameSchema, utf8ByteLength } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { detectEnvironment } from "./detect.ts";
import { pathsToReadWithOverview, synthesizeInitialRepoMap } from "./detect-repo-map.ts";

describe("Day-0 initial repo memory map synthesis (F-186)", () => {
  it("F-186/c1: returns null for bare empty stub repositories so context is not polluted", () => {
    const files = new Map([["package.json", "{}"]]);
    const detection = detectEnvironment({ tree: ["package.json"], files });
    const map = synthesizeInitialRepoMap({
      projectName: "Stub",
      fullName: repoFullNameSchema.parse("ostra-test/stub"),
      siblingRepos: [],
      tree: ["package.json"],
      files,
      detection,
    });
    expect(map).toBeNull();
  });

  it("F-186/c1: synthesizes a compact repo map with layout, services, app processes, commands and sibling relationships", () => {
    const files = new Map<string, string>([
      [
        "package.json",
        JSON.stringify({
          name: "acme-web",
          description: "Customer-facing Next.js storefront and checkout app",
          packageManager: "pnpm@10.0.0",
          workspaces: ["apps/*", "packages/*"],
          scripts: {
            dev: "next dev",
            build: "next build",
            test: "vitest run",
            lint: "eslint .",
            typecheck: "tsc --noEmit",
          },
        }),
      ],
      ["pnpm-lock.yaml", "lockfileVersion: '9.0'\n"],
      ["README.md", "# Acme Web\n\n![CI](https://example.com/badge.svg)\n\nMain web application talking to the billing API.\n"],
      ["docker-compose.yml", "services:\n  postgres:\n    image: postgres:16\n    ports:\n      - '5432:5432'\n"],
    ]);
    const tree = [
      "AGENTS.md",
      "README.md",
      "package.json",
      "pnpm-lock.yaml",
      "docker-compose.yml",
      "apps/web/src/index.ts",
      "apps/admin/src/index.ts",
      "packages/ui/src/button.tsx",
      "prisma/schema.prisma",
    ];
    const detection = detectEnvironment({ tree, files });
    const map = synthesizeInitialRepoMap({
      projectName: "Acme Commerce",
      fullName: repoFullNameSchema.parse("acme/web"),
      siblingRepos: [repoFullNameSchema.parse("acme/billing-api")],
      tree,
      files,
      detection,
    });

    expect(map).not.toBeNull();
    if (map === null) throw new Error("expected synthesized map");
    expect(map.summary).toContain("Customer-facing Next.js storefront and checkout app");
    expect(map.summary).toContain("acme/billing-api");
    expect(map.architecture).toContain("pnpm@10.0.0");
    expect(map.architecture).toContain("apps/ (admin, web)");
    expect(map.architecture).toContain("packages/ (ui)");
    expect(map.architecture).toContain("postgres");
    expect(map.architecture).toContain("acme/billing-api");
    expect(map.commands).toContain("pnpm test");
    expect(map.commands).toContain("pnpm lint");
    expect(map.keyPaths).toEqual(expect.arrayContaining(["AGENTS.md", "README.md", "package.json", "apps", "packages"]));
    const totalBytes = utf8ByteLength(map.summary) + utf8ByteLength(map.architecture) + utf8ByteLength(map.commands);
    expect(totalBytes).toBeLessThanOrEqual(1_400);
  });

  it("F-186/c1: caps huge README files tightly under the 1,400-byte Day-0 context budget", () => {
    const hugeReadme = `# Huge Repo\n\n${"This service handles distributed event ingestion and schema validation across clusters. ".repeat(600)}`;
    const files = new Map([["README.md", hugeReadme]]);
    const detection = detectEnvironment({ tree: ["README.md", "src/main.rs"], files });
    const map = synthesizeInitialRepoMap({
      projectName: "Huge",
      fullName: repoFullNameSchema.parse("acme/ingest"),
      siblingRepos: [],
      tree: ["README.md", "src/main.rs"],
      files,
      detection,
    });

    expect(map).not.toBeNull();
    if (map === null) throw new Error("expected synthesized map");
    const totalBytes = utf8ByteLength(map.summary) + utf8ByteLength(map.architecture) + utf8ByteLength(map.commands);
    expect(totalBytes).toBeLessThanOrEqual(1_400);
    expect(map.summary).toContain("distributed event ingestion");
  });

  it("F-186/c1: pathsToReadWithOverview appends present overview docs without mutating base detection paths", () => {
    const paths = pathsToReadWithOverview(["package.json", "README.md", "AGENTS.md", "src/index.ts"]);
    expect(paths).toEqual(expect.arrayContaining(["package.json", "README.md", "AGENTS.md"]));
    expect(paths).not.toContain("Cargo.toml");
  });
});
