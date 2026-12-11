# 09: API: `meetings` router, task/ticket links and multi-ticket draft apply

Status: ready-for-agent
Builder: api
Blocked by: 05, 06, 08
Features: F-180 (c1, c2, c3, c6, c7), F-182 (c2, c6), F-183 (c1, c4, c5)
Packages: `packages/api`
Spec: `../spec.md`, section 5.6; ADR 0080

## What to build

Add the `meetings` tRPC router (`packages/api/src/routers/meetings.ts`) and extend the `tasks`, `tickets` and `refine` routers:

- **Sources (project admin only):**
  - `meetings.sources.list({ projectId })`
  - `meetings.sources.add({ projectId, googleConnectionId, kind: "drive_folder" | "meet_space", externalIdOrUrl, label })` — validates the Google connection belongs to the organization and is allowed for the project, normalizes Drive folder URLs / Meet codes (`abc-defg-hij`), checks access, stores initial page token and audits `meeting.source_added`.
  - `meetings.sources.remove({ projectId, sourceId })` — stops polling while preserving already-ingested `MeetingNote`s; audits `meeting.source_removed`.
  - `meetings.sources.pollNow({ projectId, sourceId })` — enqueues an immediate poll job.
- **Notes (any member who can open the project):**
  - `meetings.notes.list({ projectId, query?, attendanceTrust?, cursor?, limit? })` — paginated list with linked ticket counts and draft-ticket counts.
  - `meetings.notes.get({ projectId, meetingNoteId })` — returns metadata, `Quick notes`, `Full notes`, `Decisions`, `Next steps` (with `@Person` chips), `participants`, transcript snapshot availability/content, linked tickets, linked tasks and created `MeetingDraftTicket` rows.
  - `meetings.notes.importByUrl({ projectId, urlOrMeetCode })` — ingests a pasted Google Docs URL or Meet code into that project.
  - `meetings.notes.listRecent({ projectId })` — reads recent conferences (`conferenceRecords.list` over the last 30 days) for the picker without importing anything.
  - `meetings.notes.importRecent({ projectId, conferenceRecordNames })` — imports only the checked meetings into that project.
  - `meetings.notes.attachToTicket` / `detachFromTicket` and `attachToTask` / `detachFromTask` — enforcing project membership and matching `(organizationId, projectId)`.
  - `meetings.notes.startRefine({ projectId, meetingNoteId, defaultBoardId?, profileId? })` — starts **Draft tickets** refine task.
  - `meetings.notes.proposeDecisionMemory({ projectId, meetingNoteId, decisionIndex })` — creates a `MemoryProposal` (F-111) from an `Aligned` decision.
- **Project Meet settings (project admin only):**
  - `meetings.settings.update({ projectId, meetingAutoRefine, meetingDefaultBoardId, meetingRefineProfileId })`.
- **Refine & Task/Ticket router extensions:**
  - `refine.applyMeetingDraft({ taskId, draftId, items })` — validates selected `draftItemKey`s, per-item `boardId` (Linear, Jira or GitHub Issues), optional `type`/`priority`, and confirmed assignee (plus pre-match helper from `suggestedAssigneeEmail` → member/tracker user), enqueues `draft.apply-meeting` idempotently.
  - `tasks` and `tickets` payloads include linked meeting notes summary for "What the agent got" and task/ticket sidebars.

Every procedure enforces organization and restricted-project access (F-087); zero Google tokens or raw credentials leave the API.

## Done when

- [ ] API tests cover: project-admin RBAC on sources/settings and member access on import/attach/startRefine (`F-180/c1`, `F-180/c2`, `F-180/c3`); restricted-project and cross-organization isolation returning 404/FORBIDDEN (`F-182/c6`); disconnect/remove keeping stored notes (`F-180/c6`); attach/detach on tasks and tickets (`F-182/c2`); `startRefine` and `applyMeetingDraft` idempotency and pre-matched assignees (`F-183/c1`, `F-183/c4`, `F-183/c5`); audit entries with IDs only (`F-180/c7`).
- [ ] Package typecheck, lint and tests pass.
- [ ] Committed as `✨ add tRPC routers for Google Meet notes and drafts`.

## Comments
