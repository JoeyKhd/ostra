# 07: Domain: the kind, connecting, a repo's board, people

Status: done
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

- [x] Tests named for `F-154/c1`: connecting from a linked installation stores no secret; a second connection to the same account is refused naming the first; an installation of another organization's App is never listed.
- [x] Tests named for `F-154/c2`: active with Issues write; pending with what's missing otherwise; `new_permissions_accepted` and a passing re-check activate it; `deleted`, `suspend` and a lost permission fail it and pause its boards; `unsuspend` restores it; a reconnect of the same account resumes its paused boards.
- [x] Tests named for `F-154/c4`: the draft for a repo with and without step-like labels; `boardRefOf`'s filter and step labels in step order; an older mapping parses.
- [x] Tests named for `F-154/c5`: `ticketKeyBranchForm("acme/calculator#42")` is `acme-calculator-42`; `OST-12` and `CALC-170` branches are unchanged.
- [x] Tests named for `F-154/c8`: the people cases of section 8; an automation with `with-access` skips an outside author's ticket and with `anyone` makes it an outside task that waits for approval and is pool-only; comments by outside authors are left out with their count, and kept with `commentsFromAnyone`.
- [x] The isolation test passes with the new rows.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ connect GitHub Issues in the domain`.

## Comments

- 2026-12-09, core: built as `✨ connect GitHub Issues in the domain`. Connecting is `src/use-cases/github-issues-connection.ts` (with the port `GitHubIssuesAccessKit`; its fake is `src/testing/github-issues-access.ts`), a repo board's ref `src/tickets/board-ref.ts`, people `src/tickets/authors.ts` and `src/tickets/context-comments.ts`; tests in `src/milestone-13-github-issues.test.ts` (c1, c2 twice, c4 twice, c5, c8).
  - **`connectGitHubIssues` takes the installation's ostra ID** (`CodeHostInstallation.id`, a UUID), not GitHub's: the row and the org are checked by it. The connection's `appId` is GitHub's installation ID, given back as `revoked:<id>` on Disconnect.
  - **`startTrackerConnection` takes Linear and Jira only** (`startableTrackerKinds`): GitHub Issues starts from a chosen installation, never empty and pending. `trackers.create` takes the same two until ticket 09 adds GitHub's input.
  - **A suspended installation fails the connection** with its own reason, `installation-suspended`, beside section 5.4's `issues-access-lost` and `installation-removed`: the page tells the two apart. The read gives `suspended: boolean`, not the ADR's `suspendedAt`.
  - **New audit actions:** `tracker.access-granted` and `tracker.access-lost` (the connection's), `tracker.step-labels-created` (the project's).
  - **The adapter-sdk gains `createLabels`** on `TrackerAdapter` (base: `unsupported`), which `GitHubIssuesAdapter` implements and `createStepLabels` calls: a 422 for a label the repo already has keeps it.
  - **An outside task from an automation** is proven here through the dry run and `startRuleFor` (`{ outside: true, needsApproval, poolOnly: true }`); the start itself waits on core's (ticket 08) and the scripted run (ticket 15).
  - **The callers compile with the kind:** the API's tracker directory builds a `GitHubIssuesAdapter` from the installation's App key (`makeGitHubIssues`, wired in `runtime.ts`; `@ostra/adapter-github` moves to the API's dependencies), `trackers.get` has its arm (`missing` for admins only), and core declares its capabilities. The panel got only the plumbing a new kind needs to compile: `TrackerMark` draws the panel's `GitHubMark` path (the m13 targets' "The mark"), the words name it, the picker keeps Linear and Jira (`PickerKind`) and the automation form leaves `authors` unset: ticket 10's screens are untouched.
