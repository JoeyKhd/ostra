# Target: Connect Notion sheet

- **Pictures:** `connect-notion-sheet.png` / `.webp` (dark, 1440×956), `connect-notion-sheet-light.png` / `.webp` (light)
- **HTML source:** `html/connect-sheet.html?kind=notion`, `html/states.html` (MCP token & REST `ntn_…` tabs)
- **Route:** Right `Sheet` (560px) over `/organization/skills` (`?connect=notion`)
- **Features:** F-173 (c4), F-175 (c1, c5), F-176 (c1, c2, c4)
- **Ticket:** 11

## What it shows

1. **Header:** Bundled local Notion SVG mark (38px tile), `Connect Notion`, and plain-English subtitle (`Shared with your team. Agents pre-fetch linked pages and search via Notion MCP.`).
2. **Connection name:** Editable field (`Notion — Acme`) supporting multiple named Notion workspaces per organization (e.g. one per client).
3. **Authentication tabs:** Three-way segmented control:
   - **Sign in with Notion** (active default): Left-ruled guidance recommending a dedicated Notion service account (`ostra-bot@acme.dev`) shared only on pages agents should read rather than a personal account, plus a folded **Details** disclosure (`OAuth 2.1 · mcp.notion.com · rotating refresh`) keeping CIMD/DCR/PKCE internals off the surface.
   - **MCP token** (shown in `connectors-and-docs-states.png`): Headless Business/Enterprise static MCP token sent as Bearer to `https://mcp.notion.com/mcp`.
   - **REST token** (shown in `connectors-and-docs-states.png`): Optional `ntn_…` internal integration token served through core's built-in Notion REST MCP (`Notion-Version: 2026-03-11`).
4. **Project access:** Radio choice between `All projects` and `Selected projects` (active, showing `calculator` and `web-storefront` checked in teal while client projects `billing-platform` and `northwind-portal` remain unchecked).
5. **Read-only by default:** Teal switch (`On`) explaining agents can search and read pages and comments, and plan mode always stays read-only.
6. **Footer:** Secret-store assurance (`Tokens stay encrypted in ostra's secret store and never enter the agent's box.`), `Cancel`, and primary `Sign in with Notion ↗`.

## States covered

- OAuth sign-in with dedicated service-account guidance (`connect-notion-sheet.png`, `-light`).
- Business/Enterprise static MCP token tab and optional `ntn_…` internal REST token tab (`connectors-and-docs-states.png`).
- `Selected projects` checklist scoping one workspace to specific projects.

## Words

- `Connect Notion` · `Connection name` · `Supports multiple workspaces`
- `Sign in with Notion` · `MCP token` · `REST token`
- `Use a dedicated Notion service account. Sign in with a bot user (such as ostra-bot@acme.dev) shared only on the pages and databases agents should read — not a personal account.`
- `Project access` · `All projects` · `Selected projects`
- `Read-only by default` · `Tokens stay encrypted in ostra's secret store and never enter the agent's box.`
