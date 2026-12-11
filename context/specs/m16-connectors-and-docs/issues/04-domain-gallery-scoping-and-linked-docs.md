# 04: Domain: 24-connector gallery catalog, project scoping, linked docs and tool-list hash

Status: done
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

- [x] Tests named `F-173/c1`, `F-173/c3`, `F-173/c4`, `F-175/c1`, `F-176/c4`, `F-178/c1`, `F-178/c2`, `F-179/c3` pass in `packages/domain`.
- [x] `packages/domain/src/settings.test.ts` passes with the four new settings documented in `docs/configuration.md`.
- [x] Targeted checks (`@ostra/domain` typecheck, lint, tests; `@ostra/api` typecheck; verified zero new errors in `@ostra/core` and `@ostra/web` typecheck) pass.
- [ ] Committed as `✨ add connectors gallery catalog, scoping and linked-doc domain`.

## Comments

- 2026-12-11: Added pure connector domain modules under `packages/domain/src/connectors/` (`gallery.ts` with the 24 verified `streamable-http` connectors ordered Notion → Google Docs → Google Drive first, zero remote image URLs, PayPal excluded, regional/preset/param URL resolver and multi-instance item naming; `scoping.ts` with ADR 0065 project-scoping, non-blocking health/source-rule filtering, scope-narrowing box-release planning and read-only/write gating; `linked-docs.ts` with Notion/Google Docs/Drive URL extraction, `?p=` peek precedence, `hint-only` slugs/Unique-IDs, ADR 0057/0076 author-trust filtering, safe `.ostra/docs/<slug>.md` slugger and count/byte cap planner; `tool-hash.ts` with canonical SHA-256 `toolListHash` and structured `added`/`removed`/`changed` diff). Added `OSTRA_LINKED_DOCS_MAX`, `OSTRA_LINKED_DOCS_MAX_KIB`, `OSTRA_NOTION_API_URL`, `OSTRA_GOOGLE_API_URL` to `packages/domain/src/settings.ts` and `docs/configuration.md`, added `library.connector_*` audit actions (`connectorAuditActions`) on existing `library-item` `AuditEntityKind`, added `OAuthGrantId` to `EntityId` in `packages/domain/src/ports.ts`, re-exported from `packages/domain/src/index.ts`, and updated `context/domain-model.md`.
  - Verified with `packages/domain/src/connectors/gallery.test.ts` (`F-173/c1`, `F-173/c3`, `F-173/c4`, `F-176/c4`), `packages/domain/src/connectors/scoping.test.ts` (`F-175/c1`, `F-176/c4`, `F-179/c3`), `packages/domain/src/connectors/linked-docs.test.ts` (`F-178/c1`, `F-178/c2`), `packages/domain/src/connectors/tool-hash.test.ts` (`F-179/c3`), `packages/domain/src/settings.test.ts` (`F-178`), `packages/domain/src/settings-docs-reference.test.ts` (`F-058/c1`), `pnpm --filter @ostra/domain typecheck`, `pnpm --filter @ostra/domain lint`, and `pnpm --filter @ostra/api typecheck`.
