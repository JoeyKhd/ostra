# 15: The scripted run on the fakes, and the ledger

Status: ready-for-agent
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

- [ ] `it("F-154/c12: ...")` passes in CI.
- [ ] Every condition c1 to c12 has a test named with its key, and CI runs it.
- [ ] F-154's row, the build order and the README say where it stands.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✅ run a GitHub issue to a merged PR`.

## Comments
