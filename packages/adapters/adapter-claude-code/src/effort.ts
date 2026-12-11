import { orderedEffortLevels } from "@ostra/adapter-sdk";
import type { EffortModel } from "@ostra/adapter-sdk";
import type { EffortLevel, ReasoningControls } from "@ostra/protocol";

import { CLAUDE_CODE_CAPABILITIES } from "./capabilities.ts";

const BASE_CAPABILITIES = ["interleaved_thinking", "mid_conversation_system", "temperature"] as const;
const THINKING_CAPABILITIES = ["thinking", "adaptive_thinking"] as const;
const EFFORT_VALUES = ["low", "medium", "high", "xhigh", "max"] as const;

/** Whether a model's controls give Claude Code any selectable effort level. */
const hasEffortControl = (reasoning: ReasoningControls): reasoning is Extract<ReasoningControls, { readonly supported: true }> =>
  reasoning.supported &&
  ((reasoning.effort?.some((level) => EFFORT_VALUES.some((candidate) => candidate === level)) ?? false) ||
    reasoning.toggle === true ||
    reasoning.budget !== undefined);

/**
 * The capability list for `ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES` on a key-paid
 * launch whose `reasoning` was supplied, so Claude Code 2.1.337's `thought_level` option
 * advertises the model's own controls (`effort`, `xhigh_effort`, `max_effort`).
 */
export const claudeCodeModelCapabilities = (reasoning: ReasoningControls): readonly string[] => {
  if (!hasEffortControl(reasoning)) {
    return [...BASE_CAPABILITIES];
  }
  const xhigh = reasoning.effort?.includes("xhigh") === true;
  const max = reasoning.effort?.includes("max") === true || reasoning.budget !== undefined;
  return [
    ...THINKING_CAPABILITIES,
    ...BASE_CAPABILITIES,
    "effort",
    ...(xhigh ? ["xhigh_effort"] : []),
    ...(max ? ["max_effort"] : []),
  ];
};

/** The effort levels Claude Code 2.1.337 advertises for `model`, `default` first. */
export const claudeCodeEffortLevels = (model: EffortModel): readonly EffortLevel[] => {
  const { reasoning } = model;
  if (!hasEffortControl(reasoning)) {
    return ["default"];
  }
  if (reasoning.effort !== undefined) {
    return orderedEffortLevels(
      reasoning.effort.filter((level): level is (typeof EFFORT_VALUES)[number] => EFFORT_VALUES.some((candidate) => candidate === level)),
    );
  }
  const max = reasoning.budget !== undefined;
  return orderedEffortLevels(["low", "medium", "high", ...(max ? (["max"] as const) : [])]);
};

export const claudeCodeEffort = {
  capabilities: { reasoningEffort: CLAUDE_CODE_CAPABILITIES.reasoningEffort },
  effortLevels: claudeCodeEffortLevels,
} as const;
