import { agentFailedReasonSchema, runnerAgentSchema } from "@ostra/protocol";
import type { RunnerAgent, RunnerAgentEvent, RunnerAgentState } from "@ostra/protocol";
import { z } from "zod";

import type { AgentCatalog } from "../agents/catalog.ts";
import { catalogEntry, shippedAgentCatalog } from "../agents/catalog.ts";

// The agents on a runner (milestone 12, F-018, ADR 0062, spec sections 4 and 5.7; ticket 10). Pure:
// what a runner's row keeps of its agents, how a report and an agent event change it, and whether
// a runner can run a task's agent now, soon, or never. The choice (`choose.ts`) reads the last.
//
// - A runner below minor 11 reports no agents and runs OpenCode only: its list is empty.
// - A bundled agent (OpenCode) is always ready, whatever a list says.
// - `failed` keeps the reason `agent.failed` gave, until the runner reports the agent another way.
// - `available` with `declined`: the runner declined an offer `agent-missing` without preparing it
//   (its `OSTRA_AGENT_PREPARE` is `manual`), so the choice doesn't offer it there again, which would
//   loop. Its next `hello`, or any other state for the agent, clears it.

/** The minor from which a runner reports its agents and reads `dispatch.agent` (protocol minor 11). */
export const AGENTS_MINOR = 11;

/** Why an agent's preparation failed, as `agent.failed` said: its reason and the runner's short line. */
const agentFailureSchema = z.strictObject({ reason: agentFailedReasonSchema, detail: z.string().max(2000) });
export type AgentFailure = z.infer<typeof agentFailureSchema>;

/** One agent as a runner's row keeps it (`Runner.agents`): the runner's report, with what core adds. */
export const storedRunnerAgentSchema = runnerAgentSchema.extend({
  failure: agentFailureSchema.optional(),
  declined: z.literal(true).optional(),
});
export type StoredRunnerAgent = z.infer<typeof storedRunnerAgentSchema>;

/** The same agent written in one key order, so two lists compare as text (Postgres's `jsonb` keeps its own order). */
const normalized = (agent: StoredRunnerAgent): StoredRunnerAgent => ({
  name: agent.name,
  version: agent.version,
  state: agent.state,
  image: agent.image === null ? null : { digest: agent.image.digest },
  ...(agent.progress === undefined ? {} : { progress: { step: agent.progress.step, of: agent.progress.of, label: agent.progress.label } }),
  ...(agent.failure === undefined ? {} : { failure: { reason: agent.failure.reason, detail: agent.failure.detail } }),
  ...(agent.declined === undefined ? {} : { declined: agent.declined }),
});

/** Whether two lists say the same. */
export const sameRunnerAgents = (a: readonly StoredRunnerAgent[], b: readonly StoredRunnerAgent[]): boolean =>
  JSON.stringify(a.map(normalized)) === JSON.stringify(b.map(normalized));

/** A runner row's agents: each one that parses, none below minor 11. */
export const runnerAgentsFromDb = (value: unknown, minor: number): readonly StoredRunnerAgent[] => {
  if (minor < AGENTS_MINOR || !Array.isArray(value)) {
    return [];
  }
  const list: unknown[] = value;
  return list.flatMap((entry) => {
    const parsed = storedRunnerAgentSchema.safeParse(entry);
    return parsed.success ? [normalized(parsed.data)] : [];
  });
};

/**
 * A runner's report of its agents over what its row keeps: the report's list, each agent keeping
 * its failure while it's still `failed` at the same version, and its decline while it's still
 * `available` at the same version and the report isn't a `hello`.
 */
export const mergeReportedAgents = (
  stored: readonly StoredRunnerAgent[],
  reported: readonly RunnerAgent[],
  options: { readonly hello: boolean },
): readonly StoredRunnerAgent[] =>
  reported.map((agent) => {
    const before = stored.find((entry) => entry.name === agent.name && entry.version === agent.version);
    const failure = agent.state === "failed" ? before?.failure : undefined;
    const declined = agent.state === "available" && before?.state === "available" && !options.hello ? before.declined : undefined;
    return normalized({ ...agent, ...(failure === undefined ? {} : { failure }), ...(declined === undefined ? {} : { declined }) });
  });

/** An agent's list after one of the runner's agent events: the agent's entry changed, or added. */
export const withAgentEvent = (stored: readonly StoredRunnerAgent[], event: RunnerAgentEvent): readonly StoredRunnerAgent[] => {
  const before = stored.find((entry) => entry.name === event.agent);
  const next = ((): StoredRunnerAgent => {
    switch (event.kind) {
      case "agent.preparing":
        return { name: event.agent, version: event.version, state: "preparing", image: null };
      case "agent.ready":
        return { name: event.agent, version: event.version, state: "ready", image: event.digest === null ? null : { digest: event.digest } };
      case "agent.failed":
        return { name: event.agent, version: event.version, state: "failed", image: null, failure: { reason: event.reason, detail: event.detail } };
      default:
        return event satisfies never;
    }
  })();
  return before === undefined ? [...stored, normalized(next)] : stored.map((entry) => (entry === before ? normalized(next) : entry));
};

/** The list with an agent marked declined, when it's still `available` there; unchanged otherwise. */
export const withAgentDeclined = (stored: readonly StoredRunnerAgent[], agent: string): readonly StoredRunnerAgent[] =>
  stored.map((entry) => (entry.name === agent && entry.state === "available" ? normalized({ ...entry, declined: true }) : entry));

/** An agent on a runner, as the choice reads it. */
export type FleetAgent = {
  readonly name: string;
  readonly version: string;
  readonly state: RunnerAgentState;
  /** It declined an offer without preparing the agent (`manual`): never offered there again until it says otherwise. */
  readonly declined: boolean;
};

/** The fleet's view of a row's agents. */
export const fleetAgentsOf = (stored: readonly StoredRunnerAgent[]): readonly FleetAgent[] =>
  stored.map((agent) => ({ name: agent.name, version: agent.version, state: agent.state, declined: agent.declined === true }));

/** A task's agent, as the choice reads it: its name, the panel's name for it, and whether the runner bundles it. */
export type TaskAgent = { readonly name: string; readonly displayName: string; readonly bundled: boolean };

/** A profile's agent for the choice, from the catalog. An agent this install doesn't ship is read as bundled: nothing filters it. */
export const taskAgentOf = (adapter: string, catalog: AgentCatalog = shippedAgentCatalog): TaskAgent => {
  const entry = catalogEntry(adapter, catalog);
  return entry === null ? { name: adapter, displayName: adapter, bundled: true } : { name: entry.name, displayName: entry.displayName, bundled: entry.install.kind === "bundled" };
};

/**
 * Whether a runner can run a task's agent: `ready` now; `preparing` it; `available`, so an offer
 * makes it prepare it (on `auto`); or `unable` (a runner below minor 11, one that doesn't list it,
 * one whose preparation failed, or one that declined it).
 */
export type AgentReadiness = "ready" | "preparing" | "available" | "unable";

export const agentReadiness = (agents: readonly FleetAgent[] | undefined, agent: TaskAgent | undefined): AgentReadiness => {
  if (agent === undefined || agent.bundled) {
    return "ready";
  }
  const found = (agents ?? []).find((entry) => entry.name === agent.name);
  if (found === undefined) {
    return "unable";
  }
  switch (found.state) {
    case "ready":
      return "ready";
    case "preparing":
      return "preparing";
    case "available":
      return found.declined ? "unable" : "available";
    case "failed":
      return "unable";
    default:
      return found.state satisfies never;
  }
};
