import { agentProfileRoleToDb } from "@ostra/db";
import type { Tx } from "@ostra/db";
import { agentProfileIdSchema } from "@ostra/protocol";
import type { AgentProfileId, AgentProfileRole, OrganizationId } from "@ostra/protocol";

import { catalogEntry, shippedAgentCatalog } from "../agents/catalog.ts";
import type { AgentCatalog } from "../agents/catalog.ts";

// The built-in OpenCode profile (Q28, ADR 0032): every organization has one, and a project's
// default code profile points at it (F-086). Its model is the admin's pick among the providers'
// models (`agentProfiles.setDefaultModel`, F-088); until they pick, the profile has none.

export const BUILT_IN_PROFILE_NAME = "OpenCode";
export const BUILT_IN_PROFILE_ADAPTER = "opencode";

/** An agent adapter's display name, the catalog's (milestone 12): `opencode` is "OpenCode"; one it lacks shows as registered. */
export const agentDisplayName = (adapter: string, catalog: AgentCatalog = shippedAgentCatalog): string => catalogEntry(adapter, catalog)?.displayName ?? adapter;

/**
 * Whether an agent takes a member's message mid-turn without cancelling it (the adapter's
 * `steerMidTurn`, ADR 0032), read from the agent catalog (milestone 12). The panel words "queued" or
 * "sent" from it; an agent the catalog lacks is taken not to, so a message waits for the turn's end.
 */
export const agentSteersMidTurn = (adapter: string, catalog: AgentCatalog = shippedAgentCatalog): boolean =>
  catalogEntry(adapter, catalog)?.capabilities.steerMidTurn === true;

/** The role a built-in profile is locked to: `"refine"`, `"review"`, or `"coding"`. */
export const builtInRoleFor = (builtInKind: string | null): AgentProfileRole =>
  builtInKind === "refine" || builtInKind === "review" ? builtInKind : "coding";

/** The organization's built-in OpenCode coding profile, created on first use. Idempotent. */
export const ensureBuiltInAgentProfile = async (tx: Tx, organizationId: OrganizationId): Promise<AgentProfileId> => {
  const existing = await tx.agentProfile.findFirst({
    where: { organizationId, builtIn: true, builtInKind: null, adapter: BUILT_IN_PROFILE_ADAPTER },
    select: { id: true, role: true },
  });
  if (existing !== null) {
    if (existing.role !== agentProfileRoleToDb.coding) {
      await tx.agentProfile.update({
        where: { id: existing.id },
        data: { role: agentProfileRoleToDb.coding },
      });
    }
    return agentProfileIdSchema.parse(existing.id);
  }
  const created = await tx.agentProfile.create({
    data: {
      organizationId,
      name: BUILT_IN_PROFILE_NAME,
      adapter: BUILT_IN_PROFILE_ADAPTER,
      builtIn: true,
      role: agentProfileRoleToDb.coding,
    },
    select: { id: true },
  });
  return agentProfileIdSchema.parse(created.id);
};
