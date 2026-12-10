import type { DbEnum } from "@ostra/db";

import { moveTo, refuse } from "./transition.ts";
import type { Transition } from "./transition.ts";

// Milestone 12's lifecycles (F-018, ADR 0062; spec section 5.6, ticket 08; domain-model.md, "A
// member's Claude subscription"). A member connects one or more Claude subscriptions, each with its
// own token (a year long). Each is `connected` while its token works, `ending` in the 14 days before
// its end (its member is told, once, and may Renew it), and `ended` once its token expired or Claude
// refused it. Disconnect, or the member's removal, deletes it, from any state: deletion isn't a
// state. Renew replaces the token in place and brings an ending or ended one back to `connected`.
// The last limit it reached (`limitedUntil`) is a property, not a state: a limited subscription is
// still connected, and the choice passes over it until its reset.

/** How long before its end a subscription is `ending`, and its member is told (Q374's default). */
export const SUBSCRIPTION_ENDING_NOTICE_MS = 14 * 24 * 60 * 60 * 1000;

/** How long a subscription's token lasts: Claude Code's one-year token, by Sign in with Claude or `claude setup-token`. */
export const SUBSCRIPTION_TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

export type ClaudeSubscriptionLifecycle =
  /** Its token works, and its end is more than 14 days away. */
  | { readonly state: "connected"; readonly expiresAt: number }
  /** Its token works, and ends within 14 days: Renew it. */
  | { readonly state: "ending"; readonly expiresAt: number }
  /** Its token stopped working: it reached its end, or Claude refused it (a 401 or 403). Renew it, or disconnect it. */
  | { readonly state: "ended"; readonly reason: DbEnum.ClaudeTokenEnd; readonly endedAt: number };

export type ClaudeSubscriptionInput =
  /** Time passed (the daily job, or a read): its end comes nearer or arrives. */
  | { readonly type: "tick"; readonly now: number }
  /** Claude refused its token (the key proxy's `subscription.refused`). */
  | { readonly type: "refused"; readonly at: number }
  /** Its member renewed it with a new token, of the same account when it's known. */
  | { readonly type: "renewed"; readonly expiresAt: number; readonly now: number };

/** `connected` or `ending` by the clock alone. */
const byTime = (expiresAt: number, now: number): ClaudeSubscriptionLifecycle => {
  if (now >= expiresAt) {
    return { state: "ended", reason: "expired", endedAt: expiresAt };
  }
  return now >= expiresAt - SUBSCRIPTION_ENDING_NOTICE_MS ? { state: "ending", expiresAt } : { state: "connected", expiresAt };
};

/** `connected` → `ending` → `ended` (`expired` | `refused`); Renew brings `ending` or `ended` back. */
export const transitionClaudeSubscription = (
  subscription: ClaudeSubscriptionLifecycle,
  input: ClaudeSubscriptionInput,
): Transition<ClaudeSubscriptionLifecycle> => {
  switch (subscription.state) {
    case "connected":
    case "ending":
      switch (input.type) {
        case "tick":
          return moveTo(byTime(subscription.expiresAt, input.now));
        case "refused":
          return moveTo({ state: "ended", reason: "refused", endedAt: input.at });
        case "renewed":
          // Renew is offered on an ending one; a connected one's renewal is the same replacement.
          return moveTo(byTime(input.expiresAt, input.now));
        default:
          return input satisfies never;
      }
    case "ended":
      switch (input.type) {
        case "renewed":
          return moveTo(byTime(input.expiresAt, input.now));
        case "tick":
        case "refused":
          return refuse(input, subscription.state);
        default:
          return input satisfies never;
      }
    default:
      return subscription satisfies never;
  }
};

/** The columns a subscription's state is read from. */
export type ClaudeSubscriptionStateColumns = {
  readonly expiresAt: Date;
  readonly endedAt: Date | null;
  readonly endedReason: DbEnum.ClaudeTokenEnd | null;
};

/**
 * A subscription's state at `now`, derived from its row: ended when it's marked so, and also once
 * its end passed before the daily job marked it (its token is no good either way); else ending or
 * connected by the clock. The one place that reads it.
 */
export const claudeSubscriptionStateOf = (row: ClaudeSubscriptionStateColumns, now: number): ClaudeSubscriptionLifecycle => {
  if (row.endedAt !== null) {
    return { state: "ended", reason: row.endedReason ?? "expired", endedAt: row.endedAt.getTime() };
  }
  return byTime(row.expiresAt.getTime(), now);
};

/** The columns a state writes: `endedAt` and `endedReason` together (the migration's check). */
export const claudeSubscriptionStateColumns = (
  state: ClaudeSubscriptionLifecycle,
): { readonly endedAt: Date | null; readonly endedReason: DbEnum.ClaudeTokenEnd | null } =>
  state.state === "ended" ? { endedAt: new Date(state.endedAt), endedReason: state.reason } : { endedAt: null, endedReason: null };

// ---------- an agent on a runner, and an agent image (F-014, F-015, F-093) ----------

/**
 * An agent on a runner, as the runner reports it (protocol minor 11's `agents`): `available` (not
 * prepared, and the runner can prepare it), `preparing` (installing it at its pin, or building its
 * agent image), `ready`, or `failed` (its last preparation failed, with the reason). A runner below
 * minor 11 reports none and runs OpenCode only.
 */
export type RunnerAgentLifecycle =
  | { readonly state: "available" }
  | { readonly state: "preparing" }
  | { readonly state: "ready"; readonly digest: string | null }
  | { readonly state: "failed"; readonly reason: string };

export type RunnerAgentInput =
  | { readonly type: "preparing" }
  | { readonly type: "ready"; readonly digest: string | null }
  | { readonly type: "failed"; readonly reason: string };

/** `available` → `preparing` → `ready` | `failed`; a failed or ready one may be prepared again (a new pin, Prepare now). */
export const transitionRunnerAgent = (agent: RunnerAgentLifecycle, input: RunnerAgentInput): Transition<RunnerAgentLifecycle> => {
  switch (input.type) {
    case "preparing":
      return agent.state === "preparing" ? refuse(input, agent.state) : moveTo({ state: "preparing" });
    case "ready":
      // A runner may report an agent ready it prepared before core saw `preparing` (a reconnect).
      return moveTo({ state: "ready", digest: input.digest });
    case "failed":
      return agent.state === "ready" ? refuse(input, agent.state) : moveTo({ state: "failed", reason: input.reason });
    default:
      return input satisfies never;
  }
};

/** An agent image's build: `building` → `ready` | `failed`. */
export type AgentImageLifecycle =
  | { readonly state: Extract<DbEnum.AgentImageState, "building"> }
  | { readonly state: Extract<DbEnum.AgentImageState, "ready">; readonly digest: string }
  | { readonly state: Extract<DbEnum.AgentImageState, "failed">; readonly failure: string };

export type AgentImageInput = { readonly type: "built"; readonly digest: string } | { readonly type: "failed"; readonly failure: string } | { readonly type: "rebuild" };

export const transitionAgentImage = (image: AgentImageLifecycle, input: AgentImageInput): Transition<AgentImageLifecycle> => {
  switch (image.state) {
    case "building":
      switch (input.type) {
        case "built":
          return moveTo({ state: "ready", digest: input.digest });
        case "failed":
          return moveTo({ state: "failed", failure: input.failure });
        case "rebuild":
          return refuse(input, image.state);
        default:
          return input satisfies never;
      }
    case "ready":
    case "failed":
      switch (input.type) {
        case "rebuild":
          return moveTo({ state: "building" });
        case "built":
        case "failed":
          return refuse(input, image.state);
        default:
          return input satisfies never;
      }
    default:
      return image satisfies never;
  }
};
