# 07: Core & Runner: `.ostra/meetings/` delivery, "What the agent got" and sidecar MCP search/read

Status: done
Builder: core
Blocked by: 02, 05, 06
Features: F-181 (c5), F-182 (c2, c3, c4, c5)
Packages: `apps/core`, `apps/runner`
Spec: `../spec.md`, sections 5.5, 6 and 7; ADR 0080

## What to build

Deliver linked meeting notes to every task box and expose project-scoped meeting search/read through the sidecar MCP server:

- **Core task dispatch (`apps/core/src/dispatch/task-spec.ts`):**
  - When a task starts from a ticket, automatically copy its `MeetingNoteTicketLink` notes into `MeetingNoteTaskLink` (`attachedVia: "ticket_start"`).
  - Include every `MeetingNoteTaskLink`'s `snapshotBlobId` (fenced untrusted Markdown rendered by ticket 05) in `spec.files` at path `meetings/<safe-slug>.md` (`origin: "meeting"`), checked by size and SHA-256, and restored on every fresh box (ADR 0039, ADR 0070).
  - Record attached meeting notes in the task's context event so "What the agent got" displays them (title, date, `attendanceTrust`).
  - Include `"meetings"` in `spec.tools` for tasks in projects that have meeting notes (or Meet configured), down-encoded cleanly for older runners.
- **Core runner-HTTP endpoints (`apps/core/src/runner-http/meetings.ts`):**
  - `POST /runner/v1/tasks/:taskId/meetings/search`: authenticated by the task token; runs ranked Postgres full-text search (matching ADR 0044's `rankNotes` — `english` + `simple` + exact identifier fallback) strictly scoped to `WHERE organizationId = task.organizationId AND projectId = task.projectId`.
  - `POST /runner/v1/tasks/:taskId/meetings/read`: takes up to 10 `MeetingNoteId`s; checks `(organizationId, projectId)` on every ID; returns fenced Markdown (`fencedNoteText`) for authorized notes and `status: "not_found"` for any unknown, cross-project or cross-organization ID.
  - Never returns or exposes any Google credential; never logs queries or note text.
- **Runner file writing & sidecar MCP tools (`apps/runner`):**
  - `task-host/message-files.ts`: accept `meetings/<safe-name>.md`, write under `.ostra/meetings/` outside every repo checkout (SHA-256 verified, non-executable), and list them in the prompt's fixed untrusted-meeting-data block.
  - `sidecar/mcp-tools.ts`: register `meeting_notes_search` and `meeting_notes_read` when `"meetings"` is in `spec.tools`, forwarding calls to core with the task token and returning `fencedNoteText` / `quotedNoteLine` answers.

## Done when

- [x] Core + runner tests prove: ticket-linked and manually attached meeting notes land at `.ostra/meetings/<slug>.md` outside every repo with `git status` clean, verified by SHA-256, restored on a fresh box, and recorded for "What the agent got" (`F-182/c2`, `F-182/c3`).
- [x] Sidecar MCP tests prove `meeting_notes_search` (ranked FTS) and `meeting_notes_read` (batched up to 10, fenced against hostile injection) return Project A's notes and answer `not_found` for Project B's or another org's notes (`F-181/c5`, `F-182/c4`).
- [x] Agent & executor parity tests verify OpenCode, Claude Code and a no-MCP fake agent (which still receives `.ostra/meetings/<slug>.md`), with identical behavior on `docker`, `kubernetes` and `host` (`F-182/c5`).
- [x] Whole-repo checks pass.
- [x] Committed as `✨ deliver meeting context and MCP search`.

## Comments

- **2026-12-11:** Implemented task-owned `.ostra/meetings/<slug>.md` snapshot materialization (`apps/core/src/meetings/task-context.ts`), ticket-start link copying & `ticket.context_read.meetingNotes` recording (`packages/protocol/src/task/files.ts`, `packages/domain/src/files/message-files.ts`, `packages/domain/src/tickets/read-ticket.ts`, `apps/core/src/tracker/context.ts`), minor-13 dispatch gating & minor-12 safe downgrade (`packages/domain/src/use-cases/dispatch-task.ts`, `apps/core/src/dispatch/{app-spec,files-spec,task-spec}.ts`), project-scoped `POST /runner/v1/tasks/:taskId/meetings/{search,read}` endpoints (`apps/core/src/runner-http/meetings.ts`, `apps/core/src/core.ts`), and runner sidecar `meeting_notes_search` / `meeting_notes_read` MCP tools (`apps/runner/src/task-host/{server-link,task-run}.ts`, `apps/runner/src/sidecar/mcp-tools.ts`). Verified with keyed core & runner tests (`apps/core/src/meetings/task-context-and-mcp.test.ts`, `apps/runner/src/sidecar/meetings-mcp.test.ts`), typecheck, and lint across touched packages.
