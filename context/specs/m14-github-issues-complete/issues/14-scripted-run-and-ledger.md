# 14: The scripted run on the fakes, and the ledger

Status: ready-for-agent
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

- [ ] The test named for `F-162/c7` passes in CI.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✅ run GitHub Issues, complete, on the fakes`.

## Comments
