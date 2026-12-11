# Target: Meeting note detail

- **Pictures:** `meeting-note-detail.png` / `.webp` (dark, 1440×956), `meeting-note-detail-light.png` / `.webp` (light)
- **HTML source:** `html/meeting-detail.html`
- **Route:** `/projects/[project-id]/meetings/[meeting-note-id]`
- **Features:** F-181 (c1, c2, c3, c4), F-182 (c2, c6), F-183 (c1, c3)
- **Ticket:** 11

## What it shows

1. **Top bar & header:**
   - Breadcrumbs `calculator › Meetings › Globex Billing Handoff`; right actions `Open in Google Docs` (outline) and **Draft tickets** (sole Shell primary CTA).
   - Header shows local Google Meet mark, meeting title, date/duration, `Gemini notes` chip, dashed `Outside attendees` badge, and synced Drive folder label.
2. **`Outside attendees` caution callout (neutral left rule, never amber):**
   - Plain-word explanation naming the non-internal callers (`1 external guest, 1 phone caller`), confirming text is fenced as untrusted data for agents and unattended auto-drafting was paused until a member reviews and clicks **Draft tickets**.
3. **Underline tabs (`Quick notes` | `Full notes` | `Transcript 42`):**
   - Active **`Full notes`** tab displays Gemini's structured sections:
     - **Summary:** plain-word overview mentioning matched ticket key `PROJ-14`.
     - **Decisions (`3`):** hairline rows with status tags (`Aligned` green, `Needs further discussions` muted), subtitle `Never added to project memory automatically`, and inline teal **Propose memory** button on `Aligned` items (showing both ready `Propose memory` and already `Proposed` states).
     - **Next steps (`3`):** bullet items with `@Person` smart chips displaying name + `PersonProperties.email` (`ana@acme.dev`, `sam@acme.dev`, `alex@acme.dev`) and matched ticket chips (`CALC-204`, `PROJ-14`).
4. **Right properties panel (320px):**
   - **Linked tickets (`2`):** `PROJ-14` (`Auto-matched`), `CALC-204` (`Manual`) with detach `×` and `+ Attach`.
   - **Linked tasks (`1`):** live task `CALC-204` with `+ Attach`.
   - **Drafted tickets (`1`):** created ticket `PROJ-19` plus waiting refine draft link (`Refine draft waiting · Review →`).
   - **Attendees (`5`):** internal members plus `jordan@globex.io` (`External`) and `+1 (415) •••-0192` (`Phone`).
   - Folded **Details** hiding Google Doc ID, conference record name, revision ID and snapshot metadata.

## States covered

- Gemini `Full notes` tab with `Outside attendees`, `Aligned` memory proposal actions and linked sidebar (`meeting-note-detail.png`, `-light`).
- `Transcript` tab after 30-day Google Meet API expiry (`30-day Meet record expired · Snapshot preserved`) (`google-meet-notes-states.png`).

## Words

- `Open in Google Docs` · `Draft tickets`
- `Outside attendees joined this call (1 external guest, 1 phone caller). Text is fenced as untrusted data for agents, and auto-drafting was paused. Review the notes before clicking Draft tickets.`
- `Quick notes` · `Full notes` · `Transcript`
- `Decisions` · `Never added to project memory automatically` · `Aligned` · `Propose memory` · `Proposed` · `Needs further discussions`
- `Next steps` · `Smart chips pre-match assignees when drafting tickets`
