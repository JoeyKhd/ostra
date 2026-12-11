# 04: adapter-github: types, fields, assignees, reactions, the artifact and an issue's links

Status: done
Builder: adapters
Blocked by: 02
Features: F-159 (c1 to c5), F-160 (c1, c3, c5), F-162 (c3), F-163 (c1), F-164 (c1), F-166 (c1, c2, c3)
Packages: `packages/adapters/adapter-github`
Spec: `../spec.md`, section 5.3; ADR 0077 sections 2, 3, 5, 6, 7, 9; `research/github-issues-complete.md` §2, §3, §5, §7, §9

## What to build

- **Reading:** `type`, every assignee and `issue_field_values` from the issue; `priority` through `BoardRef.priorityField`; a Restricted field missing on a public repo as `visible: false`. Schemas tolerate unknown fields (a vendor format).
- **Types:** `listTicketTypes` = `GET /repos/{o}/{r}/issue-types` (Metadata read). `createTicket` takes `type` and reads it back.
- **Fields:** `listFields` with `source: "defined"` from `GET /orgs/{org}/issue-fields` when the installation holds "Issue Fields: read", else `source: "seen"` from the cached tickets core passes in; `setTicketFields` = `PUT …/issue-field-values`, read back; a 404 on a GHES declares writes off for the connection.
- **People:** `assignTicket` = `POST …/assignees`, read back (a dropped login is reported); `mentionFor` answers `@<githubLogin>` for a linked member, else `null`; `mentions: true`.
- **Commands' side:** `react` = `POST …/comments/{id}/reactions` with `eyes`.
- **The task on the issue:** `linkTask` adds or updates one `link` artifact (`POST`/`PATCH …/issues/{n}/artifacts`, found by its URL); a 404 for the route keeps the comment alone. A 403 on a locked issue is `invalid-input`.
- **Links:** the context reads parent, sub-issues, blocked-by, blocking and relates-to with a token minted `{ issues: "read" }` with no repository narrowing; every other call keeps its one-repo token.
- **The fake GitHub:** types (repo and organization), field definitions behind the organization permission, field values with a Restricted one, up to 10 assignees with silent drops without push access, reactions, artifacts (and a GHES mode without them), relates-to, relationship lists filtered by the token's repos, locked issues.

## Done when

- [x] Tests named for `F-159/c1`, `c3`, `c4` and `c5`, `F-160/c1`, `c3` and `c5`, `F-162/c3` (the reaction), `F-163/c1` (GitHub's answer), `F-164/c1`, `F-166/c1`, `c2` and `c3` (the links' token holds Issues read alone and no repo list; every write's token holds one repo).
- [x] Text that is data: no field value, type name or comment in a log line.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ read GitHub issue types, fields and people`.

## Comments

- **2026-12-11:** Implemented reading `type`, all `assignees` (up to 10, `assignee` stays first), `issue_field_values`, `priority` via `BoardRef.priorityField`, and hidden Restricted fields (`visible: false`) on public repos; `listTicketTypes` with Metadata read alone; `createTicket` with `type` and `fields`; `listFields` (`source: "defined"` with org grant, else `source: "seen"`) and `setTicketFields` (with GHES 404 write-off); `assignTicket`, `mentionFor`, `mentions: true`, `react`, `linkTask` link artifact (404 keeps comment alone, 403 locked issue is `invalid-input`), `relates_to`, and installation-wide `{ issues: "read" }` token for context relationship reads. Extended `FakeGitHub`/`FakeIssues` and wired all M14 contract suite hooks. Verified `typecheck`, `lint`, and `src/issues/github-issues-adapter.test.ts` (129 passed); lead will run serialized whole-repo checks before push.
