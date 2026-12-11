import { ClaudeCodeAdapter } from "@ostra/adapter-claude-code";
import { OpenCodeAdapter } from "@ostra/adapter-opencode";
import { acceptsModel } from "@ostra/adapter-sdk";
import type { AgentAdapter, AgentCapabilities, AgentInstall, AgentRequirements, EffortModel, SubscriptionModel } from "@ostra/adapter-sdk";
import type { AgentProfileRole, ApiFormat, EffortLevel } from "@ostra/protocol";
import type { z } from "zod";

import type { ModelName } from "../providers/model-name.ts";
import { modelNameKey, modelNameOfModel } from "../providers/model-name.ts";

// The agent catalog (milestone 12, F-018, F-021, spec section 5.6): the agents this install ships,
// by their `AgentAdapter`'s registered name, each with its display name, what it requires of a
// model, its options' schema, its capabilities, the models a member's subscription offers it, and
// its pin. Read from the adapter classes themselves, so the panel, the profile editor, the dispatch
// and the API read one table, and never an agent's name: a capability Claude Code lacks is never
// drawn as a disabled control, and OpenCode, lacking `memberSubscription`, has no Paid by.

export type { SubscriptionModel } from "@ostra/adapter-sdk";

/** One shipped agent, as everything but the runner reads it. */
export type AgentCatalogEntry = {
  /** The adapter's registered name: `opencode`, `claude-code`. */
  readonly name: string;
  /** The panel's name for it: "OpenCode", "Claude Code". */
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;
  /** The API formats it takes a model in (`acceptsModel`). */
  readonly requires: AgentRequirements;
  /** The profile's options for it (`AgentProfile.agentOptions`), parsed before save and before dispatch. */
  readonly optionsSchema: z.ZodType<Readonly<Record<string, unknown>>>;
  /** The models a member's subscription offers it; empty for an agent without `memberSubscription`. */
  readonly subscriptionModels: readonly SubscriptionModel[];
  /** Bundled with the runner, or installed from npm at its pin. */
  readonly install: AgentInstall;
  /** F-137: the reasoning effort levels this adapter offers on a model, `default` first. */
  readonly effortLevels: (model: EffortModel) => readonly EffortLevel[];
};

/** The catalog: one entry per agent, by its registered name. */
export type AgentCatalog = ReadonlyMap<string, AgentCatalogEntry>;

/** What a catalog is built from: an adapter and its display name. */
export type AgentCatalogSource = {
  readonly adapter: AgentAdapter;
  readonly displayName: string;
  /** A test's name for a fake (a Claude-Code-shaped fake read as `claude-code`); the adapter's own otherwise. */
  readonly name?: string;
};

/** One entry, from its adapter's own declarations. */
export const agentCatalogEntryOf = (source: AgentCatalogSource): AgentCatalogEntry => ({
  name: source.name ?? source.adapter.name,
  displayName: source.displayName,
  capabilities: source.adapter.capabilities,
  requires: source.adapter.requires,
  optionsSchema: source.adapter.optionsSchema,
  // Only an agent that can run on a member's subscription offers a subscription's models.
  subscriptionModels: source.adapter.capabilities.memberSubscription ? source.adapter.subscriptionModels : [],
  install: source.adapter.install,
  effortLevels: (model) => source.adapter.effortLevels(model),
});

/** A subscription model's name as a profile stores it: its models.dev ID. */
export const subscriptionModelName = (model: SubscriptionModel): ModelName =>
  modelNameOfModel({ catalogId: model.catalogModelId, endpointModelId: model.endpointModelId });

/** The subscription model a profile's stored name names, or `null` when its agent doesn't offer it. */
export const offeredSubscriptionModel = (entry: AgentCatalogEntry, name: ModelName | null): SubscriptionModel | null => {
  if (name === null) {
    return null;
  }
  const key = modelNameKey(name);
  return entry.subscriptionModels.find((model) => modelNameKey(subscriptionModelName(model)) === key) ?? null;
};

/** A catalog from its sources, each name once (the last wins, as a test's override of a shipped one). */
export const agentCatalogOf = (sources: readonly AgentCatalogSource[]): AgentCatalog =>
  new Map(sources.map((source) => {
    const entry = agentCatalogEntryOf(source);
    return [entry.name, entry] as const;
  }));

/** The agents this install ships: OpenCode, and Claude Code (milestone 12). */
export const shippedAgentCatalog: AgentCatalog = agentCatalogOf([
  { adapter: new OpenCodeAdapter(), displayName: "OpenCode" },
  { adapter: new ClaudeCodeAdapter(), displayName: "Claude Code" },
]);

/** An agent's entry, or `null` for a name this install doesn't ship. */
export const catalogEntry = (adapter: string, catalog: AgentCatalog = shippedAgentCatalog): AgentCatalogEntry | null => catalog.get(adapter) ?? null;

/** Whether an agent can run on a member's own subscription (`memberSubscription`). */
export const agentTakesMemberSubscription = (adapter: string, catalog: AgentCatalog = shippedAgentCatalog): boolean =>
  catalogEntry(adapter, catalog)?.capabilities.memberSubscription === true;

/** Whether an agent takes a model in `apiFormat`. An agent this install doesn't ship takes none. */
export const agentAcceptsFormat = (adapter: string, apiFormat: ApiFormat, catalog: AgentCatalog = shippedAgentCatalog): boolean => {
  const entry = catalogEntry(adapter, catalog);
  return entry !== null && acceptsModel(entry, apiFormat);
};

/** Whether an agent supports `role`. Until an adapter restricts roles explicitly, all built-in roles are supported. */
export const agentSupportsRole = (
  adapter: string,
  role: AgentProfileRole,
  catalog: AgentCatalog = shippedAgentCatalog,
): boolean => {
  const entry = catalogEntry(adapter, catalog);
  if (entry === null) {
    return false;
  }
  const caps: Readonly<Record<string, unknown>> = entry.capabilities;
  const roles = caps["roles"];
  if (!Array.isArray(roles)) {
    return true;
  }
  return roles.some((item): item is AgentProfileRole => item === role);
};

/** The agent's pin: the version its npm install names, or `null` for one bundled with the runner. */
export const agentPin = (entry: AgentCatalogEntry): string | null => (entry.install.kind === "npm" ? entry.install.version : null);
