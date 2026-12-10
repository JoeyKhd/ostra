import { claudeLimitWindowFromDb } from "@ostra/db";
import type { Db } from "@ostra/db";
import { allowedSubscriptionsInTx, viewerPays } from "@ostra/domain";
import type { MemberScope } from "@ostra/domain";
import { claudeSubscriptionIdSchema, memberIdSchema, projectIdSchema, readEventSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, StoredEvent, SubscriptionWindow, TaskId } from "@ostra/protocol";

// What pays for a task (milestone 12, F-018/c9, c11, c13, c14; spec section 5.8; ticket 13): a
// provider's key, or its starter's own Claude subscriptions. Everyone who can open the task sees
// who pays; only the payer (its starter) sees which of their subscriptions, by name, the pin, the
// wait's reset and the names behind the thread's move lines. A subscription's name, number, figures
// and limits are its member's own (the targets' rules), so to anyone else a subscription event
// carries no ID and no reset, and its figures and refusals aren't there at all.

/** The ID a subscription event carries to anyone but its payer, where the protocol needs one. */
export const UNSEEN_SUBSCRIPTION_ID: ClaudeSubscriptionId = claudeSubscriptionIdSchema.parse("unseen");

/**
 * A stored event told to a viewer: the payer sees every one; anyone else sees no subscription's
 * figures (`subscription.usage`) or refusal, and no subscription's ID or reset in a limit or a move.
 * `null`: the event isn't theirs to see. The thread folds what's left as before.
 */
export const eventForViewer = (stored: StoredEvent, pays: boolean): StoredEvent | null => {
  if (pays) {
    return stored;
  }
  const event = stored.event;
  if (event.kind === "subscription.usage" || event.kind === "subscription.refused") {
    return null;
  }
  if (event.kind === "turn.limited") {
    return { ...stored, event: { ...event, subscriptionId: UNSEEN_SUBSCRIPTION_ID, resetAt: null } };
  }
  if (event.kind === "subscription.moved") {
    return { ...stored, event: { ...event, fromSubscriptionId: null, toSubscriptionId: null, resetAt: null } };
  }
  return stored;
};

/** A task's events told to a viewer, in order. */
export const eventsForViewer = (events: readonly StoredEvent[], pays: boolean): StoredEvent[] =>
  events.flatMap((event) => {
    const seen = eventForViewer(event, pays);
    return seen === null ? [] : [seen];
  });

type Named = { readonly id: ClaudeSubscriptionId; readonly name: string };

export type PaidByView =
  | {
      readonly kind: "key";
      /** The provider whose key pays, by name; `null` before a session names one. */
      readonly providerName: string | null;
    }
  | {
      readonly kind: "member-subscription";
      /** The member who started it, who pays for its whole life; `null` when they've left. */
      readonly payer: { readonly memberId: string; readonly name: string } | null;
      /** The caller is the payer: the panel says `Your subscriptions`. */
      readonly yours: boolean;
      /** Messages held until a limit resets, not yet sent. */
      readonly held: number;
      /** The payer's own view; `null` to anyone else. */
      readonly own: {
        /** Pinned to this one, or `null` for Automatic. */
        readonly pin: Named | null;
        /** Paying now, and since when; `null` when none is (waiting, or none left). */
        readonly inUse: (Named & { readonly since: number }) | null;
        /** The ones the task's project may use now, in the payer's order: Paid by's menu. */
        readonly order: readonly Named[];
        /** Every subscription the thread's lines and turns name, by ID: the move lines' names. */
        readonly names: Readonly<Record<string, string>>;
        /** Every one it may use is at a limit (or the pinned one is): it continues at `resetAt` on `on`. */
        readonly wait: { readonly resetAt: number; readonly window: SubscriptionWindow; readonly on: Named | null } | null;
      } | null;
    };

/** The task's columns the view reads. */
export type PaidByTask = {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly creatorMemberId: string | null;
  readonly claudeSubscriptionPinId: string | null;
  readonly limitResetAt: Date | null;
  readonly limitWindow: keyof typeof claudeLimitWindowFromDb | null;
};

/** The newest session's columns the view reads; `undefined` before the first. */
export type PaidBySession = {
  readonly startedAt: Date;
  readonly paidByMemberId: string | null;
  readonly claudeSubscriptionId: string | null;
  readonly provider: { readonly name: string } | null;
};

/** Whether a task's newest session is paid by a member's subscription (or, before one, its profile is). */
export const paidBySubscription = (session: PaidBySession | undefined, profilePaidBy: "key" | "member_subscription" | null): boolean =>
  session === undefined ? profilePaidBy === "member_subscription" : session.paidByMemberId !== null;

export const loadPaidByView = async (
  db: Db,
  scope: MemberScope,
  task: PaidByTask,
  session: PaidBySession | undefined,
  profilePaidBy: "key" | "member_subscription" | null,
  now: number,
): Promise<PaidByView> => {
  if (!paidBySubscription(session, profilePaidBy)) {
    return { kind: "key", providerName: session?.provider?.name ?? null };
  }
  const organizationId = scope.organizationId;
  const payerId = session?.paidByMemberId ?? task.creatorMemberId;
  const [payer, held] = await Promise.all([
    payerId === null ? null : db.member.findFirst({ where: { id: payerId, organizationId }, select: { id: true, user: { select: { name: true } } } }),
    db.usageLimitHeldTurn.count({ where: { organizationId, taskId: task.id, releasedAt: null } }),
  ]);
  const yours = viewerPays(task, scope.memberId);
  return {
    kind: "member-subscription",
    payer: payer === null ? null : { memberId: memberIdSchema.parse(payer.id), name: payer.user.name },
    yours,
    held,
    own: yours ? await ownViewOf(db, scope, task, session, now) : null,
  };
};

/** The payer's own part: which of theirs pays, the pin, the order, the names and the wait. */
const ownViewOf = async (db: Db, scope: MemberScope, task: PaidByTask, session: PaidBySession | undefined, now: number) => {
  const organizationId = scope.organizationId;
  const [rows, turns, moves, allowed] = await Promise.all([
    db.claudeSubscription.findMany({ where: { organizationId, memberId: scope.memberId }, select: { id: true, name: true } }),
    db.turn.findMany({ where: { organizationId, taskId: task.id, claudeSubscriptionId: { not: null } }, select: { claudeSubscriptionId: true, claudeSubscriptionName: true } }),
    db.event.findMany({ where: { organizationId, taskId: task.id, kind: "subscription.moved" }, orderBy: { seq: "asc" }, select: { payload: true, occurredAt: true } }),
    allowedSubscriptionsInTx(db, organizationId, scope.memberId, projectIdSchema.parse(task.projectId), now),
  ]);
  // A turn keeps the name it ran under; a subscription still connected has its name now.
  const names: Record<string, string> = {};
  for (const turn of turns) {
    if (turn.claudeSubscriptionId !== null && turn.claudeSubscriptionName !== null) {
      names[turn.claudeSubscriptionId] = turn.claudeSubscriptionName;
    }
  }
  for (const row of rows) {
    names[row.id] = row.name;
  }
  const named = (id: string | null): Named | null => (id === null ? null : { id: claudeSubscriptionIdSchema.parse(id), name: names[id] ?? "" });
  const lines = moves.flatMap((row) => {
    const parsed = readEventSchema.safeParse(row.payload);
    return parsed.success && parsed.data.kind === "subscription.moved" ? [{ event: parsed.data, at: row.occurredAt.getTime() }] : [];
  });
  const inUseId = session?.claudeSubscriptionId ?? null;
  const since = lines.findLast((line) => line.event.toSubscriptionId === inUseId && line.event.change !== "waiting")?.at ?? session?.startedAt.getTime() ?? now;
  const waiting = task.limitResetAt === null ? null : (lines.findLast((line) => line.event.change === "waiting")?.event.toSubscriptionId ?? null);
  return {
    pin: named(task.claudeSubscriptionPinId),
    inUse: task.limitResetAt !== null || inUseId === null ? null : { id: claudeSubscriptionIdSchema.parse(inUseId), name: names[inUseId] ?? "", since },
    order: allowed.map((subscription) => ({ id: subscription.id, name: names[subscription.id] ?? "" })),
    names,
    wait:
      task.limitResetAt === null
        ? null
        : { resetAt: task.limitResetAt.getTime(), window: task.limitWindow === null ? ("other" as const) : claudeLimitWindowFromDb[task.limitWindow], on: named(waiting) },
  };
};

/** Each turn's subscription, by name, for its footer and tooltip: to the payer only. */
export const turnSubscriptionsFor = async (db: Db, scope: MemberScope, task: { readonly id: TaskId; readonly creatorMemberId: string | null }) => {
  const rows = await db.turn.findMany({
    where: { organizationId: scope.organizationId, taskId: task.id },
    select: { id: true, claudeSubscriptionId: true, claudeSubscriptionName: true, session: { select: { paidByMemberId: true } } },
  });
  const pays = viewerPays(task, scope.memberId);
  return new Map(
    rows.map((row) => [
      row.id,
      {
        onSubscription: row.session.paidByMemberId !== null,
        subscription:
          pays && row.claudeSubscriptionId !== null ? { id: claudeSubscriptionIdSchema.parse(row.claudeSubscriptionId), name: row.claudeSubscriptionName ?? "" } : null,
      },
    ] as const),
  );
};
