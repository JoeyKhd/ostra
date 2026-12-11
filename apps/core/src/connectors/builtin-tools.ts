import type { BuiltinConnectorMcpKind, McpToolDescriptor } from "@ostra/domain";

// Shared descriptor catalog and sentinel URLs for core's built-in adapter-backed MCP endpoints
// (`google-docs` and `notion-rest`, F-176/c2, F-176/c4, F-177/c2, F-177/c4, Q404, ADR 0079).
// Used by the OAuth broker (initial `toolListHash`), the built-in Streamable HTTP MCP endpoint,
// and daily/manual health checks so all three compute identical canonical hashes.

export const BUILTIN_GOOGLE_DOCS_SENTINEL_URL = "https://builtin.ostra.internal/google-docs";
export const BUILTIN_NOTION_REST_SENTINEL_URL = "https://builtin.ostra.internal/notion-rest";

/** Identifies whether a stored `LibraryItemVersion.serverEntry.remoteUrl` targets a built-in core MCP server. */
export const builtinKindOfRemoteUrl = (remoteUrl: string): BuiltinConnectorMcpKind | null => {
  if (remoteUrl === BUILTIN_GOOGLE_DOCS_SENTINEL_URL) {
    return "google-docs";
  }
  if (remoteUrl === BUILTIN_NOTION_REST_SENTINEL_URL) {
    return "notion-rest";
  }
  return null;
};

const GOOGLE_DOCS_READ_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "google_docs_search",
    description: "Search Google Docs across My Drive and Shared Drives (supportsAllDrives=true).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text matching document titles or full text." },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Max documents to return (default 20)." },
        pageToken: { type: "string", description: "Optional pagination token from a previous search." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "google_docs_read",
    description: "Read a Google Doc as deterministic multi-tab Markdown (includeTabsContent=true, PREVIEW_WITHOUT_SUGGESTIONS).",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Google Docs document ID." },
        tabId: { type: "string", description: "Optional tab ID (e.g. t.0 or t.abc123) to highlight or narrow." },
      },
      required: ["documentId"],
      additionalProperties: false,
    },
  },
  {
    name: "google_docs_list_comments",
    description: "List comments on a Google Doc via Drive v3 comments.list with explicit fields.",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Google Docs document ID." },
        includeDeleted: { type: "boolean", description: "Include deleted comments (default false)." },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Max comments to return." },
        pageToken: { type: "string", description: "Optional pagination token." },
      },
      required: ["documentId"],
      additionalProperties: false,
    },
  },
];

const GOOGLE_DOCS_WRITE_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "google_docs_create",
    description: "Create a new Google Doc with a title and optional initial body text.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title of the new Google Doc." },
        initialText: { type: "string", description: "Optional initial plain text inserted at the start of the document." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "google_docs_append_to_tab",
    description: "Append text to the end of a Google Doc tab (defaulting to the first tab).",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Google Docs document ID." },
        text: { type: "string", description: "Text to append." },
        tabId: { type: "string", description: "Optional target tab ID." },
      },
      required: ["documentId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "google_docs_replace_text",
    description: "Replace all occurrences of matching text in a Google Doc (optionally scoped to tab IDs).",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Google Docs document ID." },
        find: { type: "string", description: "Substring to match." },
        replaceWith: { type: "string", description: "Replacement text." },
        matchCase: { type: "boolean", description: "Case-sensitive match (default false)." },
        tabIds: { type: "array", items: { type: "string" }, description: "Optional tab IDs to restrict replacement to." },
      },
      required: ["documentId", "find", "replaceWith"],
      additionalProperties: false,
    },
  },
  {
    name: "google_docs_add_comment",
    description: "Add a comment to a Google Doc via Drive v3 comments.create.",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Google Docs document ID." },
        content: { type: "string", description: "Plain-text comment content." },
        quotedText: { type: "string", description: "Optional quoted excerpt the comment refers to." },
      },
      required: ["documentId", "content"],
      additionalProperties: false,
    },
  },
];

/** Tool descriptors exposed by core's built-in `google-docs` Streamable HTTP MCP server (F-177/c2, Q404). */
export const builtinGoogleDocsToolDescriptors = (writeEnabled: boolean): readonly McpToolDescriptor[] =>
  writeEnabled ? [...GOOGLE_DOCS_READ_TOOLS, ...GOOGLE_DOCS_WRITE_TOOLS] : [...GOOGLE_DOCS_READ_TOOLS];

const NOTION_REST_READ_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "notion_search",
    description: "Search pages and data sources in the connected Notion workspace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text." },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Max results to return." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "notion_fetch",
    description: "Fetch a Notion page as Markdown (Notion-Version: 2026-03-11, markdown_version=v2).",
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Notion page ID (32-hex or UUID)." },
      },
      required: ["pageId"],
      additionalProperties: false,
    },
  },
  {
    name: "notion_get_comments",
    description: "List comments on a Notion page.",
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Notion page or block ID." },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Max comments to return." },
      },
      required: ["pageId"],
      additionalProperties: false,
    },
  },
  {
    name: "notion_query_data_source",
    description: "Query rows in a Notion data source (Notion-Version: 2026-03-11).",
    inputSchema: {
      type: "object",
      properties: {
        dataSourceId: { type: "string", description: "Notion data source ID." },
        filter: { type: "object", description: "Optional Notion filter object." },
        pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Max rows to return." },
      },
      required: ["dataSourceId"],
      additionalProperties: false,
    },
  },
];

const NOTION_REST_WRITE_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: "notion_create_page",
    description: "Create a new Notion page under a parent page or data source.",
    inputSchema: {
      type: "object",
      properties: {
        parentPageId: { type: "string", description: "Parent Notion page ID." },
        parentDataSourceId: { type: "string", description: "Parent Notion data source ID." },
        title: { type: "string", description: "Page title." },
        markdown: { type: "string", description: "Optional initial Markdown content." },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "notion_update_page",
    description: "Update a Notion page's Markdown content via PATCH /v1/pages/:id/markdown.",
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Notion page ID." },
        markdown: { type: "string", description: "Replacement Markdown content." },
      },
      required: ["pageId", "markdown"],
      additionalProperties: false,
    },
  },
  {
    name: "notion_create_comment",
    description: "Add a comment to a Notion page.",
    inputSchema: {
      type: "object",
      properties: {
        pageId: { type: "string", description: "Notion page ID." },
        text: { type: "string", description: "Plain-text comment body." },
      },
      required: ["pageId", "text"],
      additionalProperties: false,
    },
  },
];

/** Tool descriptors exposed by core's built-in `notion-rest` Streamable HTTP MCP server (F-176/c2, Q404). */
export const builtinNotionRestToolDescriptors = (writeEnabled: boolean): readonly McpToolDescriptor[] =>
  writeEnabled ? [...NOTION_REST_READ_TOOLS, ...NOTION_REST_WRITE_TOOLS] : [...NOTION_REST_READ_TOOLS];
