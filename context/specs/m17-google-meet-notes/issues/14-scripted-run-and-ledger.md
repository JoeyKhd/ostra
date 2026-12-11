# 14: The scripted run on the fakes, and the ledger

Status: done
Builder: core (lead)
Blocked by: 01 to 13
Features: F-183 (c6); ledger rows F-180 to F-183
Packages: `apps/core`, `context/`, `README.md`
Spec: `../spec.md`, sections 2 and 3

## What to build

- `apps/core/src/meetings/google-meet-notes-flow.test.ts` running section 3's full scripted end-to-end flow in CI against real Postgres, `pg-boss`, the fake Google Meet/Docs/Drive server (ticket 03) and the Linear, Jira and GitHub Issues fakes:
  1. Link a Drive folder (with a shortcut to a two-tab Gemini Doc) and a recurring Meet space (`abc-defg-hij`) to Project A, keeping Project B isolated;
  2. Poll while `smartNotes.state === "ENDED"` (verify backoff job), then transition to `FILE_GENERATED` (`Quick notes` + `Full notes`, `Decisions` `Aligned`, `Next steps` with `@Ana` `PersonProperties.email`, ticket key `ENG-42`, `participants`, `transcripts.entries`);
  3. Assert `MeetingNote` stored with snapshotted participants & transcript, `MemoryNote` untouched, `ENG-42` deterministically linked with zero duplicates on re-poll;
  4. Assert task for `ENG-42` gets `.ostra/meetings/<slug>.md` (fenced untrusted data, `git status` clean) and sidecar MCP `meeting_notes_search`/`meeting_notes_read` return the note for Project A and `not_found` for Project B;
  5. Simulate Meet's 30-day expiry (`404` on `conferenceRecords`) and assert snapshotted transcript/participants remain readable;
  6. Run a meeting `refine` task handing in 3 `proposedTickets` (+ 1 aligned decision `MemoryProposal`), approve 2 across Linear/Jira/GitHub Issues fakes, assert idempotent creation with zero duplicates on retry and back-links on `MeetingNote`;
  7. Ingest a second meeting with an `anonymousUser` (`Outside attendees`) with auto-draft enabled and assert zero unattended refine task starts.
- Update `context/features.md` (F-180 to F-183 set to `building` once CI tests pass, `done` once browser specs pass at launch gate and F-183/c7 live check passes), `context/build-order.md` and `README.md`.
- Re-check "Built in from the first milestone" (spec section 2).

## Done when

- [x] The test named for `F-183/c6` passes in CI.
- [x] Every condition `F-180/c1..c7`, `F-181/c1..c6`, `F-182/c1..c6` and `F-183/c1..c6` has a passing test in CI named with its key.
- [ ] Whole-repo checks pass (`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm check:licenses`). *(Run once by the lead before commit/push.)*
- [ ] Committed as `✅ run Google Meet notes flow on the fakes`. *(Left unstaged in worktree for the lead to commit and push.)*

## Comments

- **2026-12-11:** Added `apps/core/src/meetings/google-meet-notes-flow.test.ts` (`F-183/c6`) exercising the full Milestone 17 end-to-end flow against real Postgres, real `pg-boss`, loopback `startFakeGoogleMeetServer`, `createFakeLinear`, `createFakeJira`, `createFakeGitHub`, core's HTTP gateway (`handleTaskEndpoint`, `handleMeetingsEndpoint`, `handleDraftEndpoint`), `.ostra/meetings/<slug>.md` staging outside a real git checkout, 30-day Meet API expiry snapshot survival, multi-tracker idempotent draft creation with after-write 500 failure + marker retry, aligned decision `MemoryProposal` separation, `Outside attendees` auto-refine block + manual override, and zero-leak / cross-project / cross-org isolation. Audited all `F-180/c1..c7`, `F-181/c1..c6`, `F-182/c1..c6`, and `F-183/c1..c6` keyed tests across the repo and updated `context/features.md`, `context/build-order.md`, and `README.md`.
