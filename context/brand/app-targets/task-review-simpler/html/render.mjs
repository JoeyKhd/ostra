// Renders the simpler task page's targets: each page at its CSS size, at 2x, to ../<name>.png.
// `to-webp.py` then writes the 1x .webp beside it. Playwright comes from a checkout's node_modules:
// `node render.mjs <path to playwright's index.mjs> [name ...]`.
// The pages load milestone 8's tokens and shell and milestones 9 and 10's thread.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const [playwrightPath, ...only] = process.argv.slice(2);
if (!playwrightPath) {
  console.error("usage: node render.mjs <path to playwright/index.mjs> [name ...]");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath).href);

// name: [page, query, width, height, fullPage]. The main screen, its summary, Details and the phone also render `-light`.
const targets = {
  "pr-bar-checks-running": ["task.html", "scene=ci"],
  "pr-bar-waiting": ["task.html", "scene=waiting"],
  "pr-bar-waiting-light": ["task.html", "scene=waiting&theme=light"],
  "pr-bar-waiting-open": ["task.html", "scene=open"],
  "pr-bar-waiting-open-light": ["task.html", "scene=open&theme=light"],
  "pr-bar-ask": ["task.html", "scene=ask"],
  "pr-bar-you": ["task.html", "scene=you"],
  "pr-bar-changes": ["task.html", "scene=changes"],
  "pr-bar-approved": ["task.html", "scene=approved"],
  "pr-bar-merged": ["task.html", "scene=merged"],
  "pr-bar-two-prs": ["task.html", "scene=two"],
  "task-panel-details": ["task.html", "scene=details"],
  "task-panel-details-light": ["task.html", "scene=details&theme=light"],
  "pr-bar-phone": ["phone.html", "", 390, 844],
  "pr-bar-phone-light": ["phone.html", "theme=light", 390, 844],
  "pr-bar-phone-sheet": ["phone.html", "sheet=1", 390, 844],
  "pr-bar-phone-sheet-light": ["phone.html", "sheet=1&theme=light", 390, 844],
  // The state boards, dark, 1440 wide and as tall as their cells.
  "pr-bar-states": ["states.html", "sheet=box", 1440, 956, true],
  "task-panel-states": ["states.html", "sheet=panel", 1440, 956, true],
};

const browser = await chromium.launch();
try {
  for (const [name, [page, query, width = 1440, height = 956, full = false]] of Object.entries(targets)) {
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
