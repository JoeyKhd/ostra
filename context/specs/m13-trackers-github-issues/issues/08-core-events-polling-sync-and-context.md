# 08: Core: events through the App's webhook, polling, sync and context

Status: ready-for-agent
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

- [ ] Tests named for `F-154/c2`: an `installation.new_permissions_accepted` delivery activates a pending connection; `deleted` and a 403 naming Issues fail it and pause its boards, with the needs-you item.
- [ ] Tests named for `F-154/c3`: an `issues` delivery on the App's route is claimed once (a replay changes nothing), routed to its connection and board, fetched before it's ingested; a PR's comment reaches only the code host; ostra's own write is recorded and not acted on; with webhooks off a change reaches the Inbox within one poll; an idle repo's poll sends the same URL with its ETag and a 304 changes nothing; the 5-minute backstop marks silent webhooks.
- [ ] Tests named for `F-154/c5`: a task started from `acme/calculator#42` has the branch `ostra/acme-calculator-42-…`, a PR titled `acme/calculator#42: …` and a body ending `Closes acme/calculator#42`; a transferred issue leaves the board.
- [ ] Tests named for `F-154/c6` and `F-154/c7`: the prompt holds the body, comments, labels, assignee, milestone, parent, sub-issues and dependencies; ticket sync moves, comments once and edits in place; intake rules, schedules, Create ticket, prompt tickets, reopen and notifications on a repo board.
- [ ] Tests named for `F-154/c8`: an outside comment is left out of the prompt and counted; an automation's outside task waits for approval on a pool.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ take GitHub issues through the App webhook`.

## Comments
