# 15: The scripted run on the fakes, and the ledger

Status: done
Builder: core (lead)
Blocked by: 01 to 14 (13 only if it builds)
Features: F-154 (c12)
Packages: `apps/core/src/tracker/github-issues-flow.test.ts` (new), `context/features.md`, `context/build-order.md`, `README.md`, this spec's tickets
Spec: `../spec.md`, sections 2, 3 and 9.1

## What to build

- **The scripted run, as a test CI runs** (`pnpm test`), in `jira-sync.test.ts`'s shape: on the fake GitHub, a real Postgres and the jobs, section 3's steps from an issue's delivery to a merged PR and a closed issue, then the same by polling with a 304 on the idle poll, a replayed delivery, a PR comment that isn't the ticket's, and an outside author's issue that an automation leaves alone.
- **The checks after it,** in the same test: no token, key or issue text in any log line or event's log field (searched by value); every request's token narrowed to its repo; another organization's rows unseen.
- **The ledger:** F-154 to `building` once c1 to c12 have their tests in CI, with a dated note naming each condition's test and saying c13 waits for the launch gate's live demo (milestone 7's ticket 32), which sets the row `done`.
- **The build order and the README:** milestone 13's line says built, as milestone 11's does.

## Done when

- [x] `it("F-154/c12: ...")` passes in CI.
- [x] Every condition c1 to c12 has a test named with its key, and CI runs it.
- [x] F-154's row, the build order and the README say where it stands.
- [x] The whole-repo checks pass.
- [x] Committed as `✅ run a GitHub issue to a merged PR`.

## Comments

- **2026-12-11, core:** added `apps/core/src/tracker/github-issues-flow.test.ts` with:
  - `it("F-154/c12: runs a GitHub issue from webhook delivery to a merged PR and closed issue, then by polling with 304 on idle, deduplicates replays, separates PR comments, skips outside authors in automations, narrows every repo token, keeps logs clean and isolates organizations")`: exercises the full webhook flow through core's HTTP webhook inbox + real `GitHubAdapter` + real `GitHubIssuesAdapter` on the HTTP fake GitHub and Postgres, replayed delivery deduplication (F-046), PR comment isolation on `issue_comment`, polling flow with `If-None-Match` and `304 Not Modified` on an idle poll, outside-author skip in an intake rule, post-run credential and hostile-text leak search across logs, events, audit entries and errors, per-request single-repo token narrowing checks, and bidirectional cross-organization isolation against organization B's GitHub Issues rows.
  - `it("F-154/c7, F-154/c12: schedules, prompt tickets, reopen and notifications work on a GitHub repo board")`: closes out the four flows deferred by ticket 08.
- Audited every keyed test `F-154/c1` to `c12` across `packages/` and `apps/` and recorded their exact test files in `context/features.md` (keeping `F-154` at `building` until c13 runs at the launch gate's live demo in milestone 7's ticket 32 after ticket 16); updated `context/build-order.md` and `README.md` to mark milestone 13 built.
- Package checks passed (`@ostra/core` typecheck, lint with `--max-warnings 0`, `github-issues-flow.test.ts` and `github-issues.test.ts`); ready for lead serialized whole-repo checks and commit (`✅ run a GitHub issue to a merged PR`).
