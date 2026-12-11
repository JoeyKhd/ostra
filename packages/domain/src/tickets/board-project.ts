import type { MoveTarget } from "@ostra/adapter-sdk";
import { z } from "zod";

import type { BoardMapping, BoardProject } from "./board-mapping.ts";

// Milestone 13, ticket 11 (F-154/c11, ADR 0076 section 3) and milestone 14 (F-165, ADR 0077
// section 8): what a repo board's GitHub Projects need and set. Writing a Project's Status needs
// `organization_projects: write`; reading Projects' fields needs `organization_projects: read` (or
// `write`). The use cases are `use-cases/github-project.ts`.

/** The installation permission a Project needs, as GitHub names it. */
export const PROJECTS_PERMISSION = "organization_projects";

/** The grant a board's Project waits for, as the connection's walk names it. */
export type GitHubProjectGrant = "organization-projects" | "organization-projects-read";

const writesProjects = z.looseObject({ [PROJECTS_PERMISSION]: z.literal("write") });
const readsProjects = z.looseObject({ [PROJECTS_PERMISSION]: z.enum(["read", "write"]) });

/** Whether a GitHub Issues connection's last-read permissions (`Connection.permissions`) let it write a Project's Status. */
export const grantsProjects = (permissions: unknown): boolean => writesProjects.safeParse(permissions).success;

/** Whether a GitHub Issues connection's last-read permissions let it read organization Projects (F-165). */
export const grantsProjectsRead = (permissions: unknown): boolean => readsProjects.safeParse(permissions).success;

/** What a board's Project write waits for: `organization-projects` without write; `null` with no Project, or with it. */
export const projectGrantOf = (mapping: BoardMapping | null, permissions: unknown): "organization-projects" | null =>
  mapping?.project !== undefined && !grantsProjects(permissions) ? "organization-projects" : null;

/** What a board's Projects-to-read setting waits for (F-165/c3): `organization-projects-read` without read/write; `null` otherwise. */
export const projectsReadGrantOf = (mapping: BoardMapping | null, permissions: unknown): "organization-projects-read" | null =>
  mapping?.projectsRead !== undefined && mapping.projectsRead.length > 0 && !grantsProjectsRead(permissions) ? "organization-projects-read" : null;

/** The option a move sets on the board's Project: one per step. "Mark ready" sets none. */
export const projectOptionOf = (project: BoardProject, target: MoveTarget | "ready"): string | null => {
  switch (target) {
    case "started":
      return project.options.started;
    case "in-review":
      return project.options.inReview;
    case "done":
      return project.options.done;
    case "ready":
      return null;
    default:
      return target satisfies never;
  }
};
