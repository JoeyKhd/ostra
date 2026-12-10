# 13: API: profiles, tasks, New task's line, runners, Insights, setup

Status: done (2026-12-10)
Builder: api
Blocked by: 08, 10, 11
Features: F-018 (c5, c9, c11, c13, c14, c18), F-021, F-108, F-076, F-093
Packages: `packages/api`
Spec: `../spec.md`, section 5.8

## What to build

- **`agents.list`:** the catalog, each agent's `subscriptionModels`, its options' fields and its pin.
- **`agentProfiles.save` / `get`** with `paidBy` and options, the domain's refusals as typed errors, and the members-connected count for the editor's line; automations' profile pickers with each subscription profile's reason.
- **`newTask.claudeLine`:** the caller's line for a profile and a project, by state (figures under 90%, 90% and over, at the limit, all at their limits, the weekly limit, no figures, none connected, none allowed for the project, ended, turned off), naming the subscription that would pay, with what Start does; and the Paid by choices when two or more are allowed (Automatic with the order's names, then each one).
- **`tasks.create`** takes the pin; **`tasks.setSubscriptionPin`** (the starter only, from the next turn).
- **Tasks:** payloads gain `paidBy` (`key` with the provider, or `member-subscription` with the payer's display name, or "Your" when the caller is the payer, and to the payer only the subscription in use and the pin), the limit's wait (window, reset), the thread's move lines (names to the payer only), held turns, Spend `none` for a subscription, and a turn's subscription name for its footer and tooltip, to the payer only; the `subscription_unavailable` needs-you with its two actions.
- **`insights.subscriptions`:** tasks, turns, tokens and share of tokens per member for the range, summed across each member's subscriptions, plus the figure's subscription tokens; admins only, as Insights.
- **Runners:** `runners.get` with `agents` (version, state, progress, failure reason) and `AgentImage`s; `runners.prepareAgent` (admins, or the runner's owner on a personal runner).
- **Setup:** the checklist's model step done by a subscription, and the profile it made.

## Done when

- [x] `F-018/c5`: `agentProfiles.save` returns each refusal as its typed error; `agents.list` gives Claude's models for a subscription profile.
- [x] `F-018/c9`: `newTask.claudeLine` says why a start can't happen (none connected, none allowed for the project, ended), and a task's `paidBy` names its starter to every viewer.
- [x] `F-018/c11`: `newTask.claudeLine` gives the caller's own figures only, amber from 90%; an admin's task, Insights and runners payloads hold no percentage, limit, reset, subscription name or count.
- [x] `F-018/c13`: the Paid by choices appear with two or more allowed and not with one; `tasks.setSubscriptionPin` is the starter's alone and refuses a subscription not allowed for the project.
- [x] `F-018/c14`: a subscription task's Spend is `none`; a turn's subscription name reaches the payer and no one else; `insights.subscriptions` sums turns and tokens per member.
- [x] `F-018/c18`: the checklist's step reads done by a subscription, and names the profile it made.
- [x] Another organization's profiles, tasks and figures stay unseen.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `packages/api` and `apps/web` pass.
- [x] Committed as `✨ add Claude Code to the task and profile APIs`.

## Comments

**Built (2026-12-10).** Tests in `packages/api/src/routers/claude-tasks.test.ts`, through the panel's API on Postgres with the account kit in memory. Sam starts tasks on his own subscriptions; Lee (a colleague on the project) and an organization admin are the other viewers.

- `F-018/c5`: `agents.list` gives Claude Code's three subscription models (and none for OpenCode); the built-in profile names one of them. `agentProfiles.save` refuses Paid by on OpenCode, a model Claude Code doesn't offer on a subscription and a Claude Code key profile with no provider, each `BAD_REQUEST` with words that say what to change; a member is refused. `agentProfiles.get` carries `paidBy`, `agentOptions` and, to an admin only, `memberSubscriptions` (the editor's members-connected line). `forStart` gives each profile's `paidBy`, `providerName` and `automationRefusal`.
- `F-018/c9`: `newTask.claudeLine` gives `unavailable` with `none-connected`, `none-for-project` and `all-ended` (with when the last token ended); a key profile's line is `key`. A task's `paidBy` names Sam to Sam, Lee and the admin. A stopped task reopens on a key profile (`tasks.reopen`'s new `agentProfileId`); an archived one is refused and nothing changes.
- `F-018/c11`: the line is the caller's own (another member's line on the same profile and project holds none of Sam's names, IDs or figures). Lee's and the admin's `tasks.get`, `tasks.history`, `tasks.eventLog`, and the admin's `insights.subscriptions`, `insights.get` and `runners.list` hold no subscription name, ID, figure, reset, email or status, searched by value as numbers and dates.
- `F-018/c13`: Paid by shows with two allowed and not with one; the amber mark is 90% (`NEARLY_USED`), plain on Automatic with another to move to and amber when pinned; at a limit Automatic passes it, pinned starts later and says Automatic would start now; every one at its limit starts at the earliest reset; a pin to one not allowed reads as Automatic. `tasks.setSubscriptionPin` is refused to Lee and the admin, refuses a subscription kept to another project, round-trips for Sam (audited twice) and is not found from organization B.
- `F-018/c14`: Spend says a subscription pays; each turn says it ran on a subscription, and names which only to Sam; `insights.subscriptions` sums turns and tokens per member across their subscriptions, filters by project, is an admin's only, and B's admin sees none of A's.
- `F-018/c18`: the model step is open, then done once a member connects, with `claude` naming the built-in "Claude Code" profile; B's step stays open.
- Runners: `runners.get` lists a runner's agents and its agent images; `runners.prepareAgent` sends `agent.prepare` for the runner's owner or an admin, nothing for an agent already ready, and refuses another member, an agent the runner doesn't list and a runner below minor 11.
- The isolation suites list the new queries (`agents.list`, `newTask.claudeLine`, `insights.subscriptions`) in every query's leak check and the matrix, and the readers of `ClaudeSubscription`, `ClaudeSubscriptionProject`, `AgentImage` and `UsageLimitHeldTurn`.

**Changed from the ticket, and why.**

- **What the payer alone sees, everywhere a task is read.** A subscription's ID, name, figures and resets are the payer's own (the targets' choice 32), so to anyone but the task's starter: `subscription.usage` and `subscription.refused` events are left out; `turn.limited` carries the ID `unseen` and no reset; `subscription.moved` carries no IDs and no reset; and a `subscription-limit` wait reason has no reset (`DispatchWaitView`). This holds for `tasks.get`, `tasks.history`, `tasks.eventLog`, the live stream, `tasks.list`, the home board, the inbox and the pool's queue. The window (5-hour or weekly) stays visible, as the targets' "Reached a 5-hour limit; continuing on another of Sam's Claude subscriptions." shows it. The panel words a hidden reset as "Starts when the Claude usage limit of the member who started it resets."
- **Spend `none`** is `spend.paidBySubscription: true` beside the existing unit, so the panel's Spend reads `None · subscriptions` without a new unit every reader would have to handle.
- **The needs-you's second action** (reopen on a profile paid by a key) is one call, `tasks.reopenOnProfile({ taskId, clientMessageId, agentProfileId, text?, intent?, fileIds? })` → `{ sessionId, stopped }` (settled 2026-12-10): one transaction stops a task that's still running and reopens it on the profile, and a refusal (a profile the member may not use, or archived) rolls both back, so the task is never left stopped. Without `text` it carries on: the held messages are replayed, else "Carry on from where you stopped." Its errors are `tasks.reopen`'s. `tasks.reopen` with `agentProfileId` still works. Tests: `F-018/c15` in `claude-tasks.test.ts` (the API) and `apps/core/src/claude/limits.test.ts` (on Postgres's own outbox: a refused call sends the runner nothing).
- **`paidBy`** on `tasks.get` is `key` (with the provider's name) or `member-subscription` with the payer, `yours`, the held messages' count, and `own` (the pin, the one paying now and since when, the order Paid by's menu offers, the names behind the move lines, the wait) for the payer only.
- **The setup step's field** is `claude: { profileId, profileName } | null` on the `model-provider` step, set only while no model provider exists.
- **`tasks.create`'s pin** came with ticket 10 (`claudeSubscriptionPinId`).
