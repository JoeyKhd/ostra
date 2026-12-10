# 11: Web: bundled local SVG logos, Connectors gallery and Connect sheets

Status: ready-for-agent
Builder: web
Blocked by: 09, 10 approved
Features: F-173 (c1, c2, c5), F-174 (c3), F-175 (c5), F-176 (c1, c2), F-177 (c1, c4)
Packages: `apps/web`
Spec: `../spec.md`, section 13; ADR 0079

## What to build

**Load the `ui-taste` skill first (`AGENTS.md`),** then read `context/brand/brief.md`, `context/brand/app-design.md`, and the approved targets in `context/brand/app-targets/m16-connectors-and-docs/` (`library-connectors-gallery`, `connect-notion-sheet`, `connect-google-docs-sheet`, `connect-generic-oauth-sheet`).

- **Bundled local SVG logos (`F-173/c2`, ADR 0021):** add audited, light/dark-safe local SVG marks for all 24 curated connectors under `apps/web/src/components/library/connector-icons/` (served solely by ostra, zero remote URLs) and render clean local monogram tiles for custom registry/URL MCP servers (F-145).
- **Connectors tab first (`F-173/c1`, `c5`):** update `apps/web/src/components/library/library-page.tsx` so **Connectors** appears ahead of **Skills** and **MCP servers**, with category/search filtering, Notion and Google Docs (+ Google Drive) at the front, plain-English summaries, auth mode badges, connected-instance badges, and member-friendly suggestion action for non-admins.
- **Connect sheets:**
  - **Notion sheet (`F-176/c1`, `c2`, `F-175/c5`):** custom connection name (allowing multiple per org), auth tabs for **Sign in with Notion** (advising a dedicated Notion service account), **Business/Enterprise MCP token**, and **Internal REST token (`ntn_...`)**, project scope (`All projects` / `Selected projects`), and Read-only default switch.
  - **Google Docs sheet (`F-177/c1`, `c4`):** auth tabs for **Service Account JSON key (Recommended)** (file upload or JSON paste, instructions to share Docs/folders/Shared Drives directly with the service account email, explicit zero-DWD note) and **Google Workspace OAuth** (copyable callback URI, client ID/secret fields, `Internal` audience guidance, Testing 7-day expiry warning), project scope, and Read-only default switch.
  - **Generic gallery Connect sheet (`F-174/c3`):** optional region/read-only URL preset (e.g. EU endpoints, Linear `/readonly`, Neon `?readonly=true`), one-click OAuth start, and smooth inline fallback to "Use your own OAuth client" (with copyable callback URI) or "Use an API token" when DCR is unavailable or rejected.
- All user-facing English strings in message files; dark-first graphite theme, responsive, keyboard-accessible.

## Done when

- [ ] Playwright spec tests `F-173/c1`, `F-173/c2` (intercepting all network requests and asserting **zero** third-party host fetches), `F-173/c5`, `F-175/c5`, `F-176/c1`, `F-176/c2`, `F-177/c1`, `F-177/c4` against the fakes.
- [ ] Keyboard walk and contrast checks pass on the gallery and Connect sheets.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test`, and the new Playwright spec pass on `apps/web`.
- [ ] Committed as `✨ build Connectors gallery, local SVGs and Connect sheets`.

## Comments
