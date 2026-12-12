import { describe, expect, it } from "vitest";

import { detectEnvironment } from "./detect.ts";
import { detectRepoChecks } from "./detect-checks.ts";

describe("Day-0 check detection (F-054, F-112)", () => {
  it("F-054/c1: returns no checks for bare empty package.json stubs", () => {
    const files = new Map([["package.json", "{}"]]);
    const detection = detectEnvironment({ tree: ["package.json"], files });
    expect(detectRepoChecks({ tree: ["package.json"], files, detection })).toEqual([]);
  });

  it("F-054/c1: detects pnpm typecheck, lint and test scripts and skips npm's placeholder test", () => {
    const files = new Map<string, string>([
      [
        "package.json",
        JSON.stringify({
          packageManager: "pnpm@10.0.0",
          scripts: {
            typecheck: "tsc --noEmit",
            lint: "eslint .",
            test: "vitest run",
            build: "tsup",
          },
        }),
      ],
      ["pnpm-lock.yaml", "lockfileVersion: '9.0'\n"],
    ]);
    const tree = ["package.json", "pnpm-lock.yaml"];
    const detection = detectEnvironment({ tree, files });
    expect(detectRepoChecks({ tree, files, detection })).toEqual([
      { name: "typecheck", command: "pnpm typecheck", timeoutSeconds: 300 },
      { name: "lint", command: "pnpm lint", timeoutSeconds: 300 },
      { name: "test", command: "pnpm test", timeoutSeconds: 600 },
    ]);

    const placeholderFiles = new Map([
      [
        "package.json",
        JSON.stringify({
          scripts: { test: 'echo "Error: no test specified" && exit 1', build: "tsc" },
        }),
      ],
    ]);
    const placeholderDetection = detectEnvironment({ tree: ["package.json"], files: placeholderFiles });
    expect(detectRepoChecks({ tree: ["package.json"], files: placeholderFiles, detection: placeholderDetection })).toEqual([
      { name: "build", command: "npm run build", timeoutSeconds: 600 },
    ]);
  });

  it("F-054/c1: detects Rust, Python and Go checks from standard manifests", () => {
    const rustFiles = new Map([["Cargo.toml", '[package]\nname = "demo"\n']]);
    expect(detectRepoChecks({ tree: ["Cargo.toml"], files: rustFiles, detection: detectEnvironment({ tree: ["Cargo.toml"], files: rustFiles }) })).toEqual([
      { name: "cargo-check", command: "cargo check --all-targets", timeoutSeconds: 600 },
      { name: "cargo-test", command: "cargo test", timeoutSeconds: 600 },
    ]);

    const pyFiles = new Map([
      ["pyproject.toml", "[tool.ruff]\nline-length = 100\n\n[tool.mypy]\nstrict = true\n\n[tool.pytest.ini_options]\n"],
    ]);
    expect(detectRepoChecks({ tree: ["pyproject.toml"], files: pyFiles, detection: detectEnvironment({ tree: ["pyproject.toml"], files: pyFiles }) })).toEqual([
      { name: "ruff", command: "ruff check .", timeoutSeconds: 300 },
      { name: "mypy", command: "mypy .", timeoutSeconds: 300 },
      { name: "pytest", command: "pytest", timeoutSeconds: 600 },
    ]);

    const goFiles = new Map([["go.mod", "module example.com/app\n\ngo 1.24\n"]]);
    expect(detectRepoChecks({ tree: ["go.mod"], files: goFiles, detection: detectEnvironment({ tree: ["go.mod"], files: goFiles }) })).toEqual([
      { name: "go-vet", command: "go vet ./...", timeoutSeconds: 300 },
      { name: "go-test", command: "go test ./...", timeoutSeconds: 600 },
    ]);
  });
});
