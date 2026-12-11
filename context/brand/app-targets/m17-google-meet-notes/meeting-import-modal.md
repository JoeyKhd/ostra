# Target: Import from Google Meet modal

- **Pictures:** `meeting-import-modal.png` / `.webp` (dark, 1440×956), `meeting-import-modal-light.png` / `.webp` (light)
- **HTML source:** `html/meeting-import.html`
- **Route:** Modal opened from `/projects/[project-id]/meetings`
- **Features:** F-180 (c3, c5)
- **Ticket:** 11

## What it shows

1. **Modal chrome (620px centered over dimmed `Project › Meetings`):**
   - Local Google Meet icon, title `Import from Google Meet`, subtitle `Choose specific meetings to import into calculator. Nothing is imported until you check it.`
   - Two-option segmented tabs: **`Recent meetings`** (active) and **`Paste Doc URL or Meet code`**.
2. **`Recent meetings` picker:**
   - Search filter (`Filter last 30 days of meetings…`) and connection label (`Google Workspace — Acme`).
   - Hairline list from `conferenceRecords.list` showing 5 distinct states:
     - Checked Gemini notes call (`Tax Engine Edge Cases Walkthrough` · `Ready`);
     - Checked transcript-only call with external guest (`Support Escalation: Decimal Export` · `Transcript` · `Outside attendees` · `Transcript only`);
     - Unchecked ready call (`Design Crit: Error Copy`);
     - Dimmed already-imported call (`Q1 Checkout & Rounding Kickoff` · `Already imported`);
     - Dimmed in-progress call whose Gemini notes aren't generated yet (`Friday All-Hands` · `Generating notes…` · `Try shortly`).
   - Calm note explaining that participants and transcripts are snapshotted at import time to survive Google Meet's 30-day API retention.
   - Footer showing `2 meetings selected · project-scoped`, `Cancel`, and Shell primary `Import 2 meetings`.

## States covered

- `Recent meetings` tab with multi-select, transcript-only, `Outside attendees`, already-imported and generating-notes rows (`meeting-import-modal.png`, `-light`).
- `Paste Doc URL or Meet code` tab with instant multi-tab Gemini Doc preview and `Attendance: Unknown (pasted Doc)` for non-conference Docs (`google-meet-notes-states.png`).

## Words

- `Import from Google Meet` · `Choose specific meetings to import into calculator. Nothing is imported until you check it.`
- `Recent meetings` · `Paste Doc URL or Meet code`
- `Filter last 30 days of meetings…` · `Already imported` · `Generating notes…` · `Try shortly`
- `Participants and transcripts are snapshotted into calculator at import time so they stay readable past Google Meet's 30-day API retention.`
- `Import 2 meetings`
