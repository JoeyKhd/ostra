import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { AddressResolver } from "@ostra/adapter-sdk";
import { startFakeOciRegistry } from "@ostra/adapter-sdk/testing/net";
import type { FakeOciRegistry } from "@ostra/adapter-sdk/testing/net";
import type { RegistryProbeInput } from "@ostra/domain";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createRegistryProbe } from "./probe.ts";

// The pre-launch security review's M-4: the registry's check is an organization admin's address,
// so core's calls to it, to the token service its `401` names and to the upload address its `202`
// hands back are refused at a private, loopback, link-local or metadata address unless
// OSTRA_REGISTRY_PRIVATE_HOSTS lists the host, and never reach a host the registry named off its
// own origin over plain http. Nothing is requested where a call is refused.

type Listening = { readonly server: Server; readonly port: number; readonly seen: string[] };

const listen = async (handle: (request: IncomingMessage, response: ServerResponse) => void): Promise<Listening> => {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method ?? ""} ${request.url ?? ""}`);
    request.resume();
    request.on("end", () => {
      handle(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, port: typeof address === "object" && address !== null ? (address satisfies AddressInfo).port : 0, seen };
};

const close = async ({ server }: Listening): Promise<void> => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
};

let registry: FakeOciRegistry;
/** A host nothing should reach: the internal service a hostile registry points core at. */
let canary: Listening;
const opened: Listening[] = [];

beforeAll(async () => {
  registry = await startFakeOciRegistry();
  canary = await listen((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ token: "canary" }));
  });
});

afterAll(async () => {
  await registry.close();
  await close(canary);
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map(close));
});

const credentials = (target: FakeOciRegistry): Pick<RegistryProbeInput, "push" | "pull"> => ({
  push: { username: target.push.username, token: target.push.password },
  pull: { username: target.pull.username, token: target.pull.password },
});

const input = (baseUrl: string, more: Partial<RegistryProbeInput> = {}): RegistryProbeInput => ({
  baseUrl,
  repository: "ostra/ostra-registry-check",
  manifestDigest: null,
  push: { username: "u", token: "t" },
  pull: { username: "u", token: "t" },
  ...more,
});

/** A registry that answers as `handle` says, listed (with its port) so core may call it; the canary isn't. */
const hostile = async (handle: (request: IncomingMessage, response: ServerResponse) => void): Promise<Listening> => {
  const listening = await listen(handle);
  opened.push(listening);
  return listening;
};

const canaryUrl = (scheme: "http" | "https", host = "127.0.0.1"): string => `${scheme}://${host}:${String(canary.port)}`;

describe("the registry's check on a private network (M-4)", () => {
  it("refuses a registry on loopback, a private address or the metadata service unless OSTRA_REGISTRY_PRIVATE_HOSTS lists it, calling nothing there", async () => {
    const before = registry.requests().length;
    const probe = createRegistryProbe({ timeoutMs: 5_000 });
    for (const baseUrl of [registry.url, `http://localhost:${registry.url.split(":").at(-1) ?? ""}`, "http://169.254.169.254", "http://10.0.0.5:5000", "http://[::1]:5000"]) {
      const result = await probe(input(baseUrl, credentials(registry)));
      expect(result.result, baseUrl).toBe("refused");
      expect(result.detail, baseUrl).toContain("OSTRA_REGISTRY_PRIVATE_HOSTS");
    }
    expect(registry.requests().length).toBe(before);
    expect(canary.seen).toEqual([]);

    // Listed, the same registry is checked as before.
    const listed = createRegistryProbe({ timeoutMs: 5_000, privateHosts: ["127.0.0.1"] });
    expect((await listed(input(registry.url, credentials(registry)))).result).toBe("push-and-pull");
    expect(registry.requests().length).toBeGreaterThan(before);
  });

  it("refuses a public-looking registry name that resolves to a private address", async () => {
    const lookups: string[] = [];
    const resolve: AddressResolver = (hostname) => {
      lookups.push(hostname);
      return Promise.resolve([{ address: "10.20.30.40", family: 4 }]);
    };
    const result = await createRegistryProbe({ timeoutMs: 5_000, resolve })(input("https://registry.example.com"));
    expect(result).toMatchObject({ result: "refused", status: null });
    expect(result.detail).toContain("registry.example.com is on a private");
    expect(lookups).toEqual(["registry.example.com"]);
  });

  it("never calls a token service named off the registry's origin over http, or one at a private address", async () => {
    for (const realm of [`${canaryUrl("http")}/token`, `${canaryUrl("https", "localhost")}/token`, "https://169.254.169.254/token", `${canaryUrl("https")}/token`]) {
      const target = await hostile((_request, response) => {
        response.writeHead(401, { "www-authenticate": `Bearer realm="${realm}",service="hostile"` }).end();
      });
      const result = await createRegistryProbe({ timeoutMs: 5_000, privateHosts: [`127.0.0.1:${String(target.port)}`] })(input(`http://127.0.0.1:${String(target.port)}`));
      expect(result.result, realm).toBe("refused");
      expect(result.detail, realm).toMatch(/neither the registry's own address nor https|token service at .* is on a private/);
      // The registry itself was asked for /v2/ only: no credential went anywhere.
      expect(target.seen, realm).toEqual(["GET /v2/"]);
    }
    expect(canary.seen).toEqual([]);
  });

  it("cancels an upload only on the registry's own origin, never at an address it points elsewhere", async () => {
    for (const [location, cancelled] of [
      [`${canaryUrl("http")}/v2/ostra/ostra-registry-check/blobs/uploads/1`, false],
      [`${canaryUrl("https", "127.0.0.1")}/v2/ostra/ostra-registry-check/blobs/uploads/1`, false],
      ["https://169.254.169.254/latest/meta-data/", false],
      ["/v2/ostra/ostra-registry-check/blobs/uploads/1", true],
    ] as const) {
      const target = await hostile((request, response) => {
        if (request.method === "POST") {
          response.writeHead(202, { location }).end();
          return;
        }
        response.writeHead(request.url === "/v2/" ? 200 : 404).end();
      });
      const result = await createRegistryProbe({ timeoutMs: 5_000, privateHosts: [`127.0.0.1:${String(target.port)}`] })(input(`http://127.0.0.1:${String(target.port)}`));
      expect(result.result, location).toBe("push-and-pull");
      expect(target.seen.some((line) => line.startsWith("DELETE ")), location).toBe(cancelled);
    }
    expect(canary.seen).toEqual([]);
  });
});
