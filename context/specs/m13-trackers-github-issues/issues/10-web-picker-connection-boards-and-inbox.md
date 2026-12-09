# 10: Web: GitHub Issues in the picker, its page, a repo's board, the Inbox

Status: ready-for-agent (held: waits for the maintainer to approve the design targets in `context/brand/app-targets/m13-github-issues/`, drawn by a separate agent from the spec's section 13)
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

- [ ] Tests named for `F-154/c10`: the picker's tile, the three states of the connection's page, attaching a repo with its filter and the mapping's step labels, GitHub's mark and "sub-issues" wherever a ticket shows (component tests in CI; the browser spec at the gate).
- [ ] Tests named for `F-154/c8`'s panel part: the outside mark, the start dialog's line and the left-out count.
- [ ] Screenshots against the targets at 1440 and 390 px, both themes, under `## Comments`; the keyboard walk and the contrast check pass on the new screens.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass; the spec file runs locally once before the push.
- [ ] Committed as `✨ add GitHub Issues to the panel` (it may land in a few commits, one per screen).

## Comments
