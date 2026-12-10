import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { readStack, signIn } from "./helpers.ts";
import { e2eRepo } from "./settings.ts";

// F-018 (milestone 12, ticket 15): New task with the built-in "Claude Code" profile, paid by the
// member's own Claude subscriptions (`seed-claude-world.ts`, which makes the profile as a first
// connect does). The line under the box for each scene; Paid by in the box with two allowed, its
// menu, and a pinned choice that reaches the task; the panel's Paid by; Start task dimmed when none
// can pay. `OSTRA_E2E_SHOTS` names a folder for the screenshots compared with the targets
// (app-targets/m12-claude-code/new-task-claude*).

const run = promisify(execFile);
const cwd = path.resolve(import.meta.dirname, "..");
const shots = process.env["OSTRA_E2E_SHOTS"];

type Scene = "three" | "none" | "near" | "one-near" | "all-ended";

const worldSchema = z.object({ subscriptions: z.record(z.string(), z.string()), profileId: z.string() });

const seed = async (scene: Scene) => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-claude-world.ts"), JSON.stringify({ databaseUrl, scene, profile: true })], { cwd });
  return worldSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const pinSchema = z.object({ claudeSubscriptionPinId: z.string().nullable(), profileName: z.string().nullable() });

const readPin = async (taskId: string) => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "read-task.ts"), JSON.stringify({ databaseUrl, taskId })], { cwd });
  return pinSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

/** New task on the e2e repo's project, with the Claude Code profile picked. */
const openWithClaude = async (page: Page) => {
  await page.goto("/tasks/new");
  await page.getByTestId("pick-project").click();
  await page.getByRole("listbox", { name: "Pick the project" }).getByRole("button", { name: e2eRepo.name, exact: true }).click();
  await page.getByTestId("agent-profile").click();
  await page.locator('[data-profile="Claude Code"]').click();
  await expect(page.getByTestId("agent-profile-name")).toHaveText("Claude Code");
};

const line = (page: Page) => page.getByTestId("claude-line");
const start = (page: Page) => page.locator('[data-action="start-task"]');

test.describe.configure({ mode: "serial" });

test("F-018/c9, c16: none connected, and every sign-in ended, say why and dim Start task; a key's profile has no line", async ({ page }) => {
  await signIn(page);
  await seed("none");
  await openWithClaude(page);
  await page.getByLabel("Prompt").fill("Add a docs/claude.md");
  await expect(line(page)).toHaveText("Connect your Claude subscription to use this profile. Connect it →");
  await expect(start(page)).toBeDisabled();
  await expect(page.getByTestId("paid-by-row")).toHaveText("Your Claude subscription");
  await expect(page.getByTestId("new-task-properties")).toContainText("not connected");

  await seed("all-ended");
  await page.reload();
  await openWithClaude(page);
  await page.getByLabel("Prompt").fill("Add a docs/claude.md");
  await expect(line(page)).toContainText("Your Claude sign-in ended on");
  await expect(line(page).getByRole("link", { name: "Renew it →" })).toHaveAttribute("href", "/account/claude");
  await expect(start(page)).toBeDisabled();

  // Back on the project's default profile, paid by a key: no line, and Start task can start.
  await page.getByTestId("agent-profile").click();
  await page.getByRole("menuitem").first().click();
  await expect(line(page)).toHaveCount(0);
  await expect(start(page)).toBeEnabled();
});

test("F-018/c11: the line from 90% is amber only where the task may pause: pinned, or with none to move to", async ({ page }) => {
  await signIn(page);
  await seed("near");
  await openWithClaude(page);
  await expect(line(page)).toContainText("Starts on Work: 94% of this session used · moves to Personal at the limit");
  await expect(line(page)).toHaveAttribute("data-tone", "plain");

  await page.getByTestId("paid-by").click();
  await page.getByRole("menuitemradio", { name: /^Work/ }).click();
  await expect(line(page)).toContainText("Nearly used: pinned to Work, this task may pause until");
  await expect(line(page)).toHaveAttribute("data-tone", "warn");

  await seed("one-near");
  await page.reload();
  await openWithClaude(page);
  await expect(line(page)).toContainText("Nearly used: this task may pause until");
  await expect(page.getByTestId("paid-by")).toHaveCount(0);
});

test("F-018/c13: Paid by shows with two allowed, defaults to Automatic in the member's order, and a pinned choice reaches the task", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop composer; the phone's is in the shots");
  await signIn(page);
  const world = await seed("three");
  await openWithClaude(page);
  await expect(page.getByTestId("paid-by")).toHaveText("Automatic· Work, then Personal");
  await expect(line(page)).toContainText("Starts on Work: 62% of this session used · resets");
  await expect(page.getByTestId("new-task-properties")).toContainText("Your subscriptions");
  await expect(page.getByTestId("what-happens-next")).toContainText("Claude Code works on its own branch, paid by Work, or by Personal when Work is at a limit.");

  // The menu: Automatic, then each allowed one; Northwind is kept to billing-platform.
  await page.getByTestId("paid-by").click();
  await expect(page.getByTestId("paid-by-foot")).toContainText(`Northwind isn't used for ${e2eRepo.name}.`);
  await page.getByRole("menuitemradio", { name: /^Personal/ }).click();
  await expect(page.getByTestId("paid-by")).toHaveText("Personal· pinned");
  await expect(line(page)).toContainText("Pinned to Personal: 18% of this session used");

  await page.getByLabel("Prompt").fill("Add a docs/claude.md that says who pays");
  await start(page).click();
  await page.waitForURL(/\/tasks\/[0-9a-f-]{36}$/);
  const taskId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  expect(await readPin(taskId)).toEqual({ claudeSubscriptionPinId: world.subscriptions["Personal"] ?? "", profileName: "Claude Code" });
});

// ── The side-by-side shots (OSTRA_E2E_SHOTS): the targets' screens at their sizes, both themes ─────

const shoot = async (page: Page, name: string) => {
  if (shots === undefined) return;
  await mkdir(shots, { recursive: true });
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((value) => { document.documentElement.setAttribute("data-theme", value); }, theme);
    await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`), scale: "css" });
  }
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
};

test("the targets' shots: New task with Claude Code, and the phone's amber line", async ({ page, isMobile }) => {
  test.skip(shots === undefined || isMobile, "OSTRA_E2E_SHOTS names the folder for the side-by-side shots");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await seed("three");
  await openWithClaude(page);
  await page.getByLabel("Prompt").fill('The history panel needs a search box: filter past results by expression or value as you type, keep the match highlighted, and show "No results" when nothing matches. Keep it keyboard-first, as the rest of the panel is.');
  await expect(line(page)).toBeVisible();
  await shoot(page, "new-task-claude");
  await seed("one-near");
  await page.setViewportSize({ width: 390, height: 844 });
  await openWithClaude(page);
  await page.getByLabel("Prompt").fill('The history panel needs a search box: filter past results by expression or value as you type, and show "No results" when nothing matches.');
  await expect(line(page)).toBeVisible();
  await shoot(page, "new-task-claude-phone");
});
