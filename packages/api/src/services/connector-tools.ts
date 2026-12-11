import { callOut, mcpToolDescriptorSchema } from "@ostra/domain";
import type { BuiltinConnectorMcpKind, McpToolDescriptor, OutboundAnswer, OutboundDeps } from "@ostra/domain";
import { z } from "zod";

// Milestone 16 (F-174, F-176, F-177, F-179, ADR 0079, ticket 09):
// Fetches full MCP `tools/list` descriptors (`{ name, description, inputSchema }`) for canonical
// `toolListHash` computation and rug-pull diffing, and defines the deterministic tool descriptors
// exposed by core's built-in Google Docs and Notion REST MCP endpoints. Never logs credentials or
// vendor payloads.

const PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_DEADLINE_MS = 10_000;
const ANSWER_MAX_BYTES = 4 * 1024 * 1024;
const PAGES_MAX = 10;
const TOOLS_MAX = 500;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_./-]{1,128}$/;

const decoder = new TextDecoder();

const rpcResponseSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).nullish(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }).optional(),
});

const initializeResultSchema = z.looseObject({
  protocolVersion: z.string().min(1).max(64).optional(),
});

const toolsListResultSchema = z.looseObject({
  tools: z.array(z.unknown()),
  nextCursor: z.string().max(4096).nullish(),
});

export type FetchMcpToolsResult =
  | { readonly kind: "tools"; readonly tools: readonly McpToolDescriptor[]; readonly names: readonly string[] }
  | { readonly kind: "unauthorized"; readonly status: 401; readonly wwwAuthenticate: string | null }
  | { readonly kind: "forbidden"; readonly status: 403; readonly wwwAuthenticate: string | null }
  | { readonly kind: "unavailable"; readonly reason: "unreachable" | "timeout" | "status"; readonly status: number | null }
  | { readonly kind: "invalid" };

const parseSseMessages = (text: string): unknown[] => {
  const messages: unknown[] = [];
  const events = text.split(/\r?\n\r?\n/);
  for (const event of events.slice(0, -1)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data === "") continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Ignore SSE comments or keepalives.
    }
  }
  return messages;
};

const isEventStream = (headers: Headers): boolean => (headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream");

const extractRpcResponse = (answer: OutboundAnswer, id: number): z.infer<typeof rpcResponseSchema> | null => {
  const text = decoder.decode(answer.bytes);
  let messages: unknown[];
  if (isEventStream(answer.headers)) {
    messages = parseSseMessages(`${text}\n\n`);
  } else {
    try {
      const parsed: unknown = JSON.parse(text);
      messages = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return null;
    }
  }
  for (const message of messages) {
    const parsed = rpcResponseSchema.safeParse(message);
    if (parsed.success && parsed.data.id === id) {
      return parsed.data;
    }
  }
  return null;
};

const holdsId =
  (id: number) =>
  (bytes: Uint8Array): boolean =>
    parseSseMessages(decoder.decode(bytes)).some((message) => {
      const parsed = rpcResponseSchema.safeParse(message);
      return parsed.success && parsed.data.id === id;
    });

/**
 * Calls a Streamable HTTP MCP server (`initialize` when accepted, `notifications/initialized`,
 * `tools/list` with MCP 2026-07-28 `Mcp-Method` header) and returns full tool descriptors for
 * canonical `toolListHash` calculation. Never logs headers or response bodies.
 */
export const fetchMcpToolDescriptors = async (
  deps: OutboundDeps,
  url: string,
  headers: Readonly<Record<string, string>>,
  deadlineMs: number = DEFAULT_DEADLINE_MS,
): Promise<FetchMcpToolsResult> => {
  const signal = AbortSignal.timeout(deadlineMs);
  const session: Record<string, string> = {};

  const post = async (
    method: string,
    params: Readonly<Record<string, unknown>> | undefined,
    id: number | null,
  ): Promise<{ readonly ok: true; readonly answer: OutboundAnswer } | { readonly ok: false; readonly result: FetchMcpToolsResult }> => {
    const called = await callOut(deps, url, {
      method: "POST",
      headers: {
        ...headers,
        ...session,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-method": method,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(id === null ? {} : { id }),
        method,
        ...(params === undefined ? {} : { params }),
      }),
      maxBytes: ANSWER_MAX_BYTES,
      signal,
      followRedirects: false,
      ...(id === null ? {} : { until: holdsId(id) }),
    });
    if (!called.ok) {
      return {
        ok: false,
        result:
          called.failure.kind === "too-large"
            ? { kind: "invalid" }
            : { kind: "unavailable", reason: called.failure.reason === "timeout" ? "timeout" : "unreachable", status: null },
      };
    }
    const answer = called.answer;
    if (answer.status === 401) {
      return { ok: false, result: { kind: "unauthorized", status: 401, wwwAuthenticate: answer.headers.get("www-authenticate") } };
    }
    if (answer.status === 403) {
      return { ok: false, result: { kind: "forbidden", status: 403, wwwAuthenticate: answer.headers.get("www-authenticate") } };
    }
    return { ok: true, answer };
  };

  const initialized = await post(
    "initialize",
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "ostra", version: deps.serverVersion },
    },
    1,
  );
  if (!initialized.ok) {
    return initialized.result;
  }
  const initAnswer = initialized.answer;
  const initResponse = initAnswer.status >= 200 && initAnswer.status < 300 ? extractRpcResponse(initAnswer, 1) : null;
  if (initResponse?.result !== undefined && initResponse.error === undefined) {
    const sessionId = initAnswer.headers.get("mcp-session-id");
    if (sessionId !== null && /^[!-~]{1,256}$/.test(sessionId)) {
      session["mcp-session-id"] = sessionId;
    }
    const result = initializeResultSchema.safeParse(initResponse.result);
    session["mcp-protocol-version"] =
      result.success && result.data.protocolVersion !== undefined && /^[\w.-]+$/.test(result.data.protocolVersion)
        ? result.data.protocolVersion
        : PROTOCOL_VERSION;
    const notified = await post("notifications/initialized", undefined, null);
    if (!notified.ok) {
      return notified.result;
    }
  }

  const tools: McpToolDescriptor[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MAX; page += 1) {
    const id = 2 + page;
    const listed = await post("tools/list", cursor === null ? undefined : { cursor }, id);
    if (!listed.ok) {
      return listed.result;
    }
    if (listed.answer.status < 200 || listed.answer.status >= 300) {
      return { kind: "unavailable", reason: "status", status: listed.answer.status };
    }
    const response = extractRpcResponse(listed.answer, id);
    const parsed = toolsListResultSchema.safeParse(response?.result);
    if (!parsed.success) {
      return { kind: "invalid" };
    }
    for (const rawTool of parsed.data.tools) {
      const descriptor = mcpToolDescriptorSchema.safeParse(rawTool);
      if (!descriptor.success) continue;
      if (!TOOL_NAME_PATTERN.test(descriptor.data.name) || seen.has(descriptor.data.name) || tools.length >= TOOLS_MAX) {
        continue;
      }
      seen.add(descriptor.data.name);
      tools.push({
        name: descriptor.data.name,
        ...(descriptor.data.description === undefined ? {} : { description: descriptor.data.description }),
        ...(descriptor.data.inputSchema === undefined ? {} : { inputSchema: descriptor.data.inputSchema }),
      });
    }
    cursor = parsed.data.nextCursor ?? null;
    if (cursor === null) {
      break;
    }
  }

  return { kind: "tools", tools, names: tools.map((tool) => tool.name) };
};

// ---------- deterministic tool lists for core's built-in MCP surfaces (ADR 0079) ----------

const GOOGLE_DOCS_READ_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "google_docs_search",
    description: "Search accessible Google Docs across My Drive and Shared Drives.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, pageSize: { type: "number" } } },
  },
  {
    name: "google_docs_read",
    description: "Read a Google Doc (including multi-tab and nested child tabs) as Markdown.",
    inputSchema: { type: "object", properties: { documentId: { type: "string" }, tabId: { type: "string" } }, required: ["documentId"] },
  },
  {
    name: "google_docs_list_comments",
    description: "List comments on a Google Doc.",
    inputSchema: { type: "object", properties: { documentId: { type: "string" } }, required: ["documentId"] },
  },
];

const GOOGLE_DOCS_WRITE_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "google_docs_create",
    description: "Create a new Google Doc.",
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  },
  {
    name: "google_docs_append_to_tab",
    description: "Append text to a Google Doc tab.",
    inputSchema: { type: "object", properties: { documentId: { type: "string" }, tabId: { type: "string" }, text: { type: "string" } }, required: ["documentId", "text"] },
  },
  {
    name: "google_docs_replace_text",
    description: "Replace matching text in a Google Doc tab.",
    inputSchema: { type: "object", properties: { documentId: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, tabId: { type: "string" } }, required: ["documentId", "find", "replace"] },
  },
  {
    name: "google_docs_add_comment",
    description: "Add a comment to a Google Doc.",
    inputSchema: { type: "object", properties: { documentId: { type: "string" }, content: { type: "string" } }, required: ["documentId", "content"] },
  },
];

const NOTION_REST_READ_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "notion_search",
    description: "Search Notion pages and data sources accessible to the internal integration.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "notion_read_page",
    description: "Read a Notion page as Markdown (Notion-Version 2026-03-11, markdown v2).",
    inputSchema: { type: "object", properties: { pageId: { type: "string" } }, required: ["pageId"] },
  },
  {
    name: "notion_list_comments",
    description: "List comments on a Notion page or block.",
    inputSchema: { type: "object", properties: { blockId: { type: "string" } }, required: ["blockId"] },
  },
  {
    name: "notion_query_data_source",
    description: "Query rows from a Notion data source.",
    inputSchema: { type: "object", properties: { dataSourceId: { type: "string" } }, required: ["dataSourceId"] },
  },
];

const NOTION_REST_WRITE_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "notion_update_page",
    description: "Update a Notion page's Markdown content.",
    inputSchema: { type: "object", properties: { pageId: { type: "string" }, markdown: { type: "string" } }, required: ["pageId", "markdown"] },
  },
  {
    name: "notion_create_page",
    description: "Create a Notion page under a parent page or data source.",
    inputSchema: { type: "object", properties: { parentId: { type: "string" }, title: { type: "string" }, markdown: { type: "string" } }, required: ["parentId", "title"] },
  },
  {
    name: "notion_add_comment",
    description: "Add a comment to a Notion page.",
    inputSchema: { type: "object", properties: { pageId: { type: "string" }, text: { type: "string" } }, required: ["pageId", "text"] },
  },
];

/** Canonical remote URL marker stored in `LibraryItemVersion.serverEntry.remoteUrl` for core's built-in MCP surfaces. */
export const builtinRemoteUrlFor = (kind: BuiltinConnectorMcpKind): string => `builtin://${kind}`;

/** Extracts the built-in connector kind from `serverEntry.remoteUrl`, or `null` for external remote MCP URLs. */
export const builtinKindFromRemoteUrl = (remoteUrl: string | null | undefined): BuiltinConnectorMcpKind | null => {
  if (remoteUrl === "builtin://google-docs") return "google-docs";
  if (remoteUrl === "builtin://notion-rest") return "notion-rest";
  return null;
};

/** Returns the deterministic MCP tool descriptors exposed by core's built-in endpoint for `writeEnabled`. */
export const builtinConnectorToolDescriptors = (kind: BuiltinConnectorMcpKind, writeEnabled: boolean): readonly McpToolDescriptor[] => {
  switch (kind) {
    case "google-docs":
      return writeEnabled ? [...GOOGLE_DOCS_READ_TOOLS, ...GOOGLE_DOCS_WRITE_TOOLS] : GOOGLE_DOCS_READ_TOOLS;
    case "notion-rest":
      return writeEnabled ? [...NOTION_REST_READ_TOOLS, ...NOTION_REST_WRITE_TOOLS] : NOTION_REST_READ_TOOLS;
    default:
      return kind satisfies never;
  }
};
