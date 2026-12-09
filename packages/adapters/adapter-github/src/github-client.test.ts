import { readFile } from "node:fs/promises";

import { createPlumbing, ok } from "@ostra/adapter-sdk";
import type { AdapterContext, RateBudgetStore, RepoAccess } from "@ostra/adapter-sdk";
import { memoryAdapterContext, memoryRateBudgetStore } from "@ostra/adapter-sdk/testing";
import { repoFullNameSchema } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { createFakeGitHub } from "./fake-github.ts";
import type { FakeGitHub } from "./fake-github.ts";
import { GitHubAdapter } from "./github-adapter.ts";
import { createGitHubAppClient, installationBudgetKey } from "./github-client.ts";

// Ticket 03 (F-154, ADR 0076): the App's client, moved out of `GitHubAdapter` so the GitHub Issues
// adapter composes the same one. Its tokens and its rate budget, through the fake GitHub.

/** A rate budget store that also keeps the keys written to it. */
const keyedStore = (): RateBudgetStore & { readonly keys: ReadonlySet<string> } => {
  const inner = memoryRateBudgetStore();
  const keys = new Set<string>();
  return {
    keys,
    get: inner.get,
    set: async (key, budget) => {
      keys.add(key);
      await inner.set(key, budget);
    },
  };
};

describe("the GitHub App's client", () => {
  let fake: FakeGitHub;
  let access: RepoAccess;
  let otherRepo: RepoAccess;

  beforeAll(async () => {
    fake = await createFakeGitHub({
      repos: [
        { id: 1001, owner: "fake-org", name: "test1", defaultBranch: "main", files: { "README.md": "one\n" }, branches: ["main"] },
        { id: 1002, owner: "fake-org", name: "test2", defaultBranch: "main", files: { "README.md": "two\n" }, branches: ["main"] },
      ],
    });
    const app = { appId: fake.appId, privateKey: fake.privateKey };
    access = { app, installationId: fake.installationId, repo: repoFullNameSchema.parse("fake-org/test1") };
    otherRepo = { ...access, repo: repoFullNameSchema.parse("fake-org/test2") };
  });
  afterAll(async () => {
    await fake.close();
  });

  it("F-154/c1: two clients on one installation record one budget key, and what one spends holds the other back", async () => {
    const store = keyedStore();
    const context: AdapterContext = { ...memoryAdapterContext(), rateBudgets: store };
    // The code host, and a client as the GitHub Issues adapter composes it: two adapters' plumbing on one context.
    const codeHost = new GitHubAdapter({ apiUrl: fake.apiUrl, webUrl: fake.webUrl }, context);
    const trackerPlumbing = createPlumbing(context, { kind: "tracker", name: "github-issues" });
    const tracker = createGitHubAppClient({ apiUrl: fake.apiUrl, userAgent: "ostra-test", plumbing: () => trackerPlumbing });
    const key = installationBudgetKey(fake.appId, fake.installationId);
    const readRepo = (): ReturnType<typeof tracker.guarded<string>> =>
      tracker.guarded("reading a repo", key, async () => {
        const octokit = await tracker.asRepo(otherRepo, { metadata: "read" });
        const response = await octokit.request("GET /repos/{owner}/{repo}", { owner: "fake-org", repo: "test2" });
        return ok(z.looseObject({ default_branch: z.string() }).parse(response.data).default_branch);
      });

    expect(await codeHost.getDefaultBranch(access)).toEqual({ ok: true, value: "main" });
    expect(await readRepo()).toEqual({ ok: true, value: "main" });
    expect([...store.keys]).toEqual([key]);
    expect(await store.get(key)).toMatchObject({ remaining: 4990, limit: 5000 });

    // The installation's limit used up, as either side saw it: neither asks GitHub until it resets.
    await store.set(key, { remaining: 0, limit: 5000, resetAt: context.clock.now() + 60_000 });
    const before = fake.requests.length;
    expect(await readRepo()).toMatchObject({ ok: false, error: { code: "rate-limited", retryAfterMs: 60_000 } });
    expect(await codeHost.getDefaultBranch(access)).toMatchObject({ ok: false, error: { code: "rate-limited", retryAfterMs: 60_000 } });
    expect(fake.requests.length).toBe(before);
  });

  it("F-154/c1: a token minted for a repo and permissions is never handed out for another repo or wider permissions", async () => {
    const context = memoryAdapterContext();
    const plumbing = createPlumbing(context, { kind: "tracker", name: "github-issues" });
    const client = createGitHubAppClient({ apiUrl: fake.apiUrl, userAgent: "ostra-test", plumbing: () => plumbing });
    const narrow = { contents: "read", metadata: "read" } as const;

    const first = await client.mint(access, narrow, false);
    expect(fake.tokens.get(first.token)).toMatchObject({ repos: ["test1"], permissions: narrow });
    // The same repo and permissions: the cached token.
    expect((await client.mint(access, narrow, false)).token).toBe(first.token);

    // Another repo: its own token, which reads only that repo.
    const other = await client.mint(otherRepo, narrow, false);
    expect(other.token).not.toBe(first.token);
    expect(fake.tokens.get(other.token)).toMatchObject({ repos: ["test2"], permissions: narrow });

    // Wider permissions: a new token; the narrow one is still what the narrow ask gets.
    const wider = await client.mint(access, { contents: "write", metadata: "read" }, false);
    expect(wider.token).not.toBe(first.token);
    expect(fake.tokens.get(wider.token)).toMatchObject({ repos: ["test1"], permissions: { contents: "write", metadata: "read" } });
    expect((await client.mint(access, narrow, false)).token).toBe(first.token);

    // A client made for one repo can't read another of the installation's.
    const octokit = await client.asRepo(access, narrow);
    await expect(octokit.request("GET /repos/{owner}/{repo}", { owner: "fake-org", repo: "test2" })).rejects.toMatchObject({ status: 404 });

    // Near its expiry, the token is minted again.
    const expiresAt = fake.tokens.get(first.token)?.expiresAt ?? 0;
    context.clock.set(expiresAt - 60_000);
    const refreshed = await client.mint(access, narrow, false);
    expect(refreshed.token).not.toBe(first.token);
    expect(fake.tokens.get(refreshed.token)).toMatchObject({ repos: ["test1"], permissions: narrow });
  });

  it("F-154/c9: adapter-github gains no dependency for the GitHub Issues adapter", async () => {
    const manifest = z
      .looseObject({ dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")));
    expect(Object.keys(manifest.dependencies).sort()).toEqual(["@octokit/auth-app", "@octokit/rest", "@ostra/adapter-sdk", "@ostra/protocol", "zod"]);
  });
});
