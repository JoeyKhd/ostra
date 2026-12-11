# 05: Core: Socket Mode supervisor, HTTP event endpoints, durable inbox and reconnect catch-up

Status: done
Builder: core
Blocked by: 03, 04
Features: F-057 (c7), F-167 (c1, c3, c4, c5, c6), F-171 (c3, c4)
Packages: `apps/core`
Spec: `../spec.md`, section 5.5 and section 5.7; ADR 0078

## What to build

- **Settings (`apps/core` config):** read `OSTRA_SLACK_API_URL` (default `https://slack.com/api`), `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` (default `10`), and `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA` (default `2`, capped so total connections stay under Slack's 10-connection limit). With no active Slack installation, core opens zero sockets.
- **Fast-drop & durable inbox (`apps/core/src/slack/ingest.ts`):**
  - Shared `ingestSlackEnvelope` used by both Socket Mode and HTTP mode:
    - for `message.channels` and `message.groups`, checks whether `(installationId, channelId, threadTs)` exists in `SlackTaskThread`; if not, **drops immediately without writing `SlackInboundEvent` or storing any message text** (`F-171/c4`, Q397);
    - for all other relevant events (`app_mention`, `message.im`, matching thread replies, `user_connection`, `agent_session_stopped`, `app_home_opened`, `block_actions`, `view_submission`), inserts `SlackInboundEvent (installationId, deliveryKey)` and enqueues `slack.inbound` in Postgres **before** returning `{ ack: true }` (ADR 0011, within 3s); duplicate `deliveryKey` returns `{ ack: true }` as a no-op (`F-167/c5`).
- **Socket Mode supervisor (`apps/core/src/slack/socket-supervisor.ts`):**
  - Watches active `socket_mode` installations across organizations, opens up to `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA` connections per installation using `adapter-slack`'s `createSlackSocketClient`, updates `socketConnectedAt` and `socketLastError`, handles `warning`/`refresh_requested`/`link_disabled`, refreshes expiring app-level tokens before reconnect, and closes sockets immediately when an installation is disconnected or revoked.
- **HTTP mode endpoints (`apps/core/src/webhooks/slack.ts`):**
  - `POST /webhooks/slack/:installationId/events` and `POST /webhooks/slack/:installationId/interactivity`: capture raw body before JSON parsing, verify `X-Slack-Signature` + `X-Slack-Request-Timestamp` (5-min window, `timingSafeEqual`) against `signingSecretSecretRef`, answer `url_verification`, run `ingestSlackEnvelope`, return HTTP 200 within 3 seconds (`F-167/c4`).
- **Reconnect catch-up (`apps/core/src/slack/catch-up.ts`):**
  - On Socket Mode reconnect after a drop (and core startup), reads open `SlackTaskThread`s for that installation and calls `conversations.replies(channelId, threadTs, oldest: lastCaughtUpTs)` to enqueue any missed user replies under deterministic `event:<channel>:<ts>` dedupe keys (`F-167/c6`).
- **Token refresh job (`slack.token-check`):** 5-minute scheduled job refreshing rotating bot and app-level tokens within `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` (`F-057/c7`).
- Never log tokens, signing secrets, WebSocket ticket URLs or Slack message text.

## Done when

- [x] Keyed core tests pass against `fake-slack` and Postgres for `F-167/c1`, `c3`, `c4`, `c5`, `c6`, `F-171/c3`, `c4`, and `F-057/c7` (including zero-drop reconnect handover, duplicate delivery no-op, non-task channel message fast-drop with zero DB writes, and HTTP signature/replay rejection).
- [x] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [x] Committed as `✨ handle Slack Socket Mode, linking and tasks`.

## Comments

- **2026-12-11:** Built Slack settings (`OSTRA_SLACK_API_URL`, `OSTRA_SLACK_TOKEN_REFRESH_MINUTES`, `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA`), `slack.inbound` & `slack.token-check` jobs, shared fast-drop & durable `SlackInboundEvent` inbox (`apps/core/src/slack/ingest.ts`), Socket Mode supervisor (`apps/core/src/slack/socket-supervisor.ts`), HTTP signed Events/Interactivity endpoints (`apps/core/src/webhooks/slack.ts`), reconnect `conversations.replies` catch-up (`apps/core/src/slack/catch-up.ts`), and 5-minute rotating token refresh (`apps/core/src/slack/token-refresh.ts`).
- **Tests:** `apps/core/src/slack/slack-ingress.test.ts` (7 keyed tests: `F-167/c1`, `F-167/c3`, `F-167/c4`, `F-167/c5`, `F-167/c6`, `F-171/c3`, `F-171/c4`, `F-057/c7`), `packages/domain/src/settings.test.ts` (25 tests), `packages/domain/src/seams.test.ts` (25 tests).
