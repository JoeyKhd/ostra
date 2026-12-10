# 14: Docs: GitHub Issues under Trackers

Status: done
Builder: core
Blocked by: 09
Features: F-154, F-058
Packages: `apps/docs`
Spec: `../spec.md`, sections 1, 5.7 and 11; ADR 0076

## What to build

A GitHub Issues page under Trackers (`apps/docs/content/.../trackers/github-issues.mdx`), in the docs' voice:
- what it needs (the organization's GitHub App, nothing else) and what it asks GitHub for (Issues read and write, the Issues and Sub issues events);
- the walk for an App made before this release: the App's Permissions & events, the note to owners, the owner's approval, and that ostra notices by itself;
- a repo as a board: the label filter, the statuses, step labels and "Create step labels", who closes an issue and why ostra does by default (the keyword works only for a PR into the default branch);
- public repos: who is an outside author, what automations take by default, comments left out, outside tasks;
- webhooks or polling, the shared rate budget, and what a busy installation should expect;
- GHES: the same API URL; sub-issues probed; Projects from 3.20;
- the limits: no agent mode, no mentions, no uploads, files as `ticketFiles` says, no issue types, no personal account's Projects;
- the optional Project's Status.
- The Trackers overview names GitHub Issues; the configuration reference needs no new line (no setting).

## Done when

- [x] The page builds, its links resolve, and the docs' command checks pass.
- [x] Every limit in ADR 0076 section 6 is on the page.
- [x] Committed as `📝 document GitHub Issues as a tracker`.

## Comments

**2026-12-10, the builder:** `apps/docs/content/install/github-issues.mdx`, after Linear under Install › Trackers, written for product people first (`context/brand/brief.md`, "Voice"), with `ui-taste` loaded, in the panel's words from the revised targets (`context/brand/app-targets/m13-github-issues/README.md`, its 2026-12-10 table).
- It covers what ostra needs from GitHub, connecting, the walk for an older App ("Allow Issues on GitHub"), a repo as a board (label filter, step labels and Create step labels, who closes the issue, keys and branches), public repos, images, webhooks or polling with the shared rate limit, GHES, the optional Project's Status, every limit of ADR 0076 section 6 (plus issue types, GitHub's issue statuses, `@ostra` in an issue and a personal account's Projects), and access lost and Disconnect.
- The Trackers overview names GitHub Issues (its intro, its table's third column, webhooks, boards, Disconnect, Connect one), and so do setup's step 4, Before you start, What ostra is, the 30-minute path, Tasks, A ticket's files and the adapter guide's table. `OSTRA_GITHUB_API_URL`'s line in the configuration reference says GitHub Issues uses it; no setting is new.
- Checks: the docs app's typecheck, lint and tests; `next build` and `check:export`; every `/docs/` link and anchor on the changed pages checked against the site's own anchors (`markdown/heading-anchors.ts`); `check-docs-commands.ts --list` unchanged (no new `run` block). The page was rendered from the static export at 1440 and 390 px and read: no overflow, no page errors.
- The page describes the panel's screens as the approved targets draw them; tickets 10 and 12 build them.
