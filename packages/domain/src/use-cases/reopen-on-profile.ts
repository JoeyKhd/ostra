import { agentProfileIdSchema } from "@ostra/protocol";
import type { SessionId } from "@ostra/protocol";
import type { z } from "zod";

import type { Ports } from "../ports.ts";
import type { UseCaseResult } from "./common.ts";
import { reopenTask, reopenTaskInputSchema } from "./reopen.ts";
import type { ReopenTaskDeps, ReopenTaskResult } from "./reopen.ts";
import { stopTask } from "./stop-task.ts";

// Milestone 12 (F-018/c15, Q366; the maintainer, 2026-12-10): the needs-you's "Reopen on a profile
// paid by a key", as one call. When none of its starter's Claude subscriptions can pay, the task
// waits (it's still running, between turns); a member moves it to another profile they may use.
// In the caller's transaction, under a savepoint: the task stops if it's still working, then
// reopens on that profile, which it keeps. Either both happen or neither: a reopen that's refused
// (the profile, the spend cap, a ticket another task holds) rolls the stop back, so the task is
// never left stopped by this call.

export const reopenOnProfileInputSchema = reopenTaskInputSchema.extend({
  /** The profile it reopens on, which the member may use and isn't archived. */
  agentProfileId: agentProfileIdSchema,
});
export type ReopenOnProfileInput = z.infer<typeof reopenOnProfileInputSchema>;

type ReopenError = Exclude<ReopenTaskResult, { readonly ok: true }>["error"];

export type ReopenOnProfileResult = UseCaseResult<
  {
    readonly sessionId: SessionId;
    /** It was still working, so this call stopped it first. */
    readonly stopped: boolean;
  },
  ReopenError
>;

export type ReopenOnProfileDeps = ReopenTaskDeps & Pick<Ports, "outbox">;

export const reopenOnProfile = async (deps: ReopenOnProfileDeps, input: ReopenOnProfileInput): Promise<ReopenOnProfileResult> => {
  const { tx } = deps;
  const reopenDeps: ReopenTaskDeps = { ...deps, oneClick: true };
  await tx.$executeRaw`SAVEPOINT ostra_reopen_on_profile`;
  const rollBack = async <R,>(result: R): Promise<R> => {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT ostra_reopen_on_profile`;
    return result;
  };
  let reopened = await reopenTask(reopenDeps, input);
  let stopped = false;
  if (!reopened.ok && reopened.error === "not-reopenable") {
    // Still working (waiting between turns for a subscription that can pay): it stops first.
    const stop = await stopTask({ tx, scope: deps.scope, outbox: deps.outbox, notices: deps.notices, audit: deps.audit, clock: deps.clock, jobs: deps.jobs }, { taskId: input.taskId });
    if (!stop.ok) {
      return rollBack<ReopenOnProfileResult>({ ok: false, error: stop.error === "already-stopped" ? "not-reopenable" : stop.error, message: stop.message });
    }
    stopped = true;
    reopened = await reopenTask(reopenDeps, input);
  }
  if (!reopened.ok) {
    return rollBack<ReopenOnProfileResult>(reopened);
  }
  await tx.$executeRaw`RELEASE SAVEPOINT ostra_reopen_on_profile`;
  return { ok: true, sessionId: reopened.sessionId, stopped };
};
