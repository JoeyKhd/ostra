# GitHub Issues through the organization's own GitHub App

**Status:** accepted (2026-12-09). The maintainer, 2026-12-09: "add support for github issues as well". It builds on ADR 0013 (trackers as adapters), ADR 0025 (every integration is an adapter, one level deep, with its kind's contract suite), ADR 0030 (no credential in the box; tokens narrowed per repo), ADR 0040 and ADR 0065 (the organization's GitHub App and its linked installations), ADR 0056 and ADR 0057 (automations, and tasks from outside), ADR 0070 (a ticket's files) and ADR 0071 (several tracker connections per organization). It amends ADR 0025 (one package may hold one vendor's adapters of two kinds), ADR 0056 and ADR 0057 (an automation's task from an outside author's issue is an outside task), ADR 0064 (the launch gate's live demo takes a GitHub issue too) and ADR 0071 (a connection that reads through another's credential and webhook). It governs F-154; spec: `specs/m13-trackers-github-issues/`; research: `research/github-issues.md`, read 2026-12-09.

## Context

GitHub Issues is the tracker of many teams whose code is already on GitHub, and ostra already holds what it takes: each organization connects its own GitHub App (ADR 0040), installed on its own account and on its clients' (ADR 0065), and the App already reads issues (`issues: read` in `manifest.ts`) and receives `issue_comment`.

Its shape differs from Linear's and Jira's in ways the build can't leave open:
- **No credential of its own.** The App's installation is the credential; an issue is reachable by any token minted for that installation (`research/github-issues.md` §1).
- **The App's one webhook.** Every App has a single webhook, and every payload names its installation (§3). Issue events arrive on the code host's route, with its secret.
- **Two states, not a workflow.** An issue is open or closed, closed `completed`, `not_planned` or `duplicate` (§6). Labels are free-form. GitHub's own statuses and repository boards are a public preview since 2026-11-23 (§6).
- **Anyone can write on a public repo.** An issue or comment there may come from anyone with a GitHub account, and `author_association` doesn't reliably show a private organization member (§10).
- **An App can't be assigned an issue.** Only Copilot, GitHub's own Claude and Codex agents, and partners' agent apps running on Copilot can (§9).

## Decision

### 1. The credential: the organization's GitHub App, nothing new

- **A GitHub Issues connection reads and writes through a linked installation of one of the organization's GitHub Apps** (a `github` connection). It stores no secret: every call uses an installation token minted from that App's private key, which the code host's connection already holds in the secret store, narrowed to the one repo and the permissions the call needs (`issues: read` or `write`, `metadata: read`; `organization_projects` only for section 3's Project), held in memory until near its expiry, and never in a box, a log line, an error or a member's payload (ADR 0030).
- **The App needs `issues: write` and the `issues` and `sub_issues` events.** A fresh App gets them from the manifest (`appPermissions.issues = "write"`, `appEvents` gains `issues` and `sub_issues`; `issue_comment` is there already). An existing App doesn't: an App's permissions and events change only in its settings, and an installation keeps its old permissions until its owner approves (§2).
- **ostra reads what's granted before it acts.** Connecting reads the installation's permissions and events (`GET /app/installations/{id}`) and the App's (`GET /app`). With `issues: write`, the connection is active. Without it, the connection waits as **Needs Issues access**, and its page walks the admin through the two steps GitHub requires: in the App's settings, Permissions & events, set Issues to "Read and write" and subscribe to Issues and Sub issues, with a note to the owners; then the installation's owner approves the request GitHub emails them. ostra turns the connection active by itself on `installation.new_permissions_accepted`, or on Check again, and never asks for a token or a password.
- **No read-only mode.** With `issues: read` alone ostra could read but never write back, so a connection without write waits rather than half-works (Q372).
- **Losing access fails it.** A removed permission takes effect at once (§2): a 403 that names the permission, an `installation.deleted` or `suspend`, or the App's connection going away sets the connection `failed` (`issues-access-lost`, `installation-removed`, `github-disconnected`), and its boards pause (ADR 0071).

### 2. The connection: one per GitHub account an App is installed on

- **One GitHub Issues connection per installation's account** (an organization or a personal account), named by the admin (prefilled `<login> Issues`). Its row is a `Connection` of kind `github_issues` with `credentialKind: github_installation`, `codeHostInstallationId` naming the linked `CodeHostInstallation`, and the account's ID, login and name in the workspace columns. ADR 0071's per-site index refuses a second connection to the same account, naming the first. Two organizations of one install may each connect the same account, as ADR 0071 allows for sites.
- **The lifecycle is ADR 0071's:** `pending` (Needs Issues access) → `active` ⇄ `failed` → `revoked`. Disconnecting changes nothing on GitHub: the App and its permissions stay, since the code host uses them; the dialog says how to lower Issues to read if the admin wants. The boards pause, and connecting the same account again resumes them.
- **Events come through the App's webhook.** A delivery to `/webhooks/github/<appConnectionId>` is verified with the App's secret and claimed once per `X-GitHub-Delivery`, as the code host's are. Issue events (`issues`, `issue_comment` without `issue.pull_request`, `sub_issues`, `installation`) are then routed by `installation.id` to the GitHub Issues connection and by `repository.id` to its boards, and processed by the tracker's job under that connection. The connection has no webhook URL or secret of its own, so its page shows none. It's in webhook mode when the App has a public webhook and subscribes to `issues`, and polls otherwise.
- **Polling.** In polling mode every attached repo is polled every `OSTRA_TRACKER_POLL_SECONDS` (60); in webhook mode every 5 minutes as the drift backstop (F-044). A poll reads `GET /repos/{owner}/{repo}/issues?state=all&sort=updated&direction=asc&since=<cursor − overlap>&per_page=100` and the repo's issue comments from the same cursor, each with its last ETag, kept on the board. An idle repo asks the same URL every time and gets a `304`, which GitHub doesn't count when authorized (§4). Pull requests in the answer are skipped.
- **One rate budget per installation, shared with the code host.** Both adapters record GitHub's rate headers under the same budget key (`inst:<appId>:<installationId>`), honour `retry-after` and the secondary limits (80 content-creating requests a minute), and coalesce ostra's progress into one comment edited in place (§5).

### 3. The board: one repository, with an optional label filter

- **A board is one repository** the installation grants, with issues enabled. `Board.externalId` is the repo's ID, which survives a rename, and `Board.key` is `owner/repo` as of the last read. A board may name a **label filter**: then only issues carrying that label are its tickets, so two projects can work one repo by label. An issue that loses the label leaves the board, as a Linear ticket that moves team does.
- **Its statuses are GitHub's states, plus labels the admin picks.** `Open`, `Closed as completed` (done), `Closed as not planned` (cancelled), `Closed as duplicate` (cancelled), and, as statuses of the `started` category, any of the repo's labels the board maps to a step: **step labels**. The default mapping: started and in review are `Open` unless the repo has labels named like "in progress" and "review"; done is `Closed as completed`; Done is moved by ostra. The attach screen offers to create `ostra: in progress` and `ostra: in review` in one click, and creates nothing without it.
- **A move writes the issue once.** `moveTicket` to a step label opens the issue if closed, adds that label and removes the board's other step labels, in one `PATCH`; to a closed status it closes the issue with that `state_reason` and removes the step labels. Already there writes nothing. A move never fails for lack of a route (`transitions: false`). An open issue's status is the furthest of the board's step labels it carries, else `Open`.
- **Done is ostra's by default.** The PR body's `Closes owner/repo#N` lets GitHub close the issue too, but only for a PR into the default branch, and GitHub documents no rule for a bot's PR or across owners (§8). So `doneBy` defaults to `ostra`, ostra's close after GitHub's writes nothing, and the admin may choose "GitHub closes it".
- **A GitHub Project, optionally, later in the milestone.** A board on an organization's installation may also move one of that organization's GitHub Projects: the admin picks the project, its single-select Status field and an option per step, and each move also sets the issue's item there (adding the item if it's missing) through the Projects REST API (§11). It needs the App's organization permission `organization_projects: write`, granted by the same walk as Issues; the manifest doesn't ask for it (Q367). It isn't offered on a personal account's installation, whose projects no App token can reach, nor on a GHES without the Projects REST API (3.20 and later have it). ostra writes the Status and never reads it to decide anything, so it subscribes to no project webhook (a public preview, §11). A project's own "Item closed → Done" workflow agrees with ostra's moves.
- **GitHub's issue statuses aren't used** while they're a public preview (§6, Q368): the step labels work on every repo and every GHES today.

### 4. Tickets

- **The key is `owner/repo#N`**, a `TicketKey`, and the stable ID is GitHub's issue `id`. A ticket is never a pull request: the `pull_request` key is filtered everywhere the issues API answers one (§4).
- **A branch can't carry `/` and `#` as a key's part**, so a task's branch uses the key's **branch form**: lowercase, every run of other characters as one `-` (`ostra/joeykhd-ostra-12-…`). Linear's and Jira's keys are unchanged by it. The PR's title carries the key as it is, and its body's line is `Closes owner/repo#N` (or `Refs`, which GitHub cross-links without closing).
- **A ticket reads as a Linear ticket does:** its title and Markdown body, comments oldest first, labels, the first assignee (more aren't modelled, as Q356 decides for Trello), the milestone as the ticket's tracker project (for intake rules), the parent and sub-issues through the sub-issues API (F-077), and its blocked-by and blocking issues as linked tickets. No priority. ostra writes Markdown (`richText: markdown`).
- **Issue types are left out:** ostra's domain has no ticket type, so nothing would read one. They come in if a ticket type does.
- **A transfer leaves the board.** A transferred issue is another repo's, with a new number (§7): the cached ticket leaves its board, and its task keeps its link, whose URL redirects.
- **Sub-issues:** `subIssues: true`. A refine draft's children are created in the board's repo and linked with the sub-issues API; a child in another of the owner's repos shows in the parent's context, and is a ticket only on a board of its repo. On a GHES that answers 404 to the sub-issues routes, the connection declares `subIssues: false` (§13).

### 5. People, and text from outside

Ticket text is untrusted everywhere (ADR 0013): passed as data, never in a command or a log line. A public repo adds that its author may be anyone, so ostra says who is outside and holds automations to it.

- **A member is a GitHub user linked to them.** A member's verified GitHub link (F-119, `User.githubUserId`) is the match, per event, as ADR 0057 matches Linear users by address. An issue or comment by a linked member who can open the project is that member's.
- **An outside author** is, on a **public** repo, an author who isn't a linked member and whose `author_association` isn't `OWNER`, `MEMBER` or `COLLABORATOR`. On a private or internal repo nobody is an outside author: only people with access can write there, and their association may read `NONE` for a private organization member (§10). The adapter reports each author's association, and the domain decides with the links.
- **Starting by hand stays a member's choice.** A member may start any ticket from the Inbox or in bulk: the Inbox marks an outside author's issue, and the start dialog says its text came from outside the repo. The task is that member's.
- **Automations take authors with access by default.** On a GitHub board, an intake rule's or a schedule's author filter is "People with access to the repo" (linked members, and `OWNER`, `MEMBER`, `COLLABORATOR`) unless a project admin widens it to "Anyone". A task an automation starts from an outside author's issue is an **outside task** (ADR 0057: it waits in "Needs approval" while the project's switch is on, and runs only on a pool), which amends ADR 0056's rule that an automation's task is never one.
- **Comments from outside stay out of the agent's context** on a public repo: the prompt, "What the agent got" and a reopen leave out comments by outside authors and say how many, unless the board's "Comments from anyone" is on (off by default). A ticket's new comments reach a running agent only when a member sends them (ADR 0070), so an outsider's comment never steers a task.
- **No task starts from a comment.** No `@ostra` in an issue starts or steers anything in this milestone (Q371); `@ostra` on a PR stays the code host's (F-053).

### 6. What a GitHub Issues adapter is not

- **No agent sessions** (`agentSessions: false`): an App can't be assigned an issue, and GitHub's agent apps run on Copilot for partners (§9). Agent mode isn't offered on the connection.
- **No mentions** (`mentions: false`): `findUsersByEmail` can't map an address to a GitHub user, and mentioning by a member's linked login is a contract change left for later (Q370).
- **No attachments of ostra's own** (`attachments: false`): GitHub has no upload an App can call (§12). `linkTask` and `linkPullRequest` write ostra's one comment, which names the task and its PRs, and GitHub cross-links the PR from its body's line.
- **Files** (`ticketFiles`): `none` until milestone 13's spike (its ticket 06) shows whether a private repo's images can be fetched (§12, Q369). Nothing in `user-attachments` is fetched with a credential before then.
- **No transitions, no status graph, no JQL filter, no webhook registration** (the App's webhook is the App's), `ticketFields.acceptanceCriteria: false`, `commentEdit: true`, `magicWords: true`, `richText: "markdown"`.

### 7. The package: a second adapter class in `adapter-github`

- **`GitHubIssuesAdapter extends TrackerAdapter`, beside `GitHubAdapter extends CodeHostAdapter`, in `packages/adapters/adapter-github`.** Both compose one shared App client (`github-client.ts`, moved out of `GitHubAdapter`): the App's JWT, minting and caching narrowed installation tokens, the Octokit client with GitHub's rate headers recorded under the installation's budget key, retries, and the error mapping. No new package, no new dependency, no lockfile change: the package already depends on Octokit and its App auth.
- **Checked against ADR 0025.** Each class extends its kind's base class, one level deep; the shared client is composed in, never inherited; each passes its kind's contract suite (the tracker suite against the extended fake GitHub, the code host suite unchanged); and the registry registers both by kind and name (`tracker:github-issues`, `codeHost:github`). What it changes is ADR 0025's "each is an npm package": a package may hold one vendor's adapters of two kinds when they share its auth and client. The amendment is recorded there.
- **GitHub Enterprise Server works as the code host does,** through the same API URL (`OSTRA_GITHUB_API_URL`): sub-issues are probed per connection, and the Project option needs the Projects REST API (3.20 and later). Rate limits are the server admin's, off by default (§5).

### 8. The contract additions (all additive)

- `ConnectionKind` + `github_issues`; `ConnectionCredential` + `github_installation`; `Connection.codeHostInstallationId` (nullable); `Board.pollValidators` (nullable JSON: the last poll's ETags per request, no content); the ticket cache's author columns.
- `BoardRef.labelFilter?: string` and `BoardRef.stepLabels?: readonly string[]` (the board's step labels in step order), ignored by every other adapter.
- `Ticket.author?` and `TicketComment.author`'s `outside?: boolean | null`: what the tracker says of the author's access, `null` when it doesn't say.
- `TrackerBoard.visibility?: "public" | "private" | "internal"`, for the Boards page's public-repo line.
- The domain's `boardMappingSchema` gains `labelFilter`, `commentsFromAnyone` and `project` (the Project, its Status field and its options per step), each optional; an intake rule's filter gains `authors: "with-access" | "anyone"`.
- No setting is new.

## Considered options

- **A personal access token or a second GitHub App for issues.** Rejected: a token is a person's grant, and a second App is a second install and a second webhook for the same account, when the organization's App already reads issues.
- **A repo webhook per board.** Rejected: it would need the App to manage repos' webhooks, a permission it doesn't hold, and the App's own webhook already carries every issue event.
- **A GitHub Project as the board.** Rejected as the default: an App can't reach a personal account's projects, project webhooks are a preview, and many repos have no project. It stays an option on a repo board.
- **GitHub's issue statuses and repository boards.** Not now: a public preview, "subject to change" (§6). They're the natural mapping once GA (Q368).
- **Labels only, with closing left to GitHub's keyword.** Rejected: the keyword works only for a PR into the default branch (§8).
- **Assigning the issue to the App, as agent mode.** Not possible (§9).
- **`author_association` alone as the test of who's outside.** Rejected: a private organization member may read `NONE` (§10), and a linked member is a stronger match.
- **A package of its own (`adapter-github-issues`).** Rejected: it would copy or export the App's auth and token minting, and the two adapters must share one rate budget.

## Consequences

- **The App's manifest asks for `issues: write`** and two more events, so every fresh install grants it; existing installs grant it once, by the walk. The README and the docs say why.
- **Core's GitHub webhook fans out**: a delivery is claimed once, then the code host's events go as today and the issue events go to the tracker's job under their connection.
- **Every caller that names a branch from a key** uses the key's branch form, and every place the panel reads a key as `ABC-12` (the audit log's `TICKET_KEY`) takes `owner/repo#N` too.
- **ADR 0056's line "an automation's task isn't an outside task" gains an exception** on GitHub boards (section 5), and ADR 0057's outside tasks gain a second source.
- **Three trackers ship in v1:** Linear, Jira and GitHub Issues, built as milestone 13 before milestone 7's launch gate (F-154). Its live check needs no new credential: the launch gate's one live demo takes an issue in the test GitHub organization to a PR, once the test App has been granted Issues write.
- **What only a live run shows** (a 304's cost to an installation token, labels written by the App, a bot PR's keyword close, files) is recorded in `research/github-issues.md` §14; the fake defines the contract until then.

## Amendments

- *2026-12-09:* written with milestone 13's spec.
