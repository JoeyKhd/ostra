# Target: Automation conditions on a GitHub board

- **Pictures:** `automation-conditions.png` / `.webp` (dark, 1440×956), `automation-conditions-light.png` / `.webp` (light)
- **Features:** F-159, F-160, F-161, F-164, F-165
- **Ticket:** 12

## What it shows

The project **Automations** intake rule editor (`Triage urgent bugs`) targeting `acme/calculator`:

- **Shared `TicketConditions` rows (`When an issue matches · every condition must hold`):** `Type` (`any of` `Bug`), `Priority` (`any of` `Urgent`, `High`), `Status` (`any of` `Backlog`, `Todo`), `Labels` (`none of` `blocked`), `Assignee` (`is` `Nobody`), issue field `Effort` (`is any of` `Low`, `Medium`), and Project field `Status` on `Calculator roadmap` (`is` `Ready`), plus `+ Condition` and the quiet parity note `Only fields available on GitHub Issues are listed`.
- **Authors toggle:** `People with access to the repo` (selected by default) vs `Anyone`, with plain help explaining that outside-author tasks wait in `Needs approval`.
- **Then start a task:** `Kind` (`Code`), `Mode` (`Plan first`), and `Run on` (`The project's pools`).
- **Right dry-run panel (`Matching now`):** `2 open issues` (`#42` and `#39` with priority marks, type, Effort and Project Status), `Test against all 9 board issues`, and a plain breakdown of the 7 skipped issues.

## States covered

- Full GitHub board condition set (types, priorities, GitHub statuses, labels, assignees, issue fields, Project fields, authors).
- Grouped field picker menu and Linear vs Jira adapter parity pickers without disabled rows (`board-github-states.png`).

## Words

- `When an issue matches` · `every condition must hold`
- `Only fields available on GitHub Issues are listed`
- `Matching now` · `2 open issues` · `Would start a task if this rule ran now.`
- `Test against all 9 board issues`
