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
  - On `kubernetes` the row would be the organization's registry's, with its pool. The runner reports Claude Code `failed: unsupported` there for now, so no row is written yet. *Changed 2026-12-10 (ticket 06's kubernetes image): a pool runner's `agent.ready` writes the registry's row, with the image's name there; a personal runner's never does. The dispatch names the image the runner reported on each Claude Code box on `kubernetes`, and no project snapshot for an agent ostra doesn't bundle, on any executor.* *Changed again 2026-12-10: the project's snapshot of that agent, built on its image, is used where there is one at the runner's version (below).*
  - A failed build has no row (the event names no base); its failure is on the runner's agents.
- **The task spec.**
  - A subscription session carries `paidBy: member-subscription`, `providerId` and `modelId` `null`, the session's `subscriptionModel` as `endpointModelId`, `anthropic-messages`, text and image inputs, and no reasoning controls (its effort clamps to `default`). Its spend cap counts tokens (Q377).
  - The profile's options go only to an agent the runner doesn't bundle. An OpenCode task's spec is unchanged.
- **The API's runner choices** (`tasks.runnerChoices`) pass the profile's agent too, so the picker's reasons match the dispatch.

**Deferred.**

- ~~**A project's snapshot built on the agent image.**~~ *Built 2026-12-10 (the lead's word: an adapter-parity gap, not a deferral). See below.*
- **F-093** (named in Features) is unchanged: its `box.unscheduled` path is untouched.

**A project's snapshot built on the agent image (built 2026-12-10).** A Claude Code box used to skip the project's snapshot and run the project's setup on every task, while an OpenCode box started from the snapshot. Now a project has a snapshot per agent its tasks use.

- **The rows.** `Snapshot.agent` (`null` for the base image's, which bundles OpenCode; `claude-code` for one built on its agent image) and `Snapshot.agentVersion` (the version the build went out at), added first (migration `20261210400000_snapshot_agent`). A finished build replaces only its own agent's ready snapshot.
- **The triggers.** An environment change, a lockfile push, Rebuild and the nightly build the base image's snapshot, then one for each agent ostra doesn't bundle that the project uses: its default profiles' agents (not archived), and the agents it had a snapshot of in the last 30 days. A Claude Code task on a runner whose Claude Code version has no snapshot queues one, once per version and base build. The project needs a ready base snapshot for this, and a failed build isn't retried until the base is built again. The sweep sends each variant on its own (`requeueSnapshots` by project and agent). No new snapshot reason: a queued one reads `environment-changed`.
- **The build.** Core sends an agent's build only to a runner that has that agent `ready`, so minor 11. `snapshot-build` carries `agent: { name, version }` from minor 11, and the encoder drops it below. The runner checks that it has that version ready, or reports `snapshot.failed` without building.
  - On `docker`: the build is `FROM` the runner's own agent image (its tag, or the image `OSTRA_AGENT_IMAGE_CLAUDE_CODE` names). It's kept, or pushed when the organization has a registry.
  - On `kubernetes`: the snapshot build pod (rootless BuildKit) builds `FROM` the agent image's base by digest, with the agent image's own lines (the install and the binary's checksum check) and its build argument (`OSTRA_NPM_REGISTRY`), then the project's setup. It's pushed through the snapshot's own push credential, as any snapshot. It doesn't pull the pushed agent image itself, because the build step has no registry credential (only the push step does), and giving it one would put that credential beside the project's setup script. The layers are the agent image's own, at the same pin and checksum.
- **The choice.** A box starts only from its task's agent's snapshot, at the version its runner has ready, never another agent's or a stale version's. This replaces the guard that skipped the snapshot for Claude Code. An agent with no such snapshot keeps the guard: on `docker` the box starts from the runner's agent image, and on `kubernetes` from the registry's agent image, by digest.
  - The spec's kept snapshot (`specSnapshot`) is filtered by the task's profile's agent and the runner's version.
  - The registry's (`registryImageForProject`) is filtered the same way.
  - The runner preferred for holding the snapshot (`snapshotRunnerInTx`) holds the task's agent's.
  - A profile that switches agent gets the other agent's snapshot on its next task. The runner side uses the spec's snapshot for any agent, since core names only the right one.
- **What's left out.** The environment page still shows the base image's snapshot only (`environments.snapshot.get` filters `agent: null`). An agent's snapshot is visible in the registry's list.
- **Tests.**
  - `apps/core/src/snapshots/snapshots.test.ts` (`F-018/c3`, the real path from the trigger through the sweep, the runner's result, the dispatch and the spec):
    - on `docker`: the variant waits for a runner with Claude Code ready and is built there at its version; both ready; OpenCode and Claude Code boxes each get their own; a profile switched to OpenCode gets the base's; a runner whose Claude Code moved on gets none, and one build is queued and sent at the new version;
    - on `kubernetes` with the registry: both built with BuildKit and pushed; Claude Code's box starts from its snapshot by digest and OpenCode's from the base's; at another version, from the registry's agent image, with a build queued.
  - `packages/adapters/adapter-executor-kubernetes/src/snapshots.test.ts` (`F-018/c3`) proves the kubernetes build on the executor's fake cluster: a recording BuildKit shows the base by digest, the agent image's lines and build argument, then the setup, scanned and pushed. CI has no kind job (kind runs only in `proof.yml`, at the launch gate), so these are the executor's own tests on its fake cluster, not the shared executor contract suite.
  - `packages/adapters/adapter-executor-docker/src/snapshot/snapshot.test.ts` (`F-018/c3`): the plan and the build `FROM` the agent's image with its build arguments.
  - `apps/runner/src/agents/docker-agent-image.test.ts` (`F-018/c3`): the runner builds on its Claude Code image at the planned version, fails another version without building, and a Claude Code box starts from the spec's snapshot.
  - `packages/protocol/src/runner/minor-11.test.ts` (`F-018/c3`): the field from minor 11, dropped below.
