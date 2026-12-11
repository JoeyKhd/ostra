import { createHash } from "node:crypto";

import { z } from "zod";

// Milestone 16 (F-179/c3, Q407, ADR 0079):
// Canonical SHA-256 hash over sorted `{ name, description, inputSchema }` MCP tool descriptors and
// structured rug-pull diff (`added`, `removed`, `changed`). Deterministic across tool ordering and
// nested JSON object key ordering, using UTF-8 byte order (never locale sorting).

/** Loose vendor schema for one MCP `tools/list` entry (tolerates unknown vendor fields per AGENTS.md). */
export const mcpToolDescriptorSchema = z.looseObject({
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.unknown().optional(),
});

/** Normalized subset of an MCP tool descriptor covered by `toolListHash`. */
export type McpToolDescriptor = {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
};

/** Strict schema for a stored `pendingToolNames` rug-pull diff (ostra-owned data rejects unknown keys). */
export const toolListDiffSchema = z.strictObject({
  added: z.array(z.string().min(1)),
  removed: z.array(z.string().min(1)),
  changed: z.array(z.string().min(1)),
});

/** Structured diff between a previously accepted `tools/list` and a freshly fetched one. */
export type ToolListDiff = {
  readonly hasChanges: boolean;
  readonly previousHash: string;
  readonly currentHash: string;
  /** Tool names present now that were not in the previous list, sorted by UTF-8 bytes. */
  readonly added: readonly string[];
  /** Tool names present previously that are no longer in the current list, sorted by UTF-8 bytes. */
  readonly removed: readonly string[];
  /** Tool names present in both whose `description` or `inputSchema` changed, sorted by UTF-8 bytes. */
  readonly changed: readonly string[];
};

const encoder = new TextEncoder();

/** Deterministic UTF-8 byte comparator (independent of host locale). */
const compareUtf8 = (a: string, b: string): number => {
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  const len = Math.min(bytesA.length, bytesB.length);
  for (let index = 0; index < len; index += 1) {
    const diff = (bytesA[index] ?? 0) - (bytesB[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return bytesA.length - bytesB.length;
};

/** Canonical JSON serialization with UTF-8 sorted object keys and undefined object properties omitted. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, propValue]) => propValue !== undefined)
      .sort(([keyA], [keyB]) => compareUtf8(keyA, keyB));
    return `{${entries.map(([key, propValue]) => `${JSON.stringify(key)}:${canonicalJson(propValue)}`).join(",")}}`;
  }
  return "null";
};

const canonicalToolEntry = (tool: McpToolDescriptor): { readonly name: string; readonly canonical: string } => ({
  name: tool.name,
  canonical: canonicalJson({
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema ?? null,
  }),
});

/** Deduplicates by tool name (keeping the canonical representation) and sorts by UTF-8 bytes of `name`. */
const normalizeToolMap = (tools: readonly McpToolDescriptor[]): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  const entries = tools
    .map(canonicalToolEntry)
    .sort((a, b) => compareUtf8(a.name, b.name) || compareUtf8(a.canonical, b.canonical));
  for (const entry of entries) {
    map.set(entry.name, entry.canonical);
  }
  return map;
};

const hashCanonicalMap = (map: ReadonlyMap<string, string>): string => {
  const ordered = [...map.entries()].sort(([nameA], [nameB]) => compareUtf8(nameA, nameB));
  const payload = `[${ordered.map(([, canonical]) => canonical).join(",")}]`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
};

/**
 * Computes the canonical lowercase SHA-256 hex `toolListHash` over sorted
 * `{ name, description, inputSchema }` MCP tool descriptors (F-179/c3, Q407).
 */
export const computeToolListHash = (tools: readonly McpToolDescriptor[]): string => hashCanonicalMap(normalizeToolMap(tools));

/**
 * Compares two full MCP tool descriptor lists and returns both canonical hashes and the structured
 * rug-pull diff (`added`, `removed`, `changed`), all sorted deterministically.
 */
export const diffToolLists = (
  previous: readonly McpToolDescriptor[],
  current: readonly McpToolDescriptor[],
): ToolListDiff => {
  const prevMap = normalizeToolMap(previous);
  const currMap = normalizeToolMap(current);
  const previousHash = hashCanonicalMap(prevMap);
  const currentHash = hashCanonicalMap(currMap);

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [name, currCanonical] of currMap.entries()) {
    const prevCanonical = prevMap.get(name);
    if (prevCanonical === undefined) {
      added.push(name);
    } else if (prevCanonical !== currCanonical) {
      changed.push(name);
    }
  }
  for (const name of prevMap.keys()) {
    if (!currMap.has(name)) {
      removed.push(name);
    }
  }

  added.sort(compareUtf8);
  removed.sort(compareUtf8);
  changed.sort(compareUtf8);

  return {
    hasChanges: previousHash !== currentHash,
    previousHash,
    currentHash,
    added,
    removed,
    changed,
  };
};

/**
 * Fallback name-only diff when only the previous `toolListHash` and previous `toolNames` are stored
 * on `LibraryItem` / `LibraryItemVersion`: detects added/removed names and marks whether the
 * canonical hash still differs even if tool names are identical (e.g. a silent description or
 * `inputSchema` rug pull).
 */
export const diffToolListAgainstHash = (input: {
  readonly previousHash: string | null;
  readonly previousNames: readonly string[];
  readonly currentTools: readonly McpToolDescriptor[];
}): {
  readonly hasChanges: boolean;
  readonly currentHash: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** True when the hash changed while the set of tool names stayed identical (schema/description change). */
  readonly metadataChangedOnly: boolean;
} => {
  const currentHash = computeToolListHash(input.currentTools);
  const prevSet = new Set(input.previousNames);
  const currSet = new Set(input.currentTools.map((tool) => tool.name));

  const added = [...currSet].filter((name) => !prevSet.has(name)).sort(compareUtf8);
  const removed = [...prevSet].filter((name) => !currSet.has(name)).sort(compareUtf8);
  const hasChanges = input.previousHash !== null && input.previousHash !== currentHash;
  const metadataChangedOnly = hasChanges && added.length === 0 && removed.length === 0;

  return { hasChanges, currentHash, added, removed, metadataChangedOnly };
};
