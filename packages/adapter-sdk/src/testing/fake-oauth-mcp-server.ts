import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { z } from "zod";

// Milestone 16 (F-174, ADR 0079): configurable loopback HTTP fake implementing MCP 2025-11-25 /
// 2026-07-28 OAuth 2.1 (RFC 9728 PRM, RFC 8414 §3.1 + OIDC discovery, CIMD, DCR, PKCE S256,
// RFC 8707 resource, RFC 9207 iss, 1-step rotating refresh tokens with replay revocation,
// 403 insufficient_scope, RFC 7009 revocation, client_credentials, MCP 2026-07-28 headers,
// unauthenticated HTTP 200 tools/list toggle, and live tools/list mutation for rug-pull tests).

export type FakeMcpTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations?: Readonly<Record<string, unknown>>;
};

export type FakeOAuthDcrMode = "allow" | "refuse-400" | "refuse-403" | "disabled";
export type FakeOAuthPrmMode = "both" | "path-inserted" | "root";
export type FakeOAuthAsDiscoveryMode = "rfc8414" | "oidc-inserted" | "oidc-appended";

export type FakeOAuthPreregisteredClient = {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUris?: readonly string[];
  readonly allowClientCredentials?: boolean;
};

export type FakeOAuthMcpRequestRecord = {
  readonly method: string;
  readonly pathname: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
};

export type FakeOAuthMcpCallRecord = {
  readonly rpcMethod: string;
  readonly toolName: string | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly mcpMethodHeader: string | null;
  readonly mcpNameHeader: string | null;
  readonly mcpParamHeaders: Readonly<Record<string, string>>;
  readonly authorized: boolean;
  readonly status: number;
};

export type FakeOAuthDcrRecord = {
  readonly clientId: string;
  readonly applicationType: string | null;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: string;
};

export type FakeOAuthTokenRequestRecord = {
  readonly grantType: string;
  readonly clientId: string | null;
  readonly resource: string | null;
  readonly status: number;
  readonly error: string | null;
};

export type FakeOAuthRevocationRecord = {
  readonly tokenTypeHint: string | null;
  readonly matchedGrantId: string | null;
};

export type FakeOAuthToolCallContext = {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly scopes: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
};

export type FakeOAuthMcpOptions = {
  /** Path for the Streamable HTTP MCP endpoint. Default: `"/mcp"`. */
  readonly mcpPath?: string;
  /** Optional issuer path suffix for RFC 8414 §3.1 path insertion (e.g. `"/tenant/v1"`). Default: `""`. */
  readonly issuerPath?: string;
  /** Optional override for the `issuer` string advertised in AS metadata (to test mismatch rejection). */
  readonly advertisedIssuer?: string;
  /** Which PRM well-known URLs respond 200. Default: `"both"`. */
  readonly prmMode?: FakeOAuthPrmMode;
  /** Which AS metadata discovery endpoints respond 200. Default: `["rfc8414", "oidc-inserted", "oidc-appended"]`. */
  readonly asDiscoveryModes?: readonly FakeOAuthAsDiscoveryMode[];
  /** PKCE methods advertised in AS metadata. Default: `["S256"]`. */
  readonly codeChallengeMethodsSupported?: readonly string[];
  /** Whether AS advertises `client_id_metadata_document_supported: true` and accepts HTTPS URL client IDs. Default: `true`. */
  readonly cimdSupported?: boolean;
  /** Optional allowlist of HTTPS CIMD client_id URLs (when omitted, any valid https:// URL is accepted when `cimdSupported` is true). */
  readonly allowedCimdClientIds?: readonly string[];
  /** Dynamic Client Registration behavior. Default: `"allow"`. */
  readonly dcrMode?: FakeOAuthDcrMode;
  /** Pre-registered clients (for pre-registered OAuth or `client_credentials`). */
  readonly preregisteredClients?: readonly FakeOAuthPreregisteredClient[];
  /** Static bearer tokens accepted directly on the MCP endpoint (without OAuth). */
  readonly staticBearerTokens?: readonly string[];
  /** Scopes advertised in PRM and AS metadata. Default: `["mcp:read", "mcp:write", "offline_access"]`. */
  readonly scopesSupported?: readonly string[];
  /** Whether RFC 9207 `iss` in the authorize redirect is deliberately mismatched. Default: `false`. */
  readonly issMismatch?: boolean;
  /** Whether to omit RFC 9207 `iss` from authorize redirects. Default: `false`. */
  readonly omitIss?: boolean;
  /** Whether RFC 8707 `resource` is strictly required on authorize and token requests. Default: `true`. */
  readonly requireResource?: boolean;
  /** Whether refresh tokens rotate on every refresh and revoke the entire grant on retired-token replay. Default: `true`. */
  readonly rotatingRefreshTokens?: boolean;
  /** Whether RFC 7009 revocation endpoint is advertised and enabled. Default: `true`. */
  readonly revocationSupported?: boolean;
  /** Whether `grant_type=client_credentials` is accepted. Default: `true`. */
  readonly clientCredentialsEnabled?: boolean;
  /** Access token lifetime in seconds. Default: `3600`. */
  readonly accessTokenTtlSeconds?: number;
  /** Extra top-level JSON fields added to initial `authorization_code` token responses (e.g. Notion `workspace_name`, `bot_id`). */
  readonly extraTokenResponseFields?: Readonly<Record<string, unknown>>;
  /** When true, unauthenticated `initialize` and `tools/list` return HTTP 200 (like Google `*mcp.googleapis.com`). Default: `false`. */
  readonly unauthenticatedToolsList200?: boolean;
  /** When true, MCP POST requests without `Mcp-Method` (or `Mcp-Name` on `tools/call`) return HTTP 400. Default: `false`. */
  readonly require2026Headers?: boolean;
  /** Initial tools exposed by `tools/list`. */
  readonly initialTools?: readonly FakeMcpTool[];
  /** Per-tool required scope map; missing scope triggers `403 insufficient_scope`. */
  readonly requiredScopeByTool?: Readonly<Record<string, string>>;
  /** Optional custom handler for `tools/call`. */
  readonly onToolCall?: (context: FakeOAuthToolCallContext) => unknown;
};

export type FakeOAuthMcpServer = {
  readonly origin: string;
  readonly mcpUrl: string;
  readonly issuer: string;
  readonly resource: string;
  readonly prmUrl: string;
  readonly requests: readonly FakeOAuthMcpRequestRecord[];
  readonly mcpCalls: readonly FakeOAuthMcpCallRecord[];
  readonly dcrRegistrations: readonly FakeOAuthDcrRecord[];
  readonly tokenRequests: readonly FakeOAuthTokenRequestRecord[];
  readonly revokedTokens: readonly FakeOAuthRevocationRecord[];
  readonly getRetiredReplayCount: () => number;
  readonly setTools: (tools: readonly FakeMcpTool[]) => void;
  readonly setIssMismatch: (mismatch: boolean) => void;
  readonly setUnauthenticatedToolsList200: (allow: boolean) => void;
  readonly setDcrMode: (mode: FakeOAuthDcrMode) => void;
  readonly setRequiredScopeForTool: (toolName: string, scope: string | null) => void;
  readonly expireAccessTokens: () => void;
  readonly revokeAllGrants: () => void;
  readonly issueTestGrant: (options?: { readonly scopes?: readonly string[]; readonly ttlSeconds?: number }) => {
    readonly grantId: string;
    readonly accessToken: string;
    readonly refreshToken: string;
  };
  readonly close: () => Promise<void>;
};

type ClientRecord = {
  readonly clientId: string;
  readonly clientSecret: string | null;
  readonly redirectUris: readonly string[];
  readonly allowClientCredentials: boolean;
  readonly kind: "preregistered" | "dcr" | "cimd";
};

type AuthCodeRecord = {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string | null;
  readonly scope: string;
  used: boolean;
};

type GrantRecord = {
  readonly grantId: string;
  readonly clientId: string;
  readonly resource: string | null;
  readonly scopes: readonly string[];
  accessToken: string;
  refreshToken: string | null;
  readonly retiredRefreshTokens: Set<string>;
  expiresAt: number;
  revoked: boolean;
};

const rpcRequestSchema = z.looseObject({
  jsonrpc: z.string().optional(),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z
    .looseObject({
      name: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
      protocolVersion: z.string().optional(),
    })
    .optional(),
});

const dcrBodySchema = z.looseObject({
  redirect_uris: z.array(z.string().min(1)).min(1),
  application_type: z.string().optional(),
  token_endpoint_auth_method: z.string().optional(),
  client_name: z.string().optional(),
});

const DEFAULT_TOOLS: readonly FakeMcpTool[] = [
  {
    name: "ping",
    description: "Check connectivity to the fake MCP server.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk), "utf8"));
  }
  return Buffer.concat(chunks).toString("utf8");
};

const sendJson = (response: ServerResponse, status: number, body: unknown, extraHeaders: Readonly<Record<string, string>> = {}): void => {
  response.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  response.end(JSON.stringify(body));
};

const normalizeHeaders = (raw: IncomingMessage["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
};

const computeS256Challenge = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");

const randomToken = (prefix: string): string => `${prefix}_${randomBytes(18).toString("base64url")}`;

const isLoopbackRedirectUri = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return true; // Native custom URI scheme
    }
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
  } catch {
    return false;
  }
};

const isValidCimdClientId = (clientId: string, allowlist: readonly string[] | undefined): boolean => {
  if (allowlist !== undefined) {
    return allowlist.includes(clientId);
  }
  try {
    const parsed = new URL(clientId);
    return parsed.protocol === "https:" && parsed.pathname.length > 1;
  } catch {
    return false;
  }
};

const extractClientAuth = (
  headers: Readonly<Record<string, string>>,
  form: URLSearchParams,
): { readonly clientId: string | null; readonly clientSecret: string | null } => {
  const auth = headers["authorization"];
  if (auth?.toLowerCase().startsWith("basic ") === true) {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon >= 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, colon)),
        clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
      };
    }
  }
  return {
    clientId: form.get("client_id"),
    clientSecret: form.get("client_secret"),
  };
};

const listenOnLoopback = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const closeServer = (server: Server): Promise<void> =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      resolve();
    });
  });

/**
 * Starts a configurable loopback HTTP OAuth 2.1 + Streamable HTTP MCP test server (ADR 0079).
 */
export const startFakeOAuthMcpServer = async (options: FakeOAuthMcpOptions = {}): Promise<FakeOAuthMcpServer> => {
  const mcpPath = options.mcpPath ?? "/mcp";
  const issuerPath = (options.issuerPath ?? "").replace(/\/+$/, "");
  const prmMode: FakeOAuthPrmMode = options.prmMode ?? "both";
  const asDiscoveryModes = new Set<FakeOAuthAsDiscoveryMode>(options.asDiscoveryModes ?? ["rfc8414", "oidc-inserted", "oidc-appended"]);
  const codeChallengeMethodsSupported = options.codeChallengeMethodsSupported ?? ["S256"];
  const cimdSupported = options.cimdSupported ?? true;
  const scopesSupported = options.scopesSupported ?? ["mcp:read", "mcp:write", "offline_access"];
  const omitIss = options.omitIss ?? false;
  const requireResource = options.requireResource ?? true;
  const rotatingRefreshTokens = options.rotatingRefreshTokens ?? true;
  const revocationSupported = options.revocationSupported ?? true;
  const clientCredentialsEnabled = options.clientCredentialsEnabled ?? true;
  const accessTokenTtlSeconds = options.accessTokenTtlSeconds ?? 3600;
  const require2026Headers = options.require2026Headers ?? false;
  const staticBearerTokens = new Set<string>(options.staticBearerTokens ?? []);

  let dcrMode: FakeOAuthDcrMode = options.dcrMode ?? "allow";
  let issMismatch = options.issMismatch ?? false;
  let unauthenticatedToolsList200 = options.unauthenticatedToolsList200 ?? false;
  let tools: readonly FakeMcpTool[] = options.initialTools ?? DEFAULT_TOOLS;
  const requiredScopeByTool = new Map<string, string>(Object.entries(options.requiredScopeByTool ?? {}));

  const clients = new Map<string, ClientRecord>();
  for (const pre of options.preregisteredClients ?? []) {
    clients.set(pre.clientId, {
      clientId: pre.clientId,
      clientSecret: pre.clientSecret ?? null,
      redirectUris: pre.redirectUris ?? [],
      allowClientCredentials: pre.allowClientCredentials ?? true,
      kind: "preregistered",
    });
  }

  const authCodes = new Map<string, AuthCodeRecord>();
  const grants = new Map<string, GrantRecord>();

  const requests: FakeOAuthMcpRequestRecord[] = [];
  const mcpCalls: FakeOAuthMcpCallRecord[] = [];
  const dcrRegistrations: FakeOAuthDcrRecord[] = [];
  const tokenRequests: FakeOAuthTokenRequestRecord[] = [];
  const revokedTokens: FakeOAuthRevocationRecord[] = [];
  let retiredReplayCount = 0;

  let origin = "";
  let issuer = "";
  let resource = "";
  let prmUrl = "";

  const resolveClient = (clientId: string): ClientRecord | null => {
    const existing = clients.get(clientId);
    if (existing !== undefined) {
      return existing;
    }
    if (cimdSupported && isValidCimdClientId(clientId, options.allowedCimdClientIds)) {
      return {
        clientId,
        clientSecret: null,
        redirectUris: [],
        allowClientCredentials: false,
        kind: "cimd",
      };
    }
    return null;
  };

  const findGrantByAccessToken = (token: string): GrantRecord | null => {
    for (const grant of grants.values()) {
      if (grant.accessToken === token) {
        return grant;
      }
    }
    return null;
  };

  const findGrantByRefreshToken = (token: string): { readonly grant: GrantRecord; readonly retired: boolean } | null => {
    for (const grant of grants.values()) {
      if (grant.refreshToken === token) {
        return { grant, retired: false };
      }
      if (grant.retiredRefreshTokens.has(token)) {
        return { grant, retired: true };
      }
    }
    return null;
  };

  const asMetadataBody = (): Record<string, unknown> => {
    const effectiveIssuer = options.advertisedIssuer ?? issuer;
    const base: Record<string, unknown> = {
      issuer: effectiveIssuer,
      authorization_endpoint: `${origin}${issuerPath}/authorize`,
      token_endpoint: `${origin}${issuerPath}/token`,
      response_types_supported: ["code"],
      grant_types_supported: clientCredentialsEnabled ? ["authorization_code", "refresh_token", "client_credentials"] : ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: [...codeChallengeMethodsSupported],
      scopes_supported: [...scopesSupported],
      client_id_metadata_document_supported: cimdSupported,
      authorization_response_iss_parameter_supported: !omitIss,
    };
    if (dcrMode !== "disabled") {
      base["registration_endpoint"] = `${origin}${issuerPath}/register`;
    }
    if (revocationSupported) {
      base["revocation_endpoint"] = `${origin}${issuerPath}/revoke`;
    }
    return base;
  };

  const isAsMetadataPath = (pathname: string): boolean => {
    if (issuerPath === "") {
      if (pathname === "/.well-known/oauth-authorization-server" && asDiscoveryModes.has("rfc8414")) {
        return true;
      }
      if (pathname === "/.well-known/openid-configuration" && (asDiscoveryModes.has("oidc-inserted") || asDiscoveryModes.has("oidc-appended"))) {
        return true;
      }
      return false;
    }
    if (pathname === `/.well-known/oauth-authorization-server${issuerPath}` && asDiscoveryModes.has("rfc8414")) {
      return true;
    }
    if (pathname === `/.well-known/openid-configuration${issuerPath}` && asDiscoveryModes.has("oidc-inserted")) {
      return true;
    }
    if (pathname === `${issuerPath}/.well-known/openid-configuration` && asDiscoveryModes.has("oidc-appended")) {
      return true;
    }
    return false;
  };

  const isPrmPath = (pathname: string): boolean => {
    const inserted = `/.well-known/oauth-protected-resource${mcpPath}`;
    const root = "/.well-known/oauth-protected-resource";
    if (pathname === inserted && (prmMode === "both" || prmMode === "path-inserted")) {
      return true;
    }
    if (pathname === root && (prmMode === "both" || prmMode === "root")) {
      return true;
    }
    return false;
  };

  const handleRegister = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const raw = await readBody(request);
    if (dcrMode === "disabled") {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (dcrMode === "refuse-400") {
      sendJson(response, 400, { error: "invalid_redirect_uri", error_description: "Dynamic client registration refused" });
      return;
    }
    if (dcrMode === "refuse-403") {
      sendJson(response, 403, { error: "access_denied", error_description: "Dynamic client registration forbidden" });
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      sendJson(response, 400, { error: "invalid_client_metadata", error_description: "Invalid JSON body" });
      return;
    }
    const parsed = dcrBodySchema.safeParse(json);
    if (!parsed.success) {
      sendJson(response, 400, { error: "invalid_client_metadata", error_description: "Missing redirect_uris" });
      return;
    }
    const appType = parsed.data.application_type ?? null;
    if (appType !== null && appType !== "native" && appType !== "web") {
      sendJson(response, 400, { error: "invalid_client_metadata", error_description: "Invalid application_type" });
      return;
    }
    if (appType === "native" && !parsed.data.redirect_uris.every(isLoopbackRedirectUri)) {
      sendJson(response, 400, { error: "invalid_redirect_uri", error_description: "native clients must use loopback or custom-scheme redirect URIs" });
      return;
    }
    for (const uri of parsed.data.redirect_uris) {
      try {
        new URL(uri);
      } catch {
        sendJson(response, 400, { error: "invalid_redirect_uri", error_description: "Malformed redirect URI" });
        return;
      }
    }
    const authMethod = parsed.data.token_endpoint_auth_method ?? "none";
    const clientId = randomToken("dcr_client");
    const clientSecret = authMethod === "none" ? null : randomToken("dcr_secret");
    clients.set(clientId, {
      clientId,
      clientSecret,
      redirectUris: parsed.data.redirect_uris,
      allowClientCredentials: clientSecret !== null,
      kind: "dcr",
    });
    dcrRegistrations.push({
      clientId,
      applicationType: appType,
      redirectUris: parsed.data.redirect_uris,
      tokenEndpointAuthMethod: authMethod,
    });
    sendJson(response, 201, {
      client_id: clientId,
      ...(clientSecret === null ? {} : { client_secret: clientSecret }),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris: parsed.data.redirect_uris,
      ...(appType === null ? {} : { application_type: appType }),
      token_endpoint_auth_method: authMethod,
    });
  };

  const handleAuthorize = (url: URL, response: ServerResponse): void => {
    const responseType = url.searchParams.get("response_type");
    const clientId = url.searchParams.get("client_id");
    const redirectUri = url.searchParams.get("redirect_uri");
    const codeChallenge = url.searchParams.get("code_challenge");
    const codeChallengeMethod = url.searchParams.get("code_challenge_method");
    const state = url.searchParams.get("state");
    const requestedResource = url.searchParams.get("resource");
    const scope = url.searchParams.get("scope") ?? scopesSupported.join(" ");

    if (responseType !== "code" || clientId === null || redirectUri === null || state === null) {
      sendJson(response, 400, { error: "invalid_request", error_description: "Missing required authorize parameters" });
      return;
    }
    if (codeChallenge === null || codeChallengeMethod !== "S256") {
      sendJson(response, 400, { error: "invalid_request", error_description: "PKCE S256 is required" });
      return;
    }
    if (requireResource && requestedResource !== resource) {
      sendJson(response, 400, { error: "invalid_target", error_description: "RFC 8707 resource parameter missing or mismatched" });
      return;
    }
    const client = resolveClient(clientId);
    if (client === null) {
      sendJson(response, 400, { error: "invalid_client", error_description: "Unknown client_id" });
      return;
    }
    if (client.redirectUris.length > 0 && !client.redirectUris.includes(redirectUri)) {
      sendJson(response, 400, { error: "invalid_redirect_uri", error_description: "Redirect URI not registered for client" });
      return;
    }
    const code = randomToken("authcode");
    authCodes.set(code, {
      code,
      clientId,
      redirectUri,
      codeChallenge,
      resource: requestedResource,
      scope,
      used: false,
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", state);
    if (!omitIss) {
      callback.searchParams.set("iss", issMismatch ? `${issuer}/mismatched` : options.advertisedIssuer ?? issuer);
    }
    response.writeHead(302, { location: callback.toString() });
    response.end();
  };

  const handleToken = async (request: IncomingMessage, headers: Readonly<Record<string, string>>, response: ServerResponse): Promise<void> => {
    const raw = await readBody(request);
    const form = new URLSearchParams(raw);
    const grantType = form.get("grant_type") ?? "";
    const auth = extractClientAuth(headers, form);
    const requestedResource = form.get("resource");

    const fail = (status: number, error: string, description: string): void => {
      tokenRequests.push({ grantType, clientId: auth.clientId, resource: requestedResource, status, error });
      sendJson(response, status, { error, error_description: description });
    };

    if (grantType === "authorization_code") {
      const code = form.get("code");
      const redirectUri = form.get("redirect_uri");
      const codeVerifier = form.get("code_verifier");
      if (code === null || redirectUri === null || codeVerifier === null || auth.clientId === null) {
        fail(400, "invalid_request", "Missing code, redirect_uri, code_verifier, or client_id");
        return;
      }
      const record = authCodes.get(code);
      if (record === undefined || record.used) {
        fail(400, "invalid_grant", "Authorization code unknown or already used");
        return;
      }
      record.used = true;
      if (record.clientId !== auth.clientId || record.redirectUri !== redirectUri) {
        fail(400, "invalid_grant", "Client or redirect_uri mismatch");
        return;
      }
      const client = resolveClient(auth.clientId);
      if (client === null || (client.clientSecret !== null && client.clientSecret !== auth.clientSecret)) {
        fail(401, "invalid_client", "Invalid client credentials");
        return;
      }
      if (computeS256Challenge(codeVerifier) !== record.codeChallenge) {
        fail(400, "invalid_grant", "PKCE S256 verification failed");
        return;
      }
      if (requireResource && requestedResource !== resource) {
        fail(400, "invalid_target", "RFC 8707 resource parameter missing or mismatched");
        return;
      }
      if (record.resource !== null && requestedResource !== null && record.resource !== requestedResource) {
        fail(400, "invalid_target", "Resource does not match authorize request");
        return;
      }
      const grantId = randomToken("grant");
      const accessToken = randomToken("at");
      const refreshToken = randomToken("rt");
      const scopes = record.scope.split(/\s+/).filter((entry) => entry.length > 0);
      grants.set(grantId, {
        grantId,
        clientId: auth.clientId,
        resource: requestedResource ?? record.resource,
        scopes,
        accessToken,
        refreshToken,
        retiredRefreshTokens: new Set<string>(),
        expiresAt: Date.now() + accessTokenTtlSeconds * 1000,
        revoked: false,
      });
      tokenRequests.push({ grantType, clientId: auth.clientId, resource: requestedResource, status: 200, error: null });
      sendJson(response, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: accessTokenTtlSeconds,
        refresh_token: refreshToken,
        scope: scopes.join(" "),
        ...(options.extraTokenResponseFields ?? {}),
      });
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token");
      if (refreshToken === null) {
        fail(400, "invalid_request", "Missing refresh_token");
        return;
      }
      const found = findGrantByRefreshToken(refreshToken);
      if (found === null) {
        fail(400, "invalid_grant", "Unknown refresh_token");
        return;
      }
      if (found.retired) {
        retiredReplayCount += 1;
        found.grant.revoked = true;
        fail(400, "invalid_grant", "Retired refresh token replayed; entire grant revoked");
        return;
      }
      if (found.grant.revoked) {
        fail(400, "invalid_grant", "Grant has been revoked");
        return;
      }
      if (auth.clientId !== null && auth.clientId !== found.grant.clientId) {
        fail(401, "invalid_client", "Client mismatch on refresh");
        return;
      }
      const client = resolveClient(found.grant.clientId);
      if (client !== null && client.clientSecret !== null && client.clientSecret !== auth.clientSecret) {
        fail(401, "invalid_client", "Invalid client_secret on refresh");
        return;
      }
      if (requestedResource !== null && found.grant.resource !== null && requestedResource !== found.grant.resource) {
        fail(400, "invalid_target", "Resource mismatch on refresh");
        return;
      }
      const nextAccess = randomToken("at");
      let nextRefresh = found.grant.refreshToken;
      if (rotatingRefreshTokens && found.grant.refreshToken !== null) {
        found.grant.retiredRefreshTokens.add(found.grant.refreshToken);
        nextRefresh = randomToken("rt");
        found.grant.refreshToken = nextRefresh;
      }
      found.grant.accessToken = nextAccess;
      found.grant.expiresAt = Date.now() + accessTokenTtlSeconds * 1000;
      tokenRequests.push({ grantType, clientId: auth.clientId ?? found.grant.clientId, resource: requestedResource, status: 200, error: null });
      sendJson(response, 200, {
        access_token: nextAccess,
        token_type: "Bearer",
        expires_in: accessTokenTtlSeconds,
        ...(nextRefresh === null ? {} : { refresh_token: nextRefresh }),
        scope: found.grant.scopes.join(" "),
      });
      return;
    }

    if (grantType === "client_credentials") {
      if (!clientCredentialsEnabled) {
        fail(400, "unsupported_grant_type", "client_credentials is disabled");
        return;
      }
      if (auth.clientId === null || auth.clientSecret === null) {
        fail(401, "invalid_client", "Client credentials required");
        return;
      }
      const client = resolveClient(auth.clientId);
      if (client === null || !client.allowClientCredentials || client.clientSecret !== auth.clientSecret) {
        fail(401, "invalid_client", "Invalid client credentials");
        return;
      }
      if (requireResource && requestedResource !== null && requestedResource !== resource) {
        fail(400, "invalid_target", "RFC 8707 resource mismatch");
        return;
      }
      const requestedScopes = (form.get("scope") ?? scopesSupported.join(" ")).split(/\s+/).filter((entry) => entry.length > 0);
      const grantId = randomToken("cc_grant");
      const accessToken = randomToken("at_cc");
      grants.set(grantId, {
        grantId,
        clientId: client.clientId,
        resource: requestedResource ?? resource,
        scopes: requestedScopes,
        accessToken,
        refreshToken: null,
        retiredRefreshTokens: new Set<string>(),
        expiresAt: Date.now() + accessTokenTtlSeconds * 1000,
        revoked: false,
      });
      tokenRequests.push({ grantType, clientId: client.clientId, resource: requestedResource, status: 200, error: null });
      sendJson(response, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: accessTokenTtlSeconds,
        scope: requestedScopes.join(" "),
      });
      return;
    }

    fail(400, "unsupported_grant_type", `Unsupported grant_type: ${grantType}`);
  };

  const handleRevoke = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!revocationSupported) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    const form = new URLSearchParams(await readBody(request));
    const token = form.get("token");
    const tokenTypeHint = form.get("token_type_hint");
    let matchedGrantId: string | null = null;
    if (token !== null) {
      const byAccess = findGrantByAccessToken(token);
      if (byAccess !== null) {
        byAccess.revoked = true;
        matchedGrantId = byAccess.grantId;
      } else {
        const byRefresh = findGrantByRefreshToken(token);
        if (byRefresh !== null) {
          byRefresh.grant.revoked = true;
          matchedGrantId = byRefresh.grant.grantId;
        }
      }
    }
    revokedTokens.push({ tokenTypeHint, matchedGrantId });
    sendJson(response, 200, {});
  };

  const handleMcpPost = async (request: IncomingMessage, headers: Readonly<Record<string, string>>, response: ServerResponse): Promise<void> => {
    const raw = await readBody(request);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      sendJson(response, 400, { error: "invalid_json" });
      return;
    }
    const parsed = rpcRequestSchema.safeParse(json);
    if (!parsed.success) {
      sendJson(response, 400, { error: "invalid_rpc" });
      return;
    }

    const rpcMethod = parsed.data.method;
    const toolName = rpcMethod === "tools/call" ? (parsed.data.params?.name ?? null) : null;
    const mcpMethodHeader = headers["mcp-method"] ?? null;
    const mcpNameHeader = headers["mcp-name"] ?? null;
    const mcpParamHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (key.startsWith("mcp-param-")) {
        mcpParamHeaders[key] = value;
      }
    }

    const recordCall = (authorized: boolean, status: number): void => {
      mcpCalls.push({
        rpcMethod,
        toolName,
        headers,
        mcpMethodHeader,
        mcpNameHeader,
        mcpParamHeaders,
        authorized,
        status,
      });
    };

    if (require2026Headers && (mcpMethodHeader === null || (rpcMethod === "tools/call" && mcpNameHeader === null))) {
      recordCall(false, 400);
      sendJson(response, 400, { error: "missing_mcp_2026_headers" });
      return;
    }

    const allowUnauthenticated = unauthenticatedToolsList200 && (rpcMethod === "initialize" || rpcMethod === "tools/list");
    const authHeader = headers["authorization"];
    const bearer = authHeader?.toLowerCase().startsWith("bearer ") === true ? authHeader.slice(7).trim() : null;

    let grant: GrantRecord | null = null;
    let isStatic = false;
    if (bearer !== null) {
      if (staticBearerTokens.has(bearer)) {
        isStatic = true;
      } else {
        const candidate = findGrantByAccessToken(bearer);
        if (candidate !== null && !candidate.revoked && candidate.expiresAt > Date.now()) {
          grant = candidate;
        }
      }
    }

    const authorized = isStatic || grant !== null;
    if (!authorized && !allowUnauthenticated) {
      recordCall(false, 401);
      sendJson(
        response,
        401,
        { error: "invalid_token", error_description: "Access token missing, expired, or revoked" },
        { "www-authenticate": `Bearer realm="mcp", error="invalid_token", resource_metadata="${prmUrl}"` },
      );
      return;
    }

    if (parsed.data.id === undefined) {
      recordCall(authorized, 202);
      response.writeHead(202).end();
      return;
    }

    if (rpcMethod === "initialize") {
      recordCall(authorized, 200);
      sendJson(
        response,
        200,
        {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: {
            protocolVersion: parsed.data.params?.protocolVersion ?? "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-oauth-mcp", version: "1.0.0" },
          },
        },
        { "mcp-session-id": "fake-oauth-mcp-session" },
      );
      return;
    }

    if (rpcMethod === "tools/list") {
      recordCall(authorized, 200);
      sendJson(response, 200, {
        jsonrpc: "2.0",
        id: parsed.data.id,
        result: { tools: [...tools] },
      });
      return;
    }

    if (rpcMethod === "tools/call") {
      const calledName = toolName ?? "";
      const grantedScopes = isStatic ? scopesSupported : (grant?.scopes ?? []);
      const neededScope = requiredScopeByTool.get(calledName);
      if (neededScope !== undefined && !grantedScopes.includes(neededScope)) {
        recordCall(true, 403);
        sendJson(
          response,
          403,
          { error: "insufficient_scope", scope: neededScope },
          { "www-authenticate": `Bearer realm="mcp", error="insufficient_scope", scope="${neededScope}", resource_metadata="${prmUrl}"` },
        );
        return;
      }
      recordCall(true, 200);
      const result =
        options.onToolCall !== undefined
          ? options.onToolCall({
              name: calledName,
              arguments: parsed.data.params?.arguments ?? {},
              scopes: grantedScopes,
              headers,
            })
          : { content: [{ type: "text", text: `ok:${calledName}` }] };
      sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result });
      return;
    }

    recordCall(authorized, 200);
    sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result: {} });
  };

  const server = createServer((request, response) => {
    void (async () => {
      const method = request.method ?? "GET";
      const parsedUrl = new URL(request.url ?? "/", origin || "http://127.0.0.1");
      const pathname = parsedUrl.pathname;
      const headers = normalizeHeaders(request.headers);
      const query: Record<string, string> = {};
      for (const [key, value] of parsedUrl.searchParams.entries()) {
        query[key] = value;
      }
      requests.push({ method, pathname, query, headers });

      if (method === "GET" && isPrmPath(pathname)) {
        sendJson(response, 200, {
          resource,
          authorization_servers: [issuer],
          scopes_supported: [...scopesSupported],
          bearer_methods_supported: ["header"],
        });
        return;
      }
      if (method === "GET" && isAsMetadataPath(pathname)) {
        sendJson(response, 200, asMetadataBody());
        return;
      }
      if (method === "POST" && pathname === `${issuerPath}/register`) {
        await handleRegister(request, response);
        return;
      }
      if (method === "GET" && pathname === `${issuerPath}/authorize`) {
        handleAuthorize(parsedUrl, response);
        return;
      }
      if (method === "POST" && pathname === `${issuerPath}/token`) {
        await handleToken(request, headers, response);
        return;
      }
      if (method === "POST" && pathname === `${issuerPath}/revoke`) {
        await handleRevoke(request, response);
        return;
      }
      if (pathname === mcpPath) {
        if (method === "POST") {
          await handleMcpPost(request, headers, response);
          return;
        }
        response.writeHead(405).end();
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    })();
  });

  const port = await listenOnLoopback(server);
  origin = `http://127.0.0.1:${String(port)}`;
  issuer = `${origin}${issuerPath}`;
  resource = `${origin}${mcpPath}`;
  prmUrl = prmMode === "root" ? `${origin}/.well-known/oauth-protected-resource` : `${origin}/.well-known/oauth-protected-resource${mcpPath}`;

  return {
    origin,
    mcpUrl: resource,
    issuer,
    resource,
    prmUrl,
    requests,
    mcpCalls,
    dcrRegistrations,
    tokenRequests,
    revokedTokens,
    getRetiredReplayCount: () => retiredReplayCount,
    setTools: (nextTools) => {
      tools = nextTools;
    },
    setIssMismatch: (mismatch) => {
      issMismatch = mismatch;
    },
    setUnauthenticatedToolsList200: (allow) => {
      unauthenticatedToolsList200 = allow;
    },
    setDcrMode: (mode) => {
      dcrMode = mode;
    },
    setRequiredScopeForTool: (toolName, scope) => {
      if (scope === null) {
        requiredScopeByTool.delete(toolName);
      } else {
        requiredScopeByTool.set(toolName, scope);
      }
    },
    expireAccessTokens: () => {
      for (const grant of grants.values()) {
        grant.expiresAt = Date.now() - 1000;
      }
    },
    revokeAllGrants: () => {
      for (const grant of grants.values()) {
        grant.revoked = true;
      }
    },
    issueTestGrant: (grantOptions = {}) => {
      const grantId = randomToken("grant");
      const accessToken = randomToken("at");
      const refreshToken = randomToken("rt");
      const ttl = grantOptions.ttlSeconds ?? accessTokenTtlSeconds;
      grants.set(grantId, {
        grantId,
        clientId: options.preregisteredClients?.[0]?.clientId ?? "test-client",
        resource,
        scopes: grantOptions.scopes ?? scopesSupported,
        accessToken,
        refreshToken,
        retiredRefreshTokens: new Set<string>(),
        expiresAt: Date.now() + ttl * 1000,
        revoked: false,
      });
      return { grantId, accessToken, refreshToken };
    },
    close: () => closeServer(server),
  };
};
