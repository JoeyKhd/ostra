// Renders milestone 16's Connectors & Docs targets: each page at its CSS size, at 2x,
// to ../<name>.png. `to-webp.py` then writes the 1x .webp beside it.
// Usage: `node html/render.mjs <path to playwright/index.mjs> [name ...]`
// One Chromium browser, one page at a time, closed cleanly at the end.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const [playwrightPath, ...only] = process.argv.slice(2);
if (!playwrightPath) {
  console.error("usage: node render.mjs <path to playwright/index.mjs> [name ...]");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath).href);

// Seven desktop targets (1440×956, dark and -light)
const desktop = {
  "library-connectors-gallery": ["gallery.html", ""],
  "connect-notion-sheet": ["connect-sheet.html", "kind=notion"],
  "connect-google-docs-sheet": ["connect-sheet.html", "kind=google-docs"],
  "connect-generic-oauth-sheet": ["connect-sheet.html", "kind=generic"],
  "connector-detail-scoping": ["connector-detail.html", ""],
  "connector-health-and-tools-diff": ["connector-detail.html", "view=attention"],
  "what-the-agent-got-linked-docs": ["task-linked-docs.html", ""],
};

// Phone targets (390×844, dark and -light)
const phones = {
  "library-connectors-gallery-phone": "gallery",
  "connector-detail-scoping-phone": "detail",
};

// State board (1440×auto fullPage, dark)
const sheets = {
  "connectors-and-docs-states": "",
};

const targets = {};
for (const [name, [page, query]] of Object.entries(desktop)) {
  targets[name] = [page, query, 1440, 956, false];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 1440, 956, false];
}
for (const [name, scene] of Object.entries(phones)) {
  targets[name] = ["phone.html", `scene=${scene}`, 390, 844, false];
  targets[`${name}-light`] = ["phone.html", `scene=${scene}&theme=light`, 390, 844, false];
}
for (const [name, query] of Object.entries(sheets)) {
  targets[name] = ["states.html", query, 1440, 956, true];
}

const browser = await chromium.launch();
try {
  for (const [name, [page, query, width, height, full]] of Object.entries(targets)) {
    if (only.length > 0 && !only.includes(name)) continue;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
    const tab = await ctx.newPage();
    tab.on("pageerror", (e) => console.error(`${name}: ${e.message}`));
    await tab.goto(`${pathToFileURL(path.join(here, page)).href}${query ? `?${query}` : ""}`);
    await tab.waitForSelector("body[data-ready='1']");
    await tab.evaluate(() => document.fonts.ready);
    await tab.waitForTimeout(250);
    await tab.screenshot({ path: path.join(here, "..", `${name}.png`), fullPage: full });
    await ctx.close();
    console.log(`${name}.png ${width}x${full ? "auto" : height} @2x`);
  }
} finally {
  await browser.close();
}
