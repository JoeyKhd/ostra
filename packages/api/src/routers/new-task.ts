import { allowedOf, atLimit, choiceSubscriptionOf, choiceSubscriptionSelect, chooseSubscription, memberSubscriptionsOnInTx, profilesForMember } from "@ostra/domain";
import type { ChoiceSubscription } from "@ostra/domain";
import { agentProfileIdSchema, claudeSubscriptionIdSchema, projectIdSchema, subscriptionWindowSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { projectProcedure, router } from "../trpc/init.ts";

// New task's Claude line (milestone 12, F-018/c9, c11, c13; spec section 5.8; ticket 13): for a
// profile paid by members' Claude subscriptions, the caller's own line under the box: which of
// their subscriptions would pay now and how near its limit it is, when the task would start if
// every one it may use is at a limit, or why it can't start; and the Paid by choices when two or
// more are allowed for the project. Only the caller's own subscriptions are read: the figures,
// names and limits are theirs, and reach nobody else.

/** From this fraction of a window, the line warns (amber where the task may really pause). Claude Code warns at the same mark. */
export const NEARLY_USED = 0.9;

/** A window's figures, as the last reply to one of the caller's tasks gave them. */
const windowFiguresSchema = z.object({
  window: z.enum(["five_hour", "seven_day"]),
  /** Used, 0 to 1. */
  used: z.number(),
  resetAt: z.number().nullable(),
});

const lineSubscriptionSchema = z.object({
  id: claudeSubscriptionIdSchema,
  name: z.string(),
  /** Its window nearer its limit, from its last figures; `null` before its first task. */
  nearer: windowFiguresSchema.nullable(),
  /** Its limit now, until its reset; `null` when it isn't at one. */
  limit: z.object({ until: z.number(), window: subscriptionWindowSchema }).nullable(),
});

const claudeLineSchema = z.discriminatedUnion("state", [
  /** A profile paid by a key: no line. */
  z.object({ state: z.literal("key") }),
  /** No subscription of the caller's can pay, and Start task is dimmed: `reason` says why. */
  z.object({
    state: z.literal("unavailable"),
    reason: z.enum(["switch-off", "none-connected", "all-ended", "none-for-project"]),
    organizationName: z.string(),
    projectName: z.string(),
    /** `all-ended`: when the last of the caller's tokens ended. */
    endedAt: z.number().nullable(),
  }),
  z.object({
    state: z.literal("ready"),
    projectName: z.string(),
    /** The ones the project may use, in the caller's order: the order Automatic tries them. */
    allowed: z.array(lineSubscriptionSchema),
    /** The caller's other ones, not ended, that this project may not use, by name: `Northwind isn't used for calculator.` */
    notAllowed: z.array(z.string()),
    /** Paid by in the box: with two or more allowed, and never with one. */
    showPaidBy: z.boolean(),
    /** The pin asked about, when it's one of `allowed`; `null` for Automatic. */
    pin: claudeSubscriptionIdSchema.nullable(),
    starts: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("now"),
        /** The one that would pay the first turn. */
        on: claudeSubscriptionIdSchema,
        /** Its nearer window is at 90% or more. */
        nearlyUsed: z.boolean(),
        /** Warn in amber: nearly used, and the task may really pause there (pinned, or no other to move to). */
        amber: z.boolean(),
        /** Where Automatic moves at its limit; `null` when pinned or there's none. */
        next: claudeSubscriptionIdSchema.nullable(),
        /** Automatic: the ones before it in the order, at their limits now. */
        passed: z.array(claudeSubscriptionIdSchema),
      }),
      z.object({
        kind: z.literal("later"),
        /** Every allowed one is at a limit (or the pinned one is): the task starts on `on` at `resetAt`. */
        on: claudeSubscriptionIdSchema,
        resetAt: z.number(),
        window: subscriptionWindowSchema,
        /** Pinned and at its limit: the one Automatic would start it on now, if any. */
        automaticNow: claudeSubscriptionIdSchema.nullable(),
      }),
    ]),
  }),
]);
export type ClaudeLine = z.infer<typeof claudeLineSchema>;

/** A subscription's window nearer its limit, from its last figures. */
const nearerOf = (row: { readonly fiveHourUsed: number | null; readonly fiveHourResetAt: Date | null; readonly sevenDayUsed: number | null; readonly sevenDayResetAt: Date | null; readonly usageAt: Date | null }) => {
  if (row.usageAt === null) {
    return null;
  }
  const windows = [
    ...(row.fiveHourUsed === null ? [] : [{ window: "five_hour" as const, used: row.fiveHourUsed, resetAt: row.fiveHourResetAt?.getTime() ?? null }]),
    ...(row.sevenDayUsed === null ? [] : [{ window: "seven_day" as const, used: row.sevenDayUsed, resetAt: row.sevenDayResetAt?.getTime() ?? null }]),
  ];
  return windows.reduce<(typeof windows)[number] | null>((best, one) => (best === null || one.used > best.used ? one : best), null);
};

export const newTaskRouter = router({
  /**
   * The caller's Claude line for a profile in a project, and the Paid by choices. `pin` is the one
   * the caller picked in Paid by, or `null` for Automatic. Another organization's profile, or one
   * the caller can't see, is `NOT_FOUND`.
   */
  claudeLine: projectProcedure(
    "read",
    z.strictObject({ projectId: projectIdSchema, profileId: agentProfileIdSchema, pin: claudeSubscriptionIdSchema.nullable() }),
  )
    .output(claudeLineSchema)
    .query(async ({ ctx, input }): Promise<ClaudeLine> => {
      const { db, ports } = ctx.deps;
      const scope = ctx.scope;
      const now = ports.clock.now();
      const [usable, profile] = await Promise.all([
        profilesForMember(db, scope, { projectId: input.projectId }),
        db.agentProfile.findFirst({ where: { id: input.profileId, organizationId: scope.organizationId, archivedAt: null }, select: { paidBy: true } }),
      ]);
      if (profile === null || !usable.some((candidate) => candidate.profileId === input.profileId)) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such agent profile" });
      }
      if (profile.paidBy === "key") {
        return { state: "key" };
      }
      const [switchOn, rows, project, organization] = await Promise.all([
        memberSubscriptionsOnInTx(db, scope.organizationId),
        db.claudeSubscription.findMany({
          where: { organizationId: scope.organizationId },
          select: { ...choiceSubscriptionSelect, fiveHourUsed: true, fiveHourResetAt: true, sevenDayUsed: true, sevenDayResetAt: true, usageAt: true },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        }),
        db.project.findFirstOrThrow({ where: { id: input.projectId, organizationId: scope.organizationId }, select: { name: true } }),
        db.organization.findUniqueOrThrow({ where: { id: scope.organizationId }, select: { name: true } }),
      ]);
      const subscriptions = rows.map((row) => choiceSubscriptionOf(row, input.projectId, now));
      const choose = (pinId: ClaudeSubscriptionId | null) => chooseSubscription({ switchOn, payer: scope.memberId, subscriptions, pinId, now });
      const allowed = allowedOf(subscriptions);
      const pin = input.pin !== null && allowed.some((subscription) => subscription.id === input.pin) ? input.pin : null;
      const choice = choose(pin);
      if (choice.kind === "unavailable") {
        // The caller is the payer, so `no-payer` can't come; it reads as none connected.
        const reason = choice.reason === "no-payer" ? "none-connected" : choice.reason;
        const ends = subscriptions.flatMap((subscription) => (subscription.state.state === "ended" ? [subscription.state.endedAt] : []));
        return {
          state: "unavailable",
          reason,
          organizationName: organization.name,
          projectName: project.name,
          endedAt: reason === "all-ended" && ends.length > 0 ? Math.max(...ends) : null,
        };
      }
      const rowOf = new Map(rows.map((row) => [row.id, row] as const));
      const viewOf = (subscription: ChoiceSubscription) => {
        const row = rowOf.get(subscription.id);
        return {
          id: subscription.id,
          name: row?.name ?? "",
          nearer: row === undefined ? null : nearerOf(row),
          limit: atLimit(subscription, now) && subscription.limitedUntil !== null ? { until: subscription.limitedUntil, window: subscription.limitWindow ?? ("other" as const) } : null,
        };
      };
      const views = allowed.map(viewOf);
      const notAllowed = subscriptions
        .filter((subscription) => subscription.state.state !== "ended" && !subscription.forProject)
        .map((subscription) => rowOf.get(subscription.id)?.name ?? "");
      const base = { state: "ready" as const, projectName: project.name, allowed: views, notAllowed, showPaidBy: allowed.length >= 2, pin };
      if (choice.kind === "wait") {
        const automatic = pin === null ? null : choose(null);
        return {
          ...base,
          starts: { kind: "later", on: choice.subscriptionId, resetAt: choice.resetAt, window: choice.window, automaticNow: automatic?.kind === "use" ? automatic.subscriptionId : null },
        };
      }
      const on = choice.subscriptionId;
      const index = allowed.findIndex((subscription) => subscription.id === on);
      const next = pin === null ? (allowed.find((subscription, i) => i !== index && !atLimit(subscription, now))?.id ?? null) : null;
      const nearer = views.find((view) => view.id === on)?.nearer ?? null;
      const nearlyUsed = nearer !== null && nearer.used >= NEARLY_USED;
      return {
        ...base,
        starts: {
          kind: "now",
          on,
          nearlyUsed,
          amber: nearlyUsed && next === null,
          next,
          passed: pin === null ? allowed.slice(0, Math.max(0, index)).filter((subscription) => atLimit(subscription, now)).map((subscription) => subscription.id) : [],
        },
      };
    }),
});
