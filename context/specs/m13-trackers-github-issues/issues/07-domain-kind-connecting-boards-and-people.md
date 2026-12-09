# 07: Domain: the kind, connecting, a repo's board, people

Status: ready-for-agent
Builder: core
Blocked by: 01, 02, 05
Features: F-154, F-152, F-007, F-040, F-011, F-106
Packages: `packages/domain`, `context/domain-model.md`
Spec: `../spec.md`, section 5.4; ADR 0076, sections 1 to 5

## What to build

Everything in section 5.4, in short:

- **The kind:** `github_issues` in `trackerKinds`, its name, the `TrackerConnection` arm with `access` and `missing`, its capabilities injected.
- **Connecting:** `listConnectableInstallations`, `connectGitHubIssues` (one per account, `site-taken` naming the holder; active with Issues write, else pending; resume in the same transaction), `recheckGitHubIssuesAccess`, `applyInstallationEvent` (`new_permissions_accepted`, `deleted`, `suspend`, `unsuspend`), `failGitHubIssuesConnection`; Rename and Disconnect through m11's; audited. The port `GitHubIssuesAccessKit` and its fake in `domain/testing/`.
- **A repo's board:** `boardMappingSchema`'s optional `labelFilter`, `commentsFromAnyone` and `project` (the shape only; ticket 11 uses it); `boardRefOf` with `labelFilter` and `stepLabels`; the draft for a GitHub board (step labels only when the repo has matching ones; done `closed:completed`; `doneBy: "ostra"`); `createStepLabels`.
- **The key's branch form:** `ticketKeyBranchForm`, used by `ticketBranchNameFor`; Linear's and Jira's branches unchanged.
- **People:** `isOutsideAuthor`; the automation filter's `authors` (`with-access` by default on a GitHub board); an automation's start from an outside author with `anyone` as an outside task (Needs approval while the project's switch is on, `poolOnly` always); the context's comment filter and its count.
- **The isolation test's second organization** gains a GitHub Issues connection, its board and a cached ticket.
- **`domain-model.md`:** the connection's arm and a repo board's statuses.

## Done when

- [ ] Tests named for `F-154/c1`: connecting from a linked installation stores no secret; a second connection to the same account is refused naming the first; an installation of another organization's App is never listed.
- [ ] Tests named for `F-154/c2`: active with Issues write; pending with what's missing otherwise; `new_permissions_accepted` and a passing re-check activate it; `deleted`, `suspend` and a lost permission fail it and pause its boards; `unsuspend` restores it; a reconnect of the same account resumes its paused boards.
- [ ] Tests named for `F-154/c4`: the draft for a repo with and without step-like labels; `boardRefOf`'s filter and step labels in step order; an older mapping parses.
- [ ] Tests named for `F-154/c5`: `ticketKeyBranchForm("acme/calculator#42")` is `acme-calculator-42`; `OST-12` and `CALC-170` branches are unchanged.
- [ ] Tests named for `F-154/c8`: the people cases of section 8; an automation with `with-access` skips an outside author's ticket and with `anyone` makes it an outside task that waits for approval and is pool-only; comments by outside authors are left out with their count, and kept with `commentsFromAnyone`.
- [ ] The isolation test passes with the new rows.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ connect GitHub Issues in the domain`.

## Comments
