import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { sessionIdSchema, taskIdSchema } from "@ostra/protocol";
import type { ApiFormat, EffortLevel } from "@ostra/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { ok } from "../common/result.ts";
import type { AdapterResult, HealthReport } from "../common/result.ts";
import { FakeAgentAdapter } from "../testing/fake-acp-agent/fake-agent-adapter.ts";
import { AgentAdapter, acceptsModel, noAgentOptions } from "./base.ts";
import type { AgentLaunch, AgentRequirements, DriverPort, MappedUpdate, PrepareLaunchInput } from "./base.ts";
import type { AgentCapabilities } from "./capabilities.ts";

// Milestone 12 (F-018): what `launch` checks before an adapter prepares anything: who pays, the
// model's format, and the profile's options.

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const input = async (apiFormat: ApiFormat, extra: Partial<PrepareLaunchInput> & { readonly paidBy?: "key" | "member-subscription" } = {}): Promise<PrepareLaunchInput> => {
  const agentDir = await mkdtemp(path.join(tmpdir(), "ostra-launch-"));
  roots.push(agentDir);
  const { paidBy, ...rest } = extra;
  return {
    taskId: taskIdSchema.parse("task-1"),
    sessionId: sessionIdSchema.parse("session-1"),
    workspaceDir: process.cwd(),
    agentDir,
    model: { endpointModelId: "m", apiFormat, baseUrl: "http://127.0.0.1:9/v1", placeholderKey: "ostra-placeholder", ...(paidBy === undefined ? {} : { paidBy }) },
    mcp: { url: "http://127.0.0.1:9/mcp" },
    instructions: null,
    extraEnv: {},
    ...rest,
  };
};

const capabilities: AgentCapabilities = {
  steerMidTurn: false,
  sessionLoad: true,
  nativePlan: false,
  rejectAndContinue: false,
  elicitationForm: false,
  modelBaseUrlAndPlaceholderKey: true,
  sessionArchive: false,
  permissionRules: "runner-only",
  planMode: "none",
  skills: false,
  mcp: { http: true, stdio: false },
  projectConfigOverride: false,
  memory: "index-only",
  reasoningEffort: "none",
  subagents: "none",
  promptImages: false,
  questionFreeText: false,
  memberSubscription: true,
  roles: ["coding", "review", "refine"],
};

const unusedDriver: DriverPort = {
  connect: () => Promise.resolve({ ok: false, error: { code: "unavailable", message: "no agent here" } }),
  mapUpdate: () => [],
};

/** An agent with options of its own, which records what it was asked to prepare. */
class OptionsAgent extends AgentAdapter {
  readonly name = "options-agent";
  readonly capabilities = capabilities;
  override readonly optionsSchema = z.strictObject({ stripExperimentalBetas: z.boolean().default(false) });
  override readonly requires: AgentRequirements = { apiFormats: ["anthropic-messages"] };
  readonly prepared: PrepareLaunchInput[] = [];
  constructor() {
    super(unusedDriver);
  }
  health(): Promise<HealthReport> {
    return Promise.resolve({ status: "ok" });
  }
  effortLevels(): readonly EffortLevel[] {
    return ["default"];
  }
  prepareLaunch(launch: PrepareLaunchInput): Promise<AdapterResult<AgentLaunch>> {
    this.prepared.push(launch);
    return Promise.resolve(ok({ command: "x", args: [], env: {}, cwd: ".", files: [] }));
  }
  protected mapUpdate(): MappedUpdate {
    return { handled: false };
  }
}

describe("an agent's launch (F-018)", () => {
  it("F-018/c5: an agent that speaks only Anthropic's format takes only that format's models, and refuses another at launch", async () => {
    const anthropicOnly = new FakeAgentAdapter("rich", undefined, undefined, "mcp", "none", { anthropicOnly: true });
    expect(acceptsModel(anthropicOnly, "anthropic-messages")).toBe(true);
    expect(acceptsModel(anthropicOnly, "openai-compatible")).toBe(false);
    expect((await anthropicOnly.launch(await input("anthropic-messages"))).ok).toBe(true);
    const refused = await anthropicOnly.launch(await input("openai-compatible"));
    expect(refused).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(refused.ok ? "" : refused.error.message).toContain("openai-compatible");
    // OpenCode's shape takes either.
    const either = new FakeAgentAdapter("rich");
    expect([acceptsModel(either, "anthropic-messages"), acceptsModel(either, "openai-compatible")]).toEqual([true, true]);
  });

  it("F-018/c5: a launch paid by a member's subscription is refused, before the adapter prepares anything, on an agent without memberSubscription", async () => {
    const keyOnly = new FakeAgentAdapter("rich");
    expect(keyOnly.capabilities.memberSubscription).toBe(false);
    expect(await keyOnly.launch(await input("anthropic-messages", { paidBy: "member-subscription" }))).toMatchObject({ ok: false, error: { code: "unsupported" } });
    expect((await keyOnly.launch(await input("anthropic-messages", { paidBy: "key" }))).ok).toBe(true);
    const agent = new OptionsAgent();
    expect((await agent.launch(await input("anthropic-messages", { paidBy: "member-subscription" }))).ok).toBe(true);
    expect(agent.prepared.map((launch) => launch.model.paidBy)).toEqual(["member-subscription"]);
  });

  it("F-018/c5: a profile's options are the adapter's to check: what it takes reaches prepareLaunch parsed, anything else is refused before it", async () => {
    const agent = new OptionsAgent();
    expect((await agent.launch(await input("anthropic-messages"))).ok).toBe(true);
    expect((await agent.launch(await input("anthropic-messages", { options: { stripExperimentalBetas: true } }))).ok).toBe(true);
    for (const options of [{ stripExperimentalBetas: "yes" }, { stripExperimentalBetas: true, env: { ANTHROPIC_API_KEY: "x" } }]) {
      expect(await agent.launch(await input("anthropic-messages", { options })), JSON.stringify(options)).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    }
    expect(agent.prepared.map((launch) => launch.options)).toEqual([{ stripExperimentalBetas: false }, { stripExperimentalBetas: true }]);
    // An agent with no options takes none.
    expect(noAgentOptions.safeParse({}).success).toBe(true);
    expect(await new FakeAgentAdapter("rich").launch(await input("openai-compatible", { options: { anything: 1 } }))).toMatchObject({ ok: false, error: { code: "invalid-input" } });
  });

  it("F-184/c2: refuses a launch whose profileRole is not declared in capabilities.roles", async () => {
    class CodingOnlyAgent extends OptionsAgent {
      override readonly capabilities: AgentCapabilities = { ...capabilities, roles: ["coding"] };
    }
    const agent = new CodingOnlyAgent();
    expect((await agent.launch({ ...(await input("anthropic-messages")), profileRole: "coding" })).ok).toBe(true);
    expect(await agent.launch({ ...(await input("anthropic-messages")), profileRole: "review" })).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });
});
