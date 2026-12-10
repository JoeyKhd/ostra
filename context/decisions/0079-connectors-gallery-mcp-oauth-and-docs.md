# Connectors gallery, OAuth for remote MCP servers, and Notion & Google Docs

**Status:** accepted (2026-12-11). The maintainer asked on 2026-12-10 for Notion and Google Docs as context through MCP, and on 2026-12-11 for a curated gallery of MCP connectors with logos and easy setup where every connection is shared with the team — organization-wide or scoped to one client's projects per ADR 0065, never per member — with Notion and Google Docs as its first entries. It builds on ADR 0069 (the skills and MCP library), ADR 0065 (clients in one organization: keys per project), ADR 0030 (no credential in the agent's container), ADR 0021 (no telemetry), ADR 0070 (files for the agent), ADR 0057 and ADR 0076 (author trust on public repos), ADR 0054 (the audit log) and ADR 0034 (the runner protocol). It **amends**:

- **ADR 0069:** lifts "no OAuth sign-in yet" (Q321 reversed), adds the curated **Connectors** gallery ahead of Skills and custom MCP servers, adds per-project scoping (`all` vs `selected` projects) on library MCP connectors, allows several named instances of the same gallery connector in one organization, and adds daily/manual tool-list rug-pull hashing;
- **ADR 0021:** records outbound server calls for MCP OAuth discovery, registration, token exchange/refresh/revocation, Notion/Google Docs reads and linked-doc pre-fetches — all configured by an admin, never initiated by the browser — and requires bundled local SVG logos for the gallery and local monogram tiles for custom servers (zero third-party browser icon fetches);
- **ADR 0030:** extends the sidecar MCP proxy (`apps/runner/src/sidecar/mcp-proxy.ts`) to forward MCP `2026-07-28` non-credential headers (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`) and request mid-session 401 access-token refreshes from core while refresh tokens and client secrets stay solely in core's secret store and `oauth: false` stays in the box;
- **ADR 0065:** extends the three-point per-project isolation model (dispatch, credentials issuance, turn start / box release) from model keys to library MCP connectors and linked-doc resolution;
- **ADR 0070:** extends ticket and prompt context with bounded pre-fetched Markdown snapshots of explicitly linked Notion pages and Google Docs in `.ostra/docs/<slug>.md`, fenced as untrusted data and gated by project scoping and author trust.

It governs **F-173 to F-179** and records open questions **Q402 to Q408** (each with a working default built by the spec). Spec: `specs/m16-connectors-and-docs/`. Research: `research/mcp-connectors-gallery.md` (cited below as `gallery §n`) and `research/documents-notion-and-google-docs.md` (cited below as `docs §n`), both read 2026-12-11.

## Context

Milestone 8 gave organizations a skills and MCP library (`LibraryItem`, ADR 0069), but left two gaps that block everyday team docs and SaaS tools:

- **No OAuth sign-in for remote MCP servers.** Most official hosted remote MCP servers require OAuth 2.0 / 2.1 (`gallery §5`), and ADR 0069 refused any server answering an OAuth challenge (Q321). Moreover, Google Workspace's hosted MCP servers return HTTP `200` on unauthenticated `tools/list` (`gallery §1`, `docs §4.1`), so probing `tools/list` alone misses OAuth requirements.
- **No curated gallery or logos.** GitHub's live MCP registry lags vendor docs (listing retired SSE endpoints for Notion and Neon, missing Google Workspace servers entirely, and omitting `icons` on most flagship servers, `gallery §3`), while rendering third-party `icons[].src` URLs in the browser violates ADR 0021 and creates cross-domain tracking and SVG XSS risk (`gallery §3`).
- **No per-client scoping for MCP connectors.** Under ADR 0065 ("Clients are projects"), one agency or team serves several clients as projects inside one organization. An org-wide MCP server would expose Client A's Notion workspace or Google Drive to Client B's tasks (`gallery §4`).
- **Self-hosted OAuth topology.** Self-hosted ostra runs on `http://localhost:3000`, private VPN/LAN hostnames, or public `https://` domains. Client ID Metadata Documents (CIMD) require a public HTTPS URL (`gallery §2`), Dynamic Client Registration (DCR, RFC 7591) is deprecated in `2026-07-28` yet still needed on private hosts and 6 of 24 verified servers (`gallery §2`, `§5`), and vendors such as Google, GitHub, Asana, HubSpot and Box offer neither CIMD nor DCR (`gallery §2`).
- **Notion and Google Docs specifics:**
  - Notion's hosted `https://mcp.notion.com/mcp` supports CIMD, DCR and Business/Enterprise static MCP tokens, uses **1-step rotating refresh tokens** where concurrent refreshes revoke the whole grant (`docs §2.2`), and does not accept REST `ntn_...` tokens (`docs §2.1`). Its open-source `@notionhq/notion-mcp-server` is unmaintained (`docs §1.2`).
  - Google's hosted `*mcp.googleapis.com` servers have six catches for self-hosted headless agents (`docs §4.1`): Docs (`read_doc`, `update_doc` only) and Drive (`search_files`, `read_file_content`) are two separate servers; no DCR plus a mandatory `"Use this client for an AI-powered agent"` flag; unauthenticated `tools/list` returns HTTP `200`; `/mcp/v1` blocks headless clients with MCP `2026-07-28` form elicitation unless routed to `/mcp/v1self`; direct-shared Service Accounts without Domain-Wide Delegation are not documented as supported; and GA MCP has a 5,000 req/day free cap with 2027 billing from request #1. By contrast, Docs REST v1 (`documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`) and Drive REST v3 (`supportsAllDrives=true&includeItemsFromAllDrives=true`, `comments.list` with explicit `fields`) have no daily free cap, no form elicitation, deterministic multi-tab Markdown, and work cleanly with both `Internal` Workspace 3LO OAuth (no Google verification) and direct-shared Service Accounts (no DWD, no 7-day expiry, `docs §4.3`, `§5`, `§6`).
- **Long sessions and `2026-07-28` headers.** `apps/runner/src/sidecar/mcp-proxy.ts` currently forwards only five `2025-*` headers and holds static route headers for a session's whole life (`gallery §6`, `docs §1.1`, `§8.1`), whereas Google tokens expire in 1 hour and MCP `2026-07-28` requires `Mcp-Method`, `Mcp-Name`, and `Mcp-Param-*`.

## Decision

### 1. Curated Connectors gallery with bundled local SVGs (F-173, Q408)

- **Connectors tab first.** Organization › Library adds a **Connectors** tab ahead of **Skills** and **MCP servers** (custom registry and URL servers from F-145).
- **24 verified `streamable-http` remote connectors** (`gallery §5`), with **Notion** and **Google Docs** (plus **Google Drive** as companion) at the front, followed by Linear, Atlassian Rovo, Asana, monday.com, GitHub, Figma, Sentry, PostHog, Honeycomb, PagerDuty, Vercel, Cloudflare, Supabase, Neon, Stripe, Square, Intercom, HubSpot, Box, Webflow and Context7. PayPal stays out until its documented `/http` path and live `/mcp` path agree (`gallery §5`, `§7`).
- **Unified with ADR 0069's library.** Connecting a gallery entry creates a standard `LibraryItem` (`kind: mcp_server`, `sourceKind: gallery`, `gallerySlug`) so profile attachment, "every profile", `readOnly`, tool-list snapshots and `library.cleanup` stay one system (`gallery §6`). An organization may hold **several named connections** of the same connector (for example `notion-acme` and `notion-globex`, `gallery §6`).
- **Zero third-party browser icon fetches (ADR 0021, Q408).** Every curated connector ships an audited local SVG logo bundled in `apps/web` (light/dark safe, served by ostra itself). Custom registry and arbitrary URL MCP servers render clean local monogram tiles with no remote icon fetch (`gallery §3`).
- **Admin control.** Only organization admins connect, edit, re-scope or disconnect connectors; members view allowed connectors and submit suggestions as in ADR 0069 (`gallery §4`).

### 2. OAuth 2.1 broker in core for remote MCP servers (F-174, Q402, Q406)

- **Discovery (`gallery §1`).** Core probes RFC 9728 Protected Resource Metadata — `WWW-Authenticate` `resource_metadata` when `401` carries it, otherwise `/.well-known/oauth-protected-resource<path>` then root `/.well-known/oauth-protected-resource` — so servers like `*mcp.googleapis.com` whose unauthenticated `tools/list` returns HTTP `200` are still recognized as OAuth-protected. Core then fetches Authorization Server Metadata in RFC 8414 §3.1 path-insertion order (`/.well-known/oauth-authorization-server/<path>`, `/.well-known/openid-configuration/<path>`, `/<path>/.well-known/openid-configuration`; or root equivalents when pathless), enforces exact `issuer` equality without normalization, and **refuses to proceed** if `code_challenge_methods_supported` omits `S256`.
- **Client registration priority order (Q402, `gallery §2`).** Following MCP `2026-07-28`:
  1. Pre-registered `client_id` (+ optional `client_secret` in secret store) supplied by the admin;
  2. Instance-hosted Client ID Metadata Document (`GET <OSTRA_PUBLIC_URL>/api/oauth/mcp-client.json`, `token_endpoint_auth_method: "none"`) when `client_id_metadata_document_supported === true` **and** `OSTRA_PUBLIC_URL` is a public, non-loopback, non-private `https://` origin;
  3. Dynamic Client Registration (RFC 7591) at `registration_endpoint` (`application_type: "native"` on `localhost`/`127.0.0.1`, `"web"` otherwise), persisted per `(organizationId, issuer)` in `OAuthClientRegistration` so re-authorizations never orphan prior grants (`gallery §2`, `docs §2.2`);
  4. Admin-entered client ID/secret (showing ostra's exact callback URI `<OSTRA_PUBLIC_URL>/api/oauth/mcp/callback` to copy) or static Bearer token fallback whenever DCR is absent or refused (`4xx` / `invalid_redirect_uri`, `gallery §7`).
- **Authorization Code + PKCE, RFC 8707 and RFC 9207 (`gallery §1`).** Every authorization and token request sends PKCE `S256` and RFC 8707 `resource` (canonical server URI without a semantically insignificant trailing slash). Callback `/api/oauth/mcp/callback` validates single-use 10-minute `OAuthAttempt` state (bound to admin, org, item and PKCE `code_verifier`) and checks RFC 9207 `iss` against the recorded issuer using exact string comparison. Initial scopes follow `WWW-Authenticate` `scope` else PRM `scopes_supported`, adding `offline_access` when advertised (and `access_type=offline&prompt=consent` for `accounts.google.com`). Non-interactive `grant_type=client_credentials` (MCP `ext-auth`, `gallery §1`) is supported for service-account connectors.
- **Tokens solely in `SecretStoreAdapter` and serialized refresh lock (`docs §2.2`, `gallery §1`).** Access tokens, refresh tokens and client secrets live only as `SecretRef`s in the secret store and never appear in DB plaintext, logs, or audit payloads. Core refreshes access tokens proactively when `expiresAt - now < 5 minutes` under a **per-grant distributed DB row lock** (`SELECT ... FOR UPDATE` / `refreshLockUntil`), persisting every rotated `refresh_token` atomically before releasing the lock — preventing concurrent refresh replays from revoking Notion's 1-step window. `invalid_grant` is terminal: clear tokens, mark `needs_reauth`, raise an `organization_admins` needs-you item, and never retry-loop.
- **`403 insufficient_scope` step-up (`gallery §1`).** Because headless runner boxes cannot open a browser mid-turn, the sidecar returns `403` to the agent and notifies core to record the union of previously requested and newly required scopes on the grant so an admin can re-authorize with one click.
- **Disconnect and RFC 7009 revocation (`gallery §1`).** Disconnecting best-effort `POST`s `refresh_token` then `access_token` to `revocation_endpoint` when advertised before deleting every stored `SecretRef`.
- **Sidecar MCP proxy updates (ADR 0030 amended, Q406, `gallery §6`, `docs §1.1`, `§8.1`).**
  - `apps/runner/src/sidecar/mcp-proxy.ts` adds `mcp-method`, `mcp-name`, and `mcp-param-*` to forwarded request headers while still stripping all agent credentials.
  - When a proxied OAuth server returns `401` (or when its credential nears `expiresAt`), the sidecar calls `POST /runner/v1/tasks/:taskId/mcp/:name/refresh` on core (authenticated by its task token and lease epoch, protocol minor 12) to obtain a freshly refreshed access token and retries the upstream call **once**. Refresh tokens and client secrets never leave core.
  - Every agent adapter (`adapter-opencode`, `adapter-claude-code`) keeps `oauth: false` (or equivalent OAuth-disabled flag) inside the box (`gallery §6`).

### 3. Team and per-client connector sharing (F-175, ADR 0065 amended)

- **Always shared with the team, never per member (`gallery §4`).** Tasks start autonomously from tickets, Slack, and schedules and are steered or reopened by any project member. Per-member tokens would break unattended runs and silently vary document reach by who clicked Reopen.
- **Two project scopes on every library MCP connector (`gallery §6`):**
  - **All projects** (`all`, default): every project whose agent profile attaches the connector (or inherits it from "every profile") uses it.
  - **Selected projects** (`selected`): only the projects an organization admin picks in `LibraryItemProject` (e.g. Client A's projects) may use it.
- **Three enforcement points matching ADR 0065's model keys (`gallery §6`):**
  1. **Dispatch (`profile-spec.ts`):** a library connector not allowed on the task's project is omitted from the task spec (never failing dispatch, ADR 0069) and logged by ID only.
  2. **Credentials & refresh endpoints (`issue-task-credentials.ts`, runner MCP refresh):** core issues headers/bearer tokens only for connectors allowed on the task's project; any other request is refused with `connector-not-allowed`, an IDs-only log line, and an audit entry.
  3. **Turn start & box release:** removing a project from a connector's allowed list releases idle boxes of that project holding that connector immediately, and running turns' boxes after their current turn finishes.
- **Service-account guidance (`gallery §4`, `docs §2.3`).** The Connect dialog explicitly advises authorizing with a dedicated bot/service user scoped only to the workspaces or folders agents should reach, and the detail view shows label, connection state, granted scopes, authorizing admin, timestamp, and allowed projects — never token values.

### 4. Notion connector (F-176, Q404)

- **Primary path:** connects to `https://mcp.notion.com/mcp` via core's OAuth broker (CIMD on public HTTPS, DCR with durable per-issuer credentials on private/localhost installs, PKCE `S256`, RFC 8707 `resource`, and serialized 1-step rotating refresh lock, `docs §2.2`). Recommends a dedicated Notion service-account user (`docs §2.3`).
- **Headless / zero-OAuth paths (`docs §2.1`, `§2.3`):**
  - **Business / Enterprise static MCP token** ("New MCP token") sent as `Authorization: Bearer <token>` straight to `https://mcp.notion.com/mcp`.
  - **Optional internal REST token (`ntn_...`)** backed by core's built-in Notion REST MCP surface (`Notion-Version: 2026-03-11`, `markdown_version: "v2"`, wrapping `POST /v1/search`, `GET /v1/pages/:id/markdown`, `GET /v1/comments`, `POST /v1/data_sources/:id/query`, and — when write is enabled — `PATCH /v1/pages/:id/markdown`, `POST /v1/pages`, `POST /v1/comments`) for installs without HTTPS callbacks or Free/Plus teams wanting page-by-page bot sharing.
- **No `@notionhq/notion-mcp-server`:** the open-source package is explicitly unmaintained by Notion (`docs §1.2`).
- **Verification on connect:** lists tools and reads workspace/bot identity (`workspace_name`, `workspace_id`, `bot_id` from the initial OAuth exchange, `notion-get-self`, or REST `GET /v1/users/me`, `docs §2.2`).
- **Read-only default (Q404):** Notion connections start read-only (`readOnly: true`, `writeEnabled: false`). For core's built-in REST surface, write tools are omitted until an admin opts in; for remote `mcp.notion.com`, plan/refine/review modes allow read tools and non-read-only writes require admin opt-in (`writeEnabled: true`) and obey ADR 0049 approval rules.

### 5. Google Docs connector (F-177, Q404, Q405)

- **Two supported auth modes (Q405, `docs §6.1`):**
  1. **Direct-shared Service Account JSON key (recommended for self-hosted & per-client projects):** admin uploads or pastes a GCP Service Account JSON key (stored solely in `SecretStoreAdapter`) and shares specific Docs, folders or Shared Drives with `<sa>@<project>.iam.gserviceaccount.com`. Core signs RS256 JWTs with `node:crypto` (zero new dependencies) to mint 1-hour Google access tokens — zero browser OAuth, zero 7-day expiry, zero Workspace super-admin privilege, and **no Domain-Wide Delegation** (which Google Cloud IAM warns against, `docs §6.1`).
  2. **3LO Web OAuth (`Internal` Workspace app or admin-configured Web client):** admin enters their GCP Web OAuth client ID and secret (with ostra's callback URI); core requests `access_type=offline` and `prompt=consent` (`docs §6.1`). Workspace orgs using Audience = `Internal` require no Google verification and have no 7-day expiry; personal `@gmail.com` Testing apps are warned inline about Google's 7-day refresh-token expiry.
- **Built-in adapter-backed `google-docs` Streamable HTTP MCP endpoint in `core` (`docs §4.3`):**
  - Served internally by `core` behind the runner sidecar's `mcp-proxy.ts` (`POST /runner/v1/tasks/:taskId/mcp-builtin/google-docs`, authenticated by the task's `mcpToken` and project-scoped in core, so Google secrets never leave core).
  - Combines Drive search/comments and Docs multi-tab read/write in **one** connector, using only `docs.googleapis.com` and `drive.googleapis.com` (no 5,000/day MCP cap, no form elicitation blocks, no `"AI-powered agent"` flag, works with direct-shared Service Accounts).
  - Calls Docs REST v1 `GET /v1/documents/{id}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` to render all tabs and nested `childTabs` deterministically into Markdown (`docs §5.1`), Drive REST v3 `files.list` / `files.get` with `supportsAllDrives=true&includeItemsFromAllDrives=true` (`docs §5.2`), `files.export?mimeType=text/markdown` as an optional single-tab fast path (`docs §5.2`), and `comments.list` with explicit `fields` (`docs §5.2`).
  - Defaults to read-only (`documents.readonly` + `drive.readonly`, exposing `google_docs_search`, `google_docs_read`, `google_docs_list_comments`); write tools (`google_docs_create`, `google_docs_append_to_tab`, `google_docs_replace_text`, `google_docs_add_comment`) require explicit admin write opt-in (`writeEnabled: true`, `documents` + `drive.file`/`drive`, Q404).
- **Compatibility with Google's hosted `*mcp.googleapis.com`:** core's generic MCP OAuth broker also supports `https://docsmcp.googleapis.com/mcp/v1self` and `https://drivemcp.googleapis.com/mcp/v1self` (available in the gallery as advanced hosted endpoints with pre-registered OAuth client credentials and `"Use this client for an AI-powered agent"` setup notes, `gallery §5`, `docs §4.1`).

### 6. Linked docs in tickets and prompts (F-178, Q403, ADR 0070 amended)

- **Hybrid delivery (Q403, `docs §8.2`):** pre-fetch bounded Markdown snapshots for explicitly linked Notion and Google Docs **and** keep the project's allowed MCP connector attached behind `mcp-proxy.ts` for deeper live exploration (child pages, sibling tabs, search, comments, writes).
- **URL recognition (`docs §3`, `§7`):**
  - Notion: `https://notion.so/...`, `https://www.notion.so/...`, `https://<workspace>.notion.site/...`, `https://app.notion.com/p/...` (extracting `?p=<32-hex>` side-peek ID when present, else trailing 32-hex UUID; leaving ID-less custom slugs and `notion.so/TASK-123` links as structured hints for `notion-search`).
  - Google Docs: `https://docs.google.com/document/(?:u/\d+/|a/[^/]+/)?d/([a-zA-Z0-9-_]+)` capturing optional `?tab=<tabId>`, plus `drive.google.com/open?id=...` and `drive.google.com/file/d/...` when Drive metadata confirms `mimeType === "application/vnd.google-apps.document"`.
  - Extracted from ticket descriptions, trusted comments, `TicketContext.links`, issue commands (F-162), Slack prompts (F-168), and panel messages.
- **Security and bounds (`docs §8.3`):**
  - **Author trust (ADR 0057, ADR 0076):** comments from untrusted outside authors on public repositories (`author_association: NONE`, not a linked ostra member) never trigger pre-fetch, preventing confused-deputy exfiltration.
  - **Strict project scoping (ADR 0065):** resolution checks only active connectors allowed on the task's project; never falls back to another project's or client's connector.
  - **Bounds & untrusted framing:** up to `OSTRA_LINKED_DOCS_MAX` (**3** docs) and `OSTRA_LINKED_DOCS_MAX_KIB` (**256 KiB** each) *(working values)*, stored as task blobs (`MessageFile` with `origin: linked_doc`) and written to `.ostra/docs/<slug>.md` wrapped in ostra's untrusted-data fence (`markedBlock`), recorded by URL digest in `TaskTicketRead`, and surfaced in "What the agent got". Inaccessible (`403`/`404`), rate-limited, over-cap, or cross-client links are skipped quietly with a note and never block task start.

### 7. Connector health, token renewal, rug-pull detection and audit (F-179, Q407)

- **Non-blocking health (`gallery §6`, ADR 0069):** an expired/revoked OAuth grant (`invalid_grant`) marks the connector `needs_reauth` on Organization › Library › Connectors and raises an `organization_admins` needs-you item, but never blocks task dispatch: core omits the broken connector from the session and logs its ID only.
- **Tool-list rug-pull hashing (Q407, ADR 0069 "Later"):** at connect, core computes a canonical SHA-256 hash over sorted `{ name, description, inputSchema }` entries from `tools/list` and stores it on `LibraryItem`. Daily (`library.check-updates`) and manual health checks recompute the hash. When a server changes its tools silently, core marks `tools_changed`, records the diff (added/removed/changed tool names) and audits `library.connector_tools_changed`:
  - Under `librarySourceRule: any` (default): warns admins on the connector card and lets an admin accept or dismiss the new hash while existing attachments keep running;
  - Under `librarySourceRule: listed`: holds the connector out of new dispatches until an admin reviews the tool diff and clicks Accept.
- **Audit (F-073):** every connect, OAuth grant, token refresh failure, `insufficient_scope` challenge, project-scope change, read-only/write toggle, tool-hash change/accept, refused credentials issuance, and disconnect records an IDs-only audit entry with zero secrets, tokens, URLs containing credentials, or document contents.

### 8. Dependencies and settings

- **Zero new npm dependencies.** OAuth 2.1, PKCE (`S256`), RFC 9728/8414 discovery, Google Service Account RS256 JWT signing (`node:crypto`), Docs/Notion REST fetches (`fetch`), Zod validation, and core's built-in Streamable HTTP MCP server (`@modelcontextprotocol/sdk`, already bundled) require no added package.
- **Settings (all optional with working defaults, documented in `docs/configuration.md`):**
  - `OSTRA_LINKED_DOCS_MAX` (`3`) and `OSTRA_LINKED_DOCS_MAX_KIB` (`256`);
  - `OSTRA_NOTION_API_URL` and `OSTRA_GOOGLE_API_URL` (unset in production; test-only overrides pointing to fakes, matching `OSTRA_LINEAR_API_URL`).

## Considered options

- **Per-member OAuth grants (like interactive Claude/Cursor chat).** Rejected (`gallery §4`): breaks unattended tasks from tickets, Slack, and schedules and makes task context depend on whoever clicked Reopen.
- **Google's hosted `docsmcp.googleapis.com` + `drivemcp.googleapis.com` as the sole Google Docs implementation.** Rejected (`docs §4.1`, `§4.3`): requires two servers, lacks direct-shared Service Accounts without DWD, triggers headless form-elicitation errors on `/mcp/v1`, demands `"Use this client for an AI-powered agent"`, and hits a 5,000/day free cap with 2027 per-request billing. Core's built-in REST-backed MCP endpoint avoids all six while the generic OAuth broker still supports `*mcp.googleapis.com/mcp/v1self`.
- **Google Service Account with Domain-Wide Delegation (2LO).** Rejected (Q405, `docs §6.1`): requires Workspace super-admin privileges and enables impersonation of any user including super-admins. Direct sharing grants least privilege per folder or Shared Drive.
- **Shipping `@notionhq/notion-mcp-server`.** Rejected (`docs §1.2`): officially unmaintained and scheduled for possible sunset.
- **Fetching remote `icons[].src` in the browser (or proxying untrusted SVGs).** Rejected (Q408, `gallery §3`, ADR 0021): leaks visitor IPs and connector usage to third parties and introduces SVG XSS risk.
- **Pre-fetching linked docs without MCP tools, or MCP tools without pre-fetch.** Rejected (Q403, `docs §8.2`): hybrid delivery gives immediate turn-1 context in plan mode with untrusted-data framing while keeping live MCP traversal for child pages, comments, sibling tabs, and search.
- **Passing refresh tokens to the runner sidecar.** Rejected (Q406, ADR 0030): refresh tokens stay strictly in core's secret store; the sidecar requests short-lived access-token refreshes from core on `401`.

## Consequences

- **Milestone 16 lands before milestone 7's launch gate,** alongside milestones 14 and 15, so the launch gate verifies connectors, MCP OAuth, Notion, Google Docs, and cross-client isolation in one pass.
- **Runner protocol moves to minor 12** (additive optional fields on MCP credentials and the runner MCP refresh / built-in MCP endpoints); minor-11 runners continue working inside the negotiation window without mid-session 401 refresh.
- **Adapter and runner parity hold:** every agent adapter (`adapter-opencode`, `adapter-claude-code`) reaches connectors through `mcp-proxy.ts` with `oauth: false` inside the box, and `docker`, `kubernetes`, and `host` (personal and pool runners) behave identically.
- **Web tickets wait for maintainer-approved design targets** in `context/brand/app-targets/m16-connectors-and-docs/`, drawn after loading `ui-taste`.

## Amendments

- *2026-12-11:* written with milestone 16's spec.
