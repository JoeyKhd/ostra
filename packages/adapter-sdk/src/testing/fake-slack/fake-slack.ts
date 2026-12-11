import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { hmacSha256Hex } from "../../plumbing/signature.ts";
import { systemClock } from "../../plumbing/stores.ts";
import type { Clock } from "../../plumbing/stores.ts";
import { attachFakeSlackSocketServer } from "./ws-server.ts";
import type {
  FakeSlackDisconnectOptions,
  FakeSlackDisconnectReason,
  FakeSlackPushedEnvelope,
  FakeSlackPushOptions,
  FakeSlackRedeliverOptions,
  FakeSlackRedeliverResult,
  FakeSlackSocketAck,
  FakeSlackSocketConnection,
  FakeSlackTrackedEnvelope,
} from "./ws-server.ts";

export type {
  FakeSlackDisconnectOptions,
  FakeSlackDisconnectReason,
  FakeSlackPushedEnvelope,
  FakeSlackPushOptions,
  FakeSlackRedeliverOptions,
  FakeSlackRedeliverResult,
  FakeSlackSocketAck,
  FakeSlackSocketConnection,
  FakeSlackTrackedEnvelope,
} from "./ws-server.ts";

// The fake Slack Web API and Socket Mode server (F-057, F-167..F-172, spec section 5.2; ADR 0078):
// one in-process loopback HTTP + RFC 6455 WebSocket server standing in for the Slack methods and
// Socket Mode transport ostra uses. Built from docs.slack.dev with zero external dependencies:
// `auth.test`, `users.lookupByEmail`, `users.info`, `apps.connections.open`, `conversations.list`,
// `conversations.info`, `conversations.replies`, `chat.postMessage`, `chat.update`,
// `chat.postEphemeral`, `views.open`, `agents.sessions.setStatus`, `agents.sessions.rename`,
// `apps.user.connection.requestAuth`, `tooling.tokens.rotate`, `oauth.v2.access`, and
// `GET /oauth/v2/authorize`. Method errors are Slack's: HTTP 200 with `{ ok: false, error }`,
// except a 429, which carries `Retry-After`.
//
// No dependency, no network beyond loopback, and test-only.

const DEFAULT_BOT_SCOPES = [
  "chat:write",
  "users:read.email",
  "users:read",
  "app_mentions:read",
  "im:history",
  "assistant:write",
  "channels:read",
  "groups:read",
  "channels:history",
  "groups:history",
] as const;

const DEFAULT_APP_SCOPES = ["connections:write"] as const;

const GET_ALLOWED_METHODS = new Set([
  "users.lookupByEmail",
  "users.info",
  "conversations.list",
  "conversations.info",
  "conversations.replies",
]);

const AGENT_SESSION_STATUSES = ["processing", "active", "suspended", "closed"] as const;
export type FakeSlackAgentSessionState = (typeof AGENT_SESSION_STATUSES)[number];
export type FakeSlackAgentSessionError = "feature_disabled" | "missing_scope" | "not_allowed_token_type";
export type FakeSlackRepliesMode = "internal" | "unlisted";

export type FakeSlackRepliesModeOptions = {
  /** When true in `"unlisted"` mode, enforces Tier 1 rate limiting (1 call / 60s → 429). Default `false`. */
  readonly enforceTier1RateLimit?: boolean;
  /** `Retry-After` seconds for Tier 1 429 responses. Default `60`. */
  readonly retryAfterSeconds?: number;
};

export type SlackSignedHeaders = {
  readonly "X-Slack-Signature": string;
  readonly "X-Slack-Request-Timestamp": string;
};

/**
 * Signs an HTTP webhook/interactivity body with Slack's v0 HMAC-SHA256 signature scheme
 * (`v0:<timestamp>:<rawBody>`), producing the headers Slack sends on HTTP mode requests.
 */
export const signSlackRequest = (
  rawBody: string | Uint8Array,
  signingSecret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): SlackSignedHeaders => {
  const ts = String(Math.floor(timestampSeconds));
  const bodyBytes = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  const base = Buffer.concat([Buffer.from(`v0:${ts}:`, "utf8"), bodyBytes]);
  const digest = hmacSha256Hex(signingSecret, base);
  return {
    "X-Slack-Signature": `v0=${digest}`,
    "X-Slack-Request-Timestamp": ts,
  };
};

export type FakeSlackUser = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly displayName: string;
  readonly teamId: string;
  readonly isBot: boolean;
  readonly isEmailConfirmed: boolean;
  readonly isRestricted: boolean;
  readonly isUltraRestricted: boolean;
  readonly isStranger: boolean;
  active: boolean;
};

export type FakeSlackUserInput = {
  readonly email: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly id?: string;
  readonly teamId?: string;
  readonly isBot?: boolean;
  readonly isEmailConfirmed?: boolean;
  readonly isRestricted?: boolean;
  readonly isUltraRestricted?: boolean;
  readonly isStranger?: boolean;
};

export type FakeSlackChannel = {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
  readonly isExtShared: boolean;
  readonly isIm: boolean;
  isMember: boolean;
  readonly isArchived: boolean;
};

export type FakeSlackChannelInput = {
  readonly id?: string;
  readonly name: string;
  readonly isPrivate?: boolean;
  readonly isExtShared?: boolean;
  readonly isMember?: boolean;
  readonly isArchived?: boolean;
};

/** One message posted through `chat.postMessage` (or seeded into a thread), as the fake kept it. */
export type FakeSlackMessage = {
  /** `<channel>:<ts>`. */
  readonly id: string;
  /** The conversation's `D…`, `C…` or `G…` ID. */
  readonly channel: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly user: string;
  readonly text: string;
  readonly blocks: readonly unknown[] | null;
  readonly mrkdwn: boolean;
  readonly unfurlLinks: boolean;
  readonly unfurlMedia: boolean;
  /** SHA-256 of the token that posted it, never the token. */
  readonly tokenDigest: string;
  readonly botId: string | null;
  readonly postedAt: number;
};

/** One successful `chat.update`, as the fake kept it. */
export type FakeSlackEdit = {
  readonly id: string;
  readonly channel: string;
  readonly ts: string;
  readonly text: string;
  readonly blocks: readonly unknown[] | null;
  readonly tokenDigest: string;
  readonly editedAt: number;
};

/** One ephemeral message posted through `chat.postEphemeral`. */
export type FakeSlackEphemeralMessage = {
  readonly channel: string;
  readonly user: string;
  readonly threadTs: string | null;
  readonly text: string;
  readonly blocks: readonly unknown[] | null;
  readonly messageTs: string;
  readonly tokenDigest: string;
  readonly postedAt: number;
};

/** One modal opened through `views.open`. */
export type FakeSlackModalView = {
  readonly id: string;
  readonly triggerId: string;
  readonly view: Readonly<Record<string, unknown>>;
  readonly tokenDigest: string;
  readonly openedAt: number;
};

/** One recorded `agents.sessions.setStatus` call. */
export type FakeSlackAgentSessionStatus = {
  readonly channelId: string;
  readonly threadTs: string;
  readonly status: FakeSlackAgentSessionState;
  readonly tokenDigest: string;
  readonly updatedAt: number;
};

/** One recorded `agents.sessions.rename` call. */
export type FakeSlackAgentSessionRename = {
  readonly channelId: string;
  readonly threadTs: string;
  readonly title: string;
  readonly tokenDigest: string;
  readonly renamedAt: number;
};

/** One recorded `apps.user.connection.requestAuth` call. */
export type FakeSlackAuthRequest = {
  readonly userId: string;
  readonly authUrl: string;
  readonly triggerId: string | null;
  readonly tokenDigest: string;
  readonly requestedAt: number;
};

/** One request, as the fake saw it. */
export type FakeSlackCall = {
  readonly method: string;
  readonly route: string;
  readonly tokenDigest: string | null;
  readonly status: number;
  readonly ok: boolean;
  readonly error: string | null;
  readonly channel: string | null;
  readonly ts: string | null;
};

export type FakeSlackOptions = {
  readonly teamId?: string;
  readonly teamName?: string;
  readonly botUserId?: string;
  readonly botId?: string;
  readonly botName?: string;
  readonly appId?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly signingSecret?: string;
  /** Where the authorize page sends the browser: `<public>/api/slack/callback`, by default. */
  readonly redirectUrl?: string;
  /** The bot scopes the install holds. */
  readonly scopes?: readonly string[];
  /** The app-level scopes the install holds. Default `["connections:write"]`. */
  readonly appScopes?: readonly string[];
  /** The bot token. Default `xoxb-fake-<random>`. */
  readonly token?: string;
  /** The app-level token. Default `xapp-1-fake-<random>`. */
  readonly appToken?: string;
  readonly users?: readonly FakeSlackUserInput[];
  readonly channels?: readonly FakeSlackChannelInput[];
  /** Injectable clock for 3-second `trigger_id` TTL, timestamps and rate windows. */
  readonly clock?: Clock;
  /** Maximum concurrent Socket Mode WebSocket connections. Default `10` (Slack's cap). */
  readonly maxSocketConnections?: number;
};

export type FakeSlack = {
  /** The server's origin, such as `http://127.0.0.1:51234`. */
  readonly url: string;
  /** Slack's Web API root, `${url}/api`: what `OSTRA_SLACK_API_URL` points at. */
  readonly apiUrl: string;
  readonly authorizeUrl: string;
  /** Loopback Socket Mode WebSocket endpoint base (`ws://127.0.0.1:<port>/socket`). */
  readonly wsUrl: string;
  readonly token: string;
  readonly appToken: string;
  readonly appRefreshToken: string;
  readonly signingSecret: string;
  readonly team: { readonly id: string; readonly name: string };
  readonly bot: { readonly id: string; readonly userId: string; readonly name: string };
  readonly appId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUrl: string;
  /** The install's granted bot scopes; edit it to make one missing. */
  readonly scopes: Set<string>;
  /** The install's granted app-level scopes; edit it to make `connections:write` missing. */
  readonly appScopes: Set<string>;
  /** Every known address and its Slack user ID. `addUser`, `deactivateUser` and `removeUser` keep it. */
  readonly knownUsers: Map<string, string>;
  readonly addUser: (input: FakeSlackUserInput) => FakeSlackUser;
  /** Slack answers `account_inactive` for this address from now on, while still knowing it. */
  readonly deactivateUser: (email: string) => void;
  readonly removeUser: (email: string) => void;
  readonly addChannel: (input: FakeSlackChannelInput) => FakeSlackChannel;
  readonly seedThreadMessage: (input: {
    readonly channel: string;
    readonly text: string;
    readonly user?: string;
    readonly threadTs?: string;
    readonly ts?: string;
    readonly botId?: string | null;
    readonly blocks?: readonly unknown[];
  }) => FakeSlackMessage;
  /** Switch `conversations.replies` between internal (Tier 3, max 1000) and unlisted (Tier 1, max 15). */
  readonly setRepliesMode: (mode: FakeSlackRepliesMode, options?: FakeSlackRepliesModeOptions) => void;
  /** Switch `agents.sessions.setStatus` / `rename` into an error mode (or `null` to restore). */
  readonly setAgentSessionsError: (error: FakeSlackAgentSessionError | null) => void;
  /** Issue a single-use `trigger_id` valid for `ttlMs` (default 3,000 ms on the fake's clock). */
  readonly issueTriggerId: (input?: { readonly userId?: string; readonly ttlMs?: number }) => string;
  /** Issue a single-use app-level refresh token usable with `tooling.tokens.rotate` or `oauth.v2.access`. */
  readonly issueAppRefreshToken: () => string;
  /** The bot is a legacy custom integration: `users.lookupByEmail` refuses. */
  readonly setCustomBotUser: (enabled: boolean) => void;
  /** Every bot token issued so far answers `token_expired`; a refresh still works. */
  readonly expireToken: () => void;
  /** Every app-level token issued so far answers `token_expired`; a rotation still works. */
  readonly expireAppToken: () => void;
  /** Turns token rotation on (default) or off for the next code exchange. */
  readonly rotate: (on?: boolean) => void;
  /** The next Web API call answers 429 with this `Retry-After`, once. */
  readonly rateLimitNext: (seconds: number) => void;
  /** The next Web API call answers `{ ok: false, error }`, once. */
  readonly failNext: (error: string) => void;
  /** The workspace's token answers `account_inactive` (the default), or works again. */
  readonly deactivateWorkspace: (active?: boolean) => void;
  /** An authorization code without the page, for the OAuth tests. */
  readonly issueCode: (input?: { readonly redirectUri?: string }) => string;
  /** The next authorize visit answers `error=access_denied`, once. */
  readonly denyNextAuthorize: () => void;
  /** A message another bot posted in a conversation, for `cant_update_message`. */
  readonly seedOtherBotMessage: (input: { readonly channel: string; readonly text: string }) => { readonly channel: string; readonly ts: string };
  /** Socket Mode test controls. */
  readonly pushEvent: (payload: Readonly<Record<string, unknown>>, options?: FakeSlackPushOptions) => FakeSlackPushedEnvelope;
  readonly pushInteractive: (payload: Readonly<Record<string, unknown>>, options?: FakeSlackPushOptions) => FakeSlackPushedEnvelope;
  readonly pushDisconnect: (reason: FakeSlackDisconnectReason, options?: FakeSlackDisconnectOptions) => boolean;
  readonly redeliverUnacked: (envelopeId: string, options?: FakeSlackRedeliverOptions) => FakeSlackRedeliverResult;
  readonly socketAcks: () => readonly FakeSlackSocketAck[];
  readonly unackedEnvelopes: () => readonly FakeSlackTrackedEnvelope[];
  readonly socketConnections: () => readonly FakeSlackSocketConnection[];
  readonly socketRejectedCount: () => number;
  readonly waitForSocketConnections: (count: number, timeoutMs?: number) => Promise<void>;
  readonly waitForSocketAck: (envelopeId: string, timeoutMs?: number) => Promise<FakeSlackSocketAck>;
  readonly closeSocketConnection: (connectionId: string, code?: number) => boolean;
  /** Everything posted, newest last. */
  readonly messages: () => readonly FakeSlackMessage[];
  /** Every successful edit, newest last. */
  readonly edits: () => readonly FakeSlackEdit[];
  /** Every ephemeral message posted, newest last. */
  readonly ephemerals: () => readonly FakeSlackEphemeralMessage[];
  /** Every modal view opened, newest last. */
  readonly views: () => readonly FakeSlackModalView[];
  /** Every recorded `agents.sessions.setStatus`, newest last. */
  readonly agentSessionStatuses: () => readonly FakeSlackAgentSessionStatus[];
  /** Every recorded `agents.sessions.rename`, newest last. */
  readonly agentSessionRenames: () => readonly FakeSlackAgentSessionRename[];
  /** Every recorded `apps.user.connection.requestAuth`, newest last. */
  readonly authRequests: () => readonly FakeSlackAuthRequest[];
  /** Every request, newest last. */
  readonly calls: () => readonly FakeSlackCall[];
  readonly close: () => Promise<void>;
};

type CodeRecord = { readonly redirectUri: string; used: boolean };
type RefreshRecord = { used: boolean };
type TriggerRecord = { readonly expiresAt: number; used: boolean; readonly userId: string | null };

const portOf = (server: { readonly address: () => unknown }): number => {
  const address = server.address();
  const port: unknown = typeof address === "object" && address !== null ? Reflect.get(address, "port") : undefined;
  if (typeof port !== "number") {
    throw new Error("the fake server isn't listening");
  }
  return port;
};

const readBody = (request: IncomingMessage): Promise<Buffer> => {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    resolve(Buffer.concat(chunks));
  });
  request.on("error", reject);
  return promise;
};

const sendJson = (response: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void => {
  response.writeHead(status, { "content-type": "application/json;charset=UTF-8", ...headers });
  response.end(JSON.stringify(body));
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses a JSON or URL-encoded form body while preserving structured fields (`blocks`, `view`). */
const rawFieldsOf = (body: Buffer, contentType: string): Readonly<Record<string, unknown>> => {
  const text = body.toString("utf8");
  if (text === "") return {};
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {};
    }
    return isRecord(parsed) ? parsed : {};
  }
  return Object.fromEntries(new URLSearchParams(text));
};

const stringField = (fields: Readonly<Record<string, unknown>>, name: string): string | null => {
  const value = fields[name];
  if (typeof value === "string") {
    return value === "" ? null : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
};

const rawTextField = (fields: Readonly<Record<string, unknown>>, name: string): string => {
  const value = fields[name];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
};

const boolField = (fields: Readonly<Record<string, unknown>>, name: string, fallback: boolean): boolean => {
  const value = fields[name];
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value !== "false" && value !== "0";
  return fallback;
};

const numberField = (fields: Readonly<Record<string, unknown>>, name: string): number | null => {
  const value = fields[name];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const toUnknownArray = (value: unknown): readonly unknown[] | null => {
  if (!Array.isArray(value)) return null;
  const result: unknown[] = [];
  for (const item of value) {
    result.push(item);
  }
  return result;
};

const arrayField = (fields: Readonly<Record<string, unknown>>, name: string): readonly unknown[] | null => {
  const value = fields[name];
  const direct = toUnknownArray(value);
  if (direct !== null) return direct;
  if (typeof value === "string" && value.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(value);
      return toUnknownArray(parsed);
    } catch {
      return null;
    }
  }
  return null;
};

const objectField = (fields: Readonly<Record<string, unknown>>, name: string): Readonly<Record<string, unknown>> | null => {
  const value = fields[name];
  if (isRecord(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
};

const paramString = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, name: string): string | null =>
  stringField(fields, name) ?? query.get(name);

const paramBool = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, name: string, fallback: boolean): boolean => {
  if (fields[name] !== undefined) return boolField(fields, name, fallback);
  const queryValue = query.get(name);
  if (queryValue === null) return fallback;
  return queryValue !== "false" && queryValue !== "0";
};

const paramNumber = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, name: string): number | null => {
  const fromFields = numberField(fields, name);
  if (fromFields !== null) return fromFields;
  const queryValue = query.get(name);
  if (queryValue === null || queryValue.trim() === "") return null;
  const parsed = Number.parseInt(queryValue, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const bearerTokenOf = (request: IncomingMessage): string | null => {
  const header = request.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    return token === "" ? null : token;
  }
  return null;
};

const tokenOf = (request: IncomingMessage, fields: Readonly<Record<string, unknown>>, query: URLSearchParams): string | null =>
  bearerTokenOf(request) ?? stringField(fields, "token") ?? query.get("token");

const digestOf = (token: string): string => createHash("sha256").update(token).digest("hex");

const random = (prefix: string): string => `${prefix}${randomBytes(12).toString("hex")}`;

const parseTs = (ts: string): readonly [number, number] => {
  const [secPart, seqPart] = ts.split(".");
  const sec = Number.parseInt(secPart ?? "0", 10);
  const seq = Number.parseInt((seqPart ?? "0").padEnd(6, "0").slice(0, 6), 10);
  return [Number.isFinite(sec) ? sec : 0, Number.isFinite(seq) ? seq : 0];
};

const compareTs = (a: string, b: string): number => {
  const [aSec, aSeq] = parseTs(a);
  const [bSec, bSeq] = parseTs(b);
  if (aSec !== bSec) return aSec - bSec;
  return aSeq - bSeq;
};

const encodeCursor = (offset: number): string => Buffer.from(`offset:${String(offset)}`, "utf8").toString("base64");

const decodeCursor = (cursor: string | null): number | null => {
  if (cursor === null || cursor === "") return 0;
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf8");
    if (!decoded.startsWith("offset:")) return null;
    const offset = Number.parseInt(decoded.slice("offset:".length), 10);
    return Number.isFinite(offset) && offset >= 0 ? offset : null;
  } catch {
    return null;
  }
};

const isAgentSessionState = (value: string): value is FakeSlackAgentSessionState =>
  AGENT_SESSION_STATUSES.some((candidate) => candidate === value);

/** Starts the fake Slack Web API and loopback Socket Mode WebSocket server. */
export const startFakeSlack = async (options: FakeSlackOptions = {}): Promise<FakeSlack> => {
  const clock = options.clock ?? systemClock;
  const team = { id: options.teamId ?? "T0FAKEOSTRA", name: options.teamName ?? "Acme Test" };
  const bot = {
    id: options.botId ?? "B0FAKEOSTRA",
    userId: options.botUserId ?? "U0FAKEBOT",
    name: options.botName ?? "ostra",
  };
  const appId = options.appId ?? "A0FAKEOSTRA";
  const clientId = options.clientId ?? "fake-client-id";
  const clientSecret = options.clientSecret ?? "fake-client-secret";
  const signingSecret = options.signingSecret ?? random("slack-signing-");
  const redirectUrl = options.redirectUrl ?? "http://localhost:3000/api/slack/callback";
  const token = options.token ?? random("xoxb-fake-");
  const appToken = options.appToken ?? random("xapp-1-fake-");
  const scopes = new Set(options.scopes ?? DEFAULT_BOT_SCOPES);
  const appScopes = new Set(options.appScopes ?? DEFAULT_APP_SCOPES);

  const knownUsers = new Map<string, string>();
  const usersById = new Map<string, FakeSlackUser>();
  const inactiveEmails = new Set<string>();
  const channelsById = new Map<string, FakeSlackChannel>();
  let customBotUser = false;
  let workspaceActive = true;
  let rotating = false;
  let agentSessionsError: FakeSlackAgentSessionError | null = null;
  let repliesMode: FakeSlackRepliesMode = "internal";
  let repliesEnforceTier1 = false;
  let repliesRetryAfterSeconds = 60;
  let repliesWindowStart = 0;
  let repliesCallsInWindow = 0;

  const validTokens = new Set<string>([token]);
  const expiredTokens = new Set<string>();
  const validAppTokens = new Set<string>([appToken]);
  const expiredAppTokens = new Set<string>();
  const socketTickets = new Set<string>();

  const addUser = (input: FakeSlackUserInput): FakeSlackUser => {
    const id = input.id ?? random("U0FAKE");
    const defaultName = input.email.split("@")[0] ?? input.email;
    const name = input.name ?? defaultName;
    const user: FakeSlackUser = {
      id,
      email: input.email,
      name,
      displayName: input.displayName ?? name,
      teamId: input.teamId ?? team.id,
      isBot: input.isBot ?? false,
      isEmailConfirmed: input.isEmailConfirmed ?? true,
      isRestricted: input.isRestricted ?? false,
      isUltraRestricted: input.isUltraRestricted ?? false,
      isStranger: input.isStranger ?? false,
      active: true,
    };
    knownUsers.set(input.email.toLowerCase(), id);
    usersById.set(id, user);
    inactiveEmails.delete(input.email.toLowerCase());
    return user;
  };
  for (const user of options.users ?? []) {
    addUser(user);
  }

  const addChannel = (input: FakeSlackChannelInput): FakeSlackChannel => {
    const isPrivate = input.isPrivate ?? false;
    const id = input.id ?? random(isPrivate ? "G0FAKE" : "C0FAKE");
    const channel: FakeSlackChannel = {
      id,
      name: input.name,
      isPrivate,
      isExtShared: input.isExtShared ?? false,
      isIm: false,
      isMember: input.isMember ?? true,
      isArchived: input.isArchived ?? false,
    };
    channelsById.set(id, channel);
    return channel;
  };
  for (const channel of options.channels ?? []) {
    addChannel(channel);
  }

  const userByEmail = (email: string): FakeSlackUser | null => {
    const normalized = email.toLowerCase();
    const id = knownUsers.get(normalized);
    if (id === undefined) return null;
    const stored = usersById.get(id);
    if (stored !== undefined) return stored;
    const name = normalized.split("@")[0] ?? normalized;
    const user: FakeSlackUser = {
      id,
      email: normalized,
      name,
      displayName: name,
      teamId: team.id,
      isBot: false,
      isEmailConfirmed: true,
      isRestricted: false,
      isUltraRestricted: false,
      isStranger: false,
      active: !inactiveEmails.has(normalized),
    };
    usersById.set(id, user);
    return user;
  };

  const deactivateUser = (email: string): void => {
    const normalized = email.toLowerCase();
    inactiveEmails.add(normalized);
    const user = userByEmail(normalized);
    if (user !== null) user.active = false;
  };

  const removeUser = (email: string): void => {
    const normalized = email.toLowerCase();
    const id = knownUsers.get(normalized);
    knownUsers.delete(normalized);
    inactiveEmails.delete(normalized);
    if (id !== undefined) usersById.delete(id);
  };

  const dmChannels = new Map<string, string>();
  const dmOpen = (userId: string): string => {
    const existing = dmChannels.get(userId);
    if (existing !== undefined) return existing;
    const opened = random("D0FAKE");
    dmChannels.set(userId, opened);
    return opened;
  };

  const isKnownDm = (channelId: string): boolean => [...dmChannels.values()].includes(channelId);

  const messages: FakeSlackMessage[] = [];
  const edits: FakeSlackEdit[] = [];
  const ephemerals: FakeSlackEphemeralMessage[] = [];
  const views: FakeSlackModalView[] = [];
  const agentSessionStatuses: FakeSlackAgentSessionStatus[] = [];
  const agentSessionRenames: FakeSlackAgentSessionRename[] = [];
  const authRequests: FakeSlackAuthRequest[] = [];
  const calls: FakeSlackCall[] = [];

  let messageSeq = 0;
  const nextTs = (): string => {
    messageSeq += 1;
    return `${String(Math.floor(clock.now() / 1000))}.${String(messageSeq).padStart(6, "0")}`;
  };

  const codes = new Map<string, CodeRecord>();
  const issueCode = (input: { readonly redirectUri?: string } = {}): string => {
    const code = random("code-");
    codes.set(code, { redirectUri: input.redirectUri ?? redirectUrl, used: false });
    return code;
  };

  const refreshTokens = new Map<string, RefreshRecord>();
  const appRefreshTokens = new Map<string, RefreshRecord>();
  const issueAppRefreshToken = (): string => {
    const refresh = random("xoxe-1-app-fake-");
    appRefreshTokens.set(refresh, { used: false });
    return refresh;
  };
  const appRefreshToken = issueAppRefreshToken();

  const triggerIds = new Map<string, TriggerRecord>();
  const registerTriggerId = (id: string, input: { readonly userId?: string; readonly ttlMs?: number } = {}): string => {
    triggerIds.set(id, {
      expiresAt: clock.now() + (input.ttlMs ?? 3000),
      used: false,
      userId: input.userId ?? null,
    });
    return id;
  };
  const issueTriggerId = (input: { readonly userId?: string; readonly ttlMs?: number } = {}): string =>
    registerTriggerId(random("trig-"), input);

  let rateLimit: number | null = null;
  let failNextError: string | null = null;
  let denyNext = false;

  type Answer = {
    readonly status: number;
    readonly body: Record<string, unknown>;
    readonly headers?: Readonly<Record<string, string>>;
    readonly channel?: string;
    readonly ts?: string;
  };
  const ok = (body: Record<string, unknown>, channel?: string, ts?: string): Answer => ({
    status: 200,
    body: { ok: true, ...body },
    ...(channel === undefined ? {} : { channel }),
    ...(ts === undefined ? {} : { ts }),
  });
  const error = (name: string, extra: Record<string, unknown> = {}, status = 200, headers: Readonly<Record<string, string>> = {}): Answer => ({
    status,
    body: { ok: false, error: name, ...extra },
    headers,
  });

  const authenticate = (candidate: string | null): Answer | null => {
    if (candidate === null) return error("not_authed");
    if (!validTokens.has(candidate)) return error("invalid_auth");
    if (expiredTokens.has(candidate)) return error("token_expired");
    if (!workspaceActive) return error("account_inactive");
    return null;
  };

  const authenticateApp = (headerToken: string | null): Answer | null => {
    if (headerToken === null) return error("not_authed");
    if (validTokens.has(headerToken) && !validAppTokens.has(headerToken)) return error("not_allowed_token_type");
    if (!validAppTokens.has(headerToken)) return error("invalid_auth");
    if (expiredAppTokens.has(headerToken)) return error("token_expired");
    if (!workspaceActive) return error("account_inactive");
    return null;
  };

  const requireScope = (scope: string): Answer | null =>
    scopes.has(scope) ? null : error("missing_scope", { needed: scope, provided: [...scopes].join(",") });

  const requireAppScope = (scope: string): Answer | null =>
    appScopes.has(scope) ? null : error("missing_scope", { needed: scope, provided: [...appScopes].join(",") });

  const userWireOf = (user: FakeSlackUser, includeEmail: boolean): Record<string, unknown> => ({
    id: user.id,
    team_id: user.teamId,
    name: user.name,
    deleted: !user.active,
    is_bot: user.isBot,
    is_restricted: user.isRestricted,
    is_ultra_restricted: user.isUltraRestricted,
    is_stranger: user.isStranger,
    is_email_confirmed: user.isEmailConfirmed,
    profile: {
      ...(includeEmail ? { email: user.email } : {}),
      display_name: user.displayName,
      real_name: user.name,
    },
  });

  const channelWireOf = (channel: FakeSlackChannel): Record<string, unknown> => ({
    id: channel.id,
    name: channel.name,
    is_channel: !channel.isPrivate && !channel.isIm,
    is_group: channel.isPrivate && !channel.isIm,
    is_im: channel.isIm,
    is_private: channel.isPrivate,
    is_ext_shared: channel.isExtShared,
    is_member: channel.isMember,
    is_archived: channel.isArchived,
  });

  const dmWireOf = (channelId: string, userId: string): Record<string, unknown> => ({
    id: channelId,
    name: channelId,
    user: userId,
    is_channel: false,
    is_group: false,
    is_im: true,
    is_private: true,
    is_ext_shared: false,
    is_member: true,
    is_archived: false,
  });

  const lookupByEmail = (email: string | null, queryToken: string | null): Answer => {
    if (email === null) return error("missing_argument", { arg: "email" });
    const auth = authenticate(queryToken);
    if (auth !== null) return auth;
    const scope = requireScope("users:read.email");
    if (scope !== null) return scope;
    if (customBotUser) return error("not_allowed_token_type", { warning: "custom bot users cannot use this method" });
    const user = userByEmail(email);
    if (user === null) return error("users_not_found");
    if (!user.active || inactiveEmails.has(email.toLowerCase())) return error("account_inactive");
    return ok({ user: userWireOf(user, true) });
  };

  const userInfo = (userId: string | null, candidateToken: string | null): Answer => {
    const auth = authenticate(candidateToken);
    if (auth !== null) return auth;
    const scope = requireScope("users:read");
    if (scope !== null) return scope;
    if (userId === null) return error("missing_argument", { arg: "user" });
    const user = usersById.get(userId);
    if (user === undefined) return error("user_not_found");
    return ok({ user: userWireOf(user, scopes.has("users:read.email")) });
  };

  let listenPort = 0;

  const openConnection = (headerToken: string | null): Answer => {
    const auth = authenticateApp(headerToken);
    if (auth !== null) return auth;
    const scope = requireAppScope("connections:write");
    if (scope !== null) return scope;
    const ticket = random("ticket-");
    socketTickets.add(ticket);
    return ok({ url: `ws://127.0.0.1:${String(listenPort)}/socket?ticket=${ticket}` });
  };

  const listConversations = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, candidateToken: string | null): Answer => {
    const auth = authenticate(candidateToken);
    if (auth !== null) return auth;
    const typesRaw = paramString(query, fields, "types") ?? "public_channel";
    const requestedTypes = new Set(
      typesRaw
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== ""),
    );
    if (requestedTypes.has("public_channel")) {
      const scope = requireScope("channels:read");
      if (scope !== null) return scope;
    }
    if (requestedTypes.has("private_channel")) {
      const scope = requireScope("groups:read");
      if (scope !== null) return scope;
    }
    if (requestedTypes.has("im") && !scopes.has("im:read") && !scopes.has("im:history")) {
      return error("missing_scope", { needed: "im:read", provided: [...scopes].join(",") });
    }
    const excludeArchived = paramBool(query, fields, "exclude_archived", false);
    const limit = Math.max(1, Math.min(paramNumber(query, fields, "limit") ?? 100, 1000));
    const offset = decodeCursor(paramString(query, fields, "cursor"));
    if (offset === null) return error("invalid_cursor");

    const matching: Record<string, unknown>[] = [];
    for (const channel of channelsById.values()) {
      if (excludeArchived && channel.isArchived) continue;
      if (!channel.isPrivate && requestedTypes.has("public_channel")) {
        matching.push(channelWireOf(channel));
      } else if (channel.isPrivate && requestedTypes.has("private_channel")) {
        matching.push(channelWireOf(channel));
      }
    }
    if (requestedTypes.has("im")) {
      for (const [userId, dmId] of dmChannels.entries()) {
        matching.push(dmWireOf(dmId, userId));
      }
    }

    const page = matching.slice(offset, offset + limit);
    const nextCursor = offset + limit < matching.length ? encodeCursor(offset + limit) : "";
    return ok({ channels: page, response_metadata: { next_cursor: nextCursor } });
  };

  const conversationInfo = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, candidateToken: string | null): Answer => {
    const auth = authenticate(candidateToken);
    if (auth !== null) return auth;
    const channelId = paramString(query, fields, "channel");
    if (channelId === null) return error("missing_argument", { arg: "channel" });
    const channel = channelsById.get(channelId);
    if (channel !== undefined) {
      const scope = requireScope(channel.isPrivate ? "groups:read" : "channels:read");
      if (scope !== null) return scope;
      return ok({ channel: channelWireOf(channel) }, channel.id);
    }
    for (const [userId, dmId] of dmChannels.entries()) {
      if (dmId === channelId) {
        if (!scopes.has("im:read") && !scopes.has("im:history")) {
          return error("missing_scope", { needed: "im:read", provided: [...scopes].join(",") });
        }
        return ok({ channel: dmWireOf(dmId, userId) }, dmId);
      }
    }
    return error("channel_not_found");
  };

  const conversationReplies = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>, candidateToken: string | null): Answer => {
    const auth = authenticate(candidateToken);
    if (auth !== null) return auth;
    const channelId = paramString(query, fields, "channel");
    const ts = paramString(query, fields, "ts");
    if (channelId === null) return error("channel_not_found");
    if (ts === null) return error("thread_not_found");

    const channel = channelsById.get(channelId);
    const dm = isKnownDm(channelId);
    if (channel === undefined && !dm) return error("channel_not_found");
    if (channel !== undefined && !channel.isMember) return error("not_in_channel");

    const requiredScope = dm ? "im:history" : channel?.isPrivate === true ? "groups:history" : "channels:history";
    const scope = requireScope(requiredScope);
    if (scope !== null) return scope;

    if (repliesMode === "unlisted" && repliesEnforceTier1) {
      const now = clock.now();
      if (now - repliesWindowStart >= 60_000) {
        repliesWindowStart = now;
        repliesCallsInWindow = 0;
      }
      if (repliesCallsInWindow >= 1) {
        return error("ratelimited", {}, 429, { "retry-after": String(repliesRetryAfterSeconds) });
      }
      repliesCallsInWindow += 1;
    }

    const threadMessages = messages
      .filter((message) => message.channel === channelId && (message.ts === ts || message.threadTs === ts))
      .sort((a, b) => compareTs(a.ts, b.ts));
    if (threadMessages.length === 0) return error("thread_not_found");

    const oldest = paramString(query, fields, "oldest");
    const latest = paramString(query, fields, "latest");
    const inclusive = paramBool(query, fields, "inclusive", false);
    const filtered = threadMessages.filter((message) => {
      if (oldest !== null) {
        const cmp = compareTs(message.ts, oldest);
        if (inclusive ? cmp < 0 : cmp <= 0) return false;
      }
      if (latest !== null) {
        const cmp = compareTs(message.ts, latest);
        if (inclusive ? cmp > 0 : cmp >= 0) return false;
      }
      return true;
    });

    const maxLimit = repliesMode === "unlisted" ? 15 : 1000;
    const requested = paramNumber(query, fields, "limit");
    const limit = Math.max(1, Math.min(requested ?? maxLimit, maxLimit));
    const offset = decodeCursor(paramString(query, fields, "cursor"));
    if (offset === null) return error("invalid_cursor");

    const page = filtered.slice(offset, offset + limit);
    const hasMore = offset + limit < filtered.length;
    const nextCursor = hasMore ? encodeCursor(offset + limit) : "";
    return ok(
      {
        messages: page.map((message) => ({
          type: "message",
          user: message.user,
          ...(message.botId === null ? {} : { bot_id: message.botId }),
          text: message.text,
          ts: message.ts,
          thread_ts: message.threadTs ?? ts,
          ...(message.blocks === null ? {} : { blocks: message.blocks }),
        })),
        has_more: hasMore,
        response_metadata: { next_cursor: nextCursor },
      },
      channelId,
      ts,
    );
  };

  const resolveWritableChannel = (channel: string): { readonly ok: true; readonly channelId: string } | { readonly ok: false; readonly answer: Answer } => {
    if (channel.startsWith("U")) {
      const user = usersById.get(channel);
      if (user?.active === true) {
        return { ok: true, channelId: dmOpen(user.id) };
      }
      return { ok: false, answer: error("channel_not_found") };
    }
    if (channel.startsWith("D")) {
      return isKnownDm(channel) ? { ok: true, channelId: channel } : { ok: false, answer: error("channel_not_found") };
    }
    const found = channelsById.get(channel);
    if (found === undefined) return { ok: false, answer: error("channel_not_found") };
    if (!found.isMember) return { ok: false, answer: error("not_in_channel") };
    return { ok: true, channelId: found.id };
  };

  const postMessage = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    const scope = requireScope("chat:write");
    if (scope !== null) return scope;
    const channel = stringField(fields, "channel");
    const text = rawTextField(fields, "text");
    if (channel === null) return error("channel_not_found");
    if (text.length > 40_000) return error("msg_too_long", { warning: "message_truncated" });
    const resolved = resolveWritableChannel(channel);
    if (!resolved.ok) return resolved.answer;
    const conversation = resolved.channelId;
    const ts = nextTs();
    const threadTs = stringField(fields, "thread_ts");
    const blocks = arrayField(fields, "blocks");
    const message: FakeSlackMessage = {
      id: `${conversation}:${ts}`,
      channel: conversation,
      ts,
      threadTs,
      user: bot.userId,
      text,
      blocks,
      mrkdwn: boolField(fields, "mrkdwn", true),
      unfurlLinks: boolField(fields, "unfurl_links", false),
      unfurlMedia: boolField(fields, "unfurl_media", true),
      tokenDigest: digestOf(credentials ?? ""),
      botId: bot.id,
      postedAt: clock.now(),
    };
    messages.push(message);
    return ok(
      {
        channel: conversation,
        ts,
        message: {
          type: "message",
          user: bot.userId,
          bot_id: bot.id,
          text,
          ts,
          channel: conversation,
          ...(threadTs === null ? {} : { thread_ts: threadTs }),
          ...(blocks === null ? {} : { blocks }),
        },
      },
      conversation,
      ts,
    );
  };

  const updateMessage = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    const scope = requireScope("chat:write");
    if (scope !== null) return scope;
    const channel = stringField(fields, "channel");
    const ts = stringField(fields, "ts");
    const text = rawTextField(fields, "text");
    if (channel === null || channel.startsWith("U")) return error("channel_not_found");
    if (!isKnownDm(channel) && !channelsById.has(channel)) return error("channel_not_found");
    if (ts === null) return error("message_not_found");
    const message = messages.find((one) => one.channel === channel && one.ts === ts);
    if (message === undefined) return error("message_not_found");
    if (message.botId !== bot.id) return error("cant_update_message");
    const hasBlocksKey = Object.prototype.hasOwnProperty.call(fields, "blocks");
    const blocks = hasBlocksKey ? arrayField(fields, "blocks") : message.blocks;
    const edited: FakeSlackMessage = { ...message, text, blocks };
    const index = messages.indexOf(message);
    messages[index] = edited;
    edits.push({ id: message.id, channel, ts, text, blocks, tokenDigest: digestOf(credentials ?? ""), editedAt: clock.now() });
    return ok({ channel, ts, text, ...(blocks === null ? {} : { message: { text, blocks } }) }, channel, ts);
  };

  const postEphemeral = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    const scope = requireScope("chat:write");
    if (scope !== null) return scope;
    const channel = stringField(fields, "channel");
    const userId = stringField(fields, "user");
    if (channel === null) return error("channel_not_found");
    if (userId === null) return error("user_not_in_channel");
    const user = usersById.get(userId);
    if (user?.active !== true) return error("user_not_in_channel");
    const resolved = resolveWritableChannel(channel);
    if (!resolved.ok) return resolved.answer;
    const text = rawTextField(fields, "text");
    const threadTs = stringField(fields, "thread_ts");
    const blocks = arrayField(fields, "blocks");
    const messageTs = nextTs();
    ephemerals.push({
      channel: resolved.channelId,
      user: userId,
      threadTs,
      text,
      blocks,
      messageTs,
      tokenDigest: digestOf(credentials ?? ""),
      postedAt: clock.now(),
    });
    return ok({ message_ts: messageTs }, resolved.channelId, messageTs);
  };

  const openView = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    const triggerId = stringField(fields, "trigger_id");
    const view = objectField(fields, "view");
    if (triggerId === null || view === null) return error("invalid_arguments");
    const record = triggerIds.get(triggerId);
    if (record === undefined || record.used || clock.now() > record.expiresAt) {
      return error("expired_trigger_id");
    }
    record.used = true;
    const id = random("V0FAKE");
    views.push({
      id,
      triggerId,
      view,
      tokenDigest: digestOf(credentials ?? ""),
      openedAt: clock.now(),
    });
    return ok({ view: { id, ...view } });
  };

  const setAgentSessionStatus = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    if (agentSessionsError !== null) return error(agentSessionsError);
    const writeScope = requireScope("chat:write");
    if (writeScope !== null) return writeScope;
    const assistantScope = requireScope("assistant:write");
    if (assistantScope !== null) return assistantScope;
    const channelId = stringField(fields, "channel_id") ?? stringField(fields, "channel");
    const threadTs = stringField(fields, "thread_ts");
    const status = stringField(fields, "status");
    if (channelId === null || threadTs === null || status === null || !isAgentSessionState(status)) {
      return error("invalid_arguments");
    }
    const channel = channelsById.get(channelId);
    if (channel === undefined && !isKnownDm(channelId)) return error("channel_not_found");
    if (channel !== undefined && !channel.isMember) return error("not_in_channel");
    agentSessionStatuses.push({
      channelId,
      threadTs,
      status,
      tokenDigest: digestOf(credentials ?? ""),
      updatedAt: clock.now(),
    });
    return ok({}, channelId, threadTs);
  };

  const renameAgentSession = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    if (agentSessionsError !== null) return error(agentSessionsError);
    const writeScope = requireScope("chat:write");
    if (writeScope !== null) return writeScope;
    const assistantScope = requireScope("assistant:write");
    if (assistantScope !== null) return assistantScope;
    const channelId = stringField(fields, "channel_id") ?? stringField(fields, "channel");
    const threadTs = stringField(fields, "thread_ts");
    const title = stringField(fields, "title");
    if (channelId === null || threadTs === null || title === null) {
      return error("invalid_arguments");
    }
    const channel = channelsById.get(channelId);
    if (channel === undefined && !isKnownDm(channelId)) return error("channel_not_found");
    if (channel !== undefined && !channel.isMember) return error("not_in_channel");
    agentSessionRenames.push({
      channelId,
      threadTs,
      title,
      tokenDigest: digestOf(credentials ?? ""),
      renamedAt: clock.now(),
    });
    return ok({}, channelId, threadTs);
  };

  const requestUserAuth = (fields: Readonly<Record<string, unknown>>, headerToken: string | null): Answer => {
    const credentials = headerToken ?? stringField(fields, "token");
    const auth = authenticate(credentials);
    if (auth !== null) return auth;
    const userId = stringField(fields, "user_id") ?? stringField(fields, "user");
    const authUrl = stringField(fields, "auth_url");
    if (userId === null) return error("missing_argument", { arg: "user_id" });
    if (authUrl === null) return error("missing_argument", { arg: "auth_url" });
    const triggerId = stringField(fields, "trigger_id");
    authRequests.push({
      userId,
      authUrl,
      triggerId,
      tokenDigest: digestOf(credentials ?? ""),
      requestedAt: clock.now(),
    });
    return ok({});
  };

  const rotateToolingToken = (query: URLSearchParams, fields: Readonly<Record<string, unknown>>): Answer => {
    const refreshToken = paramString(query, fields, "refresh_token");
    if (refreshToken === null) return error("invalid_refresh_token");
    const record = appRefreshTokens.get(refreshToken);
    if (record === undefined || record.used) return error("invalid_refresh_token");
    record.used = true;
    const nextAppToken = random("xapp-1-fake-");
    const nextRefresh = random("xoxe-1-app-fake-");
    validAppTokens.add(nextAppToken);
    appRefreshTokens.set(nextRefresh, { used: false });
    const iat = Math.floor(clock.now() / 1000);
    return ok({
      token: nextAppToken,
      refresh_token: nextRefresh,
      team_id: team.id,
      user_id: bot.userId,
      iat,
      exp: iat + 43_200,
    });
  };

  const exchange = (request: IncomingMessage, fields: Readonly<Record<string, unknown>>): Answer => {
    let basicClientId: string | null = null;
    let basicClientSecret: string | null = null;
    const header = request.headers.authorization;
    if (typeof header === "string" && header.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
      const [id, secret] = decoded.split(":");
      basicClientId = id ?? null;
      basicClientSecret = secret ?? null;
    }
    const suppliedId = stringField(fields, "client_id") ?? basicClientId;
    const suppliedSecret = stringField(fields, "client_secret") ?? basicClientSecret;
    if (suppliedId !== clientId || suppliedSecret !== clientSecret) return error("bad_client_secret");
    const scope = [...scopes].join(",");
    const grant = stringField(fields, "grant_type") ?? "";
    const refreshToken = stringField(fields, "refresh_token");
    if (grant === "refresh_token" || refreshToken !== null) {
      if (refreshToken === null) return error("invalid_refresh_token");
      const appRecord = appRefreshTokens.get(refreshToken);
      if (appRecord !== undefined) {
        if (appRecord.used) return error("invalid_refresh_token");
        appRecord.used = true;
        const nextAppToken = random("xapp-1-fake-");
        const nextRefresh = random("xoxe-1-app-fake-");
        validAppTokens.add(nextAppToken);
        appRefreshTokens.set(nextRefresh, { used: false });
        return ok({
          access_token: nextAppToken,
          token_type: "app",
          scope: [...appScopes].join(","),
          app_id: appId,
          expires_in: 43_200,
          refresh_token: nextRefresh,
          team: { name: team.name, id: team.id },
        });
      }
      const record = refreshTokens.get(refreshToken);
      if (record === undefined || record.used) return error("invalid_refresh_token");
      record.used = true;
      const accessToken = random("xoxb-fake-");
      const nextRefresh = random("xoxe-1-fake-");
      validTokens.add(accessToken);
      refreshTokens.set(nextRefresh, { used: false });
      return ok({
        access_token: accessToken,
        token_type: "bot",
        scope,
        bot_user_id: bot.userId,
        app_id: appId,
        expires_in: 43_200,
        refresh_token: nextRefresh,
        team: { name: team.name, id: team.id },
      });
    }
    const code = stringField(fields, "code");
    if (code === null) return error("invalid_code");
    const record = codes.get(code);
    if (record === undefined || record.used) return error("invalid_code");
    const redirectUri = stringField(fields, "redirect_uri");
    if (redirectUri !== null && redirectUri !== record.redirectUri) return error("bad_redirect_uri");
    record.used = true;
    const refresh = rotating ? random("xoxe-1-fake-") : null;
    if (refresh !== null) refreshTokens.set(refresh, { used: false });
    return ok({
      access_token: token,
      token_type: "bot",
      scope,
      bot_user_id: bot.userId,
      app_id: appId,
      ...(refresh === null ? {} : { expires_in: 43_200, refresh_token: refresh }),
      team: { name: team.name, id: team.id },
    });
  };

  const authorize = (requestUrl: string): Answer => {
    const url = new URL(requestUrl, "http://127.0.0.1");
    if (url.searchParams.get("client_id") !== clientId) {
      return { status: 400, body: { ok: false, error: "invalid_client_id" } };
    }
    const state = url.searchParams.get("state");
    const target = new URL(redirectUrl);
    if (denyNext) {
      denyNext = false;
      target.searchParams.set("error", "access_denied");
    } else {
      target.searchParams.set("code", issueCode({ redirectUri: url.searchParams.get("redirect_uri") ?? redirectUrl }));
    }
    if (state !== null) target.searchParams.set("state", state);
    return { status: 302, body: {}, headers: { location: target.toString() } };
  };

  const handleApi = (
    request: IncomingMessage,
    fields: Readonly<Record<string, unknown>>,
    query: URLSearchParams,
    method: string,
  ): Answer => {
    const headerToken = bearerTokenOf(request);
    if (rateLimit !== null) {
      const retryAfter = rateLimit;
      rateLimit = null;
      return error("ratelimited", {}, 429, { "retry-after": String(retryAfter) });
    }
    if (failNextError !== null) {
      const failure = failNextError;
      failNextError = null;
      return error(failure);
    }
    switch (method) {
      case "auth.test": {
        const auth = authenticate(headerToken ?? stringField(fields, "token"));
        if (auth !== null) return auth;
        return ok({ team: team.name, team_id: team.id, user: bot.name, user_id: bot.userId, bot_id: bot.id, is_enterprise_install: false });
      }
      case "apps.connections.open":
        return openConnection(headerToken);
      case "users.lookupByEmail":
        return lookupByEmail(paramString(query, fields, "email"), headerToken ?? paramString(query, fields, "token"));
      case "users.info":
        return userInfo(paramString(query, fields, "user"), headerToken ?? paramString(query, fields, "token"));
      case "conversations.list":
        return listConversations(query, fields, headerToken ?? paramString(query, fields, "token"));
      case "conversations.info":
        return conversationInfo(query, fields, headerToken ?? paramString(query, fields, "token"));
      case "conversations.replies":
        return conversationReplies(query, fields, headerToken ?? paramString(query, fields, "token"));
      case "chat.postMessage":
        return postMessage(fields, headerToken);
      case "chat.update":
        return updateMessage(fields, headerToken);
      case "chat.postEphemeral":
        return postEphemeral(fields, headerToken);
      case "views.open":
        return openView(fields, headerToken);
      case "agents.sessions.setStatus":
        return setAgentSessionStatus(fields, headerToken);
      case "agents.sessions.rename":
        return renameAgentSession(fields, headerToken);
      case "apps.user.connection.requestAuth":
        return requestUserAuth(fields, headerToken);
      case "tooling.tokens.rotate":
        return rotateToolingToken(query, fields);
      case "oauth.v2.access":
        return exchange(request, fields);
      default:
        return error("unknown_method", {}, 404);
    }
  };

  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const route = url.pathname;
      const body = await readBody(request);
      const fields = rawFieldsOf(body, request.headers["content-type"] ?? "");
      if (route === "/oauth/v2/authorize" && request.method === "GET") {
        const answer = authorize(request.url ?? "/");
        calls.push({
          method: "oauth.v2.authorize",
          route,
          tokenDigest: null,
          status: answer.status,
          ok: answer.status < 400,
          error: answer.status < 400 ? null : "invalid_client_id",
          channel: null,
          ts: null,
        });
        if (answer.headers?.["location"] !== undefined) {
          response.writeHead(answer.status, { location: answer.headers["location"] });
          response.end();
          return;
        }
        sendJson(response, answer.status, answer.body);
        return;
      }
      if (!route.startsWith("/api/")) {
        sendJson(response, 404, { ok: false, error: "not_found" });
        return;
      }
      const method = route.slice("/api/".length);
      const httpMethod = request.method ?? "";
      const methodAllowed = httpMethod === "POST" || (httpMethod === "GET" && GET_ALLOWED_METHODS.has(method));
      if (!methodAllowed) {
        sendJson(response, 404, { ok: false, error: "not_found" });
        return;
      }
      const answer = handleApi(request, fields, url.searchParams, method);
      const callToken = method === "apps.connections.open" ? bearerTokenOf(request) : tokenOf(request, fields, url.searchParams);
      const errorName = typeof answer.body["error"] === "string" ? answer.body["error"] : null;
      calls.push({
        method,
        route,
        tokenDigest: callToken === null ? null : digestOf(callToken),
        status: answer.status,
        ok: answer.body["ok"] === true,
        error: errorName,
        channel: answer.channel ?? null,
        ts: answer.ts ?? null,
      });
      sendJson(response, answer.status, answer.body, answer.headers ?? {});
    })();
  });

  const wsServer = attachFakeSlackSocketServer(server, {
    appId,
    ...(options.maxSocketConnections === undefined ? {} : { maxConnections: options.maxSocketConnections }),
    now: () => clock.now(),
    consumeTicket: (ticket) => {
      if (!socketTickets.has(ticket)) return false;
      socketTickets.delete(ticket);
      return true;
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  listenPort = portOf(server);
  const url = `http://127.0.0.1:${String(listenPort)}`;
  const wsUrl = `ws://127.0.0.1:${String(listenPort)}/socket`;

  return {
    url,
    apiUrl: `${url}/api`,
    authorizeUrl: `${url}/oauth/v2/authorize`,
    wsUrl,
    token,
    appToken,
    appRefreshToken,
    signingSecret,
    team,
    bot,
    appId,
    clientId,
    clientSecret,
    redirectUrl,
    scopes,
    appScopes,
    knownUsers,
    addUser,
    deactivateUser,
    removeUser,
    addChannel,
    seedThreadMessage: (input) => {
      const ts = input.ts ?? nextTs();
      const message: FakeSlackMessage = {
        id: `${input.channel}:${ts}`,
        channel: input.channel,
        ts,
        threadTs: input.threadTs ?? null,
        user: input.user ?? bot.userId,
        text: input.text,
        blocks: input.blocks ?? null,
        mrkdwn: true,
        unfurlLinks: false,
        unfurlMedia: false,
        tokenDigest: digestOf(token),
        botId: input.botId === undefined ? null : input.botId,
        postedAt: clock.now(),
      };
      messages.push(message);
      return message;
    },
    setRepliesMode: (mode, modeOptions) => {
      repliesMode = mode;
      repliesEnforceTier1 = modeOptions?.enforceTier1RateLimit ?? false;
      repliesRetryAfterSeconds = modeOptions?.retryAfterSeconds ?? 60;
      repliesWindowStart = 0;
      repliesCallsInWindow = 0;
    },
    setAgentSessionsError: (nextError) => {
      agentSessionsError = nextError;
    },
    issueTriggerId,
    issueAppRefreshToken,
    setCustomBotUser: (enabled) => {
      customBotUser = enabled;
    },
    expireToken: () => {
      for (const issued of validTokens) expiredTokens.add(issued);
    },
    expireAppToken: () => {
      for (const issued of validAppTokens) expiredAppTokens.add(issued);
    },
    rotate: (on = true) => {
      rotating = on;
    },
    rateLimitNext: (seconds) => {
      rateLimit = seconds;
    },
    failNext: (name) => {
      failNextError = name;
    },
    deactivateWorkspace: (active = false) => {
      workspaceActive = active;
    },
    issueCode,
    denyNextAuthorize: () => {
      denyNext = true;
    },
    seedOtherBotMessage: (input) => {
      const ts = nextTs();
      messages.push({
        id: `${input.channel}:${ts}`,
        channel: input.channel,
        ts,
        threadTs: null,
        user: random("U0OTHER"),
        text: input.text,
        blocks: null,
        mrkdwn: true,
        unfurlLinks: false,
        unfurlMedia: true,
        tokenDigest: digestOf(token),
        botId: random("B0OTHER"),
        postedAt: clock.now(),
      });
      return { channel: input.channel, ts };
    },
    pushEvent: (payload, pushOptions) => wsServer.pushEvent(payload, pushOptions),
    pushInteractive: (payload, pushOptions) => {
      const trigger = payload["trigger_id"];
      if (typeof trigger === "string" && trigger !== "" && !triggerIds.has(trigger)) {
        const userObj = payload["user"];
        const userId = isRecord(userObj) && typeof userObj["id"] === "string" ? userObj["id"] : undefined;
        registerTriggerId(trigger, userId === undefined ? {} : { userId });
      }
      return wsServer.pushInteractive(payload, pushOptions);
    },
    pushDisconnect: (reason, disconnectOptions) => wsServer.pushDisconnect(reason, disconnectOptions),
    redeliverUnacked: (envelopeId, redeliverOptions) => wsServer.redeliverUnacked(envelopeId, redeliverOptions),
    socketAcks: () => wsServer.acks(),
    unackedEnvelopes: () => wsServer.unackedEnvelopes(),
    socketConnections: () => wsServer.connections(),
    socketRejectedCount: () => wsServer.rejectedCount(),
    waitForSocketConnections: (count, timeoutMs) => wsServer.waitForConnections(count, timeoutMs),
    waitForSocketAck: (envelopeId, timeoutMs) => wsServer.waitForAck(envelopeId, timeoutMs),
    closeSocketConnection: (connectionId, code) => wsServer.closeConnection(connectionId, code),
    messages: () => [...messages],
    edits: () => [...edits],
    ephemerals: () => [...ephemerals],
    views: () => [...views],
    agentSessionStatuses: () => [...agentSessionStatuses],
    agentSessionRenames: () => [...agentSessionRenames],
    authRequests: () => [...authRequests],
    calls: () => [...calls],
    close: () => {
      wsServer.closeAll();
      const { promise, resolve } = Promise.withResolvers<undefined>();
      server.close(() => {
        resolve(undefined);
      });
      server.closeAllConnections();
      return promise;
    },
  };
};
