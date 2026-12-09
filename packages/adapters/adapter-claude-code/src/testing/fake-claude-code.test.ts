import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import type { PrepareLaunchInput } from "@ostra/adapter-sdk";
import { fakeMarker, spawnAgentProcess } from "@ostra/adapter-sdk/testing";
import { turnIdSchema } from "@ostra/protocol";
import { fixtureIds } from "@ostra/protocol/testing";
import { afterAll, describe, expect, it } from "vitest";

import { claudeCodeOnFake, installFakeClaudeCode } from "./fake-claude-code.ts";

// `FakeClaudeCode` sends the credential as Claude Code does (F-018/c8, research §8.2, the spike):
// on a key, `x-api-key`; on a member's subscription, the placeholder in `CLAUDE_CODE_OAUTH_TOKEN`
// as `Authorization: Bearer` with the OAuth beta, to `/v1/messages?beta=true`. So the key proxy's
// swap is exercised by the fake as it will be by the real one.

type Seen = { readonly method: string; readonly url: string; readonly headers: Readonly<Record<string, string | string[] | undefined>> };

const roots: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** An Anthropic endpoint that records each request's method, path and headers, and answers a message. */
const recordingEndpoint = async (): Promise<{ readonly baseUrl: string; readonly seen: Seen[] }> => {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", content: [{ type: "text", text: "Noted." }], usage: { input_tokens: 3, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the endpoint has no port");
  return { baseUrl: `http://127.0.0.1:${String(address.port)}/v1`, seen };
};

const PLACEHOLDER = "ostra-placeholder-for-this-task";

/** One model turn on the fake install, paid as `paidBy` says; what the endpoint saw. */
const modelTurn = async (paidBy: "key" | "member-subscription"): Promise<readonly Seen[]> => {
  const root = await mkdtemp(path.join(tmpdir(), "ostra-fake-claude-code-"));
  roots.push(root);
  const workspaceDir = path.join(root, "workspace");
  const agentDir = path.join(root, "agent");
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  const fake = await installFakeClaudeCode(path.join(root, "agents"));
  const endpoint = await recordingEndpoint();
  const adapter = claudeCodeOnFake(fake);
  const input: PrepareLaunchInput = {
    taskId: fixtureIds.task,
    sessionId: fixtureIds.session,
    workspaceDir,
    agentDir,
    model: { endpointModelId: "claude-sonnet-5-5", apiFormat: "anthropic-messages", baseUrl: endpoint.baseUrl, placeholderKey: PLACEHOLDER, paidBy },
    mcp: { url: "http://127.0.0.1:9/mcp" },
    instructions: null,
    extraEnv: {},
  };
  const launch = await adapter.launch(input);
  if (!launch.ok) throw new Error(launch.error.message);
  const started = await spawnAgentProcess(launch.value);
  try {
    const session = await adapter.startSession({
      taskId: input.taskId,
      sessionId: input.sessionId,
      io: started.io,
      cwd: workspaceDir,
      mcpServers: [],
      onEvents: () => undefined,
      onPermission: () => Promise.resolve({ outcome: "cancelled" }),
      onQuestion: () => Promise.resolve({ outcome: "cancelled" }),
    });
    if (!session.ok) throw new Error(session.error.message);
    const turn = await adapter.prompt(session.value, turnIdSchema.parse("fake-claude-code-turn-1"), { text: fakeMarker("model-turn"), images: [] });
    expect(turn).toEqual({ ok: true, value: { stopReason: "end_turn" } });
    await adapter.close(session.value);
  } finally {
    await started.stop();
  }
  return endpoint.seen;
};

describe("FakeClaudeCode's credential (F-018)", () => {
  it("F-018/c8: on a subscription FakeClaudeCode sends the placeholder as Authorization: Bearer with the OAuth beta, and no x-api-key", async () => {
    const seen = await modelTurn("member-subscription");
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual(["POST /v1/messages?beta=true"]);
    const headers = seen[0]?.headers ?? {};
    expect(headers["authorization"]).toBe(`Bearer ${PLACEHOLDER}`);
    expect(headers["anthropic-beta"]).toContain("oauth-2025-04-20");
    expect(headers["x-api-key"]).toBeUndefined();
  }, 60_000);

  it("F-018/c8: on a key FakeClaudeCode sends the placeholder as x-api-key, and no Authorization", async () => {
    const seen = await modelTurn("key");
    expect(seen.map((request) => `${request.method} ${request.url}`)).toEqual(["POST /v1/messages?beta=true"]);
    const headers = seen[0]?.headers ?? {};
    expect(headers["x-api-key"]).toBe(PLACEHOLDER);
    expect(headers["authorization"]).toBeUndefined();
  }, 60_000);
});
