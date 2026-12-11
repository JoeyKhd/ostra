import type { Db } from "@ostra/db";
import { claudeSubscriptionIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, TaskId } from "@ostra/protocol";

import { requireProjectAccess } from "../access.ts";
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
      select: {
        id: true,
        projectId: true,
        project: { select: { access: true } },
        creatorMemberId: true,
        origin: true,
        claudeSubscriptionPinId: true,
        sessions: { where: { state: { in: ["starting", "running", "waiting", "idle"] } }, select: { state: true }, take: 1 },
      },
    });
    if (task === null) {
      return { ok: false, error: "not-found", message: "No such task" };
    }
    const projectId = projectIdSchema.parse(task.projectId);
    const access = requireProjectAccess(scope, { id: projectId, organizationId: scope.organizationId, access: task.project.access }, "read");
    if (!access.ok) {
      return access.code === "not-found"
        ? { ok: false, error: "not-found", message: "No such task" }
        : { ok: false, error: "forbidden", message: "You can't change which Claude subscription pays for this task." };
    }
    if (input.subscriptionId !== null) {
      const allowed = await allowedSubscriptionsInTx(tx, scope.organizationId, projectId, deps.clock.now());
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
