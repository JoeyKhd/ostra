import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "../auth/create-auth.ts";
import { handleAuthRequest } from "../auth/http.ts";
import { createBareHarness } from "../testing/index.ts";
import type { BareHarness } from "../testing/index.ts";
import {
  AUTH_CLIENT_IP_HEADER,
  CLIENT_ADDRESS_HEADER,
  clientAddressFrom,
  clientAddressOf,
  installClientAddressStamp,
  stampOf,
  stampRequest,
  trustedProxiesOf,
  UNKNOWN_CLIENT,
  withAuthClientIp,
} from "./client-address.ts";

// The security review's M-2: the panel's rate limits, sign-in's included, count a client by the
// address its connection came from, or by a listed proxy's word for it, and never by a header the
// client wrote.

describe("the client's address", () => {
  it("is the connection's own, whatever X-Forwarded-For says, when no proxy is listed", () => {
    const none = trustedProxiesOf([]);
    expect(clientAddressFrom("203.0.113.9", "198.51.100.1", none)).toBe("203.0.113.9");
    expect(clientAddressFrom("::ffff:203.0.113.9", undefined, none)).toBe("203.0.113.9");
    expect(clientAddressFrom("2001:DB8::1", "198.51.100.1", none)).toBe("2001:db8::1");
    expect(clientAddressFrom(undefined, "198.51.100.1", none)).toBeNull();
  });

  it("is a listed proxy's word for it: the nearest X-Forwarded-For hop that isn't a listed proxy", () => {
    const proxies = trustedProxiesOf(["10.0.0.0/8", "192.0.2.7"]);
    // A client's own value comes first; the proxy appends what it saw.
    expect(clientAddressFrom("10.1.2.3", "198.51.100.1, 203.0.113.9", proxies)).toBe("203.0.113.9");
    // Two listed proxies in a row.
    expect(clientAddressFrom("10.1.2.3", "198.51.100.1, 203.0.113.9, 192.0.2.7", proxies)).toBe("203.0.113.9");
    // A hop that isn't an address ends the walk at the last one believed.
    expect(clientAddressFrom("10.1.2.3", "203.0.113.9, nonsense, 192.0.2.7", proxies)).toBe("192.0.2.7");
    // A listed proxy that forwards nothing is the client.
    expect(clientAddressFrom("10.1.2.3", undefined, proxies)).toBe("10.1.2.3");
    // A connection from anywhere else isn't believed.
    expect(clientAddressFrom("198.51.100.5", "203.0.113.9", proxies)).toBe("198.51.100.5");
  });

  it("is read from this process's stamp only: one a client wrote counts as no address", () => {
    installClientAddressStamp([]);
    const headers: Record<string, string | string[] | undefined> = { "x-forwarded-for": "198.51.100.1", [CLIENT_ADDRESS_HEADER]: "forged 198.51.100.2" };
    stampRequest({ headers, socket: { remoteAddress: "203.0.113.9" } });
    expect(clientAddressOf(new Headers({ [CLIENT_ADDRESS_HEADER]: String(headers[CLIENT_ADDRESS_HEADER]) }))).toBe("203.0.113.9");
    expect(clientAddressOf(new Headers({ [CLIENT_ADDRESS_HEADER]: "forged 198.51.100.2" }))).toBe(UNKNOWN_CLIENT);
    expect(clientAddressOf(new Headers({ "x-forwarded-for": "198.51.100.1" }))).toBe(UNKNOWN_CLIENT);
    // better-auth reads the stamped address, and never one the client sent under its header.
    const forAuth = withAuthClientIp(new Request("http://localhost:3000/api/auth/ok", { headers: { [AUTH_CLIENT_IP_HEADER]: "198.51.100.3", [CLIENT_ADDRESS_HEADER]: stampOf("203.0.113.9") } }));
    expect([forAuth.headers.get(AUTH_CLIENT_IP_HEADER), forAuth.headers.get(CLIENT_ADDRESS_HEADER)]).toEqual(["203.0.113.9", null]);
    const forgedForAuth = withAuthClientIp(new Request("http://localhost:3000/api/auth/ok", { headers: { [AUTH_CLIENT_IP_HEADER]: "198.51.100.3" } }));
    expect(forgedForAuth.headers.get(AUTH_CLIENT_IP_HEADER)).toBeNull();
  });
});

describe("sign-in's limit, through a real HTTP server", () => {
  let harness: BareHarness;
  let server: Server;
  let origin: string;

  /** The request as the panel's route handler gets it: the headers Node.js parsed, the stamp's included, and the body as a stream. */
  const toRequest = async (incoming: IncomingMessage): Promise<Request> => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      for (const one of Array.isArray(value) ? value : [value ?? ""]) {
        headers.append(name, one);
      }
    }
    return new Request(`http://localhost:3000${incoming.url ?? "/"}`, { method: incoming.method ?? "GET", headers, body: await text(incoming) });
  };

  beforeAll(async () => {
    harness = await createBareHarness();
    // The auth instance the panel runs in production: better-auth's limits on.
    const auth = createAuth({ db: harness.test.db, baseUrl: "http://localhost:3000", secret: randomBytes(32).toString("hex"), logLevel: "error", rateLimit: true });
    const deps = { auth, settings: harness.deps.settings, logger: harness.deps.logger };
    server = createServer((incoming, outgoing) => {
      void toRequest(incoming)
        .then((request) => handleAuthRequest(deps, request))
        .then(async (response) => {
          outgoing.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "text/plain" });
          outgoing.end(await response.text());
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address: AddressInfo | string | null = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("no port");
    }
    origin = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    installClientAddressStamp([]);
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    await harness.dispose();
  });

  const signIn = async (headers: Record<string, string>): Promise<number> => {
    const response = await fetch(`${origin}/api/auth/sign-in/username`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ username: "nobody", password: "not the password" }),
    });
    await response.arrayBuffer();
    return response.status;
  };

  it("F-002/c2: sign-in takes 3 tries in 10 seconds from one address, and a client's X-Forwarded-For opens no new window (M-2)", async () => {
    installClientAddressStamp([]);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      // A fresh X-Forwarded-For each time, and a forged stamp and better-auth header besides.
      statuses.push(
        await signIn({
          "x-forwarded-for": `198.51.100.${String(attempt + 1)}`,
          [CLIENT_ADDRESS_HEADER]: `forged 198.51.100.${String(attempt + 1)}`,
          [AUTH_CLIENT_IP_HEADER]: `198.51.100.${String(attempt + 1)}`,
        }),
      );
    }
    expect(statuses.slice(0, 3).every((status) => status === 401)).toBe(true);
    expect(statuses.slice(3)).toEqual([429, 429, 429]);
  });

  it("F-002/c2: behind a listed proxy, each client it forwards has a window of its own (OSTRA_TRUSTED_PROXIES)", async () => {
    // The test's connection comes from 127.0.0.1: listed, it's the proxy.
    installClientAddressStamp(["127.0.0.1"]);
    const fromClient = (address: string): Promise<number> => signIn({ "x-forwarded-for": `198.51.100.250, ${address}` });
    const first: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      first.push(await fromClient("203.0.113.20"));
    }
    expect(first).toEqual([401, 401, 401, 429]);
    // Another client behind the same proxy still signs in; the forged leading hop changes nothing.
    expect(await fromClient("203.0.113.21")).toBe(401);
  });
});
