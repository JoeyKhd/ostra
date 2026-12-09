import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";

// A machine's managed Claude Code policy (spec section 5.4, Q267, `research/claude-code-acp.md`
// [D5] and §7). The ACP adapter copies a managed policy's `env` into its own environment before
// anything else, and "managed settings apply wherever Claude Code runs on this machine", so on the
// `host` executor such a machine can't run a task as ostra sets it up: `health()` reports it
// `unsupported`. Only whether a policy is there is read, never its content.

/** What a policy probe looks at: files and folders, Windows registry keys, and macOS's managed preference files. */
export type ManagedPolicyProbe = {
  /** Files and folders whose presence is a policy: `managed-settings.json`, `managed-settings.d/`, `managed-mcp.json`. */
  readonly paths: readonly string[];
  /** Registry keys whose `Settings` value is a policy (`HKLM` and `HKCU` `SOFTWARE\Policies\ClaudeCode`). */
  readonly registryKeys: readonly string[];
};

/** Reads whether a registry key holds a `Settings` value: true, false, or `null` when it can't be read. */
export type RegistryReader = (key: string) => Promise<boolean | null>;

/** The words `health()` reports for such a machine. */
export const MANAGED_POLICY_REASON = "this machine's managed Claude Code policy would apply to its tasks";

const policyFiles = (dir: string): readonly string[] => [
  path.join(dir, "managed-settings.json"),
  path.join(dir, "managed-settings.d"),
  path.join(dir, "managed-mcp.json"),
];

/** Where Claude Code reads a managed policy on each platform [D5]. */
export const defaultManagedPolicyProbe = (platform: NodeJS.Platform): ManagedPolicyProbe => {
  if (platform === "win32") {
    return {
      paths: policyFiles(path.win32.join("C:\\Program Files", "ClaudeCode")),
      registryKeys: ["HKLM\\SOFTWARE\\Policies\\ClaudeCode", "HKCU\\SOFTWARE\\Policies\\ClaudeCode"],
    };
  }
  if (platform === "darwin") {
    return {
      paths: [
        ...policyFiles(path.posix.join("/Library/Application Support", "ClaudeCode")),
        // A configuration profile in the `com.anthropic.claudecode` domain lands here.
        "/Library/Managed Preferences/com.anthropic.claudecode.plist",
      ],
      registryKeys: [],
    };
  }
  return { paths: policyFiles(path.posix.join("/etc", "claude-code")), registryKeys: [] };
};

/**
 * `reg query <key> /v Settings`, as an argument array, with no shell. Exit 0 says the value is
 * there; 1 says it isn't. Its output is never read.
 */
export const queryRegistry: RegistryReader = (key) =>
  new Promise((resolve) => {
    execFile("reg", ["query", key, "/v", "Settings"], { windowsHide: true, timeout: 10_000 }, (error) => {
      if (error === null) {
        resolve(true);
        return;
      }
      const code: unknown = Reflect.get(error, "code");
      resolve(code === 1 ? false : null);
    });
  });

const exists = async (file: string): Promise<boolean> => {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
};

/** Whether a managed policy is on this machine. A registry that can't be read counts as none. */
export const hasManagedPolicy = async (probe: ManagedPolicyProbe, readRegistry: RegistryReader = queryRegistry): Promise<boolean> => {
  for (const file of probe.paths) {
    if (await exists(file)) {
      return true;
    }
  }
  for (const key of probe.registryKeys) {
    if ((await readRegistry(key)) === true) {
      return true;
    }
  }
  return false;
};
