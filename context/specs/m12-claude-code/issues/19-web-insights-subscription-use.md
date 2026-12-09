# 19: Web: Insights, subscription use by member

Status: ready-for-agent
Builder: web
Blocked by: 13
Features: F-018 (c11, c14), F-108
Packages: `apps/web`
Spec: `../spec.md`, sections 5.6 and 13; target `insights-subscriptions` (with `-light`)

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/` (choice 13). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The section** `Subscription use, by member`, chip `Subscription`, right under the six figures: Member, Tasks, Turns, Tokens, Share of tokens, and the total, each member's row summed across their subscriptions; never a percentage of a plan, a subscription's name or how many a member has; from `insights.subscriptions` over the page's range.
- **The Tokens and spend figure** notes the subscription tokens it leaves out of spend (`and 26.2M on subscriptions`).
- **The panel's spend group** says what spend leaves out.
- No section when no subscription turn falls in the range.
- **Copy** under `insights.subscriptions.*`.

## Done when

- [ ] Tests named for `F-018/c14`: the section's rows sum turns and tokens per member, and the figure's note reads the subscription tokens apart from spend.
- [ ] Tests named for `F-018/c11`: a member with two subscriptions is one row; no percentage, limit, reset or subscription name on the page.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ add subscription use to Insights`.

## Comments
