import type { AgentCapabilities } from "@ostra/adapter-sdk";

// Claude Code's capabilities (spec section 6, ADR 0062 as amended 2026-12-09). Each one research
// says it has but no run has shown reads its safe value until its case passes on the real Claude
// Code at the pins with the stub model (ticket 05), which adds the case to `VERIFIED_CASES`.

/** The agent suite's cases that decide a capability, each run on the real Claude Code (ticket 05). */
export const claudeCodeCases = [
  /** Its to-do list arrives as ACP plan operations: `nativePlan`. */
  "native-plan",
  /** A denied call goes back to the model and the turn goes on: `rejectAndContinue`. */
  "reject-and-continue",
  /** The transcript folder moves to another box and the session loads there: `sessionArchive`. */
  "session-archive",
  /** The profile's rules as `ask` rules: it asks only for what a rule covers: `permissionRules: "native"`. */
  "native-rules",
  /** `skills/` in `CLAUDE_CONFIG_DIR` is read: `skills`. */
  "skills",
  /** `session/new` offers a `thought_level` option: `reasoningEffort: "session-option"`. */
  "thought-level",
  /** Its Task tool's updates come stamped with the call: `subagents: "inline"`. */
  "inline-subagents",
  /** An image in a prompt reaches the model as a picture: `promptImages`. */
  "prompt-images",
  /** An answer outside a field's options reaches it as words: `questionFreeText`. */
  "question-free-text",
] as const;
export type ClaudeCodeCase = (typeof claudeCodeCases)[number];

/**
 * The cases that have passed on the real Claude Code at the pins (ticket 05, 2026-12-10). Left out:
 * `session-archive`, since the adapter has no export or import of a session yet, and `thought-level`,
 * since its `effort` option offers the levels of Claude Code's own model table, not ostra's, and
 * its `default` sends adaptive thinking of its own: ostra hides the option and sends no level.
 */
export const VERIFIED_CASES: ReadonlySet<ClaudeCodeCase> = new Set<ClaudeCodeCase>([
  "native-plan",
  "reject-and-continue",
  "native-rules",
  "skills",
  "inline-subagents",
  "prompt-images",
  "question-free-text",
]);

/**
 * Claude Code's capabilities, given the cases that have passed on it. What research and the spike
 * settle is declared as it is; the rest reads its safe value without its case.
 */
export const claudeCodeCapabilities = (verified: ReadonlySet<ClaudeCodeCase>): AgentCapabilities => ({
  // `_meta.steering.supported` at `initialize` and `_session/steering` (v1): the base class checks
  // both before a steer, so an agent that doesn't advertise it is never steered.
  steerMidTurn: true,
  sessionLoad: true,
  nativePlan: verified.has("native-plan"),
  rejectAndContinue: verified.has("reject-and-continue"),
  // `AskUserQuestion` as a form elicitation, which the ACP adapter offers when the client renders forms.
  elicitationForm: true,
  modelBaseUrlAndPlaceholderKey: true,
  sessionArchive: verified.has("session-archive"),
  permissionRules: verified.has("native-rules") ? "native" : "runner-only",
  // `session/set_mode` `plan` and back.
  planMode: "session-mode",
  skills: verified.has("skills"),
  // HTTP over the sidecar's MCP proxy; stdio is mandatory for every ACP agent.
  mcp: { http: true, stdio: true },
  // A repo's project and local settings load and can't be outranked: the runner hides them.
  projectConfigOverride: false,
  // ostra's MCP tools, with Claude Code's own auto memory off.
  memory: "mcp",
  reasoningEffort: verified.has("thought-level") ? "session-option" : "none",
  subagents: verified.has("inline-subagents") ? "inline" : "none",
  promptImages: verified.has("prompt-images"),
  questionFreeText: verified.has("question-free-text"),
  // `CLAUDE_CODE_OAUTH_TOKEN` holds the placeholder, and the key proxy swaps in the member's token.
  memberSubscription: true,
});

/** What the adapter declares at the pins today. */
export const CLAUDE_CODE_CAPABILITIES: AgentCapabilities = claudeCodeCapabilities(VERIFIED_CASES);
