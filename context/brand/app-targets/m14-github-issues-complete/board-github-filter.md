# Target: Board settings — Filter

- **Pictures:** `board-github-filter.png` / `.webp` (dark, 1440×956), `board-github-filter-light.png` / `.webp` (light), `board-github-filter-phone.png` / `.webp` (390×844, dark and `-light`)
- **Features:** F-161
- **Ticket:** 11

## What it shows

The `Filter` tab of `acme/calculator` under project **Boards**:

- **Paste a GitHub search:** mono input accepting GitHub issue-search syntax with `Fill the filter` button. Demonstrates the refused-qualifier error state: `sort:updated` underlined with a wavy red line and a plain-English message explaining why nothing was filled.
- **Condition rows (`the filter now`):** shared `TicketConditions` grid (`field · operator · values · ×`) showing `Labels` (`all of` `ostra`, `none of` `blocked`, `wontfix`), `Type` (`any of` `Bug`, `Feature`), `Milestone` (`any of` `v2.15`, `No milestone`), `Assignee` (`any of` `Nobody`, `Ana Ruiz`), issue field `Effort` (`is any of` `Low`, `Medium`), Project field `Status` from `Calculator roadmap` (`is` `Ready`), and `Authors` (`are` `People with access to the repo`).
- **Footer & panel:** `+ Condition`, live match count (`9 of acme/calculator's 23 open issues match now`), and the right panel previewing matching issues (`and 4 more in the Inbox →`) and sample left-out issues with reasons.
- **Phone (390×844):** stacked search input + full-width `Fill the filter` button, and two-row condition cards with 40 px touch targets.

## States covered

- Refused qualifier inline error (`sort:`).
- Accepted GitHub search filling conditions + grouped condition picker menu (`board-github-states.png`).
- Phone layout (`board-github-filter-phone.png`).

## Words

- `Which of acme/calculator's open issues come to calculator's Inbox. An issue that stops matching leaves it.`
- `Paste a GitHub search` · `Fill the filter`
- `sort: isn't something a board's filter can take, so nothing was filled. Take it out and fill again: the board keeps the Inbox's order.`
- `9 of acme/calculator's 23 open issues match now`
