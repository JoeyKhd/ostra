# 02: Protocol: `.ostra/meetings/` files, sidecar MCP tools and multi-ticket `submit_draft`

Status: done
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

- [x] Unit tests cover `fileBoxPathSchema` for `meetings/<safe-name>.md` (refusing `..`, path separators, Windows reserved names) (`F-182/c3`).
- [x] Schema tests cover `meeting_notes_search`, `meeting_notes_read` (1..10 cap, unknown-field rejection) (`F-182/c4`) and `submit_draft` `proposedTickets` (duplicate key rejection, byte caps) (`F-183/c3`).
- [x] Version-matrix and recorded-minor tests pass across the compatibility window.
- [x] Whole-repo checks pass.
- [ ] Committed as `✨ add meeting files, MCP tools and multi-ticket drafts to protocol`.

## Comments

- *2026-12-11:* Bumped `PROTOCOL_MINOR` from 12 to 13, recorded `testing/recorded/minor-14.json` (window 12..14), added branded `MeetingNoteId` and `MeetingSourceId`, `.ostra/meetings/<safe-name>.md` (`MEETING_FILES_FOLDER`, `FileBoxPlace`, `fileBoxPathSchema`, `"meeting"` origin, `messageFilesBlock`, `boxPathFor`), `"meetings"` `OstraToolSet`, strict schemas and runner HTTP paths for `meeting_notes_search` and `meeting_notes_read`, multi-ticket `submit_draft` `proposedTickets` with duplicate-key rejection and UTF-8 byte caps, `untrustedMeetingDataBanner`, and full minor-12 down-encoding + `isTaskOfferable` gating (`meeting-files`, `meeting-tools`, `meeting-refine`). Verified with `packages/protocol/src/runner/minor-13.test.ts` (`F-182/c3`, `F-182/c4`, `F-183/c3`), `packages/protocol/src/runner/version-matrix.test.ts`, `packages/protocol/src/memory/quote.test.ts`, and `minor-3`..`minor-12` tests (13 test files, 209 tests passed), plus `@ostra/protocol` & `@ostra/domain` lint/typecheck, `@ostra/api`, `@ostra/core`, `@ostra/runner` typechecks, and `pnpm check:licenses`. Left unstaged for lead commit.
