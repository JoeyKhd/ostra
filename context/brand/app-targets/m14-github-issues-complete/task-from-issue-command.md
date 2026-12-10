# Target: Task started by an issue command

- **Pictures:** `task-from-issue-command.png` / `.webp` (dark, 1440×956), `task-from-issue-command-light.png` / `.webp` (light)
- **Features:** F-162, F-163, F-164, F-166
- **Ticket:** 12

## What it shows

A task on `acme/calculator#42` (`Percent key rounds 0.5 the wrong way`) started when Ana Ruiz commented `/ostra` on GitHub:

- **Thread opener:** quiet centered divider with GitHub mark naming who asked and linking directly to the comment (`Ana Ruiz asked on acme/calculator#42 ↗`).
- **Command bubble & ticket context:** Ana's comment bubble tagged `comment on GitHub` highlighting `/ostra`, followed by the collapsed `What the agent got` bubble (`Bug`, `Urgent`, `In progress`, `4 fields · 2 project fields · 2 comments · Show it all ›`).
- **Assignment result line:** quiet inline result row `Assigned acme/calculator#42 to Ana Ruiz (anaruiz) on GitHub` with a green user-check icon.
- **Agent working:** folded read step, concise prose explaining the `roundHalf` fix, folded edit step, and live `Running pnpm test percent` above the composer.
- **Properties panel:** `Ticket` (`acme/calculator#42 ↗`), `Started by` (`Ana Ruiz · /ostra`), `Driven by` (`Ana Ruiz · you`), `Agent`, `Time`; `On GitHub` group listing `👀 Reacted to Ana's comment`, `Assigned anaruiz`, `Status → In progress`, `Task link and comment`, and a quiet note explaining that commenting `/ostra` again steers or reopens the task; folded `Details` at the foot.

## States covered

- Successful `/ostra` start and driver assignment on GitHub.
- Driver assignment miss (unlinked member), steering via `/ostra`, reopening via `/ostra`, takeover assigning the new driver, `/ostra refine` typed prioritized sub-issues, ostra's GitHub comment + `@mention` + link artifact, unlinked mention without `@`, unlinked teammate's one-time reply, and outside author's `/ostra` silently ignored and audited (`task-github-states.png`).

## Words

- `Ana Ruiz asked on acme/calculator#42 ↗`
- `comment on GitHub`
- `Assigned acme/calculator#42 to Ana Ruiz (anaruiz) on GitHub`
- `Not assigned on GitHub: Priya Shah's GitHub account isn't linked` (miss state)
- `Commenting /ostra again on #42 sends a message here, or reopens the task once it's done.`
