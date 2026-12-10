# GitHub Issues, complete: statuses, fields, types, filters, commands, people and Projects

**Status:** accepted (2026-12-10). The maintainer, on the lead's list of what GitHub Issues still lacked against an organization's real issues (statuses, priority and issue fields, issue types, filtered boards, `@ostra` in an issue, mentions, assignees, GitHub Projects): "we should have FULL support for them", then "add everything in there". It builds on ADR 0076 (GitHub Issues through the organization's own GitHub App) and amends it where this record says so: section 3's "GitHub's issue statuses aren't used" (Q368 reversed), section 4's "issue types are left out" and "the first assignee", section 5's "no task starts from a comment" (Q371 reversed), and section 6's "no mentions" (Q370 reversed). It also amends ADR 0030 for one read (section 9), ADR 0052's F-053 command words (section 6) and ADR 0056's intake filter (section 5). It governs F-158 to F-166; spec: `specs/m14-github-issues-complete/`; research: `research/github-issues-complete.md`, read 2026-12-10 (cited below as `§n`), on top of `research/github-issues.md`.

## Context

Milestone 13 makes a repository's issues a board ostra can start, move, comment on and close (F-154). An organization that lives in GitHub Issues uses more of it than that:

- **Statuses.** Issues show Backlog, Todo, In progress, In review and Done, with Open, Active and Closed tabs. These are GitHub's issue statuses, a public preview since 2026-11-23, still a preview on 2026-12-10 and absent from GitHub Enterprise Server 3.23 (`§1`). ADR 0076 used step labels instead.
- **Fields.** Every organization has issue fields, generally available since 2026-07-02, with Priority, Effort, Start date and Target date by default (`§2`). ostra reported no priority for an issue.
- **Types.** Bug, Feature, Task and the organization's own, on every issue (`§3`). ostra's domain had no ticket type, while Jira's adapter reads one and drops it.
- **Saved filters.** A team works from searches like `is:issue state:open label:epic -label:blocked`. A board took one label.
- **Assignment.** Several assignees, avatars on every row; "assigned to me" is how people find their work. ostra read the first.
- **Talking to the agent where the issue is.** An App can't be assigned an issue (ADR 0076, research §9), so a comment is the way to hand an issue to ostra from GitHub.
- **Projects.** Iteration, Status and custom fields live in organization Projects. ostra wrote a Project's Status and read nothing.

What GitHub gives an App (`§1` to `§9`):
- **Issues read and write** already covers an issue's `status`, its `issue_field_values`, its `type` (set with push access), its assignees, reactions and issue artifacts. Writes without push access are dropped silently, as labels are (`§3`, `§5`).
- **The App's `issues` event** already carries `status_changed`, `typed`, `untyped`, `field_added`, `field_removed`, `assigned` and `unassigned` (`§1` to `§5`). No new event is needed.
- **Field definitions** need the organization permission "Issue Fields", for which the installation token's permissions have no key (`§2`). **Type definitions** come from `GET /repos/{owner}/{repo}/issue-types` on Metadata read (`§3`).
- **The list API can't negate or OR** (`§4`); search can, at 30 requests a minute and with an index of undocumented lag (`§4`).
- **Which Projects hold an issue** has no REST route; only GraphQL answers it. A Project's items, with chosen fields, list by REST (`§8`). Apps get no Project webhooks (`§8`).
- **A real GitHub user named `ostra` exists** (created 2016-10-13, read through the API on 2026-12-10), so `@ostra` in a comment on a public repository notifies a stranger.

## Decision

### 1. Statuses: GitHub's own where the repo has them, step labels where it doesn't (F-158)

- **A board's status source** is `statuses` or `labels`. Attaching a repo probes `GET /repos/{owner}/{repo}/planning-statuses` (Issues read, `§1`): a 200 offers statuses and makes them the default; a 404 leaves step labels. The probe runs again on each connection check and whenever a status write is refused.
- **The statuses are GitHub's list, mapped by category, never by name** ("name can change", `§1`): `backlog` and `planned` are ostra's `open`, `started` is `started`, `completed` is `done`, `not_planned` and `duplicate` are `cancelled`, and a category ostra doesn't know (the new `Draft`, documented with none) is `open` and shown by its name. The default mapping takes the first `started` status for started, the next one for in review (or the same one when there's only one), and `completed` for done.
- **A move is one `PATCH`** with `status` by name, the name read from the list at the move (writes take names, `§1`); GitHub sets the state and reason itself. Already there writes nothing. Without the right status the write's answer is read back, and a status GitHub didn't keep is `conflict`.
- **An issue with no status** (one made before statuses, `§1`) reads by its state and reason, as on a label board.
- **Events.** `issues.status_changed` routes like every issue event; GitHub may send it with `opened`, `closed`, `reopened` or `assigned` in any order (`§1`), and the job reads the issue each time, so the order changes nothing.
- **Falling back.** If the probe answers 404 on a board that uses statuses (the preview withdrawn or changed), the board switches to its step labels if it has any, else to Open and Closed, writes an audit entry, and says so on its page; no move fails for it. On GHES statuses aren't offered.
- **Step labels stay** for every repo without statuses, with one fix: an archived label can't be applied (`§9`), so a move to one is `conflict` naming it, and the board's page says to unarchive or remap it.
- *Reverses Q368 (ADR 0076 section 3) on the maintainer's word: the preview is used where a repo has it, with labels as the fallback.*

### 2. Issue fields and priority (F-159)

- **Values ride on the issue** (`issue_field_values`, `§2`), so reading them costs no call. A ticket gains its **fields**: each field's name, type (`text`, `date`, `single_select`, `multi_select`, `number`) and value, as text the agent reads in a short Fields block of its context, and the Inbox shows the board's chosen ones.
- **Priority.** A board names its **priority field**, by default a single-select field named Priority when one is seen, and maps each option to ostra's scale (1 urgent to 4 low), by default in the options' order. The ticket's `priority` comes from it, so the Inbox's order, intake rules and the agent read a GitHub issue's priority as a Linear one's.
- **The fields offered** in the mapping and the filters are those seen on the repo's issues, with their options seen (Q389). Granting the App the organization's "Issue Fields: read" in the walk adds the full definitions, and is never required.
- **Writes.** A refine draft's issues and sub-issues may carry a Priority, written with `PUT …/issue-field-values` (Issues write) and read back; a dropped value is reported, never retried tightly.
- **Restricted fields** may be hidden from the App on a public repo (`§2`): a missing value there is unknown, not empty.
- **Events:** `issues.field_added` and `field_removed`. No event says a field's definition changed, so the list refreshes on each poll.
- **GHES 3.23:** values are read from the issue; writes are tried once and declared off on a 404.

### 3. Ticket types, for every tracker that has them (F-160)

- **ostra's domain gains a ticket type:** a ticket's `type` is `{ id, name }` or none, a capability `ticketTypes` says whether a tracker has them, and the cache keeps it. GitHub Issues reads `issue.type` (`§3`) and lists a repo's types with `GET /repos/{o}/{r}/issue-types` (Metadata read: no new permission). Jira reads `issuetype`, which it already fetches. Linear declares none.
- **Where it shows:** the Inbox's row, the ticket's context, the start dialog. **Where it's used:** board filters and intake rules ("Bugs only", "never Epics", section 4), and a refine draft's children, which take the board's **child type** (by default Task on GitHub when the repo has it; Jira keeps its sub-task rule).
- **Events:** `issues.typed` and `untyped`; GHES 3.23 lacks both (`§3`), and polling catches the change.
- *Amends ADR 0076 section 4 ("Issue types are left out"): the domain now has a ticket type.*

### 4. A board's filter, evaluated by ostra (F-161)

- **A GitHub board's filter** replaces its one label: labels (any of, all of, none of), types (any of, none of), milestones (any of, none), assignees (members by their linked login, GitHub logins, nobody), field values (is, is any of, is set, isn't set), Project fields (section 8) and authors (ADR 0076 section 5). An issue is the board's while it matches; one that stops matching leaves the board, as a Linear ticket that changes team does. A milestone 13 board's label filter reads as the filter's "labels: all of [that label]", with no migration.
- **ostra evaluates it** over the issues it polls and fetches, since the list API can't negate or OR and search is rate-limited and lags (`§4`). The list request still narrows by one label when the filter requires one.
- **The same conditions serve intake rules:** one schema of ticket conditions, used by a board's filter and an automation's filter, which gains types, priorities, fields and Project fields beside the labels, statuses, assignees and tracker projects it has (ADR 0056).
- **"Paste a GitHub search"** fills the editor from GitHub's own syntax: `label:`, `-label:`, `type:`, `-type:`, `milestone:`, `no:milestone`, `assignee:`, `no:assignee`, `field.<name>:` and `author:`, quoted values included. `is:issue`, `is:open` and `state:open` are accepted and change nothing, since a board takes open issues and closing is a move. Anything else is named and refused, never guessed. It's parsed by ostra and never sent to GitHub's search.
- **Other trackers:** Linear's boards are teams and Jira's are projects with their own JQL (F-008); a capability `boardFilter` says a tracker's boards take ostra's filter, and only GitHub Issues declares it in this milestone.

### 5. Assignees, and assigning the driver (F-164)

- **Every assignee** is read (GitHub allows 10, `§5`); a ticket's `assignees` is the list, its `assignee` stays the first for older callers, and Linear and Jira give one.
- **"Assigned to me"** in the Inbox matches the member's linked account on that tracker: the verified GitHub link (F-119) on GitHub, the address match (ADR 0057) on Linear and Jira.
- **Assigning the driver.** A board's setting, **Assign the ticket to whoever drives the task**, adds the driver when a task starts from the ticket and on a takeover, and never removes anyone else. On GitHub it adds the driver's linked login with `POST …/assignees` and reads it back (GitHub drops an assignee it won't take, `§5`); on Linear and Jira it assigns the user the address matches. A driver with no match isn't assigned, and the task says why. A new capability `assign` is declared by all three. On by default for boards attached from now on, off for existing boards (Q390).

### 6. Commands in an issue's comments (F-162)

- **`/ostra` and `@ostra` in a comment on an issue of an attached GitHub board,** by a member whose GitHub link (F-119) matches and who can open the board's project, ask ostra, with F-053's parser (`ostraMentionText`) and a `/` form beside the `@` one:
  - **no live task** on the ticket in that project: a code task starts on the project's default code profile, driven by that member, with the comment's text as its first message after the ticket; `/ostra refine …` starts a refine task (Q392);
  - **a live task:** the text is the member's message to it, queued or interrupting as the composer's default is, when the member may steer it (F-024);
  - **a finished task:** it reopens with the text, as F-053 does from a PR.
- **ostra answers on GitHub:** 👀 on the comment (`POST …/comments/{id}/reactions`, Issues write, `§7`), and its one comment (ADR 0076 section 6) names the task.
- **Anyone else:** an outside author's comment, or a non-member's, starts nothing and gets no reaction, only an audit entry. A commenter with access to the repo (`OWNER`, `MEMBER`, `COLLABORATOR`) whose GitHub account no member has linked gets one reply per issue saying to link it in ostra (Q391).
- **`/ostra` is what ostra teaches,** in its comment, the docs and the panel, on issues and on PRs (F-053). `@ostra` keeps working, but on a public repository it notifies the GitHub user `ostra`, who isn't ostra (Q393).
- **A capability `commentCommands`** says a tracker's comments can command ostra; GitHub Issues declares it, and Linear (agent mode, F-012) and Jira don't.
- *Reverses Q371 (ADR 0076 section 5) on the maintainer's word.*

### 7. Mentions by a member's linked login (F-163)

- **ostra mentions a member on GitHub by their linked login** (`@login`) where it mentions them on Linear and Jira (F-036: its comment's needs-you line, the driver on a handover). The tracker contract gains `mentionFor(member)`, which takes the member's linked identities: GitHub answers the linked login, and Linear and Jira keep matching the address through `findUsersByEmail`. A member with no GitHub link isn't mentioned, and the panel's line says so. `mentions` becomes `true` for GitHub Issues.
- **Whether GitHub notifies a user mentioned by an App's comment** isn't documented (`§6`): the launch gate's live demo checks it, and the docs say what it saw.
- *Reverses Q370 (ADR 0076 section 6) on the maintainer's word.*

### 8. Reading an organization's GitHub Projects (F-165)

- **A board on an organization's installation may read Projects:** an admin picks one or more of the organization's Projects and their fields (Status, Iteration, single-select, number, date, text). The fields show in the ticket's context and the Inbox, and board filters and intake rules can test them ("Roadmap › Status is Ready").
- **Read by polling each picked Project's items** with `GET /orgs/{org}/projectsV2/{number}/items?fields=…&q=repo:<owner/repo>` and its ETag, every poll period, since Apps get no Project webhooks (`§8`), and joining items to issues by the issue's ID. No GraphQL client is added: REST lists items by Project, which is what a board needs.
- **The permission** is `organization_projects: read`, asked by the same walk as ADR 0076's write, when an admin first picks a Project to read. The Status write (ADR 0076 section 3) needs write. Personal accounts' Projects stay out of reach.
- **Value shapes** other than single-select aren't documented (`§8`): the schemas tolerate unknown fields, and a value ostra can't read shows as text, never fails the poll.
- **A Project with GitHub's status sync on** turns ostra's Status write into an issue status change (`§9`); with the board's statuses and the Project's options mapped to the same steps, both agree. The board's page says so when both are set.

### 9. The task on the issue, and the issue's other links (F-166)

- **An issue artifact names the task.** `linkTask` adds a `link` artifact to the issue (`POST …/issues/{n}/artifacts`, Issues write, GA on 2026-12-10, `§9`) titled with the task's name, beside ostra's one comment, and updates it rather than adding a second. A GHES without artifacts (before 3.25) keeps the comment alone. `attachments` stays `false`: an artifact isn't a file.
- **"Relates to"** joins blocked-by and blocking in the context's linked tickets (`§9`).
- **The context reads relationships with a wider read token.** GitHub filters sub-issues and relationship lists by the token's repos since 2026-08-20 (`§9`), so a one-repo token hides an issue's links into the owner's other repos. The context's reads of the parent, sub-issues and relationships use an installation token with Issues **read** over every repo the installation grants; every write, and every other read, keeps the one-repo token. *Amends ADR 0030's "narrowed to the one repo" for these reads alone (Q394).*

### 10. The App's permissions and the contract

- **No new manifest permission and no new event.** Issues write, Metadata read and the `issues`, `issue_comment` and `sub_issues` events cover sections 1 to 7 and 9. "Issue Fields: read" (section 2) and `organization_projects: read` (section 8) are asked for by the walk when an admin chooses what needs them, as ADR 0076 does for Projects.
- **The tracker contract, additively:** capabilities `ticketTypes`, `boardFilter`, `assign` and `commentCommands`; `Ticket.type`, `Ticket.assignees`, `Ticket.fields` and `Ticket.projectFields`, each optional; `BoardRef.statusSource`, `BoardRef.filter` and `BoardRef.priorityField`; methods with a base answer of `unsupported`: `listTicketTypes`, `listFields`, `setTicketFields`, `assignTicket`, `react`, `mentionFor` (whose base keeps `findUsersByEmail`'s answer) and `listProjectItems`.
- **No new setting.** Every new board setting has a default that keeps a milestone 13 board working as it did.

## Considered options

- **Waiting for issue statuses to be generally available** (ADR 0076's Q368). Rejected by the maintainer: teams already use them, and the probe and fallback contain the preview's risk.
- **Polling with GitHub's search** for a board's filter. Rejected: 30 requests a minute, an index with undocumented lag, and five operators at most (`§4`). The list with ETags and ostra's own evaluation is cheaper and exact.
- **GraphQL `projectItems` per issue.** Not now: it answers which Projects hold one issue, but a board needs a Project's items for a repo, which REST lists with ETags, and it would add a client. It stays the way to show Projects a board didn't pick.
- **Asking for "Issue Fields: read" in every manifest.** Rejected (Q389): values come on the issue, and the token can't be narrowed by that permission (`§2`).
- **`@<app-slug>` as the only command.** Rejected: the slug differs per organization, so the docs can't teach it, and a user may own that login too (`§7`). `/ostra` notifies nobody.
- **Issue artifacts instead of ostra's comment.** Rejected: the comment carries the PRs and the progress lines, and works on GHES.

## Consequences

- **Milestone 14 lands before the launch gate,** as milestones 8 to 13 did. Its web tickets wait for its design targets, approved by the maintainer.
- **The tracker contract grows for all three trackers:** types and assigning reach Jira and Linear too, so adapter parity holds and each adapter declares what it has.
- **The launch gate's live demo checks four more things on GitHub:** a status move, a field read, an `/ostra` comment starting a task, and whether a mention notifies.
- **F-053 learns `/ostra`**, and its docs teach it.

## Amendments

- *2026-12-10:* written with milestone 14's spec.
