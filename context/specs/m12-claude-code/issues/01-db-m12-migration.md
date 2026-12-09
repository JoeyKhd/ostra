# 01: DB: the milestone 12 migration

Status: ready-for-agent
Builder: core
Blocked by: none
Features: F-018
Packages: `packages/db`
Spec: `../spec.md`, section 5.1; ADR 0062

## What to build

One migration after the latest on `main`, `<timestamp>_claude_code`, and the Prisma schema beside it, each new column with its doc comment:

- **`ClaudeSubscription`**, several per member (a composite foreign key to `Member`, `onDelete: Cascade`; an index on `organizationId`, `memberId`, `position`): `name`, `position`, `useFor` (`ClaudeSubscriptionScope`, default `all_projects`), `tokenSecretRef`, `method` (`ClaudeConnectMethod`), `accountId` and `accountEmail` (null when unknown), unique on (`organizationId`, `memberId`, `accountId`) so a known account is refused twice for one member and unknown ones aren't, `plan`, `connectedAt`, `expiresAt`, `endedAt`, `endedReason` (`ClaudeTokenEnd`), `expiryNoticeAt`; the last figures `fiveHourUsed`, `sevenDayUsed` (Float, 0 to 1), `fiveHourResetAt`, `sevenDayResetAt`, `usageStatus` (`ClaudeUsageStatus`), `overageInUse`, `usageAt`; the last limit `limitedUntil`, `limitWindow` (`ClaudeLimitWindow`). The doc comment says the token is only ever a `SecretRef`, and the name, account, figures and limit are the member's alone.
- **`ClaudeSubscriptionProject`**: `subscriptionId`, `projectId`, unique on the pair, cascading from both.
- **`ClaudeSignIn`**, a sign-in in progress, in `OAuthState`'s shape without a connection: `memberId`, `authSessionId`, `renewsSubscriptionId` (null, `onDelete: Cascade`), `stateHash` (unique), `codeVerifierSecretRef`, `expiresAt`, `usedAt`.
- **`AgentProfile.paidBy`** (`AgentPaidBy`, default `key`) and **`AgentProfile.agentOptions`** (Json, default `{}`).
- **`OrganizationSetting.memberClaudeSubscriptions`** (Boolean, default `true`).
- **`Session.paidByMemberId`** (String, null; a composite foreign key to `Member`, `onDelete: SetNull`), **`Session.claudeSubscriptionId`** (String, null, `onDelete: SetNull`: the one in use) and **`Session.subscriptionModel`** (String, null).
- **`Turn.claudeSubscriptionId`** (String, null, `onDelete: SetNull`) and **`Turn.claudeSubscriptionName`** (String, null): the subscription that paid the turn.
- **`Task.claudeSubscriptionPinId`** (String, null, `onDelete: SetNull`; null is Automatic), **`Task.limitResetAt`** (DateTime, null) and **`Task.limitWindow`** (`ClaudeLimitWindow`, null).
- **`HeldTurn`**: `heldForUsageLimit` (Boolean, default false) and `budgetId` nullable, with a check constraint that exactly one of the two is set. If the code reads `budgetId` as always set, a table of its own in the same shape instead; say which under `## Comments`.
- **`AgentImage`** and **`Runner.agents`**, as milestone 7's first spec section 5.3 (`git show 79f49c4:context/specs/m7-launch/spec.md`), unless milestone 5's `capabilities` already holds a runner's agents.
- **Enums:** `ClaudeConnectMethod`, `ClaudeSubscriptionScope`, `ClaudeTokenEnd`, `ClaudeUsageStatus`, `ClaudeLimitWindow`, `AgentPaidBy`, `AgentImageState`; `NeedsYouReason` + `subscription_unavailable`; the audit actions of section 5.1. `src/enums.ts` maps each that crosses into `@ostra/protocol`.

Nothing is copied, rewritten or dropped.

## Done when

- [ ] The migration's test runs it over a milestone 11 database with profiles, sessions, turns, held turns and settings rows: every row reads back unchanged, every profile reads `paidBy: key` and `agentOptions: {}`, the new columns start null, two `ClaudeSubscription` rows with unknown accounts for one member are kept while a known account twice for one member is refused and once each for two members is kept, deleting a subscription sets the sessions', turns' and tasks' references null, and a `HeldTurn` with neither or both of `budgetId` and `heldForUsageLimit` is refused. The test is named for F-018 (`F-018: the milestone 12 migration …`); no condition is this ticket's alone.
- [ ] The isolation test passes with `ClaudeSubscription`, `ClaudeSubscriptionProject`, `ClaudeSignIn` and `AgentImage` covered.
- [ ] `pnpm db:migrate` on a copy of the previous migration set is clean.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add the Claude Code columns`.

## Comments
