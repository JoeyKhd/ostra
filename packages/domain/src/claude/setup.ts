import type { Tx } from "@ostra/db";
import { agentProfileIdSchema } from "@ostra/protocol";
import type { AgentProfileId, OrganizationId } from "@ostra/protocol";

import { catalogEntry, shippedAgentCatalog, subscriptionModelName } from "../agents/catalog.ts";
import type { AgentCatalog } from "../agents/catalog.ts";
import { modelNameColumns } from "../providers/model-name.ts";
import { memberSubscriptionsOnInTx } from "./choice.ts";

// Setup with a Claude subscription (milestone 12, F-076, F-018/c18; spec section 15): Home's model
// step is done by a model provider, or by one connected subscription while the organization's
// switch is on. Connecting one makes the built-in "Claude Code" profile, paid by members'
// subscriptions, and a new project's default code profile is it while the organization has no
// provider, so an organization that runs on its members' Claude plans needs no key at all.

export const CLAUDE_CODE_PROFILE_NAME = "Claude Code";
export const CLAUDE_CODE_PROFILE_ADAPTER = "claude-code";

/** Whether Home's model step is done: a provider, or a connected subscription with the switch on. */
export const modelStepDoneInTx = async (tx: Pick<Tx, "modelProvider" | "claudeSubscription" | "organizationSetting">, organizationId: OrganizationId): Promise<boolean> => {
  if ((await tx.modelProvider.count({ where: { organizationId } })) > 0) {
    return true;
  }
  if (!(await memberSubscriptionsOnInTx(tx, organizationId))) {
    return false;
  }
  return (await tx.claudeSubscription.count({ where: { organizationId, endedAt: null } })) > 0;
};

/**
 * The organization's built-in "Claude Code" profile paid by members' subscriptions, created on
 * first use with the first model a subscription offers Claude Code. Idempotent. `null` when this
 * build's catalog has no Claude Code that takes a subscription.
 */
export const ensureClaudeCodeSubscriptionProfile = async (
  tx: Pick<Tx, "agentProfile">,
  organizationId: OrganizationId,
  catalog: AgentCatalog = shippedAgentCatalog,
): Promise<AgentProfileId | null> => {
  const entry = catalogEntry(CLAUDE_CODE_PROFILE_ADAPTER, catalog);
  const model = entry?.subscriptionModels[0];
  if (entry === null || model === undefined || !entry.capabilities.memberSubscription) {
    return null;
  }
  const existing = await tx.agentProfile.findFirst({
    where: { organizationId, builtIn: true, adapter: CLAUDE_CODE_PROFILE_ADAPTER, paidBy: "member_subscription" },
    select: { id: true },
  });
  if (existing !== null) {
    return agentProfileIdSchema.parse(existing.id);
  }
  const created = await tx.agentProfile.create({
    data: {
      organizationId,
      name: CLAUDE_CODE_PROFILE_NAME,
      adapter: CLAUDE_CODE_PROFILE_ADAPTER,
      builtIn: true,
      paidBy: "member_subscription",
      ...modelNameColumns(subscriptionModelName(model)),
    },
    select: { id: true },
  });
  return agentProfileIdSchema.parse(created.id);
};

/**
 * A new project's default code profile: the built-in "Claude Code" one while the organization has
 * no model provider and has that profile (a member connected a subscription), else `fallback`.
 */
export const newProjectCodeProfileInTx = async (
  tx: Pick<Tx, "agentProfile" | "modelProvider">,
  organizationId: OrganizationId,
  fallback: AgentProfileId,
): Promise<AgentProfileId> => {
  if ((await tx.modelProvider.count({ where: { organizationId } })) > 0) {
    return fallback;
  }
  const claude = await tx.agentProfile.findFirst({
    where: { organizationId, builtIn: true, adapter: CLAUDE_CODE_PROFILE_ADAPTER, paidBy: "member_subscription", archivedAt: null },
    select: { id: true },
  });
  return claude === null ? fallback : agentProfileIdSchema.parse(claude.id);
};
