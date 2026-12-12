import type { DetectedEnvironment } from "./detect.ts";

// Day-0 check detection (F-054, F-112): infers fast verification checks (typecheck, lint, test,
// cargo check/test, ruff/mypy/pytest, go vet/test) from manifests already read during project
// creation so tasks verify inside the runner box from day one. Returns [] on bare empty stubs.

export type DetectedCheck = {
  readonly name: string;
  readonly command: string;
  readonly timeoutSeconds: number;
};

export type DetectChecksInput = {
  readonly tree: readonly string[] | null;
  readonly files: ReadonlyMap<string, string>;
  readonly detection: DetectedEnvironment;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsePackageJson = (
  raw: string | undefined,
): { readonly packageManager: string | null; readonly scripts: ReadonlyMap<string, string> } => {
  if (raw === undefined) {
    return { packageManager: null, scripts: new Map() };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { packageManager: null, scripts: new Map() };
  }
  if (!isRecord(parsed)) {
    return { packageManager: null, scripts: new Map() };
  }
  const packageManager = typeof parsed["packageManager"] === "string" && parsed["packageManager"].trim() !== "" ? parsed["packageManager"].trim() : null;
  const scripts = new Map<string, string>();
  const rawScripts = parsed["scripts"];
  if (isRecord(rawScripts)) {
    for (const [key, value] of Object.entries(rawScripts)) {
      if (typeof value === "string" && value.trim() !== "") {
        scripts.set(key, value.trim());
      }
    }
  }
  return { packageManager, scripts };
};

const hasFile = (input: DetectChecksInput, name: string): boolean =>
  input.files.has(name) || input.tree?.includes(name) === true;

const scriptRunnerPrefix = (
  packageManager: string | null,
  input: DetectChecksInput,
): string => {
  const pm = packageManager?.toLowerCase() ?? "";
  const setup = input.detection.setupScript?.toLowerCase() ?? "";
  if (pm.startsWith("pnpm") || hasFile(input, "pnpm-lock.yaml") || setup.includes("pnpm ")) return "pnpm ";
  if (pm.startsWith("yarn") || hasFile(input, "yarn.lock") || setup.includes("yarn ")) return "yarn ";
  if (pm.startsWith("bun") || hasFile(input, "bun.lock") || setup.includes("bun ")) return "bun run ";
  return "npm run ";
};

const isPlaceholderNpmTest = (script: string): boolean => /no test specified/i.test(script);

/**
 * Detects sensible default verification checks for a repository from manifests already fetched
 * during project creation. Returns an empty list for bare/empty stub repositories.
 */
export const detectRepoChecks = (input: DetectChecksInput): readonly DetectedCheck[] => {
  const checks: DetectedCheck[] = [];
  const seenNames = new Set<string>();
  const add = (check: DetectedCheck): void => {
    if (!seenNames.has(check.name)) {
      seenNames.add(check.name);
      checks.push(check);
    }
  };

  // 1. Node / TypeScript (`package.json` scripts)
  const pkg = parsePackageJson(input.files.get("package.json"));
  if (pkg.scripts.size > 0) {
    const prefix = scriptRunnerPrefix(pkg.packageManager, input);
    const typecheckKey = ["typecheck", "type-check", "check-types"].find((key) => pkg.scripts.has(key));
    if (typecheckKey !== undefined) {
      add({ name: "typecheck", command: `${prefix}${typecheckKey}`, timeoutSeconds: 300 });
    }
    if (pkg.scripts.has("lint")) {
      add({ name: "lint", command: `${prefix}lint`, timeoutSeconds: 300 });
    }
    const testScript = pkg.scripts.get("test");
    if (testScript !== undefined && !isPlaceholderNpmTest(testScript)) {
      add({ name: "test", command: `${prefix}test`, timeoutSeconds: 600 });
    }
    if (checks.length === 0) {
      if (pkg.scripts.has("check")) {
        add({ name: "check", command: `${prefix}check`, timeoutSeconds: 300 });
      } else if (pkg.scripts.has("build")) {
        add({ name: "build", command: `${prefix}build`, timeoutSeconds: 600 });
      }
    }
  }

  // 2. Rust (`Cargo.toml`)
  if (hasFile(input, "Cargo.toml")) {
    add({ name: "cargo-check", command: "cargo check --all-targets", timeoutSeconds: 600 });
    add({ name: "cargo-test", command: "cargo test", timeoutSeconds: 600 });
  }

  // 3. Python (`pyproject.toml` / `requirements*.txt`)
  const pyproject = input.files.get("pyproject.toml") ?? "";
  const reqs = `${input.files.get("requirements.txt") ?? ""}\n${input.files.get("requirements-dev.txt") ?? ""}`;
  if (pyproject !== "" || reqs.trim() !== "") {
    if (/^\[tool\.ruff\b/m.test(pyproject)) {
      add({ name: "ruff", command: "ruff check .", timeoutSeconds: 300 });
    }
    if (/^\[tool\.mypy\b/m.test(pyproject)) {
      add({ name: "mypy", command: "mypy .", timeoutSeconds: 300 });
    }
    if (/^\[tool\.pytest\b/m.test(pyproject) || /\bpytest\b/i.test(pyproject) || /\bpytest\b/i.test(reqs)) {
      add({ name: "pytest", command: "pytest", timeoutSeconds: 600 });
    }
  }

  // 4. Go (`go.mod`)
  if (hasFile(input, "go.mod")) {
    add({ name: "go-vet", command: "go vet ./...", timeoutSeconds: 300 });
    add({ name: "go-test", command: "go test ./...", timeoutSeconds: 600 });
  }

  return checks;
};
