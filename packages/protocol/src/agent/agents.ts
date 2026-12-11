import { z } from "zod";

// An agent as the runner protocol names it (F-018, ADR 0062, protocol minor 11): its adapter's
// registered name, the version a runner installed, and a profile's options for it. The adapter
// validates the options with its own schema on both sides; the protocol only carries them.

/** An `AgentAdapter`'s registered name, such as `opencode` or `claude-code`. */
export const agentNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lower-case letters, digits and hyphens");
export type AgentName = z.infer<typeof agentNameSchema>;

/** The agent every runner has, and the only one a runner below minor 11 runs (Q264). */
export const BUNDLED_AGENT_NAME = "opencode";

/** An agent's version as its adapter pins it: `0.116.0`, `1.2.3-beta.1`. */
export const agentVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9A-Za-z][0-9A-Za-z.+-]*$/, "a version: letters, digits, '.', '+' and '-'");
export type AgentVersion = z.infer<typeof agentVersionSchema>;

/** At most this many options per profile, so a spec stays small. */
export const AGENT_OPTIONS_MAX = 32;

/**
 * A profile's options for its agent (`AgentProfile.agentOptions`), such as Claude Code's
 * `stripExperimentalBetas`: JSON values by name, which the adapter's `optionsSchema` parses on core's
 * side before dispatch and on the runner's before launch. Never a secret, a path or a variable for
 * the agent's environment: an option only chooses among what the adapter itself sets.
 */
export const agentOptionsSchema = z
  .record(z.string().min(1).max(64), z.json())
  .refine((options) => Object.keys(options).length <= AGENT_OPTIONS_MAX, `at most ${String(AGENT_OPTIONS_MAX)} options`);
export type AgentOptions = z.infer<typeof agentOptionsSchema>;

/** The valid roles an agent profile can hold (F-184, ADR 0081). */
export const AGENT_PROFILE_ROLES = ["coding", "review", "refine"] as const;
