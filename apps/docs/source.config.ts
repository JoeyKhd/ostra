import { defineConfig } from "fumadocs-mdx/config";

import { headingRemarkPlugins } from "./markdown/heading-plugins.ts";
import { remarkCallouts, remarkCodeMeta, remarkStepsAsWritten } from "./markdown/remark-plugins.ts";

// Fumadocs MDX's options for every collection. The collections themselves, the site's pages and the
// repo's guides, are in `src/lib/source.ts` (its Macro API).
export default defineConfig({
  mdxOptions: {
    // Code is highlighted by `CodeBlock` with the docs' graphite tokens.
    rehypeCodeOptions: false,
    // Keep Markdown image URLs as plain strings (`/screenshots/...`) so `DocImage` can pair dark/light
    // screenshots and prefix `basePath` directly from `public/screenshots/`.
    remarkImageOptions: false,
    remarkPlugins: (defaults) => [...headingRemarkPlugins, remarkStepsAsWritten, remarkCallouts, remarkCodeMeta, ...defaults],
  },
});
