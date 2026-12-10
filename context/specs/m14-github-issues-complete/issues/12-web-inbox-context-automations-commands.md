# 12: Web: the Inbox, the ticket's context, the automation editor, commands

Status: needs-triage (waits for ticket 10's targets to be approved)
Builder: web
Blocked by: 09, 10 approved
Features: F-159 (c1), F-160 (c1), F-162 (c5), F-163 (c2), F-164 (c2), F-165 (c1)
Packages: `apps/web`
Spec: `../spec.md`, section 13 (`inbox-github-complete`, `ticket-context-github`, `automation-conditions`, `task-from-issue-command`)

## What to build

Load the `ui-taste` skill first. Build the four targets 1:1, then at phone width: the Inbox row's type chip, priority mark, GitHub status, assignees and sub-issue progress, "Assigned to me", fields under Details; What the agent got's header, Fields block, Project fields and links; the automation editor's new condition rows, offered by what the board's tracker declares; the task's first line for an issue command, the assignment line or its miss, and the panel's "not mentioned: no GitHub link" line. The words teach `/ostra`. Words in `messages/en.json`.

## Done when

- [ ] Browser specs named for `F-159/c1`, `F-160/c1`, `F-162/c5`, `F-163/c2`, `F-164/c2` and `F-165/c1`, run locally once, then at the launch gate's Proof run.
- [ ] Rendered and compared with each target; the keyboard walk and contrast check pass.
- [ ] Committed as `✨ show GitHub types, priority and assignees`.

## Comments
