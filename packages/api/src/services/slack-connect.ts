import {
  DEFAULT_SLACK_API_URL,
  slackAuthorizeUrl,
  slackCheck,
  slackExchangeCode,
  slackListChannels,
  slackLookupByEmail,
  slackOpenConnection,
  slackPostMessage,
  slackRefresh,
  slackRefreshAppToken,
  slackUserInfo,
} from "@ostra/adapter-slack";
import type { SlackApiResult, SlackUser } from "@ostra/adapter-slack";
import { systemClock } from "@ostra/domain";
import type {
  Clock,
  SlackAppTokenCheckResult,
  SlackAppTokenRefreshResult,
  SlackBotCheckResult,
  SlackBotTokenRefreshResult,
  SlackConnectKit,
  SlackOAuthExchangeResult,
  SlackUserLookupResult,
  SlackWorkspaceUser,
} from "@ostra/domain";

// Milestone 15, ticket 07 (F-057, F-167..F-169; ADR 0078, spec section 5.6): implements the
// domain's `SlackConnectKit` port (plus channel listing and test-DM delivery for the panel API)
// on `@ostra/adapter-slack`'s exported Web API calls, keeping the license boundary clean.
// Tokens, secrets and message bodies are never logged or embedded in errors.

export const SLACK_CONNECT_TIMEOUT_MS = 15_000;

export type SlackChannelSummary = {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
  readonly isExtShared: boolean;
  readonly isMember: boolean;
};

export type SlackListChannelsResult =
  | { readonly ok: true; readonly channels: readonly SlackChannelSummary[]; readonly nextCursor: string | null }
  | { readonly ok: false; readonly kind: "refused"; readonly code: string }
  | { readonly ok: false; readonly kind: "unreachable" };

export type SlackPostDmResult =
  | { readonly ok: true; readonly channel: string; readonly ts: string }
  | { readonly ok: false; readonly kind: "refused"; readonly code: string }
  | { readonly ok: false; readonly kind: "unreachable" };

/**
 * Full Slack Web API kit for the panel API: the domain's `SlackConnectKit` plus channel discovery
 * (`conversations.list`) and metadata-only test DM delivery (`chat.postMessage`).
 */
export type SlackApiKit = SlackConnectKit & {
  readonly listChannels: (input: {
    readonly botToken: string;
    readonly cursor?: string;
    readonly limit?: number;
  }) => Promise<SlackListChannelsResult>;
  readonly postDirectMessage: (input: {
    readonly botToken: string;
    readonly slackUserId: string;
    readonly text: string;
  }) => Promise<SlackPostDmResult>;
};

export type SlackConnectKitOptions = {
  /** `OSTRA_SLACK_API_URL` (`settings.slackApiUrl`). Defaults to `https://slack.com/api`. */
  readonly apiUrl?: string;
  readonly clock?: Clock;
  readonly timeoutMs?: number;
};

const isUnreachable = (failure: Extract<SlackApiResult<unknown>, { readonly ok: false }>): boolean =>
  failure.slackError === null && (failure.error.code === "unavailable" || failure.error.code === "rate-limited");

const failureCode = (failure: Extract<SlackApiResult<unknown>, { readonly ok: false }>): string =>
  failure.slackError ?? failure.error.code;

const toWorkspaceUser = (user: SlackUser): SlackWorkspaceUser => ({
  slackUserId: user.id,
  teamId: user.teamId,
  displayName: user.displayName === "" ? (user.name === "" ? null : user.name) : user.displayName,
  isEmailConfirmed: user.isEmailConfirmed,
  isRestricted: user.isRestricted,
  isUltraRestricted: user.isUltraRestricted,
  isBot: user.isBot,
  deleted: user.deleted,
  isStranger: user.isStranger,
});

const expiresAtOf = (clock: Clock, expiresInSeconds: number | null): number | null =>
  expiresInSeconds === null ? null : clock.now() + expiresInSeconds * 1000;

/** Builds the panel's `SlackApiKit` over Slack's Web API (or a fake Slack at `OSTRA_SLACK_API_URL`). */
export const createSlackConnectKit = (options: SlackConnectKitOptions = {}): SlackApiKit => {
  const apiUrl = (options.apiUrl ?? DEFAULT_SLACK_API_URL).replace(/\/+$/, "");
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? SLACK_CONNECT_TIMEOUT_MS;

  const checkBotToken = async (botToken: string): Promise<SlackBotCheckResult> => {
    const result = await slackCheck({ apiUrl, token: botToken, timeoutMs });
    if (!result.ok) {
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return {
      kind: "ok",
      teamId: result.value.teamId,
      teamName: result.value.team,
      botUserId: result.value.userId,
      appId: result.value.botId,
      scopes: [],
    };
  };

  const checkAppToken = async (appToken: string): Promise<SlackAppTokenCheckResult> => {
    const result = await slackOpenConnection({ apiUrl, appToken, timeoutMs });
    if (!result.ok) {
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return { kind: "ok" };
  };

  const authorizeUrl = (input: { readonly clientId: string; readonly state: string; readonly redirectUri: string }): string =>
    slackAuthorizeUrl({
      apiUrl,
      clientId: input.clientId,
      state: input.state,
      redirectUri: input.redirectUri,
    });

  const exchangeOAuthCode = async (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly code: string;
    readonly redirectUri: string;
  }): Promise<SlackOAuthExchangeResult> => {
    const result = await slackExchangeCode({
      apiUrl,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      code: input.code,
      redirectUri: input.redirectUri,
      timeoutMs,
    });
    if (!result.ok) {
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    const { team, botUserId } = result.value;
    if (team === null || botUserId === null) {
      return { kind: "refused", code: "incomplete_oauth_response" };
    }
    return {
      kind: "ok",
      accessToken: result.value.accessToken,
      refreshToken: result.value.refreshToken,
      expiresAt: expiresAtOf(clock, result.value.expiresInSeconds),
      teamId: team.id,
      teamName: team.name,
      botUserId,
      appId: result.value.appId,
      scopes: result.value.scope,
    };
  };

  const refreshBotToken = async (input: {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly refreshToken: string;
  }): Promise<SlackBotTokenRefreshResult> => {
    const result = await slackRefresh({
      apiUrl,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      refreshToken: input.refreshToken,
      timeoutMs,
    });
    if (!result.ok) {
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return {
      kind: "ok",
      accessToken: result.value.accessToken,
      refreshToken: result.value.refreshToken,
      expiresAt: expiresAtOf(clock, result.value.expiresInSeconds),
    };
  };

  const refreshAppToken = async (input: { readonly refreshToken: string }): Promise<SlackAppTokenRefreshResult> => {
    const result = await slackRefreshAppToken({
      apiUrl,
      refreshToken: input.refreshToken,
      timeoutMs,
    });
    if (!result.ok) {
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return {
      kind: "ok",
      appToken: result.value.appToken,
      refreshToken: result.value.refreshToken,
      expiresAt: expiresAtOf(clock, result.value.expiresInSeconds),
    };
  };

  const lookupUserByEmail = async (input: { readonly botToken: string; readonly email: string }): Promise<SlackUserLookupResult> => {
    const result = await slackLookupByEmail({ apiUrl, token: input.botToken, email: input.email, timeoutMs });
    if (!result.ok) {
      if (result.slackError === "users_not_found" || result.slackError === "user_not_found") {
        return { kind: "not-found" };
      }
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return { kind: "found", user: toWorkspaceUser(result.value) };
  };

  const getUserInfo = async (input: { readonly botToken: string; readonly userId: string }): Promise<SlackUserLookupResult> => {
    const result = await slackUserInfo({ apiUrl, token: input.botToken, userId: input.userId, timeoutMs });
    if (!result.ok) {
      if (result.slackError === "user_not_found" || result.slackError === "users_not_found") {
        return { kind: "not-found" };
      }
      return isUnreachable(result) ? { kind: "unreachable" } : { kind: "refused", code: failureCode(result) };
    }
    return { kind: "found", user: toWorkspaceUser(result.value) };
  };

  const listChannels = async (input: {
    readonly botToken: string;
    readonly cursor?: string;
    readonly limit?: number;
  }): Promise<SlackListChannelsResult> => {
    const result = await slackListChannels({
      apiUrl,
      token: input.botToken,
      types: ["public_channel", "private_channel"],
      excludeArchived: true,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      timeoutMs,
    });
    if (!result.ok) {
      return isUnreachable(result) ? { ok: false, kind: "unreachable" } : { ok: false, kind: "refused", code: failureCode(result) };
    }
    return {
      ok: true,
      channels: result.value.channels
        .filter((channel) => !channel.isArchived)
        .map((channel) => ({
          id: channel.id,
          name: channel.name,
          isPrivate: channel.isPrivate,
          isExtShared: channel.isExtShared,
          isMember: channel.isMember,
        })),
      nextCursor: result.value.nextCursor,
    };
  };

  const postDirectMessage = async (input: {
    readonly botToken: string;
    readonly slackUserId: string;
    readonly text: string;
  }): Promise<SlackPostDmResult> => {
    const result = await slackPostMessage(
      { apiUrl, token: input.botToken, timeoutMs },
      {
        channel: input.slackUserId,
        text: input.text,
        mrkdwn: false,
        unfurlLinks: false,
        unfurlMedia: false,
      },
    );
    if (!result.ok) {
      return isUnreachable(result) ? { ok: false, kind: "unreachable" } : { ok: false, kind: "refused", code: failureCode(result) };
    }
    return { ok: true, channel: result.value.channel, ts: result.value.ts };
  };

  return {
    checkBotToken,
    checkAppToken,
    authorizeUrl,
    exchangeOAuthCode,
    refreshBotToken,
    refreshAppToken,
    lookupUserByEmail,
    getUserInfo,
    listChannels,
    postDirectMessage,
  };
};
