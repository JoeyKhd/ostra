import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { z } from "zod";

import { readStack, signIn } from "./helpers.ts";
import { settleRoute } from "./routes.ts";
import { e2eAdmin } from "./settings.ts";

// Milestone 10, ticket 09 (F-151/c1): the compact thread's frame, on the targets' recorded scenes
// that `seed-thread-world.ts` writes into the stack's database (S1 waiting on OpenCode's question,
// S1 mid-turn, S2 three turns later): one column in the page's padding as wide as the header and
// the tabs (no 720px cap since 2026-12-10), the composer as wide, the agent's prose at a reading
// measure inside it with no avatar or header, a member's message a bubble with their name over it,
// every turn's items through their parts, and no bookkeeping row or token line. The page shows each scene at its own moment (the clock fixed there, in UTC, as the targets
// draw it). `OSTRA_E2E_SHOTS` names a folder for the screenshots compared with the targets
// (`app-targets/m10-thread/`), at 1440 × 956 in both themes. Run once, at the milestone's end.

const run = promisify(execFile);
const shots = process.env["OSTRA_E2E_SHOTS"];
const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");

const sceneNames = ["s1-working", "s1", "s2", "s3", "s5-plan", "s5-approved"] as const;
type SceneName = (typeof sceneNames)[number];
const worldSchema = z.object({
  username: z.string(),
  projectId: z.string(),
  tasks: z.record(z.enum(sceneNames), z.string()),
  now: z.record(z.enum(sceneNames), z.number()),
  /** S2's thread once its session ended: the page offers Reopen. */
  finished: z.object({ task: z.string(), now: z.number() }),
});
type World = z.infer<typeof worldSchema>;

/** Tally, the demo app, in its own colours: the calculator with its history beside it. */
const demoApp = (wide: boolean): string => `<!doctype html><html><head><style>
  body{margin:0;font:14px system-ui,sans-serif;background:#f4f5f8;color:#1c2333}
  header{display:flex;gap:16px;align-items:center;padding:12px 16px;background:#fff;border-bottom:1px solid #e3e6ee} header b{color:#2f5be0}
  main{display:flex;flex-wrap:wrap;gap:16px;padding:16px} .calc{flex:1 1 280px;background:#fff;border-radius:8px;padding:16px}
  .display{font-size:32px;text-align:right;padding:8px 4px} .keys{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
  .keys span{background:#eef1f7;border-radius:6px;padding:12px;text-align:center} .keys span.op{background:#dce5ff;color:#2f5be0}
  .history{flex:1 1 240px;background:#fff;border-radius:8px;padding:12px;${wide ? "" : "display:none"}} li{display:flex;padding:8px 0;border-bottom:1px solid #eef0f4} li b{margin-left:auto}
</style></head><body><header><b>Tally</b><span>Calculator</span><span>History</span></header><main>
  <section class="calc"><div class="display">1,284.50</div><div class="keys">${["C", "±", "%", "÷", "7", "8", "9", "×", "4", "5", "6", "−", "1", "2", "3", "+", "0", "00", ".", "="].map((key, i) => `<span class="${i % 4 === 3 ? "op" : ""}">${key}</span>`).join("")}</div></section>
  <section class="history"><b>History</b><ul style="list-style:none;padding:0">${["1,284.50", "101.40", "14", "2,081.25"].map((value) => `<li><span>${value}</span><b>Use</b></li>`).join("")}</ul></section></main></body></html>`;

/** The pictures the seed stores: Dana's mock and the agent's captures at 1280 and 390 wide. */
const takePictures = async (browser: Browser): Promise<{ readonly mock: string; readonly desktop: string; readonly phone: string }> => {
  const folder = await mkdtemp(path.join(tmpdir(), "ostra-e2e-thread-"));
  const context = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await context.newPage();
  const png = async (name: string, width: number, height: number): Promise<string> => {
    await page.setViewportSize({ width, height });
    await page.setContent(demoApp(width > 700));
    const file = path.join(folder, `${name}.png`);
    await writeFile(file, await page.screenshot({ type: "png" }));
    return file;
  };
  const pictures = { mock: await png("mock", 1440, 900), desktop: await png("desktop", 1280, 800), phone: await png("phone", 390, 844) };
  await context.close();
  return pictures;
};

let world: World;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const { databaseUrl } = await readStack();
  const files = { ...(await takePictures(browser)), docx: path.join(repoRoot, "e2e", "m9-attachments", "fixtures", "history-panel-spec.docx") };
  const tag = `m10-${Date.now().toString(36)}`;
  const { stdout } = await run(process.execPath, [path.join(import.meta.dirname, "seed-thread-world.ts"), JSON.stringify({ databaseUrl, password: e2eAdmin.password, tag, files })], { cwd: path.resolve(import.meta.dirname, "..") });
  world = worldSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}"));
});

/** A task's page at a moment, in UTC as the targets draw it. */
const openTask = async (browser: Browser, task: string, now: number, viewport = { width: 1440, height: 956 }, query = ""): Promise<Page> => {
  const context = await browser.newContext({ viewport, timezoneId: "UTC" });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(now));
  await signIn(page, world.username, e2eAdmin.password);
  await page.goto(`/tasks/${task}${query}`);
  await settleRoute(page);
  await page.locator("[data-part='thread-column'] [data-message-id]").first().waitFor();
  return page;
};

/** A scene's task page at the scene's own moment. */
const openScene = (browser: Browser, scene: SceneName, viewport?: { width: number; height: number }): Promise<Page> => openTask(browser, world.tasks[scene], world.now[scene], viewport);

/** The page in both themes, for the by-eye check against the targets. */
const shoot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  // `next dev`'s badge, when the stack serves the panel that way (OSTRA_E2E_DEV): the build has none.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  for (const theme of ["dark", "light"] as const) {
    await page.evaluate((value) => { document.documentElement.setAttribute("data-theme", value); }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shots, `m10-${name}-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
};

/** The column holds what a member reads: no bookkeeping row, no token line, no avatar or header. */
const expectCalmColumn = async (page: Page): Promise<void> => {
  const column = page.locator("[data-part='thread-column']");
  for (const words of ["Work saved", "The session ended", "The runner connected", "unfinished work not saved"]) await expect(column.getByText(words)).toHaveCount(0);
  await expect(column.locator("[data-part='turn-usage'], [data-part='saved'], [data-part='session-end']")).toHaveCount(0);
  await expect(column.getByText(/\d(\.\d)?k in · /)).toHaveCount(0);
  // The agent's turns are their items: prose with no avatar, name, model or status word.
  const turns = column.locator("[data-role='assistant']");
  expect(await turns.count()).toBeGreaterThan(0);
  await expect(turns.getByText("OpenCode", { exact: true })).toHaveCount(0);
  await expect(turns.getByText("Claude Sonnet 5.5")).toHaveCount(0);
  await expect(turns.locator("[data-part='prose']").first()).toBeVisible();
};

/**
 * One column in the page's padding, as wide as the main column's content (the header's and the
 * tabs' edges), and the composer as wide: no 720px cap and no empty band beside it (the maintainer,
 * 2026-12-10). The agent's prose keeps a reading measure inside it.
 */
const expectColumn = async (page: Page, { composer: hasComposer = true }: { readonly composer?: boolean } = {}): Promise<void> => {
  const box = async (selector: string) => {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} isn't on the page`);
    return found;
  };
  const column = await box("[data-part='thread-column']");
  const title = await box("h1");
  const tabs = await box("[role='tablist']");
  // The chat column's content box: its padding on both sides, as the header and the tabs sit in it.
  const content = await page.locator("[data-chat-column]").evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return { x: rect.x + parseFloat(style.paddingLeft), width: rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
  });
  expect(Math.abs(column.x - title.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(column.x - content.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(column.x + column.width - (content.x + content.width))).toBeLessThanOrEqual(1);
  expect(tabs.x + tabs.width).toBeLessThanOrEqual(column.x + column.width + 1);
  // The message box spans the column, edge to edge.
  if (hasComposer) {
    const composer = await box("[data-part='composer']");
    expect(Math.abs(composer.x - column.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(composer.width - column.width)).toBeLessThanOrEqual(1);
  }
  // The prose keeps its measure: no paragraph wider than 75ch of its own face.
  const measures = await page.locator("[data-part='thread-column'] [data-part='prose'] p").evaluateAll((paragraphs) =>
    paragraphs.map((paragraph) => {
      const probe = document.createElement("span");
      probe.textContent = "0".repeat(75);
      probe.style.whiteSpace = "pre";
      paragraph.append(probe);
      const limit = probe.getBoundingClientRect().width;
      probe.remove();
      return { width: paragraph.getBoundingClientRect().width, limit };
    }),
  );
  expect(measures.length).toBeGreaterThan(0);
  for (const measure of measures) expect(measure.width).toBeLessThanOrEqual(measure.limit + 1);
};

test("F-151/c1: S1, waiting on the question: one column as wide as the page's, the message box as wide, bubbles, prose and run lines, no bookkeeping, opened at its end", async ({ browser }) => {
  const page = await openScene(browser, "s1");
  await expectColumn(page);
  await expectCalmColumn(page);
  const column = page.locator("[data-part='thread-column']");
  // Sam's message is a bubble with his name over it; the agent's first run carries the turn's time.
  await expect(column.locator("[data-part='bubble']").first()).toContainText("Sam Rivera");
  await expect(column.locator("[data-part='run']").first()).toContainText("Thought for 6s, read 4 files");
  await expect(column.locator("[data-part='turn-time']")).toHaveCount(1);
  await expect(column.locator("[data-part='run']").nth(1)).toContainText("Edited 2 files, ran 2 commands, took a screenshot · 1 failed, then passed");
  await expect(column.locator("[data-part='captures']")).toContainText("1280 · /history");
  await expect(column.locator("[data-part='question']")).toBeVisible();
  // The thread opens at its end: the question is in view.
  await expect(column.locator("[data-part='question']")).toBeInViewport();
  await shoot(page, "s1");
  await page.context().close();
});

test("F-151/c1: S1 mid-turn: the live step stands in the open run's place", async ({ browser }) => {
  const page = await openScene(browser, "s1-working");
  await expectColumn(page);
  await expectCalmColumn(page);
  await expect(page.locator("[data-part='live-step']")).toContainText("Running pnpm test history");
  await expect(page.locator("[data-part='live-step']")).toContainText("8 steps done, 1 failed · 3:52");
  await shoot(page, "s1-working");
  await page.context().close();
});

test("F-151/c1: S2, four turns over two sessions: no save, session end, runner or token rows between them", async ({ browser }) => {
  const page = await openScene(browser, "s2");
  await expectColumn(page);
  await expectCalmColumn(page);
  const column = page.locator("[data-part='thread-column']");
  await expect(column.locator("[data-role='assistant']")).toHaveCount(4);
  await expect(column.locator("[data-part='bubble']")).toHaveCount(4);
  await expect(column.locator("[data-part='turn-time']")).toHaveCount(4);
  await expect(column.locator("[data-part='result'][data-result='push']")).toContainText("Pushed ostra/calc-192-history-panel · 3 checks passed in the box");
  // The PR is one history line (F-155 replaced milestone 10's card, 2026-12-10).
  await expect(column.locator("[data-part='pr-opened']")).toHaveCount(1);
  await expect(column.locator("[data-part='pr-opened']")).toContainText("Opened pull request #483");
  await expect(column.locator("[data-part='receipt']")).toContainText("Sam Rivera answered Replace the display");
  await shoot(page, "s2");
  await page.context().close();
});

/** How the page scrolls: `main`'s box, the thread's, the composer's foot, and where the focus is. */
const scrollOf = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    const thread = document.querySelector("[data-part='thread-column']")?.parentElement;
    const dock = document.querySelector("[data-part='composer-dock']");
    const focused = document.activeElement;
    if (main === null || thread === null || thread === undefined || dock === null) throw new Error("the task page has no main, thread or composer");
    const view = thread.getBoundingClientRect();
    const at = focused === null || focused === document.body ? null : focused.getBoundingClientRect();
    return {
      main: { scrollHeight: main.scrollHeight, clientHeight: main.clientHeight, scrollTop: main.scrollTop },
      thread: { scrollHeight: thread.scrollHeight, clientHeight: thread.clientHeight, top: view.top, bottom: view.bottom },
      dockBottom: dock.getBoundingClientRect().bottom,
      windowHeight: window.innerHeight,
      windowScroll: window.scrollY,
      focused: at === null || !thread.contains(focused) ? null : { top: at.top, bottom: at.bottom },
    };
  });

// The maintainer, 2026-12-10: "chatbox isnt full width": at 1918px the column stopped at 720px and
// left a band of about 420px empty beside it, the thread's scrollbar far from its text.
test("F-151/c1: the column and the message box fill the main column at 1280, 1440 and 1920 beside the panel, and without it", { tag: "@desktop-only" }, async ({ browser }) => {
  for (const width of [1280, 1440, 1920]) {
    const page = await openScene(browser, "s2", { width, height: 956 });
    await expectColumn(page);
    // The panel sits beside the column, which ends where the panel's edge starts, less the padding.
    await expect(page.getByTestId("task-properties")).toBeVisible();
    await shoot(page, `width-${String(width)}`);
    await page.context().close();
  }
  // An AI review task's panel can be hidden: its column takes the page's width.
  for (const width of [1440, 1920]) {
    const page = await openTask(browser, world.tasks.s3, world.now.s3, { width, height: 956 }, "?pane=none");
    await expect(page.getByTestId("task-properties")).toHaveCount(0);
    await expectColumn(page, { composer: false });
    await shoot(page, `width-${String(width)}-no-panel`);
    await page.context().close();
  }
});

// The maintainer, 2026-12-09: the page scrolled beside the thread, with empty space under the composer.
// parts.md part 1: the thread scrolls; the header, tabs and composer don't.
test("F-151/c10: a long thread waiting for a reopen, at 1440 × 900 and 1280 × 800: only the thread scrolls, the header stays and the composer sits on the window's bottom", async ({ browser }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    const page = await openTask(browser, world.finished.task, world.finished.now, viewport);
    await expect(page.getByPlaceholder("Reopen with a message…")).toBeVisible();
    const opened = await scrollOf(page);
    // `main` has nothing to scroll; the thread does, and its column's every label stays inside it.
    expect(opened.main.scrollHeight).toBeLessThanOrEqual(opened.main.clientHeight);
    expect(opened.thread.scrollHeight).toBeGreaterThan(opened.thread.clientHeight);
    expect(opened.dockBottom).toBeLessThanOrEqual(opened.windowHeight);
    expect(opened.windowHeight - opened.dockBottom).toBeLessThanOrEqual(24);
    await expect(page.getByTestId("task-key-line")).toBeInViewport();
    await expect(page.getByRole("tab", { name: "Activity" })).toBeInViewport();

    // Scrolling on past the thread's end moves nothing else.
    const middle = (opened.thread.top + opened.thread.bottom) / 2;
    await page.mouse.move(viewport.width / 2, middle);
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(300);
    // `k` and `j` bring their line into the thread's view, and only the thread moves.
    for (const key of ["k", "k", "k", "k", "j"]) await page.keyboard.press(key);
    const walked = await scrollOf(page);
    expect(walked.main.scrollTop).toBe(0);
    expect(walked.windowScroll).toBe(0);
    expect(walked.focused).not.toBeNull();
    if (walked.focused !== null) {
      expect(walked.focused.top).toBeGreaterThanOrEqual(walked.thread.top - 1);
      expect(walked.focused.bottom).toBeLessThanOrEqual(walked.thread.bottom + 1);
    }
    await expect(page.getByTestId("task-key-line")).toBeInViewport();

    // An event's link (F-080, `?event=`) opens the thread at its message, the page where it was.
    const firstSeq = await page.locator("[data-first-seq]").first().getAttribute("data-first-seq");
    expect(firstSeq).not.toBeNull();
    await page.goto(`/tasks/${world.finished.task}?event=${firstSeq ?? ""}`);
    await settleRoute(page);
    const holder = page.locator("[data-event-focus='true']");
    await expect(holder).toBeVisible();
    const jumped = await scrollOf(page);
    // The message is centred in the thread's view (a long one runs past both its edges).
    const box = await holder.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) {
      expect(box.y).toBeLessThan(jumped.thread.bottom);
      expect(box.y + box.height).toBeGreaterThan(jumped.thread.top);
    }
    expect(jumped.main.scrollTop).toBe(0);
    expect(jumped.main.scrollHeight).toBeLessThanOrEqual(jumped.main.clientHeight);
    await expect(page.getByTestId("task-key-line")).toBeInViewport();
    await page.context().close();
  }
});
