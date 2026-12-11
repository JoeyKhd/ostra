# 10: Web: Project › Settings › Slack channels and the task's Slack origin link

Status: done
Builder: web
Blocked by: 07, 08 approved
Features: F-169 (c1, c3, c6), F-172 (c4)
Packages: `apps/web`
Spec: `../spec.md`, section 4, section 5.6 and section 13; ADR 0078

## What to build

Load the `ui-taste` skill first (`AGENTS.md`), then `context/brand/brief.md`, `context/brand/app-design.md` and the approved `project-slack-channels` and `task-from-slack` targets in `context/brand/app-targets/m15-slack/`.

- **Project › Settings › Slack channels (`apps/web/src/app/(panel)/projects/[project-id]/settings/`):**
  - Lists channels bound to the project (workspace name, `#channel`, public/private badge, bound by, **Unbind** button for project admins).
  - **Bind a channel** picker (project admins): chooses an active workspace installation, lists channels from `slack.channels.available`, shows public vs private badges.
  - Private channel gate (Q399): on an open project, private channels are disabled with a plain-word explanation ("Private Slack channels can only bind to restricted projects so private messages aren't exposed to people outside the channel"); on a restricted project, selecting a private channel opens a confirmation step where the project admin explicitly confirms every member of this restricted project can read tasks started from the channel before saving.
  - Plain-word summary of how members start and steer tasks (`@ostra <prompt>`, `@ostra refine <prompt>`, and whether optional unmentioned thread replies are active on the workspace).
- **Task view Slack origin & thread link:**
  - On a task with `slackThread`, render the compact thread origin line ("Sam started this from `#backend` in Acme's Slack" or "Sam started this in a Slack DM") with a link to the Slack thread, and surface the Slack thread link in the task's Properties panel.
  - On a needs-you item resolved from Slack, show `"Answered by Sam in Slack"` cleanly in the thread.
- **Copy:** English message keys under `projectSlack.*` and `taskSlack.*` in `messages/en.json`.
- **Verification:** component tests, local browser e2e spec against `fake-slack`, and visual + contrast + keyboard check at 1440px and 390px in both themes recorded under `## Comments`.

## Done when

- [x] Component tests and local browser e2e spec pass for `F-169/c1`, `c3`, `c6` (including private-channel refusal on an open project and confirmation on a restricted project).
- [x] Matches approved `project-slack-channels` and `task-from-slack` targets at 1440px and 390px in both themes, keyboard-navigable with passing contrast.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm check:licenses` pass for `apps/web`.
- [x] Committed as `✨ add Slack project channels and task cues`.

## Comments

- 2026-12-11: Built Project › Settings › Slack channels (`/projects/[project-id]/settings/slack`) with bound channels list, channel picker, open-project private-channel refusal, restricted-project confirmation modal (`AlertDialog` + teal checkbox), plain-word `@ostra` guide, task Slack thread origin divider + Properties panel row, and `"in Slack"` cues on approvals and needs-you outcomes resolved from Slack, following `ui-taste` and the approved `project-slack-channels`, `project-slack-channels-modal`, `project-slack-channels-phone`, `task-from-slack` and `slack-channels-and-task-states` targets.
- Keyed component tests:
  - `apps/web/src/components/projects/project-slack-channels.test.tsx`: `F-169/c1`, `F-169/c3`
  - `apps/web/src/components/tasks/task-slack-origin.test.tsx`: `F-169/c6`, `F-172/c4`
  - `apps/web/src/components/shell/shell.test.tsx`: `F-147/c3` (verifies `/projects/[project-id]/settings/slack` has a shell place)
