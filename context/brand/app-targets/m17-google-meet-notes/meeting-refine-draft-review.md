# Target: Meeting refine multi-ticket draft review

- **Pictures:** `meeting-refine-draft-review.png` / `.webp` (dark, 1440×956), `meeting-refine-draft-review-light.png` / `.webp` (light), `meeting-refine-draft-review-phone.png` / `.webp` (phone dark, 390×844), `meeting-refine-draft-review-phone-light.png` / `.webp` (phone light)
- **HTML source:** `html/meeting-refine-draft.html`, `html/phone.html?scene=refine`
- **Route:** `/projects/[project-id]/tasks/[task-id]?tab=draft` (meeting-sourced refine task)
- **Features:** F-183 (c1, c3, c4, c5), F-099, F-111
- **Ticket:** 12

## What it shows

1. **Refine task header & status:**
   - Key line with local Google Meet mark, `Meeting refine`, `refine` chip, and `Read-only: this task never pushes`.
   - Title `Draft tickets from Globex Billing Handoff` and amber status `Needs you · 3 proposed tickets ready · Grounded in acme/calculator and open tickets`.
   - Tabs: `Activity`, **`Draft v1`** (active), `Event log 6` (no Changes or Checks tabs on read-only refine tasks).
2. **Source meeting banner:**
   - Names `Globex Billing Handoff (Thu 10 Dec)` with dashed `Outside attendees` badge, calm review prompt, and teal `Open note ↗` link.
3. **Amber-ruled multi-ticket draft list (`Needs you`):**
   - Summary bar: `2 selected to create · 1 already created on reopened draft`, `Discard`, and amber **Create selected tickets (2)** CTA.
   - **Item 1 (checked & expanded):** teal checkbox, editable title input, verbatim `sourceActionItem` quote (`From Next steps: "@Ana Ruiz — ..."`), tracker/board/priority/pre-matched assignee selectors (`Calculator · CALC` on Linear, `High`, `Ana Ruiz · ana@acme.dev`), editable description grounded in repo paths, and acceptance criteria bullets with `+ Add criterion · + Edge case`.
   - **Item 2 (checked & collapsed):** cross-tracker parity targeting GitHub Issues (`acme/calculator`, `Feature`, `Medium`, `Sam Rivera · sam@acme.dev`) with verbatim quote and `Edit ▾`.
   - **Item 3 (already created on reopened draft):** green check icon, dimmed title, green `Created` badge, teal `PROJ-19` Jira chip, and idempotency note (`Already created on Globex Jira and linked back to the meeting note — skipped automatically on retry`).
4. **Right properties panel (320px):**
   - **Source meeting** (`Globex Billing Handoff`, `Outside attendees`, `.ostra/meetings/`), **Task** (`Kind: Refine`, `Pushes: None: read-only`, `Agent: OpenCode Sonnet 5.5`), **Memory proposals (`1`)** linking to Memory for separate approval, and **On trackers** showing `PROJ-19 Created` plus human-gate reassurance.

## States covered

- Multi-ticket review waiting in `Needs you` across Linear, GitHub Issues and Jira with already-created item (`meeting-refine-draft-review.png`, `-light`, phone variants).
- Partial-failure `429` retry state skipping already-created tickets (`google-meet-notes-states.png`).

## Words

- `Meeting refine` · `Read-only: this task never pushes` · `Needs you · 3 proposed tickets ready`
- `From Globex Billing Handoff (Thu 10 Dec). External and phone attendees joined — review every ticket before creating it.`
- `Create selected tickets (2)` · `From Next steps:`
- `Already created on Globex Jira and linked back to the meeting note — skipped automatically on retry.`
- `Nothing reaches Linear or GitHub until you click Create selected tickets. Retries never create duplicates.`
