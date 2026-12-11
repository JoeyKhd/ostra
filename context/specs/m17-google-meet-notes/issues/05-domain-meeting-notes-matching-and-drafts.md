# 05: Domain: Gemini notes parser, attendance trust, ticket-key matcher, formatter and draft rules

Status: done
Builder: core
Blocked by: 01, 02
Features: F-180 (c7), F-181 (c1, c2, c3, c5, c6), F-182 (c1, c3), F-183 (c2, c5)
Packages: `packages/domain`, `context/domain-model.md`
Spec: `../spec.md`, section 5.4; ADR 0080

## What to build

Pure, strictly typed domain modules under `packages/domain/src/meetings/`:

- **Gemini & transcript parser (`parse.ts`):**
  - Parses the multi-tab Docs AST (`Quick notes`, `Full notes`, recursive `childTabs`) into structured `ParsedMeetingNote`: `quickNotesMarkdown`, `fullNotesMarkdown`, `summary`, `decisions` (recognizing `Aligned`, `Needs further discussions`, `Disagreed`, `Shelved` status tags, `§1`), `actionItems` (each line with extracted `PersonProperties.name` and `PersonProperties.email`), `details`, and `richLinks` (such as a linked transcript Doc). Gracefully preserves Markdown when headings are renamed or in another supported language (`§1`, `§6`).
  - Formats `TranscriptEntry[]` + `participants` into speaker-attributed timestamped Markdown for transcript fallback and pre-30-day snapshots (`§2`).
- **Attendance trust (`attendance.ts`):**
  - `classifyAttendance(participants, workspaceDomains)` → `"outside_attendees"` if any `anonymousUser`, `phoneUser` or external-domain attendee exists; `"internal_only"` if all known participants are internal `signedinUser`s; `"unknown"` when no participant list is available.
- **Deterministic ticket-key matcher (`ticket-matcher.ts`):**
  - `extractLinkedTicketKeys(text, attachedBoards)` — zero LLM calls: matches Linear/Jira `PREFIX-123` for attached board prefixes, GitHub `owner/repo#123` and `https://github.com/owner/repo/issues/123` for attached GitHub repos, and bare `#123` only when the project has exactly one GitHub Issues board (ignoring hex colors and fenced code blocks where appropriate). Deduplicates results.
- **Safe `.ostra/meetings/` formatter (`format.ts`):**
  - `meetingFileSlug(note)` using `safeFileName` (`<YYYY-MM-DD>-<slug>.md`, max 120 chars).
  - `renderMeetingNoteForAgent(note)` wrapping every untrusted section in `fencedNoteText` / `<ostra-data>` with `untrustedMeetingDataBanner` (ADR 0044, ADR 0049), capping inline transcript length with a clear truncation note.
- **Auto-refine & draft idempotency rules (`refine.ts`):**
  - `canAutoRefineMeeting(project, note)` refusing unattended auto-refine when `meetingAutoRefine` is off, when `attendanceTrust === "outside_attendees"` (Q412), when `autoRefineTriggeredAt !== null`, or when note content is empty.
  - `planMeetingDraftCreation(draft, selection, existingDraftTickets, projectBoards)` validating boards, matching `suggestedAssigneeEmail` against members/linked accounts, and filtering out already-created `draftItemKey`s.
- **Audit actions & domain docs:** register `meeting.*` audit actions (IDs and counts only, never note text) and update `context/domain-model.md` with `MeetingSource`, `MeetingNote`, `Outside attendees`, `.ostra/meetings/` and meeting-sourced refine tasks.

## Done when

- [x] Unit tests prove: two-tab Gemini extraction (`Quick notes`/`Full notes`, `Decisions` statuses, `@Person` emails, `RichLink`) (`F-181/c1`, `F-181/c6`); transcript fallback formatting (`F-181/c2`); `Outside attendees` classification (`F-181/c3`); deterministic ticket-key matching across Linear, Jira and single/multi-repo GitHub (`F-182/c1`); hostile prompt-injection / fence-escape / `<ostra-data>` / shell-metacharacter / `CON` filename neutralization (`F-181/c5`, `F-182/c3`); auto-refine blocking on `Outside attendees` and already-triggered notes (`F-183/c2`); idempotent draft filtering (`F-183/c5`); audit payload sanitization (`F-180/c7`).
- [x] `context/domain-model.md` updated.
- [ ] Whole-repo checks pass.
- [ ] Committed as `✨ add domain parsers, matchers and rules for Meet notes`.

## Comments

- *2026-12-11:* Implemented `packages/domain/src/meetings/` (`parse.ts`, `attendance.ts`, `ticket-matcher.ts`, `format.ts`, `refine.ts`, `audit.ts`), added `OSTRA_MEETINGS_POLL_MINUTES` to `packages/domain/src/settings.ts` and `docs/configuration.md`, registered `meeting.*` audit actions on existing `AuditEntityKind`s (`packages/domain/src/audit/actions.ts`), added `MeetingNoteId`/`MeetingSourceId` to `EntityId` (`packages/domain/src/ports.ts`), and updated `context/domain-model.md`. Verified with `@ostra/domain` typecheck, lint (`--max-warnings 0`), `@ostra/api` typecheck, `@ostra/core` typecheck, and 8 test files (45 tests: `src/meetings/{parse,attendance,ticket-matcher,format,refine,audit}.test.ts`, `src/settings.test.ts`, `src/settings-docs-reference.test.ts`). Left uncommitted for lead commit/push.
