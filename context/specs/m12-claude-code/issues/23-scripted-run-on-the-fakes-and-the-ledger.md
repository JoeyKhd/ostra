# 23: The scripted run on the fakes, and the ledger

Status: ready-for-agent
Builder: core (lead)
Blocked by: 01 to 22
Features: F-018 (c8, c19)
Packages: `e2e/m12-claude-code/` (new workspace package, its `package.json` and `pnpm-lock.yaml` in the same commit), `context/features.md`, `context/build-order.md`, `README.md`, `context/README.md`, this spec's tickets
Spec: `../spec.md`, sections 2, 3 and 9.1

## What to build

- **The scripted run, as a test CI runs** (`pnpm test`), in `e2e/m6-linear-agent-mode`'s shape: core in process with a real Postgres and the jobs, a runner on the `host` executor running `FakeClaudeCode`, the fake Anthropic API behind the key proxy, the fake sign-in, the fake GitHub, and the `Clock` advanced by the test. Section 3's steps in order:
  1. A member signs in with Claude twice and connects "Work" and "Personal" (renaming the second), in that order; a third sign-in with Work's account is refused, naming Work; `claude.list` shows both, each with its email and end.
  2. A task on the built-in "Claude Code" profile paid by members' subscriptions starts on Work; the runner prepares Claude Code (against the fake registry) and runs it.
  3. The fake API sees Work's token as `Authorization: Bearer` with Claude Code's headers; the agent's environment, its files and its command line held only the placeholder.
  4. The reply headers reach Work's figures, and only the member's `claude.list` shows them.
  5. A 429 at Work's 5-hour limit ends the turn; the task moves on to Personal at once: the runner gets `credentials.changed`, the fake API now sees Personal's token and never Work's again in that turn, and the thread says "Work reached its 5-hour limit; continuing on Personal."
  6. A 429 at Personal's limit too: the task waits `Waiting · usage limit` until the earlier reset; a message sent meanwhile is held; the clock reaches Work's reset; the task continues on Work with the held message and opens a PR. Each turn records the subscription that paid it.
  7. A second task, pinned to Personal on New task, waits at Personal's limit instead of moving on, and continues on Personal at its reset.
  8. The member disconnects Work while a third task runs on it: the task moves on to Personal at once. Then Personal: the task finishes its turn and waits with the `subscription_unavailable` needs-you. An intake rule can't pick the profile.
  9. A Claude Code profile on an Anthropic-format key, on the stub model, to a PR; its spend counts as any key's.
- **The checks after it,** in the same test: neither subscription's token in any log line, event, row outside the secret store, file in the box, or process command line (searched by value); no figure or subscription name in a log line; an admin's Insights shows the member as one row with both subscriptions' turns summed; another organization's rows unseen.
- **The ledger:** F-018 to `building` once c1 to c19 have their tests in CI, with a dated note naming each condition's test and saying c20 waits for the launch gate's live demo (milestone 7's ticket 32), which sets the row `done`.
- **The build order, the README and `context/README.md`:** milestone 12's line says built, as milestone 11's does.

## Done when

- [ ] `it("F-018/c19: ...")` passes in CI, and its token search is named for `F-018/c8`.
- [ ] Every condition c1 to c19 has a test named with its key, and CI runs it.
- [ ] F-018's row, the build order and the READMEs say where it stands.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✅ run a subscription task through a limit`.

## Comments
