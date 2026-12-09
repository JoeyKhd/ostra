import { EGRESS_BLOCKED_V4, EGRESS_BLOCKED_V6, hostCidr, isIpv6, METADATA_ADDRESS } from "@ostra/adapter-sdk";
import { DEFAULT_BOX_SUBNET_POOL } from "@ostra/protocol";

// The egress baseline on Docker (ADR 0029, ADR 0031, ADR 0060, F-116; milestone 5's ticket 24): a
// box can't reach private address ranges, the cloud metadata address, another box or the host. The
// agent's container is on an `internal` network, with no route out at all: it reaches only its
// sidecar. Each sidecar is on the shared egress network, with inter-container traffic off, and
// these host rules stop it reaching the baseline's ranges (`EGRESS_BLOCKED_V4`, `EGRESS_BLOCKED_V6`,
// the one list the `kubernetes` NetworkPolicy is built from too) and the host itself, except the
// ostra server's address on its port (TCP only, as `kubernetes`' policy has it: on compose that
// address is the Docker host's gateway, and any other port on it is the pool host's own services)
// and `OSTRA_EGRESS_ALLOW` (addresses, on every port), the only accepts.
//
// - `DOCKER-USER` (traffic the host forwards): the accepts, then a reject for each range.
// - `INPUT` (traffic to the host itself, which is how a container reaches its network's gateway and
//   anything listening on the host): the accepts, then a reject of the rest from the egress subnet,
//   then a reject of everything from the box subnet pool (F-017's `OSTRA_BOX_SUBNET_POOL`), with no
//   accept. A box network is `internal`, which Docker enforces on the traffic it forwards only; its
//   gateway is the host's own address, so without this the agent's container would reach whatever
//   listens on the host. The pool gets no `DOCKER-USER` rule: an agent's traffic to its sidecar and
//   services crosses that chain on their shared bridge (Docker turns on `br_netfilter`), and a
//   reject there would cut the box's own network.
//
// A rule rejects rather than drops (`icmp-admin-prohibited`), so a probe sees a block at once and a
// timeout stays inconclusive. A host whose DNS resolver is in a private range lists it in
// `OSTRA_EGRESS_ALLOW`. The rules go in Docker's own chains, which Docker leaves to the host;
// applying them needs root on the host, so it's a step of installing a pool runner
// (`deploy/egress-baseline.sh`, which applies exactly these), not something the runner does.
//
// A runner since the pre-launch security review (2026-12-09) also verifies these rules before it
// takes a box (`egress-check.ts`), and the rules cover two more places:
//
// - **Snapshot builds** (box F4). BuildKit, the Engine's own builder, runs a snapshot's setup
//   script and every `postinstall` it starts on Docker's default bridge (`docker0`), not on a box
//   network, with the setup secrets mounted. That subnet (`buildSubnet`, Docker's `172.17.0.0/16`
//   unless the daemon's `bip` says otherwise) gets the egress subnet's rules, without the server's
//   accept: a build never talks to core.
// - **IPv6 to the host** (box F5). Docker gives a container on an IPv4-only network an IPv6
//   link-local address, so a host service bound to `::` answers on the gateway's `fe80::` address,
//   which no IPv4 rule sees. Every box network's bridge is named `ostrabox<its /24 in hex>`
//   (`boxBridgeName`), and one `ip6tables` INPUT reject of `ostrabox+` closes the host to them all;
//   `docker0` gets the same unless the build network has an IPv6 subnet of its own
//   (`buildSubnetV6`), which then gets the egress subnet's IPv6 rules instead.

/** The ranges a box never reaches (the baseline's one list), kept under their milestone 1 names. */
export const BLOCKED_V4: readonly string[] = EGRESS_BLOCKED_V4;
export const BLOCKED_V6: readonly string[] = EGRESS_BLOCKED_V6;
export { METADATA_ADDRESS };

/** Docker's default bridge's subnet, where BuildKit runs a snapshot build's steps, unless the daemon's `bip` moved it. */
export const DEFAULT_BUILD_SUBNET = "172.17.0.0/16";
/** Docker's default bridge's interface. */
export const BUILD_BRIDGE = "docker0";
/** What every box network's bridge interface is named with: `ostrabox` and its /24 in hex, 14 characters. */
export const BOX_BRIDGE_PREFIX = "ostrabox";

/** A box network's bridge interface name, from its /24: `10.89.12.0/24` is `ostrabox0a590c`. Unique on a host, as the subnet is. */
export const boxBridgeName = (subnet: string): string => {
  const [base = ""] = subnet.split("/");
  const hex = base
    .split(".")
    .slice(0, 3)
    .map((octet) => Number(octet).toString(16).padStart(2, "0"))
    .join("");
  return `${BOX_BRIDGE_PREFIX}${hex}`;
};

export type EgressInput = {
  /** The egress network's IPv4 subnet, such as `172.30.0.0/16`. */
  readonly egressSubnet: string;
  /** Its IPv6 subnet, when the network has one: the egress network's `ip6tables` rules are only made with it. */
  readonly egressSubnetV6?: string;
  /** The ostra server's address as the sidecars reach it: the baseline's one exception, on `serverPort` only. */
  readonly server: string;
  /** The server's TCP port there (core's, such as compose's `8787`): the only port the server's address is open on. */
  readonly serverPort: number;
  /** `OSTRA_EGRESS_ALLOW`: addresses or CIDRs in the blocked ranges an admin allows, such as a private model endpoint. */
  readonly allow: readonly string[];
  /** `OSTRA_BOX_SUBNET_POOL`: the IPv4 network the boxes' own networks are carved from (F-017). Default: `DEFAULT_BOX_SUBNET_POOL`. */
  readonly boxSubnetPool?: string;
  /** Docker's default bridge's IPv4 subnet, where snapshot builds run. Default: `DEFAULT_BUILD_SUBNET`. */
  readonly buildSubnet?: string;
  /** Its IPv6 subnet, when the daemon gives `docker0` one. Absent: `docker0` is closed to the host over IPv6 by interface. */
  readonly buildSubnetV6?: string;
};

/** One rule: the program and its arguments, an array, never a shell line. */
export type EgressRule = { readonly program: "iptables" | "ip6tables"; readonly args: readonly string[] };

const REJECT = { iptables: "icmp-admin-prohibited", ip6tables: "icmp6-adm-prohibited" } as const;

/** An accept: the server's address on its TCP port, or an allowed address on every port. */
type Accept = { readonly address: string; readonly tcpPort?: number };

const acceptBody = (subnet: string, accept: Accept): string[] => [
  "-s",
  subnet,
  "-d",
  hostCidr(accept.address),
  ...(accept.tcpPort === undefined ? [] : ["-p", "tcp", "--dport", String(accept.tcpPort)]),
  "-j",
  "ACCEPT",
];

/** One program's rules in order, each inserted at the next position of its chain, ahead of what Docker and the host keep after them. */
const chains = (program: EgressRule["program"]) => {
  const rules: EgressRule[] = [];
  const next = { "DOCKER-USER": 1, INPUT: 1 };
  const insert = (chain: keyof typeof next, body: readonly string[]): void => {
    rules.push({ program, args: ["-I", chain, String(next[chain]), ...body] });
    next[chain] += 1;
  };
  return {
    rules,
    insert,
    /** A subnet's rules: in DOCKER-USER its accepts, then a reject per range; in INPUT its accepts, then a reject of the rest (the host itself). */
    subnet: (subnet: string, accepts: readonly Accept[], ranges: readonly string[]): void => {
      for (const accept of accepts) insert("DOCKER-USER", acceptBody(subnet, accept));
      for (const range of ranges) insert("DOCKER-USER", ["-s", subnet, "-d", range, "-j", "REJECT", "--reject-with", REJECT[program]]);
      for (const accept of accepts) insert("INPUT", acceptBody(subnet, accept));
      insert("INPUT", ["-s", subnet, "-j", "REJECT", "--reject-with", REJECT[program]]);
    },
  };
};

/** Every rule of the baseline, `iptables` then `ip6tables`, in the order `deploy/egress-baseline.sh` applies them. */
export const egressRuleSet = (input: EgressInput): readonly EgressRule[] => {
  const server: Accept = { address: input.server, tcpPort: input.serverPort };
  const allowed: readonly Accept[] = input.allow.map((address) => ({ address }));
  const ofFamily = (v6: boolean) => (accept: Accept) => isIpv6(accept.address) === v6;

  const v4 = chains("iptables");
  v4.subnet(input.egressSubnet, [server, ...allowed].filter(ofFamily(false)), EGRESS_BLOCKED_V4);
  // The boxes' own networks: nothing from them to the host, its gateway on each box network included,
  // and no accept (the sidecar reaches the server from the egress network). Only in INPUT: an agent's
  // traffic to its sidecar and services crosses DOCKER-USER on their shared bridge (Docker turns on
  // `br_netfilter`), and a reject there would cut it.
  v4.insert("INPUT", ["-s", input.boxSubnetPool ?? DEFAULT_BOX_SUBNET_POOL, "-j", "REJECT", "--reject-with", REJECT.iptables]);
  // Snapshot builds: the egress subnet's rules, and no accept of the server.
  v4.subnet(input.buildSubnet ?? DEFAULT_BUILD_SUBNET, allowed.filter(ofFamily(false)), EGRESS_BLOCKED_V4);

  const v6 = chains("ip6tables");
  if (input.egressSubnetV6 !== undefined) {
    v6.subnet(input.egressSubnetV6, [server, ...allowed].filter(ofFamily(true)), EGRESS_BLOCKED_V6);
  }
  v6.insert("INPUT", ["-i", `${BOX_BRIDGE_PREFIX}+`, "-j", "REJECT", "--reject-with", REJECT.ip6tables]);
  if (input.buildSubnetV6 === undefined) {
    v6.insert("INPUT", ["-i", BUILD_BRIDGE, "-j", "REJECT", "--reject-with", REJECT.ip6tables]);
  } else {
    v6.subnet(input.buildSubnetV6, allowed.filter(ofFamily(true)), EGRESS_BLOCKED_V6);
  }
  return [...v4.rules, ...v6.rules];
};

/** The `iptables` rules' arguments alone (milestone 1's shape). */
export const egressRules = (input: EgressInput): readonly (readonly string[])[] =>
  egressRuleSet(input)
    .filter((rule) => rule.program === "iptables")
    .map((rule) => rule.args);
