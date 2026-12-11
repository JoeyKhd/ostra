# Target: Connect Google Docs sheet

- **Pictures:** `connect-google-docs-sheet.png` / `.webp` (dark, 1440×956), `connect-google-docs-sheet-light.png` / `.webp` (light)
- **HTML source:** `html/connect-sheet.html?kind=google-docs`, `html/states.html` (Google Workspace OAuth tab)
- **Route:** Right `Sheet` (560px) over `/organization/skills` (`?connect=google-docs`)
- **Features:** F-175 (c1, c5), F-177 (c1, c4)
- **Ticket:** 11

## What it shows

1. **Header:** Bundled local Google Docs SVG mark, `Connect Google Docs`, and plain-English subtitle (`Read multi-tab Google Docs, Shared Drives and comments through ostra's built-in connector.`).
2. **Connection name:** Editable label (`Google Docs — Acme`) supporting multiple accounts/clients.
3. **Authentication tabs:** Two-way segmented control:
   - **Service Account JSON · Recommended** (active): Key upload/paste dropzone showing verified file (`acme-ostra-docs-sa.json · Valid key`), extracted service-account email (`ostra-docs@acme-prod.iam.gserviceaccount.com`) with one-click `Copy email`, and a left-ruled direct-share guidance note explicitly stating zero Domain-Wide Delegation, zero 7-day token expiry, and no Workspace super-admin required.
   - **Google Workspace OAuth** (shown in `connectors-and-docs-states.png`): Copyable callback URI (`https://ostra.acme.dev/api/oauth/mcp/callback`), Client ID and masked Client secret inputs, and an inline note recommending `Audience = Internal` (no Google verification, no 7-day expiry) while warning that External apps in `Testing` expire refresh tokens after 7 days.
4. **Project access:** `All projects` (selected) vs `Selected projects`.
5. **Read-only by default:** Teal switch (`On`) explaining read-only Docs and Drive access across every tab and comment until an admin opts in to edits.
6. **Folded Details:** `Docs v1 (all tabs) · Drive v3 (Shared Drives) · RS256 JWT on core`.
7. **Footer:** Private-key secret-store assurance, `Cancel`, and primary `Verify and connect`.

## States covered

- Direct-shared Service Account JSON upload/paste verified state (`connect-google-docs-sheet.png`, `-light`).
- Google Workspace 3LO Web OAuth tab with `Internal` guidance and `Testing` 7-day expiry notice (`connectors-and-docs-states.png`).

## Words

- `Connect Google Docs` · `Service Account JSON` (`Recommended`) · `Google Workspace OAuth`
- `Share specific Docs, folders or Shared Drives with this email. No Domain-Wide Delegation, no 7-day token expiry, and no Workspace super-admin required. Agents only reach files you share with it.`
- `Choose Audience = Internal in Google Auth Platform for Workspace orgs — no Google verification and no 7-day expiry. External apps left in Testing expire refresh tokens after 7 days.`
- `Read-only by default` · `Verify and connect`
