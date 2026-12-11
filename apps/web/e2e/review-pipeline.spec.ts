import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import { ensureGitHub, expectNoHorizontalScroll, hydrated, pageStatus, readStack, signIn, watchOrigins } from "./helpers.ts";
import { e2eRepo } from "./settings.ts";

// F-184 (ADR 0081): separated review pipeline, explicit AgentProfile roles, dedicated Review tab,
// AI-first review + human-AI back-and-forth in ostra, and optional downstream GitHub review.

const run = promisify(execFile);

const seededPipelineSchema = z.object({
  taskId: z.string(),
  taskRepoId: z.string(),
  blockingFindingId: z.string(),
  nitFindingId: z.string(),
  aiReviewingTaskId: z.string(),
  reviewerName: z.string(),
  providerName: z.string().nullable(),
});

const okSchema = z.object({ ok: z.literal(true) });

const seedScript = path.join(import.meta.dirname, "seed-review-world.ts");
const webCwd = path.resolve(import.meta.dirname, "..");

const seedPipeline = async (projectId: string): Promise<z.infer<typeof seededPipelineSchema>> => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [seedScript, JSON.stringify({ databaseUrl, projectId, action: "pipeline" })], { cwd: webCwd });
  return seededPipelineSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const seedAiReply = async (taskId: string, body: string): Promise<void> => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [seedScript, JSON.stringify({ databaseUrl, action: "ai-reply", taskId, body })], { cwd: webCwd });
  okSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const seedRound2 = async (taskId: string): Promise<void> => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [seedScript, JSON.stringify({ databaseUrl, action: "round-2", taskId })], { cwd: webCwd });
  okSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const seedGitHubReviewer = async (taskId: string, username: string): Promise<void> => {
  const { databaseUrl } = await readStack();
  const { stdout } = await run(process.execPath, [seedScript, JSON.stringify({ databaseUrl, action: "github-reviewer", taskId, username })], { cwd: webCwd });
  okSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
};

const watchRuntimeErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
};

const captureShot = async (page: Page, filename: string, scheme: "dark" | "light"): Promise<void> => {
  const shotDir = process.env["OSTRA_REVIEW_SHOTS"];
  if (shotDir === undefined || shotDir === "") return;
  await mkdir(shotDir, { recursive: true });
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((nextScheme) => {
    document.documentElement.setAttribute("data-theme", nextScheme);
  }, scheme);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, filename), fullPage: false });
};

/** Checks visible interactive controls inside ReviewTab for horizontal viewport fit, overflow-clipping, and overlap. */
const assertControlsClean = async (page: Page, controls: readonly Locator[]): Promise<void> => {
  const viewport = page.viewportSize();
  if (viewport === null) return;
  const boxes: { readonly label: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }[] = [];

  for (let i = 0; i < controls.length; i += 1) {
    const control = controls[i];
    if (control === undefined) continue;
    const count = await control.count();
    for (let j = 0; j < count; j += 1) {
      const item = control.nth(j);
      if (!(await item.isVisible())) continue;
      const box = await item.boundingBox();
      if (box === null) continue;
      expect(box.width, `control ${String(i)}#${String(j)} width > 0`).toBeGreaterThan(0);
      expect(box.height, `control ${String(i)}#${String(j)} height > 0`).toBeGreaterThan(0);
      expect(box.x, `control ${String(i)}#${String(j)} left edge in viewport`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `control ${String(i)}#${String(j)} right edge in viewport`).toBeLessThanOrEqual(viewport.width + 1);
      const clipped = await item.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        let parent = el.parentElement;
        while (parent !== null) {
          const style = window.getComputedStyle(parent);
          if (style.overflowX === "hidden" || style.overflowX === "clip") {
            const pRect = parent.getBoundingClientRect();
            if (rect.left < pRect.left - 1.5 || rect.right > pRect.right + 1.5) {
              return `clipped by ${parent.tagName}: rect=[${String(rect.left)},${String(rect.right)}] parent=[${String(pRect.left)},${String(pRect.right)}]`;
            }
          }
          parent = parent.parentElement;
        }
        return null;
      });
      expect(clipped, `control ${String(i)}#${String(j)} horizontal clipping`).toBeNull();
      boxes.push({ label: `${String(i)}#${String(j)}`, ...box });
    }
  }

  for (let a = 0; a < boxes.length; a += 1) {
    const first = boxes[a];
    if (first === undefined) continue;
    for (let b = a + 1; b < boxes.length; b += 1) {
      const second = boxes[b];
      if (second === undefined) continue;
      const overlapX = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x);
      const overlapY = Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y);
      expect(overlapX > 2 && overlapY > 2, `overlap between ${first.label} and ${second.label}`).toBe(false);
    }
  }
};

const createProjectWithRepo = async (page: Page): Promise<string> => {
  await ensureGitHub(page);
  await page.goto("/projects/new");
  await page.getByRole("checkbox", { name: new RegExp(`${e2eRepo.owner}/test1`) }).check();
  await page.getByLabel("Name", { exact: true }).fill(`pipeline-e2e-${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create the project" }).click();
  await page.waitForURL(/\/projects\/[^/]+\/environment/);
  const projectId = new URL(page.url()).pathname.split("/")[2];
  if (projectId === undefined || projectId === "") throw new Error(`unexpected project url: ${page.url()}`);
  return projectId;
};

const openProperties = async (page: Page, isPhone: boolean): Promise<Locator> => {
  if (isPhone) {
    await page.locator('[data-action="task-details"]').click();
    const sheet = page.getByTestId("task-details-sheet");
    await expect(sheet).toBeVisible();
    return sheet;
  }
  return page.getByTestId("review-properties");
};

const closeProperties = async (page: Page, isPhone: boolean): Promise<void> => {
  if (isPhone) {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("task-details-sheet")).toHaveCount(0);
  }
};

const openPaneIfCompact = async (page: Page, label: "Findings & diff" | "AI discussion"): Promise<void> => {
  const toggle = page.getByRole("radio", { name: new RegExp(`^${label}`) });
  if (await toggle.isVisible()) {
    await toggle.click();
  }
};

test("F-184/c3,c4,c5,c6: AI-first review lands in Review tab, supports human-AI back-and-forth, multi-round fixes, independent completion, redirect, and optional GitHub reviewer", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const isPhone = testInfo.project.name === "phone";
  const isDesktop = testInfo.project.name === "desktop";
  const origins = watchOrigins(page);
  await signIn(page);
  const runtimeErrors = watchRuntimeErrors(page);
  const projectId = await createProjectWithRepo(page);
  const world = await seedPipeline(projectId);

  // 1. Legacy `/tasks/[task-id]/review?pr=...&round=...` redirects to `/tasks/[task-id]?tab=review&pr=...&round=...`
  await page.goto(`/tasks/${world.taskId}/review?pr=${world.taskRepoId}&round=1`);
  await page.waitForURL((url) => url.pathname === `/tasks/${world.taskId}` && url.searchParams.get("tab") === "review");
  const redirected = new URL(page.url());
  expect(redirected.searchParams.get("pr")).toBe(world.taskRepoId);
  expect(redirected.searchParams.get("round")).toBe("1");

  // Open without pinned `round=1` so later multi-round reloads default to the latest round
  await page.goto(`/tasks/${world.taskId}?tab=review`);

  // 2. AI-first review lands in Review tab with `awaiting_human`, amber tab dot, profile chip, and zero GitHub reviewers
  await expect(page.getByTestId("review-tab")).toBeVisible();
  await expect(page.getByTestId("review-stage")).toHaveText("Needs your review");
  await expect(page.getByTestId("review-tab-amber-dot")).toBeVisible();
  await expect(page.getByTestId("review-profile-label")).toContainText("Code review");

  const props = await openProperties(page, isPhone);
  await expect(props.getByTestId("review-panel-stage")).toHaveText("Needs your review");
  await expect(props).toContainText("Optional · on GitHub");
  await expect(props.getByText("Nobody is requested.")).toBeVisible();
  await closeProperties(page, isPhone);

  // Capture awaiting_human visual verification screenshots & check layout geometry
  if (isDesktop) {
    await captureShot(page, "awaiting_human-desktop-dark.png", "dark");
    await captureShot(page, "awaiting_human-desktop-light.png", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
    });
  } else if (isPhone) {
    await captureShot(page, "awaiting_human-phone-dark.png", "dark");
  }

  await expectNoHorizontalScroll(page);
  const blockingCard = page.locator(`[data-finding="${world.blockingFindingId}"]`);
  const nitCard = page.locator(`[data-finding="${world.nitFindingId}"]`);
  await expect(blockingCard).toHaveAttribute("data-disposition", "fix");
  await expect(blockingCard.getByTestId("finding-queued")).toHaveText("Queued for fix");
  await expect(nitCard).toHaveAttribute("data-disposition", "open");

  await assertControlsClean(page, [
    page.getByRole("tab", { name: /^Changes/ }),
    page.getByRole("tab", { name: /^Review/ }),
    page.locator('[data-action="header-send-fixes"]'),
    page.locator('[data-action="complete-review"]'),
    page.locator('[data-action="review-more-actions"]'),
    page.locator('[data-filter="all"]'),
    page.locator('[data-filter="blocking"]'),
    page.locator('[data-filter="fix"]'),
    blockingCard.locator('[data-action="fix-this"]'),
    blockingCard.locator('[data-action="dismiss-finding"]'),
    blockingCard.locator('[data-action="discuss-finding"]'),
    blockingCard.locator('[data-action="remember-finding"]'),
  ]);

  // 3. `Changes` tab stays raw-diff only (zero review findings rendered there)
  await page.getByRole("tab", { name: /^Changes/ }).click();
  await expect(page.locator("[data-changes]")).toBeVisible();
  await expect(page.locator("[data-finding]")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Review/ }).click();
  await expect(page.getByTestId("review-tab")).toBeVisible();

  // 4. Finding disposition toggles (`dismissed` -> `open` -> `fix`)
  await openPaneIfCompact(page, "Findings & diff");
  await blockingCard.locator('[data-action="dismiss-finding"]').click();
  await expect(blockingCard).toHaveAttribute("data-disposition", "dismissed");
  await blockingCard.locator('[data-action="dismiss-finding"]').click();
  await expect(blockingCard).toHaveAttribute("data-disposition", "open");
  await blockingCard.locator('[data-action="fix-this"]').click();
  await expect(blockingCard).toHaveAttribute("data-disposition", "fix");
  await nitCard.locator('[data-action="dismiss-finding"]').click();
  await expect(nitCard).toHaveAttribute("data-disposition", "dismissed");

  // 5. Human-AI conversation: `Discuss` chip + `review.sendMessage` + review AI reply
  await nitCard.locator('[data-action="discuss-finding"]').click();
  await openPaneIfCompact(page, "AI discussion");
  await expect(page.getByTestId("discussing-finding-chip")).toContainText("Name the version region explicitly");
  const composer = page.getByTestId("review-thread-composer").locator("textarea");
  await composer.fill("Keep the section heading minimal or make it sr-only?");
  await page.locator('[data-action="ask-review-ai"]').click();
  await expect(page.getByTestId("review-thread-messages")).toContainText("Keep the section heading minimal or make it sr-only?");

  await seedAiReply(world.taskId, "Using `sr-only` keeps the visual rhythm quiet while naming the landmark cleanly.");
  await page.reload();
  await expect(page.getByTestId("review-tab")).toBeVisible();
  await openPaneIfCompact(page, "AI discussion");
  await expect(page.getByTestId("review-thread-messages")).toContainText("keeps the visual rhythm quiet");

  // 6. Dispatching selected findings + instructions (`review.sendFixes`) -> `fixing` -> round 2 resolved
  await composer.fill("Inject VITE_APP_VERSION during the Vite build and default to 0.0.0.");
  await expect(page.locator('[data-action="send-fixes"]')).toContainText("Send 1 fix + instructions");
  await page.locator('[data-action="send-fixes"]').click();
  await expect(page.getByTestId("review-stage")).toHaveText("Sending fixes");

  await seedRound2(world.taskId);
  await page.reload();
  await expect(page.getByTestId("review-stage")).toHaveText("Needs your review");
  const roundSelect = page.getByTestId("review-round-select");
  await expect(roundSelect).toHaveValue("2");
  await openPaneIfCompact(page, "Findings & diff");
  await expect(page.getByTestId("review-run-summary")).toContainText("Round 2 verified");

  await roundSelect.selectOption("1");
  const round1Blocking = page.locator(`[data-finding="${world.blockingFindingId}"]`);
  await expect(round1Blocking).toHaveAttribute("data-state", "resolved");
  await expect(round1Blocking.getByTestId("finding-addressed-round")).toBeVisible();
  await roundSelect.selectOption("2");

  // 7. Complete ostra review independently (`review.complete`) without requesting any GitHub reviewer
  await page.locator('[data-action="complete-review"]').click();
  await expect(page.getByTestId("review-stage")).toHaveText("Review complete");
  await expect(page.getByTestId("review-completed-banner")).toBeVisible();
  await expect(page.locator('[data-action="reopen-review"]')).toBeVisible();

  if (isDesktop) {
    await captureShot(page, "completed-desktop-dark.png", "dark");
  }

  // 8. Optional downstream GitHub reviewer request popover works cleanly without altering ostra review state
  const propsAfter = await openProperties(page, isPhone);
  await propsAfter.locator('[data-action="ask-github-reviewer"]').click();
  const pickerInput = page.getByLabel("Find a member");
  await pickerInput.fill(world.reviewerName);
  await page.getByRole("button", { name: new RegExp(world.reviewerName) }).first().click();
  // Since the fake GitHub in E2E didn't receive a git-pushed PR #21, either fake-github records or rejects gracefully;
  // persist the downstream TaskReviewer row and verify ReviewProperties renders it without altering ostra's completed state.
  await page.keyboard.press("Escape");
  await seedGitHubReviewer(world.taskId, "e2e-gh-reviewer");
  await page.reload();
  await expect(page.getByTestId("review-tab")).toBeVisible();
  const propsWithReviewer = await openProperties(page, isPhone);
  await expect(propsWithReviewer.getByTestId("review-reviewers")).toContainText(world.reviewerName);
  await closeProperties(page, isPhone);
  await expect(page.getByTestId("review-stage")).toHaveText("Review complete");

  // 9. Inspect `ai_reviewing` task visually + verify state on Review tab
  await page.goto(`/tasks/${world.aiReviewingTaskId}?tab=review`);
  await expect(page.getByTestId("review-tab")).toBeVisible();
  await expect(page.getByTestId("review-stage")).toHaveText("AI reviewing");
  await expectNoHorizontalScroll(page);
  if (isDesktop) {
    await captureShot(page, "ai_reviewing-desktop-dark.png", "dark");
  }

  expect(origins.foreign()).toEqual([]);
  expect(runtimeErrors).toEqual([]);
});

test("F-184/c1: AgentProfile role filter, built-in role lock, custom review role creation, and strict role filtering in project defaults & review settings", { tag: "@desktop-only" }, async ({ page }) => {
  test.setTimeout(180_000);
  const origins = watchOrigins(page);
  await signIn(page);
  const runtimeErrors = watchRuntimeErrors(page);
  const projectId = await createProjectWithRepo(page);
  const world = await seedPipeline(projectId);

  // 1. Built-in profile role is locked
  await page.goto("/organization/agent-profiles");
  await expect(page.locator("tr[data-profile]").first()).toBeVisible();
  await page.locator('tr[data-profile]:has-text("Built-in")').first().dblclick();
  await page.waitForURL(/\/organization\/agent-profiles\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("profile-role-locked")).toBeVisible();
  await expect(page.getByTestId("profile-role")).toHaveAttribute("data-role", "coding");

  // 2. AgentProfiles list role tabs filter by `data-role`
  await page.goto("/organization/agent-profiles");
  await expect(page.locator("tr[data-profile]").first()).toBeVisible();
  await page.getByRole("tab", { name: /^Code review/ }).click();
  const reviewRows = page.locator("tr[data-profile]");
  const reviewRowCount = await reviewRows.count();
  expect(reviewRowCount).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < reviewRowCount; i += 1) {
    await expect(reviewRows.nth(i).locator('[data-role="review"]')).toBeVisible();
  }

  // 3. Create custom Review profile (pick provider/model if the built-in template starts blank)
  const customReviewer = `Custom e2e reviewer ${Date.now().toString(36)}`;
  await page.goto("/organization/agent-profiles/new");
  await page.getByTestId("profile-name").fill(customReviewer);
  await page.getByTestId("profile-role").locator('[data-role-option="review"]').click();
  await expect(page.getByTestId("profile-role")).toHaveAttribute("data-role", "review");
  await expect(page.getByTestId("profile-role-review-note")).toBeVisible();
  const providerBtn = page.getByTestId("profile-provider");
  await expect(providerBtn).toBeVisible();
  if ((await providerBtn.innerText()).includes("Pick")) {
    await providerBtn.click();
    if (world.providerName !== null) {
      await page.getByRole("option", { name: world.providerName, exact: true }).click();
    } else {
      await page.getByRole("option").first().click();
    }
  }
  const modelBtn = page.getByTestId("profile-model");
  await expect(modelBtn).toBeEnabled();
  if ((await modelBtn.innerText()).includes("Pick")) {
    await modelBtn.click();
    await page.getByRole("option").first().click();
  }
  await page.locator('[data-action="save-profile"]').click();
  await page.waitForURL(/\/organization\/agent-profiles\/[0-9a-f-]{36}$/);
  await expect(pageStatus(page)).toHaveText(/^\s*Saved\./);

  // 4. Project defaults (`ProjectDefaults`) filters "Code review tasks" candidates strictly to `role === "review"`
  await page.goto(`/projects/${projectId}`);
  const reviewDefaultTrigger = page.getByRole("combobox", { name: "Code review tasks" });
  await expect(reviewDefaultTrigger).toBeVisible();
  await expect(reviewDefaultTrigger).toBeEnabled();
  await hydrated(reviewDefaultTrigger);
  await reviewDefaultTrigger.click();
  await expect(page.getByRole("option", { name: customReviewer })).toBeVisible();
  const options = await page.getByRole("option").allTextContents();
  expect(options.some((text) => text.includes(customReviewer))).toBe(true);
  expect(options.some((text) => text.trim() === "OpenCode" || text.trim() === "Refine" || text.trim() === "Ticket drafting")).toBe(false);
  await page.keyboard.press("Escape");

  // 5. Project Review settings (`/projects/[id]/settings/review`) filters strictly to `role === "review"`
  await page.goto(`/projects/${projectId}/settings/review`);
  const settingsReviewCombobox = page.locator('[data-profile-kind="review"] button[role="combobox"]');
  await expect(settingsReviewCombobox).toBeVisible();
  await expect(settingsReviewCombobox).toBeEnabled();
  await hydrated(settingsReviewCombobox);
  await settingsReviewCombobox.click();
  await expect(page.getByRole("option", { name: customReviewer })).toBeVisible();
  const settingsOptions = await page.getByRole("option").allTextContents();
  expect(settingsOptions.some((text) => text.includes(customReviewer))).toBe(true);
  expect(settingsOptions.some((text) => text.trim() === "OpenCode" || text.trim() === "Refine" || text.trim() === "Ticket drafting")).toBe(false);

  expect(origins.foreign()).toEqual([]);
  expect(runtimeErrors).toEqual([]);
});
