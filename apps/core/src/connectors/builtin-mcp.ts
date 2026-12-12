import type { IncomingMessage, ServerResponse } from "node:http";

import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import {
  appendToGoogleDocTab,
  connectorAllowedInProject,
  connectorAllowsWriteTools,
  connectorAuditActions,
  createGoogleDocument,
  createGoogleDriveComment,
  getGoogleDocument,
  isConnectorRunnable,
  listGoogleDriveComments,
  notionRestCreateComment,
  notionRestCreatePage,
  notionRestGetPageMarkdown,
  notionRestListComments,
  notionRestQueryDataSource,
  notionRestSearch,
  notionRestUpdatePageMarkdown,
  renderGoogleDocToMarkdown,
  replaceTextInGoogleDocTab,
  searchGoogleDocs,
  sourceRuleOf,
  storedServerEntrySchema,
  storedServerInputsSchema,
} from "@ostra/domain";
import type { AuditLog, BuiltinConnectorMcpKind, ConnectorExecutionMode, GoogleApiFailure, NotionClientFailure, OutboundDeps } from "@ostra/domain";
import {
  agentItemNameSchema,
  encodeRunnerHttpErrorForMinor,
  libraryItemIdSchema,
  minorFromHeader,
  organizationIdSchema,
  projectIdSchema,
  RUNNER_PATH_PREFIX,
  runnerHeaders,
  runnerIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { LibraryItemId, OrganizationId, ProjectId } from "@ostra/protocol";
import { z } from "zod";

import { verifyMcpToken } from "../dispatch/endpoints.ts";
import { bearerToken } from "../gateway/access-token.ts";
import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from "../http.ts";
import {
  builtinGoogleDocsToolDescriptors,
  builtinKindOfRemoteUrl,
  builtinNotionRestToolDescriptors,
} from "./builtin-tools.ts";
import { NOTION_REST_SECRET_VAR } from "./oauth-broker.ts";
import type { ConnectorOAuthBroker } from "./oauth-broker.ts";

// Milestone 16 (F-175/c3, F-176/c2, F-176/c4, F-176/c5, F-177/c2, F-177/c3, F-177/c4, F-177/c6, ADR 0079):
// Built-in adapter-backed Streamable HTTP MCP endpoints inside core:
//   POST / GET / DELETE /runner/v1/tasks/:taskId/mcp-builtin/:name
//
// - Authenticated strictly by the task's HMAC-signed `mcpToken` (`Authorization: Bearer ostra-mcp-...`);
// - Verified on every call against the task's active lease epoch AND ADR 0065 project scope;
// - Google and Notion secrets NEVER leave core (fetched on demand from `oauthBroker` / `secretStore`);
// - Read-only by default (Q404): write tools are omitted from `tools/list` and refused in `tools/call`
//   unless `connectorAllowsWriteTools(item, mode) === true`;
// - Logs and audit entries carry IDs and tool names only — never tokens, secrets, or document contents.

const builtinMcpPath = new RegExp(`^${RUNNER_PATH_PREFIX}/tasks/([^/]+)/mcp-builtin/([^/]+)$`);
const MCP_PROTOCOL_VERSION = "2025-11-25";
const MAX_RPC_BODY_BYTES = 1024 * 1024;

export type BuiltinMcpEndpointDeps = {
  readonly db: Db;
  readonly secretStore: Pick<SecretStoreAdapter, "get">;
  readonly oauthBroker: Pick<ConnectorOAuthBroker, "getValidAccessToken">;
  readonly audit: AuditLog;
  readonly signingKey: Buffer;
  readonly logger: Logger;
  readonly fetch: OutboundDeps["fetch"];
  readonly serverVersion: string;
  /** Test-only override (`OSTRA_GOOGLE_API_URL`). */
  readonly googleApiUrl?: string | null | undefined;
  /** Test-only override (`OSTRA_NOTION_API_URL`). */
  readonly notionApiUrl?: string | null | undefined;
};

const jsonRpcRequestSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1).max(128),
  params: z.unknown().optional(),
});

const toolCallParamsSchema = z.strictObject({
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

// --- Google Docs tool input schemas ---
const googleDocsSearchArgs = z.strictObject({
  query: z.string().max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
  pageToken: z.string().max(4096).optional(),
});
const googleDocsReadArgs = z.strictObject({
  documentId: z.string().min(1).max(256),
  tabId: z.string().min(1).max(128).optional(),
});
const googleDocsListCommentsArgs = z.strictObject({
  documentId: z.string().min(1).max(256),
  includeDeleted: z.boolean().optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
  pageToken: z.string().max(4096).optional(),
});
const googleDocsCreateArgs = z.strictObject({
  title: z.string().min(1).max(1024),
  initialText: z.string().max(262_144).optional(),
});
const googleDocsAppendArgs = z.strictObject({
  documentId: z.string().min(1).max(256),
  text: z.string().min(1).max(262_144),
  tabId: z.string().min(1).max(128).optional(),
});
const googleDocsReplaceArgs = z.strictObject({
  documentId: z.string().min(1).max(256),
  find: z.string().min(1).max(16_384),
  replaceWith: z.string().max(65_536),
  matchCase: z.boolean().optional(),
  tabIds: z.array(z.string().min(1).max(128)).max(20).optional(),
});
const googleDocsAddCommentArgs = z.strictObject({
  documentId: z.string().min(1).max(256),
  content: z.string().min(1).max(32_768),
  quotedText: z.string().max(4096).optional(),
});

// --- Notion REST tool input schemas ---
const notionSearchArgs = z.strictObject({
  query: z.string().max(1000).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});
const notionFetchArgs = z.strictObject({
  pageId: z.string().min(1).max(128),
});
const notionGetCommentsArgs = z.strictObject({
  pageId: z.string().min(1).max(128),
  pageSize: z.number().int().min(1).max(100).optional(),
});
const notionQueryDataSourceArgs = z.strictObject({
  dataSourceId: z.string().min(1).max(128),
  filter: z.record(z.string(), z.unknown()).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});
const notionCreatePageArgs = z.strictObject({
  parentPageId: z.string().min(1).max(128).optional(),
  parentDataSourceId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(1024),
  markdown: z.string().max(262_144).optional(),
});
const notionUpdatePageArgs = z.strictObject({
  pageId: z.string().min(1).max(128),
  markdown: z.string().max(262_144),
});
const notionCreateCommentArgs = z.strictObject({
  pageId: z.string().min(1).max(128),
  text: z.string().min(1).max(32_768),
});

type McpToolResult = {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
};

const textToolResult = (text: string, structuredContent?: Readonly<Record<string, unknown>>): McpToolResult => ({
  content: [{ type: "text", text }],
  ...(structuredContent === undefined ? {} : { structuredContent }),
});

const errorToolResult = (code: string, message: string, extra?: Readonly<Record<string, unknown>>): McpToolResult => ({
  content: [{ type: "text", text: message }],
  structuredContent: { error: code, ...(extra ?? {}) },
  isError: true,
});

const formatGoogleFailure = (error: GoogleApiFailure): McpToolResult => {
  switch (error.kind) {
    case "unauthorized":
      return errorToolResult("unauthorized", "Google rejected the connector token (401).");
    case "forbidden":
      return errorToolResult("forbidden", "Google denied access to this document (403). Check sharing permissions.");
    case "not-found":
      return errorToolResult("not-found", "Google document was not found (404).");
    case "rate-limited":
      return errorToolResult("rate-limited", "Google API rate limit reached; retry later.", {
        retryAfterSeconds: error.retryAfterSeconds,
      });
    case "bad-request":
      return errorToolResult("bad-request", "Google API rejected the request parameters (400).");
    case "http-error":
      return errorToolResult("http-error", `Google API returned HTTP ${String(error.status)}.`);
    case "invalid-response":
      return errorToolResult("invalid-response", "Google API returned an unexpected response.");
    case "unavailable":
      return errorToolResult("unavailable", `Google API is unavailable (${error.failure.kind}).`);
    default:
      return error satisfies never;
  }
};

const formatNotionFailure = (error: NotionClientFailure): McpToolResult => {
  switch (error.kind) {
    case "unauthorized":
      return errorToolResult("unauthorized", "Notion rejected the connector token (401).");
    case "forbidden":
      return errorToolResult("forbidden", "Notion denied access to this page (403). Share the page with the integration.");
    case "not-found":
      return errorToolResult("not-found", "Notion page or data source was not found (404).");
    case "rate-limited":
      return errorToolResult("rate-limited", "Notion API rate limit reached; retry later.", {
        retryAfterSeconds: error.retryAfterSeconds,
      });
    case "tool-error":
      return errorToolResult(error.code, `Notion tool error (${error.code}).`);
    case "http-error":
      return errorToolResult("http-error", `Notion API returned HTTP ${String(error.status)}.`);
    case "invalid-response":
      return errorToolResult("invalid-response", "Notion API returned an unexpected response.");
    case "unavailable":
      return errorToolResult("unavailable", `Notion API is unavailable (${error.failure.kind}).`);
    default:
      return error satisfies never;
  }
};

const GOOGLE_WRITE_TOOL_NAMES = new Set([
  "google_docs_create",
  "google_docs_append_to_tab",
  "google_docs_replace_text",
  "google_docs_add_comment",
]);

const NOTION_WRITE_TOOL_NAMES = new Set([
  "notion_create_page",
  "notion_update_page",
  "notion_create_comment",
]);

const executeGoogleDocsTool = async (
  deps: BuiltinMcpEndpointDeps,
  context: {
    readonly organizationId: OrganizationId;
    readonly itemId: LibraryItemId;
    readonly writeAllowed: boolean;
  },
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<McpToolResult> => {
  if (GOOGLE_WRITE_TOOL_NAMES.has(toolName) && !context.writeAllowed) {
    return errorToolResult("write-disabled", "Write tools are disabled on this Google Docs connector (read-only mode).");
  }

  const tokenResult = await deps.oauthBroker.getValidAccessToken(context.organizationId, context.itemId);
  if (!tokenResult.ok) {
    return errorToolResult(tokenResult.error, "Google Docs connector credentials are unavailable or need re-authorization.");
  }
  const accessToken = tokenResult.accessToken;
  const outbound: OutboundDeps = { fetch: deps.fetch, serverVersion: deps.serverVersion };
  const apiBaseUrlOverride = deps.googleApiUrl ?? null;

  switch (toolName) {
    case "google_docs_search": {
      const parsed = googleDocsSearchArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_search.");
      const res = await searchGoogleDocs(outbound, accessToken, {
        ...(parsed.data.query === undefined ? {} : { query: parsed.data.query }),
        ...(parsed.data.pageSize === undefined ? {} : { pageSize: parsed.data.pageSize }),
        ...(parsed.data.pageToken === undefined ? {} : { pageToken: parsed.data.pageToken }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      return textToolResult(JSON.stringify(res.data), {
        files: res.data.files,
        nextPageToken: res.data.nextPageToken,
      });
    }
    case "google_docs_read": {
      const parsed = googleDocsReadArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_read.");
      const res = await getGoogleDocument(outbound, accessToken, {
        documentId: parsed.data.documentId,
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      const rendered = renderGoogleDocToMarkdown(res.data, {
        ...(parsed.data.tabId === undefined ? {} : { tabId: parsed.data.tabId }),
      });
      return textToolResult(rendered.markdown, {
        documentId: res.data.documentId,
        title: res.data.title,
        revisionId: res.data.revisionId ?? null,
        tabs: rendered.tabs.map((tab) => ({ tabId: tab.tabId, title: tab.title })),
      });
    }
    case "google_docs_list_comments": {
      const parsed = googleDocsListCommentsArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_list_comments.");
      const res = await listGoogleDriveComments(outbound, accessToken, {
        fileId: parsed.data.documentId,
        ...(parsed.data.includeDeleted === undefined ? {} : { includeDeleted: parsed.data.includeDeleted }),
        ...(parsed.data.pageSize === undefined ? {} : { pageSize: parsed.data.pageSize }),
        ...(parsed.data.pageToken === undefined ? {} : { pageToken: parsed.data.pageToken }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      return textToolResult(JSON.stringify(res.data), {
        comments: res.data.comments,
        nextPageToken: res.data.nextPageToken,
      });
    }
    case "google_docs_create": {
      const parsed = googleDocsCreateArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_create.");
      const created = await createGoogleDocument(outbound, accessToken, {
        title: parsed.data.title,
        apiBaseUrlOverride,
      });
      if (!created.ok) return formatGoogleFailure(created.error);
      if (parsed.data.initialText !== undefined && parsed.data.initialText !== "") {
        const appended = await appendToGoogleDocTab(outbound, accessToken, {
          documentId: created.data.documentId,
          text: parsed.data.initialText,
          apiBaseUrlOverride,
        });
        if (!appended.ok) return formatGoogleFailure(appended.error);
      }
      return textToolResult(
        JSON.stringify({ documentId: created.data.documentId, title: created.data.title }),
        { documentId: created.data.documentId, title: created.data.title },
      );
    }
    case "google_docs_append_to_tab": {
      const parsed = googleDocsAppendArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_append_to_tab.");
      const res = await appendToGoogleDocTab(outbound, accessToken, {
        documentId: parsed.data.documentId,
        text: parsed.data.text,
        ...(parsed.data.tabId === undefined ? {} : { tabId: parsed.data.tabId }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      return textToolResult(JSON.stringify(res.data), { documentId: res.data.documentId });
    }
    case "google_docs_replace_text": {
      const parsed = googleDocsReplaceArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_replace_text.");
      const tabId = parsed.data.tabIds?.[0];
      const res = await replaceTextInGoogleDocTab(outbound, accessToken, {
        documentId: parsed.data.documentId,
        findText: parsed.data.find,
        replaceText: parsed.data.replaceWith,
        ...(tabId === undefined ? {} : { tabId }),
        ...(parsed.data.matchCase === undefined ? {} : { matchCase: parsed.data.matchCase }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      return textToolResult(JSON.stringify(res.data), {
        documentId: res.data.documentId,
        occurrencesChanged: res.data.occurrencesChanged,
      });
    }
    case "google_docs_add_comment": {
      const parsed = googleDocsAddCommentArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for google_docs_add_comment.");
      const res = await createGoogleDriveComment(outbound, accessToken, {
        fileId: parsed.data.documentId,
        content: parsed.data.content,
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatGoogleFailure(res.error);
      return textToolResult(JSON.stringify(res.data), { commentId: res.data.id });
    }
    default:
      return errorToolResult("unknown-tool", `Unknown Google Docs tool: ${toolName}`);
  }
};

const executeNotionRestTool = async (
  deps: BuiltinMcpEndpointDeps,
  context: {
    readonly organizationId: OrganizationId;
    readonly tokenRef: string | null;
    readonly writeAllowed: boolean;
  },
  toolName: string,
  rawArgs: Readonly<Record<string, unknown>>,
): Promise<McpToolResult> => {
  if (NOTION_WRITE_TOOL_NAMES.has(toolName) && !context.writeAllowed) {
    return errorToolResult("write-disabled", "Write tools are disabled on this Notion connector (read-only mode).");
  }
  const parsedRef = context.tokenRef === null ? null : secretRefSchema.safeParse(context.tokenRef);
  const readSecret = parsedRef?.success === true ? await deps.secretStore.get(context.organizationId, parsedRef.data) : null;
  if (readSecret?.ok !== true) {
    return errorToolResult("secret-unreadable", "Notion REST token could not be read from the secret store.");
  }
  const token = readSecret.value;
  const outbound: OutboundDeps = { fetch: deps.fetch, serverVersion: deps.serverVersion };
  const apiBaseUrlOverride = deps.notionApiUrl ?? null;

  switch (toolName) {
    case "notion_search": {
      const parsed = notionSearchArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_search.");
      const res = await notionRestSearch(outbound, token, {
        ...(parsed.data.query === undefined ? {} : { query: parsed.data.query }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(JSON.stringify({ results: res.data }), { results: res.data });
    }
    case "notion_fetch": {
      const parsed = notionFetchArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_fetch.");
      const res = await notionRestGetPageMarkdown(outbound, token, parsed.data.pageId, { apiBaseUrlOverride });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(res.data.markdown, {
        id: res.data.id,
        title: res.data.title,
        truncated: res.data.truncated,
        unknownBlockIds: res.data.unknownBlockIds,
      });
    }
    case "notion_get_comments": {
      const parsed = notionGetCommentsArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_get_comments.");
      const res = await notionRestListComments(outbound, token, {
        blockId: parsed.data.pageId,
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(JSON.stringify({ comments: res.data }), { comments: res.data });
    }
    case "notion_query_data_source": {
      const parsed = notionQueryDataSourceArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_query_data_source.");
      const res = await notionRestQueryDataSource(outbound, token, {
        dataSourceId: parsed.data.dataSourceId,
        ...(parsed.data.filter === undefined ? {} : { filter: parsed.data.filter }),
        ...(parsed.data.pageSize === undefined ? {} : { pageSize: parsed.data.pageSize }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(JSON.stringify(res.data), {
        results: res.data.results,
        hasMore: res.data.hasMore,
        nextCursor: res.data.nextCursor,
      });
    }
    case "notion_create_page": {
      const parsed = notionCreatePageArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_create_page.");
      const parent =
        parsed.data.parentPageId !== undefined
          ? { page_id: parsed.data.parentPageId }
          : parsed.data.parentDataSourceId !== undefined
            ? { data_source_id: parsed.data.parentDataSourceId }
            : undefined;
      const res = await notionRestCreatePage(outbound, token, {
        title: parsed.data.title,
        ...(parsed.data.markdown === undefined ? {} : { markdown: parsed.data.markdown }),
        ...(parent === undefined ? {} : { parent }),
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(JSON.stringify(res.data), { id: res.data.id, title: res.data.title });
    }
    case "notion_update_page": {
      const parsed = notionUpdatePageArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_update_page.");
      const res = await notionRestUpdatePageMarkdown(outbound, token, {
        pageId: parsed.data.pageId,
        markdown: parsed.data.markdown,
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(res.data.markdown, { id: res.data.id, title: res.data.title });
    }
    case "notion_create_comment": {
      const parsed = notionCreateCommentArgs.safeParse(rawArgs);
      if (!parsed.success) return errorToolResult("invalid-arguments", "Invalid arguments for notion_create_comment.");
      const res = await notionRestCreateComment(outbound, token, {
        pageId: parsed.data.pageId,
        text: parsed.data.text,
        apiBaseUrlOverride,
      });
      if (!res.ok) return formatNotionFailure(res.error);
      return textToolResult(JSON.stringify(res.data), { commentId: res.data.id });
    }
    default:
      return errorToolResult("unknown-tool", `Unknown Notion REST tool: ${toolName}`);
  }
};

/**
 * Handles Streamable HTTP requests at `/runner/v1/tasks/:taskId/mcp-builtin/:name`.
 * Verifies task `mcpToken`, active lease epoch, ADR 0065 project scope, connector health, and Q404 write gating.
 */
export const handleBuiltinMcpEndpoint =
  (deps: BuiltinMcpEndpointDeps) =>
  async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const match = builtinMcpPath.exec(url.pathname);
    if (match === null) {
      return false;
    }

    const [, rawTaskId, rawConnectorName] = match;
    const decodedTaskId = safeDecodeURIComponent(rawTaskId ?? "");
    const decodedConnectorName = safeDecodeURIComponent(rawConnectorName ?? "");
    const taskId = decodedTaskId === null ? null : taskIdSchema.safeParse(decodedTaskId);
    const connectorName = decodedConnectorName === null ? null : agentItemNameSchema.safeParse(decodedConnectorName);
    if (taskId?.success !== true || connectorName?.success !== true) {
      sendError(response, 404, "not-found", "no such task or built-in connector");
      return true;
    }

    const token = bearerToken(request.headers.authorization);
    const verified = token === null ? null : verifyMcpToken(deps.signingKey, token);
    if (verified === null) {
      sendError(response, 401, "unauthorized", "a valid task MCP token is required");
      return true;
    }
    if (verified.taskId !== taskId.data) {
      sendError(response, 403, "unauthorized", "this MCP token is for another task");
      return true;
    }

    const task = await deps.db.task.findFirst({
      where: { id: taskId.data },
      select: { id: true, organizationId: true, projectId: true, kind: true, leaseEpoch: true },
    });
    if (task === null) {
      sendError(response, 404, "not-found", "no such task");
      return true;
    }

    const lease = await deps.db.lease.findFirst({
      where: {
        taskId: task.id,
        organizationId: task.organizationId,
        epoch: verified.leaseEpoch,
        state: "active",
      },
      select: { runnerId: true },
    });
    if (lease === null || task.leaseEpoch !== verified.leaseEpoch) {
      sendError(response, 409, "stale-lease", "this task MCP token's lease has ended", { currentEpoch: task.leaseEpoch });
      return true;
    }

    const organizationId = organizationIdSchema.parse(task.organizationId);
    const projectId = projectIdSchema.parse(task.projectId);
    const runnerId = runnerIdSchema.parse(lease.runnerId);
    const minorHeader = request.headers[runnerHeaders.minor];
    const minor = minorFromHeader(typeof minorHeader === "string" ? minorHeader : undefined);
    const logger = deps.logger.child({ component: "builtin-mcp", taskId: taskId.data, projectId });

    const [latestSession, item] = await Promise.all([
      deps.db.session.findFirst({
        where: { taskId: task.id, organizationId: task.organizationId },
        orderBy: { startedAt: "desc" },
        select: { agentProfileId: true },
      }),
      deps.db.libraryItem.findFirst({
        where: { organizationId, kind: "mcp_server", name: connectorName.data, removedAt: null },
        select: {
          id: true,
          gallerySlug: true,
          projectScope: true,
          healthState: true,
          readOnly: true,
          writeEnabled: true,
          everyProfile: true,
          projects: { select: { projectId: true } },
          profiles: { select: { profileId: true } },
          currentVersion: { select: { serverEntry: true, serverInputs: true } },
        },
      }),
    ]);
    const currentVersion = item?.currentVersion ?? null;
    if (item === null || currentVersion === null) {
      sendError(response, 404, "not-found", "no such built-in connector");
      return true;
    }

    const parsedEntry = storedServerEntrySchema.safeParse(currentVersion.serverEntry);
    const builtinKind: BuiltinConnectorMcpKind | null = parsedEntry.success ? builtinKindOfRemoteUrl(parsedEntry.data.remoteUrl) : null;
    if (builtinKind === null) {
      sendError(response, 404, "not-found", "connector is not a built-in MCP server");
      return true;
    }

    const itemId = libraryItemIdSchema.parse(item.id);
    const allowedProjectIds: readonly ProjectId[] = item.projects.map((p) => projectIdSchema.parse(p.projectId));

    // ADR 0065 / F-175/c3: strictly verify project scope on every built-in MCP call.
    if (!connectorAllowedInProject({ projectScope: item.projectScope, projectIds: allowedProjectIds }, projectId)) {
      await deps.db.$transaction((tx) =>
        deps.audit.recordInTx(tx, {
          organizationId,
          projectId,
          actor: { kind: "runner", id: runnerId },
          action: connectorAuditActions.credentialsRefused,
          entity: "library-item",
          entityId: itemId,
          data: { taskId: taskId.data, projectId, leaseEpoch: verified.leaseEpoch, reason: "connector-not-allowed", surface: "builtin-mcp" },
        }),
      );
      logger.warn("builtin-mcp.refused", { itemId, reason: "connector-not-allowed" });
      sendJson(
        response,
        403,
        encodeRunnerHttpErrorForMinor({ error: { code: "connector-not-allowed", message: "this connector is not allowed on the task's project" } }, minor),
      );
      return true;
    }

    const profileId = latestSession?.agentProfileId ?? null;
    const profileAttached = profileId === null || item.everyProfile || item.profiles.some((p) => p.profileId === profileId);
    if (!profileAttached) {
      await deps.db.$transaction((tx) =>
        deps.audit.recordInTx(tx, {
          organizationId,
          projectId,
          actor: { kind: "runner", id: runnerId },
          action: connectorAuditActions.credentialsRefused,
          entity: "library-item",
          entityId: itemId,
          data: { taskId: taskId.data, projectId, leaseEpoch: verified.leaseEpoch, reason: "connector-not-attached", surface: "builtin-mcp" },
        }),
      );
      logger.warn("builtin-mcp.refused", { itemId, reason: "connector-not-attached" });
      sendJson(
        response,
        403,
        encodeRunnerHttpErrorForMinor(
          { error: { code: "connector-not-allowed", message: "this connector is not attached to the task's agent profile" } },
          minor,
        ),
      );
      return true;
    }

    const sourceRule = await sourceRuleOf(deps.db, organizationId);
    if (!isConnectorRunnable({ healthState: item.healthState }, sourceRule)) {
      logger.warn("builtin-mcp.unhealthy", { itemId, healthState: item.healthState });
      sendJson(
        response,
        503,
        encodeRunnerHttpErrorForMinor({ error: { code: "needs-reauth", message: "this connector is unavailable or requires admin review" } }, minor),
      );
      return true;
    }

    if (request.method === "DELETE") {
      response.statusCode = 204;
      response.end();
      return true;
    }
    if (request.method === "GET") {
      sendError(response, 405, "bad-request", "Streamable HTTP GET SSE is not supported on this stateless built-in endpoint");
      return true;
    }
    if (request.method !== "POST") {
      sendError(response, 405, "bad-request", "method not allowed");
      return true;
    }

    const body = await readJsonBody(request, MAX_RPC_BODY_BYTES);
    if (!body.ok) {
      sendError(response, 400, "bad-request", "invalid JSON-RPC body");
      return true;
    }
    const rpc = jsonRpcRequestSchema.safeParse(body.value);
    if (!rpc.success) {
      sendJson(response, 200, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      return true;
    }

    const mode: ConnectorExecutionMode = task.kind === "refine" ? "refine" : task.kind === "review" ? "review" : "work";
    const writeAllowed = connectorAllowsWriteTools(
      { gallerySlug: item.gallerySlug, readOnly: item.readOnly, writeEnabled: item.writeEnabled },
      mode,
    );

    const { id, method, params } = rpc.data;
    response.setHeader("mcp-protocol-version", MCP_PROTOCOL_VERSION);

    if (method === "notifications/initialized" || id === undefined) {
      response.statusCode = 202;
      response.end();
      return true;
    }

    if (method === "initialize") {
      sendJson(response, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: `ostra-builtin-${builtinKind}`, version: deps.serverVersion },
        },
      });
      return true;
    }

    if (method === "ping") {
      sendJson(response, 200, { jsonrpc: "2.0", id, result: {} });
      return true;
    }

    if (method === "tools/list") {
      const tools =
        builtinKind === "google-docs"
          ? builtinGoogleDocsToolDescriptors(writeAllowed)
          : builtinNotionRestToolDescriptors(writeAllowed);
      logger.info("builtin-mcp.tools-listed", { itemId, builtinKind, writeAllowed, toolCount: tools.length });
      sendJson(response, 200, {
        jsonrpc: "2.0",
        id,
        result: { tools },
      });
      return true;
    }

    if (method === "tools/call") {
      const callParams = toolCallParamsSchema.safeParse(params);
      if (!callParams.success) {
        sendJson(response, 200, { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid tool call params" } });
        return true;
      }
      const toolName = callParams.data.name;
      const toolArgs = callParams.data.arguments ?? {};

      let result: McpToolResult;
      switch (builtinKind) {
        case "google-docs":
          result = await executeGoogleDocsTool(deps, { organizationId, itemId, writeAllowed }, toolName, toolArgs);
          break;
        case "notion-rest": {
          const parsedInputs = storedServerInputsSchema.safeParse(currentVersion.serverInputs);
          const tokenInput = parsedInputs.success ? parsedInputs.data.variables[NOTION_REST_SECRET_VAR] : undefined;
          const tokenRef = tokenInput?.kind === "secret" ? tokenInput.ref : null;
          result = await executeNotionRestTool(deps, { organizationId, tokenRef, writeAllowed }, toolName, toolArgs);
          break;
        }
        default:
          return builtinKind satisfies never;
      }

      logger.info("builtin-mcp.tool-called", {
        itemId,
        builtinKind,
        toolName,
        isError: result.isError ?? false,
      });
      sendJson(response, 200, { jsonrpc: "2.0", id, result });
      return true;
    }

    sendJson(response, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    return true;
  };
