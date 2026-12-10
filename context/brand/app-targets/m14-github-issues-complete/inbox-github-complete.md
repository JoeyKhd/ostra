# Target: Inbox with GitHub Issues, complete

- **Pictures:** `inbox-github-complete.png` / `.webp` (dark, 1440×956), `inbox-github-complete-light.png` / `.webp` (light), `inbox-github-complete-phone.png` / `.webp` (390×844, dark and `-light`)
- **Features:** F-158, F-159, F-160, F-164, F-165
- **Ticket:** 12

## What it shows

The project Inbox mixing a GitHub repo board (`acme/calculator`, on GitHub statuses) with a Linear team (`CALC`), ordered by priority (Urgent first, then most recently updated):

- **Filter bar:** search input, `Assigned to me` toggle chip, `Type`, `Priority`, `Status`, `Label` dropdowns, and total count (`9 tickets`).
- **Rows:** checkbox, ostra priority mark (`!`, 3/2/1 bars, or `…`), tracker mark + key (`acme/calculator#42` or `CALC-174`), issue type dot + name (`Bug`, `Epic`, `Feature`, `Task`; blank on Linear), title with inline `Outside` chip or sub-issue progress ring (`3 / 11`), GitHub status (`In progress`, `Todo`, `Backlog`, `Draft`), up to 3 assignee avatars + `+n`, and age.
- **Properties panel (`acme/calculator#39`):** key + `Open on GitHub ↗`, title, `Type`, `Priority`, `Status`, `Assignees` (all of them), `Labels`, `Updated`, an expandable `Details` section holding picked issue fields (`Effort`, `Target date`, `Customer`), picked Project fields (`Calculator roadmap`: `Status`, `Iteration`), and `On GitHub` (`Milestone`, `Author`), followed by `Start a task` with one primary button.
- **Phone (390×844):** `Assigned to me` chip in a horizontal filter rail, two-line rows (priority, key, type, age, avatars on line 1; title + badge on line 2), and `#39` in a bottom sheet with `Details` folded.

## States covered

- Multi-assignee overflow (`#61`: 3 avatars + `+2`).
- Parent sub-issue progress (`#61`: `3 / 11`).
- Unprioritized outside-author issues (`#57`, `#64`) at the bottom with dashed `Outside` chip.
- `Assigned to me` active and restricted field hidden on a public repo (`board-github-states.png`).

## Words

- `Open tickets from 2 boards on your trackers, most urgent first`
- `Assigned to me` · `Type` · `Priority` · `Status` · `Label`
- `Hidden on this public repo` (when a Restricted issue field is unreadable on a public repo)
- `The agent gets the title, the description, the type, the priority, every field and 3 comments.`
