import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handleAuthRequest } from "../auth/http.ts";
import { createBareHarness } from "../testing/index.ts";
import type { BareHarness } from "../testing/index.ts";
import { handleTrpcRequest } from "../trpc/http.ts";
import { bodyCaps } from "./capped-body.ts";
import { handleCliRequest } from "./cli-http.ts";

// The security review's L-4: the panel's routes that read a body before anyone is known refuse one
// over its cap, and stop reading a body sent without a length once it's past the cap.

const panel = "http://localhost:3000";
const MiB = 1024 * 1024;

let harness: BareHarness;

beforeAll(async () => {
  harness = await createBareHarness();
});

afterAll(async () => {
  await harness.dispose();
});

/** A body that never ends, in 1 MiB chunks, sent with no length; `pulled` says how much was read. */
const endless = (): { readonly body: ReadableStream<Uint8Array>; readonly pulled: () => number } => {
  let pulled = 0;
  const chunk = new Uint8Array(MiB).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      pulled += chunk.length;
      controller.enqueue(chunk);
    },
  });
  return { body, pulled: () => pulled };
};

const post = (path: string, body: ReadableStream<Uint8Array> | string, headers: Record<string, string> = {}): Request =>
  new Request(`${panel}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, duplex: "half" });

describe("a body over its cap", () => {
  it("is refused on tRPC's public procedures, read no further than the cap (L-4)", async () => {
    const sent = endless();
    const refused = await handleTrpcRequest(harness.deps, post("/api/trpc/previews.link.open", sent.body));
    expect(refused.status).toBe(413);
    expect(sent.pulled()).toBeLessThanOrEqual(bodyCaps.trpc + 2 * MiB);
    // A declared length over the cap: refused before a byte is read.
    const declared = await handleTrpcRequest(harness.deps, post("/api/trpc/previews.link.open", "{}", { "content-length": String(bodyCaps.trpc + 1) }));
    expect(declared.status).toBe(413);
    // Under the cap, the procedure runs and answers for itself.
    const small = await handleTrpcRequest(harness.deps, post("/api/trpc/previews.link.open", JSON.stringify({ token: "nothing" })));
    expect(small.status).not.toBe(413);
  });

  it("is refused on better-auth's routes and the CLI's device routes, before anyone signs in (L-4)", async () => {
    const auth = endless();
    expect((await handleAuthRequest(harness.deps, post("/api/auth/sign-in/username", auth.body))).status).toBe(413);
    expect(auth.pulled()).toBeLessThanOrEqual(bodyCaps.auth + MiB);
    const cli = endless();
    const device = await handleCliRequest(harness.deps, post("/api/cli/v1/device", cli.body));
    expect(device.status).toBe(413);
    expect(cli.pulled()).toBeLessThanOrEqual(bodyCaps.cli + MiB);
    // A real start still works.
    const started = await handleCliRequest(harness.deps, post("/api/cli/v1/device", JSON.stringify({ name: "laptop", version: "1.0.0" })));
    expect(started.status).toBe(200);
  });

  it("a tRPC batch of more calls than the panel's client sends is refused (L-4)", async () => {
    const paths = Array.from({ length: 101 }, () => "previews.link.open").join(",");
    const input = JSON.stringify(Object.fromEntries(Array.from({ length: 101 }, (_, index) => [String(index), { token: "nothing" }])));
    const refused = await handleTrpcRequest(harness.deps, post(`/api/trpc/${paths}?batch=1`, input));
    expect(refused.status).toBe(400);
  });
});
