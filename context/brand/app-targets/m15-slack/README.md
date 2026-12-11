# Targets for Talking to ostra in Slack

Design targets for milestone 15: two-way Slack integration — connecting one or more Slack workspaces over Socket Mode (default, works behind NAT or on `localhost`) or HTTP mode, verified per-member Slack links (standardized app authentication plus private-URL hand-off), the fourth **Slack** column on Account › Notifications (F-057 moved into v1), binding public and private project channels with restricted-project confirmation, tasks started and steered from Slack threads, and the Slack-side Block Kit status, needs-you, picker and Connect cards. They draw ADR 0078 (`../../../decisions/0078-talking-to-ostra-in-slack.md`), F-057 and F-167 to F-172 (`../../../features.md`), the spec's section 13 (`../../../specs/m15-slack/spec.md`) and tickets 08, 09 and 10, and the defaults of Q395–Q401.

**Status: approved for build** (per maintainer's 2026-12-11 non-stop go-ahead). Every screen is written for product people first (`../../brief.md`, "Audience" and "Voice"): plain words on the surface (`Connected over Socket Mode`, `Link your Slack account`, `Channels ostra watches`), manifest YAML/JSON, raw scopes and token internals behind folded **Details** or a clean copy drawer, teal active checkboxes (`#6FB8AA`), no amber except real **Needs you**, and clear plain-word explanations when private channels require a restricted project.

**Milestone 15's web tickets (09 and 10) start by loading `ui-taste` and end with a side-by-side screenshot comparison against these targets.**

## How they're made

As milestones 11, 13 and 14 (`../m14-github-issues-complete/README.md`): real HTML on the panel's own CSS and fonts, rendered by Playwright, not image-model mockups (`../../app-design.md`, rule 5).

- **`ui-taste` was loaded first**, and its `reference/new-work.md`, `reference/operate.md` and `reference/craft.md` playbooks were followed: work from the product (milestone 3's `email-settings`, `notification-settings` and `account`, milestone 8's double-sidebar shell, milestone 10's compact thread, milestone 11's `trackers`, and milestone 14's `task-from-issue-command`), render all viewports in dark and light themes, inspect every rendered PNG visually, batch fixes, re-render and re-inspect.
- **No outside references.** No Uizze MCP, no image model and no Higgsfield credits were used.
- **Loaded, not copied:** each page loads `../../m8/html/m8.css` (tokens for both themes, IBM Plex Sans/Mono, Manrope, double-sidebar shell), `../../m10-gaps/html/gaps.css`, `../../m11-trackers/html/tr.css` and `tr.js`, `../../m13-github-issues/html/gi.css` and `gi.js`, `../../m14-github-issues-complete/html/m14.css` and `m14.js`, and for task screens `../../m9/html/m9.css`, `../../m10-thread/html/m10.css` and `../../task-review-simpler/html/rb.css`. Icons are Lucide 0.460.
- **This set's parts:** `html/m15.css` (tokens only, plus Slack's 4-colour octothorpe SVG), `html/m15.js` (marks, nav helpers and demo fixtures), and entrypoints `org-slack.html`, `account-slack.html`, `project-slack.html`, `task-slack.html`, `slack-cards.html`, `phone.html` and `states.html`.
- **The render:** Playwright's Chromium (`playwright@1.65.1` from `node_modules`), one browser at a time, closed cleanly at the end, at 2× to `<name>.png`; `html/to-webp.py` writes `<name>.webp` at 1× CSS pixels.

  ```
  node html/render.mjs <path to playwright/index.mjs> [name ...]
  python -I html/to-webp.py [name ...]
  ```

- **The `ui-taste` visual inspection pass** inspected the dark desktop targets, light targets, Block Kit card boards, phone targets and both state boards, and fixed in a batch before re-rendering and re-inspecting:
  - `slack-thread-cards` `.bk-who .app` badge colliding with `m8.css`'s `.app { width: 1440px; height: 956px; }` shell rule, pushing timestamps off-screen (renamed to `.bk-app`, `.bk-ts`, `.bk-ed`, and tinted Card 4's check icon `--green`).
  - `organization-slack` Workspaces table `Used by` column (`128px`) overflowing `"2 channels · 4 linked"` into the green dot of `Connected` (widened `Used by` to `166px` and balanced column widths).
  - `organization-slack-connect` manifest `<pre>` clipping long `bot:` scope lines on the right and pushing the **Save and connect** / **Connect with OAuth v2** rows below the 956px fold (wrapped the `bot:` array onto two clean lines and tightened step vertical rhythm so every control sits inside 1440×956).
  - `task-from-slack` Properties panel `Slack thread` row clipping `#backend in Acme's Slack ↗` on the right edge (added `.prop.sl-thr` clean wrapping so the workspace name and `↗` arrow sit unclipped).
  - `project-slack-channels-modal` leaving the channel picker dropdown open behind the confirmation modal (closed the picker and showed `#sec-reviews` in the trigger behind the scrim).
  - `slack-org-and-account-states` Notifications-off notice wrapping `Set up Slack` awkwardly (tightened notice phrasing and spaced `Slack off` header).
- **All data is demo data:** Acme Corp, workspaces `Acme's Slack` (`T04ACME88`) and `Globex Client Slack` (`T09GLBX42`), project `calculator` (restricted, 5 members), open project `web-storefront`, members Alex Kim, Sam Rivera (`@sam`), Priya Shah and Jordan. Today is Friday 11 December 2026.

## Screens

| # | Screen | Targets | Note | What it shows |
|---|---|---|---|---|
| 1 | **Organization › Slack** | `organization-slack`, `-light`; `organization-slack-connect`, `-light` | [organization-slack.md](organization-slack.md) | Connected workspaces table (multi-workspace Q396), Socket Mode health, bot & agent-session status, test DM result, folded Details (scopes/manifest), Disconnect; plus Connect flow (Socket Mode default vs HTTP mode, copyable YAML/JSON manifest, bot + app-level token paste with read-back, OAuth v2 alternative) |
| 2 | **Account › Slack & Notifications** | `account-slack`, `-light`; `account-notifications-slack`, `-light` | [account-slack.md](account-slack.md) | Per-workspace verified Slack links, Unlink, private-URL one-time hand-off code (`link 7f3a-92c1-4d8e`), plus the fourth **Slack** column on Account › Notifications (off by default, panel locked on, linked/email-matched status line, ADR 0050 metadata-only DM summary) |
| 3 | **Project › Settings › Slack channels** | `project-slack-channels`, `-light`; `project-slack-channels-modal`, `-light` | [project-slack-channels.md](project-slack-channels.md) | Bound public and private channels list, Bind a channel workspace + channel picker, restricted-project confirmation modal for private channels, plain-word `@ostra` / `@ostra refine` / thread-reply guide |
| 4 | **Task from Slack** | `task-from-slack`, `-light` | [task-from-slack.md](task-from-slack.md) | Compact thread Slack origin divider (`Sam Rivera started this from #backend in Acme's Slack ↗`), Slack message & steering bubbles, quiet resolved needs-you block (`Answered by Sam Rivera in Slack`), live agent step, Properties `Slack thread` link and `In Slack` status summary |
| 5 | **Slack Block Kit cards** | `slack-thread-cards`, `-light` | [slack-thread-cards.md](slack-thread-cards.md) | Visual spec for Slack-side Block Kit surfaces: single milestone-edited status card (`Working`, `Needs you`, `PR opened`, `Merged` + agent session Stop), needs-you approval & question cards + Answer modal (`views.open`), edited answered state (thread card + F-057 metadata-only DM), DM project picker, one-time Connect prompt |
| – | **Org & Account states** | `slack-org-and-account-states` | — | Empty state, 5 workspace health states (`Connected`, `Reconnecting`, `HTTP mode`, `Failed`, `Revoked`), HTTP mode URLs & plain-HTTP OAuth note, free-workspace `feature_disabled` fallback, `/account/slack/link` confirm card & expired error, Notifications when Slack is off, member match lines |
| – | **Channels & Task states** | `slack-channels-and-task-states` | — | Open-project private-channel refusal in picker, no workspace connected, optional history scopes off (`@ostra` required), DM-started task, thread reopen, Slack native Stop button (`agent_session_stopped`), Slack Connect outsider silently ignored & audited |
| – | **On a phone** | `organization-slack-phone`, `-light`; `account-notifications-slack-phone`, `-light`; `project-slack-channels-phone`, `-light` | — | 390×844: stacked workspace cards & actions, Notifications 4 labelled checkboxes (`Panel`, `Ticket`, `Email`, `Slack`) per moment block, bound channels & full-width Bind a channel stack |

## The copy

Words the pictures carry, for tickets 09 and 10's message keys (`slack.*`, `accountSlack.*`, `notificationSettings.slack*`, `shell.slack`, `projectSlack.*`, `taskSlack.*`):

- **Organization › Slack:** `Connect a workspace`; `Connected over Socket Mode`; `Send me a test message`; `Check again`; `Sent a test DM to @alex at 14:12.`; `Choose how Slack reaches ostra`; `Socket Mode` (`Recommended` · `Outbound WebSocket from ostra. Works behind a firewall or on localhost.`); `HTTP mode` (`Signed HTTPS webhooks to your public ostra address.`); `Create your Slack app from this manifest`; `Paste the two tokens from Slack`; `Save and connect`; `Connect with OAuth v2`; `Slack OAuth v2 requires an https:// public address. Use Socket Mode with pasted tokens instead.`; `Status card mode only. Slack reported feature_disabled for agent session status…`
- **Account › Slack & Notifications:** `Link your Slack user so you can start tasks, steer threads, and answer needs-you cards from Slack.`; `Linked as @sam`; `Link Slack account`; `Finish linking Globex Client Slack`; `Link your Slack account?` / `Confirm link`; `This link expired or was already used.`; `Slack DMs are ready.`; `Slack isn't set up. Your Slack choices stay off until an admin connects a workspace. Set up Slack`; `Slack is off by default until you turn it on`; `A notification DM carries only the task's title, key, moment, one line and a panel link — never ticket bodies, diffs, logs or raw commands.`
- **Project › Settings › Slack channels:** `Channels ostra watches for calculator.`; `Bound channels`; `Bind a channel`; `Bind private channel #sec-reviews?`; `I confirm that all 5 members of calculator may read tasks started from #sec-reviews.`; `Private Slack channels can only bind to restricted projects so private messages aren't exposed to people outside the channel.`; `Unmentioned thread replies are active on Acme's Slack — members don't need to repeat @ostra inside a task thread.`
- **Task from Slack:** `Sam Rivera started this from #backend in Acme's Slack ↗`; `Sam Rivera started this in a Slack DM ↗`; `Approval · Answered by Sam Rivera in Slack`; `Sam Rivera reopened this task from #backend in Acme's Slack ↗`; `Sam Rivera stopped this task from Slack`; `Replies in Slack's #backend thread also reach OpenCode.`

## Rules

Earlier milestones' rules hold (`../m1/README.md` to `../m14-github-issues-complete/README.md`): the spec wins on copy, states and behaviour; these HTML targets win on size, spacing and contrast. And for this set:

- **Product people first.** Plain words on the surface; manifest YAML/JSON, raw scopes, App IDs and token refs behind **Details** or a copy drawer.
- **No amber except real Needs you.** Reconnecting sockets, unlinked accounts, private-channel notices and free-workspace fallbacks stay neutral grey; red marks only Failed workspaces, Disconnect, Deny buttons, and expired-link errors.
- **Teal switches & checkboxes (`#6FB8AA`).** Active notification checkboxes and confirmation checkboxes use `--teal` with `--on-primary` contrast.
- **Never show secret values.** Bot tokens, app-level tokens, refresh tokens and signing secrets are masked on entry and shown only as stored references afterwards.

## Files

- **Pictures:** 7 desktop targets × 2 themes (`2880×1912` `.png`, `1440×956` `.webp`), 1 Block Kit visual spec board × 2 themes (`2880×auto` `.png`, `1440×auto` `.webp`), 3 phone targets × 2 themes (`780×1688` `.png`, `390×844` `.webp`), and 2 dark state boards (`2880×auto` `.png`, `1440×auto` `.webp`) — 24 `.png` and 24 `.webp` files total.
- **Notes:** 5 per-target `.md` notes beside this `README.md`.
- **Sources** in `html/`: `org-slack.html`, `account-slack.html`, `project-slack.html`, `task-slack.html`, `slack-cards.html`, `phone.html`, `states.html`, `m15.css`, `m15.js`, `render.mjs`, `to-webp.py`.
