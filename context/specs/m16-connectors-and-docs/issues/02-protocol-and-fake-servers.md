# 02: Protocol minor 12 and fake OAuth, MCP, Notion and Google Docs servers

Status: ready-for-agent
Builder: adapters
Blocked by: none
Features: F-174 (c6), F-176 (c5), F-177 (c6), F-178 (c3)
Packages: `packages/protocol`, `packages/adapter-sdk`
Spec: `../spec.md`, section 5.2 and section 8; ADR 0079

## What to build

**1. `packages/protocol` (minor 11 → 12):**
- Bump `PROTOCOL_MINOR` to `12` in `packages/protocol/src/runner/version.ts` with a minor-11 compatibility codec so minor-11 runners continue working inside the negotiation window.
- Extend `mcpServerCredentialsSchema` (`packages/protocol/src/task/credentials.ts`) with optional `refreshable?: boolean` and `expiresAt?: EpochMs` (stripped when encoding for minor 11).
- Add `runnerPaths.taskMcpRefresh(taskId, name)` (`POST /runner/v1/tasks/:taskId/mcp/:name/refresh`) and `runnerPaths.taskBuiltinMcp(taskId, name)` (`POST`/`GET`/`DELETE /runner/v1/tasks/:taskId/mcp-builtin/:name`) with strict request/response schemas in `packages/protocol/src/runner/http.ts`.
- Extend task file workspace path validation to accept `.ostra/docs/<slug>.md` beside `.ostra/ticket/` and `.ostra/attachments/`.
- Add `oauthGrantIdSchema` (`OAuthGrantId`) in `packages/protocol/src/ids.ts`.

**2. `packages/adapter-sdk` (CI test fakes, zero new npm dependencies):**
- `testing/fake-oauth-mcp-server.ts`: loopback HTTP server implementing RFC 9728 PRM (path-inserted and root), RFC 8414 (both root and §3.1 path-inserted issuers), OIDC discovery, CIMD validation, DCR (`application_type` validation + toggleable `400`/`403` refusal), PKCE `S256` verification, RFC 8707 `resource` verification, RFC 9207 `iss` parameter (with mismatch test toggle), **1-step rotating refresh tokens** that revoke the entire grant if a retired refresh token is replayed concurrently, `403 insufficient_scope` challenge, RFC 7009 revocation, `client_credentials`, MCP `2026-07-28` header checks (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`), unauthenticated HTTP `200` `tools/list` toggle, and live `tools/list` mutation (for rug-pull tests).
- `testing/fake-notion-server.ts`: hosted Notion MCP (`/mcp` with `notion-search`, `notion-fetch` supporting `truncated`/`unknown_block_ids`, `notion-get-comments`, `notion-get-self`, OAuth + static Business/Enterprise MCP token, `rate_limited` tool error) and Notion REST API (`Notion-Version: 2026-03-11`, `markdown_version: "v2"` on `GET/PATCH /v1/pages/:id/markdown`, `POST /v1/search`, `GET/POST /v1/comments`, `GET /v1/users/me`, `429 Retry-After`).
- `testing/fake-google-docs-server.ts`: Google OAuth token endpoint (3LO Web OAuth checking `access_type=offline` & `prompt=consent` + RS256 Service Account JWT signature verification using `node:crypto`), Docs REST v1 (`documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` with multi-tab + nested `childTabs`, `documents.create`, `documents.batchUpdate`), Drive REST v3 (`files.list`/`files.get` returning `404` on Shared Drive items unless `supportsAllDrives=true&includeItemsFromAllDrives=true`, `files.export?mimeType=text/markdown`, `comments.list` rejecting requests without `fields`), plus optional `*mcp.googleapis.com/mcp/v1self` endpoint answering HTTP `200` on unauthenticated `tools/list`.

## Done when

- [ ] Protocol minor-11/12 matrix tests pass (`minor-11.test.ts`, `minor-12.test.ts`, `version-matrix.test.ts`).
- [ ] Unit tests for all three fakes verify their RFC/vendor contracts (`F-176/c5`, `F-177/c6`), including retired refresh-token replay revocation and Shared Drive `supportsAllDrives` enforcement.
- [ ] Zero new npm dependencies added.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add protocol minor 12 and connector test fakes`.

## Comments
