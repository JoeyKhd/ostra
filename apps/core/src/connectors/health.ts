import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { Prisma } from "@ostra/db";
import type { Db, Tx } from "@ostra/db";
import {
  computeToolListHash,
  connectorAuditActions,
  diffToolListAgainstHash,
  listMcpTools,
  storedServerEntrySchema,
  storedServerInputsSchema,
  storedToolNamesSchema,
  toolListDiffSchema,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, OutboundDeps } from "@ostra/domain";
import { libraryItemIdSchema, memberIdSchema } from "@ostra/protocol";
import type { LibraryItemId, MemberId, OrganizationId } from "@ostra/protocol";

import {
  builtinGoogleDocsToolDescriptors,
  builtinKindOfRemoteUrl,
  builtinNotionRestToolDescriptors,
} from "./builtin-tools.ts";
import type { ConnectorOAuthBroker } from "./oauth-broker.ts";

// Milestone 16 (F-179/c1, F-179/c2, F-179/c3, F-179/c4, Q407, ADR 0079, ticket 08):
// Daily & on-demand connector health check + MCP tool-list rug-pull detection:
// - Proactively refreshes OAuth tokens nearing expiry (recording `invalid_grant` -> `needs_reauth`
//   + `organization_admins` attention without retry-looping);
// - Calls `tools/list`, computes canonical `toolListHash`, and compares against `LibraryItem.toolListHash`;
// - When the hash changes unexpectedly, sets `healthState: "tools_changed"`, persists `pendingToolNames`
//   (`{ added, removed, changed }`) and `pendingToolListHash`, and records an IDs-only
//   `library.connector_tools_changed` audit entry + org-admin notices;
// - Provides admin `acceptConnectorToolChanges` and `dismissConnectorToolChanges`;
// - Under `librarySourceRule: any`, warns while keeping existing attachments running; under `listed`,
//   holds from new dispatches until an admin accepts (enforced in `filterConnectorsForProject`, Q407).

export type ConnectorHealthDeps = {
  readonly db: Db;
  readonly secretStore: Pick<SecretStoreAdapter, "get">;
  readonly oauthBroker: Pick<ConnectorOAuthBroker, "getValidAccessToken">;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly fetch: OutboundDeps["fetch"];
  readonly serverVersion: string;
};

export type ConnectorHealthCheckSummary = {
  readonly checked: number;
  readonly active: number;
  readonly needsReauth: number;
  readonly toolsChanged: number;
  readonly failed: number;
};

const emitAdminNoticesInTx = async (tx: Tx, notices: ChangeNotices, organizationId: OrganizationId): Promise<void> => {
  await notices.emitInTx(tx, { organizationId, projectId: null, entity: "organization", entityId: organizationId });
  const admins = await tx.member.findMany({
    where: { organizationId, role: "admin", state: "active" },
    select: { id: true },
  });
  for (const admin of admins) {
    await notices.emitInTx(tx, {
      organizationId,
      projectId: null,
      entity: "member",
      entityId: memberIdSchema.parse(admin.id),
    });
  }
};

const resolveStaticHeaders = async (
  secretStore: Pick<SecretStoreAdapter, "get">,
  organizationId: OrganizationId,
  rawEntry: unknown,
  rawInputs: unknown,
): Promise<Readonly<Record<string, string>> | null> => {
  const entry = storedServerEntrySchema.safeParse(rawEntry);
  if (!entry.success) return null;
  const inputs = storedServerInputsSchema.safeParse(rawInputs);
  const headers: Record<string, string> = { ...entry.data.fixedHeaders };
  if (inputs.success) {
    for (const [name, value] of Object.entries(inputs.data.headers)) {
      if (value.kind === "plain") {
        headers[name] = value.value;
      } else {
        const ref = secretRefSchema.safeParse(value.ref);
        const secret = ref.success ? await secretStore.get(organizationId, ref.data) : null;
        if (secret?.ok !== true) return null;
        headers[name] = secret.value;
      }
    }
  }
  return headers;
};

/**
 * Runs the connector health check & tool-list rug-pull detection for an organization (or one item).
 * Called by `library.check-updates` (`apps/core/src/library/library.ts`) and manual admin rechecks.
 */
export const checkConnectorHealth = async (
  deps: ConnectorHealthDeps,
  input: { readonly organizationId: OrganizationId; readonly itemId: LibraryItemId | null },
): Promise<ConnectorHealthCheckSummary> => {
  const logger = deps.logger.child({ component: "connector-health", organizationId: input.organizationId });
  const now = deps.clock.now();
  const outbound: OutboundDeps = { fetch: deps.fetch, serverVersion: deps.serverVersion };

  const items = await deps.db.libraryItem.findMany({
    where: {
      organizationId: input.organizationId,
      kind: "mcp_server",
      removedAt: null,
      ...(input.itemId === null ? {} : { id: input.itemId }),
      OR: [{ sourceKind: "gallery" }, { oauthGrant: { isNot: null } }, { toolListHash: { not: null } }],
    },
    orderBy: [{ installedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      sourceKind: true,
      gallerySlug: true,
      healthState: true,
      writeEnabled: true,
      toolListHash: true,
      pendingToolListHash: true,
      oauthGrant: { select: { id: true } },
      currentVersion: { select: { id: true, serverEntry: true, serverInputs: true, toolNames: true } },
    },
  });

  let checked = 0;
  let active = 0;
  let needsReauth = 0;
  let toolsChanged = 0;
  let failed = 0;

  for (const item of items) {
    if (item.healthState === "disconnected") {
      continue;
    }
    const itemId = libraryItemIdSchema.parse(item.id);
    const currentVersion = item.currentVersion;
    if (currentVersion === null) {
      continue;
    }
    const parsedEntry = storedServerEntrySchema.safeParse(currentVersion.serverEntry);
    if (!parsedEntry.success) {
      failed += 1;
      continue;
    }

    // Do NOT retry-loop against a connector already known to need re-authorization during scheduled runs (F-179/c1).
    if (item.healthState === "needs_reauth" && input.itemId === null) {
      checked += 1;
      needsReauth += 1;
      continue;
    }

    checked += 1;
    const remoteUrl = parsedEntry.data.remoteUrl;
    const builtinKind = builtinKindOfRemoteUrl(remoteUrl);

    if (builtinKind !== null) {
      // Built-in Google Docs (OAuth / Service Account) or Notion REST.
      if (item.oauthGrant !== null) {
        const tokenRes = await deps.oauthBroker.getValidAccessToken(input.organizationId, itemId);
        if (!tokenRes.ok) {
          if (tokenRes.error === "needs-reauth") {
            needsReauth += 1;
          } else {
            failed += 1;
          }
          continue;
        }
      }
      const descriptors =
        builtinKind === "google-docs"
          ? builtinGoogleDocsToolDescriptors(item.writeEnabled)
          : builtinNotionRestToolDescriptors(item.writeEnabled);
      const expectedHash = computeToolListHash(descriptors);
      await deps.db.libraryItem.update({
        where: { id: item.id },
        data: {
          lastHealthCheckAt: new Date(now),
          ...(item.toolListHash === null ? { toolListHash: expectedHash } : {}),
        },
      });
      active += 1;
      continue;
    }

    // Remote MCP connector: resolve auth headers (OAuth via broker or static Bearer via secretStore).
    let headers: Readonly<Record<string, string>>;
    if (item.oauthGrant !== null) {
      const tokenRes = await deps.oauthBroker.getValidAccessToken(input.organizationId, itemId);
      if (!tokenRes.ok) {
        if (tokenRes.error === "needs-reauth") {
          needsReauth += 1;
        } else {
          failed += 1;
        }
        continue;
      }
      headers = { Authorization: `Bearer ${tokenRes.accessToken}` };
    } else {
      const resolved = await resolveStaticHeaders(deps.secretStore, input.organizationId, currentVersion.serverEntry, currentVersion.serverInputs);
      if (resolved === null) {
        failed += 1;
        continue;
      }
      headers = resolved;
    }

    const probe = await listMcpTools(outbound, remoteUrl, headers);
    switch (probe.kind) {
      case "unavailable":
      case "invalid": {
        const errorCode = probe.kind === "unavailable" ? probe.reason : "invalid";
        logger.warn("connector.health-probe-failed", { itemId, reason: errorCode });
        await deps.db.libraryItem.update({
          where: { id: item.id },
          data: { lastHealthCheckAt: new Date(now), lastErrorCode: errorCode },
        });
        failed += 1;
        continue;
      }
      case "oauth":
      case "refused": {
        // Remote MCP rejected our token -> transition to `needs_reauth` + org-admin attention.
        const errorCode = probe.kind === "refused" ? `http_${String(probe.status)}` : "unauthorized";
        await deps.db.$transaction(async (tx) => {
          await tx.libraryItem.update({
            where: { id: item.id },
            data: { healthState: "needs_reauth", lastHealthCheckAt: new Date(now), lastErrorCode: errorCode },
          });
          await deps.audit.recordInTx(tx, {
            organizationId: input.organizationId,
            projectId: null,
            actor: { kind: "system", id: null },
            action: connectorAuditActions.refreshFailed,
            entity: "library-item",
            entityId: itemId,
            data: { errorCode, audience: "organization_admins", surface: "health-check" },
          });
          await emitAdminNoticesInTx(tx, deps.notices, input.organizationId);
        });
        needsReauth += 1;
        continue;
      }
      case "tools":
        break;
      default:
        return probe satisfies never;
    }

    const previousNamesParsed = storedToolNamesSchema.safeParse(currentVersion.toolNames);
    const previousNames = previousNamesParsed.success ? previousNamesParsed.data : [];
    const diff = diffToolListAgainstHash({
      previousHash: item.toolListHash,
      previousNames,
      currentTools: probe.tools,
    });

    if (item.toolListHash === null) {
      // First hash baseline recorded.
      await deps.db.libraryItem.update({
        where: { id: item.id },
        data: { toolListHash: diff.currentHash, lastHealthCheckAt: new Date(now), lastErrorCode: null },
      });
      active += 1;
      continue;
    }

    if (diff.hasChanges) {
      // If an admin already dismissed this exact candidate hash (`healthState === "active"` with
      // matching `pendingToolListHash`), treat it as acknowledged until tools change to a different hash.
      if (item.healthState === "active" && item.pendingToolListHash === diff.currentHash) {
        await deps.db.libraryItem.update({
          where: { id: item.id },
          data: { lastHealthCheckAt: new Date(now), lastErrorCode: null },
        });
        active += 1;
        continue;
      }

      // Tool-list rug-pull detected (F-179/c3, Q407)!
      const changed = diff.metadataChangedOnly ? [...probe.tools.map((t) => t.name)].sort() : [];
      const pendingPayload = toolListDiffSchema.parse({
        added: [...diff.added],
        removed: [...diff.removed],
        changed,
      });

      const alreadyRecordedSamePending = item.pendingToolListHash === diff.currentHash;
      await deps.db.$transaction(async (tx) => {
        await tx.libraryItem.update({
          where: { id: item.id },
          data: {
            healthState: "tools_changed",
            pendingToolNames: pendingPayload,
            pendingToolListHash: diff.currentHash,
            lastHealthCheckAt: new Date(now),
            lastErrorCode: "tools_changed",
          },
        });
        if (!alreadyRecordedSamePending) {
          await deps.audit.recordInTx(tx, {
            organizationId: input.organizationId,
            projectId: null,
            actor: { kind: "system", id: null },
            action: connectorAuditActions.toolsChanged,
            entity: "library-item",
            entityId: itemId,
            data: {
              addedCount: pendingPayload.added.length,
              removedCount: pendingPayload.removed.length,
              changedCount: pendingPayload.changed.length,
              metadataChangedOnly: diff.metadataChangedOnly,
              previousHashPrefix: item.toolListHash?.slice(0, 12) ?? "",
              currentHashPrefix: diff.currentHash.slice(0, 12),
              audience: "organization_admins",
            },
          });
          await emitAdminNoticesInTx(tx, deps.notices, input.organizationId);
        }
      });

      logger.warn("connector.tools-changed", {
        itemId,
        addedCount: pendingPayload.added.length,
        removedCount: pendingPayload.removed.length,
        changedCount: pendingPayload.changed.length,
      });
      toolsChanged += 1;
      continue;
    }

    await deps.db.libraryItem.update({
      where: { id: item.id },
      data: {
        lastHealthCheckAt: new Date(now),
        ...(item.healthState === "active" ? { lastErrorCode: null } : {}),
      },
    });
    active += 1;
  }

  logger.info("connector.health-check-complete", {
    itemId: input.itemId,
    checked,
    active,
    needsReauth,
    toolsChanged,
    failed,
  });

  return { checked, active, needsReauth, toolsChanged, failed };
};

export type AcceptToolChangesResult =
  | { readonly ok: true; readonly toolListHash: string }
  | { readonly ok: false; readonly error: "not-found" | "no-pending-changes" };

/**
 * Admin accepts pending tool-list changes (`F-179/c3`, Q407): promotes `pendingToolListHash` to
 * `toolListHash`, clears pending diff, restores `healthState: "active"`, and writes an IDs-only audit entry.
 */
export const acceptConnectorToolChanges = async (
  deps: Pick<ConnectorHealthDeps, "db" | "audit" | "notices" | "clock" | "logger">,
  input: { readonly organizationId: OrganizationId; readonly itemId: LibraryItemId; readonly memberId: MemberId },
): Promise<AcceptToolChangesResult> => {
  const result = await deps.db.$transaction(async (tx) => {
    const item = await tx.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        pendingToolListHash: true,
        pendingToolNames: true,
        currentVersion: { select: { id: true, toolNames: true } },
      },
    });
    if (item === null) {
      return { ok: false as const, error: "not-found" as const };
    }
    if (item.pendingToolListHash === null) {
      return { ok: false as const, error: "no-pending-changes" as const };
    }

    const parsedDiff = toolListDiffSchema.safeParse(item.pendingToolNames);
    if (parsedDiff.success && item.currentVersion !== null) {
      const currentNames = storedToolNamesSchema.safeParse(item.currentVersion.toolNames);
      const nextSet = new Set<string>(currentNames.success ? currentNames.data : []);
      for (const removed of parsedDiff.data.removed) nextSet.delete(removed);
      for (const added of parsedDiff.data.added) nextSet.add(added);
      await tx.libraryItemVersion.update({
        where: { id: item.currentVersion.id },
        data: { toolNames: storedToolNamesSchema.parse([...nextSet].sort()) },
      });
    }

    await tx.libraryItem.update({
      where: { id: item.id },
      data: {
        toolListHash: item.pendingToolListHash,
        pendingToolListHash: null,
        pendingToolNames: Prisma.DbNull,
        healthState: "active",
        lastErrorCode: null,
        lastHealthCheckAt: new Date(deps.clock.now()),
      },
    });

    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.toolsAccepted,
      entity: "library-item",
      entityId: input.itemId,
      data: { acceptedHashPrefix: item.pendingToolListHash.slice(0, 12) },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });

    return { ok: true as const, toolListHash: item.pendingToolListHash };
  });

  if (result.ok) {
    deps.logger.child({ component: "connector-health" }).info("connector.tools-accepted", {
      organizationId: input.organizationId,
      itemId: input.itemId,
    });
  }
  return result;
};

/**
 * Admin dismisses pending tool-list warning, clearing pending state and auditing `library.connector_tools_dismissed`.
 */
export const dismissConnectorToolChanges = async (
  deps: Pick<ConnectorHealthDeps, "db" | "audit" | "notices" | "clock" | "logger">,
  input: { readonly organizationId: OrganizationId; readonly itemId: LibraryItemId; readonly memberId: MemberId },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: "not-found" | "no-pending-changes" }> => {
  const result = await deps.db.$transaction(async (tx) => {
    const item = await tx.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
      select: { id: true, healthState: true, pendingToolListHash: true },
    });
    if (item === null) {
      return { ok: false as const, error: "not-found" as const };
    }
    if (item.pendingToolListHash === null || item.healthState !== "tools_changed") {
      return { ok: false as const, error: "no-pending-changes" as const };
    }

    // Preserve `pendingToolListHash` as the acknowledged hash so the next health check does not
    // immediately re-alert unless the remote tool list changes to a different hash.
    await tx.libraryItem.update({
      where: { id: item.id },
      data: {
        pendingToolListHash: item.pendingToolListHash,
        pendingToolNames: Prisma.DbNull,
        healthState: "active",
        lastErrorCode: null,
      },
    });

    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.toolsDismissed,
      entity: "library-item",
      entityId: input.itemId,
      data: { dismissedHashPrefix: item.pendingToolListHash.slice(0, 12) },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return { ok: true as const };
  });

  return result;
};
