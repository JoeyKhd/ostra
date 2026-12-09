# 03: Adapter SDK: options, installs, the subscription, inline subagents, plan operations, the limit

Status: ready-for-agent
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

- [ ] `F-018/c2`: the parity test names every capability and feature for OpenCode and each fake, the new ones included; a plan operation never lands as `agent.unknown`; an inline subagent's message, thought, call and plan carry its `subagentId`, and its plan leaves the task's as it was.
- [ ] `F-018/c5`: `acceptsModel` for both formats; a subscription launch on an adapter without `memberSubscription` is refused.
- [ ] `F-018/c12`: a prompt failing with `errorKind: "rate_limit"` comes back `limited`, never as a crash.
- [ ] `F-018/c17`: the other-agent case runs on two fakes of different agents, from the rebuild template.
- [ ] `verifyAgentBinary` refuses a changed byte; `imageInstall` holds only constants (a task field can't reach it); the auth notifications reach no event.
- [ ] OpenCode's suite still passes.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add the agent SDK's Claude Code additions`.

## Comments
