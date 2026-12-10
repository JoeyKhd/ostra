# 06: Core: OAuth broker, callback exchange, distributed refresh lock and revocation

Status: ready-for-agent
Builder: core
Blocked by: 01, 03, 04
Features: F-174 (c1, c3, c4, c5, c6, c7, c8), F-175 (c3), F-176 (c1, c3), F-177 (c1, c5), F-179 (c1, c4)
Packages: `apps/core`, `packages/domain`
Spec: `../spec.md`, section 5.6; ADR 0079

## What to build

Core OAuth 2.1 broker service (`apps/core/src/connectors/oauth-broker.ts`):

- **Discovery & `mcp-test-call.ts` update:** Update `packages/domain/src/library/mcp-test-call.ts` so probing an MCP remote checks RFC 9728 `/.well-known/oauth-protected-resource` even when unauthenticated `tools/list` returns HTTP `200` (fixing Google `*mcp.googleapis.com` detection, `gallery §1`).
- **Start OAuth flow:** Runs RFC 9728 + RFC 8414 §3.1 / OIDC discovery, checks `S256` PKCE, selects registration in Q402 priority order (persisting DCR `{ client_id, clientSecretRef }` per `(organizationId, issuer)` in `OAuthClientRegistration`), creates a 10-minute single-use `OAuthAttempt` (storing `code_verifier` in `SecretStoreAdapter`), and returns `{ authorizeUrl }` or `{ needsManualCredentials: true, callbackUrl, issuer }`.
- **Complete callback:** Validates admin session/org, unexpired unconsumed `OAuthAttempt`, exact RFC 9207 `iss`, exchanges code with `code_verifier` and RFC 8707 `resource`, stores `access_token` and `refresh_token` solely in `SecretStoreAdapter`, runs `tools/list` to compute initial `toolListHash` and workspace identity (e.g. Notion exchange fields / `notion-get-self`), marks the item `active`, and writes IDs-only audit entry `library.connector_oauth_granted`.
- **Serialized distributed refresh lock:** `getValidAccessToken(itemId)` checks `expiresAt` (< 5 min proactive threshold or forced on 401), acquires a Postgres row lock (`SELECT ... FOR UPDATE` on `OAuthGrant`), re-checks whether another replica already refreshed, calls `token_endpoint`, persists the rotated `refresh_token` and new `access_token` in `SecretStoreAdapter` + DB **atomically before unlocking** (satisfying Notion's 1-step window, `docs §2.2`), and on `invalid_grant` clears stored token refs (never retry-looping), sets `healthState: "needs_reauth"`, raises an `organization_admins` needs-you item, and audits `library.connector_refresh_failed`.
- **Client credentials & Google Service Account token mint:** Supports non-interactive `client_credentials` grants (`F-174/c8`) and on-demand RS256 JWT minting for Google Service Account JSON keys stored in `SecretStoreAdapter` (`F-177/c1`).
- **Runner MCP refresh endpoint:** Wire `POST /runner/v1/tasks/:taskId/mcp/:name/refresh` in `apps/core/src/dispatch/endpoints.ts`: verifies task token, lease epoch, and **ADR 0065 project scope** (`connectorAllowedInProject`), refusing disallowed requests with `403 connector-not-allowed` and an audit entry (`library.connector_credentials_refused`), otherwise returning refreshed `{ headers, plainHeaders?, expiresAt? }`.
- **Revocation on disconnect:** Best-effort RFC 7009 `POST` to `revocation_endpoint` (`refresh_token` then `access_token`) when advertised, followed by deleting all `SecretRef`s and auditing `library.connector_disconnected`.

## Done when

- [ ] Concurrency test (`F-174/c5`) launches two simultaneous refreshes on a 1-step rotating fake Notion grant and proves exactly one token call runs and the grant is never revoked.
- [ ] Tests named `F-174/c1`, `F-174/c3`, `F-174/c4`, `F-174/c7`, `F-174/c8`, `F-175/c3`, `F-176/c1`, `F-176/c3`, `F-177/c1`, `F-177/c5`, `F-179/c1`, `F-179/c4` pass against the fakes and real Postgres.
- [ ] Log-capture test confirms zero tokens, verifiers, or client secrets appear in logs or audit rows.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add core MCP OAuth broker and distributed refresh lock`.

## Comments
