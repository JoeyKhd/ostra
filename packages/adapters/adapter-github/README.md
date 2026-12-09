# @ostra/adapter-github

GitHub, through the organization's own GitHub App: the code host (`GitHubAdapter`) and, from milestone 13, the GitHub Issues tracker (`GitHubIssuesAdapter`, F-154, ADR 0076). Octokit and its App auth, no other dependency. Apache-2.0.

- **The App's client** (`github-client.ts`, ADR 0076 section 7) is composed by both adapters, never inherited (ADR 0025): the App's JWT, its installations, tokens minted for one repo and the permissions a call needs (ADR 0030) and cached until five minutes before they expire, GitHub's rate headers recorded under one budget per installation (`inst:<appId>:<installationId>`), so the code host and the tracker hold each other back, and the error mapping, which never quotes GitHub, a token or the key.
- **The manifest** (`manifest.ts`) asks for Issues write and the `issues` and `sub_issues` events (milestone 13). `readInstallationAccess` reads what an installation's owner approved, and `missingIssuesAccess` says what GitHub Issues still lacks.
- **The fake GitHub** (`createFakeGitHub`, in `./testing`) is one in-process HTTP server that answers GitHub's paths and JSON, for this package's tests and for core's, the API's and the browser specs'. Its issues are in `src/issues/fake-issues.ts`.

## GitHub Issues

`GitHubIssuesAdapter` extends `TrackerAdapter` (`name: "github-issues"`) and passes the tracker contract suite on the fake GitHub. It's built from the App's credentials and an installation ID, with the App's bot user ID (whose writes are ostra's) and the sub-issues probe's answer; the API URL is the code host's (`OSTRA_GITHUB_API_URL` for a GitHub Enterprise Server).

- **Tokens:** every call on a board takes a token for that one repo with `issues` at the level it needs and `metadata: read`. Listing the installation's repos and reading a user by ID take a token with `metadata: read` alone. A 403 for a missing permission, or a token the installation never granted, is `forbidden` naming the Issues permission (`isIssuesAccessLost`).
- **Boards** are the installation's repos with issues turned on, keyed by the repo's ID, with `owner/repo` as the key and their visibility. The ID-to-name list is read again on a miss or a not-found.
- **Statuses:** `open`; each repo label as `label:<name>` (started); `closed:completed`, `closed:not_planned` and `closed:duplicate`. An open issue's status is the last of the board's step labels it carries, in step order. A move is one `PATCH` of the state, its reason and the labels (the step labels cleared, the target's added), nothing when the issue is there already, and `via: []`. The labels are read back from the answer: one GitHub dropped is `conflict`.
- **Tickets:** keys `owner/repo#N`, the issue's `id` as the stable ID, found where it was last seen or in the repo's list. A key of another repo, a pull request, an issue without the board's label filter, and one transferred away (its old address answers `301`) are `not-found`. `listTickets` asks `state=all&sort=updated&direction=asc` from a second before `updatedSince` (GitHub's `since` is strictly after), with the label filter, pages by `link`, sends the request's last `ETag` from `TicketQuery.validators` and answers a `304` as a page with nothing in it.
- **Context:** the body, comments with each author's `outside` (true only on a public repo, for an association other than `OWNER`, `MEMBER` or `COLLABORATOR`), labels, the first assignee, the milestone as `trackerProject`, the parent and sub-issues (`…/parent`, `…/sub_issues`), and `blocked-by` and `blocks` from the dependencies. Priority is `null`, there are no attachments, and no files while `ticketFiles` is `none` (ticket 06's spike, then ticket 13).
- **Writes:** `comment`, and `updateComment` of ostra's own comment only (by the App's bot or through the App: a person who copies the marker doesn't make a comment ostra's). `linkTask` and `linkPullRequest` keep one comment of ostra's, marked `<!-- ostra:ticket <issue ID> -->`, that names the task and each PR once. `createTicket` puts the board's label filter on the issue and, with a parent, adds it as a sub-issue; `updateTicket` writes the body, and criteria are `invalid-input`.
- **Webhooks:** the code host's route verifies the App's deliveries, so `verifyWebhook` refuses every one. `parseWebhook` reads `issues`, `issue_comment` (not on a PR) and `sub_issues` into a hint, ostra's own when the sender is the App's bot or the write went through the App.
- **Rate limits:** a 403 or 429 limit is answered at once as `rate-limited`, with `retry-after`, else `x-ratelimit-reset`, else a minute; a write is never tried twice.
- **GHES:** `probeSubIssues()` asks an issue's `…/sub_issues`; a 404 there declares `subIssues: false` for the connection.

## What waits for a real account

The fake answers as GitHub's documentation says (`context/research/github-issues.md`). These are assumed until the launch gate's live demo, on the test App once it holds Issues write (ticket 16), confirms them (spec section 11):

- **A 304 costs nothing** with an installation token. The fake leaves the rate limit's remaining count unchanged on a 304; the live check reads `x-ratelimit-remaining` around one.
- **Labels are kept** when the App writes them: GitHub drops labels from a writer without push access, silently. The adapter reads them back and answers `conflict`; the fake has a mode that drops them.
- **The keyword close** (`Closes owner/repo#N`) works for a PR into the default branch only, so Done is ostra's by default; the live check records whether GitHub closed the issue first.
- **An issue's ID after a transfer:** the fake keeps it, as the adapter's lookup by ID on the new board needs; a transfer leaves its old board either way.
- **A new comment may not move its issue's `updated_at`,** so core's poll also reads the repo's comments list (ticket 08).
