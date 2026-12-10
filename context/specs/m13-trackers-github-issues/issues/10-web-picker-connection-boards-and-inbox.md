# 10: Web: GitHub Issues in the picker, its page, a repo's board, the Inbox

Status: done (built 2026-12-10 to the targets revised for product people; the browser spec ran locally and runs again at the launch gate's Proof run)
Builder: web
Blocked by: 09; the approved targets
Features: F-154 (c10, and the panel's part of c2, c4, c7 and c8), F-152, F-007
Packages: `apps/web`
Spec: `../spec.md`, sections 1, 6 and 13; ADR 0076

## First: ui-taste

Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (AGENTS.md, the maintainer, 2026-12-09). Build 1:1 to the approved targets in `context/brand/app-targets/m13-github-issues/`, then screenshot each screen at the target's viewport, dark and light (and phone where drawn), and compare it side by side with the target; list every deliberate difference.

## What to build

Built to the approved targets (section 13), in both themes, at 1440 and 390 px:

- **The picker:** GitHub Issues enabled beside Linear and Jira, with GitHub's mark (`tracker-picker.tsx`, `tracker-mark.tsx`, `tracker-words.ts`).
- **Connecting:** the installations list (account, kind, App, the connection holding it) and the name.
- **The connection's page** in its three states: ready (account, App, mode, last event, boards, Check again, Rename, Disconnect); Needs Issues access (what's missing, the two steps with their links, waiting for GitHub, Check again); GitHub not connected (why, and the link to Organization › GitHub).
- **Boards:** attaching a repo (grouped by connection, the public-repo line, the label filter); the mapping (Open and Closed statuses, step labels with "Create step labels", done and who moves it, "Comments from anyone").
- **The Inbox and tickets:** GitHub's mark and `owner/repo#N`; the outside-author mark; the start dialog's and bulk start's line for outside authors; "What the agent got" with the comments left out; the automations' author filter on a repo board.
- **The words:** `subTicketWords("github_issues")` is GitHub's "sub-issues"; `ticketTracker` names `GitHub Issues`; the task page's "On GitHub" rows; the audit log's `TICKET_KEY` takes `owner/repo#N` too.
- A browser spec, `apps/web/e2e/3N-github-issues.spec.ts`, over the seeded stack and the fake GitHub, run at the launch gate's Proof run.

## Done when

- [x] Tests named for `F-154/c10`: the picker's tile, the three states of the connection's page, attaching a repo with its filter and the mapping's step labels, GitHub's mark and "sub-issues" wherever a ticket shows (component tests in CI; the browser spec at the gate).
- [x] Tests named for `F-154/c8`'s panel part: the outside mark, the start dialog's line and the left-out count.
- [x] Screenshots against the targets at 1440 and 390 px, both themes, under `## Comments`; the keyboard walk and the contrast check pass on the new screens.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass; the spec file runs locally once before the push.
- [x] Committed as `✨ add GitHub Issues to the panel` (it may land in a few commits, one per screen).

## Comments

**2026-12-10, the builder (web):** built to the targets as revised for product people (`244770df`), with `ui-taste` loaded (its craft, polish and distill playbooks), in `f1ba6239` (the picker, connecting, the connection's page in its three states, attaching a repo, the mapping, the Inbox and the words), `d0be28ee` (Needs approval names a GitHub outsider) and `95180a98` (the side-by-side's fixes and the browser spec).
- The tests in CI, by key. `F-154/c10`:
  - `src/components/trackers/github/github-issues.test.tsx`: the picker's tile, connecting, ready, Needs Issues access with the phone's pinned actions, a failure, and no GitHub;
  - `src/components/boards/github-board.test.tsx`: the attach picker, the label filter and public line, the mapping with step labels and Create step labels, and the board's row and panel;
  - `src/components/inbox/github-inbox.test.tsx`: the mark, `owner/repo#N`, "sub-issues", and no priority;
  - plus `audit-words.test.ts` and `ticket-context.test.tsx`.
- `F-154/c8` (`github-inbox.test.tsx`): the Outside mark and its tooltip, the panel's and the start's line, bulk start's one line, the left-out comments' count, an automation's outside task in Needs approval, and the Authors choice.
- The API: the Inbox's board carries its `labelFilter` (`packages/api/src/routers/inbox.ts`), so a row leaves out the label every row of the board has.
- The browser spec, `apps/web/e2e/33-github-issues.spec.ts` (`seed-github-issues-world.ts`; the fake GitHub's `/github/issues` control in `fakes.ts`), over the e2e stack. It ran locally on 2026-12-10, 5 of 5, on a fresh stack and three times on a reused one. It covers:
  - the picker, Connect, Needs Issues access, the owner accepting, and Check again;
  - no GitHub;
  - attaching with the label filter, Create step labels, and Save;
  - ticket 12's Project, noticed once the signed `installation` delivery reaches core;
  - the Inbox's Outside mark, panel and phone sheet;
  - `F-081/c2`'s keyboard walk and contrast check on the connect page, the connection's page, the repo's board and the Inbox, in both themes at 1440: no failures, the dev server's own badge hidden.
- Screenshots at 1440 and 390, dark and light, compared with each target. They're kept outside the repo, in the builder's scratch folder; the spec takes them again with `OSTRA_E2E_SHOTS=<folder>`, named `<target>-1440-<theme>.png` and `<target>-390-<theme>.png`.
- Fixed after the side-by-side, in one batch:
  - the header's lede under the mark;
  - the walk's step numbers and titles, and the settings box's path on one line;
  - the rows' columns;
  - Disconnect's muted line, with the words for a connection with no boards;
  - Trackers' copy naming GitHub too;
  - a select item's tag in line;
  - the label filter's measure;
  - the board panel listing only Open, the mapped step labels and the closed reasons;
  - in the Inbox: the key column, the filter's label left off each row, one Open in Status, "Open on GitHub", and no priority on a GitHub row;
  - "Directly, one update";
  - the phone's pinned Check again and the next step's link under the walk.
- Deliberate differences:
  - with no connection yet, the Trackers page shows the kinds inline (milestone 11's `trackers-empty`), and the dialog `trackers-picker` draws opens from Connect a tracker once one exists;
  - connecting's rows show no repo count or account display name;
  - Ready's Last change reads "A change on GitHub" and its age, since the connection keeps only the last event's time; Details has no rate limit row;
  - Needs Issues access:
    - "Installed on fake-org" without the repository scope;
    - "added 16:24" without the member;
    - Who's asked doesn't list the accounts;
    - on a phone, the lede and What ostra found stay, instead of the target's one-line summary;
    - the shell's phone bar is the app's own;
  - attaching:
    - the label filter is a text field, not a select of the repo's labels with their colours;
    - the picker keeps "Pick a board";
    - the panel has no Issues count;
  - the Inbox:
    - the panel has no Comments row;
    - the phone sheet's meta line keeps labels and assignee;
    - Start a task keeps the Inbox's rows;
    - a list with GitHub keys drops the Board column;
    - a key longer than its column (the e2e's `fake-org/calculator#105`) truncates, with the key in its tooltip;
    - the panel keeps the Inbox's width;
  - Needs approval's `approvals.blockLineNoTicket` stays Linear's;
  - the data is the e2e stack's (`Demo`, `fake-org/calculator`, its ages).
