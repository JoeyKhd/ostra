import type { AgentPaidBy, ApiFormat } from "@ostra/protocol";

import { t } from "@/lib/messages";
import type { MessageKey } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { sameModel } from "./editor-draft";
import type { ProfileDraft } from "./editor-draft";

// The profile editor's Paid by (milestone 12, F-018/c5, F-021; targets `profile-claude` and
// `admin-claude-states`): what pays for a profile's tasks, a provider's key or each starting
// member's own subscription. The agent decides through `agents.list` (its `memberSubscription`,
// `apiFormats`, `subscriptionModels` and options), so the panel never names an agent to decide
// what it can do. Pure, so it's tested alone.

/** One agent as `agents.list` gives it. */
export type AgentView = RouterOutputs["agents"]["list"][number];

/** One of Claude's models a subscription offers, as `agents.list` names it. */
export type SubscriptionModel = AgentView["subscriptionModels"][number];

/** Whether the editor shows Paid by: only for an agent a member's subscription can pay. An OpenCode profile has no row, not a disabled one. */
export const showsPaidBy = (agent: AgentView | undefined): boolean => agent?.memberSubscription === true;

/** The providers whose key can pay for the agent: the ones that speak an API it takes. While the agents load, every one. */
export const providersFor = <T extends { readonly apiFormat: ApiFormat },>(providers: readonly T[], agent: AgentView | undefined): readonly T[] =>
  agent === undefined ? providers : providers.filter((provider) => agent.apiFormats.includes(provider.apiFormat));

/** The draft's provider when the agent can't take its API (the domain's `model-format`), else `null`. */
export const providerOfOtherFormat = <T extends { readonly providerId: string; readonly apiFormat: ApiFormat },>(
  draft: Pick<ProfileDraft, "paidBy" | "providerId">,
  providers: readonly T[],
  agent: AgentView | undefined,
): T | null => {
  if (draft.paidBy !== "key" || draft.providerId === null || agent === undefined) return null;
  return providers.find((provider) => provider.providerId === draft.providerId && !agent.apiFormats.includes(provider.apiFormat)) ?? null;
};

/** The subscription model the draft names, if the agent offers it on a subscription. */
export const subscriptionModelOf = (agent: AgentView | undefined, draft: Pick<ProfileDraft, "model">): SubscriptionModel | undefined =>
  agent?.subscriptionModels.find((model) => sameModel(model.name, draft.model));

/**
 * The draft paid another way. On a subscription: no provider, and one of the agent's own models
 * (the one chosen if it offers it, else its first); the effort goes back to its default, since a
 * subscription's model has no row whose levels could bound one. On a key: the provider is picked
 * again, then a model it lists.
 */
export const withPaidBy = (draft: ProfileDraft, paidBy: AgentPaidBy, agent: AgentView | undefined): ProfileDraft => {
  if (paidBy === draft.paidBy) return draft;
  switch (paidBy) {
    case "key":
      return { ...draft, paidBy, providerId: null, model: null };
    case "member-subscription": {
      const model = subscriptionModelOf(agent, draft) ?? agent?.subscriptionModels[0];
      return { ...draft, paidBy, providerId: null, model: model?.name ?? null, effort: "default" };
    }
    default:
      return paidBy satisfies never;
  }
};

/**
 * The draft on another agent: its options start empty; one no subscription can pay is paid by a
 * key; one that's still paid by subscriptions keeps a model it offers; a provider whose API it
 * doesn't take is cleared, with its model.
 */
export const withAgent = (
  draft: ProfileDraft,
  adapter: string,
  agents: readonly AgentView[],
  providers: readonly { readonly providerId: string; readonly apiFormat: ApiFormat }[],
): ProfileDraft => {
  if (adapter === draft.adapter) return draft;
  const agent = agents.find((entry) => entry.adapter === adapter);
  const next: ProfileDraft = { ...draft, adapter, agentOptions: {} };
  if (draft.paidBy === "member-subscription") {
    if (agent?.memberSubscription !== true) return { ...next, paidBy: "key", providerId: null, model: null, effort: "default" };
    return { ...next, model: (subscriptionModelOf(agent, draft) ?? agent.subscriptionModels[0])?.name ?? null };
  }
  return providerOfOtherFormat(next, providers, agent) === null ? next : { ...next, providerId: null, model: null, effort: "default" };
};

// ---------- the agent's options ----------

/** One of the agent's options as a setting row under Advanced. */
export type OptionRow = { readonly key: string; readonly label: string; readonly help: string | null; readonly on: boolean };

/** The words of the options ostra knows; any other shows its own description, else its key. */
const OPTION_WORDS: Readonly<Record<string, { readonly label: MessageKey; readonly help: MessageKey }>> = {
  stripExperimentalBetas: { label: "agentProfiles.editor.paidBy.options.stripExperimentalBetas.label", help: "agentProfiles.editor.paidBy.options.stripExperimentalBetas.help" },
};

/**
 * The agent's options the editor draws: its yes-or-no ones, on a key only. A subscription's calls
 * go to Anthropic itself, which ignores them (Claude Code's `stripExperimentalBetas`).
 */
export const optionRows = (agent: AgentView | undefined, draft: Pick<ProfileDraft, "paidBy" | "agentOptions">): readonly OptionRow[] => {
  if (agent === undefined || draft.paidBy !== "key") return [];
  return agent.options.flatMap((option) => {
    if (option.type !== "boolean") return [];
    const words = OPTION_WORDS[option.key];
    const value = draft.agentOptions[option.key];
    return [{
      key: option.key,
      label: words === undefined ? (option.description ?? option.key) : t(words.label),
      help: words === undefined ? null : t(words.help),
      on: typeof value === "boolean" ? value : option.default === true,
    }];
  });
};

/** The draft with one yes-or-no option set. */
export const withOption = (draft: ProfileDraft, key: string, on: boolean): ProfileDraft => ({ ...draft, agentOptions: { ...draft.agentOptions, [key]: on } });

// ---------- words ----------

/** `Anthropic or Acme gateway`, `A, B or C`. */
const orList = (names: readonly string[]): string => {
  const last = names.at(-1);
  return names.length < 2 || last === undefined ? names.join("") : `${names.slice(0, -1).join(", ")}${t("agentProfiles.editor.paidBy.or")}${last}`;
};

/** `Claude Code only: OpenCode profiles are paid by a key.` */
export const paidByHint = (agent: AgentView, agents: readonly AgentView[]): string => {
  const others = agents.filter((entry) => !entry.memberSubscription).map((entry) => entry.name);
  return others.length === 0
    ? t("agentProfiles.editor.paidBy.onlyAlone", { agent: agent.name })
    : t("agentProfiles.editor.paidBy.only", { agent: agent.name, others: others.join(t("agentProfiles.editor.paidBy.and")) });
};

/** The key row's line, naming the providers whose key can pay for the agent. */
export const keyBody = (providers: readonly { readonly name: string }[]): string =>
  providers.length === 0
    ? t("agentProfiles.editor.paidBy.keyBodyNone")
    : t("agentProfiles.editor.paidBy.keyBody", { providers: orList(providers.map((provider) => provider.name)) });
