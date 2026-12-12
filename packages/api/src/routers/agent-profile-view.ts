import {
  agentDisplayName,
  catalogEntry,
  modelImageInput,
  modelImageInputSchema,
  modelNameOfColumns,
  modelNameText,
  offeredSubscriptionModel,
  profileMcpServersSchema,
} from "@ostra/domain";
import { agentProfileRoleFromDb } from "@ostra/db";
import type { Db } from "@ostra/db";
import { agentProfileIdSchema, agentProfileRoleSchema, modelIdSchema } from "@ostra/protocol";
import { z } from "zod";

// An agent profile as the panel shows it: its name, its agent's display name and its model's name
// (task.md, task-new.md). `model` is `null` while an admin hasn't picked one: a task can't start.

export const agentProfileViewSchema = z.object({
  id: agentProfileIdSchema,
  name: z.string(),
  role: agentProfileRoleSchema,
  /** The `AgentAdapter`'s registered name, such as `opencode`. */
  adapter: z.string(),
  /** The agent's display name, such as `OpenCode`. */
  agentName: z.string(),
  /** The model, by name, and (milestone 9, ticket 14) whether it sees images, for the message box's note. */
  model: z.object({ id: modelIdSchema.nullable(), name: z.string(), imageInput: modelImageInputSchema }).nullable(),
  /** Milestone 6 (ticket 34): the built-in Refine or Review profile, which the panel marks `built-in`; `null` for any other. */
  builtInKind: z.enum(["refine", "review"]).nullable(),
  /**
   * Milestone 10 (F-151): its MCP servers' names, which its agent's tools start with
   * (`github_get_pull_request`), so the thread names a tool with its server. Names only.
   */
  mcpServers: z.array(z.string()),
});
export type AgentProfileView = z.infer<typeof agentProfileViewSchema>;

/** The names of a profile's MCP servers, as stored; none when the stored list doesn't read. */
const serverNames = (stored: unknown): string[] => {
  const parsed = profileMcpServersSchema.safeParse(stored);
  return parsed.success ? parsed.data.map((server) => server.name) : [];
};

/** Resolves a profile's model view from its `Model` row, its subscription model, or its unpinned model name. */
const resolveModelView = (profile: {
  readonly adapter: string;
  readonly paidBy: "key" | "member_subscription";
  readonly modelCatalogId: string | null;
  readonly modelCustomName: string | null;
  readonly model: {
    readonly id: string;
    readonly displayName: string | null;
    readonly endpointModelId: string;
    readonly adminImageInput: boolean | null;
    readonly catalogInputModalities: unknown;
  } | null;
}): AgentProfileView["model"] => {
  if (profile.model !== null) {
    return {
      id: modelIdSchema.parse(profile.model.id),
      name: profile.model.displayName ?? profile.model.endpointModelId,
      imageInput: modelImageInput(profile.model),
    };
  }
  const modelName = modelNameOfColumns(profile);
  switch (profile.paidBy) {
    case "member_subscription": {
      const entry = catalogEntry(profile.adapter);
      const sub = entry === null ? null : offeredSubscriptionModel(entry, modelName);
      return sub === null ? null : { id: null, name: sub.displayName, imageInput: "unknown" };
    }
    case "key":
      return modelName === null ? null : { id: null, name: modelNameText(modelName), imageInput: "unknown" };
    default:
      return profile.paidBy satisfies never;
  }
};

/** One profile of the organization, or `null` when there's none by that ID. */
export const loadAgentProfileView = async (db: Db, organizationId: string, profileId: string | null): Promise<AgentProfileView | null> => {
  if (profileId === null) return null;
  const profile = await db.agentProfile.findFirst({
    where: { id: profileId, organizationId },
    select: {
      id: true,
      name: true,
      role: true,
      adapter: true,
      paidBy: true,
      modelCatalogId: true,
      modelCustomName: true,
      builtInKind: true,
      mcpServers: true,
      model: { select: { id: true, displayName: true, endpointModelId: true, adminImageInput: true, catalogInputModalities: true } },
    },
  });
  if (profile === null) return null;
  return {
    id: agentProfileIdSchema.parse(profile.id),
    name: profile.name,
    role: agentProfileRoleFromDb[profile.role],
    adapter: profile.adapter,
    agentName: agentDisplayName(profile.adapter),
    builtInKind: profile.builtInKind === "refine" || profile.builtInKind === "review" ? profile.builtInKind : null,
    mcpServers: serverNames(profile.mcpServers),
    model: resolveModelView(profile),
  };
};
