import { encodePkt, readPkt } from "./pkt-line.ts";
import type { PktPacket } from "./pkt-line.ts";

// What a fetch through the git proxy may see of the repo's refs (F-090; the pre-launch security
// review's credentials F8). Each task keeps its unfinished work on a hidden ref of its own,
// `refs/ostra/wip/<task>`, in the repo itself; tasks of other projects can use the same repo, and
// the installation token reads every ref. So the proxy drops every ref under `refs/ostra/` but the
// task's own from what it relays: the ref advertisement (`info/refs`, protocol v0 and v1, for a
// fetch and a push alike) and protocol v2's `ls-refs` answer, and it refuses a v2 `fetch` that
// names another task's ref (`want-ref`). Without a ref's name or object ID, an agent can't ask
// for its commits by either.

/** Whether a ref is one a task may not see: under `refs/ostra/`, and not its own hidden ref. A peeled `^{}` entry is its ref's. */
export const isOtherTasksRef = (ref: string, ownHiddenRef: string): boolean => {
  const name = ref.endsWith("^{}") ? ref.slice(0, -3) : ref;
  return name.startsWith("refs/ostra/") && name !== ownHiddenRef;
};

/** A body's pkt-lines, in order; `null` when it isn't pkt-lines from end to end. */
const packetsOf = (body: Buffer): readonly PktPacket[] | null => {
  const packets: PktPacket[] = [];
  let offset = 0;
  while (offset < body.length) {
    const read = readPkt(body, offset);
    if (read.kind !== "packet") return null;
    packets.push(read.packet);
    offset = read.next;
  }
  return packets;
};

const SPECIAL: Readonly<Record<Exclude<PktPacket["kind"], "data">, string>> = { flush: "0000", delim: "0001", "response-end": "0002" };

const encodePacket = (packet: PktPacket): Buffer => (packet.kind === "data" ? encodePkt(packet.payload) : Buffer.from(SPECIAL[packet.kind], "ascii"));

/** A pkt-line's text without its one trailing newline. */
const lineOf = (payload: Buffer): string => {
  const text = payload.toString("utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
};

/**
 * A smart HTTP ref advertisement (protocol v0 or v1) without other tasks' refs. The first ref line
 * carries the capabilities after a NUL: dropped, they move to the next line kept, or to git's own
 * `capabilities^{}` line when none is. A v2 capability advertisement lists no refs and is returned
 * as it came. `null` when the body isn't an advertisement.
 */
export const filterAdvertisement = (body: Buffer, ownHiddenRef: string): Buffer | null => {
  const packets = packetsOf(body);
  if (packets === null) return null;
  const out: Buffer[] = [];
  /** A dropped first line's capabilities and its object ID's length, waiting for a line to carry them. */
  let pending: { readonly capabilities: string; readonly oidLength: number } | null = null;
  let keptRefs = 0;
  for (const packet of packets) {
    if (packet.kind !== "data") {
      if (packet.kind === "flush" && pending !== null && keptRefs === 0) {
        out.push(encodePkt(`${"0".repeat(pending.oidLength)} capabilities^{}\0${pending.capabilities}\n`));
        pending = null;
      }
      out.push(encodePacket(packet));
      continue;
    }
    const line = lineOf(packet.payload);
    if (line.startsWith("version 2")) return body;
    if (line.startsWith("# service=") || line.startsWith("version ")) {
      out.push(encodePacket(packet));
      continue;
    }
    const nul = line.indexOf("\0");
    const head = nul === -1 ? line : line.slice(0, nul);
    const capabilities = nul === -1 ? null : line.slice(nul + 1);
    const [oid = "", ref = ""] = head.split(" ");
    if (isOtherTasksRef(ref, ownHiddenRef)) {
      if (capabilities !== null) pending = { capabilities, oidLength: oid.length };
      continue;
    }
    keptRefs += 1;
    if (pending !== null && capabilities === null) {
      out.push(encodePkt(`${head}\0${pending.capabilities}\n`));
      pending = null;
      continue;
    }
    out.push(encodePacket(packet));
  }
  return Buffer.concat(out);
};

/** Protocol v2's `ls-refs` answer (`<oid> <ref>[ <attribute>...]` a line) without other tasks' refs; `null` when it isn't one. */
export const filterLsRefs = (body: Buffer, ownHiddenRef: string): Buffer | null => {
  const packets = packetsOf(body);
  if (packets === null) return null;
  const out: Buffer[] = [];
  for (const packet of packets) {
    if (packet.kind === "data" && isOtherTasksRef(lineOf(packet.payload).split(" ")[1] ?? "", ownHiddenRef)) continue;
    out.push(encodePacket(packet));
  }
  return Buffer.concat(out);
};

/** What an upload-pack request asks: its v2 command (`null` for a v0 or v1 negotiation) and the refs it names by `want-ref`. */
export type UploadPackRequest = { readonly command: string | null; readonly wantRefs: readonly string[] };

/** Reads an upload-pack request's head; `null` when it isn't pkt-lines. */
export const readUploadPackRequest = (body: Buffer): UploadPackRequest | null => {
  const packets = packetsOf(body);
  if (packets === null) return null;
  const lines = packets.flatMap((packet) => (packet.kind === "data" ? [lineOf(packet.payload)] : []));
  const command = lines[0]?.startsWith("command=") === true ? lines[0].slice("command=".length) : null;
  return { command, wantRefs: lines.flatMap((line) => (line.startsWith("want-ref ") ? [line.slice("want-ref ".length)] : [])) };
};
