import type { IncomingMessage, ServerResponse } from "node:http";

import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Logger, SecretRef, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db, DbEnum, Tx } from "@ostra/db";
import {
  buildCimdDocument,
  buildGoogleWebOAuthAuthorizeUrl,
  buildOAuthAuthorizeUrl,
  canonicalizeMcpResource,
  computeToolListHash,
  connectorAuditActions,
  discoverAuthorizationServerMetadata,
  exchangeAuthorizationCode,
  exchangeClientCredentials,
  exchangeGoogleOAuthCode,
  extractGoogleServiceAccountSecretRef,
  galleryConnectorBySlug,
  generateOAuthState,
  generatePkceS256,
  googleDocsScopes,
  hashOAuthState,
  listMcpTools,
  MCP_CIMD_PATH,
  mergeOAuthScopes,
  mintGoogleServiceAccountToken,
  notionMcpGetSelf,
  notionRestGetMe,
  oauthCallbackUrlFor,
  parseGoogleServiceAccountKey,
  parseNotionOAuthIdentity,
  probeMcpOAuthRequirement,
  refreshOAuthToken,
  resolveGoogleEndpoints,
  resolveNotionEndpoints,
  revokeOAuthTokens,
  searchGoogleDocs,
  selectClientRegistration,
  selectInitialScopes,
  storedServerEntrySchema,
  storedServerInputsSchema,
  storedToolNamesSchema,
  validateOAuthCallback,
} from "@ostra/domain";
import type {
  AuditLog,
  ChangeNotices,
  Clock,
  ConnectorProjectScope,
  McpToolDescriptor,
  OutboundDeps,
  StoredServerEntry,
  StoredServerInputs,
} from "@ostra/domain";
import {
  agentItemNameSchema,
  libraryItemIdSchema,
  memberIdSchema,
  oauthGrantIdSchema,
  projectIdSchema,
} from "@ostra/protocol";
import type { LibraryItemId, MemberId, OAuthGrantId, OrganizationId, ProjectId } from "@ostra/protocol";
import { z } from "zod";

import { sendError, sendJson } from "../http.ts";
import {
  BUILTIN_GOOGLE_DOCS_SENTINEL_URL,
  BUILTIN_NOTION_REST_SENTINEL_URL,
  builtinGoogleDocsToolDescriptors,
  builtinNotionRestToolDescriptors,
} from "./builtin-tools.ts";

// Milestone 16 (F-174, F-176, F-177, F-179, ADR 0079, ticket 06):
// Core's OAuth 2.1 broker for remote MCP servers, Google Docs 3LO + direct-shared Service Account
// JWT minting, client_credentials grants, serialized distributed DB refresh lock (protecting
// Notion's 1-step rotating refresh tokens), RFC 7009 revocation on disconnect, and CIMD serving.
//
// Invariant: zero access tokens, refresh tokens, client secrets, PKCE verifiers, authorization
// codes, state nonces, or Service Account private keys ever enter logs, audit rows, or plaintext
// database columns. Every secret lives solely behind a `SecretRef` in `SecretStoreAdapter`.

export const OAUTH_ATTEMPT_TTL_MS = 10 * 60_000;
export const PROACTIVE_REFRESH_THRESHOLD_MS = 5 * 60_000;

export const OAUTH_ACCESS_TOKEN_PURPOSE = "mcp-oauth-access-token";
export const OAUTH_REFRESH_TOKEN_PURPOSE = "mcp-oauth-refresh-token";
export const OAUTH_CLIENT_SECRET_PURPOSE = "mcp-oauth-client-secret";
export const OAUTH_PKCE_VERIFIER_PURPOSE = "mcp-oauth-pkce-verifier";
export const GOOGLE_SA_KEY_PURPOSE = "google-service-account-key";
export const CONNECTOR_STATIC_TOKEN_PURPOSE = "connector-static-token";

/** Variable key inside `LibraryItemVersion.serverInputs.variables` holding a Google SA JSON SecretRef. */
export const GOOGLE_SA_SECRET_VAR = "google_service_account_json";
/** Variable key inside `LibraryItemVersion.serverInputs.variables` holding a Notion REST `ntn_...` SecretRef. */
export const NOTION_REST_SECRET_VAR = "notion_rest_token";

/** Well-known path alias beside `MCP_CIMD_PATH` (`/api/oauth/mcp-client.json`). */
export const WELL_KNOWN_CIMD_PATH = "/.well-known/oauth-client.json";

export type OAuthBrokerDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly fetch: OutboundDeps["fetch"];
  readonly publicUrl: string;
  readonly serverVersion: string;
  /** Test-only override (`OSTRA_NOTION_API_URL`). */
  readonly notionApiUrl?: string | null | undefined;
  /** Test-only override (`OSTRA_GOOGLE_API_URL`). */
  readonly googleApiUrl?: string | null | undefined;
};

/** Stored strictly in `OAuthAttempt.pendingConfig`: metadata only, NEVER secrets or verifiers. */
const pendingOAuthConfigSchema = z.strictObject({
  flow: z.enum(["mcp", "google-docs"]),
  name: agentItemNameSchema,
  gallerySlug: z.string().min(1).max(64).nullable(),
  remoteUrl: z.string().min(1).max(2048),
  projectScope: z.enum(["all", "selected"]),
  projectIds: z.array(projectIdSchema),
  writeEnabled: z.boolean(),
  readOnly: z.boolean(),
  everyProfile: z.boolean(),
  authorizationEndpoint: z.string().min(1).max(2048),
  tokenEndpoint: z.string().min(1).max(2048),
  revocationEndpoint: z.string().min(1).max(2048).nullable(),
  clientRegistrationId: z.string().min(1),
  issuerParamRequired: z.boolean(),
});
type PendingOAuthConfig = z.infer<typeof pendingOAuthConfigSchema>;

/** Display-safe connector identity stored in `LibraryItem.externalIdentity` (never tokens). */
export const externalIdentitySchema = z.strictObject({
  workspaceId: z.string().nullable().optional(),
  workspaceName: z.string().nullable().optional(),
  botId: z.string().nullable().optional(),
  botName: z.string().nullable().optional(),
  serviceAccountEmail: z.string().nullable().optional(),
  accountLabel: z.string().nullable().optional(),
  authKind: z.enum(["oauth", "client_credentials", "bearer_token", "google_service_account", "notion_rest"]).optional(),
});
export type ExternalIdentity = z.infer<typeof externalIdentitySchema>;

export type StartConnectorOAuthInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  /** Existing item being re-authorized, or omitted/null for a new connector. */
  readonly itemId?: LibraryItemId | null;
  readonly name: string;
  readonly gallerySlug?: string | null;
  /** Target MCP endpoint URL (or omitted when `gallerySlug === "google-docs"`). */
  readonly remoteUrl?: string | null;
  readonly projectScope?: ConnectorProjectScope;
  readonly projectIds?: readonly ProjectId[];
  readonly writeEnabled?: boolean;
  readonly readOnly?: boolean;
  readonly everyProfile?: boolean;
  /** Admin-supplied pre-registered OAuth client credentials (priority #1 in Q402). */
  readonly preregistered?: { readonly clientId: string; readonly clientSecret?: string | null } | null;
  /** Optional explicit extra scopes (e.g. step-up re-authorization). */
  readonly extraScopes?: readonly string[];
  /** Override callback URL (defaults to `<publicUrl>/api/oauth/mcp/callback`). */
  readonly redirectUri?: string;
};

export type StartConnectorOAuthResult =
  | {
      readonly ok: true;
      readonly attemptId: string;
      readonly authorizeUrl: string;
      readonly state: string;
      readonly registrationMode: DbEnum.OAuthClientRegistrationMode;
      readonly clientId: string;
      readonly redirectUri: string;
      readonly issuer: string;
      readonly resource: string;
      readonly scopes: readonly string[];
    }
  | {
      readonly ok: false;
      readonly kind: "manual-required";
      readonly needsManualCredentials: true;
      readonly reason: "dcr-refused" | "dcr-unavailable" | "google-client-required";
      readonly callbackUrl: string;
      readonly issuer: string;
    }
  | {
      readonly ok: false;
      readonly kind: "discovery-failed" | "pkce-s256-unsupported" | "invalid-input" | "secret-store-failed" | "not-found";
      readonly message: string;
    };

export type CompleteConnectorOAuthInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly params: URLSearchParams | Readonly<Record<string, string | undefined>>;
};

export type CompleteConnectorOAuthResult =
  | {
      readonly ok: true;
      readonly itemId: LibraryItemId;
      readonly grantId: OAuthGrantId;
      readonly toolNames: readonly string[];
      readonly toolListHash: string;
      readonly externalIdentity: ExternalIdentity | null;
    }
  | {
      readonly ok: false;
      readonly kind:
        | "invalid-callback"
        | "attempt-not-found"
        | "attempt-expired"
        | "attempt-consumed"
        | "forbidden"
        | "issuer-mismatch"
        | "issuer-missing"
        | "provider-error"
        | "token-exchange-failed"
        | "secret-store-failed"
        | "conflict";
      readonly errorCode?: string;
      readonly message: string;
    };

export type ConnectClientCredentialsInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly name: string;
  readonly gallerySlug?: string | null;
  readonly remoteUrl: string;
  readonly tokenEndpoint: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scopes?: readonly string[];
  readonly projectScope?: ConnectorProjectScope;
  readonly projectIds?: readonly ProjectId[];
  readonly writeEnabled?: boolean;
  readonly readOnly?: boolean;
  readonly everyProfile?: boolean;
};

export type ConnectClientCredentialsResult =
  | {
      readonly ok: true;
      readonly itemId: LibraryItemId;
      readonly grantId: OAuthGrantId;
      readonly toolNames: readonly string[];
      readonly toolListHash: string;
    }
  | {
      readonly ok: false;
      readonly kind: "invalid-input" | "token-exchange-failed" | "secret-store-failed" | "verification-failed";
      readonly errorCode?: string;
      readonly message: string;
    };

export type ConnectGoogleServiceAccountInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly name: string;
  readonly serviceAccountJson: string;
  readonly projectScope?: ConnectorProjectScope;
  readonly projectIds?: readonly ProjectId[];
  readonly writeEnabled?: boolean;
  readonly everyProfile?: boolean;
};

export type ConnectGoogleServiceAccountResult =
  | {
      readonly ok: true;
      readonly itemId: LibraryItemId;
      readonly serviceAccountEmail: string;
      readonly toolNames: readonly string[];
      readonly toolListHash: string;
    }
  | {
      readonly ok: false;
      readonly kind: "invalid-key" | "token-mint-failed" | "drive-check-failed" | "secret-store-failed" | "invalid-input";
      readonly message: string;
    };

export type ConnectStaticBearerInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly name: string;
  readonly gallerySlug?: string | null;
  readonly remoteUrl: string;
  readonly token: string;
  readonly projectScope?: ConnectorProjectScope;
  readonly projectIds?: readonly ProjectId[];
  readonly writeEnabled?: boolean;
  readonly readOnly?: boolean;
  readonly everyProfile?: boolean;
};

export type ConnectNotionRestInput = {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
  readonly name: string;
  readonly token: string;
  readonly projectScope?: ConnectorProjectScope;
  readonly projectIds?: readonly ProjectId[];
  readonly writeEnabled?: boolean;
  readonly everyProfile?: boolean;
};

export type ConnectStaticResult =
  | {
      readonly ok: true;
      readonly itemId: LibraryItemId;
      readonly toolNames: readonly string[];
      readonly toolListHash: string;
      readonly externalIdentity: ExternalIdentity | null;
    }
  | {
      readonly ok: false;
      readonly kind: "invalid-input" | "verification-failed" | "secret-store-failed";
      readonly message: string;
    };

export type GetValidAccessTokenOptions = {
  readonly forceRefresh?: boolean;
  readonly scopes?: readonly string[];
};

export type ValidAccessTokenResult =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly expiresAtMs: number | null;
      readonly refreshed: boolean;
    }
  | { readonly ok: false; readonly error: "not-found" | "needs-reauth" | "secret-unreadable" | "unavailable"; readonly message: string };

export type DisconnectConnectorResult =
  | { readonly ok: true; readonly revoked: boolean; readonly secretsDeleted: number }
  | { readonly ok: false; readonly error: "not-found"; readonly message: string };

export type AdminConnectorAttentionItem = {
  readonly itemId: LibraryItemId;
  readonly name: string;
  readonly gallerySlug: string | null;
  readonly healthState: "needs_reauth" | "tools_changed";
  readonly audience: "organization_admins";
  readonly lastErrorCode: string | null;
  readonly scopesNeeded: readonly string[];
  readonly lastHealthCheckAt: number | null;
};

const outboundOf = (deps: Pick<OAuthBrokerDeps, "fetch" | "serverVersion">): OutboundDeps => ({
  fetch: deps.fetch,
  serverVersion: deps.serverVersion,
});

const loggerOf = (deps: Pick<OAuthBrokerDeps, "logger">) => deps.logger.child({ component: "oauth-broker" });

const safeDeleteSecret = async (secretStore: SecretStoreAdapter, organizationId: OrganizationId, refString: string | null | undefined): Promise<boolean> => {
  if (refString === null || refString === undefined || refString === "") {
    return false;
  }
  const parsed = secretRefSchema.safeParse(refString);
  if (!parsed.success) {
    return false;
  }
  const deleted = await secretStore.delete(organizationId, parsed.data);
  return deleted.ok;
};

const putSecret = async (
  secretStore: SecretStoreAdapter,
  organizationId: OrganizationId,
  purpose: string,
  value: string,
): Promise<SecretRef | null> => {
  const stored = await secretStore.put({ organizationId, purpose }, value);
  return stored.ok ? stored.value : null;
};

const getSecret = async (
  secretStore: SecretStoreAdapter,
  organizationId: OrganizationId,
  refString: string | null | undefined,
): Promise<string | null> => {
  if (refString === null || refString === undefined || refString === "") {
    return null;
  }
  const parsed = secretRefSchema.safeParse(refString);
  if (!parsed.success) {
    return null;
  }
  const read = await secretStore.get(organizationId, parsed.data);
  return read.ok ? read.value : null;
};

/** Notifies organization + every organization admin so Needs You reflects connector attention immediately. */
const emitAdminAttentionNoticesInTx = async (
  notices: ChangeNotices,
  tx: Tx,
  organizationId: OrganizationId,
): Promise<void> => {
  await notices.emitInTx(tx, { organizationId, projectId: null, entity: "organization", entityId: organizationId });
  const admins = await tx.member.findMany({ where: { organizationId, role: "admin" }, select: { id: true } });
  for (const admin of admins) {
    await notices.emitInTx(tx, {
      organizationId,
      projectId: null,
      entity: "member",
      entityId: memberIdSchema.parse(admin.id),
    });
  }
};

/** Resolves default read-only flag from gallery metadata (Q404: Notion and Google Docs default read-only). */
const defaultReadOnlyFor = (gallerySlug: string | null, writeEnabled: boolean, explicitReadOnly?: boolean): boolean => {
  if (explicitReadOnly !== undefined) {
    return explicitReadOnly;
  }
  const gallery = gallerySlug === null ? null : galleryConnectorBySlug(gallerySlug);
  if (gallery?.defaultReadOnly === true) {
    return !writeEnabled;
  }
  return !writeEnabled;
};

/** Validates and returns unique project IDs belonging to `organizationId`. */
const validateSelectedProjects = async (
  db: Db | Tx,
  organizationId: OrganizationId,
  projectScope: ConnectorProjectScope,
  projectIds: readonly ProjectId[],
): Promise<readonly ProjectId[] | null> => {
  if (projectScope === "all") {
    return [];
  }
  const unique = [...new Set(projectIds)];
  if (unique.length === 0) {
    return [];
  }
  const found = await db.project.findMany({
    where: { organizationId, id: { in: unique } },
    select: { id: true },
  });
  if (found.length !== unique.length) {
    return null;
  }
  return unique;
};

const emptyServerEntry = (remoteUrl: string, description: string | null): StoredServerEntry =>
  storedServerEntrySchema.parse({
    transport: "streamable-http",
    remoteUrl,
    description,
    variables: [],
    headers: [],
    fixedHeaders: {},
  });

const emptyServerInputs = (): StoredServerInputs =>
  storedServerInputsSchema.parse({
    variables: {},
    headers: {},
  });

/**
 * Serves ostra's RFC-compliant MCP Client ID Metadata Document (`GET /api/oauth/mcp-client.json`
 * and `GET /.well-known/oauth-client.json`) when `OSTRA_PUBLIC_URL` is public HTTPS, `404` otherwise.
 */
export const handleCimdEndpoint =
  (deps: { readonly publicUrl: string; readonly clientName?: string }) =>
  (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== MCP_CIMD_PATH && url.pathname !== WELL_KNOWN_CIMD_PATH) {
      return Promise.resolve(false);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendError(response, 405, "bad-request", "method not allowed");
      return Promise.resolve(true);
    }
    const doc = buildCimdDocument(deps.publicUrl, deps.clientName === undefined ? {} : { clientName: deps.clientName });
    if (doc === null) {
      sendError(response, 404, "not-found", "CIMD is only served when OSTRA_PUBLIC_URL is a public HTTPS origin");
      return Promise.resolve(true);
    }
    response.setHeader("cache-control", "public, max-age=3600");
    sendJson(response, 200, doc);
    return Promise.resolve(true);
  };

/** Persists or updates an `OAuthClientRegistration` row per `(organizationId, issuer, registrationMode)`. */
const upsertClientRegistration = async (
  deps: Pick<OAuthBrokerDeps, "db" | "secretStore" | "clock">,
  input: {
    readonly organizationId: OrganizationId;
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret: string | null;
    readonly registrationMode: DbEnum.OAuthClientRegistrationMode;
    readonly applicationType: DbEnum.OAuthApplicationType;
  },
): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false }> => {
  const existing = await deps.db.oAuthClientRegistration.findUnique({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId: input.organizationId,
        issuer: input.issuer,
        registrationMode: input.registrationMode,
      },
    },
    select: { id: true, clientId: true, clientSecretRef: true },
  });

  let clientSecretRef: string | null = existing?.clientSecretRef ?? null;
  let oldSecretToDelete: string | null = null;
  if (input.clientSecret !== null && input.clientSecret !== "") {
    const stored = await putSecret(deps.secretStore, input.organizationId, OAUTH_CLIENT_SECRET_PURPOSE, input.clientSecret);
    if (stored === null) {
      return { ok: false };
    }
    oldSecretToDelete = clientSecretRef;
    clientSecretRef = stored;
  } else if (existing !== null && existing.clientId !== input.clientId) {
    oldSecretToDelete = clientSecretRef;
    clientSecretRef = null;
  }

  const row = await deps.db.oAuthClientRegistration.upsert({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId: input.organizationId,
        issuer: input.issuer,
        registrationMode: input.registrationMode,
      },
    },
    create: {
      organizationId: input.organizationId,
      issuer: input.issuer,
      clientId: input.clientId,
      clientSecretRef,
      registrationMode: input.registrationMode,
      applicationType: input.applicationType,
      registeredAt: new Date(deps.clock.now()),
    },
    update: {
      clientId: input.clientId,
      clientSecretRef,
      applicationType: input.applicationType,
    },
    select: { id: true },
  });

  if (oldSecretToDelete !== null && oldSecretToDelete !== clientSecretRef) {
    await safeDeleteSecret(deps.secretStore, input.organizationId, oldSecretToDelete);
  }
  return { ok: true, id: row.id };
};

/**
 * Starts an OAuth 2.1 Authorization Code + PKCE (`S256`) flow for a remote MCP connector or
 * Google Docs 3LO Web OAuth (`F-174/c1`, `F-174/c3`, `F-174/c4`, `F-176/c1`, `F-177/c1`, `F-177/c5`).
 */
export const startConnectorOAuth = async (
  deps: OAuthBrokerDeps,
  input: StartConnectorOAuthInput,
): Promise<StartConnectorOAuthResult> => {
  const logger = loggerOf(deps);
  const parsedName = agentItemNameSchema.safeParse(input.name);
  if (!parsedName.success) {
    return { ok: false, kind: "invalid-input", message: "Connector name must be a valid lowercase item name" };
  }
  const gallerySlug = input.gallerySlug ?? null;
  const projectScope = input.projectScope ?? "all";
  const selectedProjects = await validateSelectedProjects(deps.db, input.organizationId, projectScope, input.projectIds ?? []);
  if (selectedProjects === null) {
    return { ok: false, kind: "invalid-input", message: "One or more selected projects do not belong to this organization" };
  }

  if (input.itemId !== undefined && input.itemId !== null) {
    const existingItem = await deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
      select: { id: true },
    });
    if (existingItem === null) {
      return { ok: false, kind: "not-found", message: "Connector not found in this organization" };
    }
  }

  const writeEnabled = input.writeEnabled ?? false;
  const readOnly = defaultReadOnlyFor(gallerySlug, writeEnabled, input.readOnly);
  const everyProfile = input.everyProfile ?? false;
  const redirectUri = input.redirectUri ?? oauthCallbackUrlFor(deps.publicUrl);

  // Branch A: Google Docs 3LO Web OAuth (built-in core endpoint over Docs v1 + Drive v3, F-177/c1).
  if (gallerySlug === "google-docs" && (input.remoteUrl === undefined || input.remoteUrl === null || input.remoteUrl === BUILTIN_GOOGLE_DOCS_SENTINEL_URL)) {
    const endpoints = resolveGoogleEndpoints(deps.googleApiUrl);
    const issuer = new URL(endpoints.authUrl).origin;
    const prereg = input.preregistered;
    if (prereg === undefined || prereg === null || prereg.clientId.trim() === "") {
      return {
        ok: false,
        kind: "manual-required",
        needsManualCredentials: true,
        reason: "google-client-required",
        callbackUrl: redirectUri,
        issuer,
      };
    }

    const registration = await upsertClientRegistration(deps, {
      organizationId: input.organizationId,
      issuer,
      clientId: prereg.clientId,
      clientSecret: prereg.clientSecret ?? null,
      registrationMode: "preregistered",
      applicationType: "web",
    });
    if (!registration.ok) {
      return { ok: false, kind: "secret-store-failed", message: "Could not store OAuth client secret" };
    }

    const pkce = generatePkceS256();
    const statePair = generateOAuthState();
    const verifierRef = await putSecret(deps.secretStore, input.organizationId, OAUTH_PKCE_VERIFIER_PURPOSE, pkce.codeVerifier);
    if (verifierRef === null) {
      return { ok: false, kind: "secret-store-failed", message: "Could not store PKCE verifier" };
    }

    const scopes = mergeOAuthScopes(googleDocsScopes(writeEnabled), input.extraScopes ?? []);
    const authorizeUrl = buildGoogleWebOAuthAuthorizeUrl({
      clientId: prereg.clientId,
      redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: statePair.state,
      writeEnabled,
      extraScopes: input.extraScopes ?? [],
      apiBaseUrlOverride: deps.googleApiUrl ?? null,
    });

    const pendingConfig: PendingOAuthConfig = pendingOAuthConfigSchema.parse({
      flow: "google-docs",
      name: parsedName.data,
      gallerySlug: "google-docs",
      remoteUrl: BUILTIN_GOOGLE_DOCS_SENTINEL_URL,
      projectScope,
      projectIds: [...selectedProjects],
      writeEnabled,
      readOnly,
      everyProfile,
      authorizationEndpoint: endpoints.authUrl,
      tokenEndpoint: endpoints.tokenUrl,
      revocationEndpoint: endpoints.revokeUrl,
      clientRegistrationId: registration.id,
      issuerParamRequired: false,
    });

    const attempt = await deps.db.oAuthAttempt.create({
      data: {
        organizationId: input.organizationId,
        itemId: input.itemId ?? null,
        memberId: input.memberId,
        stateHash: statePair.stateHash,
        codeVerifierSecretRef: verifierRef,
        issuer,
        resource: BUILTIN_GOOGLE_DOCS_SENTINEL_URL,
        redirectUri,
        scopesRequested: [...scopes],
        pendingConfig,
        expiresAt: new Date(deps.clock.now() + OAUTH_ATTEMPT_TTL_MS),
      },
      select: { id: true },
    });

    logger.info("oauth.started", {
      organizationId: input.organizationId,
      attemptId: attempt.id,
      gallerySlug: "google-docs",
      registrationMode: "preregistered",
    });

    return {
      ok: true,
      attemptId: attempt.id,
      authorizeUrl,
      state: statePair.state,
      registrationMode: "preregistered",
      clientId: prereg.clientId,
      redirectUri,
      issuer,
      resource: BUILTIN_GOOGLE_DOCS_SENTINEL_URL,
      scopes,
    };
  }

  // Branch B: Generic MCP OAuth 2.1 (Notion hosted MCP, Google hosted `*mcp.googleapis.com/mcp/v1self`, gallery & custom).
  const targetUrl =
    input.remoteUrl !== undefined && input.remoteUrl !== null && input.remoteUrl.trim() !== ""
      ? input.remoteUrl.trim()
      : gallerySlug === "notion"
        ? resolveNotionEndpoints(deps.notionApiUrl).mcpUrl
        : gallerySlug !== null
          ? (galleryConnectorBySlug(gallerySlug)?.defaultUrl ?? null)
          : null;

  if (targetUrl === null || !URL.canParse(targetUrl)) {
    return { ok: false, kind: "invalid-input", message: "A valid MCP server URL is required" };
  }

  const outbound = outboundOf(deps);
  const probe = await probeMcpOAuthRequirement(outbound, targetUrl);
  if (probe.kind === "unavailable") {
    return { ok: false, kind: "discovery-failed", message: `Could not reach MCP server (${probe.failure.kind})` };
  }
  if (probe.kind !== "oauth") {
    return { ok: false, kind: "discovery-failed", message: "The MCP server did not advertise RFC 9728 OAuth metadata" };
  }

  const primaryIssuer = probe.prm.authorization_servers[0];
  if (primaryIssuer === undefined) {
    return { ok: false, kind: "discovery-failed", message: "Protected resource metadata listed no authorization servers" };
  }

  const asDiscovery = await discoverAuthorizationServerMetadata(outbound, primaryIssuer);
  if (!asDiscovery.ok) {
    if (asDiscovery.kind === "pkce-s256-unsupported") {
      return { ok: false, kind: "pkce-s256-unsupported", message: "Authorization server does not advertise PKCE S256 support" };
    }
    return { ok: false, kind: "discovery-failed", message: `Authorization server discovery failed (${asDiscovery.kind})` };
  }

  const asMetadata = asDiscovery.metadata;
  const resource = canonicalizeMcpResource(probe.prm.resource);

  // Check for existing persisted DCR registration for `(organizationId, issuer, "dcr")` before registering anew.
  const existingDcrRow = await deps.db.oAuthClientRegistration.findUnique({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId: input.organizationId,
        issuer: asMetadata.issuer,
        registrationMode: "dcr",
      },
    },
    select: { clientId: true, clientSecretRef: true },
  });
  const existingDcrSecret =
    existingDcrRow?.clientSecretRef !== null && existingDcrRow?.clientSecretRef !== undefined
      ? await getSecret(deps.secretStore, input.organizationId, existingDcrRow.clientSecretRef)
      : null;

  const selected = await selectClientRegistration(outbound, {
    asMetadata,
    publicUrl: deps.publicUrl,
    redirectUri,
    preregistered: input.preregistered ?? null,
    existingDcr: existingDcrRow === null ? null : { clientId: existingDcrRow.clientId, clientSecret: existingDcrSecret },
  });

  if (!selected.ok) {
    if (selected.kind === "manual-required") {
      return {
        ok: false,
        kind: "manual-required",
        needsManualCredentials: true,
        reason: selected.reason,
        callbackUrl: selected.callbackUrl,
        issuer: selected.issuer,
      };
    }
    return { ok: false, kind: "discovery-failed", message: `Client registration failed (${selected.failure.kind})` };
  }

  const registration = await upsertClientRegistration(deps, {
    organizationId: input.organizationId,
    issuer: asMetadata.issuer,
    clientId: selected.clientId,
    clientSecret: selected.clientSecret,
    registrationMode: selected.mode,
    applicationType: selected.applicationType,
  });
  if (!registration.ok) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store OAuth client registration" };
  }

  // Merge any needed scopes from an existing grant on re-authorization (e.g. step-up after 403 insufficient_scope).
  let existingNeededScopes: readonly string[] = [];
  if (input.itemId !== undefined && input.itemId !== null) {
    const grant = await deps.db.oAuthGrant.findFirst({
      where: { itemId: input.itemId, organizationId: input.organizationId },
      select: { scopesGranted: true, scopesNeeded: true },
    });
    if (grant !== null) {
      existingNeededScopes = mergeOAuthScopes(grant.scopesGranted, grant.scopesNeeded);
    }
  }

  const scopes = selectInitialScopes({
    challengeScopes: probe.challengeScopes,
    prmScopes: probe.prm.scopes_supported ?? [],
    asScopes: asMetadata.scopes_supported ?? [],
    extraScopes: mergeOAuthScopes(existingNeededScopes, input.extraScopes ?? []),
  });

  const pkce = generatePkceS256();
  const statePair = generateOAuthState();
  const verifierRef = await putSecret(deps.secretStore, input.organizationId, OAUTH_PKCE_VERIFIER_PURPOSE, pkce.codeVerifier);
  if (verifierRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store PKCE verifier" };
  }

  const authorizeUrl = buildOAuthAuthorizeUrl({
    authorizationEndpoint: asMetadata.authorization_endpoint,
    clientId: selected.clientId,
    redirectUri: selected.redirectUri,
    codeChallenge: pkce.codeChallenge,
    state: statePair.state,
    resource,
    scopes,
  });

  const issuerParamRequired = asMetadata.authorization_response_iss_parameter_supported !== false;

  const pendingConfig: PendingOAuthConfig = pendingOAuthConfigSchema.parse({
    flow: "mcp",
    name: parsedName.data,
    gallerySlug,
    remoteUrl: targetUrl,
    projectScope,
    projectIds: [...selectedProjects],
    writeEnabled,
    readOnly,
    everyProfile,
    authorizationEndpoint: asMetadata.authorization_endpoint,
    tokenEndpoint: asMetadata.token_endpoint,
    revocationEndpoint: asMetadata.revocation_endpoint ?? null,
    clientRegistrationId: registration.id,
    issuerParamRequired,
  });

  const attempt = await deps.db.oAuthAttempt.create({
    data: {
      organizationId: input.organizationId,
      itemId: input.itemId ?? null,
      memberId: input.memberId,
      stateHash: statePair.stateHash,
      codeVerifierSecretRef: verifierRef,
      issuer: asMetadata.issuer,
      resource,
      redirectUri: selected.redirectUri,
      scopesRequested: [...scopes],
      pendingConfig,
      expiresAt: new Date(deps.clock.now() + OAUTH_ATTEMPT_TTL_MS),
    },
    select: { id: true },
  });

  logger.info("oauth.started", {
    organizationId: input.organizationId,
    attemptId: attempt.id,
    gallerySlug,
    registrationMode: selected.mode,
    newlyRegistered: selected.newlyRegistered,
  });

  return {
    ok: true,
    attemptId: attempt.id,
    authorizeUrl,
    state: statePair.state,
    registrationMode: selected.mode,
    clientId: selected.clientId,
    redirectUri: selected.redirectUri,
    issuer: asMetadata.issuer,
    resource,
    scopes,
  };
};

/**
 * Completes an OAuth 2.1 callback: validates admin session/org, unexpired single-use `OAuthAttempt`,
 * exact RFC 9207 `iss`, exchanges authorization code with PKCE `code_verifier` and RFC 8707 `resource`,
 * persists tokens solely in `SecretStoreAdapter`, runs `tools/list` + identity lookup, computes
 * canonical `toolListHash`, marks `active`, and writes IDs-only audit entries (`F-174/c4`, `F-176/c1`, `F-176/c3`, `F-177/c1`).
 */
export const completeConnectorOAuth = async (
  deps: OAuthBrokerDeps,
  input: CompleteConnectorOAuthInput,
): Promise<CompleteConnectorOAuthResult> => {
  const logger = loggerOf(deps);
  const rawState = input.params instanceof URLSearchParams ? input.params.get("state") : (input.params["state"] ?? null);
  const rawError = input.params instanceof URLSearchParams ? input.params.get("error") : (input.params["error"] ?? null);

  if (rawState === null || rawState.trim() === "") {
    if (rawError !== null && rawError.trim() !== "") {
      return { ok: false, kind: "provider-error", errorCode: rawError.trim().slice(0, 64), message: "The authorization server declined the request" };
    }
    return { ok: false, kind: "invalid-callback", message: "Missing OAuth state parameter" };
  }

  const stateHash = hashOAuthState(rawState);
  const attempt = await deps.db.oAuthAttempt.findUnique({ where: { stateHash } });
  if (attempt === null) {
    return { ok: false, kind: "attempt-not-found", message: "No matching OAuth attempt found" };
  }
  if (attempt.organizationId !== input.organizationId || attempt.memberId !== input.memberId) {
    return { ok: false, kind: "forbidden", message: "OAuth callback does not match the initiating admin session" };
  }
  if (attempt.consumedAt !== null) {
    return { ok: false, kind: "attempt-consumed", message: "This OAuth authorization attempt was already completed" };
  }
  const now = deps.clock.now();
  if (attempt.expiresAt.getTime() <= now) {
    await safeDeleteSecret(deps.secretStore, input.organizationId, attempt.codeVerifierSecretRef);
    return { ok: false, kind: "attempt-expired", message: "This OAuth authorization attempt expired" };
  }

  const parsedConfig = pendingOAuthConfigSchema.safeParse(attempt.pendingConfig);
  if (!parsedConfig.success) {
    return { ok: false, kind: "invalid-callback", message: "Stored OAuth attempt configuration is invalid" };
  }
  const config = parsedConfig.data;

  // Validate state + RFC 9207 `iss` BEFORE consuming so an error gives a clear code, then atomically consume.
  const validated = validateOAuthCallback({
    params: input.params,
    expectedStateHash: attempt.stateHash,
    expectedIssuer: attempt.issuer,
    issuerParamRequired: config.issuerParamRequired,
  });
  if (!validated.ok) {
    switch (validated.kind) {
      case "provider-error":
        return { ok: false, kind: "provider-error", errorCode: validated.errorCode, message: `Authorization refused (${validated.errorCode})` };
      case "issuer-mismatch":
        logger.warn("oauth.callback-issuer-mismatch", { organizationId: input.organizationId, attemptId: attempt.id });
        return { ok: false, kind: "issuer-mismatch", message: "Callback issuer does not match the authorization server" };
      case "issuer-missing":
        return { ok: false, kind: "issuer-missing", message: "Callback omitted required RFC 9207 iss parameter" };
      case "missing-params":
      case "state-mismatch":
        return { ok: false, kind: "invalid-callback", message: "OAuth callback parameters are invalid" };
      default:
        return validated satisfies never;
    }
  }

  // Atomically claim the single-use attempt (prevents concurrent replay).
  const consumed = await deps.db.oAuthAttempt.updateMany({
    where: { id: attempt.id, consumedAt: null },
    data: { consumedAt: new Date(now) },
  });
  if (consumed.count !== 1) {
    return { ok: false, kind: "attempt-consumed", message: "This OAuth authorization attempt was already completed" };
  }

  const codeVerifier = await getSecret(deps.secretStore, input.organizationId, attempt.codeVerifierSecretRef);
  // Immediately delete the one-time PKCE verifier regardless of outcome.
  await safeDeleteSecret(deps.secretStore, input.organizationId, attempt.codeVerifierSecretRef);
  if (codeVerifier === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not read PKCE verifier from secret store" };
  }

  const registration = await deps.db.oAuthClientRegistration.findFirst({
    where: { id: config.clientRegistrationId, organizationId: input.organizationId },
  });
  if (registration === null) {
    return { ok: false, kind: "invalid-callback", message: "OAuth client registration not found" };
  }
  const clientSecret = await getSecret(deps.secretStore, input.organizationId, registration.clientSecretRef);

  const outbound = outboundOf(deps);
  const exchanged =
    config.flow === "google-docs"
      ? await exchangeGoogleOAuthCode(outbound, {
          code: validated.code,
          redirectUri: attempt.redirectUri,
          codeVerifier,
          clientId: registration.clientId,
          clientSecret: clientSecret ?? "",
          apiBaseUrlOverride: deps.googleApiUrl ?? null,
        })
      : await exchangeAuthorizationCode(outbound, {
          tokenEndpoint: config.tokenEndpoint,
          code: validated.code,
          redirectUri: attempt.redirectUri,
          codeVerifier,
          clientId: registration.clientId,
          clientSecret,
          resource: attempt.resource,
          nowMs: now,
        });

  if (!exchanged.ok) {
    const errorCode = exchanged.kind === "oauth-error" ? exchanged.errorCode : exchanged.kind;
    logger.warn("oauth.exchange-failed", { organizationId: input.organizationId, attemptId: attempt.id, errorCode });
    return {
      ok: false,
      kind: "token-exchange-failed",
      errorCode,
      message: `OAuth token exchange failed (${errorCode})`,
    };
  }

  const accessTokenRef = await putSecret(deps.secretStore, input.organizationId, OAUTH_ACCESS_TOKEN_PURPOSE, exchanged.accessToken);
  if (accessTokenRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store access token in secret store" };
  }
  let refreshTokenRef: SecretRef | null = null;
  if (exchanged.refreshToken !== null) {
    refreshTokenRef = await putSecret(deps.secretStore, input.organizationId, OAUTH_REFRESH_TOKEN_PURPOSE, exchanged.refreshToken);
    if (refreshTokenRef === null) {
      await safeDeleteSecret(deps.secretStore, input.organizationId, accessTokenRef);
      return { ok: false, kind: "secret-store-failed", message: "Could not store refresh token in secret store" };
    }
  }

  // Discover initial tool list & workspace identity.
  let toolDescriptors: readonly McpToolDescriptor[] = [];
  let externalIdentity: ExternalIdentity | null = { authKind: "oauth" };

  if (config.flow === "google-docs") {
    toolDescriptors = builtinGoogleDocsToolDescriptors(config.writeEnabled);
    // Best-effort Drive reachability check with `supportsAllDrives=true`.
    const driveCheck = await searchGoogleDocs(outbound, exchanged.accessToken, {
      pageSize: 1,
      apiBaseUrlOverride: deps.googleApiUrl ?? null,
    });
    if (!driveCheck.ok) {
      logger.warn("oauth.google-drive-probe-failed", { organizationId: input.organizationId, kind: driveCheck.error.kind });
    }
  } else {
    const listed = await listMcpTools(outbound, config.remoteUrl, { Authorization: `Bearer ${exchanged.accessToken}` });
    if (listed.kind === "tools") {
      toolDescriptors = listed.tools;
    }
    // Extract workspace identity from OAuth exchange fields (e.g. Notion) or `notion-get-self`.
    const fromExchange = parseNotionOAuthIdentity(exchanged.extraFields);
    if (fromExchange !== null) {
      externalIdentity = {
        authKind: "oauth",
        workspaceId: fromExchange.workspaceId,
        workspaceName: fromExchange.workspaceName,
        botId: fromExchange.botId,
        botName: fromExchange.botName,
      };
    } else if (config.gallerySlug === "notion") {
      const self = await notionMcpGetSelf(outbound, exchanged.accessToken, { mcpUrl: config.remoteUrl });
      if (self.ok) {
        externalIdentity = {
          authKind: "oauth",
          workspaceId: self.data.workspaceId,
          workspaceName: self.data.workspaceName,
          botId: self.data.botId,
          botName: self.data.botName,
        };
      }
    }
  }

  const toolNames = toolDescriptors.map((tool) => tool.name);
  const toolListHash = computeToolListHash(toolDescriptors);
  const scopesGranted = exchanged.scopes.length > 0 ? exchanged.scopes : attempt.scopesRequested;
  const expiresAt = exchanged.expiresAtMs === null ? null : new Date(exchanged.expiresAtMs);

  const persisted = await deps.db.$transaction(async (tx) => {
    let itemIdString: string;
    const isNew = attempt.itemId === null;
    let oldAccessRefToDelete: string | null = null;
    let oldRefreshRefToDelete: string | null = null;

    if (attempt.itemId !== null) {
      const existing = await tx.libraryItem.findFirst({
        where: { id: attempt.itemId, organizationId: input.organizationId, removedAt: null },
        include: { oauthGrant: true, currentVersion: true },
      });
      if (existing === null) {
        return null;
      }
      oldAccessRefToDelete = existing.oauthGrant?.accessTokenSecretRef ?? null;
      oldRefreshRefToDelete = existing.oauthGrant?.refreshTokenSecretRef ?? null;

      await tx.libraryItem.update({
        where: { id: existing.id },
        data: {
          healthState: "active",
          toolListHash,
          pendingToolNames: [],
          pendingToolListHash: null,
          lastHealthCheckAt: new Date(now),
          lastErrorCode: null,
          externalIdentity,
        },
      });
      if (existing.currentVersion !== null) {
        await tx.libraryItemVersion.update({
          where: { id: existing.currentVersion.id },
          data: {
            toolNames: storedToolNamesSchema.parse([...toolNames]),
            needsOAuth: false,
          },
        });
      }
      itemIdString = existing.id;
    } else {
      const createdItem = await tx.libraryItem.create({
        data: {
          organizationId: input.organizationId,
          kind: "mcp_server",
          name: config.name,
          sourceKind: config.gallerySlug === null ? "registry" : "gallery",
          source: config.gallerySlug === null ? { kind: "custom_url", url: config.remoteUrl } : { kind: "gallery", slug: config.gallerySlug, url: config.remoteUrl },
          gallerySlug: config.gallerySlug,
          everyProfile: config.everyProfile,
          readOnly: config.readOnly,
          writeEnabled: config.writeEnabled,
          projectScope: config.projectScope,
          healthState: "active",
          externalIdentity,
          toolListHash,
          lastHealthCheckAt: new Date(now),
          lastErrorCode: null,
          installedByMemberId: input.memberId,
          installedAt: new Date(now),
        },
        select: { id: true },
      });
      const version = await tx.libraryItemVersion.create({
        data: {
          organizationId: input.organizationId,
          itemId: createdItem.id,
          number: 1,
          state: "current",
          serverEntry: emptyServerEntry(config.remoteUrl, null),
          serverInputs: emptyServerInputs(),
          toolNames: storedToolNamesSchema.parse([...toolNames]),
          needsOAuth: false,
          fetchedAt: new Date(now),
        },
        select: { id: true },
      });
      await tx.libraryItem.update({
        where: { id: createdItem.id },
        data: { currentVersionId: version.id },
      });
      if (config.projectScope === "selected" && config.projectIds.length > 0) {
        await tx.libraryItemProject.createMany({
          data: config.projectIds.map((projectId) => ({
            organizationId: input.organizationId,
            itemId: createdItem.id,
            projectId,
            addedByMemberId: input.memberId,
          })),
          skipDuplicates: true,
        });
      }
      itemIdString = createdItem.id;
    }

    const grant = await tx.oAuthGrant.upsert({
      where: { itemId: itemIdString },
      create: {
        organizationId: input.organizationId,
        itemId: itemIdString,
        issuer: attempt.issuer,
        resource: attempt.resource,
        authorizationEndpoint: config.authorizationEndpoint,
        tokenEndpoint: config.tokenEndpoint,
        revocationEndpoint: config.revocationEndpoint,
        clientRegistrationId: registration.id,
        accessTokenSecretRef: accessTokenRef,
        refreshTokenSecretRef: refreshTokenRef,
        scopesGranted: [...scopesGranted],
        scopesNeeded: [],
        expiresAt,
        authorizedByMemberId: input.memberId,
        authorizedAt: new Date(now),
        lastRefreshedAt: new Date(now),
      },
      update: {
        issuer: attempt.issuer,
        resource: attempt.resource,
        authorizationEndpoint: config.authorizationEndpoint,
        tokenEndpoint: config.tokenEndpoint,
        revocationEndpoint: config.revocationEndpoint,
        clientRegistrationId: registration.id,
        accessTokenSecretRef: accessTokenRef,
        refreshTokenSecretRef: refreshTokenRef,
        scopesGranted: [...scopesGranted],
        scopesNeeded: [],
        expiresAt,
        authorizedByMemberId: input.memberId,
        authorizedAt: new Date(now),
        lastRefreshedAt: new Date(now),
      },
      select: { id: true },
    });

    const itemId = libraryItemIdSchema.parse(itemIdString);
    const grantId = oauthGrantIdSchema.parse(grant.id);

    if (isNew) {
      await deps.audit.recordInTx(tx, {
        organizationId: input.organizationId,
        projectId: null,
        actor: { kind: "member", id: input.memberId },
        action: connectorAuditActions.connected,
        entity: "library-item",
        entityId: itemId,
        data: { gallerySlug: config.gallerySlug, projectScope: config.projectScope, writeEnabled: config.writeEnabled, authKind: "oauth" },
      });
    }
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.oauthGranted,
      entity: "library-item",
      entityId: itemId,
      data: { grantId, registrationMode: registration.registrationMode, reauthorized: !isNew, toolCount: toolNames.length },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });

    return { itemId, grantId, oldAccessRefToDelete, oldRefreshRefToDelete };
  });

  if (persisted === null) {
    await safeDeleteSecret(deps.secretStore, input.organizationId, accessTokenRef);
    await safeDeleteSecret(deps.secretStore, input.organizationId, refreshTokenRef);
    return { ok: false, kind: "attempt-not-found", message: "Target connector no longer exists" };
  }

  if (persisted.oldAccessRefToDelete !== null && persisted.oldAccessRefToDelete !== accessTokenRef) {
    await safeDeleteSecret(deps.secretStore, input.organizationId, persisted.oldAccessRefToDelete);
  }
  if (persisted.oldRefreshRefToDelete !== null && persisted.oldRefreshRefToDelete !== refreshTokenRef) {
    await safeDeleteSecret(deps.secretStore, input.organizationId, persisted.oldRefreshRefToDelete);
  }

  logger.info("oauth.completed", {
    organizationId: input.organizationId,
    itemId: persisted.itemId,
    grantId: persisted.grantId,
    toolCount: toolNames.length,
  });

  return {
    ok: true,
    itemId: persisted.itemId,
    grantId: persisted.grantId,
    toolNames,
    toolListHash,
    externalIdentity,
  };
};

/**
 * Connects a remote MCP server using non-interactive OAuth `grant_type=client_credentials` (`F-174/c8`).
 * Stores client secret and access token strictly in `SecretStoreAdapter`.
 */
export const connectClientCredentials = async (
  deps: OAuthBrokerDeps,
  input: ConnectClientCredentialsInput,
): Promise<ConnectClientCredentialsResult> => {
  const logger = loggerOf(deps);
  const parsedName = agentItemNameSchema.safeParse(input.name);
  if (!parsedName.success || !URL.canParse(input.remoteUrl) || !URL.canParse(input.tokenEndpoint)) {
    return { ok: false, kind: "invalid-input", message: "Valid connector name, remote URL and token endpoint are required" };
  }
  const projectScope = input.projectScope ?? "all";
  const selectedProjects = await validateSelectedProjects(deps.db, input.organizationId, projectScope, input.projectIds ?? []);
  if (selectedProjects === null) {
    return { ok: false, kind: "invalid-input", message: "One or more selected projects do not belong to this organization" };
  }

  const now = deps.clock.now();
  const resource = canonicalizeMcpResource(input.remoteUrl);
  const outbound = outboundOf(deps);
  const exchanged = await exchangeClientCredentials(outbound, {
    tokenEndpoint: input.tokenEndpoint,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    resource,
    scopes: input.scopes ?? [],
    nowMs: now,
  });
  if (!exchanged.ok) {
    const errorCode = exchanged.kind === "oauth-error" ? exchanged.errorCode : exchanged.kind;
    logger.warn("oauth.client-credentials-failed", { organizationId: input.organizationId, errorCode });
    return { ok: false, kind: "token-exchange-failed", errorCode, message: `Client credentials exchange failed (${errorCode})` };
  }

  const registration = await upsertClientRegistration(deps, {
    organizationId: input.organizationId,
    issuer: input.issuer,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    registrationMode: "preregistered",
    applicationType: "web",
  });
  if (!registration.ok) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store OAuth client secret" };
  }

  const accessTokenRef = await putSecret(deps.secretStore, input.organizationId, OAUTH_ACCESS_TOKEN_PURPOSE, exchanged.accessToken);
  if (accessTokenRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store access token" };
  }

  const listed = await listMcpTools(outbound, input.remoteUrl, { Authorization: `Bearer ${exchanged.accessToken}` });
  const toolDescriptors = listed.kind === "tools" ? listed.tools : [];
  const toolNames = toolDescriptors.map((tool) => tool.name);
  const toolListHash = computeToolListHash(toolDescriptors);
  const gallerySlug = input.gallerySlug ?? null;
  const writeEnabled = input.writeEnabled ?? false;
  const readOnly = defaultReadOnlyFor(gallerySlug, writeEnabled, input.readOnly);

  const persisted = await deps.db.$transaction(async (tx) => {
    const createdItem = await tx.libraryItem.create({
      data: {
        organizationId: input.organizationId,
        kind: "mcp_server",
        name: parsedName.data,
        sourceKind: gallerySlug === null ? "registry" : "gallery",
        source: gallerySlug === null ? { kind: "custom_url", url: input.remoteUrl } : { kind: "gallery", slug: gallerySlug, url: input.remoteUrl },
        gallerySlug,
        everyProfile: input.everyProfile ?? false,
        readOnly,
        writeEnabled,
        projectScope,
        healthState: "active",
        externalIdentity: { authKind: "client_credentials" },
        toolListHash,
        lastHealthCheckAt: new Date(now),
        lastErrorCode: null,
        installedByMemberId: input.memberId,
        installedAt: new Date(now),
      },
      select: { id: true },
    });
    const version = await tx.libraryItemVersion.create({
      data: {
        organizationId: input.organizationId,
        itemId: createdItem.id,
        number: 1,
        state: "current",
        serverEntry: emptyServerEntry(input.remoteUrl, null),
        serverInputs: emptyServerInputs(),
        toolNames: storedToolNamesSchema.parse([...toolNames]),
        needsOAuth: false,
        fetchedAt: new Date(now),
      },
      select: { id: true },
    });
    await tx.libraryItem.update({ where: { id: createdItem.id }, data: { currentVersionId: version.id } });

    if (projectScope === "selected" && selectedProjects.length > 0) {
      await tx.libraryItemProject.createMany({
        data: selectedProjects.map((projectId) => ({
          organizationId: input.organizationId,
          itemId: createdItem.id,
          projectId,
          addedByMemberId: input.memberId,
        })),
        skipDuplicates: true,
      });
    }

    const grant = await tx.oAuthGrant.create({
      data: {
        organizationId: input.organizationId,
        itemId: createdItem.id,
        issuer: input.issuer,
        resource,
        // Empty authorizationEndpoint identifies a non-interactive `client_credentials` grant.
        authorizationEndpoint: "",
        tokenEndpoint: input.tokenEndpoint,
        revocationEndpoint: null,
        clientRegistrationId: registration.id,
        accessTokenSecretRef: accessTokenRef,
        refreshTokenSecretRef: null,
        scopesGranted: exchanged.scopes.length > 0 ? [...exchanged.scopes] : [...(input.scopes ?? [])],
        scopesNeeded: [],
        expiresAt: exchanged.expiresAtMs === null ? null : new Date(exchanged.expiresAtMs),
        authorizedByMemberId: input.memberId,
        authorizedAt: new Date(now),
        lastRefreshedAt: new Date(now),
      },
      select: { id: true },
    });

    const itemId = libraryItemIdSchema.parse(createdItem.id);
    const grantId = oauthGrantIdSchema.parse(grant.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.connected,
      entity: "library-item",
      entityId: itemId,
      data: { gallerySlug, projectScope, writeEnabled, authKind: "client_credentials" },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.oauthGranted,
      entity: "library-item",
      entityId: itemId,
      data: { grantId, registrationMode: "preregistered", grantType: "client_credentials", toolCount: toolNames.length },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return { itemId, grantId };
  });

  logger.info("oauth.client-credentials-connected", {
    organizationId: input.organizationId,
    itemId: persisted.itemId,
    grantId: persisted.grantId,
  });

  return { ok: true, itemId: persisted.itemId, grantId: persisted.grantId, toolNames, toolListHash };
};

/**
 * Connects Google Docs via a direct-shared GCP Service Account JSON key (zero DWD, RS256 JWT, `F-177/c1`).
 * Validates the key, mints a token, tests Drive `files.list?supportsAllDrives=true`, stores the JSON key
 * solely in `SecretStoreAdapter`, and binds the item to core's built-in `google-docs` MCP endpoint.
 */
export const connectGoogleServiceAccount = async (
  deps: OAuthBrokerDeps,
  input: ConnectGoogleServiceAccountInput,
): Promise<ConnectGoogleServiceAccountResult> => {
  const logger = loggerOf(deps);
  const parsedName = agentItemNameSchema.safeParse(input.name);
  if (!parsedName.success) {
    return { ok: false, kind: "invalid-input", message: "Connector name must be a valid lowercase item name" };
  }
  const projectScope = input.projectScope ?? "all";
  const selectedProjects = await validateSelectedProjects(deps.db, input.organizationId, projectScope, input.projectIds ?? []);
  if (selectedProjects === null) {
    return { ok: false, kind: "invalid-input", message: "One or more selected projects do not belong to this organization" };
  }

  const parsedKey = parseGoogleServiceAccountKey(input.serviceAccountJson);
  if (!parsedKey.ok) {
    return { ok: false, kind: "invalid-key", message: `Invalid Google Service Account JSON key (${parsedKey.reason})` };
  }

  const writeEnabled = input.writeEnabled ?? false;
  const now = deps.clock.now();
  const outbound = outboundOf(deps);
  const minted = await mintGoogleServiceAccountToken(outbound, parsedKey.key, {
    scopes: googleDocsScopes(writeEnabled),
    apiBaseUrlOverride: deps.googleApiUrl ?? null,
    nowMs: now,
  });
  if (!minted.ok) {
    logger.warn("google-sa.token-mint-failed", { organizationId: input.organizationId, kind: minted.kind });
    return { ok: false, kind: "token-mint-failed", message: `Could not mint Service Account token (${minted.kind})` };
  }

  const driveCheck = await searchGoogleDocs(outbound, minted.accessToken, {
    pageSize: 1,
    apiBaseUrlOverride: deps.googleApiUrl ?? null,
  });
  if (!driveCheck.ok) {
    logger.warn("google-sa.drive-check-failed", { organizationId: input.organizationId, kind: driveCheck.error.kind });
    return { ok: false, kind: "drive-check-failed", message: `Google Drive verification failed (${driveCheck.error.kind})` };
  }

  const keyRef = await putSecret(deps.secretStore, input.organizationId, GOOGLE_SA_KEY_PURPOSE, input.serviceAccountJson);
  if (keyRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store Service Account JSON key" };
  }

  const toolDescriptors = builtinGoogleDocsToolDescriptors(writeEnabled);
  const toolNames = toolDescriptors.map((tool) => tool.name);
  const toolListHash = computeToolListHash(toolDescriptors);

  const serverEntry = storedServerEntrySchema.parse({
    transport: "streamable-http",
    remoteUrl: BUILTIN_GOOGLE_DOCS_SENTINEL_URL,
    description: "Built-in Google Docs & Drive connector (direct-shared Service Account)",
    variables: [{ name: GOOGLE_SA_SECRET_VAR, isSecret: true, isRequired: true, description: "Google Service Account JSON key" }],
    headers: [],
    fixedHeaders: {},
  });
  const serverInputs = storedServerInputsSchema.parse({
    variables: { [GOOGLE_SA_SECRET_VAR]: { kind: "secret", ref: keyRef } },
    headers: {},
  });

  const itemId = await deps.db.$transaction(async (tx) => {
    const createdItem = await tx.libraryItem.create({
      data: {
        organizationId: input.organizationId,
        kind: "mcp_server",
        name: parsedName.data,
        sourceKind: "gallery",
        source: { kind: "gallery", slug: "google-docs", url: BUILTIN_GOOGLE_DOCS_SENTINEL_URL },
        gallerySlug: "google-docs",
        everyProfile: input.everyProfile ?? false,
        readOnly: !writeEnabled,
        writeEnabled,
        projectScope,
        healthState: "active",
        externalIdentity: {
          authKind: "google_service_account",
          serviceAccountEmail: parsedKey.key.client_email,
        },
        toolListHash,
        lastHealthCheckAt: new Date(now),
        lastErrorCode: null,
        installedByMemberId: input.memberId,
        installedAt: new Date(now),
      },
      select: { id: true },
    });
    const version = await tx.libraryItemVersion.create({
      data: {
        organizationId: input.organizationId,
        itemId: createdItem.id,
        number: 1,
        state: "current",
        serverEntry,
        serverInputs,
        toolNames: storedToolNamesSchema.parse([...toolNames]),
        needsOAuth: false,
        fetchedAt: new Date(now),
      },
      select: { id: true },
    });
    await tx.libraryItem.update({ where: { id: createdItem.id }, data: { currentVersionId: version.id } });

    if (projectScope === "selected" && selectedProjects.length > 0) {
      await tx.libraryItemProject.createMany({
        data: selectedProjects.map((projectId) => ({
          organizationId: input.organizationId,
          itemId: createdItem.id,
          projectId,
          addedByMemberId: input.memberId,
        })),
        skipDuplicates: true,
      });
    }

    const parsedItemId = libraryItemIdSchema.parse(createdItem.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.connected,
      entity: "library-item",
      entityId: parsedItemId,
      data: { gallerySlug: "google-docs", projectScope, writeEnabled, authKind: "google_service_account" },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return parsedItemId;
  });

  logger.info("google-sa.connected", { organizationId: input.organizationId, itemId, writeEnabled });
  return { ok: true, itemId, serviceAccountEmail: parsedKey.key.client_email, toolNames, toolListHash };
};

/**
 * Connects a remote MCP server with a static Bearer token (e.g. Notion Business/Enterprise static MCP token,
 * `F-176/c2`, `F-176/c3`). Verifies via `tools/list` (+ `notion-get-self` for Notion) and stores the token
 * strictly in `SecretStoreAdapter`.
 */
export const connectStaticBearerConnector = async (
  deps: OAuthBrokerDeps,
  input: ConnectStaticBearerInput,
): Promise<ConnectStaticResult> => {
  const logger = loggerOf(deps);
  const parsedName = agentItemNameSchema.safeParse(input.name);
  if (!parsedName.success || !URL.canParse(input.remoteUrl) || input.token.trim() === "") {
    return { ok: false, kind: "invalid-input", message: "Valid connector name, remote URL and Bearer token are required" };
  }
  const projectScope = input.projectScope ?? "all";
  const selectedProjects = await validateSelectedProjects(deps.db, input.organizationId, projectScope, input.projectIds ?? []);
  if (selectedProjects === null) {
    return { ok: false, kind: "invalid-input", message: "One or more selected projects do not belong to this organization" };
  }

  const outbound = outboundOf(deps);
  const listed = await listMcpTools(outbound, input.remoteUrl, { Authorization: `Bearer ${input.token.trim()}` });
  if (listed.kind !== "tools") {
    return { ok: false, kind: "verification-failed", message: `Server verification failed (${listed.kind})` };
  }

  const gallerySlug = input.gallerySlug ?? null;
  let externalIdentity: ExternalIdentity = { authKind: "bearer_token" };
  if (gallerySlug === "notion") {
    const self = await notionMcpGetSelf(outbound, input.token.trim(), { mcpUrl: input.remoteUrl });
    if (self.ok) {
      externalIdentity = {
        authKind: "bearer_token",
        workspaceId: self.data.workspaceId,
        workspaceName: self.data.workspaceName,
        botId: self.data.botId,
        botName: self.data.botName,
      };
    }
  }

  const tokenRef = await putSecret(deps.secretStore, input.organizationId, CONNECTOR_STATIC_TOKEN_PURPOSE, `Bearer ${input.token.trim()}`);
  if (tokenRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store connector token" };
  }

  const writeEnabled = input.writeEnabled ?? false;
  const readOnly = defaultReadOnlyFor(gallerySlug, writeEnabled, input.readOnly);
  const toolListHash = computeToolListHash(listed.tools);
  const now = deps.clock.now();

  const serverEntry = storedServerEntrySchema.parse({
    transport: "streamable-http",
    remoteUrl: input.remoteUrl,
    description: null,
    variables: [],
    headers: [{ name: "Authorization", isSecret: true, isRequired: true, description: "Bearer token" }],
    fixedHeaders: {},
  });
  const serverInputs = storedServerInputsSchema.parse({
    variables: {},
    headers: { Authorization: { kind: "secret", ref: tokenRef } },
  });

  const itemId = await deps.db.$transaction(async (tx) => {
    const createdItem = await tx.libraryItem.create({
      data: {
        organizationId: input.organizationId,
        kind: "mcp_server",
        name: parsedName.data,
        sourceKind: gallerySlug === null ? "registry" : "gallery",
        source: gallerySlug === null ? { kind: "custom_url", url: input.remoteUrl } : { kind: "gallery", slug: gallerySlug, url: input.remoteUrl },
        gallerySlug,
        everyProfile: input.everyProfile ?? false,
        readOnly,
        writeEnabled,
        projectScope,
        healthState: "active",
        externalIdentity,
        toolListHash,
        lastHealthCheckAt: new Date(now),
        lastErrorCode: null,
        installedByMemberId: input.memberId,
        installedAt: new Date(now),
      },
      select: { id: true },
    });
    const version = await tx.libraryItemVersion.create({
      data: {
        organizationId: input.organizationId,
        itemId: createdItem.id,
        number: 1,
        state: "current",
        serverEntry,
        serverInputs,
        toolNames: storedToolNamesSchema.parse([...listed.names]),
        needsOAuth: false,
        fetchedAt: new Date(now),
      },
      select: { id: true },
    });
    await tx.libraryItem.update({ where: { id: createdItem.id }, data: { currentVersionId: version.id } });

    if (projectScope === "selected" && selectedProjects.length > 0) {
      await tx.libraryItemProject.createMany({
        data: selectedProjects.map((projectId) => ({
          organizationId: input.organizationId,
          itemId: createdItem.id,
          projectId,
          addedByMemberId: input.memberId,
        })),
        skipDuplicates: true,
      });
    }

    const parsedItemId = libraryItemIdSchema.parse(createdItem.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.connected,
      entity: "library-item",
      entityId: parsedItemId,
      data: { gallerySlug, projectScope, writeEnabled, authKind: "bearer_token" },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return parsedItemId;
  });

  logger.info("connector.bearer-connected", { organizationId: input.organizationId, itemId, gallerySlug });
  return { ok: true, itemId, toolNames: listed.names, toolListHash, externalIdentity };
};

/**
 * Connects Notion via an internal REST `ntn_...` token backed by core's built-in `notion-rest`
 * MCP surface (`F-176/c2`, `F-176/c3`, `Notion-Version: 2026-03-11`).
 */
export const connectNotionRestConnector = async (
  deps: OAuthBrokerDeps,
  input: ConnectNotionRestInput,
): Promise<ConnectStaticResult> => {
  const logger = loggerOf(deps);
  const parsedName = agentItemNameSchema.safeParse(input.name);
  if (!parsedName.success || input.token.trim() === "") {
    return { ok: false, kind: "invalid-input", message: "Valid connector name and Notion REST token are required" };
  }
  const projectScope = input.projectScope ?? "all";
  const selectedProjects = await validateSelectedProjects(deps.db, input.organizationId, projectScope, input.projectIds ?? []);
  if (selectedProjects === null) {
    return { ok: false, kind: "invalid-input", message: "One or more selected projects do not belong to this organization" };
  }

  const outbound = outboundOf(deps);
  const me = await notionRestGetMe(outbound, input.token.trim(), { apiBaseUrlOverride: deps.notionApiUrl ?? null });
  if (!me.ok) {
    return { ok: false, kind: "verification-failed", message: `Notion REST token check failed (${me.error.kind})` };
  }

  const tokenRef = await putSecret(deps.secretStore, input.organizationId, CONNECTOR_STATIC_TOKEN_PURPOSE, input.token.trim());
  if (tokenRef === null) {
    return { ok: false, kind: "secret-store-failed", message: "Could not store Notion REST token" };
  }

  const writeEnabled = input.writeEnabled ?? false;
  const toolDescriptors = builtinNotionRestToolDescriptors(writeEnabled);
  const toolNames = toolDescriptors.map((tool) => tool.name);
  const toolListHash = computeToolListHash(toolDescriptors);
  const now = deps.clock.now();
  const externalIdentity: ExternalIdentity = {
    authKind: "notion_rest",
    workspaceId: me.data.workspaceId,
    workspaceName: me.data.workspaceName,
    botId: me.data.botId,
    botName: me.data.botName,
  };

  const serverEntry = storedServerEntrySchema.parse({
    transport: "streamable-http",
    remoteUrl: BUILTIN_NOTION_REST_SENTINEL_URL,
    description: "Built-in Notion REST connector (Notion-Version: 2026-03-11)",
    variables: [{ name: NOTION_REST_SECRET_VAR, isSecret: true, isRequired: true, description: "Notion internal REST token" }],
    headers: [],
    fixedHeaders: {},
  });
  const serverInputs = storedServerInputsSchema.parse({
    variables: { [NOTION_REST_SECRET_VAR]: { kind: "secret", ref: tokenRef } },
    headers: {},
  });

  const itemId = await deps.db.$transaction(async (tx) => {
    const createdItem = await tx.libraryItem.create({
      data: {
        organizationId: input.organizationId,
        kind: "mcp_server",
        name: parsedName.data,
        sourceKind: "gallery",
        source: { kind: "gallery", slug: "notion", url: BUILTIN_NOTION_REST_SENTINEL_URL },
        gallerySlug: "notion",
        everyProfile: input.everyProfile ?? false,
        readOnly: !writeEnabled,
        writeEnabled,
        projectScope,
        healthState: "active",
        externalIdentity,
        toolListHash,
        lastHealthCheckAt: new Date(now),
        lastErrorCode: null,
        installedByMemberId: input.memberId,
        installedAt: new Date(now),
      },
      select: { id: true },
    });
    const version = await tx.libraryItemVersion.create({
      data: {
        organizationId: input.organizationId,
        itemId: createdItem.id,
        number: 1,
        state: "current",
        serverEntry,
        serverInputs,
        toolNames: storedToolNamesSchema.parse([...toolNames]),
        needsOAuth: false,
        fetchedAt: new Date(now),
      },
      select: { id: true },
    });
    await tx.libraryItem.update({ where: { id: createdItem.id }, data: { currentVersionId: version.id } });

    if (projectScope === "selected" && selectedProjects.length > 0) {
      await tx.libraryItemProject.createMany({
        data: selectedProjects.map((projectId) => ({
          organizationId: input.organizationId,
          itemId: createdItem.id,
          projectId,
          addedByMemberId: input.memberId,
        })),
        skipDuplicates: true,
      });
    }

    const parsedItemId = libraryItemIdSchema.parse(createdItem.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.memberId },
      action: connectorAuditActions.connected,
      entity: "library-item",
      entityId: parsedItemId,
      data: { gallerySlug: "notion", projectScope, writeEnabled, authKind: "notion_rest" },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
    return parsedItemId;
  });

  logger.info("connector.notion-rest-connected", { organizationId: input.organizationId, itemId });
  return { ok: true, itemId, toolNames, toolListHash, externalIdentity };
};

type ServiceAccountTokenCacheEntry = {
  readonly accessToken: string;
  readonly expiresAtMs: number;
};

type ServiceAccountTokenCache = Map<string, ServiceAccountTokenCacheEntry>;

const MAX_SA_TOKEN_CACHE_ENTRIES = 1_000;

const normalizeScopesKey = (scopes: readonly string[] | undefined): string =>
  scopes === undefined || scopes.length === 0 ? "default" : [...new Set(scopes)].sort().join(" ");

const mintConnectorGoogleServiceAccountTokenWithCache = async (
  deps: OAuthBrokerDeps,
  organizationId: OrganizationId,
  itemId: LibraryItemId,
  options: GetValidAccessTokenOptions,
  cache: ServiceAccountTokenCache | undefined,
): Promise<ValidAccessTokenResult> => {
  const item = await deps.db.libraryItem.findFirst({
    where: { id: itemId, organizationId, removedAt: null },
    select: {
      id: true,
      writeEnabled: true,
      healthState: true,
      currentVersion: { select: { serverInputs: true } },
    },
  });
  const currentVersion = item?.currentVersion ?? null;
  if (item === null || currentVersion === null) {
    return { ok: false, error: "not-found", message: "Google Service Account connector not found" };
  }
  const keyRef = extractGoogleServiceAccountSecretRef(currentVersion.serverInputs);
  if (keyRef === null) {
    return { ok: false, error: "not-found", message: "Connector does not hold a Google Service Account key" };
  }
  const resolvedScopes = options.scopes !== undefined && options.scopes.length > 0 ? options.scopes : googleDocsScopes(item.writeEnabled);
  const scopesKey = normalizeScopesKey(resolvedScopes);
  const cacheKey = `${organizationId}:${itemId}:${keyRef}:${scopesKey}`;
  const now = deps.clock.now();
  if (options.forceRefresh !== true && cache !== undefined) {
    const cached = cache.get(cacheKey);
    if (cached !== undefined && cached.expiresAtMs - now > PROACTIVE_REFRESH_THRESHOLD_MS) {
      return { ok: true, accessToken: cached.accessToken, expiresAtMs: cached.expiresAtMs, refreshed: false };
    }
    if (cached !== undefined) {
      cache.delete(cacheKey);
    }
  }
  const rawJson = await getSecret(deps.secretStore, organizationId, keyRef);
  if (rawJson === null) {
    return { ok: false, error: "secret-unreadable", message: "Could not read Google Service Account key" };
  }
  const parsedKey = parseGoogleServiceAccountKey(rawJson);
  if (!parsedKey.ok) {
    return { ok: false, error: "needs-reauth", message: "Stored Google Service Account key is invalid" };
  }
  const minted = await mintGoogleServiceAccountToken(outboundOf(deps), parsedKey.key, {
    scopes: resolvedScopes,
    apiBaseUrlOverride: deps.googleApiUrl ?? null,
    nowMs: now,
  });
  if (!minted.ok) {
    return { ok: false, error: minted.kind === "oauth-error" ? "needs-reauth" : "unavailable", message: `Service Account token mint failed (${minted.kind})` };
  }
  if (cache !== undefined) {
    if (!cache.has(cacheKey) && cache.size >= MAX_SA_TOKEN_CACHE_ENTRIES) {
      for (const [k, entry] of cache) {
        if (entry.expiresAtMs - now <= PROACTIVE_REFRESH_THRESHOLD_MS) {
          cache.delete(k);
        }
      }
      while (cache.size >= MAX_SA_TOKEN_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        cache.delete(oldestKey);
      }
    }
    cache.set(cacheKey, { accessToken: minted.accessToken, expiresAtMs: minted.expiresAtMs });
  }
  return { ok: true, accessToken: minted.accessToken, expiresAtMs: minted.expiresAtMs, refreshed: true };
};

/**
 * On-demand RS256 JWT access token minting for a Google Service Account connector (`F-177/c1`).
 */
export const mintConnectorGoogleServiceAccountToken = (
  deps: OAuthBrokerDeps,
  organizationId: OrganizationId,
  itemId: LibraryItemId,
  options: GetValidAccessTokenOptions = {},
): Promise<ValidAccessTokenResult> => mintConnectorGoogleServiceAccountTokenWithCache(deps, organizationId, itemId, options, undefined);

const getValidAccessTokenWithCache = async (
  deps: OAuthBrokerDeps,
  organizationId: OrganizationId,
  itemId: LibraryItemId,
  options: GetValidAccessTokenOptions,
  saTokenCache: ServiceAccountTokenCache | undefined,
): Promise<ValidAccessTokenResult> => {
  const logger = loggerOf(deps);
  const now = deps.clock.now();
  const forceRefresh = options.forceRefresh ?? false;

  const grant = await deps.db.oAuthGrant.findFirst({
    where: { itemId, organizationId },
    include: { item: { select: { id: true, healthState: true, removedAt: true, gallerySlug: true } } },
  });

  if (grant === null) {
    // Check if this item is a Google Service Account connector (no OAuthGrant row; RS256 JWT on demand).
    return mintConnectorGoogleServiceAccountTokenWithCache(deps, organizationId, itemId, options, saTokenCache);
  }

  if (grant.item.removedAt !== null || grant.item.healthState === "disconnected") {
    return { ok: false, error: "not-found", message: "Connector is disconnected" };
  }

  const isClientCredentials = grant.authorizationEndpoint === "" && grant.refreshTokenSecretRef === null;

  // Terminal `needs_reauth` with cleared refresh token: never retry-loop.
  if (grant.item.healthState === "needs_reauth" && grant.refreshTokenSecretRef === null && !isClientCredentials) {
    return { ok: false, error: "needs-reauth", message: "Connector requires administrator re-authorization" };
  }

  const needsRefresh =
    forceRefresh ||
    grant.accessTokenSecretRef === "" ||
    (grant.expiresAt !== null && grant.expiresAt.getTime() - now < PROACTIVE_REFRESH_THRESHOLD_MS);

  if (!needsRefresh) {
    const token = await getSecret(deps.secretStore, organizationId, grant.accessTokenSecretRef);
    if (token !== null) {
      return { ok: true, accessToken: token, expiresAtMs: grant.expiresAt?.getTime() ?? null, refreshed: false };
    }
  }

  // Snapshot the token ref observed before waiting on the distributed row lock so concurrent
  // forced refreshes (`401` storms) recognize that a sibling just rotated and committed a new token.
  const priorAccessTokenRef = grant.accessTokenSecretRef;

  const secretsToDeleteAfterCommit: string[] = [];

  const result = await deps.db.$transaction(
    async (tx): Promise<ValidAccessTokenResult> => {
      // Distributed lock across all core replicas via Postgres row lock on `oauth_grant`.
      await tx.$queryRaw`SELECT 1 FROM "oauth_grant" WHERE "itemId" = ${itemId} AND "organizationId" = ${organizationId} FOR UPDATE`;

      const fresh = await tx.oAuthGrant.findFirst({
        where: { itemId, organizationId },
        include: {
          clientRegistration: true,
          item: { select: { id: true, healthState: true, removedAt: true, gallerySlug: true } },
        },
      });
      if (fresh?.item.removedAt !== null || fresh.item.healthState === "disconnected") {
        return { ok: false, error: "not-found", message: "Connector is disconnected" };
      }

      const freshNow = deps.clock.now();
      const freshClientCredentials = fresh.authorizationEndpoint === "" && fresh.refreshTokenSecretRef === null;

      // Another replica/caller already refreshed while we waited for the row lock.
      const anotherRefreshed =
        fresh.accessTokenSecretRef !== "" &&
        fresh.accessTokenSecretRef !== priorAccessTokenRef &&
        (fresh.expiresAt === null || fresh.expiresAt.getTime() - freshNow >= PROACTIVE_REFRESH_THRESHOLD_MS);

      const alreadyFreshWithoutForce =
        !forceRefresh &&
        fresh.accessTokenSecretRef !== "" &&
        (fresh.expiresAt === null || fresh.expiresAt.getTime() - freshNow >= PROACTIVE_REFRESH_THRESHOLD_MS);

      if (anotherRefreshed || alreadyFreshWithoutForce) {
        const existingToken = await getSecret(deps.secretStore, organizationId, fresh.accessTokenSecretRef);
        if (existingToken !== null) {
          return { ok: true, accessToken: existingToken, expiresAtMs: fresh.expiresAt?.getTime() ?? null, refreshed: false };
        }
      }

      // Another replica/caller already transitioned this grant to terminal `needs_reauth`.
      if (fresh.item.healthState === "needs_reauth" && fresh.refreshTokenSecretRef === null && !freshClientCredentials) {
        return { ok: false, error: "needs-reauth", message: "Connector requires administrator re-authorization" };
      }

      const clientSecret = await getSecret(deps.secretStore, organizationId, fresh.clientRegistration.clientSecretRef);
      const outbound = outboundOf(deps);

      let exchanged;
      if (freshClientCredentials) {
        if (clientSecret === null) {
          return { ok: false, error: "needs-reauth", message: "Client secret missing for client_credentials grant" };
        }
        exchanged = await exchangeClientCredentials(outbound, {
          tokenEndpoint: fresh.tokenEndpoint,
          clientId: fresh.clientRegistration.clientId,
          clientSecret,
          resource: fresh.resource,
          scopes: fresh.scopesGranted,
          nowMs: freshNow,
        });
      } else {
        const refreshToken = await getSecret(deps.secretStore, organizationId, fresh.refreshTokenSecretRef);
        if (refreshToken === null) {
          // No refresh token available to renew an expired access token: transition cleanly to needs_reauth.
          await markGrantNeedsReauthInTx(deps, tx, {
            organizationId,
            itemId,
            grantId: oauthGrantIdSchema.parse(fresh.id),
            errorCode: "missing_refresh_token",
          });
          if (fresh.accessTokenSecretRef !== "") {
            secretsToDeleteAfterCommit.push(fresh.accessTokenSecretRef);
          }
          return { ok: false, error: "needs-reauth", message: "Connector has no refresh token and needs re-authorization" };
        }
        const isGoogleBuiltin = fresh.resource === BUILTIN_GOOGLE_DOCS_SENTINEL_URL;
        exchanged = await refreshOAuthToken(outbound, {
          tokenEndpoint: fresh.tokenEndpoint,
          refreshToken,
          clientId: fresh.clientRegistration.clientId,
          clientSecret,
          resource: isGoogleBuiltin ? null : fresh.resource,
          nowMs: freshNow,
        });
      }

      if (!exchanged.ok) {
        if (exchanged.kind === "oauth-error" && exchanged.isInvalidGrant) {
          // Terminal `invalid_grant`: clear stored token refs atomically, mark `needs_reauth`, notify org admins, audit.
          if (fresh.accessTokenSecretRef !== "") {
            secretsToDeleteAfterCommit.push(fresh.accessTokenSecretRef);
          }
          if (fresh.refreshTokenSecretRef !== null) {
            secretsToDeleteAfterCommit.push(fresh.refreshTokenSecretRef);
          }
          await markGrantNeedsReauthInTx(deps, tx, {
            organizationId,
            itemId,
            grantId: oauthGrantIdSchema.parse(fresh.id),
            errorCode: "invalid_grant",
          });
          logger.warn("oauth.refresh-invalid-grant", { organizationId, itemId, grantId: fresh.id });
          return { ok: false, error: "needs-reauth", message: "OAuth grant was revoked or expired (invalid_grant)" };
        }
        const reason = exchanged.kind === "oauth-error" ? exchanged.errorCode : exchanged.kind;
        logger.warn("oauth.refresh-failed", { organizationId, itemId, grantId: fresh.id, reason });
        return { ok: false, error: "unavailable", message: `OAuth token refresh failed (${reason})` };
      }

      // Persist rotated refresh token and new access token in secret store BEFORE committing DB update.
      const newAccessRef = await putSecret(deps.secretStore, organizationId, OAUTH_ACCESS_TOKEN_PURPOSE, exchanged.accessToken);
      if (newAccessRef === null) {
        return { ok: false, error: "secret-unreadable", message: "Could not store refreshed access token" };
      }

      let newRefreshRef: string | null = fresh.refreshTokenSecretRef;
      if (exchanged.refreshToken !== null) {
        const storedRefresh = await putSecret(deps.secretStore, organizationId, OAUTH_REFRESH_TOKEN_PURPOSE, exchanged.refreshToken);
        if (storedRefresh === null) {
          await safeDeleteSecret(deps.secretStore, organizationId, newAccessRef);
          return { ok: false, error: "secret-unreadable", message: "Could not store rotated refresh token" };
        }
        if (fresh.refreshTokenSecretRef !== null) {
          secretsToDeleteAfterCommit.push(fresh.refreshTokenSecretRef);
        }
        newRefreshRef = storedRefresh;
      }

      if (fresh.accessTokenSecretRef !== "") {
        secretsToDeleteAfterCommit.push(fresh.accessTokenSecretRef);
      }

      const newExpiresAt = exchanged.expiresAtMs === null ? null : new Date(exchanged.expiresAtMs);
      await tx.oAuthGrant.update({
        where: { id: fresh.id },
        data: {
          accessTokenSecretRef: newAccessRef,
          refreshTokenSecretRef: newRefreshRef,
          expiresAt: newExpiresAt,
          lastRefreshedAt: new Date(freshNow),
          refreshLockUntil: null,
          ...(exchanged.scopes.length > 0 ? { scopesGranted: [...exchanged.scopes] } : {}),
        },
      });
      if (fresh.item.healthState === "needs_reauth") {
        await tx.libraryItem.update({
          where: { id: fresh.item.id },
          data: { healthState: "active", lastErrorCode: null, lastHealthCheckAt: new Date(freshNow) },
        });
      }

      logger.info("oauth.refreshed", {
        organizationId,
        itemId,
        grantId: fresh.id,
        rotatedRefresh: exchanged.refreshToken !== null,
      });

      return { ok: true, accessToken: exchanged.accessToken, expiresAtMs: exchanged.expiresAtMs, refreshed: true };
    },
    { timeout: 30_000 },
  );

  // Best-effort cleanup of retired secrets strictly after the DB transaction commits.
  for (const ref of secretsToDeleteAfterCommit) {
    await safeDeleteSecret(deps.secretStore, organizationId, ref);
  }

  return result;
};

/**
 * Returns a valid access token for an OAuth-backed or Google Service Account connector (`F-174/c5`, `F-177/c1`, `F-179/c1`):
 * - Proactive refresh when `expiresAt - now < 5 min` or forced (`forceRefresh: true` on upstream 401);
 * - Acquires a Postgres row lock (`SELECT ... FOR UPDATE` on `oauth_grant`), re-checks whether
 *   another replica/caller already refreshed while waiting, calls `token_endpoint` at most once,
 *   and atomically persists rotated `refresh_token` + new `access_token` before releasing the lock;
 * - Treats `invalid_grant` as terminal: deletes stored token refs (never retry-looping), sets
 *   `healthState: "needs_reauth"`, notifies `organization_admins`, and audits `library.connector_refresh_failed`.
 */
export const getValidAccessToken = (
  deps: OAuthBrokerDeps,
  organizationId: OrganizationId,
  itemId: LibraryItemId,
  options: GetValidAccessTokenOptions = {},
): Promise<ValidAccessTokenResult> => getValidAccessTokenWithCache(deps, organizationId, itemId, options, undefined);

/** Transitions a grant to terminal `needs_reauth`, clears token refs, audits and notifies org admins. */
const markGrantNeedsReauthInTx = async (
  deps: Pick<OAuthBrokerDeps, "audit" | "notices" | "clock">,
  tx: Tx,
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly grantId: OAuthGrantId;
    readonly errorCode: string;
  },
): Promise<void> => {
  const now = new Date(deps.clock.now());
  await tx.oAuthGrant.update({
    where: { id: input.grantId },
    data: {
      accessTokenSecretRef: "",
      refreshTokenSecretRef: null,
      expiresAt: null,
      refreshLockUntil: null,
    },
  });
  await tx.libraryItem.update({
    where: { id: input.itemId },
    data: {
      healthState: "needs_reauth",
      lastErrorCode: input.errorCode,
      lastHealthCheckAt: now,
    },
  });
  await deps.audit.recordInTx(tx, {
    organizationId: input.organizationId,
    projectId: null,
    actor: { kind: "system", id: null },
    action: connectorAuditActions.refreshFailed,
    entity: "library-item",
    entityId: input.itemId,
    data: { grantId: input.grantId, reason: input.errorCode, audience: "organization_admins" },
  });
  await emitAdminAttentionNoticesInTx(deps.notices, tx, input.organizationId);
};

/**
 * Records an upstream `403 insufficient_scope` challenge on a grant (`F-174/c5`): stores the
 * deterministic union of existing granted/needed scopes and newly demanded scopes, transitions
 * `healthState` to `needs_reauth`, notifies org admins, and writes an IDs-only audit entry.
 */
export const recordConnectorInsufficientScope = async (
  deps: Pick<OAuthBrokerDeps, "db" | "audit" | "notices" | "clock" | "logger">,
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly requiredScopes: readonly string[];
  },
): Promise<{ readonly ok: true; readonly scopesNeeded: readonly string[] } | { readonly ok: false; readonly error: "not-found" }> => {
  const now = new Date(deps.clock.now());
  const updated = await deps.db.$transaction(async (tx) => {
    const grant = await tx.oAuthGrant.findFirst({
      where: { itemId: input.itemId, organizationId: input.organizationId },
      select: { id: true, scopesGranted: true, scopesNeeded: true },
    });
    if (grant === null) {
      return null;
    }
    const union = mergeOAuthScopes(mergeOAuthScopes(grant.scopesGranted, grant.scopesNeeded), input.requiredScopes);
    await tx.oAuthGrant.update({
      where: { id: grant.id },
      data: { scopesNeeded: [...union] },
    });
    await tx.libraryItem.update({
      where: { id: input.itemId },
      data: { healthState: "needs_reauth", lastErrorCode: "insufficient_scope", lastHealthCheckAt: now },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "system", id: null },
      action: connectorAuditActions.scopeNeeded,
      entity: "library-item",
      entityId: input.itemId,
      data: { grantId: oauthGrantIdSchema.parse(grant.id), scopeCount: union.length, audience: "organization_admins" },
    });
    await emitAdminAttentionNoticesInTx(deps.notices, tx, input.organizationId);
    return union;
  });
  if (updated === null) {
    return { ok: false, error: "not-found" };
  }
  loggerOf(deps).info("oauth.scope-needed", { organizationId: input.organizationId, itemId: input.itemId, scopeCount: updated.length });
  return { ok: true, scopesNeeded: updated };
};

/**
 * Disconnects a connector (`F-174/c7`, `F-179/c4`): best-effort RFC 7009 revocation (`refresh_token`
 * then `access_token`) when advertised, deletes every stored `SecretRef`, removes the `OAuthGrant`,
 * marks `LibraryItem` `disconnected` + `removedAt`, and audits `library.connector_disconnected`.
 */
export const disconnectConnector = async (
  deps: OAuthBrokerDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly byMemberId: MemberId;
  },
): Promise<DisconnectConnectorResult> => {
  const logger = loggerOf(deps);
  const item = await deps.db.libraryItem.findFirst({
    where: { id: input.itemId, organizationId: input.organizationId, kind: "mcp_server", removedAt: null },
    include: {
      oauthGrant: { include: { clientRegistration: true } },
      currentVersion: { select: { serverInputs: true } },
    },
  });
  if (item === null) {
    return { ok: false, error: "not-found", message: "Connector not found" };
  }

  const secretRefsToDelete = new Set<string>();
  let revoked = false;

  if (item.oauthGrant !== null) {
    const grant = item.oauthGrant;
    const accessToken = await getSecret(deps.secretStore, input.organizationId, grant.accessTokenSecretRef);
    const refreshToken = await getSecret(deps.secretStore, input.organizationId, grant.refreshTokenSecretRef);
    const clientSecret = await getSecret(deps.secretStore, input.organizationId, grant.clientRegistration.clientSecretRef);

    const rev = await revokeOAuthTokens(outboundOf(deps), {
      revocationEndpoint: grant.revocationEndpoint,
      refreshToken,
      accessToken,
      clientId: grant.clientRegistration.clientId,
      clientSecret,
    });
    revoked = rev.refreshRevoked || rev.accessRevoked;

    if (grant.accessTokenSecretRef !== "") {
      secretRefsToDelete.add(grant.accessTokenSecretRef);
    }
    if (grant.refreshTokenSecretRef !== null) {
      secretRefsToDelete.add(grant.refreshTokenSecretRef);
    }
  }

  const parsedInputs = storedServerInputsSchema.safeParse(item.currentVersion?.serverInputs);
  if (parsedInputs.success) {
    for (const entry of [...Object.values(parsedInputs.data.variables), ...Object.values(parsedInputs.data.headers)]) {
      if (entry.kind === "secret") {
        secretRefsToDelete.add(entry.ref);
      }
    }
  }

  const now = new Date(deps.clock.now());
  await deps.db.$transaction(async (tx) => {
    if (item.oauthGrant !== null) {
      await tx.oAuthGrant.delete({ where: { id: item.oauthGrant.id } });
    }
    await tx.libraryItem.update({
      where: { id: item.id },
      data: {
        healthState: "disconnected",
        removedAt: now,
        removedByMemberId: input.byMemberId,
        lastErrorCode: null,
      },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "member", id: input.byMemberId },
      action: connectorAuditActions.disconnected,
      entity: "library-item",
      entityId: input.itemId,
      data: { gallerySlug: item.gallerySlug, revoked },
    });
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
  });

  let secretsDeleted = 0;
  for (const ref of secretRefsToDelete) {
    if (await safeDeleteSecret(deps.secretStore, input.organizationId, ref)) {
      secretsDeleted += 1;
    }
  }

  logger.info("connector.disconnected", {
    organizationId: input.organizationId,
    itemId: input.itemId,
    revoked,
    secretsDeleted,
  });

  return { ok: true, revoked, secretsDeleted };
};

/**
 * Lists connectors requiring organization admin attention (`needs_reauth` or `tools_changed`,
 * audience `organization_admins`, `F-179/c1`, `F-179/c3`). Never returns tokens or secrets.
 */
export const listConnectorNeedsYouForAdmins = async (
  db: Db,
  organizationId: OrganizationId,
): Promise<readonly AdminConnectorAttentionItem[]> => {
  const rows = await db.libraryItem.findMany({
    where: {
      organizationId,
      kind: "mcp_server",
      removedAt: null,
      healthState: { in: ["needs_reauth", "tools_changed"] },
    },
    select: {
      id: true,
      name: true,
      gallerySlug: true,
      healthState: true,
      lastErrorCode: true,
      lastHealthCheckAt: true,
      oauthGrant: { select: { scopesNeeded: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });
  return rows.flatMap((row): AdminConnectorAttentionItem[] => {
    if (row.healthState !== "needs_reauth" && row.healthState !== "tools_changed") {
      return [];
    }
    return [
      {
        itemId: libraryItemIdSchema.parse(row.id),
        name: row.name,
        gallerySlug: row.gallerySlug,
        healthState: row.healthState,
        audience: "organization_admins",
        lastErrorCode: row.lastErrorCode,
        scopesNeeded: row.oauthGrant?.scopesNeeded ?? [],
        lastHealthCheckAt: row.lastHealthCheckAt?.getTime() ?? null,
      },
    ];
  });
};

/** Convenience facade bundling core's OAuth broker operations with shared dependencies. */
export type ConnectorOAuthBroker = {
  readonly startOAuth: (input: StartConnectorOAuthInput) => Promise<StartConnectorOAuthResult>;
  readonly completeOAuth: (input: CompleteConnectorOAuthInput) => Promise<CompleteConnectorOAuthResult>;
  readonly connectClientCredentials: (input: ConnectClientCredentialsInput) => Promise<ConnectClientCredentialsResult>;
  readonly connectGoogleServiceAccount: (input: ConnectGoogleServiceAccountInput) => Promise<ConnectGoogleServiceAccountResult>;
  readonly connectStaticBearer: (input: ConnectStaticBearerInput) => Promise<ConnectStaticResult>;
  readonly connectNotionRest: (input: ConnectNotionRestInput) => Promise<ConnectStaticResult>;
  readonly getValidAccessToken: (organizationId: OrganizationId, itemId: LibraryItemId, options?: GetValidAccessTokenOptions) => Promise<ValidAccessTokenResult>;
  readonly recordInsufficientScope: (input: { readonly organizationId: OrganizationId; readonly itemId: LibraryItemId; readonly requiredScopes: readonly string[] }) => Promise<{ readonly ok: true; readonly scopesNeeded: readonly string[] } | { readonly ok: false; readonly error: "not-found" }>;
  readonly disconnect: (input: { readonly organizationId: OrganizationId; readonly itemId: LibraryItemId; readonly byMemberId: MemberId }) => Promise<DisconnectConnectorResult>;
  readonly listAdminAttention: (organizationId: OrganizationId) => Promise<readonly AdminConnectorAttentionItem[]>;
};

export const createConnectorOAuthBroker = (deps: OAuthBrokerDeps): ConnectorOAuthBroker => {
  // Single-flight coalescing per (org, item, force/normal, scopes) on this replica, layered on top
  // of the Postgres `SELECT ... FOR UPDATE` row lock that serializes refreshes across replicas.
  const inFlightRefresh = new Map<string, Promise<ValidAccessTokenResult>>();
  const saTokenCache: ServiceAccountTokenCache = new Map();

  const clearSaCacheForItem = (organizationId: OrganizationId, itemId: LibraryItemId): void => {
    const prefix = `${organizationId}:${itemId}:`;
    for (const key of saTokenCache.keys()) {
      if (key.startsWith(prefix)) {
        saTokenCache.delete(key);
      }
    }
  };

  const coalescedGetValidAccessToken = (
    organizationId: OrganizationId,
    itemId: LibraryItemId,
    options?: GetValidAccessTokenOptions,
  ): Promise<ValidAccessTokenResult> => {
    const scopesKey = normalizeScopesKey(options?.scopes);
    const key = `${organizationId}:${itemId}:${options?.forceRefresh === true ? "force" : "normal"}:${scopesKey}`;
    const existing = inFlightRefresh.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const promise = getValidAccessTokenWithCache(deps, organizationId, itemId, options ?? {}, saTokenCache).finally(() => {
      if (inFlightRefresh.get(key) === promise) {
        inFlightRefresh.delete(key);
      }
    });
    inFlightRefresh.set(key, promise);
    return promise;
  };

  return {
    startOAuth: (input) => startConnectorOAuth(deps, input),
    completeOAuth: (input) => completeConnectorOAuth(deps, input),
    connectClientCredentials: (input) => connectClientCredentials(deps, input),
    connectGoogleServiceAccount: (input) => connectGoogleServiceAccount(deps, input),
    connectStaticBearer: (input) => connectStaticBearerConnector(deps, input),
    connectNotionRest: (input) => connectNotionRestConnector(deps, input),
    getValidAccessToken: coalescedGetValidAccessToken,
    recordInsufficientScope: (input) => recordConnectorInsufficientScope(deps, input),
    disconnect: async (input) => {
      clearSaCacheForItem(input.organizationId, input.itemId);
      try {
        return await disconnectConnector(deps, input);
      } finally {
        clearSaCacheForItem(input.organizationId, input.itemId);
      }
    },
    listAdminAttention: (organizationId) => listConnectorNeedsYouForAdmins(deps.db, organizationId),
  };
};
