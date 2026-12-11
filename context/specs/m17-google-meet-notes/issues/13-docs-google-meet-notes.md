# 13: Docs: Google Meet meeting notes

Status: done
Builder: core
Blocked by: 09, Milestone 16's docs
Features: F-180, F-181, F-182, F-183; F-058 (configuration reference)
Packages: `apps/docs`, `docs/configuration.md`
Spec: `../spec.md`, sections 1, 5.7 and 11; ADR 0080

## What to build

Add the Google Meet meeting notes guide to `apps/docs` (building on Milestone 16's Google Workspace setup page) and update `docs/configuration.md`:

- **Google Workspace setup:**
  - Explain how Milestone 17 reuses Milestone 16's `Internal` Google Workspace OAuth client (why `Internal` needs zero Google verification or CASA assessment even with `drive.readonly`, `§4`, and why Domain-Wide Delegation is not needed).
  - List the exact APIs to enable (`meet.googleapis.com`, `docs.googleapis.com`, `drive.googleapis.com`, optional `calendar-json.googleapis.com`) and exact scopes (`meetings.space.readonly`, `documents.readonly`, optional `drive.readonly`, optional `calendar.events.readonly`), noting `drive.meet.readonly` vs `drive.readonly` (`§4`, `§6`).
  - Explain Workspace edition support (Business Standard/Plus & Enterprise Standard/Plus for Gemini `"Take notes for me"`; Enterprise Starter transcript fallback; Business Starter has neither, `§1`).
  - Explain why ostra uses zero-Pub/Sub `pg-boss` polling (works behind NAT, zero GCP Pub/Sub billing or 7-day subscription renewal, `§3`).
- **Client isolation & project setup (ADR 0065):**
  - Show how to link a dedicated Drive folder (including shortcuts from `"Google Meet"`, `§1`) or recurring Meet code per project, plus pasting Doc URLs (including in-person/Zoom/Teams Gemini notes) and picking recent meetings.
  - Document the 30-day Meet API expiry and how ostra snapshots participants and transcripts at ingestion (`§2`).
- **Using meeting notes with agents & drafting tickets:**
  - `.ostra/meetings/<slug>.md`, `meeting_notes_search` and `meeting_notes_read`, `Outside attendees` guard (and why auto-draft skips those calls), **Draft tickets** review workflow across Linear/Jira/GitHub Issues, and **Propose memory** on aligned decisions (never auto-saved).
- **Configuration reference (`docs/configuration.md`):** add `OSTRA_MEETINGS_POLL_MINUTES` (default `5`, range `1..60`).

## Done when

- [x] Docs build passes (`apps/docs`), all links resolve, and `docs/configuration.md` includes `OSTRA_MEETINGS_POLL_MINUTES` with its default.
- [x] Committed as `📝 document Google Meet notes and ticket drafts`.

## Comments

- **2026-12-11:** Added `apps/docs/content/install/google-meet-notes.mdx` covering Internal Workspace OAuth client reuse (zero CASA / no DWD), required APIs and scopes (`drive.meet.readonly` vs `drive.readonly`), Workspace edition support, zero-Pub/Sub `pg-boss` polling, ADR 0065 project isolation (Drive folders + `"Google Meet"` shortcuts, recurring Meet codes, paste Doc URL for in-person/Zoom/Teams, recent picker), 30-day Meet API expiry pre-expiry snapshotting, `.ostra/meetings/<slug>.md`, `meeting_notes_search` and `meeting_notes_read`, `Outside attendees` guard, **Draft tickets** across Linear/Jira/GitHub Issues, and **Propose memory** on aligned decisions. Added nav entry in `apps/docs/content/install/meta.json` and cross-links in `using-ostra/ticket-files.mdx`, `using-ostra/task-kinds.mdx`, and `using-ostra/memory.mdx`. Verified `OSTRA_MEETINGS_POLL_MINUTES` (default `5`, range `1..60`) in `docs/configuration.md`.
- **2026-12-11:** Verified with `pnpm --filter @ostra/docs typecheck`, `lint`, `test src/lib/google-meet-notes-docs.test.ts src/lib/configuration-reference.test.ts` (9/9), `build` (64/64 static pages), `check:export` (5/5), and `scripts/check-docs-commands.test.ts` in Git Bash.
