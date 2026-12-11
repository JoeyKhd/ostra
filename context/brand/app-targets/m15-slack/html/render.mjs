// Renders milestone 15's Slack targets: each page at its CSS size, at 2x, to ../<name>.png.
// `to-webp.py` then writes the 1x .webp beside it. Playwright comes from a checkout's
// node_modules: `node render.mjs <path to playwright/index.mjs> [name ...]`.
// One browser, one page at a time, closed at the end.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const [playwrightPath, ...only] = process.argv.slice(2);
if (!playwrightPath) {
  console.error("usage: node render.mjs <path to playwright/index.mjs> [name ...]");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath).href);

// Desktop targets (1440×956, dark and -light)
const desktop = {
  "organization-slack": ["org-slack.html", ""],
  "organization-slack-connect": ["org-slack.html", "view=connect"],
  "account-slack": ["account-slack.html", ""],
  "account-notifications-slack": ["account-slack.html", "view=notifications"],
  "project-slack-channels": ["project-slack.html", ""],
  "project-slack-channels-modal": ["project-slack.html", "view=private-modal"],
  "task-from-slack": ["task-slack.html", ""],
};

// Block Kit visual spec board (1440×auto fullPage, dark and -light)
const cards = {
  "slack-thread-cards": ["slack-cards.html", ""],
};

// Phones (390×844, dark and -light)
const phones = {
  "organization-slack-phone": "org",
  "account-notifications-slack-phone": "notifications",
  "project-slack-channels-phone": "channels",
};

// State boards (1440×auto fullPage, dark)
const sheets = {
  "slack-org-and-account-states": "sheet=org-account",
  "slack-channels-and-task-states": "sheet=channels-task",
};

const targets = {};
for (const [name, [page, query]] of Object.entries(desktop)) {
  targets[name] = [page, query, 1440, 956, false];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 1440, 956, false];
}
for (const [name, [page, query]] of Object.entries(cards)) {
  targets[name] = [page, query, 1440, 956, true];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 1440, 956, true];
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
