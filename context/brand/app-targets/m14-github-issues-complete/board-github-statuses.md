# Target: Board settings — Statuses

- **Pictures:** `board-github-statuses.png` / `.webp` (dark, 1440×956), `board-github-statuses-light.png` / `.webp` (light); fallback & archived label in `board-github-statuses-fallback.png` / `.webp` (dark and `-light`)
- **Features:** F-158
- **Ticket:** 11

## What it shows

The `Statuses` tab of `acme/calculator` under project **Boards**:

- **Status source:** radio group choosing between `GitHub statuses` and `Step labels`, each with one plain sentence explaining how ostra moves issues, plus a quiet preview note explaining automatic fallback.
- **Steps:** `Open` (multi-select of open-category statuses: `Draft`, `Backlog`, `Todo`), `Started` (`In progress`), `In review` (`In review`), and `Done` (`Done`, noting GitHub closes the issue as completed), each with a `↳` effect line.
- **Details (folded):** closing ownership (`Done is moved by`) and PR magic word (`Closes` / `Refs`).
- **Right panel:** Board summary, all 8 GitHub statuses on `acme/calculator` with their ostra category (`Draft` noted as open without a documented category), and `What GitHub Issues does here` capability rows (`Agent mode – not in GitHub Issues`).
- **Fallback target (`board-github-statuses-fallback`):** neutral grey notice explaining when GitHub stopped offering statuses and that ostra automatically returned to step labels, single active `Step labels` source (no disabled `GitHub statuses` option), and a red warning when a mapped step label (`ostra: in review`) is archived on GitHub with a direct `Labels on GitHub ↗` link.

## States covered

- Repo with GitHub statuses available (default `GitHub statuses`).
- Automatic fallback to `Step labels` recorded in the audit log (`tracker.status-source-fallback`).
- Archived step label warning on `In review`.
- Repo without GitHub statuses from the start (`board-github-states.png`).

## Words

- `Status source` · `GitHub statuses` · `Step labels`
- `GitHub's statuses are still a preview on GitHub. If they go away on this repo, the board switches to step labels by itself and says so here.`
- `This board went back to step labels. GitHub stopped offering its statuses on acme/calculator on 10 Dec at 16:40.`
- `ostra: in review is archived on acme/calculator, and GitHub won't add an archived label. Unarchive it on GitHub, or pick another label here.`
