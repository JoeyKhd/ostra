# 02: Protocol: minor 11

Status: done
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

- [x] `F-018/c4`: a minor-10 peer is never offered a Claude Code task or a spec with `paidBy`; the matrix at minor 11 accepts 10, 11 and 12 and refuses the rest.
- [x] `F-018/c8`: `credentials.changed` carries no secret, only the task's ID; a model credential holds one token and its `subscriptionId`, which a minor-10 encoding drops.
- [x] Round-trip tests for every new shape, refusals for an unknown field (ostra owns these formats), and a `member-subscription` spec with a `providerId` refused.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add protocol minor 11`.

## Comments

- **Done 2026-12-09** in `packages/protocol`. The tests are `src/runner/minor-11.test.ts` (`F-018/c4`, `F-018/c8`, the round trips and refusals, and the union test) and the version matrix's minor-11 row (`F-018/c4`), with `recorded/minor-12.json` as the synthetic build one ahead.
- **The offer's reasons** are three, checked in this order:
  - `other-agent`: any agent but `opencode`.
  - `paid-by`: a spec that names who pays, even `key`, since a minor-10 runner would never read it.
  - `agent-options`: options that runner would drop.

  Empty options need nothing new.
- **Encoding down:**
  - A `member-subscription` spec throws below minor 11, since it's never offered there.
  - A key's spec drops `options` and `paidBy`, and a spec with neither is sent unchanged.
  - `taskSpecSchemaV10` and `taskCredentialsSchemaV10` are what a minor-10 runner reads, and `taskSpecResponseSchemaFor` and `taskCredentialsResponseSchemaFor` answer with them.
- **`usage.recorded`** takes `providerId` and `modelId` both `null`, never one alone, for a call a member's subscription paid.
  - Such an event is minor 11's (`eventMinMinor`, `eventSupportedAt`), and a minor-10 codec refuses it.
  - The domain's ingest counts its tokens and prices nothing.
- **The credentials endpoint's** `subscription-unavailable` error code reads as `conflict` below minor 11 (`encodeRunnerHttpErrorForMinor`).
- **The decline reasons** are a schema now (`dispatchDeclineReasonSchema`: `no-capacity`, `draining`, `agent-missing`); the ack still carries a free string.
- **The outbox** stores the two commands as `CommandKind`'s `agent_prepare` and `credentials_changed`. They were added to ticket 01's unreleased migration, and `packages/db/src/enums.ts` maps them, with `AgentPaidBy`, `ClaudeLimitWindow` and `ClaudeUsageStatus`.
- **A gap closed on the way:** minor 8's up-frame codec read events with the current events frame; it reads minor 9's now.
- **The ripple, kept small for the later tickets:**
  - The fold ends a `turn.limited` turn (`turnState: ended`, `meta.limit`) and derives `turn-limited`, which the panel shows as "Waiting · usage limit".
  - Ingest closes the turn with `stopReason: "limited"` and stores the subscription's two events; moving on is ticket 11's.
  - The runner refuses `agent.prepare` and `credentials.changed` as `not-supported` until tickets 06 and 07, and the box dispatchers leave `credentials.changed` to the box's sidecar.
- **2026-12-10, with ticket 06:** `dispatch` gains `agent` at minor 11: the spec's agent, missing for `opencode`, dropped by the encoding below minor 11. An offer carries no spec, so without it a runner can't decline `agent-missing` before it takes the offer. Minors 8 to 10's down codecs now encode through `encodeCommandForMinor`, which drops it. Core sets it on every dispatch (ticket 10).
