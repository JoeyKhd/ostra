# 04: Domain: Slack installations, verified links, project channels, commands and F-057 choices

Status: ready-for-agent
Builder: core
Blocked by: 01, 02
Features: F-057 (c1..c8), F-167 (c2), F-168 (c1..c6), F-169 (c1..c5), F-170 (c1), F-171 (c1, c5), F-172 (c2, c4)
Packages: `packages/domain`, `context/domain-model.md`
Spec: `../spec.md`, section 5.4 and section 14; ADR 0078

## What to build

- **Notifications (`notifications/choices.ts`, `notifications/slack.ts`, `use-cases/notifications.ts`):**
  - Widen `notificationChannels` to `["panel", "tracker", "email", "slack"] as const`; `defaultChoice(kind, "slack")` is `false` for every kind; `choiceLocked` stays panel-only; `channelsFor` accepts `slackOn: boolean`.
  - Update `fanOutNotification` to query whether the organization has an active `SlackInstallation`, pass `slackOn`, and set `adapterNameOf("slack", provider) = "slack"`.
  - Define `editableChannels = ["tracker", "slack"] as const` (with a test verifying every `NotificationAdapter` declaring `edits: true` is listed) and update `closeNotificationsInTx` to enqueue edits for both `tracker` and `slack`.
  - Add `"slack-off"` and `"no-slack-account"` to `DeliverySkipReason` and `SKIP_WORDS`.
  - Add pure `renderSlackDm(input)` enforcing ADR 0050's strict metadata-only rule (heading, organization, project, task title & key, one line, panel URL — never ticket bodies, diffs, logs, plans or raw commands).
- **Installations (`use-cases/slack-installation.ts`, `SlackConnectKit` port + fake kit in `domain/testing/`):**
  - `connectSlackSocketMode` (org admin: verifies `auth.test` + `apps.connections.open`, enforces unique `(organizationId, teamId)` per Q396, writes `SecretRef`s only, audits `slack.installed`);
  - `startSlackOAuthInstall` / `completeSlackOAuthInstall` (HTTPS OAuth v2 with 32-byte SHA-256 `oauthStateHash`, 10-min TTL, optional HTTP `signingSecretSecretRef`);
  - `refreshSlackTokens` (within `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` or on `token_expired`, writing new access + single-use refresh token in one transaction; refusal marks `failed` and audits `slack.failed`);
  - `recheckSlackInstallation`, `disableSlackAgentSessions`, `disconnectSlackInstallation` (deletes every secret ref, sets `revoked`, audits `slack.disconnected`);
  - `slackStateOf(row)` discriminated union (`pending` | `active` | `failed` | `revoked`) with exhaustive tests.
- **Verified links & DM email fallback (`use-cases/slack-links.ts`):**
  - `createSlackLinkState`, `confirmSlackLink` (single-use SHA-256 hash, 10-min TTL, active member, audits `slack.linked`), `unlinkSlackAccount` (audits `slack.unlinked`), `resolveSlackActor` (bots & Slack Connect outsiders → `ignored`, unlinked workspace member → `unlinked`, linked → `linked`; email never authorizes actions, Q398).
  - `matchSlackIdentityForDm` (F-057 only): checks `SlackLink` first, else `SlackIdentity` / `users.lookupByEmail` only when `isEmailConfirmed && !isRestricted && !isUltraRestricted && !isBot && !deleted && !isStranger`.
- **Project channels & commands (`use-cases/slack-channels.ts`, `slack/commands.ts`):**
  - `bindSlackChannel` (project admin: refuses private channel on open project; requires `confirmPrivateAccess: true` on restricted project per Q399) and `unbindSlackChannel`.
  - Pure `parseSlackCommand` (`@ostra`, `/ostra`, `@ostra refine`, `stop:`/`interrupt:`, DM `[slug]` / `in <project>:`) and pure `decideSlackMessage` decision union.
- **Docs:** update `context/domain-model.md` with Slack installation, Slack link, Slack identity, Project channel and Slack task thread.

## Done when

- [ ] Keyed domain tests pass for `F-057/c1..c8`, `F-167/c2`, `F-168/c1..c6`, `F-169/c1..c5`, `F-171/c1`, `c5`, `F-172/c2`, `c4` (including untrusted text, shell metacharacters, private-channel refusal and cross-org isolation).
- [ ] `context/domain-model.md` updated in the same commit.
- [ ] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [ ] Committed as `✨ add Slack domain use cases, commands and choices`.

## Comments
