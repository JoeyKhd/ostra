# 04: Domain: 24-connector gallery catalog, project scoping, linked docs and tool-list hash

Status: ready-for-agent
Builder: core
Blocked by: 01, 02
Features: F-173 (c1, c3, c4), F-175 (c1), F-176 (c4), F-178 (c1, c2), F-179 (c3)
Packages: `packages/domain`, `docs/`, `context/`
Spec: `../spec.md`, section 5.4, section 5.8 and section 14; ADR 0079

## What to build

Pure domain modules under `packages/domain/src/connectors/`:

- **`gallery.ts`:** Typed catalog of the 24 verified hosted `streamable-http` remote connectors from `research/mcp-connectors-gallery.md` §5 — **Notion** and **Google Docs** (+ **Google Drive**) first, followed by Linear, Atlassian Rovo, Asana, monday.com, GitHub, Figma, Sentry, PostHog, Honeycomb, PagerDuty, Vercel, Cloudflare, Supabase, Neon, Stripe, Square, Intercom, HubSpot, Box, Webflow and Context7 (PayPal excluded per §7). Each entry carries `slug`, `title`, `category`, `summary`, `iconKey`, `defaultUrl`, optional `regions`/`urlOptions` (e.g. EU endpoints, Linear `/readonly`, Neon `?readonly=true`, Supabase `?project_ref=`), `authModes`, `defaultReadOnly` (`true` for Notion and Google Docs per Q404), and setup notes. Zero third-party icon URLs anywhere in the catalog.
- **`scoping.ts`:** Pure ADR 0065 project-scoping helpers (`connectorAllowedInProject`, `filterConnectorsForProject`, `isConnectorRunnable`), handling `projectScope: "all" | "selected"`, non-blocking omission of `needs_reauth` / `disconnected`, and `librarySourceRule` enforcement (`any` warns on `tools_changed`, `listed` holds until accepted — Q407).
- **`linked-docs.ts`:** Pure URL extractor for Notion (`notion.so`, `www.notion.so`, `*.notion.site`, `app.notion.com/p/...`, preferring `?p=<32-hex>` peek IDs, leaving custom slugs / `TASK-123` links as `hint-only`) and Google Docs (`docs.google.com/document/(?:u/\d+/|a/[^/]+/)?d/([a-zA-Z0-9-_]+)` with `?tab=<tabId>`, plus `drive.google.com/open?id=` and `/file/d/<id>`), author-trust filter (skips `author_association: NONE` outside authors on public repos per ADR 0057/0076), safe `.ostra/docs/<slug>.md` slugger, and cap planner (`OSTRA_LINKED_DOCS_MAX`, `OSTRA_LINKED_DOCS_MAX_KIB`).
- **`tool-hash.ts`:** Canonical SHA-256 hash over sorted `{ name, description, inputSchema }` tool descriptors and structured diff (`added`, `removed`, `changed`).
- **Settings & audit:** Add `OSTRA_LINKED_DOCS_MAX` (`3`), `OSTRA_LINKED_DOCS_MAX_KIB` (`256`), `OSTRA_NOTION_API_URL` (unset), `OSTRA_GOOGLE_API_URL` (unset) to `packages/domain/src/settings.ts` and their four lines to `docs/configuration.md` in the same commit (`packages/domain/src/settings.test.ts`). Add IDs-only connector audit action constants (`library.connector_*`).
- **Domain model doc:** Update `context/domain-model.md` with Connector connection, Connector project scope, OAuth grant, and Linked document.

## Done when

- [ ] Tests named `F-173/c1`, `F-173/c3`, `F-173/c4`, `F-175/c1`, `F-176/c4`, `F-178/c1`, `F-178/c2`, `F-179/c3` pass in `packages/domain`.
- [ ] `packages/domain/src/settings.test.ts` passes with the four new settings documented in `docs/configuration.md`.
- [ ] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass on `packages/domain` and its consumers.
- [ ] Committed as `✨ add connectors gallery catalog, scoping and linked-doc domain`.

## Comments
