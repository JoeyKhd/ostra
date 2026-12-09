# 03: Adapter SDK: options, installs, the subscription, inline subagents, plan operations, the limit

Status: done
Builder: adapters
Blocked by: none
Features: F-018 (c2, c5, c12, c17)
Packages: `packages/adapter-sdk`, `packages/adapters/adapter-opencode` (its declarations, in the same commit)
Spec: `../spec.md`, section 5.3; milestone 7's tickets 02 and 03 (`wontfix`, their text the start); ADR 0062, ADR 0067

## What to build

- **`optionsSchema`** (default an empty strict object) and `PrepareLaunchInput.options`; **`requires: { apiFormats }`** and `acceptsModel`.
- **`install: AgentInstall`** (`bundled`, or `npm` with its exact packages, the binary's package by platform and path, and the SHA-256 by platform), `imageInstall(baseDigest)` (lines from constants only), and `verifyAgentBinary` (async; a mismatch, a missing file or a platform without a pin refuses).
- **`memberSubscription`** in `AgentCapabilities`, `readSubscriptionReply(status, headers)` on `AgentAdapter` (base `null`), the `SubscriptionReading` type, and `PrepareLaunchInput.model.paidBy`. A launch with `paidBy: "member-subscription"` on an adapter without the capability is refused before anything starts.
- **`subagents: "inline"`** and `subagentOf(update)` (base `null`): for an inline agent the driver names each update's subagent from it and passes it as `MapContext.subagent`, so F-138's mapping and events work unchanged; the starting call is followed by `subagent.started`, and its completion by `subagent.status`.
- **Plan operations** in `acp/map.ts`: `plan_update` and `plan_removed` per `planId` (the session's own as the task's plan; `plan:<call>` as that subagent's); a `markdown` plan to F-063's plan card. Never `agent.unknown`. The legacy `plan` row unchanged.
- **The limit:** the driver keeps a prompt error's ACP `data`, parsed loosely; `PromptOutcome.limited` when `data.errorKind` is `rate_limit`.
- **Tolerated:** `_auth/status_update` and `auth/status_update` after `initialize`; `agentCapabilities._meta` and the reply's top-level `_meta`. No event, no log line with their content.
- **The scripted fakes** grow: an inline-subagent fake (stamped `_meta.claudeCode.parentToolUseId`, a `plan_update` with `plan:<call>`), a plan-operations fake, an auth-notifications fake, a fake with `memberSubscription` whose prompt fails with -32603 and `errorKind: "rate_limit"`, and a fake requiring `anthropic-messages`.
- **The suite's new cases** (section 5.3) and the parity test's rows for `memberSubscription`, `subagents: "inline"`, plan operations and reopen on another agent (F-033).
- **OpenCode** declares `install: { kind: "bundled" }`, both formats, no options, `memberSubscription: false`, in the same commit.

## Done when

- [x] `F-018/c2`: the parity test names every capability and feature for OpenCode and each fake, the new ones included; a plan operation never lands as `agent.unknown`; an inline subagent's message, thought, call and plan carry its `subagentId`, and its plan leaves the task's as it was.
- [x] `F-018/c5`: `acceptsModel` for both formats; a subscription launch on an adapter without `memberSubscription` is refused.
- [x] `F-018/c12`: a prompt failing with `errorKind: "rate_limit"` comes back `limited`, never as a crash.
- [x] `F-018/c17`: the other-agent case runs on two fakes of different agents, from the rebuild template.
- [x] `verifyAgentBinary` refuses a changed byte; `imageInstall` holds only constants (a task field can't reach it); the auth notifications reach no event.
- [x] OpenCode's suite still passes.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add the agent SDK's Claude Code additions`.

## Comments

- 2026-12-09, runner (the agent and runner line): built as `✨ add the agent SDK's Claude Code additions`.
- **Where the tests are:**
  - The suite's new cases are in `src/testing/agent-subscription-cases.ts`: `F-018/c5`, `c8`, `c11`, `c12`, `c2` three times, and `c17`. They run on every fake and on OpenCode, and a case an adapter doesn't declare checks its off side.
  - The parity rows are in `src/testing/parity.ts`, checked by `parity.test.ts` (`F-018/c2`). The table has 34 features now, with a fake shaped as Claude Code (`fake-acp-agent-rich-subscription`).
  - The unit tests:
    - `src/agent/acp/map.test.ts`: `F-018/c2`, plan operations and inline subagents
    - `src/agent/acp/driver.test.ts`: `F-018/c12` for the limit, and `F-018/c2` for the auth notifications
    - `src/agent/install.test.ts`: `F-018/c3`, the pins and the image's lines
    - `src/agent/launch.test.ts`: `F-018/c5`
    - OpenCode's `opencode-adapter.test.ts`: `F-018/c3`, its declarations
- **The launch path:** `AgentAdapter.launch(input)` checks three things before `prepareLaunch`:
  - who pays (`unsupported` without `memberSubscription`)
  - the model's format (`invalid-input`, naming it)
  - the profile's options, which reach `prepareLaunch` parsed (`invalid-input`)

  The runner's task host launches through it now, with the spec's `options` and `paidBy`. The suite's launch helper does too.
- **The limit:**
  - The driver turns a `session/prompt` error with `data.errorKind: "rate_limit"` into `{ stopReason: "end_turn", limited: true }`.
  - The base's `prompt` takes an `endAtLimit(turnId)` from its caller (ticket 07's task host, which knows the subscription and its window) and ends the turn with the event it gives.
  - Without one, the turn ends `turn.failed` with fixed words ("the agent stopped at its usage limit"), never a crash.
- **Inline subagents:**
  - Each one's ID is its Task call's ID (`inlineSubagentId`).
  - The mapper starts it after the call's `tool.called`, once the call carries its prompt, or at once when one of its own updates comes first. Its call's completion or failure ends it, and the turn's end interrupts one still open.
  - The adapter names each update's subagent with `subagentOf(update)` (base `null`). The base fixes each name's parent and depth from the `subagent.started` it saw.
- **Plan operations:**
  - `plan_update` with `items` goes to `plan.updated` for the session's own plan. A `plan:<call>` plan goes there only when the update names its subagent, so it never replaces the task's plan.
  - A `markdown` plan is said as its own `agent.message`, which is F-063's plan card. Removing it takes nothing back.
  - `plan_removed` of an items plan empties it.
- **Auth notifications:** the driver's transform drops `_auth/status_update` and `auth/status_update` before the SDK sees them, with no log line. `initialize`'s `agentCapabilities._meta` and top-level `_meta` parse loosely.
- **`AgentNpmInstall`:**
  - Its platforms are linux x64 and arm64, each also on musl, plus darwin and win32.
  - The binary's file is `<package>/<path>`, with `.exe` on Windows.
  - `verifyAgentBinary` hashes it as a stream. `agentImageLines` refuses a name, version or digest that isn't one, and the registry is a build `ARG`, so no task field reaches the lines.
- **The `anthropicOnly` fake** is for unit tests: the suite's stub model speaks the OpenAI format, so the fake shaped as Claude Code takes both formats.
