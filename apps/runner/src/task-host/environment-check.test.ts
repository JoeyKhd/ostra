import { leaseEpochSchema, taskCredentialsSchema, taskIdSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";
import { createBulkClient, holdsToken } from "../server/bulk.ts";
import { checkLaunchEnvironment, checkLaunchFiles, ownTokenValues } from "./environment-check.ts";

// Ticket 29 (ADR 0030): an MCP server's headers are credentials like the others. The agent's
// environment and the files its launch writes hold none of them, or the agent doesn't start.

const credentials = taskCredentialsSchema.parse({
  taskId: "0196f1a0-m3-env-check",
  leaseEpoch: 1,
  model: { baseUrl: "https://models.example.test", apiFormat: "anthropic-messages", authScheme: "x-api-key", token: "model-token-1234567890" },
  repos: [],
  secrets: [],
  mcpToken: "runner-mcp-token-1234567890",
  mcpServers: [{ name: "docs", url: "https://mcp.example.test/mcp", headers: { authorization: "Bearer docs-header-token-abcdef" } }],
});

describe("the launch's credential check (F-021)", () => {
  it("F-021/c4: an MCP server's header in the agent's environment or in a file its launch writes refuses the launch", () => {
    expect(checkLaunchEnvironment({ DOCS: "Bearer docs-header-token-abcdef" }, credentials)).toEqual({ ok: false, variable: "DOCS", holds: "an MCP server's header" });
    expect(checkLaunchFiles([{ path: "/agent/config.json", content: '{"headers":{"authorization":"Bearer docs-header-token-abcdef"}}' }], credentials)).toEqual({
      ok: false,
      variable: "/agent/config.json",
      holds: "an MCP server's header",
    });
    expect(checkLaunchFiles([{ path: "/agent/config.json", content: '{"model":"model-token-1234567890"}' }], credentials)).toMatchObject({ ok: false, holds: "the model provider's token" });
    expect(checkLaunchFiles([{ path: "/agent/config.json", content: '{"url":"http://127.0.0.1:4000/abc/mcp/docs"}' }], credentials)).toEqual({ ok: true });
    expect(checkLaunchEnvironment({ PROXY: "http://127.0.0.1:4000/abc/mcp/docs" }, credentials)).toEqual({ ok: true });
  });
});

describe("the box's own token (security review 2026-12-09, F7)", () => {
  const taskToken = "ostra-task-token-0123456789abcdef";

  it("F-015/c4: the box's task token in the agent's environment or in a file its launch writes refuses the launch", () => {
    const own = ownTokenValues(taskToken);
    expect(checkLaunchEnvironment({ LEAKED: `Bearer ${taskToken}` }, credentials, own)).toEqual({ ok: false, variable: "LEAKED", holds: "the task's own token for the server" });
    expect(checkLaunchFiles([{ path: "/agent/config.json", content: JSON.stringify({ token: taskToken }) }], credentials, own)).toMatchObject({ ok: false, variable: "/agent/config.json" });
    expect(checkLaunchEnvironment({ PROXY: "http://127.0.0.1:4000/abc/mcp/docs" }, credentials, own)).toEqual({ ok: true });
    // A link without a token searches for nothing more.
    expect(ownTokenValues(null)).toEqual([]);
  });

  it("F-015/c4: a blob that holds the token it goes up with is caught, as UTF-8 or UTF-16 text, wherever in it", () => {
    expect(holdsToken(Buffer.from(`the app's log\n${taskToken}\nmore`), taskToken)).toBe(true);
    expect(holdsToken(Buffer.from(`x${taskToken}`, "utf16le"), taskToken)).toBe(true);
    expect(holdsToken(Buffer.from("the app's own output, nothing else"), taskToken)).toBe(false);
    // A token too short to search for is never matched by chance.
    expect(holdsToken(Buffer.from("abc"), "abc")).toBe(false);
  });

  it("F-015/c4: the bulk client refuses such a blob before anything goes to the server", async () => {
    let sent = 0;
    // Nothing listens on port 9: a request would end `unavailable`, never `refused`.
    const bulk = createBulkClient({
      serverUrl: "http://127.0.0.1:9",
      bearer: () => {
        sent += 1;
        return Promise.resolve({ ok: true, token: taskToken });
      },
      attempts: 1,
    });
    const uploaded = await bulk.upload({
      taskId: taskIdSchema.parse("0196f1a0-m3-env-check"),
      leaseEpoch: leaseEpochSchema.parse(1),
      purpose: "app-log",
      contentType: "text/plain",
      bytes: Buffer.from(`listening\n${taskToken}\n`),
    });
    expect(uploaded).toEqual({ ok: false, failure: { kind: "refused", message: "the blob holds this link's own token: refused" } });
    expect(sent).toBe(1);
  });
});
