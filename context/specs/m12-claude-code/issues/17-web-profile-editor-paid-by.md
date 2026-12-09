# 17: Web: the profile editor's Paid by

Status: ready-for-agent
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

- [ ] Tests named for `F-018/c5`: Paid by only on Claude Code; subscriptions hide Provider and offer Claude's models; a key offers only Anthropic-format providers; an automation's picker gives the reason.
- [ ] Screenshots against the targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ add Paid by to the profile editor`.

## Comments
