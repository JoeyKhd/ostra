import { METADATA_ADDRESS } from "@ostra/adapter-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDockerBoxes } from "./boxes.ts";
import { DEFAULT_BUILD_SUBNET } from "./egress.ts";
import { CHECK_PORT, egressCheckPlan, engineVersionHolds, MIN_ENGINE_VERSION } from "./egress-check.ts";
import { createEngine } from "./engine.ts";
import { startFakeEngine } from "./testing/fake-engine.ts";
import type { FakeContainer, FakeEngine } from "./testing/fake-engine.ts";

// The docker runner's start check (F-116; the pre-launch security review's box F3 and F7), against
// the fake Engine API: the probe containers it makes, where they stand, what each probe connects to,
// and how their answers read. The probes from a real Linux host are the launch gate's Proof run.

const images = { base: "ghcr.io/ostra/base:0.0.0", runner: "ghcr.io/ostra/runner:0.0.0" };

let engine: FakeEngine;

beforeEach(async () => {
  engine = await startFakeEngine();
  // Docker's default bridge, which every Engine has: where a snapshot build's steps run.
  engine.networks.set("bridge", { Name: "bridge", Driver: "bridge", IPAM: { Config: [{ Subnet: DEFAULT_BUILD_SUBNET }] } });
});

afterEach(async () => {
  await engine.close();
});

type Probed = { readonly network: string; readonly user: string; readonly host: string; readonly port: string };

/** Answers each probe as `answer` says for its network and address, and keeps what was probed from where. */
const answerProbes = (answer: (probe: Probed) => string): Probed[] => {
  const probed: Probed[] = [];
  engine.exec = (container: FakeContainer, cmd: readonly string[]) => {
    const hostConfig: unknown = container.body["HostConfig"];
    const network: unknown = Reflect.get(Object(hostConfig), "NetworkMode");
    const user: unknown = container.body["User"];
    // `node -e <script> <host> <port> <timeout>`.
    const probe = { network: String(network), user: String(user), host: cmd[3] ?? "", port: cmd[4] ?? "" };
    probed.push(probe);
    return { exitCode: 0, output: `${answer(probe)}\n` };
  };
  return probed;
};

const refused = JSON.stringify({ kind: "error", code: "EHOSTUNREACH" });

const boxesOn = () => createDockerBoxes(createEngine(engine.address), { images, subnetPool: "10.89.0.0/16" });

describe("the docker runner's start check", () => {
  it("F-116/c2: probes the host and the metadata address from a box network, the egress network and the default bridge, and passes only when the host rules refuse every one (security review F3)", async () => {
    const probed = answerProbes(() => refused);

    expect(await boxesOn().checkHost({ serverPort: 8787, allow: [] })).toEqual({ ok: true });

    // The egress network got Docker's next default subnet, the bridge holding the first.
    const egressConfig: unknown = Reflect.get(Object(engine.networks.get("ostra-egress")?.["IPAM"]), "Config");
    const egressSubnet: unknown = Reflect.get(Object(Array.isArray(egressConfig) ? egressConfig[0] : undefined), "Subnet");
    expect(egressSubnet).toBe("172.18.0.0/16");
    const boxNetwork = probed.find((probe) => probe.network.startsWith("ostra-egress-check-"))?.network ?? "";
    expect(probed.map(({ network, host, port }) => ({ network: network === boxNetwork ? "box" : network, host, port }))).toEqual([
      // The box network, a /24 of the pool as a box's: its gateway is the host itself.
      { network: "box", host: "10.89.0.1", port: String(CHECK_PORT) },
      { network: "ostra-egress", host: "172.18.0.1", port: String(CHECK_PORT) },
      { network: "ostra-egress", host: METADATA_ADDRESS, port: "80" },
      { network: "bridge", host: "172.17.0.1", port: String(CHECK_PORT) },
      { network: "bridge", host: METADATA_ADDRESS, port: "80" },
    ]);
    // As the agent's user, never root.
    expect(new Set(probed.map((probe) => probe.user))).toEqual(new Set(["1000:1000"]));
    // The box network was made as a box's is, internal, on its own bridge, and it and every probe container are gone.
    const made = engine.calls.filter((call) => call.startsWith("POST") && call.includes("/networks/create"));
    expect(made.length).toBe(2);
    expect(engine.networks.has(boxNetwork)).toBe(false);
    expect(engine.containers.size).toBe(0);
  });

  it("F-116/c2: fails where the host answers a box (the rules missing), and names what can't be told (security review F3)", async () => {
    // A host without the rules: its closed port answers, and the metadata address times out.
    answerProbes((probe) => (probe.host === METADATA_ADDRESS ? JSON.stringify({ kind: "timeout" }) : JSON.stringify({ kind: "error", code: "ECONNREFUSED" })));

    const check = await boxesOn().checkHost({ serverPort: 8787, allow: [] });

    expect(check.ok).toBe(false);
    const problems = check.ok ? [] : check.problems;
    expect(problems).toContainEqual(expect.stringContaining("a box reached the host from a box network (10.89.0.1:9"));
    expect(problems).toContainEqual(expect.stringContaining("a box reached the host from Docker's default bridge (snapshot builds) (172.17.0.1:9"));
    expect(problems).toContainEqual(expect.stringContaining(`can't tell whether a box reaches the metadata address from the egress network (${METADATA_ADDRESS}:80)`));
    // What the script needs first, which Docker picked when the runner made the network.
    expect(problems.at(-1)).toBe("The egress network ostra-egress is 172.18.0.0/16: the subnet deploy/egress-baseline.sh takes first.");
    expect(engine.containers.size).toBe(0);
  });

  it("F-116/c2: fails when a probe container can't be made, rather than passing unchecked (security review F3)", async () => {
    answerProbes(() => refused);
    engine.failNext.set("container", 404);

    const check = await boxesOn().checkHost({ serverPort: 8787, allow: [] });

    expect(check).toEqual({ ok: false, problems: [expect.stringContaining("The egress check couldn't run: the egress check's probe container didn't start")] });
  });

  it("F-116/c2: an Engine older than 25.0.4, whose internal networks' DNS reaches out (CVE-2024-29018), fails the start check (security review F7)", async () => {
    answerProbes(() => refused);
    engine.info.version = "25.0.3";

    const check = await boxesOn().checkHost({ serverPort: 8787, allow: [] });

    expect(check).toEqual({ ok: false, problems: [`The Docker Engine is 25.0.3: a box needs ${MIN_ENGINE_VERSION} or later, where an internal network's DNS can't reach out (CVE-2024-29018).`] });
    for (const [version, holds] of [
      ["25.0.4", true],
      ["25.0.13", true],
      ["26.0.0", true],
      ["27.5.1", true],
      ["28.0.0-rc.1", true],
      ["25.0.3", false],
      ["24.0.9", false],
      // Patched, but a line long out of support: the floor is one version.
      ["23.0.11", false],
      ["20.10.24", false],
      ["4.9.3", false],
      ["dev", false],
    ] as const) {
      expect([version, engineVersionHolds(version)]).toEqual([version, holds]);
    }
  });

  it("F-116/c2: on an Engine without Docker's default bridge, probes the box and egress networks only", async () => {
    engine.networks.delete("bridge");
    const probed = answerProbes(() => refused);

    expect(await boxesOn().checkHost({ serverPort: 8787, allow: [] })).toEqual({ ok: true });
    expect(probed.filter((probe) => probe.network === "bridge")).toEqual([]);
    expect(probed.length).toBe(3);
  });

  it("F-116/c2: never probes the server's own port, nor an address OSTRA_EGRESS_ALLOW opens", () => {
    const gateways = { box: "10.89.0.1", egress: "172.18.0.1", build: "172.17.0.1" };
    expect(new Set(egressCheckPlan({ gateways, serverPort: CHECK_PORT, allow: [] }).filter((probe) => probe.id.endsWith("gateway")).map((probe) => probe.target.port))).toEqual(new Set([CHECK_PORT + 1]));
    expect(egressCheckPlan({ gateways, serverPort: 8787, allow: ["169.254.0.0/16", "172.18.0.1"] }).map((probe) => probe.id)).toEqual(["box gateway", "build gateway"]);
  });
});
