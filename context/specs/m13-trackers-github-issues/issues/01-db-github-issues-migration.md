# 01: DB: the GitHub Issues migration

Status: done
Builder: core
Blocked by: none
Features: F-154
Packages: `packages/db`
Spec: `../spec.md`, section 5.1; ADR 0076, section 8

## What to build

One migration after the latest on `main`, `<timestamp>_github_issues`, and the Prisma schema beside it:

- `ConnectionKind` + `github_issues`; `ConnectionCredential` + `github_installation`.
- `Connection.codeHostInstallationId` (String, null), a composite foreign key with `organizationId` to `CodeHostInstallation`, `onDelete: Restrict`, with its doc comment (the installation a GitHub Issues connection reads through).
- `Board.pollValidators` (Json, null): the last poll's validators per request (GitHub's ETags), no content and no token.
- `Ticket.authorExternalId`, `Ticket.authorName` (String, null) and `Ticket.authorOutside` (Boolean, null).
- The doc comments on `Connection`'s existing columns gain how a `github_issues` row uses them (section 5.1's table).

Nothing is copied, rewritten or dropped.

## Done when

- [x] The migration's test runs it over a milestone 11 database with Linear, Jira and GitHub connections, boards and cached tickets: every row reads back unchanged, the new enum values insert, the new columns start null, and `connection_one_site_per_organization` refuses a second `github_issues` row for one account while the first isn't revoked (`F-154/c1`).
- [x] The isolation test passes, and the allowlist needs no new entry.
- [x] `pnpm db:migrate` on a copy of the previous migration set is clean.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add the GitHub Issues columns`.

## Comments

- 2026-12-09, core: built as `✨ add the GitHub Issues columns`. Migration `20261209310000_github_issues`; tests in `packages/db/src/schema-m13.test.ts` (`F-154/c1` three times, and the schema-matches-migrations diff, which applies every migration to an empty database: the `pnpm db:migrate` check). Readings:
  - **The installation's key:** `CodeHostInstallation` gains `@@unique([id, organizationId])`, the target of the connection's composite foreign key, so a connection can't name another organization's installation. Two relations now join `Connection` and `CodeHostInstallation`, so both are named (`AppInstallations`, the existing one, which changes no SQL; `IssuesInstallation`, the new one).
  - **One per account:** `connection_one_site_per_organization` already covers `github_issues` (its `WHERE` leaves out only `github`), so no index changes; the test shows a second row for one account refused while the first is pending or failed, and allowed once it's revoked.
  - **The exhaustive `switch`es over `ConnectionKind`** that grew a case: the domain's `isTrackerKind` (`false` until ticket 07) and the connection view (`null`), core's `buildTracker` (`null` until ticket 08) and the webhook handler's kind (the App's handler: a GitHub Issues delivery comes on the App's connection), and the API's paused-board words.
