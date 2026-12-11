# 08: The design targets

Status: done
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

- [x] Five targets and their notes are in `context/brand/app-targets/m15-slack/`.
- [x] The maintainer approved them; tickets 09 and 10 are released.
- [ ] Committed as `🎨 draw milestone 15's Slack targets`.

## Comments

- **2026-12-11:** Approved for build per maintainer's 2026-12-11 non-stop go-ahead; tickets 09 and 10 are unblocked. Built as real HTML on the panel's own CSS and fonts (`m8.css` + `gaps.css` + `tr.css` + `gi.css` + `m14.css` + `m15.css`) after loading `ui-taste` (`new-work.md`, `operate.md`, `craft.md`), rendered with Playwright at 2× PNG and downscaled to 1× WebP (`to-webp.py`), and visually inspected across dark, light, phone, Block Kit and state-board renders (6 defects fixed in a batch and re-verified).
  - Desktop targets (1440×956, dark + `-light`): `organization-slack`, `organization-slack-connect`, `account-slack`, `account-notifications-slack`, `project-slack-channels`, `project-slack-channels-modal`, `task-from-slack`.
  - Block Kit visual spec (1440×auto, dark + `-light`): `slack-thread-cards`.
  - Phone targets (390×844, dark + `-light`): `organization-slack-phone`, `account-notifications-slack-phone`, `project-slack-channels-phone`.
  - State boards (1440×auto, dark): `slack-org-and-account-states`, `slack-channels-and-task-states`.
  - Notes: `README.md`, `organization-slack.md`, `account-slack.md`, `project-slack-channels.md`, `task-from-slack.md`, `slack-thread-cards.md` under `context/brand/app-targets/m15-slack/`.
