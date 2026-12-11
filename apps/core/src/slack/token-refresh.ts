import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import {
  DEFAULT_SLACK_API_URL,
  slackAuthorizeUrl,
  slackCheck,
  slackExchangeCode,
  slackLookupByEmail,
  slackOpenConnection,
  slackRefresh,
  slackRefreshAppToken,
  slackUserInfo,
} from "@ostra/adapter-slack";
import type { SlackApiResult, SlackUser } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import {
  EVERY_FIVE_MINUTES_CRON,
  refreshSlackTokens,
  SLACK_TOKEN_REFRESH_MINUTES_DEFAULT,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, SlackConnectKit, SlackUserLookupResult, SlackWorkspaceUser } from "@ostra/domain";
import type { JobHandler, Jobs } from "@ostra/jobs";
import { organizationIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import type { OrganizationId } from "@ostra/protocol";

// Slack token refresh & Web API kit for core (F-057/c7, F-167; ADR 0078).
// Binds `@ostra/domain`'s `SlackConnectKit` port to `@ostra/adapter-slack`'s built-in `fetch`
// client, reads secrets from the secret store by `SecretRef` only, and runs the 5-minute
// `slack.token-check` scheduled job for rotating bot and app-level tokens.
// Never logs tokens, refresh tokens, client secrets, emails or Slack message content.

/** Reads a secret from `secretStore` by its stored `SecretRef` string; returns `null` if absent or unreadable. */
export const readSlackSecret = async (
  secretStore: SecretStoreAdapter,
  organizationId: OrganizationId,
  rawRef: string | null,
): Promise<string | null> => {
  if (rawRef === null) {
    return null;
  }
  const parsed = secretRefSchema.safeParse(rawRef);
  if (!parsed.success) {
    return null;
  }
  const read = await secretStore.get(organizationId, parsed.data);
  return read.ok ? read.value : null;
};

const toWorkspaceUser = (user: SlackUser): SlackWorkspaceUser => ({
  slackUserId: user.id,
  teamId: user.teamId,
  displayName: user.displayName === "" ? null : user.displayName,
  isEmailConfirmed: user.isEmailConfirmed,
  isRestricted: user.isRestricted,
  isUltraRestricted: user.isUltraRestricted,
  isBot: user.isBot,
  deleted: user.deleted,
  isStranger: user.isStranger,
});

const mapUserLookup = (result: SlackApiResult<SlackUser>): SlackUserLookupResult => {
  if (result.ok) {
    return { kind: "found", user: toWorkspaceUser(result.value) };
  }
  if (result.slackError === "users_not_found" || result.slackError === "user_not_found") {
    return { kind: "not-found" };
  }
  if (result.error.code === "unavailable" || result.error.code === "aborted") {
    return { kind: "unreachable" };
  }
  return { kind: "refused", code: result.slackError ?? result.error.code };
};

export type SlackConnectKitOptions = {
  readonly apiUrl?: string;
  readonly clock: Clock;
};

/** Builds `@ostra/domain`'s `SlackConnectKit` on `@ostra/adapter-slack`. */
export const createSlackConnectKit = (options: SlackConnectKitOptions): SlackConnectKit => {
  const apiUrl = (options.apiUrl ?? DEFAULT_SLACK_API_URL).replace(/\/+$/, "");

  return {
    checkBotToken: async (botToken) => {
      const result = await slackCheck({ apiUrl, token: botToken });
      if (result.ok) {
        return {
          kind: "ok",
          teamId: result.value.teamId,
          teamName: result.value.team,
          botUserId: result.value.userId,
          appId: null,
          scopes: [],
        };
      }
      if (result.error.code === "unavailable" || result.error.code === "aborted") {
        return { kind: "unreachable" };
      }
      return { kind: "refused", code: result.slackError ?? result.error.code };
    },

    checkAppToken: async (appToken) => {
      const result = await slackOpenConnection({ apiUrl, appToken });
      if (result.ok) {
        return { kind: "ok" };
      }
      if (result.error.code === "unavailable" || result.error.code === "aborted") {
        return { kind: "unreachable" };
      }
      return { kind: "refused", code: result.slackError ?? result.error.code };
    },

    authorizeUrl: ({ clientId, state, redirectUri }) =>
      slackAuthorizeUrl({ apiUrl, clientId, state, redirectUri }),

    exchangeOAuthCode: async ({ clientId, clientSecret, code, redirectUri }) => {
      const result = await slackExchangeCode({ apiUrl, clientId, clientSecret, code, redirectUri });
      if (result.ok) {
        if (result.value.team === null || result.value.botUserId === null) {
          return { kind: "refused", code: "invalid_oauth_response" };
        }
        return {
          kind: "ok",
          accessToken: result.value.accessToken,
          refreshToken: result.value.refreshToken,
          expiresAt:
            result.value.expiresInSeconds === null
              ? null
              : options.clock.now() + result.value.expiresInSeconds * 1000,
          teamId: result.value.team.id,
          teamName: result.value.team.name,
          botUserId: result.value.botUserId,
          appId: result.value.appId,
          scopes: result.value.scope,
        };
      }
      if (result.error.code === "unavailable" || result.error.code === "aborted") {
        return { kind: "unreachable" };
      }
      return { kind: "refused", code: result.slackError ?? result.error.code };
    },

    refreshBotToken: async ({ clientId, clientSecret, refreshToken }) => {
      const result = await slackRefresh({ apiUrl, clientId, clientSecret, refreshToken });
      if (result.ok) {
        return {
          kind: "ok",
          accessToken: result.value.accessToken,
          refreshToken: result.value.refreshToken,
          expiresAt:
            result.value.expiresInSeconds === null
              ? null
              : options.clock.now() + result.value.expiresInSeconds * 1000,
        };
      }
      if (result.error.code === "unavailable" || result.error.code === "aborted") {
        return { kind: "unreachable" };
      }
      return { kind: "refused", code: result.slackError ?? result.error.code };
    },

    refreshAppToken: async ({ refreshToken }) => {
      const result = await slackRefreshAppToken({ apiUrl, refreshToken });
      if (result.ok) {
        return {
          kind: "ok",
          appToken: result.value.appToken,
          refreshToken: result.value.refreshToken,
          expiresAt:
            result.value.expiresInSeconds === null
              ? null
              : options.clock.now() + result.value.expiresInSeconds * 1000,
        };
      }
      if (result.error.code === "unavailable" || result.error.code === "aborted") {
        return { kind: "unreachable" };
      }
      return { kind: "refused", code: result.slackError ?? result.error.code };
    },

    lookupUserByEmail: async ({ botToken, email }) =>
      mapUserLookup(await slackLookupByEmail({ apiUrl, token: botToken, email })),

    getUserInfo: async ({ botToken, userId }) =>
      mapUserLookup(await slackUserInfo({ apiUrl, token: botToken, userId })),
  };
};

export type SlackTokenCheckDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly apiUrl?: string;
  /** `OSTRA_SLACK_TOKEN_REFRESH_MINUTES`, default 10. */
  readonly tokenRefreshMinutes?: number;
};

/**
 * Refreshes every active Slack installation whose rotating bot or app-level token expires within
 * `tokenRefreshMinutes` (F-057/c7). Exported for direct testing and the `slack.token-check` job.
 */
export const runSlackTokenCheck = async (
  deps: SlackTokenCheckDeps,
): Promise<{ readonly checked: number; readonly refreshed: number; readonly failed: number }> => {
  const windowMinutes = deps.tokenRefreshMinutes ?? SLACK_TOKEN_REFRESH_MINUTES_DEFAULT;
  const cutoff = new Date(deps.clock.now() + windowMinutes * 60_000);
  const due = await deps.db.slackInstallation.findMany({
    where: {
      state: "active",
      OR: [
        { refreshTokenSecretRef: { not: null }, tokenExpiresAt: { lte: cutoff } },
        { appTokenRefreshSecretRef: { not: null }, appTokenExpiresAt: { lte: cutoff } },
      ],
    },
    select: { id: true, organizationId: true },
    orderBy: { id: "asc" },
  });

  const slack = createSlackConnectKit({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    clock: deps.clock,
  });

  let refreshed = 0;
  let failed = 0;
  for (const row of due) {
    const organizationId = organizationIdSchema.parse(row.organizationId);
    const installationId = slackInstallationIdSchema.parse(row.id);
    const result = await refreshSlackTokens(
      {
        db: deps.db,
        slack,
        adapters: { secretStore: deps.secretStore },
        audit: deps.audit,
        notices: deps.notices,
        clock: deps.clock,
      },
      {
        organizationId,
        installationId,
        target: "both",
        refreshWindowMinutes: windowMinutes,
      },
    );
    if (result.ok) {
      if (result.botRefreshed || result.appRefreshed) {
        refreshed += 1;
        deps.logger.info("slack.token-refreshed", {
          organizationId,
          installationId,
          botRefreshed: result.botRefreshed,
          appRefreshed: result.appRefreshed,
        });
      }
    } else {
      failed += 1;
      deps.logger.warn("slack.token-refresh-failed", {
        organizationId,
        installationId,
        error: result.error,
      });
    }
  }

  return { checked: due.length, refreshed, failed };
};

/** `slack.token-check`: 5-minute scheduled sweep refreshing rotating Slack bot and app-level tokens. */
export const slackTokenCheckHandler =
  (deps: SlackTokenCheckDeps): JobHandler<"slack.token-check"> =>
  async () => {
    await runSlackTokenCheck(deps);
  };

/** Schedules `slack.token-check` every 5 minutes on pg-boss. */
export const ensureSlackTokenCheckSchedule = async (jobs: Pick<Jobs, "schedule">): Promise<void> => {
  await jobs.schedule("slack.token-check", "every-5-minutes", EVERY_FIVE_MINUTES_CRON, {});
};
