# Target: Task / Ticket meeting context

- **Pictures:** `task-meeting-context.png` / `.webp` (dark, 1440×956), `task-meeting-context-light.png` / `.webp` (light)
- **HTML source:** `html/task-meeting-context.html`
- **Route:** `/projects/[project-id]/tasks/[task-id]` (expanded `What the agent got` bubble + Task properties sidebar)
- **Features:** F-182 (c2, c3, c4, c5)
- **Ticket:** 12

## What it shows

1. **Expanded `What the agent got` bubble on `CALC-204`:**
   - Ticket header, facts row and description.
   - **Meeting notes** section (`2 saved in .ostra/meetings/`):
     - Row 1: Local Google Meet mini-mark, `Q1 Checkout & Rounding Kickoff`, `11 Dec · Auto-matched`, second-line mono path badge `.ostra/meetings/2026-12-11-q1-checkout-rounding.md` and `Gemini notes · 4 internal`.
     - Row 2: Local Google Meet mini-mark, `Globex Billing Handoff`, dashed neutral `Outside attendees` badge, `10 Dec · Attached`, second-line `.ostra/meetings/2026-12-10-globex-billing-handoff.md`.
     - Calm shield note: `Saved outside the repo as untrusted meeting data. Agents can also search this project's meetings via meeting_notes_search.`
2. **Thread below the bubble:**
   - Collapsed file-read step (`Read .ostra/meetings/2026-12-11-q1-checkout-rounding.md and 2 files`) and live sidecar MCP step (`Searching project meetings for "KWD invoice rounding"`).
   - Composer footnote confirming attaching a meeting adds it to `.ostra/meetings/` on the next turn.
3. **Right properties panel (320px):**
   - Standard task metadata separated by a hairline from **Meeting notes (`2`)** with `+ Attach`, attached rows showing quick `×` detach buttons and `Outside attendees` subtitle, and the inline **Attach a meeting to this task…** search picker listing remaining project meetings.

## States covered

- Expanded `What the agent got` with `.ostra/meetings/` files + Task sidebar attach/detach picker (`task-meeting-context.png`, `-light`).
- New task modal `Meeting notes` attachment field (`google-meet-notes-states.png`).

## Words

- `Meeting notes` · `2 saved in .ostra/meetings/`
- `Saved outside the repo as untrusted meeting data. Agents can also search this project's meetings via meeting_notes_search.`
- `Attach a meeting to this task…`
- `Attaching a meeting note adds it to .ostra/meetings/ on the next turn.`
