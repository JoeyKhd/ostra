import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";

import { expectNoHorizontalScroll, seedTask, setFold, signIn, watchOrigins } from "./helpers.ts";

// Ticket 38: the task page on a replayed event stream (`seed-task.ts`, the recorded OpenCode
// session). Two tabs, a reload mid-turn, Stop, a task without changes, and the long-task timing.

test.describe.configure({ mode: "serial" });

// Opens every closed run in the thread, one at a time, waiting for each to open so a slow render
// never toggles a run twice.
const openRuns = async (thread: Locator): Promise<void> => {
  const lines = thread.locator("[data-nav='run-line']");
  const count = await lines.count();
  for (let index = 0; index < count; index += 1) {
    const line = lines.nth(index);
    if ((await line.getAttribute("aria-expanded")) === "true") continue;
    await line.click();
    await expect(line).toHaveAttribute("aria-expanded", "true");
  }
};

// Each opened step, as its kind and subject: what the thread says the agent did, in order.
const stepsOf = (thread: Locator): Promise<string[]> =>
  thread.locator("li[data-step]").evaluateAll((steps) =>
    steps.map((step) => `${step.getAttribute("data-step") ?? ""}: ${step.querySelector('[data-part="step-subject"]')?.textContent ?? ""}`),
  );

// Desktop only: the phone project leaves out tests tagged @desktop-only (playwright.config.ts).
test("F-023/c1: two tabs show the messages, tool calls and file changes live; a reload mid-turn brings back the history and the partial text", { tag: "@desktop-only" }, async ({ page }) => {
  const origins = watchOrigins(page);
  await signIn(page);
  const taskId = await seedTask("mid-turn");

  await page.goto(`/tasks/${taskId}`);
  const thread = page.locator('[data-part="thread"]');
  await expect(thread).toContainText("Halfway through the change");
  // Milestone 10 (F-151/c1, c4): a run of steps is one line that opens in place, and its steps are
  // the tool calls and the file changes.
  await expect(thread.locator("[data-nav='run-line']", { hasText: "Set up the box" })).toBeVisible();
  await openRuns(thread);
  await expect(thread.locator('li[data-step="read"]', { hasText: "README.md" })).toBeVisible();
  await expect(thread.locator('li[data-step="command"]').first()).toBeVisible();
  await expect(thread.locator('li[data-step="edit"]', { hasText: "README.md" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  // A second tab, the same member.
  const second = await page.context().newPage();
  await second.goto(`/tasks/${taskId}`);
  const secondThread = second.locator('[data-part="thread"]');
  await expect(secondThread).toContainText("Halfway through the change");
  await openRuns(secondThread);

  // A file change and a message arrive while both tabs are open: each shows them, with no reload, in
  // the run its viewer left open, and the run's line counts the new edit.
  const editsBefore = await thread.locator('li[data-step="edit"]').count();
  await seedTask("live-edit", taskId);
  for (const view of [thread, secondThread]) {
    const edit = view.locator('li[data-step="edit"]', { hasText: "docs/numbers.md" });
    await expect(edit).toBeVisible({ timeout: 10_000 });
    await expect(edit).toContainText("+10");
    await expect(view).toContainText("Added docs/numbers.md with ten lines.");
    await expect(view.locator("[data-nav='run-line']", { hasText: "edited 2 files" })).toBeVisible();
  }
  expect(await thread.locator('li[data-step="edit"]').count()).toBe(editsBefore + 1);

  // Reload mid-turn: the history and the partial text are back within a second.
  const started = Date.now();
  await page.reload();
  await expect(thread).toContainText("Halfway through the change", { timeout: 5_000 });
  const reloadMs = Date.now() - started;
  // The history is whole after the reload: the recorded calls, the earlier edit and the live one.
  // What's open is the viewer's and isn't saved, so the runs come back closed.
  await openRuns(thread);
  await expect(thread.locator('li[data-step="edit"]', { hasText: "README.md" })).toBeVisible();
  await expect(thread.locator('li[data-step="edit"]', { hasText: "docs/numbers.md" })).toContainText("+10");
  await expect(thread).toContainText("Added docs/numbers.md with ten lines.");
  await expect(thread.locator('li[data-step="read"]').first()).toBeVisible();
  console.info(`reload mid-turn to history and partial text: ${String(reloadMs)} ms`);
  expect(reloadMs).toBeLessThan(3_000);

  // The rest of the session arrives live, in both tabs: the messages, the push, the PR.
  await seedTask("rest", taskId);
  for (const view of [thread, secondThread]) {
    await expect(view.locator('[data-part="pr-opened"]')).toContainText("#7", { timeout: 10_000 });
    await expect(view.locator('[data-part="result"][data-result="push"]')).toContainText("Pushed");
    await expect(view).toContainText("t5 done");
    await expect(view).not.toContainText("Halfway through the change");
  }
  await openRuns(thread);
  await openRuns(secondThread);
  const live = await stepsOf(thread);
  expect(live.length).toBeGreaterThan(0);
  expect(await stepsOf(secondThread)).toEqual(live);
  await second.close();

  // Afterwards, the full history: a fresh load of the ended task shows every step it showed live.
  await page.reload();
  await expect(thread.locator('[data-part="pr-opened"]')).toContainText("#7");
  await expect(thread.locator('[data-part="result"][data-result="push"]')).toContainText("Pushed");
  await openRuns(thread);
  expect(await stepsOf(thread)).toEqual(live);
  await expect(thread.locator('li[data-step="edit"]', { hasText: "docs/numbers.md" })).toContainText("+10");
  await expect(thread).toContainText("Added docs/numbers.md with ten lines.");
  await expect(thread).toContainText("t5 done");
  expect(origins.foreign()).toEqual([]);
});

test("F-025/c1: Stop stops the task, optimistically, and the page shows it stopped", { tag: "@desktop-only" }, async ({ page }) => {
  await signIn(page);
  const taskId = await seedTask("mid-turn");
  await page.goto(`/tasks/${taskId}`);
  await page.locator('[data-action="stop"]').click();
  await expect(page.getByTestId("task-doing")).toContainText(/Stopping|Stopped/);
  // The header says it (the panel has no status row since 2026-12-10).
  await expect(page.getByTestId("task-doing")).toContainText("Stopped", { timeout: 10_000 });
  // Stored, not only shown: a reload still reads it stopped, and offers no Stop.
  await page.reload();
  await expect(page.getByTestId("task-doing")).toContainText("Stopped");
  await expect(page.locator('[data-action="stop"]')).toHaveCount(0);
});

test("F-065/c2: a task that ended without changes shows the agent's summary once, in the thread as Markdown, and its needs-you card at the thread's end", async ({ page }) => {
  await signIn(page);
  const taskId = await seedTask("without-changes");
  await page.goto(`/tasks/${taskId}`);
  const thread = page.locator('[data-part="thread"]');
  // The maintainer, 2026-11-21: needs you is part of the chat, not a block above the tabs.
  const card = thread.locator('[data-need="reply"]');
  await expect(card).toContainText("finished without changes. Its message above says what happened.");
  await expect(page.getByTestId("needs-you")).toHaveCount(await thread.getByTestId("needs-you").count());
  expect(await card.evaluate((node) => {
    const messages = [...document.querySelectorAll('[data-part="thread"] [data-message-id]')];
    const last = messages.at(-1);
    return last !== undefined && (last.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  })).toBe(true);
  // The summary is the agent's message: on the page once, drawn as Markdown, no raw marks.
  const text = await page.locator("main").innerText();
  expect(text.split("one file per module").length - 1).toBe(1);
  expect(text).not.toContain("**");
  expect(text).not.toContain("`");
  await expect(thread.locator('[data-part="prose"] strong', { hasText: "unit" })).toBeVisible();
  await expect(thread.locator('[data-part="prose"] code', { hasText: "test/e2e/" })).toBeVisible();
  // The composer says the agent waits, and the live region holds the card's line (F-081/c2).
  await expect(page.getByTestId("needs-you-live")).toHaveAttribute("aria-live", "polite");
  await expect(page.getByTestId("needs-you-live")).toContainText("finished without changes");
  // No push and no PR: the compact thread (milestone 10) shows a session's outcome as its result
  // lines, and a session without changes has none.
  await expect(thread.locator('[data-part="result"]')).toHaveCount(0);
  await expect(thread.locator('[data-part="pr-opened"]')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("the default view of a 5,000-event task renders, and the time is recorded", { tag: "@desktop-only" }, async ({ page }) => {
  await signIn(page);
  const taskId = await seedTask("long");
  const started = Date.now();
  await page.goto(`/tasks/${taskId}`);
  await expect(page.locator('[data-part="thread"] [data-part="run"]').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-action="load-earlier"]')).toBeVisible();
  const ms = Date.now() - started;
  const fold = await page.evaluate((): unknown => JSON.stringify(Reflect.get(globalThis, "__ostraFold")));
  console.info(`5,000-event task, default view (the newest 20 turns): ${String(ms)} ms to visible, fold ${String(fold)}`);
  // ADR 0036's bar (1.5 s) is measured on a mid laptop; this machine's figure is noted, not claimed.
  expect(ms).toBeLessThan(15_000);
});

test("F-089/c5: the task page shows the key proxy's count, and says so when a call's count is an estimate", async ({ page }) => {
  await signIn(page);
  // Every call reported its usage: a plain count.
  const exact = await seedTask("usage");
  await page.goto(`/tasks/${exact}`);
  const properties = page.getByTestId("task-properties");
  // Tokens are under Details' Cost (2026-12-10, `brand/app-targets/task-review-simpler/`).
  const desktop = (page.viewportSize()?.width ?? 1440) >= 1024;
  if (desktop) {
    await setFold(page, "details-fold", true);
    await expect(properties.getByTestId("task-tokens")).toBeVisible();
  }
  await expect(properties.getByTestId("task-tokens")).toHaveText("2k in · 450 out");
  await expect(properties.getByTestId("task-tokens-estimated")).toHaveCount(0);
  // One call's endpoint reported none: the same count, marked as an estimate.
  const estimated = await seedTask("estimated-usage");
  await page.goto(`/tasks/${estimated}`);
  await expect(properties.getByTestId("task-tokens")).toHaveText("2k in · 450 out");
  await expect(properties.getByTestId("task-tokens-estimated")).toHaveText("estimated");
  await expect(properties.getByTestId("task-tokens-estimated")).toHaveAttribute("title", /estimated its tokens/);
  await expectNoHorizontalScroll(page);
});
