import { describe, expect, it } from "vitest";

import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("keeps a same-site path", () => {
    expect(safeNext("/organization/models")).toBe("/organization/models");
    expect(safeNext("/tasks/1?tab=log")).toBe("/tasks/1?tab=log");
    expect(safeNext("/tasks/1?tab=log#turn-3")).toBe("/tasks/1?tab=log#turn-3");
    expect(safeNext("/")).toBe("/");
  });

  it("sends anything else Home", () => {
    expect(safeNext(null)).toBe("/");
    expect(safeNext("")).toBe("/");
    expect(safeNext("tasks/1")).toBe("/");
    expect(safeNext("https://example.com")).toBe("/");
    expect(safeNext("//example.com")).toBe("/");
    expect(safeNext(String.raw`/\example.com`)).toBe("/");
  });

  // The security review's L-3: `?next=/%09/evil.example` arrives decoded as `/\t/evil.example`, and
  // the URL parser drops the tab, which leaves `//evil.example`: another host.
  it("refuses a path a URL parser reads as another host: control characters, backslashes and dot segments", () => {
    expect(new URL("/\t/evil.example", "https://ostra.acme.dev/sign-in").host).toBe("evil.example");
    for (const next of [
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/\u0000/evil.example",
      "/\u007f/evil.example",
      "/\\evil.example",
      "/\\/evil.example",
      "//evil.example",
      "/./evil.example/..//evil.example",
      "/.//evil.example",
      "/a/..//evil.example",
    ]) {
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
    }
  });

  it("keeps an encoded slash as part of the panel's own path, never as another host", () => {
    expect(safeNext("/%2F/evil.example")).toBe("/%2F/evil.example");
    expect(safeNext("/%2F%2Fevil.example")).toBe("/%2F%2Fevil.example");
    expect(safeNext("/%09/evil.example")).toBe("/%09/evil.example");
  });

  it("returns the resolved path, so dot segments can't climb out of it", () => {
    expect(safeNext("/tasks/../organization/models")).toBe("/organization/models");
  });
});
