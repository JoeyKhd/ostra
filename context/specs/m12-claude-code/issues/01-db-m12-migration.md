# 01: DB: the milestone 12 migration

Status: done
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

- [x] The migration's test runs it over a milestone 11 database with profiles, sessions, turns, held turns and settings rows: every row reads back unchanged, every profile reads `paidBy: key` and `agentOptions: {}`, the new columns start null, two `ClaudeSubscription` rows with unknown accounts for one member are kept while a known account twice for one member is refused and once each for two members is kept, deleting a subscription sets the sessions', turns' and tasks' references null, and a `HeldTurn` with neither or both of `budgetId` and `heldForUsageLimit` is refused. The test is named for F-018 (`F-018: the milestone 12 migration …`); no condition is this ticket's alone.
- [x] The isolation test passes with `ClaudeSubscription`, `ClaudeSubscriptionProject`, `ClaudeSignIn` and `AgentImage` covered.
- [x] `pnpm db:migrate` on a copy of the previous migration set is clean.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add the Claude Code columns`.

## Comments

- 2026-12-09, runner (the agent and runner line): built as `✨ add the Claude Code columns`. Migration `20261209300000_claude_code`; tests in `packages/db/src/schema-m12.test.ts` (`F-018: the milestone 12 migration …` four times: adds only, applies fresh with nothing left to diff, over a milestone 11 database, and the isolation suite's builders). Readings and differences:
  - **The held turns get a table of their own, `UsageLimitHeldTurn` (`usage_limit_held_turn`)**, in `HeldTurn`'s shape without a budget. The code reads `HeldTurn.budgetId` as always set: `packages/api/src/routers/review.ts` reads `heldTurn.budget.projectId`, `spend.ts` groups by it, and `domain/src/use-cases/budget-notices.ts` re-gates each held row against its budget. So the done-when's check on `HeldTurn` became: a turn held at a limit is kept with no budget, and `held_turn` still refuses one without a budget.
  - **Foreign keys that set null** (`Session.paidByMemberId`, `Session.claudeSubscriptionId`, `Turn.claudeSubscriptionId`, `Task.claudeSubscriptionPinId`) are single-column, to `member(id)` and `claude_subscription(id)`: Prisma can't declare `ON DELETE SET NULL` on one column of a composite key, and nulling both would null `organizationId`. The cascades (`ClaudeSubscription`, `ClaudeSubscriptionProject`, `ClaudeSignIn`, `AgentImage`) use the composite keys.
  - **`Runner.agents`** is its own column: milestone 5's `capabilities` holds what the executor can do, not its agents.
  - **Two `ostra:` checks:** a subscription's `endedAt` and `endedReason` are set together, and `position` is never negative. `name` has no length in the database: the email it starts as can be longer than 40, so the domain cuts it.
  - **`src/enums.ts`** maps `AgentPaidBy`, `ClaudeLimitWindow` and `ClaudeUsageStatus` to the protocol in ticket 02's commit, which adds the protocol's side.
  - **`CommandKind`** gains `agent_prepare` and `credentials_changed`, protocol minor 11's two commands (ticket 02), so the outbox can hold them; `src/enums.ts` maps them in ticket 02's commit.
  - **`subscription_unavailable`** joins every exhaustive table: the domain (`needs-you-items.ts`: one open per task, answered by no turn, no mail of its own yet; the Linear words `other`), the API's `needs-you-view.ts` (a plain detail until ticket 13) and the panel's words (`home.reason.subscriptionUnavailable`, `tasks.needsYouReason.subscriptionUnavailable`, from the targets' Q366 copy; ticket 20 owns the final row). The audit actions name a new kind, `claude-subscription` (`audit.kind.claudeSubscription`), and `claude.token_issued`, `claude.moved_on` and `claude.pin_changed` name the task.
  - **Milestone 7's migration test** strips the three new `task` columns as it already did `previewId`.
