# 12: Web: a Project's Status on a board

Status: ready-for-agent (held: waits for the maintainer to approve the design targets in `context/brand/app-targets/m13-github-issues/`, `boards-github-project`)
Builder: web
Blocked by: 10, 11; the approved targets
Features: F-154 (c11)
Packages: `apps/web`
Spec: `../spec.md`, section 13

## First: ui-taste

Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (AGENTS.md, the maintainer, 2026-12-09). Build 1:1 to the approved targets in `context/brand/app-targets/m13-github-issues/`, then screenshot each screen at the target's viewport, dark and light (and phone where drawn), and compare it side by side with the target; list every deliberate difference.

## What to build

The mapping's optional Project section on a repo board, to the target: choose the project, its Status field and an option per step; the line on a personal account's board saying an App can't reach its projects; the missing-permission line with the walk's links.

## Done when

- [ ] Component tests named for `F-154/c11`: choosing a project, a field and options saves them; a personal account's board shows the line and no picker; a missing permission shows the walk.
- [ ] Screenshots against the target at 1440 and 390 px, both themes, under `## Comments`.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [ ] Committed as `✨ choose a GitHub Project on a board`.

## Comments
