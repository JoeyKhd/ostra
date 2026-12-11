import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import {
  connectorAllowedInProject,
  googleDocsScopes,
  mintGoogleServiceAccountToken,
  parseGoogleServiceAccountKey,
  refreshOAuthToken,
  resolveGoogleEndpoints,
} from "@ostra/domain";
import type { Clock, OutboundDeps } from "@ostra/domain";
import { libraryItemIdSchema, projectIdSchema } from "@ostra/protocol";
import type { LibraryItemId, OrganizationId, ProjectId } from "@ostra/protocol";
import { z } from "zod";

// Milestone 17 (F-180, ADR 0079, ADR 0080, ticket 06): resolves a short-lived Google access token
// for a project-scoped `MeetingSource` or manual meeting import from Milestone 16's team/per-client
// Google Workspace `LibraryItem` (`OAuthGrant` or Service Account key in `SecretStoreAdapter`).
// Never exposes credentials to boxes and never logs tokens, refresh tokens, client secrets or emails.

const REFRESH_BUFFER_MS = 60_000;

const externalIdentitySchema = z.looseObject({
  workspaceDomain: z.string().optional(),
  workspaceDomains: z.array(z.string()).optional(),
  domain: z.string().optional(),
  email: z.string().optional(),
  accountEmail: z.string().optional(),
  accountLabel: z.string().optional(),
});

const serverInputsSchema = z.record(
  z.string(),
  z.looseObject({
    secretRef: z.string().optional(),
    value: z.string().optional(),
  }),
);

export type MeetingGoogleAuthDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly outbound: OutboundDeps;
  readonly apiBaseUrlOverride?: string | null;
};

export type ResolvedGoogleConnection =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly workspaceDomains: readonly string[];
      readonly connectionId: LibraryItemId;
      readonly authKind: "oauth" | "service_account";
    }
  | {
      readonly ok: false;
      readonly reason:
        | "not-found"
        | "disconnected"
        | "needs-reauth"
        | "project-not-allowed"
        | "missing-credentials"
        | "refresh-failed";
      readonly errorCode: string;
    };

const domainFromEmail = (raw: string | undefined): string | null => {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return null;
  }
  const domain = trimmed.slice(at + 1).trim();
  return domain.includes(".") && !/\s/.test(domain) ? domain : null;
};

const extractWorkspaceDomains = (externalIdentity: unknown): readonly string[] => {
  const parsed = externalIdentitySchema.safeParse(externalIdentity);
  if (!parsed.success) {
    return [];
  }
  const domains = new Set<string>();
  const add = (candidate: string | null | undefined): void => {
    if (candidate === null || candidate === undefined) {
      return;
    }
    const cleaned = candidate.trim().toLowerCase().replace(/^@+/, "");
    if (cleaned.includes(".") && !/\s/.test(cleaned)) {
      domains.add(cleaned);
    }
  };
  add(parsed.data.workspaceDomain);
  add(parsed.data.domain);
  for (const entry of parsed.data.workspaceDomains ?? []) {
    add(entry);
  }
  add(domainFromEmail(parsed.data.email));
  add(domainFromEmail(parsed.data.accountEmail));
  add(domainFromEmail(parsed.data.accountLabel));
  return [...domains];
};

const readSecret = async (
  secretStore: SecretStoreAdapter,
  organizationId: OrganizationId,
  rawRef: string | null | undefined,
): Promise<string | null> => {
  if (rawRef === null || rawRef === undefined || rawRef.trim() === "") {
    return null;
  }
  const parsed = secretRefSchema.safeParse(rawRef);
  if (!parsed.success) {
    return null;
  }
  const got = await secretStore.get(organizationId, parsed.data);
  return got.ok ? got.value : null;
};

const findServiceAccountSecretRef = (serverInputs: unknown): string | null => {
  const parsed = serverInputsSchema.safeParse(serverInputs);
  if (!parsed.success) {
    return null;
  }
  const preferredKeys = ["serviceAccountJson", "service_account_json", "GOOGLE_SERVICE_ACCOUNT_JSON", "credentialsJson"];
  for (const key of preferredKeys) {
    const ref = parsed.data[key]?.secretRef;
    if (ref !== undefined && ref.trim() !== "") {
      return ref;
    }
  }
  for (const entry of Object.values(parsed.data)) {
    if (entry.secretRef !== undefined && entry.secretRef.trim() !== "") {
      return entry.secretRef;
    }
  }
  return null;
};

/**
 * Resolves a valid short-lived Google access token for `(organizationId, projectId, googleConnectionId)`:
 * enforces active health state, project scoping (`ADR 0065`), and refreshes expiring OAuth grants
 * through `SecretStoreAdapter` without ever exposing tokens in logs or errors.
 */
export const resolveGoogleConnectionToken = async (
  deps: MeetingGoogleAuthDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly googleConnectionId: LibraryItemId;
  },
): Promise<ResolvedGoogleConnection> => {
  const item = await deps.db.libraryItem.findFirst({
    where: {
      id: input.googleConnectionId,
      organizationId: input.organizationId,
      removedAt: null,
    },
    select: {
      id: true,
      projectScope: true,
      healthState: true,
      externalIdentity: true,
      projects: { select: { projectId: true } },
      oauthGrant: {
        select: {
          id: true,
          tokenEndpoint: true,
          accessTokenSecretRef: true,
          refreshTokenSecretRef: true,
          scopesGranted: true,
          expiresAt: true,
          clientRegistration: {
            select: {
              clientId: true,
              clientSecretRef: true,
            },
          },
        },
      },
      currentVersion: {
        select: {
          serverInputs: true,
        },
      },
    },
  });

  if (item === null) {
    return { ok: false, reason: "not-found", errorCode: "connection_not_found" };
  }

  const connectionId = libraryItemIdSchema.parse(item.id);
  const allowedProjectIds = item.projects.map((row) => projectIdSchema.parse(row.projectId));
  if (!connectorAllowedInProject({ projectScope: item.projectScope, projectIds: allowedProjectIds }, input.projectId)) {
    return { ok: false, reason: "project-not-allowed", errorCode: "project_not_allowed" };
  }

  if (item.healthState === "disconnected") {
    return { ok: false, reason: "disconnected", errorCode: "connection_disconnected" };
  }
  if (item.healthState === "needs_reauth") {
    return { ok: false, reason: "needs-reauth", errorCode: "needs_reauth" };
  }

  const workspaceDomains = extractWorkspaceDomains(item.externalIdentity);

  if (item.oauthGrant !== null) {
    const grant = item.oauthGrant;
    const nowMs = deps.clock.now();
    const isFresh = grant.expiresAt === null || grant.expiresAt.getTime() > nowMs + REFRESH_BUFFER_MS;

    if (isFresh) {
      const accessToken = await readSecret(deps.secretStore, input.organizationId, grant.accessTokenSecretRef);
      if (accessToken !== null) {
        return { ok: true, accessToken, workspaceDomains, connectionId, authKind: "oauth" };
      }
    }

    const refreshToken = await readSecret(deps.secretStore, input.organizationId, grant.refreshTokenSecretRef);
    if (refreshToken === null) {
      // If access token is still present and not expired, return it; otherwise require reauth.
      const fallbackToken = await readSecret(deps.secretStore, input.organizationId, grant.accessTokenSecretRef);
      if (fallbackToken !== null && grant.expiresAt !== null && grant.expiresAt.getTime() > nowMs) {
        return { ok: true, accessToken: fallbackToken, workspaceDomains, connectionId, authKind: "oauth" };
      }
      return { ok: false, reason: "needs-reauth", errorCode: "missing_refresh_token" };
    }

    const clientSecret = await readSecret(deps.secretStore, input.organizationId, grant.clientRegistration.clientSecretRef);
    const tokenEndpoint =
      deps.apiBaseUrlOverride !== undefined &&
      deps.apiBaseUrlOverride !== null &&
      deps.apiBaseUrlOverride.trim() !== "" &&
      grant.tokenEndpoint.startsWith("https://oauth2.googleapis.com")
        ? resolveGoogleEndpoints(deps.apiBaseUrlOverride).tokenUrl
        : grant.tokenEndpoint;

    const refreshed = await refreshOAuthToken(deps.outbound, {
      tokenEndpoint,
      refreshToken,
      clientId: grant.clientRegistration.clientId,
      clientSecret,
      ...(grant.scopesGranted.length > 0 ? { scopes: grant.scopesGranted } : {}),
      nowMs,
    });

    if (!refreshed.ok) {
      const errorCode = refreshed.kind === "oauth-error" ? refreshed.errorCode : refreshed.kind;
      if (refreshed.kind === "oauth-error" && refreshed.isInvalidGrant) {
        await deps.db.libraryItem.updateMany({
          where: { id: connectionId, organizationId: input.organizationId },
          data: { healthState: "needs_reauth", lastErrorCode: "invalid_grant", lastHealthCheckAt: new Date(nowMs) },
        });
        deps.logger.warn("meetings.google_refresh_revoked", {
          organizationId: input.organizationId,
          connectionId,
          errorCode,
        });
        return { ok: false, reason: "needs-reauth", errorCode };
      }
      deps.logger.warn("meetings.google_refresh_failed", {
        organizationId: input.organizationId,
        connectionId,
        errorCode,
      });
      return { ok: false, reason: "refresh-failed", errorCode };
    }

    const putAccess = await deps.secretStore.put(
      { organizationId: input.organizationId, purpose: "mcp.oauth.access-token" },
      refreshed.accessToken,
    );
    if (!putAccess.ok) {
      return { ok: false, reason: "refresh-failed", errorCode: "secret_store_write_failed" };
    }

    let nextRefreshRef = grant.refreshTokenSecretRef;
    if (refreshed.refreshToken !== null) {
      const putRefresh = await deps.secretStore.put(
        { organizationId: input.organizationId, purpose: "mcp.oauth.refresh-token" },
        refreshed.refreshToken,
      );
      if (putRefresh.ok) {
        nextRefreshRef = putRefresh.value;
      }
    }

    await deps.db.oAuthGrant.updateMany({
      where: { id: grant.id, organizationId: input.organizationId },
      data: {
        accessTokenSecretRef: putAccess.value,
        ...(nextRefreshRef === null ? {} : { refreshTokenSecretRef: nextRefreshRef }),
        expiresAt: refreshed.expiresAtMs === null ? null : new Date(refreshed.expiresAtMs),
        lastRefreshedAt: new Date(nowMs),
      },
    });

    deps.logger.info("meetings.google_token_refreshed", {
      organizationId: input.organizationId,
      connectionId,
    });

    return { ok: true, accessToken: refreshed.accessToken, workspaceDomains, connectionId, authKind: "oauth" };
  }

  // Service Account fallback (Drive/Docs-only folder sync, ADR 0079 / ADR 0080).
  const saSecretRef = findServiceAccountSecretRef(item.currentVersion?.serverInputs);
  const rawSaJson = await readSecret(deps.secretStore, input.organizationId, saSecretRef);
  if (rawSaJson === null) {
    return { ok: false, reason: "missing-credentials", errorCode: "missing_credentials" };
  }
  const parsedKey = parseGoogleServiceAccountKey(rawSaJson);
  if (!parsedKey.ok) {
    return { ok: false, reason: "missing-credentials", errorCode: parsedKey.reason };
  }
  const minted = await mintGoogleServiceAccountToken(deps.outbound, parsedKey.key, {
    scopes: googleDocsScopes(false),
    ...(deps.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: deps.apiBaseUrlOverride }),
    nowMs: deps.clock.now(),
  });
  if (!minted.ok) {
    const errorCode = minted.kind === "oauth-error" ? minted.errorCode : minted.kind;
    return { ok: false, reason: "refresh-failed", errorCode };
  }
  return {
    ok: true,
    accessToken: minted.accessToken,
    workspaceDomains,
    connectionId,
    authKind: "service_account",
  };
};
