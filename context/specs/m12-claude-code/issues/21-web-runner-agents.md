# 21: Web: a runner's Agents

Status: ready-for-agent
Builder: web
Blocked by: 13
Features: F-018 (c3), F-093
Packages: `apps/web`
Spec: `../spec.md`, sections 5.5 and 13; target `context/brand/app-targets/m7/runner-agents.md` and `runner-agents.webp` (approved for milestone 7, built now at 0.116.0); milestone 7's ticket 14 (`wontfix`, its runners part the start)

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header (`context/brand/app-targets/m7/runner-agents.md`, its sizes in CSS px at 1440 wide, its phone layout as described). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956; phone 390×844 as the target describes), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The Agents section** on a runner's page, as the target: each agent's row (name, version with the tooltip `claude-agent-acp 0.116.0 · Agent SDK 0.3.337`, state, image or install, action); `ready`, `preparing` with the builder's progress, `failed` with its reason's words and `Try again` (not for `unsupported`), `available` with `Prepare now`; `OSTRA_AGENT_IMAGE_CLAUDE_CODE` set; the digest's tooltip with Copy; the target's note under Claude Code's row; History's lines.
- **Prepare now** and **Try again** call `runners.prepareAgent` (admins, and the member on their own personal runner); the page polls every 5 s as milestone 5's.
- **Words** in `runner-words.ts`, each an exhaustive `switch`: states, failure reasons, prepare modes, the notes.
- **The task's wait line** `Preparing Claude Code on this runner` and `No runner of {pool} can run Claude Code` from the queue's reasons.
- **Phone:** each agent a block, buttons full width.

## Done when

- [ ] Tests named for `F-018/c3`: each state's row and words, Prepare now and Try again for who may, the version at the pin.
- [ ] Screenshots against the target, desktop and phone, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ show a runner's agents`.

## Comments
