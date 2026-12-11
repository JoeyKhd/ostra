import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { createSlackSocketClient } from "@ostra/adapter-slack";
import type { SlackSocketClient, SlackSocketState } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import { refreshSlackTokens, SLACK_TOKEN_REFRESH_MINUTES_DEFAULT } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, JobPayload } from "@ostra/domain";
import type { Jobs } from "@ostra/jobs";
import { organizationIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";

import { catchUpSlackInstallation } from "./catch-up.ts";
import { ingestSlackEnvelope } from "./ingest.ts";
import { createSlackConnectKit, readSlackSecret } from "./token-refresh.ts";

// Socket Mode supervisor (F-167/c1, c3, c5, c6; F-057/c2, c7; ADR 0078 §1):
// Watches active `socket_mode` `SlackInstallation`s across organizations, opens up to
// `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA` (default 2, hard-capped at 10) Socket Mode WebSocket
// connections per installation using `@ostra/adapter-slack`'s built-in `WebSocket` client, saves
// every event to `SlackInboundEvent` before acknowledging `envelope_id`, refreshes expiring
// app-level tokens before reconnect, runs `conversations.replies` catch-up on connect/reconnect,
// and closes sockets immediately when an installation is revoked or fails.
// Never logs tokens, WebSocket ticket URLs, or Slack message bodies.

/** Slack's hard platform cap on concurrent Socket Mode connections per app (§1). */
export const SLACK_SOCKET_HARD_CAP = 10;

const DEFAULT_RECONCILE_INTERVAL_MS = 15_000;

export type SlackSocketSupervisorDeps = {
  readonly db: Db;
  readonly jobs: Pick<Jobs, "sendInTx">;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly apiUrl?: string;
  /** `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA`, default `2`, capped at `10`. */
  readonly socketMaxPerReplica?: number;
  /** `OSTRA_SLACK_TOKEN_REFRESH_MINUTES`, default `10`. */
  readonly tokenRefreshMinutes?: number;
  /** How often the supervisor reconciles active installations from Postgres. Default `15_000` ms. */
  readonly reconcileIntervalMs?: number;
  /** Statement/transaction deadline for `SlackInboundEvent` insert in ms. */
  readonly insertDeadlineMs?: number;
  /** Optional base reconnect backoff for tests. */
  readonly baseReconnectDelayMs?: number;
  /** Optional post-commit hook for sub-3s interactive fast path (Ticket 06). */
  readonly onAccepted?: (payload: JobPayload<"slack.inbound">) => Promise<void> | void;
};

export type SlackSocketSupervisor = {
  readonly start: () => Promise<void>;
  readonly reconcile: () => Promise<void>;
  readonly stop: () => Promise<void>;
  /** Number of Socket Mode client slots currently held across all installations. */
  readonly activeSocketCount: () => number;
  /** Installation IDs currently supervised. */
  readonly activeInstallationIds: () => readonly SlackInstallationId[];
};

type InstallationSlotGroup = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  readonly clients: readonly SlackSocketClient[];
  catchingUp: boolean;
  wasEverConnected: boolean;
  disconnectedSinceLastConnect: boolean;
};

const clampSocketCap = (requested: number | undefined): number => {
  const value = requested ?? 2;
  if (!Number.isFinite(value) || value < 1) {
    return 1;
  }
  return Math.min(SLACK_SOCKET_HARD_CAP, Math.floor(value));
};

export const createSlackSocketSupervisor = (deps: SlackSocketSupervisorDeps): SlackSocketSupervisor => {
  const socketsPerInstallation = clampSocketCap(deps.socketMaxPerReplica);
  const refreshWindowMinutes = deps.tokenRefreshMinutes ?? SLACK_TOKEN_REFRESH_MINUTES_DEFAULT;
  const reconcileIntervalMs = deps.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
  const groups = new Map<SlackInstallationId, InstallationSlotGroup>();
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  let reconciling: Promise<void> | null = null;
  const lifecycle = { stopped: false };
  const isStopped = (): boolean => lifecycle.stopped;

  const slackKit = createSlackConnectKit({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    clock: deps.clock,
  });

  /** Reads the current app-level token, refreshing proactively if near expiry or forced after `token_expired`. */
  const resolveAppToken = async (
    organizationId: OrganizationId,
    installationId: SlackInstallationId,
    forceRefresh = false,
  ): Promise<string> => {
    const row = await deps.db.slackInstallation.findFirst({
      where: { id: installationId, organizationId, state: "active", transport: "socket_mode" },
      select: {
        appTokenSecretRef: true,
        appTokenRefreshSecretRef: true,
        appTokenExpiresAt: true,
      },
    });
    if (row === null) {
      throw new Error("installation_not_active");
    }

    const now = deps.clock.now();
    const needsRefresh =
      row.appTokenRefreshSecretRef !== null &&
      (forceRefresh ||
        (row.appTokenExpiresAt !== null && row.appTokenExpiresAt.getTime() <= now + refreshWindowMinutes * 60_000));

    let secretRef = row.appTokenSecretRef;
    if (needsRefresh) {
      const refreshed = await refreshSlackTokens(
        {
          db: deps.db,
          slack: slackKit,
          adapters: { secretStore: deps.secretStore },
          audit: deps.audit,
          notices: deps.notices,
          clock: deps.clock,
        },
        {
          organizationId,
          installationId,
          target: "app",
          refreshWindowMinutes,
          force: forceRefresh,
        },
      );
      if (refreshed.ok && refreshed.appRefreshed) {
        const updated = await deps.db.slackInstallation.findFirst({
          where: { id: installationId, organizationId },
          select: { appTokenSecretRef: true },
        });
        secretRef = updated?.appTokenSecretRef ?? secretRef;
      }
    }

    const token = await readSlackSecret(deps.secretStore, organizationId, secretRef);
    if (token === null) {
      throw new Error("missing_app_token");
    }
    return token;
  };

  const triggerCatchUp = (group: InstallationSlotGroup): void => {
    if (group.catchingUp || lifecycle.stopped) {
      return;
    }
    group.catchingUp = true;
    void catchUpSlackInstallation(
      {
        db: deps.db,
        jobs: deps.jobs,
        secretStore: deps.secretStore,
        audit: deps.audit,
        notices: deps.notices,
        clock: deps.clock,
        logger: deps.logger,
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
      },
      { organizationId: group.organizationId, installationId: group.installationId },
    )
      .catch((error: unknown) => {
        deps.logger.warn("slack.catch-up.failed", {
          organizationId: group.organizationId,
          installationId: group.installationId,
          error: error instanceof Error ? error.name : "unknown",
        });
      })
      .finally(() => {
        group.catchingUp = false;
      });
  };

  const recordSocketState = (group: InstallationSlotGroup, state: SlackSocketState): void => {
    if (lifecycle.stopped) {
      return;
    }
    switch (state.status) {
      case "connected": {
        const shouldCatchUp = !group.wasEverConnected || group.disconnectedSinceLastConnect;
        group.wasEverConnected = true;
        group.disconnectedSinceLastConnect = false;
        void deps.db.slackInstallation
          .updateMany({
            where: { id: group.installationId, organizationId: group.organizationId, state: "active" },
            data: { socketConnectedAt: new Date(deps.clock.now()), socketLastError: null },
          })
          .catch((error: unknown) => {
            deps.logger.warn("slack.socket.status-update-failed", {
              installationId: group.installationId,
              error: error instanceof Error ? error.name : "unknown",
            });
          });
        if (shouldCatchUp) {
          triggerCatchUp(group);
        }
        break;
      }
      case "reconnecting": {
        group.disconnectedSinceLastConnect = true;
        const safeReason = state.reason.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 200);
        void deps.db.slackInstallation
          .updateMany({
            where: { id: group.installationId, organizationId: group.organizationId, state: "active" },
            data: { socketLastError: safeReason },
          })
          .catch(() => {
            // Best-effort status telemetry; never blocks reconnect.
          });
        if (state.reason === "token_expired") {
          void resolveAppToken(group.organizationId, group.installationId, true).catch(() => {
            // Handled on next open attempt.
          });
        }
        break;
      }
      case "link_disabled": {
        group.disconnectedSinceLastConnect = true;
        void deps.db.slackInstallation
          .updateMany({
            where: { id: group.installationId, organizationId: group.organizationId, state: "active" },
            data: { socketLastError: "link_disabled" },
          })
          .catch(() => {
            // Best-effort status telemetry.
          });
        break;
      }
      case "idle":
      case "connecting":
      case "stopped":
        break;
      default:
        state satisfies never;
    }
  };

  const startGroup = async (organizationId: OrganizationId, installationId: SlackInstallationId): Promise<void> => {
    const clients: SlackSocketClient[] = [];
    const group: InstallationSlotGroup = {
      organizationId,
      installationId,
      clients,
      catchingUp: false,
      wasEverConnected: false,
      disconnectedSinceLastConnect: false,
    };

    for (let slotIndex = 0; slotIndex < socketsPerInstallation; slotIndex += 1) {
      const client = createSlackSocketClient({
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
        ...(deps.baseReconnectDelayMs === undefined ? {} : { baseReconnectDelayMs: deps.baseReconnectDelayMs }),
        appToken: () => resolveAppToken(organizationId, installationId, false),
        clock: { now: () => deps.clock.now() },
        logger: deps.logger.child({ component: "slack-socket", organizationId, installationId, slot: slotIndex }),
        onEnvelope: async (envelope) => {
          try {
            const result = await ingestSlackEnvelope(
              {
                db: deps.db,
                jobs: deps.jobs,
                logger: deps.logger,
                ...(deps.insertDeadlineMs === undefined ? {} : { insertDeadlineMs: deps.insertDeadlineMs }),
                ...(deps.onAccepted === undefined ? {} : { onAccepted: deps.onAccepted }),
              },
              {
                organizationId,
                installationId,
                kind: envelope.kind,
                payload: envelope.payload,
                envelopeId: envelope.envelopeId,
              },
            );
            return { ack: result.ack };
          } catch (error: unknown) {
            deps.logger.warn("slack.socket.ingest-failed", {
              organizationId,
              installationId,
              kind: envelope.kind,
              error: error instanceof Error ? error.name : "unknown",
            });
            // ADR 0011: never ack an envelope that was not durably saved.
            return { ack: false };
          }
        },
        onStateChange: (state) => {
          recordSocketState(group, state);
        },
      });
      clients.push(client);
    }

    groups.set(installationId, group);
    await Promise.all(clients.map((client) => client.start()));
  };

  const stopGroup = async (installationId: SlackInstallationId): Promise<void> => {
    const group = groups.get(installationId);
    if (group === undefined) {
      return;
    }
    groups.delete(installationId);
    await Promise.all(group.clients.map((client) => client.stop()));
  };

  const runReconcile = async (): Promise<void> => {
    if (lifecycle.stopped) {
      return;
    }
    const active = await deps.db.slackInstallation.findMany({
      where: {
        state: "active",
        transport: "socket_mode",
        appTokenSecretRef: { not: null },
      },
      select: { id: true, organizationId: true },
      orderBy: { id: "asc" },
    });

    const wanted = new Map<SlackInstallationId, OrganizationId>();
    for (const row of active) {
      wanted.set(slackInstallationIdSchema.parse(row.id), organizationIdSchema.parse(row.organizationId));
    }

    // Close sockets for any installation no longer active / socket_mode (e.g. disconnected or failed).
    const toStop: SlackInstallationId[] = [];
    for (const existingId of groups.keys()) {
      if (!wanted.has(existingId)) {
        toStop.push(existingId);
      }
    }
    await Promise.all(toStop.map((id) => stopGroup(id)));

    // Open sockets for newly active installations.
    for (const [installationId, organizationId] of wanted.entries()) {
      if (isStopped()) {
        return;
      }
      if (!groups.has(installationId)) {
        await startGroup(organizationId, installationId);
      }
    }
  };

  const reconcile = async (): Promise<void> => {
    if (reconciling !== null) {
      await reconciling;
      return;
    }
    reconciling = runReconcile().finally(() => {
      reconciling = null;
    });
    await reconciling;
  };

  return {
    start: async () => {
      lifecycle.stopped = false;
      await reconcile();
      if (reconcileTimer === null && !isStopped()) {
        reconcileTimer = setInterval(() => {
          void reconcile().catch((error: unknown) => {
            deps.logger.warn("slack.socket.reconcile-failed", {
              error: error instanceof Error ? error.name : "unknown",
            });
          });
        }, reconcileIntervalMs);
        reconcileTimer.unref();
      }
    },
    reconcile,
    stop: async () => {
      lifecycle.stopped = true;
      if (reconcileTimer !== null) {
        clearInterval(reconcileTimer);
        reconcileTimer = null;
      }
      const ids = [...groups.keys()];
      await Promise.all(ids.map((id) => stopGroup(id)));
    },
    activeSocketCount: () => {
      let total = 0;
      for (const group of groups.values()) {
        total += group.clients.length;
      }
      return total;
    },
    activeInstallationIds: () => [...groups.keys()],
  };
};
