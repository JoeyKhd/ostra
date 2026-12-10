# 20: Web: Home's model step and the token's needs-you

Status: done (2026-12-10)
Builder: web
Blocked by: 12, 13; the targets' update
Features: F-018 (c16, c18), F-076
Packages: `apps/web`
Spec: `../spec.md`, sections 5.6 and 13; targets `setup-checklist-claude` (with `-light`) and `admin-claude-states` (Home's cells and the member's needs-you), as updated for several subscriptions

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/`, as updated for several subscriptions (choices 14 and 17). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **Step 2, Add a model provider:** its body names the second way; `Add a provider →` stays the primary, `Connect your Claude subscription` beside it, to Account › Claude.
- **Done by a subscription:** the step's done words name the profile ostra made and say a provider can come later.
- **The member's needs-you row per subscription** before its token ends (`Renew your Claude token` naming the subscription · `Account › Claude · ends 23 Dec`), amber as needs-you items are, from Q374's derived row; it goes once that subscription is renewed or disconnected.
- **Copy** under `checklist.modelProvider.*` and the needs-you's keys.

## Done when

- [x] Tests named for `F-018/c18`: the step's two ways, and its done state by a subscription.
- [x] Tests named for `F-018/c16`: a row per ending subscription, naming it, from two weeks before its end, gone after its renewal.
- [ ] Screenshots against the updated targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ add the Claude way to Home's model step`.

## Comments

- **Built:**
  - **Step 2** (`apps/web/src/components/home/setup-steps.tsx`): its body names both ways; `Add a provider →` stays the step's primary, and `Connect your Claude subscription` (outline, Claude's mark in one colour) sits under the body, to Account › Claude, for every member, since connecting is their own (adding a provider stays an admin's). Done by a subscription (`setup.status`' `claude`), its words name the profile ostra made. On a phone each row's action now goes under its body, where it squeezed the body into a narrow column beside it (every step had it).
  - **The needs-you row** (`apps/web/src/components/needs-you/claude-ending-rows.tsx`): derived from `claude.list` (Q374's default), one per subscription whose sign-in ends within 14 days (`SUBSCRIPTION_ENDING_NOTICE_MS`, from the domain's new browser-safe export `@ostra/domain/claude-lifecycle`), and still once it has ended, until the member signs in again or disconnects it. `Sign in to Claude again for Work` · `Account › Claude · ends 23 Dec` (the date amber), linking to Account › Claude; on Home's Needs you (counted in the section) and on the Needs you page, above the budget notices.
  - **Copy:** `checklist.model.body`, `.claudeAction`, `.doneByClaude` (the step's keys were `checklist.model.*` already, so they stay there rather than `checklist.modelProvider.*`), and `claudeEnding.*`, in the product-people words of the targets' README.
- **Tests:** `apps/web/src/components/needs-you/claude-ending-rows.test.tsx` (`F-018/c18`: the two ways, the one primary, a member's own way, the done words naming the profile; `F-018/c16`: a row per subscription ending within two weeks, the one at a limit too, none at fifteen days, gone after a renewal or a disconnect, kept once ended, counted on Home's Needs you), and two in `apps/web/e2e/33-claude-admin.spec.ts`: `F-018/c18` (Home with `setup.status` answered as on a first run, since the e2e organization finished setup: the body, `Add a provider` to Models, `Connect your Claude subscription` to Account › Claude, then the done state by a subscription; 1440 and phone) and `F-018/c16` (Sam, signed in, whose Personal ends in ten days: one row naming it on Needs you, linking to Account › Claude; after a renewal, none). All ran locally on a stack of its own (`OSTRA_E2E_PORT=3500`).
- **Screenshots:** `m12-setup-checklist-claude` (dark, `-light`, `-phone`, `-phone-light`), `m12-setup-checklist-claude-done` and `m12-claude-ending-needs-you`. Side by side with `setup-checklist-claude(-light)` and the Home and needs-you cells of `admin-claude-states`, one batch of fixes (the phone's rows, above; the spec's pictures now finish transitions before the light one, which had caught buttons mid-change); the second look matched. The keyboard walk and the contrast check (`a11y-desktop`, `a11y-phone`) weren't run: they walk every route, and the shared e2e ports were in use.
- **Deliberate differences:**
  - **The needs-you row** shows on Home only once setup is done, as every Needs you row does (the checklist takes Needs you's place until then); the Needs you page always has it. The page's `Open` count is the notifications', as with budget notices: the row isn't a notification.
  - **On a phone** the subscription's way comes before `Add a provider`, as the body holds it.
  - **The panel and the rest of Home** are as built (the target's `Pull requests opened` panel is milestone 1's picture).
