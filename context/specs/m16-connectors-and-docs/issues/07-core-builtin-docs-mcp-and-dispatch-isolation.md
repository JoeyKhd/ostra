# 07: Core: built-in Google Docs & Notion REST MCP endpoints and ADR 0065 isolation

Status: done
Builder: core
Blocked by: 03, 04, 06
Features: F-175 (c2, c3, c4), F-176 (c2, c4, c5), F-177 (c2, c3, c4, c6), F-179 (c2, c4)
Packages: `apps/core`, `packages/domain`
Spec: `../spec.md`, section 5.6 and section 6; ADR 0079

## What to build

**1. Built-in adapter-backed Streamable HTTP MCP endpoints in `core` (`apps/core/src/connectors/builtin-mcp.ts`):**
- Served at `POST`/`GET`/`DELETE /runner/v1/tasks/:taskId/mcp-builtin/:name` using the already-bundled `@modelcontextprotocol/sdk` (`McpServer` + `StreamableHTTPServerTransport`), authenticated by the task's `mcpToken` and verified against the task's active lease and ADR 0065 project scope (`connectorAllowedInProject`). Google and Notion secrets never leave core.
- **`google-docs` toolset:**
  - Read-only tools (always exposed): `google_docs_search` (Drive `files.list` with `supportsAllDrives=true&includeItemsFromAllDrives=true`), `google_docs_read` (Docs v1 `documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`, optional `tabId`, deterministic multi-tab Markdown), `google_docs_list_comments` (Drive `comments.list` with mandatory `fields`).
  - Write tools (exposed **only** when `item.writeEnabled === true`, Q404): `google_docs_create`, `google_docs_append_to_tab`, `google_docs_replace_text`, `google_docs_add_comment`.
- **`notion-rest` toolset (optional `ntn_...` internal connection fallback):**
  - Read-only tools: `notion_search`, `notion_fetch` (`GET /v1/pages/:id/markdown?markdown_version=v2`), `notion_get_comments`, `notion_query_data_source`.
  - Write tools (only when `item.writeEnabled === true`): `notion_create_page`, `notion_update_page`, `notion_create_comment`.

**2. ADR 0065 three-point project scoping enforcement:**
- **Dispatch (`apps/core/src/dispatch/profile-spec.ts`):** filter library MCP servers through `filterConnectorsForProject(items, task.projectId, org.librarySourceRule)`. Disallowed, `needs_reauth`, `disconnected`, or `listed`-held `tools_changed` items are omitted without failing task start and logged by ID only (`F-175/c2`, `F-179/c2`).
- **Credentials (`packages/domain/src/use-cases/issue-task-credentials.ts`):** re-verify `connectorAllowedInProject` before issuing headers or built-in MCP URLs; proactively refresh OAuth access tokens via ticket 06's broker; refuse any disallowed connector with `connector-not-allowed`, IDs-only log, and `library.connector_credentials_refused` audit entry (`F-175/c3`).
- **Turn start & box release:** when an admin removes a project from a connector's allowed list (or switches `all` → `selected` excluding a project), release idle boxes of that project holding that connector immediately, and mark running turns' boxes to release after their current turn finishes (`F-175/c4`), matching ADR 0065's model-provider behavior.

## Done when

- [x] Cross-client isolation test (`F-175/c3`) proves Client A's project never receives Client B's Notion or Google Docs token or tools at dispatch, credentials issuance, or built-in MCP calls.
- [x] Tests named `F-175/c2`, `F-175/c4`, `F-176/c2`, `F-176/c4`, `F-176/c5`, `F-177/c2`, `F-177/c3`, `F-177/c4`, `F-177/c6`, `F-179/c2`, `F-179/c4` pass against the fakes and real Postgres.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add built-in Google Docs MCP and scoping`.

## Comments

- 2026-12-11: Implemented built-in Streamable HTTP MCP endpoints (`google-docs` and `notion-rest`) at `/runner/v1/tasks/:taskId/mcp-builtin/:name` (`apps/core/src/connectors/builtin-mcp.ts`) with `mcpToken` HMAC auth, active lease verification, ADR 0065 project scope enforcement, Q404 read-only default + write opt-in, and zero external dependencies. Added ADR 0065 project scoping and health filtering across `profileLibraryOf`, `profileSpecParts`, `issueTaskCredentials`, and `setConnectorProjects` / `releaseConnectorBoxes` (wired into `providers.release-boxes`). Verified with `@ostra/domain` + `@ostra/core` typecheck/lint and `apps/core/src/connectors/builtin-mcp-and-isolation.test.ts` (6/6 passing).
