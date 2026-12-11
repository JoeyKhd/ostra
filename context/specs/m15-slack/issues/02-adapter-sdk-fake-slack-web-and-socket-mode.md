# 02: Adapter SDK: extend fake-slack with two-way Web API, Socket Mode WS server and HTTP signing

Status: done
Builder: adapters
Blocked by: none
Features: F-057 (c6, c8), F-167 (c1, c3, c4, c6), F-168 (c2), F-170 (c4, c5, c6), F-171 (c3), F-172 (c5)
Packages: `packages/adapter-sdk`
Spec: `../spec.md`, section 5.2; ADR 0078

## What to build

Extend `packages/adapter-sdk` with zero new dependencies:

- **`packages/adapter-sdk/src/notification/base.ts`:** add optional `readonly slackUserId?: string | null;` to `NotificationRecipient` so every existing caller and fake compiles unchanged.
- **`packages/adapter-sdk/src/testing/fake-slack/fake-slack.ts`** (extending the existing loopback HTTP fake):
  - Extend `FakeSlackUser` with `isEmailConfirmed` (default `true`), `isRestricted`, `isUltraRestricted`, `isStranger`, and return them from `users.lookupByEmail` and the new `POST/GET /api/users.info`.
  - Add `POST /api/apps.connections.open`: accepts `Authorization: Bearer xapp-…` only (refuses body token), validates `connections:write`, returns `{ ok: true, url: "ws://127.0.0.1:<port>/socket?ticket=…" }`, with controls for `invalid_auth`, `token_expired`, `missing_scope` and 429.
  - Add `GET/POST /api/conversations.list`, `conversations.info` and `conversations.replies` (seeded public, private and Slack Connect channels; `oldest` + cursor pagination; internal Tier 3 / 1000 vs unlisted Tier 1 / 15 control).
  - Extend `chat.postMessage` and `chat.update` for channel IDs (`C…`, `G…`), `thread_ts`, `blocks`, `mrkdwn`, `unfurl_links`, `unfurl_media`; add `chat.postEphemeral`.
  - Add `POST /api/views.open` (validates single-use `trigger_id` with injectable 3-second TTL, records opened modal views).
  - Add `POST /api/agents.sessions.setStatus` and `agents.sessions.rename` (records statuses/titles; switchable `feature_disabled` / `missing_scope` / `not_allowed_token_type` control for free-workspace fallback).
  - Add `POST /api/apps.user.connection.requestAuth` (records `user_id` and `auth_url`) and rotating app-level token refresh (`tooling.tokens.rotate` / `oauth.v2.access` refresh).
- **`packages/adapter-sdk/src/testing/fake-slack/ws-server.ts` (new):** minimal loopback RFC 6455 WebSocket server on `node:http` + `node:crypto` (test-only, zero new deps) enforcing Slack's 10-connection cap, sending `hello`, pushing `events_api` / `interactive` / `disconnect` (`warning`, `refresh_requested`, `link_disabled`) envelopes, tracking `{ envelope_id }` acks, and simulating unacked redelivery onto another connection.
- **HTTP signing helper:** export `signSlackRequest(rawBody, signingSecret, timestampSeconds)` producing `X-Slack-Signature` (`v0=<hex>`) and `X-Slack-Request-Timestamp`.
- Expand `fake-slack.test.ts` to cover every new HTTP route, Socket Mode frame/ack/disconnect/cap behavior, and HTTP signature helper.

## Done when

- [x] `NotificationRecipient.slackUserId` is exported and `fake-slack.test.ts` proves all new Web API routes, the loopback Socket Mode WS server (including the 10-connection cap and ack tracking), and `signSlackRequest`.
- [x] Zero new dependencies added (`pnpm check:licenses` passes).
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` pass for `packages/adapter-sdk` and its direct consumers.
- [ ] Committed as `✨ extend fake-slack with Socket Mode and two-way API`.

## Comments

- *2026-12-11:* Implemented `NotificationRecipient.slackUserId`, extended `packages/adapter-sdk/src/testing/fake-slack/fake-slack.ts` with all two-way Web API routes and `signSlackRequest`, added loopback RFC 6455 Socket Mode server in `packages/adapter-sdk/src/testing/fake-slack/ws-server.ts` (zero new dependencies), and expanded `fake-slack.test.ts` (18 tests passing). Verified `@ostra/adapter-sdk` typecheck, lint, tests, and `@ostra/adapter-slack` typecheck/tests; ready for lead commit.
