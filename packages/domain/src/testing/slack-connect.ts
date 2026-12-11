import { randomUUID } from "node:crypto";

import type {
  SlackAppTokenCheckResult,
  SlackAppTokenRefreshResult,
  SlackBotCheckResult,
  SlackBotTokenRefreshResult,
  SlackConnectKit,
  SlackOAuthExchangeResult,
  SlackUserLookupResult,
  SlackWorkspaceUser,
} from "../use-cases/slack-installation.ts";

// A fake `SlackConnectKit` (spec section 8, milestone 15 ticket 04) for pure domain & API tests
// without sockets. Supports multiple workspaces, valid/refused/unreachable bot & app tokens, OAuth
// code exchanges, single-use rotating bot & app refresh tokens, and `users.lookupByEmail` /
// `users.info` with `isEmailConfirmed`, `isRestricted`, `isUltraRestricted`, `isBot`, `deleted`
// and `isStranger`. Records every call for assertions. Vitest only.

export type FakeSlackBotTokenEntry =
  | {
      readonly kind: "ok";
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId?: string | null;
      readonly scopes?: readonly string[];
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type FakeSlackAppTokenEntry =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type FakeSlackOAuthCodeEntry =
  | {
      readonly kind: "ok";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly accessToken: string;
      readonly refreshToken?: string | null;
      readonly expiresAt?: number | null;
      readonly teamId: string;
      readonly teamName: string;
      readonly botUserId: string;
      readonly appId?: string | null;
      readonly scopes?: readonly string[];
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type FakeSlackBotRefreshEntry =
  | {
      readonly kind: "ok";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly nextAccessToken: string;
      readonly nextRefreshToken?: string | null;
      readonly nextExpiresAt?: number | null;
      readonly teamId?: string;
      readonly teamName?: string;
      readonly botUserId?: string;
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type FakeSlackAppRefreshEntry =
  | {
      readonly kind: "ok";
      readonly nextAppToken: string;
      readonly nextRefreshToken?: string | null;
      readonly nextExpiresAt?: number | null;
    }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "unreachable" };

export type FakeSlackConnectCall =
  | { readonly method: "checkBotToken"; readonly botToken: string }
  | { readonly method: "checkAppToken"; readonly appToken: string }
  | { readonly method: "exchangeOAuthCode"; readonly clientId: string; readonly code: string }
  | { readonly method: "refreshBotToken"; readonly clientId: string; readonly refreshToken: string }
  | { readonly method: "refreshAppToken"; readonly refreshToken: string }
  | { readonly method: "lookupUserByEmail"; readonly botToken: string; readonly email: string }
  | { readonly method: "getUserInfo"; readonly botToken: string; readonly userId: string };

export type FakeSlackConnectKit = {
  readonly kit: SlackConnectKit;
  readonly botToken: (token: string, entry: FakeSlackBotTokenEntry) => void;
  readonly appToken: (token: string, entry: FakeSlackAppTokenEntry) => void;
  readonly oauthCode: (code: string, entry: FakeSlackOAuthCodeEntry) => void;
  readonly botRefresh: (refreshToken: string, entry: FakeSlackBotRefreshEntry) => void;
  readonly appRefresh: (refreshToken: string, entry: FakeSlackAppRefreshEntry) => void;
  readonly user: (input: {
    readonly email?: string;
    readonly slackUserId: string;
    readonly teamId: string;
    readonly displayName?: string | null;
    readonly isEmailConfirmed?: boolean;
    readonly isRestricted?: boolean;
    readonly isUltraRestricted?: boolean;
    readonly isBot?: boolean;
    readonly deleted?: boolean;
    readonly isStranger?: boolean;
  }) => void;
  readonly calls: readonly FakeSlackConnectCall[];
};

const DEFAULT_SCOPES = ["chat:write", "app_mentions:read", "im:history", "users:read", "users:read.email", "assistant:write"] as const;

export const createFakeSlackConnectKit = (): FakeSlackConnectKit => {
  const botTokens = new Map<string, FakeSlackBotTokenEntry>();
  const appTokens = new Map<string, FakeSlackAppTokenEntry>();
  const oauthCodes = new Map<string, FakeSlackOAuthCodeEntry>();
  const botRefreshes = new Map<string, FakeSlackBotRefreshEntry>();
  const appRefreshes = new Map<string, FakeSlackAppRefreshEntry>();
  const usersByEmail = new Map<string, SlackWorkspaceUser>();
  const usersById = new Map<string, SlackWorkspaceUser>();
  const calls: FakeSlackConnectCall[] = [];

  const checkBotToken = (botToken: string): Promise<SlackBotCheckResult> => {
    calls.push({ method: "checkBotToken", botToken });
    const entry = botTokens.get(botToken);
    if (entry === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_auth" });
    }
    switch (entry.kind) {
      case "ok":
        return Promise.resolve({
          kind: "ok",
          teamId: entry.teamId,
          teamName: entry.teamName,
          botUserId: entry.botUserId,
          appId: entry.appId ?? `A_${entry.teamId}`,
          scopes: entry.scopes ?? DEFAULT_SCOPES,
        });
      case "refused":
        return Promise.resolve({ kind: "refused", code: entry.code });
      case "unreachable":
        return Promise.resolve({ kind: "unreachable" });
      default:
        return entry satisfies never;
    }
  };

  const checkAppToken = (appToken: string): Promise<SlackAppTokenCheckResult> => {
    calls.push({ method: "checkAppToken", appToken });
    const entry = appTokens.get(appToken);
    if (entry === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_auth" });
    }
    return Promise.resolve(entry);
  };

  const authorizeUrl = (input: { readonly clientId: string; readonly state: string; readonly redirectUri: string }): string =>
    `https://slack.com/oauth/v2/authorize?client_id=${encodeURIComponent(input.clientId)}&state=${encodeURIComponent(input.state)}&redirect_uri=${encodeURIComponent(input.redirectUri)}`;

  const exchangeOAuthCode = (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly code: string;
    readonly redirectUri: string;
  }): Promise<SlackOAuthExchangeResult> => {
    calls.push({ method: "exchangeOAuthCode", clientId: input.clientId, code: input.code });
    const entry = oauthCodes.get(input.code);
    if (entry === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_code" });
    }
    oauthCodes.delete(input.code);
    switch (entry.kind) {
      case "ok":
        if (entry.clientId !== input.clientId || entry.clientSecret !== input.clientSecret) {
          return Promise.resolve({ kind: "refused", code: "bad_client_secret" });
        }
        botTokens.set(entry.accessToken, {
          kind: "ok",
          teamId: entry.teamId,
          teamName: entry.teamName,
          botUserId: entry.botUserId,
          appId: entry.appId ?? null,
          scopes: entry.scopes ?? DEFAULT_SCOPES,
        });
        return Promise.resolve({
          kind: "ok",
          accessToken: entry.accessToken,
          refreshToken: entry.refreshToken ?? null,
          expiresAt: entry.expiresAt ?? null,
          teamId: entry.teamId,
          teamName: entry.teamName,
          botUserId: entry.botUserId,
          appId: entry.appId ?? `A_${entry.teamId}`,
          scopes: entry.scopes ?? DEFAULT_SCOPES,
        });
      case "refused":
        return Promise.resolve({ kind: "refused", code: entry.code });
      case "unreachable":
        return Promise.resolve({ kind: "unreachable" });
      default:
        return entry satisfies never;
    }
  };

  const refreshBotToken = (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly refreshToken: string;
  }): Promise<SlackBotTokenRefreshResult> => {
    calls.push({ method: "refreshBotToken", clientId: input.clientId, refreshToken: input.refreshToken });
    const entry = botRefreshes.get(input.refreshToken);
    if (entry === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_refresh_token" });
    }
    // Single-use refresh token semantics (ADR 0078).
    botRefreshes.delete(input.refreshToken);
    switch (entry.kind) {
      case "ok":
        if (entry.clientId !== input.clientId || entry.clientSecret !== input.clientSecret) {
          return Promise.resolve({ kind: "refused", code: "bad_client_secret" });
        }
        botTokens.set(entry.nextAccessToken, {
          kind: "ok",
          teamId: entry.teamId ?? "T_REFRESHED",
          teamName: entry.teamName ?? "Refreshed Workspace",
          botUserId: entry.botUserId ?? "U_BOT",
        });
        return Promise.resolve({
          kind: "ok",
          accessToken: entry.nextAccessToken,
          refreshToken: entry.nextRefreshToken ?? `xoxe-1-${randomUUID()}`,
          expiresAt: entry.nextExpiresAt ?? null,
        });
      case "refused":
        return Promise.resolve({ kind: "refused", code: entry.code });
      case "unreachable":
        return Promise.resolve({ kind: "unreachable" });
      default:
        return entry satisfies never;
    }
  };

  const refreshAppToken = (input: { readonly refreshToken: string }): Promise<SlackAppTokenRefreshResult> => {
    calls.push({ method: "refreshAppToken", refreshToken: input.refreshToken });
    const entry = appRefreshes.get(input.refreshToken);
    if (entry === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_refresh_token" });
    }
    // Single-use refresh token semantics.
    appRefreshes.delete(input.refreshToken);
    switch (entry.kind) {
      case "ok":
        appTokens.set(entry.nextAppToken, { kind: "ok" });
        return Promise.resolve({
          kind: "ok",
          appToken: entry.nextAppToken,
          refreshToken: entry.nextRefreshToken ?? `xoxe-app-${randomUUID()}`,
          expiresAt: entry.nextExpiresAt ?? null,
        });
      case "refused":
        return Promise.resolve({ kind: "refused", code: entry.code });
      case "unreachable":
        return Promise.resolve({ kind: "unreachable" });
      default:
        return entry satisfies never;
    }
  };

  const lookupUserByEmail = (input: { readonly botToken: string; readonly email: string }): Promise<SlackUserLookupResult> => {
    calls.push({ method: "lookupUserByEmail", botToken: input.botToken, email: input.email });
    const bot = botTokens.get(input.botToken);
    if (bot === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_auth" });
    }
    if (bot.kind === "refused") {
      return Promise.resolve({ kind: "refused", code: bot.code });
    }
    if (bot.kind === "unreachable") {
      return Promise.resolve({ kind: "unreachable" });
    }
    const found = usersByEmail.get(`${bot.teamId}:${input.email.toLowerCase()}`);
    return Promise.resolve(found === undefined ? { kind: "not-found" } : { kind: "found", user: found });
  };

  const getUserInfo = (input: { readonly botToken: string; readonly userId: string }): Promise<SlackUserLookupResult> => {
    calls.push({ method: "getUserInfo", botToken: input.botToken, userId: input.userId });
    const bot = botTokens.get(input.botToken);
    if (bot === undefined) {
      return Promise.resolve({ kind: "refused", code: "invalid_auth" });
    }
    if (bot.kind === "refused") {
      return Promise.resolve({ kind: "refused", code: bot.code });
    }
    if (bot.kind === "unreachable") {
      return Promise.resolve({ kind: "unreachable" });
    }
    const found = usersById.get(`${bot.teamId}:${input.userId}`);
    return Promise.resolve(found === undefined ? { kind: "not-found" } : { kind: "found", user: found });
  };

  const kit: SlackConnectKit = {
    checkBotToken,
    checkAppToken,
    authorizeUrl,
    exchangeOAuthCode,
    refreshBotToken,
    refreshAppToken,
    lookupUserByEmail,
    getUserInfo,
  };

  return {
    kit,
    botToken: (token, entry) => {
      botTokens.set(token, entry);
    },
    appToken: (token, entry) => {
      appTokens.set(token, entry);
    },
    oauthCode: (code, entry) => {
      oauthCodes.set(code, entry);
    },
    botRefresh: (refreshToken, entry) => {
      botRefreshes.set(refreshToken, entry);
    },
    appRefresh: (refreshToken, entry) => {
      appRefreshes.set(refreshToken, entry);
    },
    user: (input) => {
      const record: SlackWorkspaceUser = {
        slackUserId: input.slackUserId,
        teamId: input.teamId,
        displayName: input.displayName ?? null,
        isEmailConfirmed: input.isEmailConfirmed ?? true,
        isRestricted: input.isRestricted ?? false,
        isUltraRestricted: input.isUltraRestricted ?? false,
        isBot: input.isBot ?? false,
        deleted: input.deleted ?? false,
        isStranger: input.isStranger ?? false,
      };
      usersById.set(`${input.teamId}:${input.slackUserId}`, record);
      if (input.email !== undefined) {
        usersByEmail.set(`${input.teamId}:${input.email.toLowerCase()}`, record);
      }
    },
    calls,
  };
};
