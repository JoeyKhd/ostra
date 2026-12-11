# 08: Core: meeting refine start, multi-ticket `submit_draft`, decision memory proposals and idempotent ticket creation

Status: done
Builder: core
Blocked by: 01, 02, 05, 07
Features: F-181 (c4), F-183 (c1, c2, c3, c5)
Packages: `apps/core`, `apps/runner`
Spec: `../spec.md`, section 5.5; ADR 0028, ADR 0080

## What to build

Wire meeting-sourced refine tasks (`kind: "refine"`, `source: "meeting_note"`) and idempotent multi-ticket creation across Linear, Jira and GitHub Issues:

- **Starting a meeting refine task (`apps/core/src/meetings/refine-start.ts`):**
  - Creates a `Task` with `kind: "refine"`, `source: "meeting_note"`, `meetingNoteId`, using the chosen or project-default Refine profile (read-only git proxy refusing every push, ADR 0028) and attaches the `MeetingNote` at `.ostra/meetings/<slug>.md` (`attachedVia: "refine_source"`).
  - Prompt instructs the agent to inspect the project's repos and open tickets, extract actionable engineering tickets from `Next steps`, `Decisions` and the transcript, preserve verbatim `sourceActionItem` and `suggestedAssigneeEmail` (`PersonProperties.email`), call `submit_draft` with `proposedTickets`, and optionally call `memory_propose` for durable `Aligned` decisions (Q414). When reopened, the prompt lists already-created `MeetingDraftTicket` rows so the agent drafts only net-new action items.
- **Handling `submit_draft` with `proposedTickets` (`apps/core/src/runner-http/draft.ts` & `apps/runner/src/sidecar/mcp-tools.ts`):**
  - Accepts `proposedTickets` for `source: "meeting_note"` refine tasks, validates against ticket 02's strict schema, saves `RefineDraft.proposedTickets`, and opens the `needs you` item (driver audience on manual start, project members on auto-refine, ADR 0028). Never creates tracker tickets automatically.
- **Idempotent multi-ticket creation (`apps/core/src/refine/apply-meeting.ts`):**
  - `pg-boss` job `draft.apply-meeting` takes the member-reviewed selection (checked items, edited fields, per-item `boardId`, optional `type`/`priority`, confirmed assignee).
  - For each selected item, checks `MeetingDraftTicket` unique `(meetingNoteId, draftItemKey)` (and marker lookup on partial-failure retry, matching `apply.ts`'s F-046 pattern) before calling `TrackerAdapter.createTicket` (passing `priority` and `type` where the adapter declares them, ADR 0077) and `assignTicket` when confirmed.
  - Records `(meetingNoteId, refineTaskId, draftId, draftItemKey, boardId, externalTicketId, ticketKey, ticketUrl)` in `MeetingDraftTicket`, upserts `MeetingNoteTicketLink` (`linkSource: "draft_created"`), audits `meeting.draft_tickets_created` (IDs only), and marks the refine task `done` once all selected items succeed.
- **Aligned decision → memory proposal (`apps/core/src/meetings/decision-memory.ts`):**
  - Helper turning an `Aligned` decision on a `MeetingNote` into a `MemoryProposal` (kind `"decision"`, passing ADR 0044's secret and model-control-token scans) so it waits for member approval on the Memory page (F-111, Q414).

## Done when

- [x] Tests prove: manual **Draft tickets** starts a read-only refine task with `.ostra/meetings/` attached (`F-183/c1`); auto-refine triggers at most once per `(projectId, googleDocId)` and never on `Outside attendees` (`F-183/c2`); `submit_draft` with `proposedTickets` moves the task to `needs you` without touching any tracker (`F-183/c3`); `draft.apply-meeting` creates tickets across Linear, Jira and GitHub Issues fakes (with priority, type and assignee), skips already-created items on retry/double-click with zero duplicates, links created tickets back to `MeetingNote`, and shows already-created items on reopen (`F-183/c5`); aligned decision creates a scanned `MemoryProposal` without touching `MemoryNote` (`F-181/c4`).
- [x] Whole-repo checks pass.
- [x] Committed as `✨ refine meeting notes into reviewable tickets`.

## Comments

- **2026-12-11:** Implemented meeting-sourced refine task start & reopen prompt builder (`apps/core/src/meetings/refine-start.ts`), multi-ticket `submit_draft` persistence into `RefineDraft.proposedTickets` (`packages/domain/src/use-cases/refine-drafts.ts`, `apps/runner/src/sidecar/mcp-tools.ts`), IDs-only `draft.apply-meeting` job (`packages/domain/src/jobs.ts`, `packages/jobs/src/definitions.ts`), idempotent multi-ticket creation across Linear, Jira, and GitHub Issues with marker-based partial-failure retry safety and `MeetingNoteTicketLink` back-linking (`apps/core/src/refine/apply-meeting.ts`), scanned `Aligned` decision → `MemoryProposal` helper (`apps/core/src/meetings/decision-memory.ts`), and core wiring (`apps/core/src/core.ts`). Verified with keyed Postgres tests (`apps/core/src/meetings/refine-and-apply.test.ts`), typecheck, and lint across touched packages.
