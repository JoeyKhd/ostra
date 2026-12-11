# 03: MCP OAuth 2.1 client, Google Docs/Drive REST client and Notion client

Status: done
Builder: adapters
Blocked by: 02
Features: F-174 (c1, c2, c3, c4, c7, c8), F-176 (c1, c2, c3, c5), F-177 (c1, c3, c4, c5, c6)
Packages: `packages/domain`
Spec: `../spec.md`, section 5.3; ADR 0079

## What to build

Pure, strictly typed protocol clients in `packages/domain/src/connectors/` using only `fetch`, `node:crypto`, Zod (loose schemas for external vendor payloads, strict for ostra's), and existing `packages/domain/src/library/outbound.ts` SSRF guards (zero new npm dependencies):

- **`mcp-oauth.ts`:**
  - RFC 9728 Protected Resource Metadata discovery (`WWW-Authenticate` `resource_metadata` when `401` returns it, else `/.well-known/oauth-protected-resource<path>` then root `/.well-known/oauth-protected-resource`), detecting OAuth even when unauthenticated `tools/list` answers HTTP `200`.
  - RFC 8414 §3.1 path-insertion and OpenID Connect Discovery 1.0 (`/.well-known/oauth-authorization-server/<path>` → `/.well-known/openid-configuration/<path>` → `/<path>/.well-known/openid-configuration`, and root equivalents), enforcing exact string `issuer` equality and hard refusal when `code_challenge_methods_supported` omits `S256`.
  - Registration selector in spec priority order (Q402): pre-registered credentials → instance CIMD (`<OSTRA_PUBLIC_URL>/api/oauth/mcp-client.json`) only when `OSTRA_PUBLIC_URL` is public non-loopback non-private `https://` and AS advertises `client_id_metadata_document_supported: true` → DCR (RFC 7591, `application_type: "native"` on loopback and `"web"` otherwise) → manual credentials / Bearer fallback on DCR refusal.
  - PKCE `S256` generator, authorize URL builder (RFC 8707 `resource`, `offline_access` when advertised, `access_type=offline&prompt=consent` for Google), strict RFC 9207 `iss` callback validator (zero normalization), token exchange, refresh exchange, `grant_type=client_credentials` (`ext-auth`), `403 insufficient_scope` parser & scope union, and RFC 7009 revocation helper.
- **`google-docs-client.ts`:**
  - Google Service Account JSON parser/validator + RS256 JWT assertion signer (`node:crypto` `createSign("RSA-SHA256")`) and 1-hour access-token exchange (no Domain-Wide Delegation).
  - Docs REST v1 `getDocument` (`includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`), `createDocument`, `appendToTab`, `replaceTextInTab` (mapped to `documents.batchUpdate` with UTF-16 safety), and deterministic multi-tab + recursive `childTabs` Markdown renderer preserving `tabId` (`t.0`, `t.<id>`), headings, tables, lists and links.
  - Drive REST v3 `searchDocs` / `getFileMetadata` (always sending `supportsAllDrives=true&includeItemsFromAllDrives=true`), optional single-tab `exportMarkdown` (`files.export?mimeType=text/markdown`), `listComments` (always sending explicit `fields`), and `createComment`.
- **`notion-client.ts`:**
  - Hosted Notion MCP helpers (parsing initial OAuth exchange identity fields `workspace_name`, `workspace_id`, `bot_id`, `notion-get-self`, `notion-fetch` truncation/unknown blocks, and `rate_limited` `structuredContent` errors).
  - Notion REST client (`Notion-Version: 2026-03-11`, `markdown_version: "v2"`) for `GET/PATCH /v1/pages/:id/markdown`, `POST /v1/search`, `GET/POST /v1/comments`, `POST /v1/pages`, `POST /v1/data_sources/:id/query`, `GET /v1/users/me`, and `429 Retry-After` handling.

## Done when

- [x] Tests named `F-174/c1`, `F-174/c2`, `F-174/c3`, `F-174/c4`, `F-174/c7`, `F-174/c8` pass against `fake-oauth-mcp-server.ts` (including path-inserted issuers like Stripe/GitHub, exact `iss` mismatch rejection, missing `S256` refusal, and DCR refusal fallback).
- [x] Tests named `F-176/c1`, `F-176/c2`, `F-176/c3`, `F-176/c5` pass against `fake-notion-server.ts`.
- [x] Tests named `F-177/c1`, `F-177/c3`, `F-177/c4`, `F-177/c5`, `F-177/c6` pass against `fake-google-docs-server.ts` (including RS256 JWT mint, nested `childTabs` Markdown, Shared Drive `supportsAllDrives`, mandatory comments `fields`, and `*mcp.googleapis.com/mcp/v1self` PRM detection on HTTP `200` `tools/list`).
- [x] Zero tokens, secrets, private keys, or doc text ever appear in logs or thrown error messages.
- [x] The whole-repo checks pass.
- [ ] Committed as `✨ add MCP OAuth 2.1, Google Docs and Notion clients`.

## Comments

- **2026-12-11:** Implemented pure, zero-new-dependency protocol clients in `packages/domain/src/connectors/` (`mcp-oauth.ts`, `google-docs-client.ts`, `notion-client.ts`), extended `packages/domain/src/library/outbound.ts` with `"PATCH"` for Notion REST Markdown updates, and re-exported them from `packages/domain/src/index.ts`. Verified with `pnpm --filter @ostra/domain typecheck`, `pnpm --filter @ostra/domain lint`, `pnpm check:licenses`, and keyed Vitest suites:
  - `packages/domain/src/connectors/mcp-oauth.test.ts` (`F-174/c1`, `F-174/c2`, `F-174/c3`, `F-174/c4`, `F-174/c7`, `F-174/c8`)
  - `packages/domain/src/connectors/notion-client.test.ts` (`F-176/c1`, `F-176/c2`, `F-176/c3`, `F-176/c5`)
  - `packages/domain/src/connectors/google-docs-client.test.ts` (`F-177/c1`, `F-177/c3`, `F-177/c4`, `F-177/c5`, `F-177/c6`)
  - `packages/domain/src/library/outbound.test.ts` (SSRF regression check)
