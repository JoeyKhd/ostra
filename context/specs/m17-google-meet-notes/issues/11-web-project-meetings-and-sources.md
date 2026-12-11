# 11: Web: Project › Meetings, meeting detail, import modal and Meet sources settings

Status: done
Builder: web
Blocked by: 09, 10 approved
Features: F-180 (c2, c3), F-181 (c3), F-182 (c2, c6), F-183 (c1, c2)
Packages: `apps/web`
Spec: `../spec.md`, section 13; approved targets in `context/brand/app-targets/m17-google-meet-notes/`

## What to build

Build the project-level Meetings views to the approved targets (`project-meetings-list`, `meeting-note-detail`, `meeting-import-modal`, `project-meet-sources`), loading the `ui-taste` skill first (`AGENTS.md`):

- **Double sidebar integration (F-147):** add `Meetings` to a project's second sidebar so every route is reachable and the route-coverage test passes.
- **Project › Meetings (`project-meetings-list`):** searchable list of `MeetingNote`s showing title, date, source badge (`Gemini notes` / `Transcript`), `Outside attendees` caution badge when flagged, linked ticket chips, drafted-ticket count, empty state, and **Import from Google Meet** CTA.
- **Import from Google Meet modal (`meeting-import-modal`):**
  - Tab 1: **Paste Doc URL or Meet code** with instant import into the current project.
  - Tab 2: **Recent meetings** showing the last 30 days of `conferenceRecords.list` (title, time, artifact availability, already-imported state) with checkboxes so nothing imports until a member checks it.
- **Meeting detail (`meeting-note-detail`):**
  - Header with meeting date, `Outside attendees` caution banner (including explanation if auto-drafting was skipped), original Google Doc link, and **Draft tickets** button (choosing board and optional Refine profile).
  - Tabs for `Quick notes`, `Full notes` and `Transcript` (showing 30-day snapshotted transcript when present).
  - `Decisions` list with status tags (`Aligned`, `Needs further discussions`, `Disagreed`, `Shelved`) and **Propose memory** on `Aligned` items (F-111).
  - `Next steps` list with `@Person` chips (`PersonProperties.email`).
  - Sidebar listing linked tickets (with attach/detach), linked tasks, and created `MeetingDraftTicket` links.
- **Project › Settings › Google Meet (`project-meet-sources`):**
  - Link/remove Google Drive folders (with shortcut note, last poll time, error code and Poll now button) and recurring Meet codes (`abc-defg-hij`) tied to the project's M16 Google connection.
  - **Auto-draft tickets from synced meetings** switch (default off) with default board, Refine profile and the explicit `Outside attendees` skip note.
- All user-visible copy in `en.json` message files (F-083); dark-first, responsive, keyboard navigable and WCAG AA contrast compliant (F-075, F-081, F-082).

## Done when

- [x] Unit/component tests prove: listing & searching notes, pasting a Doc URL & picking a recent meeting (`F-180/c3`), adding/removing a Drive folder & Meet code (`F-180/c2`), `Outside attendees` badge & auto-draft skip banner (`F-181/c3`, `F-183/c2`), linked tickets/tasks view (`F-182/c2`, `F-182/c6`), **Draft tickets** start (`F-183/c1`), **Propose memory** on an `Aligned` decision, and double-sidebar route coverage (`F-147/c3`).
- [x] Package typecheck, lint and targeted tests pass.
- [x] Committed as `✨ add project meetings list and Meet sources`.

## Comments

- Implemented Project › Meetings (`/projects/[project-id]/meetings`), Meeting note detail (`/projects/[project-id]/meetings/[note-id]`), Import from Google Meet modal, Project › Settings › Google Meet (`/projects/[project-id]/settings/meetings`), and double-sidebar integration (`Meetings` after `Memory`).
- Keyed tests: `apps/web/src/components/meetings/meetings-ticket11.test.tsx` (`F-180/c2`, `F-180/c3`, `F-181/c3`, `F-182/c2`, `F-182/c6`, `F-183/c1`, `F-183/c2`) and `apps/web/src/components/shell/shell.test.tsx` (`F-147/c1`, `F-147/c3`).
