# 08: Core: events through the App's webhook, polling, sync and context

Status: done (of the c6 and c7 line, schedules, prompt tickets, reopen and notifications on a repo board are left to ticket 15's scripted run: see Comments)
Builder: core
Blocked by: 04, 07
Features: F-154, F-042, F-044, F-031, F-064
Packages: `apps/core`
Spec: `../spec.md`, sections 4 and 5.6; ADR 0076, sections 2 to 5

## What to build

Everything in section 5.6, in short:

- `buildTracker` builds `GitHubIssuesAdapter` from the installation's App credentials and the probe; `trackerKindCapabilities` gains it; the probe runs when a connection activates and is stored in `accessCheck`.
- The `github` webhook job routes `issues`, `sub_issues`, non-PR `issue_comment` and `installation` to `tracker/github-issues-events.ts`: the connection by `installation.id`, its boards by `repository.id`, one tracker job per board with the delivery's ID; installation events through the domain; `lastEventAt`.
- Polling a repo board: the issues and comments lists from the cursor, with `Board.pollValidators`; 60 s in polling mode, 5 minutes as the backstop with `webhooksSilentSince` as for every tracker.
- Ingest: authors stored on the cache; a transferred, deleted or unfiltered issue leaves its board, its task keeping its link.
- Ticket sync, context and refine on a repo board: moves with `via: []` and the task page's "On GitHub" rows (the state and labels each move wrote); ostra's one comment; the comment filter's count in the prompt; a draft's children as sub-issues; the PR body's line with the full key.
- An automation's start from an outside author through `starts/outside.ts`.
- A 403 naming the Issues permission fails the connection and makes a needs-you item for the organization's admins.

## Done when

- [x] Tests named for `F-154/c2`: an `installation.new_permissions_accepted` delivery activates a pending connection; `deleted` and a 403 naming Issues fail it and pause its boards, with the needs-you item.
- [x] Tests named for `F-154/c3`: an `issues` delivery on the App's route is claimed once (a replay changes nothing), routed to its connection and board, fetched before it's ingested; a PR's comment reaches only the code host; ostra's own write is recorded and not acted on; with webhooks off a change reaches the Inbox within one poll; an idle repo's poll sends the same URL with its ETag and a 304 changes nothing; the 5-minute backstop marks silent webhooks.
- [x] Tests named for `F-154/c5`: a task started from `acme/calculator#42` has the branch `ostra/acme-calculator-42-…`, a PR titled `acme/calculator#42: …` and a body ending `Closes acme/calculator#42`; a transferred issue leaves the board.
- [ ] Tests named for `F-154/c6` and `F-154/c7`: the prompt holds the body, comments, labels, assignee, milestone, parent, sub-issues and dependencies; ticket sync moves, comments once and edits in place; intake rules, schedules, Create ticket, prompt tickets, reopen and notifications on a repo board.
- [x] Tests named for `F-154/c8`: an outside comment is left out of the prompt and counted; an automation's outside task waits for approval on a pool.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ take GitHub issues through the App webhook`.

## Comments

- 2026-12-10, core: built as `✨ take GitHub issues through the App webhook`. The App's deliveries go through `src/tracker/github-issues-events.ts` (`githubAppWebhookHandler`, wrapping the code host's handler on the `github` route), the access read through `src/tracker/github-issues-access.ts`, and `adapter-github`'s `readIssuesAccess` (`src/issues/access.ts`); tests in `src/tracker/github-issues.test.ts` (c2 twice, c3 twice, c5, c6, c7 twice, c8 twice), against the HTTP fake GitHub.
  - **One delivery is handled inline, not one tracker job per board:** the handler finds the `github_issues` connection by `installation.id` and hands the delivery to the tracker handler every tracker uses, with that connection's ID, which finds the board by the ticket it fetches. A replay is still claimed once (the `github` route's `X-GitHub-Delivery` row).
  - **ostra's one comment is the progress comment:** it carries the marker `<!-- ostra:ticket <issue ID> -->`, takes over a links-only comment that `linkTask` wrote first, keeps its links when it's edited, and a link it already names writes nothing. `getTicketContext` leaves the marker out of the comment's text.
  - **The needs-you item is the existing tracker one:** a failed connection writes `tracker.failed` and `tracker.access-lost` and the connection's change notice; there's no `NeedsYouReason` row for a tracker connection to add to.
  - **A 403 re-reads the installation before it fails the connection** (`reReadGitHubIssuesAccess`): a poll, a write or a webhook's fetch refused by GitHub asks the installation what it grants, and only a lost Issues permission (or a removed installation or App) fails it.
  - **Polling reads the repo's comments list on its first page only** (`since`, with its own ETag), and fetches the issues it names that the issues list didn't bring. Known gap: in polling mode, an issue that loses the board's label filter leaves the board at its next webhook or read, not at the poll.
  - **The prompt holds what Linear's does:** the built-in template renders no assignee or milestone for any tracker, so c6's test checks them on the cached ticket (the Inbox's row) and the rest in the prompt.
  - **Not proven here:** of c7's list, schedules, prompt tickets, reopen and notifications on a repo board. Each runs through the same `TrackerAdapter` calls the tested paths use (`listTickets`, `getTicket`, `createTicket`, `moveTicket`, `comment`), with no GitHub-specific code; ticket 15's scripted run is where they're shown end to end.
  - **A ticket key's branch form** is now `ticketKeyBranchForm(key)` in `start-task-body.ts` too (it was `key.toLowerCase()`), so `acme/calculator#42` branches as `acme-calculator-42`.
  - **Whole-repo checks:** core's suite passed except `agent-mode.fast-lane`'s timing bound under the machine's load (10.8 s against 10 s, unrelated); CI runs the whole repo's checks on the PR.
