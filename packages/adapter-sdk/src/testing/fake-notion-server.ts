import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { z } from "zod";

import type { FakeMcpTool, FakeOAuthDcrMode } from "./fake-oauth-mcp-server.ts";

// Milestone 16 (F-176, ADR 0079): loopback HTTP fake for Notion's hosted MCP (`/mcp` with OAuth 2.1
// 1-step rotating refresh tokens + Business/Enterprise static MCP tokens) AND Notion's REST API
// (`/v1/*` enforcing `Notion-Version: 2026-03-11` and `markdown_version: "v2"`). Both live on one
// origin so `OSTRA_NOTION_API_URL` points all Notion traffic here in CI.

export const NOTION_REQUIRED_VERSION = "2026-03-11";

export type FakeNotionPage = {
  /** Dashed UUID or 32-hex page ID. */
  readonly id: string;
  readonly title: string;
  readonly markdown: string;
  readonly url?: string;
  readonly truncated?: boolean;
  readonly unknownBlockIds?: readonly string[];
  /** When true, reads return 403 Forbidden (simulating an unshared page). */
  readonly forbidden?: boolean;
};

export type FakeNotionComment = {
  readonly id: string;
  readonly pageId: string;
  readonly author: string;
  readonly text: string;
  readonly createdTime?: string;
};

export type FakeNotionDataSourceRow = {
  readonly id: string;
  readonly title: string;
  readonly properties?: Readonly<Record<string, unknown>>;
};

export type FakeNotionOptions = {
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly botId?: string;
  readonly botName?: string;
  /** Static Business/Enterprise MCP bearer tokens (accepted at `/mcp` only, rejected at `/v1/*`). */
  readonly staticMcpTokens?: readonly string[];
  /** Internal Notion REST tokens (`ntn_...`, accepted at `/v1/*` only, rejected at `/mcp`). */
  readonly restTokens?: readonly string[];
  readonly pages?: readonly FakeNotionPage[];
  readonly comments?: readonly FakeNotionComment[];
  readonly dataSources?: Readonly<Record<string, readonly FakeNotionDataSourceRow[]>>;
  readonly cimdSupported?: boolean;
  readonly dcrMode?: FakeOAuthDcrMode;
  readonly initialTools?: readonly FakeMcpTool[];
};

export type FakeNotionRequestRecord = {
  readonly method: string;
  readonly pathname: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
};

export type FakeNotionServer = {
  readonly origin: string;
  readonly mcpUrl: string;
  readonly restBaseUrl: string;
  readonly issuer: string;
  readonly prmUrl: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly botId: string;
  readonly requests: readonly FakeNotionRequestRecord[];
  readonly getTokenExchangeCount: () => number;
  readonly getRefreshCount: () => number;
  readonly getRetiredReplayCount: () => number;
  readonly setTools: (tools: readonly FakeMcpTool[]) => void;
  readonly upsertPage: (page: FakeNotionPage) => void;
  readonly setNextMcpRateLimit: (retryAfterSeconds: number | null) => void;
  readonly setNextRestRateLimit: (retryAfterSeconds: number | null) => void;
  readonly expireAccessTokens: () => void;
  readonly revokeAllGrants: () => void;
  readonly issueOAuthGrant: () => { readonly accessToken: string; readonly refreshToken: string };
  readonly close: () => Promise<void>;
};

type ClientRecord = {
  readonly clientId: string;
  readonly clientSecret: string | null;
  readonly redirectUris: readonly string[];
};

type AuthCodeRecord = {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  used: boolean;
};

type GrantRecord = {
  readonly grantId: string;
  readonly clientId: string;
  readonly resource: string;
  accessToken: string;
  refreshToken: string;
  readonly retiredRefreshTokens: Set<string>;
  expiresAt: number;
  revoked: boolean;
};

const DEFAULT_NOTION_TOOLS: readonly FakeMcpTool[] = [
  {
    name: "notion-search",
    description: "Search pages and databases in the connected Notion workspace.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "notion-fetch",
    description: "Fetch a Notion page or database as Markdown.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "notion-get-comments",
    description: "List comments on a Notion page.",
    inputSchema: { type: "object", properties: { page_id: { type: "string" } }, required: ["page_id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "notion-get-self",
    description: "Return the connected Notion bot and workspace identity.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "notion-create-pages",
    description: "Create one or more Notion pages.",
    inputSchema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" } }, required: ["title"] },
    annotations: { readOnlyHint: false },
  },
  {
    name: "notion-update-page",
    description: "Update a Notion page's Markdown content.",
    inputSchema: { type: "object", properties: { page_id: { type: "string" }, content: { type: "string" } }, required: ["page_id", "content"] },
    annotations: { readOnlyHint: false },
  },
  {
    name: "notion-create-comment",
    description: "Add a comment to a Notion page.",
    inputSchema: { type: "object", properties: { page_id: { type: "string" }, text: { type: "string" } }, required: ["page_id", "text"] },
    annotations: { readOnlyHint: false },
  },
];

const rpcSchema = z.looseObject({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z
    .looseObject({
      name: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
      protocolVersion: z.string().optional(),
    })
    .optional(),
});

const dcrSchema = z.looseObject({
  redirect_uris: z.array(z.string().min(1)).min(1),
  application_type: z.string().optional(),
  token_endpoint_auth_method: z.string().optional(),
});

const patchMarkdownSchema = z.looseObject({
  markdown: z.string().optional(),
  content: z.string().optional(),
  markdown_version: z.string().optional(),
  mode: z.enum(["replace", "append"]).optional(),
});

const searchBodySchema = z.looseObject({
  query: z.string().optional(),
});

const createCommentSchema = z.looseObject({
  parent: z.looseObject({ page_id: z.string().min(1) }),
  rich_text: z.array(z.looseObject({ text: z.looseObject({ content: z.string() }).optional(), plain_text: z.string().optional() })).optional(),
  text: z.string().optional(),
});

const createPageSchema = z.looseObject({
  title: z.string().optional(),
  markdown: z.string().optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});

const normalizeNotionId = (raw: string): string => {
  const hex = raw.replaceAll("-", "").toLowerCase();
  const match = /([0-9a-f]{32})$/.exec(hex);
  const clean = match?.[1] ?? hex;
  if (clean.length === 32 && /^[0-9a-f]{32}$/.test(clean)) {
    return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
  }
  return raw;
};

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk), "utf8"));
  }
  return Buffer.concat(chunks).toString("utf8");
};

const sendJson = (response: ServerResponse, status: number, body: unknown, extraHeaders: Readonly<Record<string, string>> = {}): void => {
  response.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  response.end(JSON.stringify(body));
};

const normalizeHeaders = (raw: IncomingMessage["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
};

const s256 = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");
const randomToken = (prefix: string): string => `${prefix}_${randomBytes(16).toString("base64url")}`;

const listenOnLoopback = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const closeServer = (server: Server): Promise<void> =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      resolve();
    });
  });

/**
 * Starts a loopback fake Notion server serving both hosted Notion MCP (`/mcp` + OAuth 2.1 with
 * 1-step rotating refresh tokens + static Business/Enterprise MCP tokens) and Notion REST v1
 * (`/v1/*` enforcing `Notion-Version: 2026-03-11` and `markdown_version=v2`).
 */
export const startFakeNotionServer = async (options: FakeNotionOptions = {}): Promise<FakeNotionServer> => {
  const workspaceId = options.workspaceId ?? "ws-notion-acme";
  const workspaceName = options.workspaceName ?? "Acme Workspace";
  const botId = options.botId ?? "bot-notion-acme";
  const botName = options.botName ?? "Ostra Docs Bot";
  const cimdSupported = options.cimdSupported ?? true;
  const dcrMode: FakeOAuthDcrMode = options.dcrMode ?? "allow";

  const staticMcpTokens = new Set<string>(options.staticMcpTokens ?? []);
  const restTokens = new Set<string>(options.restTokens ?? []);

  const pages = new Map<string, FakeNotionPage>();
  for (const page of options.pages ?? []) {
    const id = normalizeNotionId(page.id);
    pages.set(id, { ...page, id });
  }
  const comments: FakeNotionComment[] = (options.comments ?? []).map((comment) => ({
    ...comment,
    pageId: normalizeNotionId(comment.pageId),
  }));
  const dataSources = new Map<string, readonly FakeNotionDataSourceRow[]>(Object.entries(options.dataSources ?? {}));

  const clients = new Map<string, ClientRecord>();
  const authCodes = new Map<string, AuthCodeRecord>();
  const grants = new Map<string, GrantRecord>();
  const requests: FakeNotionRequestRecord[] = [];

  let tools: readonly FakeMcpTool[] = options.initialTools ?? DEFAULT_NOTION_TOOLS;
  let nextMcpRateLimitSeconds: number | null = null;
  let nextRestRateLimitSeconds: number | null = null;
  let tokenExchangeCount = 0;
  let refreshCount = 0;
  let retiredReplayCount = 0;

  let origin = "";
  let resource = "";
  let prmUrl = "";

  const resolveClient = (clientId: string): ClientRecord | null => {
    const existing = clients.get(clientId);
    if (existing !== undefined) {
      return existing;
    }
    if (cimdSupported) {
      try {
        const parsed = new URL(clientId);
        if (parsed.protocol === "https:" && parsed.pathname.length > 1) {
          return { clientId, clientSecret: null, redirectUris: [] };
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const findGrantByAccess = (token: string): GrantRecord | null => {
    for (const grant of grants.values()) {
      if (grant.accessToken === token) {
        return grant;
      }
    }
    return null;
  };

  const findGrantByRefresh = (token: string): { readonly grant: GrantRecord; readonly retired: boolean } | null => {
    for (const grant of grants.values()) {
      if (grant.refreshToken === token) {
        return { grant, retired: false };
      }
      if (grant.retiredRefreshTokens.has(token)) {
        return { grant, retired: true };
      }
    }
    return null;
  };

  const bearerFrom = (headers: Readonly<Record<string, string>>): string | null => {
    const auth = headers["authorization"];
    if (auth?.toLowerCase().startsWith("bearer ") !== true) {
      return null;
    }
    return auth.slice(7).trim();
  };

  const pageUrlOf = (page: FakeNotionPage): string => page.url ?? `https://www.notion.so/${page.id.replaceAll("-", "")}`;

  const handleMcp = async (request: IncomingMessage, headers: Readonly<Record<string, string>>, response: ServerResponse): Promise<void> => {
    const token = bearerFrom(headers);
    let authorized = false;
    if (token !== null) {
      if (staticMcpTokens.has(token)) {
        authorized = true;
      } else {
        const grant = findGrantByAccess(token);
        if (grant !== null && !grant.revoked && grant.expiresAt > Date.now()) {
          authorized = true;
        }
      }
    }
    if (!authorized) {
      sendJson(
        response,
        401,
        { error: "invalid_token", error_description: "Notion MCP requires an OAuth or Business/Enterprise static MCP token" },
        { "www-authenticate": `Bearer realm="notion-mcp", error="invalid_token", resource_metadata="${prmUrl}"` },
      );
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(await readBody(request));
    } catch {
      sendJson(response, 400, { error: "invalid_json" });
      return;
    }
    const parsed = rpcSchema.safeParse(json);
    if (!parsed.success) {
      sendJson(response, 400, { error: "invalid_rpc" });
      return;
    }
    if (parsed.data.id === undefined) {
      response.writeHead(202).end();
      return;
    }

    const rpcMethod = parsed.data.method;
    if (rpcMethod === "initialize") {
      sendJson(
        response,
        200,
        {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: {
            protocolVersion: parsed.data.params?.protocolVersion ?? "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "notion-mcp", version: "1.0.0" },
          },
        },
        { "mcp-session-id": "notion-mcp-session" },
      );
      return;
    }

    if (rpcMethod === "tools/list") {
      sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result: { tools: [...tools] } });
      return;
    }

    if (rpcMethod === "tools/call") {
      if (nextMcpRateLimitSeconds !== null) {
        const retryAfter = nextMcpRateLimitSeconds;
        nextMcpRateLimitSeconds = null;
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Rate limited. Retry after ${String(retryAfter)}s.` }],
            structuredContent: { code: "rate_limited", retry_after: retryAfter },
          },
        });
        return;
      }

      const name = parsed.data.params?.name ?? "";
      const args = parsed.data.params?.arguments ?? {};

      if (name === "notion-get-self") {
        const payload = { bot_id: botId, workspace_id: workspaceId, workspace_name: workspaceName, name: botName, type: "bot" };
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload },
        });
        return;
      }

      if (name === "notion-search") {
        const queryText = typeof args["query"] === "string" ? args["query"].toLowerCase() : "";
        const results = [...pages.values()]
          .filter((page) => page.forbidden !== true)
          .filter((page) => queryText === "" || page.title.toLowerCase().includes(queryText) || page.markdown.toLowerCase().includes(queryText))
          .map((page) => ({ id: page.id, title: page.title, url: pageUrlOf(page) }));
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify({ results }) }], structuredContent: { results } },
        });
        return;
      }

      if (name === "notion-fetch") {
        const rawId = typeof args["id"] === "string" ? args["id"] : "";
        const page = pages.get(normalizeNotionId(rawId));
        if (page === undefined || page.forbidden === true) {
          sendJson(response, 200, {
            jsonrpc: "2.0",
            id: parsed.data.id,
            result: {
              isError: true,
              content: [{ type: "text", text: page?.forbidden === true ? "Forbidden" : "Page not found" }],
              structuredContent: { code: page?.forbidden === true ? "restricted_resource" : "object_not_found" },
            },
          });
          return;
        }
        const payload = {
          id: page.id,
          title: page.title,
          url: pageUrlOf(page),
          markdown: page.markdown,
          truncated: page.truncated ?? false,
          unknown_block_ids: [...(page.unknownBlockIds ?? [])],
        };
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload },
        });
        return;
      }

      if (name === "notion-get-comments") {
        const pageId = normalizeNotionId(typeof args["page_id"] === "string" ? args["page_id"] : "");
        const matched = comments.filter((comment) => comment.pageId === pageId);
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify({ results: matched }) }], structuredContent: { results: matched } },
        });
        return;
      }

      if (name === "notion-create-pages") {
        const title = typeof args["title"] === "string" ? args["title"] : "Untitled";
        const markdown = typeof args["content"] === "string" ? args["content"] : "";
        const id = normalizeNotionId(randomBytes(16).toString("hex"));
        const created: FakeNotionPage = { id, title, markdown };
        pages.set(id, created);
        const payload = { id, title, url: pageUrlOf(created) };
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload },
        });
        return;
      }

      if (name === "notion-update-page") {
        const pageId = normalizeNotionId(typeof args["page_id"] === "string" ? args["page_id"] : "");
        const existing = pages.get(pageId);
        if (existing === undefined) {
          sendJson(response, 200, {
            jsonrpc: "2.0",
            id: parsed.data.id,
            result: { isError: true, content: [{ type: "text", text: "Page not found" }], structuredContent: { code: "object_not_found" } },
          });
          return;
        }
        const nextMarkdown = typeof args["content"] === "string" ? args["content"] : existing.markdown;
        pages.set(pageId, { ...existing, markdown: nextMarkdown });
        const payload = { id: pageId, updated: true };
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload },
        });
        return;
      }

      if (name === "notion-create-comment") {
        const pageId = normalizeNotionId(typeof args["page_id"] === "string" ? args["page_id"] : "");
        const text = typeof args["text"] === "string" ? args["text"] : "";
        const comment: FakeNotionComment = { id: randomToken("comment"), pageId, author: botName, text, createdTime: new Date().toISOString() };
        comments.push(comment);
        sendJson(response, 200, {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: { content: [{ type: "text", text: JSON.stringify(comment) }], structuredContent: comment },
        });
        return;
      }

      sendJson(response, 200, {
        jsonrpc: "2.0",
        id: parsed.data.id,
        result: { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] },
      });
      return;
    }

    sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result: {} });
  };

  const handleRest = async (
    method: string,
    url: URL,
    request: IncomingMessage,
    headers: Readonly<Record<string, string>>,
    response: ServerResponse,
  ): Promise<void> => {
    const token = bearerFrom(headers);
    if (token === null || !restTokens.has(token)) {
      sendJson(response, 401, { object: "error", status: 401, code: "unauthorized", message: "API token is invalid" });
      return;
    }
    if (headers["notion-version"] !== NOTION_REQUIRED_VERSION) {
      sendJson(response, 400, {
        object: "error",
        status: 400,
        code: "missing_version",
        message: `Notion-Version header must be ${NOTION_REQUIRED_VERSION}`,
      });
      return;
    }
    if (nextRestRateLimitSeconds !== null) {
      const retryAfter = nextRestRateLimitSeconds;
      nextRestRateLimitSeconds = null;
      sendJson(
        response,
        429,
        { object: "error", status: 429, code: "rate_limited", message: "Rate limited" },
        { "retry-after": String(retryAfter) },
      );
      return;
    }

    const pathname = url.pathname;
    if (method === "GET" && pathname === "/v1/users/me") {
      sendJson(response, 200, {
        object: "user",
        id: botId,
        type: "bot",
        name: botName,
        bot: { workspace_id: workspaceId, workspace_name: workspaceName, owner: { type: "workspace", workspace: true } },
      });
      return;
    }

    const pageMarkdownMatch = /^\/v1\/pages\/([^/]+)\/markdown$/.exec(pathname);
    if (pageMarkdownMatch !== null) {
      const pageId = normalizeNotionId(decodeURIComponent(pageMarkdownMatch[1] ?? ""));
      const page = pages.get(pageId);
      if (method === "GET") {
        if (url.searchParams.get("markdown_version") !== "v2") {
          sendJson(response, 400, {
            object: "error",
            status: 400,
            code: "validation_error",
            message: "markdown_version=v2 is required",
          });
          return;
        }
        if (page === undefined) {
          sendJson(response, 404, { object: "error", status: 404, code: "object_not_found", message: "Page not found" });
          return;
        }
        if (page.forbidden === true) {
          sendJson(response, 403, { object: "error", status: 403, code: "restricted_resource", message: "Page is not shared with this integration" });
          return;
        }
        sendJson(response, 200, {
          object: "page_markdown",
          id: page.id,
          title: page.title,
          markdown: page.markdown,
          truncated: page.truncated ?? false,
          unknown_block_ids: [...(page.unknownBlockIds ?? [])],
        });
        return;
      }
      if (method === "PATCH") {
        let json: unknown;
        try {
          json = JSON.parse(await readBody(request));
        } catch {
          sendJson(response, 400, { object: "error", status: 400, code: "invalid_json", message: "Invalid JSON" });
          return;
        }
        const parsed = patchMarkdownSchema.safeParse(json);
        if (!parsed.success) {
          sendJson(response, 400, { object: "error", status: 400, code: "validation_error", message: "Invalid body" });
          return;
        }
        const version = url.searchParams.get("markdown_version") ?? parsed.data.markdown_version;
        if (version !== "v2") {
          sendJson(response, 400, { object: "error", status: 400, code: "validation_error", message: "markdown_version=v2 is required" });
          return;
        }
        if (page === undefined) {
          sendJson(response, 404, { object: "error", status: 404, code: "object_not_found", message: "Page not found" });
          return;
        }
        const incoming = parsed.data.markdown ?? parsed.data.content ?? "";
        const nextMarkdown = parsed.data.mode === "append" ? `${page.markdown}\n${incoming}` : incoming;
        const updated: FakeNotionPage = { ...page, markdown: nextMarkdown, truncated: false, unknownBlockIds: [] };
        pages.set(page.id, updated);
        sendJson(response, 200, {
          object: "page_markdown",
          id: updated.id,
          title: updated.title,
          markdown: updated.markdown,
          truncated: false,
          unknown_block_ids: [],
        });
        return;
      }
    }

    if (method === "POST" && pathname === "/v1/search") {
      let json: unknown = {};
      const raw = await readBody(request);
      if (raw.trim() !== "") {
        try {
          json = JSON.parse(raw);
        } catch {
          sendJson(response, 400, { object: "error", status: 400, code: "invalid_json", message: "Invalid JSON" });
          return;
        }
      }
      const parsed = searchBodySchema.safeParse(json);
      const queryText = (parsed.success ? parsed.data.query ?? "" : "").toLowerCase();
      const results = [...pages.values()]
        .filter((page) => page.forbidden !== true)
        .filter((page) => queryText === "" || page.title.toLowerCase().includes(queryText) || page.markdown.toLowerCase().includes(queryText))
        .map((page) => ({
          object: "page",
          id: page.id,
          url: pageUrlOf(page),
          properties: { title: { id: "title", type: "title", title: [{ plain_text: page.title }] } },
        }));
      sendJson(response, 200, { object: "list", results, has_more: false, next_cursor: null });
      return;
    }

    if (method === "GET" && pathname === "/v1/comments") {
      const blockId = normalizeNotionId(url.searchParams.get("block_id") ?? "");
      const matched = comments
        .filter((comment) => comment.pageId === blockId)
        .map((comment) => ({
          object: "comment",
          id: comment.id,
          parent: { type: "page_id", page_id: comment.pageId },
          created_time: comment.createdTime ?? "2026-12-11T00:00:00.000Z",
          created_by: { object: "user", id: botId, name: comment.author },
          rich_text: [{ type: "text", plain_text: comment.text, text: { content: comment.text } }],
        }));
      sendJson(response, 200, { object: "list", results: matched, has_more: false, next_cursor: null });
      return;
    }

    if (method === "POST" && pathname === "/v1/comments") {
      let json: unknown;
      try {
        json = JSON.parse(await readBody(request));
      } catch {
        sendJson(response, 400, { object: "error", status: 400, code: "invalid_json", message: "Invalid JSON" });
        return;
      }
      const parsed = createCommentSchema.safeParse(json);
      if (!parsed.success) {
        sendJson(response, 400, { object: "error", status: 400, code: "validation_error", message: "Missing parent.page_id" });
        return;
      }
      const pageId = normalizeNotionId(parsed.data.parent.page_id);
      const text =
        parsed.data.text ??
        (parsed.data.rich_text ?? []).map((part) => part.text?.content ?? part.plain_text ?? "").join("");
      const created: FakeNotionComment = { id: randomToken("comment"), pageId, author: botName, text, createdTime: new Date().toISOString() };
      comments.push(created);
      sendJson(response, 200, {
        object: "comment",
        id: created.id,
        parent: { type: "page_id", page_id: created.pageId },
        created_time: created.createdTime,
        rich_text: [{ type: "text", plain_text: created.text, text: { content: created.text } }],
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/pages") {
      let json: unknown;
      try {
        json = JSON.parse(await readBody(request));
      } catch {
        sendJson(response, 400, { object: "error", status: 400, code: "invalid_json", message: "Invalid JSON" });
        return;
      }
      const parsed = createPageSchema.safeParse(json);
      const title = parsed.success && parsed.data.title !== undefined ? parsed.data.title : "Untitled";
      const markdown = parsed.success && parsed.data.markdown !== undefined ? parsed.data.markdown : "";
      const id = normalizeNotionId(randomBytes(16).toString("hex"));
      const page: FakeNotionPage = { id, title, markdown };
      pages.set(id, page);
      sendJson(response, 200, {
        object: "page",
        id: page.id,
        url: pageUrlOf(page),
        properties: { title: { id: "title", type: "title", title: [{ plain_text: page.title }] } },
      });
      return;
    }

    const dsMatch = /^\/v1\/data_sources\/([^/]+)\/query$/.exec(pathname);
    if (method === "POST" && dsMatch !== null) {
      await readBody(request);
      const dsId = decodeURIComponent(dsMatch[1] ?? "");
      const rows = dataSources.get(dsId);
      if (rows === undefined) {
        sendJson(response, 404, { object: "error", status: 404, code: "object_not_found", message: "Data source not found" });
        return;
      }
      sendJson(response, 200, {
        object: "list",
        results: rows.map((row) => ({
          object: "page",
          id: row.id,
          properties: { title: { id: "title", type: "title", title: [{ plain_text: row.title }] }, ...(row.properties ?? {}) },
        })),
        has_more: false,
        next_cursor: null,
      });
      return;
    }

    sendJson(response, 404, { object: "error", status: 404, code: "object_not_found", message: "Not found" });
  };

  const server = createServer((request, response) => {
    void (async () => {
      const method = request.method ?? "GET";
      const url = new URL(request.url ?? "/", origin || "http://127.0.0.1");
      const pathname = url.pathname;
      const headers = normalizeHeaders(request.headers);
      const query: Record<string, string> = {};
      for (const [key, value] of url.searchParams.entries()) {
        query[key] = value;
      }
      requests.push({ method, pathname, query, headers });

      if (method === "GET" && (pathname === "/.well-known/oauth-protected-resource/mcp" || pathname === "/.well-known/oauth-protected-resource")) {
        sendJson(response, 200, {
          resource,
          authorization_servers: [origin],
          scopes_supported: ["read", "write"],
          bearer_methods_supported: ["header"],
        });
        return;
      }

      if (method === "GET" && (pathname === "/.well-known/oauth-authorization-server" || pathname === "/.well-known/openid-configuration")) {
        sendJson(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(dcrMode === "disabled" ? {} : { registration_endpoint: `${origin}/register` }),
          revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: cimdSupported,
          authorization_response_iss_parameter_supported: true,
        });
        return;
      }

      if (method === "POST" && pathname === "/register") {
        const raw = await readBody(request);
        if (dcrMode === "refuse-400") {
          sendJson(response, 400, { error: "invalid_redirect_uri" });
          return;
        }
        if (dcrMode === "refuse-403") {
          sendJson(response, 403, { error: "access_denied" });
          return;
        }
        if (dcrMode === "disabled") {
          sendJson(response, 404, { error: "not_found" });
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(raw);
        } catch {
          sendJson(response, 400, { error: "invalid_client_metadata" });
          return;
        }
        const parsed = dcrSchema.safeParse(parsedJson);
        if (!parsed.success) {
          sendJson(response, 400, { error: "invalid_client_metadata" });
          return;
        }
        const clientId = randomToken("notion_dcr");
        const authMethod = parsed.data.token_endpoint_auth_method ?? "none";
        const clientSecret = authMethod === "none" ? null : randomToken("notion_sec");
        clients.set(clientId, { clientId, clientSecret, redirectUris: parsed.data.redirect_uris });
        sendJson(response, 201, {
          client_id: clientId,
          ...(clientSecret === null ? {} : { client_secret: clientSecret }),
          redirect_uris: parsed.data.redirect_uris,
          token_endpoint_auth_method: authMethod,
        });
        return;
      }

      if (method === "GET" && pathname === "/authorize") {
        const clientId = url.searchParams.get("client_id");
        const redirectUri = url.searchParams.get("redirect_uri");
        const codeChallenge = url.searchParams.get("code_challenge");
        const methodParam = url.searchParams.get("code_challenge_method");
        const state = url.searchParams.get("state");
        const reqResource = url.searchParams.get("resource");
        if (
          url.searchParams.get("response_type") !== "code" ||
          clientId === null ||
          redirectUri === null ||
          codeChallenge === null ||
          methodParam !== "S256" ||
          state === null ||
          reqResource !== resource
        ) {
          sendJson(response, 400, { error: "invalid_request" });
          return;
        }
        if (resolveClient(clientId) === null) {
          sendJson(response, 400, { error: "invalid_client" });
          return;
        }
        const code = randomToken("notion_code");
        authCodes.set(code, { code, clientId, redirectUri, codeChallenge, resource: reqResource, used: false });
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", state);
        callback.searchParams.set("iss", origin);
        response.writeHead(302, { location: callback.toString() });
        response.end();
        return;
      }

      if (method === "POST" && pathname === "/token") {
        const form = new URLSearchParams(await readBody(request));
        const grantType = form.get("grant_type") ?? "";
        if (grantType === "authorization_code") {
          tokenExchangeCount += 1;
          const code = form.get("code");
          const clientId = form.get("client_id");
          const redirectUri = form.get("redirect_uri");
          const codeVerifier = form.get("code_verifier");
          const reqResource = form.get("resource");
          const record = code === null ? undefined : authCodes.get(code);
          if (
            record === undefined ||
            record.used ||
            record.clientId !== clientId ||
            record.redirectUri !== redirectUri ||
            codeVerifier === null ||
            s256(codeVerifier) !== record.codeChallenge ||
            reqResource !== resource
          ) {
            sendJson(response, 400, { error: "invalid_grant" });
            return;
          }
          record.used = true;
          const grantId = randomToken("notion_grant");
          const accessToken = randomToken("notion_at");
          const refreshToken = randomToken("notion_rt");
          grants.set(grantId, {
            grantId,
            clientId: record.clientId,
            resource,
            accessToken,
            refreshToken,
            retiredRefreshTokens: new Set<string>(),
            expiresAt: Date.now() + 3600_000,
            revoked: false,
          });
          sendJson(response, 200, {
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: 3600,
            refresh_token: refreshToken,
            workspace_id: workspaceId,
            workspace_name: workspaceName,
            bot_id: botId,
            owner: { type: "workspace", workspace: true },
          });
          return;
        }
        if (grantType === "refresh_token") {
          refreshCount += 1;
          const refreshToken = form.get("refresh_token");
          const found = refreshToken === null ? null : findGrantByRefresh(refreshToken);
          if (found === null) {
            sendJson(response, 400, { error: "invalid_grant", error_description: "Unknown refresh token" });
            return;
          }
          if (found.retired) {
            retiredReplayCount += 1;
            found.grant.revoked = true;
            sendJson(response, 400, { error: "invalid_grant", error_description: "Retired refresh token replayed; grant revoked" });
            return;
          }
          if (found.grant.revoked) {
            sendJson(response, 400, { error: "invalid_grant", error_description: "Grant revoked" });
            return;
          }
          found.grant.retiredRefreshTokens.add(found.grant.refreshToken);
          const nextAccess = randomToken("notion_at");
          const nextRefresh = randomToken("notion_rt");
          found.grant.accessToken = nextAccess;
          found.grant.refreshToken = nextRefresh;
          found.grant.expiresAt = Date.now() + 3600_000;
          sendJson(response, 200, {
            access_token: nextAccess,
            token_type: "Bearer",
            expires_in: 3600,
            refresh_token: nextRefresh,
          });
          return;
        }
        sendJson(response, 400, { error: "unsupported_grant_type" });
        return;
      }

      if (method === "POST" && pathname === "/revoke") {
        const form = new URLSearchParams(await readBody(request));
        const token = form.get("token");
        if (token !== null) {
          const byAccess = findGrantByAccess(token);
          if (byAccess !== null) {
            byAccess.revoked = true;
          } else {
            const byRefresh = findGrantByRefresh(token);
            if (byRefresh !== null) {
              byRefresh.grant.revoked = true;
            }
          }
        }
        sendJson(response, 200, {});
        return;
      }

      if (pathname === "/mcp") {
        if (method === "POST") {
          await handleMcp(request, headers, response);
          return;
        }
        response.writeHead(405).end();
        return;
      }

      if (pathname.startsWith("/v1/")) {
        await handleRest(method, url, request, headers, response);
        return;
      }

      sendJson(response, 404, { error: "not_found" });
    })();
  });

  const port = await listenOnLoopback(server);
  origin = `http://127.0.0.1:${String(port)}`;
  resource = `${origin}/mcp`;
  prmUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;

  return {
    origin,
    mcpUrl: resource,
    restBaseUrl: origin,
    issuer: origin,
    prmUrl,
    workspaceId,
    workspaceName,
    botId,
    requests,
    getTokenExchangeCount: () => tokenExchangeCount,
    getRefreshCount: () => refreshCount,
    getRetiredReplayCount: () => retiredReplayCount,
    setTools: (nextTools) => {
      tools = nextTools;
    },
    upsertPage: (page) => {
      const id = normalizeNotionId(page.id);
      pages.set(id, { ...page, id });
    },
    setNextMcpRateLimit: (seconds) => {
      nextMcpRateLimitSeconds = seconds;
    },
    setNextRestRateLimit: (seconds) => {
      nextRestRateLimitSeconds = seconds;
    },
    expireAccessTokens: () => {
      for (const grant of grants.values()) {
        grant.expiresAt = Date.now() - 1000;
      }
    },
    revokeAllGrants: () => {
      for (const grant of grants.values()) {
        grant.revoked = true;
      }
    },
    issueOAuthGrant: () => {
      const grantId = randomToken("notion_grant");
      const accessToken = randomToken("notion_at");
      const refreshToken = randomToken("notion_rt");
      grants.set(grantId, {
        grantId,
        clientId: "test-notion-client",
        resource,
        accessToken,
        refreshToken,
        retiredRefreshTokens: new Set<string>(),
        expiresAt: Date.now() + 3600_000,
        revoked: false,
      });
      return { accessToken, refreshToken };
    },
    close: () => closeServer(server),
  };
};
