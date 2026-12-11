import { access, glob, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { LIGHT_SCREENSHOTS } from "./screenshots";
import { languageLabel, tokenizeCode } from "./syntax";

const appDir = path.join(import.meta.dirname, "..", "..");
const contentDir = path.join(appDir, "content");
const publicDir = path.join(appDir, "public");
const globalsCssPath = path.join(appDir, "src", "app", "globals.css");

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  );

/** WCAG 2.2 relative luminance of a `#rrggbb` colour. */
const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
};

const syntaxTokensOf = (css: string, selector: string): ReadonlyMap<string, string> => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const rule of code.matchAll(/(?<=^|[{};])\s*([^{};]+?)\s*\{([^{}]*)\}/g)) {
    if (rule[1]?.trim() === selector) {
      const declarations = [...(rule[2] ?? "").matchAll(/(--tok-[\w-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)];
      return new Map(
        declarations.flatMap(([, name, value]) =>
          name === undefined || value === undefined ? [] : [[name, value.toLowerCase()]],
        ),
      );
    }
  }
  throw new Error(`no ${selector} rule found in globals.css`);
};

describe("docs code block syntax tokenizer", () => {
  const viteSample = [
    "/* Proxy /api calls inside the box",
    "   so localhost stays reachable */",
    'import { defineConfig } from "vite";',
    "",
    "export default defineConfig({",
    "  server: {",
    "    port: 5173,",
    '    proxy: { "/api": "http://localhost:3001" },',
    "  },",
    "});",
  ].join("\n");

  it("round-trips every character and indentation verbatim across JS, TS, YAML, JSON, INI and Shell", () => {
    const samples: readonly (readonly [string, string])[] = [
      ["js", viteSample],
      ["ts", 'export const answer = (x: number): string => `value=${x}`;\n// done'],
      ["yaml", 'services:\n  server:\n    image: "ostra/server:0.0.0"\n    ports:\n      - "${PANEL_HOST_PORT:-3000}:3000"\n    restart: unless-stopped # keep running'],
      ["json", '{\n  "name": "ostra",\n  "slots": 4,\n  "enabled": true\n}'],
      ["ini", "[Service]\nUser=ostra\nLimitNOFILE=65536\nRestart=on-failure"],
      ["sh", '# Start the stack\nOSTRA_PUBLIC_URL=https://ostra.example.com docker compose up -d --build "$HOME"'],
    ];

    for (const [lang, source] of samples) {
      const lines = tokenizeCode(source, lang);
      const rebuilt = lines.map((line) => line.map((token) => token.text).join("")).join("\n");
      expect(rebuilt, `round-trip failed for ${lang}`).toBe(source);
    }
  });

  it("assigns semantic token kinds for JavaScript, YAML and Shell", () => {
    const jsTokens = tokenizeCode(viteSample, "js").flat();
    const kinds = new Set(jsTokens.map((token) => token.kind));
    expect(kinds.has("comment")).toBe(true);
    expect(kinds.has("keyword")).toBe(true);
    expect(kinds.has("string")).toBe(true);
    expect(kinds.has("property")).toBe(true);
    expect(kinds.has("number")).toBe(true);
    expect(kinds.has("fn")).toBe(true);

    const shellTokens = tokenizeCode("ostra runner --server https://core.example.com $TOKEN", "sh").flat();
    expect(shellTokens.some((token) => token.kind === "keyword" && token.text === "ostra")).toBe(true);
    expect(shellTokens.some((token) => token.kind === "flag" && token.text === "--server")).toBe(true);
    expect(shellTokens.some((token) => token.kind === "flag" && token.text === "$TOKEN")).toBe(true);

    expect(languageLabel("js")).toBe("JavaScript");
    expect(languageLabel("ts")).toBe("TypeScript");
    expect(languageLabel("yaml")).toBe("YAML");
    expect(languageLabel("sh")).toBe("Shell");
  });

  it("keeps every dark and light syntax token at WCAG AA (>= 4.5:1) contrast on --surface and avoids the .code-line collision", async () => {
    const css = await readFile(globalsCssPath, "utf8");
    expect(css).not.toMatch(/\.code-line\b/);

    const darkTokens = syntaxTokensOf(css, ".code-block");
    const lightTokens = syntaxTokensOf(css, ':root[data-theme="light"] .code-block');
    expect(darkTokens.size).toBeGreaterThanOrEqual(8);
    expect([...lightTokens.keys()].sort()).toEqual([...darkTokens.keys()].sort());

    for (const [name, hex] of darkTokens) {
      expect(contrast(hex, "#131416"), `dark ${name} (${hex}) on #131416`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [name, hex] of lightTokens) {
      expect(contrast(hex, "#f3f3f5"), `light ${name} (${hex}) on #f3f3f5`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("docs screenshots", () => {
  it("every screenshot referenced in MDX pages and LIGHT_SCREENSHOTS exists under public/screenshots/", async () => {
    for (const [darkSrc, lightSrc] of Object.entries(LIGHT_SCREENSHOTS)) {
      expect(await exists(path.join(publicDir, darkSrc.replace(/^\//, ""))), `missing ${darkSrc}`).toBe(true);
      expect(await exists(path.join(publicDir, lightSrc.replace(/^\//, ""))), `missing ${lightSrc}`).toBe(true);
    }

    const referenced = new Set<string>();
    const pagesWithScreenshots = new Set<string>();

    for await (const file of glob("**/*.mdx", { cwd: contentDir })) {
      const text = await readFile(path.join(contentDir, file), "utf8");
      for (const match of text.matchAll(/!\[[^\]]*\]\((\/screenshots\/[^)\s"]+)/g)) {
        const src = match[1];
        if (src !== undefined) {
          referenced.add(src);
          pagesWithScreenshots.add(file.replaceAll("\\", "/"));
        }
      }
    }

    expect(pagesWithScreenshots.size).toBeGreaterThanOrEqual(20);
    for (const src of referenced) {
      expect(await exists(path.join(publicDir, src.replace(/^\//, ""))), `broken screenshot link ${src}`).toBe(true);
    }
  });
});
