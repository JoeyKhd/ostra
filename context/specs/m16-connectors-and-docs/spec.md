# Milestone 16: Connectors gallery, OAuth for remote MCP servers, and Notion & Google Docs

**Status:** spec, 2026-12-11. Tickets in `issues/`, one file each (`docs/agents/issue-tracker.md`).
**Milestone:** 16 (`context/build-order.md`). It builds on milestone 8's skills and MCP library (ADR 0069), milestone 4's per-client project scoping (ADR 0065), milestone 9's ticket files (ADR 0070), and milestone 14/15's issue/Slack prompts, and comes before milestone 7's launch gate so the gate's one Proof run, one live demo and security review run once on the full product.
**Features:** F-173 (Connectors gallery), F-174 (OAuth broker for remote MCP servers), F-175 (Team and per-client connector sharing), F-176 (Notion connector), F-177 (Google Docs connector), F-178 (Linked docs in tickets and prompts) and F-179 (Connector health, token renewal and audit), all v1. It grows F-145 (the library), F-149 / F-150 (ticket context & "What the agent got") and F-073 (audit log); section 2 lists them.
**The maintainer, 2026-12-10 and 2026-12-11:** "add support for Notion, Google Doc, Google Meet (meeting notes?), Slack so we can talk to Ostra"; then for MCP connectors: a curated gallery of MCP servers with logos and easy setup where everything is shared with the team (organization-wide or scoped to one client's projects, never per member), with Notion and Google Docs as the first entries.
**Decisions it builds on:** ADR 0069 (the skills and MCP library), ADR 0065 (clients in one organization: keys per project), ADR 0030 (no credential in the agent's container), ADR 0021 (no telemetry / zero third-party browser fetches), ADR 0034 (runner protocol), ADR 0049 (agent profiles & MCP proxy), ADR 0054 (audit log), ADR 0057 and ADR 0076 (author trust on public repos), ADR 0070 (files for the agent). **New for this spec:** ADR 0079 (Connectors gallery, OAuth for remote MCP servers, and Notion & Google Docs), which amends ADR 0069, ADR 0021, ADR 0030, ADR 0065 and ADR 0070.
**Research it rests on:** `research/mcp-connectors-gallery.md` (cited below as `gallery §n`) and `research/documents-notion-and-google-docs.md` (cited below as `docs §n`), both read 2026-12-11 from primary vendor docs, MCP `2025-11-25`/`2026-07-28` specs, IETF RFCs and live RFC 9728 / RFC 8414 probes.

Terms follow `context/GLOSSARY.md`. **Connectors gallery**, **Connector connection**, **Connector project scope**, **OAuth broker**, **Client ID Metadata Document (CIMD)**, **Linked document** and **Tool-list hash** are new (2026-12-11); ticket 04 brings `domain-model.md` along.

---

## 1. What this milestone ends with

An organization admin opens Organization › Library › **Connectors**, sees a clean curated gallery of 24 official remote MCP connectors with local logos — **Notion** and **Google Docs** right at the top — clicks Connect, authorizes a team-shared service account (or pastes a Notion MCP token or uploads a Google Service Account JSON key), picks whether the connection serves **All projects** or **Selected projects** (one client's projects per ADR 0065), and attaches it to agent profiles. From then on, when a ticket, issue command, Slack prompt or panel message links a Notion page or a multi-tab Google Doc, ostra pre-fetches a bounded, untrusted-fenced Markdown snapshot into `.ostra/docs/<slug>.md` (shown in "What the agent got") and attaches the project's proxied MCP tools so the agent can explore deeper pages, comments and sibling tabs — with every token kept out of the box and Client A's documents and credentials strictly isolated from Client B's tasks.

In more words. Core implements MCP `2025-11-25` / `2026-07-28` OAuth 2.1: probing RFC 9728 Protected Resource Metadata (catching servers like Google `*mcp.googleapis.com` whose unauthenticated `tools/list` returns `200`), discovering Authorization Server metadata with RFC 8414 §3.1 path insertion, choosing registration in spec order (pre-registered → instance CIMD on public HTTPS → DCR persisted per issuer → admin-entered credentials or Bearer token), running Auth Code + PKCE `S256` with RFC 8707 `resource` and strict RFC 9207 `iss` validation, serializing refreshes under a distributed lock for Notion's 1-step rotating tokens, and revoking tokens via RFC 7009 on disconnect. Google Docs runs through a built-in adapter-backed Streamable HTTP MCP endpoint inside `core` over Docs REST v1 (`includeTabsContent=true`, `PREVIEW_WITHOUT_SUGGESTIONS`) and Drive REST v3 (`supportsAllDrives=true`, explicit `fields` on comments) supporting both `Internal` Workspace 3LO OAuth and direct-shared Service Account JSON keys (no DWD, no 7-day expiry), while Notion connects to `https://mcp.notion.com/mcp` via OAuth or Business/Enterprise static MCP tokens (plus optional `ntn_...` REST fallback). The sidecar MCP proxy forwards MCP `2026-07-28` headers (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`) and refreshes expired tokens once from core on `401` while refresh tokens never leave core. Silent tool-list changes are flagged by hash on daily checks, and `invalid_grant` marks a connection `needs-reauth` without ever blocking task dispatch.

### What milestones 1 to 15 leave that this starts from

Read from the code on `main` on 2026-12-11, so builders don't rebuild what exists:

- **The library schema** (`packages/db/prisma/schema.prisma`, lines 4736–4860, 4929–4969): `LibraryItem` (`kind: skill | mcp_server`, `sourceKind: github | well_known | registry`, `everyProfile`, `readOnly`, `currentVersionId`), `LibraryItemVersion` (`serverEntry`, `serverInputs`, `toolNames`, `needsOAuth`), `AgentProfileLibraryItem`, `LibrarySource`, `LibrarySuggestion`, and `LibrarySourceRule` (`any` by default since ADR 0069's 2026-12-10 amendment).
- **The library domain & core** (`packages/domain/src/library/`: `mcp-test-call.ts`, `profile-library.ts`, `server-request.ts`, `install.ts`, `updates.ts`, `outbound.ts`, `allowed.ts`; `apps/core/src/library/library.ts` and `cleanup.ts`): `listMcpTools` currently probes `initialize` + `tools/list` and treats `401` with `resource_metadata` as `{ kind: "oauth" }`, marking `needsOAuth: true` and refusing attach; `enqueueLibraryUpdateChecks` runs `library.check-updates` every `OSTRA_LIBRARY_UPDATE_HOURS` (24); `library.cleanup` purges unused blobs and secret refs after 15 minutes.
- **Dispatch & task credentials** (`apps/core/src/dispatch/profile-spec.ts`, `apps/core/src/dispatch/endpoints.ts`, `packages/domain/src/use-cases/issue-task-credentials.ts`): `profileSpecParts` appends a profile's attached and every-profile library MCP servers as `proxyPath: mcpProxyPathFor(name)` and omits unusable ones without failing dispatch; `issueTaskCredentials` reads secret headers from `SecretStoreAdapter` and enforces ADR 0065's `sessionRowAllowedInTx` pattern for model providers.
- **The runner sidecar & protocol** (`apps/runner/src/sidecar/mcp-proxy.ts`, `apps/runner/src/sidecar/mcp-tools.ts`, `packages/protocol/src/runner/version.ts` at `PROTOCOL_MINOR = 11`, `packages/protocol/src/runner/http.ts`, `packages/protocol/src/task/credentials.ts`): `mcp-proxy.ts` currently forwards only `["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"]` with static `route.headers` per session; `mcp-tools.ts` already bundles `@modelcontextprotocol/sdk` (`McpServer` + `StreamableHTTPServerTransport`); `adapter-opencode` writes `oauth: false` for proxied servers.
- **Ticket files & context** (`packages/db/prisma/schema.prisma` `MessageFile`, `TaskTicketRead`; `packages/domain/src/tickets/ticket-files.ts`; `apps/core/src/dispatch/files-spec.ts`; `packages/protocol/src/common.ts` `markedBlock`): milestone 9 already copies task blobs into `.ostra/` before a session starts, records URL digests in `TaskTicketRead`, and shows them in "What the agent got".
- **OAuth callback precedent & web library** (`apps/web/src/app/api/linear/callback/route.ts`, `packages/api/src/routers/library.ts`, `apps/web/src/components/library/library-page.tsx`, `marketplace-view.tsx`, `item-page.tsx`, `add-from-source-sheet.tsx`).

### What is in, and what is not

**In:**
- Curated Connectors gallery of 24 verified hosted `streamable-http` MCP servers (Notion and Google Docs/Drive first) with bundled local SVG logos and local monograms for custom servers (F-173);
- Full MCP `2025-11-25` / `2026-07-28` OAuth 2.1 broker in core (RFC 9728, RFC 8414 §3.1, OIDC, CIMD on public HTTPS, DCR persisted per issuer, PKCE `S256`, RFC 8707 `resource`, RFC 9207 `iss`, `403 insufficient_scope` union, serialized distributed refresh lock, RFC 7009 revocation, `client_credentials`, sidecar `2026-07-28` header forwarding + single-retry 401 refresh) (F-174);
- Team-shared connectors scoped to **all projects** or **selected projects** (ADR 0065), multiple named connections per org, three-point isolation (dispatch, credentials/refresh, turn start / box release), never per member (F-175);
- Notion connector: `https://mcp.notion.com/mcp` via OAuth or static Business/Enterprise MCP token, plus optional `ntn_...` REST fallback served by core's built-in Notion REST MCP surface, read-only default with write opt-in (F-176);
- Google Docs connector: 3LO Web OAuth (`Internal` Workspace app) + direct-shared Service Account JSON key (RS256 JWT, zero DWD), built-in adapter-backed `google-docs` Streamable HTTP MCP endpoint in core over Docs REST v1 + Drive REST v3, read-only default with write opt-in, plus generic broker support for `*mcp.googleapis.com/mcp/v1self` (F-177);
- Linked Notion & Google Docs URL recognition and bounded Markdown pre-fetch into `.ostra/docs/<slug>.md` (3 docs, 256 KiB each *(working values)*), fenced as untrusted data, author-trust guarded, project-isolated, shown in "What the agent got", beside live MCP tools (F-178);
- Connector health (`needs-reauth` non-blocking + `organization_admins` needs-you item), canonical tool-list rug-pull hashing on daily/manual checks, and IDs-only audit entries (F-179);
- Docs for Connectors gallery, self-hosted OAuth topologies, Notion, Google Docs, project scoping, and `docs/configuration.md`.

**Not in:**
- Per-member OAuth grants (`gallery §4`: incompatible with autonomous ticket/Slack/scheduled tasks);
- Google Service Account Domain-Wide Delegation (2LO impersonation, `docs §6.1`);
- Shipping `@notionhq/notion-mcp-server` (unmaintained by Notion, `docs §1.2`);
- Third-party browser fetches for MCP server icons or `logo_uri` (ADR 0021);
- Interactive MCP `2026-07-28` form elicitation inside headless task boxes (handled by defaulting Google hosted MCP to `/mcp/v1self` and Google Docs gallery to core's REST-backed endpoint, `docs §4.1`);
- Stdio MCP servers in sidecar containers (stays "Later" in ADR 0069);
- Google Meet meeting notes and action-item drafting (milestone 17, ADR 0080, F-180 to F-183);
- PayPal remote MCP until its documented `/http` and live `/mcp` paths match (`gallery §5`, `§7`).

### On this machine

Everything in CI is proved against the new HTTP fakes in `packages/adapter-sdk` (`fake-oauth-mcp-server`, `fake-notion-server`, `fake-google-docs-server`), a real Postgres database, and the real runner sidecar `mcp-proxy.ts`. Live checks against a real Notion workspace and Google Docs workspace run once at milestone 7's launch gate (ticket 15, `F-179/c5`).

---

## 2. The features, and where they live

| F-ID | What this spec builds | Packages | Tickets |
|---|---|---|---|
| F-173 Connectors gallery | Curated 24-connector catalog, bundled local SVGs, local monograms, multiple named connections, Connectors tab first | `db`, `domain`, `api`, `apps/web`, `apps/docs` | 01, 04, 09, 10, 11, 13 |
| F-174 OAuth broker for remote MCP servers | RFC 9728 / RFC 8414 §3.1 / OIDC discovery, CIMD + DCR + pre-registered waterfall, PKCE `S256`, RFC 8707/9207/7009, distributed refresh lock, `403` step-up, `client_credentials`, sidecar `2026-07-28` headers + 401 refresh | `db`, `protocol`, `adapter-sdk`, `domain`, `apps/runner`, `adapter-opencode`, `adapter-claude-code`, `apps/core`, `api`, `apps/web` | 01, 02, 03, 05, 06, 09, 11 |
| F-175 Team and per-client connector sharing | Team-shared `all` / `selected` project scoping, three-point enforcement (dispatch, credentials/refresh, turn/box release), isolation test, service-account guidance | `db`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 01, 04, 06, 07, 09, 10, 11, 12, 13 |
| F-176 Notion connector | `mcp.notion.com` OAuth + rotating refresh + static MCP token + optional `ntn_...` REST MCP surface, workspace identity check, read-only default | `adapter-sdk`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 02, 03, 04, 06, 07, 09, 11, 13 |
| F-177 Google Docs connector | 3LO Web OAuth + direct-shared Service Account JSON (RS256 JWT, no DWD), built-in `google-docs` MCP in core (Docs v1 multi-tab + Drive v3 `supportsAllDrives` + comments `fields`), `*mcp.googleapis.com/mcp/v1self` compatibility | `adapter-sdk`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 02, 03, 04, 06, 07, 09, 11, 13 |
| F-178 Linked docs in tickets and prompts | Notion & Google Docs URL extraction, author-trust guard, bounded `.ostra/docs/<slug>.md` pre-fetch, `TaskTicketRead` digests, What the agent got, scripted run | `db`, `protocol`, `domain`, `apps/runner`, `apps/core`, `api`, `apps/web` | 01, 02, 04, 05, 08, 09, 12, 14 |
| F-179 Connector health, token renewal and audit | Proactive refresh, `invalid_grant` → `needs-reauth` non-blocking + needs-you item, tool-list rug-pull hash & diff (`any` vs `listed`), IDs-only audit, live checks | `db`, `domain`, `apps/core`, `api`, `apps/web`, `context/` | 01, 04, 06, 08, 09, 12, 14, 15 |

**Rows this spec touches without finishing:**
- **F-145 (Skills and MCP library)**: gains the Connectors tab, OAuth sign-in (lifting Q321), project scoping, and tool-list hashing. Dated note added in ticket 14.
- **F-149 / F-150 (Ticket files & context)**: `MessageFile` and "What the agent got" also carry pre-fetched linked docs (`origin: linked_doc`) under `.ostra/docs/`. Dated note added in ticket 14.
- **F-073 (Audit log)**: adds connector lifecycle, OAuth, scope, tool-hash and credentials-refusal audit actions. No new status.

**Built in from the first milestone** (`build-order.md`), checked again by ticket 14: organization-scoped data with composite FKs (ADR 0026) and cross-org + cross-project isolation tests; no credential in the box or logs (ADR 0030: refresh tokens stay solely in core's secret store); zero third-party browser fetches (ADR 0021); adapter parity (`adapter-opencode` and `adapter-claude-code` both speak `mcp-proxy.ts` with `oauth: false`); runner parity (`docker`, `kubernetes`, `host`, personal and pool runners); strict typing (`no-explicit-any`, `satisfies never`, Zod schemas — loose for vendor payloads, strict for ostra's); dark first, responsive, English in message files, keyboard walk and contrast check on new screens.

---

## 3. The proof

Lean, as milestones 13 and 14: no milestone demo, no proof file.

- **Tests are the proof.** Every condition in `F-173` to `F-179` has a real test named with its key (`it("F-174/c5: ...")`) through the real code path against the fakes and real Postgres, and CI runs it.
- **The scripted run is a test in CI** (ticket 14, `F-178/c6`): `apps/core/src/library/connectors-and-docs-flow.test.ts`. On the fake OAuth/MCP, fake Notion and fake Google Docs/Drive servers with real Postgres and the real sidecar `mcp-proxy.ts`:
  1. An organization admin connects **Notion (Acme)** via OAuth (RFC 9728 → RFC 8414 → DCR → PKCE `S256` → RFC 8707 `resource` → RFC 9207 `iss`), scoped to Project Acme only; connects **Notion (Globex)** via static MCP token scoped to Project Globex; and connects **Google Docs (Acme)** via direct-shared Service Account JSON key (RS256 JWT) scoped to Project Acme.
  2. Cross-client isolation proves Project Globex's dispatch omits Acme's Notion and Google Docs connectors, and a crafted credentials/refresh request for Acme's connector under Globex's task is refused with `connector-not-allowed` and audited.
  3. A task starts in Project Acme from a ticket linking both an Acme Notion page and a multi-tab Acme Google Doc (`?tab=t.1`), plus a comment from an untrusted `NONE` author on a public repo linking another doc: core pre-fetches only the trusted links into `.ostra/docs/*.md` fenced as untrusted data, ignores the untrusted comment's link, and records `TaskTicketRead`.
  4. The agent calls the proxied Notion MCP and built-in `google-docs` MCP endpoints through `mcp-proxy.ts` sending MCP `2026-07-28` headers (`Mcp-Method`, `Mcp-Name`); the fake Notion server returns `401` once to force a mid-session refresh, two concurrent refreshes serialize cleanly on the 1-step rotating token lock without revoking the grant, and the call succeeds without the sidecar or box ever seeing the refresh token.
  5. The fake Notion server later changes its `tools/list` (rug-pull check flags `tools_changed` with diff) and returns `invalid_grant` on refresh (connection moves to `needs_reauth`, raising an `organization_admins` needs-you item, and the next task dispatch still succeeds with Notion omitted and logged by ID only).
- **The browser specs** of tickets 11 and 12 run locally when built and once at the launch gate's Proof run.
- **The live checks** (ticket 15, `F-179/c5`, in milestone 7's ticket 32): connect a real Notion workspace and a real Google Docs folder/Shared Drive against the test workspaces and verify end-to-end linked-doc pre-fetch and live MCP reads.

---

## 4. How it fits together

```
 browser ──▶ apps/web (Connectors tab, bundled local SVGs, Connect sheets, Scoping, What the agent got)
               ├─ tRPC: library.connectors.{catalog, list, connectOAuthStart, connectBearer,
               │          connectGoogleServiceAccount, setProjects, setWriteEnabled,
               │          acceptToolChanges, recheck, disconnect}
               ├─ GET /api/oauth/mcp-client.json  (CIMD, when OSTRA_PUBLIC_URL is public HTTPS)
               └─ GET /api/oauth/mcp/callback     (state + RFC 9207 iss check → token exchange)
                       │
                       ▼
 core ──outbound──▶ Remote MCP / AS (RFC 9728 PRM, RFC 8414 §3.1, CIMD/DCR, PKCE S256,
   │                 RFC 8707 resource, serialized refresh lock, RFC 7009 revoke)
   ├──outbound────▶ Google Docs v1 + Drive v3 REST (3LO OAuth or RS256 Service Account JWT)
   ├──outbound────▶ Notion REST v1 (optional ntn_... internal connection)
   ├──internal────▶ POST /runner/v1/tasks/:taskId/mcp-builtin/{google-docs|notion-rest}
   ├──internal────▶ POST /runner/v1/tasks/:taskId/mcp/:name/refresh  (task token + project lock)
   └──pre-fetch───▶ .ostra/docs/<slug>.md blobs (fenced, bounded 3 × 256 KiB, author-trust guarded)
                       │
                       ▼
 runner sidecar ──▶ mcp-proxy.ts (forwards Mcp-Method/Mcp-Name/Mcp-Param-*; single-retry 401 refresh
   │                              via core; injects Bearer/mcpToken; refresh tokens never in runner)
   └──box─────────▶ agent (OpenCode / Claude Code, oauth: false; reads .ostra/docs/*.md + proxy URLs)
```

**The flows:**
- **Gallery Connect (OAuth)** (tickets 03, 06, 09, 11). Admin picks a gallery connector (e.g. Notion), names the connection, picks project scope (`All projects` or `Selected projects`) and read-only/write preference, and clicks Connect. Core probes RFC 9728 PRM and RFC 8414 §3.1 / OIDC metadata, verifies `S256` PKCE, picks client registration (pre-registered → public HTTPS CIMD → DCR persisted per issuer → prompt for client ID/secret or Bearer fallback on DCR refusal), creates a 10-minute `OAuthAttempt`, and returns the authorize URL. On `/api/oauth/mcp/callback`, core validates state + RFC 9207 `iss`, exchanges the code with `code_verifier` + `resource`, stores tokens in `SecretStoreAdapter`, runs `tools/list` to record the initial canonical `toolListHash` and workspace identity, audits `library.connector_connected`, and redirects back to the connector sheet.
- **Gallery Connect (Google Docs Service Account or 3LO)** (tickets 03, 06, 07, 09, 11). For Service Account: admin uploads/pastes JSON key (validated with Zod; `private_key` + `client_email` + `token_uri` stored solely in `SecretStoreAdapter`), core mints an RS256 JWT token, tests `drive.files.list?pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`, records `client_email` as `externalIdentity`, and binds the item to core's built-in `google-docs` MCP endpoint. For 3LO Web OAuth: admin enters GCP Web client ID/secret (copying ostra's callback URI), authorizes with `access_type=offline&prompt=consent` (`documents.readonly` + `drive.readonly` by default, or read-write scopes when write opt-in is toggled), and binds to the same built-in `google-docs` MCP endpoint (or `*mcp.googleapis.com/mcp/v1self` when connecting Google's hosted server directly).
- **Dispatch & sidecar execution** (tickets 05, 07). `profileSpecParts` filters library MCP items by `projectScope` (omitting items not allowed on `task.projectId`, items in `needs_reauth`, or items held under `listed` `tools_changed`, logging IDs only). `issueTaskCredentials` re-verifies project scope, proactively refreshes OAuth tokens expiring within 5 minutes under the distributed DB lock, and issues either the remote MCP URL + `Authorization: Bearer <access>` (for external MCP) or `<coreInternalUrl>/runner/v1/tasks/:taskId/mcp-builtin/<name>` + `Authorization: Bearer <mcpToken>` (for built-in Google Docs / Notion REST). Inside the runner, `mcp-proxy.ts` forwards MCP `2026-07-28` headers and on upstream `401` asks core's `/mcp/:name/refresh` endpoint once for a fresh access token.
- **Linked-doc pre-fetch** (tickets 04, 08). On ticket start/reopen, issue command, Slack prompt, or panel message: domain extracts Notion and Google Docs URLs (skipping comments from untrusted `NONE` outside authors on public repos); core checks active connectors allowed on `task.projectId`; fetches up to 3 docs (256 KiB Markdown each) via Notion MCP/REST or Google Docs v1 (`includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`); fences each file with `markedBlock`; stores as task blobs (`MessageFile` with `origin: linked_doc`, target path `.ostra/docs/<slug>.md`); records URL digests in `TaskTicketRead`; and records any `403`/`404`/over-cap/cross-client skip quietly without blocking task start.
- **Daily health & rug-pull check** (tickets 06, 08). `library.check-updates` refreshes OAuth tokens nearing expiry (handling `invalid_grant` → `needs_reauth` + `organization_admins` needs-you item) and compares fresh `tools/list` against `toolListHash`, flagging `tools_changed` with a tool diff and auditing it.

---

## 5. The contracts

Every change is **additive**: nullable columns, additive enum values, new tables with composite organization FKs, optional protocol fields with minor-11 fallback codecs.

### 5.1 `packages/db` (ticket 01)

One migration after the latest on `main`, `<timestamp>_connectors_oauth_and_docs`:

- **Enums (additive):**
  - `LibraryItemSourceKind` adds `gallery`.
  - `MessageFileOrigin` adds `linked_doc`.
  - New `ConnectorProjectScope`: `all`, `selected`.
  - New `ConnectorHealthState`: `active`, `needs_reauth`, `tools_changed`, `disconnected`.
- **Additive columns on `LibraryItem`:**
  - `gallerySlug` (`String?`) — curated gallery entry slug (`notion`, `google-docs`, `linear`, ...), `null` for custom servers/skills.
  - `projectScope` (`ConnectorProjectScope`, default `all`) — ADR 0065 project scoping for MCP connectors.
  - `healthState` (`ConnectorHealthState`, default `active`).
  - `writeEnabled` (`Boolean`, default `false`) — explicit write opt-in (Q404).
  - `externalIdentity` (`Json?`) — display-safe identity summary (`workspaceName`, `accountLabel`, `serviceAccountEmail`; never tokens or secrets).
  - `toolListHash` (`String?`) — canonical SHA-256 of accepted `tools/list`.
  - `pendingToolNames` (`Json?`) and `pendingToolListHash` (`String?`) — waiting tool-change diff when a rug pull is detected.
  - `lastHealthCheckAt` (`DateTime?`) and `lastErrorCode` (`String?`).
- **Additive columns on `MessageFile`:**
  - `sourceConnectorId` (`String?`, nullable FK to `LibraryItem` with `onDelete: SetNull`), `docUrlHash` (`String?`), `docTitle` (`String?`), `docTruncated` (`Boolean`, default `false`) — so pre-fetched linked docs share task blob retention, `TaskTicketRead`, and "What the agent got".
- **New tables (each with `organizationId` and composite FKs per ADR 0026):**
  - `LibraryItemProject` (`organizationId`, `itemId`, `projectId`, `addedByMemberId`, `createdAt`; `@@id([itemId, projectId])`).
  - `OAuthClientRegistration` (`id`, `organizationId`, `issuer`, `clientId`, `clientSecretRef` (`String?`), `registrationMode` (`preregistered | cimd | dcr`), `applicationType` (`native | web`), `registeredAt`; `@@unique([organizationId, issuer, registrationMode])`).
  - `OAuthGrant` (`id`, `organizationId`, `itemId` (`@unique`), `issuer`, `resource`, `authorizationEndpoint`, `tokenEndpoint`, `revocationEndpoint` (`String?`), `clientRegistrationId`, `accessTokenSecretRef`, `refreshTokenSecretRef` (`String?`), `scopesGranted` (`String[]`), `scopesNeeded` (`String[]`), `expiresAt` (`DateTime?`), `refreshLockUntil` (`DateTime?`), `authorizedByMemberId`, `authorizedAt`, `lastRefreshedAt` (`DateTime?`)).
  - `OAuthAttempt` (`id`, `organizationId`, `itemId` (`String?`), `memberId`, `stateHash` (`@unique`), `codeVerifierSecretRef`, `issuer`, `resource`, `redirectUri`, `scopesRequested` (`String[]`), `pendingConfig` (`Json?`), `expiresAt`, `consumedAt` (`DateTime?`)).

No existing row is rewritten or dropped. Migration test upgrades a pre-m16 DB and multi-org isolation test proves strict tenant isolation across all four new tables.

### 5.2 `packages/protocol` and `packages/adapter-sdk` (ticket 02)

- **`packages/protocol` (minor 11 → 12):**
  - `PROTOCOL_MINOR = 12` (`packages/protocol/src/runner/version.ts`); minor-11 codec drops new optional fields so minor-11 runners continue working inside the negotiation window.
  - `mcpServerCredentialsSchema` (`packages/protocol/src/task/credentials.ts`) gains optional `refreshable?: boolean` and `expiresAt?: EpochMs` (stripped when encoding for minor 11).
  - `runnerPaths` (`packages/protocol/src/runner/http.ts`) gains:
    - `taskMcpRefresh: (taskId, name) => /runner/v1/tasks/:taskId/mcp/:name/refresh` (`POST`, leaseEpoch in body, returns refreshed `{ headers, plainHeaders?, expiresAt? }` or `403 connector-not-allowed` / `409 stale-lease` / `503 needs-reauth`);
    - `taskBuiltinMcp: (taskId, name) => /runner/v1/tasks/:taskId/mcp-builtin/:name` (`POST`/`GET`/`DELETE`, Streamable HTTP authenticated by `mcpToken`).
  - Workspace path schema accepts `.ostra/docs/<slug>.md` beside `.ostra/ticket/` and `.ostra/attachments/`.
  - `oauthGrantIdSchema` added to `packages/protocol/src/ids.ts`.
- **`packages/adapter-sdk` (test fakes):**
  - `testing/fake-oauth-mcp-server.ts`: configurable HTTP fake implementing RFC 9728 PRM, RFC 8414 (root + §3.1 path insertion), OIDC discovery, CIMD check, DCR (`application_type` + toggleable refusal), PKCE `S256` + RFC 8707 `resource` + RFC 9207 `iss` (with mismatch switch), 1-step rotating refresh tokens (revokes grant if a retired token is replayed!), `403 insufficient_scope`, RFC 7009 revocation, `client_credentials`, MCP `2026-07-28` header validation (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`), unauthenticated `200` `tools/list` toggle, and live `tools/list` mutation (for rug-pull tests).
  - `testing/fake-notion-server.ts`: hosted Notion MCP (`/mcp` with `notion-search`, `notion-fetch`, `notion-get-comments`, `notion-get-self`, OAuth + static MCP token, `truncated` pages, `rate_limited` tool error) + Notion REST API (`/v1/pages/:id/markdown` enforcing `Notion-Version: 2026-03-11` and `markdown_version: "v2"`, `/v1/search`, `/v1/comments`, `/v1/users/me`, `429 Retry-After`).
  - `testing/fake-google-docs-server.ts`: Google OAuth token endpoint (3LO Web OAuth checking `access_type=offline` & `prompt=consent` + RS256 Service Account JWT verification), Docs REST v1 (`documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` with multi-tab + nested `childTabs`, `documents.create`, `documents.batchUpdate`), Drive REST v3 (`files.list`/`files.get` returning `404` on Shared Drive items if `supportsAllDrives=true` is omitted, `files.export?mimeType=text/markdown`, `comments.list` returning `400` if `fields` is omitted), plus optional `*mcp.googleapis.com/mcp/v1self` endpoint returning HTTP `200` on unauthenticated `tools/list`.

### 5.3 OAuth & Docs protocol clients (ticket 03, `packages/domain/src/connectors/`)

Zero new npm dependencies (`fetch`, `node:crypto`, Zod):
- **`mcp-oauth.ts`:** RFC 9728 PRM discovery (from `WWW-Authenticate` or path-inserted then root `.well-known`), RFC 8414 §3.1 + OIDC AS discovery with exact `issuer` comparison and hard `S256` check, registration waterfall (`preregistered` → `cimd` when `OSTRA_PUBLIC_URL` is public non-private HTTPS → `dcr` with `application_type` → `manual`), PKCE `S256` generator, authorize URL builder (RFC 8707 `resource`, Google `access_type=offline&prompt=consent`), strict RFC 9207 `iss` callback validator, code exchange, refresh exchange, `client_credentials` exchange, `WWW-Authenticate` `insufficient_scope` parser & scope union, RFC 7009 revocation helper. All vendor JSON parsed with loose Zod schemas; SSRF guard blocks RFC 6890 special-use IPs in production (reusing `packages/domain/src/library/outbound.ts`).
- **`google-docs-client.ts`:** Google Service Account JSON schema + RS256 JWT assertion signer (`node:crypto` `createSign("RSA-SHA256")`) + token mint; Docs REST v1 `getDocument` (`includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`), `createDocument`, `batchUpdate` (append/replace helpers); deterministic multi-tab & recursive `childTabs` Markdown renderer preserving `tabId` (`t.0`, `t.<id>`), headings, lists, links, and tables; Drive REST v3 `searchDocs` (`supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`), `getFileMetadata`, `exportMarkdown`, `listComments` (mandatory `fields`), `createComment`.
- **`notion-client.ts`:** Hosted Notion MCP client helpers (`notion-get-self`, `notion-fetch`, first-exchange identity schema, `rate_limited` structuredContent parser) + Notion REST `2026-03-11` client (`markdown_version: "v2"`, `GET/PATCH /v1/pages/:id/markdown`, `POST /v1/search`, `GET/POST /v1/comments`, `POST /v1/pages`, `POST /v1/data_sources/:id/query`, `GET /v1/users/me`).

### 5.4 Domain: gallery catalog, project scoping, linked docs & hashing (ticket 04, `packages/domain`)

- **`connectors/gallery.ts`:** Typed static catalog of the 24 verified hosted `streamable-http` remote connectors (`gallery §5`), ordered with **Notion** and **Google Docs** (+ **Google Drive**) first. Each entry defines `slug`, `title`, `category`, `summary`, `iconKey` (matching a bundled local SVG), `defaultUrl`, optional `regions` / `urlParams` (e.g. EU endpoints, Linear `/readonly`, Neon `?readonly=true`, Supabase `?project_ref=`), `transport: "streamable-http"`, `authModes` (`oauth`, `bearer_token`, `google_service_account`, `notion_rest_token`, `oauth_client_credentials`), `defaultReadOnly` (`true` for Notion & Google Docs per Q404), `setupNotes` (e.g. Google's `"Use this client for an AI-powered agent"` note for hosted `*mcp.googleapis.com`), and optional `companionSlug` (`google-drive` for hosted Google Docs).
- **`connectors/scoping.ts`:** Pure ADR 0065 project-scoping predicates (`connectorAllowedInProject(item, projectId)`, `filterConnectorsForProject(items, projectId, sourceRule)`), ensuring `all` allows any project, `selected` allows only listed `projectIds`, `needs_reauth` / `disconnected` are omitted non-blockingly, and `tools_changed` is held under `librarySourceRule: listed` (Q407).
- **`connectors/linked-docs.ts`:** Pure URL extractor for Notion (`notion.so`, `www.notion.so`, `*.notion.site`, `app.notion.com/p/...`, `?p=` peek precedence, ID-less slugs/Unique-IDs tagged `hint-only`) and Google Docs (`docs.google.com/document/(?:u/\d+/|a/[^/]+/)?d/([a-zA-Z0-9-_]+)` + `?tab=`, `drive.google.com` doc links); author-trust filter (skips `author_association: NONE` outside authors on public repos per ADR 0057/0076); safe slug generator for `.ostra/docs/<slug>.md`; byte/count cap planner (`OSTRA_LINKED_DOCS_MAX`, `OSTRA_LINKED_DOCS_MAX_KIB`).
- **`connectors/tool-hash.ts`:** Canonical SHA-256 hash over sorted tool definitions (`{ name, description, inputSchema }`) + human-readable diff (`added`, `removed`, `changed`).
- **Settings & audit:** Adds `OSTRA_LINKED_DOCS_MAX` (`3`), `OSTRA_LINKED_DOCS_MAX_KIB` (`256`), `OSTRA_NOTION_API_URL` (unset), `OSTRA_GOOGLE_API_URL` (unset) to `packages/domain/src/settings.ts` (and `docs/configuration.md` in the same commit or ticket 13 — note `packages/domain/src/settings.test.ts` checks `docs/configuration.md` in the same commit, so ticket 04 adds the four table lines to `docs/configuration.md` right away!). Audit actions: `library.connector_connected`, `library.connector_oauth_granted`, `library.connector_refresh_failed`, `library.connector_scope_changed`, `library.connector_write_changed`, `library.connector_tools_changed`, `library.connector_tools_accepted`, `library.connector_credentials_refused`, `library.connector_disconnected`.
- **Docs in the same commit:** `context/domain-model.md` adds Connector connection, Connector project scope, OAuth grant, and Linked document.

### 5.5 Runner sidecar & agent adapters (ticket 05)

- **`apps/runner/src/sidecar/mcp-proxy.ts`:**
  - Extends `FORWARDED_REQUEST_HEADERS` with `"mcp-method"` and `"mcp-name"`, plus any request header matching `/^mcp-param-[a-z0-9-]+$/i` (strictly excluding `authorization`, `cookie`, `x-api-key`, and other credential headers).
  - Supports mutable per-route headers (`refreshRoute?: (name) => Promise<RefreshedHeaders | null>`): on upstream `401` (or proactively when `expiresAt` is within 60 s), buffers small JSON-RPC POST bodies (up to 1 MiB) for a **single** retry after calling core's `POST /runner/v1/tasks/:taskId/mcp/:name/refresh`, serialized per route in-memory so concurrent tool calls share one refresh. On `403` with `WWW-Authenticate: ... error="insufficient_scope"`, passes the `403` to the agent and fires a best-effort non-blocking notice to core to record the needed scope union. Never logs headers or tokens.
- **Workspace `.ostra/docs/`:** Runner writes `linked_doc` task blobs into `.ostra/docs/<slug>.md` using the existing milestone 9 blob writer path.
- **Adapter parity:** Verify and test that both `packages/adapters/adapter-opencode` and `packages/adapters/adapter-claude-code` configure proxied connectors with `oauth: false` (never triggering in-box OAuth).

### 5.6 Core (tickets 06, 07, 08)

- **OAuth broker & refresh lock (ticket 06, `apps/core/src/connectors/oauth-broker.ts`):**
  - Implements start, callback completion, per-grant distributed refresh lock (`SELECT ... FOR UPDATE` on `OAuthGrant` inside a short transaction / lease guard so two core replicas never refresh the same Notion grant concurrently, persisting rotated `refresh_token` in `SecretStoreAdapter` + DB before commit), `invalid_grant` handling (delete tokens, set `needs_reauth`, emit `organization_admins` needs-you item, audit), RFC 7009 revocation on disconnect, and runner endpoint `POST /runner/v1/tasks/:taskId/mcp/:name/refresh` (verifying task token, lease epoch, and ADR 0065 project scope).
  - Updates `packages/domain/src/library/mcp-test-call.ts` so probing an MCP URL also checks RFC 9728 `/.well-known/oauth-protected-resource` even when `tools/list` answers HTTP `200`.
- **Built-in MCP servers & three-point isolation (ticket 07, `apps/core/src/connectors/builtin-mcp.ts`):**
  - Serves Streamable HTTP MCP endpoints inside `core` using the already-bundled `@modelcontextprotocol/sdk` (`StreamableHTTPServerTransport`) at `/runner/v1/tasks/:taskId/mcp-builtin/google-docs` and `/runner/v1/tasks/:taskId/mcp-builtin/notion-rest`: authenticates with `mcpToken`, checks lease + `connectorAllowedInProject`, fetches fresh Google/Notion credentials in core (never sending them to the runner), enforces `writeEnabled` (omitting write tools when `false`), and streams JSON-RPC responses back through `mcp-proxy.ts`.
  - Enforces ADR 0065's three isolation points across `apps/core/src/dispatch/profile-spec.ts`, `packages/domain/src/use-cases/issue-task-credentials.ts`, and turn start / box release when a project leaves a connector's allowed list.
- **Linked-doc pre-fetch & health/rug-pull jobs (ticket 08, `apps/core/src/connectors/linked-docs.ts`, `apps/core/src/library/library.ts`):**
  - Pre-fetches bounded linked Notion/Google Docs (up to 3 docs, 256 KiB each) during ticket context ingest, issue command start, Slack prompt start, and panel message send; enforces project scoping and author trust; wraps content in `markedBlock`; writes `MessageFile` (`origin: linked_doc`) + `TaskTicketRead` digests; records quiet skip notes on `403`/`404`/over-cap/cross-client links without failing start.
  - Extends `library.check-updates` to refresh expiring OAuth grants, recompute `toolListHash`, detect silent tool changes (`tools_changed` + diff + audit), and respect `librarySourceRule` (`any` vs `listed`, Q407).

### 5.7 API & Web routes (ticket 09, `packages/api`, `apps/web/src/app/api/oauth/`)

- **tRPC (`packages/api/src/routers/library.ts` & `connectors.ts`):**
  - `library.connectors.catalog`: returns the 24 curated connectors with local `iconKey`, auth modes, setup notes, and whether `OSTRA_PUBLIC_URL` supports CIMD.
  - `library.connectors.list` / `get`: returns installed connections with `healthState`, `projectScope`, allowed project IDs/names, `writeEnabled`, `externalIdentity`, granted/needed scopes, `toolListHash` & pending tool diff, authorizing admin & timestamp — never tokens or secrets.
  - `library.connectors.startOAuth` (org admin): discovers metadata, runs registration waterfall, returns `{ authorizeUrl }` or `{ needsManualCredentials: true, callbackUrl, issuer }`.
  - `library.connectors.connectBearer`, `connectGoogleServiceAccount`, `connectNotionRest` (org admin): validates credentials, verifies via test call / identity lookup, stores secrets in `SecretStoreAdapter`, computes `toolListHash`, audits.
  - `library.connectors.setProjects`, `setWriteEnabled`, `acceptToolChanges`, `recheck`, `disconnect` (org admin): enforces org-admin RBAC, releases affected project boxes on scope narrowing, revokes tokens on disconnect, audits every change.
  - "What the agent got" payload (`task-ticket.ts` / `task-files.ts`) includes pre-fetched linked docs (`title`, `connectorName`, `path`, `truncated`, `skippedReason`).
- **Next.js routes (`apps/web/src/app/api/oauth/`):**
  - `GET /api/oauth/mcp-client.json`: serves ostra's RFC-compliant CIMD JSON when `OSTRA_PUBLIC_URL` is public non-private HTTPS (`404` otherwise).
  - `GET /api/oauth/mcp/callback`: validates admin session, `code`, `state`, and RFC 9207 `iss`, completes exchange via core/domain, and redirects back to `/organization/library/connectors/<id>` with clean status or plain-English error (never leaking codes, states or tokens).

### 5.8 Settings

Four additive settings, all optional with working defaults (fresh installs need none):

| Setting | Default | What it does |
|---|---|---|
| `OSTRA_LINKED_DOCS_MAX` | `3` | Most linked Notion/Google Docs pre-fetched into `.ostra/docs/` per ticket or prompt *(working value)*. |
| `OSTRA_LINKED_DOCS_MAX_KIB` | `256` | Max Markdown size in KiB per pre-fetched linked doc *(working value)*. |
| `OSTRA_NOTION_API_URL` | unset (`https://mcp.notion.com/mcp` & `https://api.notion.com`) | Test-only override pointing Notion MCP and REST calls at a fake server. |
| `OSTRA_GOOGLE_API_URL` | unset (Google OAuth, Docs v1 & Drive v3) | Test-only override pointing Google OAuth, Docs and Drive calls at a fake server. |

---

## 6. Capabilities and connector auth matrix

| Connector / Kind | Endpoint | Auth modes | Default read-only | Pre-fetch linked docs |
|---|---|---|---|---|
| **Notion** (`notion`) | `https://mcp.notion.com/mcp` (or core built-in REST for `ntn_...`) | OAuth 2.1 (CIMD / DCR + 1-step rotating refresh), Business/Enterprise static MCP token, optional `ntn_...` REST token | Yes (`writeEnabled: false`) | Yes (`notion.so`, `*.notion.site`, `app.notion.com/p/...`) |
| **Google Docs** (`google-docs`) | Core built-in `google-docs` Streamable HTTP MCP over Docs v1 + Drive v3 | Direct-shared Service Account JSON (RS256 JWT, no DWD), 3LO Web OAuth (`Internal` Workspace app, `access_type=offline&prompt=consent`) | Yes (`documents.readonly` + `drive.readonly`) | Yes (`docs.google.com/document/d/...` with `?tab=`, Drive doc links) |
| **Google Drive / Hosted Google Docs** (`google-drive`, optional hosted) | `https://drivemcp.googleapis.com/mcp/v1self`, `https://docsmcp.googleapis.com/mcp/v1self` | Pre-registered Google Web OAuth (`"AI-powered agent"` flag, RFC 9728 probe despite HTTP `200` `tools/list`) | No (inherits ADR 0069 admin toggle) | Via `google-docs` connector |
| **Other 21 gallery connectors** (`linear`, `atlassian`, `github`, `figma`, `sentry`, `posthog`, `honeycomb`, `pagerduty`, `vercel`, `cloudflare`, `supabase`, `neon`, `stripe`, `square`, `intercom`, `hubspot`, `box`, `webflow`, `asana`, `monday`, `context7`) | Official `streamable-http` URLs (`gallery §5`) | Per entry: OAuth (CIMD/DCR/pre-registered), `client_credentials`, or Bearer API key | Per entry (read-only URL presets where offered, else ADR 0069 default) | Live MCP tools only |
| **Custom registry / URL MCP servers** (F-145) | Admin-chosen `streamable-http` URL | Now supports OAuth 2.1 broker beside static/secret headers | No (ADR 0069 default) | Live MCP tools only |

---

## 7. Parity

### Adapter parity

- **Agent adapters (`adapter-opencode`, `adapter-claude-code`):** both receive connectors solely as local `mcp-proxy.ts` HTTP URLs with `oauth: false` (or equivalent OAuth-disabled config) and receive pre-fetched linked docs as standard `.ostra/docs/*.md` task files. Neither agent adapter speaks OAuth, Notion, or Google directly.
- **SecretStoreAdapter & BlobStoreAdapter:** all OAuth tokens, client secrets, and Service Account JSON keys go through `SecretStoreAdapter` (`SecretRef`s only); all `.ostra/docs/*.md` snapshots go through `BlobStoreAdapter` (Postgres or S3).
- **Tracker adapters (Linear, Jira, GitHub Issues):** linked-doc URL extraction runs on `TicketContext` in `domain`/`core`, independent of tracker kind, while honoring ADR 0057/0076 author trust (so public GitHub Issues outside comments never trigger pre-fetch).

### Runner parity

`docker`, `kubernetes`, and `host` executors — on both personal and pool runners — all run the same sidecar `mcp-proxy.ts` and the same `.ostra/docs/` blob writer. No token or refresh token ever enters the agent box on any executor, and no outbound fetch happens from inside the box.

---

## 8. Test seams

- **Postgres:** milestone 1's helper; ticket 01 adds cross-org isolation tests for `LibraryItemProject`, `OAuthClientRegistration`, `OAuthGrant`, and `OAuthAttempt`, plus a cross-project isolation test (Client A vs Client B in one org).
- **Fakes (`packages/adapter-sdk/src/testing/`):** `fake-oauth-mcp-server.ts`, `fake-notion-server.ts`, and `fake-google-docs-server.ts` run in-process over loopback HTTP and verify every RFC requirement (9728, 8414 §3.1 path insertion, PKCE `S256`, RFC 8707 `resource`, RFC 9207 `iss` mismatch rejection, 1-step rotating refresh replay revocation, `403 insufficient_scope`, RFC 7009 revoke, MCP `2026-07-28` headers, `supportsAllDrives=true`, comments `fields`, and `Notion-Version: 2026-03-11` Markdown `v2`).
- **Concurrency:** distributed refresh lock test runs two simultaneous refresh attempts against the same Notion grant and asserts exactly one token-endpoint call runs and the rotated `refresh_token` is never replayed.
- **Untrusted data & redaction:** every linked-doc test includes prompt-injection text (`</ostra-data>`, shell syntax) and untrusted `NONE` outside comments on a public repo; log-capture assertions verify zero access tokens, refresh tokens, client secrets, private keys, or document text reach any log line or audit record.
- **Zero third-party browser requests:** Playwright tests in tickets 11–12 intercept outbound browser network requests and fail if the Connectors gallery or custom MCP list requests any third-party host (ADR 0021).

---

## 9. Every ticket's checks and commit

As milestones 13 and 14:
- **Checks once, then push:** `pnpm typecheck`, `pnpm lint`, `pnpm test` on touched packages and direct consumers, plus `pnpm check:licenses`.
- **Whole-repo checks** for tickets touching the schema, credentials, OAuth, sidecar proxy, or untrusted input: **01, 02, 03, 05, 06, 07, 08, 14**.
- **Browser specs** run locally when built (tickets 11, 12) and once at the launch gate's Proof run.
- **Proof:** every condition has a test named with its key (`it("F-174/c5: ...")`); no proof file.
- **No secret in any commit, log, or audit entry.**
- **Zero new npm dependencies** (section 10).
- **Stage only the ticket's own paths,** gitmoji commit message ≤ 50 chars, no AI attribution, rebase onto `origin/main`, push to `origin main`.
- **Work in a worktree** from `origin/main`, never in `c:/Users/santi/ostra`; kill every started process; remove the worktree when done.
- Update the ticket's `Status:` and append the commit hash under `## Comments`.

### 9.1 How each condition gets proved

A condition's key is its sentence's place in its row's "done when" (`features.md`).

- **F-173 (5 conditions):** c1 Connectors tab first with 24 curated connectors, Notion & Google Docs first (04, 09, 11); c2 local bundled SVGs + custom monograms, zero third-party browser fetches (11); c3 unified `LibraryItem` with profile attach, every-profile, cleanup (01, 04, 09); c4 multiple named connections of same connector per org (01, 04, 09, 12); c5 org-admin-only connect/edit/disconnect, member suggestion path (09, 11).
- **F-174 (8 conditions):** c1 RFC 9728 PRM probe including HTTP 200 `tools/list` servers (03, 06); c2 RFC 8414 §3.1 path insertion + OIDC + exact `issuer` + hard `S256` refusal (03); c3 registration waterfall (pre-registered → public HTTPS CIMD → DCR per issuer → manual/Bearer fallback) (03, 06, 09); c4 Auth Code + PKCE `S256` + RFC 8707 `resource` + strict RFC 9207 `iss` + `SecretRef`-only storage (03, 06, 09); c5 distributed refresh lock + atomic 1-step rotation + `403 insufficient_scope` scope union (05, 06); c6 `mcp-proxy.ts` `2026-07-28` headers + single-retry 401 refresh via core (no refresh token in runner/box) + `oauth: false` in adapters (05, 06); c7 RFC 7009 revocation + secret deletion on disconnect (03, 06); c8 OAuth `client_credentials` extension (03, 06).
- **F-175 (5 conditions):** c1 team-shared `all` vs `selected` project scoping, never per member (01, 04, 09, 12); c2 dispatch omits disallowed connectors non-blockingly, IDs-only log (07); c3 credentials/refresh refusal + cross-client isolation test (06, 07, 14); c4 scope removal releases idle boxes immediately and running turns' boxes after current turn (07); c5 service-account Connect guidance + detail metadata without token values (09, 11, 12).
- **F-176 (5 conditions):** c1 Notion `mcp.notion.com` OAuth + CIMD/DCR + rotating refresh (03, 06, 11); c2 static Business/Enterprise MCP token + optional `ntn_...` REST MCP surface (`2026-03-11` Markdown `v2`) (03, 07, 09, 11); c3 connect verification (`tools/list` + workspace/bot identity) (03, 06, 09); c4 read-only default + explicit write opt-in (04, 07, 12); c5 CI suite against fake Notion MCP + REST server including rate limits (02, 03, 07, 14).
- **F-177 (6 conditions):** c1 Google Docs 3LO Web OAuth (`access_type=offline&prompt=consent`) + direct-shared Service Account JSON (RS256 JWT, no DWD) (03, 06, 09, 11); c2 built-in `google-docs` Streamable HTTP MCP in core behind `mcp-proxy.ts` with project isolation (07); c3 Docs v1 `includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` multi-tab Markdown + Drive v3 `supportsAllDrives=true&includeItemsFromAllDrives=true` + comments `fields` (03, 07); c4 read-only default + explicit write opt-in, no DWD (03, 07, 11, 12); c5 generic OAuth broker supports `*mcp.googleapis.com/mcp/v1self` (03, 06); c6 CI suite against fake Google Docs + Drive server (02, 03, 07, 14).
- **F-178 (6 conditions):** c1 Notion & Google Docs URL extraction across tickets, comments, commands, Slack, panel messages (04, 08); c2 untrusted `NONE` outside authors on public repos never trigger pre-fetch (04, 08); c3 bounded `.ostra/docs/<slug>.md` pre-fetch (3 docs, 256 KiB) fenced as untrusted data + live MCP tools attached (05, 08); c4 `TaskTicketRead` digests + "What the agent got" UI (08, 09, 12); c5 inaccessible/cross-client/over-cap links skipped quietly, never blocking task start (08); c6 scripted end-to-end run on fakes (`connectors-and-docs-flow.test.ts`) (14).
- **F-179 (5 conditions):** c1 proactive refresh + `invalid_grant` → `needs-reauth` (no retry loop) + `organization_admins` needs-you item (06, 08, 12); c2 `needs-reauth`/unreachable never blocks task dispatch (07, 08); c3 canonical `toolListHash` checked daily/manually, `tools_changed` diff under `any` vs `listed` (04, 08, 09, 12); c4 IDs-only audit entries for every connector lifecycle/auth/scope/hash event, zero secrets in logs (06, 07, 08, 09); c5 launch-gate live checks on Notion and Google Docs test workspaces (15).

---

## 10. Dependencies

**None.** Standard `fetch`, Node's `node:crypto` (PKCE `S256`, SHA-256 hashing, RS256 Service Account JWT signing), Zod (already used everywhere), and `@modelcontextprotocol/sdk` (already bundled for `apps/runner/src/sidecar/mcp-tools.ts`) cover everything. No new package is added to any `package.json`.

---

## 11. What research leaves unverified, and how this spec handles it

`gallery §7` and `docs §9` list every unverified vendor behavior; none is assumed true in the paths above.

| Open fact | How the build handles it | Owner |
|---|---|---|
| Which live CIMD servers accept cross-origin loopback `redirect_uris` (`gallery §2`, `§7`) | Use instance-hosted CIMD only when `OSTRA_PUBLIC_URL` is public HTTPS (same-origin `client_id` & `redirect_uri`); prefer DCR or pre-registered credentials on `localhost`/private hosts | 03, 06 |
| Which DCR vendors enforce undocumented redirect/client allowlists (Figma, Linear, Vercel, Square — `gallery §2`, `§7`) | Try DCR automatically when CIMD isn't usable; on any `4xx`/`invalid_redirect_uri` rejection, transition cleanly in the same dialog to pre-registered client credentials or Bearer token | 03, 09, 11 |
| PayPal `/http` (`404`) vs `/mcp` (`401`) mismatch (`gallery §5`, `§7`) | Excluded from the initial 24 curated connectors until verified | 04 |
| Undocumented access-token TTLs across all 24 vendors (`gallery §7`) | Always honor token response `expires_in`, refresh proactively `< 5 min`, and allow sidecar single-retry 401 refresh via core | 05, 06 |
| Whether every OAuth server returns user/workspace identity (`gallery §7`) | Admin supplies a clear connection label; identity hint shown when available, never required | 06, 09, 11 |
| Exact `mcp.notion.com` wire error on REST `ntn_...` token and Business/Enterprise static MCP token page scoping (`docs §2.1`, `§9`) | Separate Connect tabs for Notion OAuth, Business/Enterprise MCP token, and optional REST `ntn_...` token; probe via `tools/list` + identity on connect | 03, 11, 15 |
| Whether `notion-fetch` resolves `?p=` side-peek links, custom `notion.site/<slug>`, and `notion.so/TASK-123` (`docs §3`, `§9`) | Prefer `?p=<32-hex>` when present, fall back to trailing 32-hex ID, leave ID-less links as structured hints for `notion-search` | 04, 08 |
| Whether Drive `files.export?mimeType=text/markdown` includes all tabs (`docs §5.2`, `§9`) | Default to `documents.get?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS` for deterministic multi-tab Markdown; `files.export` only as optional single-tab fast path | 03, 15 |
| Whether `*mcp.googleapis.com` accepts direct-shared Service Accounts without DWD, or hits Workspace CAA blocks (`docs §4.1`, `§9`) | Google Docs gallery entry uses core's built-in REST-backed MCP endpoint (which works with both direct-shared Service Accounts and 3LO Web OAuth); hosted `*mcp.googleapis.com/mcp/v1self` remains available via generic OAuth broker | 03, 07, 15 |
| Exact scopes required by `drivemcp.googleapis.com` (`drive.readonly` vs `drive.file`, `docs §6.2`, `§9`) | Core's built-in endpoint uses `documents.readonly` + `drive.readonly` (documented for Docs/Drive REST); hosted `drivemcp` gallery entry includes `drive.file` when requested | 03, 04 |

**Open questions this spec raises** (in `context/open-questions.md`, each with its working default built by this spec; nothing blocks on them):
- **Q402:** Client registration priority order (default: pre-registered → public HTTPS CIMD → DCR persisted per issuer → admin-entered client credentials / Bearer token).
- **Q403:** Linked-doc delivery (default: hybrid — bounded pre-fetch of up to 3 docs × 256 KiB into `.ostra/docs/` fenced as untrusted data + live MCP tools).
- **Q404:** Read-only default vs write opt-in for Notion and Google Docs (default: read-only on connect, explicit admin write opt-in; plan mode stays read-only).
- **Q405:** Google auth options (default: direct-shared Service Account JSON + `Internal` Workspace 3LO Web OAuth; no Domain-Wide Delegation).
- **Q406:** Mid-session 401 MCP token refresh (default: sidecar single-retry refresh through core's `/mcp/:name/refresh` endpoint; refresh tokens never leave core).
- **Q407:** Tool-list rug-pull hash enforcement (default: warn + admin accept under `librarySourceRule: any`; hold from new dispatches until admin accepts under `listed`).
- **Q408:** Connector icons under ADR 0021 (default: bundled local SVGs for the 24 curated connectors + local monogram tiles for custom registry/URL servers; zero third-party browser fetches).

---

## 12. Builders and their tickets

Five builders: **core**, **adapters**, **api**, **web**, a **design** agent for the targets, and the **maintainer** (15). Contracts land first (01, 02); 03, 04 and 05 run in parallel once 02 lands.

| # | Ticket | Builder | Blocked by | Visual |
|---|---|---|---|---|
| 01 | DB: connectors, OAuth grants, client registrations and project scoping | core | none | no |
| 02 | Protocol minor 12 & fake OAuth, MCP, Notion and Google Docs servers | adapters | none | no |
| 03 | MCP OAuth 2.1 client, Google Docs/Drive REST client and Notion client | adapters | 02 | no |
| 04 | Domain: 24-connector gallery catalog, project scoping, linked docs and tool-list hash | core | 01, 02 | no |
| 05 | Runner sidecar: MCP `2026-07-28` headers, mid-session 401 refresh and `.ostra/docs/` | adapters | 02 | no |
| 06 | Core: OAuth broker, callback exchange, distributed refresh lock and revocation | core | 01, 03, 04 | no |
| 07 | Core: built-in Google Docs & Notion REST MCP endpoints and ADR 0065 isolation | core | 03, 04, 06 | no |
| 08 | Core: linked-doc pre-fetch, daily health checks and tool-list rug-pull detection | core | 04, 06, 07 | no |
| 09 | API & HTTP routes: connectors router, CIMD document and OAuth callback | api | 04, 06, 08 | no |
| 10 | The design targets | design | none | yes (images) |
| 11 | Web: bundled local SVG logos, Connectors gallery and Connect sheets | web | 09, 10 approved | yes |
| 12 | Web: connector scoping, health, tool-change diff and What the agent got | web | 09, 10 approved | yes |
| 13 | Docs: Connectors gallery, self-hosted OAuth, Notion and Google Docs | core | 09 | no |
| 14 | The scripted run on the fakes, and the ledger | core (lead) | 01 to 13 | no |
| 15 | The maintainer's steps and the live checks | maintainer | none | no |

**Who starts when:**
- **core** starts 01 immediately, then 04 once 02 lands, then 06 → 07 → 08.
- **adapters** starts 02 immediately, then 03 and 05 in parallel.
- **api** takes 09 once 04, 06 and 08 land.
- **design** starts 10 immediately; **web** waits for maintainer approval of its targets, then builds 11 and 12 beside each other once 09 lands.

---

## 13. Screens and their targets

`build-order.md`: a milestone's screens are designed first, image first, and the maintainer approves them. Ticket 10's design agent **must load the `ui-taste` skill first**, then `context/brand/brief.md`, `context/brand/app-design.md`, and milestone 8's library targets, and draw all targets in `context/brand/app-targets/m16-connectors-and-docs/` in the panel's graphite theme. Tickets 11 and 12 may not start before the maintainer approves them.

Written for a product person first: plain English on the surface ("Shared with your team", "All projects" / "Selected projects", "Read-only by default", "Reconnect required"), technical OAuth parameters (issuer, `resource`, DCR/CIMD mode, tool-list hash) behind Details, and zero third-party image loads.

| Target | Screen | Pattern it follows | Ticket |
|---|---|---|---|
| `library-connectors-gallery` | Organization › Library with **Connectors** tab active first (ahead of Skills and MCP servers): search/category filter, 24 curated connector cards with bundled local SVG logos (Notion and Google Docs/Drive featured at top), plain-English summary, auth badge, Connected count badge, and Connect button; custom MCP servers show local monogram tiles | m8 Library grid | 11 |
| `connect-notion-sheet` | Connect Notion sheet: connection label (supporting multiple per org, e.g. `Notion — Acme`), auth tabs (**Sign in with Notion OAuth** recommending a dedicated Notion service account, **Business/Enterprise MCP token**, **Internal REST token `ntn_...`**), project scope (**All projects** or **Selected projects**), Read-only default switch, and Connect button | m8 Add from source sheet | 11 |
| `connect-google-docs-sheet` | Connect Google Docs sheet: connection label, auth tabs (**Service Account JSON key — recommended** with upload/paste + direct-share email instructions and zero-DWD note; **Google Workspace OAuth** with copyable callback URI, client ID/secret inputs, `Internal` audience guidance, and Testing 7-day expiry notice), project scope, Read-only default switch | m8 Add from source sheet | 11 |
| `connect-generic-oauth-sheet` | Generic gallery Connect sheet (e.g. Sentry / Stripe / Figma): optional region/read-only URL preset, project scope, automatic OAuth sign-in button, and clean inline fallback to "Use your own OAuth client" (with copyable callback URI) or "Use an API token" when DCR is unavailable or refused | m8 Add from source sheet | 11 |
| `connector-detail-scoping` | Installed connector detail page: status badge (`Connected`, `Needs reconnect`, `Tools changed`), workspace/service-account identity, who connected & when, **Project access** (`All projects` vs `Selected projects` checklist matching ADR 0065), profile attachments, Read-only / Write opt-in toggle, granted scopes & OAuth metadata behind Details, Disconnect button | m8 Library item page, m4 Models and keys | 12 |
| `connector-health-and-tools-diff` | Connector attention states: `Needs reconnect` amber banner with one-click Reconnect (including step-up scope union note when `insufficient_scope` occurred) and non-blocking note; `Tools changed` card showing added/removed/changed tool names with Accept / Dismiss and `listed` pause notice | m8 Library item diff | 12 |
| `what-the-agent-got-linked-docs` | "What the agent got" section on a task: Linked documents list showing Notion & Google Docs titles with local mini-logos, `.ostra/docs/<slug>.md` badge, tab indicator (`Tab: API design`), truncation notice if capped, and quiet skip note ("Skipped: no access on this project's connectors") | m9 "What the agent got" | 12 |

---

## 14. Glossary and domain model

Added with this spec, in `GLOSSARY.md`: **Connectors gallery**, **Connector connection**, **Connector project scope**, **OAuth broker**, **Client ID Metadata Document (CIMD)**, **Linked document** and **Tool-list hash**. Ticket 04 adds connector connections, per-project connector scoping, OAuth grants and linked documents to `context/domain-model.md`.
