# Targets for the pull request bar and a simpler task panel

Design targets for two changes to a code task's page. The maintainer asked for them on 2026-12-10:

- "the properties panel needs to be simplified. its very technical and VERY detailed"
- "the way our code is reviewed feels weird and not optimal UX. Even when the reviewer is being waited for, its not clear that its on github. think things through."
- "PRODUCT PEOPLE WILL USE THIS STUFF AS WELL, SO IT NEEDS TO FEEL CLEAN"

Three people read a task's page: the member who started it (a developer or a product manager), a teammate asked to review, and an admin glancing in. At a glance the page has to answer three things: what's happening now, whether I need to do anything, and where the code is. Today the answers are spread over the header, the thread's PR card and CI line, the AI review line and about 25 panel rows, and none of them says that the review happens on GitHub.

Two things change:

1. **The pull request bar.** It's one slim line directly above the message box, for a code task with a pull request. It shows the GitHub mark, `Pull request #483`, the size, one plain headline and one button. The button always names GitHub: **Open on GitHub ↗**, **Review on GitHub ↗** or **Merge on GitHub ↗**. A chevron opens a short summary, modelled on GitHub's own Overview: a sentence, meters for checks and approvals, the reviewers and their states, and one quiet rule. The thread keeps its history lines but no longer carries the state.
2. **The properties panel.** It shrinks to five plain rows at most: Ticket, Pull request, Driven by, Agent, Time, plus Cost when the task nears its budget. Everything else sits under one **Details** disclosure, folded by default.

The header's status phrase follows the bar and names GitHub: `In review · waiting for Alex Kim on GitHub`.

These targets replace three earlier ones:
- the AI review line at the end of the thread, from `../ai-review-optional/` (approved 2026-12-09). Its place goes to an AI reviewer row in the summary and **Review with AI** under ⋮ (choice 10). The rest of that set stands: the settings page, who may ask, and the single round.
- the PR card and its CI line in the thread, from `../m10-thread/`. They become one history line, `Opened pull request #483`.
- the panel's groups, from `../m10-thread/` and `../m6/`. They move under Details.

**Status: approved 2026-12-10 by the maintainer** ("yeah"), with the lead's six recommendations: the summary starts closed and is remembered per member; Ask for a review is built now; Approvals count the repo's required approvals when a branch rule sets them, otherwise the people asked; the top bar's PR button goes on code tasks and stays on AI review tasks; Checks stays a tab and Event log becomes a link at the end of Details; "Cost" everywhere. Build from these targets.

## How they're made

The same way as `../m12-claude-code/` and `../ai-review-optional/`: real HTML on the panel's own CSS and fonts, not image-model pictures (`../../app-design.md`, rule 5).

- **`ui-taste` first.** The skill was loaded before any drawing, with its `reference/distill.md` (the panel) and `reference/operate.md` (a screen people work in). Its polish pass ran over every picture before the commit (below).
- **Research:** `context/research/agent-task-page-ux.md` (6ccd7fb2), on how the hosted coding-agent products and GitHub's own pull request page show a task, its pull request and its review. The lead's decisions after it are folded in here.
- **Loaded, not copied:**
  - the tokens, fonts and shell: `../../m8/html/m8.css`, `app-fixture.js`, `shell.js`;
  - milestone 9's and 10's thread: `m9.css`, `m9.js`, `m10.css`, `m10.js`, whose `m10.mount()` draws the page;
  - icons: Lucide 0.460;
  - the GitHub mark: the panel's `components/github/github-mark.tsx` path, byte for byte.
- **This set's parts:**
  - `html/rb.css`: the bar, the summary, its menus, and the panel's rows and Details. Tokens only, no new colour.
  - `html/rb.js`: the parts, and CALC-192's and CALC-205's scenes, added to `m10.scenes`.
  - **Pages:** `task.html`, `phone.html` and `states.html`.
- **Built on the live code, read on 2026-12-10.** The panel itself wasn't run.
  - **The panel:** `apps/web/src/components/tasks/task-properties.tsx`.
  - **The header:** `task-view.tsx` and `task-status-line.tsx`.
  - **The thread:** `apps/web/src/task/task-thread.tsx`, `thread/pr-card.tsx`.
  - **The review data:** `TaskReviewer` in `packages/db/prisma/schema.prisma` (who is asked, from where, the member they match, and their last review state), `packages/domain/src/review/independent-review.ts`, and F-100 to F-105 and F-151 in `context/features.md`.
  - **The words:** `task.statusSub.*`, `task.reviewer.*`, `task.round.*` and `task.mergedHint` in `apps/web/messages/en.json`.
- **The render:** Playwright's Chromium (`playwright@1.65.1` from the repo's `node_modules`) at 1440×956 or 390×844 and 2×, to `<name>.png`. Then `html/to-webp.py` writes `<name>.webp` at one image pixel per CSS pixel.

  ```
  node html/render.mjs <path to playwright/index.mjs> [name ...]
  python -I html/to-webp.py [name ...]
  ```

- **No Higgsfield credits were used.** The Uizze reference MCP isn't connected, so there were no Uizze references.
- **The `ui-taste` polish pass (2026-12-10)** went over every picture, dark, light and phone. It fixed:
  - the bar's headline, cut to `on Git…` on a narrower message box. The size now hides below 700px and `Pull request` shortens to `PR` below 620px, through container queries on the bar.
  - Details' Checks value, which was clipped.
  - the Tries rows' names, which didn't fit the 104px key column.
  - the avatars in the summary, which overlapped.
  - a class name that m9.css already styles, which gave one row a stray 10px.
- **The product manager test:** "would someone who has never opened a terminal understand every word?" Every default view passes. The developer words that stayed are listed under choice 22.
- **All data is demo data:**
  - Acme Corp's project `calculator`, its repos `acme/calculator-web` and `acme/calculator-api`;
  - CALC-192 "Add a history panel" and PR #483, from milestone 10's thread, a little later;
  - Sam Rivera, who started and drives it; Alex Kim and Priya Shah, asked to review it;
  - CALC-205 "Show the app version in Settings", from Linear, which Priya Shah drives, with one PR on each repo.

## Screens

| State | Target | What it shows |
|---|---|---|
| 1 | `pr-bar-checks-running` | PR #483 is open and its checks run on GitHub. The bar reads `Checks running on GitHub` with a spinner, and **Open on GitHub ↗**. The Checks tab spins. AI review is off for this project, so nothing about it shows. The panel has four rows and a folded Details. |
| 2 | `pr-bar-waiting`, `-light` | **The main screen.** Priya Shah approved, and Alex Kim hasn't reviewed yet. The bar reads `Waiting for Alex Kim to review on GitHub`, and the header reads `In review · waiting for Alex Kim on GitHub`. The thread ends with three history lines: `Opened pull request #483`, `AI review: nothing to fix, 1 suggestion · Open the review` and `Priya Shah approved on GitHub`. The message box says where a change goes: `Ask for a change. It goes to PR #483.` |
| 2, open | `pr-bar-waiting-open`, `-light` | The same, with the summary open: `Priya Shah approved. Once Alex Kim approves, it's ready to merge.` The meters read Checks `Passed` and Approvals `1 of 2`. The reviewers are Alex Kim `Waiting` and Priya Shah `Approved`, with the AI review's row `Nothing to fix · 1 suggestion` and **Review again**. The rule follows: `OpenCode never merges. You or a teammate merge on GitHub.` |
| 3 | `pr-bar-ask` | Nobody is asked yet. The bar reads `No one is asked to review yet`, and its button is **Ask for a review**. Its menu is open: `Ask for a review on GitHub`, a search field, the project's members who linked GitHub with their GitHub names, and the note `You're not listed: the approval has to come from someone else.` |
| 4 | `pr-bar-you` | Alex Kim opens the page, and he is the one asked. The header and the bar read `Waiting for your review on GitHub` with an amber dot, and the button is **Review on GitHub ↗**. ⋮ is open: **Read the changes** (in ostra, F-102), **Review again with AI**, **Open on GitHub** and **Copy link**. Under the bar is the watcher's bar, since Sam drives. |
| 5 | `pr-bar-changes` | Alex Kim asked for changes on GitHub, and his two comments came in as an outlined bubble tagged `on GitHub`. The task runs again: the header reads `Running · working on the changes Alex Kim asked for on GitHub`. The summary is open: `Working on the changes Alex Kim asked for. OpenCode is answering his 2 comments. When it pushes, the checks run again.` A third meter reads `Comments 2 unresolved`, and Alex's row reads `Asked for changes`. |
| 6 | `pr-bar-approved` | OpenCode pushed, the checks passed again and Alex Kim approved. The bar reads `Approved · ready to merge on GitHub` with a green check, and the button is **Merge on GitHub ↗**. |
| 7 | `pr-bar-merged` | Alex Kim merged it on GitHub. The bar becomes one line, `Merged by Alex Kim on GitHub · 16:40`, with a plain **Open on GitHub ↗**. The message box gives way to today's merged hint, and the panel's pull request reads `Merged` in green. |
| 8 | `pr-bar-two-prs` | CALC-205 has a pull request on each of two repos. The bar reads `2 pull requests`, and its summary has one row per PR with its own state: `calculator-web #512 Approved by Alex Kim · ready to merge` and `calculator-api #96 Waiting for Sam Rivera to review`. **Open on GitHub ▾** opens a menu of the two. The message box reads `Ask for a change. It goes to the task's 2 pull requests.` |
| 9 | `task-panel-details`, `-light` | The main screen with Details open: Task, Cost, Code, Runner and Tries, which are today's rows in plainer groups. |
| 10 | `pr-bar-phone`, `-light` | 390×844. A 48px row above the message box: the GitHub mark, `PR #483`, the state and `Waiting for Alex Kim on GitHub`. The size is left out. |
| 10, sheet | `pr-bar-phone-sheet`, `-light` | The row opened: a sheet with the PR's title and size, the same summary at phone sizes (44px targets), and a full-width **Open on GitHub ↗**. |
| board | `pr-bar-states` | The bar's other states, 14 cells, at 644px, the width of the message box on a 1280px window. They cover checks failing, AI review on or found issues, a team or an unlinked person asked, a failed ask, the driver's own approval, GitHub blocking the merge, ⋮ with Review with AI, keyboard focus, and merged or closed. |
| board | `task-panel-states` | The panel for each kind of task, 9 cells: a code task to its driver and to another member, from a ticket with two PRs and files and memory, near its budget, merged, an AI review task, a refine task, and Details open on a code task and on a review task. |

## The copy

New words are marked *new*. The others are today's.

**The bar's headline**, the same words as the summary's headline. The mark comes first: a spinner when a machine works, a ring when a person is awaited, an amber dot when it's your turn, a green check when done, red when something's wrong.

| State | Headline | Button |
|---|---|---|
| Checks running | `Checks running on GitHub` *new* | Open on GitHub ↗ |
| A check failed, the agent fixing it | `A check failed · OpenCode is fixing it` *new* | Open on GitHub ↗ |
| Still failing after the tries | `A check still fails · OpenCode needs you` *new* | Open on GitHub ↗ |
| AI review running | `AI review running` | Open on GitHub ↗ |
| AI review found issues | `Fixing 2 issues the AI review found` *new* | Open on GitHub ↗ |
| Nobody asked | `No one is asked to review yet` *new* | **Ask for a review** *new* |
| Waiting for one person | `Waiting for Alex Kim to review on GitHub` *new* | Open on GitHub ↗ |
| Waiting for several | `Waiting for 2 people to review on GitHub` *new* | Open on GitHub ↗ |
| Waiting for a team | `Waiting for the frontend team to review on GitHub` *new* | Open on GitHub ↗ |
| You're asked | `Waiting for your review on GitHub` (today's `Waiting for your review`) | **Review on GitHub ↗** *new* |
| Changes asked for | `Working on the changes Alex Kim asked for` *new* | Open on GitHub ↗ |
| Only the driver approved | `Needs an approval from someone else` *new* | Open on GitHub ↗ |
| Approved | `Approved · ready to merge on GitHub` *new* | **Merge on GitHub ↗** *new* |
| GitHub blocks the merge | `Approved, but GitHub can't merge it yet` *new* | **See why on GitHub ↗** *new* |
| Merged | `Merged by Alex Kim on GitHub · 16:40` *new* | Open on GitHub ↗, not primary |
| Closed | `Closed on GitHub without merging · Tue 8 Dec` *new* | Open on GitHub ↗, not primary |

**The summary's sentence**, one per state, for example:
- `Priya Shah approved. Once Alex Kim approves, it's ready to merge.`
- `OpenCode is answering his 2 comments. When it pushes, the checks run again.`
- `test (ubuntu) failed on GitHub. Try 1 of 2: when OpenCode pushes, the checks run again.`
- `GitHub asked them from the repo's code owners. Anyone in the team can approve.`
- `mchen hasn't linked GitHub in ostra, so their approval won't count here until they do.`
- `Sam Rivera approved, but the one who drove the task can't be its only approval.`
- `One pull request is approved. Both have to merge for the change to be whole.`

**The meters** *new*:
- `Checks` with `Passed`, `Running` or `1 failed`, and `›` to ostra's Checks tab.
- `Approvals` with `1 of 2`, and `↗` to GitHub.
- `Comments` with `2 unresolved`, and `↗` to GitHub. This one shows only while some are unresolved.

**A reviewer's state:**
- `Waiting` (today's `Requested`);
- `Waiting for you`, in amber;
- `Approved`, in green;
- `Asked for changes`, in red (today's `Changes requested`);
- `Commented`, as today. It isn't drawn.

A team's row names the team and its slug (`@acme/frontend`). An unlinked person's row names their GitHub login and adds `not linked to a member`. The driver's own approval adds `drove the task`.

**The AI reviewer's row:** `AI review`, with today's words for its result in plainer form (`Nothing to fix · 1 suggestion`, `Running`, `2 to fix · sent to OpenCode`), and **Review again** when `../ai-review-optional/`'s rule 2 holds.

**Elsewhere in the summary:**
- **The rule,** *new*: `{agent} never merges. You or a teammate merge on GitHub.`
- **The Ask for a review menu,** *new*: `Ask for a review on GitHub`, `Find a member`, and `Members who linked GitHub. You're not listed: the approval has to come from someone else.`
- **A refused ask,** *new*: `GitHub didn't accept Dana Wu as a reviewer: she can't see acme/calculator-web.`, in 12px `--red`.
- **The ⋮ menu,** *new*: `Read the changes` with `in ostra`, `Review with AI` or `Review again with AI`, `Open on GitHub`, and `Copy link`.

**The header's status** (`task.statusSub.*`):
- `In review · checks running on GitHub` (was `· CI running`);
- `In review · no one asked to review yet` *new*;
- `In review · waiting for Alex Kim on GitHub`, `… for 2 people on GitHub` (was `· waiting for a reviewer`);
- `Waiting for your review on GitHub`;
- `Running · working on the changes Alex Kim asked for on GitHub` *new*;
- `In review · ready to merge on GitHub` *new*;
- `Merged · by Alex Kim on GitHub`.

The box's `box idle, stops in N min` leaves the header. It moves to Details' Box row.

**The message box's placeholder** *new*: `Ask for a change. It goes to PR #483.`, or `Ask for a change. It goes to the task's 2 pull requests.`

**The thread's history lines:**
- `Opened pull request #483` replaces the PR card;
- `Pushed the changes to pull request #483`;
- `Priya Shah approved on GitHub` *new*;
- `Worked for 2m 10s` names a folded run of steps, as milestone 10 does.

**The panel:** `Ticket`, `Pull request` (`Pull requests` with several), `Driven by` (`· you` marked), `Agent` (`OpenCode` with the model as a small tag), `Time`, and `Cost` (`$21.40 of $25.00`, amber) from 80% of the budget. Details' groups are `Task`, `Cost`, `Code`, `Runner` and `Tries` (was Rounds). In Code, `Checks` means GitHub's and `Before push` means the box's own (was `ostra's checks`).

## Rules

1. **When the bar shows.** On a code task once it has a pull request, open, merged or closed. Not before the first one, and never on an AI review or refine task.
2. **Where it sits.** Directly above the message box, at its width, in the thread's column. It stays when the thread scrolls. On a member who watches, it sits above the watcher's bar.
3. **The headline** says the step that's furthest behind, in this order: checks, then the AI review (when it's on or was asked for), then people's reviews, then the merge. With several PRs, it's the PR furthest behind.
4. **The one button** follows the table above. It's the bar's one primary, and it names GitHub every time it goes there. Everything else goes under ⋮.
5. **The summary** opens and closes with the chevron, or with Enter on the bar's name. It starts closed, and each member's choice is remembered (choice 2). When open, the bar's head names the PR's title instead of the headline, since the summary repeats it.
6. **The reviewers** come from `TaskReviewer`: people and teams asked on the PR, from a request or from CODEOWNERS. A person matched to a member shows that member's name. A team shows as one row. An unlinked person shows their GitHub login. **Ask someone** in the reviewers' head opens the same menu as **Ask for a review**.
7. **The independent check (F-104).** When the only approvals come from the member who drove the task, the headline says so in plain words. The driver's row is marked `drove the task`.
8. **The AI reviewer** is a row only when the project's automatic review is on, or a review ran or runs on the task. Otherwise **Review with AI** is under ⋮. Who may ask, and what its findings do, stay as `../ai-review-optional/` settled.
9. **Ask for a review** lists the project's members with a verified GitHub link, the driver left out, and searches them. Picking one asks them on the pull request through the GitHub App. A refusal says GitHub's reason under the bar, in red, and the bar shows the state as it is.
10. **Changes asked for on GitHub** reopen the task, as F-105 does today. The bar and the header say whose changes the agent works on. When it pushes, the bar goes back to checks.
11. **Merged or closed:** one line, with no chevron and no summary. It stays, so the PR is always one click away. The message box gives way to today's merged hint.
12. **A narrower message box** drops the size below 700px, then shortens `Pull request` to `PR` below 620px. The headline is cut with `…` only after that, with its full words in the title.
13. **Keyboard.** The bar is a region named for its pull request. Tab reaches the toggle, the button, then ⋮. Focus shows the panel's ring.
14. **On a phone,** the bar is a 48px row above the message box. Tapping it opens a sheet with the summary and a full-width button, with every target at least 44px.
15. **The panel** shows five rows at most. Ticket shows only when the task has one. Cost joins the rows at 80% of the budget or more, in amber. Files and Memory show only when the task has some, as today. Everything else is under **Details**, folded by default and remembered per member.
16. **An AI review task's panel** keeps what it reviews and its result in view, with **Open the review**. **A refine task's panel** keeps its ticket and its draft in view. Their internals go to Details the same way.

## The choices to settle

1. **One bar above the message box.**
   **Recommended:** as drawn. It's where the eye is when a turn ends. Claude Code on the web, Claude's desktop app and GitHub's Agents tab put their pull request there, and none of them also shows it as a thread card, panel rows and a tab, as ostra does today (the research's summary, point 1). It updates in place, so the state is never in the scrolled-away history. The summary under its chevron is GitHub's new Overview distilled (point 3): a headline, a sentence, three meters and the reviewers, with the AI reviewer as one row among the people.
   **Other answers:**
   - a block under the header;
   - a group at the top of the panel, which isn't on a phone's first screen;
   - the thread's PR card, as today.
2. **The summary's start state.**
   **Recommended:** closed, remembered per member. The bar alone already answers "what now" and "what do I do". Open, the summary takes about 300px off the thread.
   **Other answer:** open while the next step needs a person (review or merge), closed otherwise. It's drawn as `pr-bar-waiting-open`.
3. **The bar and the summary share one headline.**
   **Recommended:** the same words in both, so nothing has to be learned twice.
   **Other answer:** a shorter phrase in the bar (`Waiting for Alex Kim`) and the full one in the summary.
4. **Ask for a review as the primary when nobody is asked.**
   **Recommended:** yes. It's the one thing that moves the task on, and it's the one primary that doesn't go to GitHub.
   **Other answer:** Open on GitHub stays the primary, with Ask under ⋮.
5. **When GitHub blocks the merge** (a conflict, a rule on the repo).
   **Recommended:** **See why on GitHub ↗**, with the headline `Approved, but GitHub can't merge it yet`.
   **Other answer:** Merge on GitHub, which then fails on GitHub's page.
6. **Merged and closed.**
   **Recommended:** one line that stays, with a plain button.
   **Other answer:** the bar disappears, and only the history line and the panel's row remain.
7. **Several pull requests.**
   **Recommended:** one bar with `2 pull requests`, the furthest-behind headline, a row per PR in the summary, and **Open on GitHub ▾** opening a menu of them.
   **Other answer:** one bar per PR, stacked, which grows with each repo.
8. **What ⋮ holds.**
   **Recommended:** Read the changes (F-102's review screen, where line comments go to the agent), Review with AI or Review again with AI, Open on GitHub, and Copy link.
   **Other answer:** Read the changes as a second visible button for the member asked to review.
9. **The reviewers' words.**
   **Recommended:** `Waiting`, `Waiting for you`, `Approved`, `Asked for changes`.
   **Other answer:** GitHub's `Requested` and `Changes requested`, as the panel says today.
10. **The AI review in the summary.**
    **Recommended:** a reviewer row, shown only when the review is on or ran, with Review with AI under ⋮ otherwise. This replaces `../ai-review-optional/`'s line, `No AI review of PR #483 yet.` with its button, which the maintainer approved on 2026-12-09. A line about something that didn't happen is noise to a product manager.
    **Other answer:** keep that approved line at the end of the thread.
11. **The meters.**
    **Recommended:** Checks, Approvals, and Comments only while some are unresolved.
    **Other answer:** GitHub's full list, with the branch's state, the deployments and conflicts.
12. **The rule line.**
    **Recommended:** `OpenCode never merges. You or a teammate merge on GitHub.`, in every open summary, quiet. It's the one thing a new member gets wrong.
    **Other answer:** a first-time tooltip on the button, then nothing.
13. **Who the Ask menu lists.**
    **Recommended:** the project's members with a verified GitHub link, the driver left out, since their approval can't count alone (F-104).
    **Other answer:** every collaborator GitHub knows for the repo, members or not.
14. **The header's status.**
    **Recommended:** it follows the bar and names GitHub. The box's idle countdown moves to Details.
    **Other answer:** keep `box idle, stops in N min` after the review words.
15. **The placeholder** says where a change goes: `Ask for a change. It goes to PR #483.`
    **Other answer:** today's `Message {agent}…`.
16. **The phone.**
    **Recommended:** a row and a sheet, as drawn.
    **Other answer:** the full bar, which doesn't fit 390px with its button.
17. **The panel's rows.**
    **Recommended:** Ticket, Pull request, Driven by, Agent with the model as a tag, and Time. That's five, or four with no ticket. Started by and Runs on go to Details. Driven by says who can send OpenCode messages, which is the question people actually have. Where the work runs matters only to whoever runs the runners.
    **Other answers:**
    - the brief's six to eight rows, with Started by and Runs on;
    - Started by instead of Driven by.
18. **Time.**
    **Recommended:** wall time since the task started, which stops when it's merged.
    **Other answer:** the agent's working time, which moves to Details.
19. **Cost.**
    **Recommended:** in the rows only from 80% of the budget, in amber. It's always in Details.
    **Other answer:** always in the rows.
20. **Details.**
    **Recommended:** one disclosure at the panel's foot, folded and remembered per member, with plain group names: Task, Cost, Code, Runner, Tries. Nothing in it is lost from today.
    **Other answer:** today's six group titles, open.
21. **Developer words on the default view.**
    **Recommended:** `checks`, never `CI`; `Try 1 of 2`, never round counters; `Worked for 4m 28s ›`, never step counts.
    **Other answer:** today's `CI`, `Rounds` and step counts.
22. **Where developer words stayed,** and why:
    - repo names and `#512` in the several-PR rows, since they're how the two PRs differ;
    - GitHub logins in the Ask menu, since the same name can belong to two accounts;
    - `@acme/frontend` and `mchen`, since they're what GitHub shows;
    - `test (ubuntu)` in a failed check's sentence, since it's the name the developer fixing it looks for;
    - the file path in the live line, which comes from milestone 10's approved thread;
    - everything inside Details, which is for the rare debugging moment.

## What the build needs beyond the pictures

- **Ledger:**
  - **A new feature row for the pull request bar,** with its "done when", covering rules 1 to 14.
  - **A new feature row for Ask for a review,** a new capability (rule 9).
  - **F-151** changes:
    - the PR card becomes a history line and the bar;
    - the status line no longer names the box;
    - the panel's groups move under Details.
  - **F-100 (c6)** changes: the AI review line is replaced (choice 10).
  - F-102, F-104 and F-105 stay as they are. They gain the bar's words.
- **Code host (CodeHostAdapter):** two optional capabilities, each declared per adapter. GitHub has both. An adapter without them shows the bar with Open, the checks and the reviewers it knows.
  - **`requestReviewers`:** GitHub's `POST /repos/{owner}/{repo}/pulls/{n}/requested_reviewers`. It runs on the server with the App's `pull_requests: write`, which the manifest already asks for, so it needs **no new permission**. ostra reads the requested reviewers today (`github-adapter.ts`) but never asks for one.
  - **A review summary:** GitHub's GraphQL `reviewDecision`, `mergeStateStatus`, the required approvals and the count of unresolved review threads. None is read today. It's refreshed on the webhooks ostra already takes (`pull_request_review`, `pull_request`).
- **Schema** (add only):
  - two member preferences: the summary open, and Details open;
  - an event per review, for the history lines `… approved on GitHub`.
- **API:**
  - `tasks.get` gains the bar's state per PR: its step, headline key, meters, reviewers and action;
  - `tasks.askForReview({ taskId, prId, memberId })`;
  - `capabilities.askForReview`.
- **Words:** the keys under "The copy", in `apps/web/messages/en.json`.
- **Tests,** named with the new rows' condition keys:
  - the headline's order (rule 3);
  - the button per state;
  - Ask's list and its refusal;
  - the driver's own approval;
  - the narrow and phone layouts;
  - Details' remembered state.

## Open questions for the maintainer

1. **Approve the set,** and the summary starting closed (choice 2).
2. **Build Ask for a review now?** It's a new capability, with no new GitHub permission.
3. **Approvals `1 of 2`: of what?**
   **Recommended:** the repo's required approvals when a branch rule sets them, otherwise the people asked. The drawings count the people asked.
4. **The top bar's `PR #483` button.** It duplicates the bar's Open on GitHub.
   **Recommended:** drop it on code tasks that have the bar, and keep it on AI review tasks, which have no bar.
   It's drawn kept until you say.
5. **Event log and Checks as top-level tabs.** The lead asked to raise this here only.
   **Recommended:** keep Checks, since the Checks meter links to it and the failed-check state needs it. Move Event log to a link at the end of Details. It's for debugging, and a product manager never needs it.
   It's drawn as today.
6. **`Spend` or `Cost`.** The near-budget row says Cost, and Details' Cost group says Spend.
   **Recommended:** `Cost` in both places, with Details' row renamed `So far`.

## Files

- `pr-bar-checks-running.png`, `.webp`
- `pr-bar-waiting.png`, `.webp`, `-light`
- `pr-bar-waiting-open.png`, `.webp`, `-light`
- `pr-bar-ask.png`, `.webp`
- `pr-bar-you.png`, `.webp`
- `pr-bar-changes.png`, `.webp`
- `pr-bar-approved.png`, `.webp`
- `pr-bar-merged.png`, `.webp`
- `pr-bar-two-prs.png`, `.webp`
- `task-panel-details.png`, `.webp`, `-light`
- `pr-bar-phone.png`, `.webp`, `-light`
- `pr-bar-phone-sheet.png`, `.webp`, `-light`
- `pr-bar-states.png`, `.webp`
- `task-panel-states.png`, `.webp`
- `html/`: `rb.css`, `rb.js`, `task.html`, `phone.html`, `states.html`, `render.mjs`, `to-webp.py`
