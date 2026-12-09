import path from "node:path";

import { normalizeRulePath } from "@ostra/protocol";

import { adapterError, ok } from "../common/result.ts";
import type { AdapterResult } from "../common/result.ts";
import { existsInside, renameInside } from "../executor/safe-files.ts";

// Hiding a repo's own agent config (ADR 0049, Q171). A repo is untrusted input: its agent config
// could allow everything, or add an MCP server that leaks the workspace. An agent that can't make
// the profile's settings win (`projectConfigOverride: false`) gets the files its adapter names in
// `repoConfigPaths` moved aside for the task, and put back before the commit, so they never show
// in the diff as deleted. The checkouts are the agent's to change between sessions: each file is
// found and moved through `safe-files`, so a folder on the way the agent made a link (to the
// sidecar's own state, say) is refused, never followed (security review 2026-12-09).

/** The suffix a hidden file carries while the task runs. */
export const HIDDEN_CONFIG_SUFFIX = ".ostra-hidden";

/** What was hidden, to put back. */
export type HiddenRepoConfig = {
  /** The absolute paths moved aside, as they were. */
  readonly hidden: readonly string[];
  /** Moves every hidden file back. Idempotent. */
  readonly restore: () => Promise<AdapterResult<void>>;
};

/**
 * Moves each of `configPaths` found in each repo's checkout aside, as `<path>.ostra-hidden`. A path
 * that leaves the checkout is refused: an adapter names files inside a repo only. `root` is the
 * folder above the checkouts whose path the agent can't change (`CreatedBox.ownedRoot`); without
 * it, each checkout's parent.
 */
export const hideRepoAgentConfig = async (
  repoDirs: readonly string[],
  configPaths: readonly string[],
  root?: string,
): Promise<AdapterResult<HiddenRepoConfig>> => {
  const relative: string[] = [];
  for (const configPath of configPaths) {
    const normalized = normalizeRulePath(configPath);
    if (normalized === null) {
      return adapterError("invalid-input", "an agent's repo config path leaves the repo");
    }
    relative.push(normalized);
  }
  const hidden: { readonly root: string; readonly target: string }[] = [];
  try {
    for (const repoDir of repoDirs) {
      const owned = root ?? path.dirname(path.resolve(repoDir));
      for (const file of relative) {
        const target = path.join(repoDir, ...file.split("/"));
        if (await existsInside(owned, target)) {
          await renameInside(owned, target, `${target}${HIDDEN_CONFIG_SUFFIX}`);
          hidden.push({ root: owned, target });
        }
      }
    }
  } catch {
    return adapterError("invalid-input", "a repo's agent config sits behind a link: not moved");
  }
  const restore = async (): Promise<AdapterResult<void>> => {
    try {
      for (const { root: owned, target } of hidden) {
        const aside = `${target}${HIDDEN_CONFIG_SUFFIX}`;
        if (await existsInside(owned, aside)) {
          if (await existsInside(owned, target)) {
            // The agent wrote a file of the same name: the repo's own comes back, the agent's is the change.
            return adapterError("conflict", "the agent wrote its own config where the repo's was hidden");
          }
          await renameInside(owned, aside, target);
        }
      }
    } catch {
      return adapterError("conflict", "a hidden config sits behind a link now: not moved back");
    }
    return ok(undefined);
  };
  return ok({ hidden: hidden.map((entry) => entry.target), restore });
};
