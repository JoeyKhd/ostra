# 10: Core: agents on runners and choosing by agent

Status: ready-for-agent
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

- [ ] `F-018/c3`: a runner's reported agents and their state reach the runner's record; `agent.failed` keeps its reason; an `AgentImage` row per base digest and version, reused.
- [ ] `F-018/c4`: a Claude Code task waits "Preparing Claude Code on this runner" while a runner prepares and is dispatched once it's `ready`; a minor-10 runner and a runner whose Claude Code is `failed: unsupported` are never chosen; a pool with no runner that can run it waits `agent-missing`; an OpenCode task is unchanged.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ choose runners by agent`.

## Comments
