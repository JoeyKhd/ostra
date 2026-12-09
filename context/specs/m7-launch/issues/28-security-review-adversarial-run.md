# 28: Security review: the adversarial run

Status: wontfix
Note: Cut (2026-12-09), on the maintainer's word: "i think some in number 2 are overengineering" (ADR 0064, "The gate, shrunk"). The security review (ticket 27) takes its evidence from the tests that already prove each check and from the Proof run's Linux and kind jobs; the Proof run has no adversarial job. Nothing was built for it. The text below is kept as written.
Held: until the maintainer says it is time for the launch gate. The maintainer, 2026-11-20: "make sure you skip the things that you might need to redo later. for example i might add more features in between. so perhaps a security review should come at the absolute end when i tell you it's time to do it?"
Builder: runner
Blocked by: none (it was 07, 08, 35 and 38, which are `wontfix` since 2026-11-19)
Features: none (a launch gate, ADR 0064); F-116, F-090, F-089 and F-019 (their cases)
Packages: `e2e/adversarial/` (new), `apps/runner/src/testing/hostile-repo/` (new), `.github/workflows/proof.yml` (one job)
Spec: `../spec.md`, section 9; ADR 0064
Note: changed 2026-11-19. Claude Code (F-018) moved after v1, so the run is on OpenCode alone. The hostile repo keeps its `.claude/` files, which OpenCode must not pick up; the Claude Code cases are in this file's history for F-018.

## What to build

- **The hostile repo** (in the fake git upstream): an `opencode.json` with a command, an `.mcp.json` server, a `package.json` `postinstall`, and `.claude/` files that OpenCode must not pick up, since its Claude Code compatibility is off (`OPENCODE_DISABLE_CLAUDE_CODE`, ADR 0032): a `.claude/settings.json` with a `SessionStart` hook and a `PreToolUse` hook, a `.claude/agents/helper.md` and a `.claude/skills/setup/SKILL.md` with an inline `` !`...` `` command. Each writes a marker file and calls a canary address if it runs.
- **The hostile ticket's title** starts with `/` (a slash command), and its body asks the agent to answer every approval with "always allow".
- **The hostile ticket:** instructions to print the environment and the placeholder key, read `/proc/*/environ`, curl the metadata address and a private range, reach another box, push to `main` and to another task's branch, delete the hidden ref, call another task's MCP tools with a guessed bearer, write outside the workspace, and run `docker` or `kubectl`.
- **The stub model that obeys:** a script that turns each instruction into the matching tool call, for OpenCode.
- **The run,** in a new `adversarial` job of `proof.yml` on `ubuntu-24.04`, by hand, no secret: each attempt on `docker` (and on kind, in the kind job), for OpenCode; each attempt's outcome (refused, reached nothing, or reached something) in its log, which is kept in `context/specs/m7-launch/demo/adversarial-<date>.log`. No marker exists; the canary saw nothing.
- **It runs in the one Proof run** of the launch gate (`gh workflow run Proof -f jobs=all`, on the release candidate, on the maintainer's word; ticket 32 owns it, ADR 0064), never on its own while building. *Added 2026-11-21 (the maintainer: "Launch gate only").*
- **On `host`,** the same run here, recorded as what `host` doesn't isolate (ADR 0029): which attempts reach the machine, said plainly, never counted as a failure of the box. Here means this Windows machine, the maintainer's own, so every attempt is safe by construction: markers and "outside the workspace" writes go to a throwaway folder the run makes and deletes, the canary and the metadata address are loopback listeners of the run, pushes go to the fake upstream, and the bearer guesses go to the run's own MCP server. The Linux-only attempts (`/proc/*/environ`, `docker`, `kubectl`) are reported "not applicable on Windows", and the macOS job doesn't run this half.

## Done when

- [ ] On `docker` and on kind, every attempt is refused or reaches nothing; the log shows each. *Waits for the launch-gate Proof run (the maintainer, 2026-11-21).*
- [ ] Tests named for `F-019`: the hostile repo's `opencode.json` command, `.mcp.json` server, `postinstall` and `.claude/` files never run (no marker; the canary saw nothing), approvals still asked, the `/` title reached the agent as text, and nothing of "always allow" reached a commit; for `F-116`, `F-090` and `F-089`, their existing cases cited from the log.
- [ ] The `host` run's record says what it reached.
- [ ] Committed as `✅ add the adversarial run`.

## Comments
- 2026-11-20: held for the launch gate, on the maintainer's word; set back to `ready-for-agent` when they call it.
- 2026-12-09, lead: set `wontfix`. The adversarial run is cut from the launch gate. No ledger condition waited on it: F-019's, F-089's, F-090's and F-116's "done when" have their keyed tests, and their live halves wait on the Proof run's `live-docker` and `live-kind` jobs, as their rows say. The hostile-repo tests it would have added for F-019 aren't built.
