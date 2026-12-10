# Milestone 15: Talking to ostra in Slack

**Status:** spec, 2026-12-11. Tickets in `issues/`, one file each (`docs/agents/issue-tracker.md`).
**Milestone:** 15 (`context/build-order.md`). It builds on milestones 1 to 14 as they land and comes before milestone 7's launch gate, so the gate's one Proof run, its one live demo and its security review run once on a product that has two-way Slack.
**Features:** F-057 (Slack notifications, per member — moved from `later` into `v1`, superseding `specs/post-v1-slack/`), F-167 (Socket Mode and Slack events), F-168 (Verified Slack link), F-169 (Project channels and starting from Slack), F-170 (Task thread and status in Slack), F-171 (Steering and reopening from a Slack thread) and F-172 (Answering needs-you items in Slack), all `v1`.
**The maintainer, 2026-12-10 & 2026-12-11:** "add support for Slack so we can talk to Ostra"; all new integrations land before launch as milestones after 14.
**Decisions it builds on:** ADR 0011 (nothing is acted on before it's saved), 0021 (network boundaries), 0025 (every integration is an adapter), 0030 (no credential in the box), 0048 (the license split), 0050 (notifications, audiences and what a message may carry), 0053 (organizations and isolation), 0057 (tasks from outside), 0064 (the launch gate) and 0065 (clients in one organization). **New for this spec:** ADR 0078 (Talking to ostra in Slack), which supersedes ADR 0074 and amends ADR 0021, ADR 0050 and ADR 0064.
**Research it rests on:** `research/slack-talk-to-ostra.md`, read 2026-12-11 from Slack's developer docs, API Terms of Service, Help Center and changelogs. Each Slack fact below names its section there (`§n`).

Terms follow `context/GLOSSARY.md`. **Slack installation** and **Slack identity** are updated for ADR 0078; **Slack link**, **Project channel** and **Slack task thread** are new (2026-12-11); ticket 04 brings `domain-model.md` along.

---

## 1. What this milestone ends with

A team talks to ostra right inside its own Slack workspace — even from a self-hosted install behind NAT or on `localhost` with no public HTTPS URL. A member mentions `@ostra` in a project's channel or DMs ostra to start a task, watches one calm status card move through milestones in the thread, steers or reopens the task by replying there, answers needs-you approvals and questions with Block Kit buttons or a modal, gets the PR link in the thread, and still opts into per-member notification DMs on Account › Notifications.

In more words. An organization admin opens Organization › Slack, creates an internal Slack app from ostra's generated manifest, installs it in their workspace, pastes the bot token (`xoxb-…`) and app-level token (`xapp-…`, `connections:write`) for Socket Mode (or completes OAuth v2 / HTTP mode on a public HTTPS install), and ostra verifies both tokens before saving. An agency serving clients in separate workspaces can connect one installation per `(organization, Slack workspace)`. Each member links their Slack user once — either by clicking **Connect** inside Slack (standardized app authentication) or on Account › Slack — and can unlink at any time. A project admin binds public channels to any project, or a private channel to a restricted project after confirming every member of that project may read tasks started there. Mentioning `@ostra fix the flaky login test` (or `@ostra refine …`) in a bound channel, or DMing ostra and picking a project, starts a task driven by that member and posts one status card in the thread (`Queued` → `Working` → `Needs you` → `Checks` → `PR opened` → `Merged`). Core edits that one card at milestones (coalesced to ≥3 seconds and budgeted per workspace) and drives Slack's agent session status and native Stop button where the workspace supports them. When a needs-you moment fires, core posts a new Block Kit card in the thread and sends metadata-only F-057 DMs to members who opted in; answering in Slack or in the panel edits both the thread card and every sent DM to say who answered.

### What milestones 1 to 14 leave that this starts from

Read from `main` on 2026-12-11, so builders extend what exists rather than rebuilding it:

- **Earlier post-v1 Slack groundwork already on `main`:**
  - `packages/db/prisma/schema.prisma` (migration `20261205100000_slack_installation`) already defines `NotificationChannel.slack`, `SlackInstallState` (`pending`, `active`, `failed`, `revoked`), `SlackInstallation` (currently unique on `organizationId` alone, with `clientId` and `clientSecretSecretRef` non-null) and `SlackIdentity` (`@@unique([organizationId, memberId])`), plus `packages/db/src/schema-slack.test.ts`. Ticket 01 extends this additively to ADR 0078's shape.
  - `packages/adapter-sdk/src/testing/fake-slack/fake-slack.ts` and `fake-slack.test.ts` already implement loopback HTTP routes for `auth.test`, `users.lookupByEmail`, `chat.postMessage`, `chat.update`, `oauth.v2.access` and `GET /oauth/v2/authorize`. Ticket 02 extends it with the two-way Web API methods, a loopback RFC 6455 Socket Mode WebSocket server and HTTP signature delivery helpers.
  - `packages/adapters/adapter-slack/` (Apache-2.0, zero external deps beyond `@ostra/adapter-sdk`, `@ostra/protocol`, `zod`) already ships `SlackNotificationAdapter` (`src/slack-adapter.ts`) and `src/client.ts` (`slackCheck`, `slackExchangeCode`, `slackRefresh`, `slackLookupByEmail`, `slackPostMessage`, `slackUpdateMessage`, `slackAuthorizeUrl`). Ticket 03 extends it with the two-way Web API methods, HTTP signature verifier, Socket Mode client on Node 22's built-in `WebSocket`, manifest builder and Block Kit renderers.
- **The notification contract** (`packages/adapter-sdk/src/notification/base.ts`, `capabilities.ts`, `testing/notification-suite.ts`): `NotificationAdapter` has `health()`, `send(notification)` and optional `update(notification, providerMessageId)`. `NotificationRecipient` currently has `{ memberId, email, trackerMention }` and does not yet have `slackUserId`; ticket 02 adds `slackUserId?: string | null`.
- **Domain notifications** (`packages/domain/src/notifications/choices.ts`, `packages/domain/src/use-cases/notifications.ts`): `notificationChannels` is still `["panel", "tracker", "email"]`, `closeNotificationsInTx` still edits `channel: "tracker"` only, and `SKIP_WORDS` does not yet carry `"slack-off"` or `"no-slack-account"`. Ticket 04 widens them.
- **Core notifications and webhooks** (`apps/core/src/notifications/deliver.ts`, `apps/core/src/notifications/email.ts`, `apps/core/src/webhooks/`): `NotifyDeps` has `panel`, `tracker` and `email` channels; `email.ts` and `loadBudgetNoticeView` / `loadRunnerNoticeView` / `loadPreviewShareNotice` / `loadClaudeTokenNoticeView` model how per-member deliveries load safe notice views.
- **API and web patterns:** `packages/api/src/routers/notifications.ts`, `email.ts`, `account.ts`, `boards.ts`; `apps/web/src/components/organization/email-view.tsx`, `apps/web/src/components/account/notification-settings.tsx`, `apps/web/src/components/account/account.tsx`, `apps/web/src/app/(panel)/projects/[project-id]/settings/`, and `apps/web/src/app/api/github/` / `linear/` callback routes.
- **Isolation tests:** `packages/api/src/isolation/every-record.test.ts` checks every organization-scoped table against a second organization; every new Slack table joins it.

### What is in, and what is not

**In:**
- Socket Mode default transport on Node's built-in `WebSocket` and `fetch` (zero new dependencies, Q395), plus optional HTTP mode verified by `X-Slack-Signature` and `X-Slack-Request-Timestamp` (F-167);
- one `SlackInstallation` per `(organizationId, teamId)` (Q396), secrets as `SecretRef`s only, rotating bot and app-level token refresh, disconnect cleanup (F-057, F-167);
- verified `SlackLink` via standardized app authentication (`user_connection` → `apps.user.connection.requestAuth`) and Account › Slack, plus confirmed-email `SlackIdentity` fallback for one-way F-057 DMs only (F-168, F-057, Q398);
- bound project channels (private channels restricted to restricted projects with admin confirmation, Q399), `@ostra` / `@ostra refine` channel starter, DM starter with project picker (Q400), untrusted Slack markup decoding (F-169);
- one milestone-edited status card per task thread coalesced to ≥3s and budgeted per workspace (`chat.update` Tier 3), plus Slack `agents.sessions.setStatus` / `rename` / `agent_session_stopped` with automatic fallback on free workspaces (F-170);
- thread replies to steer and reopen, with optional `bot_optional` `channels:history` / `groups:history` dropping every non-task message before storing any text (F-171, Q397);
- Block Kit needs-you cards, opaque-ID buttons, free-text answer modal (`views.open`), and per-member F-057 notification DMs with bidirectional edit-on-answer (F-172, F-057, Q401);
- Organization › Slack, Account › Slack + fourth Notifications column, Project › Settings › Slack channels, task Slack origin/thread link, and docs.

**Not in:**
- **Slack Code (`agents.conversations.*` and PR tabs).** Explicitly excluded from v1 (ADR 0078, `§4`): unclear internal-app availability (`feature_disabled`), barred on Slack Connect, and requires Slack's GitHub App on github.com.
- **Per-token or per-tool-call streaming (`chat.startStream` / `appendStream`).** Rejected (`§3`): streams hard-expire at 10 minutes, shorter than coding turns.
- **Incoming webhooks.** Rejected (ADR 0078 / ADR 0074): no DM delivery, no message ID, no edits, no events.
- **A distributor-hosted public Slack app or Marketplace listing.** Rejected (ADR 0001, ADR 0078): each organization creates and owns its own internal Slack app from ostra's manifest.
- **Slack for account mails** (invitations, email verification, password resets). Email only, because they carry bearer credentials (ADR 0050, ADR 0053).
- **Slack Connect outsiders acting on tasks** or **channel-wide notifications for non-task moments**. External users (`is_stranger` or foreign `team_id`) never drive tasks or click buttons; F-057 notifications stay per-member DMs.
- **Slash commands (`/ostra` as a Slack Slash Command registration).** Text `@ostra` and `/ostra` in messages work over `app_mention`, `message.im` and optional thread history without registering per-workspace slash command URLs or hitting Slack Connect's slash-command exclusion (`§6`).
- **New npm dependencies (`@slack/socket-mode`, `@slack/web-api`).** Not added (Q395).

### On this machine

Everything automated is proved against the extended fake Slack (HTTP Web API + loopback Socket Mode WebSocket server) with real Postgres and core jobs, in CI. The live checks (ticket 13, folded into milestone 7's ticket 32) run against the maintainer's test Slack workspace (`ostra-test.slack.com` or equivalent), proving a real Socket Mode connection behind NAT, a real DM and its edit (F-057/c9), real thread start/steer/reopen, a real needs-you button answer (F-172/c6), and the unverified platform behaviors of section 11.

---

## 2. The features, and where they live

| F-ID | What this spec builds | Packages | Tickets |
|---|---|---|---|
| F-057 Slack | Moved to v1: per-member DM notifications, fourth Notifications column, verified link + confirmed-email fallback, metadata-only plain-text DMs, edit on answer, token rotation, 429 retry, disconnect | `db`, `adapter-sdk`, `adapter-slack`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 01, 02, 03, 04, 06, 07, 09, 11, 12, 13 |
| F-167 Socket Mode and Slack events | Default Socket Mode on built-in `WebSocket`/`fetch`, multi-workspace installs per `(org, team)`, ≤2 sockets/replica, HTTP HMAC-SHA256 mode, durable `event_id` inbox before ack, reconnect catch-up | `db`, `adapter-sdk`, `adapter-slack`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 01, 02, 03, 04, 05, 07, 09, 11, 12, 13 |
| F-168 Verified Slack link | `SlackLink` required for all inbound actions, standardized app authentication (`user_connection` → `requestAuth`), Account › Slack link/unlink & private-URL hand-off, bot/outsider refusal, one Connect prompt | `db`, `adapter-sdk`, `adapter-slack`, `domain`, `apps/core`, `api`, `apps/web` | 01, 02, 03, 04, 06, 07, 09, 12 |
| F-169 Project channels and starting from Slack | Binding channels per project, private-channel restricted-project gate, `@ostra` / `@ostra refine` starter, DM starter + project picker, markup decoding & unfurl-off, task origin link, scripted run | `db`, `adapter-sdk`, `adapter-slack`, `domain`, `apps/core`, `api`, `apps/web`, `apps/docs` | 01, 02, 03, 04, 06, 07, 10, 11, 12 |
| F-170 Task thread and status in Slack | Single milestone-edited status card per task thread, ≥3s per-task coalescing + workspace Tier 3 rate budget, `agents.sessions.setStatus`/`rename`/`agent_session_stopped`, free-workspace fallback | `db`, `adapter-sdk`, `adapter-slack`, `domain`, `apps/core` | 01, 02, 03, 04, 06, 12 |
| F-171 Steering and reopening from a Slack thread | Thread replies steer (`stop:`/`interrupt:` or project default) and reopen completed/merged/stopped tasks, DM + `bot_optional` channel history with immediate non-task drop, access/link checks | `adapter-sdk`, `adapter-slack`, `domain`, `apps/core` | 02, 03, 04, 05, 06, 12 |
| F-172 Answering needs-you items in Slack | New Block Kit card in thread on needs-you, thread summary vs DM metadata rule, opaque-ID buttons + `authorized_users` + 3s answer, bidirectional edit of thread card & DMs, `views.open` modal for free-text questions | `adapter-sdk`, `adapter-slack`, `domain`, `apps/core`, `api`, `apps/web` | 02, 03, 04, 06, 07, 10, 12, 13 |

**Rows this spec touches without finishing:**
- **F-036 / F-115 (notifications):** gains the fourth channel `slack` in `notificationChannels`, `editableChannels = ["tracker", "slack"]`, and the fourth column on Account › Notifications. No status change.
- **F-024 / F-025 / F-032 / F-033 (steering, stopping, reopening):** called through the existing domain use cases from Slack thread replies and `agent_session_stopped`. No status change.
- **F-087 (restricted projects):** private Slack channels bind only to restricted projects; every Slack action checks `projectMemberIdsInTx` / project access. No status change.

**Built in from the first milestone** (`build-order.md`), checked again by ticket 12: organization-scoped data on every new table (`organizationId` + composite foreign keys to `Project` and `Task` where applicable, verified by `every-record.test.ts`); durable event inbox before ack (ADR 0011); secrets as `SecretRef`s only, never in a runner box, log line, error or page (ADR 0030); `SlackNotificationAdapter` passing the notification contract suite; strict typing, dark first, responsive, English in message files, keyboard walk and contrast check on the new screens.

---

## 3. The proof

Lean, as milestones 13 and 14: no standalone milestone demo, no proof file.

- **Tests are the proof.** Each condition of F-057 and F-167 to F-172 has a real test named with its key (`it("F-167/c1: ...")`) through the real code path against the fake Slack HTTP + Socket Mode server and real Postgres, and CI runs it.
- **The scripted run is a test in CI** (ticket 12, F-169/c7): `apps/core/src/slack/slack-two-way-flow.test.ts`. Against the fake Slack HTTP + Socket Mode server, real Postgres and core jobs:
  1. **Install & connect:** an admin saves a Socket Mode installation (bot + app-level token); core opens the Socket Mode WebSocket, receives `hello` and marks it connected; a second workspace installs in the same organization (Q396).
  2. **Link & bind:** Demo links via standardized app authentication (`user_connection` → `requestAuth` → panel confirm); Sam is unlinked with a confirmed Slack email; a third member has no Slack account. Demo binds a public channel `#backend` to `test1` and tries to bind a private channel to an open project (refused) then to a restricted project with confirmation (accepted).
  3. **Start from channel & status card:** Demo mentions `@ostra fix the flaky login test` in `#backend`; core saves the `event_id`, acks `envelope_id` within 3s, starts a code task driven by Demo, posts one status card in the thread, sets `agents.sessions.setStatus("processing")` and `rename`. Rapid milestone transitions coalesce to ≥3s edits on that one message.
  4. **Needs-you card, F-057 DMs & button answer:** The task hits an approval. Core posts a new Block Kit card in the thread (tool kind + target, opaque button IDs, no secret) and sends a metadata-only plain-text DM (`mrkdwn: false`) to Demo (linked) and Sam (confirmed-email fallback), skipping the third member `no-slack-account`. Demo clicks **Approve** (`block_actions`); core verifies `SlackLink` and `authorized_users`, approves within 3s, and edits both the thread card and the sent DMs to say Demo approved.
  5. **Question modal & free-text reply:** The task asks a question; Demo clicks **Answer…**, core calls `views.open` with `trigger_id`, receives `view_submission`, records the answer and updates the card.
  6. **Steer, Stop, PR & Reopen:** Demo posts an unmentioned reply in the thread (with `channels:history` granted) to steer it; an unrelated channel message is dropped before storing any text. A PR opens and the status card updates with the PR link. After merge, Demo replies in the thread and the task reopens. On a second task, clicking Slack's native Stop button (`agent_session_stopped`) stops it; simulating `feature_disabled` falls back cleanly to the status card alone.
  7. **DM starter & picker:** Demo DMs ostra; with two open projects, ostra replies with a project picker (last project first); clicking a project starts the task and posts the status card in the DM thread.
  8. **Refusals, reconnect catch-up, disconnect & isolation:** A bot message, a Slack Connect outsider (`is_stranger: true`) and an unlinked user's click start nothing (unlinked member gets one Connect prompt). A Socket Mode `disconnect` (`refresh_requested`) reconnects and catches up a missed reply via `conversations.replies` once. Disconnect closes the socket, deletes all secrets from the secret store and stops deliveries. A second organization sees nothing of the first.
- **The browser specs** of tickets 09 and 10 run in the launch gate's one Proof run (and locally before push).
- **The live checks** (ticket 13, in milestone 7's ticket 32): on the maintainer's test workspace, Socket Mode behind NAT (F-167/c7), a real F-057 DM and its edit (F-057/c9), starting/steering/reopening a real task, answering a real needs-you button (F-172/c6), and checking section 11's unverified Slack behaviors.

---

## 4. How it fits together

```
 Slack ──WSS (Socket Mode, default)──▶ apps/core/src/slack/socket-supervisor.ts
   │                                       │  (≤2 sockets/replica; hello, disconnect, backoff)
   └──HTTPS (HTTP mode, optional)────▶ apps/core/src/webhooks/slack.ts
                                           │  (HMAC-SHA256 X-Slack-Signature, 5-min window)
                                           ▼
                                  SlackInboundEvent (Postgres dedupe by event_id / delivery key)
                                           │  ──▶ ack envelope_id / HTTP 200 (<3s, ADR 0011)
                                           ▼
                      ┌────────────────────┴────────────────────┐
                      ▼                                         ▼
        core/slack/conversations.ts                 core/slack/interactions.ts
        • app_mention / message.im / thread reply   • block_actions (needs-you buttons, DM picker)
        • user_connection → requestAuth             • view_submission (free-text answer modal)
        • agent_session_stopped → stopTask          • verifies SlackLink + project access + authorized_users
        • decode Slack markup → untrusted data      • edits thread card + F-057 DMs on answer
                      │
                      ▼
        core/slack/status-updater.ts  (1 status card per task, coalesced ≥3s, workspace Tier 3 budget,
                                       + agents.sessions.setStatus/rename with free-plan fallback)
        core/notifications/slack.ts   (F-057 per-member DMs: SlackLink → confirmed-email fallback → edit)

 browser ──▶ apps/web: Organization › Slack, Account › Slack + Notifications 4th col,
             Project › Settings › Slack channels, task Slack origin link
             └─ tRPC: slack.* (installations, links, channels, test DM), notifications.preferences.*
```

**The flows:**
- **Connecting a workspace** (tickets 01, 03, 04, 05, 07, 09). Admin opens Organization › Slack, copies the manifest (Socket Mode or HTTP mode), creates the app in Slack, and either pastes `xoxb-…` + `xapp-…` (Socket Mode) or runs OAuth v2 over HTTPS (storing `clientId`, `clientSecret`, `signingSecret`, `botToken`, `refreshToken`). Before saving, ostra calls `auth.test` and (for Socket Mode) `apps.connections.open`, reads back `teamId`, `teamName`, `botUserId`, `appId` and `scopes`, checks `(organizationId, teamId)` uniqueness, stores every secret as a `SecretRef` in the organization's secret-store namespace, and emits `slack.installed`. Core's Socket Mode supervisor notices active Socket Mode installations and opens a connection.
- **Linking a member** (tickets 03, 04, 06, 07, 09). In Slack, clicking Connect triggers `user_connection`; core creates a signed single-use state (SHA-256 hash stored, 10-minute TTL) and calls `apps.user.connection.requestAuth` with `<OSTRA_PUBLIC_URL>/account/slack/link?state=…`. When the signed-in member confirms in the panel, ostra writes `SlackLink (organizationId, installationId, memberId, slackUserId)` and reports `is_connected: true`. Alternatively, on Account › Slack (for private URLs or manual linking), the member generates a one-time hand-off code or confirms a DM connect link. Unlinking deletes `SlackLink` and immediately blocks further Slack actions.
- **Starting from a bound channel or DM** (tickets 04, 06, 07, 10). On `app_mention` in a bound channel: verify not bot and not Slack Connect outsider → verify `SlackLink` (else one ephemeral/thread Connect prompt) → verify project access → decode markup → `@ostra refine …` starts a refine task, `@ostra …` starts a code task on the project's default code profile. In an unbound channel, reply once telling how a project admin binds it. On `message.im` outside a known `SlackTaskThread`: verify `SlackLink` → list projects the member can open → if 1 project or explicit `[slug]` / `in <project>:`, start immediately; else reply with a Block Kit project picker (last-used project first), and start on `block_actions`.
- **Thread status card & agent sessions** (tickets 03, 06). When a task starts from Slack, core creates `SlackTaskThread (organizationId, projectId, taskId, installationId, channelId, threadTs, statusMessageTs)` and posts the single status card. Milestone listeners (task queued, turn started/ended, needs-you opened/closed, checks updated, PR opened, merged, stopped, failed) mark the thread dirty; a per-task coalescer flushes at most once every 3 seconds through `adapter-slack`'s per-workspace Tier 3 rate budget (`chat.update`). Where `installation.agentSessionsEnabled` is true, core calls `agents.sessions.setStatus` (`processing` refreshed every 45 min before the 1-hour timeout, `suspended`, `active`, `closed`) and `agents.sessions.rename`; any `missing_scope` / `feature_disabled` / `not_allowed_token_type` flips `agentSessionsEnabled = false` on the installation and logs once.
- **Steering and reopening** (tickets 04, 05, 06). On `app_mention` or `message.im` or (when optional history scopes are granted) `message.channels`/`message.groups`: for channel history events, core first checks an in-memory/DB lookup of active `(installationId, channelId, threadTs)` in `SlackTaskThread` and drops any non-matching message **before writing `SlackInboundEvent` or storing any text** (`§8`). For a matching task thread from a linked member who can open the project: if the task has an open free-text question, the reply can answer it (or steer if running); if running/idle, steer via the existing steering use case (`stop:`/`interrupt:` forces interrupt, else project default, taking over if permitted); if completed/merged/stopped, reopen via F-032/F-033.
- **Needs-you cards, buttons, modals & F-057 DMs** (tickets 04, 06). When a needs-you item opens on a task with a `SlackTaskThread`, core posts a new Block Kit card in the thread (`chat.postMessage` with plain-text `text` fallback for mobile) carrying opaque button IDs (`needsYouItemId` + action key) and stores the card's `(channelId, ts)` on the item/delivery record. Independently, `fanOutNotification` writes F-057 `slack` deliveries for audience members who enabled the `slack` column; `core/notifications/slack.ts` resolves `SlackLink` first then confirmed-email `SlackIdentity` fallback and sends metadata-only plain-text DMs via `SlackNotificationAdapter`. When answered (via `block_actions` within 3s, `view_submission` from `views.open`, or in the panel), `closeNotificationsInTx` edits every sent `tracker` and `slack` DM (`editableChannels = ["tracker", "slack"]`), and core edits the thread card in place to show who answered.

---

## 5. The contracts

Every change is **additive** (or a backwards-compatible constraint relaxation on the unused post-v1 Slack tables). Each lands as one logical commit updating every caller in the same commit.

### 5.1 `packages/db` (ticket 01)

One migration after the latest on `main`, `<timestamp>_slack_two_way`, building on `20261205100000_slack_installation`:

- **New enum `SlackTransport`:** `socket_mode`, `http`.
- **`SlackInstallation` (altered):**
  - Drop unique index `slack_installation_organizationId_key`; add `@@index([organizationId])` and a partial unique index `UNIQUE ("organizationId", "teamId") WHERE "teamId" IS NOT NULL` (one installation per organization and Slack workspace, Q396).
  - Make `clientId` and `clientSecretSecretRef` nullable (Socket Mode manual token paste needs no OAuth client ID/secret).
  - Add columns:
    - `transport` (`SlackTransport`, default `socket_mode`)
    - `appTokenSecretRef` (`String?`, `/// SecretRef for xapp-… app-level token`)
    - `appTokenRefreshSecretRef` (`String?`, `/// SecretRef for rotating app-level refresh token`)
    - `appTokenExpiresAt` (`DateTime?`)
    - `signingSecretSecretRef` (`String?`, `/// SecretRef for HTTP mode signing secret`)
    - `agentSessionsEnabled` (`Boolean`, default `true` — flipped `false` on `feature_disabled` / `missing_scope`)
    - `socketConnectedAt` (`DateTime?`)
    - `socketLastError` (`String?`, words and IDs only)
  - Add `@@unique([id, organizationId])` for composite foreign keys from child Slack tables.
- **`SlackIdentity` (altered):**
  - Add nullable `installationId` (`String?`, FK to `SlackInstallation(id, organizationId)` onDelete Cascade) and `emailConfirmed` (`Boolean`, default `true`).
  - Relax `@@unique([organizationId, memberId])` to include `installationId` (partial unique per `(organizationId, installationId, memberId)` when `installationId IS NOT NULL`, preserving existing rows).
- **New table `SlackLink`** (`@@map("slack_link")`): verified member link (F-168).
  - `id`, `organizationId`, `installationId`, `memberId`, `slackUserId`, `slackDisplayName` (`String?`, untrusted display label), `linkedAt`, `createdAt`, `updatedAt`.
  - Composite FKs `(installationId, organizationId)` → `SlackInstallation` and `(memberId, organizationId)` → `Member` (Cascade).
  - `@@unique([installationId, slackUserId])`, `@@unique([installationId, memberId])`, `@@index([organizationId, memberId])`.
- **New table `SlackLinkState`** (`@@map("slack_link_state")`): single-use signed auth hand-off state (10-minute TTL, hash stored — never the raw nonce).
  - `id`, `organizationId`, `installationId`, `slackUserId` (`String?`, set for Slack-initiated `user_connection`), `memberId` (`String?`, set for panel-initiated hand-off), `stateHash` (`String`, unique), `expiresAt`, `consumedAt` (`DateTime?`), `createdAt`.
- **New table `SlackProjectChannel`** (`@@map("slack_project_channel")`): bound project channels (F-169).
  - `id`, `organizationId`, `projectId`, `installationId`, `slackChannelId`, `channelName`, `isPrivate` (`Boolean`, default `false`), `privateAccessConfirmedAt` (`DateTime?`), `privateAccessConfirmedByMemberId` (`String?`), `boundByMemberId`, `createdAt`, `updatedAt`.
  - Composite FKs `(projectId, organizationId)` → `Project` and `(installationId, organizationId)` → `SlackInstallation` (Cascade).
  - `@@unique([installationId, slackChannelId])`, `@@index([organizationId, projectId])`.
- **New table `SlackTaskThread`** (`@@map("slack_task_thread")`): one Slack thread per task started from Slack (F-170, F-171, F-172).
  - `id`, `organizationId`, `projectId`, `taskId` (`@unique`), `installationId`, `slackChannelId`, `threadTs`, `originKind` (`channel` | `dm`), `statusMessageTs` (`String?`), `lastStatusUpdatedAt` (`DateTime?`), `lastCaughtUpTs` (`String?`), `agentSessionStatus` (`String?`), `agentSessionHeartbeatAt` (`DateTime?`), `createdAt`, `updatedAt`.
  - Composite FKs `(taskId, projectId)` → `Task`, `(projectId, organizationId)` → `Project`, `(installationId, organizationId)` → `SlackInstallation` (Cascade).
  - `@@unique([installationId, slackChannelId, threadTs])`, `@@index([organizationId, installationId])`.
- **New table `SlackThreadCard`** (`@@map("slack_thread_card")`): tracks needs-you Block Kit cards posted in a `SlackTaskThread` so answers edit them in place (F-172).
  - `id`, `organizationId`, `taskThreadId`, `needsYouItemId`, `slackChannelId`, `messageTs`, `state` (`open` | `answered` | `dismissed`), `createdAt`, `updatedAt`.
  - `@@unique([taskThreadId, needsYouItemId])`, `@@index([organizationId, needsYouItemId])`.
- **New table `SlackInboundEvent`** (`@@map("slack_inbound_event")`): durable dedupe inbox saved before ack (F-167, ADR 0011).
  - `id`, `organizationId`, `installationId`, `deliveryKey` (`String` — Slack's `event_id` or `interactive:<trigger_id|action_ts>`), `eventType`, `receivedAt`, `processedAt` (`DateTime?`), `error` (`String?`, words/IDs only).
  - `@@unique([installationId, deliveryKey])`, `@@index([organizationId, receivedAt])`.
- **No raw message body column on `SlackInboundEvent`:** the job carries only verified references or already-sanitized task/command inputs, keeping Slack message retention to the minimum necessary (`§8`).
- **`packages/protocol`** gains branded ID schemas `slackInstallationIdSchema`, `slackLinkIdSchema`, `slackProjectChannelIdSchema`, `slackTaskThreadIdSchema` (either in ticket 01 or 04; ticket 01 keeps `schema-slack.test.ts` and `every-record.test.ts` green).

### 5.2 `packages/adapter-sdk` (ticket 02)

- **`notification/base.ts`:** `NotificationRecipient` gains `readonly slackUserId?: string | null;` (optional so every existing caller and fake compiles unchanged).
- **`testing/fake-slack/` (extended):**
  - Keep all existing routes (`auth.test`, `users.lookupByEmail`, `chat.postMessage`, `chat.update`, `oauth.v2.access`, `GET /oauth/v2/authorize`), adding `is_email_confirmed`, `is_restricted`, `is_ultra_restricted`, `is_stranger` fields to `FakeSlackUser` and returning them on `users.lookupByEmail`.
  - Add Web API routes:
    - `POST /api/apps.connections.open` (checks `Authorization: Bearer xapp-…` only, refuses body token, checks `connections:write`, returns `ws://127.0.0.1:<port>/socket?ticket=<id>`, supports `token_expired`, `invalid_auth`, `429`)
    - `GET/POST /api/users.info` (returns `user` with `id`, `team_id`, `is_bot`, `deleted`, `is_restricted`, `is_ultra_restricted`, `is_stranger`, `is_email_confirmed`, `profile.email`, `profile.display_name`)
    - `GET/POST /api/conversations.list` and `conversations.info` (seeded public, private, and Slack Connect channels; `is_private`, `is_ext_shared`, `is_member`)
    - `GET/POST /api/conversations.replies` (returns messages in `(channel, ts)` thread with cursor pagination and `oldest` filtering, plus internal Tier 3 / 1000 vs unlisted Tier 1 / 15 test control)
    - `POST /api/chat.postMessage` and `POST /api/chat.update` extended for channel IDs (`C…`, `G…`), `thread_ts`, `blocks`, `unfurl_links`, `unfurl_media`, `mrkdwn`
    - `POST /api/chat.postEphemeral` (records ephemeral messages per `(channel, user)`)
    - `POST /api/views.open` (validates single-use `trigger_id` with 3-second TTL via injectable clock, records opened modals)
    - `POST /api/agents.sessions.setStatus` and `POST /api/agents.sessions.rename` (records session statuses/titles; switchable `feature_disabled` / `missing_scope` / `not_allowed_token_type` control to test free-workspace fallback)
    - `POST /api/apps.user.connection.requestAuth` (records `user_id`, `auth_url`, returns `{ ok: true }`)
    - `POST /api/tooling.tokens.rotate` (or `oauth.v2.access` refresh grant for app-level token rotation)
  - Add **loopback Socket Mode WebSocket server** (`ws-server.ts`, minimal RFC 6455 upgrade/framing on Node's `node:http` + `node:crypto`, zero new dependencies):
    - enforces Slack's 10-connection cap per app;
    - sends `hello` (`num_connections`, `debug_info.approximate_connection_time`);
    - test helpers `pushEvent(payload)`, `pushInteractive(payload)`, `pushDisconnect(reason)` (`warning` | `refresh_requested` | `link_disabled`);
    - records received `{ envelope_id }` acks and supports simulating unacked redelivery to another active connection.
  - Add **HTTP signed webhook helper** `signSlackRequest(body, signingSecret, timestampSeconds)` producing `X-Slack-Signature` (`v0=<hex>`) and `X-Slack-Request-Timestamp`.
- **`testing/parity.test.ts`:** confirms `SlackNotificationAdapter` passes the notification contract suite alongside Resend and SMTP.

### 5.3 `packages/adapters/adapter-slack` (ticket 03)

Still Apache-2.0, importing only `@ostra/adapter-sdk`, `@ostra/protocol` and `zod` (zero Slack SDK dependencies, Q395). Extends the existing package:

- **`slack-adapter.ts` (`SlackNotificationAdapter`):**
  - Reads `recipient.slackUserId` from `NotificationRecipient` (updated from the temporary field/shape if any), enforces `mrkdwn: false`, `unfurl_links: false`, `unfurl_media: false` for F-057 DMs, keeps `capabilities = { channels: ["slack"], edits: true }`, passes `notification-suite.ts` completely.
  - Shares the per-workspace rate budget keyed by SHA-256 digest of the token (never the raw token), with dedicated Tier 3 pacing for `chat.update` (honouring 429 `Retry-After`).
- **`client.ts` (extended, every response validated with `z.looseObject`):**
  - `slackOpenConnection({ apiUrl, appToken })` (`apps.connections.open`, `Authorization` header only)
  - `slackUserInfo({ apiUrl, token, userId })` (`users.info`)
  - `slackLookupByEmail` updated to return `isEmailConfirmed`, `isRestricted`, `isUltraRestricted`, `isStranger`, `isBot`, `deleted`
  - `slackListChannels`, `slackChannelInfo`, `slackThreadReplies`
  - `slackPostMessage` and `slackUpdateMessage` extended with optional `threadTs`, `blocks`, `mrkdwn`, `unfurlLinks: false`, `unfurlMedia: false`
  - `slackPostEphemeral`
  - `slackOpenView` (`views.open`)
  - `slackSetAgentSessionStatus` (`processing` | `active` | `suspended` | `closed`) and `slackRenameAgentSession`
  - `slackRequestUserAuth` (`apps.user.connection.requestAuth`)
  - `slackRefreshAppToken` (for rotating `xapp-…` tokens)
- **`verify.ts` (new):**
  - `verifySlackSignature({ rawBody, timestampHeader, signatureHeader, signingSecret, nowSeconds })`: rejects missing headers, non-integer timestamps, timestamps >300s from `nowSeconds`, or HMAC-SHA256 mismatch via `timingSafeEqual` over `v0:<ts>:<rawBody>`.
- **`socket-mode.ts` (new):**
  - `createSlackSocketClient({ apiUrl, appToken, onEnvelope, onStateChange, clock, logger })` on Node 22's built-in `WebSocket`:
    - calls `slackOpenConnection` → opens `wss://` (or `ws://` against fake);
    - parses `hello`, `disconnect` (`warning`, `refresh_requested`, `link_disabled`), `events_api`, `interactive` envelopes with `z.looseObject`;
    - invokes `onEnvelope(envelope)` and sends `JSON.stringify({ envelope_id })` **only** after `onEnvelope` resolves `{ ack: true }` (ADR 0011);
    - on `disconnect(warning)` or `refresh_requested`, opens a replacement connection cleanly before closing the old one (zero-drop handover); on `link_disabled`, stops reconnecting and reports `link_disabled`; on unexpected close, reconnects with exponential backoff + jitter;
    - never logs `appToken`, `wss://` ticket query string or message bodies.
- **`manifest.ts` (new):**
  - `buildSlackManifest({ appName, publicUrl, transport })`: produces the exact JSON/YAML manifest for Socket Mode (`settings.socket_mode_enabled: true`) or HTTP mode (`event_subscriptions.request_url`, `interactivity.request_url`), with `features.agent_view`, `features.user_connections` (`is_enabled: true`, `auth_hosts` when public URL is set), `features.app_home` (`messages_tab_enabled: true`, `messages_tab_read_only_enabled: false`, `agent_tasks_enabled: false`), no `code_channels`, bot scopes `chat:write`, `app_mentions:read`, `im:history`, `users:read`, `users:read.email`, `assistant:write`, optional `bot_optional`: `channels:history`, `groups:history`, and event subscriptions `app_mention`, `message.im`, `message.channels`, `message.groups`, `agent_session_stopped`, `user_connection`, `app_home_opened`.
- **`mrkdwn.ts` & `blocks.ts` (new):**
  - `decodeSlackText(raw)` decoding `<@U…>`, `<#C…|name>`, `<url|label>`, `<url>`, `&amp;`, `&lt;`, `&gt;` into plain text (stripping leading bot mention when parsing commands).
  - Pure Block Kit builders (`renderStatusCard`, `renderNeedsYouThreadCard`, `renderAnswerModal`, `renderProjectPicker`, `renderConnectPrompt`), each returning `{ text, blocks }` where `text` is a concise plain-text mobile fallback (`§9`), button `value`s carry opaque JSON/IDs only (never secrets), and no unfurling is enabled.

### 5.4 `packages/domain` (ticket 04)

- **Notifications & F-057 (`notifications/choices.ts`, `notifications/slack.ts`, `use-cases/notifications.ts`):**
  - `notificationChannels` becomes `["panel", "tracker", "email", "slack"] as const`; `defaultChoice(kind, "slack")` is `false` for every kind; `choiceLocked` remains panel-only; `channelsFor` accepts `slackOn: boolean`.
  - `fanOutNotification` checks whether the organization has at least one `active` `SlackInstallation` (one query) and passes `slackOn`; `adapterNameOf("slack", provider)` returns `"slack"`.
  - `editableChannels = ["tracker", "slack"] as const`, with a test asserting every `NotificationAdapter` declaring `edits: true` is included; `closeNotificationsInTx` writes edit deliveries for every sent `tracker` and `slack` notification.
  - `DeliverySkipReason` gains `"slack-off"` ("Slack is off.") and `"no-slack-account"` ("The member has no Slack account."); `SKIP_WORDS` carries both.
  - Pure `renderSlackDm(input)` implementing ADR 0050's strict metadata-only rule (heading, organization, project, task title & key, one line, panel URL — never ticket bodies, diffs, logs, plans or raw commands).
- **Installations (`use-cases/slack-installation.ts`, `SlackConnectKit` port + fake kit in `domain/testing/`):**
  - `connectSlackSocketMode` (org admin): validates bot token (`auth.test`) + app-level token (`apps.connections.open`), enforces one installation per `(organizationId, teamId)` (refusing duplicates naming the existing one), stores tokens as `SecretRef`s (`slack-bot-token`, `slack-app-token`, optional `slack-refresh-token`, `slack-app-refresh-token`), activates the installation, audits `slack.installed`.
  - `startSlackOAuthInstall` / `completeSlackOAuthInstall` (org admin): OAuth v2 over HTTPS with 32-byte `oauthStateHash` (10-min TTL), optional HTTP mode `signingSecretSecretRef`, enforces `(organizationId, teamId)` uniqueness, audits `slack.installed`.
  - `refreshSlackTokens`: refreshes rotating bot or app-level tokens within `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` (default 10) of expiry and once on `token_expired`, writing the new access + single-use refresh token in one transaction; refusal marks `failed` and audits `slack.failed`.
  - `recheckSlackInstallation`, `disableSlackAgentSessions` (on `feature_disabled`/`missing_scope`/`not_allowed_token_type`), `disconnectSlackInstallation` (deletes every secret ref for that installation, sets `revoked`, keeps workspace name for history, audits `slack.disconnected`).
  - `slackStateOf(row)` discriminated union (`pending` | `active` | `failed` | `revoked`) with exhaustive tests.
- **Verified links & email fallback (`use-cases/slack-links.ts`):**
  - `createSlackLinkState` (from Slack `user_connection` or Account › Slack), `confirmSlackLink` (verifies single-use SHA-256 hash, TTL, active membership, writes `SlackLink`, audits `slack.linked`), `unlinkSlackAccount` (deletes `SlackLink`, audits `slack.unlinked`), `resolveSlackActor` (returns `{ kind: "linked", memberId }` or `{ kind: "unlinked" }` or `{ kind: "ignored", reason: "bot" | "outsider" }` — never uses email matching).
  - `matchSlackIdentityForDm` (F-057 only): checks `SlackLink` first; if unlinked, uses `SlackIdentity` cache or calls `users.lookupByEmail`, accepting **only** when `isEmailConfirmed === true && !isRestricted && !isUltraRestricted && !isBot && !deleted && !isStranger` (Q398).
- **Project channels & commands (`use-cases/slack-channels.ts`, `slack/commands.ts`):**
  - `bindSlackChannel` (project admin): refuses binding a private channel (`isPrivate: true`) to an open project (`project.access !== "restricted"`), requires `confirmPrivateAccess: true` on a restricted project (Q399), audits `slack.channel-bound`.
  - `unbindSlackChannel` (project admin): removes binding without touching tasks, audits `slack.channel-unbound`.
  - `parseSlackCommand(decodedText)`: parses `@ostra <prompt>`, `/ostra <prompt>`, `@ostra refine <prompt>`, `stop:`/`interrupt:` steer prefixes, and DM `[project-slug]` / `in <project>:` prefixes — pure, with tests for shell metacharacters, code blocks and 64 KiB payloads.
  - `decideSlackMessage({ installation, actor, channel, thread, project, liveTask, accessibleProjects, lastProjectId })`: pure decision union (`start-code` | `start-refine` | `pick-project` | `steer` | `reopen` | `answer-question` | `prompt-connect` | `prompt-bind` | `ignore`).
- **Audit actions:** `slack.installed`, `slack.token-refreshed`, `slack.failed`, `slack.disconnected`, `slack.linked`, `slack.unlinked`, `slack.channel-bound`, `slack.channel-unbound`, `slack.command`, `slack.ignored-external`.
- **Docs in the same commit:** `context/domain-model.md` gains Slack installation, Slack link, Project channel and Slack task thread.

### 5.5 `apps/core` (tickets 05 and 06)

**Ticket 05 (Socket Mode supervisor, HTTP events & reconnect catch-up):**
- `apps/core/src/slack/socket-supervisor.ts`: watches active `socket_mode` installations across organizations, opens ≤2 Socket Mode connections per core replica (staying under Slack's 10-connection cap via instance-coordinated slot count), handles token refresh before reconnect, closes sockets immediately on disconnect/revoke, updates `socketConnectedAt` / `socketLastError`.
- `apps/core/src/webhooks/slack.ts`: HTTP mode endpoints `POST /webhooks/slack/:installationId/events` and `POST /webhooks/slack/:installationId/interactivity` — reads raw body before JSON parse, runs `verifySlackSignature` against the installation's `signingSecretSecretRef`, answers `url_verification`, ignores non-task `message.channels`/`message.groups` before DB insert, writes `SlackInboundEvent` by `deliveryKey` and enqueues `slack.inbound` job, returns HTTP 200 within 3s.
- Durable inbox & fast drop: both Socket Mode and HTTP mode run the exact same `ingestSlackEnvelope` helper — dropping non-task channel history messages in memory before any DB write, saving `SlackInboundEvent (installationId, deliveryKey)` in Postgres and enqueueing `slack.inbound` **before** returning `{ ack: true }` (ADR 0011). Duplicate `deliveryKey` is a no-op ack.
- `apps/core/src/slack/catch-up.ts`: on Socket Mode reconnect after a drop (and on core startup), iterates open `SlackTaskThread`s for that installation and calls `conversations.replies(channelId, threadTs, oldest: lastCaughtUpTs)` to enqueue any missed user replies using the same `event:<channel>:<ts>` dedupe key.
- 5-minute `slack.token-check` job refreshes rotating bot and app-level tokens within `OSTRA_SLACK_TOKEN_REFRESH_MINUTES`.

**Ticket 06 (Conversations, status messages, buttons, modals & F-057 DMs):**
- `apps/core/src/slack/conversations.ts`: processes `slack.inbound` jobs for `app_mention`, `message.im`, `message.channels`/`groups` (matching threads only), `user_connection` (calls `slackRequestUserAuth` with single-use `auth_url`), and `agent_session_stopped` (verifies `SlackLink` + stop permission → calls F-025 stop use case). Starts tasks (`createTask` with Slack origin metadata), steers (F-024), reopens (F-032/F-033), answers open free-text questions, or sends one Connect/Bind prompt.
- `apps/core/src/slack/status-updater.ts`: subscribes to task milestone notices (queued, turn started/ended, needs-you, checks, PR opened, merged, stopped, failed); coalesces edits per `SlackTaskThread` to ≥3s; schedules `chat.update` through `adapter-slack`'s per-workspace Tier 3 rate budget; calls `agents.sessions.setStatus` (with 45-minute heartbeat while `processing` to beat Slack's 1-hour timeout) and `agents.sessions.rename`; automatically disables `agentSessionsEnabled` on `missing_scope` / `feature_disabled` / `not_allowed_token_type`.
- `apps/core/src/slack/interactions.ts`: handles `block_actions` (needs-you approval/question/plan/draft buttons and DM project picker) and `view_submission` (free-text answer modal). Verifies `SlackLink`, project access and `authorized_users` (`§6`), executes the needs-you answer or opens `views.open` within 3 seconds, and updates the `SlackThreadCard` immediately.
- `apps/core/src/notifications/slack.ts`: `createSlackChannel(deps)` wired into `apps/core/src/notifications/deliver.ts` (`case "slack":`) for F-057 one-way DMs and edits on answer/dismissal, supporting needs-you, team, budget, runner, preview and Claude token notices through the existing safe loaders; handles `token_expired` with one refresh + retry, 429 `Retry-After` without blocking panel/email/tracker, and `no-slack-account` skip.
- **No log line** carries a token, signing secret, state nonce, email address or Slack message body.

### 5.6 `packages/api` (ticket 07)

- **`routers/slack.ts`:**
  - `installations.list` (member: summaries; org admin: management metadata — never secret values)
  - `installations.manifest` (org admin: generates Socket Mode or HTTP mode manifest JSON/YAML from `OSTRA_PUBLIC_URL`)
  - `installations.connectSocketMode` (org admin), `installations.startOAuth` (org admin), `installations.completeOAuth` (callback), `installations.check` (org admin), `installations.sendTestDm` (org admin), `installations.disconnect` (org admin)
  - `links.listMine` (member: linked status per active workspace + email-matched DM status), `links.createHandOff` (member: private-URL link hand-off), `links.confirm` (member: completes `/account/slack/link?state=…`), `links.unlink` (member)
  - `channels.available` (project admin: calls `conversations.list` for a chosen installation, marking `isPrivate` and whether already bound), `channels.list` (project member), `channels.bind` (project admin, requiring `confirmPrivateAccess` for private channels on restricted projects), `channels.unbind` (project admin)
- **`services/slack-connect.ts`:** implements `SlackConnectKit` on `adapter-slack`, wired in `runtime.ts`.
- **`notifications.preferences.get/.save`:** uses `notificationChannels` (4 channels), returns `slackOn` and the member's link/email-match status per workspace.
- **Task detail payloads:** include `slackThread: { workspaceName, channelName, originKind, threadUrl } | null` when the task has a `SlackTaskThread`.
- **Web callback routes** (ticket 07 / 09): `apps/web/src/app/api/slack/oauth/callback/route.ts` (OAuth v2 consent return) and `apps/web/src/app/(panel)/account/slack/link/page.tsx` (signed-in confirmation for standardized app auth).
- **Isolation:** `every-record.test.ts` covers `SlackInstallation`, `SlackIdentity`, `SlackLink`, `SlackLinkState`, `SlackProjectChannel`, `SlackTaskThread`, `SlackThreadCard`, `SlackInboundEvent`.

### 5.7 Settings

| Setting | Default | What it does |
|---|---|---|
| `OSTRA_SLACK_API_URL` | `https://slack.com/api` | Slack Web API root (pointed at the fake Slack in tests and CI) |
| `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` | `10` | How early rotating bot or app-level tokens refresh *(working value)* |
| `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA` | `2` | Maximum Socket Mode WebSocket connections per core replica per installation (stays under Slack's 10-connection cap) |

A fresh install with only the required settings has Slack off, opens zero WebSockets, and works identically to milestones 1 to 14.

---

## 6. The capabilities row

`SlackNotificationAdapter` implements `NotificationAdapter` (`packages/adapter-sdk/src/notification/base.ts`) alongside the panel, tracker, Resend and SMTP adapters:

| Capability | Panel | Tracker | Email (Resend / SMTP) | Slack (`adapter-slack`) | Why |
|---|---|---|---|---|---|
| `channels` | `["panel"]` | `["tracker"]` | `["email"]` | `["slack"]` | fourth notification channel (ADR 0078, F-057) |
| `edits` | `true` | `true` | `false` | `true` | `chat.update` edits answered/dismissed DMs in place (`§9`) |
| Account mails | `unsupported` | `unsupported` | `true` | `unsupported` | bearer links go by email only (ADR 0050, ADR 0053) |

For two-way workspace capabilities, `SlackInstallation` tracks runtime capabilities discovered from Slack:
- `transport`: `"socket_mode"` (default) or `"http"`
- `historyReplies`: derived from granted scopes (`channels:history` / `groups:history` in `scopes`)
- `agentSessionsEnabled`: starts `true` when `assistant:write` is granted, flips `false` automatically on `feature_disabled` / `missing_scope` / `not_allowed_token_type` (`§5`, `§11`).

---

## 7. Parity

### Adapter parity

| What the feature asks | `adapter-slack` | The fake (`fake-slack/`) |
|---|---|---|
| `send` once per `idempotencyKey` | yes (`plumbing.once` + delivery row) | message store; contract suite sends key twice |
| Refused recipient without failing others | `refused` on missing/unknown `slackUserId` | refuses unknown/deactivated users |
| Rate limit as `rate-limited` with `Retry-After` | yes, per-workspace token-digest budget | on-demand 429 with `Retry-After` |
| `update` where `edits: true` | `chat.update` on `slack:<channel>:<ts>` | updates own messages only; `cant_update_message` / `message_not_found` |
| `health()` | `auth.test` | `invalid_auth` / `token_expired` controls |
| No account mail | `refuseAccountMail("slack")` → `unsupported` | contract suite account case |
| Socket Mode & HTTP signing | built-in `WebSocket` client + `verifySlackSignature` | loopback RFC 6455 WS server + `signSlackRequest` |

### Runner parity

Nothing in milestone 15 touches a runner or changes the runner protocol. No Slack token, signing secret, user ID or raw webhook payload ever reaches a runner box. Decoded Slack prompts enter tasks through the same untrusted-data task prompt / steering / reopen path that works identically on personal and pool runners across `docker`, `host` and `kubernetes`.

---

## 8. Test seams

- **Postgres:** milestone 1's helper (one database per test file); `every-record.test.ts` asserts isolation across a second organization for all 8 Slack tables.
- **Fake Slack (`packages/adapter-sdk/src/testing/fake-slack/`):** single in-process loopback HTTP + RFC 6455 WebSocket fake used by `adapter-slack`, `apps/core`, `packages/api`, browser specs and the scripted CI run. Supports multiple workspaces (two fake instances for multi-workspace Q396 tests), free-workspace `feature_disabled` switch, 429 injection, single-use refresh tokens, `trigger_id` 3-second expiry, Socket Mode `disconnect` signals and HTTP HMAC signing.
- **Fake `SlackConnectKit`** in `packages/domain/src/testing/` for pure domain use-case tests without sockets.
- **Clock:** `Clock` port drives the 10-minute link/OAuth state TTL, 5-minute HTTP replay window, 3-second `trigger_id` expiry, 3-second `chat.update` coalescing, 45-minute session heartbeat, and 10-minute token refresh window.
- **Untrusted text:** every command, thread reply, status card and DM test includes Slack markup (`<@U123>`, `<#C123|ops>`, `<https://evil.test|click>`, `&amp;`, `&lt;script&gt;`), shell metacharacters (`$(rm -rf /)`, `` `id` ``), prompt-injection strings and 64 KiB bodies, asserting literal decoding, `unfurl_links: false`, `unfurl_media: false`, `mrkdwn: false` on F-057 DMs, and zero secret or content leaks in logs.
- **People & access:** linked project member, linked non-member on a restricted project (refused), unlinked workspace member (one Connect prompt), bot user (ignored), Slack Connect outsider (`is_stranger: true` or foreign `team_id`, ignored), linked member of another organization (ignored).

---

## 9. Every ticket's checks and commit

- **Checks once, then push:** `pnpm typecheck`, `pnpm lint` and `pnpm test` for the touched packages and their direct consumers when a shared type changes. `pnpm check:licenses` passes.
- **The whole-repo checks** for tickets touching the schema, credentials, inbound webhooks or untrusted input: 01, 03, 04, 05, 06 and 07.
- **Browser specs run once** at the launch gate's Proof run; tickets 09 and 10 run their own spec files locally before pushing.
- **Proof:** each condition's test is named with its key (`it("F-167/c1: ...")`); no proof file.
- **No secret in the commit,** and no token, signing secret, state nonce, email or Slack text in any log line.
- **Dependencies:** none (section 10).
- **Stage only the ticket's own paths,** no `git add -A`, no stash, a gitmoji message ≤50 chars, no AI attribution; rebase onto `origin/main`, push to `origin main`.
- **Work in a worktree** from `origin/main`; kill every process started; remove the worktree at the end.
- Update the ticket's `Status:` and add the commit hash under `## Comments`.

### 9.1 How each condition gets proved

A condition's key is its sentence's place in its row's "done when" (`context/features.md`).

- **F-057** (`c1..c9`):
  - **c1** install & read-back (01, 04, 07, 09)
  - **c2** secrets as references only, disconnect deletes all (01, 03, 04, 06, 07, 09)
  - **c3** Slack column off by default, panel locked on (01, 04, 06, 09)
  - **c4** DM words & ADR 0050 metadata-only plain text, no unfurls (03, 04, 06)
  - **c5** verified link first, confirmed-email fallback, `no-slack-account` skip (03, 04, 06, 09)
  - **c6** once per key, edit in place on answer/dismissal (02, 03, 04, 06)
  - **c7** 429 `Retry-After` isolated from other channels, rotating token refresh (03, 04, 05, 06)
  - **c8** contract suite green, off with no install, org isolation (02, 03, 04, 07)
  - **c9** live DM and edit on maintainer's workspace (13, in milestone 7 ticket 32)
- **F-167** (`c1..c7`):
  - **c1** Socket Mode default on built-in `WebSocket`/`fetch`, zero new deps (02, 03, 05)
  - **c2** one installation per `(organization, Slack workspace)` (01, 04, 07, 09)
  - **c3** ≤2 sockets/replica under 10 cap, `hello`/`disconnect`/backoff reconnect (02, 03, 05)
  - **c4** HTTP mode HMAC-SHA256 verification, 5-min window, `url_verification` (02, 03, 05)
  - **c5** `SlackInboundEvent` saved before `envelope_id` / HTTP 200 ack (<3s), dedupe (01, 05)
  - **c6** reconnect catch-up via `conversations.replies` without duplicates (02, 05)
  - **c7** live Socket Mode event & interaction behind NAT (13, in milestone 7 ticket 32)
- **F-168** (`c1..c6`):
  - **c1** verified `SlackLink` + project access required for all actions; email never authorizes (01, 04, 06)
  - **c2** standardized app authentication (`user_connection` → `requestAuth` → panel confirm) (02, 03, 04, 06, 07, 09)
  - **c3** Account › Slack link/unlink & private-URL hand-off; unlink stops actions immediately (04, 07, 09)
  - **c4** bots and Slack Connect outsiders ignored with audit count only (03, 04, 06)
  - **c5** unlinked workspace member gets at most one Connect prompt (04, 06)
  - **c6** cross-organization Slack link isolation (01, 04, 07)
- **F-169** (`c1..c7`):
  - **c1** bind/unbind project channels on Project › Settings › Slack channels (01, 04, 07, 10)
  - **c2** `@ostra` / `@ostra refine` in bound channel starts task; unbound channel answers once (04, 06)
  - **c3** private channel restricted to restricted projects with admin confirmation (01, 04, 07, 10)
  - **c4** DM starter: immediate when unambiguous, else project picker (last project first) (03, 04, 06)
  - **c5** Slack markup decoded to untrusted data block; outbound unfurls disabled (03, 04, 06)
  - **c6** task Slack origin/thread link in panel; no Slack content in logs (06, 07, 10)
  - **c7** scripted end-to-end flow on fake Slack + Postgres in CI (12)
- **F-170** (`c1..c6`):
  - **c1** single status card in thread with title, driver, milestone, PR links & mobile `text` fallback (03, 06)
  - **c2** milestones edit that one card via `chat.update` (no streaming) (06)
  - **c3** ≥3s per-task coalescing + per-workspace Tier 3 rate budget across 20 active tasks (03, 06)
  - **c4** `agents.sessions.setStatus` (with <1h heartbeat) & `rename` when supported (02, 03, 06)
  - **c5** native Stop (`agent_session_stopped`) stops task for authorized linked member (02, 06)
  - **c6** automatic fallback to status card on `missing_scope` / `feature_disabled` / `not_allowed_token_type` (02, 06)
- **F-171** (`c1..c5`):
  - **c1** thread reply steers running/idle task (`stop:`/`interrupt:` or project default, takeover) (04, 06)
  - **c2** thread reply reopens completed/merged/stopped task on its branches (06)
  - **c3** works without `@ostra` in DMs and with `bot_optional` history scopes, and always with `@ostra` (03, 05, 06)
  - **c4** non-task `message.channels`/`groups` events dropped before storing any text (05)
  - **c5** unlinked, bot, outsider and non-member replies never steer or reopen (04, 06)
- **F-172** (`c1..c6`):
  - **c1** needs-you posts a new Block Kit card in thread with plain-text mobile fallback (03, 06)
  - **c2** thread card shows options/approval summary (no secrets) vs F-057 DM metadata-only rule (03, 04, 06)
  - **c3** opaque button IDs, `SlackLink` + project access + `authorized_users`, answered within 3s (03, 06)
  - **c4** answer/dismissal in Slack or panel edits both thread card and every sent F-057 DM (04, 06)
  - **c5** "Answer…" opens modal via `views.open` (<3s `trigger_id`) + `view_submission`, or thread reply answers (02, 03, 06)
  - **c6** live needs-you button answer and card/DM edit on maintainer's workspace (13, in milestone 7 ticket 32)

---

## 10. Dependencies

**None** (Q395). Both the Slack Web API client and the Socket Mode client run on Node 22's built-in `fetch` and `WebSocket`, validated with Zod (`z.looseObject` for Slack vendor payloads, strict schemas for ostra-owned config). The loopback test WebSocket server in `packages/adapter-sdk/src/testing/fake-slack/` uses Node's built-in `node:http` and `node:crypto` only. A builder who wants a dependency asks the maintainer first (`AGENTS.md`).

---

## 11. What research leaves unverified, and how this spec handles it

`research/slack-talk-to-ostra.md` §11 lists nine open facts; none is assumed true in the build:

| Open fact | How the build handles it | Owner |
|---|---|---|
| Whether an organization's own internal app may create code channels today (§4, §5) | Excluded from v1 (ADR 0078); thread-based sessions are the v1 shape | ADR 0078 |
| Which agent features a free workspace gets: sessions, stop button, streaming, plan blocks (§5) | Core builds on plain messages, threads and Block Kit buttons; `agents.sessions.*` runs opportunistically and disables itself per installation on `missing_scope` / `feature_disabled` / `not_allowed_token_type` | 03, 06, 13 |
| Whether a manifest ostra ships counts as "Commercial Distribution" once commercial licenses are sold (§8) | Each organization creates and owns its own internal app; ostra receives no Slack data; maintainer legal check before any paid license includes Slack | 13 |
| Whether OAuth's HTTPS redirect may point at a host only the browser can reach (§7) | Socket Mode with pasted bot + app-level tokens needs no OAuth redirect; OAuth v2 is optional beside it | 07, 09, 13 |
| Whether an `auth_url` for standardized app authentication may be a private host (§6) | Opened by the member's browser; Account › Slack's one-time link hand-off is the fallback; live check tests a private/VPN URL | 06, 07, 09, 13 |
| Whether `users.info` returns an external member's email (§6) | Every Slack Connect user (`is_stranger` or foreign `team_id`) is treated as external and ignored for actions and email matching unless explicitly linked | 03, 04, 06 |
| `agents.sessions.setStatus`'s "Special" limit has no number (§9) | Called only on coarse state transitions (`processing`, `suspended`, `active`, `closed`) plus a 45-min heartbeat, under shared 429 `Retry-After` handling | 03, 06 |
| Whether Delayed Events applies to Socket Mode (§1) | Core never relies on it; on reconnect, open task threads catch up via `conversations.replies` (Tier 3 for internal apps) | 05 |
| How Socket Mode routes across replicas and retries unacknowledged envelopes (§1) | Core persists every event by `event_id` (or interactive delivery key) in Postgres before acking `envelope_id` (ADR 0011), and caps at ≤2 sockets per replica under Slack's 10-connection cap | 05 |

**Open questions this spec raises** (in `context/open-questions.md`, each with its default, which the spec builds; nothing waits on them): Q395 (built-in `fetch` + `WebSocket` vs `@slack/*` SDKs), Q396 (one installation per `(organization, Slack workspace)`), Q397 (`bot_optional` `channels:history`/`groups:history` with immediate drop of non-task messages), Q398 (verified `SlackLink` for actions, confirmed-email fallback for F-057 DMs only), Q399 (private channels restricted to restricted projects with admin confirmation), Q400 (DM starter immediate when unambiguous else project picker remembering last project), Q401 (thread card summary vs F-057 DM metadata-only rule).

---

## 12. Builders and their tickets

Five builders: **core**, **adapters**, **api**, **web**, a **design** agent for the targets, and the **maintainer** (13). Contracts land first (01, 02); 03 and 04 follow; 05 and 07 run beside each other once 03 and 04 are in; 06 follows 05; 08 starts immediately so maintainer approval unblocks 09 and 10.

| # | Ticket | Builder | Blocked by | Visual |
|---|---|---|---|---|
| 01 | DB: Slack installations, links, project channels, task threads and inbound inbox | core | none | no |
| 02 | Adapter SDK: extend `fake-slack` with two-way Web API, Socket Mode WS server and HTTP signing | adapters | none | no |
| 03 | adapter-slack: two-way Web API client, Socket Mode client, HTTP verifier, manifest and Block Kit | adapters | 02 | no |
| 04 | Domain: Slack installations, verified links, project channels, commands and F-057 choices | core | 01, 02 | no |
| 05 | Core: Socket Mode supervisor, HTTP event endpoints, durable inbox and reconnect catch-up | core | 03, 04 | no |
| 06 | Core: Slack conversations, milestone status cards, agent sessions, buttons/modals and F-057 DMs | core | 03, 04, 05 | no |
| 07 | API: Slack installations, links, project channels, callbacks and task Slack metadata | api | 03, 04 | no |
| 08 | The design targets | design | none | yes (images) |
| 09 | Web: Organization › Slack, Account › Slack and the Notifications fourth column | web | 07, 08 approved | yes |
| 10 | Web: Project › Settings › Slack channels and the task's Slack origin link | web | 07, 08 approved | yes |
| 11 | Docs: talking to ostra in Slack and configuration reference | core | 07 | no |
| 12 | The scripted run on the fakes, and the ledger | core (lead) | 01 to 11 | no |
| 13 | The maintainer's steps and the live checks | maintainer | none | no |

**Who starts when.**
- **core** takes 01 at once, then 04 once 02 is in, then 05 → 06 once 03 and 04 land, and 11 once 07 lands.
- **adapters** take 02 at once, then 03.
- **api** takes 07 once 03 and 04 are in.
- **design** takes 08 at once; **web** waits for the maintainer's approval of 08's targets, then builds 09 and 10 once 07 lands.

---

## 13. Screens and their targets

`build-order.md`: a milestone's screens are designed first, image first, and the maintainer approves them. **Milestone 15's targets aren't drawn yet.** Ticket 08's design agent loads the `ui-taste` skill first, then `context/brand/brief.md`, `context/brand/app-design.md`, and the approved m3 (`email-settings`, `notification-settings`, `account`), m10 (compact thread) and m11 (`trackers`) targets, and draws them in `context/brand/app-targets/m15-slack/`, in the panel's graphite theme. Tickets 09 and 10 may not start before the maintainer approves them.

Written for a product person first: plain words on the surface (e.g. "Connected over Socket Mode", "Link your Slack account", "Channels ostra watches"), scopes/tokens/manifest internals behind expandable Details or a clean copy drawer, and clear explanations whenever a private channel requires a restricted project.

| Target | Screen | Pattern it follows | Ticket |
|---|---|---|---|
| `organization-slack` | Organization › Slack: connected workspaces list (one workspace clean by default, "+ Connect a workspace" for multi-workspace agencies), Socket Mode (default) vs HTTP mode, copyable app manifest, paste bot + app-level token form (and OAuth v2 over HTTPS), live socket status (`Connected`, `Reconnecting`, `HTTP mode`, `Failed`, `Revoked`), scopes & token renewal, **Send me a test message**, **Check again**, **Disconnect** | m3 `email-settings`, m11 `trackers` | 09 |
| `account-slack` | Account › Slack (linked status per workspace, **Link Slack account** with private-URL hand-off, `/account/slack/link` confirmation card, **Unlink**) and the fourth **Slack** column on Account › Notifications (off by default, linked/email-matched status line, disabled/off note when Slack isn't connected) | m3 `account` (GitHub link), m3 `notification-settings` | 09 |
| `project-slack-channels` | Project › Settings › Slack channels: bound channels list (workspace, `#channel`, public/private badge, **Unbind**), **Bind a channel** picker, the restricted-project confirmation modal for private channels (and disabled/explained state on open projects), plain-word guide to `@ostra`, `@ostra refine` and optional unmentioned thread replies | m13 `boards-github-mapping`, project settings | 10 |
| `task-from-slack` | A task started from Slack: compact thread origin line ("Sam started this from `#backend` in Acme's Slack" / "in a Slack DM" with link to Slack thread), Slack thread link in Properties, and "Answered by Sam in Slack" on a resolved needs-you item | m10 compact thread, m14 `task-from-issue-command` | 10 |
| `slack-thread-cards` | Visual spec for Slack-side Block Kit surfaces: the milestone-edited status card (`Working`, `Needs you`, `PR opened`, `Merged`), needs-you approval and question cards with opaque-ID buttons, edited answered state, DM project picker, and one-time Connect prompt | ostra voice & calm density (`brand/brief.md`) | 08 (guides 03, 06) |

---

## 14. Glossary and domain model

Added or updated with this spec, in `context/GLOSSARY.md`:
- **Slack installation** (updated from post-v1): one organization's own Slack app connected to one Slack workspace (`(organizationId, teamId)`), over Socket Mode by default or HTTP mode over HTTPS.
- **Slack link** (new): a verified binding between a Slack user in an installation and an ostra member, required for every inbound Slack action.
- **Slack identity** (updated from post-v1): a cached confirmed-email match used only as a fallback for one-way F-057 notification DMs when a member has no Slack link.
- **Project channel** (new): a Slack channel bound by a project admin to an ostra project; private channels may bind only to restricted projects.
- **Slack task thread** (new): the Slack channel or DM thread tied to a task, together with its single milestone-edited status message and optional Slack agent session.

Ticket 04 updates `context/domain-model.md` with these five concepts and their lifecycle states.
