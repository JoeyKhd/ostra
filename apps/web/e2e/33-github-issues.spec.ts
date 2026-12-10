import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Browser, Locator, Page, Route } from "@playwright/test";
import { z } from "zod";

import { checkContrast, prepareA11y, walkByTab } from "./a11y/checks.ts";
import { expectNoHorizontalScroll, hydrated, readStack, signIn } from "./helpers.ts";
import { settleRoute } from "./routes.ts";
import { e2eAdmin, e2eBaseUrl, e2eCoreUrl, e2eFakeControlUrl, e2eIssuesRepo, e2eRepo } from "./settings.ts";

// F-154/c10, F-154/c11, F-154/c8's panel part (milestone 13, tickets 10 and 12): GitHub Issues in
// the panel, through the API, the domain and the database, with the stack's fake GitHub as the
// organization's GitHub App on `fake-org`. The picker's tile leads to the accounts the App is
// installed on; the new connection waits for Issues access with the walk, and Check again turns it
// on once the owner accepts. Without GitHub, the connect page says to connect it first. A public
// repo attaches with its label filter, Create step labels fills the mapping, and a GitHub Project
// is chosen once the App may update the organization's projects (the page notices by itself). The
// Inbox marks an outside author's issue, and its panel says where its text came from. Last, the
// keyboard walk and the contrast check (F-081) on those screens, in both themes.
// `OSTRA_E2E_SHOTS` names a folder for the screenshots compared with the targets
// (app-targets/m13-github-issues); without it none is taken, but the phone checks still run.

test.describe.configure({ mode: "serial" });
// The targets' desktop viewport.
test.use({ viewport: { width: 1440, height: 956 } });

const run = promisify(execFile);
const shots = process.env["OSTRA_E2E_SHOTS"];
const repo = `${e2eRepo.owner}/${e2eIssuesRepo}`;

const worldSchema = z.object({ username: z.string(), projectId: z.string(), installationId: z.string(), appConnectionId: z.string(), appSlug: z.string(), account: z.string() });
type World = z.infer<typeof worldSchema>;

const issuesWorldSchema = z.object({
  issues: z.array(z.object({ id: z.number(), number: z.number(), title: z.string(), labels: z.array(z.string()), author: z.object({ id: z.string(), login: z.string(), outside: z.boolean() }) })),
  project: z.object({ number: z.number(), title: z.string() }),
});

const seed = async (input: Record<string, unknown>): Promise<unknown> => {
  const stack = await readStack();
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-github-issues-world.ts"), JSON.stringify({ ...input, stack })], {
    cwd: path.resolve(import.meta.dirname, ".."),
  });
  return JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
};

/** The fake GitHub's control (`fakes.ts`): its issues and Project, or the App's owner changing its permissions. */
const control = async (action: "world" | "reset" | "grant-issues" | "grant-projects"): Promise<unknown> => {
  const response = await fetch(`${e2eFakeControlUrl}/github/issues`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
  expect(response.ok, `the fake GitHub's ${action}`).toBe(true);
  if (response.status === 204) return null;
  const body: unknown = await response.json();
  return body;
};

/** The App's owner asks for more, and the installation's owner accepts: the body of GitHub's delivery saying so. */
const grant = async (action: "grant-issues" | "grant-projects"): Promise<string> => z.object({ delivery: z.string() }).parse(await control(action)).delivery;

/** GitHub's `installation` delivery to the App's webhook on core, signed with the App's secret. */
const deliverInstallation = async (appConnectionId: string, body: string): Promise<void> => {
  const { github } = await readStack();
  const response = await fetch(`${e2eCoreUrl}/webhooks/github/${appConnectionId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "installation",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": `sha256=${createHmac("sha256", github.webhookSecret).update(body).digest("hex")}`,
    },
    body,
  });
  expect(response.status, "core took GitHub's delivery").toBeLessThan(300);
};

/** What the first test made, for the ones after it (the file runs in order). */
let made: { readonly world: World; readonly connectionId: string } | undefined;
let boardId: string | undefined;

const madeSoFar = (): { readonly world: World; readonly connectionId: string } => {
  if (made === undefined) throw new Error("the connect test didn't finish");
  return made;
};

const themes = ["dark", "light"] as const;

/** `next dev`'s badge, when the stack serves the panel that way (OSTRA_E2E_DEV): the build has none. */
const hideDevBadge = async (page: Page): Promise<void> => {
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
};

/** The page in both themes at 1440, as the targets draw it. */
const shoot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  await mkdir(shots, { recursive: true });
  await hideDevBadge(page);
  await page.mouse.move(0, 0);
  for (const theme of themes) {
    await page.evaluate((value) => { document.documentElement.setAttribute("data-theme", value); }, theme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `${name}-1440-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
};

/** A page on a 390 px phone: it fits the width, and, with `OSTRA_E2E_SHOTS`, its picture in both themes. */
const onPhone = async (browser: Browser, username: string, url: string, name: string, ready: (page: Page) => Promise<void>): Promise<void> => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await signIn(page, username);
    await page.goto(url);
    await ready(page);
    await expectNoHorizontalScroll(page);
    if (shots === undefined) return;
    await mkdir(shots, { recursive: true });
    await hideDevBadge(page);
    for (const theme of themes) {
      await page.evaluate((value) => { document.documentElement.setAttribute("data-theme", value); }, theme);
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shots, `${name}-390-${theme}.png`) });
    }
  } finally {
    await context.close();
  }
};

/** The tracker kinds' tiles: the Trackers page's own while it has no connection, else the dialog Connect a tracker opens. */
const kindTiles = async (page: Page): Promise<Locator> => {
  const open = page.getByRole("button", { name: "Connect a tracker" }).first();
  const empty = page.getByTestId("trackers-empty");
  await expect(open.or(empty).first()).toBeVisible();
  if (await empty.isVisible()) return empty;
  await hydrated(open);
  await open.click();
  return page.getByTestId("tracker-picker");
};

test("F-154/c10: the picker's GitHub Issues tile opens the accounts; a new connection walks through Issues access, and Check again turns it on once the owner accepts", { tag: "@desktop-only" }, async ({ page, browser }) => {
  test.setTimeout(240_000);
  // The App's owner hasn't asked for Issues write or organization Projects yet, as on a fresh stack.
  await control("reset");
  const world = worldSchema.parse(await seed({ scenario: "world", password: e2eAdmin.password, tag: Date.now().toString(36) }));
  await signIn(page, world.username);

  // The picker: GitHub Issues beside Linear and Jira, with GitHub's mark.
  await page.goto("/organization/trackers");
  const tiles = await kindTiles(page);
  const tile = tiles.locator('[data-kind="github_issues"]');
  await expect(tile).toContainText("GitHub Issues");
  await expect(tile).toContainText("Through your GitHub connection");
  await expect(tile.locator('[data-tracker-mark="github_issues"]')).toHaveCount(1);
  await tile.click();
  await expect(tile).toHaveAttribute("aria-checked", "true");
  await shoot(page, "trackers-picker");
  await tiles.getByRole("button", { name: "Continue with GitHub Issues" }).click();

  // Connecting: the accounts the App is installed on, the first free one picked, and the name.
  await page.waitForURL((url) => url.pathname === "/organization/trackers/new/github-issues");
  await expect(page.getByRole("heading", { name: "Connect GitHub Issues" })).toBeVisible();
  await expect(page.getByTestId("github-installations")).toContainText(world.account);
  await expect(page.getByRole("radio", { name: world.account })).toBeChecked();
  await expect(page.getByTestId("github-connect-panel")).toContainText(world.account);
  await expect(page.getByLabel("Name", { exact: true })).not.toHaveValue("");
  await shoot(page, "github-issues-connect");
  const connect = page.getByTestId("github-issues-connect");
  await hydrated(connect);
  await connect.click();

  // The App has Issues read only: the connection waits, with what ostra found and the two steps.
  await page.waitForURL((url) => /^\/organization\/trackers\/[^/]+$/.test(url.pathname) && url.searchParams.get("connected") === "1");
  const connectionId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  made = { world, connectionId };
  const line = page.getByTestId("github-issues-connection");
  await expect(line).toHaveAttribute("data-view", "access");
  await expect(line).toContainText("Needs Issues access");
  await expect(page.getByTestId("github-found")).toContainText("What ostra found on GitHub");
  await expect(page.getByTestId("found-issues")).toContainText("Issues: Read-only. ostra needs Read and write");
  const walk = page.getByTestId("github-walk");
  await expect(walk.locator('[data-step="app"]')).toHaveAttribute("data-done", "false");
  await expect(walk.locator('[data-step="owner"]')).toHaveAttribute("data-done", "false");
  await expect(page.getByTestId("link-app-permissions")).toHaveAttribute("href", new RegExp(`/apps/${world.appSlug}/permissions$`));
  await expect(page.getByTestId("link-installation")).toHaveAttribute("href", new RegExp(`/${world.account}/settings/installations/[^/]+$`));
  await expect(page.getByTestId("github-waiting")).toContainText("Waiting for GitHub");
  await shoot(page, "connection-github-issues-access");
  await onPhone(browser, world.username, `/organization/trackers/${connectionId}`, "connection-github-issues-access", async (phone) => {
    await expect(phone.getByTestId("github-walk")).toBeVisible();
    // The wait and its actions are pinned to the bottom of the screen, under the walk.
    const checkAgain = phone.getByTestId("github-check-again-phone");
    await expect(checkAgain).toBeInViewport();
    await expect(phone.getByTestId("github-waiting").getByRole("link", { name: /Permissions & events/ })).toBeInViewport();
  });

  // The App's owner asks for Issues write and its events, and the installation's owner accepts;
  // GitHub's delivery isn't sent, so Check again is what reads it.
  await grant("grant-issues");
  await page.getByTestId("github-check-again").click();
  await expect(line).toHaveAttribute("data-view", "ready");
  await expect(line).toContainText("Connected");
  await expect(page.getByTestId("github-issues-access")).toContainText("Read and write");
  await expect(page.getByTestId("github-walk")).toHaveCount(0);
  await expect(page.getByTestId("github-issues-panel")).toHaveAttribute("data-view", "ready");
  await expect(page.getByTestId("tracker-capabilities")).toContainText("not in GitHub Issues");
  await shoot(page, "connection-github-issues");
  await onPhone(browser, world.username, `/organization/trackers/${connectionId}`, "connection-github-issues", async (phone) => {
    await expect(phone.getByTestId("github-issues-connection")).toHaveAttribute("data-view", "ready");
  });
});

/** Answers `github.connection` with no App, as an organization that hasn't connected GitHub sees it. */
const noGitHubYet = async (route: Route): Promise<void> => {
  const url = new URL(route.request().url());
  const procedures = url.pathname.replace(/^.*\/api\/trpc\//, "").split(",");
  const at = procedures.indexOf("github.connection");
  if (at < 0) {
    await route.fallback();
    return;
  }
  const response = await route.fetch();
  const body = z.array(z.unknown()).parse(await response.json());
  body[at] = { result: { data: null } };
  await route.fulfill({ response, json: body });
};

test("F-154/c10: with no GitHub connected, connecting GitHub Issues says to connect GitHub first", { tag: "@desktop-only" }, async ({ page }) => {
  await signIn(page, madeSoFar().world.username);
  await page.route("**/api/trpc/**", noGitHubYet);
  await page.goto("/organization/trackers/new/github-issues");
  const steps = page.getByTestId("github-not-connected");
  await expect(steps).toContainText("GitHub isn't connected to");
  await expect(steps.locator("ol > li")).toHaveCount(3);
  await expect(steps.getByRole("link", { name: "Connect GitHub" })).toHaveAttribute("href", "/organization/github");
  await expect(page.getByTestId("github-not-connected-panel")).toContainText("Not connected");
  await expect(page.getByTestId("github-issues-connect")).toHaveCount(0);
  await shoot(page, "connection-github-issues-no-github");
});

test("F-154/c10, F-154/c11: a public repo attaches with its label filter, Create step labels fills the mapping, and a GitHub Project is chosen once the App may update the organization's projects", { tag: "@desktop-only" }, async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { world } = madeSoFar();
  const issues = issuesWorldSchema.parse(await control("world"));
  await signIn(page, world.username);
  await page.goto(`/projects/${world.projectId}/boards`);

  // Attach: the connection's repos, the public repo marked so; its label filter and the public line.
  const picker = page.getByRole("combobox", { name: "Attach" });
  await hydrated(picker);
  await picker.click();
  const option = page.getByRole("option", { name: new RegExp(repo) });
  await expect(option).toBeVisible();
  await shoot(page, "boards-attach-repo-menu");
  await option.click();
  await expect(page.getByTestId("attach-public")).toContainText(`${repo} is public`);
  await page.getByLabel(/^Label filter/).fill("ostra");
  await expect(page.getByTestId("attach-repo")).toContainText("Only open issues labelled ostra come to this project.");
  await expect(page.getByTestId("github-attach-panel")).toContainText(repo);
  await shoot(page, "boards-attach-repo");
  await page.getByRole("button", { name: "Attach", exact: true }).click();

  const rows = page.getByTestId("boards");
  await expect(rows).toContainText(repo);
  await expect(rows.locator('[data-tracker-mark="github_issues"]')).toHaveCount(1);
  await page.waitForURL((url) => url.searchParams.get("board") !== null);
  boardId = new URL(page.url()).searchParams.get("board") ?? undefined;

  // The mapping: no step labels yet, so it offers them; Create step labels makes and picks them.
  const offer = page.getByTestId("step-labels-offer");
  await expect(offer).toContainText(`${repo} has no step labels yet`);
  await page.getByTestId("create-step-labels").click();
  await expect(offer).toHaveCount(0);
  await expect(page.getByTestId("step-started")).toContainText("ostra: in progress");
  await expect(page.getByTestId("comments-from-anyone")).toBeVisible();
  await page.getByRole("button", { name: "Save mapping" }).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
  await expect(page.getByTestId("github-board-properties")).toContainText(repo);
  await shoot(page, "boards-github-mapping");

  // F-154/c11: the App can't update fake-org's projects yet, so the walk shows.
  const project = page.getByTestId("github-project");
  await expect(project).toHaveAttribute("data-state", "missing");
  const missing = page.getByTestId("project-missing");
  await expect(missing).toContainText(`ostra can't update ${world.account}'s projects yet`);
  await expect(missing.getByRole("link", { name: /Permissions & events/ })).toHaveAttribute("href", /\/permissions$/);
  await expect(missing.getByRole("link", { name: `${world.account}'s installation` })).toHaveAttribute("href", /\/installations\/[^/]+$/);

  // The App's owner asks for organization Projects and the owner accepts, and GitHub tells core:
  // the page notices by itself.
  await deliverInstallation(world.appConnectionId, await grant("grant-projects"));
  await expect(project).toHaveAttribute("data-state", "off", { timeout: 60_000 });

  // Choosing the project reads its fields: Status, and an option per step by its name.
  await project.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: new RegExp(issues.project.title) }).click();
  await expect(project).toHaveAttribute("data-state", "set");
  await expect(page.getByTestId("project-field").getByRole("combobox")).toHaveText("Status");
  await expect(page.getByTestId("project-started").getByRole("combobox")).toHaveText("In progress");
  await expect(page.getByTestId("project-inReview").getByRole("combobox")).toHaveText("In review");
  await expect(page.getByTestId("project-done").getByRole("combobox")).toHaveText("Done");
  await expect(page.getByTestId("next-task")).toContainText(issues.project.title);
  await page.getByRole("button", { name: "Save mapping" }).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
  await expect(page.getByTestId("project-ok")).toContainText(`ostra can update ${world.account}'s projects.`);
  const properties = page.getByTestId("github-project-properties");
  await expect(properties).toContainText(issues.project.title);
  await expect(properties).toContainText("Can update");

  // Kept: the board's mapping holds the project after a reload.
  await page.reload();
  await expect(project).toHaveAttribute("data-state", "set");
  await expect(project.getByRole("combobox", { name: "Project" })).toContainText(issues.project.title);
  await project.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
  });
  await shoot(page, "boards-github-project");
  await onPhone(browser, world.username, `/projects/${world.projectId}/boards`, "boards-github-project", async (phone) => {
    const phoneProject = phone.getByTestId("github-project");
    await expect(phoneProject).toHaveAttribute("data-state", "set");
    await phoneProject.evaluate((el) => {
      el.scrollIntoView({ block: "start" });
    });
  });
});

test("F-154/c10, F-154/c8: the Inbox shows the repo's issues with GitHub's mark, an outside author's issue marked Outside, and its panel says where its text came from", { tag: "@desktop-only" }, async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { world } = madeSoFar();
  if (boardId === undefined) throw new Error("the boards test didn't attach the repo");
  const issues = issuesWorldSchema.parse(await control("world"));
  await seed({ scenario: "cached", boardId, repo, issues: issues.issues });
  const outsider = issues.issues.find((issue) => issue.author.outside && issue.title.startsWith("Add a keyboard shortcut"));
  const member = issues.issues.find((issue) => !issue.author.outside);
  if (outsider === undefined || member === undefined) throw new Error("the fake GitHub's issues changed");

  await signIn(page, world.username);
  await page.goto(`/projects/${world.projectId}/inbox`);
  const row = page.locator(`[data-ticket="${repo}#${String(outsider.number)}"]`);
  await expect(row).toContainText(outsider.title);
  await expect(row.locator('[data-tracker-mark="github_issues"]')).toHaveCount(1);
  await expect(row.getByTestId("outside-chip")).toHaveText("Outside");
  await expect(row.getByTestId("outside-chip")).toHaveAttribute("title", `Outside the repo: no access to ${repo}`);
  await expect(page.locator(`[data-ticket="${repo}#${String(member.number)}"]`).getByTestId("outside-chip")).toHaveCount(0);

  // Its panel: the key, and the line saying the text came from outside the repo.
  await row.getByRole("button").first().click();
  const panel = page.getByTestId("ticket-panel");
  await expect(panel).toContainText(`${repo}#${String(outsider.number)}`);
  await expect(panel.getByTestId("outside-line")).toContainText(`Opened by someone outside the repo. ${outsider.author.login} can't access ${repo}`);
  await shoot(page, "inbox-github");
  await onPhone(browser, world.username, `/projects/${world.projectId}/inbox`, "inbox-github", async (phone) => {
    const phoneRow = phone.locator(`[data-ticket="${repo}#${String(outsider.number)}"]`);
    await expect(phoneRow.getByTestId("outside-chip")).toBeVisible();
    // The issue opens in a bottom sheet, with the line saying where its text came from.
    await phoneRow.getByRole("button").first().click();
    await expect(phone.getByTestId("outside-line")).toBeVisible();
  });
});

test("F-081/c2: the GitHub Issues screens pass the keyboard walk and the contrast check in both themes", { tag: "@desktop-only" }, async ({ page }) => {
  test.setTimeout(240_000);
  const { world, connectionId } = madeSoFar();
  if (boardId === undefined) throw new Error("the boards test didn't attach the repo");
  await prepareA11y(page);
  await signIn(page, world.username);
  const screens = [
    { name: "the connect page", url: "/organization/trackers/new/github-issues", ready: page.getByTestId("github-installations") },
    { name: "the connection's page", url: `/organization/trackers/${connectionId}`, ready: page.getByTestId("github-issues-panel") },
    { name: "the repo's board", url: `/projects/${world.projectId}/boards?board=${boardId}`, ready: page.getByTestId("github-project") },
    { name: "the Inbox", url: `/projects/${world.projectId}/inbox`, ready: page.locator('[data-tracker-mark="github_issues"]').first() },
  ] as const;
  const problems: string[] = [];
  for (const theme of themes) {
    expect((await page.request.post("/api/trpc/account.setTheme", { data: { theme }, headers: { origin: e2eBaseUrl } })).ok()).toBe(true);
    for (const screen of screens) {
      await page.goto(screen.url);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(screen.ready).toBeVisible();
      await hideDevBadge(page);
      await settleRoute(page);
      // The walk starts from the page, not from wherever the page put the focus.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      problems.push(...(await checkContrast(page, null)).failures.map((failure) => `${theme}, ${screen.name}: ${failure}`));
      problems.push(...(await walkByTab(page, null)).map((problem) => `${theme}, ${screen.name}: ${problem}`));
    }
  }
  expect((await page.request.post("/api/trpc/account.setTheme", { data: { theme: "dark" }, headers: { origin: e2eBaseUrl } })).ok()).toBe(true);
  expect(problems).toEqual([]);
});
