import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { z } from "zod";

import { openPrSummary, readStack, setFold, signIn } from "./helpers.ts";
import { settleRoute } from "./routes.ts";
import { e2eAdmin } from "./settings.ts";

// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`): the pull request bar on the
// targets' recorded scenes that `seed-thread-world.ts` writes into the stack's database. S2,
// `CALC-192` with PR #483 and its checks running: the bar sits directly above the message box at
// its width, stays while the thread scrolls and sits above the watcher's bar; S3, the AI review of
// it, has none. Its summary and the panel's Details start closed and stay as the member leaves
// them. Once the checks pass and Alex Kim is asked while Priya Shah approved (`seed-pr-bar.ts`), the
// bar, its summary, the header and the message box read as the targets' main screen, and at phone
// width the bar is a 48px row that opens a sheet. `OSTRA_E2E_SHOTS` names a folder for the
// screenshots compared side by side with the targets, at 1440 × 956 in both themes and at
// 390 × 844.

test.describe.configure({ mode: "serial" });

const run = promisify(execFile);
const shots = process.env["OSTRA_E2E_SHOTS"];
const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const webDir = path.resolve(import.meta.dirname, "..");

const worldSchema = z.object({
  username: z.string(),
  tasks: z.object({ s2: z.string(), s3: z.string() }),
  now: z.object({ s2: z.number(), s3: z.number() }),
});
type World = z.infer<typeof worldSchema>;

/** The pictures the seed stores (the scenes' captures and Sam's mock): plain pages, at their sizes. */
const takePictures = async (browser: Browser): Promise<{ readonly mock: string; readonly desktop: string; readonly phone: string }> => {
  const folder = await mkdtemp(path.join(tmpdir(), "ostra-e2e-pr-bar-"));
  const context = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await context.newPage();
  const png = async (name: string, width: number, height: number): Promise<string> => {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><body style="margin:0;background:#f4f5f8;font:14px system-ui"><header style="padding:12px 16px;background:#fff"><b>Tally</b></header></body>`);
    const file = path.join(folder, `${name}.png`);
    await writeFile(file, await page.screenshot({ type: "png" }));
    return file;
  };
  const pictures = { mock: await png("mock", 1440, 900), desktop: await png("desktop", 1280, 800), phone: await png("phone", 390, 844) };
  await context.close();
  return pictures;
};

let world: World;
let databaseUrl: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  databaseUrl = (await readStack()).databaseUrl;
  const files = { ...(await takePictures(browser)), docx: path.join(repoRoot, "e2e", "m9-attachments", "fixtures", "history-panel-spec.docx") };
  const tag = `prbar-${Date.now().toString(36)}`;
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-thread-world.ts"), JSON.stringify({ databaseUrl, password: e2eAdmin.password, tag, files })], { cwd: webDir });
  world = worldSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
});

const viewports = { desktop: { width: 1440, height: 956 }, phone: { width: 390, height: 844 } } as const;

/** S2's page, signed in as one of the scenes' members, its clock at the scene's moment, in UTC as the targets draw it. */
const openS2 = async (browser: Browser, { viewport = viewports.desktop, as = "" }: { readonly viewport?: { readonly width: number; readonly height: number }; readonly as?: "" | "-alex" } = {}): Promise<Page> => {
  // At the targets' scale (2x), so the shots sit beside them pixel for pixel.
  const context = await browser.newContext({ viewport, timezoneId: "UTC", deviceScaleFactor: 2, ...(viewport.width < 640 ? { isMobile: true, hasTouch: true } : {}) });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(world.now.s2));
  await signIn(page, `${world.username}${as}`, e2eAdmin.password);
  await page.goto(`/tasks/${world.tasks.s2}`);
  await settleRoute(page);
  await page.locator("[data-part='thread-column'] [data-message-id]").first().waitFor();
  return page;
};

/** The page in both themes, for the side-by-side check against the targets. */
const shoot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.mouse.move(0, 0);
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((value) => { document.documentElement.setAttribute("data-theme", value); }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shots, `pr-bar-${name}-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
};

/** `seed-pr-bar.ts` on S2: its reviewers and review summary, or with `state` only the task's state. */
const prBarSeed = async (extra: { readonly state?: "running" | "in_review" } = {}): Promise<void> => {
  await run(process.execPath, [path.join(import.meta.dirname, "seed-pr-bar.ts"), JSON.stringify({ databaseUrl, taskId: world.tasks.s2, username: world.username, ...extra })], { cwd: webDir });
};

const boxOf = async (page: Page, selector: string): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }> => {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`${selector} isn't on the page`);
  return box;
};

test("F-155/c1: the bar sits directly above the message box at its width, stays while the thread scrolls and above the watcher's bar; an AI review task has none", { tag: "@desktop-only" }, async ({ browser }) => {
  const page = await openS2(browser);
  const bar = page.locator("[data-part='pr-bar']");
  await expect(bar).toHaveCount(1);
  await expect(bar).toHaveAttribute("aria-label", "Pull request #483");
  const [barBox, composerBox] = [await boxOf(page, "[data-part='pr-bar']"), await boxOf(page, "[data-part='composer']")];
  expect(Math.abs(barBox.x - composerBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(barBox.width - composerBox.width)).toBeLessThanOrEqual(1);
  const gap = composerBox.y - (barBox.y + barBox.height);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(12);
  // The thread scrolls to its start: the bar stays where it was.
  await page.locator("[data-part='thread-column']").evaluate((column) => { column.parentElement?.scrollTo({ top: 0 }); });
  await expect(page.locator("[data-part='thread-column'] [data-message-id]").first()).toBeInViewport();
  expect(await boxOf(page, "[data-part='pr-bar']")).toEqual(barBox);
  await shoot(page, "checks-running");
  await page.context().close();

  // A member who watches while a turn is under way (any member may reopen a task in review, so the
  // watcher's bar shows while it runs): the bar sits above the watcher's bar.
  await prBarSeed({ state: "running" });
  const watcher = await openS2(browser, { as: "-alex" });
  const notDriver = watcher.locator("[data-part='not-driver']");
  await expect(notDriver).toBeVisible();
  const [watchBar, watchLine] = [await boxOf(watcher, "[data-part='pr-bar']"), await boxOf(watcher, "[data-part='not-driver']")];
  expect(watchBar.y + watchBar.height).toBeLessThanOrEqual(watchLine.y + 1);
  await watcher.context().close();
  await prBarSeed({ state: "in_review" });

  // S3, the AI review of PR #483: no bar.
  const context = await browser.newContext({ viewport: viewports.desktop, timezoneId: "UTC" });
  const review = await context.newPage();
  await review.clock.setFixedTime(new Date(world.now.s3));
  await signIn(review, world.username, e2eAdmin.password);
  await review.goto(`/tasks/${world.tasks.s3}`);
  await settleRoute(review);
  await expect(review.locator("[data-part='thread-column']")).toBeVisible();
  await expect(review.locator("[data-part='pr-bar']")).toHaveCount(0);
  await context.close();
});

test("F-155/c5: the summary and Details start closed, and stay as the member leaves them, across a reload", { tag: "@desktop-only" }, async ({ browser }) => {
  const page = await openS2(browser);
  const summary = page.locator("[data-action='pr-summary']");
  const details = page.locator("[data-action='details-fold']");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("[data-part='pr-summary']")).toHaveCount(0);
  await setFold(page, "pr-summary", true);
  await setFold(page, "details-fold", true);
  await expect(page.locator("[data-part='pr-summary']")).toBeVisible();
  // Open, the bar's head names the PR's title instead of the headline.
  await expect(summary).toContainText("Add a history panel");
  await expect(page.locator("[data-part='pr-bar'] [data-part='pr-headline']")).toHaveCount(0);
  await page.reload();
  await settleRoute(page);
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("task-tokens")).toBeVisible();
  // Closed again, they stay closed.
  await setFold(page, "pr-summary", false);
  await setFold(page, "details-fold", false);
  await page.reload();
  await settleRoute(page);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("task-tokens")).toBeHidden();
  await page.context().close();
});

test("F-155/c2,c4,c8: with the checks passed, Alex Kim asked and Priya Shah's approval, the bar, its summary, the header and the message box read as the targets", { tag: "@desktop-only" }, async ({ browser }) => {
  await run(process.execPath, [path.join(import.meta.dirname, "seed-thread-ci.ts"), JSON.stringify({ databaseUrl, taskId: world.tasks.s2, state: "passed" })], { cwd: webDir });
  await prBarSeed();
  const page = await openS2(browser);
  const bar = page.locator("[data-part='pr-bar']");
  await expect(bar.locator("[data-part='pr-headline']")).toHaveText("Waiting for Alex Kim to review on GitHub");
  await expect(bar.locator("[data-action='pr-open']")).toContainText("Open on GitHub");
  await expect(page.getByTestId("task-doing")).toHaveText("In review · waiting for Alex Kim on GitHub");
  await expect(page.getByRole("textbox", { name: "Message the agent" })).toHaveAttribute("placeholder", "Ask for a change. It goes to PR #483.");
  await shoot(page, "waiting");

  await openPrSummary(page);
  await expect(bar.locator("[data-part='pr-summary-sentence']")).toHaveText("Priya Shah approved. Once Alex Kim approves, it's ready to merge.");
  await expect(bar.locator("[data-meter='checks']")).toHaveText(/^Checks\s*Passed$/);
  await expect(bar.locator("[data-meter='approvals']")).toHaveText(/^Approvals\s*1 of 2$/);
  await expect(bar.locator("[data-meter='comments']")).toHaveCount(0);
  await expect(bar.locator("[data-reviewer='Alex Kim']")).toContainText("Waiting");
  await expect(bar.locator("[data-reviewer='Priya Shah']")).toContainText("Approved");
  await expect(bar.locator("[data-part='pr-rule']")).toHaveText("OpenCode never merges. You or a teammate merge on GitHub.");
  await shoot(page, "waiting-open");
  await setFold(page, "pr-summary", false);

  // The panel: its plain rows, and Details open.
  await setFold(page, "details-fold", true);
  await page.getByTestId("task-details").scrollIntoViewIfNeeded();
  await shoot(page, "details");
  await setFold(page, "details-fold", false);
  await page.context().close();
});

test("F-155/c9: on a phone the bar is a 48px row that opens a sheet with the summary and a full-width button, every target at least 44px", { tag: "@desktop-only" }, async ({ browser }) => {
  const page = await openS2(browser, { viewport: viewports.phone });
  const row = page.locator("[data-part='pr-bar-row']");
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("aria-label", "Pull request #483: Waiting for Alex Kim to review on GitHub. Show the summary");
  expect((await boxOf(page, "[data-part='pr-bar-row']")).height).toBeGreaterThanOrEqual(48);
  // At the thread's end, as the target draws it: the row right over the message box.
  await page.locator("[data-part='composer']").evaluate((element) => { element.scrollIntoView({ block: "end" }); });
  await expect(row).toBeInViewport();
  await shoot(page, "phone");
  await openPrSummary(page);
  const sheet = page.locator("[data-part='pr-sheet']");
  await expect(sheet.locator("[data-part='pr-summary-head']")).toHaveText("Waiting for Alex Kim to review on GitHub");
  const button = sheet.locator("[data-action='pr-open']");
  const [buttonBox, sheetBox] = [await boxOf(page, "[data-part='pr-sheet'] [data-action='pr-open']"), await boxOf(page, "[data-part='pr-sheet']")];
  await expect(button).toBeVisible();
  expect(buttonBox.height).toBeGreaterThanOrEqual(44);
  expect(buttonBox.width).toBeGreaterThanOrEqual(sheetBox.width - 32 - 1);
  for (const target of await sheet.locator("button, a").all()) {
    const box = await target.boundingBox();
    if (box !== null && box.width > 0) expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await shoot(page, "phone-sheet");
  await page.context().close();
});
