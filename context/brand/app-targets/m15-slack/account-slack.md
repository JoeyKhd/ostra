# Target: Account › Slack and Account › Notifications (4th column)

- **Pictures:** `account-slack.png` / `.webp` (dark, 1440×956), `account-slack-light.png` / `.webp` (light); `account-notifications-slack.png` / `.webp` (dark, 1440×956), `account-notifications-slack-light.png` / `.webp` (light); `account-notifications-slack-phone.png` / `.webp` and `-light` (390×844)
- **HTML source:** `html/account-slack.html` (default and `?view=notifications`), `html/phone.html?scene=notifications`, `html/states.html?sheet=org-account`
- **Routes:** `/account/slack`, `/account/slack/link`, `/account/notifications`
- **Features:** F-057 (c3, c5), F-168 (c2, c3)
- **Ticket:** 09

## What it shows

1. **Account › Slack (`account-slack`):**
   - Per-workspace hairline rows listing each active organization workspace: `Acme's Slack` (`Linked as @sam · U04SAM12 · 11 Dec` + **Unlink** ghost button) and `Globex Client Slack` (`Not linked · DMs still match sam@acme.dev` + **Link Slack account** button).
   - Private-URL one-time hand-off box (`Finish linking Globex Client Slack`, countdown `Expires in 09:42`, copyable `link 7f3a-92c1-4d8e` code to DM `@ostra` when Slack cannot open the panel directly).
   - Shield footnote explaining that a verified link is required for every inbound Slack action and unlinking stops actions immediately.
   - Right properties panel: `You`, `Your Slack access`, and `Notification DMs` summary.
2. **Account › Notifications (`account-notifications-slack`):**
   - Four-column Moments grid: `Panel` (locked checked at 38% opacity), `Ticket`, `Email`, and **`Slack`** (teal checkboxes, off by default; `Approvals` and `Questions` toggled on as an unsaved edit enabling `Save choices`).
   - Quiet status bar above the grid showing the member's verified link and confirmed-email DM fallback per workspace.
   - Right properties panel: `Your address`, `Channels` (with `Slack · On · 2 workspaces`), `What a Slack DM carries` (plain text, no unfurls, edited in place, ADR 0050 metadata-only rule), and `Last change`.

## States covered

- Signed-in `/account/slack/link?state=…` confirmation card (`Link your Slack account?` showing Slack workspace/user paired with ostra account + **Confirm link** / **Cancel**) and expired/replayed state error (`slack-org-and-account-states.png`).
- Account › Notifications when Slack isn't connected (`Slack off` disabled column + neutral notice `Slack isn't set up.` + admin link `Set up Slack`).
- Member match lines: verified link, confirmed-email fallback only, and `no-slack-account` skip.
- Phone layout with 4 labelled checkboxes (`Panel`, `Ticket`, `Email`, `Slack`) per moment block (`account-notifications-slack-phone.png`).

## Words

- `Link your Slack user so you can start tasks, steer threads, and answer needs-you cards from Slack. Only you see this page.`
- `Linked as @sam` · `Unlink` · `Link Slack account`
- `Finish linking Globex Client Slack` · `Expires in 09:42`
- `Link your Slack account?` · `Confirm link`
- `This link expired or was already used. Link requests expire after 10 minutes.`
- `Slack DMs are ready.` · `Slack is off by default until you turn it on`
- `Slack isn't set up. Your Slack choices stay off until an admin connects a workspace. Set up Slack`
- `A notification DM carries only the task's title, key, moment, one line and a panel link — never ticket bodies, diffs, logs or raw commands.`
