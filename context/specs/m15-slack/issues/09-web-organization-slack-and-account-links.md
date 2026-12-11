# 09: Web: Organization › Slack, Account › Slack and the Notifications fourth column

Status: done
Builder: web
Blocked by: 07, 08 approved
Features: F-057 (c1, c2, c3, c5), F-167 (c2), F-168 (c2, c3)
Packages: `apps/web`
Spec: `../spec.md`, section 4, section 5.6 and section 13; ADR 0078

## What to build

Load the `ui-taste` skill first (`AGENTS.md`), then `context/brand/brief.md`, `context/brand/app-design.md` and the approved `organization-slack` and `account-slack` targets in `context/brand/app-targets/m15-slack/`.

- **Organization › Slack (`/organization/slack`):**
  - Add `slack` row in `apps/web/src/lib/places.ts` after `email` (org-admin gated, crumbs `Organization › Slack`).
  - Workspace list (clean single-workspace view by default, "+ Connect a workspace" for multi-workspace agencies, Q396).
  - Connect flow: Socket Mode (default) vs HTTP mode toggle; copyable app manifest (JSON/YAML) with plain-word setup steps; bot token (`xoxb-…`) + app-level token (`xapp-…`) paste form; optional HTTPS OAuth v2 connect ("Slack OAuth requires an https public address" note when on plain HTTP).
  - Connected / Reconnecting / Failed / Revoked states showing workspace name, bot user, transport, socket health, granted scopes (including optional channel-reply scopes), token renewal date, **Send me a test message**, **Check again**, **Disconnect** (with confirmation). Never show secret values.
- **Account › Slack (`/account/slack` and `/account/slack/link`):**
  - Per-workspace verified link status ("Linked as `@sam` in Acme's Slack" / "Not linked"), **Link Slack account** (generating private-URL one-time hand-off), **Unlink** (immediate revocation).
  - Signed-in confirmation page `/account/slack/link?state=…` for Slack's standardized app authentication (`user_connection` → `requestAuth`), confirming the link and showing plain-word success or expired/invalid state errors.
- **Account › Notifications (`components/account/notification-settings*.tsx`):**
  - Add the fourth **Slack** column (`notificationChannels`), off by default, panel column locked on, disabled with "Slack isn't set up" note and admin link when no active installation exists, and the member's verified link or email-matched DM status line above the grid (responsive phone cells included).
- **Copy:** English message keys under `slack.*`, `accountSlack.*`, `notificationSettings.slack*`, `shell.slack` in `messages/en.json`.
- **Verification:** component tests, browser e2e spec (`apps/web/e2e/`) against `fake-slack` run locally before push, and visual + contrast + keyboard check at 1440px and 390px in dark and light themes recorded under `## Comments`.

## Done when

- [x] Component tests and local browser e2e spec pass for `F-057/c1`, `c2`, `c3`, `c5`, `F-167/c2`, `F-168/c2`, `c3`.
- [x] Matches approved `organization-slack` and `account-slack` targets at 1440px and 390px in both themes, keyboard-navigable with passing contrast.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm check:licenses` pass for `apps/web`.
- [x] Committed as `✨ add Slack workspace and account screens`.

## Comments

- 2026-12-11: Built Organization › Slack (`/organization/slack`), Account › Slack (`/account/slack` and `/account/slack/link`), and the 4th Slack column on Account › Notifications (`/account/notifications`) following `ui-taste` (`reference/new-work.md`, `reference/operate.md`, `reference/craft.md`) and the approved targets (`organization-slack`, `organization-slack-connect`, `account-slack`, `account-notifications-slack`, `slack-org-and-account-states`, phone targets).
- Keyed component tests:
  - `apps/web/src/components/organization/slack-settings.test.tsx`: `F-057/c1`, `F-057/c2`, `F-167/c2`
  - `apps/web/src/components/account/slack-account.test.tsx`: `F-168/c2`, `F-168/c3`, `F-057/c5`
  - `apps/web/src/components/account/notification-settings.test.tsx`: `F-057/c3`, `F-057/c5`, `F-036`, `F-115`
  - `apps/web/src/components/shell/shell.test.tsx`: `F-147/c1..c6` (updated for Organization › Slack and Account › Slack routes)
