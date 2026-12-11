# 14: The scripted run on the fakes, and the ledger

Status: done
Builder: core (lead)
Blocked by: 01 to 13, milestone 13's ticket 15
Features: F-162 (c7); the ledger rows F-158 to F-166, F-154's note
Packages: `apps/core`, `context/`
Spec: `../spec.md`, sections 2 and 3

## What to build

- `apps/core/src/tracker/github-issues-complete-flow.test.ts`, in milestone 13's flow test's shape, running section 3's script on the fake GitHub with Postgres and the jobs, then the fallback.
- The ledger: each of F-158 to F-166 set `building` once its conditions have tests in CI, and `done` when its browser specs pass at the launch gate (F-163's after its live condition); F-154's row gets a dated note (its label filter is a board filter condition; priority, mentions and types now present).
- `build-order.md` and `README.md` say where milestone 14 stands.
- "Built in from the first milestone" checked again (spec section 2).

## Done when

- [x] The test named for `F-162/c7` passes in CI.
- [ ] The whole-repo checks pass. (Lead runs final whole-repo gate before commit; targeted `@ostra/core` typecheck, lint and `src/tracker/github-issues-complete-flow.test.ts` pass.)
- [ ] Committed as `✅ run GitHub Issues, complete, on the fakes`. (Left uncommitted for lead rebase/commit.)

## Comments

- **2026-12-11:** Added `apps/core/src/tracker/github-issues-complete-flow.test.ts` (`F-162/c7`) exercising the full milestone 14 flow on `FakeGitHub` + real Postgres + `pg-boss` + core's HTTP webhook inbox + real `GitHubAdapter` and `GitHubIssuesAdapter` (attaching a repo with statuses and drafted mapping + `assignDriver: true`, Bug + Priority High webhook delivery against an off intake rule whose dry run matches, `/ostra fix it` reaction 👀 + code task start + driver assignment via `tracker.assign-driver` + link artifact + one progress comment + `In progress` -> PR open `In review` -> PR merge `Done`, second `/ostra` reopen, outside author `/ostra` on public repo with zero GitHub writes, status withdrawal 404 fallback to step labels and subsequent move through PR merge, plus log/audit/credential safety, single-repo write vs wider relationship-read token scoping, and cross-organization isolation). Audited all `F-158`..`F-166` tests across the repo, updated `context/features.md` (`F-158`..`F-166` set to `building` with CI test lists, plus dated note on `F-154`), `context/build-order.md` (milestone 14 built, ticket 15 waiting on maintainer's live run), and `README.md` (banner, tracker bullet, panel targets table with `inbox-github-complete.png` and `board-github-statuses.png`, and Status rows 13–14). Checked "Built in from the first milestone" (spec section 2: org-scoped cache columns and isolation, durable queue + event log, credentials out of boxes, contract suite parity, strict typing, dark-first targets and English message keys). Pending lead commit.
