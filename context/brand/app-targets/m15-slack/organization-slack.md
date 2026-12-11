# Target: Organization › Slack

- **Pictures:** `organization-slack.png` / `.webp` (dark, 1440×956), `organization-slack-light.png` / `.webp` (light); `organization-slack-connect.png` / `.webp` (dark, 1440×956), `organization-slack-connect-light.png` / `.webp` (light); `organization-slack-phone.png` / `.webp` and `-light` (390×844)
- **HTML source:** `html/org-slack.html` (default and `?view=connect`), `html/phone.html?scene=org`, `html/states.html?sheet=org-account`
- **Route:** `/organization/slack` (sidebar row after `Email`, org-admin gated)
- **Features:** F-057 (c1, c2), F-167 (c1, c2, c3, c4)
- **Ticket:** 09

## What it shows

1. **Connected workspaces (`organization-slack`):**
   - Top bar `Organization › Slack` with primary `+ Connect a workspace` button (supporting one installation per `(organization, Slack workspace)`, Q396).
   - Workspaces table listing workspace name, Team ID & bot user, transport (`Socket Mode` / `HTTP mode`), usage (`2 channels · 4 linked`), and live status (`Connected`, `Reconnecting`).
   - Selected workspace detail rows: Socket Mode connection health (`2 of 2 sockets open`, last event), bot user & agent-session status (`Active — Stop button`), optional unmentioned thread replies status, and secret-store token renewal cadence.
   - Inline actions: **Send me a test message** (showing green inline confirmation `Sent a test DM to @alex at 14:12.`), **Check again**, folded **Details** row (App ID, scopes, Socket Mode cap, quick `Copy manifest`), and **Disconnect** row (closes sockets, deletes all secrets from the secret store, keeps task history).
   - Right properties panel: Workspace summary, Connection metadata, Bound channels across projects, Granted scopes (`core`, `sessions`, `optional`), and Secret-store assurance.
2. **Connect a workspace (`organization-slack-connect`):**
   - Step 1: Transport radio cards — **Socket Mode** (`Recommended`, default, works behind NAT or on `localhost`) vs **HTTP mode** (signed HTTPS webhooks).
   - Step 2: Copyable app manifest drawer with YAML/JSON toggle, `Copy` / `Copied` button, and link to `api.slack.com/apps`.
   - Step 3: Paste **Bot token** (`xoxb-…`) and **App-level token** (`xapp-…`, `connections:write`) inputs, live `What ostra read back` verification box, **Save and connect** / **Check again**, and optional **Connect with OAuth v2** alternative for public HTTPS installs.

## States covered

- Connected, Reconnecting, HTTP mode, Failed (refresh token refused), Revoked (`slack-org-and-account-states.png`).
- Empty state (fresh install, zero WebSockets opened).
- HTTP mode Events/Interactivity URLs, signing secret input, and plain-HTTP OAuth v2 note.
- Free-workspace `feature_disabled` automatic fallback to status card mode.
- Phone stacked layout (`organization-slack-phone.png`).

## Words

- `Connected over Socket Mode` · `2 of 2 sockets open`
- `Send me a test message` · `Check again` · `Sent a test DM to @alex at 14:12.`
- `Closes sockets for Acme's Slack, removes its bot and app-level tokens from the secret store, and stops DMs. Tasks and history stay.`
- `Choose how Slack reaches ostra` · `Socket Mode` (`Recommended`) · `HTTP mode`
- `Create your Slack app from this manifest` · `Paste the two tokens from Slack` · `Save and connect` · `Connect with OAuth v2`
- `Slack OAuth v2 requires an https:// public address. Use Socket Mode with pasted tokens instead.`
