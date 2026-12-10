# 11: Core: the usage figures, moving on at a limit, the wait and the continuation

Status: done (2026-12-10)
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

- [x] `F-018/c11`: scripted `subscription.usage` events for two subscriptions update only each one's figures, the latest by time; an older event doesn't overwrite.
- [x] `F-018/c12`: a `turn.limited` on Work moves an Automatic task to Personal (the thread's line, `credentials.changed`, the next turn at once); with both at their limits the task waits until the earlier reset; a message, a PR comment and keep working are held and sent at the reset in order; the continuation runs on a warm session and from saved work in a fresh box, back on Work once it has reset; a queued task of the same member starts when its choice allows; a `null` reset falls back as the spec says.
- [x] `F-018/c13`: a pinned task waits at its subscription's limit and continues on it at its reset; a pin changed in Properties applies from the next turn.
- [x] `F-018/c9`: a move, the continuation and a reopen by another member still bill the starter.
- [x] `F-018/c10`: turning the switch off with three running subscription tasks lets each finish its turn, then wait with the needs-you.
- [x] `F-018/c14`: each turn records the subscription that paid it; a subscription task's turns leave `SpendDaily` and every budget unchanged, and its spend cap stops it on tokens.
- [x] `F-018/c15`: disconnecting the subscription in use mid-turn moves the task to the next at once and the old token is in no later request; disconnecting the last one lets the turn finish, then the task waits and nothing moves it; connecting one again continues it.
- [x] `F-018/c17`: a Claude Code task reopened on an OpenCode profile (and back) starts in a fresh box from the rebuild template.
- [ ] The whole-repo checks pass (run once after ticket 13, the lead's word of 2026-12-10; this ticket's packages pass: domain, core).
- [x] Committed as `✨ move on at a Claude limit, or wait and continue`.

## Comments

**Built (2026-12-10).** Tests:

- `apps/core/src/claude/limits.test.ts` sends each subscription task's events through core's real ingest and runs the queue's `claude.continue` through core's handler, on Postgres:
  - `F-018/c11`: two subscriptions' figures from scripted `subscription.usage`, each its own; a later reply arriving first stands. No log line carries a figure.
  - `F-018/c12`: the move at Work's limit (the line, `credentials.changed`, ostra's continue line as the next turn); Personal's weekly limit with no reset named binds until its known weekly reset; the wait for Work's earlier reset, its job an hour out.
    - A message, a PR comment and keep working are held, then sent at the reset in order with their own intents.
    - A queued task of the same member waits `subscription-limit` with its continuation at the reset, then is offered again.
    - The box stops by its idle rule during a second wait: the continuation reopens the task from its saved work in a fresh box, as its payer, with the held message replayed.
  - `F-018/c13`: a pinned task waits at its own limit, then continues on it with "Your Claude usage limit has reset…". A pin changed mid-turn applies from the next turn.
  - `F-018/c9`: another member drives; the move, the continuation and that member's reopen all bill the starter.
  - `F-018/c14`: the turn records the subscription and its name; nothing is priced; `SpendDaily` is unchanged; a spent project budget doesn't hold the turn; a reopen past the token cap is refused.
  - `F-018/c15`: a disconnect mid-turn moves the session at once, and the next credentials fetch has the new token and not the old one, which is gone from the store. The last one disconnected mid-turn: the turn ends normally, then the task waits with the needs-you and a held message. Connecting one again sends the held message.
  - `F-018/c17`: reopened by another member on OpenCode, then back on Claude Code: the template each time, and the starter pays again on Claude Code.
  - `F-018/c10`: the switch off with three mid-turn tasks: no stop; each waits with the needs-you after its turn. A member can't turn it; the admin's change is audited with the running count. Tokens stay. On again continues them.

**Changed from the ticket, and why.**

- **The continuation when the box stopped** is a reopen by ostra (`reopenTask` with `carryOn`): the held messages are replayed as owed messages, else ostra's line is the payer's message. The driver stays, nobody is credited, no person acted, and the audit entry is the system's. It starts from the archive, or from the template (the dispatch's usual choice).
- **A reopen on a subscription profile sets the payer** (`reopenSubscriptionColumnsInTx`): before, a reopened Claude Code task had no payer on its new session and would have been dispatched as a key's. This also covers c9's "a reopen by another member".
- **Held turns are sent whichever wait held them.** Before, a turn held while none could pay (`subscription-unavailable`) wasn't sent when one was connected. ostra's continue line still goes only after a limit cut a turn short; after a "none left", which comes after a finished turn, nothing is sent unless something was held.
- **A queued task held at dispatch by its limits** gets its `claude.continue` at the reset (keyed per task and reset), so it starts then rather than at the next requeue sweep.
- **The switch's use case** (`setMemberSubscriptionsSwitch`, admins only) is in the domain now, for ticket 12's `models.subscriptions.set`. Off: a session between turns waits at once; a running one after its turn (ingest). On: `claude.continue` for every task with the needs-you, or queued `subscription-unavailable`.
- **A needs-you item when the last subscription is disconnected mid-turn** opens at the disconnect, not after the turn. The turn isn't stopped and finishes normally; the item says why the next one won't start.

**Not built here.** The runner's side of "the old token is in no later request" (the key proxy applying `credentials.changed`) is ticket 07's and has its own test. Core's side is tested here: the next credentials fetch, and the deleted secret.
