# 08: Core: events, ingest, Projects polling, commands, assigning, mentions, the context

Status: ready-for-agent
Builder: core
Blocked by: 03, 04, 05, 06, 07
Features: F-158 (c3, c4, c5), F-159 (c1, c2, c4), F-160 (c3, c4), F-161 (c1, c2), F-162 (c1 to c5), F-163 (c1, c2), F-164 (c3, c4), F-165 (c1, c2), F-166 (c1, c2)
Packages: `apps/core`
Spec: `../spec.md`, sections 4 and 5.7

## What to build

- **Events:** `issues.status_changed`, `typed`, `untyped`, `field_added`, `field_removed`, `assigned` and `unassigned` route as milestone 13's issue events; `issue_comment.created` on an issue goes to `tracker/issue-commands.ts` after ingest.
- **Ingest:** type, assignees, fields and Project fields cached; the board's filter evaluated, and a ticket that stops matching leaves the board.
- **Polling:** the list's query holds at most one label; `tracker.project-items` per board that reads Projects, with its ETags on the board; the statuses probe on each connection check.
- **Writes:** moves on a statuses board; the fallback (`statuses-unavailable` → the board's step labels, else Open and Closed, audited `tracker.status-source-fallback`, the board's line, no failed move); assigning the driver on start and takeover, a miss said in the task's thread; `mentionFor` in ostra's comment; the task's artifact; a refine draft's child type and Priority.
- **Issue commands:** 👀, then start, message or reopen through the existing use cases, as `decideIssueCommand` says; the one reply; audited `tracker.issue-command`. `code-host/pr-comments.ts` takes `/ostra` through `parseIssueCommand`.
- **The context:** the Fields block, the Project fields, relates-to, links through the wider read token.

## Done when

- [ ] Tests named for each condition listed above, through the real jobs on the fake GitHub with Postgres; `F-158/c4` sends `status_changed` before and after `closed`.
- [ ] A command from an outside author on a public repo writes nothing on GitHub, not even a reaction.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ work GitHub issues with statuses and commands`.

## Comments
