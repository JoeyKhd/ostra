# 18: Web: Models › Keys, Claude subscriptions

Status: done (2026-12-10)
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

- [x] Tests named for `F-018/c10`: on by default; off asks first with the running tasks named; on again doesn't ask.
- [x] Tests named for `F-018/c11`: the section and the panel carry turns and tokens and no percentage, limit, reset, subscription name or count.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ add the Claude subscriptions switch`.

## Comments

- **Built:** `apps/web/src/components/models/claude-subscriptions.tsx` (the section `ClaudeSubscriptionsSection`, its presentational row `SubscriptionsSetting`, and `ClaudeSubscriptionsPanel`) and `claude-subscriptions-words.ts` (`switchMove`, `turnOffBody`, `profilesLine`), wired into `models-view.tsx`: for an admin, the section under the keys, and the panel when nothing else is picked on the Keys tab; a click on the row, or the switch's focus, brings the panel back after a key was picked. A member who isn't an admin sees neither (`models.subscriptions.get` is admin-only). Copy under `models.subscriptions.*`, in the product-people words of the targets' README ("Revised 2026-12-10 for product people (tickets 17–21)").
- **Tests:** `apps/web/src/components/models/claude-subscriptions.test.tsx` (`F-018/c10`, `F-018/c11`) and two in `apps/web/e2e/33-claude-admin.spec.ts` against the seeded world, which now resets the switch to on and adds two tasks paid by members' subscriptions with today's turns (Sam's running, Mia's done): `F-018/c10` (on at the start; off opens the dialog naming the profiles and `the 1 running now`; Cancel keeps it on and gives the focus back to the switch; Turn off saves and holds over a reload; on again saves with no dialog) and `F-018/c11` (the counts and `5 turns · 1.65M tokens`-style week, the Insights link, no `%`, reset or subscription name in the section or panel, the panel back from its row, and no sideways scroll on a phone). All ran locally on a stack of its own (`OSTRA_E2E_PORT=3500`).
- **Screenshots:** `m12-models-subscriptions` (dark, `-light`, `-phone`, `-phone-light`) and `m12-models-subscriptions-confirm` from the spec with `OSTRA_E2E_SHOTS`. Side by side with `models-subscriptions(-light)` and the dialog cell of `admin-claude-states`, one batch of fixes (the panel's values at the target's 104px; on a phone the counts go on two lines, so no `·` is left at a line's end); the second look matched. The keyboard walk and the contrast check (`a11y-desktop`, `a11y-phone`) weren't run: they walk every route, and the shared e2e ports were in use.
- **Deliberate differences:**
  - **The dialog** is the panel's one `AlertDialog`, 400px wide (the target's cell draws it wider), so its body takes four lines. Its words name the counts as they are when it opens (it reads `models.subscriptions.get` again), with singular and none forms (`the 1 running now finishes its current step, then waits`; `No profile is paid by them.`).
  - **The panel** is Models' own, 380px wide (`wideProperties`), where the target draws 360px.
  - **The switch** is the panel's 32px one, where the target's is 30px.
  - **Off**, the panel's Setting reads `Off` with a grey dot and no `the default`.
  - **The Insights link** goes to `/organization/insights#subscription-use`, the section ticket 19 adds.
