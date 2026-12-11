import { createPrivateKey, createSign } from "node:crypto";

import { z } from "zod";

import { callOut, jsonOf } from "../library/outbound.ts";
import type { OutboundDeps, OutboundFailure } from "../library/outbound.ts";
import {
  buildOAuthAuthorizeUrl,
  exchangeAuthorizationCode,
  refreshOAuthToken,
  revokeOAuthTokens,
} from "./mcp-oauth.ts";
import type { OAuthTokenExchangeResult, RevokeOAuthTokensResult } from "./mcp-oauth.ts";

// Milestone 16 (F-177, ADR 0079, ticket 03): pure, strictly typed Google Docs REST v1, Drive REST
// v3, RS256 Service Account JWT (zero Domain-Wide Delegation) and 3LO Web OAuth client. Zero npm
// dependencies beyond Node's `node:crypto`, `fetch` (via `outbound.ts` SSRF guards) and Zod.
// Never logs or throws tokens, private keys, or document text.

export const GOOGLE_DOCS_SCOPE_READONLY = "https://www.googleapis.com/auth/documents.readonly";
export const GOOGLE_DOCS_SCOPE_RW = "https://www.googleapis.com/auth/documents";
export const GOOGLE_DRIVE_SCOPE_READONLY = "https://www.googleapis.com/auth/drive.readonly";
export const GOOGLE_DRIVE_SCOPE_FILE = "https://www.googleapis.com/auth/drive.file";
export const GOOGLE_DRIVE_SCOPE_RW = "https://www.googleapis.com/auth/drive";
export const GOOGLE_MEET_SCOPE_SPACE_READONLY = "https://www.googleapis.com/auth/meetings.space.readonly";
export const GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY = "https://www.googleapis.com/auth/calendar.events.readonly";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_DOCS_API_BASE = "https://docs.googleapis.com";
export const GOOGLE_DRIVE_API_BASE = "https://www.googleapis.com";
export const GOOGLE_MEET_API_BASE = "https://meet.googleapis.com";

export const GOOGLE_DRIVE_COMMENT_FIELDS =
  "comments(id,author(displayName,emailAddress),content,resolved,createdTime,quotedFileContent(value)),nextPageToken";
export const GOOGLE_DRIVE_SINGLE_COMMENT_FIELDS =
  "id,author(displayName,emailAddress),content,resolved,createdTime,quotedFileContent(value)";

export const GOOGLE_CLIENT_DEFAULT_DEADLINE_MS = 15_000;
export const GOOGLE_CLIENT_MAX_BODY_BYTES = 4 * 1024 * 1024;
const JWT_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const SERVICE_ACCOUNT_TOKEN_TTL_SECONDS = 3600;
const decoder = new TextDecoder();

export type GoogleEndpoints = {
  readonly authUrl: string;
  readonly tokenUrl: string;
  readonly revokeUrl: string;
  readonly docsBaseUrl: string;
  readonly driveBaseUrl: string;
  readonly meetBaseUrl: string;
};

/** Resolves Google OAuth, Docs v1, Drive v3 and Meet v2 endpoints, honoring `OSTRA_GOOGLE_API_URL` in tests. */
export const resolveGoogleEndpoints = (apiBaseUrlOverride?: string | null): GoogleEndpoints => {
  if (apiBaseUrlOverride === undefined || apiBaseUrlOverride === null || apiBaseUrlOverride.trim() === "") {
    return {
      authUrl: GOOGLE_AUTH_URL,
      tokenUrl: GOOGLE_TOKEN_URL,
      revokeUrl: GOOGLE_REVOKE_URL,
      docsBaseUrl: GOOGLE_DOCS_API_BASE,
      driveBaseUrl: GOOGLE_DRIVE_API_BASE,
      meetBaseUrl: GOOGLE_MEET_API_BASE,
    };
  }
  const base = apiBaseUrlOverride.trim().replace(/\/+$/, "");
  return {
    authUrl: `${base}/o/oauth2/v2/auth`,
    tokenUrl: `${base}/token`,
    revokeUrl: `${base}/revoke`,
    docsBaseUrl: base,
    driveBaseUrl: base,
    meetBaseUrl: base,
  };
};

/** Returns Google Docs + Drive scopes for read-only (default, Q404) or admin write opt-in, optionally including Meet/Calendar. */
export const googleDocsScopes = (
  writeEnabled: boolean,
  options: {
    readonly fullDriveWrite?: boolean;
    readonly includeMeet?: boolean;
    readonly includeCalendar?: boolean;
  } = {},
): readonly string[] => {
  const base = !writeEnabled
    ? [GOOGLE_DOCS_SCOPE_READONLY, GOOGLE_DRIVE_SCOPE_READONLY]
    : options.fullDriveWrite === true
      ? [GOOGLE_DOCS_SCOPE_RW, GOOGLE_DRIVE_SCOPE_RW]
      : [GOOGLE_DOCS_SCOPE_RW, GOOGLE_DRIVE_SCOPE_FILE, GOOGLE_DRIVE_SCOPE_READONLY];
  const extras: string[] = [];
  if (options.includeMeet === true) {
    extras.push(GOOGLE_MEET_SCOPE_SPACE_READONLY);
  }
  if (options.includeCalendar === true) {
    extras.push(GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY);
  }
  return extras.length === 0 ? base : [...base, ...extras];
};

/**
 * Returns Google Workspace scopes for Milestone 17 Meet notes (`Internal` Workspace OAuth app, zero CASA review):
 * `documents.readonly`, `drive.readonly`, `meetings.space.readonly`, plus optional `calendar.events.readonly`.
 */
export const googleMeetScopes = (
  options: {
    readonly includeCalendar?: boolean;
    readonly writeEnabled?: boolean;
    readonly fullDriveWrite?: boolean;
  } = {},
): readonly string[] =>
  googleDocsScopes(options.writeEnabled ?? false, {
    ...(options.fullDriveWrite === undefined ? {} : { fullDriveWrite: options.fullDriveWrite }),
    includeMeet: true,
    ...(options.includeCalendar === undefined ? {} : { includeCalendar: options.includeCalendar }),
  });

// --- Service Account JSON parsing, RS256 JWT signing & token exchange (zero DWD) ---

export const googleServiceAccountKeySchema = z.looseObject({
  type: z.literal("service_account"),
  project_id: z.string().min(1),
  private_key_id: z.string().min(1).optional(),
  private_key: z.string().min(1),
  client_email: z.email(),
  client_id: z.string().min(1).optional(),
  token_uri: z.url().optional(),
});

export type GoogleServiceAccountKey = z.infer<typeof googleServiceAccountKeySchema>;

export type ParseGoogleServiceAccountResult =
  | { readonly ok: true; readonly key: GoogleServiceAccountKey }
  | { readonly ok: false; readonly reason: "invalid-json" | "invalid-schema" | "invalid-private-key" };

/** Parses and validates a GCP Service Account JSON key without ever echoing key material. */
export const parseGoogleServiceAccountKey = (rawJson: string): ParseGoogleServiceAccountResult => {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  const parsed = googleServiceAccountKeySchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { ok: false, reason: "invalid-schema" };
  }
  try {
    const keyObject = createPrivateKey(parsed.data.private_key);
    if (keyObject.asymmetricKeyType !== "rsa") {
      return { ok: false, reason: "invalid-private-key" };
    }
  } catch {
    return { ok: false, reason: "invalid-private-key" };
  }
  return { ok: true, key: parsed.data };
};

export type SignGoogleServiceAccountJwtOptions = {
  readonly scopes: readonly string[];
  readonly audience?: string;
  readonly nowSeconds?: number;
  readonly lifetimeSeconds?: number;
};

/**
 * Signs an RS256 JWT assertion for Google's Service Account token endpoint using `node:crypto`.
 * Deliberately omits `sub` (Domain-Wide Delegation is forbidden by ADR 0079 / Q405).
 */
export const signGoogleServiceAccountJwt = (
  key: GoogleServiceAccountKey,
  options: SignGoogleServiceAccountJwtOptions,
): string => {
  const now = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  const ttl = Math.min(Math.max(Math.floor(options.lifetimeSeconds ?? SERVICE_ACCOUNT_TOKEN_TTL_SECONDS), 60), 3600);
  const audience = options.audience ?? key.token_uri ?? GOOGLE_TOKEN_URL;
  const header: Record<string, string> = {
    alg: "RS256",
    typ: "JWT",
    ...(key.private_key_id === undefined ? {} : { kid: key.private_key_id }),
  };
  const payload = {
    iss: key.client_email,
    scope: options.scopes.join(" "),
    aud: audience,
    iat: now,
    exp: now + ttl,
  };
  const encodedHeader = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(key.private_key).toString("base64url");
  return `${signingInput}.${signature}`;
};

const serviceAccountTokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().positive().optional(),
});

const googleOAuthErrorSchema = z.looseObject({
  error: z.string().min(1),
});

export type GoogleAccessTokenResult =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly expiresInSeconds: number;
      readonly expiresAtMs: number;
    }
  | { readonly ok: false; readonly kind: "oauth-error"; readonly status: number; readonly errorCode: string }
  | { readonly ok: false; readonly kind: "invalid-response"; readonly status: number }
  | { readonly ok: false; readonly kind: "unavailable"; readonly failure: OutboundFailure };

/** Mints a 1-hour Google access token from a direct-shared Service Account JSON key (no DWD). */
export const mintGoogleServiceAccountToken = async (
  deps: OutboundDeps,
  key: GoogleServiceAccountKey,
  options: {
    readonly scopes: readonly string[];
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
    readonly nowMs?: number;
  },
): Promise<GoogleAccessTokenResult> => {
  const nowMs = options.nowMs ?? Date.now();
  const tokenUrl =
    options.apiBaseUrlOverride !== undefined && options.apiBaseUrlOverride !== null && options.apiBaseUrlOverride.trim() !== ""
      ? resolveGoogleEndpoints(options.apiBaseUrlOverride).tokenUrl
      : (key.token_uri ?? GOOGLE_TOKEN_URL);

  const assertion = signGoogleServiceAccountJwt(key, {
    scopes: options.scopes,
    audience: tokenUrl,
    nowSeconds: Math.floor(nowMs / 1000),
  });

  const form = new URLSearchParams();
  form.set("grant_type", JWT_GRANT_TYPE);
  form.set("assertion", assertion);

  const signal = AbortSignal.timeout(options.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS);
  const res = await callOut(deps, tokenUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: form.toString(),
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal,
    followRedirects: false,
  });

  if (!res.ok) {
    return { ok: false, kind: "unavailable", failure: res.failure };
  }
  const body = jsonOf(res.answer.bytes);
  if (res.answer.status < 200 || res.answer.status >= 300) {
    const parsedErr = googleOAuthErrorSchema.safeParse(body);
    if (parsedErr.success && /^[a-z0-9_-]{1,64}$/i.test(parsedErr.data.error)) {
      return { ok: false, kind: "oauth-error", status: res.answer.status, errorCode: parsedErr.data.error };
    }
    return { ok: false, kind: "invalid-response", status: res.answer.status };
  }
  const parsed = serviceAccountTokenResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, kind: "invalid-response", status: res.answer.status };
  }
  const expiresInSeconds = parsed.data.expires_in ?? SERVICE_ACCOUNT_TOKEN_TTL_SECONDS;
  return {
    ok: true,
    accessToken: parsed.data.access_token,
    expiresInSeconds,
    expiresAtMs: nowMs + expiresInSeconds * 1000,
  };
};

// --- 3LO Web OAuth helpers (Internal Workspace app, access_type=offline & prompt=consent) ---

export type BuildGoogleWebOAuthUrlInput = {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string;
  readonly writeEnabled: boolean;
  readonly includeMeet?: boolean;
  readonly includeCalendar?: boolean;
  readonly extraScopes?: readonly string[];
  readonly fullDriveWrite?: boolean;
  readonly apiBaseUrlOverride?: string | null;
};

export const buildGoogleWebOAuthAuthorizeUrl = (input: BuildGoogleWebOAuthUrlInput): string => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const baseScopes = googleDocsScopes(input.writeEnabled, {
    ...(input.fullDriveWrite === undefined ? {} : { fullDriveWrite: input.fullDriveWrite }),
    ...(input.includeMeet === undefined ? {} : { includeMeet: input.includeMeet }),
    ...(input.includeCalendar === undefined ? {} : { includeCalendar: input.includeCalendar }),
  });
  return buildOAuthAuthorizeUrl({
    authorizationEndpoint: endpoints.authUrl,
    clientId: input.clientId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    state: input.state,
    scopes: [...baseScopes, ...(input.extraScopes ?? [])],
    googleOfflineConsent: true,
  });
};

export const exchangeGoogleOAuthCode = (
  deps: OutboundDeps,
  input: {
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier: string;
    readonly clientId: string;
    readonly clientSecret: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<OAuthTokenExchangeResult> =>
  exchangeAuthorizationCode(deps, {
    tokenEndpoint: resolveGoogleEndpoints(input.apiBaseUrlOverride).tokenUrl,
    code: input.code,
    redirectUri: input.redirectUri,
    codeVerifier: input.codeVerifier,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });

export const refreshGoogleOAuthToken = (
  deps: OutboundDeps,
  input: {
    readonly refreshToken: string;
    readonly clientId: string;
    readonly clientSecret: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<OAuthTokenExchangeResult> =>
  refreshOAuthToken(deps, {
    tokenEndpoint: resolveGoogleEndpoints(input.apiBaseUrlOverride).tokenUrl,
    refreshToken: input.refreshToken,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });

export const revokeGoogleOAuthTokens = (
  deps: OutboundDeps,
  input: {
    readonly refreshToken?: string | null;
    readonly accessToken?: string | null;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<RevokeOAuthTokensResult> =>
  revokeOAuthTokens(deps, {
    revocationEndpoint: resolveGoogleEndpoints(input.apiBaseUrlOverride).revokeUrl,
    ...(input.refreshToken === undefined ? {} : { refreshToken: input.refreshToken }),
    ...(input.accessToken === undefined ? {} : { accessToken: input.accessToken }),
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });

// --- Common Google API failure handling ---

export type GoogleApiFailure =
  | { readonly kind: "unauthorized"; readonly status: 401 }
  | { readonly kind: "forbidden"; readonly status: 403 }
  | { readonly kind: "not-found"; readonly status: 404 }
  | { readonly kind: "rate-limited"; readonly status: 429; readonly retryAfterSeconds: number | null }
  | { readonly kind: "bad-request"; readonly status: 400 }
  | { readonly kind: "http-error"; readonly status: number }
  | { readonly kind: "invalid-response"; readonly status: number }
  | { readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type GoogleApiResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: GoogleApiFailure };

export const parseRetryAfterSeconds = (header: string | null): number | null => {
  if (header === null || header.trim() === "") {
    return null;
  }
  const numeric = Number(header.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const timestamp = Date.parse(header);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
  }
  return null;
};

export const classifyGoogleHttpFailure = (status: number, headers: Headers): GoogleApiFailure => {
  if (status === 401) return { kind: "unauthorized", status: 401 };
  if (status === 403) return { kind: "forbidden", status: 403 };
  if (status === 404) return { kind: "not-found", status: 404 };
  if (status === 400) return { kind: "bad-request", status: 400 };
  if (status === 429) return { kind: "rate-limited", status: 429, retryAfterSeconds: parseRetryAfterSeconds(headers.get("retry-after")) };
  return { kind: "http-error", status };
};

// --- Docs REST v1 schemas & deterministic multi-tab Markdown renderer ---

export const googleTextStyleSchema = z.looseObject({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  link: z.looseObject({ url: z.string().optional() }).optional(),
});

export const googleTextRunSchema = z.looseObject({
  content: z.string().optional(),
  textStyle: googleTextStyleSchema.optional(),
  suggestedInsertionIds: z.array(z.string()).optional(),
});

export const googlePersonPropertiesSchema = z.looseObject({
  name: z.string().optional(),
  email: z.string().optional(),
});

export const googlePersonElementSchema = z.looseObject({
  personId: z.string().optional(),
  personProperties: googlePersonPropertiesSchema.optional(),
  textStyle: googleTextStyleSchema.optional(),
  suggestedInsertionIds: z.array(z.string()).optional(),
});

export const googleRichLinkPropertiesSchema = z.looseObject({
  title: z.string().optional(),
  uri: z.string().optional(),
  mimeType: z.string().optional(),
});

export const googleRichLinkElementSchema = z.looseObject({
  richLinkId: z.string().optional(),
  richLinkProperties: googleRichLinkPropertiesSchema.optional(),
  textStyle: googleTextStyleSchema.optional(),
  suggestedInsertionIds: z.array(z.string()).optional(),
});

export const googleParagraphElementSchema = z.looseObject({
  startIndex: z.number().optional(),
  endIndex: z.number().optional(),
  textRun: googleTextRunSchema.optional(),
  person: googlePersonElementSchema.optional(),
  richLink: googleRichLinkElementSchema.optional(),
});

export const googleParagraphSchema = z.looseObject({
  elements: z.array(googleParagraphElementSchema).optional(),
  paragraphStyle: z.looseObject({ namedStyleType: z.string().optional() }).optional(),
  bullet: z.looseObject({ listId: z.string().optional(), nestingLevel: z.number().optional() }).optional(),
});

export type GooglePersonProperties = z.infer<typeof googlePersonPropertiesSchema>;
export type GooglePersonElement = z.infer<typeof googlePersonElementSchema>;
export type GoogleRichLinkProperties = z.infer<typeof googleRichLinkPropertiesSchema>;
export type GoogleRichLinkElement = z.infer<typeof googleRichLinkElementSchema>;
export type GoogleParagraphElement = z.infer<typeof googleParagraphElementSchema>;
export type GoogleParagraph = z.infer<typeof googleParagraphSchema>;

export type GoogleStructuralElement = {
  readonly startIndex?: number | undefined;
  readonly endIndex?: number | undefined;
  readonly paragraph?: GoogleParagraph | undefined;
  readonly table?:
    | {
        readonly rows?: number | undefined;
        readonly columns?: number | undefined;
        readonly tableRows?:
          | readonly {
              readonly tableCells?: readonly { readonly content?: readonly GoogleStructuralElement[] | undefined }[] | undefined;
            }[]
          | undefined;
      }
    | undefined;
};

export const googleStructuralElementSchema: z.ZodType<GoogleStructuralElement> = z.lazy(() =>
  z.looseObject({
    startIndex: z.number().optional(),
    endIndex: z.number().optional(),
    paragraph: googleParagraphSchema.optional(),
    table: z
      .looseObject({
        rows: z.number().optional(),
        columns: z.number().optional(),
        tableRows: z
          .array(
            z.looseObject({
              tableCells: z
                .array(
                  z.looseObject({
                    content: z.array(googleStructuralElementSchema).optional(),
                  }),
                )
                .optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
);

export const googleBodySchema = z.looseObject({
  content: z.array(googleStructuralElementSchema).optional(),
});

export type GoogleDocBody = z.infer<typeof googleBodySchema>;

export type GoogleDocTab = {
  readonly tabProperties?:
    | {
        readonly tabId?: string | undefined;
        readonly title?: string | undefined;
        readonly index?: number | undefined;
        readonly nestingLevel?: number | undefined;
      }
    | undefined;
  readonly documentTab?: { readonly body?: GoogleDocBody | undefined } | undefined;
  readonly childTabs?: readonly GoogleDocTab[] | undefined;
};

export const googleDocTabSchema: z.ZodType<GoogleDocTab> = z.lazy(() =>
  z.looseObject({
    tabProperties: z
      .looseObject({
        tabId: z.string().optional(),
        title: z.string().optional(),
        index: z.number().optional(),
        nestingLevel: z.number().optional(),
      })
      .optional(),
    documentTab: z
      .looseObject({
        body: googleBodySchema.optional(),
      })
      .optional(),
    childTabs: z.array(googleDocTabSchema).optional(),
  }),
);

export const googleDocumentSchema = z.looseObject({
  documentId: z.string().min(1),
  title: z.string(),
  revisionId: z.string().optional(),
  tabs: z.array(googleDocTabSchema).optional(),
  body: googleBodySchema.optional(),
});

export type GoogleDocument = z.infer<typeof googleDocumentSchema>;

export type RenderedGoogleDocTab = {
  readonly tabId: string;
  readonly title: string;
  readonly nestingLevel: number;
  readonly markdown: string;
  readonly childTabs: readonly RenderedGoogleDocTab[];
};

export type RenderedGoogleDocMarkdown = {
  readonly documentId: string;
  readonly title: string;
  readonly revisionId: string | null;
  readonly markdown: string;
  readonly tabs: readonly RenderedGoogleDocTab[];
  readonly selectedTabId: string | null;
  readonly selectedTabFound: boolean;
};

const HEADING_PREFIX_BY_STYLE: Readonly<Record<string, string>> = {
  TITLE: "# ",
  HEADING_1: "# ",
  HEADING_2: "## ",
  HEADING_3: "### ",
  HEADING_4: "#### ",
  HEADING_5: "##### ",
  HEADING_6: "###### ",
};

const formatInlineRun = (rawText: string, style: z.infer<typeof googleTextStyleSchema> | undefined): string => {
  const cleaned = rawText.replace(/\r?\n$/, "");
  if (cleaned === "") {
    return "";
  }
  let formatted = cleaned;
  const linkUrl = style?.link?.url;
  if (linkUrl !== undefined && linkUrl.trim() !== "") {
    formatted = `[${formatted}](${linkUrl})`;
  }
  if (style?.strikethrough === true) {
    formatted = `~~${formatted}~~`;
  }
  if (style?.italic === true) {
    formatted = `*${formatted}*`;
  }
  if (style?.bold === true) {
    formatted = `**${formatted}**`;
  }
  return formatted;
};

const renderParagraphText = (
  paragraph: GoogleParagraph,
  excludeSuggestions: boolean,
): string => {
  const parts: string[] = [];
  for (const element of paragraph.elements ?? []) {
    if (element.textRun?.content !== undefined) {
      if (excludeSuggestions && (element.textRun.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const piece = formatInlineRun(element.textRun.content, element.textRun.textStyle);
      if (piece !== "") {
        parts.push(piece);
      }
      continue;
    }
    if (element.person !== undefined) {
      if (excludeSuggestions && (element.person.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const personName = element.person.personProperties?.name?.trim() ?? "";
      const personEmail = element.person.personProperties?.email?.trim() ?? "";
      const label = personName !== "" ? personName : personEmail;
      if (label !== "") {
        parts.push(label);
      }
      continue;
    }
    if (element.richLink !== undefined) {
      if (excludeSuggestions && (element.richLink.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const title = element.richLink.richLinkProperties?.title?.trim() ?? "";
      const uri = element.richLink.richLinkProperties?.uri?.trim() ?? "";
      if (title !== "" && uri !== "") {
        parts.push(`[${title}](${uri})`);
      } else if (uri !== "") {
        parts.push(uri);
      } else if (title !== "") {
        parts.push(title);
      }
    }
  }
  return parts.join("").trim();
};

const renderTableMarkdown = (
  table: NonNullable<GoogleStructuralElement["table"]>,
  excludeSuggestions: boolean,
): string => {
  const rows: string[][] = [];
  for (const row of table.tableRows ?? []) {
    const cells: string[] = [];
    for (const cell of row.tableCells ?? []) {
      const cellParts: string[] = [];
      for (const item of cell.content ?? []) {
        if (item.paragraph !== undefined) {
          const text = renderParagraphText(item.paragraph, excludeSuggestions);
          if (text !== "") {
            cellParts.push(text);
          }
        }
      }
      const normalized = cellParts.join(" ").replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
      cells.push(normalized);
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) {
    return "";
  }
  const colCount = Math.max(...rows.map((row) => row.length));
  const padRow = (row: readonly string[]): string =>
    `| ${Array.from({ length: colCount }, (_, index) => row[index] ?? "").join(" | ")} |`;
  const header = padRow(rows[0] ?? []);
  const divider = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const bodyRows = rows.slice(1).map((row) => padRow(row));
  return [header, divider, ...bodyRows].join("\n");
};

const renderBodyElements = (
  elements: readonly GoogleStructuralElement[],
  excludeSuggestions: boolean,
): string => {
  const blocks: string[] = [];
  let pendingList: string[] = [];

  const flushList = (): void => {
    if (pendingList.length > 0) {
      blocks.push(pendingList.join("\n"));
      pendingList = [];
    }
  };

  for (const element of elements) {
    if (element.paragraph !== undefined) {
      const text = renderParagraphText(element.paragraph, excludeSuggestions);
      if (text === "") {
        continue;
      }
      if (element.paragraph.bullet !== undefined) {
        const level = Math.max(0, Math.floor(element.paragraph.bullet.nestingLevel ?? 0));
        pendingList.push(`${"  ".repeat(level)}- ${text}`);
        continue;
      }
      flushList();
      const styleType = element.paragraph.paragraphStyle?.namedStyleType ?? "NORMAL_TEXT";
      const headingPrefix = HEADING_PREFIX_BY_STYLE[styleType];
      blocks.push(headingPrefix === undefined ? text : `${headingPrefix}${text}`);
      continue;
    }
    if (element.table !== undefined) {
      flushList();
      const tableMd = renderTableMarkdown(element.table, excludeSuggestions);
      if (tableMd !== "") {
        blocks.push(tableMd);
      }
    }
  }
  flushList();
  return blocks.join("\n\n");
};

const renderTabTree = (tab: GoogleDocTab, fallbackId: string, depth: number, excludeSuggestions: boolean): RenderedGoogleDocTab => {
  const tabId = tab.tabProperties?.tabId ?? fallbackId;
  const title = tab.tabProperties?.title ?? tabId;
  const nestingLevel = tab.tabProperties?.nestingLevel ?? depth;
  const bodyContent = tab.documentTab?.body?.content ?? [];
  const markdown = renderBodyElements(bodyContent, excludeSuggestions);
  const childTabs = (tab.childTabs ?? []).map((child, idx) =>
    renderTabTree(child, `${tabId}.${String(idx)}`, depth + 1, excludeSuggestions),
  );
  return { tabId, title, nestingLevel, markdown, childTabs };
};

const formatTabSection = (tab: RenderedGoogleDocTab, includeChildren: boolean, skipTabId?: string): string => {
  const headingHashes = "#".repeat(Math.min(6, 2 + Math.max(0, tab.nestingLevel)));
  const sections: string[] = [`${headingHashes} ${tab.title} [tab: ${tab.tabId}]`];
  if (tab.markdown !== "") {
    sections.push(tab.markdown);
  }
  if (includeChildren) {
    for (const child of tab.childTabs) {
      if (child.tabId !== skipTabId) {
        sections.push(formatTabSection(child, true, skipTabId));
      }
    }
  }
  return sections.join("\n\n");
};

const findRenderedTab = (tabs: readonly RenderedGoogleDocTab[], tabId: string): RenderedGoogleDocTab | null => {
  for (const tab of tabs) {
    if (tab.tabId === tabId) {
      return tab;
    }
    const nested = findRenderedTab(tab.childTabs, tabId);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
};

/**
 * Deterministically renders a multi-tab (and recursive `childTabs`) Google Doc into Markdown,
 * preserving every `tabId` (`t.0`, `t.<id>`), headings, tables, bullet lists, and links.
 */
export const renderGoogleDocToMarkdown = (
  doc: GoogleDocument,
  options: {
    readonly tabId?: string | null;
    readonly tabSelection?: "selected-only" | "selected-first" | "all";
    readonly excludeSuggestions?: boolean;
  } = {},
): RenderedGoogleDocMarkdown => {
  const excludeSuggestions = options.excludeSuggestions ?? true;
  const renderedTabs: readonly RenderedGoogleDocTab[] =
    doc.tabs !== undefined && doc.tabs.length > 0
      ? doc.tabs.map((tab, idx) => renderTabTree(tab, `t.${String(idx)}`, 0, excludeSuggestions))
      : [
          {
            tabId: "t.0",
            title: doc.title,
            nestingLevel: 0,
            markdown: renderBodyElements(doc.body?.content ?? [], excludeSuggestions),
            childTabs: [],
          },
        ];

  const requestedTabId = options.tabId !== undefined && options.tabId !== null && options.tabId.trim() !== "" ? options.tabId.trim() : null;
  const matchedTab = requestedTabId === null ? null : findRenderedTab(renderedTabs, requestedTabId);
  const selectionMode = options.tabSelection ?? (requestedTabId === null ? "all" : "selected-only");

  const parts: string[] = [`# ${doc.title}`];
  if (matchedTab !== null && selectionMode === "selected-only") {
    parts.push(formatTabSection(matchedTab, true));
  } else if (matchedTab !== null && selectionMode === "selected-first") {
    parts.push(formatTabSection(matchedTab, true));
    for (const tab of renderedTabs) {
      if (tab.tabId !== matchedTab.tabId) {
        parts.push(formatTabSection(tab, true, matchedTab.tabId));
      }
    }
  } else {
    for (const tab of renderedTabs) {
      parts.push(formatTabSection(tab, true));
    }
  }

  return {
    documentId: doc.documentId,
    title: doc.title,
    revisionId: doc.revisionId ?? null,
    markdown: `${parts.join("\n\n")}\n`,
    tabs: renderedTabs,
    selectedTabId: matchedTab?.tabId ?? null,
    selectedTabFound: matchedTab !== null,
  };
};

/** UTF-16 code unit length matching Google Docs REST v1 `location.index` coordinates. */
export const utf16CodeUnitLength = (text: string): number => text.length;

/** Replaces unpaired UTF-16 surrogates with U+FFFD so `documents.batchUpdate` always receives valid UTF-16. */
export const sanitizeUtf16Text = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] ?? "";
        out += text[i + 1] ?? "";
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[i] ?? "";
    }
  }
  return out;
};

// --- Docs REST v1 API calls ---

export const getGoogleDocument = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly documentId: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleDocument>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = `${endpoints.docsBaseUrl}/v1/documents/${encodeURIComponent(input.documentId)}?includeTabsContent=true&suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`;
  const res = await callOut(deps, url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDocumentSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: parsed.data };
};

export const createGoogleDocument = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly title: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleDocument>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = `${endpoints.docsBaseUrl}/v1/documents`;
  const res = await callOut(deps, url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ title: sanitizeUtf16Text(input.title) }),
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDocumentSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: parsed.data };
};

const batchUpdateResponseSchema = z.looseObject({
  documentId: z.string().min(1),
  replies: z
    .array(
      z.looseObject({
        replaceAllText: z.looseObject({ occurrencesChanged: z.number().optional() }).optional(),
      }),
    )
    .optional(),
});

export type GoogleBatchUpdateResult = {
  readonly documentId: string;
  readonly occurrencesChanged: number;
};

const runDocsBatchUpdate = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly documentId: string;
    readonly requests: readonly Record<string, unknown>[];
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleBatchUpdateResult>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = `${endpoints.docsBaseUrl}/v1/documents/${encodeURIComponent(input.documentId)}:batchUpdate`;
  const res = await callOut(deps, url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ requests: input.requests }),
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = batchUpdateResponseSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  const occurrencesChanged = (parsed.data.replies ?? []).reduce(
    (sum, reply) => sum + (reply.replaceAllText?.occurrencesChanged ?? 0),
    0,
  );
  return { ok: true, data: { documentId: parsed.data.documentId, occurrencesChanged } };
};

/** Appends UTF-16-safe text to the end of a tab via `documents.batchUpdate` (`endOfSegmentLocation`). */
export const appendToGoogleDocTab = (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly documentId: string;
    readonly text: string;
    readonly tabId?: string | null;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleBatchUpdateResult>> => {
  const safeText = sanitizeUtf16Text(input.text);
  const endOfSegmentLocation =
    input.tabId !== undefined && input.tabId !== null && input.tabId.trim() !== "" ? { tabId: input.tabId.trim() } : {};
  return runDocsBatchUpdate(deps, accessToken, {
    documentId: input.documentId,
    requests: [{ insertText: { text: safeText, endOfSegmentLocation } }],
    ...(input.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: input.apiBaseUrlOverride }),
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });
};

/** Replaces matching UTF-16-safe text within a specific tab (or all tabs) via `documents.batchUpdate`. */
export const replaceTextInGoogleDocTab = (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly documentId: string;
    readonly findText: string;
    readonly replaceText: string;
    readonly tabId?: string | null;
    readonly matchCase?: boolean;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleBatchUpdateResult>> => {
  const safeFind = sanitizeUtf16Text(input.findText);
  const safeReplace = sanitizeUtf16Text(input.replaceText);
  const tabId = input.tabId !== undefined && input.tabId !== null && input.tabId.trim() !== "" ? input.tabId.trim() : null;
  return runDocsBatchUpdate(deps, accessToken, {
    documentId: input.documentId,
    requests: [
      {
        replaceAllText: {
          containsText: { text: safeFind, matchCase: input.matchCase ?? true },
          replaceText: safeReplace,
          ...(tabId === null ? {} : { tabsCriteria: { tabIds: [tabId] } }),
        },
      },
    ],
    ...(input.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: input.apiBaseUrlOverride }),
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });
};

// --- Drive REST v3 API calls (always supportsAllDrives=true & mandatory comments fields) ---

const googleDriveFileSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  mimeType: z.string().optional(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
  driveId: z.string().optional(),
});

const googleDriveFilesListSchema = z.looseObject({
  files: z.array(googleDriveFileSchema).optional(),
  nextPageToken: z.string().optional(),
});

export type GoogleDriveFileMetadata = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string | null;
  readonly modifiedTime: string | null;
  readonly webViewLink: string | null;
  readonly driveId: string | null;
};

const toDriveFileMetadata = (raw: z.infer<typeof googleDriveFileSchema>): GoogleDriveFileMetadata => ({
  id: raw.id,
  name: raw.name,
  mimeType: raw.mimeType ?? null,
  modifiedTime: raw.modifiedTime ?? null,
  webViewLink: raw.webViewLink ?? null,
  driveId: raw.driveId ?? null,
});

export const escapeDriveQueryLiteral = (raw: string): string => raw.replaceAll("\\", "\\\\").replaceAll("'", "\\'");

export type GoogleDriveSearchResult = {
  readonly files: readonly GoogleDriveFileMetadata[];
  readonly nextPageToken: string | null;
};

/** Searches Google Docs across My Drive and Shared Drives (`supportsAllDrives=true&includeItemsFromAllDrives=true`). */
export const searchGoogleDocs = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly query?: string;
    readonly pageSize?: number;
    readonly pageToken?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  } = {},
): Promise<GoogleApiResult<GoogleDriveSearchResult>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files`);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("includeItemsFromAllDrives", "true");
  url.searchParams.set("corpora", "allDrives");
  url.searchParams.set("fields", "files(id,name,mimeType,modifiedTime,webViewLink,driveId),nextPageToken");
  const queryClauses = ["mimeType = 'application/vnd.google-apps.document'", "trashed = false"];
  if (input.query !== undefined && input.query.trim() !== "") {
    queryClauses.push(`name contains '${escapeDriveQueryLiteral(input.query.trim())}'`);
  }
  url.searchParams.set("q", queryClauses.join(" and "));
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await callOut(deps, url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDriveFilesListSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return {
    ok: true,
    data: {
      files: (parsed.data.files ?? []).map(toDriveFileMetadata),
      nextPageToken: parsed.data.nextPageToken ?? null,
    },
  };
};

/** Gets Drive v3 metadata for a file, always passing `supportsAllDrives=true`. */
export const getGoogleDriveFileMetadata = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly fileId: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleDriveFileMetadata>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files/${encodeURIComponent(input.fileId)}`);
  url.searchParams.set("supportsAllDrives", "true");
  url.searchParams.set("fields", "id,name,mimeType,modifiedTime,webViewLink,driveId");
  const res = await callOut(deps, url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDriveFileSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: toDriveFileMetadata(parsed.data) };
};

/** Optional single-tab Markdown export fast path (`files.export?mimeType=text/markdown&supportsAllDrives=true`). */
export const exportGoogleDocMarkdown = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly fileId: string;
    readonly maxBytes?: number;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<string>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files/${encodeURIComponent(input.fileId)}/export`);
  url.searchParams.set("mimeType", "text/markdown");
  url.searchParams.set("supportsAllDrives", "true");
  const res = await callOut(deps, url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "text/markdown, text/plain",
    },
    maxBytes: input.maxBytes ?? GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  return { ok: true, data: decoder.decode(res.answer.bytes) };
};

const googleDriveCommentSchema = z.looseObject({
  id: z.string().min(1),
  author: z
    .looseObject({
      displayName: z.string().optional(),
      emailAddress: z.string().optional(),
    })
    .optional(),
  content: z.string(),
  resolved: z.boolean().optional(),
  createdTime: z.string().optional(),
  quotedFileContent: z.looseObject({ value: z.string().optional() }).optional(),
});

const googleDriveCommentsListSchema = z.looseObject({
  comments: z.array(googleDriveCommentSchema).optional(),
  nextPageToken: z.string().optional(),
});

export type GoogleDriveComment = {
  readonly id: string;
  readonly authorName: string | null;
  readonly authorEmail: string | null;
  readonly content: string;
  readonly resolved: boolean;
  readonly createdTime: string | null;
  readonly quotedText: string | null;
};

const toDriveComment = (raw: z.infer<typeof googleDriveCommentSchema>): GoogleDriveComment => ({
  id: raw.id,
  authorName: raw.author?.displayName ?? null,
  authorEmail: raw.author?.emailAddress ?? null,
  content: raw.content,
  resolved: raw.resolved ?? false,
  createdTime: raw.createdTime ?? null,
  quotedText: raw.quotedFileContent?.value ?? null,
});

export type GoogleDriveCommentsList = {
  readonly comments: readonly GoogleDriveComment[];
  readonly nextPageToken: string | null;
};

/** Lists comments on a Google Doc via Drive REST v3, always sending explicit `fields`. */
export const listGoogleDriveComments = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly fileId: string;
    readonly includeDeleted?: boolean;
    readonly pageSize?: number;
    readonly pageToken?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleDriveCommentsList>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files/${encodeURIComponent(input.fileId)}/comments`);
  url.searchParams.set("fields", GOOGLE_DRIVE_COMMENT_FIELDS);
  if (input.includeDeleted !== undefined) {
    url.searchParams.set("includeDeleted", input.includeDeleted ? "true" : "false");
  }
  if (input.pageSize !== undefined) {
    url.searchParams.set("pageSize", String(Math.min(Math.max(1, Math.floor(input.pageSize)), 100)));
  }
  if (input.pageToken !== undefined && input.pageToken !== "") {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const res = await callOut(deps, url.toString(), {
    method: "GET",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json",
    },
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDriveCommentsListSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return {
    ok: true,
    data: {
      comments: (parsed.data.comments ?? []).map(toDriveComment),
      nextPageToken: parsed.data.nextPageToken ?? null,
    },
  };
};

/** Creates a comment on a Google Doc via Drive REST v3, always sending explicit `fields`. */
export const createGoogleDriveComment = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly fileId: string;
    readonly content: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<GoogleApiResult<GoogleDriveComment>> => {
  const endpoints = resolveGoogleEndpoints(input.apiBaseUrlOverride);
  const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/files/${encodeURIComponent(input.fileId)}/comments`);
  url.searchParams.set("fields", GOOGLE_DRIVE_SINGLE_COMMENT_FIELDS);
  const res = await callOut(deps, url.toString(), {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ content: sanitizeUtf16Text(input.content) }),
    maxBytes: GOOGLE_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(input.deadlineMs ?? GOOGLE_CLIENT_DEFAULT_DEADLINE_MS),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyGoogleHttpFailure(res.answer.status, res.answer.headers) };
  }
  const parsed = googleDriveCommentSchema.safeParse(jsonOf(res.answer.bytes));
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: toDriveComment(parsed.data) };
};
