import { checkParity, parityTable } from "@ostra/adapter-sdk/testing";
import { describe, expect, it } from "vitest";

import { claudeCodeCapabilities, claudeCodeCases } from "./capabilities.ts";
import { ClaudeCodeAdapter } from "./claude-code-adapter.ts";

// Adapter parity for Claude Code (F-018/c2, spec section 7): its entry in the table names, for
// every feature that touches agents, the case that proves it on Claude Code, and every capability
// it declares, or reads at its safe value, has a case that runs that way on it.

describe("adapter parity, Claude Code", () => {
  it("F-018/c2: Claude Code has an entry for every row, naming cases that exist and run the way it declares each capability", async () => {
    const adapter = new ClaudeCodeAdapter({ managedPolicy: null });
    expect(adapter.name).toBe("claude-code");
    expect(await checkParity([adapter])).toEqual([]);
  });

  it("F-018/c2: until a case passes on the real Claude Code, its capability reads the safe value", () => {
    const safe = claudeCodeCapabilities(new Set());
    expect(safe).toMatchObject({
      nativePlan: false,
      rejectAndContinue: false,
      sessionArchive: false,
      permissionRules: "runner-only",
      skills: false,
      reasoningEffort: "none",
      subagents: "none",
      promptImages: false,
      questionFreeText: false,
      // Never gated: what the launch itself gives it.
      steerMidTurn: true,
      sessionLoad: true,
      elicitationForm: true,
      modelBaseUrlAndPlaceholderKey: true,
      planMode: "session-mode",
      mcp: { http: true, stdio: true },
      projectConfigOverride: false,
      memory: "mcp",
      memberSubscription: true,
    });
    const proved = claudeCodeCapabilities(new Set(claudeCodeCases));
    expect(proved).toMatchObject({
      nativePlan: true,
      rejectAndContinue: true,
      sessionArchive: true,
      permissionRules: "native",
      skills: true,
      reasoningEffort: "session-option",
      subagents: "inline",
      promptImages: true,
      questionFreeText: true,
    });
  });

  it("F-018/c2: Claude Code's check fails when a row is deleted from its entry", async () => {
    const adapter = new ClaudeCodeAdapter({ managedPolicy: null });
    const rest = Object.fromEntries(Object.entries(parityTable["claude-code"] ?? {}).filter(([feature]) => feature !== "F-018 A member's subscription"));
    expect(await checkParity([adapter], { "claude-code": rest })).toEqual([
      "claude-code: no entry for F-018 A member's subscription",
      "claude-code: declares memberSubscription on, and no case among its entries runs that way",
    ]);
  });
});
