// Renders milestone 13's GitHub Issues targets: each page at its CSS size, at 2x, to ../<name>.png.
// `to-webp.py` then writes the 1x .webp beside it. Playwright comes from a checkout's
// node_modules: `node render.mjs <path to playwright's index.mjs> [name ...]`.
// The pages load milestone 8's tokens and shell, the m10 gaps' parts and milestone 11's tracker
// parts. One browser, one page at a time, closed at the end.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const [playwrightPath, ...only] = process.argv.slice(2);
if (!playwrightPath) {
  console.error("usage: node render.mjs <path to playwright/index.mjs> [name ...]");
  process.exit(2);
}
const { chromium } = await import(pathToFileURL(playwrightPath).href);

// name: [page, query]. Every desktop target also renders `<name>-light`, at 1440×956.
const desktop = {
  "trackers-picker": ["trackers.html", "view=picker"],
  "github-issues-connect": ["connection.html", "view=connect"],
  "connection-github-issues": ["connection.html", "view=ready"],
  "connection-github-issues-access": ["connection.html", "view=access"],
  "connection-github-issues-no-github": ["connection.html", "view=nogithub"],
  "boards-attach-repo": ["boards.html", "view=attach"],
  "boards-attach-repo-menu": ["boards.html", "view=menu"],
  "boards-github-mapping": ["boards.html", "view=mapping"],
  "boards-github-project": ["boards.html", "view=project"],
  "inbox-github": ["inbox.html", ""],
  "ticket-words": ["words.html", ""],
};
// The phones, 390×844, dark and light.
const phones = {
  "connection-github-issues-phone": "ready",
  "connection-github-issues-access-phone": "access",
  "inbox-github-phone": "inbox",
};
// The boards of states: dark, 1440 wide, as tall as their cells (`fullPage`).
const sheets = {
  "connection-github-issues-states": "sheet=connection",
  "boards-github-states": "sheet=boards",
  "inbox-github-states": "sheet=inbox",
};

const targets = {};
for (const [name, [page, query]] of Object.entries(desktop)) {
  const full = page === "words.html";
  targets[name] = [page, query, 1440, 956, full];
  targets[`${name}-light`] = [page, query ? `${query}&theme=light` : "theme=light", 1440, 956, full];
}
for (const [name, scene] of Object.entries(phones)) {
  targets[name] = ["phone.html", `scene=${scene}`, 390, 844, false];
  targets[`${name}-light`] = ["phone.html", `scene=${scene}&theme=light`, 390, 844, false];
}
for (const [name, query] of Object.entries(sheets)) targets[name] = ["states.html", query, 1440, 956, true];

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
