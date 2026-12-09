import { memoryAdapterContext } from "@ostra/adapter-sdk/testing";
import { repoFullNameSchema } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFakeGitHub, manifestRefusal } from "./fake-github.ts";
import type { FakeAccount, FakeGitHub } from "./fake-github.ts";
import { GitHubAdapter } from "./github-adapter.ts";
import { appEvents, appPermissions, missingIssuesAccess, reviewLoopEvents } from "./manifest.ts";
import { readIssuesAccess } from "./issues/access.ts";

// Ticket 05 (F-154/c2, ADR 0076): the manifest asks for Issues write and the `issues` and
// `sub_issues` events, and an installation's access is read back, through the fake GitHub.

const STRANGER: FakeAccount = { login: "stranger-co", id: 9100, type: "Organization", installationId: 91 };

const manifestInput = {
  name: "ostra acme",
  homepageUrl: "https://ostra.acme.dev",
  webhookUrl: "https://ostra.acme.dev/hooks/github/abc",
  redirectUrl: "https://ostra.acme.dev/setup/github/callback",
  ownerLogin: "acme",
};

describe("an installation's Issues access", () => {
  let fake: FakeGitHub;
  let adapter: GitHubAdapter;
  let app: { readonly appId: string; readonly privateKey: string };

  const signed = (body: string): { readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly secret: string } => ({
    headers: { "x-github-event": "installation", "x-github-delivery": "delivery-installation", "x-hub-signature-256": fake.signWebhook(body) },
    body,
    secret: fake.webhookSecret,
  });

  /** What GitHub Issues lacks on an installation, read as the panel reads it: the installation, then the App. */
  const missing = async (installationId: string): Promise<readonly string[]> => {
    const installation = await adapter.readInstallationAccess(app, installationId);
    const read = await adapter.readApp(app);
    if (!installation.ok || !read.ok) throw new Error("the read-back failed");
    return missingIssuesAccess(installation.value, read.value);
  };

  beforeAll(async () => {
    fake = await createFakeGitHub({
      repos: [
        { id: 1001, owner: "fake-org", name: "test1", defaultBranch: "main", files: {}, branches: ["main"] },
        { id: 3001, owner: "stranger-co", name: "app", defaultBranch: "main", files: {}, branches: ["main"] },
      ],
      otherAccounts: [STRANGER],
    });
    adapter = new GitHubAdapter({ apiUrl: fake.apiUrl, webUrl: fake.webUrl }, memoryAdapterContext());
    app = { appId: fake.appId, privateKey: fake.privateKey };
  });
  afterAll(async () => {
    await fake.close();
  });

  it("F-154/c2: a fresh manifest asks for Issues write and the issues and sub_issues events, and GitHub's form takes it", () => {
    const { manifest } = adapter.appManifest(manifestInput);
    expect(manifest["default_permissions"]).toMatchObject({ issues: "write" });
    expect(manifest["default_events"]).toEqual(expect.arrayContaining(["issues", "sub_issues"]));
    expect(appPermissions.issues).toBe("write");
    expect(appEvents).toEqual(expect.arrayContaining(["issues", "sub_issues"]));
    expect(manifestRefusal(manifest)).toBeNull();
    // The form's check is real: the events without their permission, or a permission it doesn't list, are refused.
    expect(manifestRefusal({ ...manifest, default_permissions: { metadata: "read" }, default_events: ["issues"] })).toContain("issues");
    expect(manifestRefusal({ ...manifest, default_permissions: { email_addresses: "read" } })).toContain("email_addresses");
  });

  it("F-154/c2: the read-back answers an installation's permissions, events and account, as its owner approves Issues write", async () => {
    // An App made before milestone 13: Issues read, and neither event.
    const before = await adapter.readInstallationAccess(app, fake.installationId);
    expect(before).toMatchObject({
      ok: true,
      value: {
        installationId: fake.installationId,
        permissions: { issues: "read", contents: "write", metadata: "read" },
        account: { id: String(fake.orgId), login: fake.org, kind: "organization" },
        suspended: false,
      },
    });
    expect(before.ok && before.value.events).toEqual(["pull_request"]);
    expect(await missing(fake.installationId)).toEqual(["issues-write", "issues-event", "sub-issues-event"]);

    // The App's owner asks for more in its settings: the App has the events, the installation still Issues read.
    fake.requestIssuesWrite();
    expect(await missing(fake.installationId)).toEqual(["issues-write"]);

    // The installation's owner approves: GitHub says so with `installation.new_permissions_accepted`.
    const delivery = signed(fake.approvePermissions(Number(fake.installationId)));
    expect(adapter.verifyWebhook(delivery)).toBe(true);
    expect(adapter.parseWebhook(delivery)).toMatchObject({ ok: true, value: { kind: "installation", action: "new_permissions_accepted", installationId: fake.installationId } });
    const after = await adapter.readInstallationAccess(app, fake.installationId);
    expect(after).toMatchObject({ ok: true, value: { permissions: { issues: "write" } } });
    expect(after.ok ? after.value.events : []).toEqual(expect.arrayContaining(["issues", "sub_issues"]));
    expect(await missing(fake.installationId)).toEqual([]);
    // Another installation hasn't approved yet.
    expect(await missing(String(STRANGER.installationId))).toEqual(["issues-write"]);

    // The App's owner drops them again: it takes effect at once.
    fake.revokeIssuesWrite();
    expect(await missing(fake.installationId)).toEqual(["issues-write", "issues-event", "sub-issues-event"]);
  });

  it("F-154/c2: missingIssuesAccess answers each of the three gaps, and none when all are there", () => {
    const write = { permissions: { issues: "write", metadata: "read" } };
    const both = { events: ["pull_request", "issues", "sub_issues"] };
    expect(missingIssuesAccess(write, both)).toEqual([]);
    expect(missingIssuesAccess({ permissions: { issues: "read" } }, both)).toEqual(["issues-write"]);
    expect(missingIssuesAccess({ permissions: {} }, both)).toEqual(["issues-write"]);
    expect(missingIssuesAccess(write, { events: ["sub_issues"] })).toEqual(["issues-event"]);
    expect(missingIssuesAccess(write, { events: ["issues"] })).toEqual(["sub-issues-event"]);
    expect(missingIssuesAccess({ permissions: { issues: "read" } }, { events: [] })).toEqual(["issues-write", "issues-event", "sub-issues-event"]);
  });

  it("F-154/c2: a suspended installation reads as suspended and mints nothing; a removed one reads as not found", async () => {
    const stranger = String(STRANGER.installationId);
    const suspended = signed(fake.suspendInstallation(STRANGER.installationId, true));
    expect(adapter.parseWebhook(suspended)).toMatchObject({ ok: true, value: { kind: "installation", action: "suspend", installationId: stranger } });
    expect(await adapter.readInstallationAccess(app, stranger)).toMatchObject({ ok: true, value: { suspended: true, account: { login: STRANGER.login, kind: "organization" } } });
    const access = { app, installationId: stranger, repo: repoFullNameSchema.parse("stranger-co/app") };
    expect(await adapter.mintRepoToken(access, { metadata: "read" })).toMatchObject({ ok: false, error: { code: "forbidden" } });

    const lifted = signed(fake.suspendInstallation(STRANGER.installationId, false));
    expect(adapter.parseWebhook(lifted)).toMatchObject({ ok: true, value: { action: "unsuspend" } });
    expect(await adapter.readInstallationAccess(app, stranger)).toMatchObject({ ok: true, value: { suspended: false } });

    const removed = signed(fake.uninstall(STRANGER.installationId));
    expect(adapter.parseWebhook(removed)).toMatchObject({ ok: true, value: { kind: "installation", action: "deleted", installationId: stranger } });
    expect(await adapter.readInstallationAccess(app, stranger)).toMatchObject({ ok: false, error: { code: "not-found" } });
    expect(await adapter.readInstallationAccess(app, "not-a-number")).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  it("F-154/c2: readIssuesAccess answers the account, what's missing, the App's bot and the probe; removed and unreachable apart", async () => {
    fake.revokeIssuesWrite();
    let probes = 0;
    const probeSubIssues = () => {
      probes += 1;
      return Promise.resolve({ ok: true, value: true } as const);
    };
    const before = await readIssuesAccess({ github: adapter, app, installationId: fake.installationId, probeSubIssues });
    expect(before).toMatchObject({ kind: "read", account: { login: fake.org, kind: "organization" }, missing: ["issues-write", "issues-event", "sub-issues-event"], suspended: false, subIssues: true });
    // The App's bot, whose writes are ostra's: its user ID and login, from GitHub's user.
    const bot = before.kind === "read" ? before.bot : null;
    expect(bot?.login).toMatch(/\[bot\]$/);
    expect(bot?.id).toMatch(/^\d+$/);
    fake.requestIssuesWrite();
    fake.approvePermissions(Number(fake.installationId));
    expect(await readIssuesAccess({ github: adapter, app, installationId: fake.installationId, probeSubIssues })).toMatchObject({ kind: "read", missing: [], permissions: { issues: "write" } });
    expect(probes).toBe(2);
    // Suspended: read, never probed.
    fake.suspendInstallation(Number(fake.installationId), true);
    expect(await readIssuesAccess({ github: adapter, app, installationId: fake.installationId, probeSubIssues })).toMatchObject({ kind: "read", suspended: true, subIssues: null });
    expect(probes).toBe(2);
    fake.suspendInstallation(Number(fake.installationId), false);
    // Gone, or another App's key: removed and unreachable, never a thrown error.
    expect(await readIssuesAccess({ github: adapter, app, installationId: "424242" })).toEqual({ kind: "removed" });
    expect(await readIssuesAccess({ github: adapter, app: { appId: app.appId, privateKey: "not a key" }, installationId: fake.installationId })).toEqual({ kind: "unreachable" });
  });

  it("F-154/c2: appHealth still warns only about the review loop's events, not GitHub Issues'", async () => {
    fake.setAppEvents([...reviewLoopEvents]);
    expect(await adapter.appHealth(app)).toEqual({ status: "ok" });
    fake.setAppEvents(["pull_request"]);
    const degraded = await adapter.appHealth(app);
    expect(degraded.status).toBe("degraded");
    expect(degraded.status === "degraded" ? degraded.reason : "").not.toMatch(/issues/);
  });
});
