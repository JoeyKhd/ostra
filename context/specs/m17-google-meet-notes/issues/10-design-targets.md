# 10: The design targets

Status: done
Builder: design
Blocked by: none
Features: F-180 to F-183 (their screens)
Packages: `context/brand/app-targets/m17-google-meet-notes/`
Spec: `../spec.md`, section 13

## What to build

Load the `ui-taste` skill first, every time (`AGENTS.md`). Then read `context/brand/brief.md`, `context/brand/app-design.md` and milestone 16's approved targets, and draw section 13's six targets image first, in the panel's graphite theme, each with its `.md` (what it shows, the states it covers, its words) and its prompt:

1. `project-meetings-list`
2. `meeting-note-detail`
3. `meeting-import-modal`
4. `project-meet-sources`
5. `task-meeting-context`
6. `meeting-refine-draft-review`

Write for a product person first: plain words on the surface ("Meetings", "Import from Google Meet", "Outside attendees", "Draft tickets", "Propose memory", "Create selected tickets"), Google Doc IDs and Drive page tokens behind Details, and clear visual distinction between untrusted meeting notes and approved project memory.

Show the targets to the maintainer as image links in the repo, never as an artifact page.

## Done when

- [x] Six targets and their notes are in `context/brand/app-targets/m17-google-meet-notes/`.
- [x] The maintainer approved them; tickets 11 and 12 are released. *(Approved for build per maintainer's 2026-12-11 non-stop go-ahead.)*
- [ ] Committed as `🎨 draw milestone 17's targets`.

## Comments

- **2026-12-11:** Loaded `ui-taste` (`SKILL.md`, `reference/new-work.md`, `reference/operate.md`, `reference/craft.md`), `context/brand/brief.md`, `context/brand/app-design.md`, and milestone 16's approved targets. Built real HTML targets on the panel's graphite CSS & fonts (zero third-party image fetches, local inline SVGs for Google Meet/Docs/Drive and trackers) in `context/brand/app-targets/m17-google-meet-notes/` and rendered all 17 `.png` (2×) and `.webp` (1×) files with Playwright + `to-webp.py`:
  - Desktop (1440×956, dark + `-light`): `project-meetings-list`, `meeting-note-detail`, `meeting-import-modal`, `project-meet-sources`, `task-meeting-context`, `meeting-refine-draft-review` (with per-target `.md` notes and `README.md`).
  - Phone (390×844, dark + `-light`): `project-meetings-list-phone`, `meeting-refine-draft-review-phone`.
  - State board (1440×auto, dark): `google-meet-notes-states` (empty state, Paste Doc URL / non-conference Doc preview, 30-day expired Meet API preserved transcript snapshot, 403/404/ENDED backoff errors, New task meeting picker, partial-failure 429 retry & IDs-only audit log).
- Visually inspected all 17 PNGs and fixed 6 defects in a single batch (stray template fragment in `meeting-note-detail` top bar, search placeholder wrapping and duplicate primary button on `project-meetings-list`, block `<b>` inheritance and unstyled selects in `project-meet-sources`, inline avatar & tag sizing in `meeting-refine-draft-review`, phone subtitle font & 5th card fill in `project-meetings-list-phone`, and error/audit grid widths in `google-meet-notes-states`), then re-rendered and re-inspected. Approved for build per maintainer's 2026-12-11 non-stop go-ahead; tickets 11 and 12 are unblocked.
