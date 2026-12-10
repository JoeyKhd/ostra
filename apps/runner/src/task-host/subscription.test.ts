import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { claudeCodeOnFake, installFakeClaudeCode } from "@ostra/adapter-claude-code/testing";
import type { FakeClaudeCode } from "@ostra/adapter-claude-code/testing";
import { fakeMarker } from "@ostra/adapter-sdk/testing";
import { claudeSubscriptionIdSchema, taskCredentialsSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, TaskCredentials, TaskSpec } from "@ostra/protocol";
import { taskSpecSubscriptionFixture } from "@ostra/protocol/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startFakeAnthropic } from "../testing/fake-anthropic.ts";
import type { FakeAnthropic, UnifiedHeaders } from "../testing/fake-anthropic.ts";
import { harnessAgents, startHarness, startShared } from "../testing/task-host-harness.ts";
import type { Harness, Shared } from "../testing/task-host-harness.ts";
import { createAgentRegistry } from "./agents.ts";

// Milestone 12's ticket 07 at the task host: a Claude Code task paid by a member's subscription, on
// the fake Claude Code and the fake Anthropic API, through the real key proxy and the `host`
// executor. A turn at its subscription's limit ends `turn.limited`; `credentials.changed` moves the
// session to another subscription's token before its next turn; a refused token is reported, never
// a crash; and neither token's value is in any log line, event, launch or file.

const WORK_TOKEN = "sk-ant-oat01-work-token-for-the-runner-subscription-test";
const PERSONAL_TOKEN = "sk-ant-oat01-personal-token-for-the-runner-subscription-test";
const work = claudeSubscriptionIdSchema.parse("0196f1a0-0000-7000-8000-0000000000b1");
const personal = claudeSubscriptionIdSchema.parse("0196f1a0-0000-7000-8000-0000000000b2");

let shared: Shared;
let fake: FakeClaudeCode;
let api: FakeAnthropic | undefined;
let harness: Harness | undefined;

beforeAll(async () => {
  shared = await startShared("subscription");
  fake = await installFakeClaudeCode(path.join(shared.root, "agents"));
}, 60_000);

afterAll(async () => {
  await shared.close();
}, 60_000);

afterEach(async () => {
  await harness?.close();
  await api?.close();
  harness = undefined;
  api = undefined;
}, 60_000);

const start = async (): Promise<{ readonly h: Harness; readonly anthropic: FakeAnthropic }> => {
  const anthropic = await startFakeAnthropic({ tokens: { work: WORK_TOKEN, personal: PERSONAL_TOKEN } });
  api = anthropic;
  const h = await startHarness(shared, {
    agents: createAgentRegistry({ ...harnessAgents, "claude-code": (driver) => claudeCodeOnFake(fake, { driver }) }),
  });
  harness = h;
  return { h, anthropic };
};

/** The credentials core sends for the session's subscription in use: Anthropic's API, the bearer scheme, one token. */
const subscriptionCredentials = (h: Harness, spec: TaskSpec, baseUrl: string, token: string, subscriptionId: ClaudeSubscriptionId): TaskCredentials => {
  const held = h.server.tasks.get(spec.taskId);
  if (held === undefined) {
    throw new Error("the task isn't on the fake server");
  }
  return taskCredentialsSchema.parse({ ...held.credentials, model: { baseUrl, apiFormat: "anthropic-messages", authScheme: "bearer", token, subscriptionId } });
};

/** A Claude Code task paid by the member's Work subscription, spanning turns. */
const subscriptionTask = (h: Harness, anthropic: FakeAnthropic, prompt: string): TaskSpec => {
  const { spec } = h.taskFor(prompt, { agent: taskSpecSubscriptionFixture.agent });
  h.server.tasks.set(spec.taskId, { spec, credentials: subscriptionCredentials(h, spec, anthropic.baseUrl, WORK_TOKEN, work) });
  return spec;
};

/** Every file under `dir` whose bytes hold `value`. */
const filesHolding = async (dir: string, value: string): Promise<readonly string[]> => {
  const found: string[] = [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name);
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      if (bytes.includes(value)) {
        found.push(file);
      }
    }
  }
  return found;
};

const figures = (fiveHour: string, sevenDay: string): UnifiedHeaders => ({
  status: "allowed",
  "5h-utilization": fiveHour,
  "5h-reset": "1900000000",
  "7d-utilization": sevenDay,
  "7d-reset": "1900400000",
  "overage-status": "rejected",
});

describe("F-018: a subscription session at the task host", () => {
  it("F-018/c12: a 429 at the 5-hour limit ends the turn with turn.limited carrying the subscriptionId, the window and the reset from -reset, never turn.failed or a crash, and sends no provider.rate_limited", async () => {
    const { h, anthropic } = await start();
    const spec = subscriptionTask(h, anthropic, fakeMarker("model-limit"));
    anthropic.script({ kind: "limit", window: "five_hour", resetSeconds: 1_900_000_000 });
    h.dispatch(spec);
    await h.waitForKind(spec, "session.saved");

    const [started] = h.ofKind(spec, "turn.started");
    expect(h.ofKind(spec, "turn.limited")).toEqual([{ kind: "turn.limited", turnId: started?.turnId, subscriptionId: work, window: "five_hour", resetAt: 1_900_000_000_000 }]);
    for (const kind of ["turn.failed", "turn.ended", "session.crashed", "session.ended", "provider.rate_limited"] as const) {
      expect(h.kinds(spec)).not.toContain(kind);
    }
    // The figures the 429 carried, for that subscription.
    expect(h.ofKind(spec, "subscription.usage").at(-1)).toMatchObject({ subscriptionId: work, status: "rejected", fiveHour: { used: 1, resetAt: 1_900_000_000_000 } });
    // The session waits for core's next turn: its run is still here.
    expect(h.host.running()).toHaveLength(1);
  }, 120_000);

  it("F-018/c8: after credentials.changed the next request carries the other subscription's token, the old one in no later request and the placeholder nowhere; neither token's value is in a log line, event, launch or file", async () => {
    const { h, anthropic } = await start();
    const spec = subscriptionTask(h, anthropic, fakeMarker("model-calls", "1"));
    // F-018/c11: each subscription's figures, once per change.
    anthropic.script(
      { kind: "ok", unified: figures("0.42", "0.18") },
      { kind: "ok", unified: figures("0.42", "0.18") },
      { kind: "ok", unified: figures("0.07", "0.30") },
      { kind: "ok", unified: figures("0.07", "0.30") },
    );
    h.dispatch(spec);
    await h.waitForKind(spec, "session.saved");

    h.server.tasks.set(spec.taskId, { spec, credentials: subscriptionCredentials(h, spec, anthropic.baseUrl, PERSONAL_TOKEN, personal) });
    const changed = h.command("credentials.changed", { taskId: spec.taskId });
    expect(await h.waitForAck(changed)).toMatchObject({ result: "done" });
    h.steer(spec, fakeMarker("model-calls", "1"));
    await h.waitForKind(spec, "session.saved", 2);

    const requests = anthropic.requests();
    // Each turn's title call and its one call: the first turn's on Work, the next on Personal.
    expect(requests.map((request) => request.credential)).toEqual([
      { header: "authorization", marker: "work" },
      { header: "authorization", marker: "work" },
      { header: "authorization", marker: "personal" },
      { header: "authorization", marker: "personal" },
    ]);
    for (const request of requests) {
      expect(`${request.method} ${request.path}${request.query}`).toBe("POST /v1/messages?beta=true");
      expect(request.anthropicBeta).toContain("oauth-2025-04-20");
      expect(request.headerNames).not.toContain("x-api-key");
    }
    expect(h.ofKind(spec, "subscription.usage")).toEqual([
      {
        kind: "subscription.usage",
        subscriptionId: work,
        fiveHour: { used: 0.42, resetAt: 1_900_000_000_000 },
        sevenDay: { used: 0.18, resetAt: 1_900_400_000_000 },
        status: "allowed",
        overageInUse: false,
      },
      {
        kind: "subscription.usage",
        subscriptionId: personal,
        fiveHour: { used: 0.07, resetAt: 1_900_000_000_000 },
        sevenDay: { used: 0.3, resetAt: 1_900_400_000_000 },
        status: "allowed",
        overageInUse: false,
      },
    ]);

    // The agent was given the placeholder, in the variable Claude Code reads a subscription's token from.
    const [launch] = h.launches;
    expect(launch?.env["CLAUDE_CODE_OAUTH_TOKEN"]).toMatch(/^ostra-fake-/);
    expect(launch?.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    for (const token of [WORK_TOKEN, PERSONAL_TOKEN]) {
      expect(JSON.stringify(h.logs)).not.toContain(token);
      expect(JSON.stringify(h.eventsOf(spec))).not.toContain(token);
      expect(JSON.stringify(h.launches)).not.toContain(token);
      expect(await filesHolding(h.dataDir, token)).toEqual([]);
    }
  }, 120_000);

  it("F-018: a 401 on a subscription ends the turn with subscription.refused, never a crash, and the session waits for core", async () => {
    const { h, anthropic } = await start();
    const spec = subscriptionTask(h, anthropic, fakeMarker("model-limit"));
    anthropic.script({ kind: "refused", status: 401 });
    h.dispatch(spec);
    await h.waitForKind(spec, "session.saved");

    expect(h.ofKind(spec, "subscription.refused")).toEqual([{ kind: "subscription.refused", subscriptionId: work, status: 401 }]);
    for (const kind of ["session.crashed", "session.ended", "turn.limited"] as const) {
      expect(h.kinds(spec)).not.toContain(kind);
    }
    expect(h.host.running()).toHaveLength(1);
  }, 120_000);

  it("rejects credentials.changed for a task with no session here", async () => {
    const { h, anthropic } = await start();
    const spec = subscriptionTask(h, anthropic, fakeMarker("say"));
    const changed = h.command("credentials.changed", { taskId: spec.taskId });
    expect(await h.waitForAck(changed)).toMatchObject({ result: "rejected", reason: "unknown-task" });
  }, 60_000);
});
