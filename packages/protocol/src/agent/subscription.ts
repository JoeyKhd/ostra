import { z } from "zod";

import { epochMsSchema } from "../common.ts";

// What pays for an agent's model calls, and what a member's subscription reports (F-018, ADR 0062,
// protocol minor 11). A profile is paid by a provider's key, or by the member who starts the task,
// through their own subscription to the agent's vendor: the key proxy swaps the member's token in
// for the agent's placeholder, and reads the vendor's usage figures from each reply. Every shape
// here holds numbers, enums and IDs only: never a token, an account, a name or a reply's content.

/**
 * Who pays a profile's model calls: a model provider's key (`key`, the default), or the starting
 * member's own subscription to the agent's vendor (`member-subscription`), for an agent whose
 * adapter declares `memberSubscription`.
 */
export const agentPaidBySchema = z.enum(["key", "member-subscription"]);
export type AgentPaidBy = z.infer<typeof agentPaidBySchema>;

/**
 * A subscription's usage window, in the vendor's own words: Claude's 5-hour window, its weekly one,
 * and its weekly Opus and Sonnet windows (`research/claude-code-acp.md` §8.8, §8.9). `other` is a
 * window the vendor named that this build doesn't know.
 */
export const subscriptionWindowSchema = z.enum(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "other"]);
export type SubscriptionWindow = z.infer<typeof subscriptionWindowSchema>;

/** The vendor's word on the subscription after a reply: under its limits, near one, or over one. */
export const subscriptionUsageStatusSchema = z.enum(["allowed", "allowed_warning", "rejected"]);
export type SubscriptionUsageStatus = z.infer<typeof subscriptionUsageStatusSchema>;

/** One window's figure: the share used, 0 to 1, and when it resets (`null` when the reply named no reset). */
export const subscriptionWindowUsageSchema = z.strictObject({
  used: z.number().min(0).max(1),
  resetAt: epochMsSchema.nullable(),
});
export type SubscriptionWindowUsage = z.infer<typeof subscriptionWindowUsageSchema>;

/**
 * A subscription's figures, read from one reply's headers by the agent's adapter
 * (`readSubscriptionReply`): the 5-hour and weekly windows (`null` when the reply had none), the
 * status, and whether extra usage is paying now. No token, no account and no content.
 */
export const subscriptionUsageSchema = z.strictObject({
  fiveHour: subscriptionWindowUsageSchema.nullable(),
  sevenDay: subscriptionWindowUsageSchema.nullable(),
  status: subscriptionUsageStatusSchema,
  overageInUse: z.boolean(),
});
export type SubscriptionUsage = z.infer<typeof subscriptionUsageSchema>;

/** A subscription's limit, from a refused reply: the window that binds, and its reset (`null` when the reply named none). */
export const subscriptionLimitSchema = z.strictObject({
  window: subscriptionWindowSchema,
  resetAt: epochMsSchema.nullable(),
});
export type SubscriptionLimit = z.infer<typeof subscriptionLimitSchema>;

/** The statuses with which the vendor refuses a subscription's token: it's no longer good. */
export const subscriptionRefusalStatusSchema = z.union([z.literal(401), z.literal(403)]);
export type SubscriptionRefusalStatus = z.infer<typeof subscriptionRefusalStatusSchema>;
