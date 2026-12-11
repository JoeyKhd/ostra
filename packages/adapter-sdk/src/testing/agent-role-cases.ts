import type { AgentProfileRole } from "@ostra/protocol";
import { expect, it } from "vitest";

import type { AgentAdapter, AgentLaunch, PrepareLaunchInput } from "../agent/base.ts";
import type { AgentFixture } from "./agent-suite.ts";

/** What a role-isolation check reads from a prepared launch config without running the binary. */
export type AgentRoleLaunchState = {
  /** Whether workspace edits/writes are allowed (not strictly denied). */
  readonly editsAllowed: boolean;
  /** Whether each ostra team MCP tool is permitted (not strictly denied). */
  readonly tools: {
    readonly submitDraft: boolean;
    readonly submitReview: boolean;
    readonly proposeEnvironment: boolean;
  };
};

/** Launch inspector for the shared F-184/c2 role-isolation contract test. */
export type AgentRoleProbes = {
  readonly inspectLaunch: (launch: AgentLaunch, input: PrepareLaunchInput) => AgentRoleLaunchState | Promise<AgentRoleLaunchState>;
};

type Subject = () => { readonly adapter: AgentAdapter; readonly fixture: AgentFixture };

const ALL_ROLES: readonly AgentProfileRole[] = ["coding", "review", "refine"];

export const defineAgentRoleCases = (subject: Subject): void => {
  it("F-184/c2: enforces profileRole isolation across coding, review, and refine launches", async () => {
    const { adapter, fixture } = subject();
    expect(adapter.capabilities.roles.length).toBeGreaterThan(0);

    for (const role of adapter.capabilities.roles) {
      const launched = await adapter.launch({ ...fixture.launchInput, profileRole: role });
      expect(launched.ok, `${adapter.name} launch for role ${role}`).toBe(true);
    }
    for (const role of ALL_ROLES) {
      if (!adapter.capabilities.roles.includes(role)) {
        const refused = await adapter.launch({ ...fixture.launchInput, profileRole: role });
        expect(refused).toMatchObject({ ok: false, error: { code: "unsupported" } });
      }
    }

    const rolesProbe = fixture.roles;
    if (rolesProbe === undefined) {
      return;
    }

    const baseInput: PrepareLaunchInput = {
      taskId: fixture.launchInput.taskId,
      sessionId: fixture.launchInput.sessionId,
      workspaceDir: fixture.launchInput.workspaceDir,
      agentDir: fixture.launchInput.agentDir,
      model: fixture.launchInput.model,
      mcp: fixture.launchInput.mcp,
      instructions: fixture.launchInput.instructions,
      extraEnv: fixture.launchInput.extraEnv,
      ...(fixture.launchInput.options === undefined ? {} : { options: fixture.launchInput.options }),
      ...(fixture.launchInput.approvalRules === undefined ? {} : { approvalRules: fixture.launchInput.approvalRules }),
      ...(fixture.launchInput.taskRules === undefined ? {} : { taskRules: fixture.launchInput.taskRules }),
      ...(fixture.launchInput.mcpServers === undefined ? {} : { mcpServers: fixture.launchInput.mcpServers }),
    };
    const inspect = async (override: Partial<PrepareLaunchInput>): Promise<AgentRoleLaunchState> => {
      const input: PrepareLaunchInput = { ...baseInput, ...override };
      const launched = await adapter.launch(input);
      if (!launched.ok) {
        throw new Error(`launch failed for role check: ${launched.error.message}`);
      }
      return rolesProbe.inspectLaunch(launched.value, input);
    };

    // Review role: edits denied even with allowPrototyping, tools default to review+memory, and draft/environment denied.
    expect(await inspect({ kind: "review", profileRole: "review", allowPrototyping: true })).toEqual({
      editsAllowed: false,
      tools: { submitDraft: false, submitReview: true, proposeEnvironment: false },
    });
    expect(await inspect({ kind: "code", profileRole: "review", allowPrototyping: true, tools: ["review", "memory", "draft", "environment"] })).toEqual({
      editsAllowed: false,
      tools: { submitDraft: false, submitReview: true, proposeEnvironment: false },
    });
    expect(await inspect({ kind: "review" })).toEqual({
      editsAllowed: false,
      tools: { submitDraft: false, submitReview: true, proposeEnvironment: false },
    });

    // Coding role: edits allowed per approval rules; submit_review and submit_draft strictly denied.
    const codingDefault = await inspect({ kind: "code", profileRole: "coding" });
    expect(codingDefault.editsAllowed).toBe(true);
    expect(codingDefault.tools.submitDraft).toBe(false);
    expect(codingDefault.tools.submitReview).toBe(false);
    expect(await inspect({ kind: "code", profileRole: "coding", tools: ["pr-text", "memory", "review", "draft"] })).toEqual({
      editsAllowed: true,
      tools: { submitDraft: false, submitReview: false, proposeEnvironment: false },
    });

    // Refine role: edits allowed only when allowPrototyping === true; submit_review strictly denied.
    expect(await inspect({ kind: "refine", profileRole: "refine", allowPrototyping: false, tools: ["memory", "draft", "review"] })).toEqual({
      editsAllowed: false,
      tools: { submitDraft: true, submitReview: false, proposeEnvironment: false },
    });
    expect(await inspect({ kind: "refine", profileRole: "refine", allowPrototyping: true, tools: ["memory", "draft", "review"] })).toEqual({
      editsAllowed: true,
      tools: { submitDraft: true, submitReview: false, proposeEnvironment: false },
    });
  });
};
