# 05: adapter-github: the manifest, and an installation's Issues access

Status: done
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

- [x] Tests named for `F-154/c2`: a fresh manifest asks for Issues write and the two events; the read-back answers an installation's permissions and events; `missingIssuesAccess` answers each of the three gaps and none when all are there; a suspended installation reads as suspended.
- [x] The code host's tests pass unchanged; `appHealth` still warns only about the review loop's events.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ ask the GitHub App for Issues write`.

## Comments

- 2026-12-09, adapters: built as `✨ ask the GitHub App for Issues write`. `readInstallationAccess` is a `GitHubAdapter` method (the App's JWT, under the App's budget) answering `{ installationId, permissions, events, account: { id, login, kind }, suspended }`; `missingIssuesAccess` and the types are in `manifest.ts`, exported from the package. The fake GitHub keeps what each installation was granted (Issues read, as an App made before milestone 13, unless started with `issuesWrite`), answers `GET /app/installations/{id}`, refuses a token beyond the grant (422, as GitHub) or for a suspended installation (403), and has `requestIssuesWrite`, `approvePermissions` (the `new_permissions_accepted` body), `revokeIssuesWrite`, `suspendInstallation` and `uninstall`. "GitHub's manifest form still takes it": the fake had no such check, so it gains `manifestRefusal`, GitHub's two documented refusals (a permission it doesn't list, as `email_addresses` was; an event without its permission). Tests in `src/installation-access.test.ts` (`F-154/c2` five times, the last for `appHealth`); the F-006 manifest test now reads `issues: write`. `appEvents` grew, so the panel's events-to-tick list (`apps/web/e2e/28-github-events.spec.ts`'s `ALL_EVENTS`) gains the two.
