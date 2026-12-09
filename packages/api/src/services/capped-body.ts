// The panel's routes that read a body before anyone is known, each with a cap (the security
// review's L-4): tRPC (`/api/trpc`, whose public procedures take input with no session),
// better-auth's (`/api/auth/*`) and the CLI's (`/api/cli/v1/*`). A declared `content-length` over
// the cap is refused before a byte is read, and a body sent without one stops being read at the cap.

const KiB = 1024;
const MiB = 1024 * KiB;

/** Each route's cap, in bytes. */
export const bodyCaps = {
  /** tRPC: the largest input is a draft's image, 10 MiB as base64 (about 13.4 MiB), and one batch can carry two. */
  trpc: 32 * MiB,
  /** better-auth's routes: a sign-in, a password change, a device code. */
  auth: 64 * KiB,
  /** The CLI's routes: a machine's name, a port. */
  cli: 64 * KiB,
} as const;

/** The body's bytes, up to `cap`, or `null` when it declares or sends more: it stops reading at the cap. */
const readUpTo = async (body: ReadableStream<Uint8Array>, cap: number): Promise<Uint8Array<ArrayBuffer> | null> => {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) {
      break;
    }
    // A request body's chunks are bytes; anything else is refused like an oversized one.
    const value: unknown = part.value;
    if (!(value instanceof Uint8Array)) {
      await reader.cancel();
      return null;
    }
    size += value.length;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
};

/**
 * `request` with its body read, up to `cap` bytes, into a request of its own; `null` when it
 * declares or sends more. A request with no body is passed on as it is.
 */
export const withCappedBody = async (request: Request, cap: number): Promise<Request | null> => {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) {
    return null;
  }
  if (request.body === null) {
    return request;
  }
  const bytes = await readUpTo(request.body, cap);
  return bytes === null ? null : new Request(request, { body: bytes });
};

/** The answer to a body over its cap. */
export const bodyTooLarge = (): Response =>
  Response.json({ error: { code: "too-large", message: "That request is larger than ostra takes." } }, { status: 413, headers: { "cache-control": "no-store" } });
