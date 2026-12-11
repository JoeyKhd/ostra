# Target: Task "What the agent got" — Linked documents

- **Pictures:** `what-the-agent-got-linked-docs.png` / `.webp` (dark, 1440×956), `what-the-agent-got-linked-docs-light.png` / `.webp` (light)
- **HTML source:** `html/task-linked-docs.html`
- **Route:** `/projects/[project-id]/tasks/[task-id]` (expanded `What the agent got` bubble in the task thread)
- **Features:** F-178 (c3, c4, c5)
- **Ticket:** 12

## What it shows

1. **Expanded `What the agent got` bubble on `CALC-204`:**
   - Ticket header, facts row, and description referencing a Notion specification and a multi-tab Google Doc.
   - **Linked documents** section (`2 saved in .ostra/docs/ · 1 skipped`):
     - **Notion doc:** Local Notion mini-logo, full title `Checkout rounding specification`, right-aligned `42 KB · Notion — Acme`, and second-line mono path badge `.ostra/docs/checkout-rounding-spec.md`.
     - **Google Doc:** Local Google Docs mini-logo, full title `Q1 Billing & Tax PRD`, teal tab indicator `Tab: API design`, right-aligned truncation badge `Truncated at 256 KiB`, and second-line `.ostra/docs/q1-billing-and-tax-prd.md` with `Google Docs — Acme`.
     - **Quiet skip row:** Dashed muted row (never amber or red) for an inaccessible or cross-client link (`Globex pricing matrix` · `Skipped: no access on this project's connectors`), never blocking task start.
   - Calm shield note beneath the rows: `Saved as untrusted data. Full docs and sibling tabs stay reachable live through this project's Notion and Google Docs connectors.`
2. **Thread below the bubble:** Collapsed step reading `.ostra/docs/checkout-rounding-spec.md` and live step reading a sibling tab (`Reading tab "Edge cases" via Google Docs MCP`) — illustrating hybrid delivery (bounded pre-fetch + live MCP tools).
3. **Right properties panel (320px):** Standard ticket metadata separated by a hairline from **Connectors active (`2`)** showing `Notion — Acme` (`Read-only · proxied`), `Google Docs — Acme` (`Read-only · built-in MCP`), and `Linked docs: 2 saved · 1 skipped`.

## States covered

- Fetched Notion page + multi-tab truncated Google Doc + quietly skipped cross-client link (`what-the-agent-got-linked-docs.png`, `-light`).

## Words

- `Linked documents` · `2 saved in .ostra/docs/ · 1 skipped`
- `Tab: API design` · `Truncated at 256 KiB`
- `Skipped: no access on this project's connectors`
- `Saved as untrusted data. Full docs and sibling tabs stay reachable live through this project's Notion and Google Docs connectors.`
- `Connectors active` · `Read-only · proxied` · `Read-only · built-in MCP`
