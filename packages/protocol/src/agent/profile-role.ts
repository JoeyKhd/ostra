import { z } from "zod";

import type { TaskKind } from "../common.ts";

/**
 * The explicit role an agent profile is built for (F-184, ADR 0081):
 * - `coding`: builds features and fixes on a task's branch
 * - `review`: reads changes read-only and produces structured findings / review conversation
 * - `refine`: drafts and refines tickets in read-only or prototyping workspaces
 */
export const agentProfileRoleSchema = z.enum(["coding", "review", "refine"]);
export type AgentProfileRole = z.infer<typeof agentProfileRoleSchema>;

/** The default profile role expected for a task of `kind`. */
export const profileRoleOfTaskKind = (kind: TaskKind): AgentProfileRole => {
  switch (kind) {
    case "code":
      return "coding";
    case "review":
      return "review";
    case "refine":
      return "refine";
    default:
      return kind satisfies never;
  }
};

/** The task kind corresponding to an agent profile `role`. */
export const taskKindOfProfileRole = (role: AgentProfileRole): TaskKind => {
  switch (role) {
    case "coding":
      return "code";
    case "review":
      return "review";
    case "refine":
      return "refine";
    default:
      return role satisfies never;
  }
};
