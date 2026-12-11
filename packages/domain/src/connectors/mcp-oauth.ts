import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";

import { isPrivateAddress } from "@ostra/adapter-sdk";
import { z } from "zod";

import { callOut, jsonOf } from "../library/outbound.ts";
import type { OutboundDeps, OutboundFailure } from "../library/outbound.ts";

// Milestone 16 (F-174, ADR 0079, ticket 03): pure, strictly typed MCP 2025-11-25 / 2026-07-28
// OAuth 2.1 protocol client using only `fetch` (via `outbound.ts` SSRF guards), `node:crypto`, and
// Zod (loose schemas for external vendor payloads, strict for ostra's). Zero tokens, client
// secrets, authorization codes, or PKCE verifiers ever enter logs or error messages.

export const MCP_OAUTH_DEFAULT_DEADLINE_MS = 10_000;
export const MCP_OAUTH_MAX_BODY_BYTES = 1024 * 1024;
export const MCP_CIMD_PATH = "/api/oauth/mcp-client.json";
export const MCP_OAUTH_CALLBACK_PATH = "/api/oauth/mcp/callback";

const OAUTH_ERROR_CODE_PATTERN = /^[a-z0-9_-]{1,64}$/i;
const SECRET_FIELD_KEYS = new Set(["access_token", "refresh_token", "id_token", "client_secret", "token"]);

export const protectedResourceMetadataSchema = z.looseObject({
  resource: z.string().min(1),
  authorization_servers: z.array(z.string().min(1)).min(1),
  scopes_supported: z.array(z.string().min(1)).optional(),
  bearer_methods_supported: z.array(z.string().min(1)).optional(),
});

export type ProtectedResourceMetadata = z.infer<typeof protectedResourceMetadataSchema>;

export const authorizationServerMetadataSchema = z.looseObject({
  issuer: z.string().min(1),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url().optional(),
  revocation_endpoint: z.url().optional(),
  response_types_supported: z.array(z.string()).optional(),
  grant_types_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  scopes_supported: z.array(z.string()).optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});

export type AuthorizationServerMetadata = z.infer<typeof authorizationServerMetadataSchema>;

const dcrResponseSchema = z.looseObject({
  client_id: z.string().min(1),
  client_secret: z.string().min(1).optional(),
  token_endpoint_auth_method: z.string().min(1).optional(),
  application_type: z.string().min(1).optional(),
});

const oauthTokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

const oauthErrorResponseSchema = z.looseObject({
  error: z.string().min(1),
});

export type CimdDocument = {
  readonly client_id: string;
  readonly client_name: string;
  readonly client_uri: string;
  readonly redirect_uris: readonly string[];
  readonly grant_types: readonly ["authorization_code", "refresh_token"];
  readonly response_types: readonly ["code"];
  readonly token_endpoint_auth_method: "none";
};

export type ParsedWwwAuthenticate = {
  readonly scheme: string;
  readonly params: Readonly<Record<string, string>>;
  readonly resourceMetadataUrl: string | null;
  readonly error: string | null;
  readonly scope: readonly string[];
};

export type PrmDiscoveryResult =
  | {
      readonly ok: true;
      readonly metadata: ProtectedResourceMetadata;
      readonly metadataUrl: string;
      readonly wwwAuthenticateScopes: readonly string[];
    }
  | { readonly ok: false; readonly kind: "not-found" | "invalid" }
  | { readonly ok: false; readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type McpOAuthProbeResult =
  | {
      readonly kind: "oauth";
      readonly prm: ProtectedResourceMetadata;
      readonly metadataUrl: string;
      readonly challengeScopes: readonly string[];
      readonly unauthenticatedStatus: number;
    }
  | { readonly kind: "none"; readonly unauthenticatedStatus: number }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type AsDiscoveryResult =
  | { readonly ok: true; readonly metadata: AuthorizationServerMetadata; readonly metadataUrl: string }
  | { readonly ok: false; readonly kind: "not-found" | "invalid" | "issuer-mismatch" | "pkce-s256-unsupported" }
  | { readonly ok: false; readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type ClientRegistrationMode = "preregistered" | "cimd" | "dcr";
export type ClientApplicationType = "native" | "web";

export type SelectClientRegistrationInput = {
  readonly asMetadata: AuthorizationServerMetadata;
  readonly publicUrl: string;
  readonly redirectUri?: string;
  readonly preregistered?: { readonly clientId: string; readonly clientSecret?: string | null } | null;
  readonly existingDcr?: { readonly clientId: string; readonly clientSecret?: string | null } | null;
  readonly clientName?: string;
  readonly deadlineMs?: number;
};

export type ClientRegistrationSelection =
  | {
      readonly ok: true;
      readonly mode: ClientRegistrationMode;
      readonly clientId: string;
      readonly clientSecret: string | null;
      readonly applicationType: ClientApplicationType;
      readonly redirectUri: string;
      readonly newlyRegistered: boolean;
    }
  | {
      readonly ok: false;
      readonly kind: "manual-required";
      readonly reason: "dcr-refused" | "dcr-unavailable";
      readonly status: number | null;
      readonly callbackUrl: string;
      readonly issuer: string;
    }
  | { readonly ok: false; readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type PkcePair = {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
};

export type OAuthStatePair = {
  readonly state: string;
  readonly stateHash: string;
};

export type BuildAuthorizeUrlInput = {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string;
  readonly resource?: string | null;
  readonly scopes?: readonly string[];
  readonly googleOfflineConsent?: boolean;
};

export type ValidateOAuthCallbackInput = {
  readonly params: URLSearchParams | Readonly<Record<string, string | undefined>>;
  readonly expectedStateHash: string;
  readonly expectedIssuer: string;
  /** Default `true`: require `iss` per RFC 9207 / MCP 2025-11-25 unless the AS explicitly does not support it. */
  readonly issuerParamRequired?: boolean;
};

export type OAuthCallbackValidationResult =
  | { readonly ok: true; readonly code: string; readonly state: string; readonly issuer: string | null }
  | { readonly ok: false; readonly kind: "provider-error"; readonly errorCode: string }
  | { readonly ok: false; readonly kind: "missing-params" | "state-mismatch" | "issuer-missing" | "issuer-mismatch" };

export type OAuthTokenExchangeResult =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly tokenType: string;
      readonly expiresInSeconds: number | null;
      readonly expiresAtMs: number | null;
      readonly refreshToken: string | null;
      readonly scopes: readonly string[];
      readonly extraFields: Readonly<Record<string, unknown>>;
    }
  | {
      readonly ok: false;
      readonly kind: "oauth-error";
      readonly status: number;
      readonly errorCode: string;
      readonly isInvalidGrant: boolean;
    }
  | { readonly ok: false; readonly kind: "invalid-response"; readonly status: number }
  | { readonly ok: false; readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type ExchangeCodeInput = {
  readonly tokenEndpoint: string;
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly clientId: string;
  readonly clientSecret?: string | null;
  readonly resource?: string | null;
  readonly deadlineMs?: number;
  readonly nowMs?: number;
};

export type RefreshTokenInput = {
  readonly tokenEndpoint: string;
  readonly refreshToken: string;
  readonly clientId?: string | null;
  readonly clientSecret?: string | null;
  readonly resource?: string | null;
  readonly scopes?: readonly string[];
  readonly deadlineMs?: number;
  readonly nowMs?: number;
};

export type ClientCredentialsInput = {
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly resource?: string | null;
  readonly scopes?: readonly string[];
  readonly deadlineMs?: number;
  readonly nowMs?: number;
};

export type RevokeOAuthTokensInput = {
  readonly revocationEndpoint: string | null | undefined;
  readonly refreshToken?: string | null;
  readonly accessToken?: string | null;
  readonly clientId?: string | null;
  readonly clientSecret?: string | null;
  readonly deadlineMs?: number;
};

export type RevokeOAuthTokensResult = {
  readonly attempted: boolean;
  readonly refreshRevoked: boolean;
  readonly accessRevoked: boolean;
};

const sanitizeErrorCode = (raw: string | null | undefined): string => {
  if (raw === null || raw === undefined) {
    return "unknown_error";
  }
  const trimmed = raw.trim();
  return OAUTH_ERROR_CODE_PATTERN.test(trimmed) ? trimmed : "unknown_error";
};

const splitScopeString = (raw: string | null | undefined): readonly string[] => {
  if (raw === null || raw === undefined) {
    return [];
  }
  return raw
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
};

const isHttpUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

/** Canonical RFC 8707 MCP resource URI: strips fragment and semantically insignificant trailing slash. */
export const canonicalizeMcpResource = (mcpUrl: string): string => {
  const parsed = new URL(mcpUrl);
  parsed.hash = "";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}${parsed.search}`;
};

/** Whether a URL points at a loopback host (`localhost`, `127.0.0.1`, `[::1]`). */
export const isLoopbackOrigin = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
};

/**
 * Whether `publicUrl` is a public, non-loopback, non-private `https://` origin eligible to host
 * an MCP Client ID Metadata Document (Q402, ADR 0079).
 */
export const isPublicHttpsOrigin = (rawUrl: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return false;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (host === "" || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    return false;
  }
  const ipFamily = net.isIP(host);
  if (ipFamily !== 0) {
    return !isPrivateAddress(host);
  }
  // Public DNS names must contain a dot (reject single-label Docker/LAN hostnames).
  return host.includes(".");
};

/** Returns ostra's CIMD `client_id` URL when `publicUrl` is a public HTTPS origin, else `null`. */
export const cimdClientIdFor = (publicUrl: string): string | null => {
  if (!isPublicHttpsOrigin(publicUrl)) {
    return null;
  }
  return `${new URL(publicUrl).origin}${MCP_CIMD_PATH}`;
};

/** Returns ostra's OAuth callback URL for a given `OSTRA_PUBLIC_URL`. */
export const oauthCallbackUrlFor = (publicUrl: string): string => `${new URL(publicUrl).origin}${MCP_OAUTH_CALLBACK_PATH}`;

/** Builds the RFC/MCP CIMD JSON document served at `GET /api/oauth/mcp-client.json`, or `null` when unavailable. */
export const buildCimdDocument = (publicUrl: string, options: { readonly clientName?: string } = {}): CimdDocument | null => {
  const clientId = cimdClientIdFor(publicUrl);
  if (clientId === null) {
    return null;
  }
  const origin = new URL(publicUrl).origin;
  return {
    client_id: clientId,
    client_name: options.clientName ?? "Ostra",
    client_uri: origin,
    redirect_uris: [`${origin}${MCP_OAUTH_CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
};

/** Parses an HTTP `WWW-Authenticate` header (RFC 6750 / RFC 9728) into scheme and key-value parameters. */
export const parseWwwAuthenticate = (header: string | null | undefined): ParsedWwwAuthenticate | null => {
  if (header === null || header === undefined) {
    return null;
  }
  const trimmed = header.trim();
  if (trimmed === "") {
    return null;
  }
  const spaceIndex = trimmed.search(/\s/);
  if (spaceIndex < 0) {
    return {
      scheme: trimmed.toLowerCase(),
      params: {},
      resourceMetadataUrl: null,
      error: null,
      scope: [],
    };
  }
  const scheme = trimmed.slice(0, spaceIndex).toLowerCase();
  const rest = trimmed.slice(spaceIndex + 1);
  const params: Record<string, string> = {};
  const paramPattern = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g;
  for (const match of rest.matchAll(paramPattern)) {
    const rawKey = match[1];
    const quotedValue = match[2];
    const unquotedValue = match[3];
    if (rawKey === undefined) {
      continue;
    }
    const key = rawKey.toLowerCase();
    const value = quotedValue !== undefined ? quotedValue.replace(/\\(.)/g, "$1") : (unquotedValue ?? "");
    params[key] = value;
  }
  const resourceMetadataRaw = params["resource_metadata"];
  const resourceMetadataUrl = resourceMetadataRaw !== undefined && isHttpUrl(resourceMetadataRaw) ? resourceMetadataRaw : null;
  const error = params["error"] ?? null;
  const scope = splitScopeString(params["scope"]);
  return { scheme, params, resourceMetadataUrl, error, scope };
};

/** Extracts required scopes from an HTTP `403` `WWW-Authenticate` `insufficient_scope` challenge, or `null` if not one. */
export const parseInsufficientScopeChallenge = (header: string | null | undefined): readonly string[] | null => {
  const parsed = parseWwwAuthenticate(header);
  if (parsed?.error !== "insufficient_scope") {
    return null;
  }
  return parsed.scope;
};

/** Deterministic, order-preserving union of OAuth scope lists. */
export const mergeOAuthScopes = (existing: readonly string[], additional: readonly string[]): readonly string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...existing, ...additional]) {
    const trimmed = raw.trim();
    if (trimmed !== "" && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
};

/** Selects initial scopes from challenge -> PRM -> AS metadata, adding `offline_access` when advertised. */
export const selectInitialScopes = (options: {
  readonly challengeScopes?: readonly string[];
  readonly prmScopes?: readonly string[];
  readonly asScopes?: readonly string[];
  readonly extraScopes?: readonly string[];
}): readonly string[] => {
  const challenge = options.challengeScopes ?? [];
  const prm = options.prmScopes ?? [];
  const as = options.asScopes ?? [];
  const base = challenge.length > 0 ? challenge : prm.length > 0 ? prm : as;
  let merged = mergeOAuthScopes(base, options.extraScopes ?? []);
  const advertisesOffline = prm.includes("offline_access") || as.includes("offline_access");
  if (advertisesOffline && !merged.includes("offline_access")) {
    merged = mergeOAuthScopes(merged, ["offline_access"]);
  }
  return merged;
};

/** RFC 9728 Protected Resource Metadata candidate URLs in priority order. */
export const prmCandidateUrls = (mcpUrl: string, wwwAuthenticateHeader?: string | null): readonly string[] => {
  if (!URL.canParse(mcpUrl)) {
    return [];
  }
  const parsed = new URL(mcpUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const urls: string[] = [];
  const pushUnique = (candidate: string): void => {
    if (!urls.includes(candidate)) {
      urls.push(candidate);
    }
  };
  const challenge = parseWwwAuthenticate(wwwAuthenticateHeader);
  if (challenge?.resourceMetadataUrl !== undefined && challenge.resourceMetadataUrl !== null) {
    pushUnique(challenge.resourceMetadataUrl);
  }
  if (cleanPath !== "") {
    pushUnique(`${parsed.origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  pushUnique(`${parsed.origin}/.well-known/oauth-protected-resource`);
  return urls;
};

/**
 * Discovers RFC 9728 Protected Resource Metadata (`WWW-Authenticate` `resource_metadata`, else
 * path-inserted `/.well-known/oauth-protected-resource<path>`, then root).
 */
export const discoverProtectedResourceMetadata = async (
  deps: OutboundDeps,
  mcpUrl: string,
  options: { readonly wwwAuthenticate?: string | null; readonly deadlineMs?: number } = {},
): Promise<PrmDiscoveryResult> => {
  if (!URL.canParse(mcpUrl)) {
    return { ok: false, kind: "invalid" };
  }
  const signal = AbortSignal.timeout(options.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS);
  const challenge = parseWwwAuthenticate(options.wwwAuthenticate);
  const expectedResource = canonicalizeMcpResource(mcpUrl);
  const candidates = prmCandidateUrls(mcpUrl, options.wwwAuthenticate);

  let sawInvalid = false;
  for (const candidateUrl of candidates) {
    const res = await callOut(deps, candidateUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
      signal,
      followRedirects: false,
    });
    if (!res.ok) {
      if (res.failure.kind === "unavailable" && (res.failure.reason === "private-address" || res.failure.reason === "timeout")) {
        return { ok: false, kind: "unavailable", failure: res.failure };
      }
      continue;
    }
    if (res.answer.status !== 200) {
      continue;
    }
    const parsed = protectedResourceMetadataSchema.safeParse(jsonOf(res.answer.bytes));
    if (!parsed.success) {
      sawInvalid = true;
      continue;
    }
    let metadataResource: string;
    try {
      metadataResource = canonicalizeMcpResource(parsed.data.resource);
    } catch {
      sawInvalid = true;
      continue;
    }
    if (metadataResource !== expectedResource) {
      sawInvalid = true;
      continue;
    }
    return {
      ok: true,
      metadata: parsed.data,
      metadataUrl: candidateUrl,
      wwwAuthenticateScopes: challenge?.scope ?? [],
    };
  }
  return { ok: false, kind: sawInvalid ? "invalid" : "not-found" };
};

/**
 * Probes an MCP endpoint for OAuth requirements: detects RFC 9728 Protected Resource Metadata
 * both on HTTP `401` (`WWW-Authenticate`) AND when unauthenticated `tools/list` returns HTTP `200`
 * (such as Google's `*mcp.googleapis.com/mcp/v1self`).
 */
export const probeMcpOAuthRequirement = async (
  deps: OutboundDeps,
  mcpUrl: string,
  options: { readonly deadlineMs?: number } = {},
): Promise<McpOAuthProbeResult> => {
  const deadlineMs = options.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS;
  const signal = AbortSignal.timeout(deadlineMs);
  const probed = await callOut(deps, mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
    signal,
    followRedirects: false,
  });
  if (!probed.ok) {
    return { kind: "unavailable", failure: probed.failure };
  }
  const status = probed.answer.status;
  const wwwAuth = probed.answer.headers.get("www-authenticate");
  const prm = await discoverProtectedResourceMetadata(deps, mcpUrl, {
    wwwAuthenticate: status === 401 ? wwwAuth : null,
    deadlineMs,
  });
  if (prm.ok) {
    return {
      kind: "oauth",
      prm: prm.metadata,
      metadataUrl: prm.metadataUrl,
      challengeScopes: prm.wwwAuthenticateScopes,
      unauthenticatedStatus: status,
    };
  }
  if (prm.kind === "unavailable") {
    return { kind: "unavailable", failure: prm.failure };
  }
  if (status === 401 || status === 403) {
    return { kind: "refused", status };
  }
  return { kind: "none", unauthenticatedStatus: status };
};

/** RFC 8414 §3.1 path-insertion and OpenID Connect Discovery 1.0 candidate URLs for an issuer. */
export const asMetadataCandidateUrls = (issuer: string): readonly string[] => {
  if (!URL.canParse(issuer)) {
    return [];
  }
  const parsed = new URL(issuer);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath === "") {
    return [
      `${parsed.origin}/.well-known/oauth-authorization-server`,
      `${parsed.origin}/.well-known/openid-configuration`,
    ];
  }
  return [
    `${parsed.origin}/.well-known/oauth-authorization-server${cleanPath}`,
    `${parsed.origin}/.well-known/openid-configuration${cleanPath}`,
    `${parsed.origin}${cleanPath}/.well-known/openid-configuration`,
  ];
};

/**
 * Discovers Authorization Server Metadata via RFC 8414 §3.1 path insertion and OIDC Discovery 1.0.
 * Enforces exact string `issuer` equality (zero normalization) and refuses when
 * `code_challenge_methods_supported` omits `S256`.
 */
export const discoverAuthorizationServerMetadata = async (
  deps: OutboundDeps,
  issuer: string,
  options: { readonly deadlineMs?: number } = {},
): Promise<AsDiscoveryResult> => {
  const signal = AbortSignal.timeout(options.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS);
  const candidates = asMetadataCandidateUrls(issuer);
  let sawInvalid = false;

  for (const candidateUrl of candidates) {
    const res = await callOut(deps, candidateUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
      signal,
      followRedirects: false,
    });
    if (!res.ok) {
      if (res.failure.kind === "unavailable" && (res.failure.reason === "private-address" || res.failure.reason === "timeout")) {
        return { ok: false, kind: "unavailable", failure: res.failure };
      }
      continue;
    }
    if (res.answer.status !== 200) {
      continue;
    }
    const parsed = authorizationServerMetadataSchema.safeParse(jsonOf(res.answer.bytes));
    if (!parsed.success) {
      sawInvalid = true;
      continue;
    }
    if (parsed.data.issuer !== issuer) {
      return { ok: false, kind: "issuer-mismatch" };
    }
    const methods = parsed.data.code_challenge_methods_supported ?? [];
    if (!methods.includes("S256")) {
      return { ok: false, kind: "pkce-s256-unsupported" };
    }
    return { ok: true, metadata: parsed.data, metadataUrl: candidateUrl };
  }
  return { ok: false, kind: sawInvalid ? "invalid" : "not-found" };
};

/**
 * Selects OAuth client registration in spec priority order (Q402, ADR 0079):
 * 1. Pre-registered credentials
 * 2. Instance CIMD (`<OSTRA_PUBLIC_URL>/api/oauth/mcp-client.json`) when public HTTPS and advertised
 * 3. Persisted DCR credentials or fresh RFC 7591 DCR (`application_type: "native"` on loopback, `"web"` otherwise)
 * 4. Manual credentials / Bearer token fallback whenever DCR is unavailable or refused.
 */
export const selectClientRegistration = async (
  deps: OutboundDeps,
  input: SelectClientRegistrationInput,
): Promise<ClientRegistrationSelection> => {
  const redirectUri = input.redirectUri ?? oauthCallbackUrlFor(input.publicUrl);
  const applicationType: ClientApplicationType = isLoopbackOrigin(redirectUri) ? "native" : "web";

  if (input.preregistered !== undefined && input.preregistered !== null && input.preregistered.clientId.trim() !== "") {
    return {
      ok: true,
      mode: "preregistered",
      clientId: input.preregistered.clientId,
      clientSecret: input.preregistered.clientSecret ?? null,
      applicationType,
      redirectUri,
      newlyRegistered: false,
    };
  }

  const cimdClientId = input.asMetadata.client_id_metadata_document_supported === true ? cimdClientIdFor(input.publicUrl) : null;
  if (cimdClientId !== null) {
    return {
      ok: true,
      mode: "cimd",
      clientId: cimdClientId,
      clientSecret: null,
      applicationType: "web",
      redirectUri,
      newlyRegistered: false,
    };
  }

  if (input.existingDcr !== undefined && input.existingDcr !== null && input.existingDcr.clientId.trim() !== "") {
    return {
      ok: true,
      mode: "dcr",
      clientId: input.existingDcr.clientId,
      clientSecret: input.existingDcr.clientSecret ?? null,
      applicationType,
      redirectUri,
      newlyRegistered: false,
    };
  }

  const registrationEndpoint = input.asMetadata.registration_endpoint;
  if (registrationEndpoint === undefined) {
    return {
      ok: false,
      kind: "manual-required",
      reason: "dcr-unavailable",
      status: null,
      callbackUrl: redirectUri,
      issuer: input.asMetadata.issuer,
    };
  }

  const signal = AbortSignal.timeout(input.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS);
  const res = await callOut(deps, registrationEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      client_name: input.clientName ?? "Ostra",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: applicationType,
    }),
    maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
    signal,
    followRedirects: false,
  });

  if (!res.ok) {
    return { ok: false, kind: "unavailable", failure: res.failure };
  }

  if (res.answer.status !== 200 && res.answer.status !== 201) {
    return {
      ok: false,
      kind: "manual-required",
      reason: "dcr-refused",
      status: res.answer.status,
      callbackUrl: redirectUri,
      issuer: input.asMetadata.issuer,
    };
  }

  const parsed = dcrResponseSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return {
      ok: false,
      kind: "manual-required",
      reason: "dcr-refused",
      status: res.answer.status,
      callbackUrl: redirectUri,
      issuer: input.asMetadata.issuer,
    };
  }

  return {
    ok: true,
    mode: "dcr",
    clientId: parsed.data.client_id,
    clientSecret: parsed.data.client_secret ?? null,
    applicationType,
    redirectUri,
    newlyRegistered: true,
  };
};

/** Generates a PKCE `S256` verifier/challenge pair (RFC 7636). */
export const generatePkceS256 = (): PkcePair => {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  return { codeVerifier, codeChallenge, codeChallengeMethod: "S256" };
};

/** Hashes an OAuth `state` parameter with SHA-256 hex for storage in `OAuthAttempt.stateHash`. */
export const hashOAuthState = (state: string): string => createHash("sha256").update(state, "utf8").digest("hex");

/** Generates a random single-use OAuth `state` parameter and its SHA-256 hex digest. */
export const generateOAuthState = (): OAuthStatePair => {
  const state = randomBytes(32).toString("base64url");
  return { state, stateHash: hashOAuthState(state) };
};

/** Whether an authorization endpoint is Google's 3LO endpoint needing `access_type=offline&prompt=consent`. */
export const isGoogleAuthorizationEndpoint = (authorizationEndpoint: string): boolean => {
  try {
    const parsed = new URL(authorizationEndpoint);
    const host = parsed.hostname.toLowerCase();
    return host === "accounts.google.com" || parsed.pathname === "/o/oauth2/v2/auth";
  } catch {
    return false;
  }
};

/** Builds an OAuth 2.1 Authorization Code + PKCE `S256` authorize URL (RFC 8707 `resource`, Google offline consent). */
export const buildOAuthAuthorizeUrl = (input: BuildAuthorizeUrlInput): string => {
  const url = new URL(input.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", input.state);
  if (input.resource !== undefined && input.resource !== null && input.resource.trim() !== "") {
    url.searchParams.set("resource", canonicalizeMcpResource(input.resource));
  }
  const scopes = mergeOAuthScopes(input.scopes ?? [], []);
  if (scopes.length > 0) {
    url.searchParams.set("scope", scopes.join(" "));
  }
  const useGoogleOffline = input.googleOfflineConsent ?? isGoogleAuthorizationEndpoint(input.authorizationEndpoint);
  if (useGoogleOffline) {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  }
  return url.toString();
};

const readCallbackParam = (params: URLSearchParams | Readonly<Record<string, string | undefined>>, key: string): string | null => {
  if (params instanceof URLSearchParams) {
    return params.get(key);
  }
  return params[key] ?? null;
};

/**
 * Validates an OAuth callback's `state` (constant-time hash check) and strict RFC 9207 `iss`
 * equality with zero normalization (trailing slashes, case differences, and extra paths are rejected).
 */
export const validateOAuthCallback = (input: ValidateOAuthCallbackInput): OAuthCallbackValidationResult => {
  const error = readCallbackParam(input.params, "error");
  if (error !== null && error.trim() !== "") {
    return { ok: false, kind: "provider-error", errorCode: sanitizeErrorCode(error) };
  }
  const code = readCallbackParam(input.params, "code");
  const state = readCallbackParam(input.params, "state");
  if (code === null || code.trim() === "" || state === null || state.trim() === "") {
    return { ok: false, kind: "missing-params" };
  }
  const actualHash = Buffer.from(hashOAuthState(state), "utf8");
  const expectedHash = Buffer.from(input.expectedStateHash, "utf8");
  if (actualHash.length !== expectedHash.length || !timingSafeEqual(actualHash, expectedHash)) {
    return { ok: false, kind: "state-mismatch" };
  }
  const receivedIss = readCallbackParam(input.params, "iss");
  if (receivedIss !== null) {
    // RFC 9207 §2.4: exact string comparison, zero normalization.
    if (receivedIss !== input.expectedIssuer) {
      return { ok: false, kind: "issuer-mismatch" };
    }
  } else if (input.issuerParamRequired !== false) {
    return { ok: false, kind: "issuer-missing" };
  }
  return { ok: true, code, state, issuer: receivedIss };
};

const extractSafeExtraFields = (raw: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!SECRET_FIELD_KEYS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
};

const postTokenForm = async (
  deps: OutboundDeps,
  tokenEndpoint: string,
  form: URLSearchParams,
  deadlineMs: number,
  nowMs: number,
): Promise<OAuthTokenExchangeResult> => {
  const signal = AbortSignal.timeout(deadlineMs);
  const res = await callOut(deps, tokenEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: form.toString(),
    maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
    signal,
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, kind: "unavailable", failure: res.failure };
  }
  const body = jsonOf(res.answer.bytes);
  if (res.answer.status < 200 || res.answer.status >= 300) {
    const parsedError = oauthErrorResponseSchema.safeParse(body);
    if (parsedError.success) {
      const errorCode = sanitizeErrorCode(parsedError.data.error);
      return {
        ok: false,
        kind: "oauth-error",
        status: res.answer.status,
        errorCode,
        isInvalidGrant: errorCode === "invalid_grant",
      };
    }
    return { ok: false, kind: "invalid-response", status: res.answer.status };
  }
  const parsed = oauthTokenResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, kind: "invalid-response", status: res.answer.status };
  }
  const expiresInSeconds = parsed.data.expires_in ?? null;
  const expiresAtMs = expiresInSeconds === null ? null : nowMs + expiresInSeconds * 1000;
  return {
    ok: true,
    accessToken: parsed.data.access_token,
    tokenType: parsed.data.token_type ?? "Bearer",
    expiresInSeconds,
    expiresAtMs,
    refreshToken: parsed.data.refresh_token ?? null,
    scopes: splitScopeString(parsed.data.scope),
    extraFields: extractSafeExtraFields(parsed.data),
  };
};

/** Exchanges an authorization code + PKCE `code_verifier` + RFC 8707 `resource` for tokens. */
export const exchangeAuthorizationCode = (deps: OutboundDeps, input: ExchangeCodeInput): Promise<OAuthTokenExchangeResult> => {
  const form = new URLSearchParams();
  form.set("grant_type", "authorization_code");
  form.set("code", input.code);
  form.set("redirect_uri", input.redirectUri);
  form.set("code_verifier", input.codeVerifier);
  form.set("client_id", input.clientId);
  if (input.clientSecret !== undefined && input.clientSecret !== null && input.clientSecret !== "") {
    form.set("client_secret", input.clientSecret);
  }
  if (input.resource !== undefined && input.resource !== null && input.resource.trim() !== "") {
    form.set("resource", canonicalizeMcpResource(input.resource));
  }
  return postTokenForm(deps, input.tokenEndpoint, form, input.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS, input.nowMs ?? Date.now());
};

/** Refreshes an OAuth grant with `grant_type=refresh_token`, detecting terminal `invalid_grant`. */
export const refreshOAuthToken = (deps: OutboundDeps, input: RefreshTokenInput): Promise<OAuthTokenExchangeResult> => {
  const form = new URLSearchParams();
  form.set("grant_type", "refresh_token");
  form.set("refresh_token", input.refreshToken);
  if (input.clientId !== undefined && input.clientId !== null && input.clientId !== "") {
    form.set("client_id", input.clientId);
  }
  if (input.clientSecret !== undefined && input.clientSecret !== null && input.clientSecret !== "") {
    form.set("client_secret", input.clientSecret);
  }
  if (input.resource !== undefined && input.resource !== null && input.resource.trim() !== "") {
    form.set("resource", canonicalizeMcpResource(input.resource));
  }
  const scopes = mergeOAuthScopes(input.scopes ?? [], []);
  if (scopes.length > 0) {
    form.set("scope", scopes.join(" "));
  }
  return postTokenForm(deps, input.tokenEndpoint, form, input.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS, input.nowMs ?? Date.now());
};

/** Exchanges non-interactive `grant_type=client_credentials` (MCP `ext-auth`, F-174/c8). */
export const exchangeClientCredentials = (deps: OutboundDeps, input: ClientCredentialsInput): Promise<OAuthTokenExchangeResult> => {
  const form = new URLSearchParams();
  form.set("grant_type", "client_credentials");
  form.set("client_id", input.clientId);
  form.set("client_secret", input.clientSecret);
  if (input.resource !== undefined && input.resource !== null && input.resource.trim() !== "") {
    form.set("resource", canonicalizeMcpResource(input.resource));
  }
  const scopes = mergeOAuthScopes(input.scopes ?? [], []);
  if (scopes.length > 0) {
    form.set("scope", scopes.join(" "));
  }
  return postTokenForm(deps, input.tokenEndpoint, form, input.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS, input.nowMs ?? Date.now());
};

/**
 * Best-effort RFC 7009 token revocation (`refresh_token` then `access_token`) when a revocation
 * endpoint is advertised. Never throws or leaks token values.
 */
export const revokeOAuthTokens = async (deps: OutboundDeps, input: RevokeOAuthTokensInput): Promise<RevokeOAuthTokensResult> => {
  const endpoint = input.revocationEndpoint;
  if (endpoint === undefined || endpoint === null || endpoint.trim() === "") {
    return { attempted: false, refreshRevoked: false, accessRevoked: false };
  }
  const signal = AbortSignal.timeout(input.deadlineMs ?? MCP_OAUTH_DEFAULT_DEADLINE_MS);
  const revokeOne = async (token: string, tokenTypeHint: "refresh_token" | "access_token"): Promise<boolean> => {
    const form = new URLSearchParams();
    form.set("token", token);
    form.set("token_type_hint", tokenTypeHint);
    if (input.clientId !== undefined && input.clientId !== null && input.clientId !== "") {
      form.set("client_id", input.clientId);
    }
    if (input.clientSecret !== undefined && input.clientSecret !== null && input.clientSecret !== "") {
      form.set("client_secret", input.clientSecret);
    }
    const res = await callOut(deps, endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: form.toString(),
      maxBytes: MCP_OAUTH_MAX_BODY_BYTES,
      signal,
      followRedirects: false,
    });
    return res.ok && res.answer.status >= 200 && res.answer.status < 300;
  };

  let attempted = false;
  let refreshRevoked = false;
  let accessRevoked = false;
  if (input.refreshToken !== undefined && input.refreshToken !== null && input.refreshToken !== "") {
    attempted = true;
    refreshRevoked = await revokeOne(input.refreshToken, "refresh_token");
  }
  if (input.accessToken !== undefined && input.accessToken !== null && input.accessToken !== "") {
    attempted = true;
    accessRevoked = await revokeOne(input.accessToken, "access_token");
  }
  return { attempted, refreshRevoked, accessRevoked };
};
