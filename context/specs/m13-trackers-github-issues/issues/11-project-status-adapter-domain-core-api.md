# 11: An organization's Project Status: adapter, domain, core and API

Status: done
Builder: adapters, then core and api
Blocked by: 04, 07, 08, 09
Features: F-154 (c11)
Packages: `packages/adapters/adapter-github`, `packages/domain`, `apps/core`, `packages/api`
Spec: `../spec.md`, sections 1 and 5; ADR 0076, section 3; `research/github-issues.md` §11; Q367

## What to build

A repo board on an **organization's** installation may also move one of that organization's GitHub Projects:

- **Adapter:** `listProjects(org)` (`GET /orgs/{org}/projectsV2`), `listProjectFields(org, number)` (the single-select fields and their options), and `setProjectStatus(org, number, issue, fieldId, optionId)`: finds the issue's item (`GET …/items`), adds it when missing (`POST …/items`), then `PATCH …/items/{item_id}` with the option. Tokens add `organization_projects: write` only for these calls. A capability-like answer `projectsAvailable` from the probe: `false` on a personal account's installation, on a GHES without the Projects REST API, or without the permission.
- **The fake GitHub:** org projects, fields, options, items, and the permission.
- **Domain:** the mapping's `project` (number, node ID, Status field, an option per step), validated against the fields read; the walk gains `organization-projects` as a missing grant when a project is chosen without it; a personal account's board can't take one.
- **Core:** after each move on a board with a project, the item's Status is set; a failure is a retried job and a needs-you item, never a failed move.
- **API:** `boards.projects` (the organization's projects and their single-select fields), `boards.mapping` with `project`.

## Done when

- [x] Tests named for `F-154/c11`: a move on a board with a project sets the item's Status to the step's option, adding the item first when it's missing; the token for it is the only one with `organization_projects`; a personal account's board is refused a project; without the permission the board says what to grant, and moves still work.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ move a GitHub Project's Status`.

## Comments

- 2026-12-10, adapters, core and api: built as `✨ move a GitHub Project's Status`. Tests: `adapter-github`'s `github-issues-adapter.test.ts` (`F-154/c11` three times: the listing, the item added then found past the first page with the only tokens holding `organization_projects`, and a personal account's board, a missing permission with the move still working, and a GHES without the API); core's `github-issues.test.ts` (`F-154/c11`: a move through ticket sync and `tracker.project-status`, the item added then moved, then the permission taken back); the API's `github-issues.test.ts` (`F-154/c11`: `boards.projects`, the checked mapping, the board's grant and the walk, a personal account's board refused). Readings:
  - **The SDK:** `listProjects(board)`, `listProjectFields(board, number)` and `setProjectStatus(board, ref, { projectNumber, statusFieldId, optionId })` are `TrackerAdapter` methods that answer `unsupported` until an adapter has them, as `createLabels` does, so Linear and Jira declare nothing new. They take the board, not the organization: the adapter reads the repo's owner and its kind from the installation's repos (`owner.type`), so a personal account's board is `unsupported` before any request.
  - **Tokens:** a Project call mints an installation token with `organization_projects` alone (read to list, write to set), on no repo: the only calls that hold it. A 403 for it is `forbidden` naming the Projects permission (`isProjectsAccessLost`); a 404 on the listing is `unsupported` (a GHES before 3.20). Items page by GitHub's `after` cursor.
  - **No probe:** `projectsAvailable` is answered per board by `boards.projects` (`availability`: `available`, `not-github`, `personal-account`, `needs-permission`, `no-projects-api`) instead of a probe stored on the connection: the listing is the probe, and it needs the permission to answer anyway. `Connection.accessCheck.projectsRest` stays `null`.
  - **The grant:** `githubIssuesAccessGaps` gains `organization-projects`. The connection's walk names it while any of its boards has a Project and the installation's last-read permissions lack `organization_projects: write`; the board's view says it (`projectGrant`). It never makes the connection pending: moves go on, without the Status.
  - **The mapping:** `saveBoardMapping` checks a Project against what the board's own tracker lists (the project by number and node ID, the field among its single selects, each step's option), refusing `project-unavailable` (PRECONDITION_FAILED) or `unknown-project-field` (BAD_REQUEST). `boards.saveMapping` is `boards.mapping`.
  - **Core:** ticket sync sends `tracker.project-status` (a new job, keyed by the move's write) in the transaction that settles a move, when the board has a Project and the step has an option ("Mark ready" has none). It retries what another attempt may fix (6 retries, up to 15 minutes apart). A failure that won't pass, and the last retry, are audited `tracker.project-status-failed` (a new action, IDs and the error's code) and emit the connection's change; a refused permission also drops `organization_projects` from the connection's last-read permissions, so the board says what to grant until a read finds it again.
  - **Not a needs-you item:** a `NeedsYouItem` needs a task and would hold it, so, as milestone 11 decided for a token's date (Q354), the admins read the failure on the connection (its walk and the board's grant line) and in the audit log, not in Needs you.
