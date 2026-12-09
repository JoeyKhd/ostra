# 16: Web: the task page at a limit, moving on, Paid by and the needs-you

Status: ready-for-agent (held: waits for the targets' update for several subscriptions per member, being drawn by another agent in `context/brand/app-targets/m12-claude-code/` since 2026-12-09)
Builder: web
Blocked by: 13; the targets' update
Features: F-018 (c12, c13, c14, c15)
Packages: `apps/web`
Spec: `../spec.md`, sections 4 and 13; targets `task-claude-limit`, `task-claude-states`, `task-claude-limit-phone` (each with `-light`), as updated for several subscriptions

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/`, as updated for several subscriptions (choices 7, 9, 10 and 16). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956; phone 390×844 where drawn), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **Moving on:** the thread's quiet line "Work reached its 5-hour limit; continuing on Personal." (milestone 10's notice), names to the payer only ("A Claude subscription reached its limit; continuing on another." to others), and a pin cleared because its subscription went.
- **At the limit, all of them:** the status `Waiting · usage limit` · `continues at 15:40`, grey, never failed; the thread's line "All your Claude subscriptions are at their limits. Continues at 15:40" (or a pinned one's) with the window and `Stop`; the weekly limit with its day; after the reset, one past-tense line with how long it waited; queued at a reset: `Queued · starts at 15:40, when your Claude session resets`.
- **Held messages:** the composer's line; a message sent meanwhile marked `held until 15:40`, then `sent at 15:40`.
- **A turn's numbers:** tokens, then `on your Claude subscription · Work` to the payer (`on Sam's Claude subscription` to others), never a cost; the tooltip's `Paid by` in place of `Spend`.
- **Properties' Paid by:** to the starter with two or more allowed, Automatic or one pinned, "from the next turn"; to everyone else the payer's name only.
- **The panel:** `Paid by` (`Your Claude subscription · Work`, or `Sam's Claude subscription` to others with the full name on hover, or `Anthropic · key`); Spend `None · a subscription`; Session `Waits until 15:40`. To an admin, no percentage, limit, name or count beyond the task's own wait.
- **Q366's needs-you,** when no subscription is left, for the starter (or the project's members when they left): the words, `Connect one in Account › Claude` and `Reopen on a profile paid by a key` (F-033's reopen with the profile chosen), amber as needs-you items are.
- **Phone:** the lines wrapped, Stop beside the limit's, the held message.
- **Copy** under `task.claude.*`.

## Done when

- [ ] Tests named for `F-018/c12`: the move line, the status, the all-at-limits line, Stop, the held message's two states and the continued line.
- [ ] Tests named for `F-018/c13`: Properties' Paid by for the starter, read-only to others, saying "from the next turn".
- [ ] Tests named for `F-018/c14`: a subscription turn's footer and tooltip carry tokens, no cost, and the subscription's name to the payer only; Spend reads `None · a subscription`.
- [ ] Tests named for `F-018/c15`: the needs-you's words and both actions.
- [ ] Screenshots against the updated targets, desktop and phone, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ show a task moving on or waiting at a Claude limit`.

## Comments
