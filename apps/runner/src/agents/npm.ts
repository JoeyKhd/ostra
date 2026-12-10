import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";

// npm as the runner runs it (the pin, ticket 19; an agent's install, F-018): its own CLI beside the
// runner's Node, run by that Node with no shell, else the `npm` on `PATH`. Always an argument
// array, through the async child-process API.

/** How npm ran: its exit code and its error output, or that there's no npm here. */
export type NpmResult = { readonly code: number; readonly stderr: string; readonly notFound?: boolean };

export type NpmRun = (args: readonly string[], cwd: string) => Promise<NpmResult>;

/** npm's own CLI, run by this Node with no shell: beside `node` on Windows, under `lib/` elsewhere; else `npm` on `PATH`. */
export const npmCommand = async (): Promise<readonly string[]> => {
  const beside = path.dirname(process.execPath);
  for (const candidate of [path.join(beside, "node_modules", "npm", "bin", "npm-cli.js"), path.join(beside, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]) {
    if (await stat(candidate).then(() => true, () => false)) {
      return [process.execPath, candidate];
    }
  }
  return ["npm"];
};

/** Runs npm as `command` finds it. A command that isn't there answers `notFound`. */
export const npmRunner =
  (command: () => Promise<readonly string[]> = npmCommand): NpmRun =>
  async (args, cwd) => {
    const [program = "npm", ...prefix] = await command();
    return new Promise((resolve) => {
      execFile(program, [...prefix, ...args], { cwd, windowsHide: true, timeout: 900_000, maxBuffer: 16 * 1024 * 1024 }, (error, _stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stderr });
          return;
        }
        const code: unknown = Reflect.get(error, "code");
        resolve(code === "ENOENT" ? { code: 127, stderr, notFound: true } : { code: typeof code === "number" ? code : 1, stderr });
      });
    });
  };

export const runNpm: NpmRun = npmRunner();
