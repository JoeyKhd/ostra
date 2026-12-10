# 07: API: Slack installations, links, project channels, callbacks and task Slack metadata

Status: ready-for-agent
Builder: api
Blocked by: 03, 04
Features: F-057 (c1, c2, c8), F-167 (c2), F-168 (c2, c3, c6), F-169 (c1, c3, c6), F-172 (c4)
Packages: `packages/api`, `apps/web` (`src/app/api/slack/oauth/callback/route.ts`)
Spec: `../spec.md`, section 5.6; ADR 0078

## What to build

- **`packages/api/src/services/slack-connect.ts`:** implements `SlackConnectKit` on `adapter-slack`'s exported Web API calls (wired in `runtime.ts`), keeping the license boundary clean.
- **`packages/api/src/routers/slack.ts`** (mounted in `app-router.ts`):
  - `installations.list` (member: workspace summaries; org admin: transport, scopes, socket health, token expiry, clientId, whether secrets are set — never secret values);
  - `installations.manifest` (org admin: returns JSON + YAML manifest for Socket Mode or HTTP mode built from `OSTRA_PUBLIC_URL`);
  - `installations.connectSocketMode` (org admin), `installations.startOAuth` (org admin), `installations.completeOAuth` (callback caller; state hash proves the session), `installations.check` (org admin), `installations.sendTestDm` (org admin: sends one metadata-only test DM to their own linked/email-matched Slack user), `installations.disconnect` (org admin);
  - `links.listMine` (member: verified link and DM email-match status per active workspace), `links.createHandOff` (member: private-URL link hand-off), `links.confirm` (member: completes `/account/slack/link?state=…`), `links.unlink` (member);
  - `channels.available` (project admin: lists channels from `conversations.list` for a chosen active installation with `isPrivate` and binding status), `channels.list` (project member), `channels.bind` (project admin: refuses private channel on open project, enforces `confirmPrivateAccess` on restricted project; Q399), `channels.unbind` (project admin).
- **`packages/api/src/routers/notifications.ts`:** widen `notifications.preferences.get/.save` to the domain's 4-channel `notificationChannels` list, returning `slackOn` and the member's Slack link/email status per workspace.
- **Task detail payloads (`tasks.ts` / `task-m3.ts`):** include `slackThread: { workspaceName, channelName, originKind, threadUrl } | null` when the task has a `SlackTaskThread`, and surface `"in Slack"` resolution source on answered needs-you items.
- **OAuth callback route (`apps/web/src/app/api/slack/oauth/callback/route.ts`):** handles `code`, `state` or `error` (`access_denied`), calls `slack.installations.completeOAuth`, and redirects to `/organization/slack` with plain-word status (never leaking codes, states or tokens).
- **Isolation & permissions:** verify org-admin vs project-admin vs member gating in `every-write.test.ts` and cross-org invisibility in `slack.test.ts` and `every-record.test.ts`.

## Done when

- [ ] Keyed API tests pass for `F-057/c1`, `c2`, `c8`, `F-167/c2`, `F-168/c2`, `c3`, `c6`, `F-169/c1`, `c3`, `c6` (including multi-workspace install, private-channel gate, link confirm/unlink, and cross-org isolation).
- [ ] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [ ] Committed as `✨ add Slack tRPC router, connect kit and OAuth callback`.

## Comments
