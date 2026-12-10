import { createAcpDriver } from "@ostra/adapter-sdk";
import type { AcpDriverOptions, AgentAdapter, DriverPort } from "@ostra/adapter-sdk";
import { ClaudeCodeAdapter } from "@ostra/adapter-claude-code";
import { OpenCodeAdapter } from "@ostra/adapter-opencode";
import { hostClaudeCodeAdapter } from "../agents/sources.ts";

// The agent adapters this runner can run, by the name the task spec gives (`agent.adapter`). Each
// task gets its own adapter around its own driver, so the driver's partial text goes to that
// task's session (ADR 0035).

export type AgentFactory = (driver: DriverPort) => AgentAdapter;

export type AgentRegistry = {
  readonly create: (name: string, driverOptions: AcpDriverOptions) => AgentAdapter | undefined;
  readonly names: () => readonly string[];
};

export const createAgentRegistry = (factories: Readonly<Record<string, AgentFactory>>): AgentRegistry => ({
  create: (name, driverOptions) => {
    const factory = factories[name];
    return factory === undefined ? undefined : factory(createAcpDriver(driverOptions));
  },
  names: () => Object.keys(factories),
});

/**
 * What the runner runs: OpenCode, bundled (ADR 0032), and Claude Code at its pins (F-018, ADR
 * 0062): on `host` from the agents folder, with the runner's own Node; in a box from its agent image.
 */
export const defaultAgents = (options: { readonly agentsDir?: string } = {}): AgentRegistry => {
  const agentsDir = options.agentsDir;
  return createAgentRegistry({
    opencode: (driver) => new OpenCodeAdapter({ driver }),
    "claude-code": (driver) => (agentsDir === undefined ? new ClaudeCodeAdapter({ driver }) : hostClaudeCodeAdapter(agentsDir, { driver })),
  });
};
