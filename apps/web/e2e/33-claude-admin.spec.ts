import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { expectNoHorizontalScroll, readStack, signIn } from "./helpers.ts";
import { e2eAdmin } from "./settings.ts";

// Milestone 12 (F-018; tickets 17 to 21): the admin's Claude screens against the seeded world
// (`seed-claude-admin-world.ts`): the profile editor's Paid by and Claude's models, a key's Anthropic
// providers, an automation's picker, Models, Insights, Home and a runner's Agents. `OSTRA_E2E_SHOTS` names a folder for the screenshots
// compared with `app-targets/m12-claude-code/`, dark and light.

test.describe.configure({ mode: "serial" });

const run = promisify(execFile);
const shots = process.env["OSTRA_E2E_SHOTS"];

const runnerIds = z.object({ preparing: z.string(), failed: z.string(), available: z.string(), ready: z.string(), offline: z.string(), older: z.string(), host: z.string() });
const seededSchema = z.object({ subscriptionProfileId: z.string(), keyProfileId: z.string(), projectId: z.string(), runners: runnerIds });
let seeded: z.infer<typeof seededSchema> | null = null;

/** Runs the seed; `samPersonalEndsInDays` moves the end of Sam's Personal subscription (ten days by default). */
const runSeed = async (extra: { readonly samPersonalEndsInDays?: number } = {}): Promise<z.infer<typeof seededSchema>> => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-claude-admin-world.ts"), JSON.stringify({ databaseUrl, password: e2eAdmin.password, ...extra })], {
    cwd: path.resolve(import.meta.dirname, ".."),
  });
  return seededSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const seed = async (): Promise<z.infer<typeof seededSchema>> => {
  seeded ??= await runSeed();
  return seeded;
};

/** A batch's place for `procedure`, from the tRPC URL's path (`a.b,c.d`), or -1. */
const batchIndex = (url: string, procedure: string): number => new URL(url).pathname.replace(/^.*\/api\/trpc\//, "").split(",").indexOf(procedure);

/**
 * Answers `setup.status` as an organization on its first run would see it (step 2 as `modelStep`
 * says, the rest open): the e2e organization finished setup long ago, so the checklist is drawn
 * from the real component with this one answer changed.
 */
const firstRunSetup = async (page: Page, modelStep: { readonly state: "open" | "done"; readonly claude: { readonly profileId: string; readonly profileName: string } | null }): Promise<void> => {
  await page.route("**/api/trpc/**", async (route) => {
    const at = batchIndex(route.request().url(), "setup.status");
    if (at < 0) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body = z.array(z.unknown()).parse(await response.json());
    const docs = "https://ostra.dev/docs/";
    const step = (id: string, state: string) => ({ id, state, docs, ...(id === "tracker" ? { connection: null } : {}) });
    body[at] = {
      result: {
        data: {
          steps: [
            step("admin", "done"),
            { ...step("model-provider", modelStep.state), claude: modelStep.claude },
            step("github", "open"),
            step("tracker", "open"),
            step("project", "open"),
            step("runner", "open"),
            step("first-task", "open"),
          ],
          next: modelStep.state === "open" ? "model-provider" : "github",
          complete: false,
          completedAt: null,
          runnerOnline: false,
        },
      },
    };
    await route.fulfill({ response, json: body });
  });
};

/** The page as the target draws it, dark then light (the theme set for the picture only). */
const shoot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  await mkdir(shots, { recursive: true });
  await page.mouse.move(0, 0);
  const phone = (page.viewportSize()?.width ?? 1440) < 640;
  const file = (theme: string): string => path.join(shots, `m12-${name}${phone ? "-phone" : ""}${theme}.png`);
  await page.screenshot({ path: file(""), animations: "disabled" });
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "light"); });
  await page.screenshot({ path: file("-light"), animations: "disabled" });
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
};

test("F-018/c5: a Claude Code profile paid by members' subscriptions: Paid by, Claude's models and no Provider", { tag: "@desktop-only" }, async ({ page }) => {
  const { subscriptionProfileId } = await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto(`/organization/agent-profiles/${subscriptionProfileId}`);
  const paidBy = page.getByTestId("profile-paid-by");
  await expect(paidBy).toHaveAttribute("data-value", "member-subscription");
  await expect(paidBy).toContainText("Claude Code only: OpenCode profiles are paid by a key.");
  await expect(paidBy).toContainText("Each member's own Claude subscriptions");
  await expect(page.getByTestId("paid-by-connected")).toHaveText(/^\d+ of \d+ members have connected one$/);
  await expect(page.getByTestId("paid-by-key-body")).toHaveText("One of your providers pays, as for any profile: Acme gateway or Anthropic. It counts toward spend and budgets.");
  await expect(page.getByTestId("profile-provider")).toHaveCount(0);
  await expect(page.getByTestId("profile-subscription-model")).toContainText("Claude Opus 5.5");
  await expect(page.getByTestId("panel-paid-by")).toHaveText("Members' subscriptions");
  await expectNoHorizontalScroll(page);
  await shoot(page, "profile-claude");

  // Claude's models, under their heading; Sonnet is saved and stays.
  await page.getByTestId("profile-subscription-model").getByRole("combobox").click();
  const menu = page.getByRole("listbox");
  await expect(menu).toContainText("Claude's models");
  await expect(menu.getByRole("option")).toHaveText(["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5"]);
  await shoot(page, "profile-claude-models");
  await menu.getByRole("option", { name: "Claude Sonnet 5.5" }).click();
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByTestId("profile-editor").getByRole("status")).toHaveText("Saved.");
  await page.reload();
  await expect(page.getByTestId("profile-subscription-model")).toContainText("Claude Sonnet 5.5");
});

test("F-018/c5: a Claude Code profile on a key offers only the providers that speak Anthropic's API, and the option under Details", { tag: "@desktop-only" }, async ({ page }) => {
  const { keyProfileId } = await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto(`/organization/agent-profiles/${keyProfileId}`);
  await expect(page.getByTestId("profile-paid-by")).toHaveAttribute("data-value", "key");
  await expect(page.getByTestId("profile-key-fields")).toBeVisible();
  await page.getByTestId("profile-provider").click();
  await expect(page.getByRole("option")).toHaveText(["Acme gateway", "Anthropic"]);
  await page.keyboard.press("Escape");
  const details = page.getByTestId("profile-agent-options");
  await expect(details).toContainText("Claude Code's advanced settings");
  await details.getByRole("button").click();
  await expect(details.getByRole("switch")).not.toBeChecked();
  await shoot(page, "profile-claude-key");

  // Switching to subscriptions: the Provider goes and Claude's own model comes; the option goes too.
  await page.getByTestId("profile-paid-by").getByRole("radio").first().click();
  await expect(page.getByTestId("profile-provider")).toHaveCount(0);
  await expect(page.getByTestId("profile-subscription-model")).toContainText("Claude Sonnet 5.5");
  await expect(page.getByTestId("profile-agent-options")).toHaveCount(0);
});

test("F-018/c5: an OpenCode profile has no Paid by; switching its agent to Claude Code brings it", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await signIn(page);
  await page.goto("/organization/agent-profiles/new");
  await expect(page.getByTestId("profile-name")).toBeVisible();
  await expect(page.getByTestId("profile-paid-by")).toHaveCount(0);
  await page.getByTestId("profile-agent").click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  await expect(page.getByTestId("profile-paid-by")).toBeVisible();
  await expect(page.getByTestId("profile-paid-by")).toHaveAttribute("data-value", "key");
});

test("F-018/c5, F-018/c9: an automation's profile picker shows a subscription profile disabled, with the reason", { tag: "@desktop-only" }, async ({ page }) => {
  const { projectId } = await seed();
  await signIn(page);
  await page.goto(`/projects/${projectId}/automations/new?starts=schedule`);
  await page.getByRole("combobox", { name: "Agent profile" }).click();
  const option = page.getByRole("option", { name: /^Claude Code A task no member started/ });
  await expect(option).toHaveAttribute("data-disabled", "");
  await expect(option).toContainText("A task no member started can't use a profile paid by members' Claude subscriptions.");
  await expect(page.getByRole("option", { name: "Project default" })).not.toHaveAttribute("data-disabled", "");
  await shoot(page, "automation-profile-picker");
});

test("F-018/c10: Models › Keys' Claude subscriptions are on by default; off asks first with the running tasks named; on again doesn't ask", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto("/organization/models");
  const toggle = page.getByTestId("claude-subscriptions-switch");
  const panel = page.getByTestId("claude-subscriptions-panel");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(panel).toContainText("SettingOn· the default");
  await expectNoHorizontalScroll(page);
  await shoot(page, "models-subscriptions");

  // Off asks first, naming the profiles and the task running on a subscription now; Cancel keeps it on.
  await toggle.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Turn off members' Claude subscriptions?");
  await expect(page.getByTestId("claude-subscriptions-confirm")).toHaveText(
    /^\d+ profiles? (is|are) paid by them\. New tasks on them can't start, and the (1 running now finishes its|\d+ running now finish their) current step, then waits?\. Members stay connected until you turn this back on\.$/,
  );
  await shoot(page, "models-subscriptions-confirm");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(panel).toContainText("SettingOff");
  await page.reload();
  await expect(page.getByTestId("claude-subscriptions-switch")).toHaveAttribute("aria-checked", "false");

  // On again saves at once.
  await page.getByTestId("claude-subscriptions-switch").click();
  await expect(page.getByTestId("claude-subscriptions-switch")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("claude-subscriptions-switch")).toHaveAttribute("aria-checked", "true");
});

test("F-018/c11: Models › Keys' Claude subscriptions carry turns and tokens and no percentage, limit, reset, subscription name or count", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await signIn(page);
  await page.goto("/organization/models");
  const section = page.getByTestId("claude-subscriptions");
  const panel = page.getByTestId("claude-subscriptions-panel");
  await expect(section.getByTestId("claude-subscriptions-counts")).toHaveText(/^\d+ of \d+ members connected·\d+ profiles? paid by them$/);
  // The seeded week: five turns on Sam's and Mia's subscriptions, 1.65M tokens, and any other run's.
  const week = panel.getByTestId("claude-subscriptions-week");
  await expect(week).toHaveText(/^\d+ turns · [\d.]+[kM]? tokens$/);
  expect(Number(/^(\d+)/.exec((await week.textContent()) ?? "")?.[1])).toBeGreaterThanOrEqual(5);
  await expect(panel.getByRole("link", { name: "Who used them, in Insights →" })).toHaveAttribute("href", "/organization/insights#subscription-use");
  for (const text of [await section.innerText(), await panel.innerText()]) {
    expect(text).not.toMatch(/\d\s*%/);
    expect(text).not.toMatch(/\bresets?\b/i);
    for (const name of ["Work", "Mia's Max", "Raj's Pro"]) expect(text).not.toContain(name);
  }

  // A key's panel, then the setting's again from its row.
  await page.getByTestId("key-block").first().click();
  await expect(panel).toHaveCount(0);
  await section.getByText("Members can use their own Claude subscriptions").click();
  await expect(panel).toBeVisible();

  // On a phone, the section fits.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("claude-subscriptions-switch")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByTestId("claude-subscriptions").scrollIntoViewIfNeeded();
  await shoot(page, "models-subscriptions");
});

test("F-018/c14: Insights' subscription use sums turns and tokens per member, and the figure's note reads the subscription tokens apart from spend", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto("/organization/insights");
  const section = page.getByTestId("insights-subscriptions");
  await expect(section).toContainText("Subscription use, by member");
  await expect(section).toContainText("What Claude Code tasks used on members' own Claude plans. Not counted in spend or budgets.");
  // Sam's task: two turns, 400k and 300k in, a tenth of each out; Mia's: three turns, 880k in all.
  await expect(section.getByTestId("subscription-use-row").filter({ hasText: "e2e-claude-sam" })).toHaveText(/e2e-claude-sam\s*1\s*2\s*770\.0k/);
  await expect(section.getByTestId("subscription-use-row").filter({ hasText: "e2e-claude-mia" })).toHaveText(/e2e-claude-mia\s*1\s*3\s*880\.0k/);
  await expect(section.getByTestId("subscription-use-total")).toHaveText(/^\d+ members?\s*\d+\s*\d+\s*[\d.]+[kMB]?$/);
  await expect(page.locator('[data-figure="spend"]').getByTestId("figure-subscription-note")).toHaveText(/^and [\d.]+[kMB]? on subscriptions$/);
  await expect(page.getByTestId("insights-not-in-spend")).toHaveText(/^Not in spend: [\d.]+[kMB]? tokens paid by members' own Claude plans, not .+'s keys\.$/);
  await expectNoHorizontalScroll(page);
  await shoot(page, "insights-subscriptions");
  await page.setViewportSize({ width: 390, height: 844 });
  await section.scrollIntoViewIfNeeded();
  await expectNoHorizontalScroll(page);
  await shoot(page, "insights-subscriptions");
});

test("F-018/c11: Insights' subscription use: a member with two subscriptions is one row; no percentage, limit, reset or subscription name on the page", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await signIn(page);
  await page.goto("/organization/insights");
  const section = page.getByTestId("insights-subscriptions");
  // Sam's turns were paid by Work, then Personal: one row.
  await expect(section.getByTestId("subscription-use-row").filter({ hasText: "e2e-claude-sam" })).toHaveCount(1);
  const sectionText = await section.innerText();
  const noteText = await page.getByTestId("insights-not-in-spend").innerText();
  for (const text of [sectionText, noteText]) {
    expect(text).not.toMatch(/\d\s*%/);
    expect(text).not.toMatch(/\bresets?\b|\blimits?\b/i);
  }
  const pageText = await page.locator("body").innerText();
  for (const name of ["Work", "Personal", "Mia's Max", "Raj's Pro"]) expect(pageText).not.toContain(name);
});

test("F-018/c18: Home's model step offers two ways, and done by a subscription names the profile", { tag: "@desktop-only" }, async ({ page }) => {
  const { subscriptionProfileId } = await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await firstRunSetup(page, { state: "open", claude: null });
  await page.goto("/");
  const step = page.locator('[data-step="model-provider"]');
  await expect(step).toContainText("Add a key from Anthropic, OpenRouter or another provider, and ostra checks it. Or connect your own Claude subscription to run Claude Code now, and add a provider later.");
  await expect(step.getByRole("link", { name: "Add a provider" })).toHaveAttribute("href", "/organization/models");
  const claudeWay = step.getByRole("link", { name: "Connect your Claude subscription" });
  await expect(claudeWay).toHaveAttribute("href", "/account/claude");
  await expectNoHorizontalScroll(page);
  await shoot(page, "setup-checklist-claude");
  await page.setViewportSize({ width: 390, height: 844 });
  await step.scrollIntoViewIfNeeded();
  await expectNoHorizontalScroll(page);
  await shoot(page, "setup-checklist-claude");
  await claudeWay.click();
  await page.waitForURL((url) => url.pathname === "/account/claude");

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.setViewportSize({ width: 1440, height: 956 });
  await firstRunSetup(page, { state: "done", claude: { profileId: subscriptionProfileId, profileName: "Claude Code" } });
  await page.goto("/");
  await expect(step).toHaveAttribute("data-state", "done");
  await expect(step).toContainText("Your Claude subscription is connected. New projects start on the profile Claude Code, paid by each member's own plan. A provider can come later, for OpenCode and other models.");
  await expect(step.getByRole("link", { name: "Connect your Claude subscription" })).toHaveCount(0);
  await shoot(page, "setup-checklist-claude-done");
});

test("F-018/c16: a member's needs-you row per ending subscription, naming it, from two weeks before its end, gone after its renewal", { tag: "@desktop-only" }, async ({ page }) => {
  await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page, "e2e-claude-sam", e2eAdmin.password);
  // Sam's Personal ends in ten days; Work in three hundred.
  await page.goto("/needs-you");
  const rows = page.getByTestId("claude-ending-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveText(/^Sign in to Claude again for PersonalAccount › Claude · ends \d{1,2} [A-Z][a-z]{2}( \d{4})?$/);
  await expect(rows.first().getByRole("link")).toHaveAttribute("href", "/account/claude");
  await shoot(page, "claude-ending-needs-you");

  // Renewed: a new end a year on, and the row goes.
  await runSeed({ samPersonalEndsInDays: 365 });
  await page.goto("/needs-you");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("claude-ending-row")).toHaveCount(0);
  await runSeed();
});

test("F-018/c3: a runner's Agents lead with a plain line; the table keeps the version at the pin, the state, the image; History names the agent", { tag: "@desktop-only" }, async ({ page }) => {
  const { runners } = await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto(`/organization/runners/${runners.preparing}`);
  const agents = page.getByTestId("runner-agents");
  await expect(page.getByTestId("agents-lead")).toHaveText("Ready for OpenCode. Getting Claude Code ready: step 4 of 6.");
  const claude = agents.locator('tr[data-agent="claude-code"]');
  await expect(claude).toContainText("Claude Code0.116.0Getting readybuilding…");
  await expect(agents.locator('tr[data-agent="opencode"]')).toContainText("OpenCode2.3.2Readycomes with the runner");
  await expect(agents.locator('tr[data-agent-details="claude-code"]')).toContainText("Step 4 of 6: installing Claude Code");
  await expect(agents.locator('tr[data-agent-details="claude-code"]')).toContainText("Downloaded under Anthropic's terms, not shipped with ostra. Terms");
  // Getting ready: nothing to press.
  await expect(claude.getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("runner-history")).toContainText("Claude Code 0.116.0 couldn't be set up: building its image failed");
  await expect(page.getByTestId("runner-panel")).toContainText("Agent imagesBase—Built herenone yet");
  await expectNoHorizontalScroll(page);
  await shoot(page, "runner-agents-claude");
  // The version's tooltip: the packages at the pin.
  await claude.getByTestId("agent-version").hover();
  await expect(page.getByRole("tooltip")).toHaveText("claude-agent-acp 0.116.0 · claude-agent-sdk 0.3.337 · sdk 2.13.2");

  // Ready on its agent image: the digest opens the whole one, the image's name and Copy.
  await page.goto(`/organization/runners/${runners.ready}`);
  await expect(page.getByTestId("agents-lead")).toHaveText("Ready for OpenCode and Claude Code.");
  await expect(agents.locator('tr[data-agent="claude-code"]')).toContainText("Readyagent imagesha256:4be17d0…");
  await expect(page.getByTestId("runner-history")).toContainText("Claude Code 0.116.0 ready");
  await expect(page.getByTestId("runner-panel")).toContainText("Agent imagesBasesha256:9c41e2a…Built here1 image");
  await agents.locator('tr[data-agent="claude-code"]').getByTestId("agent-digest").click();
  const pop = page.getByTestId("agent-digest-pop");
  await expect(pop).toContainText("The agent imagesha256:4be17d0c83a5e9f21b6d7a40c58e3f92d1b7a6c4e0f3d5b2a9c8e7f6d5c4b3a2ostra-agent-claude-code:0.116.0-9c41e2a07d3bCopy");
  await shoot(page, "runner-agents-ready");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);

  // A host runner: the install's folder, relative to its data folder.
  await page.goto(`/organization/runners/${runners.host}`);
  await expect(agents.locator('tr[data-agent="claude-code"]')).toContainText("Ready<data>/agents/claude-code/0.116.0");
  await expect(agents).toContainText("Downloaded under Anthropic's terms, into this runner's data folder. Terms");
  await expect(page.getByTestId("runner-panel")).toContainText("AgentsAgents folder<data>/agents");

  // An older runner runs OpenCode only.
  await page.goto(`/organization/runners/${runners.older}`);
  await expect(page.getByTestId("agents-older")).toHaveText("This runner's version runs OpenCode only. Update it to run Claude Code too. How to update");
});

test("F-018/c3: Set up now and Try again ask the runner through runners.prepareAgent; offline, Set up now waits", { tag: "@desktop-only" }, async ({ page }) => {
  const { runners } = await seed();
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await page.goto(`/organization/runners/${runners.available}`);
  await expect(page.getByTestId("agents-lead")).toHaveText("Ready for OpenCode. Claude Code isn't set up here yet.");
  const setUp = page.getByRole("button", { name: "Set up Claude Code now" });
  const asked = page.waitForResponse((response) => response.url().includes("runners.prepareAgent"));
  await setUp.click();
  const answer = await asked;
  expect(answer.ok()).toBe(true);
  expect(JSON.stringify(await answer.json())).toContain('"sent":true');
  // Asked: it reads Setting up… until the runner reports the agent another way.
  await expect(page.locator('tr[data-agent="claude-code"]').getByRole("button")).toHaveText("Setting up…");
  await expect(page.locator('tr[data-agent="claude-code"]').getByRole("button")).toBeDisabled();

  await page.goto(`/organization/runners/${runners.failed}`);
  await expect(page.getByTestId("agents-lead")).toHaveText("Ready for OpenCode. Claude Code couldn't be set up.");
  await expect(page.locator('tr[data-agent-details="claude-code"]')).toContainText("Building its image failed: npm exited with code 1.");
  const again = page.waitForResponse((response) => response.url().includes("runners.prepareAgent"));
  await page.getByRole("button", { name: "Try setting up Claude Code again" }).click();
  expect((await again).ok()).toBe(true);
  await expect(page.locator('tr[data-agent="claude-code"]').getByRole("button")).toHaveText("Setting up…");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const block = page.locator('li[data-agent-block="claude-code"]');
  await expect(block).toContainText("Building its image failed: npm exited with code 1.");
  const full = block.getByRole("button", { name: "Try setting up Claude Code again" });
  await expect(full).toBeVisible();
  expect((await full.boundingBox())?.height).toBe(44);
  await expectNoHorizontalScroll(page);
  await page.getByTestId("runner-agents").scrollIntoViewIfNeeded();
  await shoot(page, "runner-agents-claude");

  await page.setViewportSize({ width: 1440, height: 956 });
  await page.goto(`/organization/runners/${runners.offline}`);
  const waits = page.locator('tr[data-agent="claude-code"]').getByRole("button", { name: "Set up Claude Code now" });
  await expect(waits).toBeDisabled();
  await page.locator('tr[data-agent="claude-code"]').getByTestId("agent-offline").hover();
  await expect(page.getByRole("tooltip")).toHaveText("It's offline. It sets the agent up when it connects and a task needs it.");
});
