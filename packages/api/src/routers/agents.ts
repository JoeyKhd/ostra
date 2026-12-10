import { agentPin, modelNameSchema, shippedAgentCatalog, subscriptionModelName } from "@ostra/domain";
import type { AgentCatalogEntry } from "@ostra/domain";
import { apiFormatSchema } from "@ostra/protocol";
import { z } from "zod";

import { memberProcedure, router } from "../trpc/init.ts";

// The agents this install ships (milestone 12, F-018/c5, F-021; spec section 5.8; ticket 13): for
// the profile editor, each agent with what pays for it, the API formats a key's model must speak,
// the models a member's subscription offers it, its options' fields and its pin. Read from the
// catalog, so the panel never names an agent to decide what it can do.

/** One option of an agent's profile options, as the editor draws it. */
const optionFieldSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "string", "number", "other"]),
  /** Its default, as JSON; `null` when it has none. */
  default: z.json().nullable(),
  description: z.string().nullable(),
});
type OptionField = z.infer<typeof optionFieldSchema>;

const agentViewSchema = z.object({
  /** The adapter's registered name: `opencode`, `claude-code`. */
  adapter: z.string(),
  name: z.string(),
  /** Whether a profile on it can be paid by each member's own subscription: Paid by shows only then. */
  memberSubscription: z.boolean(),
  /** The API formats a key's model must speak for it. */
  apiFormats: z.array(apiFormatSchema),
  /** The models a member's subscription offers it, by the name a profile saves; none without `memberSubscription`. */
  subscriptionModels: z.array(z.object({ name: modelNameSchema, displayName: z.string() })),
  options: z.array(optionFieldSchema),
  /** The version it's installed at on a runner; `null` for one bundled with the runner. */
  pin: z.string().nullable(),
  install: z.enum(["bundled", "npm"]),
});

/** What a JSON schema of an object says of its properties: only what the editor reads. */
const jsonObjectSchema = z.looseObject({
  properties: z.record(z.string(), z.looseObject({ type: z.string().optional(), default: z.json().optional(), description: z.string().optional() })).optional(),
});

const fieldTypeOf = (type: string | undefined): OptionField["type"] => (type === "boolean" || type === "string" || type === "number" ? type : "other");

/** An agent's options as fields: each property of its schema's input, with its type and default. */
const optionFieldsOf = (entry: AgentCatalogEntry): OptionField[] => {
  let json: unknown;
  try {
    json = z.toJSONSchema(entry.optionsSchema, { io: "input", unrepresentable: "any" });
  } catch {
    return [];
  }
  const parsed = jsonObjectSchema.safeParse(json);
  if (!parsed.success) {
    return [];
  }
  return Object.entries(parsed.data.properties ?? {}).map(([key, property]) => ({
    key,
    type: fieldTypeOf(property.type),
    default: property.default ?? null,
    description: property.description ?? null,
  }));
};

export const agentsRouter = router({
  /** The catalog, in its order (OpenCode first): any member, since New task's profile facts read it too. */
  list: memberProcedure.output(z.array(agentViewSchema)).query(() =>
    [...shippedAgentCatalog.values()].map((entry) => ({
      adapter: entry.name,
      name: entry.displayName,
      memberSubscription: entry.capabilities.memberSubscription,
      apiFormats: [...entry.requires.apiFormats],
      subscriptionModels: entry.subscriptionModels.map((model) => ({ name: subscriptionModelName(model), displayName: model.displayName })),
      options: optionFieldsOf(entry),
      pin: agentPin(entry),
      install: entry.install.kind,
    })),
  ),
});
