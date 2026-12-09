# 11: Core: the usage figures, moving on at a limit, the wait and the continuation

Status: ready-for-agent
Builder: core
Blocked by: 07, 08, 09
Features: F-018 (c9, c10, c11, c12, c13, c14, c15, c17), F-037, F-084
Packages: `apps/core` (task events, the jobs, the continuation, the turn's start)
Spec: `../spec.md`, sections 4 ("Which subscription pays", "Usage", "The limit, and moving on", "A subscription gone"), 5.7

## What to build

- **`subscription.usage`** → that subscription's figures (the latest by the reply's time wins; an older one never overwrites); figures are its member's own and reach no log line.
- **The choice before every turn:** the domain's `chooseSubscription`, a pin change applied there; when the subscription in use changes, the session's reference, `credentials.changed`, and the turn starts once the runner has applied it.
- **`turn.limited`** → that subscription's limit, `claude.limit_reached` audited once per subscription and reset; then moving on (Automatic, another allowed: the thread's line, the next turn at once with held messages first or ostra's continue line, `claude.moved_on`) or the task's wait (none, or pinned: the earliest reset, `claude.continue` then).
- **Held turns:** a member's message, an update branch, a PR comment or keep working while the wait is set goes through `holdTurnInTx` with `heldForUsageLimit` and is sent at the reset, in order.
- **The continuation:** at the reset, the choice again, then the next turn on the warm session, or in a fresh box from the saved work when the box stopped (the idle rule); the wait cleared; a 429 again sets a new limit and moves on or waits again (never a loop faster than a reset).
- **The queue:** the member's queued subscription tasks start once their own choice finds a subscription not at a limit.
- **Gone and none left:** a disconnect moves its sessions on at once; ended, refused or descoped at the next turn; the switch off, the member removed, or the last one gone → `noSubscriptionLeft` after the turn; connecting an allowed one continues them.
- **Spend:** a subscription session's turns land with `spentMicroUsd: 0`, the subscription that paid each and its name, outside `SpendDaily` and budgets; the spend cap counts tokens (Q377).
- **Reopen on another agent:** the rebuild-template path wired into reopen (F-033).

## Done when

- [ ] `F-018/c11`: scripted `subscription.usage` events for two subscriptions update only each one's figures, the latest by time; an older event doesn't overwrite.
- [ ] `F-018/c12`: a `turn.limited` on Work moves an Automatic task to Personal (the thread's line, `credentials.changed`, the next turn at once); with both at their limits the task waits until the earlier reset; a message, a PR comment and keep working are held and sent at the reset in order; the continuation runs on a warm session and from saved work in a fresh box, back on Work once it has reset; a queued task of the same member starts when its choice allows; a `null` reset falls back as the spec says.
- [ ] `F-018/c13`: a pinned task waits at its subscription's limit and continues on it at its reset; a pin changed in Properties applies from the next turn.
- [ ] `F-018/c9`: a move, the continuation and a reopen by another member still bill the starter.
- [ ] `F-018/c10`: turning the switch off with three running subscription tasks lets each finish its turn, then wait with the needs-you.
- [ ] `F-018/c14`: each turn records the subscription that paid it; a subscription task's turns leave `SpendDaily` and every budget unchanged, and its spend cap stops it on tokens.
- [ ] `F-018/c15`: disconnecting the subscription in use mid-turn moves the task to the next at once and the old token is in no later request; disconnecting the last one lets the turn finish, then the task waits and nothing moves it; connecting one again continues it.
- [ ] `F-018/c17`: a Claude Code task reopened on an OpenCode profile (and back) starts in a fresh box from the rebuild template.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ move on at a Claude limit, or wait and continue`.

## Comments
