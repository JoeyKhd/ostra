# 15: Web: New task's line, Paid by and the profile menu

Status: ready-for-agent (the several-subscriptions targets are drawn and approved: `c5379e65`, 2026-12-09)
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

- 2026-12-10, web builder: built. The line, Paid by's trigger and menu, and the panel's row are in `apps/web/src/components/claude/claude-line.tsx` (pure parts in `claude-line-words.ts`); New task wires them in `components/tasks/new-task-view.tsx`. The menu's body (`PaidByMenuBody`) is the one ticket 16 opens from the task page.
  - Tests: `claude-line.test.tsx` names `F-018/c9`, `c11`, `c13` (twice: Paid by, and the profile menu's facts) and `c16` (5 tests, all pass). The browser spec `apps/web/e2e/34-claude-new-task.spec.ts` (the seed's new scenes `near`, `one-near`, `all-ended` and its `profile` flag) covers the line's states, Start task dimmed, Paid by and a pin that reaches the task (`read-task.ts` now reads `claudeSubscriptionPinId`).
  - Two API fixes the page needed, in `packages/api` (test `F-018/c9` in `claude-tasks.test.ts`): `tasks.startCheck` read a subscription profile as a key's and said "no key" for it, and `tasks.runnerChoices` refused the member's own runner for it ("provider not allowed"). Both now read it as the start does: no key to find, no budget, and the member's own runner may run it.
  - Deliberate differences:
    - The panel's `Paid by` for a key shows the provider's name in mono and `· key`, without the Anthropic mark: New task doesn't know the provider's kind, only its name.
    - On a subscription profile, What happens next's branch row says what pays and drops the branch's name preview, as the target draws it.
    - A reset on another day reads `resets Tue 15 Dec 01:10`, and a start on another day `on Monday 14 Dec at 09:00`.
    - Paid by sits after Run on in the box, so at 1440 it wraps to the box's second row, as the target draws it; on the phone it takes its own row.
