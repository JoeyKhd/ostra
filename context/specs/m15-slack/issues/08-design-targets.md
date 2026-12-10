# 08: The design targets

Status: ready-for-agent
Builder: design
Blocked by: none
Features: F-057, F-167, F-168, F-169, F-170, F-172 (their screens and Slack cards)
Packages: `context/brand/app-targets/m15-slack/`
Spec: `../spec.md`, section 13

## What to build

Load the `ui-taste` skill first, every time (`AGENTS.md`). Then read `context/brand/brief.md`, `context/brand/app-design.md`, and the approved targets for m3 (`email-settings`, `notification-settings`, `account`), m10 (compact thread), m11 (`trackers`) and m14 (`task-from-issue-command`), and draw section 13's five targets image first, in the panel's graphite theme, each with its `.md` (what it shows, the states it covers, its words) and its prompt:

1. `organization-slack` (connected workspaces list, Socket Mode default vs HTTP mode, copyable manifest, paste bot + app-level token form & OAuth v2 option, socket health states, scopes & renewal, test DM, disconnect)
2. `account-slack` (Account › Slack per-workspace link/unlink + private-URL hand-off + `/account/slack/link` confirm card, plus the fourth Slack column on Account › Notifications)
3. `project-slack-channels` (Project › Settings › Slack channels bound list, channel picker, private-channel restricted-project confirmation modal and open-project refusal explanation)
4. `task-from-slack` (compact thread Slack origin line, Properties Slack thread link, and "Answered by Sam in Slack" needs-you resolution note)
5. `slack-thread-cards` (Block Kit visual spec for the milestone status card, needs-you approval/question cards, edited answered state, DM project picker, and Connect prompt)

Write for a product person first: plain words on the surface, manifest/scopes/tokens behind Details or a clean copy drawer, calm density matching the panel. Show the targets to the maintainer as image links in the repo, never as an artifact page.

## Done when

- [ ] Five targets and their notes are in `context/brand/app-targets/m15-slack/`.
- [ ] The maintainer approved them; tickets 09 and 10 are released.
- [ ] Committed as `🎨 draw milestone 15's Slack targets`.

## Comments
