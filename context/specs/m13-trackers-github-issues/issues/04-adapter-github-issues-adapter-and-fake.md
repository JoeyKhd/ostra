# 04: adapter-github: the GitHub Issues adapter and the fake GitHub's issues

Status: done
Builder: adapters (the GitHub Issues agent)
Blocked by: 02, 03
Features: F-154, F-077 (sub-issues on GitHub), F-042 (polling)
Packages: `packages/adapters/adapter-github` (`src/issues/`, `fake-github.ts`, the suite's subject)
Spec: `../spec.md`, sections 5.3, 6, 7 and 11; ADR 0076; `research/github-issues.md`

## What to build

Everything in section 5.3's "The GitHub Issues adapter" and "The fake GitHub", in short:

- **`GitHubIssuesAdapter extends TrackerAdapter`** (`name: "github-issues"`), composing the shared App client; every call mints a token for the board's repo with `issues` at the level it needs and `metadata: read`.
- **Boards:** the installation's repositories with issues enabled, keyed by the repo's ID, `owner/repo` as the key, with their visibility; the ID-to-name map re-read on a miss, a 404 or a 301.
- **Statuses:** `open`, every repo label as `label:<name>` (`started`), `closed:completed`, `closed:not_planned`, `closed:duplicate`, in that order.
- **Tickets:** `owner/repo#N` keys, the issue's `id` as the stable ID, pull requests filtered out everywhere (`pull_request`), the label filter applied, `since` asked a second early, oldest change first, paged by `link`; the status from the state, its reason and the board's step labels; labels, first assignee, milestone as `trackerProject`, parent, `author` with `outside` (public repos only, by association).
- **Moves:** one `PATCH` with state, `state_reason` and labels; nothing when already there; `via: []`; a dropped step label is `conflict`.
- **Comments and links:** `comment`, `updateComment` (ostra's own), `linkTask` and `linkPullRequest` through ostra's one comment and its marker; `detectCodeHostIntegration` answers not installed, with its doc comment.
- **Context:** comments with authors and `outside`, parent and children through the sub-issues API, `blocked-by` and `blocks` from dependencies, no attachments, files per `ticketFiles` (`none`).
- **Made and updated:** `createTicket` (with the label filter as a label, and a parent), `updateTicket` (the body; criteria refused), `getUser`; `findUsersByEmail` stays `unsupported`.
- **Webhooks:** `parseWebhook` for `issues`, non-PR `issue_comment` and `sub_issues`, with `byOwnUser` from the bot user or `performed_via_github_app`; `verifyWebhook` refuses (the App's route verifies).
- **The probe:** `probeSubIssues()`, a route 404 declaring `subIssues: false`.
- **The declared capabilities** of section 6.
- **The fake GitHub's issues,** as section 5.3 lists, and the tracker suite's subject running this adapter against it.

## Done when

- [x] Tests named for `F-154/c1`: every request the adapter makes carries a token the fake records as narrowed to that one repo and to `issues` and `metadata`; no token, key or issue text reaches a log line or an error.
- [x] Tests named for `F-154/c3`: `parseWebhook` reads the three events' hints; a PR's comment is `invalid-response`; the bot's own write is `byOwnUser`; `listTickets` pages oldest first from a second before `updatedSince`, skips pull requests and sends `If-None-Match`, and a 304 reads as no change.
- [x] Tests named for `F-154/c4`: the five kinds of status; a move to each in one `PATCH`; already there writes nothing; a dropped label is `conflict`; the label filter narrows `listTickets` and `getTicket`.
- [x] Tests named for `F-154/c5`: keys and stable IDs; a key of another repo is `not-found`; a pull request is never a ticket; a transferred issue's 301 is `not-found` for the board.
- [x] Tests named for `F-154/c6`: an issue's body, comments, labels, first assignee, milestone, parent, sub-issues and dependencies read; priority null; `findUsersByEmail` and `attachFile` `unsupported`; a GHES whose sub-issues route answers 404 declares `subIssues: false`.
- [x] Tests named for `F-154/c7`: ostra's comment is made once and edited in place, naming the task and each PR once; a person's comment that copies the marker isn't ostra's.
- [x] Tests named for `F-154/c8`: `outside` is `false` on private and internal repos and, on a public one, `true` for `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, `NONE` and `MANNEQUIN`.
- [x] Tests named for `F-154/c9`: the tracker contract suite passes for `GitHubIssuesAdapter` against the fake GitHub with the declared capabilities.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add the GitHub Issues tracker adapter` (the fake may land first, as `✅ fake GitHub's issues`).

## Comments

- The live details of section 11 (a 304's cost, labels kept, the keyword close) are confirmed at the launch gate's live demo; this ticket records what it assumes in `packages/adapters/adapter-github/README.md`, under "What waits for a real account".
- 2026-12-09, adapters: built as `✨ add the GitHub Issues tracker adapter`. The adapter is `src/issues/github-issues-adapter.ts`, with pure parts beside it (`schemas.ts`, `statuses.ts`, `links-comment.ts`, `webhooks.ts`) and the fake's issues in `src/issues/fake-issues.ts`; tests in `src/issues/github-issues-adapter.test.ts` (the contract suite as `F-154/c9`, and fourteen named tests for c1 to c9). Readings:
  - **The marker** is `<!-- ostra:ticket <issue ID> -->`, not section 5.3's `<taskId>`: `linkPullRequest` isn't given the task, and the issue's ID names the one comment as well.
  - **ETags** travel as two additive SDK fields, `TicketQuery.validators` and `TicketPage.validators` (the request's path and query to its `ETag`), so core keeps them in `Board.pollValidators` (ticket 08) and the adapter holds no state between polls.
  - **Tokens:** a call on a board mints for that repo with `issues` and `metadata`; listing the installation's repos and reading a user mint installation-wide with `metadata: read` alone. A mint GitHub refuses for a permission the installation never granted (its 422) is `forbidden` naming the Issues permission, as a 403 naming it is; `isIssuesAccessLost` tells core which (ticket 08).
  - **Rate limits** are answered at once (`retryAfterMs` from `retry-after`, else the reset, else 60 s), never slept through, through the shared client's new `rateLimits: "return"`; a write is never retried.
  - **The suite's step-label case** read its ticket through the label-filtered board, which the seeded tickets don't carry; it now reads through a board with the step labels alone (`tracker-label-cases.ts`).
  - **Finding by ID** with a cold cache reads the repo's list (up to ten pages), so core passes the key where it has it.
  - `probeSubIssues()` answers `true` when the repo has no issue to probe, so a fresh repo isn't declared without them.
