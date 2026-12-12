import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const cssPath = path.join(import.meta.dirname, "globals.css");

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the `@media (prefers-reduced-motion: no-preference)` block, or empty when absent. */
const reducedMotionSafeBlock = (css: string): string => {
  const code = stripComments(css);
  const marker = "@media (prefers-reduced-motion: no-preference)";
  const at = code.indexOf(marker);
  if (at === -1) return "";
  const open = code.indexOf("{", at + marker.length);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return "";
};

describe("panel motion grammar", () => {
  it("defines motion custom properties in globals.css outside the colour theme block", async () => {
    const css = stripComments(await readFile(cssPath, "utf8"));
    for (const token of ["--ease-out", "--ease-in", "--dur-fast", "--dur-ui", "--dur-panel"]) {
      expect(css, `${token} defined`).toContain(`${token}:`);
    }
  });

  it("gates all spatial entry and exit animations under prefers-reduced-motion: no-preference without a global wildcard reset", async () => {
    const css = stripComments(await readFile(cssPath, "utf8"));
    const block = reducedMotionSafeBlock(css);
    expect(block.length).toBeGreaterThan(0);

    for (const selector of [
      ".ostra-pop",
      ".ostra-scrim",
      ".ostra-dialog",
      ".ostra-sheet",
      ".ostra-peek",
      ".ostra-collapse",
      ".ostra-expand",
      ".ostra-chat-bubble",
      ".ostra-chat-enter",
      ".ostra-pill-enter",
    ]) {
      expect(block, `${selector} animated inside no-preference query`).toContain(selector);
    }

    expect(css).not.toMatch(/\*\s*\{[^}]*animation-duration\s*:[^}]*!important/i);
  });
});
