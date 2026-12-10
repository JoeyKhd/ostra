# 10: Core: agents on runners and choosing by agent

Status: done (2026-12-10)
Builder: core
Blocked by: 02, 06, 08
Features: F-018 (c3, c4), F-093
Packages: `apps/core` (the runner gateway, dispatch, the snapshot builder's trigger)
Spec: `../spec.md`, sections 4 ("Preparing Claude Code on a runner"), 5.7; milestone 7's tickets 09 and 35 (`wontfix`, their text the start)

## What to build

- **The gateway** stores a runner's `agents` from `hello` and `status`, and records `agent.preparing`, `agent.ready` and `agent.failed` (audited `agent.prepared`, `agent.prepare_failed`) before acting on them.
- **Preparing:** `agent.prepare` sent once per runner, agent and version when a task needs it and the runner says `available` (with `OSTRA_AGENT_PREPARE=auto`), or on Prepare now (ticket 13's `runners.prepareAgent`); `AgentImage` rows for `docker` and `kubernetes`; a project's snapshot built on the agent image when its profiles use Claude Code.
- **Dispatch:** the domain's runner choice with the agent filter and the prepare outcome; the task spec carries `options` and `paidBy`; a spec with `paidBy` never goes to a minor-10 peer; an offer declined `agent-missing` moves on and records the reason.
- **The queue's words:** `agent-preparing` and `agent-missing` reach the task's wait line.

## Done when

- [x] `F-018/c3`: a runner's reported agents and their state reach the runner's record; `agent.failed` keeps its reason; an `AgentImage` row per base digest and version, reused.
- [x] `F-018/c4`: a Claude Code task waits "Preparing Claude Code on this runner" while a runner prepares and is dispatched once it's `ready`; a minor-10 runner and a runner whose Claude Code is `failed: unsupported` are never chosen; a pool with no runner that can run it waits `agent-missing`; an OpenCode task is unchanged.
- [ ] The whole-repo checks pass (run once after ticket 13, the lead's word of 2026-12-10; this ticket's packages pass: domain, core, API).
- [x] Committed as `✨ choose runners by agent`.

## Comments

**Built (2026-12-10).** Tests:

- `apps/core/src/dispatch/runner-agents.test.ts` runs the whole of core (`startCore`) with fake runner peers that answer as the runner's agent supply does:
  - `F-018/c3`: hello's agents on the runner's row; `agent.failed`'s reason kept through a later `status`, and audited without the runner's line; one `AgentImage` row per base digest and version, reused by a second task and by a repeated `agent.ready`; none for an install's `ready`.
  - `F-018/c4`: the offer carries `agent`; on `auto` the runner declines `agent-missing` after `agent.preparing`, the task waits `agent-preparing` with no hot loop, and it's offered again and accepted once `agent.ready` comes. A minor-10 runner and a `failed: unsupported` one are never offered it, and the pool waits `agent-missing`. An OpenCode task runs as before, and a minor-10 runner gets no `agent`. A `manual` decline isn't offered again until the runner says hello again.
- `packages/domain/src/fleet/fleet.test.ts` (the pure choice): ready first, then preparing holds, then an `available` runner is offered; a later pool's ready runner beats the first pool's preparation; a personal runner's three answers; the report merge.
- `apps/core/src/claude/tokens.test.ts` (`F-018/c8`): a subscription session's spec says `paidBy: member-subscription` with Claude's model, no provider and no token, and caps in tokens (Q377).

**Changed from the ticket, and why.**

- **A task's need prepares Claude Code through the offer itself, not through `agent.prepare`.** The choice offers a task to a runner that has Claude Code `available` when none has it ready and none is preparing it. The runner on `auto` starts preparing and declines `agent-missing` (builder A's supply), and core waits for `agent.ready`. Core can't tell `auto` from `manual`, so sending `agent.prepare` itself would override `manual`.
  - A `manual` runner declines without preparing. Core marks the agent `declined` on the runner's row and doesn't offer it there again until its next `hello`, so nothing loops.
  - `agent.prepare` is sent only by Prepare now: `prepareAgentOnRunnerInTx` is in the domain, ticket 13 wires `runners.prepareAgent`. It sends nothing to a runner below minor 11, for an agent the runner doesn't list, or while the agent is preparing or ready.
- **The choice's order.** Within a pool: a runner with the agent ready and room. Then a runner preparing it holds the task (`agent-preparing`, the furthest miss). Then an `available` runner with room takes the offer. Then `queued`.
  - A later pool's ready runner wins over a first pool's preparation.
  - A runner below minor 11, a failed one (any reason, not only `unsupported`) or a declined one can't run the agent: `agent-missing`, a "what a runner is" miss checked after the size.
  - A personal runner that can't run it waits `agent-missing` too. The web's words say "the project's pools", so the personal case's words are the web builders' to adjust.
- **Where the runner's state lives.**
  - The runner's row keeps core's additions on each agent: `failure` (the reason and the line) and `declined`. A `status` keeps both while the state stands; a `hello` clears the decline.
  - An agent change wakes the runner's tasks: the pool's admission, or the queued tasks of a personal runner.
- **`AgentImage`.**
  - The row is keyed on `agent.ready`'s `baseDigest`, added to the protocol for this by builder A (c6585903). No base digest means `host`: no row.
  - On `kubernetes` the row would be the organization's registry's, with its pool. The runner reports Claude Code `failed: unsupported` there for now, so no row is written yet. *Changed 2026-12-10 (ticket 06's kubernetes image): a pool runner's `agent.ready` writes the registry's row, with the image's name there; a personal runner's never does. The dispatch names the image the runner reported on each Claude Code box on `kubernetes`, and no project snapshot for an agent ostra doesn't bundle, on any executor.*
  - A failed build has no row (the event names no base); its failure is on the runner's agents.
- **The task spec.**
  - A subscription session carries `paidBy: member-subscription`, `providerId` and `modelId` `null`, the session's `subscriptionModel` as `endpointModelId`, `anthropic-messages`, text and image inputs, and no reasoning controls (its effort clamps to `default`). Its spend cap counts tokens (Q377).
  - The profile's options go only to an agent the runner doesn't bundle. An OpenCode task's spec is unchanged.
- **The API's runner choices** (`tasks.runnerChoices`) pass the profile's agent too, so the picker's reasons match the dispatch.

**Deferred.**

- **A project's snapshot built on the agent image.** The runner starts a Claude Code box from its agent image and skips the project snapshot (`box-dispatcher.ts`). Building a snapshot on the agent image needs the snapshot build to take the agent's image as its base, a runner-side change first. Until then, a Claude Code box runs the project's setup each time.
- **F-093** (named in Features) is unchanged: its `box.unscheduled` path is untouched.
