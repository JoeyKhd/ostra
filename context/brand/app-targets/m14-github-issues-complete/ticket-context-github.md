# Target: What the agent got for a GitHub issue

- **Pictures:** `ticket-context-github.png` / `.webp` (dark, 1440×956), `ticket-context-github-light.png` / `.webp` (light)
- **Features:** F-159, F-160, F-164, F-165, F-166
- **Ticket:** 12

## What it shows

A running task started from `acme/calculator#39` with its first thread bubble (`What the agent got`) expanded:

- **Header:** GitHub mark, `acme/calculator#39 from GitHub · what the agent got`, `Open on GitHub ↗`, issue title, and a compact facts strip showing `Type` (`Bug`), `Priority` (`High`), GitHub `Status` (`In progress`), and all `Assignees` (`Alex Kim, Marcus Lee`).
- **Description:** the issue body formatted cleanly with inline code.
- **Fields & Project fields side by side:** left column `Fields` (`Priority`, `Effort`, `Target date`, `Customer`); right column `Calculator roadmap #3` (`Status`, `Iteration`, `Estimate`).
- **Linked issues (`across acme's repos`):** `Parent` (`#61`), cross-repo `Blocked by` (`acme/number-core#14`, read via the wider installation-wide Issues read token), `Blocking` (`#47`), and `Relates to` (`#42`).
- **Comments & footer:** recent comments with member avatars (`Show 1 more ⌄`), footer confirming fields, project fields and links were saved for OpenCode, and `Show full prompt ⌄`.
- **Thread & Properties panel:** folded read step + live `Running pnpm test format` above the composer; simplified properties panel with `Ticket`, `Type`, `Priority`, `Driven by`, `Agent`, `Time`, `On GitHub` sync lines, and folded `Details`.

## States covered

- Expanded GitHub context with issue fields, Project fields and cross-repo linked issues.
- Collapsed context variant (`task-from-issue-command.png`) and restricted field hidden on public repo (`board-github-states.png`).

## Words

- `acme/calculator#39 from GitHub · what the agent got`
- `Fields` · `Calculator roadmap #3` · `Linked issues · across acme's repos`
- `Parent` · `Blocked by` · `Blocking` · `Relates to`
- `Saved for OpenCode with the issue's fields, project fields and links`
