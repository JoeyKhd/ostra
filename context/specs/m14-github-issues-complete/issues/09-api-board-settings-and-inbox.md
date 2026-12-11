# 09: API: a board's settings, the parser, lists, the Inbox's payloads

Status: done
Builder: api
Blocked by: 07
Features: F-158 (c1), F-159 (c3), F-161 (c3), F-164 (c2), F-165 (c3)
Packages: `packages/api`
Spec: `../spec.md`, section 5.6

## What to build

- `boards.attachable` with each repo's `statuses`; `boards.mapping` saving section 5.5's settings, each checked against what the board's tracker lists (`unknown-priority-field`, `unknown-type`, `project-unavailable`); `boards.parseGitHubSearch`; `boards.fields`, `boards.types`, `boards.projectFields`.
- The Inbox's and a ticket's payloads with `type`, `priority`, `assignees`, the board's picked `fields`, `projectFields` and a statuses board's GitHub status; `inbox.list({ assignedToMe })` matched by the member's linked accounts.
- The connection's walk: `issue-fields-read` and `organization-projects-read` as optional grants, named when a board's settings need them.
- Automations' procedures with the grown conditions.
- No token, key or field definition beyond names and options in any output; a member reads what an admin reads except the walk's links.

## Done when

- [x] Tests named for `F-158/c1` (the attachable repos' `statuses`), `F-159/c3` (fields seen, then defined after the grant), `F-161/c3` (the parser through the API), `F-164/c2` and `F-165/c3` (the read grant, a personal account refused).
- [ ] Committed as `✨ expose GitHub board settings and fields`.

## Comments

- Built in `packages/api` (plus web test fixture updates for `@ostra/web typecheck` and isolation rows in `every-record.test.ts`): `boards.attachable` `statuses` probe, `boards.saveMapping` validation (`unknown-priority-field`, `unknown-type`, `project-unavailable`, `unknown-project-field`, `unsupported-filter`), `boards.parseGitHubSearch`, `boards.fields`, `boards.types`, `boards.projectFields`, `boards.get` planning statuses + optional grants + M14 capabilities, `inbox.list` / `inbox.get` payloads (`type`, `priority`, `assignees`, picked `fields`, `allFields`, `projectFields`, `board.statusSource`) and `assignedToMe` across GitHub, Linear and Jira, `trackers.get` optional walk grants (`issue-fields-read`, `organization-projects-read`), and keyed tests in `packages/api/src/routers/github-issues-complete.test.ts`. Ready for lead rebase and commit.
