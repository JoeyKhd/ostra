# 03: adapter-slack: two-way Web API client, Socket Mode client, HTTP verifier, manifest and Block Kit

Status: ready-for-agent
Builder: adapters
Blocked by: 02
Features: F-057 (c2, c4, c5, c6, c7, c8), F-167 (c1, c3, c4), F-168 (c2, c4), F-169 (c4, c5), F-170 (c1, c3, c4, c6), F-171 (c3), F-172 (c1, c2, c3, c5)
Packages: `packages/adapters/adapter-slack`, `packages/adapter-sdk` (`testing/parity.test.ts`)
Spec: `../spec.md`, section 5.3; ADR 0078

## What to build

Extend the existing Apache-2.0 `packages/adapters/adapter-slack` package with zero new dependencies (Node 22 built-in `fetch` and `WebSocket`, `@ostra/adapter-sdk`, `@ostra/protocol`, `zod` only; Q395):

- **`src/slack-adapter.ts` (`SlackNotificationAdapter`):**
  - Read `recipient.slackUserId` from `NotificationRecipient`; enforce `mrkdwn: false`, `unfurl_links: false`, `unfurl_media: false` on F-057 DMs; keep `capabilities = { channels: ["slack"], edits: true }`, idempotency, token-digest rate budget, and 429 `Retry-After` mapping.
  - Ensure `packages/adapter-sdk/src/testing/parity.test.ts` runs the notification contract suite against `SlackNotificationAdapter` and `fake-slack`.
- **`src/client.ts` (extended, `z.looseObject` for every Slack response):**
  - `slackOpenConnection` (`apps.connections.open`, `Authorization` header only), `slackUserInfo` (`users.info`), updated `slackLookupByEmail` returning `isEmailConfirmed` / `isRestricted` / `isUltraRestricted` / `isStranger` / `isBot` / `deleted`;
  - `slackListChannels`, `slackChannelInfo`, `slackThreadReplies`;
  - `slackPostMessage` and `slackUpdateMessage` supporting channel IDs, `threadTs`, `blocks`, `mrkdwn`, `unfurlLinks: false`, `unfurlMedia: false`; `slackPostEphemeral`;
  - `slackOpenView` (`views.open`), `slackSetAgentSessionStatus`, `slackRenameAgentSession`, `slackRequestUserAuth` (`apps.user.connection.requestAuth`), `slackRefreshAppToken`;
  - per-workspace Tier 3 rate-budget helper for `chat.update` honouring 429 `Retry-After`.
- **`src/verify.ts` (new):** `verifySlackSignature` validating `X-Slack-Signature` and `X-Slack-Request-Timestamp` over `v0:<ts>:<rawBody>` with `timingSafeEqual` and a 5-minute replay window.
- **`src/socket-mode.ts` (new):** Socket Mode client on built-in `WebSocket` (`apps.connections.open` → connect → `hello`, `disconnect` (`warning`, `refresh_requested`, `link_disabled`), `events_api` / `interactive` envelopes, ack `envelope_id` **only** after callback resolves `{ ack: true }`, zero-drop handover on `warning`/`refresh_requested`, backoff reconnect).
- **`src/manifest.ts` (new):** pure manifest builder for Socket Mode and HTTP mode (`features.agent_view`, `features.user_connections`, no `code_channels`, `messages_tab_read_only_enabled: false`, `agent_tasks_enabled: false`, required bot scopes + `bot_optional` `channels:history`, `groups:history`, event subscriptions).
- **`src/mrkdwn.ts` & `src/blocks.ts` (new):** `decodeSlackText` (decodes mentions, channels, links, HTML entities to plain text) and pure Block Kit builders (`renderStatusCard`, `renderNeedsYouThreadCard`, `renderAnswerModal`, `renderProjectPicker`, `renderConnectPrompt`) with plain-text `text` fallback, opaque button IDs only (never secrets), and unfurls disabled.
- Never log tokens, signing secrets, WebSocket ticket URLs or message bodies.

## Done when

- [ ] Keyed tests pass against `fake-slack` for `F-057/c2`, `c4`, `c6`, `c7`, `c8`, `F-167/c1`, `c3`, `c4`, `F-169/c5`, `F-170/c1`, `c3`, `c4`, `c6`, `F-172/c1`, `c2`, `c3`, `c5`.
- [ ] Notification contract suite and `parity.test.ts` pass for `SlackNotificationAdapter`.
- [ ] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass; `adapter-slack` keeps Apache-2.0 with zero new deps.
- [ ] Committed as `✨ extend adapter-slack with Socket Mode and two-way API`.

## Comments
