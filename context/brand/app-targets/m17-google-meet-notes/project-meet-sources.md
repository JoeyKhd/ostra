# Target: Project › Settings › Google Meet

- **Pictures:** `project-meet-sources.png` / `.webp` (dark, 1440×956), `project-meet-sources-light.png` / `.webp` (light)
- **HTML source:** `html/project-meet-sources.html`
- **Route:** `/projects/[project-id]/settings/google-meet`
- **Features:** F-180 (c1, c2, c4, c5, c6), F-183 (c2)
- **Ticket:** 11

## What it shows

1. **Project Settings tabs:** `General`, `Repos 2`, `Access 5`, `Slack channels 2`, **`Google Meet 2`** (active).
2. **Reused M16 Google connection bar:** Shows `Google Workspace — Acme` (`Connected`, `Internal OAuth · ostra-bot@acme.dev · Reuses your team's Google connection`) with `Manage in Library ↗` link.
3. **Synced sources (`2`):**
   - **Drive folder source:** `Calculator Meet Notes` (`Drive folder`, `Shared Drive · resolves Drive shortcuts to Gemini Docs · 4 notes synced`, green `Polled 3m ago`, `Poll now`, `Remove`).
   - **Recurring Meet code source:** `abc-defg-hij` (`Meet code`, `Weekly Calc Sync · Gemini notes with transcript fallback · 2 notes synced`, green `Polled 3m ago`, `Poll now`, `Remove`).
   - **Inline Add source bar:** `Drive folder` | `Meet code` toggle, URL/ID input, sole Shell primary **Add source** button, and explicit client-isolation note (`ostra never imports your root "Google Meet" folder automatically`).
4. **Auto-draft tickets from synced meetings:**
   - Teal switch shown **Off by default**, with crisp copy explaining members can still click **Draft tickets** manually and turning it on runs at most one read-only refine task per synced meeting.
   - Styled selectors for **Default target board** (`Calculator · CALC`) and **Refine profile** (`Refine built-in`).
   - Calm left-ruled safety callout: `Skipped on Outside attendees. Meetings with external, anonymous or phone callers never auto-draft unattended — a member reviews the note and clicks Draft tickets manually.`
5. **Right properties panel (320px):** `Sync schedule` (Zero-Pub/Sub polling every 5 min, last/next poll, backoff explanation), `30-day retention`, `Client isolation`, and folded **Details** (`Drive page token · scopes`).

## States covered

- Healthy linked Drive folder + recurring Meet code with Auto-draft off (`project-meet-sources.png`, `-light`).
- Per-Doc `403 Unshared`, `404 Deleted in Drive` (local snapshot kept) and `ENDED` backoff retry (`google-meet-notes-states.png`).

## Words

- `Synced sources` · `Drive shortcuts resolved automatically` · `Poll now` · `Add source`
- `ostra never imports your root "Google Meet" folder automatically, keeping each client's meetings inside their own project.`
- `Auto-draft tickets from synced meetings` · `Off by default. Members can still click Draft tickets on any meeting note. When turned on, ostra runs at most one read-only refine task per synced meeting.`
- `Skipped on Outside attendees. Meetings with external, anonymous or phone callers never auto-draft unattended — a member reviews the note and clicks Draft tickets manually.`
