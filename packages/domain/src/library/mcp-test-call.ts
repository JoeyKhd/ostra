import { z } from "zod";

import { discoverProtectedResourceMetadata } from "../connectors/mcp-oauth.ts";
import { mcpToolDescriptorSchema } from "../connectors/tool-hash.ts";
import type { McpToolDescriptor } from "../connectors/tool-hash.ts";
import { callOut } from "./outbound.ts";
import type { OutboundAnswer, OutboundDeps } from "./outbound.ts";

// F-145 (ADR 0069, Q321, ticket 27) & F-174/c1 (ADR 0079, milestone 16 ticket 06): the test call
// to an MCP server's remote, from core: over streamable HTTP, `initialize` (which a server on the
// 2026-07-28 revision may refuse, and then isn't needed), `notifications/initialized`, then
// `tools/list`, with the item's headers, under one 10 s deadline. A 401 whose `WWW-Authenticate`
// names resource metadata (or whose RFC 9728 well-known PRM exists) is an OAuth challenge; for
// unauthenticated probes (`Authorization` absent), RFC 9728 `/.well-known/oauth-protected-resource`
// is ALSO checked even when `tools/list` returns HTTP 200 (Google `*mcp.googleapis.com`, gallery §1).
// An answer may be JSON or a server-sent stream. The tools' names and descriptors are the server's
// text: kept as data, never logged, and so is everything else it answers.

/** The whole test call's deadline. */
export const MCP_TEST_DEADLINE_MS = 10_000;
/** The protocol revision ostra asks for, which a server may lower. */
const PROTOCOL_VERSION = "2025-06-18";
const ANSWER_MAX_BYTES = 4 * 1024 * 1024;
const PAGES_MAX = 10;
const TOOLS_MAX = 500;
const TOOL_NAME = /^[A-Za-z0-9_./-]{1,128}$/;

export type McpToolsList =
  | { readonly kind: "tools"; readonly names: readonly string[]; readonly tools: readonly McpToolDescriptor[] }
  /** The server asked for an OAuth sign-in (401 resource_metadata or RFC 9728 PRM detected). */
  | { readonly kind: "oauth" }
  /** The server refused the headers (a 401 or 403 with no OAuth challenge). */
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "unavailable"; readonly reason: "unreachable" | "timeout" | "status"; readonly status: number | null }
  | { readonly kind: "invalid" };

const rpcResponseSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).nullish(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }).optional(),
});

const initializeResultSchema = z.looseObject({ protocolVersion: z.string().min(1).max(64).optional() });

const toolsResultSchema = z.looseObject({
  tools: z.array(mcpToolDescriptorSchema),
  nextCursor: z.string().max(4096).nullish(),
});

const decoder = new TextDecoder();

/** Every message a server-sent stream's text holds so far, from its complete events. */
const streamMessages = (text: string): unknown[] => {
  const messages: unknown[] = [];
  const events = text.split(/\r?\n\r?\n/);
  // The last part has no blank line after it yet: it may be cut.
  for (const event of events.slice(0, -1)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data === "") continue;
    try {
      const parsed: unknown = JSON.parse(data);
      messages.push(parsed);
    } catch {
      // Not JSON: a keep-alive or a comment.
    }
  }
  return messages;
};

const isStream = (headers: Headers): boolean => (headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream");

/** The JSON-RPC response with this ID in an answer, JSON or a stream. */
const responseIn = (answer: OutboundAnswer, id: number): z.infer<typeof rpcResponseSchema> | null => {
  const text = decoder.decode(answer.bytes);
  let messages: unknown[];
  if (isStream(answer.headers)) {
    messages = streamMessages(`${text}\n\n`);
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

/** Whether a stream's text so far holds the response with this ID, so the call stops reading it. */
const holds = (id: number) => (bytes: Uint8Array): boolean =>
  streamMessages(decoder.decode(bytes)).some((message) => {
    const parsed = rpcResponseSchema.safeParse(message);
    return parsed.success && parsed.data.id === id;
  });

const challengeOf = (answer: OutboundAnswer): boolean => answer.status === 401 && /resource_metadata\s*=/i.test(answer.headers.get("www-authenticate") ?? "");

const hasAuthorizationHeader = (headers: Readonly<Record<string, string>>): boolean =>
  Object.keys(headers).some((name) => name.toLowerCase() === "authorization");

/** Lists a remote's tools with its headers. `headers` are the admin's: the server's credentials, never logged. */
export const listMcpTools = async (deps: OutboundDeps, url: string, headers: Readonly<Record<string, string>>, deadlineMs: number = MCP_TEST_DEADLINE_MS): Promise<McpToolsList> => {
  const signal = AbortSignal.timeout(deadlineMs);
  const authenticated = hasAuthorizationHeader(headers);
  const session: Record<string, string> = {};
  const post = async (message: Readonly<Record<string, unknown>>, id: number | null): Promise<{ readonly ok: true; readonly answer: OutboundAnswer } | { readonly ok: false; readonly result: McpToolsList }> => {
    const methodHeader = typeof message["method"] === "string" ? { "mcp-method": message["method"] } : {};
    const called = await callOut(deps, url, {
      method: "POST",
      headers: { ...headers, ...session, ...methodHeader, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), ...message }),
      maxBytes: ANSWER_MAX_BYTES,
      signal,
      followRedirects: false,
      ...(id === null ? {} : { until: holds(id) }),
    });
    if (!called.ok) {
      return {
        ok: false,
        result: called.failure.kind === "too-large" ? { kind: "invalid" } : { kind: "unavailable", reason: called.failure.reason === "timeout" ? "timeout" : "unreachable", status: null },
      };
    }
    const answer = called.answer;
    if (challengeOf(answer)) {
      return { ok: false, result: { kind: "oauth" } };
    }
    if (answer.status === 401) {
      // RFC 9728: even when a 401 omits `resource_metadata`, probe well-known PRM before calling it refused.
      const prm = await discoverProtectedResourceMetadata(deps, url, { wwwAuthenticate: answer.headers.get("www-authenticate"), deadlineMs });
      if (prm.ok) {
        return { ok: false, result: { kind: "oauth" } };
      }
      return { ok: false, result: { kind: "refused", status: answer.status } };
    }
    if (answer.status === 403) {
      return { ok: false, result: { kind: "refused", status: answer.status } };
    }
    return { ok: true, answer };
  };

  // `initialize`: a server that doesn't take it (the 2026-07-28 revision dropped it) answers an error, and the list goes on without it.
  const initialized = await post({ method: "initialize", params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "ostra", version: deps.serverVersion } } }, 1);
  if (!initialized.ok) {
    return initialized.result;
  }
  const initAnswer = initialized.answer;
  const initResponse = initAnswer.status >= 200 && initAnswer.status < 300 ? responseIn(initAnswer, 1) : null;
  if (initResponse?.result !== undefined && initResponse.error === undefined) {
    const sessionId = initAnswer.headers.get("mcp-session-id");
    if (sessionId !== null && /^[!-~]{1,256}$/.test(sessionId)) {
      session["mcp-session-id"] = sessionId;
    }
    const result = initializeResultSchema.safeParse(initResponse.result);
    session["mcp-protocol-version"] = result.success && result.data.protocolVersion !== undefined && /^[\w.-]+$/.test(result.data.protocolVersion) ? result.data.protocolVersion : PROTOCOL_VERSION;
    const notified = await post({ method: "notifications/initialized" }, null);
    if (!notified.ok) {
      return notified.result;
    }
  }

  const names: string[] = [];
  const tools: McpToolDescriptor[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MAX; page += 1) {
    const id = 2 + page;
    const listed = await post({ method: "tools/list", ...(cursor === null ? {} : { params: { cursor } }) }, id);
    if (!listed.ok) {
      return listed.result;
    }
    if (listed.answer.status < 200 || listed.answer.status >= 300) {
      return { kind: "unavailable", reason: "status", status: listed.answer.status };
    }
    const response = responseIn(listed.answer, id);
    const parsed = toolsResultSchema.safeParse(response?.result);
    if (!parsed.success) {
      return { kind: "invalid" };
    }
    for (const tool of parsed.data.tools) {
      if (TOOL_NAME.test(tool.name) && !names.includes(tool.name) && names.length < TOOLS_MAX) {
        names.push(tool.name);
        tools.push({
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
        });
      }
    }
    cursor = parsed.data.nextCursor ?? null;
    if (cursor === null) {
      break;
    }
  }

  // F-174/c1 & F-177/c5 (gallery §1): servers like Google `*mcp.googleapis.com` answer HTTP 200 on
  // unauthenticated `tools/list` yet require OAuth for `tools/call`. Always probe RFC 9728 PRM on
  // unauthenticated calls before treating HTTP 200 as open.
  if (!authenticated) {
    const prm = await discoverProtectedResourceMetadata(deps, url, { deadlineMs });
    if (prm.ok) {
      return { kind: "oauth" };
    }
  }

  return { kind: "tools", names, tools };
};
