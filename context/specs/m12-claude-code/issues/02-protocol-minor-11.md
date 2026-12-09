# 02: Protocol: minor 11

Status: ready-for-agent
Builder: runner
Blocked by: none
Features: F-018 (c3, c4, c8, c11, c12)
Packages: `packages/protocol`
Spec: `../spec.md`, section 5.2; milestone 7's ticket 01 (`wontfix`, its text the start)

## What to build

- **`PROTOCOL_MINOR` 11**, the version matrix's recording of a minor-11 build, and the window of one minor: a minor-11 server reads 10, 11 and 12 and refuses the rest.
- **A runner's agents** on `hello` and `status` (absent below 11), with the optional `progress` of a preparing agent.
- **The runner events** `agent.preparing`, `agent.ready`, `agent.failed` (reasons `checksum`, `install`, `build`, `registry`, `unsupported`), in the runner events' union only; a test fails if a union the gateway parses holds both these and the task events' `agent.*` kinds.
- **The commands** `agent.prepare` and `credentials.changed { taskId }` (a reference only: the runner fetches the task's credentials again before the task's next command), and the offer decline reason `agent-missing`. `isTaskOfferable(spec, peer)` refuses a peer below 11 for any agent but `opencode`, and any spec with `paidBy`.
- **The task spec's agent section at minor 11:** `options` (optional record) and `paidBy` (`key` default, `member-subscription`); with `member-subscription`, `providerId` and `modelId` are `null` and `endpointModelId` is Claude's model ID (a refinement says so both ways). Encoding for a lower minor drops nothing a lower runner could get: such a spec is never offered to it.
- **Task events at minor 11:** `subscription.usage`, `turn.limited`, `subscription.refused` (section 5.2), each a strict object of numbers, enums and the `subscriptionId` the credentials named, and the kinds' minor set (`minor11EventKinds`), so a sender checks the minor first.
- **Credentials at minor 11:** `model.subscriptionId` (optional), dropped by `encodeTaskCredentialsForMinor` below 11; still one model token.
- Every schema's description says what's never in it: a token, an install's path outside the runner's data folder, an agent's environment.

## Done when

- [ ] `F-018/c4`: a minor-10 peer is never offered a Claude Code task or a spec with `paidBy`; the matrix at minor 11 accepts 10, 11 and 12 and refuses the rest.
- [ ] `F-018/c8`: `credentials.changed` carries no secret, only the task's ID; a model credential holds one token and its `subscriptionId`, which a minor-10 encoding drops.
- [ ] Round-trip tests for every new shape, refusals for an unknown field (ostra owns these formats), and a `member-subscription` spec with a `providerId` refused.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add protocol minor 11`.

## Comments
