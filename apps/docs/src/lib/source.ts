import { readFile } from "node:fs/promises";
import path from "node:path";

import { loader } from "fumadocs-core/source";
import { pageSchema } from "fumadocs-core/source/schema";
import { defineCollections, defineDocs } from "fumadocs-mdx/macro";
import { z } from "zod";

import { titleOf } from "../../markdown/remark-plugins.ts";

// The site's collections, in Fumadocs MDX's Macro API: its Next.js plugin compiles each call into
// imports of the content files. Each is loaded up front (`async: false`), as the static export reads
// every page's body, table of contents and search records. No page exports its processed Markdown
// (`includeProcessedMarkdown`, on by default since Fumadocs MDX 16): the site reads none, and a
// guide under `docs/` would import `fumadocs-core` from outside the site's folder, where it doesn't
// resolve. Their MDX options: `source.config.ts`.

/** The site's own pages: `content/`, one folder per section, in `content/meta.json`'s order. */
const docs = defineDocs({
  dir: "content",
  docs: {
    async: false,
    postprocess: { includeProcessedMarkdown: false },
    // `summary`: a guide's own first sentence, which the landing's 30-minute path shows.
    schema: pageSchema.extend({ summary: z.string().optional() }),
  },
});

/**
 * The guides a contributor reads in the repo (ADR 0063: `docs/` stays the one source). Read as files
 * at build time, never copied; their title is their `# ` line. `docs/configuration.md` belongs to
 * the configuration reference, which renders it itself.
 */
const repoDocs = defineCollections({
  type: "doc",
  dir: "../../docs",
  files: ["development.md", "agents/*.md"],
  async: false,
  postprocess: { includeProcessedMarkdown: false },
  schema: (context) =>
    z.object({
      // `context.path` is the file's path from the docs site's folder, where the build runs.
      title: z
        .string()
        .optional()
        .transform(async (title) => title ?? titleOf(await readFile(context.path, "utf8")) ?? path.basename(context.path, ".md")),
      description: z.string().optional(),
    }),
});

/**
 * The guides read from `docs/`, placed in the Contributing section: `docs/development.md` is
 * `contributing/development`, `docs/agents/domain.md` is `contributing/agents-domain`.
 */
const repoSource = (() => {
  const source = repoDocs.toFumadocsSource();
  return {
    ...source,
    files: source.files.map((file) => ({ ...file, path: `contributing/${file.path.replaceAll("/", "-")}` })),
  };
})();

export const source = loader({
  baseUrl: "/docs",
  source: { docs: docs.toFumadocsSource(), repo: repoSource },
});

export type DocsPage = ReturnType<typeof source.getPages>[number];

/** The page's file in the repo, for "Edit on GitHub": `content/` for the site's pages, `docs/` for the others. */
export const repoPathOf = (page: DocsPage): string => {
  if (page.slugs.join("/") === "reference/configuration") {
    return "docs/configuration.md";
  }
  return page.type === "repo"
    ? `docs/${page.path.replace(/^contributing\//, "").replace(/^agents-/, "agents/")}`
    : `apps/docs/content/${page.path}`;
};
