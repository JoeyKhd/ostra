import type { Db } from "@ostra/db";
import { claudeSubscriptionIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, TaskId } from "@ostra/protocol";

import type { MemberScope } from "../access.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
import { allowedSubscriptionsInTx } from "./choice.ts";
import { afterSubscriptionTurnInTx } from "./moves.ts";
import type { MovesDeps } from "./moves.ts";

// A task's Paid by (milestone 12, F-018, spec section 4; tickets 08, 13): Automatic, or one pinned
// subscription of its starter's. Only the starter changes it; the pin must be one of theirs allowed
// for the task's project now; it applies from the next turn (an idle session moves at once, a
// running one after its turn), audited `claude.pin_changed` with IDs only.

export type SetPinResult = UseCaseResult<object, "not-found" | "forbidden" | "not-allowed">;

export const setTaskSubscriptionPin = async (
  deps: MovesDeps & { readonly db: Db },
  scope: MemberScope,
  input: { readonly taskId: TaskId; readonly subscriptionId: ClaudeSubscriptionId | null },
): Promise<SetPinResult> =>
  deps.db.$transaction(async (tx): Promise<SetPinResult> => {
    const task = await tx.task.findFirst({
      where: { id: input.taskId, organizationId: scope.organizationId },
      select: { id: true, projectId: true, creatorMemberId: true, origin: true, claudeSubscriptionPinId: true, sessions: { where: { state: { in: ["starting", "running", "waiting", "idle"] } }, select: { state: true }, take: 1 } },
    });
    if (task === null) {
      return { ok: false, error: "not-found", message: "No such task" };
    }
    if (task.creatorMemberId !== scope.memberId || task.origin === "automation") {
      return { ok: false, error: "forbidden", message: "Only the member who started the task chooses which of their Claude subscriptions pays." };
    }
    const projectId = projectIdSchema.parse(task.projectId);
    if (input.subscriptionId !== null) {
      const allowed = await allowedSubscriptionsInTx(tx, scope.organizationId, scope.memberId, projectId, deps.clock.now());
      if (!allowed.some((subscription) => subscription.id === input.subscriptionId)) {
        return { ok: false, error: "not-allowed", message: "That Claude subscription isn't used for this project, or it ended." };
      }
    }
    const from = task.claudeSubscriptionPinId === null ? null : claudeSubscriptionIdSchema.parse(task.claudeSubscriptionPinId);
    if (from === input.subscriptionId) {
      return { ok: true };
    }
    await tx.task.update({ where: { id: task.id }, data: { claudeSubscriptionPinId: input.subscriptionId } });
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "claude.pin_changed",
      entity: "task",
      entityId: input.taskId,
      data: { from, to: input.subscriptionId },
    });
    // From the next turn: a session between turns takes it now; a running one after its turn.
    if (task.sessions[0]?.state === "idle") {
      await afterSubscriptionTurnInTx(deps, tx, { organizationId: scope.organizationId, taskId: input.taskId });
    }
    await deps.notices.emitInTx(tx, { organizationId: scope.organizationId, projectId, entity: "task", entityId: input.taskId });
    return { ok: true };
  });
