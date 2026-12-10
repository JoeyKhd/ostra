# Milestone 12: Claude Code

**Status:** spec, 2026-12-09. Tickets in `issues/`, one file each (`docs/agents/issue-tracker.md`).
**Milestone:** 12 (`context/build-order.md`). It's built in parallel with milestone 13 (GitHub Issues) and lands before milestone 7's launch gate, as milestones 8 to 13 do, so the gate's one Proof run, its one live demo and its security review run once, on a product that has it.
**Feature:** F-018 (Claude Code), v1. It grows F-089 (the key proxy: a member's token, and a subscription's reply headers), F-021 (agent profiles: Paid by), F-037 and F-084 (spend: subscription turns outside it), F-108 (Insights: subscription use by member), F-076 (setup: the model step done by a subscription), F-033 (reopen on another agent), F-138 (subagents: Claude Code's, inline), F-014 and F-015 (runners: an agent installed at a pin, and agent images); section 2 lists them.
**The maintainer, 2026-12-09:** "how easy is it to add claude code support now, this is a must", then "claude subsciptions should work since they work fine in claude code", then, on who pays and what admins see, "yes whatever is best", and later the same day "a member should be able to connect SEVERAL subscriptions".
**Decisions it builds on:** ADR 0006 (the rebuild template), 0018 (ACP is the agent interface), 0025 (an adapter per kind, one level deep, its contract suite), 0029 (executors and their allowed differences), 0030 (no credential in the agent's container), 0032 (ostra's own ACP driver), 0033 (any base URL and token, either API format), 0039 (sessions across boxes), 0044 (the agent's own memory off), 0046 (images; agents ostra doesn't redistribute), 0049 (declared capabilities; a repo's agent config hidden), 0055 (budgets, spend and Insights), 0059 (choosing a runner), 0066 (reasoning effort), 0067 (subagents), and **ADR 0062** (Claude Code over ACP), accepted again on 2026-12-09 and amended by this spec. No new ADR.
**Research it rests on:** `research/claude-code-acp.md` (sections 1 to 6 for 0.108.1; section 7, refreshed for 0.116.0; section 8, a member's subscription) and `research/spike-claude-code-subscription.md` (a placeholder subscription token through a recording base URL). Each fact below names its section (`§n`) or the spike.
**Built from the approved targets** in `context/brand/app-targets/m12-claude-code/` (approved 2026-12-09, its 18 choices settled as recommended), and milestone 7's runner target `app-targets/m7/runner-agents.md` (a runner's Agents section, at the adapter's pin, now 0.116.0). They supersede `app-targets/m7/agent-profile-claude-code.md` where they redraw it. *Changed 2026-12-09: the maintainer asked for several subscriptions per member after the targets were approved; another agent is redrawing Account › Claude's list, New task's Paid by choice and the thread's line when a task moves on, and the web tickets that show them (14, 15, 16 and 20) wait for that update. Where a target still draws one subscription, this spec wins.*
**Starts from** milestone 7's Claude Code tickets, `wontfix` since 2026-11-19 (`specs/m7-launch/issues/`: 01, 02, 05 to 10, 14, 15, 31, 35, 37, 38), and the first version of milestone 7's spec (`git show 79f49c4:context/specs/m7-launch/spec.md`, sections 4 to 6). Where the code built since differs from them, this spec follows the code.

Terms follow `context/GLOSSARY.md`. **Claude subscription**, **Agent image**, and, new with this spec, **Paid by** and **Usage limit**. Lifecycles follow `context/domain-model.md`; ticket 08 adds a member's Claude subscription (several per member), an agent on a runner, an agent image, and a task's wait at a usage limit.

---

## 1. What this milestone ends with

A member picks a Claude Code profile and the task runs on Claude Code as it would on OpenCode, through the same ACP driver and agent interface, paid by an Anthropic-format provider's key or by one of the member's own Claude subscriptions. The agent contract suite passes on both agents.

In more words. An admin makes a Claude Code profile in Organization › Agent profiles and chooses what pays for it: **a provider's key**, from an Anthropic-format provider, as any profile is paid; or **each member's own Claude subscriptions**. A member connects one or more in **Account › Claude**: Sign in with Claude opens claude.ai's sign-in in a new tab, Claude shows a code, the member pastes it back, and ostra keeps Claude Code's one-year token, encrypted, readable by no one; or the member pastes a token from `claude setup-token`. "Connect another subscription" adds the next the same way, and the same Claude account can't be added twice. Each subscription has a name ("Work", "Personal"), its own meters and status, and the projects it's used for; the member orders them, and tasks use them in that order. On New task, a subscription profile shows one quiet line under the box about the subscription that would pay ("Your Claude: 62% of this session · resets 15:40"), and a member with two or more subscriptions allowed for the project picks Paid by: "Automatic (Work, then Personal)", or one pinned. The task runs on whichever runner the project's rules choose, personal or pool, on any executor: the runner has Claude Code installed at its pin (or prepares it, saying so), the agent sees only a placeholder, and the runner's key proxy swaps in the token of the one subscription in use. Every reply's rate-limit headers tell the member how much of that subscription's 5-hour and weekly windows is used. When it reaches its limit, the task continues on the member's next allowed subscription ("Work reached its 5-hour limit; continuing on Personal."); only when all of them are at their limits does it say "Waiting · usage limit · continues at 15:40", hold any message sent meanwhile, and continue on its own at the earliest reset. Admins see ostra's turns and tokens per member in Insights, summed across that member's subscriptions, never a percentage or which accounts, and subscription turns cost the organization nothing. Disconnecting a subscription moves its tasks on to the next; when none is left (all disconnected or ended, or an admin turned subscriptions off), the task waits for the member, who connects one or reopens it on a profile paid by a key.

### What milestones 1 to 11 and 13 leave that this starts from

Read from the code on `main` on 2026-12-09 (`5a1f7e6b`), so builders don't rebuild what exists:

- **The agent interface.** `AgentAdapter` (`packages/adapter-sdk/src/agent/base.ts`) composes ostra's ACP driver (`agent/acp/driver.ts`, on `@agentclientprotocol/sdk` 2.7.0) through a `DriverPort`; `prepareLaunch(input)` returns an argument array, an environment and files; the shared mapping is `agent/acp/map.ts`. `AgentCapabilities` (`capabilities.ts`) declares `steerMidTurn`, `sessionLoad`, `nativePlan`, `rejectAndContinue`, `elicitationForm`, `modelBaseUrlAndPlaceholderKey`, `sessionArchive`, `permissionRules`, `planMode`, `skills`, `mcp`, `projectConfigOverride`, `memory`, `reasoningEffort`, `subagents` (`background` or `none`), `promptImages` and `questionFreeText`. `repoConfigPaths` and the runner's hide-and-restore exist (`repo-config.ts`). The mapping has no row for ACP's plan operations (`plan_update`, `plan_removed`); an unknown update becomes `agent.unknown`.
- **Subagents** are F-138's (ADR 0067, protocol minor 6): `subagentId` on `agent.message`, `agent.thought`, `tool.called`, `plan.updated` and `approval.requested`, and `subagent.started` / `subagent.status`, from OpenCode's child sessions, named by the driver through `MapContext.subagent`. Milestone 7's `parentToolCallId` (Q265) was never built; Claude Code's stamps map onto `subagentId` instead (section 5.3).
- **OpenCode's adapter** (`packages/adapters/adapter-opencode/`) is the shape to copy: `opencode-adapter.ts`, `config.ts` (the environment allowlist, the platform variables), `binary.ts` (the pinned SHA-256), `archive.ts`, `permissions.ts`, `effort.ts`, its contract test on the real OpenCode with the stub model, and its parity test.
- **The key proxy** (`apps/runner/src/sidecar/key-proxy.ts`) already reads a presented fake key from `Authorization: Bearer` or `x-api-key`, drops every credential header, sets the real one by the provider's `authScheme` (`bearer` or `x-api-key`), forwards every other header and the body unchanged, meters both API formats, and reports a 429 as `provider.rate_limited` (held at most `RATE_LIMIT_HOLD_MAX_SECONDS`, 3,600) and a 401 or 403 by ending the session crashed (`task-host/task-run.ts`).
- **Credentials.** `TaskCredentials.model` is `{ baseUrl, apiFormat, authScheme, token }` (`packages/protocol/src/task/credentials.ts`), issued by `issueTaskCredentials` (`packages/domain/src/use-cases/issue-task-credentials.ts`) only to the lease holder, from the secret store (`SecretStoreAdapter`, `adapter-secret-store-builtin`). A member's subscription fits that shape: Anthropic's API, `anthropic-messages`, `bearer`, the member's token.
- **The data.** `AgentProfile` (`adapter`, `providerId`, `modelCatalogId`/`modelCustomName`, `effort`, …), `ModelProvider` (`dispatchHeldUntil`), `Session` and `Turn` with their tokens and `spentMicroUsd`, `SpendDaily` per project, day and model, `OrganizationSetting` (one row per organization, made when first written), `OAuthState` (Linear's PKCE state, tied to a connection), `NeedsYouItem` (always a task's). `agentDisplayName` already knows `claude-code` (`use-cases/agent-profiles.ts`).
- **Protocol** minor 10 (`PROTOCOL_MINOR`, post-v1 network rules). Milestone 13 changes no wire shape. No runner reports its agents.
- **The panel**: the agent profile editor (`components/agent-profiles/`), New task (`components/tasks/new-task-view.tsx`, the Key row and `no-key.tsx`), the task page and its compact thread (milestone 10), Models (`components/models/models-view.tsx`, `keys-sections.tsx`), Insights, Home's setup checklist, the Settings panel's places (`components/shell/places.ts`), a runner's page (milestone 5).

### What is in, and what is not

**In:**
- `@ostra/adapter-claude-code`: `ClaudeCodeAdapter` at the pins, its launch on a key and on a subscription, its config files, its capabilities, its fake for CI, and the agent suite on the real Claude Code with the stub model;
- the adapter SDK's additions Claude Code needs, each a declared capability or an optional hook every adapter answers: options, requirements, installs, the subscription capability, inline subagents, plan operations, a turn ended at a usage limit, the two auth notifications tolerated;
- protocol minor 11: a runner's agents, preparing them, a task's payer, a subscription's figures and its limit;
- installing Claude Code at its pin on `host`, agent images on `docker` and `kubernetes`, a runner's Agents section;
- a member's Claude subscriptions, several per member: Sign in with Claude, the paste, no account twice, a name, an order and the projects each is for; each token kept, and only the one in use pushed to the right runner; its end; Disconnect;
- a profile's Paid by, the starter pays, which of their subscriptions pays and moving on at a limit, pinning one, the organization's switch, Q366's wait, automations refused, the usage limit's wait and continuation, subscription use outside spend, Insights, setup's step;
- reopening a task on another agent (F-033);
- the docs, and a scripted run on the fakes in CI.

**Not in:**
- Claude Code in an image ostra publishes (Q266, settled: installed on the runner);
- calling Anthropic's revoke endpoint on Disconnect (the targets' choice 18: ostra links to claude.ai instead);
- the Opus-only and Sonnet-only weekly meters, and `/usage`'s full list: the token ostra mints has only `user:inference` (§8.8; the targets' choice 3);
- a Refresh on the usage meters, which would spend the member's usage (choice 3);
- a subscription for any agent but Claude Code, a member's own provider (F-128), Bedrock or Vertex (F-130), Codex (F-038);
- the Agent SDK's TypeScript API, a second driver or `providers/set` over ACP (ADR 0062).

### On this machine

The same adjustment as milestones 1 to 13: everything is proved against fakes, in CI. The real Claude Code runs here with the stub model for ticket 05's agent suite (installed with `ostra agents install claude-code`, never committed), and in the launch gate's Proof run. The one live check, a task on the maintainer's own Claude subscription to a PR, is part of milestone 7's ticket 32 (ticket 24).

---

## 2. The feature, and where it lives

| F-ID | What this spec builds | Packages | Tickets | At the end |
|---|---|---|---|---|
| F-018 Claude Code | The adapter, its fake and its suite; the SDK's additions; minor 11; installs and agent images; a member's Claude subscriptions; Paid by, which subscription pays, moving on at a limit, pinning, the payer, the switch, the limit's wait, Insights, setup; reopen on another agent; the panel; the docs; the scripted run | `packages/db`, `packages/protocol`, `packages/adapter-sdk`, `packages/adapters/adapter-claude-code` (new), `apps/runner`, `packages/domain`, `apps/core`, `packages/api`, `apps/web`, `apps/docs`, `e2e/m12-claude-code` (new) | 01 to 24 | `building` once c1 to c19 have their tests in CI (c2's and c3's real-agent and Linux halves wait for the launch gate's Proof run); `done` after the launch gate's live demo shows c20 (milestone 7's ticket 32) |

**Rows this spec touches without finishing:**
- **F-089 (key proxy)** gains the token of the member's subscription in use on the `bearer` scheme, swapped for another on `credentials.changed`, the subscription's reply headers read, and Claude Code's paths counted. No new status.
- **F-021 (agent profiles)** gains Paid by, Claude Code in the agent choice, Claude's models and the one agent option. No new status.
- **F-037, F-084 (spend, usage)**: subscription turns record tokens, cost nothing, and stay outside budgets (Q365). No new status.
- **F-108 (Insights)** gains "Subscription use, by member". No new status.
- **F-076 (setup)**: the model step done by a subscription. No new status.
- **F-033 (reopen anywhere)**: "with another agent", which waited for a second agent, is built here (ticket 08 and 11); F-033's row gets a dated note, and its status is set by its own conditions.
- **F-138 (subagents)**: Claude Code's subagents, inline, through the same events. No new status.
- **F-014, F-015, F-093 (runners)**: an agent installed at a pin, agent images, the Agents section. No new status.

**F-018's row** is rewritten in `context/features.md` with this spec. Its twenty sentences are c1 to c20, in order; section 9.1 says which ticket proves each.

**Built in from the first milestone** (`build-order.md`), checked again by ticket 23:
- **Organization-scoped data:** every new row carries `organizationId`; a member's Claude subscriptions are also scoped to their member. Milestone 4's isolation test stays green, and ticket 08 adds a member with two subscriptions, a subscription profile and a subscription session to its second organization.
- **The event log and the durable queue:** a connection, a disconnect, a limit, a move to the next subscription and a continuation are each one transaction and an audit entry; the expiry notice and the continuation at a reset are jobs on the durable queue.
- **No credential in the agent's box:** only the token of the subscription in use reaches the key proxy, one at a time, in the runner's process; the agent holds a placeholder (ADR 0030).
- **ACP as the only way to talk to an agent:** Claude Code through ostra's own driver, like OpenCode.
- **Strict typing, dark first, responsive, English in message files,** and milestone 7's keyboard walk and contrast check on the new screens.

---

## 3. The proof

Lean, as the maintainer asked on 2026-12-09: no milestone demo, no proof file.

- **Tests are the proof.** Each condition of F-018 has a test named with its key (`it("F-018/c7: ...")`) through the real code path, and CI runs it.
- **Claude Code itself, two ways.** In CI the agent contract suite runs on `FakeClaudeCode` (ticket 04), a scripted ACP agent that sends Claude Code's own shapes as the research and the spike recorded them: the two auth notifications, `_meta.claudeCode.parentToolUseId` stamps, plan operations, `usage_update` with `_meta["_claude/rateLimit"]`, and `session/prompt` failing with -32603 and `errorKind: "rate_limit"`. The same suite runs on the real Claude Code, at the pins, with the stub model, on this machine (ticket 05) and in the launch gate's Proof run on Linux; a capability reads its safe value until its case passes on the real one.
- **The scripted run is a test in CI** (ticket 23, c19): `e2e/m12-claude-code/`, run by `pnpm test`, in `e2e/m6-linear-agent-mode`'s shape: core in process with a real Postgres and the jobs, a runner on the `host` executor running `FakeClaudeCode`, a fake Anthropic API behind the key proxy, and a fake Claude sign-in. A member signs in with Claude twice, connecting "Work" and "Personal", and a second sign-in with Work's account is refused; a subscription profile's task starts on Work; the fake API sees Work's token as `Authorization: Bearer` and the agent never held it; the reply headers reach Work's meters; a 429 at Work's 5-hour limit ends the turn and the task continues on Personal at once, the fake API now seeing Personal's token and the thread saying so; Personal's limit too, and the task waits, a message is held, the clock reaches Work's reset and the task continues on Work; a PR opens. A second task pinned to Personal waits at Personal's limit instead of moving on. The member disconnects Work and a running task moves on to Personal; then Personal, and the task waits with the needs-you; an intake rule can't pick the profile. Then a Claude Code profile on an Anthropic-format key, on the stub model, to a PR.
- **The browser specs** of tickets 14 to 21 run in the launch gate's one Proof run, as every milestone's do.
- **The live check is one task** (c20): the launch gate's live demo (milestone 7's ticket 32) runs one prompt task on a Claude Code profile paid by members' subscriptions, with the maintainer's own subscription connected by Sign in with Claude, on the `docker` executor, to a PR. It also records what only Anthropic shows (section 11): what the profile read answers a setup-token token, a real reply's rate-limit headers, and, if the run meets one, a real 429.

---

## 4. How it fits together

```
 browser ──▶ apps/web: Account › Claude (/account/claude: the member's list), New task's line and
   │                    Paid by, the task at the limit and moving on, Properties' Paid by, the profile
   │                    editor's Paid by, Models › Keys' switch, Insights, Home's step, a runner's Agents
   │     └─ tRPC: claude.list / signIn.start / signIn.finish / paste / rename / reorder / useFor /
   │              disconnect, models.subscriptions.get / set, agents.list, agentProfiles.save
   │              (paidBy), tasks.* (paidBy, the pin, the limit's wait), newTask.claudeLine,
   │              insights.subscriptions, runners.get (agents), runners.prepareAgent
 api ──▶ core's Claude account kit: the authorize URL (PKCE), the code exchanged at Claude's token
   │       endpoint (the account's ID and email), the profile read; each token into the secret
   │       store, one per subscription
 core ──▶ dispatch: payer = the task's starting member; the switch on; the pinned subscription, or
   │       the payer's first in their order allowed for the project, not ended, not at a limit
   │       (all at limits: queued, "starts at 15:40"; none: refused); a runner with Claude Code
   │       ready or able to prepare it (else agent.prepare, "Preparing Claude Code on this runner")
 core ──credentials──▶ runner (lease holder only): model = { https://api.anthropic.com,
   │                     anthropic-messages, bearer, <the token of the subscription in use>,
   │                     subscriptionId }; on a move: credentials.changed { taskId } → fetched again
 runner ──▶ host: <data>/agents/claude-code/0.116.0 (npm install --ignore-scripts, SHA-256 checked)
   │         docker / kubernetes: agent image FROM base@digest (the snapshot builder / BuildKit)
   └─ the task: node …/claude-agent-acp/dist/index.js --hide-claude-auth
        env: ANTHROPIC_BASE_URL=<key proxy>, CLAUDE_CODE_OAUTH_TOKEN=<placeholder>   (subscription)
             ANTHROPIC_BASE_URL=<key proxy>, ANTHROPIC_API_KEY=<placeholder>          (a key)
        ──ACP stdio──▶ ostra's driver ──▶ the same TaskEvents as OpenCode's
        key proxy: Authorization: Bearer <placeholder> → Bearer <the token in use>;
                   anthropic-ratelimit-unified-* → subscription.usage; a 429 → the turn's limit
 core ◀── subscription.usage → that subscription's figures (its member's alone); turn.limited →
           the next allowed subscription (credentials.changed, the next turn at once), or, with
           none, the task waits and a job continues it at the earliest reset
```

**The flows:**
- **Connecting by Sign in with Claude** (tickets 09, 12, 14). `claude.signIn.start` makes a PKCE verifier and a `state`, keeps the verifier in the secret store and the state's hash on a `ClaudeSignIn` row bound to the member's panel session for 10 minutes (and, for Renew, to the subscription it renews), and returns the authorize URL (§8.6: `https://claude.com/cai/oauth/authorize` with `code=true`, Claude Code's public client ID, `response_type=code`, the manual redirect `https://platform.claude.com/oauth/code/callback`, `scope=user:inference`, `code_challenge` with `S256`, `state`). The panel opens it in a new tab. The member approves at claude.ai, which shows a code shaped `code#state`; they paste it. `claude.signIn.finish` splits it on `#`, refuses a state that isn't this member's open sign-in, marks the row used, and exchanges the code once at `https://platform.claude.com/v1/oauth/token` with the verifier and `expires_in: 31536000` (§8.6). The answer's `account.uuid` is checked against the member's other subscriptions: one with the same account refuses the new one ("This Claude account is already connected as Work."), and a Renew must be the same account when the row's is known. The `access_token` goes into the secret store; the account's ID and email and the expiry are kept; the profile read (`GET https://api.anthropic.com/api/oauth/profile`, §8.7) names the plan if it answers. One transaction writes the subscription, named from the email ("sam.rivera@acme.dev" until renamed), last in the member's order, used for all projects, and the audit entry `claude.connected`. A refused code reads "Anthropic refused the code: it was used already, or it expired."
- **Connecting by paste** (tickets 09, 12, 14). `claude.paste` takes a token starting `sk-ant-oat01-`, checks it with the profile read (section 11, Q376), keeps it with an end one year from the paste, since `claude setup-token` always mints a year (§8.1), and says so. Its account is unknown unless the profile read names it; an unknown account is never refused as a duplicate. It's named "Pasted token" until renamed.
- **The member's list** (tickets 08, 12, 14). Each subscription has a name (editable, at most 40 characters), a place in the member's order, and Use for: all projects, or chosen projects (those the member can open). Renaming, reordering and Use for are the member's alone, audited without the name. The order is the order tasks use them.
- **Which subscription pays** (tickets 08, 11). The payer is the task's starting member (`Task.creatorMemberId`); a task an automation started has none and is refused before it's made (Q366). A task's Paid by is Automatic or one pinned subscription (`Task.claudeSubscriptionPinId`), chosen on New task when the member has two or more allowed for the project, and changed in the task's Properties, applied from the next turn. Before each turn core chooses: pinned, that subscription; Automatic, the payer's first, in their order, that is allowed for the task's project, not ended and not at a limit. Dispatch checks, in order: the organization's switch; that the payer has a usable subscription allowed for the project (none: refused, or for a running task Q366's needs-you); that the chosen one isn't at a limit (Automatic with all at limits, or a pinned one at its limit: the task stays queued with the reason, and is offered at the earliest reset); then milestone 5's runner choice with the agent filter. The session records `paidBy: member_subscription`, `paidByMemberId` and the subscription in use; each turn records the subscription that paid it.
- **The credentials** (ticket 09). `issueTaskCredentials`, for a subscription session, skips the provider list and the personal-runner switch (they're a provider's rules), checks the session's subscription in use again, reads its token from the secret store and answers `model: { baseUrl: "https://api.anthropic.com", apiFormat: "anthropic-messages", authScheme: "bearer", token, subscriptionId }`, with the audit entry `claude.token_issued` naming the task, the runner, the member and the subscription's ID, never the token or the name. Only the token in use is ever sent, one at a time. When core moves a session to another subscription it sends the runner `credentials.changed { taskId }`, a reference only; the runner fetches the credentials again through the same lease check, and the key proxy uses the new token from its next request. A session with no usable subscription answers `subscription-unavailable`, and the runner ends the start; core opens the needs-you.
- **The launch** (tickets 04, 07). The spec's agent section says `paidBy: member-subscription`; `ClaudeCodeAdapter.prepareLaunch` puts the key proxy's fake key in `CLAUDE_CODE_OAUTH_TOKEN` and leaves `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` unset (§8.2, the spike); on a key, the fake key goes in `ANTHROPIC_API_KEY`. The key proxy swaps `Authorization: Bearer <fake>` for the token in use (the `bearer` scheme), keeps `anthropic-beta` and `anthropic-version` as Claude Code sent them, and passes the body untouched. A move to another subscription changes nothing in the box.
- **Usage** (tickets 07, 11). For a subscription session the key proxy reads `anthropic-ratelimit-unified-status`, `-5h-utilization`, `-5h-reset`, `-7d-utilization`, `-7d-reset` and the overage headers on every reply (§8.8), through the adapter's `readSubscriptionReply`, and sends `subscription.usage` with the `subscriptionId` of the token that made the request when a figure changes. Core keeps each subscription's latest figures and their time, and only its member reads them.
- **The limit, and moving on** (tickets 03, 07, 08, 11). A 429 whose headers carry `-representative-claim` or `-reset` is the subscription's limit (§8.9): the key proxy records its window and reset; Claude Code fails `session/prompt` with -32603 and `errorKind: "rate_limit"` (the spike); the task host ends the turn with `turn.limited { subscriptionId, window, resetAt }`, never `turn.failed` or a crash. Core sets that subscription's `limitedUntil` and chooses again. **Another allowed subscription not at a limit** (Automatic only): core moves the session to it (`credentials.changed`), writes the thread's line "Work reached its 5-hour limit; continuing on Personal.", and starts the next turn at once with ostra's own "Carry on from where you stopped." (held messages first, if any), audited `claude.moved_on`. **None, or a pinned subscription:** the task waits, "Waiting · usage limit", until the earliest reset among its allowed subscriptions (a pinned one's own reset), with "All your Claude subscriptions are at their limits. Continues at 15:40" (or the pinned one's words from the targets); the member's queued subscription tasks that have no other subscription wait too; a message meanwhile is held; the box follows the idle rule. At the reset core chooses again and starts the next turn: the held messages if any, else ostra's own "Your Claude usage limit has reset. Carry on from where you stopped.", in place if the box is warm, else in a fresh box restored from the session's archive. A turn always starts on the first subscription the choice gives, so after Work resets, the next turn of an Automatic task goes back to Work.
- **A subscription gone** (tickets 08, 09, 11). Disconnect, a token ended or refused (a 401 or 403 at the key proxy, reported as `subscription.refused { subscriptionId }`), or the project taken out of its Use for: each task using it moves on to the payer's next allowed subscription, at once for a disconnect (`credentials.changed`, so the deleted token is no longer used from the key proxy's next request), at the next turn otherwise; a pinned task loses its pin and goes Automatic, and the thread says so (Q379). **When none is left** (every one gone, the switch turned off, or the member removed): running subscription sessions finish their turn and then wait; the next turn isn't started; the task gets a needs-you item `subscription_unavailable` for the payer (for the project's members when the payer left, Q375): "Connect one in Account › Claude" or "Reopen on a profile paid by a key". Connecting one that's allowed clears it and the task continues.
- **Preparing Claude Code on a runner** (tickets 06, 10). As milestone 7's first spec: a runner that's offered, or told to prepare, Claude Code reports `agent.preparing`; on `host` it installs the pins into `<OSTRA_AGENTS_DIR>/claude-code/0.116.0` and checks the binary; on `docker` and `kubernetes` it builds the agent image; `agent.ready` or `agent.failed` with a reason. Core records `AgentImage`, offers the task there, or tries the next runner.

---

## 5. The contracts

Every contract change is **additive**: an optional field, a new union member, a new enum value, a new table, a nullable column, a method with a base answer. Nothing is renamed or dropped (`AGENTS.md`). Each lands as one small commit that names the contract and updates every caller in the same commit. Tickets 01, 02 and 03 make them first, each with the fakes its callers test against.

### 5.1 `packages/db`: the milestone 12 migration (ticket 01)

One migration after the latest on `main`, `<timestamp>_claude_code`.

| Change | What |
|---|---|
| New `ClaudeSubscription` | Several per member, one per connected subscription: `organizationId`, `memberId`, `name` (at most 40 characters; the account's email, or "Pasted token", until the member renames it), `position` (Int: the member's order, read with `createdAt` as a tie-break, so a reorder rewrites only that member's rows), `useFor` (`ClaudeSubscriptionScope`: `all_projects`, the default, or `chosen_projects`), `tokenSecretRef` (the token, in the secret store), `method` (`ClaudeConnectMethod`: `sign_in`, `pasted`), `accountId` (Claude's account UUID from the token exchange or the profile read; null when unknown) and `accountEmail` (null when unknown), unique on (`organizationId`, `memberId`, `accountId`), so the same account can't be connected twice by one member while any number of unknown accounts can; `plan` (null unless Claude named it), `connectedAt`, `expiresAt`, `endedAt` and `endedReason` (`ClaudeTokenEnd`: `expired`, `refused`; null while it works), `expiryNoticeAt`; the last figures: `fiveHourUsed`, `sevenDayUsed` (Float, 0 to 1, null), `fiveHourResetAt`, `sevenDayResetAt` (null), `usageStatus` (`ClaudeUsageStatus`: `allowed`, `allowed_warning`, `rejected`; null), `overageInUse` (Boolean, null), `usageAt` (the reply's time, null before any task); the last limit: `limitedUntil`, `limitWindow` (`ClaudeLimitWindow`: `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `other`; null); `createdAt`, `updatedAt`. A disconnected subscription's row is deleted with its secret |
| New `ClaudeSubscriptionProject` | A chosen project of a subscription whose `useFor` is `chosen_projects`: `organizationId`, `subscriptionId`, `projectId`, unique on the pair, deleted with either |
| New `ClaudeSignIn` | A sign-in in progress (10 minutes): `organizationId`, `memberId`, `authSessionId` (the panel session that started it), `renewsSubscriptionId` (null for a new subscription), `stateHash` (SHA-256, unique), `codeVerifierSecretRef`, `expiresAt`, `usedAt`, `createdAt`. As `OAuthState`, without a connection |
| `AgentProfile` | + `paidBy` (`AgentPaidBy`: `key`, `member_subscription`; default `key`); + `agentOptions` (Json, default `{}`, parsed by the adapter's `optionsSchema`) |
| `OrganizationSetting` | + `memberClaudeSubscriptions` (Boolean, default `true`). The domain reads a missing row as on |
| `Session` | + `paidByMemberId` (String, null: the member whose subscriptions pay it; null on a key), + `claudeSubscriptionId` (String, null, set null when the subscription goes: the one in use now), + `subscriptionModel` (String, null: Claude's model ID when no `Model` row serves it) |
| `Turn` | + `claudeSubscriptionId` (String, null, set null when the subscription goes) and `claudeSubscriptionName` (String, null: its name when the turn ran, shown only to its member): the subscription that paid the turn |
| `Task` | + `claudeSubscriptionPinId` (String, null, set null when the subscription goes: null is Automatic); + `limitResetAt` (DateTime, null) and `limitWindow` (`ClaudeLimitWindow`, null): the wait when no allowed subscription can pay |
| `HeldTurn` | The budget gate's held turns (F-037) also hold a turn while its task waits at a usage limit: + `heldForUsageLimit` (Boolean, default false), and `budgetId` nullable, with a check that exactly one of the two is set; the budget's release reads only rows with a budget. If the code reads `budgetId` as always set, ticket 01 makes a table of its own in the same shape instead, and says so under its `## Comments` |
| New `AgentImage` | As milestone 7's first spec: `runnerId` (null in a registry), `poolId`, `registryId`, `agent`, `agentVersion`, `baseDigest`, `imageRef`, `digest`, `state` (`AgentImageState`: `building`, `ready`, `failed`), `failure`, `builtAt`, `createdAt`; unique per runner and per registry |
| `Runner` | + `agents` (Json, default `[]`, parsed by the protocol's schema), unless milestone 5's `capabilities` holds it |
| Enums | New `ClaudeConnectMethod`, `ClaudeSubscriptionScope`, `ClaudeTokenEnd`, `ClaudeUsageStatus`, `ClaudeLimitWindow`, `AgentPaidBy`, `AgentImageState`. `NeedsYouReason` + `subscription_unavailable`. The audit actions gain `claude.connected`, `claude.renewed`, `claude.disconnected`, `claude.changed` (a rename, a reorder or Use for, without the name), `claude.token_issued`, `claude.token_ended`, `claude.limit_reached`, `claude.moved_on`, `claude.pin_changed`, `claude.subscriptions_switched`, `agent.prepared`, `agent.prepare_failed` |

**No data is copied and no row is rewritten:** every profile starts `key`, every organization's switch reads on, every session's and turn's subscription null, every task Automatic. The migration's test runs it over a milestone 11 database, checks every row reads back, the new columns' defaults, the uniques (two unknown accounts allowed, a known one refused twice for one member and allowed for another), and the isolation test.

### 5.2 `packages/protocol`: minor 11 (ticket 02)

- **The version.** `PROTOCOL_MINOR` 11; the window stays one minor, so a minor-10 runner works: it reports no agents and is offered OpenCode tasks only (Q264, re-checked). `isTaskOfferable(spec, peer)` says no to a peer below 11 for any agent but `opencode`. The version matrix test gains minor 11's recording.
- **A runner's agents:** `hello` and `status` gain `agents: [{ name, version, state: "ready" | "preparing" | "failed" | "available", image: { digest } | null, progress?: { step, of, label } }]`; absent below minor 11.
- **Runner events:** `agent.preparing { agent, version }`, `agent.ready { agent, version, digest | null, baseDigest? | null }` (the base the agent image was built on, an image given ready-made being its own; `null` on `host`; added 2026-12-10 so core keys `AgentImage` by it), `agent.failed { agent, version, reason: "checksum" | "install" | "build" | "registry" | "unsupported", detail }`, in the runner events' union only (their kinds share `agent.` with task events; ticket 02's test fails if one union holds both).
- **The command** `agent.prepare { agent, version }`; **the offer decline** `agent-missing`. The `dispatch` gains `agent` (the spec's agent; missing means `opencode`, dropped below minor 11), since an offer carries no spec and a runner declines before it takes the offer (added 2026-12-10 with ticket 06).
- **The task spec's agent section** gains `options` (`Record<string, unknown>`, optional, validated by the adapter's schema on both sides) and `paidBy` (`"key"`, the default, or `"member-subscription"`); with `member-subscription`, `providerId` and `modelId` are `null` and `endpointModelId` is Claude's model ID. A spec with `paidBy` is never sent to a peer below 11.
- **The command** `credentials.changed { taskId }`: a reference only, as every command is; the runner applies it before the task's next command by fetching the task's credentials again through the lease-checked endpoint, and the key proxy uses the new model token from its next request (a request in flight finishes on the old one).
- **Task events, new:** `subscription.usage { subscriptionId, fiveHour: { used, resetAt } | null, sevenDay: { used, resetAt } | null, status: "allowed" | "allowed_warning" | "rejected", overageInUse: boolean }` (numbers and an enum, from the key proxy, when a figure changes); `turn.limited { turnId, subscriptionId, window, resetAt }` (the turn ended at that subscription's limit; `window` as `ClaudeLimitWindow`, `resetAt` epoch ms or `null` when the reply named none); `subscription.refused { subscriptionId, status: 401 | 403 }` (Anthropic refused that subscription's token). `subscriptionId` is the one the credentials named for the token that made the request, never an account. Their descriptions say they carry no token and no content.
- **Credentials** gain one optional field: a subscription is `model: { baseUrl, apiFormat: "anthropic-messages", authScheme: "bearer", token, subscriptionId }`, `subscriptionId` dropped for a peer below 11 by `encodeTaskCredentialsForMinor`. One model token at a time, the one in use.

### 5.3 `packages/adapter-sdk` (ticket 03)

Implemented by OpenCode's adapter, the scripted fakes and, once it exists, `ClaudeCodeAdapter`, in the same commit (adapter parity).

- **Options:** `readonly optionsSchema: z.ZodType<AgentOptions>` (default: an empty strict object); `PrepareLaunchInput.options`. Claude Code's: `{ stripExperimentalBetas: boolean }`.
- **Requirements:** `readonly requires: { apiFormats: readonly ApiFormat[] }`; `acceptsModel(adapter, apiFormat)`. OpenCode both; Claude Code `["anthropic-messages"]`.
- **Installs:** `readonly install: AgentInstall` = `{ kind: "bundled" }` (OpenCode) or `{ kind: "npm", packages: readonly { name, version }[], binary: { packageByPlatform, path }, sha256ByPlatform }`, `imageInstall(baseDigest)` (the Dockerfile lines, built from constants only), and `verifyAgentBinary(install, platform, file)` (async hash; a mismatch or a missing pin refuses).
- **The subscription capability:** `AgentCapabilities.memberSubscription: boolean` ("the agent can run on a member's own subscription to its vendor, with a placeholder the key proxy swaps for the member's token"), and `readSubscriptionReply(status, headers): SubscriptionReading | null` on `AgentAdapter` (base: `null`), where `SubscriptionReading = { usage: SubscriptionUsage | null, limit: { window, resetAt } | null }`. The key proxy calls it, so the proxy holds no vendor's header names. `PrepareLaunchInput.model.paidBy: "key" | "member-subscription"`. OpenCode and every fake but one declare `false`; one fake declares `true`.
- **Inline subagents:** `subagents` gains `"inline"`: "the subagent runs inside the call that started it, and its updates arrive in the parent session stamped with that call; the turn ends with its prompt's answer". `subagentOf(update): SubagentRef | null` on `AgentAdapter` (base `null`), which the driver calls for an `inline` agent and passes as `MapContext.subagent`, so F-138's mapping, its events and the panel's tree work unchanged; the call that carries the subagent's prompt is followed by `subagent.started`, and its completion by `subagent.status`.
- **Plan operations** in the shared mapping: `plan_update` (an `items` plan to `plan.updated` per `planId`, the session's own as the task's plan; one with a subagent's `planId`, `plan:<call>`, to that subagent's) and `plan_removed` (an empty plan for its `planId`); a `markdown` plan (Claude Code's `plan-mode`) to F-063's plan card, never `agent.unknown`. The legacy `plan` path is unchanged.
- **The turn's end at a usage limit:** the driver keeps a prompt error's ACP `data` (vendor-owned, parsed loosely); `PromptOutcome` gains `limited: true` when the agent says the turn ended at a rate limit (`data.errorKind === "rate_limit"`), and the task host decides from that and the key proxy's record (section 5.5).
- **Tolerated notifications:** `_auth/status_update` and `auth/status_update` after `initialize` reach no event and no log line with content; `agentCapabilities._meta` and the reply's top-level `_meta` are read loosely.
- **The suite** gains the cases of milestone 7's first spec (section 5.2) that the code doesn't have yet, and: a subscription launch holds no real credential, only the placeholder in the variable the adapter names; a reply's readings reach `subscription.usage` and a limit `turn.limited` (on a fake with `memberSubscription`); an inline subagent's updates carry its `subagentId` and its plan never replaces the task's; plan operations never land as `agent.unknown`; a task reopened on another agent starts from the rebuild template. The parity test gains the new capabilities and features.

### 5.4 `packages/adapters/adapter-claude-code` (tickets 04, 05)

`@ostra/adapter-claude-code`, Apache-2.0, `ClaudeCodeAdapter extends AgentAdapter`, `name = "claude-code"`, one level deep (ADR 0025). No Anthropic package in any dependency list.

- **The pins:** `@agentclientprotocol/claude-agent-acp` 0.116.0, `@anthropic-ai/claude-agent-sdk` 0.3.337 (bundling Claude Code 2.1.337) and `@agentclientprotocol/sdk` 2.13.2, the install naming all three at exact versions so npm resolves no other (§7). The binary's SHA-256 per platform (`claude`, or `claude.exe` on Windows; the musl package first on a Linux without glibc) is copied from the SDK 0.3.337 tarball's `manifest.json` (§7 [N4]) by `scripts/pin-checksums.ts`, which prints the diff on a bump, never from a download being checked.
- **The launch:** `<node> <prefix>/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js --hide-claude-auth`, an argument array; `<node>` the runner's own `process.execPath` on `host`, the base image's in a box. The environment is exactly ADR 0062's allowlist (as amended): on a key, the fake key in `ANTHROPIC_API_KEY`; on a subscription, in `CLAUDE_CODE_OAUTH_TOKEN`, with `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` unset; `ANTHROPIC_BASE_URL` the key proxy; the five model variables and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`; `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PROJECT_DIR_NAME=task`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, the four traffic variables, `CLAUDE_AGENT_ACP_PROTOCOL=v1`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` only with the option (never on a subscription, which goes to Anthropic itself), the platform's own variables as `adapter-opencode/src/config.ts`, and `CLAUDE_CODE_GIT_BASH_PATH` on Windows. Never `CLAUDE_CODE_EXECUTABLE`, `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`, `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` (not needed since 0.116.0, §7), any `CLAUDE_CODE_USE_*`, or a cloud credential, even when the runner's environment has them.
- **What it writes** (milestone 7's ticket 38): `CLAUDE.md`, `settings.json` (the `ask` rules, the deny list, the MCP servers, `disableAllHooks`, `disableSkillShellExecution`, `permissions.disableBypassPermissionsMode: "disable"`, no `apiKeyHelper`; the task kinds' `deny` rules) and `skills/` in `<agentDir>/claude/`; `repoConfigPaths` `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json` (and `.claude/agents/` if the frontmatter case says so).
- **`health()`:** the install at the pins, the binary's checksum, and on `host` no managed Claude Code policy (the file, the registry value, the macOS domain). 0.116.0 copies a managed policy's `env` into its own environment before anything else (§7), so such a machine reports `unsupported` (Q267).
- **The subscription:** `memberSubscription: true`; `readSubscriptionReply` reads `anthropic-ratelimit-unified-*` (a fraction 0 to 1; resets in Unix seconds; a missing status reads `allowed`) and a 429's `-representative-claim` and `-reset` (§8.8, §8.9); `subscriptionModels`, Claude's models a subscription offers (Opus, Sonnet and Haiku 5.5 on 2026-12-09, each with its endpoint ID and its models.dev catalog ID), checked on each pin bump.
- **The account kit** (`src/account/`, pure functions with an injected `fetch`): `authorizeUrl({ challenge, state })`, `parsePastedCode(text)` (refusing a URL, a localhost address or a short code, §8.6), `exchangeCode({ code, verifier, state })` (the token, the account's UUID and email, the expiry), `readProfile(token)` (section 11; the account's UUID when it answers), and the endpoint and client constants with their source in a comment. Core and the API call it; no class.
- **Subagents** `inline`: `subagentOf` reads `_meta.claudeCode.parentToolUseId`, or a plan ID's `plan:<call>` suffix, into a `SubagentRef` whose ID derives from the Task tool call.
- **`FakeClaudeCode`** (`src/testing/fake-claude-code.ts`): a scripted ACP agent run as a Node process, speaking Claude Code's shapes (section 3), with scenarios for a turn, a subagent, a plan, a question, a deny, a limit and a refused token; it reads its placeholder from the variable the adapter set and calls `ANTHROPIC_BASE_URL` with it as Claude Code would (`Authorization: Bearer` or `x-api-key`, with `anthropic-beta`), so the key proxy's swap is exercised.
- **Capabilities:** section 6, behind `VERIFIED_CASES`, which ticket 05 fills.

### 5.5 `apps/runner` (tickets 06, 07)

- **Installs and images** (ticket 06), as milestone 7's tickets 08 and 35: `npm install --ignore-scripts --no-audit --no-fund --prefix <OSTRA_AGENTS_DIR>/claude-code/0.116.0 <the three pins>` with `--registry <OSTRA_RUNNER_NPM_REGISTRY>`, the async child-process API, an argument array, the `npm` beside the runner's Node; `verifyAgentBinary`; a half-done install removed; one install shared; the checksum again before every launch. The agent image on `docker` (the snapshot builder) and `kubernetes` (BuildKit and the registry, by digest), once per base digest and version; `OSTRA_AGENT_IMAGE_CLAUDE_CODE`; nothing downloaded when a box starts. The first preparation prints the package, version and size on disk. `ostra agents list` and `ostra agents install <agent>`. Reports per section 5.2.
- **The key proxy** (ticket 07): Claude Code's paths (milestone 7's ticket 10): `/v1/messages?beta=true` streamed and counted, `/v1/messages/count_tokens` and `GET /v1/models` recorded with no tokens, `HEAD /api/hello` answered and not counted. For a subscription session: the token in use on the `bearer` scheme, one at a time, replaced when the runner fetches the credentials again on `credentials.changed`; `readSubscriptionReply` on every reply's headers; `subscription.usage` on a change, with the `subscriptionId` of the token that made the request; a 429 that's a subscription limit kept as the turn's limit (never `provider.rate_limited`, never a provider hold); a 401 or 403 reported as `subscription.refused`, ending the turn without a crash, so core can move the session on. The proxy's fake key and its TTL as today.
- **The task host:** a turn whose prompt ended with `limited: true`, or failed after the key proxy recorded a subscription limit in it, ends with `turn.limited` naming that subscription; the session goes idle, and its box follows the idle rule unless core starts the next turn on another subscription at once. `credentials.changed` is applied before the task's next command. A subscription session's spend cap counts tokens, as an unpriced model's does (Q377).

### 5.6 `packages/domain` (ticket 08)

- **The agent catalog:** the shipped agents by name (`opencode`, `claude-code`), each with its display name, `requires`, `optionsSchema`, capabilities and `subscriptionModels`, read from the adapter classes; `agentSteersMidTurn` reads it.
- **Profiles:** `saveAgentProfile` grows: `paidBy` only on an agent with `memberSubscription` (else `paid-by-unsupported`); with `key`, a provider in a format the agent takes (`model-format`, naming the provider); with `member_subscription`, no provider and a model from `subscriptionModels` (`model-not-offered`); options its schema accepts. An automation (intake rule, schedule, webhook automation) can't name a subscription profile (`subscription-profile`), and the picker's reason is its words.
- **A member's subscriptions** (with exhaustive tests): each one's lifecycle, `connected` → `ending` (14 days before `expiresAt`) → `ended` (`expired` | `refused`); `connected`/`ending` → deleted (Disconnect, or the member removed); Renew replaces an ending or ended one's token in place, the same account when known. `limitedUntil` is a property, not a state. `connectSubscription` refuses an account the member already has (`duplicate-account`, naming the existing one's name, to its member only); `renameSubscription`, `reorderSubscriptions` (the member's full list, every ID once), `setSubscriptionUseFor` (projects the member can open), each the member's own.
- **The payer and the choice:** `payerOf(task, profile)`: on a `member_subscription` profile, the task's `creatorMemberId` (a follow-up review task inherits its code task's, as today); none, or an `automation` origin, is `no-payer`. `allowedSubscriptions(payer, projectId)`: the switch on, then the payer's subscriptions in their order, not ended, whose Use for takes the project. `chooseSubscription(task, now)`: pinned, the pin if it's allowed (at its limit: `wait` until its reset); else, or Automatic, the first allowed not at a limit; all allowed at limits: `wait` until the earliest reset; none allowed: `unavailable`. It runs before every turn, so the subscription in use can change between turns.
- **Admission and dispatch:** milestone 5's runner choice gains the agent filter and the prepare outcome, and before it the choice; the queue's reasons gain `agent-preparing` ("Preparing Claude Code on this runner"), `agent-missing` ("No runner of {pool} can run Claude Code"), `subscription-limit` ("Starts at {time}, when your Claude session resets") and `subscription-unavailable`.
- **Pinning:** `setTaskSubscriptionPin(task, subscriptionId | null)`, the task's starter only, a subscription allowed for its project, applied from the next turn, audited `claude.pin_changed`; New task's start takes it too, and offers it only with two or more allowed.
- **At a limit, moving on:** `turn.limited` sets that subscription's `limitedUntil` and `limitWindow` (a `null` reset uses its latest reset for that window, else one hour, *working value*), then chooses again. **Another one** (Automatic): the session's subscription in use changes, `credentials.changed` goes to the runner, the thread gets "{name} reached its {window} limit; continuing on {next}." (names shown only to the payer; others read "a Claude subscription"), and the next turn starts at once. **None, or pinned:** the task's `limitResetAt` and `limitWindow` (the earliest reset), `claude.continue` enqueued at that reset; a member's message, or any other turn (an update branch, a PR comment, keep working), while it's set is held as the budget gate holds one (`holdTurnInTx`, a `HeldTurn` with `heldForUsageLimit`); at the reset the continuation chooses again and starts the next turn with the held messages or ostra's continue line, and clears the wait. Stop clears it too. A member's queued subscription task waits `subscription-limit` only while its own choice says `wait`. `domain-model.md` gains it under the task and session lifecycles.
- **A subscription gone:** `subscriptionGone(subscription, reason)` (disconnected, ended, refused, or a project taken out of its Use for) moves each session using it on: a disconnect at once, the rest at the next turn's choice; a pin on it is cleared and the task goes Automatic, the thread saying so (Q379). `noSubscriptionLeft(payer, task)` makes the task wait after its turn with a `subscription_unavailable` item for the payer (the project's members when the payer left, Q375); connecting an allowed one resolves the items and continues the tasks; never moved to another member's subscription or a key on its own. The switch turned off and the member removed reach it for every task.
- **Spend:** a subscription session's turns record their tokens, the subscription that paid each, and `spentMicroUsd: 0`, never enter `SpendDaily` or a budget, and never trip a budget hold (Q365); its spend cap counts tokens (Q377).
- **Insights and the member's share:** `subscriptionUseByMember(organizationId, range)` (tasks, turns, tokens, share of tokens, from turns of sessions with a payer, summed per member across their subscriptions, never per subscription); `ostraShareOfWindow(subscription)` (turns, tokens and tasks since that subscription's weekly reset less seven days, the three tasks that used the most), for its member only.
- **Reopen on another agent** (F-033): a reopen on a profile of another agent skips the in-place and archive steps and starts from the rebuild template on the same branches and PRs (milestone 7's ticket 37).
- **Setup:** the model step is done by a provider or by one connected subscription while the switch is on; `ensureClaudeCodeSubscriptionProfile` makes the built-in "Claude Code" profile paid by members' subscriptions, and a new project's default code profile is it when the organization has no provider.
- **Settings** (section 5.9) and their lines in `docs/configuration.md`.

### 5.7 Core (tickets 09, 10, 11)

- **The Claude subscriptions** (ticket 09): `services/claude-account.ts` implements the domain's `ClaudeAccountKit` port on the adapter's account kit; the sign-in's start and finish (a new subscription, or Renew), the paste, the duplicate check on the account's ID, the profile read, the secret store's put and delete; rename, reorder and Use for; the expiry job (daily): 14 days before a subscription's `expiresAt` it's `ending` and its member's notice names it (Q374), at `expiresAt` `ended: expired` and `subscriptionGone`; the credentials' subscription branch (section 4), only the session's subscription in use; `credentials.changed` when it changes; `subscription.refused` → `ended: refused` and `subscriptionGone`.
- **Agents on runners** (ticket 10): the gateway stores `agents` and records `agent.*` before acting; `agent.prepare` once per runner, agent and version; `AgentImage` rows; a project's snapshot built on the agent image when its profiles use Claude Code; the dispatch carries `options` and `paidBy`.
- **The limit and the figures** (ticket 11): `subscription.usage` → that subscription's figures (the latest by `at` wins); `turn.limited` → its limit, the choice, then moving on (`credentials.changed`, the thread's line, the next turn) or the task's wait and `claude.continue`; held messages; the continuation, warm or in a fresh box; the choice before every turn, and a pin's change applied there; `claude.limit_reached` audited once per subscription and reset, `claude.moved_on` per move; the switch turned off → `noSubscriptionLeft` for every subscription session after its turn.

### 5.8 `packages/api` (tickets 12, 13)

- **Account › Claude** (ticket 12): `claude.list` (the member's own subscriptions in their order, each with its ID, name, method, email, plan, connected, ends, state, Use for and its projects, the figures with their time, its limit, and ostra's share of its window; the switch's state; never a token), `claude.signIn.start` (new, or Renew of one), `claude.signIn.finish`, `claude.paste`, `claude.rename`, `claude.reorder`, `claude.useFor`, `claude.disconnect` (with the tasks using it and where each goes next, for the dialog); `models.subscriptions.get` (admins: the switch, members with at least one connected of all members, profiles paid by them, this week's turns and tokens) and `.set` (admins, audited). Names, emails, plans, figures, ends and the number of a member's subscriptions are the member's own: no procedure gives them to anyone else.
- **Profiles, tasks, runners, Insights** (ticket 13): `agents.list` (the catalog, `subscriptionModels`, options' fields, the pin); `agentProfiles.save`/`get` with `paidBy` and options, and members connected for the editor's line; `newTask.claudeLine` (the caller's line for a profile and a project, by state, naming the subscription that would pay, and the Paid by choices when two or more are allowed); `tasks.setSubscriptionPin`; tasks' payloads gain `paidBy` (`key` with the provider, or `member-subscription` with the payer's name, `Your` to the payer, and to the payer only the subscription in use and the pin), the wait at a limit, the moves in the thread, held messages, Spend `none`, and each turn's subscription name to the payer only; `insights.subscriptions` (per member, summed); `runners.get` with `agents`, progress, failures, `AgentImage`s; `runners.prepareAgent`; the setup checklist's step; automations' profile pickers with the reason.

### 5.9 Settings

Each with a working default and its line in `docs/configuration.md`:

| Setting | Default |
|---|---|
| `OSTRA_AGENTS_DIR` (runner) | `<OSTRA_RUNNER_DATA_DIR>/agents` |
| `OSTRA_RUNNER_NPM_REGISTRY` (runner, from milestone 5's pin) | `https://registry.npmjs.org`: the one registry a runner installs from, the pin's `ostra` CLI and its agents' pins |
| `OSTRA_AGENT_PREPARE` (runner) | `auto`: prepare an agent when a task needs it; `manual`: only on Prepare now or `ostra agents install`; `off`: never, report it `failed: unsupported` |
| `OSTRA_AGENT_IMAGE_CLAUDE_CODE` (runner) | unset: build the agent image; an image reference: use it, after checking its binary |

Members' subscriptions need no setting: the organization's switch is on by default, and Claude's endpoints are constants in the adapter. A fresh install with only the required settings runs Claude Code on a key or a member's subscription; its first Claude Code task prepares the agent on its runner.

---

## 6. Claude Code's capabilities

`CLAUDE_CODE_CAPABILITIES`, ADR 0062's table as amended. Until a case passes on the real Claude Code with the stub model (ticket 05), a capability reads the safe value in brackets.

| Capability | Claude Code | How |
|---|---|---|
| `steerMidTurn` | yes | `_meta.steering.supported`, `_session/steering` (v1) |
| `sessionLoad` | yes | `loadSession` |
| `nativePlan` | yes (no) | its to-do list as ACP plan operations |
| `rejectAndContinue` | yes (no) | a denied call goes back to the model |
| `elicitationForm`, `elicitation` | yes | `AskUserQuestion` as a form |
| `modelBaseUrlAndPlaceholderKey` | yes | `ANTHROPIC_BASE_URL` and the placeholder |
| `sessionArchive` | yes (no) | the transcript folder, archived with `tar` as an argument array |
| `permissionRules` | `native` (`runner-only`) | `ask` rules in `settings.json` |
| `planMode` | `session-mode` | `session/set_mode` `plan` and back |
| `skills` | yes (no) | `skills/` in `CLAUDE_CONFIG_DIR` |
| `mcp` | HTTP and stdio | always over stdin since 0.116.0 |
| `projectConfigOverride` | no | the three repo files hidden |
| `memory` | `mcp` | ostra's MCP tools; auto memory off |
| `reasoningEffort` | as proved (`none`) | `session-option` if 0.116.0 offers a `thought_level` option at `session/new`, else `none` (section 11) |
| `subagents` | `inline` (`none`) | the stamps |
| `promptImages` | as proved (no) | `promptCapabilities.image` |
| `questionFreeText` | as proved (no) | an answer outside a field's options |
| `memberSubscription` | yes | `CLAUDE_CODE_OAUTH_TOKEN` and the key proxy |

The panel reads capabilities from the catalog, never from the agent's name. A capability Claude Code lacks is never drawn as a disabled control; OpenCode, lacking `memberSubscription`, has no Paid by row.

## 7. Parity

### Adapter parity

Every agent-touching feature, on both agents (milestone 7's first spec, section 6, brought up to date). "Proved by" is the agent suite's case, run on both adapters and the fakes.

| Feature | What it asks | OpenCode | Claude Code | Proved by |
|---|---|---|---|---|
| F-023 Live activity | the mapping | yes | yes, plan operations too | the mapping cases; the plan-operations case |
| F-025 Stop | `session/cancel` | yes | yes | the stop case |
| F-089 Key proxy | base URL and placeholder; the count within 2% | yes | yes: `/v1/messages?beta=true`, `count_tokens`, `HEAD /api/hello` | every-call; usage-match |
| F-089, F-018 A member's subscription | `memberSubscription` | no: Paid by isn't offered | yes | the subscription-launch and reply-readings cases |
| F-090 Git proxy | the agent's `git` | yes | yes | push-and-refuse |
| F-016, F-098 Workspace, several repos | the root, repos side by side | yes | yes | two-repo |
| F-030 Open the PR | `set_pull_request_text` | yes | yes | MCP tools |
| F-078 Repo conventions | `AGENTS.md` | yes | yes, and a repo's `CLAUDE.md` | instructions |
| F-064, F-149 Ticket context, files | files in the config folder | yes | yes | context-files |
| F-148 Images in messages | `promptImages` | yes | as proved | the image case |
| F-032, F-033, F-096 Reopen | `sessionLoad`; `sessionArchive`; another agent | yes; yes; template | yes; as proved; template | load, archive, other-agent (both ways) |
| F-047 Crashes | a killed agent | yes | yes | kill |
| F-021 Profiles | instructions, skills, MCP, rules, override | as built | `CLAUDE.md`, `skills/`, MCP, `ask` rules; repo files hidden; hooks, skill shell and bypass off | profile; repo-config; frontmatter |
| F-024 Steer | `steerMidTurn` | yes | yes | the steer probe on every bump |
| F-026 Approvals | requests; `rejectAndContinue`; for this task | yes; no; task-scoped | yes; as proved; `allow_always` writes a hidden path, restored before the commit | approval, deny, allow-for-this-task |
| F-063 Plan first | `planMode`, `nativePlan` | as built | `session-mode`; plan operations | plan-turn |
| F-062, F-151 Questions | `elicitationForm`, `questionFreeText` | yes, yes | yes, as proved | question |
| F-137 Effort | `reasoningEffort` | `session-option` | as proved | effort |
| F-138 Subagents | `subagents` | `background` | `inline` | subagent cases |
| F-084, F-037 Usage, budgets | the proxy counts; the profile's model everywhere | yes | `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`; a subscription's turns outside spend | every-call; subagent-model; the domain's spend tests |
| F-068 Runaway | stall clock, spend cap | yes | yes; a subscription's cap in tokens | stall, cap |
| F-110, F-111 Memory | `memory`; its own off | `mcp` | `mcp`; auto memory off | memory; native-memory-off |
| F-014, F-015, F-093 Runners | the agent on the runner | bundled | installed at the pin; agent image; managed policy refused on `host` | the runner's agent tests; managed-policy |
| F-039 Images | the base image | pins it | never in a published image (Q266) | `pnpm check:images` |
| F-116 Egress | no traffic of its own | yes | the four traffic variables: one host, the base URL (the spike) | the network case in the Linux job |
| F-099, F-100 Refine, review | read-only | yes | `deny` rules; ostra's tools denied by name | read-only, tools |
| F-012 Linear agent mode | activities | yes | yes; subagents under their parent | agent-mode |
| F-101 Automatic turns | `elicitation` | yes | yes | automatic-turn |
| F-113 Onboarding | `propose_environment` | yes | yes | proposal, commit |

### Runner parity

A Claude Code task behaves the same on a personal and a pool runner and on every executor, on a key and on a subscription: the token in use reaches the key proxy exactly as a key does, a move to another subscription happens in the key proxy alone, and Claude Code's install depends on the agent, not on what pays (the targets' choice 15). Two differences, both ADR 0029's: on `host` the install is in the runner's data folder and a machine with a managed Claude Code policy can't run it (`failed: unsupported`, Q267); on `host` the agent reaches what the account can, the runner's memory included (ADR 0029, ADR 0062). On `docker` and `kubernetes` the agent image comes from the base image's digest, and nothing is downloaded when a box starts. A minor-10 runner runs OpenCode only.

## 8. Test seams

- **Postgres:** milestone 1's helper, a database per test file; every test that reads subscriptions, profiles or sessions also checks another organization's rows, and another member's subscriptions, stay invisible.
- **Claude Code:** `FakeClaudeCode` in CI; the real one at the pins with the stub model on this machine and in the Proof run.
- **Anthropic:** a fake API (`apps/runner/src/testing/fake-anthropic.ts`) behind the key proxy: records each request's method, path, header names and which header held which credential (never a value but `anthropic-beta`; two subscriptions' test tokens told apart by a fixed marker the test compares, never printed), answers with scripted `anthropic-ratelimit-unified-*` headers, a 429 at a limit with and without a reset, and a 401. A fake sign-in (`adapter-claude-code/src/testing/fake-claude-account.ts`): the authorize URL's parameters checked, a code issued once, the exchange answering the token, the account's UUID and email and `expires_in` (a second account on demand), a used or expired code refused, the profile read answering 200, 401 or 403.
- **The account kit port:** a fake `ClaudeAccountKit` in `domain/testing/` with each outcome, for the use cases.
- **npm and images:** a fake registry (a local tarball server) for the `host` install; milestone 3's fake engine and milestone 5's fake BuildKit for images.
- **Time:** the expiry, the limit's reset and the continuation read the `Clock` port; the scripted run advances it.
- **Secrets by value:** every test that touches a token searches logs, events, files, process command lines and the agent's environment for its value, and never prints it.
- **Text that is data:** a pasted code or token with shell syntax, a line break, a URL, 64 KiB; none reaches a shell command or a log line.

## 9. Every ticket's checks and commit

As milestones 11 and 13 (`specs/m11-trackers-jira/spec.md`, section 10). In short:
- **UI work loads `ui-taste` first, every time** (`AGENTS.md`, the maintainer, 2026-12-09). A ticket that touches a screen or a screen's words starts by loading the `ui-taste` skill and reading its craft and polish playbooks, builds 1:1 to the approved targets in `context/brand/app-targets/m12-claude-code/` (and `app-targets/m7/runner-agents.md` for ticket 21), then screenshots each screen at the target's viewport, dark and light (and phone where drawn), compares it side by side with the target, and lists every deliberate difference under its `## Comments`.
- **Checks once, then push.** `pnpm typecheck`, `pnpm lint` and `pnpm test` for the touched packages (and their direct consumers when a shared type changes), once before each push. `pnpm check:licenses` passes. GitHub CI runs the rest; a failure from the change is fixed forward.
- **The whole-repo checks** run for tickets that touch the schema, credentials, the runner protocol or anything that runs agent output: 01, 02, 03, 04, 06, 07, 08, 09, 10, 11 and 12.
- **Browser specs run once,** at the launch gate's Proof run; a fix that needs browser proof runs only its own spec file locally.
- **Proof:** each condition of F-018 has a test named with its key that exercises it through the real code path, and CI runs it. No proof file. c20 waits for the launch gate's live demo; the real-agent half of c2 and the Linux half of c3 wait for its Proof run.
- **No secret in the commit,** and no token, code, key, prompt or usage figure in a log line (figures are content of the member's: IDs and counts only).
- **Dependencies:** section 10.
- **Stage only the ticket's own paths,** no `git add -A`, no stash. A gitmoji message of at most 50 characters, no AI attribution. Rebase onto `origin/main`, then push to `origin main`.
- **Work in a worktree** from `origin/main`, never in `c:/Users/santi/ostra`. Kill every process started, with its whole tree, and remove the worktree at the end.
- The ticket file gets its `Status:` updated and a line under `## Comments` with the commit's hash.

### 9.1 How each condition gets proved

A condition's key is its sentence's place in F-018's "done when" (`features.md`).

- c1: the launch at the pins, as an argument array, `--hide-claude-auth`, the runner's Node, exactly the allowlist (04)
- c2: every agent feature through the interface or a declared capability; the suite and the parity test on the fake in CI and on the real Claude Code with the stub model; safe values until proved (03, 04, 05)
- c3: installed at the pin, never in a published image; `host` install, agent images; the checksum from `manifest.json`, checked before every launch; the Agents section (02, 05, 06, 10, 21)
- c4: offered only where Claude Code is ready or can be prepared; "Preparing Claude Code on this runner"; a minor-10 runner gets OpenCode only; a managed policy refused (02, 06, 08, 10)
- c5: Paid by, on Claude Code profiles only; a key's Anthropic-format models; a subscription's Claude models (03, 04, 08, 13, 17)
- c6: one or more subscriptions, each by Sign in with Claude (PKCE, the code once) or the paste, checked; Connect another; the same known account refused twice, an unknown one allowed (04, 08, 09, 12, 14)
- c7: the list: name prefilled and editable, email and plan when known, its own meters, its status, Use for; the member's order is the tasks' order (08, 09, 12, 14)
- c8: each token encrypted, never returned, never logged, only the one in use and only to the lease holder of the payer's task, one at a time; `credentials.changed` on a move; the placeholder and the bearer swap, headers and body unchanged; every runner and executor; found nowhere by value (02, 04, 07, 09, 23)
- c9: the starter pays for the whole task; each turn on their first allowed, usable subscription not at a limit; none allowed can't start, New task says why; automations can't use a subscription profile (08, 11, 13, 15)
- c10: the switch, on by default; off: no start, running ones wait, tokens kept (08, 11, 12, 18)
- c11: the reply headers to each subscription's figures; only its member sees them; admins see turns and tokens per member, summed, never a percentage or which accounts (07, 11, 12, 13, 14, 15, 18, 19)
- c12: at a limit: the reset from the headers, the turn ends without failing, the task moves on to the next allowed subscription with the thread's line; waits only when all are at limits, the earliest reset, held messages, queued tasks; continues at the reset (03, 07, 08, 11, 16)
- c13: Paid by on New task with two or more allowed: Automatic or one pinned; a pinned task waits at its limit; Properties change it from the next turn (08, 11, 13, 15, 16)
- c14: tokens and the subscription recorded per turn, no cost, outside spend and budgets; Spend "None · a subscription"; the footer's name to its member only; Insights' section; ostra's share per subscription (08, 11, 13, 14, 16, 19)
- c15: one gone moves its tasks on; none left: the wait and the needs-you, never moved to another member or a key; Disconnect's dialog and deletion (08, 09, 11, 14, 16)
- c16: per subscription, two weeks before the end: Renew and the needs-you naming it; at the end, its row says so, and New task's line when no other can pay (09, 14, 15, 20)
- c17: reopen on another agent from the rebuild template, both ways (03, 08, 11)
- c18: Home's model step by a subscription, and the default profile it makes (08, 13, 20)
- c19: the scripted run on the fakes, in CI, with two subscriptions (23)
- c20: the live task on the maintainer's subscription at the launch gate (milestone 7's ticket 32, after 24)

## 10. Dependencies

**`@agentclientprotocol/claude-agent-acp` 0.116.0, and through it `@anthropic-ai/claude-agent-sdk` 0.3.337 (Claude Code 2.1.337) and `@agentclientprotocol/sdk` 2.13.2: approved by the maintainer on 2026-12-09 (ADR 0062, ADR 0007's entry confirmed again).** They're in no `package.json` and no lockfile: the runner installs them at run time on `host`, or into an agent image (ADR 0046). The Apache-2.0 adapter package lists no Anthropic package. ostra's own driver keeps its own `@agentclientprotocol/sdk` pin (2.7.0); a bump of it is its own change. Nothing else is added: the account kit uses `fetch`, the hashes `node:crypto`. If a builder wants another library, that's a question for the maintainer first (`AGENTS.md`).

## 11. What research leaves unverified, and how this spec handles it

`research/claude-code-acp.md` §8.11 and the spike's "Not settled" list them; none is assumed true in the code paths above.

| Open fact | How the build handles it | Owner |
|---|---|---|
| Whether Anthropic takes a real subscription token through the proxy (the spike used placeholders) | the proxy changes only the credential header and forwards Claude Code's own headers and body, as the spike showed Claude Code sends them; the live check runs a real one | 07, 32 |
| What `/api/oauth/profile` answers a setup-token token (`user:inference` only) (§8.7) | the paste's check and the plan read (Q376): 200 keeps it and names the plan; a refusal for scope keeps it with the plan unknown; Anthropic's invalid-token 401 refuses it; anything else keeps nothing and says "couldn't reach Claude"; the live check records the answer | 09, 32 |
| A real 429's body and headers at a subscription's limit, and whether it carries `Retry-After` (§8.9) | the reset from `-reset`, the window from `-representative-claim`; without a reset, that subscription's latest reset for that window, else one hour, then checked again | 07, 08, 11 |
| Whether 0.116.0 offers a `thought_level` config option (F-137) | `reasoningEffort` read from `session/new`'s config options by ticket 05 on the real agent; `none` until then, and the panel hides the control | 04, 05 |
| Traffic with Claude Code on Linux and macOS (the spike ran on Windows) | the network case in the Proof run's Linux job; macOS untested at launch, as for OpenCode | 05, 32 |
| Whether a repo agent's `mcpServers` or `permissionMode` still wins over ostra's settings | the frontmatter case; if it does, `.claude/agents/` joins `repoConfigPaths` and ADR 0062 says so | 04, 05 |

**Open questions this spec raises** (in `context/open-questions.md`, each with its default; nothing waits on them): Q374 (the token's end as a needs-you), Q375 (a departed member's subscription tasks), Q376 (checking a pasted token), Q377 (a subscription task's spend cap), Q378 (the same Claude account for two members), Q379 (a pinned subscription gone).

## 12. Builders and their tickets

Six builders: **core**, **runner**, **api**, **web**, **adapters** (ticket 04 and 05 may run as one agent, the Claude Code agent), and the **maintainer** (24). The contracts land first (01, 02, 03). Milestone 13 runs at the same time; the two touch different packages except `features.md`, `build-order.md` and `open-questions.md`, which each edits in small commits.

| # | Ticket | Builder | Blocked by | Visual |
|---|---|---|---|---|
| 01 | DB: the milestone 12 migration | core | none | no |
| 02 | Protocol: minor 11 | runner | none | no |
| 03 | Adapter SDK: options, installs, the subscription, inline subagents, plan operations, the limit | adapters | none | no |
| 04 | The Claude Code adapter, its account kit and its fake | adapters (the Claude Code agent) | 03 | no |
| 05 | The agent suite on the real Claude Code | adapters (the Claude Code agent) | 04, 06 | no |
| 06 | Runner: Claude Code at its pin, agent images, the agents report | runner | 02, 03 | no |
| 07 | Runner: the key proxy for a subscription, and the turn at the limit | runner | 02, 03, 04 | no |
| 08 | Domain: the catalog, Paid by, subscriptions, the choice, the limit, spend, reopen, setup | core | 01, 02, 03 | no |
| 09 | Core: a member's Claude subscriptions, their end, and the token in use to the runner | core | 04, 08 | no |
| 10 | Core: agents on runners and choosing by agent | core | 02, 06, 08 | no |
| 11 | Core: the usage figures, moving on at a limit, the wait and the continuation | core | 07, 08, 09 | no |
| 12 | API: Account › Claude's list and the organization's switch | api | 08, 09 | no |
| 13 | API: profiles, tasks, New task's line, runners, Insights, setup | api | 08, 10, 11 | no |
| 14 | Web: Account › Claude, the member's subscriptions | web | 12; the targets' update | yes |
| 15 | Web: New task's line, Paid by and the profile menu | web | 13; the targets' update | yes |
| 16 | Web: the task page at a limit, moving on, Paid by and the needs-you | web | 13; the targets' update | yes |
| 17 | Web: the profile editor's Paid by | web | 13 | yes |
| 18 | Web: Models › Keys, Claude subscriptions | web | 12 | yes |
| 19 | Web: Insights, subscription use by member | web | 13 | yes |
| 20 | Web: Home's model step and the token's needs-you | web | 12, 13; the targets' update | yes |
| 21 | Web: a runner's Agents | web | 13 | yes |
| 22 | Docs: Claude Code, subscriptions and agents on runners | core | 12, 13 | no |
| 23 | The scripted run on the fakes, and the ledger | core (lead) | 01 to 22 | no |
| 24 | The maintainer's steps outside the code | maintainer | none (its live check: 23) | no |

**Who starts when.**
- **core** takes 01 at once, then 08 once 02 and 03 are in, then 09, 10 and 11 as their blockers land.
- **runner** takes 02 at once, then 06, then 07 once 04 is in.
- **adapters** take 03 at once; the Claude Code agent takes 04 once 03 is in, then 05 once 06 can install the pins.
- **api** takes 12 once 09 is in, 13 once 10 and 11 are.
- **web** builds 17, 18, 19 and 21 against the approved targets as their API lands; 14, 15, 16 and 20 wait for the targets' update for several subscriptions (2026-12-09), then build to it.

## 13. Screens and their targets

**Approved 2026-12-09** (`context/brand/app-targets/m12-claude-code/README.md`, its 18 choices as recommended), and milestone 7's runner target. **Updated and approved 2026-12-09** for several subscriptions per member (`c5379e65`, the README's choices 19 to 33, approved in advance by the maintainer: "just approve them"): Account › Claude's list (names, order, Use for, a row's meters and status, Connect another subscription, the Disconnect dialog per subscription), New task's Paid by choice and line, the thread's line when a task moves on, a turn's footer with the subscription's name, Properties' Paid by, and the needs-you per subscription. Tickets 14, 15, 16 and 20 build to that update, which adds `task-claude-wait` (every allowed subscription at its limit) to the targets below. Each web ticket builds its screens 1:1 to them, with the copy in the README's "The copy" under the keys its "What the build needs" item 8 names.

| Target | Screen | Ticket |
|---|---|---|
| `claude-connected`, `claude-connect`, `claude-code`, `claude-states`, `claude-connected-phone`, `claude-code-phone` | Account › Claude: connected, connecting (two steps), every state, the Disconnect dialog, phone | 14 |
| `new-task-claude`, `new-task-claude-states`, `new-task-claude-phone` | New task's line, Paid by, the profile menu | 15 |
| `task-claude-limit`, `task-claude-states`, `task-claude-limit-phone` | The task at the limit, continued, queued at a reset, Q366's needs-you, a turn's footer and tooltip, the task to an admin, a key task | 16 |
| `profile-claude`, `admin-claude-states` (the profile cells) | The profile editor's Paid by, Claude's models, an OpenCode profile without it | 17 |
| `models-subscriptions`, `admin-claude-states` (the switch's cells) | Models › Keys' section, the turn-off dialog | 18 |
| `insights-subscriptions` | Insights' section, the figure's note, the panel's line | 19 |
| `setup-checklist-claude`, `admin-claude-states` (Home's cells) | Home's step 2, done by a subscription; the token's needs-you row | 20 |
| `app-targets/m7/runner-agents.md` | A runner's Agents section, at 0.116.0 | 21 |

The rules of the targets' README hold: only the member sees their figures; amber only on New task's line at 90% and the needs-you items; Paid by only on a Claude Code profile; one primary per page; Claude's colour only inside its mark (`ClaudeMark`, from Simple Icons 16.30.0, its source in a comment).

## 14. Glossary and domain model

Added with this spec, in `GLOSSARY.md`: **Paid by** and **Usage limit**; **Claude subscription** changed to several per member. Ticket 08 adds to `domain-model.md` a member's Claude subscription, several per member (`connected` → `ending` → `ended`), an agent on a runner (`available` → `preparing` → `ready` | `failed`), an agent image (`building` → `ready` | `failed`), and a task's wait at a usage limit under the task's and the session's lifecycles.

## 15. Choices this spec makes

Settled here (the targets' choices, as approved, and the lead's calls on the rest):
- **Q365** (how spend shows a subscription's turns): tokens shown, no cost, outside budgets; Insights counts turns and tokens per member; only the member sees their windows (the targets' choices 10 and 13).
- **Q366** (what pays when no member's subscription can): a task no member started can't use a subscription profile, and the automation's picker says why; a task whose payer has no allowed subscription left waits with a needs-you for that member, to connect one or reopen on a key-paid profile, and never moves to another member's subscription or a key on its own (the targets' choices 16 and 18, with several subscriptions: one gone moves its tasks on to the next).
- **Q250 to Q253, Q264, Q265 and Q267, re-checked against 0.116.0:** as settled, with ADR 0062's amendments (section 6, section 5.4). Q253: the live check runs Claude Code on the maintainer's own subscription, and a key's path is proved on the stub model in CI. Q264: a minor-10 runner, OpenCode only. Q265: Claude Code's subagents map onto F-138's `subagentId`, not a `parentToolCallId`. Q267: one more reason, the policy's `env`.
- **The payer is `Task.creatorMemberId`**, so a follow-up review task is paid by the member who started its code task, as it already inherits that member.
- **A pasted token ends a year after it's pasted** (the targets' `claude-states`), or sooner on a refusal.
- **The organization's switch lives on `OrganizationSetting`**, read as on when the row isn't there.
- **No server setting** for Claude's endpoints: constants in the adapter, injected in tests.

Settled by the maintainer later on 2026-12-09 ("a member should be able to connect SEVERAL subscriptions"), and built here: several subscriptions per member, each named, ordered and scoped to projects; no account twice for one member; the starter's first allowed subscription not at a limit pays each turn; at a limit the task moves on and waits only when all are at limits; New task's Automatic or pinned Paid by, changed in Properties from the next turn; each turn records its subscription; only the token in use reaches the runner; a disconnect moves tasks on, and Q366's needs-you comes only when none is left; expiry per subscription; admins see sums per member. The lead's calls on what that leaves:
- **A move at a limit ends the turn and starts the next one** on the next subscription with ostra's continue line, rather than retrying the refused request inside the turn: Claude Code ends a turn on a subscription's 429 (the spike), and a new turn is the path the wait's continuation already takes.
- **The choice runs before every turn**, so an Automatic task goes back to the first subscription once its limit resets.
- **A disconnect moves tasks on at once** (`credentials.changed`), so a deleted token isn't used past the key proxy's next request; an ended, refused or descoped one is replaced at the next turn.
- **Names are the member's:** a turn's footer, the thread's move line and the panel show a subscription's name only to its member; everyone else reads "Sam's Claude subscription". Admins never see how many a member has.
- **A pinned subscription gone clears the pin** and the task goes Automatic, saying so (Q379's default).
