import { z } from "zod";

import { callOut, jsonOf } from "../library/outbound.ts";
import type { OutboundAnswer, OutboundDeps, OutboundFailure } from "../library/outbound.ts";
import { parseInsufficientScopeChallenge } from "./mcp-oauth.ts";

// Milestone 16 (F-176, ADR 0079, ticket 03): pure, strictly typed hosted Notion MCP helpers
// (`https://mcp.notion.com/mcp`) and Notion REST v1 client (`Notion-Version: 2026-03-11`,
// `markdown_version: "v2"`). Uses only `fetch` (via `outbound.ts` SSRF guards) and Zod. Never logs
// or throws tokens, secrets, or page content.

export const NOTION_API_VERSION = "2026-03-11";
export const NOTION_MARKDOWN_VERSION = "v2";
export const NOTION_HOSTED_MCP_URL = "https://mcp.notion.com/mcp";
export const NOTION_REST_BASE_URL = "https://api.notion.com";
export const NOTION_CLIENT_DEFAULT_DEADLINE_MS = 15_000;
export const NOTION_CLIENT_MAX_BODY_BYTES = 4 * 1024 * 1024;

const decoder = new TextDecoder();
const SAFE_CODE_PATTERN = /^[a-z0-9_-]{1,64}$/i;

export type NotionEndpoints = {
  readonly mcpUrl: string;
  readonly restBaseUrl: string;
};

/** Resolves Notion hosted MCP & REST endpoints, honoring `OSTRA_NOTION_API_URL` in tests. */
export const resolveNotionEndpoints = (apiBaseUrlOverride?: string | null): NotionEndpoints => {
  if (apiBaseUrlOverride === undefined || apiBaseUrlOverride === null || apiBaseUrlOverride.trim() === "") {
    return { mcpUrl: NOTION_HOSTED_MCP_URL, restBaseUrl: NOTION_REST_BASE_URL };
  }
  const base = apiBaseUrlOverride.trim().replace(/\/+$/, "");
  return { mcpUrl: `${base}/mcp`, restBaseUrl: base };
};

export type NotionWorkspaceIdentity = {
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
};

export type NotionPageMarkdown = {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
  readonly markdown: string;
  readonly truncated: boolean;
  readonly unknownBlockIds: readonly string[];
};

export type NotionSearchHit = {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
};

export type NotionComment = {
  readonly id: string;
  readonly pageId: string | null;
  readonly author: string | null;
  readonly text: string;
  readonly createdTime: string | null;
};

export type NotionCreatedPage = {
  readonly id: string;
  readonly title: string;
  readonly url: string | null;
};

export type NotionDataSourceRow = {
  readonly id: string;
  readonly title: string;
  readonly properties: Readonly<Record<string, unknown>>;
};

export type NotionClientFailure =
  | { readonly kind: "unauthorized"; readonly status: 401 }
  | { readonly kind: "forbidden"; readonly status: number; readonly requiredScopes?: readonly string[] }
  | { readonly kind: "not-found"; readonly status: number }
  | { readonly kind: "rate-limited"; readonly retryAfterSeconds: number | null }
  | { readonly kind: "tool-error"; readonly code: string }
  | { readonly kind: "http-error"; readonly status: number }
  | { readonly kind: "invalid-response"; readonly status: number }
  | { readonly kind: "unavailable"; readonly failure: OutboundFailure };

export type NotionClientResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: NotionClientFailure };

const sanitizeCode = (raw: string | undefined): string => {
  if (raw === undefined) {
    return "unknown_error";
  }
  const trimmed = raw.trim();
  return SAFE_CODE_PATTERN.test(trimmed) ? trimmed : "unknown_error";
};

const parseRetryAfterSeconds = (header: string | null): number | null => {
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

// --- Hosted Notion MCP helpers ---

const notionOAuthIdentitySchema = z.looseObject({
  workspace_id: z.string().min(1).optional(),
  workspace_name: z.string().min(1).optional(),
  bot_id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
});

/**
 * Parses display-safe Notion workspace and bot identity fields from the initial OAuth token
 * exchange response (`extraFields`) or `notion-get-self` payload.
 */
export const parseNotionOAuthIdentity = (payload: unknown): NotionWorkspaceIdentity | null => {
  const parsed = notionOAuthIdentitySchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  const workspaceId = parsed.data.workspace_id ?? null;
  const workspaceName = parsed.data.workspace_name ?? null;
  const botId = parsed.data.bot_id ?? null;
  const botName = parsed.data.name ?? null;
  if (workspaceId === null && workspaceName === null && botId === null && botName === null) {
    return null;
  }
  return { workspaceId, workspaceName, botId, botName };
};

const mcpRpcEnvelopeSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).nullish(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }).optional(),
});

const mcpToolResultSchema = z.looseObject({
  isError: z.boolean().optional(),
  content: z
    .array(
      z.looseObject({
        type: z.string().optional(),
        text: z.string().optional(),
      }),
    )
    .optional(),
  structuredContent: z.unknown().optional(),
});

const mcpStructuredErrorSchema = z.looseObject({
  code: z.string().optional(),
  retry_after: z.number().nonnegative().optional(),
});

/** Classifies a hosted Notion MCP `tools/call` error result (including `rate_limited` `structuredContent`). */
export const parseNotionMcpToolError = (result: unknown): NotionClientFailure | null => {
  const parsed = mcpToolResultSchema.safeParse(result);
  if (!parsed.success || parsed.data.isError !== true) {
    return null;
  }
  const structured = mcpStructuredErrorSchema.safeParse(parsed.data.structuredContent);
  if (structured.success) {
    const code = structured.data.code;
    if (code === "rate_limited") {
      return {
        kind: "rate-limited",
        retryAfterSeconds: structured.data.retry_after === undefined ? null : Math.ceil(structured.data.retry_after),
      };
    }
    if (code === "restricted_resource") {
      return { kind: "forbidden", status: 403 };
    }
    if (code === "object_not_found") {
      return { kind: "not-found", status: 404 };
    }
    if (code !== undefined) {
      return { kind: "tool-error", code: sanitizeCode(code) };
    }
  }
  return { kind: "tool-error", code: "tool_error" };
};

const extractStreamRpcResponse = (answer: OutboundAnswer, id: number): z.infer<typeof mcpRpcEnvelopeSchema> | null => {
  const text = decoder.decode(answer.bytes);
  const contentType = (answer.headers.get("content-type") ?? "").toLowerCase();
  const candidates: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const event of `${text}\n\n`.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data === "") continue;
      try {
        candidates.push(JSON.parse(data));
      } catch {
        // Ignore non-JSON SSE comments/keepalives.
      }
    }
  } else {
    try {
      const parsed: unknown = JSON.parse(text);
      const list = z.array(z.unknown()).safeParse(parsed);
      if (list.success) {
        candidates.push(...list.data);
      } else {
        candidates.push(parsed);
      }
    } catch {
      return null;
    }
  }
  for (const candidate of candidates) {
    const parsed = mcpRpcEnvelopeSchema.safeParse(candidate);
    if (parsed.success && parsed.data.id === id) {
      return parsed.data;
    }
  }
  return null;
};

const extractMcpPayload = (toolResult: z.infer<typeof mcpToolResultSchema>): unknown => {
  if (toolResult.structuredContent !== undefined) {
    return toolResult.structuredContent;
  }
  const firstText = toolResult.content?.find((part) => typeof part.text === "string")?.text;
  if (firstText === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(firstText);
    return parsed;
  } catch {
    return undefined;
  }
};

/** Invokes a tool on Notion's hosted Streamable HTTP MCP endpoint, returning parsed structured payload. */
export const callNotionMcpTool = async (
  deps: OutboundDeps,
  mcpUrl: string,
  token: string,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  options: { readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<unknown>> => {
  const signal = AbortSignal.timeout(options.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS);
  const res = await callOut(deps, mcpUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-method": "tools/call",
      "mcp-name": toolName,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
    maxBytes: NOTION_CLIENT_MAX_BODY_BYTES,
    signal,
    followRedirects: false,
  });

  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status === 401) {
    return { ok: false, error: { kind: "unauthorized", status: 401 } };
  }
  if (res.answer.status === 403) {
    const requiredScopes = parseInsufficientScopeChallenge(res.answer.headers.get("www-authenticate"));
    return {
      ok: false,
      error: {
        kind: "forbidden",
        status: 403,
        ...(requiredScopes === null ? {} : { requiredScopes }),
      },
    };
  }
  if (res.answer.status === 429) {
    return {
      ok: false,
      error: { kind: "rate-limited", retryAfterSeconds: parseRetryAfterSeconds(res.answer.headers.get("retry-after")) },
    };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: { kind: "http-error", status: res.answer.status } };
  }

  const rpc = extractStreamRpcResponse(res.answer, 1);
  if (rpc === null || rpc.error !== undefined || rpc.result === undefined) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  const toolError = parseNotionMcpToolError(rpc.result);
  if (toolError !== null) {
    return { ok: false, error: toolError };
  }
  const parsedResult = mcpToolResultSchema.safeParse(rpc.result);
  if (!parsedResult.success) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: extractMcpPayload(parsedResult.data) };
};

/** Calls `notion-get-self` on hosted Notion MCP to verify workspace & bot identity. */
export const notionMcpGetSelf = async (
  deps: OutboundDeps,
  token: string,
  options: { readonly mcpUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<NotionWorkspaceIdentity>> => {
  const mcpUrl = options.mcpUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).mcpUrl;
  const called = await callNotionMcpTool(deps, mcpUrl, token, "notion-get-self", {}, {
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  if (!called.ok) {
    return called;
  }
  const identity = parseNotionOAuthIdentity(called.data);
  if (identity === null) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return { ok: true, data: identity };
};

const notionMcpFetchSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string(),
  url: z.string().optional(),
  markdown: z.string(),
  truncated: z.boolean().optional(),
  unknown_block_ids: z.array(z.string()).optional(),
});

/** Calls `notion-fetch` on hosted Notion MCP, preserving truncation and `unknown_block_ids` flags. */
export const notionMcpFetchPage = async (
  deps: OutboundDeps,
  token: string,
  pageId: string,
  options: { readonly mcpUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<NotionPageMarkdown>> => {
  const mcpUrl = options.mcpUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).mcpUrl;
  const called = await callNotionMcpTool(deps, mcpUrl, token, "notion-fetch", { id: pageId }, {
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  if (!called.ok) {
    return called;
  }
  const parsed = notionMcpFetchSchema.safeParse(called.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      id: parsed.data.id,
      title: parsed.data.title,
      url: parsed.data.url ?? null,
      markdown: parsed.data.markdown,
      truncated: parsed.data.truncated ?? false,
      unknownBlockIds: parsed.data.unknown_block_ids ?? [],
    },
  };
};

const notionMcpSearchSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      id: z.string().min(1),
      title: z.string(),
      url: z.string().optional(),
    }),
  ),
});

/** Calls `notion-search` on hosted Notion MCP. */
export const notionMcpSearch = async (
  deps: OutboundDeps,
  token: string,
  query: string,
  options: { readonly mcpUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<readonly NotionSearchHit[]>> => {
  const mcpUrl = options.mcpUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).mcpUrl;
  const called = await callNotionMcpTool(deps, mcpUrl, token, "notion-search", { query }, {
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  if (!called.ok) {
    return called;
  }
  const parsed = notionMcpSearchSchema.safeParse(called.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: parsed.data.results.map((item) => ({
      id: item.id,
      title: item.title,
      url: item.url ?? null,
    })),
  };
};

const notionMcpCommentsSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      id: z.string().min(1),
      pageId: z.string().optional(),
      author: z.string().optional(),
      text: z.string(),
      createdTime: z.string().optional(),
    }),
  ),
});

/** Calls `notion-get-comments` on hosted Notion MCP. */
export const notionMcpGetComments = async (
  deps: OutboundDeps,
  token: string,
  pageId: string,
  options: { readonly mcpUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<readonly NotionComment[]>> => {
  const mcpUrl = options.mcpUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).mcpUrl;
  const called = await callNotionMcpTool(deps, mcpUrl, token, "notion-get-comments", { page_id: pageId }, {
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  if (!called.ok) {
    return called;
  }
  const parsed = notionMcpCommentsSchema.safeParse(called.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: parsed.data.results.map((item) => ({
      id: item.id,
      pageId: item.pageId ?? pageId,
      author: item.author ?? null,
      text: item.text,
      createdTime: item.createdTime ?? null,
    })),
  };
};

// --- Notion REST v1 client (`Notion-Version: 2026-03-11`, `markdown_version: "v2"`) ---

const classifyNotionRestFailure = (status: number, headers: Headers): NotionClientFailure => {
  if (status === 401) return { kind: "unauthorized", status: 401 };
  if (status === 403) return { kind: "forbidden", status: 403 };
  if (status === 404) return { kind: "not-found", status: 404 };
  if (status === 429) return { kind: "rate-limited", retryAfterSeconds: parseRetryAfterSeconds(headers.get("retry-after")) };
  return { kind: "http-error", status };
};

const callNotionRest = async (
  deps: OutboundDeps,
  token: string,
  method: "GET" | "POST" | "PATCH",
  url: string,
  body: Record<string, unknown> | undefined,
  deadlineMs: number,
): Promise<NotionClientResult<unknown>> => {
  const res = await callOut(deps, url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "notion-version": NOTION_API_VERSION,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    maxBytes: NOTION_CLIENT_MAX_BODY_BYTES,
    signal: AbortSignal.timeout(deadlineMs),
    followRedirects: false,
  });
  if (!res.ok) {
    return { ok: false, error: { kind: "unavailable", failure: res.failure } };
  }
  if (res.answer.status < 200 || res.answer.status >= 300) {
    return { ok: false, error: classifyNotionRestFailure(res.answer.status, res.answer.headers) };
  }
  const parsedJson = jsonOf(res.answer.bytes);
  if (parsedJson === undefined) {
    return { ok: false, error: { kind: "invalid-response", status: res.answer.status } };
  }
  return { ok: true, data: parsedJson };
};

const notionRestMeSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().optional(),
  bot: z
    .looseObject({
      workspace_id: z.string().optional(),
      workspace_name: z.string().optional(),
    })
    .optional(),
});

/** `GET /v1/users/me` (`Notion-Version: 2026-03-11`): verifies an internal `ntn_...` REST token and reads workspace identity. */
export const notionRestGetMe = async (
  deps: OutboundDeps,
  token: string,
  options: { readonly restBaseUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<NotionWorkspaceIdentity>> => {
  const base = options.restBaseUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).restBaseUrl;
  const res = await callNotionRest(deps, token, "GET", `${base}/v1/users/me`, undefined, options.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS);
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestMeSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      botId: parsed.data.id,
      botName: parsed.data.name ?? null,
      workspaceId: parsed.data.bot?.workspace_id ?? null,
      workspaceName: parsed.data.bot?.workspace_name ?? null,
    },
  };
};

const notionRestPageMarkdownSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().optional(),
  markdown: z.string(),
  truncated: z.boolean().optional(),
  unknown_block_ids: z.array(z.string()).optional(),
});

/** `GET /v1/pages/:id/markdown?markdown_version=v2` (`Notion-Version: 2026-03-11`). */
export const notionRestGetPageMarkdown = async (
  deps: OutboundDeps,
  token: string,
  pageId: string,
  options: { readonly restBaseUrl?: string; readonly apiBaseUrlOverride?: string | null; readonly deadlineMs?: number } = {},
): Promise<NotionClientResult<NotionPageMarkdown>> => {
  const base = options.restBaseUrl ?? resolveNotionEndpoints(options.apiBaseUrlOverride).restBaseUrl;
  const url = `${base}/v1/pages/${encodeURIComponent(pageId)}/markdown?markdown_version=${NOTION_MARKDOWN_VERSION}`;
  const res = await callNotionRest(deps, token, "GET", url, undefined, options.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS);
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestPageMarkdownSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      id: parsed.data.id,
      title: parsed.data.title ?? parsed.data.id,
      url: null,
      markdown: parsed.data.markdown,
      truncated: parsed.data.truncated ?? false,
      unknownBlockIds: parsed.data.unknown_block_ids ?? [],
    },
  };
};

/** `PATCH /v1/pages/:id/markdown?markdown_version=v2` (`Notion-Version: 2026-03-11`, `markdown_version: "v2"`). */
export const notionRestUpdatePageMarkdown = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly pageId: string;
    readonly markdown: string;
    readonly mode?: "replace" | "append";
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<NotionClientResult<NotionPageMarkdown>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const url = `${base}/v1/pages/${encodeURIComponent(input.pageId)}/markdown?markdown_version=${NOTION_MARKDOWN_VERSION}`;
  const res = await callNotionRest(
    deps,
    token,
    "PATCH",
    url,
    {
      markdown: input.markdown,
      markdown_version: NOTION_MARKDOWN_VERSION,
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    },
    input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS,
  );
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestPageMarkdownSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      id: parsed.data.id,
      title: parsed.data.title ?? parsed.data.id,
      url: null,
      markdown: parsed.data.markdown,
      truncated: parsed.data.truncated ?? false,
      unknownBlockIds: parsed.data.unknown_block_ids ?? [],
    },
  };
};

const richTextTitleSchema = z.looseObject({
  plain_text: z.string().optional(),
  text: z.looseObject({ content: z.string().optional() }).optional(),
});

const extractTitleFromProperties = (properties: Readonly<Record<string, unknown>> | undefined, fallback: string): string => {
  if (properties === undefined) {
    return fallback;
  }
  for (const propValue of Object.values(properties)) {
    const parsedProp = z
      .looseObject({
        type: z.string().optional(),
        title: z.array(richTextTitleSchema).optional(),
      })
      .safeParse(propValue);
    if (parsedProp.success && parsedProp.data.title !== undefined) {
      const joined = parsedProp.data.title.map((part) => part.plain_text ?? part.text?.content ?? "").join("").trim();
      if (joined !== "") {
        return joined;
      }
    }
  }
  return fallback;
};

const notionRestPageObjectSchema = z.looseObject({
  id: z.string().min(1),
  url: z.string().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});

const notionRestSearchResponseSchema = z.looseObject({
  results: z.array(notionRestPageObjectSchema),
});

/** `POST /v1/search` (`Notion-Version: 2026-03-11`). */
export const notionRestSearch = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly query?: string;
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  } = {},
): Promise<NotionClientResult<readonly NotionSearchHit[]>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const res = await callNotionRest(
    deps,
    token,
    "POST",
    `${base}/v1/search`,
    input.query === undefined ? {} : { query: input.query },
    input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS,
  );
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestSearchResponseSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: parsed.data.results.map((page) => ({
      id: page.id,
      title: extractTitleFromProperties(page.properties, page.id),
      url: page.url ?? null,
    })),
  };
};

const notionRestCommentSchema = z.looseObject({
  id: z.string().min(1),
  parent: z.looseObject({ page_id: z.string().optional() }).optional(),
  created_time: z.string().optional(),
  created_by: z.looseObject({ name: z.string().optional(), id: z.string().optional() }).optional(),
  rich_text: z.array(richTextTitleSchema).optional(),
});

const notionRestCommentsListSchema = z.looseObject({
  results: z.array(notionRestCommentSchema),
});

const toNotionRestComment = (raw: z.infer<typeof notionRestCommentSchema>): NotionComment => ({
  id: raw.id,
  pageId: raw.parent?.page_id ?? null,
  author: raw.created_by?.name ?? raw.created_by?.id ?? null,
  text: (raw.rich_text ?? []).map((part) => part.plain_text ?? part.text?.content ?? "").join(""),
  createdTime: raw.created_time ?? null,
});

/** `GET /v1/comments?block_id=<id>` (`Notion-Version: 2026-03-11`). */
export const notionRestListComments = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly blockId: string;
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<NotionClientResult<readonly NotionComment[]>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const url = `${base}/v1/comments?block_id=${encodeURIComponent(input.blockId)}`;
  const res = await callNotionRest(deps, token, "GET", url, undefined, input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS);
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestCommentsListSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return { ok: true, data: parsed.data.results.map(toNotionRestComment) };
};

/** `POST /v1/comments` (`Notion-Version: 2026-03-11`). */
export const notionRestCreateComment = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly pageId: string;
    readonly text: string;
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<NotionClientResult<NotionComment>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const res = await callNotionRest(
    deps,
    token,
    "POST",
    `${base}/v1/comments`,
    {
      parent: { page_id: input.pageId },
      rich_text: [{ type: "text", text: { content: input.text } }],
    },
    input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS,
  );
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestCommentSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return { ok: true, data: toNotionRestComment(parsed.data) };
};

/** `POST /v1/pages` (`Notion-Version: 2026-03-11`). */
export const notionRestCreatePage = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly title: string;
    readonly markdown?: string;
    readonly parent?: Readonly<Record<string, unknown>>;
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<NotionClientResult<NotionCreatedPage>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const res = await callNotionRest(
    deps,
    token,
    "POST",
    `${base}/v1/pages`,
    {
      title: input.title,
      ...(input.markdown === undefined ? {} : { markdown: input.markdown }),
      ...(input.parent === undefined ? {} : { parent: input.parent }),
      ...(input.properties === undefined ? {} : { properties: input.properties }),
    },
    input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS,
  );
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestPageObjectSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      id: parsed.data.id,
      title: extractTitleFromProperties(parsed.data.properties, input.title),
      url: parsed.data.url ?? null,
    },
  };
};

const notionRestDataSourceResponseSchema = z.looseObject({
  results: z.array(notionRestPageObjectSchema),
  has_more: z.boolean().optional(),
  next_cursor: z.string().nullish(),
});

export type NotionDataSourceQueryResult = {
  readonly results: readonly NotionDataSourceRow[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
};

/** `POST /v1/data_sources/:id/query` (`Notion-Version: 2026-03-11`). */
export const notionRestQueryDataSource = async (
  deps: OutboundDeps,
  token: string,
  input: {
    readonly dataSourceId: string;
    readonly filter?: Readonly<Record<string, unknown>>;
    readonly sorts?: readonly Readonly<Record<string, unknown>>[];
    readonly pageSize?: number;
    readonly startCursor?: string;
    readonly restBaseUrl?: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
  },
): Promise<NotionClientResult<NotionDataSourceQueryResult>> => {
  const base = input.restBaseUrl ?? resolveNotionEndpoints(input.apiBaseUrlOverride).restBaseUrl;
  const url = `${base}/v1/data_sources/${encodeURIComponent(input.dataSourceId)}/query`;
  const res = await callNotionRest(
    deps,
    token,
    "POST",
    url,
    {
      ...(input.filter === undefined ? {} : { filter: input.filter }),
      ...(input.sorts === undefined ? {} : { sorts: input.sorts }),
      ...(input.pageSize === undefined ? {} : { page_size: input.pageSize }),
      ...(input.startCursor === undefined ? {} : { start_cursor: input.startCursor }),
    },
    input.deadlineMs ?? NOTION_CLIENT_DEFAULT_DEADLINE_MS,
  );
  if (!res.ok) {
    return res;
  }
  const parsed = notionRestDataSourceResponseSchema.safeParse(res.data);
  if (!parsed.success) {
    return { ok: false, error: { kind: "invalid-response", status: 200 } };
  }
  return {
    ok: true,
    data: {
      results: parsed.data.results.map((row) => ({
        id: row.id,
        title: extractTitleFromProperties(row.properties, row.id),
        properties: row.properties ?? {},
      })),
      hasMore: parsed.data.has_more ?? false,
      nextCursor: parsed.data.next_cursor ?? null,
    },
  };
};
