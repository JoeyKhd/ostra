import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { expectNoHorizontalScroll, hydrated, readStack, signIn } from "./helpers.ts";

// F-018 (milestone 12, ticket 14): Account › Claude over the stack. The seeded member's three
// subscriptions in their order (`seed-claude-world.ts`); renaming one in place; reordering from the
// keyboard, kept after a reload; Use for; Connect another by Sign in with Claude against the fake
// token endpoint (`library-fetch.ts`), the same account refused, a refused code; the paste
// fallback's refusal; Disconnect, which asks first; Renew and an ended sign-in. claude.ai's page
// itself is never reached: the browser's request for it is answered here. `OSTRA_E2E_SHOTS` names
// a folder for the screenshots compared with the targets (app-targets/m12-claude-code/claude-*).

const run = promisify(execFile);
const cwd = path.resolve(import.meta.dirname, "..");
const shots = process.env["OSTRA_E2E_SHOTS"];

const worldSchema = z.object({ subscriptions: z.record(z.string(), z.string()), billing: z.string() });

const seed = async (scene: "three" | "none" | "ending" | "ended" = "three") => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-claude-world.ts"), JSON.stringify({ databaseUrl, scene })], { cwd });
  return worldSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

/** claude.ai's sign-in page, as the new tab opens it: answered here, never fetched. */
const fakeClaudeSite = async (page: Page) => {
  await page.context().route(/^https:\/\/(claude\.com|claude\.ai|platform\.claude\.com)\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Claude</title>" }));
};

const names = (page: Page) => page.getByTestId("claude-subscriptions").getByTestId("claude-name").allInnerTexts();

/** Signs in with Claude: the button opens claude.ai's page in a new tab; its address holds the state the code comes back with. */
const startSignIn = async (page: Page): Promise<string> => {
  const popup = page.waitForEvent("popup");
  await page.getByTestId("claude-sign-in").click();
  const tab = await popup;
  await tab.waitForURL(/claude\.com/);
  const state = new URL(tab.url()).searchParams.get("state") ?? "";
  await tab.close();
  expect(state).not.toBe("");
  return state;
};

test.describe.configure({ mode: "serial" });

test("F-018/c7: the list in the member's order, each row's name, account, meters, state and Use for; renamed in place; reordered from the keyboard", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop list; the phone's has its own test");
  await signIn(page);
  await seed();
  await page.goto("/account/claude");
  await expect(page.getByRole("heading", { level: 1, name: "Claude" })).toBeVisible();
  await expect(page.getByTestId("claude-heading")).toContainText("Account · 3 subscriptions");
  expect(await names(page)).toEqual(["Northwind", "Work", "Personal"]);
  const work = page.getByTestId("claude-subscription").filter({ has: page.getByTestId("claude-name").getByText("Work", { exact: true }) });
  await expect(work).toContainText("sam.rivera@acme.dev");
  await expect(work).toContainText("5-hour session");
  await expect(work).toContainText("62%");
  await expect(work).toContainText("This week");
  await expect(work).toContainText("38%");
  await expect(work.getByTestId("claude-as-of")).toContainText("As of");
  await expect(work.getByTestId("claude-state")).toHaveText("Ready");
  await expect(work.getByTestId("claude-use-for")).toHaveText("All projects");
  await expect(page.getByTestId("claude-subscription").first().getByTestId("claude-use-for")).toContainText("billing-platform");
  await expect(page.getByText("Refresh")).toHaveCount(0);

  // Renamed in place.
  await work.getByTestId("claude-rename").click();
  const field = page.getByTestId("claude-name-field");
  await field.fill("Acme seat");
  await field.press("Enter");
  await expect(page.getByTestId("claude-subscriptions")).toContainText("Acme seat");

  // From the keyboard: Space lifts, ↓ moves, Space drops and saves; the order stays after a reload.
  const handle = page.getByRole("button", { name: "Move Acme seat" });
  await hydrated(handle);
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("claude-live")).toContainText("Acme seat lifted, at position 2 of 3");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("claude-live")).toHaveText("Acme seat moved to position 3 of 3.");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("claude-live")).toHaveText("Order saved. Tasks try Northwind first.");
  await page.reload();
  await expect.poll(() => names(page)).toEqual(["Northwind", "Personal", "Acme seat"]);

  // Use for: chosen projects, strict.
  const personal = page.getByTestId("claude-subscription").filter({ has: page.getByTestId("claude-name").getByText("Personal", { exact: true }) });
  await personal.getByTestId("claude-use-for").click();
  const menu = page.getByTestId("claude-use-for-menu");
  await expect(menu).toContainText("Tasks in other projects never use Personal, even when your others are at their limits.");
  await menu.getByRole("radio", { name: "Chosen projects" }).click();
  await menu.getByRole("checkbox").first().click();
  await page.keyboard.press("Escape");
  await expect(personal.getByTestId("claude-use-for")).not.toHaveText("All projects");
});

test("F-018/c6: Connect another by Sign in with Claude, the same account refused, a refused code, and the paste fallback", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop steps");
  await fakeClaudeSite(page);
  await signIn(page);
  await seed();
  await page.goto("/account/claude");
  await hydrated(page.getByTestId("claude-add"));
  await page.getByTestId("claude-add").click();
  await expect(page.getByTestId("claude-connect-steps")).toContainText("Connect another subscription");

  // A new account: it goes last, its name field open with the email in it.
  let state = await startSignIn(page);
  await expect(page.getByTestId("claude-connect-steps")).toHaveAttribute("data-stage", "code");
  await expect(page.getByTestId("claude-started")).toContainText("Started at");
  await page.getByTestId("claude-code-field").fill(`dana#${state}`);
  await page.getByTestId("claude-connect").click();
  await expect(page.getByTestId("claude-connected")).toHaveText("Connected as dana@claude.example. Tasks try it after Personal.");
  await expect(page.getByTestId("claude-name-field")).toHaveValue("dana@claude.example");
  await expect(page.getByTestId("claude-name-help")).toContainText("Name it, such as Personal");
  await page.getByTestId("claude-name-field").fill("Client");
  await page.getByTestId("claude-name-field").press("Enter");
  await expect.poll(() => names(page)).toEqual(["Northwind", "Work", "Personal", "Client"]);

  // The same account again: refused, naming the one it is.
  await page.getByTestId("claude-add").click();
  state = await startSignIn(page);
  await page.getByTestId("claude-code-field").fill(`dana#${state}`);
  await page.getByTestId("claude-connect").click();
  await expect(page.getByTestId("claude-connect-error")).toHaveText("This Claude account is already connected as Client. To add another, sign out at claude.ai, then sign in with Claude again.");
  // The field cleared on the send: nothing keeps the code.
  await expect(page.getByTestId("claude-code-field")).toHaveValue("");

  // A code Claude refuses.
  await page.getByRole("button", { name: "Start again" }).click();
  state = await startSignIn(page);
  await page.getByTestId("claude-code-field").fill(`refused#${state}`);
  await page.getByTestId("claude-connect").click();
  await expect(page.getByTestId("claude-connect-error")).toHaveText("Claude didn't accept the code: it was used already, or it expired. Sign in with Claude again for a new one.");

  // The paste fallback: a token that isn't one is refused before anything is asked of Claude.
  await page.getByRole("button", { name: "Start again" }).click();
  await page.getByTestId("claude-paste-instead").click();
  await expect(page.getByTestId("claude-connect-steps")).toContainText("Paste a token from claude setup-token");
  await page.getByTestId("claude-token-field").fill("hello");
  await page.getByTestId("claude-connect").click();
  await expect(page.getByTestId("claude-connect-error")).toContainText("That isn't a Claude Code token");
  await expect(page.getByTestId("claude-token-field")).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("claude-connect-steps")).toHaveCount(0);
});

test("F-018/c15: Disconnect asks first, names where the tasks go, then forgets the sign-in", async ({ page, isMobile }) => {
  test.skip(isMobile, "the row's own Disconnect; the phone's is in its menu");
  await signIn(page);
  await seed();
  await page.goto("/account/claude");
  const work = page.getByTestId("claude-subscription").filter({ has: page.getByTestId("claude-name").getByText("Work", { exact: true }) });
  await hydrated(work.getByTestId("claude-disconnect"));
  await work.getByTestId("claude-disconnect").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Disconnect Work?");
  await expect(dialog).toContainText("ostra forgets this sign-in.");
  await expect(dialog).toContainText("No task of yours is running on it.");
  await expect(dialog).toContainText("To end it at Claude too, revoke it at claude.ai");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  expect(await names(page)).toEqual(["Northwind", "Work", "Personal"]);
  await work.getByTestId("claude-disconnect").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect.poll(() => names(page)).toEqual(["Northwind", "Personal"]);
});

test("F-018/c16: an ending sign-in shows Renew; an ended one makes Sign in with Claude its action", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop rows");
  await signIn(page);
  await seed("ending");
  await page.goto("/account/claude");
  const work = page.getByTestId("claude-subscription").filter({ has: page.getByTestId("claude-name").getByText("Work", { exact: true }) });
  await expect(work.getByTestId("claude-state")).toContainText("Sign-in ends");
  await expect(work.getByTestId("claude-renew")).toBeVisible();
  await expect(work.getByTestId("claude-row-note")).toContainText("Work's sign-in ends on");
  await seed("ended");
  await page.reload();
  await expect(work.getByTestId("claude-state")).toContainText("Sign-in ended");
  await expect(work.getByTestId("claude-sign-in-again")).toBeVisible();
  await expect(work.getByTestId("claude-row-note")).toContainText("Tasks skip Work and use Northwind until you sign in again.");
});

test("F-018/c7: on a phone each row is a block, with Move up, Move down, Rename and Disconnect in its menu", async ({ page, isMobile }) => {
  test.skip(!isMobile, "the phone's rows");
  await signIn(page);
  await seed();
  await page.goto("/account/claude");
  await expect(page.getByTestId("claude-subscription")).toHaveCount(3);
  await expectNoHorizontalScroll(page);
  const menu = page.getByRole("button", { name: "More for Personal" });
  await hydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect.poll(() => names(page)).toEqual(["Northwind", "Personal", "Work"]);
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

test("the targets' shots: connected, connecting, the code, and the phone", async ({ page, isMobile }) => {
  test.skip(shots === undefined || isMobile, "OSTRA_E2E_SHOTS names the folder for the side-by-side shots");
  test.setTimeout(120_000);
  await fakeClaudeSite(page);
  await page.setViewportSize({ width: 1440, height: 956 });
  await signIn(page);
  await seed();
  await page.goto("/account/claude");
  await expect(page.getByTestId("claude-subscription")).toHaveCount(3);
  await shoot(page, "claude-connected");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "claude-connected-phone");
  await page.setViewportSize({ width: 1440, height: 956 });
  await seed("none");
  await page.goto("/account/claude");
  await hydrated(page.getByTestId("claude-sign-in"));
  await shoot(page, "claude-connect");
  await startSignIn(page);
  await page.getByTestId("claude-code-field").fill("Vt8kQ2mZr4pLx7NwHc3BfY9sKd2qR6tJ0uMeXa5Wg1#a91c7e4f0b6d2c8e1f5a3b7d9c0e4f2a6b8d");
  await shoot(page, "claude-code");
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, "claude-code-phone");
});
