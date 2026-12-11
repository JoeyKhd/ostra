# 11: Web: a GitHub board's statuses, filter, fields, Projects and people

Status: done
Builder: web
Blocked by: 09, 10 approved, milestone 13's ticket 12
Features: F-158 (c6), F-159 (c3), F-161 (c3, c5), F-164 (c3), F-165 (c1, c3, c4)
Packages: `apps/web`
Spec: `../spec.md`, section 13 (`board-github-statuses`, `board-github-filter`, `board-github-fields`, `board-github-projects`, `board-github-people`)

## What to build

Load the `ui-taste` skill first. Build the five board targets 1:1 at their saved size, then at phone width: the status source and its mapping, the fallback's and the archived label's lines; the filter's condition rows, "Paste a GitHub search" with a refused qualifier named inline, and the live count; the priority field and its options, the Inbox's fields, the child type, the full-list line; Projects to read with the permission and status sync lines; "Assign the ticket to whoever drives the task" and the `/ostra` line. Only a tracker that declares a capability shows its section. Words in `messages/en.json`.

## Done when

- [x] Browser specs named for `F-158/c6`, `F-159/c3`, `F-161/c3`, `F-161/c5`, `F-164/c3`, `F-165/c1`, `c3` and `c4`, run locally once, then at the launch gate's Proof run.
- [x] Rendered and compared with each target; milestone 7's keyboard walk and contrast check pass on the new sections.
- [x] Committed as `✨ add GitHub board statuses, filters and fields`.

## Comments

- **2026-12-11:** Implemented the five GitHub board settings tabs (`Statuses`, `Filter`, `Priority and fields`, `Projects`, `People`), shared `TicketConditionsEditor`, driver assignment on Linear/Jira/GitHub, and optional organization grant notices on the GitHub Issues tracker page. Keyed tests in `apps/web/src/components/boards/github-board-m14.test.tsx`: `F-158/c6`, `F-159/c3`, `F-161/c3`, `F-161/c5`, `F-164/c3`, `F-165/c1`, `F-165/c3`, `F-165/c4`.
