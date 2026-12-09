import { execFile } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  listFolderInside,
  makeFolderInside,
  openFileInside,
  readFileInside,
  removeFileInside,
  removeFolderInside,
  UnsafePathError,
  writeFileInside,
} from "./safe-files.ts";

// Security review 2026-12-09 (F1 to F4): a process that holds more than the agent never lets the
// agent choose what it reads or writes. The agent's tree is below `root`; `secret` stands for what
// the privileged process holds (the sidecar's task token, the runner's key), outside it. Folder links
// are junctions on Windows, which any user can make; a file link needs a privilege Windows grants
// only in developer mode, so those cases skip there and run on Linux and macOS (CI).

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const TOKEN = "a stand-in for the task token";

const setup = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ostra-safe-files-"));
  const outside = await mkdtemp(path.join(tmpdir(), "ostra-safe-files-outside-"));
  cleanups.push(
    () => rm(root, { recursive: true, force: true }),
    () => rm(outside, { recursive: true, force: true }),
  );
  const secret = path.join(outside, "token");
  await writeFile(secret, TOKEN);
  return { root, outside, secret };
};

/** A link to a file, or `false` where this system won't let this user make one (Windows without developer mode). */
const linkFile = async (target: string, at: string): Promise<boolean> => {
  try {
    await symlink(target, at, "file");
    return true;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "EPERM") {
      return false;
    }
    throw error;
  }
};

/** A link to a folder: a junction on Windows, a symbolic link elsewhere. */
const linkFolder = (target: string, at: string): Promise<void> => symlink(target, at, "junction");

describe("reading a file in the agent's tree", () => {
  it("F-015/c4: reads a regular file, and answers null where nothing is", async () => {
    const { root } = await setup();
    await mkdir(path.join(root, "a"));
    await writeFile(path.join(root, "a", "file.txt"), "the agent's own text");
    expect((await readFileInside(root, path.join(root, "a", "file.txt")))?.toString("utf8")).toBe("the agent's own text");
    expect((await readFileInside(root, path.join(root, "a", "file.txt"), 7))?.toString("utf8")).toBe("the age");
    expect(await readFileInside(root, path.join(root, "a", "missing.txt"))).toBeNull();
    expect(await readFileInside(root, path.join(root, "missing", "file.txt"))).toBeNull();
  });

  it("F-015/c4: refuses a link at the file, and never reads what it points at", async (context) => {
    const { root, secret } = await setup();
    if (!(await linkFile(secret, path.join(root, "log")))) {
      context.skip();
      return;
    }
    await expect(readFileInside(root, path.join(root, "log"))).rejects.toThrow(UnsafePathError);
  });

  it("F-015/c4: refuses a folder on the way that's a link", async () => {
    const { root, outside } = await setup();
    await linkFolder(outside, path.join(root, ".ostra"));
    await expect(readFileInside(root, path.join(root, ".ostra", "token"))).rejects.toThrow(UnsafePathError);
  });

  it("F-015/c4: refuses a file with a second name (a hard link), which could be another's file", async () => {
    const { root } = await setup();
    // A hard link to a file of the agent's own: the same check refuses one to a file it can't read.
    await writeFile(path.join(root, "first"), "text");
    await link(path.join(root, "first"), path.join(root, "second"));
    await expect(readFileInside(root, path.join(root, "second"))).rejects.toThrow(UnsafePathError);
  });

  it("F-015/c4: refuses a place outside the root, and the root itself", async () => {
    const { root, secret } = await setup();
    await expect(readFileInside(root, secret)).rejects.toThrow(UnsafePathError);
    await expect(readFileInside(root, path.join(root, "..", path.basename(secret)))).rejects.toThrow(UnsafePathError);
    await expect(readFileInside(root, root)).rejects.toThrow(UnsafePathError);
  });

  it("F-015/c4: refuses a FIFO, which would hold the open forever", async (context) => {
    if (process.platform === "win32") {
      context.skip();
      return;
    }
    const { root } = await setup();
    await promisify(execFile)("mkfifo", [path.join(root, "pipe")]);
    await expect(readFileInside(root, path.join(root, "pipe"))).rejects.toThrow(UnsafePathError);
  });
});

describe("writing a file in the agent's tree", () => {
  it("F-015/c4: writes the file and its folders, and replaces what a regular file held", async () => {
    const { root } = await setup();
    const file = path.join(root, "a", "b", "file.txt");
    await writeFileInside(root, file, "first");
    await writeFileInside(root, file, "second, shorter? no: longer");
    expect(await readFile(file, "utf8")).toBe("second, shorter? no: longer");
    await writeFileInside(root, file, "third");
    expect(await readFile(file, "utf8")).toBe("third");
  });

  it("F-015/c4: refuses a link at the file, and leaves what it points at as it was", async (context) => {
    const { root, secret } = await setup();
    if (!(await linkFile(secret, path.join(root, "config")))) {
      context.skip();
      return;
    }
    await expect(writeFileInside(root, path.join(root, "config"), "ostra's text")).rejects.toThrow(UnsafePathError);
    await expect(openFileInside(root, path.join(root, "config"))).rejects.toThrow(UnsafePathError);
    expect(await readFile(secret, "utf8")).toBe(TOKEN);
  });

  it("F-015/c4: refuses a folder on the way that's a link, and writes nothing through it", async () => {
    const { root, outside, secret } = await setup();
    await mkdir(path.join(root, "git"));
    await linkFolder(outside, path.join(root, "git", "hooks"));
    await expect(writeFileInside(root, path.join(root, "git", "hooks", "token"), "ostra's text")).rejects.toThrow(UnsafePathError);
    await expect(writeFileInside(root, path.join(root, "git", "hooks", "new", "file"), "ostra's text")).rejects.toThrow(UnsafePathError);
    await expect(makeFolderInside(root, path.join(root, "git", "hooks", "new"))).rejects.toThrow(UnsafePathError);
    expect(await readFile(secret, "utf8")).toBe(TOKEN);
    expect(await readdir(outside)).toEqual(["token"]);
  });

  it("F-015/c4: refuses a `.git` that's a file (a `gitdir:` pointer) on the way", async () => {
    const { root, outside } = await setup();
    await mkdir(path.join(root, "repo"));
    await writeFile(path.join(root, "repo", ".git"), `gitdir: ${outside}\n`);
    await expect(writeFileInside(root, path.join(root, "repo", ".git", "info", "exclude"), "/.ostra\n")).rejects.toThrow(UnsafePathError);
    expect(await readdir(outside)).toEqual(["token"]);
  });

  it("F-015/c4: sets the mode it's given", async (context) => {
    if (process.platform === "win32") {
      context.skip();
      return;
    }
    const { root } = await setup();
    await writeFileInside(root, path.join(root, "hook"), "#!/bin/sh\n", 0o755);
    expect((await stat(path.join(root, "hook"))).mode & 0o777).toBe(0o755);
  });
});

describe("removing and listing in the agent's tree", () => {
  it("F-015/c4: removes a link, never what it points at", async (context) => {
    const { root, secret } = await setup();
    if (!(await linkFile(secret, path.join(root, "index.ostra-wip")))) {
      context.skip();
      return;
    }
    await removeFileInside(root, path.join(root, "index.ostra-wip"));
    expect(await readdir(root)).toEqual([]);
    expect(await readFile(secret, "utf8")).toBe(TOKEN);
  });

  it("F-015/c4: removes nothing through a folder that's a link", async () => {
    const { root, outside, secret } = await setup();
    await linkFolder(outside, path.join(root, "checks"));
    await expect(removeFileInside(root, path.join(root, "checks", "token"))).rejects.toThrow(UnsafePathError);
    await expect(removeFolderInside(root, path.join(root, "checks"))).rejects.toThrow(UnsafePathError);
    await expect(listFolderInside(root, path.join(root, "checks"))).rejects.toThrow(UnsafePathError);
    expect(await readFile(secret, "utf8")).toBe(TOKEN);
  });

  it("F-015/c4: removes a real folder, lists one, and nothing there is fine", async () => {
    const { root } = await setup();
    await writeFileInside(root, path.join(root, "checks", "turn-1", "home", "file"), "x");
    expect(await listFolderInside(root, path.join(root, "checks"))).toEqual(["turn-1"]);
    await removeFolderInside(root, path.join(root, "checks", "turn-1"));
    expect(await listFolderInside(root, path.join(root, "checks"))).toEqual([]);
    expect(await listFolderInside(root, path.join(root, "nothing"))).toBeNull();
    await removeFileInside(root, path.join(root, "nothing", "file"));
    await removeFolderInside(root, path.join(root, "nothing"));
  });
});
