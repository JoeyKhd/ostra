import { boardIdSchema, connectionIdSchema, projectIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { t } from "@/lib/messages";

import { KindTiles } from "../tracker-picker";
import { rowStatus } from "../tracker-words";
import type { PickerKinds, TrackerCapabilities } from "../tracker-words";
import { GitHubConnectBody, GitHubConnectPanel, GitHubNotConnected, GitHubNotConnectedPanel } from "./github-connect";
import { GitHubIssuesBody, GitHubIssuesPanel } from "./github-settings";
import type { GitHubIssuesOps } from "./github-settings";
import { defaultIssuesName, githubIssuesView, walkSteps } from "./github-words";
import type { GitHubIssuesDetail, Installation } from "./github-words";

// Milestone 13, ticket 10 (F-154/c10; app-targets/m13-github-issues, revised 2026-12-10 for product
// people): GitHub Issues in the picker, its connect page (the accounts, one held, the name; or
// "Connect GitHub first"), and the connection's page in its three states (ready, Needs Issues
// access with the two steps, and failed), drawn from the shapes `trackers.get` and
// `trackers.githubIssues.installations` give.

vi.mock("next/navigation", () => ({
  usePathname: () => "/organization/trackers",
  useRouter: () => ({ replace: () => undefined, push: () => undefined, prefetch: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const now = Date.UTC(2026, 11, 9, 14, 20, 0);
const caps: TrackerCapabilities = {
  agentSessions: false,
  subIssues: true,
  statusGraph: false,
  webhooks: true,
  commentEdit: true,
  attachments: false,
  transitions: false,
  mentions: false,
  agentScopes: [],
  agentSessionLink: false,
  ticketFields: { acceptanceCriteria: false },
  ticketFiles: "none",
  magicWords: true,
  richText: "markdown",
  jqlFilter: false,
  ticketTypes: true,
  boardFilter: true,
  assign: true,
  commentCommands: true,
};
const linearCaps: TrackerCapabilities = { ...caps, agentSessions: true, agentSessionLink: true, mentions: true };
const jiraCaps: TrackerCapabilities = { ...caps, statusGraph: true, transitions: true, magicWords: false, richText: "adf", jqlFilter: true };
const kinds: PickerKinds = { linear: linearCaps, jira: jiraCaps, github_issues: caps };

const connectionId = connectionIdSchema.parse("01a1f6b2-0000-7000-8000-00000000c013");
const appConnection = connectionIdSchema.parse("01a1f6b2-0000-7000-8000-00000000c0a1");
const northwindIssues = connectionIdSchema.parse("01a1f6b2-0000-7000-8000-00000000c0b2");

const installation = (n: number, login: string, kind: "organization" | "user", heldBy: Installation["heldBy"] = null): Installation => ({
  id: `01a1f6b2-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`,
  installationId: String(1000 + n),
  account: { id: String(n), login, kind },
  app: { connectionId: appConnection, slug: "ostra-acme" },
  heldBy,
  linkedAt: Date.UTC(2026, 10, 12),
});
const acme = installation(1, "acme", "organization");
const akim = installation(2, "akim", "user");
const northwind = installation(3, "northwind", "organization", { id: northwindIssues, name: "Northwind Issues" });

const boards = [
  { id: boardIdSchema.parse("01a1f6b2-0000-7000-8000-0000000000d1"), name: "calculator", key: "acme/calculator", project: { id: projectIdSchema.parse("01a1f6b2-0000-7000-8000-0000000000c1"), name: "calculator" } },
  { id: boardIdSchema.parse("01a1f6b2-0000-7000-8000-0000000000d2"), name: "billing-platform", key: "acme/billing-platform", project: { id: projectIdSchema.parse("01a1f6b2-0000-7000-8000-0000000000c2"), name: "billing" } },
];

const ready: GitHubIssuesDetail = {
  id: connectionId,
  kind: "github_issues",
  name: "Acme Issues",
  site: "acme",
  state: "active",
  webhookMode: "webhooks",
  lastEventAt: now - 40_000,
  failedReason: null,
  silentSince: null,
  tokenExpiresAt: null,
  tokenExpiry: null,
  signsInAs: null,
  agentModeAt: null,
  boards,
  capabilities: caps,
  createdAt: Date.UTC(2026, 11, 9, 14, 6),
  githubIssues: {
    account: { login: "acme", kind: "organization" },
    appName: "ostra-acme",
    access: "ready",
    missing: [],
    links: { appPermissions: "https://github.com/organizations/acme/settings/apps/ostra-acme/permissions", installation: "https://github.com/organizations/acme/settings/installations/1001" },
    accountName: "Acme Corp",
    botLogin: "ostra-acme[bot]",
    checkedAt: now - 2 * 3_600_000,
    activatedAt: Date.UTC(2026, 11, 9, 9, 0),
    reconcileMinutes: 5,
    granted: [
      { name: "issues", level: "write" },
      { name: "metadata", level: "read" },
    ],
  },
};
const waiting: GitHubIssuesDetail = {
  ...ready,
  state: "pending",
  lastEventAt: null,
  githubIssues: { ...ready.githubIssues, access: "needs-issues-access", missing: ["issues-write", "issues-event", "sub-issues-event"], activatedAt: null, granted: [{ name: "issues", level: "read" }] },
};

const idle = { run: () => undefined, pending: false, error: null };
const ops: GitHubIssuesOps = { recheck: idle, disconnect: idle };

const body = (detail: GitHubIssuesDetail, canManage = true) => renderToStaticMarkup(<GitHubIssuesBody detail={detail} now={now} canManage={canManage} justConnected={false} ops={ops} />);

describe("GitHub Issues in the picker and on its connection's page", () => {
  it("F-154/c10: the picker offers GitHub Issues beside Linear and Jira, with GitHub's mark, its own words and its declared chips", () => {
    const html = renderToStaticMarkup(<KindTiles kinds={kinds} picked="github_issues" onPick={() => undefined} onContinue={() => undefined} />);
    expect(html).toMatch(/<button type="button" role="radio" aria-checked="true" data-kind="github_issues"/);
    const tile = /<button [^>]*data-kind="github_issues"[^>]*>(.*?)<\/button>/.exec(html)?.[0] ?? "";
    expect(tile).toContain('data-tracker-mark="github_issues"');
    expect(tile).toContain(t("trackers.picker.github_issues.sub"));
    expect(tile).toContain(t("trackers.picker.github_issues.body").replaceAll("'", "&#x27;"));
    // Only what the adapter declares: sub-issues and magic words, never agent mode.
    expect(tile).toContain(t("trackers.cap.subIssues"));
    expect(tile).toContain(t("trackers.cap.magicWords"));
    expect(tile).not.toContain(t("trackers.cap.agentMode"));
    // Three tiles in a row.
    expect(html).toContain("sm:grid-cols-3");
  });

  it("F-154/c10: connecting lists the accounts the App is installed on, an account another connection holds faint with Open it, and the name prefilled", () => {
    const html = renderToStaticMarkup(
      <GitHubConnectBody installations={[acme, akim, northwind]} picked={acme.id} onPick={() => undefined} name={defaultIssuesName("acme")} onName={() => undefined} connect={idle} />,
    );
    expect(html).toContain('data-testid="github-installations"');
    expect(html).toContain(">acme<");
    expect(html).toContain(t("trackers.github.organization"));
    expect(html).toContain(t("trackers.github.personal"));
    // Northwind's account is held: disabled, with the connection that holds it and the way there.
    const held = /<div data-held="true"[^>]*>(.*?)<\/div><\/div><\/div>/.exec(html)?.[0] ?? "";
    expect(held).toContain("disabled");
    expect(held).toContain("Northwind Issues");
    expect(held).toContain(`href="/organization/trackers/${northwindIssues}"`);
    expect(held).toContain(t("trackers.github.openIt"));
    // The name, prefilled from the account, and Connect with what happens next.
    expect(html).toContain('value="Acme Issues"');
    expect(html).toContain(t("trackers.github.connect"));
    expect(html).toContain(t("trackers.github.connectHelp", { account: "acme" }).replaceAll("'", "&#x27;"));
    // The panel: when it was installed, what ostra does with it, and the App under a folded Details.
    const panel = renderToStaticMarkup(<GitHubConnectPanel installation={acme} />);
    expect(panel).toContain(t("trackers.github.whatTitle"));
    expect(panel).toContain('data-open="false"');
    expect(panel).toMatch(/hidden=""[^>]*>.*ostra-acme/);
  });

  it("F-154/c10: with no GitHub connected, the page says Connect GitHub first, with Connect GitHub its one primary", () => {
    const html = renderToStaticMarkup(<GitHubNotConnected organization="Acme Corp" />);
    expect(html).toContain(t("trackers.github.noGitHub.title"));
    expect(html).toContain(t("trackers.github.noGitHub.line", { organization: "Acme Corp" }).replaceAll("'", "&#x27;"));
    expect(html).toMatch(/<a [^>]*href="\/organization\/github"[^>]*>Connect GitHub/);
    expect(renderToStaticMarkup(<GitHubNotConnectedPanel />)).toContain(t("trackers.github.noGitHub.notConnected"));
  });

  it("F-154/c10: a ready connection shows Connected, Issues read and write, the last change and Check again, the rest under Details, and Disconnect", () => {
    expect(githubIssuesView(ready)).toEqual({ kind: "ready" });
    const html = body(ready);
    expect(html).toMatch(/data-testid="github-issues-connection" data-view="ready"/);
    expect(html).toContain(t("trackers.github.ready.connected"));
    expect(html).toContain("Acme Corp · organization");
    expect(html).toContain(t("trackers.github.ready.readWrite"));
    expect(html).toContain(t("trackers.github.ready.lastChange"));
    expect(html).toContain('data-testid="github-check-again"');
    // Details is folded: the App and its events are in the page, out of view.
    expect(html).toMatch(/data-testid="github-ready-details" data-open="false"/);
    expect(html).toContain(t("trackers.github.ready.backstopBody", { minutes: 5 }));
    expect(html).toContain(t("trackers.github.ready.disconnectBody", { account: "acme", boards: "2 boards" }).replaceAll("'", "&#x27;"));
    // No walk on a ready connection.
    expect(html).not.toContain('data-testid="github-walk"');
    // The panel: the account, its name, who comments, the boards, and what GitHub Issues does here.
    const panel = renderToStaticMarkup(<GitHubIssuesPanel detail={ready} />);
    expect(panel).toContain("ostra-acme[bot]");
    expect(panel).toContain("acme/calculator");
    expect(panel).toContain(t("trackers.panel.notIn", { kind: "GitHub Issues" }));
    // A member reads it without Check again or Disconnect.
    const member = body(ready, false);
    expect(member).not.toContain('data-testid="github-check-again"');
    expect(member).not.toContain(t("trackers.github.ready.disconnect"));
  });

  it("F-154/c10: without Issues write it waits as Needs Issues access: what ostra found, the two steps with GitHub's links, and Check again", () => {
    expect(githubIssuesView(waiting)).toEqual({ kind: "access" });
    expect(rowStatus(waiting)).toEqual({ kind: "pending", why: t("trackers.why.needsIssuesAccess") });
    const html = body(waiting);
    expect(html).toMatch(/data-view="access"/);
    expect(html).toContain(t("trackers.github.ready.needsAccess"));
    expect(html).toContain(t("trackers.github.access.found"));
    expect(html).toContain(t("trackers.github.access.eventsMissing").replaceAll("'", "&#x27;"));
    // Two steps, neither done, each with its link on GitHub.
    expect(walkSteps(waiting.githubIssues.missing ?? [])).toEqual({ appDone: false, ownerDone: false, done: 0 });
    expect(html).toContain(t("trackers.github.access.of", { done: 0, total: 2 }));
    expect(html).toContain(t("trackers.github.access.step1Title", { app: "ostra-acme" }).replaceAll("'", "&#x27;"));
    expect(html).toContain(`href="${waiting.githubIssues.links?.appPermissions ?? ""}"`);
    expect(html).toContain(t("trackers.github.access.step2Title", { account: "acme" }));
    expect(html).toContain(`href="${waiting.githubIssues.links?.installation ?? ""}"`);
    expect(html).toContain(t("trackers.github.access.noteText"));
    expect(html).toContain(t("trackers.github.access.waiting"));
    expect(html).toContain('data-testid="github-check-again"');
    // A phone pins Check again and the next step's page on GitHub under the walk.
    expect(html).toContain('data-testid="github-check-again-phone"');
    expect(html.split(`href="${waiting.githubIssues.links?.appPermissions ?? "-"}"`)).toHaveLength(3);
    // Nothing to disconnect while it waits, and the panel says why ostra asks, with what's granted under Details.
    expect(html).not.toContain(t("trackers.github.ready.disconnect"));
    const panel = renderToStaticMarkup(<GitHubIssuesPanel detail={waiting} />);
    expect(panel).toContain(t("trackers.github.access.whyTitle"));
    expect(panel).toContain(t("trackers.github.detailsGranted"));
    // Step 1 done once the App asks for it and its events: only the owner's step is left.
    expect(walkSteps(["issues-write"])).toEqual({ appDone: false, ownerDone: false, done: 0 });
    expect(walkSteps([])).toEqual({ appDone: true, ownerDone: true, done: 2 });
  });

  it("F-154/c10: a failed connection says what happened and what fixes it, and GitHub gone points at Organization › GitHub", () => {
    const lost: GitHubIssuesDetail = { ...ready, state: "failed", failedReason: "issues-access-lost", githubIssues: { ...ready.githubIssues, missing: ["issues-write"] } };
    const lostHtml = body(lost);
    expect(lostHtml).toMatch(/data-view="failed"/);
    expect(lostHtml).toContain('data-testid="github-failure"');
    expect(lostHtml).toContain(t("trackers.github.ready.failed"));
    // Lost Issues access walks again, with the same two steps.
    expect(lostHtml).toContain('data-testid="github-walk"');
    expect(rowStatus(lost)).toEqual({ kind: "failed", why: t("trackers.why.issuesAccessLost") });

    const gone: GitHubIssuesDetail = { ...ready, githubIssues: { ...ready.githubIssues, access: "github-not-connected" } };
    const goneHtml = body(gone);
    expect(goneHtml).toContain('data-testid="github-failure"');
    expect(goneHtml).toMatch(/href="\/organization\/github"/);
    expect(goneHtml).not.toContain('data-testid="github-walk"');
  });
});
