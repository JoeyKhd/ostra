import { memoryPathSchema, utf8ByteLength } from "@ostra/protocol";
import type { RepoFullName } from "@ostra/protocol";

import { pathsToRead } from "./detect.ts";
import type { DetectedEnvironment } from "./detect.ts";

// Day-0 repository architecture map synthesis (F-186, ADR 0082): builds a compact, context-mindful
// initial RepoMemoryMap from root manifests, docs, and the repository tree already read during
// project creation — without making extra code-host calls or bloating agent context.

/** Extra root files read alongside environment detection to orient the Day-0 repo map. */
export const overviewContentPaths = ["README.md", "readme.md", "AGENTS.md", "Cargo.toml", "pyproject.toml", "go.mod"] as const;

/** Root files read on project creation: environment detection paths plus overview manifests/docs. */
export const pathsToReadWithOverview = (tree: readonly string[] | null): readonly string[] => {
  const base = pathsToRead(tree);
  if (tree === null) {
    return [...new Set([...base, ...overviewContentPaths])];
  }
  const present = new Set(tree);
  const extras = overviewContentPaths.filter((path) => present.has(path));
  return [...new Set([...base, ...extras])];
};

export type InitialRepoMapInput = {
  readonly projectName: string;
  readonly fullName: RepoFullName;
  readonly siblingRepos: readonly RepoFullName[];
  readonly tree: readonly string[] | null;
  readonly files: ReadonlyMap<string, string>;
  readonly detection: DetectedEnvironment;
};

export type InitialRepoMap = {
  readonly summary: string;
  readonly architecture: string;
  readonly commands: string;
  readonly keyPaths: readonly string[];
};

const SUMMARY_MAX_CHARS = 280;
const ARCHITECTURE_MAX_CHARS = 700;
const COMMANDS_MAX_CHARS = 320;
const TOTAL_MAX_BYTES = 1_400;
const KEY_PATHS_MAX = 8;

const PREFERRED_SCRIPT_KEYS = ["dev", "start", "build", "test", "typecheck", "lint", "check"] as const;

const KEY_ROOT_FILES = [
  "AGENTS.md",
  "README.md",
  "readme.md",
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
  "docker-compose.yml",
  "compose.yml",
] as const;

const IGNORED_TOP_DIRS = new Set([".git", ".github", ".vscode", ".idea", "node_modules", "dist", "build", "target", ".next", "out", "coverage", "__pycache__"]);

const clipChars = (text: string, maxChars: number): string => {
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
};

const clipUtf8 = (text: string, maxBytes: number): string => {
  if (utf8ByteLength(text) <= maxBytes) return text;
  let end = text.length;
  while (end > 1 && utf8ByteLength(`${text.slice(0, end).trimEnd()}…`) > maxBytes) {
    end = Math.floor(end * 0.85);
  }
  return `${text.slice(0, Math.max(1, end)).trimEnd()}…`;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsePackageJson = (
  raw: string | undefined,
): {
  readonly name: string | null;
  readonly description: string | null;
  readonly packageManager: string | null;
  readonly workspaces: readonly string[];
  readonly scripts: ReadonlyMap<string, string>;
} => {
  if (raw === undefined) {
    return { name: null, description: null, packageManager: null, workspaces: [], scripts: new Map() };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { name: null, description: null, packageManager: null, workspaces: [], scripts: new Map() };
  }
  if (!isRecord(parsed)) {
    return { name: null, description: null, packageManager: null, workspaces: [], scripts: new Map() };
  }
  const name = typeof parsed["name"] === "string" && parsed["name"].trim() !== "" ? parsed["name"].trim() : null;
  const description = typeof parsed["description"] === "string" && parsed["description"].trim() !== "" ? parsed["description"].trim() : null;
  const packageManager = typeof parsed["packageManager"] === "string" && parsed["packageManager"].trim() !== "" ? parsed["packageManager"].trim() : null;
  const rawWorkspaces = parsed["workspaces"];
  const workspaceList = Array.isArray(rawWorkspaces)
    ? rawWorkspaces
    : isRecord(rawWorkspaces) && Array.isArray(rawWorkspaces["packages"])
      ? rawWorkspaces["packages"]
      : [];
  const workspaces = workspaceList.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  const scripts = new Map<string, string>();
  const rawScripts = parsed["scripts"];
  if (isRecord(rawScripts)) {
    for (const [key, value] of Object.entries(rawScripts)) {
      if (typeof value === "string" && value.trim() !== "") {
        scripts.set(key, value.trim());
      }
    }
  }
  return { name, description, packageManager, workspaces, scripts };
};

const parseTomlField = (raw: string | undefined, section: string, field: string): string | null => {
  if (raw === undefined) return null;
  const sectionPattern = new RegExp(`^\\[${section}\\]\\s*$`, "m");
  const match = sectionPattern.exec(raw);
  if (match === null) return null;
  const rest = raw.slice(match.index + match[0].length);
  const nextSection = rest.search(/^\[/m);
  const body = nextSection === -1 ? rest : rest.slice(0, nextSection);
  const fieldPattern = new RegExp(`^\\s*${field}\\s*=\\s*"([^"\\r\\n]+)"`, "m");
  const found = fieldPattern.exec(body);
  const value = found?.[1]?.trim();
  return value !== undefined && value !== "" ? value : null;
};

const parseGoModule = (raw: string | undefined): string | null => {
  if (raw === undefined) return null;
  const match = /^\s*module\s+(\S+)/m.exec(raw);
  return match?.[1]?.trim() ?? null;
};

/** Extracts the first clean prose sentence or paragraph from Markdown, stripping badges, tags and URLs. */
const extractMarkdownSummary = (raw: string | undefined): string | null => {
  if (raw === undefined || raw.trim() === "") return null;
  const lines = raw.slice(0, 8_192).split(/\r?\n/);
  let inCodeFence = false;
  const paragraph: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```") || line.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      if (paragraph.length > 0) break;
      continue;
    }
    if (inCodeFence) continue;
    if (line === "") {
      if (paragraph.length > 0) break;
      continue;
    }
    if (line.startsWith("#") || line.startsWith(">") || line.startsWith("|") || line.startsWith("<!--") || /^[-*_]{3,}$/.test(line)) {
      if (paragraph.length > 0) break;
      continue;
    }
    const cleaned = line
      .replace(/!\[[^\]]*]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length < 12) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(cleaned);
    if (paragraph.join(" ").length >= SUMMARY_MAX_CHARS) break;
  }
  const text = paragraph.join(" ").trim();
  return text.length >= 12 ? clipChars(text, SUMMARY_MAX_CHARS) : null;
};

/** Summarizes top-level directories from the repo tree, noting direct child packages for monorepos. */
const summarizeTopDirs = (tree: readonly string[] | null): { readonly dirs: readonly string[]; readonly line: string | null } => {
  if (tree === null || tree.length === 0) return { dirs: [], line: null };
  const childrenByTop = new Map<string, Set<string>>();
  for (const entry of tree) {
    const parts = entry.split("/").filter((part) => part !== "");
    if (parts.length < 2) continue;
    const top = parts[0];
    if (top === undefined || IGNORED_TOP_DIRS.has(top) || top.startsWith(".")) continue;
    const children = childrenByTop.get(top) ?? new Set<string>();
    const second = parts[1];
    if (parts.length >= 3 && second !== undefined && !second.startsWith(".")) {
      children.add(second);
    }
    childrenByTop.set(top, children);
  }
  const dirs = [...childrenByTop.keys()].sort((a, b) => a.localeCompare(b)).slice(0, 8);
  if (dirs.length === 0) return { dirs: [], line: null };
  const formatted = dirs.map((dir) => {
    const kids = [...(childrenByTop.get(dir) ?? [])].sort((a, b) => a.localeCompare(b));
    if (kids.length > 0 && kids.length <= 5 && (dir === "apps" || dir === "packages" || dir === "services")) {
      return `${dir}/ (${kids.join(", ")})`;
    }
    if (kids.length > 5 && (dir === "apps" || dir === "packages" || dir === "services")) {
      return `${dir}/ (${kids.slice(0, 4).join(", ")}, +${String(kids.length - 4)})`;
    }
    return `${dir}/`;
  });
  return { dirs, line: `Layout: ${formatted.join(", ")}` };
};

const scriptRunnerPrefix = (pkg: ReturnType<typeof parsePackageJson>, detection: DetectedEnvironment): string => {
  const pm = pkg.packageManager?.toLowerCase() ?? "";
  const setup = detection.setupScript?.toLowerCase() ?? "";
  if (pm.startsWith("pnpm") || setup.includes("pnpm ")) return "pnpm ";
  if (pm.startsWith("yarn") || setup.includes("yarn ")) return "yarn ";
  if (pm.startsWith("bun") || setup.includes("bun ")) return "bun run ";
  return "npm run ";
};

/**
 * Synthesizes a compact, high-signal Day-0 `RepoMemoryMap` from files and tree metadata already
 * fetched during project creation. Returns `null` for bare/empty stub repositories so agent
 * context is never polluted with low-signal boilerplate.
 */
export const synthesizeInitialRepoMap = (input: InitialRepoMapInput): InitialRepoMap | null => {
  const pkg = parsePackageJson(input.files.get("package.json"));
  const cargoDesc = parseTomlField(input.files.get("Cargo.toml"), "package", "description");
  const cargoName = parseTomlField(input.files.get("Cargo.toml"), "package", "name");
  const pyprojectDesc = parseTomlField(input.files.get("pyproject.toml"), "project", "description");
  const pyprojectName = parseTomlField(input.files.get("pyproject.toml"), "project", "name");
  const goModule = parseGoModule(input.files.get("go.mod"));
  const readmeSummary = extractMarkdownSummary(input.files.get("README.md") ?? input.files.get("readme.md"));
  const agentsSummary = extractMarkdownSummary(input.files.get("AGENTS.md"));
  const layout = summarizeTopDirs(input.tree);

  const usefulScripts = PREFERRED_SCRIPT_KEYS.filter((key) => pkg.scripts.has(key));
  const hasMeaningfulSignals =
    readmeSummary !== null ||
    agentsSummary !== null ||
    pkg.description !== null ||
    pkg.workspaces.length > 0 ||
    usefulScripts.length > 0 ||
    cargoDesc !== null ||
    cargoName !== null ||
    pyprojectDesc !== null ||
    pyprojectName !== null ||
    goModule !== null ||
    input.detection.services.length > 0 ||
    input.detection.appProcesses.length > 0 ||
    input.siblingRepos.length > 0 ||
    layout.dirs.length > 0;

  if (!hasMeaningfulSignals) {
    return null;
  }

  // Summary: manifest description -> README -> AGENTS -> clean fallback, plus sibling relationship.
  const baseSummary =
    pkg.description ??
    cargoDesc ??
    pyprojectDesc ??
    readmeSummary ??
    agentsSummary ??
    `${input.fullName} repository in project "${input.projectName}".`;

  const siblingSentence =
    input.siblingRepos.length > 0
      ? ` Part of multi-repo project "${input.projectName}" alongside ${input.siblingRepos.join(", ")}.`
      : "";
  const summary = clipChars(`${baseSummary.replace(/\.+$/, "")}.${siblingSentence}`, SUMMARY_MAX_CHARS);

  // Architecture: stack/manifests, top-level layout, backing services, app processes, sibling links.
  const archLines: string[] = [];
  const stackParts: string[] = [];
  if (pkg.packageManager !== null) stackParts.push(`Node (${pkg.packageManager})`);
  else if (input.files.has("package.json")) stackParts.push("Node/JS");
  if (pkg.workspaces.length > 0) stackParts.push(`workspaces: ${pkg.workspaces.slice(0, 4).join(", ")}`);
  if (cargoName !== null) stackParts.push(`Rust crate ${cargoName}`);
  if (pyprojectName !== null) stackParts.push(`Python package ${pyprojectName}`);
  if (goModule !== null) stackParts.push(`Go module ${goModule}`);
  for (const tool of input.detection.tools.slice(0, 4)) {
    const label = `${tool.tool} ${tool.version}`;
    if (!stackParts.some((item) => item.toLowerCase().includes(tool.tool.toLowerCase()))) {
      stackParts.push(label);
    }
  }
  if (stackParts.length > 0) {
    archLines.push(`- Stack: ${stackParts.join("; ")}`);
  }
  if (layout.line !== null) {
    archLines.push(`- ${layout.line}`);
  }
  if (input.detection.services.length > 0) {
    const svc = input.detection.services
      .slice(0, 5)
      .map((service) => `${service.name}${service.image === null ? "" : ` (${service.image})`}${service.ports.length > 0 ? ` :${service.ports.map(String).join(",")}` : ""}`);
    archLines.push(`- Services: ${svc.join(", ")}`);
  }
  if (input.detection.appProcesses.length > 0) {
    const procs = input.detection.appProcesses
      .slice(0, 5)
      .map((proc) => `${proc.name} (${proc.folder === "." ? "root" : proc.folder}, port ${String(proc.port)}${proc.primary ? ", primary" : ""})`);
    archLines.push(`- App processes: ${procs.join(", ")}`);
  }
  if (input.siblingRepos.length > 0) {
    archLines.push(`- Project relationships: shares workspace with ${input.siblingRepos.join(", ")} in "${input.projectName}".`);
  }
  if (archLines.length === 0) {
    archLines.push(`- Repository ${input.fullName} in project "${input.projectName}".`);
  }
  let architecture = clipChars(archLines.join("\n"), ARCHITECTURE_MAX_CHARS);

  // Commands: setup script + key scripts from package.json.
  const commandLines: string[] = [];
  if (input.detection.setupScript !== null && input.detection.setupScript.trim() !== "") {
    commandLines.push(`setup: ${input.detection.setupScript.trim().replaceAll(/\r?\n/g, " && ")}`);
  }
  const prefix = scriptRunnerPrefix(pkg, input.detection);
  for (const key of usefulScripts.slice(0, 6)) {
    commandLines.push(`${key}: ${prefix}${key}`);
  }
  let commands = clipChars(commandLines.join("\n"), COMMANDS_MAX_CHARS);

  // Key paths: validated existing manifests/docs + top-level source directories.
  const treeSet = input.tree === null ? null : new Set(input.tree);
  const candidatePaths: string[] = [];
  for (const file of KEY_ROOT_FILES) {
    if (input.files.has(file) || treeSet?.has(file) === true) {
      candidatePaths.push(file);
    }
  }
  for (const dir of layout.dirs) {
    candidatePaths.push(dir);
  }
  const keyPaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const candidate of candidatePaths) {
    const parsed = memoryPathSchema.safeParse(candidate);
    if (parsed.success && !seenPaths.has(parsed.data)) {
      seenPaths.add(parsed.data);
      keyPaths.push(parsed.data);
    }
    if (keyPaths.length >= KEY_PATHS_MAX) break;
  }

  // Enforce strict overall byte cap so Day-0 maps stay light in agent context.
  const summaryBytes = utf8ByteLength(summary);
  const remainingForArchAndCmd = Math.max(256, TOTAL_MAX_BYTES - summaryBytes);
  if (utf8ByteLength(architecture) + utf8ByteLength(commands) > remainingForArchAndCmd) {
    const cmdBudget = Math.min(utf8ByteLength(commands), Math.floor(remainingForArchAndCmd * 0.35));
    commands = clipUtf8(commands, cmdBudget);
    architecture = clipUtf8(architecture, Math.max(128, remainingForArchAndCmd - utf8ByteLength(commands)));
  }

  return { summary, architecture, commands, keyPaths };
};
