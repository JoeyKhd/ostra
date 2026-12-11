import { createGuardedFetch } from "@ostra/adapter-sdk";
import { startFakeOAuthMcpServer } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import type { OutboundDeps } from "../library/outbound.ts";
import {
  buildCimdDocument,
  buildOAuthAuthorizeUrl,
  canonicalizeMcpResource,
  cimdClientIdFor,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  exchangeAuthorizationCode,
  exchangeClientCredentials,
  generateOAuthState,
  generatePkceS256,
  isPublicHttpsOrigin,
  mergeOAuthScopes,
  parseInsufficientScopeChallenge,
  parseWwwAuthenticate,
  probeMcpOAuthRequirement,
  refreshOAuthToken,
  revokeOAuthTokens,
  selectClientRegistration,
  selectInitialScopes,
  validateOAuthCallback,
} from "./mcp-oauth.ts";

const loopbackDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: ["127.0.0.1"], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const strictPublicDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: [], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const openServers: { readonly close: () => Promise<void> }[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
});

const startTracked = async (options?: Parameters<typeof startFakeOAuthMcpServer>[0]) => {
  const server = await startFakeOAuthMcpServer(options);
  openServers.push(server);
  return server;
};

describe("MCP OAuth 2.1 protocol client (F-174, ADR 0079)", () => {
  it("F-174/c1: probes RFC 9728 PRM via WWW-Authenticate, path-inserted and root .well-known, even on HTTP 200 tools/list", async () => {
    const deps = loopbackDeps();

    // 1. Standard 401 with WWW-Authenticate resource_metadata
    const server401 = await startTracked({ mcpPath: "/mcp/v2", prmMode: "path-inserted" });
    const probed401 = await probeMcpOAuthRequirement(deps, server401.mcpUrl);
    expect(probed401.kind).toBe("oauth");
    if (probed401.kind === "oauth") {
      expect(probed401.unauthenticatedStatus).toBe(401);
      expect(probed401.prm.resource).toBe(server401.resource);
      expect(probed401.prm.authorization_servers).toEqual([server401.issuer]);
      expect(probed401.metadataUrl).toBe(server401.prmUrl);
    }

    // 2. Root-only PRM fallback when path-inserted returns 404
    const serverRoot = await startTracked({ mcpPath: "/mcp/custom", prmMode: "root" });
    const discoveredRoot = await discoverProtectedResourceMetadata(deps, serverRoot.mcpUrl);
    expect(discoveredRoot.ok).toBe(true);
    if (discoveredRoot.ok) {
      expect(discoveredRoot.metadataUrl).toBe(`${serverRoot.origin}/.well-known/oauth-protected-resource`);
      expect(discoveredRoot.metadata.authorization_servers).toEqual([serverRoot.issuer]);
    }

    // 3. Unauthenticated HTTP 200 tools/list (Google *mcp.googleapis.com pattern)
    const server200 = await startTracked({ mcpPath: "/mcp/v1self", unauthenticatedToolsList200: true });
    const probed200 = await probeMcpOAuthRequirement(deps, server200.mcpUrl);
    expect(probed200.kind).toBe("oauth");
    if (probed200.kind === "oauth") {
      expect(probed200.unauthenticatedStatus).toBe(200);
      expect(probed200.prm.resource).toBe(server200.resource);
    }

    // 4. SSRF guard refuses loopback/private addresses in production
    const blocked = await probeMcpOAuthRequirement(strictPublicDeps(), server401.mcpUrl);
    expect(blocked).toEqual({
      kind: "unavailable",
      failure: { kind: "unavailable", reason: "private-address" },
    });
  });

  it("F-174/c2: discovers AS metadata via RFC 8414 §3.1 path insertion and OIDC, enforces exact issuer and refuses missing S256", async () => {
    const deps = loopbackDeps();

    // 1. RFC 8414 §3.1 path-inserted issuer (Stripe/GitHub style)
    const rfc8414Server = await startTracked({ issuerPath: "/tenant/v1", asDiscoveryModes: ["rfc8414"] });
    const rfc8414 = await discoverAuthorizationServerMetadata(deps, rfc8414Server.issuer);
    expect(rfc8414.ok).toBe(true);
    if (rfc8414.ok) {
      expect(rfc8414.metadataUrl).toBe(`${rfc8414Server.origin}/.well-known/oauth-authorization-server/tenant/v1`);
      expect(rfc8414.metadata.issuer).toBe(rfc8414Server.issuer);
    }

    // 2. OIDC path-inserted fallback
    const oidcInsertedServer = await startTracked({ issuerPath: "/org/a", asDiscoveryModes: ["oidc-inserted"] });
    const oidcInserted = await discoverAuthorizationServerMetadata(deps, oidcInsertedServer.issuer);
    expect(oidcInserted.ok).toBe(true);
    if (oidcInserted.ok) {
      expect(oidcInserted.metadataUrl).toBe(`${oidcInsertedServer.origin}/.well-known/openid-configuration/org/a`);
    }

    // 3. OIDC path-appended fallback
    const oidcAppendedServer = await startTracked({ issuerPath: "/org/b", asDiscoveryModes: ["oidc-appended"] });
    const oidcAppended = await discoverAuthorizationServerMetadata(deps, oidcAppendedServer.issuer);
    expect(oidcAppended.ok).toBe(true);
    if (oidcAppended.ok) {
      expect(oidcAppended.metadataUrl).toBe(`${oidcAppendedServer.origin}/org/b/.well-known/openid-configuration`);
    }

    // 4. Exact issuer equality rejection (trailing slash / different string)
    const badIssuerServer = await startTracked({
      issuerPath: "/tenant/v1",
      advertisedIssuer: "https://evil.example/tenant/v1",
    });
    expect(await discoverAuthorizationServerMetadata(deps, badIssuerServer.issuer)).toEqual({
      ok: false,
      kind: "issuer-mismatch",
    });

    // 5. Hard refusal when code_challenge_methods_supported omits S256
    const noS256Server = await startTracked({ codeChallengeMethodsSupported: ["plain"] });
    expect(await discoverAuthorizationServerMetadata(deps, noS256Server.issuer)).toEqual({
      ok: false,
      kind: "pkce-s256-unsupported",
    });
  });

  it("F-174/c3: selects registration in Q402 priority order (pre-registered -> public HTTPS CIMD -> DCR -> manual fallback)", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({ cimdSupported: true, dcrMode: "allow" });
    const asResult = await discoverAuthorizationServerMetadata(deps, server.issuer);
    expect(asResult.ok).toBe(true);
    if (!asResult.ok) return;

    // CIMD public HTTPS origin checks
    expect(isPublicHttpsOrigin("https://ostra.acme.example")).toBe(true);
    expect(isPublicHttpsOrigin("http://localhost:3000")).toBe(false);
    expect(isPublicHttpsOrigin("https://localhost:3000")).toBe(false);
    expect(isPublicHttpsOrigin("https://127.0.0.1:3000")).toBe(false);
    expect(isPublicHttpsOrigin("https://10.0.0.5")).toBe(false);
    expect(isPublicHttpsOrigin("https://192.168.1.10")).toBe(false);
    expect(isPublicHttpsOrigin("https://ostra.local")).toBe(false);
    expect(isPublicHttpsOrigin("https://ostra-internal")).toBe(false);
    expect(cimdClientIdFor("https://ostra.acme.example")).toBe("https://ostra.acme.example/api/oauth/mcp-client.json");
    expect(buildCimdDocument("http://localhost:3000")).toBeNull();
    expect(buildCimdDocument("https://ostra.acme.example")).toMatchObject({
      client_id: "https://ostra.acme.example/api/oauth/mcp-client.json",
      redirect_uris: ["https://ostra.acme.example/api/oauth/mcp/callback"],
      token_endpoint_auth_method: "none",
    });

    // Priority 1: pre-registered beats CIMD and DCR
    const pre = await selectClientRegistration(deps, {
      asMetadata: asResult.metadata,
      publicUrl: "https://ostra.acme.example",
      preregistered: { clientId: "pre-client-1", clientSecret: "pre-secret-1" },
    });
    expect(pre).toMatchObject({ ok: true, mode: "preregistered", clientId: "pre-client-1", newlyRegistered: false });

    // Priority 2: CIMD selected on public HTTPS when AS advertises support
    const cimd = await selectClientRegistration(deps, {
      asMetadata: asResult.metadata,
      publicUrl: "https://ostra.acme.example",
    });
    expect(cimd).toMatchObject({
      ok: true,
      mode: "cimd",
      clientId: "https://ostra.acme.example/api/oauth/mcp-client.json",
      clientSecret: null,
      applicationType: "web",
      newlyRegistered: false,
    });

    // Priority 3: DCR on localhost (CIMD ineligible) sends application_type="native"
    const dcrLocal = await selectClientRegistration(deps, {
      asMetadata: asResult.metadata,
      publicUrl: "http://localhost:3000",
    });
    expect(dcrLocal.ok).toBe(true);
    if (dcrLocal.ok) {
      expect(dcrLocal.mode).toBe("dcr");
      expect(dcrLocal.applicationType).toBe("native");
      expect(dcrLocal.newlyRegistered).toBe(true);
    }
    expect(server.dcrRegistrations[0]?.applicationType).toBe("native");

    // Existing persisted DCR is reused without registering again
    if (dcrLocal.ok) {
      const reused = await selectClientRegistration(deps, {
        asMetadata: asResult.metadata,
        publicUrl: "http://localhost:3000",
        existingDcr: { clientId: dcrLocal.clientId, clientSecret: dcrLocal.clientSecret },
      });
      expect(reused).toMatchObject({ ok: true, mode: "dcr", clientId: dcrLocal.clientId, newlyRegistered: false });
      expect(server.dcrRegistrations).toHaveLength(1);
    }

    // DCR on non-loopback non-CIMD host sends application_type="web"
    const noCimdServer = await startTracked({ cimdSupported: false, dcrMode: "allow" });
    const noCimdAs = await discoverAuthorizationServerMetadata(deps, noCimdServer.issuer);
    expect(noCimdAs.ok).toBe(true);
    if (noCimdAs.ok) {
      const dcrWeb = await selectClientRegistration(deps, {
        asMetadata: noCimdAs.metadata,
        publicUrl: "https://ostra.acme.example",
      });
      expect(dcrWeb).toMatchObject({ ok: true, mode: "dcr", applicationType: "web", newlyRegistered: true });
      expect(noCimdServer.dcrRegistrations[0]?.applicationType).toBe("web");
    }

    // Priority 4: DCR refusal (400 / 403 / disabled) falls back cleanly to manual credentials
    server.setDcrMode("refuse-400");
    const refused400 = await selectClientRegistration(deps, {
      asMetadata: asResult.metadata,
      publicUrl: "http://localhost:3000",
    });
    expect(refused400).toMatchObject({
      ok: false,
      kind: "manual-required",
      reason: "dcr-refused",
      status: 400,
      callbackUrl: "http://localhost:3000/api/oauth/mcp/callback",
      issuer: server.issuer,
    });

    server.setDcrMode("refuse-403");
    const refused403 = await selectClientRegistration(deps, {
      asMetadata: asResult.metadata,
      publicUrl: "http://localhost:3000",
    });
    expect(refused403).toMatchObject({ ok: false, kind: "manual-required", reason: "dcr-refused", status: 403 });

    const disabledServer = await startTracked({ cimdSupported: false, dcrMode: "disabled" });
    const disabledAs = await discoverAuthorizationServerMetadata(deps, disabledServer.issuer);
    expect(disabledAs.ok).toBe(true);
    if (disabledAs.ok) {
      const unavailable = await selectClientRegistration(deps, {
        asMetadata: disabledAs.metadata,
        publicUrl: "https://ostra.acme.example",
      });
      expect(unavailable).toMatchObject({ ok: false, kind: "manual-required", reason: "dcr-unavailable", status: null });
    }
  });

  it("F-174/c4: runs Auth Code + PKCE S256 + RFC 8707 resource, strict RFC 9207 iss validation, rotating refresh and 403 insufficient_scope union", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({
      issuerPath: "/tenant/v1",
      rotatingRefreshTokens: true,
      requireResource: true,
      extraTokenResponseFields: { workspace_name: "Acme", workspace_id: "ws_123" },
    });

    const prm = await discoverProtectedResourceMetadata(deps, `${server.mcpUrl}/`);
    expect(prm.ok).toBe(true);
    if (!prm.ok) return;

    const as = await discoverAuthorizationServerMetadata(deps, prm.metadata.authorization_servers[0] ?? "");
    expect(as.ok).toBe(true);
    if (!as.ok) return;

    const reg = await selectClientRegistration(deps, {
      asMetadata: as.metadata,
      publicUrl: "http://localhost:3000",
    });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    const pkce = generatePkceS256();
    const state = generateOAuthState();
    const scopes = selectInitialScopes({
      prmScopes: prm.metadata.scopes_supported ?? [],
      asScopes: as.metadata.scopes_supported ?? [],
    });
    expect(scopes).toContain("offline_access");

    const authorizeUrl = buildOAuthAuthorizeUrl({
      authorizationEndpoint: as.metadata.authorization_endpoint,
      clientId: reg.clientId,
      redirectUri: reg.redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: state.state,
      resource: `${server.mcpUrl}/`,
      scopes,
    });
    expect(new URL(authorizeUrl).searchParams.get("resource")).toBe(canonicalizeMcpResource(server.mcpUrl));

    // Simulate browser hitting authorize endpoint -> 302 callback with code, state, iss
    const authResp = await fetch(authorizeUrl, { redirect: "manual" });
    expect(authResp.status).toBe(302);
    const callbackUrl = new URL(authResp.headers.get("location") ?? "");

    // Strict RFC 9207 iss validation: zero normalization!
    expect(
      validateOAuthCallback({
        params: new URLSearchParams({
          code: callbackUrl.searchParams.get("code") ?? "",
          state: state.state,
          iss: `${server.issuer}/`,
        }),
        expectedStateHash: state.stateHash,
        expectedIssuer: server.issuer,
      }),
    ).toEqual({ ok: false, kind: "issuer-mismatch" });

    expect(
      validateOAuthCallback({
        params: new URLSearchParams({
          code: callbackUrl.searchParams.get("code") ?? "",
          state: state.state,
          iss: server.issuer.toUpperCase(),
        }),
        expectedStateHash: state.stateHash,
        expectedIssuer: server.issuer,
      }),
    ).toEqual({ ok: false, kind: "issuer-mismatch" });

    expect(
      validateOAuthCallback({
        params: new URLSearchParams({
          code: callbackUrl.searchParams.get("code") ?? "",
          state: state.state,
        }),
        expectedStateHash: state.stateHash,
        expectedIssuer: server.issuer,
      }),
    ).toEqual({ ok: false, kind: "issuer-missing" });

    // Server-side iss mismatch toggle rejected
    server.setIssMismatch(true);
    const badAuthResp = await fetch(authorizeUrl, { redirect: "manual" });
    const badCallbackUrl = new URL(badAuthResp.headers.get("location") ?? "");
    expect(
      validateOAuthCallback({
        params: badCallbackUrl.searchParams,
        expectedStateHash: state.stateHash,
        expectedIssuer: server.issuer,
      }),
    ).toEqual({ ok: false, kind: "issuer-mismatch" });

    // Valid callback passes
    const validated = validateOAuthCallback({
      params: callbackUrl.searchParams,
      expectedStateHash: state.stateHash,
      expectedIssuer: server.issuer,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    // Exchange authorization code with PKCE verifier & RFC 8707 resource
    const exchanged = await exchangeAuthorizationCode(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      code: validated.code,
      redirectUri: reg.redirectUri,
      codeVerifier: pkce.codeVerifier,
      clientId: reg.clientId,
      clientSecret: reg.clientSecret,
      resource: server.mcpUrl,
    });
    expect(exchanged.ok).toBe(true);
    if (!exchanged.ok) return;
    expect(exchanged.refreshToken).not.toBeNull();
    expect(exchanged.extraFields["workspace_name"]).toBe("Acme");
    // Secret fields must never be exposed in extraFields
    expect(exchanged.extraFields["access_token"]).toBeUndefined();
    expect(exchanged.extraFields["refresh_token"]).toBeUndefined();

    // Rotate refresh token cleanly
    const firstRefresh = exchanged.refreshToken ?? "";
    const refreshed = await refreshOAuthToken(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      refreshToken: firstRefresh,
      clientId: reg.clientId,
      resource: server.mcpUrl,
    });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.refreshToken).not.toBe(firstRefresh);

    // Replaying retired refresh token returns terminal invalid_grant with zero token leakage
    const replayed = await refreshOAuthToken(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      refreshToken: firstRefresh,
      clientId: reg.clientId,
      resource: server.mcpUrl,
    });
    expect(replayed).toEqual({
      ok: false,
      kind: "oauth-error",
      status: 400,
      errorCode: "invalid_grant",
      isInvalidGrant: true,
    });
    expect(JSON.stringify(replayed)).not.toContain(firstRefresh);
    expect(server.getRetiredReplayCount()).toBe(1);

    // 403 insufficient_scope WWW-Authenticate parser & scope union
    const challengeHeader = `Bearer realm="mcp", error="insufficient_scope", scope="mcp:write mcp:admin", resource_metadata="${server.prmUrl}"`;
    const parsedChallenge = parseWwwAuthenticate(challengeHeader);
    expect(parsedChallenge?.resourceMetadataUrl).toBe(server.prmUrl);
    const needed = parseInsufficientScopeChallenge(challengeHeader);
    expect(needed).toEqual(["mcp:write", "mcp:admin"]);
    expect(mergeOAuthScopes(["mcp:read", "mcp:write"], needed ?? [])).toEqual(["mcp:read", "mcp:write", "mcp:admin"]);
    expect(parseInsufficientScopeChallenge(`Bearer realm="mcp", error="invalid_token"`)).toBeNull();
  });

  it("F-174/c7: attempts best-effort RFC 7009 revocation for refresh_token then access_token when advertised", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({ revocationSupported: true });
    const as = await discoverAuthorizationServerMetadata(deps, server.issuer);
    expect(as.ok).toBe(true);
    if (!as.ok) return;

    const grant = server.issueTestGrant();
    const revoked = await revokeOAuthTokens(deps, {
      revocationEndpoint: as.metadata.revocation_endpoint,
      refreshToken: grant.refreshToken,
      accessToken: grant.accessToken,
      clientId: "test-client",
    });
    expect(revoked).toEqual({ attempted: true, refreshRevoked: true, accessRevoked: true });
    expect(server.revokedTokens.map((entry) => entry.tokenTypeHint)).toEqual(["refresh_token", "access_token"]);

    // Subsequent refresh using revoked token fails with invalid_grant
    const afterRevoke = await refreshOAuthToken(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      refreshToken: grant.refreshToken,
      clientId: "test-client",
    });
    expect(afterRevoke).toMatchObject({ ok: false, kind: "oauth-error", isInvalidGrant: true });

    // No-op when revocation endpoint is omitted
    const skipped = await revokeOAuthTokens(deps, {
      revocationEndpoint: undefined,
      refreshToken: grant.refreshToken,
      accessToken: grant.accessToken,
    });
    expect(skipped).toEqual({ attempted: false, refreshRevoked: false, accessRevoked: false });
  });

  it("F-174/c8: supports non-interactive OAuth client_credentials (MCP ext-auth) with RFC 8707 resource", async () => {
    const deps = loopbackDeps();
    const server = await startTracked({
      clientCredentialsEnabled: true,
      preregisteredClients: [
        { clientId: "svc-client", clientSecret: "svc-secret-never-logged", allowClientCredentials: true },
      ],
    });
    const as = await discoverAuthorizationServerMetadata(deps, server.issuer);
    expect(as.ok).toBe(true);
    if (!as.ok) return;

    const minted = await exchangeClientCredentials(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      clientId: "svc-client",
      clientSecret: "svc-secret-never-logged",
      resource: server.mcpUrl,
      scopes: ["mcp:read"],
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) return;
    expect(minted.accessToken.length).toBeGreaterThan(0);
    expect(minted.scopes).toEqual(["mcp:read"]);

    // Invalid secret fails cleanly without leaking the secret
    const bad = await exchangeClientCredentials(deps, {
      tokenEndpoint: as.metadata.token_endpoint,
      clientId: "svc-client",
      clientSecret: "wrong-secret-xyz",
      resource: server.mcpUrl,
    });
    expect(bad).toMatchObject({ ok: false, kind: "oauth-error", status: 401, errorCode: "invalid_client" });
    expect(JSON.stringify(bad)).not.toContain("wrong-secret-xyz");
  });
});
