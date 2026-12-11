// The Claude Code agent adapter (F-018, ADR 0062). The account kit is `@ostra/adapter-claude-code/account`;
// the test fakes are `@ostra/adapter-claude-code/testing`.
export { ClaudeCodeAdapter, claudeCodeEntry, claudeCodeOptionsSchema, claudeCodePrefix } from "./claude-code-adapter.ts";
export type { ClaudeCodeAdapterOptions, ClaudeCodeInstallLocation } from "./claude-code-adapter.ts";
export { CLAUDE_CODE_CAPABILITIES, claudeCodeCapabilities, claudeCodeCases, VERIFIED_CASES } from "./capabilities.ts";
export type { ClaudeCodeCase } from "./capabilities.ts";
export { CLAUDE_CODE_REPO_CONFIG_PATHS, MODEL_CAPABILITIES_ENV } from "./config.ts";
export { claudeCodeEffort, claudeCodeEffortLevels, claudeCodeModelCapabilities } from "./effort.ts";
export { defaultManagedPolicyProbe, hasManagedPolicy, MANAGED_POLICY_REASON } from "./managed-policy.ts";
export type { ManagedPolicyProbe, RegistryReader } from "./managed-policy.ts";
export {
  CLAUDE_AGENT_SDK_VERSION,
  CLAUDE_CODE_ACP_SDK_VERSION,
  CLAUDE_CODE_ACP_VERSION,
  CLAUDE_CODE_BINARY_PACKAGES,
  CLAUDE_CODE_INSTALL,
  CLAUDE_CODE_SHA256,
  CLAUDE_CODE_VERSION,
} from "./pins.ts";
export { CLAUDE_SUBSCRIPTION_MODELS, CLAUDE_SUBSCRIPTION_REASONING, readClaudeSubscriptionReply } from "./subscription.ts";
