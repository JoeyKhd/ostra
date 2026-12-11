# 06: Core: Slack conversations, milestone status cards, agent sessions, buttons/modals and F-057 DMs

Status: done
Builder: core
Blocked by: 03, 04, 05
Features: F-057 (c2..c7), F-168 (c1, c2, c4, c5), F-169 (c2, c4, c5, c6), F-170 (c1..c6), F-171 (c1, c2, c3, c5), F-172 (c1..c5)
Packages: `apps/core`
Spec: `../spec.md`, section 5.5; ADR 0078

## What to build

- **Conversations worker (`apps/core/src/slack/conversations.ts`):**
  - Processes `slack.inbound` jobs for `app_mention`, `message.im`, matching `message.channels`/`message.groups`, `user_connection`, and `agent_session_stopped`.
  - Runs `resolveSlackActor` (ignoring bots and Slack Connect outsiders with `slack.ignored-external` audit count only; sending at most one ephemeral/per-thread Connect prompt to an unlinked workspace member).
  - On `user_connection`: creates a single-use `SlackLinkState` and calls `slackRequestUserAuth` with `<OSTRA_PUBLIC_URL>/account/slack/link?state=…`.
  - On `agent_session_stopped`: verifies `SlackLink` + stop permission and invokes F-025 stop (`F-170/c5`).
  - Decodes Slack markup with `decodeSlackText`, passes prompts as untrusted data into existing task creation (`code` / `refine`), steering (`stop:`/`interrupt:` or project default, takeover; F-024), reopening (F-032/F-033), or answering an open free-text question.
  - Handles unbound channel reply-once, DM immediate start (single project or `[slug]` / `in <project>:`) and DM Block Kit project picker (last-used project first; Q400).
- **Milestone status updater & agent sessions (`apps/core/src/slack/status-updater.ts`):**
  - Posts one status card per `SlackTaskThread` (`thread_ts = event.thread_ts ?? event.ts`) with title, panel link, driver, milestone, concise outcome, PR links and plain-text mobile fallback (`F-170/c1`).
  - Coalesces milestone edits to ≥3s per task and schedules `chat.update` through `adapter-slack`'s per-workspace Tier 3 rate budget so 20 concurrent active tasks stay within quota (`F-170/c2`, `c3`).
  - Where `installation.agentSessionsEnabled` is true, calls `agents.sessions.setStatus` (`processing` with 45-min heartbeat, `suspended`, `active`, `closed`) and `agents.sessions.rename`; flips `agentSessionsEnabled = false` automatically on `missing_scope` / `feature_disabled` / `not_allowed_token_type` (`F-170/c4`, `c6`).
- **Interactive buttons & modals (`apps/core/src/slack/interactions.ts`):**
  - On needs-you opened for a task with a `SlackTaskThread`, posts a new Block Kit card (`SlackThreadCard`) showing question options or approval summary (tool kind + target, never secret values) with opaque button IDs and plain-text `text` fallback (`F-172/c1`, `c2`).
  - On `block_actions` (needs-you buttons & DM project picker): verifies `SlackLink`, project access and `authorized_users`, records the answer through the existing needs-you use case within 3s, and edits the `SlackThreadCard` (`F-172/c3`, `c4`).
  - On "Answer…" free-text click: calls `views.open` with single-use `trigger_id` within 3s; on `view_submission`, records the answer and updates the card (`F-172/c5`).
  - When a needs-you item is answered or dismissed in the panel, edits the `SlackThreadCard` in place as well (`F-172/c4`).
- **F-057 notification channel (`apps/core/src/notifications/slack.ts` + `deliver.ts`):**
  - Implements `createSlackChannel(deps)` wired into `notify.deliver` (`case "slack":`) for needs-you, team, budget, runner, preview and Claude token notices using existing safe loaders.
  - Resolves `SlackLink` first then confirmed-email `SlackIdentity` fallback (`no-slack-account` skip when unmatched), sends metadata-only plain-text DMs via `SlackNotificationAdapter`, edits sent DMs on answer/dismissal (`change !== "created"`), refreshes once on `token_expired`, and retries 429 `Retry-After` independently of panel/email/tracker (`F-057/c4..c7`).
- Assert zero tokens, signing secrets, emails or Slack message content in any log record.

## Done when

- [x] Keyed core tests pass against `fake-slack` and Postgres for `F-057/c2..c7`, `F-168/c1`, `c2`, `c4`, `c5`, `F-169/c2`, `c4`, `c5`, `c6`, `F-170/c1..c6`, `F-171/c1`, `c2`, `c3`, `c5`, `F-172/c1..c5` (including a 20-task coalescing/rate-budget stress test and a free-workspace `feature_disabled` fallback test).
- [x] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [x] Committed as `✨ post Slack status cards, buttons and DMs`.

## Comments

- **2026-12-11:** Built Slack conversations worker (`apps/core/src/slack/conversations.ts`), milestone status updater & agent sessions lifecycle with ≥3s coalescing, Tier 3 rate budget, 45-min heartbeat and free-workspace fallback (`apps/core/src/slack/status-updater.ts`), interactive needs-you Block Kit cards, buttons, modals & panel-side card sync (`apps/core/src/slack/interactions.ts`), and the F-057 Slack DM notification channel (`apps/core/src/notifications/slack.ts`) wired into `apps/core/src/notifications/deliver.ts`, `fanout.ts`, `index.ts`, and `apps/core/src/core.ts`.
- **Tests:** `apps/core/src/slack/slack-conversations.test.ts` (6 keyed tests covering `F-168/c1, c2, c4, c5`, `F-169/c2, c4, c5, c6`, `F-170/c1..c6`, `F-171/c1, c2, c3, c5`, `F-172/c1..c5`, plus log hygiene assertions), `apps/core/src/notifications/slack.test.ts` (2 keyed tests covering `F-057/c2..c7` and `F-172/c2, c4`), `apps/core/src/notifications/notifications.test.ts` (16 tests), and `apps/core/src/slack/slack-ingress.test.ts` (7 tests).
