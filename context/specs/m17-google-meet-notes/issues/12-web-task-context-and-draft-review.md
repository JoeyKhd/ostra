# 12: Web: task/ticket meeting picker, "What the agent got" and meeting refine draft review

Status: done
Builder: web
Blocked by: 09, 10 approved
Features: F-182 (c2, c3), F-183 (c4)
Packages: `apps/web`
Spec: `../spec.md`, section 13; approved targets in `context/brand/app-targets/m17-google-meet-notes/`

## What to build

Build the task-context and refine-review screens to the approved targets (`task-meeting-context`, `meeting-refine-draft-review`), loading the `ui-taste` skill first (`AGENTS.md`):

- **Task & Ticket meeting picker (`task-meeting-context`):**
  - Allow attaching/detaching project `MeetingNote`s from New task, Task properties sidebar and Ticket view (never showing notes from other projects).
  - Update "What the agent got" (`apps/web/src/components/tasks/attachments/ticket-context-message.tsx`) to display attached `.ostra/meetings/<slug>.md` notes with title, date, source kind and `Outside attendees` badge.
- **Meeting refine draft review (`meeting-refine-draft-review`):**
  - For a `refine` task with `source === "meeting_note"` and `proposedTickets` in `needs you`:
    - Header linking back to the source `MeetingNote`, showing an `Outside attendees` caution banner when flagged.
    - Editable card per proposed ticket: checkbox (checked by default; member unchecks non-engineering items), inline title, description, acceptance criteria, edge cases, open questions, verbatim `sourceActionItem` quote, board picker across the project's attached Linear, Jira and GitHub Issues boards, optional priority and ticket type (shown only when the chosen board's tracker declares them, ADR 0077), and assignee selector pre-matched from `suggestedAssigneeEmail`.
    - On reopened refine tasks, already-created items display their created ticket key/link and locked "Created" state so they are never created twice.
    - **Create selected tickets** action calling `refine.applyMeetingDraft`, showing per-item progress/links and clean error retry if a tracker call fails.
- All copy in `en.json` message files; dark-first, responsive, keyboard accessible and WCAG AA compliant.

## Done when

- [x] Component tests prove: attaching a meeting note to a task/ticket/new task and seeing `.ostra/meetings/<slug>.md` with `Outside attendees` badge in "What the agent got" (`F-182/c2`, `F-182/c3`); reviewing a multi-ticket draft, unchecking an item, editing title/board/type/priority/assignee across Linear/Jira/GitHub Issues, clicking **Create selected tickets**, partial-failure retry, and already-created lock on reload (`F-183/c4`).
- [x] Package typecheck, lint and targeted tests pass.
- [x] Committed as `✨ add task meeting notes and draft review`.

## Comments

- Implemented `LinkedMeetingNotesSection` inside "What the agent got" (`ticket-context-message.tsx`), `TaskMeetingNotesGroup` in Task properties sidebar (`task-properties.tsx` / `task-view.tsx`), `TicketMeetingNotesSection` in Inbox ticket sidebar (`inbox-view.tsx`), `NewTaskMeetingPicker` on `/tasks/new` (`new-task-view.tsx`), and `MeetingRefineDraftView` + `MeetingRefineProperties` for meeting-sourced refine tasks (`task-view.tsx` / `task-heading.ts`).
- Keyed tests: `apps/web/src/components/tasks/draft/meeting-refine-ticket12.test.tsx` (`F-182/c2`, `F-182/c3`, `F-183/c4`), plus regression runs on `ticket-context.test.tsx`, `linked-docs.test.tsx`, `task-heading.test.tsx`, and `task-properties.test.tsx`.
