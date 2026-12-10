# 08: Domain: the catalog, Paid by, subscriptions, the choice, the limit, spend, reopen, setup

Status: done
Builder: core
Blocked by: 01, 02, 03
Features: F-018 (c4, c5, c6, c7, c9, c10, c12, c13, c14, c15, c17, c18), F-021, F-037, F-084, F-033, F-076
Packages: `packages/domain` (and its `testing/`), `context/domain-model.md`, `docs/configuration.md`
Spec: `../spec.md`, sections 4, 5.6, 5.9 and 15; milestone 7's tickets 02, 05, 09 and 37 (`wontfix`, their text the start)

## What to build

- **The agent catalog:** `opencode` and `claude-code` from the adapter classes, with display name, `requires`, `optionsSchema`, capabilities and `subscriptionModels`; `agentSteersMidTurn` reads it.
- **Profiles:** `saveAgentProfile` with `paidBy` and `agentOptions`: `paid-by-unsupported` on an agent without `memberSubscription`; on `key`, `model-format` naming the provider when its format isn't one the agent takes; on `member_subscription`, no provider and a model from `subscriptionModels` (`model-not-offered`); options through the adapter's schema. Intake rules, schedules and webhook automations refuse a subscription profile with `subscription-profile`, its words the picker's reason.
- **A member's subscriptions:** each one's lifecycle as a discriminated union, `connected` → `ending` → `ended` (`expired` | `refused`), deleted by Disconnect or the member's removal, its token replaced in place by Renew (the same account when known); `connectSubscription` (named from the email or "Pasted token", last in the order, used for all projects) refusing an account the member already has (`duplicate-account`, naming the existing one to its member); `renameSubscription` (1 to 40 characters, trimmed), `reorderSubscriptions` (the member's whole list, every ID once), `setSubscriptionUseFor` (all projects, or projects the member can open); each the member's own; exhaustive tests.
- **The ClaudeAccountKit port** (start, finish, paste, profile read) and its fake in `domain/testing/` with every outcome and two accounts.
- **The payer and the choice:** `payerOf(task, profile)` (`creatorMemberId`; a follow-up review task inherits; an `automation` origin or none is `no-payer`); `allowedSubscriptions(payer, projectId)` (the switch on, then the payer's in their order, not ended, whose Use for takes the project); `chooseSubscription(task, now)` (pinned: the pin if allowed, `wait` at its limit; Automatic: the first allowed not at a limit; all at limits: `wait` until the earliest reset; none: `unavailable`), run before every turn.
- **Admission and dispatch:** the choice before the runner choice; the runner choice filters by agent and prepares; the queue's reasons `agent-preparing`, `agent-missing`, `subscription-limit`, `subscription-unavailable`, each with its words from the targets' copy.
- **Pinning:** `setTaskSubscriptionPin` (the starter only, an allowed subscription or null for Automatic, applied from the next turn, audited `claude.pin_changed`); New task's start takes a pin, offered only with two or more allowed.
- **The organization's switch:** `memberClaudeSubscriptions` read as on with no row; turning it off is `noSubscriptionLeft` for every live subscription session after its turn, tokens kept.
- **At a limit, moving on** (spec section 5.6): `turn.limited` → that subscription's `limitedUntil` and `limitWindow` (a `null` reset: its latest reset for that window, else one hour, then checked again), then the choice: another (Automatic) → the session's subscription in use changes, `credentials.changed`, the thread's line "{name} reached its {window} limit; continuing on {next}." and the next turn at once, audited `claude.moved_on`; none, or pinned → the task's `limitResetAt` and `limitWindow` (the earliest reset), `claude.continue` enqueued then, any turn meanwhile held through `holdTurnInTx` with `heldForUsageLimit`, the continuation choosing again and starting the next turn with the held messages or ostra's continue line; Stop clears the wait. A queued subscription task waits `subscription-limit` only while its own choice says `wait`.
- **A subscription gone:** `subscriptionGone(subscription, reason)` (disconnected: moves its sessions on at once; ended, refused, or the project taken out of its Use for: at the next turn); a pin on it is cleared and the task goes Automatic, the thread saying so (Q379); `noSubscriptionLeft` → the task waits after its turn with a `subscription_unavailable` needs-you for the payer, or for the project's members when the payer left (Q375); connecting an allowed one resolves the items and continues the tasks; never moved to another member's subscription or a key on its own.
- **Spend:** subscription turns record tokens, the subscription that paid each (`claudeSubscriptionId`, and its name for its member), and `spentMicroUsd: 0`, outside `SpendDaily` and every budget, never a budget hold (Q365); a subscription task's spend cap counts tokens (Q377).
- **Insights:** `subscriptionUseByMember` (summed per member across their subscriptions) and `ostraShareOfWindow(subscription)`.
- **Reopen on another agent** (F-033): a fresh box from the rebuild template on the same branches and PRs, both ways.
- **Setup:** the model step done by one connected subscription while the switch is on; `ensureClaudeCodeSubscriptionProfile`; a new project's default code profile is it when the organization has no provider.
- **`domain-model.md`:** a member's Claude subscription and its lifecycle, the choice, moving on, an agent on a runner, an agent image, and the task's wait at a limit under the task's and session's lifecycles. **`docs/configuration.md`:** the runner settings' lines if ticket 06 hasn't added them.

## Done when

- [ ] `F-018/c4`: a Claude Code task is offered only to a runner with it `ready` or preparable, waits as `agent-preparing` while one prepares, and as `agent-missing` when none can; a minor-10 runner is never offered it.
- [ ] `F-018/c5`: each refusal of `saveAgentProfile` (Paid by on OpenCode, a key in another format naming its provider, a subscription with a provider or a model it doesn't offer).
- [ ] `F-018/c6`: a second subscription is added last; a known account twice for one member is refused, naming the first; two pasted tokens of unknown accounts are both kept; the same account for two members is kept for each (Q378).
- [ ] `F-018/c7`: rename, reorder and Use for are the member's alone and change the choice's order and scope; another member's or an admin's call is refused.
- [ ] `F-018/c9`: the starter pays for the whole task across another member's steer and reopen; each turn uses their first allowed, usable subscription not at a limit; none allowed or usable can't start, with its reason; each automation kind refuses a subscription profile.
- [ ] `F-018/c10`: no switch row reads on; off refuses a start, makes a running task wait after its turn, and keeps the tokens.
- [ ] `F-018/c12`: a limited turn on Work moves an Automatic task to Personal with the thread's line and starts the next turn at once; with Personal at its limit too the task waits until the earlier reset, a message meanwhile is held and sent then, a queued task of the same member waits only when its own choice does, and the continuation goes back to Work once Work has reset; Stop clears the wait.
- [ ] `F-018/c13`: a pinned task waits at its subscription's limit instead of moving on; a pin changed mid-task applies from the next turn; a pin to a subscription not allowed for the project is refused.
- [ ] `F-018/c14`: a subscription turn records its tokens and the subscription that paid it, costs nothing, and moves no `SpendDaily` row or budget.
- [ ] `F-018/c15`: disconnecting the subscription in use moves the task on at once; ended, refused and descoped move it at the next turn; a pinned one gone clears the pin; with none left (every one gone, the switch off, the member left) the task waits with the needs-you for the right audience and never moves to another member or a key.
- [ ] `F-018/c17`: a reopen from Claude Code to OpenCode and back starts from the rebuild template, never the archive.
- [ ] `F-018/c18`: connecting a subscription with no provider ticks the model step and makes the "Claude Code" profile the new projects' default.
- [ ] The lifecycle switch is exhaustive; another organization's rows, and another member's subscriptions, stay unseen in every new read.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add Claude subscriptions to the domain` (it may land in a few commits, one per part).

## Comments

- **Done 2026-12-10.** The tests, by key:
  - `apps/core/src/claude/subscriptions.test.ts` runs the domain's use cases on Postgres. Each scenario has members of its own.
    - `F-018/c5`: every `saveAgentProfile` refusal, and a subscription profile that saves.
    - `F-018/c6`: the order, the duplicate account, two unknown pasted tokens, the same account for two members, Sign in with Claude's refusals and Q376's paste outcomes.
    - `F-018/c7`: rename, reorder and Use for, refused to another member and to an admin.
    - `F-018/c9`: the payer across another member's steer, the start's reasons, and the three automation kinds.
    - `F-018/c10`: the switch.
    - `F-018/c12`: moving on, the wait, a held message, a queued task's own choice, back on Work, and Stop.
    - `F-018/c13`: pins.
    - `F-018/c15`: disconnected, refused, ended and descoped; the pins; none left for the payer, then for the project's members.
    - `F-018/c17`: a reopen's plan both ways.
    - `F-018/c18`: setup in organization B, which has no provider.
    - Isolation across organizations and members.
  - `packages/domain/src/milestone-12.test.ts`: the catalog, the three lifecycles' whole tables, the payer, the choice, a limit's reset, and the queue's new waits.
- **Left for later tickets:**
  - `F-018/c4`, the runner choice by agent, is core's dispatch: ticket 10.
  - `F-018/c14`, a subscription turn's tokens through ingest with no `SpendDaily` row, is ticket 11's test. Ingest already writes the turn's `claudeSubscriptionId` and name.
  - The spend cap's tokens for a subscription session (Q377) come with the task spec, ticket 10. `spendCapFor` already counts tokens when the session has no priced model row.
  - Insights' `subscriptionUseByMember` and `ostraShareOfWindow` are in `claude/insights.ts`. Ticket 13's API and ticket 11's figures test them.
- **Changes from the ticket:**
  - **The thread's lines** are one server-only event, `subscription.moved` (minor 11's new event options). It carries IDs only (moved-on, waiting, continued, pin-cleared, unavailable). The API names the subscriptions for their member alone, so a name never sits in the task's events, which every member of the project reads.
  - **The `subscription_unavailable` needs-you** is for the payer as the `driver` audience while they're active, and for `project_members` once they've left. There is no "payer" audience, and the starter is the driver unless someone took over.
  - **The new waits name the agent** as the panel shows it ("Claude Code"), so the web's words need no catalog.
  - **The `agent-*` and `subscription-*` waits' words** are in `apps/web/messages/en.json`, from the targets' copy.
