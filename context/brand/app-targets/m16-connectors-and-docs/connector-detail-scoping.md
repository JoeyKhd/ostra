# Target: Connector detail & project scoping

- **Pictures:** `connector-detail-scoping.png` / `.webp` (dark, 1440×956), `connector-detail-scoping-light.png` / `.webp` (light); `connector-detail-scoping-phone.png` / `.webp` and `-light` (390×844)
- **HTML source:** `html/connector-detail.html`, `html/phone.html?scene=detail`
- **Route:** `/organization/skills/[item-id]` (`?tab=access|tools|used-by`)
- **Features:** F-173 (c4), F-175 (c1, c4, c5), F-176 (c4), F-177 (c4)
- **Ticket:** 12

## What it shows

1. **Top bar & actions:** Breadcrumb `Organization › Skills and MCP › Notion — Acme`; right actions `Check health` (outline), `Reconnect` (outline), and `Disconnect` (danger outline; revokes tokens via RFC 7009 and deletes stored secrets after confirmation).
2. **Header:** Local Notion SVG mark, title `Notion — Acme`, green `Connected` badge, and identity line (`Acme Engineering Workspace · signed in as ostra-bot@acme.dev · connected by Alex Kim on 11 Dec 2026`).
3. **Project access (`Team or client projects`):**
   - Radio choice between `All projects` and `Selected projects` (active, matching ADR 0065's Models and keys scoping pattern).
   - Project checklist with teal checkboxes and each project's 8px colour square (`calculator`, `web-storefront` checked; `billing-platform` noting `Uses Notion — Globex`, `northwind-portal` noting `No Notion access`).
   - Calm left-ruled note explaining that removing a project releases its idle task boxes immediately and running turns release their box after the current turn finishes.
   - Primary `Save project access` button.
4. **Permissions:** Explicit write opt-in switch (`Allow agents to edit Notion pages`, `Off` by default) explaining read-only default, profile approval rules for write tools, and that plan mode always stays read-only.
5. **Folded Details:** Single disclosure row (`OAuth issuer, scopes, CIMD mode and tool-list hash`) keeping technical OAuth fields off the primary reading flow.
6. **Right properties panel (320px):** Connection metadata (`Status`, `Workspace`, `Account`, `Connected by`, `Connected`, `Last check`), `Used by` profile attachments (`Every profile` toggle + attached profiles + `+ Attach to a profile`), `Other Notion connections` (`Notion — Globex`, proving multiple named connections per org), and compact `Technical details` (`Auth`, `Issuer`, `Tokens: In secret store`, `Tool hash`) — never a token value.

## States covered

- Connected state with `Selected projects` checklist (`connector-detail-scoping.png`, `-light`).
- Phone layout with 44px project checklist rows and full-width Disconnect / Save access actions (`connector-detail-scoping-phone.png`, `-light`).

## Words

- `Connected` · `Check health` · `Reconnect` · `Disconnect`
- `Project access` · `Team or client projects` · `Scoped to 2 of 4 projects`
- `All projects` · `Selected projects`
- `Removing a project releases its idle task boxes immediately, and running turns release their box after the current turn finishes.`
- `Save project access` · `Allow agents to edit Notion pages`
- `In secret store`
