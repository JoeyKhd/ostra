# 15: The maintainer's steps and the live checks

Status: ready-for-human
Builder: maintainer
Blocked by: none
Features: F-183 (c7); live verification for F-180, F-181, F-182
Packages: none (Google Workspace settings, design targets)
Spec: `../spec.md`, sections 3 and 11

## What to build

| What | Needed for | Notes |
|---|---|---|
| Approve the design targets in `context/brand/app-targets/m17-google-meet-notes/` | Tickets 11 and 12 | Drawn by ticket 10 |
| Answer Q409 to Q414, or let the defaults stand | The spec builds the defaults | `context/open-questions.md` |
| On the test Google Workspace `Internal` OAuth app (from Milestone 16): enable `meet.googleapis.com` (and optionally `calendar-json.googleapis.com`) and authorize `meetings.space.readonly` alongside `documents.readonly` and `drive.readonly` | Live checks | `Internal` Workspace OAuth app requires zero Google verification or CASA assessment (`research/google-meet-meeting-notes.md` §4) |
| Run one short test Google Meet call in the test Workspace with Gemini `"Take notes for me"` (or standard Meet Transcripts if on Enterprise Starter) mentioning a test ticket key and an action item tagged with `@Person` | F-183/c7 live check | Confirm the resulting Doc lands in the project's linked Drive folder or recurring Meet space |
| Check the unverified Workspace behaviors during milestone 7's launch-gate live demo | `research/google-meet-meeting-notes.md` §6 | Verify: (1) real two-tab `documents.get?includeTabsContent=true` extraction + `PersonProperties.email`; (2) `conferenceRecords.list` visibility for a non-organizer attendee; (3) `drive.meet.readonly` vs `drive.readonly` on user-created Drive shortcuts; (4) `smartNotes` delay from `ENDED` to `FILE_GENERATED`; (5) end-to-end ticket creation from a live meeting refine draft |

No new GCP Pub/Sub topic or billing setup is needed.

## Done when

- [ ] The targets are approved, and tickets 11 and 12 released.
- [ ] The live checks ran in milestone 7's launch-gate demo (`F-183/c7`), and their findings are recorded in `context/research/google-meet-meeting-notes.md` and `apps/docs`.

## Comments
