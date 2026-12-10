# Milestone 13: GitHub Issues

**Status:** spec, 2026-12-09. Tickets in `issues/`, one file each (`docs/agents/issue-tracker.md`).
**Milestone:** 13 (`context/build-order.md`). It's built in parallel with milestone 12 (Claude Code) and lands before milestone 7's launch gate, as milestones 8 to 12 do, so the gate's one Proof run, its one live demo and its security review run once, on a product that has it.
**Feature:** F-154 (GitHub Issues), v1. It grows F-152 (trackers: a third kind in the picker), F-007 (boards: a repo, its label filter and step labels), F-042 and F-044 (polling), F-040 (outside tasks: a second source), F-011 and F-106 (an automation's author filter), F-097 and F-149 (on a GitHub board); section 2 lists them.
**The maintainer, 2026-12-09:** "add support for github issues as well".
**Decisions it builds on:** ADR 0013 (trackers as adapters), 0025 (an adapter per kind, its contract suite), 0030 (no credential in the box, narrowed tokens), 0040 and 0065 (the organization's GitHub App and its linked installations), 0056 and 0057 (automations, and tasks from outside), 0070 (a ticket's files), 0071 (several tracker connections). **New for this spec:** ADR 0076 (GitHub Issues through the organization's own GitHub App).
**Research it rests on:** `research/github-issues.md`, read 2026-12-09 from GitHub's docs and changelog. Each GitHub fact below names its section there (`§n`), which cites the primary source.
**Builds on milestone 11** as it was built (`specs/m11-trackers-jira/`): the Trackers page and picker, a connection's page, boards from any connection, the per-board mapping, the ticket cache, the webhook inbox's claim-then-200, the poller and its drift backstop, paused boards and resume. And on the Trello spec's contract additions that already landed (`984e58be`: `webhookRegistration`, `BoardRef.keyPrefix`, `BoardRef.statusCategories`, `TrackerWebhookRequest.callbackUrl`). Where the code differs from a spec, this spec follows the code.

Terms follow `context/GLOSSARY.md`. **GitHub Issues connection**, **Step label**, **Label filter**, **Outside author** and **Key's branch form** are new (2026-12-09); ticket 07 brings `domain-model.md` along. Lifecycles follow `context/domain-model.md`: the connection uses m11's (`pending` → `active` ⇄ `failed` → `revoked`), and a board m11's `attached | paused | detached`.

---

## 1. What this milestone ends with

An organization whose code is on GitHub works its issues the way it works Linear tickets: an admin connects GitHub Issues for one of its GitHub App's installations, a project attaches a repo as a board, and its issues become tickets ostra can start, move, comment on and close, with no new credential.

In more words. Organization › Trackers offers **GitHub Issues** beside Linear and Jira. Choosing it lists the organization's linked GitHub App installations (its own account's, and its clients'); the admin picks one and names the connection (`Acme Issues`). ostra reads the installation's permissions: with Issues write the connection is ready at once; without it, the page says **Needs Issues access** and walks the admin through GitHub's two steps (the App's settings, then the installation owner's approval), and turns ready by itself when GitHub says the owner approved. With no GitHub App connected, the page says so and links to Organization › GitHub. A project's Boards attach a repo from the connection, optionally narrowed by a **label filter**; the board's statuses are GitHub's (Open; Closed as completed, as not planned, as duplicate) plus **step labels** the admin may map to ostra's started and in-review steps, created in one click if the repo has none. Issues arrive in the Inbox as `acme/calculator#42` with GitHub's mark, start tasks, take ostra's one comment naming the task and its PRs, are closed by ostra when the PR merges (and by GitHub's own `Closes acme/calculator#42`), and sync as Linear tickets do. Events come through the App's existing webhook; without a public address ostra polls with ETags. On a public repo, an issue or comment from someone without access to the repo is marked, kept out of automations and the agent's context by default, and becomes an outside task when an automation is allowed to take it. Later in the milestone, a board may also move an organization's GitHub Project's Status.

### What milestones 1 to 12 leave that this starts from

Read from the code on `main` on 2026-12-09 (`b7517899`), so builders don't rebuild what exists:

- **The tracker interface,** `TrackerAdapter` (`packages/adapter-sdk/src/tracker/base.ts`), with every operation a ticket needs, the capabilities in `capabilities.ts`, and Trello's additions already in it (`webhookRegistration`, `ensureBoardWebhook`/`removeBoardWebhook`, `BoardRef.keyPrefix` and `statusCategories`, `TrackerWebhookRequest.callbackUrl`). `downloadFile`'s doc still says "no redirect is followed".
- **The GitHub adapter** (`packages/adapters/adapter-github/src/github-adapter.ts`): `GitHubAdapter extends CodeHostAdapter` on Octokit and `@octokit/auth-app`, with `apiUrl` for GitHub Enterprise Server, an App JWT client (`#asApp`), an installation client (`#asInstallation`), per-repo narrowed tokens (`#asRepo`, `#mint`, cached in memory), rate headers recorded under `inst:<appId>:<installationId>` (`#newOctokit`), the bot identity (`#botIdentities`), `readApp` (permissions and events) and `appHealth`. `manifest.ts`'s `appPermissions` has `issues: "read"`, and `appEvents` has `issue_comment` but not `issues`. `fake-github.ts` is an HTTP fake with Apps, installations, repos, PRs, checks and webhooks, no issues.
- **The data:** `Connection` (`kind` `github | linear | jira`) holds the App (`privateKeySecretRef`, `webhookSecretSecretRef`, `permissions`), and `CodeHostInstallation` its linked installations (`installationId`, `accountId`, `accountLogin`, `accountKind`, `state`). `User.githubUserId` and `githubLogin` are a member's verified GitHub link (F-119). `Board` has `key`, `statusMap`, `pollCursor`.
- **Core:** `/webhooks/github/:connectionId` verifies the App's secret and claims `X-GitHub-Delivery` (`apps/core/src/webhooks/inbox.ts`), and `process.ts`'s `github` handler hands the events to `code-host/`. Trackers are built per connection in `tracker/connections.ts`; polling, the 5-minute backstop, ingest, ticket sync and context in `tracker/`. `apps/core/src/tracker/jira-sync.test.ts` is the shape of an in-process flow test against a fake tracker.
- **The domain:** `trackerKinds = ["linear", "jira"]`, `comingSoonTrackerKinds = ["trello", "notion"]` (`use-cases/tracker-connections.ts`); `boardMappingSchema` (`tickets/board-mapping.ts`); `ticketBranchNameFor` puts `key.toLowerCase()` in the branch (`tickets/contracts.ts`), and `ticketMagicLine` writes `Closes <key>`; outside tasks (`starts/outside.ts`, ADR 0057).
- **The panel:** the picker, a connection's page, Boards with the mapping editor, the marks (`components/trackers/`), each tracker's words for sub-tickets (`ticket-tracker-words.ts`), and the audit log's `TICKET_KEY = /^[A-Z][A-Z0-9_]*-\d+$/`.
- **No new setting is needed:** GHES is `OSTRA_GITHUB_API_URL`, polling `OSTRA_TRACKER_POLL_SECONDS`, webhooks or polling the App's own.

### What is in, and what is not

**In:**
- the `github_issues` kind: a connection per GitHub account an organization's App is installed on, with no credential of its own; its states, Needs Issues access and its walk, Check again, Rename, Disconnect, pause and resume;
- the manifest's `issues: write` and the `issues` and `sub_issues` events, and the read-back of an installation's permissions and the App's events;
- a repo as a board, its label filter, its statuses (GitHub's states and step labels), its mapping, creating step labels on request;
- issues as tickets: keys `owner/repo#N`, PRs filtered out, the key's branch form, the PR body's line, comments, labels, first assignee, milestone, sub-issues, dependencies, transfers;
- events through the App's webhook, routed by installation and repo; polling with `since` and ETags; one rate budget with the code host;
- people: members by their GitHub link, outside authors on public repos, the automation's author filter, comments from outside left out;
- the shared App client in `adapter-github`, the GitHub Issues adapter, the extended fake GitHub and the tracker suite's subject;
- every flow Linear has outside agent mode, on a GitHub board;
- an organization's GitHub Project's Status, optionally (tickets 11 and 12);
- a spike on a private repo's files (ticket 06), and the files it allows (ticket 13);
- the docs: GitHub Issues under Trackers, the walk, public repos, GHES.

**Not in:**
- agent sessions or agent mode: an App can't be assigned an issue, and agent apps are partner-only on Copilot (`§9`, ADR 0076);
- starting or steering a task by `@ostra` in an issue comment (Q371);
- mentions (`§10`, Q370), attachments of ostra's own (`§12`), issue types (no ticket type in the domain), several assignees (as Q356);
- GitHub's issue statuses and repository boards, a public preview (`§6`, Q368);
- a personal account's GitHub Projects, which no App token reaches (`§11`), and project webhooks;
- a read-only connection with Issues read alone (Q372);
- a token, a second App or a repo webhook of any kind.

### On this machine

The same adjustment as milestones 1 to 12: everything is proved against the extended fake GitHub, in CI. The one live check is part of milestone 7's ticket 32 (the launch gate's one live demo), on the existing test organization `ostra-test`, which needs no new credential, only the test App granted Issues write by the maintainer (ticket 16). The spike (ticket 06) runs on that organization with the test App's key in `~/.config/ostra-dev/`.

---

## 2. The feature, and where it lives

| F-ID | What this spec builds | Packages | Tickets | At the end |
|---|---|---|---|---|
| F-154 GitHub Issues | The kind and its columns; the shared App client; the GitHub Issues adapter, the extended fake GitHub and the suite's subject; the manifest and the access read-back; the domain's connect, board and people rules; core's events, polling, sync and context; the API; the panel; the Project option; the docs; the scripted run | `packages/db`, `adapter-sdk`, `packages/adapters/adapter-github`, `packages/domain`, `apps/core`, `packages/api`, `apps/web`, `apps/docs` | 01 to 16 | `building` once c1 to c12 have their tests in CI; `done` after the launch gate's live demo shows c13 (milestone 7's ticket 32) |

**Rows this spec touches without finishing:**
- **F-152 (Trackers)** gains a third kind and its enabled picker tile; its conditions stand, one connection per GitHub account among them. No new status.
- **F-007 (boards)** attaches a repo; the mapping gains a label filter, step labels and the comments switch. No new status.
- **F-040 (outside tasks)** gains a second source: an automation's task from an outside author's issue (ADR 0076, section 5). No new status.
- **F-011 and F-106** gain the author filter on a GitHub board. No new status.
- **F-042, F-044, F-097, F-149** work on a GitHub board as on the others; their conditions already name the tracker interface. No new status.

**F-154's row** is in `context/features.md` (added with this spec). Its thirteen sentences are c1 to c13, in order; section 9.1 says which ticket proves each.

**Built in from the first milestone** (`build-order.md`), checked again by ticket 15:
- **Organization-scoped data:** two nullable columns on organization-scoped tables and enum values; no new table. Milestone 4's isolation test stays green, and ticket 07 adds a GitHub Issues connection, its board and a cached ticket to its second organization.
- **The event log and the durable queue:** a delivery is claimed then answered; activation, resume and disconnect are one transaction each; every poll, read-back and write is a job.
- **No credential in the agent's box:** installation tokens are minted in core and the API, in memory; files reach the box as blobs (milestone 9).
- **One adapter, one contract suite:** `GitHubIssuesAdapter` extends `TrackerAdapter` and passes the tracker suite; `GitHubAdapter` keeps passing the code host suite.
- **Strict typing, dark first, responsive, English in message files,** and milestone 7's keyboard walk and contrast check on the new screens.

---

## 3. The proof

Lean, as the maintainer asked on 2026-12-09 ("i think some in number 2 are overengineering"): no milestone demo, no proof file.

- **Tests are the proof.** Each condition of F-154 has a test named with its key (`it("F-154/c4: ...")`) through the real code path, against the extended fake GitHub and the tracker contract suite, and CI runs it.
- **The scripted run is a test in CI** (ticket 15, c12): `apps/core/src/tracker/github-issues-flow.test.ts`, in `jira-sync.test.ts`'s shape, run by `pnpm test`. On the fake GitHub, with a real Postgres and the jobs: an issue arrives by webhook and is in the Inbox; a member starts it; the task's branch carries `acme-calculator-42`; the session ends with a PR whose body ends `Closes acme/calculator#42`; the issue gets its step label and ostra's comment; the PR merges; the issue is closed as completed and its step labels are gone; a replayed delivery changes nothing; a comment on the PR isn't the ticket's. Then the same with webhooks off, by polling, and a `304` on the idle poll.
- **The browser specs** of ticket 10 and 12 run in the launch gate's one Proof run, as every milestone's do.
- **The live check is one issue** (c13): the launch gate's live demo (milestone 7's ticket 32) takes an issue in `ostra-test/test1` to a PR that closes it on merge, on the test App, once ticket 16 has granted it Issues write. It also records the four things only GitHub shows (section 11): a 304's cost, labels written by the App, the bot PR's keyword close, and the access walk as GitHub shows it.

---

## 4. How it fits together

```
 browser ──▶ apps/web: Trackers (GitHub Issues in the picker), /organization/trackers/<id>
   │                    (ready, Needs Issues access, GitHub not connected), Boards (a repo, its
   │                    label filter, step labels, the Project), the Inbox's rows and chips
   │     └─ tRPC: trackers.create({kind:"github_issues"}), trackers.githubIssues.installations /
   │              connect / recheck, trackers.rename / disconnect, boards.attachable / attach /
   │              mapping(labelFilter, stepLabels, commentsFromAnyone, project) / createStepLabels
 api ──▶ adapter-github: GET /app, GET /app/installations/{id}, GET /installation/repositories,
   │       labels, projects — with tokens minted from the App's key
 GitHub ─webhook─▶ core POST /webhooks/github/<appConnectionId> (as today): X-Hub-Signature-256
   │                under the App's secret → claim X-GitHub-Delivery → 200 → the github job:
   │                code host events as today; issues, issue_comment (not on a PR), sub_issues,
   │                installation → by installation.id to the github_issues connection, by
   │                repository.id to its boards → the tracker job: fetch the issue, ingest
 core ──poll──▶ GET /repos/{o}/{r}/issues?state=all&sort=updated&direction=asc&since=…&per_page=100
   │             and …/issues/comments?sort=updated&direction=asc&since=…, each with If-None-Match,
   │             per board, every 60 s in polling mode, every 5 min as the backstop
 core ──▶ the tracker (GitHubIssuesAdapter, per connection, tokens per repo): a move is one PATCH
   │       (state, state_reason, labels); ostra's comment, edited in place; sub-issues; the Project
 core ──▶ Postgres: connections (kind github_issues, per GitHub account, naming its installation),
           boards per repo, paused when not active
```

**The flows:**
- **Connecting** (tickets 05, 07, 09). `trackers.githubIssues.installations` lists the organization's linked installations of every `github` connection, each with whether a GitHub Issues connection already holds its account. `trackers.create({ kind: "github_issues", installationId, name })` refuses an account another connection holds (naming it), makes the row, and runs the access check in the same transaction: `readInstallationAccess` (the installation's `permissions` and `events`, and the App's events). `issues: write` → `active`, `credentialKind: github_installation`, mode `webhooks` when the App has a public webhook and subscribes to `issues`, else `polling`; audit `tracker.connected`, and resume a revoked connection's paused boards of the same account (ADR 0071). Else `pending`, and the page draws the walk from what's missing (the permission, the events, or both). With no `github` connection, the picker's tile still opens, and the page says GitHub isn't connected.
- **The grant** (tickets 05, 08). `installation.new_permissions_accepted` on the App's webhook, or Check again, re-reads the access; a pending connection that now has Issues write turns active in one transaction. `installation.deleted`, `suspend`, a 403 naming the Issues permission, or the `github` connection disconnected fail it (`installation-removed`, `issues-access-lost`, `github-disconnected`); `unsuspend` or a later passing check makes it active again.
- **An event** (ticket 08). After the App's delivery is claimed and answered, the `github` job reads `X-GitHub-Event`. `issues`, `sub_issues`, and `issue_comment` whose `issue.pull_request` is absent go to the tracker: the connection is the `github_issues` row whose installation is `installation.id`; the board is each attached, not detached board of that connection whose `externalId` is `repository.id`; none is recorded and dropped. `parseWebhook` gives the hint (`byOwnUser` when the sender is the App's bot or `performed_via_github_app.id` is the App's); the job fetches the issue and ingests it, so a label filter, a transfer or a deletion is read from GitHub, never from the payload. `issue_comment` on a PR goes to the code host as today, and to nothing else.
- **Polling** (tickets 04, 08). `listTickets` asks the issues list from the cursor minus a second (GitHub's `since` is strictly after, `§4`), oldest change first, with the board's label filter, skips pull requests, and pages by the `link` header; core also reads the repo's comments from the cursor and re-ingests the issues they belong to. Each request carries the board's last ETag for its exact URL (`Board.pollValidators`); a 304 is "nothing changed", and the cursor, which moves only on a change, keeps the URL the same.
- **A move** (ticket 08). Ticket sync's move calls `moveTicket(board, ref, target, mapping)`; the adapter writes one `PATCH` with the state, its reason and the labels (section 5.3), and answers `via: []`. Then, when the board has a Project (ticket 11), the item's Status is set, adding the item if it's missing.
- **People** (tickets 07, 08). Ingest stores the author's GitHub ID, login and the adapter's `outside` for the ticket and each comment; the domain's `isOutsideAuthor(member links, author)` is the one test, used by the Inbox's mark, the start dialog, the automations' filter, outside tasks and the context's comment filter.
- **Disconnecting** (ticket 07). Sets the row `revoked` (`appId` given back), deletes nothing at GitHub and no secret (it holds none), and pauses its boards by derivation (ADR 0071).

---

## 5. The contracts

Every contract change is **additive**: an optional field, a new enum value, a nullable column, a new optional key in a JSON mapping, a method with a base answer. None drops a constraint or a column. Each lands as one small commit that names the contract and updates every caller in the same commit.

### 5.1 `packages/db`: the GitHub Issues migration (ticket 01)

One migration after the latest on `main`, `<timestamp>_github_issues`.

| Change | What |
|---|---|
| `ConnectionKind` | + `github_issues` |
| `ConnectionCredential` | + `github_installation` (tokens minted from the App's key for an installation; nothing stored) |
| `Connection` | + `codeHostInstallationId` (String, null): the `CodeHostInstallation` a GitHub Issues connection reads through, a composite foreign key with `organizationId`, `onDelete: Restrict` (an installation is marked removed, never deleted) |
| `Board` | + `pollValidators` (Json, null): the last poll's conditional-request validators per request (GitHub's ETags), parsed by the domain; no content, no token |
| `Ticket` (the cache) | + `authorExternalId`, `authorName` (String, null) and `authorOutside` (Boolean, null): the ticket's author and what the tracker says of their access |
| GitHub Issues' use of the existing columns | `appId` `<installationId>` (`pending:<id>` while pending, `revoked:<id>` after); `externalWorkspaceId` the account's ID; `externalWorkspaceKey` its login; `externalWorkspaceName` its name; `appUserId`/`appUserName` the App's bot user (the echo filter); `permissions` the installation's as last read; `name`, `state`, `webhookMode`, `lastEventAt`, `webhooksSilentSince`, `activatedAt`, `failedReason`, `createdByMemberId`, `accessCheckedAt`, `resumedIntoId` as the lifecycle uses them; `accessCheck` holds `{ subIssues: boolean, projectsRest: boolean }` from the last probe |

**No data is copied and no row is rewritten.** The migration's test runs it over a milestone 11 database with Linear, Jira and GitHub connections, boards and cached tickets, checks every row reads back unchanged, the new values insert, the columns start null, the per-site index (`connection_one_site_per_organization`) refuses a second `github_issues` row for one account, and the isolation test passes. `ticketComment`'s author isn't cached (comments aren't), so it needs no column.

### 5.2 `packages/adapter-sdk` (ticket 02)

Implemented by Linear, Jira, the in-memory Jira fake, the tiny tracker and, once it exists, `GitHubIssuesAdapter`, in the same commit (adapter parity, `AGENTS.md`). Each new field is optional and ignored where it doesn't apply.

- **`BoardRef` gains** `labelFilter?: string` ("a tracker whose boards may be narrowed by a label: only tickets carrying it are the board's") and `stepLabels?: readonly string[]` ("a tracker whose step statuses are labels on an open ticket: the board's step labels in step order, earliest first; an open ticket's status is the last of them it carries").
- **`TrackerBoard` gains** `visibility?: "public" | "private" | "internal"`.
- **`Ticket` gains** `author?: TicketAuthor | null`, and **`TicketComment.author`** becomes `TicketAuthor | null`, where `TicketAuthor = { id, name, outside?: boolean | null }`: `outside` is what the tracker says of the author's access to the board, `true` without it, `false` with it, `null` or absent when it doesn't say. Linear and Jira leave it absent. Its doc says the adapter only reports, and the domain decides with members' links.
- **`downloadFile`'s doc**: if Trello's ticket 03 hasn't amended it by then, ticket 13 does, in the same words ("at most one hop, to the tracker's own storage, without the credential"); ticket 02 changes nothing about files.
- **The tracker contract suite gains** (`testing/tracker-suite.ts`):
  - `F-154/c4`: a board with a label filter lists only tickets carrying it; a board with step labels reports an open ticket's status as the last step label it carries, else the open status; a move to a step label writes it and removes the others, and to a done status closes; a board without them keeps the tracker's own.
  - `F-154/c8`: a subject that reports authors' access reports `outside` on the ticket and its comments as its fixture says; one that doesn't leaves it absent.
  - `F-154/c9`: the capability cases cover the new subject (no agent sessions, no transitions, no mentions, no attachments, `subIssues` as declared).
- **The fixture** may carry a public board with an outside author and outside comments.

### 5.3 `packages/adapters/adapter-github` (tickets 03, 04, 05)

**The shared App client (ticket 03).** `src/github-client.ts`, moved out of `GitHubAdapter` with no behaviour change: the App's JWT client, the installation client, minting and caching narrowed tokens (keyed by App, key hash, installation, repo and permissions), the Octokit construction with GitHub's rate headers recorded under `inst:<appId>:<installationId>`, the retry decision and the error mapping (`toAdapterError`, `readHttpFailure`). `GitHubAdapter` composes it; nothing outside the package changes. The code host's tests and its contract suite pass unchanged.

**The GitHub Issues adapter (ticket 04).** `src/issues/github-issues-adapter.ts`: `GitHubIssuesAdapter extends TrackerAdapter`, `name: "github-issues"`, constructed with `{ app: CodeHostAppCredentials, installationId, apiUrl?, appBotUserId, capabilities overrides from the probe }` and the context; it composes the shared client. Every call mints a token for the board's repo with `{ issues, metadata: "read" }` at the level it needs.
- **Boards:** `listBoards` = `GET /installation/repositories` (paged), each repo with `has_issues`, as `{ externalId: String(repo.id), key: full_name, name: full_name, visibility }`. The adapter keeps repo ID → `owner/repo` from that list and re-reads it on a miss, a 404 or a 301 (a rename or a transfer).
- **Statuses:** `listStatuses` = `open` "Open" (`open`, position 0), every repo label as `label:<name>` (`started`, `vendorType: "label"`, position 10 + its order), `closed:completed` "Closed as completed" (`done`, 900), `closed:not_planned` "Closed as not planned" (`cancelled`, 901), `closed:duplicate` "Closed as duplicate" (`cancelled`, 902). Repo labels are read from `GET /repos/{o}/{r}/labels`, paged.
- **Issues as tickets:** `getTicket` by stable ID (the issue's `id`, found through the cache's number or a list) or by key `owner/repo#N` (`GET /repos/{o}/{r}/issues/{N}`); a key of another repo, a pull request, or an issue without the board's label filter is `not-found`. `listTickets` per section 4's poll, `statusIds` filtered after the read. A ticket: `key` `owner/repo#N`, `title`, `description` the Markdown body, `url` `html_url`, `status` from the state and reason (closed with a `null` or unknown reason is `closed:completed`), else the last of `BoardRef.stepLabels` it carries, else `open`; `labels` their names; `assignee` the first of `assignees`; `trackerProject` the milestone (`{ id, name: title }`) or `null`; `priority: null`; `parentExternalId`/`parentKey` from `GET …/parent` when `parent_issue_url` is set; `updatedAt`; `author` `{ id, name: login, outside }`, where `outside` is `false` on a private or internal repo and, on a public one, `true` unless the association is `OWNER`, `MEMBER` or `COLLABORATOR`.
- **Moves:** `moveTicket` and `updateStatus` write one `PATCH /repos/{o}/{r}/issues/{N}`: to a step label, `state: "open"` (with `state_reason: "reopened"` when closed) and `labels` = the issue's labels minus every board step label plus this one; to `closed:<reason>`, `state: "closed"`, `state_reason: <reason>`, and the labels minus the step labels; to `open`, `state: "open"` and the labels minus the step labels. Already there: nothing written, `moved: false`. Answers `via: []`. Then reads the labels back from the answer, and a step label GitHub dropped (`§1`) is `conflict` with "GitHub didn't keep the label".
- **Comments and links:** `comment` = `POST …/issues/{N}/comments`; `updateComment` for ostra's own; `linkTask` and `linkPullRequest` ensure ostra's one comment (found by its marker, `<!-- ostra:ticket <taskId> -->`, an HTML comment GitHub doesn't render) names the task and each PR once, and answer its ID; `kind` is ignored, since the PR body's line is the PR composer's. `detectCodeHostIntegration` answers `{ installed: false, name: null }` with a doc comment: GitHub's keyword close is real but only for a PR into the default branch (`§8`), so the draft's `doneBy` is ostra's.
- **Context:** comments oldest first from `GET …/issues/{N}/comments` (paged), each with `author` and `outside` as above, unthreaded; `parent` and `children` through `GET …/parent` and `GET …/sub_issues` (when `subIssues`); `linked` from `GET …/dependencies/blocked_by` (`blocked-by`) and `…/blocking` (`blocks`); `attachments` empty; `images` and `files` per `ticketFiles` (empty while `none`).
- **Tickets made and updated:** `createTicket` = `POST …/issues` with the title, body and the board's label filter as a label; with `parent`, `parent_issue_id` is tried, else `POST …/sub_issues` after; `updateTicket` writes the body, and `acceptanceCriteria` is `invalid-input`; `getUser` = `GET /user/{id}`; `findUsersByEmail` stays `unsupported`.
- **Webhooks:** `verifyWebhook` is never the route's: deliveries are verified by the code host's route with the App's secret, so the adapter's `verifyWebhook` answers `bad-signature` and its doc says so; `parseWebhook` reads an `issues`, `issue_comment` or `sub_issues` body loosely into the hint (the event, the action, the issue's `id` and key, `repository.id` as the board, `byOwnUser` when `sender.id` is the bot user or `performed_via_github_app.id` is the App's), and `invalid-response` for a body about a pull request.
- **Rate:** the shared client's budget; a 403 or 429 waits for `retry-after` or `x-ratelimit-reset`, at least a minute without either, and never retries a write tightly; ostra's comment is edited, never re-posted, so a turn's progress is one write.
- **Sub-issues on GHES:** the probe `probeSubIssues()` asks `GET /repos/{o}/{r}/issues/{N}/sub_issues` on any issue of a granted repo; a 404 on the route (not the issue) declares `subIssues: false` for the connection; core stores it in `accessCheck`.
- **Declared capabilities:** section 6.

**The manifest and the access read-back (ticket 05).** `appPermissions.issues` becomes `"write"`; `appEvents` gains `"issues"` and `"sub_issues"`; `missingAppEvents`'s sibling `missingIssuesAccess(installation, app)` answers what's missing (`issues-write`, `issues-event`, `sub-issues-event`); `readInstallationAccess(app, installationId)` = `GET /app/installations/{id}` (JWT) → `{ permissions, events, account, suspendedAt }`; the App's events from `readApp`. Pure helpers, no secret in any answer.

**The fake GitHub (ticket 04).** `fake-github.ts` gains issues on its repos: numbers shared with PRs, `GET`/list with `state`, `sort`, `direction`, `since` (strictly after), `labels`, `per_page` and `link` paging, ETags and `304` (with the remaining count recorded, unchanged on a 304), PRs in the issues list with `pull_request`, comments (and the repo's comments list), labels (repo and issue), `state_reason` incl. `duplicate`, `author_association` and public, private and internal repos, the App's bot user and `performed_via_github_app`, sub-issues (same owner, 100 per parent) and the parent route, dependencies, transfers (a 301, a new number), the installation's permissions and events with a switch to grant or revoke Issues write, `new_permissions_accepted` deliveries, signed issue deliveries on demand, a 403 naming the permission, 429 with `retry-after`, a mode that drops labels (no push access), and a record of each request's token's repos and permissions. The tracker suite's subject runs `GitHubIssuesAdapter` against it.

### 5.4 `packages/domain` (ticket 07)

- **The kind:** `trackerKinds` gains `"github_issues"`; `trackerKindNames` `GitHub Issues`; the `TrackerConnection` union's arm `{ kind: "github_issues", name, account: { login, kind }, installationId, appName, access: "ready" | "needs-issues-access" | "github-not-connected", missing: readonly ("issues-write" | "issues-event" | "sub-issues-event")[], boardsCount, capabilities }`; `TrackerKindCapabilities` gains `github_issues`.
- **The connect use cases** (`use-cases/github-issues-connection.ts`), admin only, each a transaction where it writes, audited: `listConnectableInstallations` (the linked, not removed installations of every `github` connection, each with its account and the connection that holds it, if one does); `connectGitHubIssues({ installationId, name })` (refuses a held account with `site-taken`, makes the row, runs the access check through the `GitHubIssuesAccessKit` port, active or pending, `resumeBoardsInTx`); `recheckGitHubIssuesAccess`; `applyInstallationEvent` (from core: `new_permissions_accepted`, `deleted`, `suspend`, `unsuspend`); `failGitHubIssuesConnection(tx, id, reason)`; and Rename and Disconnect through m11's. The default name is `<login> Issues`.
- **The board's settings:** `boardMappingSchema` gains `labelFilter?: string` (a label name, at most 50 characters), `commentsFromAnyone?: boolean` and `project?: { projectNumber, projectNodeId, statusFieldId, options: { started, inReview, done } }` (ticket 11), each optional, so an older mapping parses. `boardRefOf(board)` (`tickets/board-ref.ts`, from Trello's contract; made here if it isn't there yet) adds `labelFilter` and `stepLabels` (the mapping's started and in-review statuses that are `label:` statuses, in that order, deduplicated) for a GitHub board. `draftBoardMapping` drafts started and in review as described in ADR 0076 section 3, done `closed:completed`, `doneBy: "ostra"`. `createStepLabels` asks the adapter to create `ostra: in progress` and `ostra: in review` and returns their statuses.
- **The key's branch form:** `ticketKeyBranchForm(key)` = lowercased, every run of characters outside `[a-z0-9-]` one `-`, trimmed; `ticketBranchNameFor` uses it. Linear's and Jira's keys come out as before (a test holds `OST-12` → `ost-12`). `ticketMagicLine` is unchanged (`Closes acme/calculator#42` is GitHub's own cross-repo form).
- **People:** `isOutsideAuthor(author, linkedMember)` = `author.outside === true` and no member links that GitHub ID; a linked member is matched per event, never stored as a link on the ticket. The automation filter gains `authors: "with-access" | "anyone"`, default `with-access` on a GitHub board and absent elsewhere; an automation's start from an outside author's ticket with `anyone` creates an outside task (`starts/outside.ts`'s path: Needs approval while the project's switch is on, `poolOnly` always). The context's comment filter (`tickets/context-comments.ts`, new) leaves out outside authors' comments on a board without `commentsFromAnyone`, and returns how many.
- **Words:** the board's "Repo", "Label filter", "Step labels", "Closed as completed / not planned / duplicate", the outside mark's "Outside the repo", the walk's steps; the audit actions `tracker.connected`, `tracker.access-granted`, `tracker.access-lost`, `tracker.step-labels-created`.
- **Docs in the same commit:** `domain-model.md` gains the GitHub Issues connection's arm (m11's lifecycle; `pending` is "Needs Issues access") and the board's statuses; `GLOSSARY.md` already has the five terms (added with this spec).

### 5.5 `packages/api` (ticket 09)

- `trackers.create` takes `kind: "github_issues"` with `installationId` and `name`; `trackers.githubIssues.installations` (admins), `.recheck` (admins); `trackers.list`/`get` include the arm: a member reads the name, the account, the state and the boards; an admin also reads `missing` and the App's settings link (`https://<web>/organizations/<owner>/settings/apps/<slug>/permissions`, or the user's), and the installation's approval link. No token, key or secret in any output.
- `boards.attachable` groups the connection's repos with their visibility; `boards.attach` takes a GitHub repo and an optional `labelFilter`; `boards.mapping` saves `labelFilter`, step labels, `commentsFromAnyone` and (ticket 11) `project`; `boards.createStepLabels` (project admins); `boards.get` returns them.
- Every ticket payload's `tracker.kind` gains `"github_issues"`, and the Inbox's and a ticket's payload gain `author: { name, outside }` (outside by `isOutsideAuthor`) and the board's visibility; "What the agent got" gains `commentsLeftOut: number`.
- Automations' procedures take and return `authors` on a GitHub board.
- `services/github-issues-access.ts` (new) implements the domain's `GitHubIssuesAccessKit` on `adapter-github`'s read-back, wired in `runtime.ts`, as `services/jira-connect.ts` does.

### 5.6 Core (ticket 08)

- `tracker/connections.ts`'s `buildTracker` gains `"github_issues"`: `new GitHubIssuesAdapter({ app, installationId, apiUrl, appBotUserId, subIssues: accessCheck.subIssues }, context)` from the row's installation's `github` connection's App credentials; `trackerKindCapabilities` gains it.
- `webhooks/process.ts`'s `github` handler: after the code host's handling, route `issues`, `sub_issues`, non-PR `issue_comment` and `installation` to `tracker/github-issues-events.ts` (new), which finds the connection and boards (section 4), enqueues the tracker job per board with the delivery's ID, applies installation events through the domain, and updates `lastEventAt`. A delivery for an installation with no GitHub Issues connection is ignored by the tracker side.
- `tracker/ingest.ts` and the polling set: `boardRefOf` with the label filter and step labels; the GitHub poll reads the issues and comments lists with `Board.pollValidators`; a transferred or deleted issue, or one that lost the label filter, leaves the board (its task keeps its link).
- `tracker/writer.ts`, `context.ts`, `refine/apply.ts`: moves with `via: []`; ostra's one comment; the context's comment filter and its count in the prompt ("2 comments by people outside the repository were left out"); a refine draft's children as sub-issues; the PR composer's line uses the full key.
- `starts/outside.ts`: an automation's start from an outside author is an outside task (ADR 0076 section 5).
- A 403 that names the Issues permission fails the connection (`issues-access-lost`) and pauses its boards; a needs-you item goes to the organization's admins.

### 5.7 Settings

None. GHES is `OSTRA_GITHUB_API_URL` (the code host's), polling reads `OSTRA_TRACKER_POLL_SECONDS`, and webhooks follow the App's own. A fresh install with only the required settings connects GitHub Issues once its App is connected: by webhooks when the App has a public webhook, by polling otherwise.

---

## 6. The capabilities row

`GITHUB_ISSUES_CAPABILITIES` (`packages/adapters/adapter-github/src/issues/github-issues-adapter.ts`):

| Capability | Value | Why |
|---|---|---|
| `agentSessions` | `false` | an App can't be assigned an issue (`§9`) |
| `agentScopes` | `[]` | no agent sessions |
| `agentSessionLink` | `false` | none |
| `subIssues` | `true` (probed per connection on GHES) | GitHub's sub-issues API (`§7`, `§13`) |
| `statusGraph` | `false` | two states and labels, no graph |
| `webhooks` | `true` | through the App's webhook (`§3`) |
| `webhookRegistration` | `false` | the App's webhook is the App's |
| `commentEdit` | `true` | ostra edits its own comment |
| `attachments` | `false` | no upload an App can call (`§12`) |
| `transitions` | `false` | a move is one `PATCH` |
| `mentions` | `false` | no address-to-user lookup (`§10`, Q370) |
| `ticketFields.acceptanceCriteria` | `false` | no such field; core writes criteria into the body |
| `ticketFiles` | `"none"` until ticket 06's finding, then as ticket 13 sets it | private repos' files (`§12`, Q369) |
| `magicWords` | `true` | `Closes owner/repo#N` (`§8`) |
| `richText` | `"markdown"` | the body is Markdown |
| `jqlFilter` | `false` | none |

The panel reads capabilities from the connection's adapter, never from its kind, except its words (`Repo`, `Issues`, `sub-issues`). A capability the adapter doesn't declare is never drawn as a disabled control: no Agent mode, no Mentions, no transition lines on a GitHub board.

## 7. Parity

### Adapter parity

| Feature | What it asks | Linear | Jira | GitHub Issues | The fakes |
|---|---|---|---|---|---|
| F-154: a board's label filter and step labels | `BoardRef.labelFilter`, `stepLabels` | ignored | ignored | applied | the fake GitHub's labels |
| F-154: an author's access | `TicketAuthor.outside` | absent | absent | reported | the fake's associations and visibilities |
| F-008/F-007: moving | `moveTicket` (`transitions` says how) | direct | by transitions | direct, one `PATCH`, `via: []` | the fake writes state, reason, labels |
| F-077: sub-issues | `subIssues` | yes | sub-tasks | yes (probed on GHES) | the fake's sub-issues |
| F-149: a ticket's files | `ticketFiles`, `downloadFile` | `all` | `all` | `none` until ticket 13 | the fake's files, if 13 builds |
| F-036: mentions | `findUsersByEmail` | yes | yes | `unsupported` | none |
| F-012: agent mode | `agentSessions` | yes | no | no | the fake Linear |
| F-042: polling | `listTickets` with `updatedSince` | yes | yes | yes, with ETags | every fake |

The tracker suite's capability cases cover every subject; the panel's words (`Sub-issues`, `Sub-tasks`) are the only place a kind's name reaches the UI.

### Runner parity

Nothing here reaches a runner: an issue's text reaches the box as every ticket's does, and the protocol doesn't change. The executor suite isn't touched.

## 8. Test seams

- **Postgres:** milestone 1's helper, a database per test file; every test that reads connections or boards also checks another organization's rows stay invisible. Ticket 07 adds a GitHub Issues connection, its board and a cached ticket to the isolation test's second organization.
- **GitHub:** one fake, the extended HTTP fake GitHub (ticket 04), for the adapter's tests, the API's connect steps, core's events and polling, the flow test, and the browser specs. It records each token's repos and permissions, so a test asserts a call's token was narrowed to one repo.
- **The access kit:** a fake `GitHubIssuesAccessKit` in `domain/testing/`, with each outcome (write, read only, events missing, removed, suspended), for the use cases' tests.
- **Time:** the poll window and the backstop read the `Clock` port.
- **Text that is data:** every test of an issue's title, body or comment holds shell syntax, prompt-like text, an HTML comment that mimics ostra's marker, a Markdown table, an unclosed code fence and a 64 KiB body, and asserts none reaches a log line or a shell command, and that a person's fake marker never makes their comment ostra's (ostra's comment is the bot's and carries the marker).
- **People:** cases for a linked member with association `NONE` (a member), an unlinked `MEMBER` (has access), an unlinked `NONE` on a public repo (outside) and on a private one (not outside), and a `CONTRIBUTOR` (outside).
- **The marks:** the existing mark test gains GitHub Issues' tile and chip.

## 9. Every ticket's checks and commit

As milestones 1 to 12 (`specs/m11-trackers-jira/spec.md`, section 10). In short:
- **Checks once, then push.** `pnpm typecheck`, `pnpm lint` and `pnpm test` for the touched packages (and their direct consumers when a shared type changes), once before each push. `pnpm check:licenses` passes. GitHub CI runs the rest; a failure from the change is fixed forward.
- **The whole-repo checks** run for tickets that touch the schema, credentials or a tracker's untrusted input: 01, 03, 04, 05, 07, 08 and 09.
- **Browser specs run once,** at the launch gate's Proof run; a fix that needs browser proof runs only its own spec file locally.
- **Proof:** each condition of F-154 has a test named with its key that exercises it through the real code path, and CI runs it. No proof file. c13 waits for the launch gate's live demo.
- **No secret in the commit,** and no token, key or issue text in a log line.
- **Dependencies:** none (section 10).
- **Stage only the ticket's own paths,** no `git add -A`, no stash. A gitmoji message of at most 50 characters, no AI attribution. Rebase onto `origin/main`, then push to `origin main`.
- **Work in a worktree** from `origin/main`, never in `c:/Users/santi/ostra`. Kill every process started, with its whole tree, and remove the worktree at the end.
- The ticket file gets its `Status:` updated and a line under `## Comments` with the commit's hash.

### 9.1 How each condition gets proved

A condition's key is its sentence's place in F-154's "done when" (`features.md`).

- c1: an installation chosen, no credential stored, every call's token narrowed to one repo, none in a box, log or payload, one connection per account, on GitHub.com and a GHES API URL (03, 04, 07, 09)
- c2: the access read before activation; the manifest's permission and events; Needs Issues access and its walk; active on `new_permissions_accepted` or Check again; failed on a lost permission, a removed or suspended installation or a disconnected App, its boards paused (05, 07, 08, 09)
- c3: events through the App's webhook, claimed once, routed by installation and repo, PR comments and ostra's echoes not acted on; polling within 60 s with ETags; the 5-minute backstop (04, 08)
- c4: a repo board, its label filter, its statuses and step labels; a move in one update with no route; Done by ostra (02, 04, 07)
- c5: `owner/repo#N` keys and stable IDs; no PR is a ticket; the branch form; the PR body's line; a transfer leaves the board (04, 07, 08)
- c6: an issue reads as a Linear ticket (body, comments, labels, first assignee, milestone, parent and sub-issues, dependencies), with priority, mentions, types and agent sessions absent, files per `ticketFiles` (04, 08, 13)
- c7: ostra's one comment edited in place; refine's body and sub-issues; every flow Linear has outside agent mode (04, 08, 09)
- c8: outside authors on public repos: the mark, the dialog's line, the automation's filter, outside tasks, comments left out with their count (02, 04, 07, 08, 09)
- c9: the tracker suite for `GitHubIssuesAdapter`, the code host suite on the shared client, no new dependency (02, 03, 04)
- c10: the picker, the three states of the page, attaching a repo with its filter and step mapping, the mark and the word (10) — **waits for** the approved targets
- c11: an organization's Project Status per step through `organization_projects`; not offered on a personal account (11, 12)
- c12: the scripted run on the fakes, in CI (15)
- c13: the live issue to PR at the launch gate (milestone 7's ticket 32, after 16)

## 10. Dependencies

**None.** `adapter-github` already depends on Octokit and its App auth; the GitHub Issues adapter uses them through the shared client. No lockfile change. If a builder wants a library (a Markdown renderer, a GraphQL client for Projects), that's a question for the maintainer before any dependency is added (`AGENTS.md`); the Projects REST API needs none.

## 11. What research leaves unverified, and how this spec handles it

`research/github-issues.md` §14 lists them; none is assumed true in the code paths above.

| Open fact | How the build handles it | Owner |
|---|---|---|
| A 304 to an installation token costs no request (`§4`) | ETags on every poll request; the fake records the remaining count unchanged; the live check reads `x-ratelimit-remaining` around a 304 and the docs say what it saw | 04, 08, 32 |
| Whether a comment moves its issue's `updated_at` (`§4`) | the poll reads the comments list too | 08 |
| Whether an installation counts as push access for labels (`§1`) | the move reads its labels back and reports a dropped one as `conflict`; the fake has a drop mode; the live check confirms | 04, 32 |
| A bot PR's keyword close, and across owners (`§8`) | Done is ostra's by default; the live check records whether GitHub closed it first | 07, 32 |
| An issue's ID after a transfer (`§7`) | a transfer leaves the board | 04, 08 |
| Files in a private repo (`§12`) | `ticketFiles: "none"`; ticket 06's spike decides; ticket 13 builds what it allows | 06, 13 |
| Whether adding an event alone asks owners to approve (`§2`) | the page re-reads both the App's events and the installation's permissions and draws only what's missing | 05, 10 |
| The sub-issues REST routes on a given GHES (`§13`) | probed per connection | 04, 08 |
| `author_association` for a private organization member (`§10`) | linked members first; nobody is outside on a private or internal repo | 07 |

**Open questions this spec raises** (in `context/open-questions.md`, each with its default; nothing waits on them): Q367 (the Projects permission in the manifest), Q368 (GitHub's issue statuses), Q369 (files after the spike), Q370 (mentions by linked login), Q371 (`@ostra` in an issue comment), Q372 (a read-only connection), Q373 (checking organization membership through the API). *Settled 2026-12-10, each by the lead on its recommendation, in ADR 0076; Q369 as `images` on github.com.*

## 12. Builders and their tickets

Five builders: **core**, **api**, **web**, **adapters** (ticket 04 may run as one agent, the GitHub Issues agent), and the **maintainer** (16). The contracts land first (01, 02, 03); ticket 04 runs beside 05 once 02 and 03 are in. Milestone 12 runs at the same time; the two touch different packages except `features.md`, `build-order.md` and `open-questions.md`, which each edits in small commits.

| # | Ticket | Builder | Blocked by | Visual |
|---|---|---|---|---|
| 01 | DB: the GitHub Issues migration | core | none | no |
| 02 | Adapter SDK: label filters, step labels, an author's access | adapters | none | no |
| 03 | adapter-github: the shared App client | adapters | none | no |
| 04 | adapter-github: the GitHub Issues adapter and the fake GitHub's issues | adapters (the GitHub Issues agent) | 02, 03 | no |
| 05 | adapter-github: the manifest, and an installation's Issues access | adapters | 03 | no |
| 06 | Spike: files in a private repo's issue | adapters | none | no |
| 07 | Domain: the kind, connecting, a repo's board, people | core | 01, 02, 05 | no |
| 08 | Core: events through the App's webhook, polling, sync and context | core | 04, 07 | no |
| 09 | API: connecting GitHub Issues, repos as boards, the ticket's author | api | 05, 07 | no |
| 10 | Web: GitHub Issues in the picker, its page, a repo's board, the Inbox | web | 09; the approved targets | yes |
| 11 | An organization's Project Status: adapter, domain, core and API | adapters, then core and api | 04, 07, 08, 09 | no |
| 12 | Web: a Project's Status on a board | web | 10, 11; the approved targets | yes |
| 13 | A private repo's files, if the spike allows | adapters | 04, 06 | no |
| 14 | Docs: GitHub Issues under Trackers | core | 09 | no |
| 15 | The scripted run on the fakes, and the ledger | core (lead) | 01 to 14 (13 if it builds) | no |
| 16 | The maintainer's steps outside the code | maintainer | none | no |

**Who starts when.**
- **core** takes 01 at once, then 07 once 02 and 05 are in, then 08 as 04 lands.
- **adapters** take 02, 03 and 06 at once, then 05; the GitHub Issues agent takes 04 once 02 and 03 are in.
- **api** takes 09 once 05 and 07 are in.
- **web** waits for the targets (section 13), then builds 10 against them while 09 lands.
- **11 and 12** come last, once the repo board works end to end.

## 13. Screens and their targets

`build-order.md`: a milestone's screens are designed first, image first, and the maintainer approves them. **GitHub Issues' targets aren't drawn yet.** A separate agent draws them in `context/brand/app-targets/m13-github-issues/`, reusing the m11 targets' shell (`app-targets/m11-trackers/`) and the panel's graphite theme. Tickets 10 and 12 may not start before the maintainer approves them. The screens:

| Target | Screen | Pattern it follows | Ticket |
|---|---|---|---|
| `trackers-picker` | The Trackers picker with GitHub Issues enabled beside Linear and Jira, GitHub's mark; Trello's and Notion's tiles as they are then | m11 `trackers.md` (`trackers-picker`) | 10 |
| `github-issues-connect` | Connecting: the list of the organization's installations (each account, its kind, its App, whether a connection holds it), the name | m11 `jira-connect.md` | 10 |
| `connection-github-issues` | The connection's page, **ready**: the account, the App, the mode (webhooks or polling), last event, its boards, Check again, Rename, Disconnect | m11 `connection-settings.md` | 10 |
| `connection-github-issues-access` | The page, **Needs Issues access**: what's missing, the two steps with their links (the App's Permissions & events, the owner's approval), the wait for GitHub, Check again | m11 `jira-connect.md`'s steps | 10 |
| `connection-github-issues-no-github` | The page, **GitHub not connected**: why, and the link to Organization › GitHub | m1 `github-not-connected` | 10 |
| `boards-attach-repo` | Attaching a repo as a board: repos grouped by connection, the public-repo line, the label filter | m11 `boards-mixed.md` (`boards-attach`) | 10 |
| `boards-github-mapping` | A repo board's mapping: Open / Closed statuses, step labels for started and in review (with "Create step labels"), done and who moves it, "Comments from anyone" | m11 `boards-mixed.md`'s Jira mapping | 10 |
| `boards-github-project` | The optional Project: the project, its Status field, an option per step; the line for a personal account's installation | the mapping's own section | 12 |
| `inbox-github` | Inbox rows from GitHub: the mark, `owner/repo#N`, labels, the outside-author mark; the start dialog's line for an outside author; "What the agent got" with comments left out | m2 Inbox, m11 `ticket-chips.md`, m9 "What the agent got" | 10 |
| `ticket-words` | The tracker words: GitHub Issues' name, "sub-issues", "On GitHub" rows on the task page (the state and labels each move wrote) | m11 `ticket-chips.md` | 10 |

## 14. Glossary and domain model

Added with this spec, in `GLOSSARY.md`: **GitHub Issues connection**, **Step label**, **Label filter**, **Outside author** and **Key's branch form**. Ticket 07 adds to `domain-model.md` the GitHub Issues connection's arm (m11's lifecycle, `pending` read as "Needs Issues access") and a repo board's statuses.
