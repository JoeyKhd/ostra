# 02: Protocol: `.ostra/meetings/` files, sidecar MCP tools and multi-ticket `submit_draft`

Status: ready-for-agent
Builder: core
Blocked by: none
Features: F-182 (c3, c4), F-183 (c3)
Packages: `packages/protocol`
Spec: `../spec.md`, section 5.2; ADR 0080

## What to build

Bump `PROTOCOL_MINOR` by 1 above the current minor on `main`, keeping full down-encoding and codec compatibility for the previous minor:

- Branded IDs in `ids.ts`: `meetingNoteIdSchema` (`MeetingNoteId`), `meetingSourceIdSchema` (`MeetingSourceId`).
- Task files in `task/files.ts`: add `MEETING_FILES_FOLDER = "meetings"`, extend `FileBoxPlace` and `fileBoxPathSchema` to accept `meetings/<safe-name>.md`, and add `"meeting"` to `messageFileOriginSchema`. Down-encode for the previous minor and add `isTaskOfferable` reason `meeting-files` for tasks requiring meeting files on an older runner.
- Sidecar MCP tools in `mcp/tools.ts`, `task/spec.ts` and `runner/http.ts`:
  - Add `"meetings"` to `OstraToolSet`.
  - Strict Zod schemas for `meeting_notes_search` (`{ query, limit }`, max 20) and `meeting_notes_read` (`{ meetingNoteIds }`, 1..10) and their responses, plus `runnerPaths.taskMeetingsSearch` and `runnerPaths.taskMeetingsRead`.
- Multi-ticket `submit_draft` in `mcp/tools.ts`:
  - Add optional `proposedTickets` (1..25 items with `draftItemKey`, `title`, `description`, `acceptanceCriteria`, `edgeCases`, `openQuestions`, `sourceActionItem`, `suggestedAssigneeEmail`, optional `priority`, optional `type`) to `refineDraftSchema`, rejecting duplicate `draftItemKey`s and unknown fields.
  - Down-encode for the previous minor and refuse offering meeting-sourced refine tasks to older runners.
- Add `untrustedMeetingDataBanner` beside `fencedNoteText` / `quotedNoteLine` in `memory/quote.ts`, and record the new minor fixture in `testing/recorded/`.

## Done when

- [ ] Unit tests cover `fileBoxPathSchema` for `meetings/<safe-name>.md` (refusing `..`, path separators, Windows reserved names) (`F-182/c3`).
- [ ] Schema tests cover `meeting_notes_search`, `meeting_notes_read` (1..10 cap, unknown-field rejection) (`F-182/c4`) and `submit_draft` `proposedTickets` (duplicate key rejection, byte caps) (`F-183/c3`).
- [ ] Version-matrix and recorded-minor tests pass across the compatibility window.
- [ ] Whole-repo checks pass.
- [ ] Committed as `✨ add meeting files, MCP tools and multi-ticket drafts to protocol`.

## Comments
