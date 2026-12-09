import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EGRESS_BLOCKED_V4, EGRESS_BLOCKED_V6, inCidr, METADATA_ADDRESS } from "@ostra/adapter-sdk";
import { DEFAULT_BOX_SUBNET_POOL } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BOX_BRIDGE_PREFIX, boxBridgeName, BUILD_BRIDGE, DEFAULT_BUILD_SUBNET, egressRules, egressRuleSet } from "./egress.ts";
import type { EgressInput, EgressRule } from "./egress.ts";

// Milestone 5's ticket 24 (F-116): `docker`'s host rules from the egress baseline's one list, and
// `deploy/egress-baseline.sh` applying exactly those, run with stand-ins for `iptables` and
// `ip6tables` that write down each call. The rules on a real host, and every probe from a shell in
// the agent's container, are ticket 35's Linux job.

const SCRIPT = fileURLToPath(new URL("../../../../deploy/egress-baseline.sh", import.meta.url));

const input: EgressInput = {
  egressSubnet: "172.30.0.0/16",
  egressSubnetV6: "fd00:ab::/64",
  server: "172.17.0.1",
  serverPort: 8787,
  allow: ["10.20.0.5", "fd00:cafe::7"],
};

const destinationOf = (rule: EgressRule): string | undefined => rule.args[rule.args.indexOf("-d") + 1];
const chainOf = (rule: EgressRule): string | undefined => rule.args[1];
const target = (rule: EgressRule): string | undefined => rule.args[rule.args.indexOf("-j") + 1];
const sourceOf = (rule: EgressRule): string | undefined => (rule.args.includes("-s") ? rule.args[rule.args.indexOf("-s") + 1] : undefined);
const interfaceOf = (rule: EgressRule): string | undefined => (rule.args.includes("-i") ? rule.args[rule.args.indexOf("-i") + 1] : undefined);

describe("docker's egress rules (F-116)", () => {
  it("F-116/c1,c2: the rules are built from the baseline's one list: a reject per range in IPv4 and IPv6, the metadata address and the host closed, the server on its port and OSTRA_EGRESS_ALLOW the only accepts", () => {
    const rules = egressRuleSet(input);
    const rejected = (program: EgressRule["program"], from = program === "iptables" ? input.egressSubnet : input.egressSubnetV6) =>
      rules.filter((rule) => rule.program === program && chainOf(rule) === "DOCKER-USER" && target(rule) === "REJECT" && sourceOf(rule) === from).map(destinationOf);
    // Every range of the one list, and nothing else, in each family.
    expect(rejected("iptables")).toEqual([...EGRESS_BLOCKED_V4]);
    expect(rejected("ip6tables")).toEqual([...EGRESS_BLOCKED_V6]);
    // The private ranges, carrier-grade NAT, link-local with the metadata address, loopback: in the list.
    for (const range of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8"]) {
      expect(EGRESS_BLOCKED_V4, range).toContain(range);
    }
    expect(rejected("iptables").some((range) => inCidr(METADATA_ADDRESS, range ?? ""))).toBe(true);
    // The accepts: the server's address and the admin's allowed ones, each family its own, nothing more.
    const accepted = rules.filter((rule) => target(rule) === "ACCEPT");
    expect(new Set(accepted.map(destinationOf))).toEqual(new Set(["172.17.0.1/32", "10.20.0.5/32", "fd00:cafe::7/128"]));
    expect(accepted.every((rule) => (rule.program === "ip6tables") === (destinationOf(rule)?.includes(":") ?? false))).toBe(true);
    // The server's address is open on its TCP port only, in both chains, as on `kubernetes` (ADR 0029,
    // Q239; ADR 0060): on compose it is the Docker host's gateway, whose other ports are the host's
    // own services. The allowed addresses stay port-less.
    const serverAccepts = accepted.filter((rule) => destinationOf(rule) === "172.17.0.1/32");
    expect(serverAccepts.map((rule) => [chainOf(rule), ...rule.args.slice(3)])).toEqual(
      ["DOCKER-USER", "INPUT"].map((chain) => [chain, "-s", "172.30.0.0/16", "-d", "172.17.0.1/32", "-p", "tcp", "--dport", "8787", "-j", "ACCEPT"]),
    );
    expect(accepted.filter((rule) => destinationOf(rule) !== "172.17.0.1/32").every((rule) => !rule.args.includes("-p") && !rule.args.includes("--dport"))).toBe(true);
    // An IPv6 server is open on its port in ip6tables, the same way.
    const v6Server = egressRuleSet({ ...input, server: "fd00:ab::1", allow: [] }).filter((rule) => target(rule) === "ACCEPT");
    expect(v6Server.map((rule) => [rule.program, chainOf(rule), ...rule.args.slice(3)])).toEqual(
      ["DOCKER-USER", "INPUT"].map((chain) => ["ip6tables", chain, "-s", "fd00:ab::/64", "-d", "fd00:ab::1/128", "-p", "tcp", "--dport", "8787", "-j", "ACCEPT"]),
    );
    // Each rule is inserted at its own position, and for each source every accept comes before its rejects.
    for (const program of ["iptables", "ip6tables"] as const) {
      for (const chain of ["DOCKER-USER", "INPUT"]) {
        const own = rules.filter((rule) => rule.program === program && chainOf(rule) === chain);
        expect(own.map((rule) => Number(rule.args[2]))).toEqual(own.map((_rule, index) => index + 1));
        for (const from of new Set(own.map(sourceOf))) {
          const ofSource = own.filter((rule) => sourceOf(rule) === from);
          const firstReject = ofSource.findIndex((rule) => target(rule) === "REJECT");
          expect(ofSource.slice(firstReject).every((rule) => target(rule) === "REJECT"), `${program} ${chain} ${String(from)}`).toBe(true);
        }
      }
    }
    // The host itself (the network's gateway): everything from the subnet that isn't accepted is rejected.
    expect(rules.filter((rule) => rule.program === "iptables" && chainOf(rule) === "INPUT" && sourceOf(rule) === input.egressSubnet).at(-1)?.args).toEqual([
      "-I",
      "INPUT",
      "3",
      "-s",
      "172.30.0.0/16",
      "-j",
      "REJECT",
      "--reject-with",
      "icmp-admin-prohibited",
    ]);
    // Every rule is from the egress subnet, the box networks (the next case) or the snapshot builds'
    // network (the case after): nothing else on the host is touched.
    const fromPool = (rule: EgressRule) => sourceOf(rule) === DEFAULT_BOX_SUBNET_POOL;
    expect(rules.filter(fromPool)).toHaveLength(1);
    expect(
      rules.every((rule) =>
        [input.egressSubnet, input.egressSubnetV6, DEFAULT_BOX_SUBNET_POOL, DEFAULT_BUILD_SUBNET].includes(sourceOf(rule)) || [`${BOX_BRIDGE_PREFIX}+`, BUILD_BRIDGE].includes(interfaceOf(rule) ?? ""),
      ),
    ).toBe(true);
    // Without an IPv6 subnet, the only ip6tables rules close the host by interface; milestone 1's
    // shape is the iptables rules' arguments.
    const v4Only = egressRuleSet({ egressSubnet: input.egressSubnet, server: input.server, serverPort: input.serverPort, allow: [] });
    expect(v4Only.filter((rule) => rule.program === "ip6tables").map((rule) => rule.args)).toEqual([
      ["-I", "INPUT", "1", "-i", "ostrabox+", "-j", "REJECT", "--reject-with", "icmp6-adm-prohibited"],
      ["-I", "INPUT", "2", "-i", "docker0", "-j", "REJECT", "--reject-with", "icmp6-adm-prohibited"],
    ]);
    expect(egressRules({ egressSubnet: input.egressSubnet, server: input.server, serverPort: input.serverPort, allow: [] })).toEqual(
      v4Only.filter((rule) => rule.program === "iptables").map((rule) => rule.args),
    );
  });

  it("F-116/c1: the host is closed to every box's own network too: one INPUT reject of the whole box subnet pool, with no accept, and no forwarded rule that would cut a box's own bridge", () => {
    // A box network is `internal`, which Docker enforces on forwarded traffic only: the agent's
    // container reaches its network's gateway, the host's own address, through INPUT.
    const poolRules = (rules: readonly EgressRule[], pool: string) => rules.filter((rule) => rule.args[rule.args.indexOf("-s") + 1] === pool);
    const rules = egressRuleSet(input);
    expect(poolRules(rules, DEFAULT_BOX_SUBNET_POOL)).toEqual([
      { program: "iptables", args: ["-I", "INPUT", "4", "-s", "10.89.0.0/16", "-j", "REJECT", "--reject-with", "icmp-admin-prohibited"] },
    ]);
    // After the egress subnet's INPUT rules, whose positions it keeps: the accepts first, then the egress subnet's reject.
    const input4 = rules.filter((rule) => rule.program === "iptables" && chainOf(rule) === "INPUT");
    expect(input4.map((rule) => Number(rule.args[2]))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(input4[3]).toEqual(poolRules(rules, DEFAULT_BOX_SUBNET_POOL)[0]);
    // The runner's own pool when it set one, and the default one is the runner's default.
    const own = egressRuleSet({ ...input, boxSubnetPool: "10.200.0.0/20" });
    expect(poolRules(own, "10.200.0.0/20").map((rule) => rule.args.slice(0, 2))).toEqual([["-I", "INPUT"]]);
    expect(poolRules(own, DEFAULT_BOX_SUBNET_POOL)).toEqual([]);
    // Nothing else from the pool: no accept, and no DOCKER-USER rule at all (an agent's traffic to its
    // sidecar crosses DOCKER-USER on their bridge, so a reject there would cut the box's own network).
    expect(rules.filter((rule) => chainOf(rule) === "DOCKER-USER" && rule.args.includes(DEFAULT_BOX_SUBNET_POOL))).toEqual([]);
    expect(rules.filter((rule) => target(rule) === "ACCEPT" && rule.args.includes(DEFAULT_BOX_SUBNET_POOL))).toEqual([]);
    // The pool's /24s, and so each box network's gateway (its .1), are all inside the rule's source.
    expect(inCidr("10.89.0.1", DEFAULT_BOX_SUBNET_POOL) && inCidr("10.89.255.1", DEFAULT_BOX_SUBNET_POOL)).toBe(true);
  });

  it("F-116/c1: a snapshot build, which BuildKit runs on Docker's default bridge with the setup's secrets, gets the egress subnet's rules without the server's accept (security review F4)", () => {
    const rules = egressRuleSet(input);
    const fromBuild = rules.filter((rule) => sourceOf(rule) === DEFAULT_BUILD_SUBNET);
    // Every blocked range, rejected from the build network as from the egress network.
    expect(fromBuild.filter((rule) => chainOf(rule) === "DOCKER-USER" && target(rule) === "REJECT").map(destinationOf)).toEqual([...EGRESS_BLOCKED_V4]);
    // The host closed, and only the allowed addresses accepted: never the server, which a build never needs.
    expect(fromBuild.filter((rule) => target(rule) === "ACCEPT").map((rule) => [chainOf(rule), destinationOf(rule)])).toEqual([
      ["DOCKER-USER", "10.20.0.5/32"],
      ["INPUT", "10.20.0.5/32"],
    ]);
    expect(fromBuild.at(-1)?.args.slice(1)).toEqual(["INPUT", "6", "-s", DEFAULT_BUILD_SUBNET, "-j", "REJECT", "--reject-with", "icmp-admin-prohibited"]);
    // The build network's own subnet when the daemon's `bip` moved it, and its IPv6 subnet's rules when it has one.
    const moved = egressRuleSet({ ...input, buildSubnet: "172.20.0.0/16", buildSubnetV6: "fd00:b0::/64" });
    expect(moved.filter((rule) => sourceOf(rule) === DEFAULT_BUILD_SUBNET)).toEqual([]);
    expect(moved.filter((rule) => sourceOf(rule) === "172.20.0.0/16" && target(rule) === "REJECT")).toHaveLength(EGRESS_BLOCKED_V4.length + 1);
    const build6 = moved.filter((rule) => sourceOf(rule) === "fd00:b0::/64");
    expect(build6.filter((rule) => chainOf(rule) === "DOCKER-USER" && target(rule) === "REJECT").map(destinationOf)).toEqual([...EGRESS_BLOCKED_V6]);
    expect(build6.filter((rule) => target(rule) === "ACCEPT").map(destinationOf)).toEqual(["fd00:cafe::7/128", "fd00:cafe::7/128"]);
    // With an IPv6 subnet of its own, docker0 isn't closed by interface (that would cut its neighbour discovery).
    expect(moved.some((rule) => interfaceOf(rule) === BUILD_BRIDGE)).toBe(false);
  });

  it("F-116/c1: IPv6 to the host is closed by interface from every box network's bridge, named after its /24, and from docker0, whatever the egress network has (security review F5)", () => {
    const rules = egressRuleSet(input);
    const v6Input = rules.filter((rule) => rule.program === "ip6tables" && chainOf(rule) === "INPUT");
    // After the egress subnet's IPv6 INPUT rules (its server and allowed accepts, then its reject).
    expect(v6Input.filter((rule) => interfaceOf(rule) !== undefined).map((rule) => rule.args)).toEqual([
      ["-I", "INPUT", "3", "-i", "ostrabox+", "-j", "REJECT", "--reject-with", "icmp6-adm-prohibited"],
      ["-I", "INPUT", "4", "-i", "docker0", "-j", "REJECT", "--reject-with", "icmp6-adm-prohibited"],
    ]);
    // A box network's bridge name: the prefix and its /24's three octets in hex, unique on the host
    // as the subnet is, and short enough for a Linux interface (15 characters at most).
    expect(boxBridgeName("10.89.12.0/24")).toBe("ostrabox0a590c");
    expect(boxBridgeName("10.255.255.0/24")).toBe("ostrabox0affff");
    expect(boxBridgeName("10.89.12.0/24").length).toBeLessThanOrEqual(15);
    expect(boxBridgeName("10.89.12.0/24").startsWith(BOX_BRIDGE_PREFIX)).toBe(true);
    expect(boxBridgeName("10.89.12.0/24")).not.toBe(boxBridgeName("10.89.13.0/24"));
  });
});

describe("deploy/egress-baseline.sh (F-116)", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ostra-egress-script-"));
    for (const program of ["iptables", "ip6tables"]) {
      const stub = path.join(dir, program);
      // `-S` is the script's look for ip6tables: answered quietly, or refused when a case says there's none.
      await writeFile(stub, `#!/bin/sh\nif [ "$1" = "-S" ]; then [ -z "$NO_IP6TABLES" ]; exit $?; fi\necho "${program} $*" >> "$EGRESS_LOG"\n`);
      await chmod(stub, 0o755);
    }
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const runScript = (args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ readonly code: number | null; readonly log: string }> =>
    new Promise((resolve) => {
      const log = path.join(dir, `calls-${String(Date.now())}-${String(Math.random()).slice(2)}.log`);
      const child = spawn("sh", [SCRIPT, ...args], {
        // The pool unset unless a case sets it: the script's own default.
        env: { ...process.env, OSTRA_BOX_SUBNET_POOL: "", BUILD_SUBNET: "", BUILD_SUBNET_V6: "", NO_IP6TABLES: "", ...env, EGRESS_LOG: log, PATH: `${dir}${path.delimiter}${process.env["PATH"] ?? ""}` },
        stdio: "ignore",
        windowsHide: true,
      });
      child.once("exit", (code) => {
        void readFile(log, "utf8")
          .catch(() => "")
          .then((text) => {
            resolve({ code, log: text });
          });
      });
    });

  it("F-116/c1,c2: the script applies exactly the rules egressRuleSet builds, in order, the box subnet pool's reject included, and refuses anything that isn't an address, a port or an IPv4 pool", async () => {
    const ran = await runScript([input.egressSubnet, input.server, String(input.serverPort), ...input.allow], { EGRESS_SUBNET_V6: input.egressSubnetV6 ?? "" });
    expect(ran.code).toBe(0);
    const lines = ran.log.split("\n").filter((line) => line.trim() !== "");
    expect(lines).toEqual(egressRuleSet(input).map((rule) => [rule.program, ...rule.args].join(" ")));
    const v4Only = await runScript([input.egressSubnet, input.server, String(input.serverPort)], { EGRESS_SUBNET_V6: "" });
    expect(v4Only.log.split("\n").filter((line) => line.trim() !== "")).toEqual(
      egressRuleSet({ egressSubnet: input.egressSubnet, server: input.server, serverPort: input.serverPort, allow: [] }).map((rule) => [rule.program, ...rule.args].join(" ")),
    );
    const v6Server = await runScript([input.egressSubnet, "fd00:ab::1", String(input.serverPort)], { EGRESS_SUBNET_V6: input.egressSubnetV6 ?? "" });
    expect(v6Server.log.split("\n").filter((line) => line.trim() !== "")).toEqual(
      egressRuleSet({ ...input, server: "fd00:ab::1", allow: [] }).map((rule) => [rule.program, ...rule.args].join(" ")),
    );
    const refused = await runScript([input.egressSubnet, "10.0.0.1;reboot", "8787"], {});
    expect(refused.code).toBe(64);
    expect(refused.log).toBe("");
    // The server's port is a port, nothing else: never a missing one (which would open every port).
    for (const port of ["", "0", "65536", "8787;reboot", "-1", "08787"]) {
      const badPort = await runScript([input.egressSubnet, input.server, port], {});
      expect(badPort.code, port).not.toBe(0);
      expect(badPort.log, port).toBe("");
    }
    const noPort = await runScript([input.egressSubnet, input.server], {});
    expect(noPort.code).not.toBe(0);
    expect(noPort.log).toBe("");
    // The box subnet pool: the runner's setting, read from the same variable, its default the runner's.
    expect(ran.log).toContain(`iptables -I INPUT 4 -s ${DEFAULT_BOX_SUBNET_POOL} -j REJECT`);
    const ownPool = await runScript([input.egressSubnet, input.server, String(input.serverPort), ...input.allow], {
      EGRESS_SUBNET_V6: input.egressSubnetV6 ?? "",
      OSTRA_BOX_SUBNET_POOL: "10.200.0.0/20",
    });
    expect(ownPool.code).toBe(0);
    expect(ownPool.log.split("\n").filter((line) => line.trim() !== "")).toEqual(
      egressRuleSet({ ...input, boxSubnetPool: "10.200.0.0/20" }).map((rule) => [rule.program, ...rule.args].join(" ")),
    );
    // The snapshot builds' network: docker0's subnet and IPv6 subnet when given, read from BUILD_SUBNET and BUILD_SUBNET_V6.
    const ownBuild = await runScript([input.egressSubnet, input.server, String(input.serverPort), ...input.allow], {
      EGRESS_SUBNET_V6: input.egressSubnetV6 ?? "",
      BUILD_SUBNET: "172.20.0.0/16",
      BUILD_SUBNET_V6: "fd00:b0::/64",
    });
    expect(ownBuild.code).toBe(0);
    expect(ownBuild.log.split("\n").filter((line) => line.trim() !== "")).toEqual(
      egressRuleSet({ ...input, buildSubnet: "172.20.0.0/16", buildSubnetV6: "fd00:b0::/64" }).map((rule) => [rule.program, ...rule.args].join(" ")),
    );
    const badBuild = await runScript([input.egressSubnet, input.server, String(input.serverPort)], { BUILD_SUBNET: "172.17.0.0/16;reboot" });
    expect(badBuild.code).toBe(64);
    expect(badBuild.log).toBe("");
    // A host with no ip6tables gets the IPv4 rules only, and says so.
    const noV6 = await runScript([input.egressSubnet, input.server, String(input.serverPort), ...input.allow], { NO_IP6TABLES: "1" });
    expect(noV6.code).toBe(0);
    expect(noV6.log.split("\n").filter((line) => line.trim() !== "")).toEqual(
      egressRuleSet(input).filter((rule) => rule.program === "iptables").map((rule) => [rule.program, ...rule.args].join(" ")),
    );
    // A pool that isn't an IPv4 network of /8 to /24 is refused before any rule goes in.
    for (const pool of ["fd00::/64", "10.89.0.0", "10.89.0.0/16;reboot", "10.89.0.0/7", "10.89.0.0/25", "10.89.256.0/16", "1.2.3.4.5/16", "10.89.0.0/16/1", "10.89..0/16", "10.89.0.0/"]) {
      const badPool = await runScript([input.egressSubnet, input.server, String(input.serverPort)], { OSTRA_BOX_SUBNET_POOL: pool });
      expect(badPool.code, pool).toBe(64);
      expect(badPool.log, pool).toBe("");
    }
  }, 120_000);
});
