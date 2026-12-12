import type { Db } from "@ostra/db";
import type { OrganizationId } from "@ostra/protocol";

import { requireOrganizationAdmin } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
import { totalTokens } from "../use-cases/spend.ts";
import { memberSubscriptionsOnInTx } from "./choice.ts";
import { liveSubscriptionSessionsInTx, subscriptionsSwitchedInTx } from "./moves.ts";
import type { MovesDeps } from "./moves.ts";

// The organization's switch for members' Claude subscriptions (milestone 12, F-018/c10, spec
// section 5.6; tickets 11 and 12): Models › Keys' "Members' Claude subscriptions". On with no row.
// Only an admin turns it, audited `claude.subscriptions_switched`. Off: no subscription task
// starts, and each running one finishes its turn and then waits with the needs-you; every member's
// subscriptions stay connected. On: the tasks that wait for it continue.

export type SubscriptionsSwitchDeps = MovesDeps & { readonly db: Db };

/** The switch's state, and the subscription tasks running now: what turning it off would stop after their turn. */
export type SubscriptionsSwitchState = { readonly on: boolean; readonly runningTasks: number };

export type SetSubscriptionsSwitchResult = UseCaseResult<SubscriptionsSwitchState, "forbidden">;

const FORBIDDEN = "Only an admin turns members' Claude subscriptions on or off.";

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

/**
 * What Models › Keys shows an admin of members' subscriptions (F-018/c10, c11): how many members
 * connected one, the profiles they pay, the tasks on them now, and ostra's turns and tokens this
 * week. Counts and ostra's own figures only: never a member's percentage, limit, reset,
 * subscription name, email, or how many subscriptions a member has.
 */
export type SubscriptionsSwitchView = {
  readonly on: boolean;
  /** Active members with at least one subscription connected (not ended), of `members`. */
  readonly membersConnected: number;
  /** The organization's active members. */
  readonly members: number;
  /** Profiles, not archived, paid by members' subscriptions. */
  readonly profilesPaid: number;
  /** The tasks on a subscription now: what turning it off stops after their turn. */
  readonly runningTasks: number;
  /** The last seven days as Insights counts them (to the end of today, UTC): every subscription turn's. */
  readonly week: { readonly start: number; readonly end: number; readonly turns: number; readonly tokens: number };
};

/** The switch and its counts, for an admin (the router checks the role). */
export const subscriptionsSwitchView = async (db: Db, organizationId: OrganizationId, now: number): Promise<SubscriptionsSwitchView> => {
  const end = Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
  const start = end - WEEK_DAYS * DAY_MS;
  const [on, connected, members, profilesPaid, running, turns] = await Promise.all([
    memberSubscriptionsOnInTx(db, organizationId),
    db.claudeSubscription.count({
      where: { organizationId, endedAt: null, expiresAt: { gt: new Date(now) } },
    }),
    db.member.count({ where: { organizationId, state: "active" } }),
    db.agentProfile.count({ where: { organizationId, paidBy: "member_subscription", archivedAt: null } }),
    liveSubscriptionSessionsInTx(db, organizationId),
    db.turn.aggregate({
      where: { organizationId, startedAt: { gte: new Date(start), lt: new Date(end) }, session: { paidByMemberId: { not: null } } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true },
    }),
  ]);
  return {
    on,
    membersConnected: connected,
    members,
    profilesPaid,
    runningTasks: new Set(running.map((session) => session.task.id)).size,
    week: {
      start,
      end,
      turns: turns._count._all,
      tokens: totalTokens({
        inputTokens: turns._sum.inputTokens ?? 0,
        outputTokens: turns._sum.outputTokens ?? 0,
        cacheReadTokens: turns._sum.cacheReadTokens ?? 0,
        cacheWriteTokens: turns._sum.cacheWriteTokens ?? 0,
      }),
    },
  };
};

export const setMemberSubscriptionsSwitch = async (deps: SubscriptionsSwitchDeps, scope: MemberScope, input: { readonly on: boolean }): Promise<SetSubscriptionsSwitchResult> => {
  if (!requireOrganizationAdmin(scope, scope.organizationId).ok) {
    return { ok: false, error: "forbidden", message: FORBIDDEN };
  }
  const organizationId = scope.organizationId;
  return deps.db.$transaction(async (tx): Promise<SetSubscriptionsSwitchResult> => {
    const before = await memberSubscriptionsOnInTx(tx, organizationId);
    const runningTasks = new Set((await liveSubscriptionSessionsInTx(tx, organizationId)).map((session) => session.task.id)).size;
    if (before === input.on) {
      return { ok: true, on: input.on, runningTasks };
    }
    await tx.organizationSetting.upsert({
      where: { organizationId },
      create: { organizationId, memberClaudeSubscriptions: input.on },
      update: { memberClaudeSubscriptions: input.on },
    });
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId: null,
      actor: { kind: "member", id: scope.memberId },
      action: "claude.subscriptions_switched",
      entity: "organization",
      entityId: organizationId,
      data: { on: input.on, runningTasks },
    });
    await subscriptionsSwitchedInTx(deps, tx, organizationId, input.on);
    await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "organization", entityId: organizationId });
    return { ok: true, on: input.on, runningTasks };
  });
};
