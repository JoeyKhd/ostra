# 14: Docs: GitHub Issues under Trackers

Status: ready-for-agent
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

- [ ] The page builds, its links resolve, and the docs' command checks pass.
- [ ] Every limit in ADR 0076 section 6 is on the page.
- [ ] Committed as `📝 document GitHub Issues as a tracker`.

## Comments
