import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { adapterError, ok, parseRetryAfter, parseVendor, systemClock } from "@ostra/adapter-sdk";
import type { AdapterError, Clock } from "@ostra/adapter-sdk";
import { z } from "zod";

import type { SlackBlock, SlackModalView } from "./blocks.ts";
import { SLACK_MANIFEST_BOT_SCOPES } from "./manifest.ts";

// Slack's Web API, hand-written on Node's built-in `fetch` with zero external Slack SDK
// dependencies (F-057, F-167..F-172, ADR 0078, Q395, spec section 5.3). Every response is validated
// with `z.looseObject` so Slack's additional vendor fields are tolerated while required fields are
// narrowed strictly.
//
// Errors are in words and carry Slack's `error` code alone: never the response's body and never a
// token, an app-level token, a client secret, a signing secret, a refresh token, an authorization
// code, a ticket URL or a state.

export const DEFAULT_SLACK_API_URL = "https://slack.com/api";

/** The required bot scopes ostra's Slack app asks for (ADR 0078). */
export const SLACK_SCOPES = SLACK_MANIFEST_BOT_SCOPES;

/** Slack error codes indicating agent sessions are not enabled on this workspace or token. */
export const SLACK_AGENT_SESSION_UNSUPPORTED_ERRORS = [
  "missing_scope",
  "feature_disabled",
  "not_allowed_token_type",
] as const;

export const isSlackAgentSessionUnsupportedError = (slackError: string | null): boolean =>
  slackError !== null &&
  SLACK_AGENT_SESSION_UNSUPPORTED_ERRORS.some((candidate) => candidate === slackError);

const DEFAULT_TIMEOUT_MS = 15_000;
const USER_AGENT = "ostra-slack-adapter";
/** What a 429 waits when Slack sends no usable `Retry-After`. */
const DEFAULT_RETRY_MS = 1000;

/**
 * Builds a stable, non-secret budget key for a Slack credential using a SHA-256 prefix.
 * Never returns or embeds the raw token.
 */
export const slackBudgetKey = (token: string): string =>
  `slack:${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;

export type SlackApiOptions = {
  /** Slack's Web API root. Default `https://slack.com/api`; tests point it at the fake. */
  readonly apiUrl?: string;
  /** The bot token, from the secret store. Never logged, never in an error. */
  readonly token: string;
  /** How long one call may take, in ms. Default 15,000. */
  readonly timeoutMs?: number;
};

export type SlackAppTokenOptions = {
  /** Slack's Web API root. Default `https://slack.com/api`; tests point it at the fake. */
  readonly apiUrl?: string;
  /** The app-level token (`xapp-…`, `connections:write`). Sent in Authorization header only. */
  readonly appToken: string;
  /** How long one call may take, in ms. Default 15,000. */
  readonly timeoutMs?: number;
};

export type SlackOAuthOptions = {
  readonly apiUrl?: string;
  /** The app's client ID, from the installation's non-secret field. */
  readonly clientId: string;
  /** The app's client secret, from the secret store. Never logged, never in an error. */
  readonly clientSecret: string;
  readonly timeoutMs?: number;
};

/** What `auth.test` says about the bot and its workspace. */
export type SlackAuth = {
  readonly team: string;
  readonly teamId: string;
  readonly user: string;
  readonly userId: string;
  readonly botId: string | null;
  readonly isEnterpriseInstall: boolean;
};

/** What `users.lookupByEmail` and `users.info` say about one Slack user. */
export type SlackUser = {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly isEmailConfirmed: boolean;
  readonly isRestricted: boolean;
  readonly isUltraRestricted: boolean;
  readonly isStranger: boolean;
  readonly isBot: boolean;
  readonly deleted: boolean;
};

/** One Slack conversation returned by `conversations.list` or `conversations.info`. */
export type SlackChannel = {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
  readonly isExtShared: boolean;
  readonly isIm: boolean;
  readonly isMember: boolean;
  readonly isArchived: boolean;
};

export type SlackChannelListPage = {
  readonly channels: readonly SlackChannel[];
  readonly nextCursor: string | null;
};

export type SlackThreadMessage = {
  readonly user: string | null;
  readonly botId: string | null;
  readonly subtype: string | null;
  readonly text: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly blocks: readonly unknown[] | null;
};

export type SlackThreadRepliesPage = {
  readonly messages: readonly SlackThreadMessage[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
};

export type SlackPostedMessage = {
  readonly channel: string;
  readonly ts: string;
};

export type SlackOpenConnectionResult = {
  /** One-time WebSocket ticket URL (`wss://…` or loopback `ws://…`). Never log this value. */
  readonly url: string;
};

export const slackAgentSessionStatuses = ["processing", "active", "suspended", "closed"] as const;
export type SlackAgentSessionStatus = (typeof slackAgentSessionStatuses)[number];

/** One OAuth exchange: an authorization code, or a rotating refresh token. */
export type SlackOAuthInstall = {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresInSeconds: number | null;
  readonly scope: readonly string[];
  readonly botUserId: string | null;
  readonly appId: string | null;
  readonly team: { readonly id: string; readonly name: string } | null;
  readonly tokenType: string | null;
};

/** One app-level token rotation via `tooling.tokens.rotate` or `oauth.v2.access`. */
export type SlackAppTokenRotation = {
  readonly appToken: string;
  readonly refreshToken: string | null;
  readonly expiresInSeconds: number | null;
  readonly teamId: string | null;
};

/** Slack's own refusal, before it is mapped: the `error` code and the adapter error it becomes. */
export type SlackFailure = {
  /** Slack's `error` field, or `null` when the answer couldn't be read. */
  readonly slackError: string | null;
  readonly error: AdapterError;
};

export type SlackAnswer =
  | { readonly ok: true; readonly data: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly failure: SlackFailure };

/**
 * Typed Slack Web API result, assignable to `AdapterResult<T>` while preserving Slack's machine
 * `slackError` code on failure so callers can branch on `token_expired`, `feature_disabled`,
 * `missing_scope`, `expired_trigger_id`, etc. without parsing error strings.
 */
export type SlackApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AdapterError; readonly slackError: string | null };

const envelopeSchema = z.looseObject({ ok: z.boolean(), error: z.string().optional() });

const authSchema = z.looseObject({
  team: z.string(),
  team_id: z.string(),
  user: z.string(),
  user_id: z.string(),
  bot_id: z.string().optional(),
  is_enterprise_install: z.boolean().optional(),
});

const openConnectionSchema = z.looseObject({
  url: z.string().min(1),
});

const userSchema = z.looseObject({
  user: z.looseObject({
    id: z.string().min(1),
    team_id: z.string().optional(),
    name: z.string().optional(),
    deleted: z.boolean().optional(),
    is_bot: z.boolean().optional(),
    is_email_confirmed: z.boolean().optional(),
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
    is_stranger: z.boolean().optional(),
    profile: z
      .looseObject({
        email: z.string().optional(),
        display_name: z.string().optional(),
        real_name: z.string().optional(),
      })
      .optional(),
  }),
});

const channelObjectSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().optional(),
  is_private: z.boolean().optional(),
  is_ext_shared: z.boolean().optional(),
  is_im: z.boolean().optional(),
  is_member: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});

const channelListSchema = z.looseObject({
  channels: z.array(channelObjectSchema),
  response_metadata: z.looseObject({ next_cursor: z.string().optional() }).optional(),
});

const channelInfoSchema = z.looseObject({
  channel: channelObjectSchema,
});

const threadMessageSchema = z.looseObject({
  user: z.string().optional(),
  bot_id: z.string().optional(),
  subtype: z.string().optional(),
  text: z.string().optional(),
  ts: z.string().min(1),
  thread_ts: z.string().optional(),
  blocks: z.array(z.unknown()).optional(),
});

const threadRepliesSchema = z.looseObject({
  messages: z.array(threadMessageSchema),
  has_more: z.boolean().optional(),
  response_metadata: z.looseObject({ next_cursor: z.string().optional() }).optional(),
});

const postedMessageSchema = z.looseObject({
  channel: z.string().min(1),
  ts: z.string().min(1),
});

const ephemeralMessageSchema = z.looseObject({
  message_ts: z.string().min(1),
});

const openViewSchema = z.looseObject({
  view: z.looseObject({
    id: z.string().min(1),
  }),
});

const oauthSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  scope: z.string().optional(),
  bot_user_id: z.string().optional(),
  app_id: z.string().optional(),
  team: z.looseObject({ id: z.string(), name: z.string() }).optional(),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
});

const toolingRotateSchema = z.looseObject({
  token: z.string().min(1),
  refresh_token: z.string().optional(),
  team_id: z.string().optional(),
  iat: z.number().optional(),
  exp: z.number().optional(),
});

/** The codes Slack answers with, by the adapter error they mean (spec section 5.3). */
const errorClasses: Readonly<Record<string, AdapterError["code"]>> = {
  invalid_auth: "unauthorized",
  token_revoked: "unauthorized",
  account_inactive: "unauthorized",
  not_authed: "unauthorized",
  token_expired: "unauthorized",
  missing_scope: "forbidden",
  no_permission: "forbidden",
  ekm_access_denied: "forbidden",
  is_restricted: "forbidden",
  not_in_channel: "forbidden",
  internal_error: "unavailable",
  fatal_error: "unavailable",
  service_unavailable: "unavailable",
  request_timeout: "unavailable",
  team_added_to_org: "unavailable",
  channel_not_found: "not-found",
  users_not_found: "not-found",
  user_not_found: "not-found",
  user_not_in_channel: "not-found",
  message_not_found: "not-found",
  thread_not_found: "not-found",
  cant_update_message: "unsupported",
  not_allowed_token_type: "unsupported",
  feature_disabled: "unsupported",
  expired_trigger_id: "conflict",
  missing_argument: "invalid-input",
  invalid_arguments: "invalid-input",
  invalid_cursor: "invalid-input",
  msg_too_long: "invalid-input",
};

const errorMessage = (code: string, kind: AdapterError["code"]): string => {
  switch (kind) {
    case "unauthorized":
      return `Slack refused the token (${code})`;
    case "forbidden":
      return `Slack refused the request (${code})`;
    case "unavailable":
      return `Slack couldn't be reached or failed (${code})`;
    case "not-found":
      return `Slack has no such member, channel or message (${code})`;
    case "unsupported":
      return `Slack won't let this app or token do that (${code})`;
    case "conflict":
      return `Slack rejected the stale or reused request (${code})`;
    case "invalid-input":
      return `Slack refused the request arguments (${code})`;
    case "rate-limited":
    case "invalid-response":
    case "aborted":
      return `Slack answered ${code}`;
    default:
      return kind satisfies never;
  }
};

/** Slack's refusal, in words and with Slack's code: never its body, never a token. */
export const slackErrorOf = (code: string | null, status: number, retryAfterMs?: number): AdapterError => {
  if (status === 429 || code === "ratelimited") {
    return adapterError("rate-limited", "Slack's rate limit is reached", retryAfterMs ?? DEFAULT_RETRY_MS).error;
  }
  if (code !== null) {
    const kind = errorClasses[code];
    if (kind !== undefined) {
      return adapterError(kind, errorMessage(code, kind)).error;
    }
  }
  if (status === 401) {
    return adapterError("unauthorized", "Slack refused the token").error;
  }
  if (status === 403) {
    return adapterError("forbidden", "Slack refused the request").error;
  }
  if (status >= 500) {
    return adapterError("unavailable", `Slack answered ${String(status)}`).error;
  }
  return adapterError(
    "invalid-response",
    code === null ? `Slack answered ${String(status)} to a call ostra can't read` : `Slack answered ${code}`,
  ).error;
};

/** Slack's Web API root without a trailing slash. */
const normalizeApiUrl = (apiUrl: string | undefined): string => (apiUrl ?? DEFAULT_SLACK_API_URL).replace(/\/+$/, "");

type RequestOptions = {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly timeoutMs: number;
};

const request = async (options: RequestOptions): Promise<SlackAnswer> => {
  let response: Response;
  try {
    response = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch {
    return { ok: false, failure: { slackError: null, error: adapterError("unavailable", "Slack couldn't be reached").error } };
  }
  const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), Date.now());
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  const envelope = envelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return { ok: false, failure: { slackError: null, error: slackErrorOf(null, response.status, retryAfterMs) } };
  }
  if (!envelope.data.ok) {
    const code = envelope.data.error ?? null;
    return { ok: false, failure: { slackError: code, error: slackErrorOf(code, response.status, retryAfterMs) } };
  }
  if (!response.ok) {
    return { ok: false, failure: { slackError: null, error: slackErrorOf(null, response.status, retryAfterMs) } };
  }
  return { ok: true, data: envelope.data };
};

const narrow = <S extends z.ZodType>(answer: SlackAnswer, schema: S, what: string): SlackApiResult<z.infer<S>> => {
  if (!answer.ok) {
    return { ok: false, error: answer.failure.error, slackError: answer.failure.slackError };
  }
  const parsed = parseVendor(schema, answer.data, what);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, slackError: null };
  }
  return parsed;
};

const webGet = async (
  options: SlackApiOptions,
  apiMethod: string,
  params: Readonly<Record<string, string | number | boolean | undefined>>,
): Promise<SlackAnswer> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = new URL(`${normalizeApiUrl(options.apiUrl)}/${apiMethod}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(name, String(value));
    }
  }
  return request({
    url: url.toString(),
    method: "GET",
    headers: {
      authorization: `Bearer ${options.token}`,
      "user-agent": USER_AGENT,
    },
    body: null,
    timeoutMs,
  });
};

const webPost = async (
  options: SlackApiOptions,
  apiMethod: string,
  fields: Readonly<Record<string, unknown>>,
): Promise<SlackAnswer> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return request({
    url: `${normalizeApiUrl(options.apiUrl)}/${apiMethod}`,
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token}`,
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify(fields),
    timeoutMs,
  });
};

const oauthCall = async (options: SlackOAuthOptions, fields: Readonly<Record<string, string>>): Promise<SlackAnswer> =>
  request({
    url: `${normalizeApiUrl(options.apiUrl)}/oauth.v2.access`,
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": USER_AGENT,
    },
    body: new URLSearchParams(fields).toString(),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

const toUser = (raw: z.infer<typeof userSchema>["user"]): SlackUser => {
  const name = raw.name ?? "";
  const displayName = raw.profile?.display_name ?? raw.profile?.real_name ?? name;
  return {
    id: raw.id,
    teamId: raw.team_id ?? "",
    name,
    displayName,
    email: raw.profile?.email ?? null,
    // Security default: treat missing `is_email_confirmed` as unconfirmed (Q398).
    isEmailConfirmed: raw.is_email_confirmed ?? false,
    isRestricted: raw.is_restricted ?? false,
    isUltraRestricted: raw.is_ultra_restricted ?? false,
    isStranger: raw.is_stranger ?? false,
    isBot: raw.is_bot ?? false,
    deleted: raw.deleted ?? false,
  };
};

const toChannel = (raw: z.infer<typeof channelObjectSchema>): SlackChannel => ({
  id: raw.id,
  name: raw.name ?? raw.id,
  isPrivate: raw.is_private ?? false,
  isExtShared: raw.is_ext_shared ?? false,
  isIm: raw.is_im ?? false,
  isMember: raw.is_member ?? false,
  isArchived: raw.is_archived ?? false,
});

const toInstall = (value: z.infer<typeof oauthSchema>): SlackOAuthInstall => ({
  accessToken: value.access_token,
  refreshToken: value.refresh_token ?? null,
  expiresInSeconds: value.expires_in ?? null,
  scope: (value.scope ?? "").split(",").filter((scope) => scope.trim() !== ""),
  botUserId: value.bot_user_id ?? null,
  appId: value.app_id ?? null,
  team: value.team ?? null,
  tokenType: value.token_type ?? null,
});

/** `auth.test`: the bot and workspace behind a token, or the reason Slack refused it. */
export const slackCheck = async (options: SlackApiOptions): Promise<SlackApiResult<SlackAuth>> => {
  const narrowed = narrow(await webPost(options, "auth.test", {}), authSchema, "Slack's auth.test answer");
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({
    team: narrowed.value.team,
    teamId: narrowed.value.team_id,
    user: narrowed.value.user,
    userId: narrowed.value.user_id,
    botId: narrowed.value.bot_id ?? null,
    isEnterpriseInstall: narrowed.value.is_enterprise_install ?? false,
  });
};

/**
 * `apps.connections.open`: obtains a one-time Socket Mode WebSocket URL (`wss://…`).
 * Sends the app-level token (`connections:write`) in the `Authorization` header only, never in the body.
 */
export const slackOpenConnection = async (
  options: SlackAppTokenOptions,
): Promise<SlackApiResult<SlackOpenConnectionResult>> => {
  const answer = await request({
    url: `${normalizeApiUrl(options.apiUrl)}/apps.connections.open`,
    method: "POST",
    headers: {
      authorization: `Bearer ${options.appToken}`,
      "content-type": "application/json",
      "user-agent": USER_AGENT,
    },
    body: "{}",
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const narrowed = narrow(answer, openConnectionSchema, "Slack's apps.connections.open answer");
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({ url: narrowed.value.url });
};

/** `users.lookupByEmail`: resolves a workspace user by email, returning confirmation and guest flags. */
export const slackLookupByEmail = async (
  options: SlackApiOptions & { readonly email: string },
): Promise<SlackApiResult<SlackUser>> => {
  const narrowed = narrow(
    await webGet(options, "users.lookupByEmail", { email: options.email }),
    userSchema,
    "Slack's users.lookupByEmail answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok(toUser(narrowed.value.user));
};

/** `users.info`: reads a Slack user's profile, confirmation, bot, guest and Slack Connect stranger flags. */
export const slackUserInfo = async (
  options: SlackApiOptions & { readonly userId: string },
): Promise<SlackApiResult<SlackUser>> => {
  const narrowed = narrow(
    await webGet(options, "users.info", { user: options.userId }),
    userSchema,
    "Slack's users.info answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok(toUser(narrowed.value.user));
};

export type SlackListChannelsOptions = SlackApiOptions & {
  readonly types?: readonly ("public_channel" | "private_channel" | "im")[];
  readonly excludeArchived?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
};

/** `conversations.list`: lists public, private or DM conversations visible to the bot. */
export const slackListChannels = async (
  options: SlackListChannelsOptions,
): Promise<SlackApiResult<SlackChannelListPage>> => {
  const types = (options.types ?? ["public_channel", "private_channel"]).join(",");
  const narrowed = narrow(
    await webGet(options, "conversations.list", {
      types,
      exclude_archived: options.excludeArchived ?? true,
      limit: options.limit,
      cursor: options.cursor,
    }),
    channelListSchema,
    "Slack's conversations.list answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  const cursor = narrowed.value.response_metadata?.next_cursor?.trim() ?? "";
  return ok({
    channels: narrowed.value.channels.map(toChannel),
    nextCursor: cursor === "" ? null : cursor,
  });
};

/** `conversations.info`: reads metadata (`isPrivate`, `isExtShared`, `isMember`) for one channel. */
export const slackChannelInfo = async (
  options: SlackApiOptions & { readonly channel: string },
): Promise<SlackApiResult<SlackChannel>> => {
  const narrowed = narrow(
    await webGet(options, "conversations.info", { channel: options.channel }),
    channelInfoSchema,
    "Slack's conversations.info answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok(toChannel(narrowed.value.channel));
};

export type SlackThreadRepliesOptions = SlackApiOptions & {
  readonly channel: string;
  readonly ts: string;
  readonly oldest?: string;
  readonly latest?: string;
  readonly inclusive?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
};

/** `conversations.replies`: reads messages in a thread, supporting `oldest` catch-up and pagination. */
export const slackThreadReplies = async (
  options: SlackThreadRepliesOptions,
): Promise<SlackApiResult<SlackThreadRepliesPage>> => {
  const narrowed = narrow(
    await webGet(options, "conversations.replies", {
      channel: options.channel,
      ts: options.ts,
      oldest: options.oldest,
      latest: options.latest,
      inclusive: options.inclusive,
      limit: options.limit,
      cursor: options.cursor,
    }),
    threadRepliesSchema,
    "Slack's conversations.replies answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  const cursor = narrowed.value.response_metadata?.next_cursor?.trim() ?? "";
  return ok({
    messages: narrowed.value.messages.map((msg) => ({
      user: msg.user ?? null,
      botId: msg.bot_id ?? null,
      subtype: msg.subtype ?? null,
      text: msg.text ?? "",
      ts: msg.ts,
      threadTs: msg.thread_ts ?? null,
      blocks: msg.blocks ?? null,
    })),
    hasMore: narrowed.value.has_more ?? false,
    nextCursor: cursor === "" ? null : cursor,
  });
};

export type SlackPostMessageInput = {
  /** Target channel ID (`C…`, `G…`, `D…`) or user ID (`U…` for opening a DM). */
  readonly channel: string;
  readonly text: string;
  readonly threadTs?: string;
  readonly blocks?: readonly SlackBlock[];
  /** Default `false` so plain-text DMs arrive literally. */
  readonly mrkdwn?: boolean;
  /** Default `false` (ADR 0078 §3: outbound unfurls disabled). */
  readonly unfurlLinks?: boolean;
  /** Default `false` (ADR 0078 §3: outbound unfurls disabled). */
  readonly unfurlMedia?: boolean;
};

/**
 * `chat.postMessage`: posts to a DM, channel or thread. Defaults `mrkdwn`, `unfurl_links` and
 * `unfurl_media` to `false`.
 */
export const slackPostMessage = async (
  options: SlackApiOptions,
  message: SlackPostMessageInput,
): Promise<SlackApiResult<SlackPostedMessage>> => {
  const fields: Record<string, unknown> = {
    channel: message.channel,
    text: message.text,
    mrkdwn: message.mrkdwn ?? false,
    unfurl_links: message.unfurlLinks ?? false,
    unfurl_media: message.unfurlMedia ?? false,
    ...(message.threadTs === undefined ? {} : { thread_ts: message.threadTs }),
    ...(message.blocks === undefined ? {} : { blocks: message.blocks }),
  };
  const narrowed = narrow(
    await webPost(options, "chat.postMessage", fields),
    postedMessageSchema,
    "Slack's chat.postMessage answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({ channel: narrowed.value.channel, ts: narrowed.value.ts });
};

export type SlackUpdateMessageInput = {
  readonly channel: string;
  readonly ts: string;
  readonly text: string;
  readonly blocks?: readonly SlackBlock[];
  readonly unfurlLinks?: boolean;
  readonly unfurlMedia?: boolean;
};

/** `chat.update`: edits an existing bot message in place in a DM or channel thread. */
export const slackUpdateMessage = async (
  options: SlackApiOptions,
  message: SlackUpdateMessageInput,
): Promise<SlackApiResult<SlackPostedMessage>> => {
  const fields: Record<string, unknown> = {
    channel: message.channel,
    ts: message.ts,
    text: message.text,
    unfurl_links: message.unfurlLinks ?? false,
    unfurl_media: message.unfurlMedia ?? false,
    ...(message.blocks === undefined ? {} : { blocks: message.blocks }),
  };
  const narrowed = narrow(
    await webPost(options, "chat.update", fields),
    postedMessageSchema,
    "Slack's chat.update answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({ channel: narrowed.value.channel, ts: narrowed.value.ts });
};

export type SlackPostEphemeralInput = {
  readonly channel: string;
  readonly user: string;
  readonly text: string;
  readonly threadTs?: string;
  readonly blocks?: readonly SlackBlock[];
};

/** `chat.postEphemeral`: posts a user-visible ephemeral prompt in a channel or thread. */
export const slackPostEphemeral = async (
  options: SlackApiOptions,
  message: SlackPostEphemeralInput,
): Promise<SlackApiResult<{ readonly messageTs: string }>> => {
  const fields: Record<string, unknown> = {
    channel: message.channel,
    user: message.user,
    text: message.text,
    ...(message.threadTs === undefined ? {} : { thread_ts: message.threadTs }),
    ...(message.blocks === undefined ? {} : { blocks: message.blocks }),
  };
  const narrowed = narrow(
    await webPost(options, "chat.postEphemeral", fields),
    ephemeralMessageSchema,
    "Slack's chat.postEphemeral answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({ messageTs: narrowed.value.message_ts });
};

/** `views.open`: opens a Block Kit modal using a single-use `trigger_id` (3-second TTL). */
export const slackOpenView = async (
  options: SlackApiOptions,
  input: { readonly triggerId: string; readonly view: SlackModalView },
): Promise<SlackApiResult<{ readonly viewId: string }>> => {
  const narrowed = narrow(
    await webPost(options, "views.open", { trigger_id: input.triggerId, view: input.view }),
    openViewSchema,
    "Slack's views.open answer",
  );
  if (!narrowed.ok) {
    return narrowed;
  }
  return ok({ viewId: narrowed.value.view.id });
};

/** `agents.sessions.setStatus`: updates Slack's native agent session indicator on a thread. */
export const slackSetAgentSessionStatus = async (
  options: SlackApiOptions,
  input: { readonly channelId: string; readonly threadTs: string; readonly status: SlackAgentSessionStatus },
): Promise<SlackApiResult<void>> => {
  const answer = await webPost(options, "agents.sessions.setStatus", {
    channel_id: input.channelId,
    thread_ts: input.threadTs,
    status: input.status,
  });
  if (!answer.ok) {
    return { ok: false, error: answer.failure.error, slackError: answer.failure.slackError };
  }
  return ok(undefined);
};

/** `agents.sessions.rename`: sets the title of a Slack agent session thread. */
export const slackRenameAgentSession = async (
  options: SlackApiOptions,
  input: { readonly channelId: string; readonly threadTs: string; readonly title: string },
): Promise<SlackApiResult<void>> => {
  const answer = await webPost(options, "agents.sessions.rename", {
    channel_id: input.channelId,
    thread_ts: input.threadTs,
    title: input.title,
  });
  if (!answer.ok) {
    return { ok: false, error: answer.failure.error, slackError: answer.failure.slackError };
  }
  return ok(undefined);
};

/**
 * `apps.user.connection.requestAuth`: triggers Slack's standardized app authentication modal
 * directing the member to ostra's signed single-use `auth_url`. Never leaks `authUrl` in errors.
 */
export const slackRequestUserAuth = async (
  options: SlackApiOptions,
  input: { readonly userId: string; readonly authUrl: string; readonly triggerId?: string },
): Promise<SlackApiResult<void>> => {
  const fields: Record<string, unknown> = {
    user_id: input.userId,
    auth_url: input.authUrl,
    ...(input.triggerId === undefined ? {} : { trigger_id: input.triggerId }),
  };
  const answer = await webPost(options, "apps.user.connection.requestAuth", fields);
  if (!answer.ok) {
    return { ok: false, error: answer.failure.error, slackError: answer.failure.slackError };
  }
  return ok(undefined);
};

/** `oauth.v2.access` with an authorization code: the install's bot token, refresh token and workspace. */
export const slackExchangeCode = async (
  options: SlackOAuthOptions & { readonly code: string; readonly redirectUri?: string },
): Promise<SlackApiResult<SlackOAuthInstall>> => {
  const fields: Record<string, string> = { code: options.code };
  if (options.redirectUri !== undefined) {
    fields["redirect_uri"] = options.redirectUri;
  }
  const narrowed = narrow(await oauthCall(options, fields), oauthSchema, "Slack's oauth.v2.access answer");
  return narrowed.ok ? ok(toInstall(narrowed.value)) : narrowed;
};

/** `oauth.v2.access` with `grant_type=refresh_token`: a new access token and a new (single-use) refresh token. */
export const slackRefresh = async (
  options: SlackOAuthOptions & { readonly refreshToken: string },
): Promise<SlackApiResult<SlackOAuthInstall>> => {
  const narrowed = narrow(
    await oauthCall(options, { grant_type: "refresh_token", refresh_token: options.refreshToken }),
    oauthSchema,
    "Slack's oauth.v2.access answer",
  );
  return narrowed.ok ? ok(toInstall(narrowed.value)) : narrowed;
};

export type SlackRefreshAppTokenOptions =
  | {
      readonly apiUrl?: string;
      /** Single-use app-level refresh token (`xoxe-…`). Rotated via `tooling.tokens.rotate`. */
      readonly refreshToken: string;
      readonly timeoutMs?: number;
    }
  | (SlackOAuthOptions & {
      /** Single-use app-level refresh token (`xoxe-…`). Rotated via `oauth.v2.access`. */
      readonly refreshToken: string;
    });

/**
 * Rotates an app-level token (`xapp-…`). Uses `oauth.v2.access` when `clientId`/`clientSecret`
 * are supplied, or `tooling.tokens.rotate` when rotating a Socket Mode app-level token without OAuth.
 */
export const slackRefreshAppToken = async (
  options: SlackRefreshAppTokenOptions,
): Promise<SlackApiResult<SlackAppTokenRotation>> => {
  if ("clientId" in options) {
    const narrowed = narrow(
      await oauthCall(options, { grant_type: "refresh_token", refresh_token: options.refreshToken }),
      oauthSchema,
      "Slack's oauth.v2.access answer",
    );
    if (!narrowed.ok) {
      return narrowed;
    }
    return ok({
      appToken: narrowed.value.access_token,
      refreshToken: narrowed.value.refresh_token ?? null,
      expiresInSeconds: narrowed.value.expires_in ?? null,
      teamId: narrowed.value.team?.id ?? null,
    });
  }
  const answer = await request({
    url: `${normalizeApiUrl(options.apiUrl)}/tooling.tokens.rotate`,
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": USER_AGENT,
    },
    body: new URLSearchParams({ refresh_token: options.refreshToken }).toString(),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  const narrowed = narrow(answer, toolingRotateSchema, "Slack's tooling.tokens.rotate answer");
  if (!narrowed.ok) {
    return narrowed;
  }
  const expiresInSeconds =
    narrowed.value.exp !== undefined && narrowed.value.iat !== undefined
      ? Math.max(0, narrowed.value.exp - narrowed.value.iat)
      : null;
  return ok({
    appToken: narrowed.value.token,
    refreshToken: narrowed.value.refresh_token ?? null,
    expiresInSeconds,
    teamId: narrowed.value.team_id ?? null,
  });
};

/** Slack's consent page for an install: `https://slack.com/oauth/v2/authorize` for the configured API root. */
export const slackAuthorizeUrl = (options: {
  readonly clientId: string;
  readonly scopes?: readonly string[];
  readonly redirectUri?: string;
  readonly state?: string;
  readonly apiUrl?: string;
}): string => {
  const root = normalizeApiUrl(options.apiUrl);
  const origin = root.endsWith("/api") ? root.slice(0, -"/api".length) : root;
  const url = new URL(`${origin}/oauth/v2/authorize`);
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("scope", (options.scopes ?? SLACK_SCOPES).join(","));
  if (options.redirectUri !== undefined) {
    url.searchParams.set("redirect_uri", options.redirectUri);
  }
  if (options.state !== undefined) {
    url.searchParams.set("state", options.state);
  }
  return url.toString();
};

// ---------------------------------------------------------------------------
// Per-workspace Tier 3 rate-budget helper for `chat.update` (F-170/c3, §9)
// ---------------------------------------------------------------------------

/** Slack's documented Tier 3 floor for `chat.update`: 50 calls per minute per workspace. */
export const SLACK_TIER3_UPDATES_PER_MINUTE = 50;
/** Slack's documented per-task coalescing cadence for status updates: at most once per 3 seconds. */
export const SLACK_MIN_TASK_UPDATE_INTERVAL_MS = 3000;

export type SlackUpdateRateBudgetOptions = {
  readonly clock?: Clock;
  /** Maximum `chat.update` calls per sliding window per workspace. Default `50` (Tier 3). */
  readonly limitPerWindow?: number;
  /** Sliding window length in ms. Default `60_000` (1 minute). */
  readonly windowMs?: number;
  /** Minimum interval between edits of the same task in ms. Default `3_000`. */
  readonly minTaskIntervalMs?: number;
};

export type SlackUpdateBudgetDecision =
  | { readonly go: true }
  | {
      readonly go: false;
      readonly waitMs: number;
      readonly reason: "retry-after" | "workspace-budget" | "task-cooldown";
    };

export type SlackUpdateBudgetStats = {
  readonly usedInWindow: number;
  readonly remaining: number;
  readonly retryAfterMs: number;
};

export type SlackUpdateRateBudget = {
  /** Checks whether a `chat.update` for `workspaceKey` (and optional `taskKey`) may proceed now. */
  readonly check: (workspaceKey: string, taskKey?: string) => SlackUpdateBudgetDecision;
  /** Atomically checks and consumes one workspace + task slot if allowed. */
  readonly consume: (workspaceKey: string, taskKey?: string) => SlackUpdateBudgetDecision;
  /** Records a Slack 429 `Retry-After` backoff for `workspaceKey` without affecting other workspaces. */
  readonly recordRateLimit: (workspaceKey: string, retryAfterMs: number) => void;
  /** Reports current window usage and remaining quota for `workspaceKey`. */
  readonly stats: (workspaceKey: string) => SlackUpdateBudgetStats;
};

type WorkspaceBucket = {
  timestamps: number[];
  blockedUntil: number;
  readonly taskLastUpdatedAt: Map<string, number>;
};

/**
 * Per-workspace Tier 3 rate-budget helper for `chat.update` (F-170/c3, §9).
 * Key `workspaceKey` by `slackBudgetKey(token)` or installation ID — never by a raw token.
 */
export const createSlackUpdateRateBudget = (options: SlackUpdateRateBudgetOptions = {}): SlackUpdateRateBudget => {
  const clock = options.clock ?? systemClock;
  const limitPerWindow = Math.max(1, options.limitPerWindow ?? SLACK_TIER3_UPDATES_PER_MINUTE);
  const windowMs = Math.max(1, options.windowMs ?? 60_000);
  const minTaskIntervalMs = Math.max(0, options.minTaskIntervalMs ?? SLACK_MIN_TASK_UPDATE_INTERVAL_MS);

  const buckets = new Map<string, WorkspaceBucket>();

  const bucketOf = (workspaceKey: string): WorkspaceBucket => {
    const existing = buckets.get(workspaceKey);
    if (existing !== undefined) return existing;
    const created: WorkspaceBucket = { timestamps: [], blockedUntil: 0, taskLastUpdatedAt: new Map() };
    buckets.set(workspaceKey, created);
    return created;
  };

  const prune = (bucket: WorkspaceBucket, now: number): void => {
    const cutoff = now - windowMs;
    if (bucket.timestamps.length > 0 && (bucket.timestamps[0] ?? cutoff) <= cutoff) {
      bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);
    }
  };

  const check = (workspaceKey: string, taskKey?: string): SlackUpdateBudgetDecision => {
    const now = clock.now();
    const bucket = bucketOf(workspaceKey);
    prune(bucket, now);

    if (bucket.blockedUntil > now) {
      return { go: false, waitMs: bucket.blockedUntil - now, reason: "retry-after" };
    }
    if (taskKey !== undefined && minTaskIntervalMs > 0) {
      const lastAt = bucket.taskLastUpdatedAt.get(taskKey);
      if (lastAt !== undefined && now - lastAt < minTaskIntervalMs) {
        return { go: false, waitMs: minTaskIntervalMs - (now - lastAt), reason: "task-cooldown" };
      }
    }
    if (bucket.timestamps.length >= limitPerWindow) {
      const oldest = bucket.timestamps[0] ?? now;
      const waitMs = Math.max(1, oldest + windowMs - now);
      return { go: false, waitMs, reason: "workspace-budget" };
    }
    return { go: true };
  };

  const consume = (workspaceKey: string, taskKey?: string): SlackUpdateBudgetDecision => {
    const decision = check(workspaceKey, taskKey);
    if (!decision.go) {
      return decision;
    }
    const now = clock.now();
    const bucket = bucketOf(workspaceKey);
    bucket.timestamps.push(now);
    if (taskKey !== undefined) {
      bucket.taskLastUpdatedAt.set(taskKey, now);
    }
    return { go: true };
  };

  const recordRateLimit = (workspaceKey: string, retryAfterMs: number): void => {
    const now = clock.now();
    const wait = Math.max(0, retryAfterMs);
    const bucket = bucketOf(workspaceKey);
    bucket.blockedUntil = Math.max(bucket.blockedUntil, now + wait);
  };

  const stats = (workspaceKey: string): SlackUpdateBudgetStats => {
    const now = clock.now();
    const bucket = bucketOf(workspaceKey);
    prune(bucket, now);
    return {
      usedInWindow: bucket.timestamps.length,
      remaining: Math.max(0, limitPerWindow - bucket.timestamps.length),
      retryAfterMs: Math.max(0, bucket.blockedUntil - now),
    };
  };

  return { check, consume, recordRateLimit, stats };
};
