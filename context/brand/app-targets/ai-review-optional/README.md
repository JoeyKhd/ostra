# Targets for an optional AI review

Design targets for making the AI review (F-100) optional. The maintainer decided it on 2026-12-09: "make it optional".

- The AI review is **off by default**, on the projects that exist today as well as new ones (choice 9).
- A project admin can turn on **automatic** review of every task's pull request, in the project's Review settings.
- **Any member who can drive** a code task with an open pull request can start a review on demand, from the task's page.

Two screens change, and only in small ways. A code task's page gets **Review with AI** and **Review again**, on the line that already ends its thread with the AI review's state (F-100/c6). The project's **Review settings** switch becomes **Automatic AI review**, worded as an opt-in.

These targets replace two earlier things:
- the AI review section of `../m6/review-settings.md`, which reads as on by default;
- the "AI review" line in `../m6/task-rounds.md`'s states.

The rest of those targets stands.

**Status: approved 2026-12-09 by the maintainer** ("approved", after the `ui-taste` pass). Every choice at the end is settled as recommended. Build from these targets.

## How they're made

The same way as `../m12-claude-code/` and `../m11-trackers/`: real HTML on the panel's own CSS and fonts, not image-model pictures (`../../app-design.md`, rule 5).

- **Loaded, not copied:**
  - **The settings page:** loads `../../m8/html/m8.css` (the tokens for both themes, IBM Plex Sans and Mono, Manrope, the shell), `../../m10-gaps/html/gaps.css` (the select, the switch's states) and `../../m8/html/shell.js` (the double sidebar).
  - **The task pages and the boards:** load milestone 9's and milestone 10's thread (`m9.css`, `m9.js`, `m10.css`, `m10.js`) in place of the gaps CSS, as milestone 10's and milestone 12's task pages do. The gaps CSS has its own `.sheet` rule, which would clash with the boards' `.sheet`.
  - **Icons:** Lucide 0.460.
- **This set's parts:**
  - `html/ar.css`: the line, the tooltip and the settings sections. It uses tokens only: no new colour.
  - `html/ar.js`: the line's states and CALC-192's scenes, added to `m10.scenes`.
  - `html/rs.js`: the settings page's sections and its panel.
  - **Pages:** `task.html`, `settings.html`, `phone.html` and `states.html`.
- **Built on the live code, read on 2026-12-09.** The panel itself wasn't run.
  - **The AI review's line:** `apps/web/src/components/tasks/review/follow-up.tsx` (`AiReviewLine`) and `follow-up-words.ts`.
  - **The PR card's CI line:** `apps/web/src/task/thread/pr-card.tsx` and `words.ts` (`ciLine`).
  - **The panel's Rounds group:** `review/task-rounds.tsx`.
  - **The settings page:** `components/projects/review-settings-view.tsx`.
  - **The words:** `reviewSettings.*`, `review.*` and `task.ci.*` in `apps/web/messages/en.json`.
- **The render:** Playwright's Chromium (`playwright@1.65.1` from the repo's `node_modules`) at each target's viewport and 2×, to `<name>.png`. Then `html/to-webp.py` writes `<name>.webp` at one image pixel per CSS pixel. Every desktop and phone target renders dark and `-light`.

  ```
  node html/render.mjs <path to playwright/index.mjs> [name ...]
  python -I html/to-webp.py [name ...]
  ```

- **No Higgsfield credits were used.**
- **A `ui-taste` pass (2026-12-09)** went over every picture, dark, light and phone, against its polish, product-screen and craft playbooks, with no Uizze references. It fixed: the panel's Status, which was cut mid-word (`In review · waiting for a rev`) and now wraps (rule 12); the CI row's detail on the settings page, cut to `2 h a…`; the read-only switch's tooltip on `review-settings-states`, which covered the section's first line and now sits above the switch; and the Review rounds row's `used only by automatic review`, now in sans (see "The copy").
- **All data is demo data:**
  - Acme Corp's project `calculator`, its repos `acme/calculator-web` and `acme/calculator-docs`;
  - CALC-192 "Add a history panel" and PR #483, from milestone 10's thread;
  - Sam Rivera, a project admin of `calculator` but not an organization admin, who drives the task and is the one viewing.

## Screens

| Target | What it shows |
|---|---|
| `task-review-offer`, `-light` | CALC-192 in review: PR #483 is open, CI on GitHub passed with 4 jobs, and `calculator`'s automatic review is off. The thread ends with `No AI review of PR #483 yet.` and the button **Review with AI**. The panel is as it is today: the Code group with CI `Passed · 4 jobs`, and the Rounds group with no Findings row, since no review ran. |
| `task-review-again`, `-light` | The same task later. Sam asked for a review, round 1 posted with nothing blocking and one nit, Sam had the agent handle the nit, and it pushed once. The line reads `AI review round 1: nothing blocking · 1 push since · Open the review task` and **Review again**. The Rounds group now has its Findings row and counts since 15:31, when Sam acted. |
| `task-review-offer-phone`, `-light` | `task-review-offer` at 390×844. The line wraps, and the button sits under its words at 44px. |
| `review-settings-optional`, `-light` | calculator › Settings › Review, the live page. **Automatic AI review** is off, and its description says what turning it on does and that a member can still ask for a review. The rest of the page is unchanged except for two places: the Review rounds row reads `used only by automatic review`, and the panel's step 2 reads `An AI review runs when a member asks for one on the task's page.` |
| `ai-review-states` | The line's states, 10 cells: the offer; its tooltip; CI still running; a member who can't drive; waiting and running, with who asked; the review task's first message; posted with nothing blocking; posted with blocking findings, sent to the agent; after the fix; automatic review on. |
| `review-settings-states` | The switch turned on and turned off, each with its note; a member who isn't a project admin, with the tooltip; the panel with automatic review on and off; Rounds with automatic review on. |

## The copy

New words are marked *new*; the others are today's.

**The line at the end of a code task's thread** (`review.followUp.*`):

- `No AI review of PR #{n} yet.`, or `No AI review of {n} PRs yet.` for a task with several PRs. *New.* Its icon is `scan-search`, 14px `--faint`.
- **Review with AI**: a `.btn.xs`. *New.*
- Its tooltip: `Starts a read-only review of PR #{n} on the {profile} profile, {model}. It posts its findings on GitHub, and the blocking ones go to {agent}.` *New.*
- `AI review: waiting for a runner` and `AI review: running`, as today, followed by `, asked by {name}` in `--faint` when a member asked for the review. The tail is *new*.
- `AI review round {n}: nothing blocking` and `AI review round {n}: {b} blocking`, as today.
- ` · 1 push since` and ` · {n} pushes since`, in `--faint`, when the head moved after the round. *New.*
- `Open the review task`: teal, as today.
- **Review again**: a `.btn.xs`. *New.*

**The review task an asked-for review starts:**

- ostra's outlined first message is tagged `asked by {name}` where an automatic one says `automatic`.
- Its title is `AI review of PR #{n}, round {n}`, with no `of {limit}`, since the round limit applies only to automatic review.

**The project's Review settings** (`reviewSettings.*`):

| Key | Was | Becomes |
|---|---|---|
| `aiTitle` | `AI review` | `Automatic AI review` (also the switch's `aria-label` and the panel's row) |
| `aiBody` | `After CI passes, a read-only agent reviews each pull request and posts its findings on GitHub as comments. It never approves.` | `When it's on, a read-only agent reviews every task's pull request after CI passes, posts its findings on GitHub as comments, and sends the blocking ones back to the agent. It never approves.` |
| `aiOffBody` *new* | | `Off by default. While it's off, a review runs only when a member who can drive the task asks for one on the task's page, with Review with AI.` (the button's name in 500 `--text-2`) |
| `aiOnNote` | `On. The next push on an open pull request gets a review.` | unchanged |
| `aiOffNote` | `Off. Open pull requests go straight to their reviewers after CI. A review already running finishes.` | `Off. Open pull requests go straight to their reviewers after CI, and a review runs only when a member asks for one. A review already running finishes.` |
| `unused` | `not used while AI review is off` | `used only by automatic review`, in 12.5px sans `--faint`: it's words, not a setting's name like the rows' `OSTRA_*` (the live page sets it in mono) |
| `profilesNote` | `Both are read-only: they fetch the code and never push.` | `Both are read-only: they fetch the code and never push. A review a member asks for runs on the review profile too.` |
| `how2Off` | `The AI review is off here, so this step is skipped.` (`--faint`) | `An AI review runs when a member asks for one on the task's page.` (`--muted`, like the other steps) |
| `lede` | | unchanged |

**The review screen** (`review.panel.aiOff`): `Off for this project` becomes `None yet` when no review ran on the PR. When an asked-for review ran, its findings show as any round's do.

## Rules

1. **Where the line is.** It ends a code task's thread while the task is in review or needs you, as `AiReviewLine` does today. It sits flush with the thread, as milestone 10's result lines do. The live `pl-10` indent predates milestone 10's flat thread.
2. **When there's a button.** Review with AI, or Review again once a round has posted, shows when all four hold:
   - the task has an open PR;
   - CI on its head isn't running;
   - the agent isn't taking a turn;
   - no review is queued or running.

   While CI runs, the line isn't drawn. With automatic review off, the PR card's CI line has no `· then the AI review` tail, as today.
3. **What pressing it does.** It starts the follow-up review task at once, on the project's review profile and by F-069's runner rules, over every open PR of the task. It counts as a person acting: the Rounds group counts again from then, as after Keep working.
4. **Blocking findings.** An asked-for review's blocking findings go back to the agent as one prompt, once, as one findings round. While automatic review is off, ostra doesn't review the fix by itself: the line counts the pushes since the round, and Review again asks for the next one.
5. **Who can press it.** The driver, or any member who could take over (`capabilities.takeOver`). Pressing it doesn't take over, and the driver stays the driver. The line, while it waits or runs, and the review task's first message say who asked. A member who can't drive the task sees the line without a button.
6. **A press that's refused** says why in 12px `--red` under the line, as other actions do: for example, the PR was merged meanwhile, or another member's review already started. The line then shows the current state.
7. **With automatic review on,** the loop is as today: the CI line's tail, the rounds and their limits. Review again still shows after a posted round when nothing is queued or running, so a member can ask past the review round limit.
8. **The Rounds group's `Findings` row** shows when automatic review is on or a review has run on the task.
9. **On a phone,** the line wraps. The button goes under the words, at their x, 44px tall.
10. **The switch** is a project admin's, as today. Others see it read-only, with the tooltip `A project admin of calculator can change this.` Its note stays for 6 seconds after a change.
11. **Unchanged:** the status words (`In review · AI review` while a review runs), Home's board, the review task's page, the review screen's Fix this, and the outside-task switch.
12. **The panel's Status** wraps to a second line when it's long (`In review · waiting for a reviewer` in the 320px panel), breaking after its ` · ` when it can, as `task-properties.tsx` lets it (`break-words`). It's never cut off.

## The choices to settle

1. **Where Review with AI sits.**
   **Recommended:** on the line at the end of the code task's thread, where the AI review's state already is. It's where a member looks when a turn ends, it's on the phone without opening a menu, and it becomes the running line and then the result line in the same place.
   **Other answers:**
   - the top bar beside `PR #483`, which already holds Preview and Properties, the link, PR and Take it local;
   - the panel's Code group, which isn't on a phone's first screen;
   - a third row of the PR card, which scrolls up with the history once the thread goes on.
2. **When it shows.**
   **Recommended:** only once CI on the head has finished and the agent is idle (rule 2). A review of a head that's still being checked or changed wastes a run, and showing it earlier would need a fourth state, "waits for CI".
   **Other answer:** also while CI runs, with the review waiting for CI to pass.
3. **Review again.**
   **Recommended:** after every posted round while nothing runs, with ` · {n} pushes since` when the head moved. Reviewing the same head again after the ticket's criteria or the review profile changed is a fair ask, and the count says whether the last review is stale.
   **Other answer:** only after a push.
4. **What an asked-for review's blocking findings do.**
   **Recommended:** they go back to the agent once, as one findings round, and ostra doesn't review the fix by itself (rule 4). Whoever asks for a review wants its blocking problems fixed, it's the same round the automatic loop sends, and the cost stays at one review and one turn per press.
   **Other answer:** they're only posted, and a member sends them with Fix this on the review screen.
5. **Who can press it.**
   **Recommended:** any member who can drive the task, without taking over, with the line and the review task naming who asked. This is the maintainer's brief.
   **Other answer:** the driver only.
6. **Whether pressing it resets the round counts.**
   **Recommended:** yes, as Keep working or a message does. It's a person's decision, and rule 4's single round is then always round 1 of the limit.
   **Other answer:** it leaves the counts as they are.
7. **The button's look.**
   **Recommended:** a quiet `.btn.xs` with no sparkle icon, and a tooltip that names the profile and the model. It's the line's one action and it starts paid work, so it looks like an action, not navigation.
   **Other answer:** teal link-buttons, like the cap's `Take over`.
8. **The settings words.**
   **Recommended:** as drawn. The switch is titled **Automatic AI review**, and the line `Off by default…` names the on-demand way. The Rounds row reads `used only by automatic review`. The panel's step 2 is rewritten and no longer `--faint`, since a review can still happen.
   **Other answer:** keep the title `AI review` and label the switch `Run automatically`.
9. **Projects that exist today.**
   **Settled by the maintainer (2026-12-09):** automatic review is off for them too, not only for new projects. The migration that changes the column's default also turns it off on every existing project. Nothing is released yet, so no team's install changes: the only projects are the test workspaces', and a project admin turns it on where it's wanted.
   **Not taken:** each existing project keeps its switch as it is (on for every project so far), and only the column's default changes.
10. **The review screen.**
    **Recommended:** no second button there. The task page is the one place to ask, and the review screen's `AI review` row says `None yet`.
    **Other answer:** also offer Review with AI in the review screen's PR group.

## What the build needs beyond the pictures

- **Decisions:**
  - An amendment to ADR 0028 (task kinds: refine, code and review) recording that automatic review is opt-in and that a member can ask for a review.
  - F-100's "done when" changes from "a project admin can switch AI review off" to "it's off by default, a project admin turns on automatic review, and any member who can drive the task asks for one". It gains a condition key for the on-demand review.
  - F-101 notes the asked-for round (rule 4).
- **Schema:** nothing is dropped or renamed, so it follows the "add first" rule.
  - `Project.aiReview` defaults to `false`, and the same migration sets it to `false` on every existing project (choice 9). Nothing is released, so no team's install changes.
  - A review run records `askedBy`, a nullable member ID.
- **API:**
  - `tasks.requestReview({ taskId })`, refused per rule 6.
  - `capabilities.requestReview` on `tasks.get`.
  - `aiReview.askedBy` and the pushes since the round, for the line.
- **Words:** the keys under "The copy", in `apps/web/messages/en.json`.
- **Tests:** named with F-100's new condition key, covering the button's rule (rule 2), who can press it (rule 5), the single round (rule 4), and the switch's default on a fresh install and on a project that existed before the migration.

## Files

- `task-review-offer.png`, `.webp`, `-light`
- `task-review-again.png`, `.webp`, `-light`
- `task-review-offer-phone.png`, `.webp`, `-light`
- `review-settings-optional.png`, `.webp`, `-light`
- `ai-review-states.png`, `.webp`
- `review-settings-states.png`, `.webp`
- `html/`: `ar.css`, `ar.js`, `rs.js`, `task.html`, `settings.html`, `phone.html`, `states.html`, `render.mjs`, `to-webp.py`
