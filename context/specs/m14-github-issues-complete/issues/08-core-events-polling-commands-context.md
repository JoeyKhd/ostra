# 08: Core: events, ingest, Projects polling, commands, assigning, mentions, the context

Status: done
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

- [x] Tests named for each condition listed above, through the real jobs on the fake GitHub with Postgres; `F-158/c4` sends `status_changed` before and after `closed`.
- [x] A command from an outside author on a public repo writes nothing on GitHub, not even a reaction.
- [ ] The whole-repo checks pass. (Lead runs final commit/whole-repo gate; targeted package typecheck, lint and tests all pass.)
- [ ] Committed as `✨ work GitHub issues with statuses and commands`. (Left uncommitted for lead rebase/commit.)

## Comments

- Implemented in `apps/core` (with supporting job/cache/template/trigger plumbing in `@ostra/domain`, `@ostra/jobs`, `@ostra/api`):
  - **Events & commands:** `apps/core/src/tracker/github-issues-events.ts` routes non-PR `issue_comment.created` after ingest to new `apps/core/src/tracker/issue-commands.ts` (`parseIssueCommand` + `decideIssueCommand`, 👀 reaction before `startTicketTask` / `sendMemberMessageInTx`, one-time `commandReplyAt` link reply, zero GitHub writes on `ignore`, `tracker.issue-command` audit). `apps/core/src/code-host/pr-comments.ts` accepts `/ostra` via `parseIssueCommand`.
  - **Ingest & polling:** `packages/domain/src/tickets/ticket-cache.ts` caches `typeId`, `typeName`, `assignees`, `fields`, `projectFields`, handles same-second updates, and evaluates `boardFilterOf` via `matchesConditions` (evicting tickets that stop matching). `apps/core/src/tracker/ingest.ts` evaluates board filters in `pollBoard`, preserves validators across list & project polls, adds `tracker.project-items` (`pollProjectItems` / `pollProjectItemsHandler`) with `project-items:<num>` ETags, filter re-evaluation, and `intake.match` enqueueing, and schedules `tracker.project-items` in `createPollSchedules`.
  - **Status fallback & probe:** new `apps/core/src/tracker/status-fallback.ts` wired into `apps/core/src/tracker/writer.ts` (`isStatusesUnavailable` fallback + retry so no move fails, auditing `tracker.status-source-fallback`) and `apps/core/src/tracker/github-issues-access.ts` (probes statuses on each connection check).
  - **Driver assignment, mentions, refine writes:** new `apps/core/src/tracker/assign-driver.ts` (`tracker.assign-driver` job enqueued in `packages/domain/src/starts/start-task-body.ts` on start and `packages/api/src/routers/tasks.ts` on takeover, recording `tracker.assign_notice` with `assignDriverMissLine` on miss without failing tasks, auditing `tracker.assigned`). `apps/core/src/notifications/deliver.ts` resolves mentions via `mentionFor` + `driverIdentity` (preserving single batched `findUsersByEmail` for multi-recipient Linear/Jira). `apps/core/src/refine/apply.ts` applies `childType` (default `"Task"` on GitHub) and Priority (`setTicketFields` / `createTicket`), audits `tracker.fields-written`, and records `tracker.fields_notice` on dropped values.
  - **Context:** `packages/domain/src/tickets/ticket-template.ts` and `apps/core/src/tracker/context.ts` include `ticket.type`, `## Fields` (omitting hidden restricted fields), `## Project fields`, `relates-to` links, and `## Command note`; `apps/core/src/dispatch/files-spec.ts` preserves ticket files when a command note precedes `ticket.fetch-context`.
  - **Tests & checks:** added `apps/core/src/tracker/github-issues-complete.test.ts` (14 tests covering `F-158/c3,c4,c5`, `F-159/c1,c2,c4`, `F-160/c3,c4`, `F-161/c1,c2`, `F-162/c1..c4`, `F-163/c1,c2`, `F-164/c3,c4`, `F-165/c1,c2`, `F-166/c1,c2`, and log safety), added `F-162/c5` to `apps/core/src/code-host/pr-comments.test.ts`, and updated `apps/core/src/tracker/github-issues.test.ts` line 255 for M14's default `statusSource`. Typecheck and lint (`--max-warnings 0`) pass in `@ostra/domain`, `@ostra/jobs`, `@ostra/api`, and `@ostra/core`; all targeted test files pass.
