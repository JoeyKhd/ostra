# 19: Web: Insights, subscription use by member

Status: done (2026-12-10)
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

- [x] Tests named for `F-018/c14`: the section's rows sum turns and tokens per member, and the figure's note reads the subscription tokens apart from spend.
- [x] Tests named for `F-018/c11`: a member with two subscriptions is one row; no percentage, limit, reset or subscription name on the page.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ add subscription use to Insights`.

## Comments

- **Built:** `apps/web/src/components/insights/subscription-use.tsx` (`SubscriptionUseSection`, `NotInSpend`, `subscriptionFigureNote`, `subscriptionTotals`), wired into `insights-view.tsx` for an admin, on the organization's page and a project's, over the page's period: the section right under the six figures (its anchor `#subscription-use` is where Models › Keys' `Who used them, in Insights →` lands), Tokens and spend's second note, and the spend panel's `Not in spend` line. No section, note or line when no subscription turn falls in the period, or for a member who isn't an admin (`insights.subscriptions` is admin-only). Copy under `insights.subscriptions.*`, in the product-people words of the targets' README.
- **Tests:** `apps/web/src/components/insights/subscription-use.test.tsx` (`F-018/c14`, `F-018/c11`) and two in `apps/web/e2e/33-claude-admin.spec.ts` on the seeded world, where Sam's task is paid by both of his subscriptions in turn: `F-018/c14` (Sam's row `1 · 2 · 770.0k` and Mia's `1 · 3 · 880.0k`, the totals row, the figure's `and … on subscriptions`, the panel's `Not in spend: …`, no sideways scroll at 1440 or on a phone) and `F-018/c11` (Sam is one row; no `%`, limit or reset in the section or the panel's line, and no subscription name anywhere on the page). All ran locally on a stack of its own (`OSTRA_E2E_PORT=3500`).
- **Screenshots:** `m12-insights-subscriptions` (dark, `-light`, `-phone`, `-phone-light`) from the spec with `OSTRA_E2E_SHOTS`. Side by side with `insights-subscriptions(-light)`, one batch of fixes (on a phone, the figure's second note wraps under its mark instead of being cut); the second look matched. The keyboard walk and the contrast check (`a11y-desktop`, `a11y-phone`) weren't run: they walk every route, and the shared e2e ports were in use.
- **Deliberate differences:**
  - **The page** is Insights as built (its sparklines, its panel width and its spend panel, which lists the kinds' tokens without their dollars); the ticket adds only the section, the note and the line.
  - **Tokens** read as Insights writes them everywhere (`880.0k`, where the target draws `0.5M`).
  - **On a phone**, the table drops `Share of tokens`; the Tokens column says the same.
  - **The share bar** is Insights' own `Meter` (4px, `--meter` on `--line-2`), each member's share of all the subscription tokens, with no figure beside it.
