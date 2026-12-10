import { setMemberSubscriptionsSwitch, subscriptionsSwitchView } from "@ostra/domain";
import { z } from "zod";

import { adminProcedure, router, unwrap } from "../trpc/init.ts";

// Models › Keys' "Claude subscriptions" (milestone 12, F-018/c10, c11; spec section 5.8; ticket
// 12): the organization's switch for members' own Claude subscriptions, on with no row, and what
// they did. An admin sees how many members connected one, the profiles they pay, the tasks on them
// now and ostra's turns and tokens this week: never a member's percentage, limit, reset,
// subscription name, email, or how many subscriptions a member has.

const subscriptionsRouter = router({
  /** The switch, members connected of all members, profiles paid by them, the running tasks, and this week's turns and tokens. */
  get: adminProcedure.query(async ({ ctx }) => subscriptionsSwitchView(ctx.deps.db, ctx.scope.organizationId, ctx.deps.ports.clock.now())),
  /**
   * Turns it on or off, audited `claude.subscriptions_switched`. Off: no subscription task starts,
   * and the running ones (`runningTasks`, for the dialog) finish their turn and wait; members'
   * tokens stay. On: the tasks waiting for it continue.
   */
  set: adminProcedure.input(z.strictObject({ on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const { ports } = ctx.deps;
    const result = unwrap(
      await setMemberSubscriptionsSwitch({ db: ctx.deps.db, outbox: ports.outbox, jobs: ports.jobs, audit: ports.audit, notices: ports.notices, clock: ports.clock }, ctx.scope, input),
      { forbidden: "FORBIDDEN" },
    );
    return { on: result.on, runningTasks: result.runningTasks };
  }),
});

export const modelsRouter = router({
  subscriptions: subscriptionsRouter,
});
