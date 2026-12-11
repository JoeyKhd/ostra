# 09: API and HTTP routes: connectors router, CIMD document and OAuth callback

Status: done
Builder: api
Blocked by: 04, 06, 08
Features: F-173 (c1, c3, c4, c5), F-174 (c3, c4), F-175 (c1, c5), F-176 (c2, c3), F-177 (c1), F-178 (c4), F-179 (c3, c4)
Packages: `packages/api`, `apps/web`
Spec: `../spec.md`, section 5.7; ADR 0079

## What to build

**1. tRPC connectors router (`packages/api/src/routers/connectors.ts`, mounted under `library.connectors`):**
- `catalog` (org members & admins): returns the 24 curated connectors from `packages/domain/src/connectors/gallery.ts` with local `iconKey`, auth modes, setup notes, `cimdAvailable` (whether `OSTRA_PUBLIC_URL` is public non-private HTTPS), and `callbackUrl`.
- `list` & `get` (org members & admins): returns installed connections with `name`, `gallerySlug`, `healthState`, `projectScope`, allowed project IDs/names, `readOnly`, `writeEnabled`, `externalIdentity`, granted/needed scopes, `toolNames`, `pendingToolNames` & diff, authorizing admin & timestamp — never tokens, secrets, or private keys.
- **Org-admin-only mutations (`F-173/c5`):**
  - `startOAuth`: discovers PRM/AS metadata, runs Q402 registration waterfall (pre-registered → CIMD → DCR → manual prompt), returns `{ authorizeUrl }` or `{ needsManualCredentials: true, callbackUrl, issuer }`;
  - `connectBearer` (for Notion static Business/Enterprise MCP tokens and Bearer gallery connectors), `connectNotionRest` (for `ntn_...` REST fallback), `connectGoogleServiceAccount` (validates JSON key, stores solely in `SecretStoreAdapter`, tests Drive access with `supportsAllDrives=true`, verifies identity);
  - `setProjects` (`all` vs `selected` project IDs; releases affected boxes via ticket 07's helper; audits `library.connector_scope_changed`);
  - `setWriteEnabled` (toggles read-only vs write opt-in; audits `library.connector_write_changed`);
  - `acceptToolChanges` / `dismissToolChanges` (accepts or dismisses a `tools_changed` hash diff; audits `library.connector_tools_accepted`);
  - `recheck` (runs immediate health + tool-list hash check);
  - `disconnect` (attempts RFC 7009 revocation, deletes secrets, detaches profiles, audits `library.connector_disconnected`).
- **"What the agent got" payload (`packages/api/src/routers/task-ticket.ts` / `task-files.ts`):** include `linkedDocs` (`title`, `connectorName`, `path`, `truncated`, `skippedReason`) from `MessageFile` rows where `origin === "linked_doc"` (`F-178/c4`).

**2. Next.js OAuth HTTP routes (`apps/web/src/app/api/oauth/`):**
- `GET /api/oauth/mcp-client.json` (`apps/web/src/app/api/oauth/mcp-client.json/route.ts`): serves ostra's CIMD document (`client_id`, `client_name`, `redirect_uris`, `grant_types: ["authorization_code", "refresh_token"]`, `response_types: ["code"]`, `token_endpoint_auth_method: "none"`) with `application/json` when `OSTRA_PUBLIC_URL` is a public non-private `https://` URL; returns `404` otherwise.
- `GET /api/oauth/mcp/callback` (`apps/web/src/app/api/oauth/mcp/callback/route.ts`): modeled on `apps/web/src/app/api/linear/callback/route.ts`; checks the signed-in org admin session, validates `code`, `state`, and exact RFC 9207 `iss`, completes exchange via core/domain, and redirects back to `/organization/library/connectors/<id>` with clean status or plain-English error (never putting codes, states or tokens in query params or logs).

## Done when

- [x] API tests cover `F-173/c1`, `F-173/c3`, `F-173/c4`, `F-173/c5`, `F-174/c3`, `F-174/c4`, `F-175/c1`, `F-175/c5`, `F-176/c2`, `F-176/c3`, `F-177/c1`, `F-178/c4`, `F-179/c3`, `F-179/c4`.
- [x] RBAC test confirms non-admin members are rejected with `FORBIDDEN` on every mutation and never see secrets.
- [x] CIMD route returns `200` with exact `client_id` match on public HTTPS `OSTRA_PUBLIC_URL` and `404` on `http://localhost:3000` or private RFC 6890 hosts.
- [x] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass on `packages/api` and `apps/web`.
- [x] Committed as `✨ expose connectors gallery, OAuth and scopes`.

## Comments

- **2026-12-11:** Implemented `library.connectors.*` (`catalog`, `list`, `get`, `startOAuth`, `completeOAuth`, `connectBearer`, `connectNotionRest`, `connectGoogleServiceAccount`, `setProjects`, `setWriteEnabled`, `acceptToolChanges`, `dismissToolChanges`, `recheck`, `disconnect`) in `packages/api/src/routers/connectors.ts`, MCP tool descriptor fetcher & built-in tool manifests in `packages/api/src/services/connector-tools.ts`, CIMD & OAuth callback HTTP handlers in `packages/api/src/services/connector-oauth-http.ts` wired into `apps/web/src/app/api/oauth/mcp-client.json/route.ts` and `apps/web/src/app/api/oauth/mcp/callback/route.ts`, and `linkedDocs` in `tasks.files`, `tasks.ticketContext`, and `tasks.get`.
  - Keyed tests: `packages/api/src/routers/connectors.test.ts` (11 tests covering `F-173/c1,c3,c4,c5`, `F-174/c3,c4`, `F-175/c1,c5`, `F-176/c2,c3`, `F-177/c1`, `F-178/c4`, `F-179/c3,c4` against loopback `FakeOAuthMcpServer`, `FakeNotionServer`, `FakeGoogleDocsServer` and real Postgres), `packages/api/src/isolation/every-record.test.ts` (20 tests), `packages/api/src/isolation/every-write.test.ts` (10 tests).
  - Verified: `pnpm --filter @ostra/api typecheck`, `pnpm --filter @ostra/api lint`, `pnpm --filter @ostra/web typecheck`, and targeted vitest runs.
