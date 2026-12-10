# Milestone 14: GitHub Issues, complete

**Status:** spec, 2026-12-10. Tickets in `issues/`, one file each (`docs/agents/issue-tracker.md`).
**Milestone:** 14 (`context/build-order.md`). It builds on milestone 13's code as it lands and comes before milestone 7's launch gate, as milestones 8 to 13 do, so the gate's one Proof run, its one live demo and its security review run once, on a product that has it.
**Features:** F-158 (GitHub issue statuses), F-159 (issue fields and priority), F-160 (ticket types), F-161 (board filters), F-162 (commands in an issue), F-163 (mentions on GitHub), F-164 (assignees), F-165 (GitHub Project fields) and F-166 (the task on the issue), all v1. It grows F-154 (GitHub Issues), F-011 (intake rules: types, priorities, fields), F-036 (mentions), F-053 (`/ostra` on a PR) and F-077 (a refine draft's children take a type); section 2 lists them.
**The maintainer, 2026-12-10:** "how can we support github issues? you see them we should have FULL support for them", with screenshots of an organization's epics (sub-issue progress, labels, issue types, a status of Backlog, assignees), then, on the lead's list of eight gaps: "add everything in there".
**Decisions it builds on:** ADR 0076 (GitHub Issues through the organization's own GitHub App), 0013 and 0025 (trackers as adapters, each with its contract suite), 0030 (no credential in the box), 0052 (`@ostra` on a PR), 0056 (automations), 0057 (tasks from outside). **New for this spec:** ADR 0077 (GitHub Issues, complete), which amends ADR 0076, ADR 0030 (one read), ADR 0052 and ADR 0056.
**Research it rests on:** `research/github-issues-complete.md`, read 2026-12-10 from GitHub's docs, OpenAPI description and changelog, on top of `research/github-issues.md`. Each GitHub fact below names its section there (`§n`).

Terms follow `context/GLOSSARY.md`. **GitHub issue status**, **Status source**, **Board filter**, **Ticket type**, **Ticket field**, **Priority field**, **Issue command** and **Project field** are new (2026-12-10); ticket 07 brings `domain-model.md` along.

---

## 1. What this milestone ends with

A team that runs its work in GitHub Issues sees ostra treat its issues the way GitHub shows them: with their statuses, priority, type, assignees and Project fields, on boards that take exactly the issues its own searches do, and with `/ostra` in an issue's comment as the way to hand the issue to ostra.

In more words. Attaching a repo whose issues have GitHub's statuses makes them the board's statuses: ostra moves an issue to In progress when its task starts and In review when its PR opens, and Done when it merges, and a repo without statuses keeps milestone 13's step labels. Each issue's Priority, its other issue fields and its type come with it: the Inbox shows the type and orders by priority, the agent reads the fields, and intake rules take "Bugs with Priority High". A board takes issues by a filter that GitHub's own search syntax can fill (`label:epic -label:blocked type:Bug`). The Inbox shows every assignee and has "Assigned to me"; a new board assigns the issue to whoever drives its task. A member types `/ostra fix the flaky login test` in an issue's comment, ostra reacts 👀, starts the task and names it in its one comment and in an artifact on the issue; the same comment later steers or reopens it. ostra mentions members by their linked GitHub login. A board on an organization's repo can read its Projects' fields, such as Iteration and the Project's Status, to show and to filter by. The agent's context gains the issue's "relates to" links, and links into the owner's other repos show.

### What milestone 13 leaves that this starts from

Read from the code on `main` on 2026-12-11, so builders don't rebuild what exists:

- **The GitHub Issues adapter** (`packages/adapters/adapter-github/src/issues/github-issues-adapter.ts`), with `GITHUB_ISSUES_CAPABILITIES`, statuses from state and step labels (`statuses.ts`), ostra's one comment (`links-comment.ts`), images (`issue-images.ts`), the Project Status write (`setProjectStatus`), and the fakes (`fake-github.ts`, `fake-issues.ts`, `fake-projects.ts`). A ticket's `priority` is `null`, its `assignee` the first of `assignees`, its `trackerProject` the milestone.
- **The tracker contract** (`packages/adapter-sdk/src/tracker/base.ts`, `capabilities.ts`): `Ticket` has `labels`, one `assignee`, `priority` on Linear's 1 to 4 scale, `trackerProject` and `author`; `BoardRef` has `labelFilter` and `stepLabels`.
- **Jira** already fetches `issuetype` and `priority` (`adapter-jira/src/jira-adapter.ts`, `TICKET_FIELDS`), and uses `issuetype` only for its sub-task rule.
- **The domain:** a board's mapping (`tickets/board-mapping.ts`) with `labelFilter`, step labels, `commentsFromAnyone` and `project`; `boardRefOf` (`tickets/board-ref.ts`); people (`tickets/authors.ts`, `context-comments.ts`); an intake rule's filter (`automations/intake-filter.ts`: labels any or all, excluded labels, status, assignees, boards, tracker projects, authors), strict and pure over the cached ticket; `@ostra`'s parser `ostraMentionText` (`use-cases/pr-comments.ts`).
- **Core:** the App's issue events routed to their connection and boards (`tracker/github-issues-events.ts`), ingest (`tracker/ingest.ts`), the context (`tracker/context.ts`), `@ostra` on a PR (`code-host/pr-comments.ts`).
- **The panel:** a GitHub board's mapping (`components/boards/github-mapping.tsx`), the Inbox (`components/inbox/inbox-view.tsx`), the automation editor (`components/automations/automation-editor.tsx`), "What the agent got" (`components/tasks/attachments/ticket-context-message.tsx`).
- **Milestone 13's open tickets** (12, the web Project Status; 14, docs; 15, the scripted run; 16, the maintainer's steps) land on their own. This milestone's tickets that touch the same files (11, 13, 14) start after them.

### What is in, and what is not

**In:**
- GitHub's issue statuses as a board's status source: the probe, the mapping by category, moves, events, the fallback (F-158);
- issue fields: values in the context and the Inbox, a priority field and its mapping, Priority on a refine draft's issues (F-159);
- ticket types for GitHub and Jira, in the cache, the Inbox, filters and a refine draft's children (F-160);
- a GitHub board's filter, the shared ticket conditions with intake rules, and "Paste a GitHub search" (F-161);
- issue commands: `/ostra` and `@ostra` in an issue's comment start, steer or reopen; 👀; replies to unlinked teammates; `/ostra` on PRs too (F-162);
- mentions by linked GitHub login (F-163);
- every assignee, "Assigned to me", assigning the driver on all three trackers (F-164);
- reading an organization's Projects' fields for a board (F-165);
- a `link` artifact for the task, "relates to" in the context, the wider read token for an issue's links (F-166);
- the docs: the GitHub Issues page grows; F-053's page teaches `/ostra`.

**Not in:**
- GitHub's repository boards and saved views, which have no API (`§9`);
- issue templates and forms (files in `.github/ISSUE_TEMPLATE`, `§9`);
- GitHub's suggestions preview (`suggest`, `rationale`, `confidence`, `§9`) and pinned comments;
- `plan` artifacts: a refine task's plan stays its ticket's body;
- Project webhooks, which Apps don't get (`§8`), and GraphQL;
- a personal account's Projects (ADR 0076);
- assigning the issue to ostra itself, which GitHub doesn't allow an App (ADR 0076);
- board filters on Linear and Jira, whose boards are a team and a project (ADR 0077 section 4).

### On this machine

As milestones 1 to 13: everything is proved against the extended fake GitHub (and the Jira and Linear fakes for types and assigning), in CI. The live checks are part of milestone 7's ticket 32, the launch gate's one live demo, on the test organization `ostra-test` with the test App, which needs no new credential (ticket 15).

---

## 2. The features, and where they live

| F-ID | What this spec builds | Packages | Tickets |
|---|---|---|---|
| F-158 GitHub issue statuses | The probe, statuses by category, moves by status, events, the fallback, archived labels | `adapter-sdk`, `adapter-github`, `domain`, `apps/core`, `api`, `apps/web` | 02, 03, 07, 08, 09, 11 |
| F-159 Issue fields and priority | Values on the ticket, the priority field and its mapping, fields seen and the optional grant, Priority on refine's issues | `db`, `adapter-sdk`, `adapter-github`, `domain`, `apps/core`, `api`, `apps/web` | 01, 02, 04, 07, 08, 09, 11, 12 |
| F-160 Ticket types | `Ticket.type` on GitHub and Jira, the cache, the Inbox, filters, a child type | `db`, `adapter-sdk`, `adapter-github`, `adapter-jira`, `domain`, `apps/core`, `api`, `apps/web` | 01, 02, 04, 06, 07, 08, 09, 11, 12 |
| F-161 Board filters | The shared ticket conditions, a GitHub board's filter, the search parser | `adapter-sdk`, `domain`, `apps/core`, `api`, `apps/web` | 02, 07, 08, 09, 11, 12 |
| F-162 Commands in an issue | `/ostra` and `@ostra` in an issue's comment, 👀, replies, `/ostra` on PRs, the scripted run | `adapter-sdk`, `adapter-github`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 02, 04, 07, 08, 09, 12, 13, 14 |
| F-163 Mentions on GitHub | `mentionFor`, mentions by linked login | `adapter-sdk`, `adapter-github`, `adapter-linear`, `adapter-jira`, `domain`, `apps/core`, `apps/web` | 02, 04, 06, 07, 08, 12, 15 |
| F-164 Assignees | Every assignee, "Assigned to me", assigning the driver on three trackers | `db`, `adapter-sdk`, all three tracker adapters, `domain`, `apps/core`, `api`, `apps/web` | 01, 02, 04, 06, 07, 08, 09, 11, 12 |
| F-165 GitHub Project fields | Reading picked Projects' items and fields, the grant, filters | `db`, `adapter-sdk`, `adapter-github`, `domain`, `apps/core`, `api`, `apps/web` | 01, 02, 05, 07, 08, 09, 11, 12 |
| F-166 The task on the issue | The task's artifact, "relates to", the wider read token | `adapter-sdk`, `adapter-github`, `apps/core` | 02, 04, 08 |

**Rows this spec touches without finishing:**
- **F-154 (GitHub Issues)**: its label filter becomes one condition of the board filter, and its condition c6's "priority, mentions, types … absent" no longer holds for priority, mentions and types. Its row gets a dated note in ticket 14. No new status.
- **F-011 and F-106 (intake rules, schedules)** take types, priorities, fields and Project fields, through the shared conditions. No new status.
- **F-036 (notifications)** mentions on GitHub through `mentionFor`. No new status.
- **F-053 (`@ostra` on a PR)** takes `/ostra` too, and its docs teach it. No new status.

**Built in from the first milestone** (`build-order.md`), checked again by ticket 14: organization-scoped data (four nullable columns on the ticket cache, JSON keys on a board's mapping and an automation's filter, no new table); the event log and the durable queue (each new write is a job); no credential in the box (the wider read token lives in core's memory); one adapter, one contract suite (the suite grows, every subject passes); strict typing, dark first, responsive, English in message files, milestone 7's keyboard walk and contrast check on the new screens.

---

## 3. The proof

Lean, as milestone 13's: no milestone demo, no proof file.

- **Tests are the proof.** Each condition has a test named with its key (`it("F-158/c3: ...")`) through the real code path, against the extended fakes and the tracker contract suite, and CI runs it.
- **The scripted run is a test in CI** (ticket 14, F-162/c7): `apps/core/src/tracker/github-issues-complete-flow.test.ts`, in milestone 13's flow test's shape. On the fake GitHub with a real Postgres and the jobs: a repo with statuses is attached and its board drafts In progress, In review and Done; an issue of type Bug with Priority High arrives by webhook and an intake rule for "Bugs, Priority High or Urgent" would take it, but the rule is off; a linked member comments `/ostra fix it`; ostra reacts 👀, starts a code task driven by that member, assigns the issue to them, adds its artifact and names the task in its comment; the issue moves to In progress; the PR opens and it moves to In review; the PR merges and it's Done; a second `/ostra` comment reopens the task; an outside author's `/ostra` on a public repo starts nothing. Then the same board with statuses withdrawn (the fake's probe answers 404): it falls back to step labels and the next move works.
- **The browser specs** of tickets 11 and 12 run in the launch gate's one Proof run, as every milestone's do.
- **The live checks** (ticket 15, in milestone 7's ticket 32): on `ostra-test/test1`, an issue with a GitHub status and a Priority, started by an `/ostra` comment, moved to In progress and closed as Done by its PR; whether the member mentioned in ostra's comment got a notification (F-163/c3); and the facts only GitHub shows (section 11).

---

## 4. How it fits together

```
 GitHub ─webhook─▶ core (as milestone 13): issues.{status_changed, typed, untyped, field_added,
   │                field_removed, assigned, unassigned} → the tracker job (fetch, ingest);
   │                issue_comment.created on an issue → issue-commands.ts
 core ──poll──▶ the issues list per board, as milestone 13 (ETags), the filter evaluated by ostra;
   │             each picked Project's items for the board's repo (ETags), every poll period;
   │             GET /repos/{o}/{r}/planning-statuses on each connection check
 core ──▶ GitHubIssuesAdapter: PATCH {status} or labels; PUT issue-field-values; POST assignees;
   │       POST …/reactions; POST/PATCH …/artifacts; reads of links with the wider read token
 browser ──▶ apps/web: a GitHub board's Statuses, Filter, Priority and fields, Projects, People;
            the Inbox's type, priority, status, assignees and "Assigned to me"; What the agent got
            └─ tRPC: boards.mapping(statusSource, filter, priorityField, childType, projectsRead,
               assignDriver), boards.parseGitHubSearch, boards.fields / types / projectFields,
               inbox.list(assignedToMe), inbox rows with type, priority, assignees, fields
```

**The flows:**
- **Attaching a repo** (tickets 03, 07, 09). `boards.attachable` reports each repo's status source availability from the probe. `boards.attach` drafts the mapping: `statusSource: "statuses"` when the probe found them, its started, in-review and done by category; else milestone 13's step labels. A new board's `assignDriver` is `true` (Q390); a board attached before this milestone parses with it absent, read as `false`.
- **A move** (tickets 03, 08). Ticket sync's `moveTicket(board, ref, target, mapping)`: on a `statuses` board the adapter reads the repo's statuses (cached for the poll period), writes `PATCH {status: <name>}`, and reads the issue back; on a `labels` board, milestone 13's write. A 404 from the probe, or a `422` that names `status`, turns into the fallback (section 5.4), audited `tracker.status-source-fallback`.
- **An issue event** (ticket 08). The `issues` actions above route as milestone 13's do: the job fetches the issue, ingests it with its type, fields, assignees and status, and the board's filter decides whether it's the board's.
- **A poll** (tickets 05, 08). Milestone 13's issues poll, then, for a board that reads Projects, `listProjectItems(board, project, fieldIds)` per picked Project with its ETag, joined to cached tickets by the issue's ID, stored as the ticket's `projectFields`; a change re-evaluates the filter and intake.
- **An issue command** (tickets 07, 08). `issue_comment.created` on an issue (not a PR) of an attached board: `parseIssueCommand(body)` (the `/` and `@` forms, F-053's rules); the commenter is matched to a member by `githubUserId`; the domain's `decideIssueCommand(member, ticket, project)` answers `start(kind)`, `message`, `reopen`, `reply-link-your-account` (once per issue, kept on the cached ticket) or `ignore`; core reacts 👀 for the first three, then starts, sends or reopens through the existing use cases, and ostra's comment and artifact name the task. Every outcome is audited (`tracker.issue-command`, with the outcome, IDs only).
- **Assigning the driver** (tickets 06, 07, 08). On a task's start from a ticket and on a takeover, when the board's `assignDriver` is on: `mentionFor`'s identity lookup gives the driver's tracker user; `assignTicket(board, ref, { add: [user] })`; the answer read back. A miss is a line in the task's thread ("Not assigned on GitHub: Ana's GitHub account isn't linked"), never a failure.
- **Mentions** (tickets 06, 08). Where core writes a member's mention into ostra's comment (F-036), it asks `mentionFor(member)`; GitHub answers `@<linked login>` or `null`, Linear and Jira their address match.
- **The context** (tickets 04, 08). The parent, sub-issues, blocked-by, blocking and relates-to are read with the installation-wide Issues read token; the Fields block and the Project fields join the ticket's text; outside authors' comments stay out as in milestone 13.

---

## 5. The contracts

Every change is **additive**: an optional field, a nullable column, a new optional JSON key, a method with a base answer. Each lands as one small commit that updates every caller and every adapter in the same commit.

### 5.1 `packages/db` (ticket 01)

One migration after the latest on `main`, `<timestamp>_github_issues_complete`, on the ticket cache (`Ticket`):

| Column | What |
|---|---|
| `typeId`, `typeName` (String, null) | the ticket's type (F-160) |
| `assignees` (Json, null) | every assignee, `[{ id, name }]`, at most 10; `assigneeId` stays the first (F-164) |
| `fields` (Json, null) | the ticket's fields, `[{ name, type, value }]`, values as text, numbers or ISO dates (F-159) |
| `projectFields` (Json, null) | the picked Projects' field values, `[{ projectNumber, field, value }]` (F-165) |
| `commandReplyAt` (DateTime, null) | when ostra last replied "link your account" on this issue (F-162, once per issue) |

No row is rewritten. Board settings and automation filters are JSON parsed by the domain, so they need no column. The migration's test runs it over a milestone 13 database and checks every row reads back unchanged and the isolation test passes.

### 5.2 `packages/adapter-sdk` (ticket 02)

Implemented by Linear, Jira, GitHub Issues, the in-memory fakes and the tiny tracker in the same commit (adapter parity). Each new field is optional.

- **Capabilities** gain `ticketTypes`, `boardFilter`, `assign` and `commentCommands` (booleans), with section 6's values.
- **`Ticket`** gains `type?: { id, name } | null`, `assignees?: readonly { id, name }[]`, `fields?: readonly TicketField[]` (`{ name, type: "text" | "date" | "single_select" | "multi_select" | "number", value: string | number | readonly string[] | null, visible?: boolean }`, `visible: false` when the tracker hides it) and `projectFields?: readonly ProjectFieldValue[]`.
- **`BoardRef`** gains `statusSource?: "statuses" | "labels"`, `filter?: TicketConditions` (only a `boardFilter` tracker reads it) and `priorityField?: { name, options: Record<string, 1 | 2 | 3 | 4> }`.
- **Methods, each answering `unsupported` in the base class:** `probeStatuses(board)`; `listTicketTypes(board)`; `listFields(board)` (seen or defined, with `source`); `setTicketFields(board, ref, values)`; `assignTicket(board, ref, { add })`; `react(board, commentRef, "eyes")`; `listProjectItems(board, project, fieldIds, validator)`; `mentionFor(identities)`, whose base answers through `findUsersByEmail` so Linear and Jira keep working unchanged.
- **The tracker contract suite gains** cases keyed `F-158/c2` (statuses by category on a subject that has them), `F-160/c1` (a subject declaring `ticketTypes` reports a type, one that doesn't reports none), `F-164/c1` (every assignee, the first as `assignee`), `F-164/c3` (`assignTicket` adds without removing, where `assign`), `F-163/c1` (`mentionFor` by link on GitHub, by address elsewhere) and the capability cases.
- **`TicketConditions`** is the schema of section 5.5, exported from the domain and named here only as a type.

### 5.3 `packages/adapters/adapter-github` (tickets 03, 04, 05)

**Statuses (ticket 03).** `probeStatuses` = `GET /repos/{o}/{r}/planning-statuses` (Issues read): 200 → the list, 404 → none. `listStatuses` on a `statuses` board: each GitHub status as `{ id: "status:<id>", name, category }` with section 1's category map (ADR 0077 section 1), `vendorType` the GitHub category; an issue's status from `issue.status.id`, else from its state and reason. `moveTicket` to a `status:` target: the name from the list, `PATCH {status}`, the answer's `status.id` compared, a mismatch `conflict`. A move to a step label the repo has archived is `conflict` naming it. The fake gains planning statuses per repo (with a switch to 404), `status` on issues, `status_changed` deliveries, `Draft` with no category, and archived labels.

**Fields, types, people, reactions, artifacts, links (ticket 04).** `getTicket` and `listTickets` read `type`, `assignees` (all) and `issue_field_values` from the issue (`§2`, `§3`, `§5`); `priority` from `BoardRef.priorityField`; a Restricted field missing on a public repo is `visible: false`. `listTicketTypes` = `GET /repos/{o}/{r}/issue-types` (Metadata read). `listFields`: with "Issue Fields: read" granted, `GET /orgs/{org}/issue-fields` (`source: "defined"`); else the fields seen on the board's cached tickets, passed in by core (`source: "seen"`). `setTicketFields` = `PUT …/issue-field-values`, read back. `createTicket` takes `type` and `fields` (a refine draft's Priority and child type), read back. `assignTicket` = `POST …/assignees`, read back. `react` = `POST …/comments/{id}/reactions` with `eyes`. `linkTask` adds or updates one `link` artifact (`POST`/`PATCH …/issues/{n}/artifacts`, found by its URL), and on a 404 for the route keeps the comment alone (GHES before 3.25). The context reads `parent`, `sub_issues`, `blocked_by`, `blocking` and `relates_to` with a token minted for `{ issues: "read" }` over the installation's repos (no `repositories` narrowing), and only those reads. `mentionFor` answers `@<githubLogin>` for a member with a link, else `null`. The fake gains types, field values and definitions (with the organization permission), several assignees with silent drops without push access, reactions, artifacts, relates-to, and the token-scoped filtering of relationship lists (`§9`).

**Projects (ticket 05).** `listProjectItems(board, project, fieldIds, etag)` = `GET /orgs/{org}/projectsV2/{number}/items?fields=<ids>&q=repo:<owner/repo>&per_page=100`, paged by its cursor, each item's issue ID and field values parsed loosely (vendor format: single-select by option name, iteration by title, number, date and text as given, anything else as its text); a 304 is "unchanged". The token holds `organization_projects: read` alone. `listProjectFields` (milestone 13) answers every field, not only single-selects. The fake gains item field values of each type and ETags.

### 5.4 `packages/adapters/adapter-jira` and `adapter-linear` (ticket 06)

- **Jira:** `ticketTypes: true`; `Ticket.type` from `issuetype` (`{ id, name }`); `listTicketTypes` from the project's issue types; `assign: true`, `assignTicket` sets `assignee` to the account the address matches (one assignee: `add` of a second replaces the first only when the board's setting says so, otherwise leaves it and answers `kept`); `assignees` is `[assignee]`.
- **Linear:** `ticketTypes: false`; `assign: true`, `assignTicket` sets the assignee by the user the address matches, with the same one-assignee rule; `assignees` is `[assignee]`.
- Both keep `findUsersByEmail`, so `mentionFor`'s base answer is theirs. Their contract suites pass with the new cases.

### 5.5 `packages/domain` (ticket 07)

- **Ticket conditions** (`tickets/ticket-conditions.ts`, new): milestone 13's intake filter's conditions moved here and grown, strict (a format ostra owns): `labels` (any, all), `excludeLabels`, `types` (any of), `excludeTypes`, `milestones` (any of, or `none`), `assignees` (milestone 6's conditions, matched against any of the ticket's assignees), `priorities` (any of 1 to 4, or `none`), `fields` (`{ name, op: "is" | "any-of" | "set" | "not-set", values }`), `projectFields` (`{ projectNumber, field, op, values }`), `authors`, `status`. `matchesConditions(conditions, ticket, context)` is pure over the cached ticket. `intakeFilterSchema` keeps its own keys (`boardIds`, `trackerProjectIds`) and spreads the conditions, so a stored filter parses unchanged.
- **The board's settings** (`tickets/board-mapping.ts`), each optional: `statusSource`, `filter` (ticket conditions; a stored `labelFilter` reads as `labels: { mode: "all", names: [labelFilter] }`), `priorityField`, `childType`, `projectsRead` (`[{ projectNumber, projectNodeId, fieldIds }]`), `assignDriver`. `boardRefOf` passes `statusSource`, `filter` and `priorityField`. `draftBoardMapping` drafts statuses by category when the probe found them, and `assignDriver: true` (Q390).
- **The search parser** (`tickets/github-search.ts`, new): `parseGitHubSearch(text)` → `{ ok: true, conditions } | { ok: false, refused: [qualifier] }` for ADR 0077 section 4's qualifiers, quoted values, `-` negation where GitHub has it, at most 256 characters; pure, with GitHub's own examples as tests.
- **Issue commands** (`use-cases/issue-commands.ts`, new): `parseIssueCommand(body)` (F-053's `ostraMentionText`, generalized to `/ostra` and `@ostra`, and `refine` as the first word; F-053's PR comments use it too); `decideIssueCommand({ commenter, member, ticket, liveTask, project, repoVisibility })` answers section 4's outcomes, with Q391's reply rule and Q392's kinds.
- **Assigning and mentions:** `driverIdentity(member)` gives `mentionFor` its identities (emails, the GitHub link); `shouldAssignDriver(board, event)` for a start and a takeover.
- **Words:** "GitHub statuses", "Step labels", "Status source", the fallback's line, "Paste a GitHub search", the refused-qualifier line, "Priority field", "Child type", "Projects to read", "Assign the ticket to whoever drives the task", the command's reply, "Assigned to me"; audit actions `tracker.status-source-fallback`, `tracker.issue-command`, `tracker.assigned`, `tracker.fields-written`.
- **Docs in the same commit:** `domain-model.md` gains a ticket's type, assignees and fields, and a board's status source and filter.

### 5.6 `packages/api` (ticket 09)

- `boards.attachable` returns each repo's `statuses: boolean`; `boards.mapping` saves section 5.5's settings, checking a priority field and its options, a child type, and Projects to read against what the board's tracker lists; `boards.parseGitHubSearch` (project admins); `boards.fields`, `boards.types`, `boards.projectFields`.
- The Inbox's and a ticket's payloads gain `type`, `priority`, `assignees`, `fields` (the board's picked ones), `projectFields` and, on a statuses board, the GitHub status's name and category; `inbox.list` takes `assignedToMe`, matched by the member's linked accounts.
- The connection's walk gains `issue-fields-read` and `organization-projects-read` as optional grants, named when a board's settings need them.
- Automations' procedures take the grown conditions. No token, key or field definition beyond names and options leaves the API.

### 5.7 Core (ticket 08)

- `tracker/github-issues-events.ts` routes the new `issues` actions as milestone 13's; `issue_comment.created` on an issue goes to `tracker/issue-commands.ts` (new), after milestone 13's ingest.
- `tracker/ingest.ts` stores type, assignees, fields and Project fields, and evaluates the board's filter (a ticket that stops matching leaves the board, as a lost label filter does).
- The poll adds `tracker.project-items` per board that reads Projects; the connection check adds the statuses probe per board.
- `tracker/writer.ts`: moves on a statuses board, the fallback, assigning the driver on start and takeover, `mentionFor` in ostra's comment, the task's artifact; `refine/apply.ts`: the child type and Priority on created issues.
- `tracker/context.ts`: the Fields block, the Project fields, relates-to, the wider read token for links.
- `code-host/pr-comments.ts` uses `parseIssueCommand`, so `/ostra` works on PRs.

### 5.8 Settings

None. Every new board setting defaults to what a milestone 13 board does, except `assignDriver` on new boards (Q390). A fresh install with only the required settings works as before.

---

## 6. The capabilities row

| Capability | GitHub Issues | Jira | Linear | Why |
|---|---|---|---|---|
| `ticketTypes` | `true` | `true` | `false` | issue types (`§3`); Jira's issue types; Linear has none |
| `boardFilter` | `true` | `false` | `false` | ostra evaluates a GitHub board's filter (ADR 0077 section 4); the others' boards are a team or a project |
| `assign` | `true` | `true` | `true` | `POST …/assignees` (`§5`); each tracker's assignee |
| `commentCommands` | `true` | `false` | `false` | issue commands (ADR 0077 section 6); Linear has agent mode (F-012) |
| `mentions` | `true` (was `false`) | `true` | `true` | by linked login (ADR 0077 section 7) |
| `statusGraph`, `transitions` | `false` | as today | as today | a status is one `PATCH` |

The panel reads capabilities from the connection's adapter, and draws no disabled control for one a tracker lacks.

## 7. Parity

### Adapter parity

| Feature | What it asks | Linear | Jira | GitHub Issues | The fakes |
|---|---|---|---|---|---|
| F-158 statuses | `probeStatuses`, `BoardRef.statusSource` | `unsupported` (its statuses are its own) | `unsupported` (transitions) | yes, probed per repo | the fake's planning statuses |
| F-159 fields, priority | `Ticket.fields`, `priority` | priority (its own), no fields | priority (its own), no fields | both | the fake's field values |
| F-160 types | `ticketTypes`, `Ticket.type` | none, declared | issue types | issue types | Jira's and GitHub's fakes |
| F-161 board filter | `boardFilter`, `BoardRef.filter` | not declared | not declared | yes | GitHub's fake |
| F-162 commands | `commentCommands`, `react` | not declared (agent mode) | not declared | yes | GitHub's fake |
| F-163 mentions | `mentionFor` | by address | by address | by linked login | all three |
| F-164 assignees | `assignees`, `assign`, `assignTicket` | one, assigns | one, assigns | up to 10, adds | all three |
| F-165 Project fields | `listProjectItems` | `unsupported` | `unsupported` | organizations only | GitHub's fake |
| F-166 artifact, links | `linkTask`, the context | as today | as today | artifact and relates-to | GitHub's fake |

Intake rules' new conditions apply to every tracker: a condition on types never matches a Linear ticket, which has none, and the editor offers only what the board's tracker declares.

### Runner parity

Nothing reaches a runner: the ticket's fields reach the box as its text does, and the protocol doesn't change.

## 8. Test seams

- **Postgres:** milestone 1's helper; ticket 01 adds a ticket with a type, assignees and fields to the isolation test's second organization.
- **GitHub:** one fake, the extended HTTP fake GitHub (tickets 03, 04, 05), for the adapter, core, the API, the flow test and the browser specs; it records each token's repos and permissions, so a test asserts the links' read token is read-only and every write's token is one repo.
- **Jira and Linear:** their fakes gain types and assigning (ticket 06).
- **Text that is data:** every command test holds shell syntax, prompt-like text, `/ostra` inside a code fence (not a command), `/ostra` mid-sentence (not a command), a fake marker of ostra's comment and a 64 KiB body; no field value, comment or type name reaches a log line.
- **People:** a linked member, an unlinked `MEMBER` (one reply, then none), an outside author on a public repo (nothing), a non-member with a link to another organization (nothing).
- **Search syntax:** GitHub's documented examples, quotes, negations, an unknown qualifier, 257 characters.

## 9. Every ticket's checks and commit

As milestone 13's section 9:
- **Checks once, then push:** `pnpm typecheck`, `pnpm lint` and `pnpm test` for the touched packages and their direct consumers when a shared type changes. `pnpm check:licenses` passes.
- **The whole-repo checks** for tickets that touch the schema, credentials or a tracker's untrusted input: 01, 02, 04, 07 and 08.
- **Browser specs run once,** at the launch gate's Proof run; a fix runs only its own spec file locally.
- **Proof:** each condition's test is named with its key; no proof file.
- **No secret in the commit,** and no token, key, issue text or field value in a log line.
- **Dependencies:** none (section 10).
- **Stage only the ticket's own paths,** no `git add -A`, no stash, a gitmoji message of at most 50 characters, no AI attribution; rebase onto `origin/main`, push to `origin main`.
- **Work in a worktree** from `origin/main`, never in `c:/Users/santi/ostra`; kill every process started; remove the worktree at the end.
- The ticket file gets its `Status:` updated and a line under `## Comments` with the commit's hash.

### 9.1 How each condition gets proved

A condition's key is its sentence's place in its row's "done when" (`features.md`).

- **F-158:** c1 the probe and the default source (03, 07, 09); c2 statuses by category, the draft (02, 03, 07); c3 one `PATCH`, already there, conflict, no status (03, 08); c4 events in any order (08); c5 the fallback, GHES (03, 08); c6 archived labels (03, 11)
- **F-159:** c1 values from the issue, the context, the Inbox's fields (04, 08, 12); c2 the priority field and its mapping, the Inbox's order, intake (04, 07, 08); c3 fields seen, the optional grant (04, 09, 11); c4 Priority on refine's issues (04, 08); c5 hidden values, GHES (04)
- **F-160:** c1 types on GitHub and Jira, none on Linear, the cache and the panel (01, 02, 04, 06, 12); c2 filters by type (07); c3 the child type (04, 08); c4 `typed` and `untyped` (08); c5 Metadata read alone (04)
- **F-161:** c1 the filter's conditions, leaving the board (07, 08); c2 evaluated by ostra, milestone 13's label filter (07, 08); c3 the search parser (07, 09, 11); c4 one schema for intake rules (07); c5 the capability (02, 11)
- **F-162:** c1 start from a comment, refine (07, 08); c2 steer and reopen (08); c3 👀 and the comment (04, 08); c4 outsiders, non-members, the one reply (07, 08); c5 `/ostra` taught, on PRs too (08, 12, 13); c6 the capability (02); c7 the scripted run (14)
- **F-163:** c1 `mentionFor` by link and by address (02, 04, 06, 08); c2 no link, the panel's line (08, 12); c3 the live notification (15, in milestone 7's ticket 32)
- **F-164:** c1 every assignee (02, 04, 06); c2 "Assigned to me" (09, 12); c3 assigning the driver on three trackers (06, 07, 08, 11); c4 a miss said in the task (08)
- **F-165:** c1 Projects read, shown, filtered (05, 07, 08, 11, 12); c2 polled with ETags, unreadable values as text (05, 08); c3 the read grant, personal accounts (09, 11); c4 the status sync line (11)
- **F-166:** c1 the artifact, GHES (04, 08); c2 relates-to (04, 08); c3 the wider read token and one-repo writes (04)

## 10. Dependencies

**None.** Octokit's REST client covers every route here; no GraphQL client, search library or Markdown parser is added. A builder who wants one asks the maintainer first (`AGENTS.md`).

## 11. What research leaves unverified, and how this spec handles it

`research/github-issues-complete.md` §10 lists them; none is assumed true in the paths above.

| Open fact | How the build handles it | Owner |
|---|---|---|
| The `Draft` status's category (`§1`) | an unknown category is `open`, shown by name | 03 |
| Whether statuses can be switched off per repo (`§1`) | the probe on every connection check, and the fallback | 03, 08 |
| A token key for "Issue Fields" (`§2`) | fields seen by default; the definitions only with the grant, on an unnarrowed organization call | 04 |
| The `field_slug` rule of the list filter (`§2`) | fields are filtered by ostra, never in the list's query | 07 |
| A Restricted value on a public repo (`§2`) | `visible: false`, never "empty"; the live check reads one | 04, 15 |
| `labels=a,b` meaning both or either (`§4`) | at most one label in the list's query; the rest in ostra | 08 |
| Whether `issues: write` counts as push access for type, fields, assignees (`§3`, `§5`) | every write is read back; a drop is reported; the live check confirms | 04, 15 |
| Whether a mention in the App's comment notifies (`§6`) | F-163/c3 is a live condition | 15 |
| Value shapes of iteration, number, date, text in Project items (`§8`) | loose schemas; an unknown shape shows as text | 05 |
| Whether the App can comment on a locked issue (`§9`) | a 403 on a locked issue is `invalid-input`, said in the task | 04, 08 |
| Whether GitHub's status sync on a Project fights ostra's two writes (`§9`) | the board's line; both writes map the same step | 11, 15 |

**Open questions this spec raises** (in `context/open-questions.md`, each with its default, which the spec builds; nothing waits on them): Q389 (the "Issue Fields" grant), Q390 (assigning the driver by default), Q391 (replies to commands ostra won't act on), Q392 (what a command starts), Q393 (`/ostra` over `@ostra`, since a GitHub user `ostra` exists), Q394 (the wider read token for an issue's links).

## 12. Builders and their tickets

Five builders: **core**, **api**, **web**, **adapters**, a **design** agent for the targets, and the **maintainer** (15). The contracts land first (01, 02); 03, 04 and 05 run beside each other once 02 is in, with 06 beside them.

| # | Ticket | Builder | Blocked by | Visual |
|---|---|---|---|---|
| 01 | DB: the ticket cache's type, assignees, fields and Project fields | core | none | no |
| 02 | Adapter SDK: the contract additions and the suite's cases | adapters | none | no |
| 03 | adapter-github: GitHub's issue statuses | adapters | 02 | no |
| 04 | adapter-github: types, fields, assignees, reactions, the artifact and an issue's links | adapters | 02 | no |
| 05 | adapter-github: reading Projects' fields | adapters | 02 | no |
| 06 | adapter-jira and adapter-linear: types, assignees and assigning | adapters | 02 | no |
| 07 | Domain: ticket conditions, the search parser, a board's settings, commands, assigning | core | 01, 02 | no |
| 08 | Core: events, ingest, Projects polling, commands, assigning, mentions, the context | core | 03, 04, 05, 06, 07 | no |
| 09 | API: a board's settings, the parser, lists, the Inbox's payloads | api | 07 | no |
| 10 | The design targets | design | none | yes (images) |
| 11 | Web: a GitHub board's statuses, filter, fields, Projects and people | web | 09, 10 approved, milestone 13's ticket 12 | yes |
| 12 | Web: the Inbox, the ticket's context, the automation editor, commands | web | 09, 10 approved | yes |
| 13 | Docs: GitHub Issues, complete | core | 09, milestone 13's ticket 14 | no |
| 14 | The scripted run on the fakes, and the ledger | core (lead) | 01 to 13, milestone 13's ticket 15 | no |
| 15 | The maintainer's steps and the live checks | maintainer | none | no |

**Who starts when.**
- **adapters** take 02 at once, then 03, 04, 05 and 06 side by side.
- **core** takes 01 at once, then 07 once 02 is in, then 08 as the adapters land.
- **api** takes 09 once 07 is in.
- **design** takes 10 at once; **web** waits for the maintainer's approval of its targets, then builds 11 and 12 while 09 lands.

## 13. Screens and their targets

`build-order.md`: a milestone's screens are designed first, image first, and the maintainer approves them. **Milestone 14's targets aren't drawn yet.** Ticket 10's design agent loads the `ui-taste` skill first, then `brand/brief.md`, `brand/app-design.md` and milestone 13's approved targets (`brand/app-targets/m13-github-issues/`), and draws them in `context/brand/app-targets/m14-github-issues-complete/`, in the panel's graphite theme. Tickets 11 and 12 may not start before the maintainer approves them.

Written for a product person first (`AGENTS.md`'s audience): plain words on the surface, IDs, categories and permissions behind Details, GitHub's own words where people know them (Backlog, In progress, Priority, Bug), and no disabled control for a capability a tracker lacks.

| Target | Screen | Pattern it follows | Ticket |
|---|---|---|---|
| `inbox-github-complete` | Inbox rows from a GitHub board: the type as a small chip, Priority as ostra's priority mark, the GitHub status (Backlog, In progress) where the board uses statuses, up to three assignees' avatars and "+n", a parent's sub-issue progress (`3 / 11`), the outside mark; the "Assigned to me" filter; one row opened, with its fields under Details | m13 `inbox-github`, m2 Inbox | 12 |
| `board-github-statuses` | A repo board's Statuses: the status source (GitHub statuses or Step labels) with one line on what each means; started, in review and done mapped to GitHub's statuses; the fallback's line; an archived step label's line | m13 `boards-github-mapping` | 11 |
| `board-github-filter` | The board's Filter: condition rows (Labels any of, all of, none of; Type; Milestone; Assignee; Field; Project field; Authors), "Paste a GitHub search" with a refused qualifier named inline, and how many open issues match now | m6 automation editor's conditions | 11 |
| `board-github-fields` | Priority and fields: the priority field and its options mapped to ostra's four priorities; which fields the Inbox shows; the child type for refine's sub-issues; the line offering the full field list through the App's settings | m13 `boards-github-mapping` | 11 |
| `board-github-projects` | Projects to read: pick the organization's Projects and their fields; the permission line with its walk; the status sync line beside milestone 13's Status write | m13 `boards-github-project` | 11 |
| `board-github-people` | People on the board: "Assign the ticket to whoever drives the task"; the `/ostra` line ("Members can type `/ostra` in an issue's comment to start or steer its task"), with "Link your GitHub account" for a viewer who hasn't | m13 mapping's sections | 11 |
| `ticket-context-github` | What the agent got for a GitHub issue: type and priority in its header, the Fields block, the Project fields, "relates to" beside blocked-by and blocking | m9 "What the agent got", m13 `inbox-github` | 12 |
| `automation-conditions` | An intake rule's conditions on a GitHub board: type, priority, field and Project field rows beside labels, status and assignees | m6 automation editor | 12 |
| `task-from-issue-command` | A task started by an issue command: the thread's first line names who asked and links the comment ("Ana asked on acme/calculator#42: /ostra fix the flaky login test"), and the assignment line or its miss | m10 compact thread | 12 |

## 14. Glossary and domain model

Added with this spec, in `GLOSSARY.md`: **GitHub issue status**, **Status source**, **Board filter**, **Ticket type**, **Ticket field**, **Priority field**, **Issue command** and **Project field**; **Label filter** notes it's now the board filter's labels condition. Ticket 07 adds to `domain-model.md` a ticket's type, assignees and fields, and a board's status source and filter.
