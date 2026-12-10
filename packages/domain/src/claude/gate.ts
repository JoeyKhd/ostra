import type { Tx } from "@ostra/db";
import { claudeLimitWindowFromDb } from "@ostra/db";
import { claudeSubscriptionIdSchema, memberIdSchema, projectIdSchema } from "@ostra/protocol";
import type { OrganizationId, TaskId, TurnOrigin } from "@ostra/protocol";

import type { GateResult } from "../budget/gate.ts";
import { chooseForTaskInTx } from "./choice.ts";

// The turn gate for a task paid by a member's subscription (milestone 12, F-018, spec section
// 5.6; ticket 08): `checkBudget` asks it first, and a subscription task never meets a budget
// (Q365). A turn is held while the task waits at its subscriptions' limits, or while the choice
// finds none that can pay; the continuation (`claude.continue`) sends the held turns, in order.

/** Who a turn's task bills: the task, and the profile the turn runs on when it isn't the live session's (a reopen on another profile). */
export type TurnPayment = { readonly taskId: TaskId; readonly profileId?: string | null };

/** Whether the turn is paid by a member's subscription: the profile's Paid by, else the task's latest session's. */
const paidBySubscriptionInTx = async (tx: Tx, organizationId: OrganizationId, payment: TurnPayment): Promise<boolean> => {
  if (payment.profileId !== undefined && payment.profileId !== null) {
    const profile = await tx.agentProfile.findFirst({ where: { id: payment.profileId, organizationId }, select: { paidBy: true } });
    return profile?.paidBy === "member_subscription";
  }
  const session = await tx.session.findFirst({ where: { taskId: payment.taskId, organizationId }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], select: { paidByMemberId: true } });
  return session !== null && session.paidByMemberId !== null;
};

/** The gate for a subscription turn, or `null` for a turn a key pays (the budgets' gate then). */
export const subscriptionGateInTx = async (
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly payment: TurnPayment; readonly origin: TurnOrigin; readonly now: number },
): Promise<GateResult | null> => {
  if (!(await paidBySubscriptionInTx(tx, input.organizationId, input.payment))) {
    return null;
  }
  const task = await tx.task.findFirst({
    where: { id: input.payment.taskId, organizationId: input.organizationId },
    select: { projectId: true, creatorMemberId: true, origin: true, claudeSubscriptionPinId: true, limitResetAt: true, limitWindow: true },
  });
  if (task === null) {
    return { kind: "open" };
  }
  if (task.limitResetAt !== null && task.limitResetAt.getTime() > input.now) {
    return {
      kind: "held",
      reason: "usage-limit",
      resetAt: task.limitResetAt.getTime(),
      window: task.limitWindow === null ? "other" : claudeLimitWindowFromDb[task.limitWindow],
      origin: input.origin,
    };
  }
  const choice = await chooseForTaskInTx(
    tx,
    input.organizationId,
    {
      payer: task.origin === "automation" || task.creatorMemberId === null ? null : memberIdSchema.parse(task.creatorMemberId),
      pinId: task.claudeSubscriptionPinId === null ? null : claudeSubscriptionIdSchema.parse(task.claudeSubscriptionPinId),
      projectId: projectIdSchema.parse(task.projectId),
    },
    input.now,
  );
  switch (choice.kind) {
    case "use":
      return { kind: "open" };
    case "wait":
      return { kind: "held", reason: "usage-limit", resetAt: choice.resetAt, window: choice.window, origin: input.origin };
    case "unavailable":
      return { kind: "held", reason: "subscription-unavailable", unavailable: choice.reason, origin: input.origin };
    default:
      return choice satisfies never;
  }
};

/**
 * At a dispatch the gate let through: the starting session takes the subscription the choice gives
 * now (the payer's order may have changed since the start). Its runner fetches it with the lease.
 */
export const useChosenSubscriptionInTx = async (
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly taskId: TaskId; readonly sessionId: string; readonly now: number },
): Promise<void> => {
  const task = await tx.task.findFirst({
    where: { id: input.taskId, organizationId: input.organizationId },
    select: { projectId: true, creatorMemberId: true, origin: true, claudeSubscriptionPinId: true },
  });
  if (task === null) {
    return;
  }
  const choice = await chooseForTaskInTx(
    tx,
    input.organizationId,
    {
      payer: task.origin === "automation" || task.creatorMemberId === null ? null : memberIdSchema.parse(task.creatorMemberId),
      pinId: task.claudeSubscriptionPinId === null ? null : claudeSubscriptionIdSchema.parse(task.claudeSubscriptionPinId),
      projectId: projectIdSchema.parse(task.projectId),
    },
    input.now,
  );
  if (choice.kind === "use") {
    await tx.session.update({ where: { id: input.sessionId }, data: { claudeSubscriptionId: choice.subscriptionId } });
  }
};
