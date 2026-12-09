# 27: Security review: the threat model, the checklist and the findings

Status: done
Held: until the maintainer says it is time for the launch gate. The maintainer, 2026-11-20: "make sure you skip the things that you might need to redo later. for example i might add more features in between. so perhaps a security review should come at the absolute end when i tell you it's time to do it?" *Released 2026-12-09: the maintainer called the gate, and the review is running.*
Builder: an independent session that built none of the box's code (core assigns it), then the maintainer's signature (*changed 2026-12-09: no signature; the maintainer reads its summary*)
Blocked by: 29 (it was also 28, `wontfix` since 2026-12-09, and 07, 08, 31, 35 and 38, which are `wontfix` since 2026-11-19)
Features: none (a launch gate, ADR 0064)
Packages: `context/specs/m7-launch/security-review.md` (new), `SECURITY.md` (new), the docs' security page (ticket 23)
Spec: `../spec.md`, section 2; ADR 0064 ("The security review of the box")
Note: changed 2026-11-19. Claude Code (F-018) moved after v1, so the review covers OpenCode alone; the Claude Code items of areas 6 and 10 are in this file's history for F-018.
Note: changed 2026-12-09, on the maintainer's word ("i think some in number 2 are overengineering"; ADR 0064, "The gate, shrunk"). The review is slimmed: the threat model, ADR 0064's ten areas with evidence, findings with severity, critical and high fixed, and `SECURITY.md`. There's no adversarial run (ticket 28 is `wontfix`) and no signature: the maintainer reads its summary. It stays open until its record lands.

## What to do

- **Who:** a fresh agent session that didn't write any of `apps/runner/src/sidecar/` or the executors, with the `security-review` skill and this ticket. It reads the code on the release candidate, never a summary of it.
- **The threat model,** per boundary (the agent's container, the sidecar, the runner, the server, the browser): what crosses it, who's on each side, what an attacker on the inside wants.
- **The checklist:** ADR 0064's ten areas, each item with its evidence. Area 6 covers every way a repo's agent config could run or widen something: OpenCode's `opencode.json`, the `.claude/` files OpenCode must not pick up (`OPENCODE_DISABLE_CLAUDE_CODE`, ADR 0032), an "always allow" answer, and a ticket that starts with `/`. Each item's evidence is a test that already proves it (cited by its file and name), a log from the Linux or kind job of the launch-gate Proof run, the adversarial run (ticket 28), or a finding. *Changed 2026-12-09: the adversarial run is cut, so the evidence is a test, a Proof run log or a finding.*
- **The one Proof run,** on the release candidate, with this review: `gh workflow run Proof -f jobs=all`, once, on the maintainer's word (ticket 32 owns it; ADR 0064, "The Proof run"). Its Linux, kind and adversarial jobs' logs are the checklist's live evidence. *Added 2026-11-21 (the maintainer: "Launch gate only").* *Changed 2026-12-09: the run has no adversarial job and no macOS job.*
- **Findings,** each with a severity (critical, high, medium, low), where it is, how to reproduce it without a secret, and its fix's commit or why it stays open. A critical or high finding is fixed before this ticket is done, and the run that showed it repeated.
- **What wasn't tested,** and why (a machine, a cloud, a person). *Added 2026-12-09: the `host` executor's macOS case is among it, since there's no Mac and the Proof run has no macOS job.*
- **`SECURITY.md`:** how to report a vulnerability through GitHub's private reporting, what's in scope, and what to expect.
- **The maintainer reads it and signs it** under `## Comments`, with the date. An outside penetration test is the maintainer's choice; if one is ordered, its report joins the record. *Changed 2026-12-09: no signature. The review ends with a short summary the maintainer reads.*

## Done when

- [x] `security-review.md` holds the threat model, every checklist item with its evidence, every finding with its outcome, and what wasn't tested.
- [x] No critical or high finding is open. *2026-12-10: fixed in code and tests; the runs that would replay them on Linux wait for the line below.*
- [x] `SECURITY.md` exists, and the docs' security page states the open mediums and lows.
- *Withdrawn 2026-12-09 (the maintainer: "i think some in number 2 are overengineering"):* the maintainer's signature is under `## Comments`.
- [x] `security-review.md` opens with a summary for the maintainer to read. *Added 2026-12-09.*
- [x] Committed as `📝 record the launch security review`. *Changed 2026-12-10, the lead: this name. The review covers the server and the panel as well as the box.*
- [ ] The checks only a live run shows, `security-review.md` section 7, pass in the launch gate's Proof run. *Added 2026-12-10. Waits for the launch-gate Proof run (ticket 32).*

## Comments
- 2026-11-20: held for the launch gate, on the maintainer's word; set back to `ready-for-agent` when they call it.
- 2026-12-09, lead: the maintainer called the launch gate, and the review is running. It's slimmed: no adversarial run (ticket 28 `wontfix`) and no signature, the maintainer reading its summary instead. The ticket stays open until its record lands.
- 2026-12-10: the record landed with `📝 record the launch security review`, and `SECURITY.md` beside it.
  - **The review:** three read-only agent passes on 2026-12-09 (the server and the panel, the credentials and the sidecar, the box with its network and deploy files), at `99300148` and `4c4d93c0`.
  - **Found:** 1 critical, 2 high, 10 medium, 22 low, 12 informational. The fixes are `f4220037` to `bb08c6f2`, each named in the record's table.
  - **Open:** one medium, a `host` pool's shared agent user, recorded as ADR 0029's allowed difference 6; the accepted limits in ADR 0030 and ADR 0031; Q380 to Q387, of which Q385 to Q387 came with the record.
  - **Waits for the Proof run:** the record's section 7, the network and box fixes on Linux with Docker and on kind. WireServer on AKS has no job, so it stays untested.
  - **The docs:** `apps/docs/content/security/review.mdx` gives the summary and the open mediums and lows; `reporting.mdx` points at `SECURITY.md`.
