import { defineConfig } from "fumadocs-mdx/config";

import { headingRemarkPlugins } from "./markdown/heading-plugins.ts";
import { remarkCallouts, remarkCodeMeta, remarkStepsAsWritten } from "./markdown/remark-plugins.ts";

// Fumadocs MDX's options for every collection. The collections themselves, the site's pages and the
// repo's guides, are in `src/lib/source.ts` (its Macro API).
export default defineConfig({
  mdxOptions: {
    // Code is drawn in the brand's mono, in one colour, as the targets do: no syntax theme.
    rehypeCodeOptions: false,
    remarkPlugins: (defaults) => [...headingRemarkPlugins, remarkStepsAsWritten, remarkCallouts, remarkCodeMeta, ...defaults],
  },
});
