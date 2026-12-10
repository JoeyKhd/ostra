# Target: Board settings — People

- **Pictures:** `board-github-people.png` / `.webp` (dark, 1440×956), `board-github-people-light.png` / `.webp` (light)
- **Features:** F-162, F-163, F-164
- **Ticket:** 11

## What it shows

The `People` tab of `acme/calculator` under project **Boards** (viewed by Priya Shah, whose GitHub account is not linked yet):

- **Assignees:** teal switch `Assign the ticket to whoever drives the task` (on by default on new boards) with plain copy explaining that ostra adds the driver on start or takeover without removing existing assignees.
- **Commands on GitHub:** plain lead (`Members can type /ostra in an issue's comment to start or steer its task.`), a compact example comment (`anaruiz`: `/ostra fix it, and add a test for 0.5` with `👀 1`), and three scannable rules (`On an issue with no task` including `/ostra refine`, `While its task runs`, `Once its task is done`).
- **Link prompt (unlinked viewer):** neutral grey box with `Your GitHub account isn't linked, so ostra wouldn't know a comment is yours.` and a `Link your GitHub account` button.
- **Comments from anyone (`a public repo only`):** off by default, explaining that outside comments stay out of agent context and outsiders' `/ostra` starts nothing.
- **Right panel:** `Members on GitHub` (`4 of 5 linked`), listing each project member's linked GitHub login or `not linked`, plus a note explaining that unlinked members are named in ostra's comment without an `@`.

## States covered

- Viewer without linked GitHub account (`Priya Shah · you`).
- Viewer with linked GitHub account (`board-github-states.png`).
- Private repo hides `Comments from anyone` (per milestone 13).

## Words

- `Assign the ticket to whoever drives the task`
- `Members can type /ostra in an issue's comment to start or steer its task.`
- `Your GitHub account isn't linked, so ostra wouldn't know a comment is yours.` · `Link your GitHub account`
- `ostra assigns and mentions members by their linked account. Someone who isn't linked is named in ostra's comment without an @.`
