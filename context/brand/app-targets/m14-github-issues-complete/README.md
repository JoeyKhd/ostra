# Targets for GitHub Issues, complete

Design targets for milestone 14: GitHub Issues with its full planning surface — GitHub issue statuses, issue fields and priority, ticket types (GitHub and Jira), board filters with GitHub search syntax, `/ostra` commands in issue comments, mentions by linked GitHub login, every assignee and driver assignment, reading GitHub Projects' fields, and the task's link artifact and relates-to context. They draw ADR 0077 (`../../../decisions/0077-github-issues-complete.md`), F-158 to F-166 (`../../../features.md`), the spec's section 13 (`../../../specs/m14-github-issues-complete/spec.md`) and its tickets 10, 11 and 12, and the defaults of Q389–Q394.

**Status: ready for maintainer approval.** Every screen is written for product people first (`../../brief.md`, "Audience" and "Voice"): plain words on the surface, GitHub's own words where people already know them (`Backlog`, `In progress`, `Priority`, `Bug`, `Permissions & events`), internals folded behind **Details**, teal switches (`#6FB8AA`), no amber except real **Needs you**, and no disabled control for a capability a tracker lacks. Tickets 11 and 12 start once these targets are approved.

**Milestone 14's web tickets (11 and 12) start by loading `ui-taste` and end with a side-by-side screenshot comparison against these targets.**

## How they're made

As milestones 11, 12 and 13 (`../m13-github-issues/README.md`): real HTML on the panel's own CSS and fonts, rendered by Playwright, not image-model mockups (`../../app-design.md`, rule 5). The `ui-taste` skill's image-first step is this HTML: the page is the picture, rendered at its viewport, inspected by eye, and fixed until it reads right.

- **`ui-taste` was loaded first**, and its `reference/new-work.md`, `reference/operate.md` and `reference/craft.md` playbooks were followed: work from the product (milestone 13's approved GitHub Issues targets, milestone 9's ticket context, milestone 10's compact thread, the simpler task page, and milestone 6's automation editor), render all viewports, inspect every picture visually, batch fixes, re-render and re-inspect.
- **No outside references.** No Uizze MCP, no image model and no Higgsfield credits were used.
- **Loaded, not copied:** each page loads `../../m8/html/m8.css` (tokens for both themes, IBM Plex Sans/Mono, Manrope, the double-sidebar shell), `../../m10-gaps/html/gaps.css`, `../../m11-trackers/html/tr.css` and `tr.js`, `../../m13-github-issues/html/gi.css` and `gi.js`, and for task screens `../../m9/html/m9.css`, `../../m10-thread/html/m10.css` and `../../task-review-simpler/html/rb.css`. Icons are Lucide 0.460.
- **This set's parts:** `html/m14.css` (tokens only, no new colour), `html/m14.js` (components and demo data), and entrypoints `inbox.html`, `board.html`, `context.html`, `automation.html`, `task.html`, `phone.html` and `states.html`.
- **The render:** Playwright's Chromium (`playwright@1.65.1` from the repo's `node_modules`), one browser, closed cleanly at the end, at each target's viewport and 2× to `<name>.png`; `html/to-webp.py` writes `<name>.webp` at 1× CSS pixels. Every desktop and phone target renders dark and `-light`; the state boards render dark at 1440 wide (`fullPage`).

  ```
  node html/render.mjs <path to playwright/index.mjs> [name ...]
  python -I html/to-webp.py [name ...]
  ```

- **The `ui-taste` visual inspection pass** inspected the dark desktop targets, light targets, phone targets and both state boards, and fixed in a batch before re-rendering and re-inspecting:
  - Status source radio buttons whose `.rd` class collided with `gaps.css`'s `.rd` padding and drew oversized rings (renamed to `.srad` with explicit `padding: 0`).
  - Automation editor `.aed .form` inheriting `tr.css`'s `max-width: 470px`, squeezing condition rows and causing remove buttons and the Authors toggle to overlap (reset `.aed .form` to full width and tuned `.aed` to `1fr 340px`).
  - Inbox row 4 (`#61`) assignee `+2` colliding with `40m` age (widened the assignees column from `58px` to `76px` and age to `32px`; synced sidebar Inbox count to `9`).
  - Effort `Medium` demo option dot (`#BF8700`) reading too close to Buoy Amber (changed to `#4D7EBF` cool blue everywhere).
  - Scrolled board tabs (`Filter`, `Priority and fields`, `Projects`, `People`) showing a clipped sliver of the row above at the top edge (added `.page.scrolled` with zero top padding so `.bset-h` lands flush).
  - `Paste a GitHub search` clipping `sort:updated-desc` on desktop and `type:Bug,Feature` on phone (tightened demo search strings so the full query and wavy red underline sit cleanly inside the field).
  - `Child type` select in `Priority and fields` missing its control border because `.ctl` sat outside `.mrows .mrow` (switched to `.csel`).
  - `Projects` right panel `Reads` value clipping `Q1 planning` (used `.prop.ppl` wrapping).
  - `What the agent got` `.gkv .r .v` dots touching option labels and the bottom live step clipping above the composer (added flex gap `6px` on `.gkv .r .v` and tightened vertical rhythm inside `.bubble.got.open`).
  - `board-github-states` Cell 1 `.pas .more` inheriting `m9.css`'s `110×110` box rule and clipping `#39`/`#61` keys (explicitly reset `.pas .more` box rules, hid checkboxes in the narrow state-board cell, widened the key column to `154px`), and Cell 2 restricted field value wrapping cleanly (`white-space: normal`).
  - `task-github-states` `.divider .tx` icons touching names (moved `display: inline-flex; gap: 7px` into `m14.css`).
- **All data is demo data:** Acme Corp, project `calculator`, public repo `acme/calculator` (on GitHub statuses) beside Linear team `CALC`, members Alex Kim (`alex-kim`), Marcus Lee (`mlee`), Ana Ruiz (`anaruiz`), Sam Rivera (`srivera`), Priya Shah (not linked), collaborator `jdoe`, and outside user `octo-reader`. Today is Friday 11 December 2026.

## Screens

| # | Screen | Targets | Note | What it shows |
|---|---|---|---|---|
| 1 | **Inbox** | `inbox-github-complete`, `-light` | [inbox-github-complete.md](inbox-github-complete.md) | GitHub issues beside Linear tickets ordered by priority: type dot, priority mark, GitHub status (`Backlog`, `Todo`, `In progress`, `Draft`), up to 3 assignees + `+n`, parent sub-issue progress (`3 / 11`), `Outside` chip, `Assigned to me` filter, `#39` panel with fields and Project fields under `Details` |
| 2 | **Board: Statuses** | `board-github-statuses`, `-light`; `board-github-statuses-fallback`, `-light` | [board-github-statuses.md](board-github-statuses.md) | Status source (`GitHub statuses` vs `Step labels`) with one line each, `Open` / `Started` / `In review` / `Done` mapped to GitHub statuses, folded `Details` for closing rules; fallback view when statuses disappear plus an archived step label warning |
| 3 | **Board: Filter** | `board-github-filter`, `-light` | [board-github-filter.md](board-github-filter.md) | `Paste a GitHub search` with refused qualifier (`sort:`) underlined and explained inline, shared condition rows (Labels any/all/none, Type, Milestone, Assignee, Effort field, Calculator roadmap Status, Authors), matching count and side panel preview |
| 4 | **Board: Priority and fields** | `board-github-fields`, `-light` | [board-github-fields.md](board-github-fields.md) | Priority field and its four options mapped to ostra's priorities, checkboxes for fields shown in Inbox `Details`, `Child type` for refine's sub-issues, optional `Issue fields: Read-only` note, panel with seen fields and repo types |
| 5 | **Board: Projects** | `board-github-projects`, `-light` | [board-github-projects.md](board-github-projects.md) | `Projects to read` with picked Projects and fields, access check line, milestone 13's Status write below, and the status-sync agreement note |
| 6 | **Board: People** | `board-github-people`, `-light` | [board-github-people.md](board-github-people.md) | Teal switch `Assign the ticket to whoever drives the task`, `/ostra` example and rules, `Link your GitHub account` banner for an unlinked viewer (Priya Shah), `Comments from anyone` switch, panel listing linked members |
| 7 | **Ticket context** | `ticket-context-github`, `-light` | [ticket-context-github.md](ticket-context-github.md) | Expanded `What the agent got` bubble for `#39`: type, priority, status and assignees in header; `Fields` and `Calculator roadmap #3` side by side; `Linked issues` (`Parent`, `Blocked by` across repos, `Blocking`, `Relates to`); comments; live agent turn and `On GitHub` panel |
| 8 | **Automation conditions** | `automation-conditions`, `-light` | [automation-conditions.md](automation-conditions.md) | Intake rule editor on `acme/calculator` using shared conditions: `Type`, `Priority`, `Status`, `Labels`, `Assignee`, `Effort` (`field`), `Status` (`Calculator roadmap`), `Authors` toggle, `Then start a task`, and live dry-run preview |
| 9 | **Task from issue command** | `task-from-issue-command`, `-light` | [task-from-issue-command.md](task-from-issue-command.md) | Task started by Ana Ruiz's `/ostra` comment on `#42`: top thread divider naming who asked and linking the comment, comment bubble, collapsed `What the agent got`, `Assigned acme/calculator#42 to Ana Ruiz (anaruiz) on GitHub` result line, agent working, `On GitHub` panel with 👀 and `/ostra` steer/reopen hint |
| – | **Board & Inbox states** | `board-github-states` | — | `Assigned to me` active; restricted field hidden on public repo; accepted GitHub search; grouped condition field picker; full field list granted + optional walk; repo without GitHub statuses; Projects read permission missing; personal account Projects note; linked viewer on People; Linear vs Jira adapter parity pickers |
| – | **Task & GitHub write states** | `task-github-states` | — | Driver assignment miss (unlinked); steering via `/ostra`; reopening via `/ostra`; takeover assigning new driver; `/ostra refine` typed prioritized sub-issues; ostra's GitHub comment + `@mention` + link artifact + 👀; unlinked mention without `@`; unlinked teammate's one-time reply; outside author's `/ostra` ignored & audited |
| – | **On a phone** | `inbox-github-complete-phone`, `-light`; `board-github-filter-phone`, `-light` | — | 390×844: Inbox with `Assigned to me` chip, two-line rows and `#39` bottom sheet; board Filter tab with stacked search paste and condition rows |

## The copy

Words the pictures carry, for tickets 11 and 12's copy keys. Names, times and numbers are the demo's.

- **Inbox:** filter chip `Assigned to me`; filter dropdowns `Type`, `Priority`, `Status`, `Label`; panel `Details` folded hint `Effort, Target date and 5 more`; restricted field value `Hidden on this public repo`; start line `The agent gets the title, the description, the type, the priority, every field and 3 comments.`
- **Board tabs:** `Statuses`, `Filter`, `Priority and fields`, `Projects`, `People`.
- **Statuses:** `Status source` · `how ostra moves acme/calculator's issues`; `GitHub statuses` (`ostra sets the issue's status, such as In progress, as people do on GitHub.`); `Step labels` (`ostra adds a label for each step, such as ostra: in progress, and closes the issue when the work merges.`); preview note `GitHub's statuses are still a preview on GitHub. If they go away on this repo, the board switches to step labels by itself and says so here.`; fallback notice `This board went back to step labels. GitHub stopped offering its statuses on acme/calculator on 10 Dec at 16:40. Nothing failed: ostra moves issues with the step labels below, and you can choose GitHub statuses again here once GitHub offers them.`; archived label warning `ostra: in review is archived on acme/calculator, and GitHub won't add an archived label. Unarchive it on GitHub, or pick another label here. Labels on GitHub ↗`.
- **Filter:** lede `Which of acme/calculator's open issues come to calculator's Inbox. An issue that stops matching leaves it.`; `Paste a GitHub search` · `the words you'd type in GitHub's issue search` · button `Fill the filter`; refused `sort: isn't something a board's filter can take, so nothing was filled. Take it out and fill again: the board keeps the Inbox's order.`; accepted `Filled 4 conditions from your search. is:open changes nothing: a board takes open issues.`; count `9 of acme/calculator's 23 open issues match now`.
- **Priority and fields:** `Priority` · `orders the Inbox and matches automations, as a Linear ticket's does`; `Priority field` · `A single select on the issue`; `Its options` · `Each as one of ostra's four`; `Fields the Inbox shows` · `under an issue's Details` · `The agent reads every field, shown here or not.`; `Child type` · `for the sub-issues a refine task creates` · `Each new sub-issue gets this type, and the Priority its plan gives it.`; optional grant note `These are the fields seen on acme/calculator's issues. To pick from all of acme's fields and their options, allow Issue fields: Read-only for ostra-acme on GitHub. Nothing needs it. Show me how`.
- **Projects:** `Projects to read` `optional` · `ostra can read fields from acme's GitHub Projects, such as an issue's Iteration, to show them on its issues and to filter by them.`; access ok `ostra can read acme's projects. Checked 2 min ago.`; status write `Set a project's Status as the task moves` `optional`; status sync note `If Calculator roadmap keeps its Status in step with issue statuses on GitHub, the two agree: ostra sets In progress, In review and Done on the issue and on the project alike.`; poll note `GitHub doesn't tell ostra when a project changes, so ostra reads each one every 5 minutes.`
- **People:** `Assign the ticket to whoever drives the task` (`On: when a task starts, or someone takes it over, ostra adds that person to the issue's assignees on GitHub. Nobody already assigned is removed.`); `Commands on GitHub` · `Members can type /ostra in an issue's comment to start or steer its task.`; ways: `On an issue with no task` (`starts one, driven by whoever asked. /ostra refine starts a refine task.`), `While its task runs` (`the words go to the task as a message.`), `Once its task is done` (`reopens the task with the words.`); unlinked banner `Your GitHub account isn't linked, so ostra wouldn't know a comment is yours.` · button `Link your GitHub account`; linked line `Your GitHub account is linked: alex-kim.`; `Comments from anyone` (`Off: the agent doesn't read comments from people outside acme/calculator, and their /ostra starts nothing. Their issues still show in the Inbox, marked Outside.`).
- **Task & context:** thread opener `Ana Ruiz asked on acme/calculator#42 ↗`; assignment ok `Assigned acme/calculator#42 to Ana Ruiz (anaruiz) on GitHub`; assignment miss `Not assigned on GitHub: Priya Shah's GitHub account isn't linked`; reopen divider `Ana Ruiz reopened this task from acme/calculator#42 ↗`; unlinked reply `To start or steer ostra tasks from GitHub comments, link your GitHub account in Settings › Account. ostra won't reply again on this issue.`

## Rules

Earlier milestones' rules hold (`../m1/README.md` to `../m13-github-issues/README.md`): the spec wins on copy, states and behaviour; these HTML targets win on size, spacing and contrast. And for this set:

- **Product people first.** Plain words on the surface; GitHub's own words where people already meet them; internals (closing rules, issue fields, project fields, audit action names) under folded **Details** or side panels.
- **No amber except real Needs you.** Waiting for GitHub permissions (`Issue fields`, `Projects`), fallback notices, and unlinked-account banners stay neutral grey; red marks only failures, archived labels, and refused search qualifiers.
- **Teal switches (`#6FB8AA`).** Every on-state switch and active checkbox uses `--teal` with `--on-primary` contrast.
- **GitHub's colours are data.** Type, label and single-select option colours appear only as 7–8 px dots, never as chip fills or text colours, and demo options avoid amber-looking hues.
- **Adapter parity without disabled chrome.** Capabilities a tracker lacks (e.g. `Type`, `Fields`, `Projects`, `Authors` on Linear; `GitHub statuses` on a repo without them) are omitted rather than shown disabled.

## The choices to settle

Each has a recommendation; the pictures follow it.

| # | Choice | Recommended | The alternative |
|---|---|---|---|
| 1 | **Board settings layout** | Five underline tabs under the selected board (`Statuses`, `Filter`, `Priority and fields`, `Projects`, `People`) | One long scrolling page under the board list |
| 2 | **Status source when unavailable** | Show only `Step labels` with one quiet note; never show a disabled `GitHub statuses` radio | Show `GitHub statuses` greyed out |
| 3 | **Board filter & intake rule UI** | One shared condition-row component (`field · operator · values · ×`), with grouped field picker (`Ticket`, `Fields`, each `Project`) | Separate filter builders for boards and automations |
| 4 | **Refused GitHub search qualifier** | Underline the refused token in red, refuse to partially fill, and explain in plain words below | Silently drop unknown qualifiers and fill the rest |
| 5 | **Inbox columns at 1440 with panel open** | Priority mark, `owner/repo#N`, type dot, title + `Outside` / sub-issue progress, GitHub status, up to 3 avatars + `+n`, age | Drop assignees or type at 1440 |
| 6 | **Issue fields in Inbox panel** | Folded under `Details` (showing picked fields, Project fields, Milestone, Author); top rows keep Type, Priority, Status, Assignees, Labels, Updated | List every issue and Project field flat above Start a task |
| 7 | **Task from `/ostra` opener** | Centered quiet divider naming who asked and linking the issue comment, followed by the comment bubble and collapsed `What the agent got` | Start straight with the agent turn and hide who commented |
| 8 | **Driver assignment feedback** | One quiet result line in the thread (`Assigned …` or `Not assigned on GitHub: … isn't linked`), never a toast or task failure | Show assignment only in the Event log |

## What the build needs beyond the pictures

1. **Board settings (ticket 11):** save `statusSource`, `filter` (`TicketConditions`), `priorityField` + option mapping, `inboxFields`, `childType`, `projectsRead`, and `assignDriver`; call `boards.parseGitHubSearch`, `boards.fields`, `boards.types` and `boards.projectFields`; surface fallback audit note and archived step label warning.
2. **Inbox, context, automations and task thread (ticket 12):** render `type`, `priority`, GitHub status, multi-assignees (`+n`), sub-issue progress and `Assigned to me` filter; show picked fields + Project fields + restricted-field hidden label in Inbox `Details` and expanded `What the agent got` (including cross-repo `Blocked by` / `Relates to`); share `TicketConditions` rows in the automation editor filtered by tracker capabilities; render `/ostra` start/steer/reopen thread lines and assignment result/miss lines.
3. **Copy keys:** add messages under `boards.github.*`, `inbox.*`, `automations.editor.*`, `tasks.github.*` matching "The copy" above.

## Files

- **Pictures:** 10 desktop targets × 2 themes (`2880×1912` `.png`, `1440×956` `.webp`), 2 phone targets × 2 themes (`780×1688` `.png`, `390×844` `.webp`), and 2 dark state boards (`2880×auto` `.png`, `1440×auto` `.webp`) — 26 `.png` and 26 `.webp` files total.
- **Notes:** 9 per-target `.md` notes beside this `README.md`.
- **Sources** in `html/`: `inbox.html`, `board.html`, `context.html`, `automation.html`, `task.html`, `phone.html`, `states.html`, `m14.css`, `m14.js`, `render.mjs`, `to-webp.py`.
