# Target: Board settings — Projects

- **Pictures:** `board-github-projects.png` / `.webp` (dark, 1440×956), `board-github-projects-light.png` / `.webp` (light)
- **Features:** F-165 (with milestone 13's Project Status write)
- **Ticket:** 11

## What it shows

The `Projects` tab of `acme/calculator` under project **Boards**:

- **Projects to read (`optional`):** organization GitHub Projects list with teal checkboxes (`Calculator roadmap #3` reading `Status`, `Iteration`, `Estimate`; `Q1 planning #7` reading `Team`; `Support queue #12` unchecked), each showing how many of the repo's issues are on it and a `+ field` picker.
- **Access line:** green check confirming `ostra can read acme's projects. Checked 2 min ago.`
- **Set a project's Status as the task moves (`optional`):** milestone 13's single Project + `Status` field picker (`Stop setting a Status`) and three compact option tiles (`In progress`, `In review`, `Done`).
- **Status sync note:** neutral grey box clarifying that when GitHub's own status sync is on for `Calculator roadmap`, ostra's issue-status write and Project Status write agree on the same step names.
- **Right panel:** `Projects` summary (`Reads`, `Sets Status on`, `Access ✓ Can read and update`, `Last read 40s ago · every 5 min`) with a plain note explaining 5-minute polling because GitHub does not send Project webhooks to Apps.

## States covered

- Organization repo with read & write Project access granted.
- Missing `Organization permissions › Projects: Read-only` walk (grey pending wait, no amber) and personal account explanation (`board-github-states.png`).

## Words

- `Projects to read` · `ostra can read fields from acme's GitHub Projects, such as an issue's Iteration, to show them on its issues and to filter by them.`
- `ostra can read acme's projects. Checked 2 min ago.`
- `If Calculator roadmap keeps its Status in step with issue statuses on GitHub, the two agree: ostra sets In progress, In review and Done on the issue and on the project alike.`
- `GitHub doesn't tell ostra when a project changes, so ostra reads each one every 5 minutes.`
