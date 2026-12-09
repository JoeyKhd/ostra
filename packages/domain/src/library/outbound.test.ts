import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createGuardedFetch } from "@ostra/adapter-sdk";
import type { AddressResolver } from "@ostra/adapter-sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { callOut, outboundFailureWords } from "./outbound.ts";

// The pre-launch security review's L-7: the library's calls out go through the server's guarded
// fetch, so a source an admin names at a private, loopback, link-local or metadata address is
// refused before any request, unless OSTRA_LIBRARY_PRIVATE_HOSTS lists its host, and the admin
// reads why.

let server: Server;
let port = 0;
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push(`${request.method ?? ""} ${request.url ?? ""}`);
    if (request.url === "/moved") {
      response.writeHead(302, { location: "/index.json" }).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ skills: [] }));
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
});

const SETTING = "OSTRA_LIBRARY_PRIVATE_HOSTS";
const request = () => ({ maxBytes: 64 * 1024, signal: AbortSignal.timeout(5_000), followRedirects: true });

describe("the library's calls out on a private network (L-7)", () => {
  it("refuses a source on loopback, a private address or the metadata service before any request, and says why", async () => {
    const deps = { fetch: createGuardedFetch({ privateHosts: [], setting: SETTING }), serverVersion: "1.0.0" };
    for (const url of [`http://127.0.0.1:${String(port)}/index.json`, `http://localhost:${String(port)}/index.json`, "http://169.254.169.254/latest/meta-data/", "https://10.0.0.8/mcp"]) {
      const answer = await callOut(deps, url, request());
      expect(answer, url).toEqual({ ok: false, failure: { kind: "unavailable", reason: "private-address" } });
      if (!answer.ok) {
        expect(outboundFailureWords("The site's skills index", answer.failure)).toContain(SETTING);
      }
    }
    expect(seen).toEqual([]);
  });

  it("refuses a public-looking source whose name resolves to a private address", async () => {
    const resolve: AddressResolver = () => Promise.resolve([{ address: "192.168.7.7", family: 4 }]);
    const deps = { fetch: createGuardedFetch({ privateHosts: [], setting: SETTING, resolve }), serverVersion: "1.0.0" };
    expect(await callOut(deps, "https://mcp.example.com/mcp", request())).toEqual({ ok: false, failure: { kind: "unavailable", reason: "private-address" } });
  });

  it("calls a listed internal source, and follows its same-origin redirect through the same guard", async () => {
    const deps = { fetch: createGuardedFetch({ privateHosts: ["127.0.0.1"], setting: SETTING }), serverVersion: "1.0.0" };
    const answer = await callOut(deps, `http://127.0.0.1:${String(port)}/moved`, request());
    expect(answer.ok && answer.answer.status).toBe(200);
    expect(seen).toEqual(["GET /moved", "GET /index.json"]);
  });
});
