# 03: adapter-github: GitHub's issue statuses

Status: done
Builder: adapters
Blocked by: 02
Features: F-158 (c1, c2, c3, c5, c6)
Packages: `packages/adapters/adapter-github`
Spec: `../spec.md`, sections 4 and 5.3; ADR 0077 section 1; `research/github-issues-complete.md` §1, §9

## What to build

- `probeStatuses(board)` = `GET /repos/{o}/{r}/planning-statuses` (Issues read): 200 → the list, 404 → none, other errors as today.
- On a board whose `statusSource` is `statuses`: `listStatuses` as `status:<id>` statuses, mapped by category (backlog and planned → open; started → started; completed → done; not_planned and duplicate → cancelled; any other, `Draft` included, → open, named as GitHub names it), `vendorType` the category; an issue's status from `issue.status.id`, else from its state and reason.
- `moveTicket` to a `status:` target: the current name from the list (cached per poll period), `PATCH {status}`, the answer's `status.id` compared; a mismatch is `conflict`; already there writes nothing.
- A probe that turns 404, or a `422` naming `status`, answers a typed `statuses-unavailable` error that core turns into the fallback (ticket 08).
- A move to a step label the repo has archived is `conflict` naming the label.
- **The fake GitHub:** planning statuses per repo with a switch to 404, `status` on issues (null for old ones), `status_changed` deliveries sent with `opened`/`closed` in either order, a status with no category (`Draft`), archived labels.

## Done when

- [x] Tests named for `F-158/c1` (the probe), `F-158/c2` (the category map, `Draft`, never by name: a renamed status still maps), `F-158/c3` (one `PATCH`, already there, a dropped status as conflict, an issue with no status), `F-158/c5` (`statuses-unavailable` on a 404 and on a `422`) and `F-158/c6` (an archived step label).
- [x] The tracker suite passes for `GitHubIssuesAdapter` on a statuses board and a labels board.
- [x] Committed as `✨ move GitHub issues by their statuses`.

## Comments

- **2026-12-11:** Implemented `probeStatuses`, category-mapped `listStatuses` for `statusSource: "statuses"` boards, `PATCH { status }` with poll-period caching and rename retry, `isStatusesUnavailable`/`STATUSES_UNAVAILABLE` on 404 or 422 naming `status`, archived step label conflict handling, and `FakeIssues` extensions (planning statuses with 404 toggle, `Draft`, `status_changed` double deliveries, archived labels). Verified `typecheck`, `lint`, and `src/issues/github-issues-adapter.test.ts` (114 passed, both labels and statuses contract suites).
