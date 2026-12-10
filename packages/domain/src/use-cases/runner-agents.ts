import type { Logger } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import { leaseEpochSchema, runnerLimits, sessionIdSchema, taskIdSchema } from "@ostra/protocol";
import type { OrganizationId, RunnerAgentEvent, RunnerId } from "@ostra/protocol";

import { AGENTS_MINOR, runnerAgentsFromDb, sameRunnerAgents, withAgentDeclined, withAgentEvent } from "../fleet/agents.ts";
import type { StoredRunnerAgent } from "../fleet/agents.ts";
import { registryAgentImageRef } from "../fleet/registry.ts";
import type { Ports } from "../ports.ts";
import { enqueueRunnerAdmissionInTx } from "./admission.ts";
import { registryHostOf } from "./registry.ts";
import type { UseCaseResult } from "./common.ts";

// Agents on runners (milestone 12, F-018, ADR 0062, spec sections 4 and 5.7; ticket 10).
//
// - A runner's `agent.preparing`, `agent.ready` and `agent.failed` land on its row's `agents` before
//   anything acts on them: the panel shows them, and the choice reads them. A ready agent is
//   audited `agent.prepared` and a failed one `agent.prepare_failed`, each once per change, never
//   with the runner's detail line. Each wakes the tasks that wait for the runner: its pool's
//   admission, or the queued tasks of a personal runner, so a task waiting "Preparing Claude Code"
//   is offered there once it's ready, and one whose preparation failed moves on or waits
//   `agent-missing`.
// - An agent image (`docker`, `kubernetes`) is kept as one `AgentImage` row per runner (or per
//   registry), agent, version and base image digest, reused by every task after.
// - Prepare now (ticket 13's `runners.prepareAgent`) sends `agent.prepare` once: not to a runner
//   below minor 11, not for an agent it doesn't list, and not while it's preparing it or has it ready.

/** A runner's row as these read it. */
const runnerRow = (tx: Tx, organizationId: OrganizationId, runnerId: RunnerId) =>
  tx.runner.findFirst({
    where: { id: runnerId, organizationId },
    select: { id: true, kind: true, poolId: true, executor: true, minor: true, agents: true, presence: { select: { minor: true } } },
  });

/** Writes the runner's agents, when they changed. */
const writeAgents = async (tx: Tx, runnerId: RunnerId, before: readonly StoredRunnerAgent[], after: readonly StoredRunnerAgent[]): Promise<boolean> => {
  if (sameRunnerAgents(before, after)) {
    return false;
  }
  await tx.runner.update({ where: { id: runnerId }, data: { agents: after.map((agent) => ({ ...agent })) } });
  return true;
};

/**
 * Wakes what waits for a runner: its pool's admission, or each queued task of a personal runner
 * with no offer out (its next epoch's dispatch, keyed, so a sweep sending it too is one job).
 */
export const wakeRunnerTasksInTx = async (deps: Pick<Ports, "jobs">, tx: Tx, organizationId: OrganizationId, runnerId: RunnerId): Promise<void> => {
  const runner = await tx.runner.findFirst({ where: { id: runnerId, organizationId }, select: { kind: true } });
  if (runner === null) {
    return;
  }
  if (runner.kind === "pool") {
    await enqueueRunnerAdmissionInTx(deps, tx, organizationId, runnerId);
    return;
  }
  const waiting = await tx.task.findMany({
    where: { organizationId, runnerId, state: "queued", poolOnly: false, creatorMemberId: { not: null }, leases: { none: { state: "active" } } },
    select: { id: true, leaseEpoch: true, sessions: { where: { state: "starting" }, select: { id: true }, orderBy: { startedAt: "desc" }, take: 1 } },
    orderBy: [{ queuePriority: "asc" }, { queuedAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    take: 50,
  });
  for (const task of waiting) {
    const [session] = task.sessions;
    if (session !== undefined) {
      await deps.jobs.enqueueInTx(tx, "task.dispatch", {
        organizationId,
        taskId: taskIdSchema.parse(task.id),
        sessionId: sessionIdSchema.parse(session.id),
        leaseEpoch: leaseEpochSchema.parse(task.leaseEpoch + 1),
      });
    }
  }
};

export type RecordAgentEventDeps = Pick<Ports, "jobs" | "notices" | "audit" | "clock"> & { readonly logger?: Logger };

export type RecordAgentEventInput = {
  readonly organizationId: OrganizationId;
  readonly runnerId: RunnerId;
  readonly event: RunnerAgentEvent;
};

/** A runner's word on one of its agents, recorded before anything acts on it. `false` for a runner that isn't there. */
export const recordAgentEventInTx = async (deps: RecordAgentEventDeps, tx: Tx, input: RecordAgentEventInput): Promise<boolean> => {
  const { event } = input;
  const row = await runnerRow(tx, input.organizationId, input.runnerId);
  if (row === null) {
    return false;
  }
  const before = runnerAgentsFromDb(row.agents, AGENTS_MINOR);
  const after = withAgentEvent(before, event);
  const was = before.find((agent) => agent.name === event.agent);
  const changed = await writeAgents(tx, input.runnerId, before, after);
  const audit = (action: "agent.prepared" | "agent.prepare_failed", data: Readonly<Record<string, string | null>>) =>
    deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "runner", id: input.runnerId },
      action,
      entity: "runner",
      entityId: input.runnerId,
      data: { agent: event.agent, version: event.version, ...data },
    });
  switch (event.kind) {
    case "agent.preparing":
      break;
    case "agent.ready":
      if (was?.state !== "ready" || was.version !== event.version) {
        await audit("agent.prepared", { digest: event.digest });
      }
      // An agent image, on the base it was built from; with no base digest (`host`, or an older
      // runner's report) there is no image to keep.
      if (event.digest !== null && event.baseDigest !== undefined && event.baseDigest !== null) {
        await recordAgentImageInTx(tx, {
          organizationId: input.organizationId,
          runner: { id: input.runnerId, kind: row.kind, executor: row.executor, poolId: row.poolId },
          agent: event.agent,
          version: event.version,
          baseDigest: event.baseDigest,
          digest: event.digest,
          now: deps.clock.now(),
        });
      }
      break;
    case "agent.failed":
      if (was?.state !== "failed" || was.version !== event.version || was.failure?.reason !== event.reason) {
        await audit("agent.prepare_failed", { reason: event.reason });
      }
      break;
    default:
      return event satisfies never;
  }
  deps.logger?.info("runner.agent", { runnerId: input.runnerId, agent: event.agent, version: event.version, kind: event.kind, ...(event.kind === "agent.failed" ? { reason: event.reason } : {}) });
  if (changed) {
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "runner", entityId: input.runnerId });
    await wakeRunnerTasksInTx(deps, tx, input.organizationId, input.runnerId);
  }
  return true;
};

/** An offer declined `agent-missing`: the agent marked declined on the runner while it's still `available` there. */
export const declineAgentInTx = async (tx: Tx, input: { readonly organizationId: OrganizationId; readonly runnerId: RunnerId; readonly agent: string }): Promise<void> => {
  const row = await runnerRow(tx, input.organizationId, input.runnerId);
  if (row === null) {
    return;
  }
  const before = runnerAgentsFromDb(row.agents, AGENTS_MINOR);
  await writeAgents(tx, input.runnerId, before, withAgentDeclined(before, input.agent));
};

export type RecordAgentImageInput = {
  readonly organizationId: OrganizationId;
  readonly runner: { readonly id: RunnerId; readonly kind: "pool" | "personal"; readonly executor: "docker" | "host" | "kubernetes"; readonly poolId: string | null };
  readonly agent: string;
  readonly version: string;
  readonly baseDigest: string;
  readonly digest: string;
  readonly now: number;
};

/** Where a `kubernetes` pool runner's agent image is: the organization's registry, under its name there. */
const registryPlaceInTx = async (tx: Tx, input: RecordAgentImageInput): Promise<{ readonly runnerId: null; readonly registryId: string; readonly poolId: string | null; readonly imageRef: string } | null> => {
  const registry = await tx.registry.findFirst({ where: { organizationId: input.organizationId }, select: { id: true, url: true, repositoryPrefix: true } });
  return registry === null
    ? null
    : {
        runnerId: null,
        registryId: registry.id,
        poolId: input.runner.poolId,
        imageRef: registryAgentImageRef({ url: registryHostOf(registry.url), repositoryPrefix: registry.repositoryPrefix }, input.agent, input.version, input.baseDigest),
      };
};

/**
 * An agent image, kept once per base digest and version: on `docker` its runner's, on `kubernetes`
 * the organization's registry's (with the pool whose BuildKit built it). An image built again for
 * the same base and version updates its row. `host` keeps none: its install is in its data folder.
 * A personal runner on `kubernetes` never pushes to the registry (`issueAgentImagePush`), so its
 * word never names the registry's image: every task of the organization pulls it.
 */
export const recordAgentImageInTx = async (tx: Tx, input: RecordAgentImageInput): Promise<"recorded" | "updated" | "none"> => {
  const place =
    input.runner.executor === "docker"
      ? { runnerId: input.runner.id, registryId: null, poolId: null, imageRef: null }
      : input.runner.executor === "kubernetes" && input.runner.kind === "pool"
        ? await registryPlaceInTx(tx, input)
        : null;
  if (place === null) {
    return "none";
  }
  const key = { organizationId: input.organizationId, agent: input.agent, agentVersion: input.version, baseDigest: input.baseDigest };
  const existing = await tx.agentImage.findFirst({
    where: { ...key, ...(place.runnerId === null ? { registryId: place.registryId, runnerId: null } : { runnerId: place.runnerId }) },
    select: { id: true },
  });
  const built = { digest: input.digest, imageRef: place.imageRef, state: "ready" as const, failure: null, builtAt: new Date(input.now) };
  if (existing !== null) {
    await tx.agentImage.update({ where: { id: existing.id }, data: built });
    return "updated";
  }
  await tx.agentImage.create({ data: { ...key, ...place, ...built } });
  return "recorded";
};

export type PrepareAgentOnRunnerResult = UseCaseResult<
  { readonly sent: boolean },
  /** No such runner in the organization. */
  | "not-found"
  /** The runner is below minor 11: it runs OpenCode only. */
  | "runner-outdated"
  /** The runner doesn't list the agent. */
  | "unknown-agent"
>;

/**
 * Prepare now (F-018, ticket 13's `runners.prepareAgent`): `agent.prepare` with the version the
 * runner lists. Nothing is sent while it prepares the agent or has it ready (`sent: false`). The
 * caller checks who may ask (an admin, or the owner of a personal runner).
 */
export const prepareAgentOnRunnerInTx = async (
  deps: Pick<Ports, "outbox" | "clock">,
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly runnerId: RunnerId; readonly agent: string },
): Promise<PrepareAgentOnRunnerResult> => {
  const row = await runnerRow(tx, input.organizationId, input.runnerId);
  if (row === null) {
    return { ok: false, error: "not-found", message: "No such runner" };
  }
  const minor = row.presence?.minor ?? row.minor ?? 0;
  if (minor < AGENTS_MINOR) {
    return { ok: false, error: "runner-outdated", message: "This runner runs OpenCode only: upgrade it to run other agents." };
  }
  const agent = runnerAgentsFromDb(row.agents, minor).find((entry) => entry.name === input.agent);
  if (agent === undefined) {
    return { ok: false, error: "unknown-agent", message: "This runner doesn't list that agent." };
  }
  if (agent.state === "preparing" || agent.state === "ready") {
    return { ok: true, sent: false };
  }
  await deps.outbox.enqueueInTx(tx, input.organizationId, input.runnerId, {
    kind: "agent.prepare",
    body: { agent: agent.name, version: agent.version },
    notAfter: deps.clock.now() + runnerLimits.offerTimeoutMs,
    task: null,
  });
  return { ok: true, sent: true };
};
