# Target: Task started from Slack

- **Pictures:** `task-from-slack.png` / `.webp` (dark, 1440×956), `task-from-slack-light.png` / `.webp` (light)
- **HTML source:** `html/task-slack.html`, `html/states.html?sheet=channels-task`
- **Route:** `/projects/[project-id]/tasks/[task-id]`
- **Features:** F-169 (c6), F-170, F-171, F-172 (c4)
- **Ticket:** 10

## What it shows

A task (`Fix the flaky login test`) started when Sam Rivera mentioned `@ostra` in `#backend` in Acme's Slack:

- **Header & eyebrow:** monochrome Slack mark with `#backend · from Acme's Slack`, task title, `Running` status, and standard tabs (`Activity`, `Changes`, `Checks`, `Event log`).
- **Compact thread origin divider:** quiet centered divider with monochrome Slack mark naming who started the task and linking directly to the Slack thread (`Sam Rivera started this from #backend in Acme's Slack ↗`).
- **Slack message & steering bubbles:** Sam's starter message tagged `· #backend` highlighting `@ostra`, and a later unmentioned steering reply tagged `· reply in Slack thread`.
- **Needs-you resolved from Slack:** quiet neutral left-ruled block (not amber because it is already answered) showing `Approval · Answered by Sam Rivera in Slack · 14:07` with the approved command (`pnpm db:seed:test`).
- **Live step & composer:** `Running pnpm test auth · 6 steps done · 1:12` above the composer, whose helper text notes `Replies in Slack's #backend thread also reach OpenCode.`
- **Properties panel:** `Slack thread` row with 4-colour Slack mark and cleanly wrapped teal link (`#backend in Acme's Slack ↗`), `Started by` (`Sam Rivera · @ostra`), `Driven by`, `Agent`, `Time`, `In Slack` status summary (`Status card · Working · 8s ago`, `Agent session · Processing · active`, `Approval card · edited`), and folded `Details`.

## States covered

- Channel-started task with in-thread Slack approval resolution and steering reply (`task-from-slack.png`).
- DM-started task (`Sam Rivera started this in a Slack DM ↗`, Properties `Direct message in Acme's Slack ↗`), thread reopen (`Sam Rivera reopened this task from #backend in Acme's Slack ↗`), native Slack Stop button (`Sam Rivera stopped this task from Slack`), and Slack Connect outsider silently ignored and audited with IDs only (`slack-channels-and-task-states.png`).

## Words

- `Sam Rivera started this from #backend in Acme's Slack ↗`
- `Sam Rivera started this in a Slack DM ↗`
- `Approval · Answered by Sam Rivera in Slack`
- `Sam Rivera reopened this task from #backend in Acme's Slack ↗`
- `Sam Rivera stopped this task from Slack`
- `Replies in Slack's #backend thread also reach OpenCode.`
- `Replying in #backend's thread sends a message here, or reopens the task once it's done.`
