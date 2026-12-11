# 01: DB: connectors, OAuth grants, client registrations and project scoping

Status: done
Builder: core
Blocked by: none
Features: F-173 (c3, c4), F-174 (c3, c4), F-175 (c1), F-178 (c3), F-179 (c1, c3)
Packages: `packages/db`
Spec: `../spec.md`, section 5.1; ADR 0079

## What to build

One additive Prisma migration after the latest on `main`, `<timestamp>_connectors_oauth_and_docs`:

- **Enums:** add `gallery` to `LibraryItemSourceKind`; add `linked_doc` to `MessageFileOrigin`; add `ConnectorProjectScope` (`all`, `selected`) and `ConnectorHealthState` (`active`, `needs_reauth`, `tools_changed`, `disconnected`).
- **Additive columns on `LibraryItem`:** `gallerySlug` (`String?`), `projectScope` (`ConnectorProjectScope`, default `all`), `healthState` (`ConnectorHealthState`, default `active`), `writeEnabled` (`Boolean`, default `false`), `externalIdentity` (`Json?`), `toolListHash` (`String?`), `pendingToolNames` (`Json?`), `pendingToolListHash` (`String?`), `lastHealthCheckAt` (`DateTime?`), `lastErrorCode` (`String?`).
- **Additive columns on `MessageFile`:** `sourceConnectorId` (`String?`, composite FK to `LibraryItem` with `onDelete: SetNull`), `docUrlHash` (`String?`), `docTitle` (`String?`), `docTruncated` (`Boolean`, default `false`).
- **New tables** (every one carrying `organizationId` and composite FKs per ADR 0026):
  - `LibraryItemProject` (`organizationId`, `itemId`, `projectId`, `addedByMemberId`, `createdAt`; `@@id([itemId, projectId])`);
  - `OAuthClientRegistration` (`id`, `organizationId`, `issuer`, `clientId`, `clientSecretRef`, `registrationMode`, `applicationType`, `registeredAt`; `@@unique([organizationId, issuer, registrationMode])`);
  - `OAuthGrant` (`id`, `organizationId`, `itemId` `@unique`, `issuer`, `resource`, `authorizationEndpoint`, `tokenEndpoint`, `revocationEndpoint`, `clientRegistrationId`, `accessTokenSecretRef`, `refreshTokenSecretRef`, `scopesGranted`, `scopesNeeded`, `expiresAt`, `refreshLockUntil`, `authorizedByMemberId`, `authorizedAt`, `lastRefreshedAt`);
  - `OAuthAttempt` (`id`, `organizationId`, `itemId`, `memberId`, `stateHash` `@unique`, `codeVerifierSecretRef`, `issuer`, `resource`, `redirectUri`, `scopesRequested`, `pendingConfig`, `expiresAt`, `consumedAt`).

No existing row is rewritten, and no column is dropped or renamed. Commit the generated Prisma client.

## Done when

- [x] Migration test runs over a pre-m16 database containing existing `LibraryItem` and `MessageFile` rows: every existing row reads back unchanged (`projectScope: all`, `healthState: active`, `writeEnabled: false`) and multiple named gallery items of the same `gallerySlug` insert cleanly (`F-173/c3`, `F-173/c4`, `F-175/c1`).
- [x] Multi-org isolation test inserts `LibraryItemProject`, `OAuthClientRegistration`, `OAuthGrant`, and `OAuthAttempt` rows in a second organization and verifies composite FKs prevent cross-organization references and rows remain invisible to the first organization.
- [x] Zero plaintext token or secret columns exist anywhere in the new models (only `SecretRef` string columns).
- [x] Targeted checks (`@ostra/db`, `@ostra/api`, `@ostra/core`) pass (whole-repo CI runs on push).
- [ ] Committed as `✨ add connector, OAuth and project-scope tables`.

## Comments

- 2026-12-11: Implemented additive migration `20261211300000_connectors_and_oauth`, updated `schema.prisma` (added `gallery` to `LibraryItemSourceKind`, `linked_doc` to `MessageFileOrigin`, new enums `ConnectorProjectScope`, `ConnectorHealthState`, `OAuthClientRegistrationMode`, `OAuthApplicationType`; additive columns on `LibraryItem` and `MessageFile` with column-specific `ON DELETE SET NULL ("sourceConnectorId")` composite FK; added `LibraryItemProject`, `OAuthClientRegistration`, `OAuthGrant`, `OAuthAttempt`), regenerated Prisma client, exported new types in `packages/db/src/index.ts`, registered all 4 models in `isolation-models.ts` and `every-record.test.ts`, mapped `linked_doc` exhaustively in `packages/api/src/routers/task-files.ts`, and added `packages/db/src/schema-m16.test.ts`.
  - Verified with `packages/db/src/schema-m16.test.ts` (`F-173/c3`, `F-173/c4`, `F-174/c3`, `F-174/c4`, `F-175/c1`, `F-178/c3`, `F-179/c1`, `F-179/c3`), `packages/db/src/isolation-models.test.ts`, `packages/db/src/project-scope.test.ts`, `packages/db/src/schema-m13.test.ts`, and `packages/api/src/isolation/every-record.test.ts`.
