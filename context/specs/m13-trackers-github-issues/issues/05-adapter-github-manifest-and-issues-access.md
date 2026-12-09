# 05: adapter-github: the manifest, and an installation's Issues access

Status: ready-for-agent
Builder: adapters
Blocked by: 03
Features: F-154 (c2)
Packages: `packages/adapters/adapter-github` (`manifest.ts`, `github-adapter.ts`, `fake-github.ts`)
Spec: `../spec.md`, section 5.3; ADR 0076, section 1; `research/github-issues.md` §2

## What to build

- `appPermissions.issues` becomes `"write"`; `appEvents` gains `"issues"` and `"sub_issues"`. The comment above them says why (F-154) and that an existing App gains them only through its settings and the owner's approval.
- `readInstallationAccess(app, installationId)`: `GET /app/installations/{id}` with the App's JWT → `{ permissions, events, account: { id, login, kind }, suspended }`, Zod-checked, tolerant of unknown fields.
- `missingIssuesAccess(installation, app)`: the pure answer `readonly ("issues-write" | "issues-event" | "sub-issues-event")[]` from the installation's permissions and the App's events.
- The fake GitHub: an installation's permissions and events, a switch that requests and then grants Issues write (sending `installation.new_permissions_accepted`), removal and suspension (sending `installation.deleted` and `suspend`).
- The manifest's test asserts the new permission and events, and GitHub's manifest form still takes it (the fake's manifest check).

## Done when

- [ ] Tests named for `F-154/c2`: a fresh manifest asks for Issues write and the two events; the read-back answers an installation's permissions and events; `missingIssuesAccess` answers each of the three gaps and none when all are there; a suspended installation reads as suspended.
- [ ] The code host's tests pass unchanged; `appHealth` still warns only about the review loop's events.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ ask the GitHub App for Issues write`.

## Comments
