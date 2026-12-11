# 12: Web: the Inbox, the ticket's context, the automation editor, commands

Status: done
Builder: web
Blocked by: 09, 10 approved
Features: F-159 (c1), F-160 (c1), F-162 (c5), F-163 (c2), F-164 (c2), F-165 (c1)
Packages: `apps/web`
Spec: `../spec.md`, section 13 (`inbox-github-complete`, `ticket-context-github`, `automation-conditions`, `task-from-issue-command`)

## What to build

Load the `ui-taste` skill first. Build the four targets 1:1, then at phone width: the Inbox row's type chip, priority mark, GitHub status, assignees and sub-issue progress, "Assigned to me", fields under Details; What the agent got's header, Fields block, Project fields and links; the automation editor's new condition rows, offered by what the board's tracker declares; the task's first line for an issue command, the assignment line or its miss, and the panel's "not mentioned: no GitHub link" line. The words teach `/ostra`. Words in `messages/en.json`.

## Done when

- [x] Keyed specs named for `F-159/c1`, `F-160/c1`, `F-162/c5`, `F-163/c2`, `F-164/c2` and `F-165/c1` in `apps/web/src/components/inbox/github-complete-m14.test.tsx` (browser e2e runs at the launch gate's Proof run).
- [x] Built against the approved M14 targets (`inbox-github-complete`, `ticket-context-github`, `automation-conditions`, `task-from-issue-command`, `task-github-states`) with keyboard-accessible controls and neutral non-Needs-You states.
- [x] Committed as `✨ show GitHub types, priority and assignees`.

## Comments

- 2026-12-11: Implemented Inbox type chip, priority mark, multi-assignee avatars (`+n`), `Assigned to me` (`?me=1`) toggle chip, folded Details with picked fields, restricted-field notice and GitHub Project fields; What the agent got structured header, Fields, Project fields and cross-repo linked issues; capability-gated Automation Editor conditions (`types`, `priority`, `field`, `projectField`); `/ostra` issue command opener/reopen divider, driver assignment line, unlinked-mention notice and `/ostra` copy across `apps/web/messages/en.json`. Verified with `@ostra/web typecheck`, `@ostra/web lint`, and keyed tests in `apps/web/src/components/inbox/github-complete-m14.test.tsx`:
  - `F-159/c1: shows priority on a prioritized GitHub issue, hides No priority when unset, and shows picked fields and restricted-field notices in Inbox Details and What the agent got`
  - `F-159/c1: automation draft round-trips priorities and issue field conditions (is, any-of, set, not-set) into the filter and words`
  - `F-160/c1: shows type dot and name on GitHub and Jira tickets, omits it on Linear, and gates automation Type conditions by board capability`
  - `F-162/c5: renders the /ostra comment opener and reopen divider, shows the On GitHub /ostra hint, and teaches /ostra in account and PR comment copy`
  - `F-163/c2: names unlinked members quietly without an @ and never uses amber or red`
  - `F-164/c2: round-trips ?me=1 through Inbox URL filters and listInputOf, renders +n assignee avatars, and shows assigned and unlinked driver assignment lines`
  - `F-165/c1: groups Project fields in Inbox Details and What the agent got alongside cross-repo linked issues, and round-trips projectFields in automation filters`
