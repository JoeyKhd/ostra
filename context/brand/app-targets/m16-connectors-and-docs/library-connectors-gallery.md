# Target: Organization › Library — Connectors gallery

- **Pictures:** `library-connectors-gallery.png` / `.webp` (dark, 1440×956), `library-connectors-gallery-light.png` / `.webp` (light); `library-connectors-gallery-phone.png` / `.webp` and `-light` (390×844)
- **HTML source:** `html/gallery.html`, `html/phone.html?scene=gallery`, `html/states.html` (all 24 local marks & custom monogram/member view)
- **Route:** `/organization/skills` (Connectors tab active by default, `?tab=connectors|skills|mcp|updates`)
- **Features:** F-173 (c1, c2, c4, c5)
- **Ticket:** 11

## What it shows

1. **Connectors tab first:** Active ahead of `Skills 9`, `MCP servers 5`, and `Updates 2`. Top bar keeps `Browse marketplace` and `+ Add from a source` (both outline so gallery actions stay calm and uncluttered).
2. **Search & category bar:** Single horizontal row with `Search 24 connectors…` and category pills (`All`, `Docs`, `Issues`, `Code`, `Observability`, `Cloud`, `Payments`).
3. **24 curated cards with local SVG marks:** Notion, Google Docs, and Google Drive sit featured on row 1 (subtle `--raise` card fill with `--line-2` edge), followed by the rest of the 24 official Streamable HTTP connectors. Each card shows its bundled local SVG logo, category, plain two-line summary, auth badge (or live `N connected` badge with status dot), and `Connect` / `Add another` button. All 24 local SVG marks are shown together on `connectors-and-docs-states.png`.
4. **Right properties panel (320px):**
   - **Connected (`5`):** Lists every named instance across the organization — including two separate Notion workspaces (`Notion — Acme` on 2 projects and `Notion — Globex` on 1 project), `Google Docs — Acme`, `Sentry — Acme` (amber `Reconnect`), and `Linear — Read-only` (teal `Review`).
   - **Custom MCP servers (`2`):** Renders clean local monogram tiles (`IN` `incidents`, `CR` `crm-internal`) with zero external image fetches.
   - **Team sharing:** Concise policy summary (`Manage: Org admins`, `Members: Suggest`, `Scope: Org or client projects`, `Logos: Bundled locally`).

## States covered

- Admin view (Connect / Add another) vs member read-only view with `Suggest a connector` (`connectors-and-docs-states.png`).
- Multiple named connections of the same gallery connector (`Notion — Acme` + `Notion — Globex`).
- Custom MCP servers rendered as local monogram tiles (`IN`, `CR`, `BI`).
- Phone stacked layout (`library-connectors-gallery-phone.png` and `-light`).

## Words

- `Connectors` · `Skills` · `MCP servers` · `Updates`
- `Shared with your team in Acme Corp. Scope any connector to all projects or one client's projects.`
- `Search 24 connectors…` · `2 connected` · `Add another` · `Connect`
- `Custom servers use local monograms. No third-party icons are fetched.`
- `Suggest a connector`
