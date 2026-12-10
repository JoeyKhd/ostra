import type { Db } from "@ostra/db";

import { requireOrganizationAdmin } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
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
