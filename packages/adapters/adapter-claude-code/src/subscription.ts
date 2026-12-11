import type { ReplyHeaders, SubscriptionModel, SubscriptionReading } from "@ostra/adapter-sdk";
import { subscriptionUsageStatusSchema, subscriptionWindowSchema } from "@ostra/protocol";
import type { ReasoningControls, SubscriptionWindowUsage } from "@ostra/protocol";

// What a reply of Anthropic's says of a member's Claude subscription (F-018, spec section 5.4,
// `research/claude-code-acp.md` §8.8 and §8.9, `research/spike-claude-code-subscription.md`). The
// key proxy hands each reply's status and headers to `readSubscriptionReply`; only numbers and
// enums come out, never a header's raw value.

/** The headers' common start: `anthropic-ratelimit-unified-<name>`. */
const UNIFIED = "anthropic-ratelimit-unified-";

/** A fraction of a window used, 0 to 1, or `null` for a value that isn't one. */
const fraction = (value: string | null): number | null => {
  if (value === null || value.trim() === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : null;
};

/** A reset in Unix seconds, as milliseconds since the epoch, or `null`. */
const resetAt = (value: string | null): number | null => {
  if (value === null || !/^\d{1,12}$/.test(value.trim())) {
    return null;
  }
  const seconds = Number(value.trim());
  return seconds > 0 ? seconds * 1000 : null;
};

const windowUsage = (headers: ReplyHeaders, window: "5h" | "7d"): SubscriptionWindowUsage | null => {
  const used = fraction(headers.get(`${UNIFIED}${window}-utilization`));
  return used === null ? null : { used, resetAt: resetAt(headers.get(`${UNIFIED}${window}-reset`)) };
};

/** Whether a header of the family is on the reply at all: a reply without one says nothing of the subscription. */
const UNIFIED_NAMES = ["status", "5h-utilization", "7d-utilization", "5h-reset", "7d-reset", "representative-claim", "reset", "overage-status"] as const;

/**
 * One reply's reading: the figures when the reply carries the unified headers (a missing status
 * reads `allowed`), and, on a 429, the limit its representative claim names, with its reset. A
 * reply with none of the headers reads `null`.
 */
export const readClaudeSubscriptionReply = (status: number, headers: ReplyHeaders): SubscriptionReading | null => {
  const present = UNIFIED_NAMES.some((name) => headers.get(`${UNIFIED}${name}`) !== null);
  if (!present) {
    return null;
  }
  const named = subscriptionUsageStatusSchema.safeParse(headers.get(`${UNIFIED}status`)?.trim());
  const usage = {
    fiveHour: windowUsage(headers, "5h"),
    sevenDay: windowUsage(headers, "7d"),
    status: named.success ? named.data : "allowed",
    // Extra usage pays when its status is `allowed` or `allowed_warning` (§8.8).
    overageInUse: subscriptionUsageStatusSchema.extract(["allowed", "allowed_warning"]).safeParse(headers.get(`${UNIFIED}overage-status`)?.trim()).success,
  } as const;
  if (status !== 429) {
    return { usage, limit: null };
  }
  const claim = headers.get(`${UNIFIED}representative-claim`)?.trim() ?? null;
  const window = claim === null ? "other" : subscriptionWindowSchema.catch("other").parse(claim);
  // The claim's own window's reset, else the reply's overall one.
  const windowReset = window === "five_hour" ? usage.fiveHour?.resetAt : window === "seven_day" ? usage.sevenDay?.resetAt : null;
  return { usage, limit: { window, resetAt: windowReset ?? resetAt(headers.get(`${UNIFIED}reset`)) } };
};

/** Effort levels offered on Claude Code 2.1.337's 5.5 subscription models. */
export const CLAUDE_SUBSCRIPTION_REASONING: ReasoningControls = {
  supported: true,
  effort: ["low", "medium", "high", "xhigh", "max"],
};

/**
 * Claude's models a subscription offers Claude Code on 2026-12-09, checked again on each pin bump
 * (spec section 5.4). Each is the ID Claude Code asks Anthropic for, and models.dev's for it.
 */
export const CLAUDE_SUBSCRIPTION_MODELS: readonly SubscriptionModel[] = [
  { endpointModelId: "claude-opus-5-5", catalogModelId: "anthropic/claude-opus-5-5", displayName: "Claude Opus 5.5", reasoning: CLAUDE_SUBSCRIPTION_REASONING },
  { endpointModelId: "claude-sonnet-5-5", catalogModelId: "anthropic/claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", reasoning: CLAUDE_SUBSCRIPTION_REASONING },
  { endpointModelId: "claude-haiku-5-5", catalogModelId: "anthropic/claude-haiku-5-5", displayName: "Claude Haiku 5.5", reasoning: CLAUDE_SUBSCRIPTION_REASONING },
];
