# 01: DB: the GitHub Issues migration

Status: ready-for-agent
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

- [ ] The migration's test runs it over a milestone 11 database with Linear, Jira and GitHub connections, boards and cached tickets: every row reads back unchanged, the new enum values insert, the new columns start null, and `connection_one_site_per_organization` refuses a second `github_issues` row for one account while the first isn't revoked (`F-154/c1`).
- [ ] The isolation test passes, and the allowlist needs no new entry.
- [ ] `pnpm db:migrate` on a copy of the previous migration set is clean.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add the GitHub Issues columns`.

## Comments
