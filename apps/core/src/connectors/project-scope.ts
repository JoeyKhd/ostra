import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import {
  computeToolListHash,
  connectorAllowedInProject,
  connectorAuditActions,
  projectsLosingConnectorAccess,
  releaseBox,
  storedServerEntrySchema,
  storedToolNamesSchema,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, CommandOutbox, ConnectorProjectScope, JobQueue } from "@ostra/domain";
import { boxIdSchema, libraryItemIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import type { LibraryItemId, MemberId, OrganizationId, ProjectId } from "@ostra/protocol";

import {
  builtinGoogleDocsToolDescriptors,
  builtinKindOfRemoteUrl,
  builtinNotionRestToolDescriptors,
} from "./builtin-tools.ts";

// Milestone 16 (F-175/c4, F-176/c4, F-177/c4, F-179/c4, ADR 0065 & ADR 0079, ticket 07):
// Project-scope changes, write opt-in toggles, and ADR 0065 box release when a project leaves a
// connector's allowed list:
// - Idle / ready / stopped boxes of that project holding a removed connector are released IMMEDIATELY;
// - Boxes currently running a turn (`session.state === "running"`) finish their turn cleanly and are
//   counted as `waiting` so the delayed `providers.release-boxes` retry releases them right after.

const HOLDING_BOX_STATES = ["ready", "idle", "stopped"] as const;
const CONNECTOR_RELEASE_RETRY_MS = 30_000;

export type ReleaseConnectorBoxesDeps = {
  readonly db: Db;
  readonly outbox: CommandOutbox;
  readonly jobs: JobQueue;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger?: Logger;
};

export type ReleaseConnectorBoxesResult = {
  /** Idle / ready / stopped boxes released immediately. */
  readonly released: number;
  /** Boxes currently mid-turn on a removed connector: released once the turn ends. */
  readonly waiting: number;
};

/**
 * Releases boxes of `projectId` whose active session's profile attaches (or inherits via `everyProfile`)
 * a library MCP connector that is no longer allowed on `projectId` (ADR 0065, F-175/c4).
 * When `itemId` is specified, checks only that connector; otherwise checks all `selected`-scope connectors
 * in the organization that exclude `projectId`.
 */
export const releaseConnectorBoxes = async (
  deps: ReleaseConnectorBoxesDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly itemId?: LibraryItemId;
  },
): Promise<ReleaseConnectorBoxesResult> => {
  const { db } = deps;
  const items = await db.libraryItem.findMany({
    where: {
      organizationId: input.organizationId,
      kind: "mcp_server",
      removedAt: null,
      projectScope: "selected",
      ...(input.itemId === undefined ? {} : { id: input.itemId }),
    },
    select: {
      id: true,
      everyProfile: true,
      projectScope: true,
      projects: { select: { projectId: true } },
      profiles: { select: { profileId: true } },
    },
  });

  // Connectors disallowed on `input.projectId`.
  const disallowed = items.filter(
    (item) =>
      !connectorAllowedInProject(
        {
          projectScope: item.projectScope,
          projectIds: item.projects.map((p) => projectIdSchema.parse(p.projectId)),
        },
        input.projectId,
      ),
  );
  if (disallowed.length === 0) {
    return { released: 0, waiting: 0 };
  }

  const anyEveryProfile = disallowed.some((item) => item.everyProfile);
  const affectedProfileIds = new Set<string>(disallowed.flatMap((item) => item.profiles.map((p) => p.profileId)));

  const boxes = await db.box.findMany({
    where: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      state: { in: [...HOLDING_BOX_STATES] },
    },
    select: { id: true, taskId: true },
    orderBy: { id: "asc" },
  });

  let released = 0;
  let waiting = 0;

  for (const box of boxes) {
    const session = await db.session.findFirst({
      where: { boxId: box.id, organizationId: input.organizationId },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      select: { agentProfileId: true, state: true },
    });
    const agentProfileId = session?.agentProfileId ?? null;
    if (session === null || agentProfileId === null) {
      continue;
    }
    const holdsRemovedConnector = anyEveryProfile || affectedProfileIds.has(agentProfileId);
    if (!holdsRemovedConnector) {
      continue;
    }
    if (session.state === "running") {
      // Finish the current turn cleanly (ADR 0065); box will be released on the next check after turn end.
      waiting += 1;
      continue;
    }
    const result = await db.$transaction((tx) =>
      releaseBox(
        { tx, outbox: deps.outbox, jobs: deps.jobs, notices: deps.notices, clock: deps.clock },
        {
          organizationId: input.organizationId,
          taskId: taskIdSchema.parse(box.taskId),
          boxId: boxIdSchema.parse(box.id),
          reason: "requested",
        },
      ),
    );
    if (result.ok && result.outcome !== "already") {
      released += 1;
    }
  }

  return { released, waiting };
};

export type SetConnectorProjectsDeps = ReleaseConnectorBoxesDeps & {
  readonly audit: AuditLog;
};

export type SetConnectorProjectsResult =
  | {
      readonly ok: true;
      readonly projectsLosingAccess: readonly ProjectId[];
      readonly boxesReleased: number;
      readonly boxesWaiting: number;
    }
  | { readonly ok: false; readonly error: "not-found" | "invalid-projects"; readonly message: string };

/**
 * Updates a connector's ADR 0065 project scope (`all` vs `selected`), writes an IDs-only audit entry,
 * releases idle boxes of projects losing access immediately, and schedules delayed release for boxes
 * with a running turn (`F-175/c4`).
 */
export const setConnectorProjects = async (
  deps: SetConnectorProjectsDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly byMemberId: MemberId;
    readonly projectScope: ConnectorProjectScope;
    readonly projectIds: readonly ProjectId[];
  },
): Promise<SetConnectorProjectsResult> => {
  const uniqueProjectIds = input.projectScope === "selected" ? [...new Set(input.projectIds)] : [];

  const updated = await deps.db.$transaction(async (tx) => {
    const item = await tx.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        projectScope: true,
        projects: { select: { projectId: true } },
      },
    });
    if (item === null) {
      return { ok: false as const, error: "not-found" as const, message: "Connector not found" };
    }

    const orgProjects = await tx.project.findMany({
      where: { organizationId: input.organizationId },
      select: { id: true },
    });
    const allOrgProjectIds = orgProjects.map((p) => projectIdSchema.parse(p.id));
    const orgProjectSet = new Set<string>(allOrgProjectIds);
    if (uniqueProjectIds.some((pid) => !orgProjectSet.has(pid))) {
      return { ok: false as const, error: "invalid-projects" as const, message: "One or more projects do not belong to this organization" };
    }

    const before = {
      projectScope: item.projectScope,
      projectIds: item.projects.map((p) => projectIdSchema.parse(p.projectId)),
    };
    const after = {
      projectScope: input.projectScope,
      projectIds: uniqueProjectIds,
    };

    const losing = projectsLosingConnectorAccess(before, after, allOrgProjectIds);

    await tx.libraryItem.update({
      where: { id: item.id },
      data: { projectScope: input.projectScope },
    });
    await tx.libraryItemProject.deleteMany({ where: { itemId: item.id, organizationId: input.organizationId } });
    if (input.projectScope === "selected" && uniqueProjectIds.length > 0) {
      await tx.libraryItemProject.createMany({
        data: uniqueProjectIds.map((projectId) => ({
          organizationId: input.organizationId,
          itemId: item.id,
          projectId,
          addedByMemberId: input.byMemberId,
        })),
        skipDuplicates: true,
      });
    }

    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.byMemberId },
      action: connectorAuditActions.scopeChanged,
      entity: "library-item",
      entityId: input.itemId,
      data: {
        fromScope: before.projectScope,
        toScope: after.projectScope,
        selectedCount: uniqueProjectIds.length,
        projectsLosingAccessCount: losing.length,
      },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });

    return { ok: true as const, losing };
  });

  if (!updated.ok) {
    return updated;
  }

  let boxesReleased = 0;
  let boxesWaiting = 0;
  for (const projectId of updated.losing) {
    const res = await releaseConnectorBoxes(deps, {
      organizationId: input.organizationId,
      projectId,
      itemId: input.itemId,
    });
    boxesReleased += res.released;
    boxesWaiting += res.waiting;
    if (res.waiting > 0) {
      await deps.db.$transaction((tx) =>
        deps.jobs.enqueueInTx(
          tx,
          "providers.release-boxes",
          { organizationId: input.organizationId, projectId, changedAt: deps.clock.now() },
          { startAfterMs: CONNECTOR_RELEASE_RETRY_MS },
        ),
      );
    }
  }

  deps.logger?.child({ component: "connector-scope" }).info("connector.scope-changed", {
    organizationId: input.organizationId,
    itemId: input.itemId,
    projectScope: input.projectScope,
    projectsLosingAccess: updated.losing.length,
    boxesReleased,
    boxesWaiting,
  });

  return {
    ok: true,
    projectsLosingAccess: updated.losing,
    boxesReleased,
    boxesWaiting,
  };
};

/**
 * Toggles explicit write opt-in (`writeEnabled`, Q404) on a connector, updates built-in tool descriptors/hash
 * when applicable, and records an IDs-only `library.connector_write_changed` audit entry (`F-176/c4`, `F-177/c4`).
 */
export const setConnectorWriteEnabled = async (
  deps: { readonly db: Db; readonly audit: AuditLog; readonly notices: ChangeNotices; readonly logger?: Logger },
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly byMemberId: MemberId;
    readonly writeEnabled: boolean;
  },
): Promise<{ readonly ok: true; readonly writeEnabled: boolean } | { readonly ok: false; readonly error: "not-found" }> => {
  const updated = await deps.db.$transaction(async (tx) => {
    const item = await tx.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        gallerySlug: true,
        writeEnabled: true,
        currentVersion: { select: { id: true, serverEntry: true } },
      },
    });
    if (item === null) {
      return null;
    }

    const nextReadOnly = !input.writeEnabled;

    const entry = storedServerEntrySchema.safeParse(item.currentVersion?.serverEntry);
    const builtinKind = entry.success ? builtinKindOfRemoteUrl(entry.data.remoteUrl) : null;
    let nextToolListHash: string | undefined;
    if (builtinKind !== null && item.currentVersion !== null) {
      const descriptors =
        builtinKind === "google-docs"
          ? builtinGoogleDocsToolDescriptors(input.writeEnabled)
          : builtinNotionRestToolDescriptors(input.writeEnabled);
      nextToolListHash = computeToolListHash(descriptors);
      await tx.libraryItemVersion.update({
        where: { id: item.currentVersion.id },
        data: { toolNames: storedToolNamesSchema.parse(descriptors.map((d) => d.name)) },
      });
    }

    await tx.libraryItem.update({
      where: { id: item.id },
      data: {
        writeEnabled: input.writeEnabled,
        readOnly: nextReadOnly,
        ...(nextToolListHash === undefined ? {} : { toolListHash: nextToolListHash }),
      },
    });

    const parsedItemId = libraryItemIdSchema.parse(item.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.byMemberId },
      action: connectorAuditActions.writeChanged,
      entity: "library-item",
      entityId: parsedItemId,
      data: { fromWriteEnabled: item.writeEnabled, toWriteEnabled: input.writeEnabled },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return true;
  });

  if (updated === null) {
    return { ok: false, error: "not-found" };
  }
  deps.logger?.child({ component: "connector-scope" }).info("connector.write-changed", {
    organizationId: input.organizationId,
    itemId: input.itemId,
    writeEnabled: input.writeEnabled,
  });
  return { ok: true, writeEnabled: input.writeEnabled };
};
