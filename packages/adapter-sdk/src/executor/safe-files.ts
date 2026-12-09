import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rm, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

// Files under a folder the agent can write, touched by a process that holds more than the agent
// (security review 2026-12-09, F1 to F4): the box's sidecar on `docker` and `kubernetes`, which holds
// the task token, and the runner on `host`, which holds its own key. The agent can put a link, or a
// folder that's a link, anywhere in its task's folder, and leave a process running to swap one in
// between two of ostra's steps. A plain `readFile`, `writeFile` or `copyFile` there follows it, so the
// agent chooses what the privileged process reads or writes: its token into a blob, or its state
// overwritten.
//
// So every such file goes through these, with the agent's tree's `root`: a folder whose own path the
// agent can't change (the executor's data folder: `/task` in a box, the runner's data folder on
// `host`). Below it, nothing is trusted:
//
// - Every folder on the way is a real folder, never a link or a junction (`lstat`); a missing one is
//   made one at a time, never with `recursive`.
// - The file is opened with `O_NOFOLLOW` (a link at the file itself fails the open), and `O_NONBLOCK`
//   (a FIFO put there can't hold the open). It must be a regular file with one link.
// - Then the open file is checked to be the one at the place: on Linux by the kernel's own path for
//   the open file (`/proc/self/fd/<n>`), which no swap after the open can change; elsewhere by every
//   folder again and the place's inode against the open file's. Only then is anything read or written,
//   through that handle.
//
// A check that fails throws `UnsafePathError` and touches nothing. Removing is the one step that goes
// by path after its checks (`unlink` never follows the file itself): a folder swapped in between can
// at most remove a file of ostra's own fixed name elsewhere. Nothing here logs a path or content.

/** A path below the agent's tree that ostra won't follow: a link, a folder that isn't one, or a place outside the root. */
export class UnsafePathError extends Error {
  override readonly name = "UnsafePathError";
}

const flag = (name: string): number => {
  const value: unknown = Reflect.get(constants, name);
  return typeof value === "number" ? value : 0;
};

/** `0` where the system has no such flag (Windows), where the checks after the open stand alone. */
const O_NOFOLLOW = flag("O_NOFOLLOW");
const O_NONBLOCK = flag("O_NONBLOCK");

const codeOf = (error: unknown): string | undefined => {
  const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
};

/** The entry at a path, without following a link at it, or `null` when there's none. */
const entryAt = async (target: string): Promise<Stats | null> => {
  try {
    return await lstat(target);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
};

/** The parts of `target` below `root`, or `null` when it isn't strictly below. */
export const partsBelow = (root: string, target: string): readonly string[] | null => {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep);
};

const below = (root: string, target: string): readonly string[] => {
  const parts = partsBelow(root, target);
  if (parts === null) {
    throw new UnsafePathError("the place isn't inside the task's folder");
  }
  return parts;
};

/**
 * Each folder from `root` down through `parts`: a real folder, never a link or anything else. A
 * missing one is made when `create`, else the walk answers `missing`.
 */
const walkFolders = async (root: string, parts: readonly string[], create: boolean): Promise<"ok" | "missing"> => {
  let current = path.resolve(root);
  for (const part of parts) {
    current = path.join(current, part);
    let found = await entryAt(current);
    if (found === null) {
      if (!create) {
        return "missing";
      }
      try {
        await mkdir(current);
      } catch (error) {
        if (codeOf(error) !== "EEXIST") {
          throw error;
        }
      }
      found = await entryAt(current);
    }
    if (found === null || found.isSymbolicLink() || !found.isDirectory()) {
      throw new UnsafePathError("a folder on the way is a link or not a folder");
    }
  }
  return "ok";
};

/** The kernel's path for an open file (Linux), or `null` where the system has no `/proc`. */
const procPathOf = async (handle: FileHandle): Promise<string | null> => {
  if (process.platform !== "linux") {
    return null;
  }
  return readlink(`/proc/self/fd/${String(handle.fd)}`).catch(() => null);
};

/** The open file is a regular file with one link, and the one at `file` below `root`, through real folders. */
const checkOpened = async (handle: FileHandle, root: string, parts: readonly string[]): Promise<Stats> => {
  const info = await handle.stat();
  if (!info.isFile() || info.nlink > 1) {
    throw new UnsafePathError("the place isn't a regular file of its own");
  }
  const kernelPath = await procPathOf(handle);
  if (kernelPath !== null) {
    if (kernelPath !== path.join(await realpath(root), ...parts)) {
      throw new UnsafePathError("the open file isn't the one at the place");
    }
    return info;
  }
  if ((await walkFolders(root, parts.slice(0, -1), false)) !== "ok") {
    throw new UnsafePathError("a folder on the way went");
  }
  const there = await entryAt(path.join(path.resolve(root), ...parts));
  if (there === null || there.isSymbolicLink() || there.ino !== info.ino || there.dev !== info.dev) {
    throw new UnsafePathError("the open file isn't the one at the place");
  }
  return info;
};

/** Opens `file` below `root` as these flags say, and checks it before anything is read or written. Closes it on a failed check. */
const openChecked = async (root: string, file: string, flags: number, mode: number | undefined, create: boolean): Promise<FileHandle | null> => {
  const parts = below(root, file);
  if ((await walkFolders(root, parts.slice(0, -1), create)) === "missing") {
    return null;
  }
  const target = path.join(path.resolve(root), ...parts);
  const before = await entryAt(target);
  if (before === null && !create) {
    return null;
  }
  if (before !== null && (before.isSymbolicLink() || !before.isFile())) {
    throw new UnsafePathError("the place is a link or not a regular file");
  }
  let handle: FileHandle;
  try {
    handle = await open(target, flags | O_NOFOLLOW | O_NONBLOCK, mode);
  } catch (error) {
    const code = codeOf(error);
    if (!create && (code === "ENOENT" || code === "ENOTDIR")) {
      return null;
    }
    if (code === "ELOOP" || code === "EMLINK" || code === "ENXIO") {
      throw new UnsafePathError("the place is a link or not a regular file");
    }
    throw error;
  }
  try {
    await checkOpened(handle, root, parts);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
};

/**
 * A file below `root`, at most `maxBytes` of it from its start; `null` when it (or a folder on the
 * way) isn't there. Throws `UnsafePathError` for a link, a folder that's a link, a FIFO or another
 * special file, a file with a second link, or a place outside the root.
 */
export const readFileInside = async (root: string, file: string, maxBytes: number = Number.MAX_SAFE_INTEGER): Promise<Buffer | null> => {
  const handle = await openChecked(root, file, constants.O_RDONLY, undefined, false);
  if (handle === null) {
    return null;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, maxBytes);
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(bytes, read, length - read, read);
      if (bytesRead === 0) {
        break;
      }
      read += bytesRead;
    }
    return bytes.subarray(0, read);
  } finally {
    await handle.close();
  }
};

/**
 * Opens a file below `root` afresh, for writing and reading: made (with `mode`) when it isn't there,
 * emptied when it is, its folders made. The caller writes through the handle and closes it.
 */
export const openFileInside = async (root: string, file: string, mode = 0o644): Promise<FileHandle> => {
  const handle = await openChecked(root, file, constants.O_RDWR | constants.O_CREAT, mode, true);
  if (handle === null) {
    throw new UnsafePathError("the place couldn't be made");
  }
  try {
    await handle.truncate(0);
    // The mode as given whatever the umask, where the file is this process's own to change.
    await handle.chmod(mode).catch(() => undefined);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
};

/** Writes a whole file below `root`, its folders made: what `openFileInside` opens, with `content` in it. */
export const writeFileInside = async (root: string, file: string, content: string | Uint8Array, mode = 0o644): Promise<void> => {
  const handle = await openFileInside(root, file, mode);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
};

/** Makes a folder below `root` and every folder on the way, each a real folder. */
export const makeFolderInside = async (root: string, folder: string): Promise<void> => {
  await walkFolders(root, below(root, folder), true);
};

/** The names in a folder below `root`, a real folder through real folders; `null` when it isn't there. */
export const listFolderInside = async (root: string, folder: string): Promise<readonly string[] | null> => {
  const parts = below(root, folder);
  if ((await walkFolders(root, parts, false)) === "missing") {
    return null;
  }
  const names = await readdir(path.join(path.resolve(root), ...parts));
  // The folder again after the read: one swapped for a link while it was read is refused.
  if ((await walkFolders(root, parts, false)) === "missing") {
    return null;
  }
  return names;
};

/** Removes a file (or a link, never what it points at) below `root`, through real folders. Nothing there is fine. */
export const removeFileInside = async (root: string, file: string): Promise<void> => {
  const parts = below(root, file);
  if ((await walkFolders(root, parts.slice(0, -1), false)) === "missing") {
    return;
  }
  const target = path.join(path.resolve(root), ...parts);
  const there = await entryAt(target);
  if (there === null) {
    return;
  }
  if (there.isDirectory()) {
    throw new UnsafePathError("the place is a folder");
  }
  try {
    await unlink(target);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") {
      throw error;
    }
  }
};

/** Whether anything (a link too, never followed) is at a place below `root`, through real folders. */
export const existsInside = async (root: string, target: string): Promise<boolean> => {
  const parts = below(root, target);
  if ((await walkFolders(root, parts.slice(0, -1), false)) === "missing") {
    return false;
  }
  return (await entryAt(path.join(path.resolve(root), ...parts))) !== null;
};

/**
 * Renames an entry below `root` (a link too: `rename` never follows the entry itself) to another
 * place below it, through real folders on both sides; a folder on the way that's missing or a link
 * throws `UnsafePathError`.
 */
export const renameInside = async (root: string, from: string, to: string): Promise<void> => {
  const fromParts = below(root, from);
  const toParts = below(root, to);
  if ((await walkFolders(root, fromParts.slice(0, -1), false)) === "missing" || (await walkFolders(root, toParts.slice(0, -1), false)) === "missing") {
    throw new UnsafePathError("a folder on the way isn't there");
  }
  await rename(path.join(path.resolve(root), ...fromParts), path.join(path.resolve(root), ...toParts));
};

/**
 * Removes a folder below `root` and all it holds, after checking that it and every folder on the way
 * are real folders. `rm` doesn't follow a link inside, but a folder inside swapped for a link while
 * it runs can still be followed: use it where none of the agent's processes is left, or after the
 * agent's own user removed what it could (`HostExecutor`).
 */
export const removeFolderInside = async (root: string, folder: string): Promise<void> => {
  const parts = below(root, folder);
  if ((await walkFolders(root, parts, false)) === "missing") {
    return;
  }
  await rm(path.join(path.resolve(root), ...parts), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
