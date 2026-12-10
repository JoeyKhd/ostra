# 08: Core: linked-doc pre-fetch, daily health checks and tool-list rug-pull detection

Status: ready-for-agent
Builder: core
Blocked by: 04, 06, 07
Features: F-178 (c1, c2, c3, c4, c5), F-179 (c1, c2, c3, c4)
Packages: `apps/core`
Spec: `../spec.md`, section 5.6; ADR 0079

## What to build

**1. Linked-doc pre-fetch (`apps/core/src/connectors/linked-docs.ts`):**
- Hook into ticket start/reopen context ingest (`apps/core/src/tracker/context.ts`), issue command start, Slack prompt start, and panel message send.
- Extract Notion and Google Docs URLs via `packages/domain/src/connectors/linked-docs.ts`, skipping any comment from an untrusted `NONE` outside author on a public repo (ADR 0057/0076, `F-178/c2`).
- Resolve only active connectors explicitly allowed on `task.projectId` (never falling back to another client's connector).
- Fetch up to `OSTRA_LINKED_DOCS_MAX` (3) docs, capped at `OSTRA_LINKED_DOCS_MAX_KIB` (256 KiB) Markdown each:
  - Notion: via `notion-fetch` (hosted MCP) or `GET /v1/pages/:id/markdown?markdown_version=v2` (REST `ntn_...`), noting `truncated` pages;
  - Google Docs: via `documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` rendered to deterministic Markdown highlighting `?tab=<tabId>` when specified.
- Wrap every fetched document in ostra's untrusted-data fence (`markedBlock`), store as a task blob (`MessageFile` with `origin: linked_doc`, `sourceConnectorId`, `docUrlHash`, `docTitle`, `docTruncated`, path `.ostra/docs/<slug>.md`), record URL digests in `TaskTicketRead` so reopen and "Send ticket updates" see them, and record `403`/`404`/rate-limit/over-cap/cross-client misses as quiet skip notes without ever blocking task start.

**2. Daily health & tool-list rug-pull detection (`apps/core/src/library/library.ts`):**
- Extend `library.check-updates` (and single-item manual recheck) for gallery and OAuth MCP connectors:
  - Proactively refresh OAuth tokens nearing expiry (recording `invalid_grant` → `needs_reauth` + `organization_admins` needs-you item without retry-looping);
  - Call `tools/list`, compute canonical `toolListHash`, and compare against `LibraryItem.toolListHash`.
  - When the hash changes unexpectedly, set `healthState: "tools_changed"`, store `pendingToolNames` and `pendingToolListHash`, and audit `library.connector_tools_changed`. Under `librarySourceRule: any`, warn while keeping existing attachments running; under `listed`, hold from new dispatches until an admin accepts (Q407).

## Done when

- [ ] Tests named `F-178/c1`, `F-178/c2`, `F-178/c3`, `F-178/c4`, `F-178/c5` pass (including prompt-injection text inside a doc, untrusted `NONE` outside comment ignored, cross-client link quietly skipped, over-cap truncation, and `TaskTicketRead` digest tracking).
- [ ] Tests named `F-179/c1`, `F-179/c2`, `F-179/c3`, `F-179/c4` pass (covering `invalid_grant` non-blocking dispatch, tool-list rug-pull detection under both `any` and `listed` rules, and IDs-only audit rows).
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ pre-fetch linked docs and detect connector tool changes`.

## Comments
