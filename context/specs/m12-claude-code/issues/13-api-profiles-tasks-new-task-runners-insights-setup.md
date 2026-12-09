# 13: API: profiles, tasks, New task's line, runners, Insights, setup

Status: ready-for-agent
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

- [ ] `F-018/c5`: `agentProfiles.save` returns each refusal as its typed error; `agents.list` gives Claude's models for a subscription profile.
- [ ] `F-018/c9`: `newTask.claudeLine` says why a start can't happen (none connected, none allowed for the project, ended), and a task's `paidBy` names its starter to every viewer.
- [ ] `F-018/c11`: `newTask.claudeLine` gives the caller's own figures only, amber from 90%; an admin's task, Insights and runners payloads hold no percentage, limit, reset, subscription name or count.
- [ ] `F-018/c13`: the Paid by choices appear with two or more allowed and not with one; `tasks.setSubscriptionPin` is the starter's alone and refuses a subscription not allowed for the project.
- [ ] `F-018/c14`: a subscription task's Spend is `none`; a turn's subscription name reaches the payer and no one else; `insights.subscriptions` sums turns and tokens per member.
- [ ] `F-018/c18`: the checklist's step reads done by a subscription, and names the profile it made.
- [ ] Another organization's profiles, tasks and figures stay unseen.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `packages/api` and `apps/web` pass.
- [ ] Committed as `✨ add Claude Code to the task and profile APIs`.

## Comments
