// Renders the optional AI review's targets: each page at its CSS size, at 2x, to ../<name>.png.
// `to-webp.py` then writes the 1x .webp beside it. Playwright comes from a checkout's node_modules:
// `node render.mjs <path to playwright's index.mjs> [name ...]`.
// The task pages load milestone 8's tokens and shell and milestones 9 and 10's thread; the settings
// page loads milestone 8's and the m10 gaps' CSS.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const [playwrightPath, ...only] = process.argv.slice(2);
if (!playwrightPath) {
  console.error("usage: node render.mjs <path to playwright/index.mjs> [name ...]");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath).href);

// name: [page, query]. Every desktop target also renders `<name>-light`.
const desktop = {
  "task-review-offer": ["task.html", "scene=offer"],
  "task-review-again": ["task.html", "scene=again"],
  "review-settings-optional": ["settings.html", ""],
};
// Phone scenes, 390×844, each dark and `-light`.
const phones = {
  "task-review-offer-phone": ["phone.html", ""],
};
const targets = {};
for (const [name, [page, query]] of Object.entries(desktop)) {
  targets[name] = [page, query, 1440, 956];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 1440, 956];
}
for (const [name, [page, query]] of Object.entries(phones)) {
  targets[name] = [page, query, 390, 844];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 390, 844];
}
// The state boards, dark, 1440 wide and as tall as their cells.
targets["ai-review-states"] = ["states.html", "sheet=task", 1440, 956, true];
targets["review-settings-states"] = ["states.html", "sheet=settings", 1440, 956, true];

const browser = await chromium.launch();
try {
  for (const [name, [page, query, width, height, full = false]] of Object.entries(targets)) {
    if (only.length > 0 && !only.includes(name)) continue;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    const tab = await ctx.newPage();
    tab.on("pageerror", (e) => console.error(`${name}: ${e.message}`));
    await tab.goto(`${pathToFileURL(path.join(here, page)).href}${query ? `?${query}` : ""}`);
    await tab.waitForSelector("body[data-ready='1']");
    await tab.evaluate(() => document.fonts.ready);
    await tab.waitForTimeout(350);
    await tab.screenshot({ path: path.join(here, "..", `${name}.png`), fullPage: full });
    await ctx.close();
    console.log(`${name}.png ${width}x${height} @2x`);
  }
} finally {
  await browser.close();
}
