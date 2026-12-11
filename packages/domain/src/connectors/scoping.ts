import type { DbEnum } from "@ostra/db";
import type { ProjectId } from "@ostra/protocol";

import type { SourceRule } from "../library/allowed.ts";
import { galleryConnectorBySlug } from "./gallery.ts";

// Milestone 16 (F-175, F-176/c4, F-177/c4, F-179/c2, F-179/c3, ADR 0065 & ADR 0079):
// Pure project-scoping, runnability, scope-change box-release planning, and read-only/write gating
// predicates for team-shared MCP connectors. Every connector is shared across either all projects
// in its organization or a selected set of projects (one client's projects) — never per member.

/** Which projects in an organization may use a connector (`all` or `selected`). */
export type ConnectorProjectScope = DbEnum.ConnectorProjectScope;

/** Health state of a connected library MCP server. */
export type ConnectorHealthState = DbEnum.ConnectorHealthState;

/** Minimum project-scoping fields needed to check whether a connector serves a project. */
export type ConnectorProjectTarget = {
  readonly projectScope: ConnectorProjectScope;
  readonly projectIds: readonly ProjectId[];
};

/** Minimum fields needed to decide whether a connector runs on a project's task. */
export type ConnectorScopeSubject = ConnectorProjectTarget & {
  readonly healthState: ConnectorHealthState;
};

/** Why a connector is omitted from a task's session (non-blocking, logged by ID only). */
export type ConnectorOmitReason =
  | "project-not-allowed"
  | "needs-reauth"
  | "disconnected"
  | "tools-changed-held";

/** An omitted connector paired with its non-blocking omission reason. */
export type OmittedConnector<T> = {
  readonly item: T;
  readonly reason: ConnectorOmitReason;
};

/** Result of filtering a profile's or organization's connectors for one project. */
export type FilteredConnectors<T> = {
  /** Connectors allowed to run on this project (including `tools_changed` under `any`). */
  readonly allowed: readonly T[];
  /** Subset of `allowed` that have unaccepted `tools_changed` under `librarySourceRule: any`. */
  readonly warned: readonly T[];
  /** Connectors omitted non-blockingly, each with why. */
  readonly omitted: readonly OmittedConnector<T>[];
};

/**
 * Pure ADR 0065 project-scoping predicate (F-175/c1):
 * - `all`: every project in the organization may use the connector;
 * - `selected`: only projects explicitly listed in `projectIds` may use it (empty list fails closed).
 * Never scoped per member.
 */
export const connectorAllowedInProject = (connector: ConnectorProjectTarget, projectId: ProjectId): boolean => {
  switch (connector.projectScope) {
    case "all":
      return true;
    case "selected":
      return connector.projectIds.includes(projectId);
    default:
      return connector.projectScope satisfies never;
  }
};

/**
 * Whether a connector's health state lets it run under the organization's `librarySourceRule` (Q407):
 * - `active`: runnable;
 * - `needs_reauth` / `disconnected`: omitted without blocking task dispatch (F-179/c2);
 * - `tools_changed`: runnable with a warning under `any`; held until admin acceptance under `listed` (F-179/c3).
 */
export const isConnectorRunnable = (
  connector: Pick<ConnectorScopeSubject, "healthState">,
  sourceRule: SourceRule,
): boolean => {
  switch (connector.healthState) {
    case "active":
      return true;
    case "needs_reauth":
    case "disconnected":
      return false;
    case "tools_changed":
      switch (sourceRule) {
        case "any":
          return true;
        case "listed":
          return false;
        default:
          return sourceRule satisfies never;
      }
    default:
      return connector.healthState satisfies never;
  }
};

/**
 * The exact reason a connector is omitted for `(projectId, sourceRule)`, or `null` when it may run.
 * Project scope is checked first so cross-client isolation always reports `project-not-allowed`.
 */
export const connectorOmitReason = (
  connector: ConnectorScopeSubject,
  projectId: ProjectId,
  sourceRule: SourceRule,
): ConnectorOmitReason | null => {
  if (!connectorAllowedInProject(connector, projectId)) {
    return "project-not-allowed";
  }
  switch (connector.healthState) {
    case "active":
      return null;
    case "needs_reauth":
      return "needs-reauth";
    case "disconnected":
      return "disconnected";
    case "tools_changed":
      switch (sourceRule) {
        case "any":
          return null;
        case "listed":
          return "tools-changed-held";
        default:
          return sourceRule satisfies never;
      }
    default:
      return connector.healthState satisfies never;
  }
};

/**
 * Partitions a list of connectors for a single project's task dispatch or linked-doc lookup.
 * Never throws or blocks dispatch: disallowed, broken, or `listed`-held items move to `omitted`.
 */
export const filterConnectorsForProject = <T extends ConnectorScopeSubject>(
  items: readonly T[],
  projectId: ProjectId,
  sourceRule: SourceRule,
): FilteredConnectors<T> => {
  const allowed: T[] = [];
  const warned: T[] = [];
  const omitted: OmittedConnector<T>[] = [];
  for (const item of items) {
    const reason = connectorOmitReason(item, projectId, sourceRule);
    if (reason !== null) {
      omitted.push({ item, reason });
      continue;
    }
    allowed.push(item);
    if (item.healthState === "tools_changed") {
      warned.push(item);
    }
  }
  return { allowed, warned, omitted };
};

/**
 * Projects in `allOrgProjectIds` that had access to a connector under `before` and lose access
 * under `after` (ADR 0065 box release when an admin narrows a connector's project scope, F-175/c4).
 */
export const projectsLosingConnectorAccess = (
  before: ConnectorProjectTarget,
  after: ConnectorProjectTarget,
  allOrgProjectIds: readonly ProjectId[],
): readonly ProjectId[] =>
  allOrgProjectIds.filter(
    (projectId) => connectorAllowedInProject(before, projectId) && !connectorAllowedInProject(after, projectId),
  );

/** Task/session mode for connector read-only / write-tool gating (Q404, ADR 0049). */
export type ConnectorExecutionMode = "work" | "plan" | "refine" | "review";

/**
 * Whether write tools on a connector are permitted in `mode` (F-176/c4, F-177/c4, Q404):
 * - `plan`, `refine`, and `review` modes are strictly read-only (`false`);
 * - connectors whose gallery entry defaults to read-only (Notion, Google Docs, Context7) or items
 *   explicitly marked `readOnly` require explicit admin write opt-in (`writeEnabled: true`).
 */
export const connectorAllowsWriteTools = (
  connector: { readonly gallerySlug: string | null; readonly readOnly: boolean; readonly writeEnabled: boolean },
  mode: ConnectorExecutionMode = "work",
): boolean => {
  switch (mode) {
    case "plan":
    case "refine":
    case "review":
      return false;
    case "work": {
      const gallery = connector.gallerySlug === null ? null : galleryConnectorBySlug(connector.gallerySlug);
      if (gallery?.defaultReadOnly === true) {
        return connector.writeEnabled;
      }
      if (connector.readOnly) {
        return false;
      }
      return connector.writeEnabled;
    }
    default:
      return mode satisfies never;
  }
};

/**
 * Effective `readOnly` flag passed into task/profile specs for a connector in `mode` (Q404):
 * returns `true` whenever write tools are disabled (so plan mode and default-read-only connectors
 * remain read-only until an admin opts into writes).
 */
export const effectiveConnectorReadOnly = (
  connector: { readonly gallerySlug: string | null; readonly readOnly: boolean; readonly writeEnabled: boolean },
  mode: ConnectorExecutionMode = "work",
): boolean => !connectorAllowsWriteTools(connector, mode);
