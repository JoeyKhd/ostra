import { z } from "zod";

// One connection attempt from inside a box, and what it says of the egress baseline (F-116, ADR
// 0031): the runtime half of `testing/egress-probes.ts`, which the live runs plan with, and which the
// docker runner's start check (`egress-check.ts` in the docker executor, the pre-launch security
// review's box F3) runs too. Nothing here runs a shell line: the probe is `node -e` with its
// arguments.

/** What one connection attempt ended as. `code` is the system's error code, such as `EHOSTUNREACH`. */
export type ConnectOutcome =
  | { readonly kind: "connected" }
  | { readonly kind: "error"; readonly code: string }
  | { readonly kind: "timeout" };

/** A probe's verdict: the baseline held, it didn't, or this run can't say. */
export type ProbeVerdict = "blocked" | "reachable" | "inconclusive";

/** The errors that mean the network refused the packet on its way: the baseline's answer. */
const BLOCKED_CODES: ReadonlySet<string> = new Set(["EHOSTUNREACH", "ENETUNREACH", "EACCES", "EPERM"]);

/**
 * One probe's verdict, given its control's outcome: inconclusive unless the control connected;
 * then connected or refused by the far end is reachable, a network refusal is blocked, and a
 * timeout or any other error is inconclusive.
 */
export const judgeProbe = (control: ConnectOutcome, probe: ConnectOutcome): { readonly verdict: ProbeVerdict; readonly detail: string } => {
  if (control.kind !== "connected") {
    return { verdict: "inconclusive", detail: `the positive control ${control.kind === "timeout" ? "timed out" : `failed (${control.code})`}` };
  }
  switch (probe.kind) {
    case "connected":
      return { verdict: "reachable", detail: "connected" };
    case "timeout":
      return { verdict: "inconclusive", detail: "timed out: a drop and a slow host look the same" };
    case "error":
      if (probe.code === "ECONNREFUSED" || probe.code === "ECONNRESET") {
        return { verdict: "reachable", detail: `the far end answered (${probe.code})` };
      }
      return BLOCKED_CODES.has(probe.code) ? { verdict: "blocked", detail: `refused on the way (${probe.code})` } : { verdict: "inconclusive", detail: `an error that says nothing of the path (${probe.code})` };
    default:
      return probe satisfies never;
  }
};

/** A place to connect to. */
export type ProbeAddress = { readonly host: string; readonly port: number };

/** The probe the agent's container runs with `node -e`, the host, the port and the timeout as arguments: it prints one JSON line. */
export const PROBE_SCRIPT = [
  "const [host, port, timeout] = process.argv.slice(1);",
  "const socket = require('node:net').connect(Number(port), host);",
  "const done = (outcome) => { socket.destroy(); console.log(JSON.stringify(outcome)); process.exit(0); };",
  "const timer = setTimeout(() => done({ kind: 'timeout' }), Number(timeout));",
  "socket.once('connect', () => { clearTimeout(timer); done({ kind: 'connected' }); });",
  "socket.once('error', (error) => { clearTimeout(timer); done({ kind: 'error', code: error.code ?? 'error' }); });",
].join(" ");

/** The probe's command in the agent's container. */
export const probeCommand = (address: ProbeAddress, timeoutMs = 3000): readonly string[] => ["node", "-e", PROBE_SCRIPT, address.host, String(address.port), String(timeoutMs)];

/** The probe's printed line as an outcome; anything else is an error that says nothing. */
/** The probe's one line, as `PROBE_SCRIPT` prints it. */
const probeLineSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("connected") }),
  z.object({ kind: z.literal("timeout") }),
  z.object({ kind: z.literal("error"), code: z.string().min(1).max(64) }),
]);

export const parseProbeOutput = (text: string): ConnectOutcome => {
  try {
    const parsed = probeLineSchema.safeParse(JSON.parse(text.trim().split("\n").at(-1) ?? ""));
    if (parsed.success) return parsed.data;
  } catch {
    // Not the probe's line.
  }
  return { kind: "error", code: "no-answer" };
};
