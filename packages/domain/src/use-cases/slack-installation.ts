import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretRef } from "@ostra/adapter-sdk";
import { Prisma } from "@ostra/db";
import type { Db, DbEnum } from "@ostra/db";
import { organizationIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";
import { z } from "zod";

import { requireOrganizationAdmin } from "../access.ts";
import type { MemberScope } from "../access.ts";
import { slackStateOf, transitionSlackInstallation } from "../lifecycles/m15-slack.ts";
import type { Ports } from "../ports.ts";
import type { UseCaseResult } from "./common.ts";

// Milestone 15, ticket 04 (F-057, F-167, F-170; ADR 0078, Q396): connecting an organization's own
// Slack app over Socket Mode (default) or HTTP mode / OAuth v2, rotating bot and app-level tokens,
// re-checking credentials, disabling agent sessions on free workspaces, and disconnecting with full
// secret cleanup. Every secret is stored as a `SecretRef` in the organization's secret-store
// namespace — never in a column, return value, error message, audit entry or log line.

// ---------- constants ----------

/** How long an OAuth v2 install state nonce stays valid (10 minutes). */
export const SLACK_OAUTH_STATE_TTL_MS = 10 * 60_000;

/** Default lead time before token expiry to refresh rotating Slack tokens (`OSTRA_SLACK_TOKEN_REFRESH_MINUTES`). */
export const SLACK_TOKEN_REFRESH_MINUTES_DEFAULT = 10;

/** Secret store purposes for every Slack credential an installation may hold. */
export const slackSecretPurposes = {
  botToken: "slack-bot-token",
  refreshToken: "slack-refresh-token",
  appToken: "slack-app-token",
  appTokenRefresh: "slack-app-refresh-token",
  clientSecret: "slack-client-secret",
  signingSecret: "slack-signing-secret",
} as const;

export type SlackSecretPurpose = (typeof slackSecretPurposes)[keyof typeof slackSecretPurposes];

/** Slack error codes that automatically disable agent-session calls on an installation (F-170/c6). */
export const slackAgentSessionDisableReasons = ["feature_disabled", "missing_scope", "not_allowed_token_type"] as const;
export type SlackAgentSessionDisableReason = (typeof slackAgentSessionDisableReasons)[number];

// ---------- the port: Slack's Web API side, injected by api/core or faked in tests ----------

export type SlackBotCheckResult =
  | {
      readonly kind: "ok";
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId: string | null;
      readonly scopes: readonly string[];
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type SlackAppTokenCheckResult =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type SlackOAuthExchangeResult =
  | {
      readonly kind: "ok";
      readonly accessToken: string;
      readonly refreshToken: string | null;
      readonly expiresAt: number | null;
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId: string | null;
      readonly scopes: readonly string[];
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type SlackBotTokenRefreshResult =
  | {
      readonly kind: "ok";
      readonly accessToken: string;
      readonly refreshToken: string | null;
      readonly expiresAt: number | null;
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type SlackAppTokenRefreshResult =
  | {
      readonly kind: "ok";
      readonly appToken: string;
      readonly refreshToken: string | null;
      readonly expiresAt: number | null;
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type SlackWorkspaceUser = {
  readonly slackUserId: string;
  readonly teamId: string;
  readonly displayName: string | null;
  readonly isEmailConfirmed: boolean;
  readonly isRestricted: boolean;
  readonly isUltraRestricted: boolean;
  readonly isBot: boolean;
  readonly deleted: boolean;
  readonly isStranger: boolean;
};

export type SlackUserLookupResult =
  | { readonly kind: "found"; readonly user: SlackWorkspaceUser }
  | { readonly kind: "not-found" }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

/**
 * Port for Slack Web API calls used by domain installation & identity use cases.
 * `packages/api/src/services/slack-connect.ts` binds it to `@ostra/adapter-slack`;
 * tests use `createFakeSlackConnectKit` from `@ostra/domain/testing`.
 */
export type SlackConnectKit = {
  readonly checkBotToken: (botToken: string) => Promise<SlackBotCheckResult>;
  readonly checkAppToken: (appToken: string) => Promise<SlackAppTokenCheckResult>;
  readonly authorizeUrl: (input: { readonly clientId: string; readonly state: string; readonly redirectUri: string }) => string;
  readonly exchangeOAuthCode: (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly code: string;
    readonly redirectUri: string;
  }) => Promise<SlackOAuthExchangeResult>;
  readonly refreshBotToken: (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly refreshToken: string;
  }) => Promise<SlackBotTokenRefreshResult>;
  readonly refreshAppToken: (input: { readonly refreshToken: string }) => Promise<SlackAppTokenRefreshResult>;
  readonly lookupUserByEmail: (input: { readonly botToken: string; readonly email: string }) => Promise<SlackUserLookupResult>;
  readonly getUserInfo: (input: { readonly botToken: string; readonly userId: string }) => Promise<SlackUserLookupResult>;
};

export type SlackInstallationDeps = Pick<Ports, "audit" | "notices" | "clock"> & {
  readonly db: Db;
  readonly slack: SlackConnectKit;
  readonly adapters: Pick<Ports["adapters"], "secretStore">;
};

// ---------- helpers ----------

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

const equalHexHash = (leftHex: string, rightHex: string): boolean => {
  if (leftHex.length !== rightHex.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(leftHex, "utf8"), Buffer.from(rightHex, "utf8"));
};

const refOf = (value: string | null): SecretRef | null => {
  if (value === null) {
    return null;
  }
  const parsed = secretRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const putSecret = async (
  deps: Pick<SlackInstallationDeps, "adapters">,
  organizationId: OrganizationId,
  purpose: SlackSecretPurpose,
  value: string,
): Promise<SecretRef> => {
  const stored = await deps.adapters.secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) {
    throw new Error(`the secret store refused ${purpose}: ${stored.error.code}`);
  }
  return stored.value;
};

const dropSecrets = async (
  deps: Pick<SlackInstallationDeps, "adapters">,
  organizationId: OrganizationId,
  refs: readonly (string | null)[],
): Promise<void> => {
  for (const value of refs) {
    const ref = refOf(value);
    if (ref !== null) {
      await deps.adapters.secretStore.delete(organizationId, ref);
    }
  }
};

const isUniqueViolation = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

const sanitizeSlackCode = (code: string): string => {
  const clean = code.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 64);
  return clean === "" ? "unknown_error" : clean;
};

export type SlackWorkspaceHolder = {
  readonly installationId: SlackInstallationId;
  readonly teamName: string | null;
};

const workspaceHolderOf = async (
  db: Pick<Db, "slackInstallation">,
  organizationId: OrganizationId,
  teamId: string,
  excludeId?: SlackInstallationId,
): Promise<SlackWorkspaceHolder | null> => {
  const existing = await db.slackInstallation.findFirst({
    where: {
      organizationId,
      teamId,
      state: { not: "revoked" },
      ...(excludeId === undefined ? {} : { id: { not: excludeId } }),
    },
    select: { id: true, teamName: true },
  });
  return existing === null ? null : { installationId: slackInstallationIdSchema.parse(existing.id), teamName: existing.teamName };
};

// ---------- connect via Socket Mode (default, F-057/c1..c2, F-167/c2) ----------

export const connectSlackSocketModeInputSchema = z.strictObject({
  /** Bot token (`xoxb-…`). Verified via `auth.test` before storing; never logged or returned. */
  botToken: z.string().trim().min(10).max(4096),
  /** App-level token (`xapp-…`, `connections:write`). Verified via `apps.connections.open` before storing. */
  appToken: z.string().trim().min(10).max(4096),
  /** Optional rotating bot refresh token. */
  refreshToken: z.string().trim().min(10).max(4096).optional(),
  /** Optional rotating bot token expiry (epoch ms). */
  tokenExpiresAt: z.number().int().positive().optional(),
  /** Optional rotating app-level refresh token. */
  appTokenRefresh: z.string().trim().min(10).max(4096).optional(),
  /** Optional rotating app-level token expiry (epoch ms). */
  appTokenExpiresAt: z.number().int().positive().optional(),
  /** Optional OAuth client ID (needed only if rotating bot tokens via `oauth.v2.access`). */
  clientId: z.string().trim().min(1).max(200).optional(),
  /** Optional OAuth client secret (needed only if rotating bot tokens via `oauth.v2.access`). */
  clientSecret: z.string().trim().min(8).max(4096).optional(),
});
export type ConnectSlackSocketModeInput = z.infer<typeof connectSlackSocketModeInputSchema>;

export type ConnectSlackSocketModeResult =
  | {
      readonly ok: true;
      readonly installationId: SlackInstallationId;
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId: string | null;
      readonly scopes: readonly string[];
      readonly transport: "socket_mode";
    }
  | { readonly ok: false; readonly error: "forbidden" | "bot-token-refused" | "app-token-refused" | "unreachable"; readonly message: string; readonly code?: string }
  | { readonly ok: false; readonly error: "workspace-taken"; readonly message: string; readonly holder: SlackWorkspaceHolder };

/**
 * Connects a Slack workspace over Socket Mode (default, F-057/c1, F-167/c2): verifies both the bot
 * token (`auth.test`) and app-level token (`apps.connections.open`) BEFORE storing any secret,
 * enforces one installation per `(organizationId, teamId)` (Q396), stores every token as a
 * `SecretRef` only, and audits `slack.installed`.
 */
export const connectSlackSocketMode = async (
  deps: SlackInstallationDeps,
  scope: MemberScope,
  input: ConnectSlackSocketModeInput,
): Promise<ConnectSlackSocketModeResult> => {
  const admin = requireOrganizationAdmin(scope, scope.organizationId);
  if (!admin.ok) {
    return { ok: false, error: "forbidden", message: "Only an organization admin may connect Slack." };
  }
  const organizationId = scope.organizationId;

  const botCheck = await deps.slack.checkBotToken(input.botToken);
  switch (botCheck.kind) {
    case "ok":
      break;
    case "refused":
      return {
        ok: false,
        error: "bot-token-refused",
        code: sanitizeSlackCode(botCheck.code),
        message: `Slack refused the bot token (${sanitizeSlackCode(botCheck.code)}).`,
      };
    case "unreachable":
      return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
    default:
      return botCheck satisfies never;
  }

  const appCheck = await deps.slack.checkAppToken(input.appToken);
  switch (appCheck.kind) {
    case "ok":
      break;
    case "refused":
      return {
        ok: false,
        error: "app-token-refused",
        code: sanitizeSlackCode(appCheck.code),
        message: `Slack refused the app-level token (${sanitizeSlackCode(appCheck.code)}). Check that it has connections:write.`,
      };
    case "unreachable":
      return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
    default:
      return appCheck satisfies never;
  }

  const existingHolder = await workspaceHolderOf(deps.db, organizationId, botCheck.teamId);
  if (existingHolder !== null) {
    return {
      ok: false,
      error: "workspace-taken",
      holder: existingHolder,
      message: `${existingHolder.teamName ?? botCheck.teamName} is already connected to this organization.`,
    };
  }

  const createdRefs: SecretRef[] = [];
  const storeSecret = async (purpose: SlackSecretPurpose, value: string): Promise<SecretRef> => {
    const ref = await putSecret(deps, organizationId, purpose, value);
    createdRefs.push(ref);
    return ref;
  };

  try {
    const botTokenRef = await storeSecret(slackSecretPurposes.botToken, input.botToken);
    const appTokenRef = await storeSecret(slackSecretPurposes.appToken, input.appToken);
    const refreshTokenRef =
      input.refreshToken === undefined ? null : await storeSecret(slackSecretPurposes.refreshToken, input.refreshToken);
    const appTokenRefreshRef =
      input.appTokenRefresh === undefined ? null : await storeSecret(slackSecretPurposes.appTokenRefresh, input.appTokenRefresh);
    const clientSecretRef =
      input.clientSecret === undefined ? null : await storeSecret(slackSecretPurposes.clientSecret, input.clientSecret);

    const now = new Date(deps.clock.now());
    const agentSessionsEnabled = botCheck.scopes.length === 0 || botCheck.scopes.includes("assistant:write");

    const installationId = await deps.db.$transaction(async (tx): Promise<SlackInstallationId> => {
      const created = await tx.slackInstallation.create({
        data: {
          organizationId,
          state: "active",
          transport: "socket_mode",
          clientId: input.clientId ?? null,
          clientSecretSecretRef: clientSecretRef,
          botTokenSecretRef: botTokenRef,
          refreshTokenSecretRef: refreshTokenRef,
          appTokenSecretRef: appTokenRef,
          appTokenRefreshSecretRef: appTokenRefreshRef,
          tokenExpiresAt: input.tokenExpiresAt === undefined ? null : new Date(input.tokenExpiresAt),
          appTokenExpiresAt: input.appTokenExpiresAt === undefined ? null : new Date(input.appTokenExpiresAt),
          teamId: botCheck.teamId,
          teamName: botCheck.teamName,
          botUserId: botCheck.botUserId,
          appId: botCheck.appId,
          scopes: [...botCheck.scopes],
          agentSessionsEnabled,
          lastCheckedAt: now,
          lastError: null,
          installedByMemberId: scope.memberId,
        },
        select: { id: true },
      });
      const id = slackInstallationIdSchema.parse(created.id);
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: scope.memberId },
        action: "slack.installed",
        entity: "connection",
        entityId: id,
        data: { transport: "socket_mode", teamId: botCheck.teamId, scopeCount: botCheck.scopes.length },
      });
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: id });
      return id;
    });

    return {
      ok: true,
      installationId,
      teamId: botCheck.teamId,
      teamName: botCheck.teamName,
      botUserId: botCheck.botUserId,
      appId: botCheck.appId,
      scopes: botCheck.scopes,
      transport: "socket_mode",
    };
  } catch (error) {
    await dropSecrets(deps, organizationId, createdRefs);
    if (isUniqueViolation(error)) {
      const holder = await workspaceHolderOf(deps.db, organizationId, botCheck.teamId);
      if (holder !== null) {
        return {
          ok: false,
          error: "workspace-taken",
          holder,
          message: `${holder.teamName ?? botCheck.teamName} is already connected to this organization.`,
        };
      }
    }
    throw error;
  }
};

// ---------- OAuth v2 over HTTPS (HTTP mode or Socket Mode with OAuth, F-057/c1..c2, F-167/c2) ----------

export const startSlackOAuthInstallInputSchema = z.strictObject({
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().trim().min(8).max(4096),
  redirectUri: z.url({ protocol: /^https?$/ }),
  transport: z.enum(["socket_mode", "http"]).default("http"),
  /** Required when `transport` is `http`: HMAC-SHA256 signing secret. Never logged or returned. */
  signingSecret: z.string().trim().min(8).max(4096).optional(),
  /** Optional app-level token (`xapp-…`) when pairing OAuth v2 with Socket Mode. */
  appToken: z.string().trim().min(10).max(4096).optional(),
});
export type StartSlackOAuthInstallInput = z.infer<typeof startSlackOAuthInstallInputSchema>;

export type StartSlackOAuthInstallResult = UseCaseResult<
  {
    readonly installationId: SlackInstallationId;
    readonly authorizeUrl: string;
    /** Raw 32-byte state nonce for the redirect; only its SHA-256 hash is stored. */
    readonly state: string;
    readonly expiresAt: number;
  },
  "forbidden" | "invalid-input" | "app-token-refused" | "unreachable"
>;

/**
 * Starts Slack OAuth v2 install (org admin): generates a 32-byte state nonce, stores ONLY its
 * SHA-256 hash with a 10-minute TTL, stores `clientSecret` (and `signingSecret` / `appToken`) as
 * `SecretRef`s, and returns the Slack authorize URL.
 */
export const startSlackOAuthInstall = async (
  deps: SlackInstallationDeps,
  scope: MemberScope,
  input: StartSlackOAuthInstallInput,
): Promise<StartSlackOAuthInstallResult> => {
  const admin = requireOrganizationAdmin(scope, scope.organizationId);
  if (!admin.ok) {
    return { ok: false, error: "forbidden", message: "Only an organization admin may connect Slack." };
  }
  if (input.transport === "http" && input.signingSecret === undefined) {
    return { ok: false, error: "invalid-input", message: "HTTP mode requires the Slack signing secret." };
  }
  if (input.appToken !== undefined) {
    const appCheck = await deps.slack.checkAppToken(input.appToken);
    switch (appCheck.kind) {
      case "ok":
        break;
      case "refused":
        return {
          ok: false,
          error: "app-token-refused",
          message: `Slack refused the app-level token (${sanitizeSlackCode(appCheck.code)}).`,
        };
      case "unreachable":
        return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
      default:
        return appCheck satisfies never;
    }
  }

  const organizationId = scope.organizationId;
  const createdRefs: SecretRef[] = [];
  const storeSecret = async (purpose: SlackSecretPurpose, value: string): Promise<SecretRef> => {
    const ref = await putSecret(deps, organizationId, purpose, value);
    createdRefs.push(ref);
    return ref;
  };

  try {
    const clientSecretRef = await storeSecret(slackSecretPurposes.clientSecret, input.clientSecret);
    const signingSecretRef =
      input.signingSecret === undefined ? null : await storeSecret(slackSecretPurposes.signingSecret, input.signingSecret);
    const appTokenRef = input.appToken === undefined ? null : await storeSecret(slackSecretPurposes.appToken, input.appToken);

    const state = randomBytes(32).toString("base64url");
    const stateHash = sha256Hex(state);
    const expiresAt = deps.clock.now() + SLACK_OAUTH_STATE_TTL_MS;

    const installationId = await deps.db.$transaction(async (tx): Promise<SlackInstallationId> => {
      const created = await tx.slackInstallation.create({
        data: {
          organizationId,
          state: "pending",
          transport: input.transport,
          clientId: input.clientId,
          clientSecretSecretRef: clientSecretRef,
          signingSecretSecretRef: signingSecretRef,
          appTokenSecretRef: appTokenRef,
          oauthStateHash: stateHash,
          oauthStateExpiresAt: new Date(expiresAt),
          installedByMemberId: scope.memberId,
        },
        select: { id: true },
      });
      const id = slackInstallationIdSchema.parse(created.id);
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: id });
      return id;
    });

    const authorizeUrl = deps.slack.authorizeUrl({
      clientId: input.clientId,
      state,
      redirectUri: input.redirectUri,
    });

    return { ok: true, installationId, authorizeUrl, state, expiresAt };
  } catch (error) {
    await dropSecrets(deps, organizationId, createdRefs);
    throw error;
  }
};

export const completeSlackOAuthInstallInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema,
  code: z.string().trim().min(1).max(4096),
  state: z.string().trim().min(1).max(512),
  redirectUri: z.url({ protocol: /^https?$/ }),
});
export type CompleteSlackOAuthInstallInput = z.infer<typeof completeSlackOAuthInstallInputSchema>;

export type CompleteSlackOAuthInstallResult =
  | {
      readonly ok: true;
      readonly installationId: SlackInstallationId;
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId: string | null;
      readonly scopes: readonly string[];
      readonly transport: DbEnum.SlackTransport;
    }
  | {
      readonly ok: false;
      readonly error:
        | "forbidden"
        | "not-found"
        | "not-pending"
        | "invalid-state"
        | "state-expired"
        | "exchange-refused"
        | "unreachable"
        | "changed";
      readonly message: string;
    }
  | { readonly ok: false; readonly error: "workspace-taken"; readonly message: string; readonly holder: SlackWorkspaceHolder };

/**
 * Completes Slack OAuth v2 install: checks state hash (timing-safe) and 10-minute TTL, exchanges
 * the code via `kit.exchangeOAuthCode`, enforces `(organizationId, teamId)` uniqueness, stores bot
 * and optional refresh tokens as `SecretRef`s, activates the installation, and audits `slack.installed`.
 */
export const completeSlackOAuthInstall = async (
  deps: SlackInstallationDeps,
  scope: MemberScope,
  input: CompleteSlackOAuthInstallInput,
): Promise<CompleteSlackOAuthInstallResult> => {
  const admin = requireOrganizationAdmin(scope, scope.organizationId);
  if (!admin.ok) {
    return { ok: false, error: "forbidden", message: "Only an organization admin may connect Slack." };
  }
  const organizationId = scope.organizationId;
  const row = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId },
  });
  if (row === null) {
    return { ok: false, error: "not-found", message: "No such Slack installation." };
  }
  if (row.state !== "pending") {
    return { ok: false, error: "not-pending", message: "This Slack installation is no longer pending." };
  }
  if (row.oauthStateHash === null || row.oauthStateExpiresAt === null) {
    return { ok: false, error: "invalid-state", message: "The Slack install state is invalid." };
  }
  if (!equalHexHash(sha256Hex(input.state), row.oauthStateHash)) {
    return { ok: false, error: "invalid-state", message: "The Slack install state does not match." };
  }
  const now = deps.clock.now();
  if (now > row.oauthStateExpiresAt.getTime()) {
    return { ok: false, error: "state-expired", message: "The Slack install link expired. Start again." };
  }
  const clientSecretRef = refOf(row.clientSecretSecretRef);
  if (row.clientId === null || clientSecretRef === null) {
    return { ok: false, error: "invalid-state", message: "This pending Slack installation has no OAuth credentials." };
  }
  const clientSecret = await deps.adapters.secretStore.get(organizationId, clientSecretRef);
  if (!clientSecret.ok) {
    return { ok: false, error: "invalid-state", message: "The stored Slack client secret could not be read." };
  }

  const exchanged = await deps.slack.exchangeOAuthCode({
    clientId: row.clientId,
    clientSecret: clientSecret.value,
    code: input.code,
    redirectUri: input.redirectUri,
  });
  switch (exchanged.kind) {
    case "ok":
      break;
    case "refused":
      return {
        ok: false,
        error: "exchange-refused",
        message: `Slack refused the OAuth exchange (${sanitizeSlackCode(exchanged.code)}).`,
      };
    case "unreachable":
      return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
    default:
      return exchanged satisfies never;
  }

  const existingHolder = await workspaceHolderOf(deps.db, organizationId, exchanged.teamId, input.installationId);
  if (existingHolder !== null) {
    return {
      ok: false,
      error: "workspace-taken",
      holder: existingHolder,
      message: `${existingHolder.teamName ?? exchanged.teamName} is already connected to this organization.`,
    };
  }

  const createdRefs: SecretRef[] = [];
  const storeSecret = async (purpose: SlackSecretPurpose, value: string): Promise<SecretRef> => {
    const ref = await putSecret(deps, organizationId, purpose, value);
    createdRefs.push(ref);
    return ref;
  };

  try {
    const botTokenRef = await storeSecret(slackSecretPurposes.botToken, exchanged.accessToken);
    const refreshTokenRef =
      exchanged.refreshToken === null ? null : await storeSecret(slackSecretPurposes.refreshToken, exchanged.refreshToken);
    const agentSessionsEnabled = exchanged.scopes.length === 0 || exchanged.scopes.includes("assistant:write");

    const updated = await deps.db.$transaction(async (tx): Promise<boolean> => {
      const current = await tx.slackInstallation.findFirst({ where: { id: input.installationId, organizationId } });
      if (current?.state !== "pending" || current.oauthStateHash !== row.oauthStateHash) {
        return false;
      }
      const moved = transitionSlackInstallation(slackStateOf(current), {
        type: "activate",
        teamId: exchanged.teamId,
        teamName: exchanged.teamName,
        agentSessionsEnabled,
      });
      if (!moved.ok) {
        return false;
      }
      await tx.slackInstallation.update({
        where: { id: current.id },
        data: {
          state: "active",
          botTokenSecretRef: botTokenRef,
          refreshTokenSecretRef: refreshTokenRef,
          tokenExpiresAt: exchanged.expiresAt === null ? null : new Date(exchanged.expiresAt),
          teamId: exchanged.teamId,
          teamName: exchanged.teamName,
          botUserId: exchanged.botUserId,
          appId: exchanged.appId,
          scopes: [...exchanged.scopes],
          agentSessionsEnabled,
          oauthStateHash: null,
          oauthStateExpiresAt: null,
          lastCheckedAt: new Date(now),
          lastError: null,
        },
      });
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: scope.memberId },
        action: "slack.installed",
        entity: "connection",
        entityId: input.installationId,
        data: { transport: current.transport, teamId: exchanged.teamId, scopeCount: exchanged.scopes.length },
      });
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
      return true;
    });

    if (!updated) {
      await dropSecrets(deps, organizationId, createdRefs);
      return { ok: false, error: "changed", message: "This Slack installation changed meanwhile. Start again." };
    }

    return {
      ok: true,
      installationId: input.installationId,
      teamId: exchanged.teamId,
      teamName: exchanged.teamName,
      botUserId: exchanged.botUserId,
      appId: exchanged.appId,
      scopes: exchanged.scopes,
      transport: row.transport,
    };
  } catch (error) {
    await dropSecrets(deps, organizationId, createdRefs);
    if (isUniqueViolation(error)) {
      const holder = await workspaceHolderOf(deps.db, organizationId, exchanged.teamId, input.installationId);
      if (holder !== null) {
        return {
          ok: false,
          error: "workspace-taken",
          holder,
          message: `${holder.teamName ?? exchanged.teamName} is already connected to this organization.`,
        };
      }
    }
    throw error;
  }
};

// ---------- rotating token refresh (F-057/c7) ----------

export type RefreshSlackTokensInput = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  /** Which token(s) to check/refresh: defaults to `"both"`. */
  readonly target?: "bot" | "app" | "both";
  /** `OSTRA_SLACK_TOKEN_REFRESH_MINUTES`, default 10. */
  readonly refreshWindowMinutes?: number;
  /** Refresh immediately regardless of expiry timestamp (e.g. once after `token_expired`). */
  readonly force?: boolean;
};

export type RefreshSlackTokensResult = UseCaseResult<
  {
    readonly installationId: SlackInstallationId;
    readonly botRefreshed: boolean;
    readonly appRefreshed: boolean;
  },
  "not-found" | "not-active" | "no-refresh-token" | "refused" | "unreachable"
>;

/**
 * Refreshes rotating bot and/or app-level tokens within `refreshWindowMinutes` (default 10) of
 * expiry or immediately when `force: true` (after `token_expired`). Writes the new access token and
 * single-use refresh token in one transaction, deletes the replaced secrets after commit, and marks
 * the installation `failed` + audits `slack.failed` if Slack refuses the refresh (F-057/c7).
 */
export const refreshSlackTokens = async (
  deps: SlackInstallationDeps,
  input: RefreshSlackTokensInput,
): Promise<RefreshSlackTokensResult> => {
  const organizationId = organizationIdSchema.parse(input.organizationId);
  const row = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId },
  });
  if (row === null) {
    return { ok: false, error: "not-found", message: "No such Slack installation." };
  }
  if (row.state !== "active") {
    return { ok: false, error: "not-active", message: "Only an active Slack installation can refresh tokens." };
  }

  const now = deps.clock.now();
  const windowMs = (input.refreshWindowMinutes ?? SLACK_TOKEN_REFRESH_MINUTES_DEFAULT) * 60_000;
  const force = input.force === true;
  const target = input.target ?? "both";

  const wantsBot =
    (target === "bot" || target === "both") &&
    row.refreshTokenSecretRef !== null &&
    (force || (row.tokenExpiresAt !== null && row.tokenExpiresAt.getTime() <= now + windowMs));
  const wantsApp =
    (target === "app" || target === "both") &&
    row.appTokenRefreshSecretRef !== null &&
    (force || (row.appTokenExpiresAt !== null && row.appTokenExpiresAt.getTime() <= now + windowMs));

  if (!wantsBot && !wantsApp) {
    if (force && ((target === "bot" && row.refreshTokenSecretRef === null) || (target === "app" && row.appTokenRefreshSecretRef === null) || (target === "both" && row.refreshTokenSecretRef === null && row.appTokenRefreshSecretRef === null))) {
      return { ok: false, error: "no-refresh-token", message: "This Slack installation has no refresh token." };
    }
    return { ok: true, installationId: input.installationId, botRefreshed: false, appRefreshed: false };
  }

  const failInstallation = async (reason: string): Promise<RefreshSlackTokensResult> => {
    await deps.db.$transaction(async (tx) => {
      const current = await tx.slackInstallation.findFirst({ where: { id: row.id, organizationId } });
      if (current?.state !== "active") {
        return;
      }
      await tx.slackInstallation.update({
        where: { id: current.id },
        data: { state: "failed", lastError: reason.slice(0, 500), lastCheckedAt: new Date(now) },
      });
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "system", id: null },
        action: "slack.failed",
        entity: "connection",
        entityId: input.installationId,
        data: { reason },
      });
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
    });
    return { ok: false, error: "refused", message: `Slack refused token refresh (${reason}).` };
  };

  let botNewAccess: string | null = null;
  let botNewRefresh: string | null = null;
  let botNewExpiresAt: number | null = null;

  if (wantsBot) {
    const refreshRef = refOf(row.refreshTokenSecretRef);
    const clientSecretRef = refOf(row.clientSecretSecretRef);
    if (refreshRef === null || row.clientId === null || clientSecretRef === null) {
      return { ok: false, error: "no-refresh-token", message: "Missing credentials to refresh Slack bot token." };
    }
    const [refreshSecret, clientSecret] = await Promise.all([
      deps.adapters.secretStore.get(organizationId, refreshRef),
      deps.adapters.secretStore.get(organizationId, clientSecretRef),
    ]);
    if (!refreshSecret.ok || !clientSecret.ok) {
      return { ok: false, error: "no-refresh-token", message: "Could not read stored Slack refresh credentials." };
    }
    const refreshed = await deps.slack.refreshBotToken({
      clientId: row.clientId,
      clientSecret: clientSecret.value,
      refreshToken: refreshSecret.value,
    });
    switch (refreshed.kind) {
      case "ok":
        botNewAccess = refreshed.accessToken;
        botNewRefresh = refreshed.refreshToken;
        botNewExpiresAt = refreshed.expiresAt;
        break;
      case "refused":
        return failInstallation(`bot-token-refresh-refused:${sanitizeSlackCode(refreshed.code)}`);
      case "unreachable":
        return { ok: false, error: "unreachable", message: "Slack did not answer during bot token refresh." };
      default:
        return refreshed satisfies never;
    }
  }

  let appNewToken: string | null = null;
  let appNewRefresh: string | null = null;
  let appNewExpiresAt: number | null = null;

  if (wantsApp) {
    const appRefreshRef = refOf(row.appTokenRefreshSecretRef);
    if (appRefreshRef === null) {
      return { ok: false, error: "no-refresh-token", message: "Missing Slack app-level refresh token." };
    }
    const appRefreshSecret = await deps.adapters.secretStore.get(organizationId, appRefreshRef);
    if (!appRefreshSecret.ok) {
      return { ok: false, error: "no-refresh-token", message: "Could not read stored Slack app-level refresh token." };
    }
    const refreshed = await deps.slack.refreshAppToken({ refreshToken: appRefreshSecret.value });
    switch (refreshed.kind) {
      case "ok":
        appNewToken = refreshed.appToken;
        appNewRefresh = refreshed.refreshToken;
        appNewExpiresAt = refreshed.expiresAt;
        break;
      case "refused":
        return failInstallation(`app-token-refresh-refused:${sanitizeSlackCode(refreshed.code)}`);
      case "unreachable":
        return { ok: false, error: "unreachable", message: "Slack did not answer during app-level token refresh." };
      default:
        return refreshed satisfies never;
    }
  }

  const createdRefs: SecretRef[] = [];
  const replacedRefs: (string | null)[] = [];
  const storeSecret = async (purpose: SlackSecretPurpose, value: string): Promise<SecretRef> => {
    const ref = await putSecret(deps, organizationId, purpose, value);
    createdRefs.push(ref);
    return ref;
  };

  try {
    const updateData: Prisma.SlackInstallationUpdateManyMutationInput = {
      lastCheckedAt: new Date(now),
      lastError: null,
    };

    if (botNewAccess !== null) {
      updateData.botTokenSecretRef = await storeSecret(slackSecretPurposes.botToken, botNewAccess);
      replacedRefs.push(row.botTokenSecretRef);
      if (botNewRefresh !== null) {
        updateData.refreshTokenSecretRef = await storeSecret(slackSecretPurposes.refreshToken, botNewRefresh);
        replacedRefs.push(row.refreshTokenSecretRef);
      }
      updateData.tokenExpiresAt = botNewExpiresAt === null ? null : new Date(botNewExpiresAt);
    }

    if (appNewToken !== null) {
      updateData.appTokenSecretRef = await storeSecret(slackSecretPurposes.appToken, appNewToken);
      replacedRefs.push(row.appTokenSecretRef);
      if (appNewRefresh !== null) {
        updateData.appTokenRefreshSecretRef = await storeSecret(slackSecretPurposes.appTokenRefresh, appNewRefresh);
        replacedRefs.push(row.appTokenRefreshSecretRef);
      }
      updateData.appTokenExpiresAt = appNewExpiresAt === null ? null : new Date(appNewExpiresAt);
    }

    const saved = await deps.db.$transaction(async (tx): Promise<boolean> => {
      const result = await tx.slackInstallation.updateMany({
        where: {
          id: row.id,
          organizationId,
          state: "active",
          botTokenSecretRef: row.botTokenSecretRef,
          refreshTokenSecretRef: row.refreshTokenSecretRef,
          appTokenSecretRef: row.appTokenSecretRef,
          appTokenRefreshSecretRef: row.appTokenRefreshSecretRef,
        },
        data: updateData,
      });
      if (result.count !== 1) {
        return false;
      }
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "system", id: null },
        action: "slack.token-refreshed",
        entity: "connection",
        entityId: input.installationId,
        data: { botRefreshed: botNewAccess !== null, appRefreshed: appNewToken !== null },
      });
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
      return true;
    });

    if (!saved) {
      await dropSecrets(deps, organizationId, createdRefs);
      return { ok: true, installationId: input.installationId, botRefreshed: false, appRefreshed: false };
    }
    await dropSecrets(deps, organizationId, replacedRefs);
    return {
      ok: true,
      installationId: input.installationId,
      botRefreshed: botNewAccess !== null,
      appRefreshed: appNewToken !== null,
    };
  } catch (error) {
    await dropSecrets(deps, organizationId, createdRefs);
    throw error;
  }
};

// ---------- recheck, disable agent sessions, disconnect ----------

export const recheckSlackInstallationInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema,
});
export type RecheckSlackInstallationInput = z.infer<typeof recheckSlackInstallationInputSchema>;

export type RecheckSlackInstallationResult = UseCaseResult<
  {
    readonly installationId: SlackInstallationId;
    readonly state: DbEnum.SlackInstallState;
    readonly teamName: string | null;
    readonly scopes: readonly string[];
  },
  "forbidden" | "not-found" | "not-ready" | "unreachable"
>;

/** Re-checks the saved bot token (and app-level token for Socket Mode) via `SlackConnectKit`. */
export const recheckSlackInstallation = async (
  deps: SlackInstallationDeps,
  scope: MemberScope,
  input: RecheckSlackInstallationInput,
): Promise<RecheckSlackInstallationResult> => {
  const admin = requireOrganizationAdmin(scope, scope.organizationId);
  if (!admin.ok) {
    return { ok: false, error: "forbidden", message: "Only an organization admin may check Slack." };
  }
  const organizationId = scope.organizationId;
  const row = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId, state: { not: "revoked" } },
  });
  if (row === null) {
    return { ok: false, error: "not-found", message: "No such Slack installation." };
  }
  const botRef = refOf(row.botTokenSecretRef);
  if (botRef === null) {
    return { ok: false, error: "not-ready", message: "This Slack installation has no bot token yet." };
  }
  const botSecret = await deps.adapters.secretStore.get(organizationId, botRef);
  if (!botSecret.ok) {
    return { ok: false, error: "not-ready", message: "The stored Slack bot token could not be read." };
  }

  const now = new Date(deps.clock.now());
  const botCheck = await deps.slack.checkBotToken(botSecret.value);
  if (botCheck.kind === "unreachable") {
    return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
  }

  let appFailure: string | null = null;
  if (botCheck.kind === "ok" && row.transport === "socket_mode") {
    const appRef = refOf(row.appTokenSecretRef);
    if (appRef === null) {
      appFailure = "missing_app_token";
    } else {
      const appSecret = await deps.adapters.secretStore.get(organizationId, appRef);
      if (!appSecret.ok) {
        appFailure = "unreadable_app_token";
      } else {
        const appCheck = await deps.slack.checkAppToken(appSecret.value);
        if (appCheck.kind === "unreachable") {
          return { ok: false, error: "unreachable", message: "Slack did not answer. Try again in a moment." };
        }
        if (appCheck.kind === "refused") {
          appFailure = `app-token-refused:${sanitizeSlackCode(appCheck.code)}`;
        }
      }
    }
  }

  if (botCheck.kind === "refused" || appFailure !== null) {
    const reason = botCheck.kind === "refused" ? `bot-token-refused:${sanitizeSlackCode(botCheck.code)}` : (appFailure ?? "token-refused");
    const state = await deps.db.$transaction(async (tx): Promise<DbEnum.SlackInstallState> => {
      const current = await tx.slackInstallation.findFirst({ where: { id: row.id, organizationId } });
      if (current === null || current.state === "revoked") {
        return current?.state ?? "revoked";
      }
      const nextState: DbEnum.SlackInstallState = current.state === "active" || current.state === "failed" ? "failed" : current.state;
      await tx.slackInstallation.update({
        where: { id: current.id },
        data: { state: nextState, lastCheckedAt: now, lastError: reason.slice(0, 500) },
      });
      if (current.state === "active") {
        await deps.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: scope.memberId },
          action: "slack.failed",
          entity: "connection",
          entityId: input.installationId,
          data: { reason },
        });
      }
      await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
      return nextState;
    });
    return { ok: true, installationId: input.installationId, state, teamName: row.teamName, scopes: row.scopes };
  }

  const state = await deps.db.$transaction(async (tx): Promise<DbEnum.SlackInstallState> => {
    const current = await tx.slackInstallation.findFirst({ where: { id: row.id, organizationId } });
    if (current === null || current.state === "revoked") {
      return current?.state ?? "revoked";
    }
    const nextState: DbEnum.SlackInstallState = current.state === "failed" ? "active" : current.state;
    await tx.slackInstallation.update({
      where: { id: current.id },
      data: {
        state: nextState,
        teamName: botCheck.teamName,
        botUserId: botCheck.botUserId,
        appId: botCheck.appId,
        scopes: [...botCheck.scopes],
        lastCheckedAt: now,
        lastError: null,
      },
    });
    await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
    return nextState;
  });

  return { ok: true, installationId: input.installationId, state, teamName: botCheck.teamName, scopes: botCheck.scopes };
};

export const disableSlackAgentSessionsInputSchema = z.strictObject({
  organizationId: organizationIdSchema,
  installationId: slackInstallationIdSchema,
  reason: z.enum(slackAgentSessionDisableReasons),
});
export type DisableSlackAgentSessionsInput = z.infer<typeof disableSlackAgentSessionsInputSchema>;

/**
 * Permanently disables Slack agent-session calls on an installation when Slack answers
 * `feature_disabled`, `missing_scope`, or `not_allowed_token_type` (F-170/c6). Idempotent.
 */
export const disableSlackAgentSessions = async (
  deps: Pick<SlackInstallationDeps, "db" | "notices">,
  input: DisableSlackAgentSessionsInput,
): Promise<UseCaseResult<{ readonly installationId: SlackInstallationId; readonly changed: boolean }, "not-found">> =>
  deps.db.$transaction(async (tx) => {
    const row = await tx.slackInstallation.findFirst({
      where: { id: input.installationId, organizationId: input.organizationId },
      select: { id: true, agentSessionsEnabled: true },
    });
    if (row === null) {
      return { ok: false, error: "not-found", message: "No such Slack installation." } as const;
    }
    if (!row.agentSessionsEnabled) {
      return { ok: true, installationId: input.installationId, changed: false } as const;
    }
    await tx.slackInstallation.update({
      where: { id: row.id },
      data: { agentSessionsEnabled: false },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      entity: "connection",
      entityId: input.installationId,
    });
    return { ok: true, installationId: input.installationId, changed: true } as const;
  });

export const disconnectSlackInstallationInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema,
});
export type DisconnectSlackInstallationInput = z.infer<typeof disconnectSlackInstallationInputSchema>;

export type DisconnectSlackInstallationResult = UseCaseResult<
  { readonly installationId: SlackInstallationId; readonly deletedSecrets: number },
  "forbidden" | "not-found" | "already-revoked"
>;

/**
 * Disconnects a Slack installation (org admin, F-057/c2): marks it `revoked`, clears every secret
 * reference column and `teamId` (so the workspace may be reconnected later) while keeping `teamName`
 * for history, deletes every secret it held from the secret store, and audits `slack.disconnected`.
 */
export const disconnectSlackInstallation = async (
  deps: Pick<SlackInstallationDeps, "db" | "adapters" | "audit" | "notices" | "clock">,
  scope: MemberScope,
  input: DisconnectSlackInstallationInput,
): Promise<DisconnectSlackInstallationResult> => {
  const admin = requireOrganizationAdmin(scope, scope.organizationId);
  if (!admin.ok) {
    return { ok: false, error: "forbidden", message: "Only an organization admin may disconnect Slack." };
  }
  const organizationId = scope.organizationId;
  const now = deps.clock.now();

  const outcome = await deps.db.$transaction(async (tx) => {
    const row = await tx.slackInstallation.findFirst({
      where: { id: input.installationId, organizationId },
    });
    if (row === null) {
      return { ok: false as const, error: "not-found" as const, message: "No such Slack installation." };
    }
    const moved = transitionSlackInstallation(slackStateOf(row), { type: "revoke", at: now });
    if (!moved.ok) {
      return { ok: false as const, error: "already-revoked" as const, message: "This Slack installation is already disconnected." };
    }
    const refsToDelete = [
      row.clientSecretSecretRef,
      row.botTokenSecretRef,
      row.refreshTokenSecretRef,
      row.appTokenSecretRef,
      row.appTokenRefreshSecretRef,
      row.signingSecretSecretRef,
    ];
    await tx.slackInstallation.update({
      where: { id: row.id },
      data: {
        state: "revoked",
        revokedAt: new Date(now),
        teamId: null,
        clientSecretSecretRef: null,
        botTokenSecretRef: null,
        refreshTokenSecretRef: null,
        appTokenSecretRef: null,
        appTokenRefreshSecretRef: null,
        signingSecretSecretRef: null,
        oauthStateHash: null,
        oauthStateExpiresAt: null,
        tokenExpiresAt: null,
        appTokenExpiresAt: null,
      },
    });
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId: null,
      actor: { kind: "member", id: scope.memberId },
      action: "slack.disconnected",
      entity: "connection",
      entityId: input.installationId,
      data: { teamId: row.teamId, transport: row.transport },
    });
    await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "connection", entityId: input.installationId });
    return { ok: true as const, refsToDelete };
  });

  if (!outcome.ok) {
    return outcome;
  }

  let deletedSecrets = 0;
  for (const value of outcome.refsToDelete) {
    const ref = refOf(value);
    if (ref !== null) {
      const deleted = await deps.adapters.secretStore.delete(organizationId, ref);
      if (deleted.ok) {
        deletedSecrets += 1;
      }
    }
  }

  return { ok: true, installationId: input.installationId, deletedSecrets };
};
