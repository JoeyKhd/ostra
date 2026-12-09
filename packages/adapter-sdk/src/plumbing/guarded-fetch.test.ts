import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AddressResolver } from "./endpoint-guard.ts";
import { createGuardedFetch, fetchPinned, hostListed, isPrivateAddressRefusal, PRIVATE_HOST_PATTERN } from "./guarded-fetch.ts";

// The guarded fetch the registry's check and the library's calls out go through (M-4, L-7 of the
// pre-launch security review): a private address is refused before any connection, a listed host
// is called as it is, and a vetted call connects to the address it vetted.

type Seen = { readonly method: string; readonly path: string; readonly host: string; readonly body: string };

let server: Server;
let port = 0;
const seen: Seen[] = [];
let answer: (request: IncomingMessage, response: ServerResponse) => void = (_request, response) => {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
};

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    request.on("end", () => {
      seen.push({ method: request.method ?? "", path: request.url ?? "", host: request.headers.host ?? "", body });
      answer(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  port = typeof address === "object" && address !== null ? (address satisfies AddressInfo).port : 0;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
});

beforeEach(() => {
  seen.length = 0;
  answer = (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
  };
});

const SETTING = "OSTRA_TEST_PRIVATE_HOSTS";

const rejection = async (call: Promise<Response>): Promise<unknown> => {
  try {
    await call;
  } catch (error) {
    return error;
  }
  throw new Error("the call was answered");
};

describe("the guarded fetch", () => {
  it("refuses a loopback, private, link-local and metadata address before it connects, naming the setting", async () => {
    const guarded = createGuardedFetch({ privateHosts: [], setting: SETTING });
    for (const url of [
      `http://127.0.0.1:${String(port)}/v2/`,
      `http://localhost:${String(port)}/v2/`,
      `http://[::1]:${String(port)}/v2/`,
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5:5000/v2/",
      "http://100.64.0.1/",
      "http://[::ffff:127.0.0.1]/",
      "http://[64:ff9b::7f00:1]/",
      "http://metadata.google.internal/computeMetadata/v1/",
    ]) {
      const error = await rejection(guarded(url));
      expect(isPrivateAddressRefusal(error), url).toBe(true);
      expect(error instanceof Error ? error.message : "", url).toContain(`naming it in ${SETTING}`);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a public-looking name that resolves to a private address, and asks DNS again on every call", async () => {
    let lookups = 0;
    const resolve: AddressResolver = () => {
      lookups += 1;
      return Promise.resolve([{ address: "10.1.2.3", family: 4 }]);
    };
    const guarded = createGuardedFetch({ privateHosts: [], setting: SETTING, resolve });
    expect(isPrivateAddressRefusal(await rejection(guarded("https://registry.example.com/v2/")))).toBe(true);
    // A redirect's next hop is another call: vetted again, never trusted from the first lookup.
    expect(isPrivateAddressRefusal(await rejection(guarded("https://registry.example.com/v2/other")))).toBe(true);
    expect(lookups).toBe(2);
  });

  it("vets a public address and connects to it, not to a second lookup's answer", async () => {
    // 192.0.2.1 is TEST-NET-1: public-looking, and nothing answers there.
    const resolve: AddressResolver = () => Promise.resolve([{ address: "192.0.2.1", family: 4 }]);
    const guarded = createGuardedFetch({ privateHosts: [], setting: SETTING, resolve });
    const error = await rejection(guarded("http://registry.example.com/v2/", { signal: AbortSignal.timeout(300) }));
    expect(isPrivateAddressRefusal(error)).toBe(false);
    expect(seen).toEqual([]);
  });

  it("calls a listed host as it is: by name, by name and port, or every host with *", async () => {
    for (const privateHosts of [["127.0.0.1"], [`127.0.0.1:${String(port)}`], ["*"]]) {
      const guarded = createGuardedFetch({ privateHosts, setting: SETTING });
      const response = await guarded(`http://127.0.0.1:${String(port)}/v2/`);
      expect(response.status, privateHosts.join(",")).toBe(200);
    }
    expect(seen).toHaveLength(3);
    // Another port of a host listed with its port is still refused.
    const other = createGuardedFetch({ privateHosts: ["127.0.0.1:1"], setting: SETTING });
    expect(isPrivateAddressRefusal(await rejection(other(`http://127.0.0.1:${String(port)}/v2/`)))).toBe(true);
    expect(seen).toHaveLength(3);
  });

  it("matches a list's entries by host name or address, with the URL's port or its scheme's", () => {
    expect(hostListed(new URL("https://Harbor.Corp.Example./v2/"), ["harbor.corp.example"])).toBe(true);
    expect(hostListed(new URL("https://harbor.corp.example/v2/"), ["harbor.corp.example:443"])).toBe(true);
    expect(hostListed(new URL("http://harbor.corp.example/v2/"), ["harbor.corp.example:443"])).toBe(false);
    expect(hostListed(new URL("http://[::1]:5000/v2/"), ["[::1]"])).toBe(true);
    expect(hostListed(new URL("http://[::1]:5000/v2/"), ["[::1]:5000"])).toBe(true);
    expect(hostListed(new URL("http://[::1]:5001/v2/"), ["[::1]:5000"])).toBe(false);
    expect(hostListed(new URL("https://evil.example/v2/"), ["harbor.corp.example"])).toBe(false);
    expect(hostListed(new URL("https://harbor.corp.example.evil.example/"), ["harbor.corp.example"])).toBe(false);
    for (const entry of ["*", "registry", "harbor.corp.example", "harbor.corp.example:5000", "10.0.0.5", "10.0.0.5:5000", "[fd00::1]", "[fd00::1]:5000"]) {
      expect(PRIVATE_HOST_PATTERN.test(entry), entry).toBe(true);
    }
    for (const entry of ["*.corp.example", "http://harbor", "harbor/v2", "", "-x", "fd00::1"]) {
      expect(PRIVATE_HOST_PATTERN.test(entry), entry).toBe(false);
    }
  });
});

describe("a call pinned to the address the guard vetted", () => {
  it("connects to that address, keeping the URL's host name, path, method, headers and body", async () => {
    answer = (_request, response) => {
      response.writeHead(201, { "content-type": "text/plain", "x-answer": "yes" }).end("made");
    };
    // The name doesn't resolve anywhere: the request arrives only because the socket is pinned.
    const response = await fetchPinned(new URL(`http://registry.example.test:${String(port)}/v2/blobs/uploads/?mount=a`), { address: "127.0.0.1", family: 4 }, {
      method: "POST",
      headers: new Headers({ authorization: "Bearer t" }),
      body: Buffer.from("hello"),
      signal: null,
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-answer")).toBe("yes");
    expect(await response.text()).toBe("made");
    expect(seen).toEqual([{ method: "POST", path: "/v2/blobs/uploads/?mount=a", host: `registry.example.test:${String(port)}`, body: "hello" }]);
  });

  it("gives a redirect back as it is, and follows nothing", async () => {
    answer = (_request, response) => {
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
    };
    const response = await fetchPinned(new URL(`http://registry.example.test:${String(port)}/v2/`), { address: "127.0.0.1", family: 4 }, { method: "GET", headers: new Headers(), body: null, signal: null });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://169.254.169.254/latest/meta-data/");
    expect(seen).toHaveLength(1);
  });

  it("ends with the signal's reason when the deadline passes", async () => {
    answer = () => {
      // Never answers.
    };
    const error = await rejection(
      fetchPinned(new URL(`http://registry.example.test:${String(port)}/v2/`), { address: "127.0.0.1", family: 4 }, { method: "GET", headers: new Headers(), body: null, signal: AbortSignal.timeout(100) }),
    );
    expect(error instanceof Error || error instanceof DOMException ? error.name : "").toBe("TimeoutError");
  });
});
