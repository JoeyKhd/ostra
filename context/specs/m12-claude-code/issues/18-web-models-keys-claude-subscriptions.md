# 18: Web: Models › Keys, Claude subscriptions

Status: ready-for-agent
Builder: web
Blocked by: 12
Features: F-018 (c10, c11)
Packages: `apps/web`
Spec: `../spec.md`, sections 5.8 and 13; targets `models-subscriptions` (with `-light`) and `admin-claude-states` (the switch's cells)

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/` (choice 12). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The section** `Claude subscriptions` under the keys: the switch `Members can use their own Claude subscriptions`, on by default, its description and the line `5 of 24 members connected · 2 profiles paid by them` (members with at least one), from `models.subscriptions.get`.
- **Turning it off asks first:** the dialog names the profiles and the running tasks that will finish their turn and wait, and says the tokens stay; turning it on doesn't ask.
- **The panel:** Setting, Connected, Profiles, This week's turns and tokens, the link to Insights; `What admins see`; `When it's off`. No member's percentage, limit, reset, subscription name or count anywhere.
- **Copy** under `models.subscriptions.*`.

## Done when

- [ ] Tests named for `F-018/c10`: on by default; off asks first with the running tasks named; on again doesn't ask.
- [ ] Tests named for `F-018/c11`: the section and the panel carry turns and tokens and no percentage, limit, reset, subscription name or count.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ add the Claude subscriptions switch`.

## Comments
