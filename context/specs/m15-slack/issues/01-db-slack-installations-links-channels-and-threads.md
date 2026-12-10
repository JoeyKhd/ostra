# 01: DB: Slack installations, links, project channels, task threads and inbound inbox

Status: ready-for-agent
Builder: core
Blocked by: none
Features: F-057 (c1, c2, c3, c8), F-167 (c2, c5), F-168 (c1, c6), F-169 (c1, c3), F-170 (c1)
Packages: `packages/db`, `packages/protocol`
Spec: `../spec.md`, section 5.1; ADR 0078

## What to build

One migration after the latest on `main`, `<timestamp>_slack_two_way`, building additively on `20261205100000_slack_installation` (which already added `NotificationChannel.slack`, `SlackInstallState`, `SlackInstallation` and `SlackIdentity`):

- Add enum `SlackTransport` (`socket_mode`, `http`).
- Alter `SlackInstallation`:
  - relax `organizationId` unique to `@@index([organizationId])` plus partial unique index `UNIQUE ("organizationId", "teamId") WHERE "teamId" IS NOT NULL` (Q396), and add `@@unique([id, organizationId])`;
  - make `clientId` and `clientSecretSecretRef` nullable (Socket Mode manual token paste needs no OAuth app credentials);
  - add `transport` (`SlackTransport @default(socket_mode)`), `appTokenSecretRef`, `appTokenRefreshSecretRef`, `appTokenExpiresAt`, `signingSecretSecretRef`, `agentSessionsEnabled` (`Boolean @default(true)`), `socketConnectedAt`, `socketLastError` (every secret column holds a `SecretRef` with a `///` doc line).
- Alter `SlackIdentity`: add nullable `installationId` (FK to `SlackInstallation(id, organizationId)` onDelete Cascade) and `emailConfirmed` (`Boolean @default(true)`), relaxing uniqueness to support multiple installations per organization while preserving existing rows.
- Add tables, each carrying `organizationId` and composite FKs where scoped to a project/task/installation:
  - `SlackLink` (`slack_link`): verified `(installationId, slackUserId)` ↔ `memberId` binding;
  - `SlackLinkState` (`slack_link_state`): single-use signed auth hand-off (`stateHash` unique, `expiresAt`, `consumedAt`);
  - `SlackProjectChannel` (`slack_project_channel`): `(installationId, slackChannelId)` ↔ `projectId`, `isPrivate`, `privateAccessConfirmedAt`, `privateAccessConfirmedByMemberId`, `boundByMemberId`;
  - `SlackTaskThread` (`slack_task_thread`): `taskId @unique`, `(installationId, slackChannelId, threadTs)` unique, `originKind`, `statusMessageTs`, `lastStatusUpdatedAt`, `lastCaughtUpTs`, `agentSessionStatus`, `agentSessionHeartbeatAt`;
  - `SlackThreadCard` (`slack_thread_card`): `(taskThreadId, needsYouItemId)` unique, `slackChannelId`, `messageTs`, `state`;
  - `SlackInboundEvent` (`slack_inbound_event`): `(installationId, deliveryKey)` unique, `eventType`, `receivedAt`, `processedAt`, `error` (no raw message body column).
- Add branded ID schemas in `packages/protocol`: `slackInstallationIdSchema`, `slackLinkIdSchema`, `slackProjectChannelIdSchema`, `slackTaskThreadIdSchema`.
- Update `packages/db/src/schema-slack.test.ts` and `packages/api/src/isolation/every-record.test.ts` (all 8 Slack tables) and commit the generated Prisma client.

## Done when

- [ ] Migration test runs over a pre-m15 database containing an existing `SlackInstallation` and `SlackIdentity`: existing rows read back unchanged, two workspaces insert for one organization, and duplicate `(organizationId, teamId)` fails (`F-167/c2`, `F-057/c1`).
- [ ] Every new table enforces organization isolation in `every-record.test.ts` (`F-057/c8`, `F-168/c6`), composite FKs prevent cross-org/cross-project references, and `SlackInboundEvent` rejects duplicate `(installationId, deliveryKey)` (`F-167/c5`).
- [ ] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [ ] Committed as `✨ add two-way Slack schema and branded IDs`.

## Comments
