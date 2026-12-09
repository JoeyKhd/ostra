import { unzipSync } from "fflate";

import type { TextReadLimits } from "./limits.ts";
import type { TextFailureReason } from "./result.ts";

// An Office file's zip, read part by part (F-150/c2, spec section 5.5): only the parts a reader
// names, each one's declared size checked before anything is inflated, at most `zipEntriesMax`
// entries counted from the zip's own directory first. The sizes are read from the zip's directory
// here, before fflate runs: since 0.8.4 fflate refuses a part that declares more than deflate can
// produce as invalid data before its filter sees the part, so a zip bomb that lies about its size
// would read as damaged, not too big. fflate inflates a part into a buffer of its declared size and
// no larger, so a part that lies about its size can't grow past it; the time limit stops one that
// inflates on and on. Runs in the worker only.

export type ZipRefusal = Extract<TextFailureReason, "too-big" | "too-many-parts" | "damaged" | "encrypted">;

export type ZipParts = { readonly ok: true; readonly parts: ReadonlyMap<string, Uint8Array> } | { readonly ok: false; readonly reason: ZipRefusal };

const u16 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const u32 = (bytes: Uint8Array, at: number): number => (u16(bytes, at) | (u16(bytes, at + 2) << 16)) >>> 0;
const u64 = (bytes: Uint8Array, at: number): number => u32(bytes, at) + u32(bytes, at + 4) * 2 ** 32;

const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
/** A directory entry's fixed part, before its name, extra fields and comment. */
const DIRECTORY_ENTRY_BYTES = 46;
/** The extra field that holds an entry's 64-bit sizes. */
const ZIP64_SIZES = 0x0001;
/** A 32-bit size field that says "the real size is in the zip64 extra field". */
const IN_ZIP64 = 0xffffffff;
/** The flag that says an entry's name is UTF-8 (else it's read byte for byte). */
const UTF8_NAME = 0x0800;

/** Where the zip's end record starts, or `null` when it has none: not a zip. */
const endRecordAt = (bytes: Uint8Array): number | null => {
  // The end record is the last 22 bytes, before a comment of at most 65,535.
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let at = bytes.length - 22; at >= lowest; at -= 1) {
    if (u32(bytes, at) === END_OF_DIRECTORY) {
      return at;
    }
  }
  return null;
};

/**
 * How many entries the zip's directory says it holds, read from its end record (and its zip64
 * record when there is one), or `null` when it has no end record: not a zip.
 */
export const zipEntryCount = (bytes: Uint8Array): number | null => {
  const at = endRecordAt(bytes);
  if (at === null) {
    return null;
  }
  const count = u16(bytes, at + 10);
  if (at >= 20 && u32(bytes, at - 20) === ZIP64_LOCATOR) {
    const record = u64(bytes, at - 20 + 8);
    if (record + 40 <= bytes.length && u32(bytes, record) === ZIP64_END) {
      return Math.max(count, u64(bytes, record + 32));
    }
  }
  return count;
};

/** An entry's declared inflated size: its 32-bit field, or its zip64 extra field's when that says so. */
const declaredSizeAt = (bytes: Uint8Array, entry: number, extra: number, extraLength: number): number => {
  const size = u32(bytes, entry + 24);
  if (size !== IN_ZIP64) {
    return size;
  }
  for (let field = extra; field + 4 < extra + extraLength; field += 4 + u16(bytes, field + 2)) {
    if (u16(bytes, field) === ZIP64_SIZES) {
      return u64(bytes, field + 4);
    }
  }
  return size;
};

/**
 * The inflated sizes the zip's directory declares for the parts `wanted` names, the largest and
 * their sum, or `null` when the directory runs past the file. Read as fflate reads the directory
 * (the end record's entries and offset, the zip64 record's when there is one, each entry's name
 * and sizes), so these are the sizes fflate would inflate the parts into.
 */
const declaredSizes = (bytes: Uint8Array, at: number, wanted: (name: string) => boolean): { readonly largest: number; readonly total: number } | null => {
  let count = u16(bytes, at + 8);
  let entry = u32(bytes, at + 16);
  if (at >= 20 && u32(bytes, at - 20) === ZIP64_LOCATOR) {
    const record = u64(bytes, at - 12);
    if (u32(bytes, record) === ZIP64_END) {
      count = u32(bytes, record + 32);
      entry = u64(bytes, record + 48);
    }
  }
  const sizes = { largest: 0, total: 0 };
  for (let index = 0; index < count; index += 1) {
    if (entry + DIRECTORY_ENTRY_BYTES > bytes.length) {
      return null;
    }
    const nameLength = u16(bytes, entry + 28);
    const extraLength = u16(bytes, entry + 30);
    const extra = entry + DIRECTORY_ENTRY_BYTES + nameLength;
    const name = Buffer.from(bytes.subarray(entry + DIRECTORY_ENTRY_BYTES, extra)).toString((u16(bytes, entry + 8) & UTF8_NAME) === 0 ? "latin1" : "utf8");
    if (wanted(name)) {
      const size = declaredSizeAt(bytes, entry, extra, extraLength);
      sizes.largest = Math.max(sizes.largest, size);
      sizes.total += size;
    }
    entry = extra + extraLength + u16(bytes, entry + 32);
  }
  return sizes;
};

/** An OLE compound file: what Office writes for a password-protected document, and for the old `.doc`. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

const isCompoundFile = (bytes: Uint8Array): boolean => COMPOUND_FILE.every((byte, index) => bytes[index] === byte);

/** A password-protected Office file keeps the real one in a stream named `EncryptedPackage`. */
const ENCRYPTED_PACKAGE = Buffer.from("EncryptedPackage", "utf16le");

const isEncryptedPackage = (bytes: Uint8Array): boolean => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(ENCRYPTED_PACKAGE);

/** The parts `wanted` names, inflated, or why the zip is refused. Nothing else in it is inflated. */
export const readZipParts = (bytes: Uint8Array, wanted: (name: string) => boolean, limits: TextReadLimits): ZipParts => {
  if (isCompoundFile(bytes)) {
    return { ok: false, reason: isEncryptedPackage(bytes) ? "encrypted" : "damaged" };
  }
  const at = endRecordAt(bytes);
  const count = zipEntryCount(bytes);
  if (at === null || count === null) {
    return { ok: false, reason: "damaged" };
  }
  if (count > limits.zipEntriesMax) {
    return { ok: false, reason: "too-many-parts" };
  }
  const declared = declaredSizes(bytes, at, wanted);
  if (declared === null) {
    return { ok: false, reason: "damaged" };
  }
  if (declared.largest > limits.zipInflatedBytesMax || declared.total > limits.zipInflatedBytesMax) {
    return { ok: false, reason: "too-big" };
  }
  const seen: { entries: number; declared: number; refusal: ZipRefusal | null } = { entries: 0, declared: 0, refusal: null };
  const refuse = (reason: ZipRefusal): never => {
    seen.refusal = reason;
    throw new Error(reason);
  };
  try {
    // The worker is the place for synchronous work: nothing else runs on its thread.
    // eslint-disable-next-line no-restricted-syntax -- runs in the text worker, off core's event loop
    const files = unzipSync(bytes, {
      filter: (file) => {
        seen.entries += 1;
        if (seen.entries > limits.zipEntriesMax) {
          refuse("too-many-parts");
        }
        if (!wanted(file.name)) {
          return false;
        }
        // Checked again as fflate reads each entry, should its reading of the directory ever differ from `declaredSizes`.
        seen.declared += file.originalSize;
        if (file.originalSize > limits.zipInflatedBytesMax || seen.declared > limits.zipInflatedBytesMax) {
          refuse("too-big");
        }
        return true;
      },
    });
    return { ok: true, parts: new Map(Object.entries(files)) };
  } catch {
    return { ok: false, reason: seen.refusal ?? "damaged" };
  }
};
