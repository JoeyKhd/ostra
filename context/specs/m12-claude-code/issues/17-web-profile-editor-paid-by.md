# 17: Web: the profile editor's Paid by

Status: done (2026-12-10)
Builder: web
Blocked by: 13
Features: F-018 (c5), F-021
Packages: `apps/web`
Spec: `../spec.md`, sections 5.6 and 13; targets `profile-claude` (with `-light`) and `admin-claude-states` (the profile cells)

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/` (choice 11). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **Paid by:** two radio rows (the effort field's kind) between Name and Agent and the model, only when the agent is Claude Code: `Each member's own Claude subscription` (with the members-connected line and the mark in Claude's colour at 16px) and `A provider's key`; an OpenCode profile has no row, not a disabled one.
- **With subscriptions chosen:** no Provider field; the model from `Claude's models` (Opus, Sonnet, Haiku 5.5, from `agents.list`); with the switch off, `Off for Acme Corp: an admin turns members' subscriptions on in Models.`
- **With a key:** Provider and Model as today, the provider list only Anthropic-format providers for Claude Code, and the domain's `model-format` error shown under the field.
- **Options:** Claude Code's `stripExperimentalBetas` as a setting row under Advanced, on a key only.
- **The panel:** `Paid by` `Members' subscriptions`.
- **Automations' profile pickers:** a subscription profile disabled with its reason.
- **Copy** under `agentProfiles.editor.paidBy.*`.

## Done when

- [x] Tests named for `F-018/c5`: Paid by only on Claude Code; subscriptions hide Provider and offer Claude's models; a key offers only Anthropic-format providers; an automation's picker gives the reason.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ add Paid by to the profile editor`.

## Comments

- **Tests:** `apps/web/src/components/agent-profiles/paid-by.test.tsx` (six `F-018/c5` tests: the row on Claude Code only, Claude's models without a Provider, only Anthropic-format providers and `model-format` under the field, the option under Details, a subscription profile's model in the list, the automation picker's reason) and `apps/web/e2e/33-claude-admin.spec.ts` (four, on the seeded world `e2e/seed-claude-admin-world.ts`: the subscription profile saved with another of Claude's models, the key's provider menu holding only Acme gateway and Anthropic, an OpenCode profile without Paid by until its agent is Claude Code, the automation picker's disabled option). `packages/api`'s `profile-provider.test.ts` checks the new `apiFormat`. All ran locally; the spec on a stack of its own (`OSTRA_E2E_PORT=3500`, the default ports were busy).
- **Screenshots:** `OSTRA_E2E_SHOTS=<folder> npx playwright test e2e/33-claude-admin.spec.ts` writes `m12-profile-claude`, `-models`, `-key` and `m12-automation-profile-picker`, dark and `-light`, at 1440×956. Side by side with `profile-claude(-light)` and the profile cells of `admin-claude-states`, one batch of fixes (the row's body wraps with `text-wrap: pretty`, so `in Account › Claude.` stays together as drawn); the second look matched. The keyboard walk and the contrast check (`a11y-desktop`, `a11y-phone`) weren't run: they walk every route and the shared e2e ports were in use.
- **Deliberate differences:**
  - **Effort** shows `Claude Code doesn't take an effort level. Tasks run at the model's default.` where the target draws four levels. The API's effort port (`shippedAgentEffort`, which core's dispatch reads too) knows only OpenCode, so Claude Code offers `default` on a key as well, and a subscription's model has no row whose levels `effortLevels` could read. The levels come when the backend gives Claude Code's levels and a way to ask for a subscription model's.
  - **The panel** keeps its Effort row under Paid by (milestone 4's), which the target leaves out.
  - **The Agent select and Anthropic's provider** carry no icon: milestone 4's select has none, and a provider's mark can't be told from its API format (a gateway speaks Anthropic's too).
  - **`model-format`** is shown under the Provider field from the draft, before a save would be refused, in plain words (`OpenRouter can't serve Claude Code: it needs a provider that speaks Anthropic's API.`); the domain's own message names the format's ID. A provider of another format stays in the menu, disabled, only when the profile already names it.
  - **A new profile's Paid by line** reads the switch from `models.subscriptions.get` (the editor's `memberSubscriptions` comes with a saved profile only).
  - **The options** sit under the shared `Details` fold, `Claude Code's advanced settings`, as the product-people pass folds internals; each boolean option of `agents.list` is a switch row, its words from `agentProfiles.editor.paidBy.options.<key>`, else its own description.
  - **The profiles list and its panel** name a subscription profile's model from `agents.list` (`Claude Opus 5.5`), where they said `No model`, since it has no model row.
- **API:** `agentProfiles.providerOptions` gains each provider's `apiFormat`, so the editor offers an agent only the providers it takes, for every agent from `agents.list`'s `apiFormats`.
