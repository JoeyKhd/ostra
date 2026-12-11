# Target: Project › Meetings list

- **Pictures:** `project-meetings-list.png` / `.webp` (dark, 1440×956), `project-meetings-list-light.png` / `.webp` (light), `project-meetings-list-phone.png` / `.webp` (phone dark, 390×844), `project-meetings-list-phone-light.png` / `.webp` (phone light)
- **HTML source:** `html/meetings-list.html`, `html/phone.html?scene=list`
- **Route:** `/projects/[project-id]/meetings`
- **Features:** F-180 (c2, c3, c5), F-181 (c3, c4), F-182 (c1, c6)
- **Ticket:** 11

## What it shows

1. **Double sidebar:** `Meetings` inserted in the project second sidebar right after `Memory` with Lucide `video` icon and plain mono count (`5`, never amber).
2. **Page header & toolbar:**
   - `Meetings` title and calm lede explaining that synced Google Meet notes stay scoped to `calculator`, are attached to tasks as untrusted data, and can draft tickets.
   - Secondary `Sources 2` button linking to `Project › Settings › Google Meet`, and sole Shell primary CTA **Import from Google Meet**.
   - Single-row search (`Search meetings or decisions…`) and filter pills (`All`, `Gemini notes`, `Transcript`, `Outside attendees`) with right-aligned count (`5 meetings`).
3. **Dense hairline meeting list:**
   - Each row displays Google Meet's local SVG mark, meeting title, source kind chip (`Gemini notes` or `Transcript`), dashed neutral `Outside attendees` badge when external/anonymous/phone callers joined, teal `30d snapshot` chip on meetings past Google Meet's 30-day API retention, linked ticket chips (`CALC-204`, `acme/calculator#42`, `PROJ-14`), sync source label, date/time, and draft status (`3 draft tickets`, `Auto-draft paused`, `1 ticket created`, `Snapshot preserved`).
   - Calm left-ruled footer note clarifying separation between untrusted `Meetings` and approved project `Memory`.
4. **Right preview panel (320px):** Metadata for the selected meeting (`Q1 Checkout & Rounding Kickoff`), attendance (`Internal only · 4 people`), tabs read, transcript snapshot count, decision/next-step highlights, auto-matched linked tickets, outline **Draft tickets** button, and teal **Open meeting note →** link.

## States covered

- Populated project list with Gemini notes, Transcript fallback, `Outside attendees`, pasted URL (`Attendance unknown`) and 30-day preserved snapshot (`project-meetings-list.png`, `-light`, phone variants).
- Empty state pointing to **Import from Google Meet** and **Configure Meet sources** (`google-meet-notes-states.png`).

## Words

- `Meetings` · `Google Meet notes synced for calculator. Attached to tasks as untrusted data and ready to draft tickets.`
- `Import from Google Meet` · `Sources` · `Sync now`
- `Gemini notes` · `Transcript` · `Outside attendees` · `30d snapshot`
- `Separate from project memory. Synced meeting notes stay in Meetings and are fenced as untrusted data for agents. Only aligned decisions you explicitly propose enter Memory for review.`
