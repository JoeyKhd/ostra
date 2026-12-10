# 12: Web: a Project's Status on a board

Status: done (built 2026-12-10 to `boards-github-project` as revised for product people)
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

- [x] Component tests named for `F-154/c11`: choosing a project, a field and options saves them; a personal account's board shows the line and no picker; a missing permission shows the walk.
- [x] Screenshots against the target at 1440 and 390 px, both themes, under `## Comments`.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ choose a GitHub Project on a board`.

## Comments

**2026-12-10, the builder (web):** built in `ec2864f0` (`src/components/boards/github-project.tsx`, through ticket 11's `boards.projects` and the mapping's `project`), with `ui-taste` loaded. The side-by-side's fixes are in `95180a98`.
- `F-154/c11` in `src/components/boards/github-board.test.tsx`:
  - choosing a project, its Status field and an option per step saves their IDs in the mapping;
  - a personal account's board shows the line and no picker;
  - a missing permission shows the walk, with the App's Permissions & events and the installation's links.
- The browser spec `apps/web/e2e/33-github-issues.spec.ts` (ticket 10's) ran locally on 2026-12-10. It starts with the project section missing its permission. The fake App's owner then asks for organization Projects and the owner accepts, and the spec posts the signed `installation` delivery to core. The page notices by itself, through `boards.projects`' 30-second refetch while it waits. The spec picks `Calculator roadmap` (Status, then In progress, In review and Done) and saves. The OK line and the panel read "Can update", and the choice is kept after a reload. Shots are at 1440 and 390, in both themes.
- Side by side with `boards-github-project` and `-light`, the project select now fits its name and the options are 240 px wide.
- Deliberate differences:
  - the Status options are drawn without GitHub's colour dots;
  - "Checked … ago" is the time the projects were last read;
  - a member who can't edit the board sees the choice as a read-only line.
