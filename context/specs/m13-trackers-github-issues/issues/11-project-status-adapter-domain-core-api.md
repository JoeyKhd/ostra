# 11: An organization's Project Status: adapter, domain, core and API

Status: ready-for-agent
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

- [ ] Tests named for `F-154/c11`: a move on a board with a project sets the item's Status to the step's option, adding the item first when it's missing; the token for it is the only one with `organization_projects`; a personal account's board is refused a project; without the permission the board says what to grant, and moves still work.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ move a GitHub Project's Status`.

## Comments
