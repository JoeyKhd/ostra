# 15: Web: New task's line, Paid by and the profile menu

Status: ready-for-agent (held: waits for the targets' update for several subscriptions per member, being drawn by another agent in `context/brand/app-targets/m12-claude-code/` since 2026-12-09)
Builder: web
Blocked by: 13; the targets' update
Features: F-018 (c9, c11, c13, c16)
Packages: `apps/web`
Spec: `../spec.md`, sections 4 and 13; targets `new-task-claude`, `new-task-claude-states`, `new-task-claude-phone` (each with `-light`), as updated for several subscriptions

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/`, as updated for several subscriptions (choices 6 to 8). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956; phone 390×844 where drawn), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The line under the box,** for a profile paid by subscriptions only, from `newTask.claudeLine`, where the budget and no-key lines sit, about the subscription that would pay: the window nearer its limit with its reset; 90% and over amber (`Nearly used: …`), the only amber on the page; at the limit (one at a time, or all at their limits) a muted pause icon and when the task starts or what it moves on to (Start task stays primary); no figures yet, no line; none connected, none allowed for the project, ended and turned off with their links, Start task dimmed as for a missing key.
- **Paid by,** with two or more subscriptions allowed for the project: "Automatic (Work, then Personal)", the default, or one subscription pinned; the choice goes with the start. With one, no choice.
- **What happens next:** `Claude Code works on its own branch, paid by your Claude subscription.` (naming the pinned one when pinned).
- **Paid by** in the side panel in place of `Key`, for every profile: `Your Claude subscription` (· `not connected`) or `Anthropic · key`.
- **The profile menu's facts** say what pays each profile after the model.
- **Phone:** the amber line wrapped under the box; the Paid by choice full width.
- **Copy** under `newTask.claude.*`.
- The browser spec for New task grows these lines, run at the gate.

## Done when

- [ ] Tests named for `F-018/c9`: none connected, none allowed and ended say why and dim Start task; a key-paid profile shows no line.
- [ ] Tests named for `F-018/c11`: the line's states, amber only from 90%.
- [ ] Tests named for `F-018/c13`: the Paid by choice shows with two allowed and not with one, defaults to Automatic in the member's order, and a pinned choice reaches `tasks.create`.
- [ ] Tests named for `F-018/c16`: an ended token's line and its link when no other allowed subscription can pay.
- [ ] Screenshots against the updated targets, desktop and phone, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ show the Claude line on New task`.

## Comments
