# 26: The load test as the gate

Status: wontfix
Note: Moved after v1 (2026-12-09), on the maintainer's word: "yes go ahead, but no full load test" (ADR 0064, "The gate, shrunk"; ADR 0061, amended). Launch doesn't wait for the load test, and no smaller run takes its place: not this machine's ramp, not the Linux run. Milestone 5's harness and its tests stay in CI. The text below is kept for when it runs.
Held: until the maintainer says it is time for the launch gate. The maintainer, 2026-11-20: "make sure you skip the things that you might need to redo later. for example i might add more features in between. so perhaps a security review should come at the absolute end when i tell you it's time to do it?"
Builder: core
Blocked by: none (it was 07, which is `wontfix` since 2026-11-19)
Features: F-117
Packages: `e2e/load` (the mix), `context/specs/m7-launch/load/` (new)
Spec: `../spec.md`, sections 2 and 10.1; ADR 0061 (amended); ADR 0064 ("The load test as the gate")
Note: changed 2026-11-19. Claude Code (F-018) moved after v1, so the mix stays milestone 5's, on OpenCode's rates. The second agent's rates in the mix wait with F-018; they're in this file's history.

## What to build

- **The mix:** milestone 5's generator, as it is, on OpenCode's rates from spike 10.
- **This machine's ramp** on the release candidate (`pnpm load:run --ramp`), its summary in `context/specs/m7-launch/load/windows.md` with the machine's description, as milestone 5 kept its.
- **The run that counts,** on the maintainer's Linux machine (at least 16 vCPUs and 32 GB, a real Postgres on its own disk; ticket 34, step 7): `pnpm load:run --tasks 1000`, its summary and `results.json` in `context/specs/m7-launch/load/linux.md`.
- **The one Proof run,** on the same release candidate, with this gate: `gh workflow run Proof -f jobs=all`, once, on the maintainer's word (ticket 32 owns it; ADR 0064, "The Proof run"). *Added 2026-11-21 (the maintainer: "Launch gate only").*

## Done when

- [ ] This machine's ramp is recorded.
- [ ] The Linux run is recorded and passed every bar, or its failure is recorded with the fix's ticket and the run is repeated. F-117 is `done` only when it passed; launch waits for it (ADR 0064).
- [ ] Committed as `📝 record the load test gate`.

## Comments
- 2026-11-20: held for the launch gate, on the maintainer's word; set back to `ready-for-agent` when they call it.
- 2026-12-09, lead: set `wontfix`. The load test moved after v1, with no smaller run in its place. F-117's row has a dated note, and stays `building` with its load-test conditions noted as after v1. Milestone 5's ticket 38, step 4 (the 16-vCPU machine), is dropped with it.
