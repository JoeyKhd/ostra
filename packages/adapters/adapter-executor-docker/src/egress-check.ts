import { randomBytes } from "node:crypto";
import { inCidr, judgeProbe, METADATA_ADDRESS, parseProbeOutput, probeCommand } from "@ostra/adapter-sdk";
import type { ConnectOutcome, ProbeAddress, ProbeVerdict } from "@ostra/adapter-sdk";
import { z } from "zod";
import { emptySchema } from "./engine.ts";
import type { Engine, EngineResult } from "./engine.ts";

// The docker runner's start check (F-116, ADR 0031; the pre-launch security review's box F3 and
// F7). The egress baseline's host rules (`egress.ts`) are a root step on the Docker host
// (`deploy/egress-baseline.sh`), which the runner can't take, and nothing used to notice a host
// where it was skipped, or lost at a reboot: every box there reached the host's services and the
// private ranges. So before it takes a box, a `docker` runner looks for itself:
//
// - **The Engine's version.** An Engine older than 25.0.4 lets a container on an `internal` network
//   send DNS out through the Engine's own resolver (CVE-2024-29018, fixed in 26.0.0, 25.0.4 and
//   23.0.11): a channel out of the box network no host rule sees. 25.0.4 is the floor.
// - **The rules, from where boxes stand.** A probe container from the runner image (the sidecars'
//   image, which has node) on each network a box's traffic leaves from: a box network carved from
//   the pool as a box's is, the shared egress network, and Docker's default bridge, where a snapshot
//   build runs. From each it connects to the network's gateway (the host itself, on the discard
//   port, which nothing serves) and, off the two networks with a route out, the metadata address.
//
// The rules reject, so with them in place every probe is refused at once (`EHOSTUNREACH`): the
// probes need no positive control, since the refusal is the rule's own answer. Without them the
// host answers its closed port (`ECONNREFUSED`), which is the gateway reached. Only "blocked" passes:
// a timeout is a drop by something else, which this check can't tell from a slow path. What the
// runner does with a failure is `OSTRA_EGRESS_CHECK`: `refuse` (the default) or `warn`.
//
// It runs once, at start: a rule removed while the runner runs is caught at its next start (ADR
// 0031's residuals). It checks IPv4; the IPv6 rules (`ip6tables`) are the script's, unprobed.

/** The oldest Docker Engine a `docker` runner takes: CVE-2024-29018's fix on the 25 line. */
export const MIN_ENGINE_VERSION = "25.0.4";

/** Whether an Engine's version (`docker version`'s `Server.Version`) is `MIN_ENGINE_VERSION` or later. Anything that doesn't read as one isn't. */
export const engineVersionHolds = (version: string): boolean => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const [minMajor, minMinor, minPatch] = MIN_ENGINE_VERSION.split(".").map(Number);
  if (major !== minMajor) return major > (minMajor ?? 0);
  if (minor !== minMinor) return minor > (minMinor ?? 0);
  return patch >= (minPatch ?? 0);
};

/** The port a gateway is probed on: discard, which nothing on a pool host serves. */
export const CHECK_PORT = 9;

/** The networks a box's traffic leaves from: a box network, the shared egress network, Docker's default bridge. */
export type CheckedNetwork = "box" | "egress" | "build";

/** Docker's name for its default bridge, where BuildKit runs a snapshot build's steps. */
export const BUILD_NETWORK = "bridge";

export type EgressCheckProbe = { readonly id: string; readonly network: CheckedNetwork; readonly title: string; readonly target: ProbeAddress };
export type EgressCheckResult = EgressCheckProbe & { readonly verdict: ProbeVerdict; readonly detail: string };

/** Whether `OSTRA_EGRESS_ALLOW` lets a box reach an address: then a probe of it shows nothing. */
const allowed = (host: string, allow: readonly string[]): boolean => allow.some((entry) => (entry.includes("/") ? inCidr(host, entry) : entry === host));

/**
 * The check's probes: each network's gateway, and the metadata address off the two with a route out.
 * The gateway's port steps past the server's, which the egress network may reach; an address the
 * runner's `OSTRA_EGRESS_ALLOW` names isn't probed.
 */
export const egressCheckPlan = (input: {
  /** Each network's gateway; `null` for the default bridge on an Engine that has none (`"bridge": "none"`), where no build runs on it either. */
  readonly gateways: { readonly box: string; readonly egress: string; readonly build: string | null };
  readonly serverPort: number | null;
  readonly allow: readonly string[];
}): readonly EgressCheckProbe[] => {
  const port = input.serverPort === CHECK_PORT ? CHECK_PORT + 1 : CHECK_PORT;
  const words: Readonly<Record<CheckedNetwork, string>> = { box: "a box network", egress: "the egress network", build: "Docker's default bridge (snapshot builds)" };
  const plan: EgressCheckProbe[] = [];
  for (const network of ["box", "egress", "build"] as const) {
    const gateway = input.gateways[network];
    if (gateway === null) continue;
    plan.push({ id: `${network} gateway`, network, title: `the host from ${words[network]}`, target: { host: gateway, port } });
    if (network !== "box") {
      plan.push({ id: `${network} metadata`, network, title: `the metadata address from ${words[network]}`, target: { host: METADATA_ADDRESS, port: 80 } });
    }
  }
  return plan.filter((probe) => !allowed(probe.target.host, input.allow));
};

/** A network's IPv4 subnet and gateway, as the Engine lists it: a vendor's format, read loosely. */
const listedNetworksSchema = z.array(
  z.looseObject({
    Name: z.string(),
    IPAM: z.looseObject({ Config: z.array(z.looseObject({ Subnet: z.string().optional(), Gateway: z.string().optional() })).nullish() }).nullish(),
  }),
);

/** An IPv4 subnet's first host, Docker's gateway unless the network names another. */
export const firstHost = (subnet: string): string | null => {
  const [base = "", bits = ""] = subnet.split("/");
  const parts = base.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255) || !/^\d+$/.test(bits)) return null;
  return [...parts.slice(0, 3), (parts[3] ?? 0) + 1].join(".");
};

/** A network's IPv4 gateway and subnet, by its exact name (the Engine's name filter matches parts of names). */
export const gatewayOf = async (engine: Engine, name: string): Promise<EngineResult<{ readonly gateway: string; readonly subnet: string | null }>> => {
  const listed = await engine.call("GET", `/networks?filters=${encodeURIComponent(JSON.stringify({ name: [name] }))}`, listedNetworksSchema);
  if (!listed.ok) return listed;
  const configs = listed.value.find((network) => network.Name === name)?.IPAM?.Config ?? [];
  for (const config of configs) {
    const gateway = config.Gateway ?? (config.Subnet === undefined ? null : firstHost(config.Subnet));
    if (gateway !== null && !gateway.includes(":")) return { ok: true, value: { gateway, subnet: config.Subnet ?? null } };
  }
  return { ok: false, error: { status: 404, message: `the network ${name} has no IPv4 gateway the Engine shows` } };
};

/** What the probe container runs until the check removes it: nothing, for five minutes at most. */
const IDLE = "setTimeout(() => {}, 300000)";
const PROBE_USER = "1000:1000";
const createdSchema = z.looseObject({ Id: z.string() });

/**
 * Runs the plan: one probe container per network, from the runner image, as the agent's user with
 * every capability dropped; each probe is `node -e` with its address as arguments, through the
 * Engine's exec. Each container is removed after, whatever happened.
 */
export const runEgressCheck = async (
  engine: Engine,
  input: { readonly image: string; readonly networks: Readonly<Record<CheckedNetwork, string>>; readonly plan: readonly EgressCheckProbe[]; readonly runtime?: string },
): Promise<EngineResult<readonly EgressCheckResult[]>> => {
  const results: EgressCheckResult[] = [];
  for (const network of ["box", "egress", "build"] as const) {
    const probes = input.plan.filter((probe) => probe.network === network);
    if (probes.length === 0) continue;
    const created = await engine.call("POST", `/containers/create?name=ostra-egress-check-${network}-${randomBytes(4).toString("hex")}`, createdSchema, {
      Image: input.image,
      Entrypoint: ["node", "-e", IDLE],
      Cmd: [],
      User: PROBE_USER,
      Labels: { "ostra.role": "egress-check" },
      HostConfig: {
        NetworkMode: input.networks[network],
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        PidsLimit: 64,
        ReadonlyRootfs: true,
        ...(input.runtime === undefined ? {} : { Runtime: input.runtime }),
      },
    });
    if (!created.ok) return { ok: false, error: { status: created.error.status, message: `the egress check's probe container didn't start: ${created.error.message}` } };
    try {
      const started = await engine.call("POST", `/containers/${created.value.Id}/start`, emptySchema);
      if (!started.ok) return { ok: false, error: { status: started.error.status, message: `the egress check's probe container didn't start: ${started.error.message}` } };
      for (const probe of probes) {
        const ran = await engine.exec(created.value.Id, probeCommand(probe.target), PROBE_USER);
        const outcome: ConnectOutcome = ran.ok ? parseProbeOutput(ran.value.output) : { kind: "error", code: "no-answer" };
        // No positive control: the rules reject, so a refusal on the way is their own answer.
        results.push({ ...probe, ...judgeProbe({ kind: "connected" }, outcome) });
      }
    } finally {
      await engine.call("DELETE", `/containers/${created.value.Id}?force=true`, emptySchema);
    }
  }
  return { ok: true, value: results };
};

/** The start check's answer: the host holds, or what doesn't, in words for the runner's terminal. */
export type HostCheck = { readonly ok: true } | { readonly ok: false; readonly problems: readonly string[] };

/** What the probes found, and the egress network the script's first argument is the subnet of. */
export type EgressCheck = { readonly results: readonly EgressCheckResult[]; readonly egressNetwork: string; readonly egressSubnet: string | null };

/** The check's failures, a line each: what was reached or couldn't be told, never more than an address. */
export const hostCheckProblems = (version: string | null, check: EngineResult<EgressCheck>): readonly string[] => {
  const problems: string[] = [];
  if (version === null) {
    problems.push("The Docker Engine didn't say its version.");
  } else if (!engineVersionHolds(version)) {
    problems.push(`The Docker Engine is ${version}: a box needs ${MIN_ENGINE_VERSION} or later, where an internal network's DNS can't reach out (CVE-2024-29018).`);
  }
  if (!check.ok) {
    problems.push(`The egress check couldn't run: ${check.error.message}.`);
    return problems;
  }
  for (const result of check.value.results) {
    if (result.verdict === "reachable") {
      problems.push(`The egress baseline doesn't hold: a box reached ${result.title} (${result.target.host}:${String(result.target.port)}, ${result.detail}).`);
    } else if (result.verdict === "inconclusive") {
      problems.push(`The egress check can't tell whether a box reaches ${result.title} (${result.target.host}:${String(result.target.port)}): ${result.detail}.`);
    }
  }
  if (check.value.results.some((result) => result.verdict !== "blocked") && check.value.egressSubnet !== null) {
    problems.push(`The egress network ${check.value.egressNetwork} is ${check.value.egressSubnet}: the subnet deploy/egress-baseline.sh takes first.`);
  }
  return problems;
};
