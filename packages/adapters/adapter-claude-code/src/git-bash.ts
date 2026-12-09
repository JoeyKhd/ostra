import { access } from "node:fs/promises";
import path from "node:path";

// Claude Code on Windows runs its shell tool in Git for Windows' `bash.exe`, named by
// `CLAUDE_CODE_GIT_BASH_PATH` (`research/claude-code-acp.md` §7); without one it uses PowerShell.
// ostra finds the runner's Git install itself and names its `bash.exe`, or names none.

export type GitBashSearch = {
  /** The runner's `PATH`, whose folders may hold `git.exe` (`<Git>\cmd` or `<Git>\bin`). */
  readonly pathValue: string | undefined;
  /** Git installs to try after `PATH`: their root folders. */
  readonly installRoots: readonly string[];
};

const exists = async (file: string): Promise<boolean> => {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
};

/** The usual Git for Windows installs, by the runner's own `ProgramFiles` folders. */
export const defaultGitInstallRoots = (env: Readonly<Record<string, string | undefined>>): readonly string[] =>
  [env["ProgramFiles"], env["ProgramW6432"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"] === undefined ? undefined : path.join(env["LOCALAPPDATA"], "Programs")]
    .filter((dir): dir is string => dir !== undefined && dir !== "")
    .map((dir) => path.join(dir, "Git"));

/**
 * Git for Windows' `bash.exe`: from the `git.exe` on `PATH` (its install's `bin\bash.exe`), else
 * from the usual installs. `null` when there's none. Paths are the machine's own, as the runner
 * that asks is the Windows machine itself.
 */
export const findGitBash = async (search: GitBashSearch): Promise<string | null> => {
  const roots: string[] = [];
  for (const dir of (search.pathValue ?? "").split(path.delimiter).filter((entry) => entry.trim() !== "")) {
    if (await exists(path.join(dir, "git.exe"))) {
      // `<Git>\cmd\git.exe` or `<Git>\bin\git.exe`: the install is the folder above.
      roots.push(path.dirname(path.resolve(dir)));
    }
  }
  for (const root of [...roots, ...search.installRoots]) {
    const bash = path.join(root, "bin", "bash.exe");
    if (await exists(bash)) {
      return bash;
    }
  }
  return null;
};
