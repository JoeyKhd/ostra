# 20: Web: Home's model step and the token's needs-you

Status: ready-for-agent (held: waits for the targets' update for several subscriptions per member, being drawn by another agent in `context/brand/app-targets/m12-claude-code/` since 2026-12-09)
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

- [ ] Tests named for `F-018/c18`: the step's two ways, and its done state by a subscription.
- [ ] Tests named for `F-018/c16`: a row per ending subscription, naming it, from two weeks before its end, gone after its renewal.
- [ ] Screenshots against the updated targets, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ add the Claude way to Home's model step`.

## Comments
