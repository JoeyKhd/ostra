import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { recordAgentEventInTx } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, JobQueue } from "@ostra/domain";
import type { RunnerEventFrame } from "@ostra/protocol";

import type { RunnerRef } from "../gateway/context.ts";

// A runner's word on its own agents (protocol minor 11, F-018, ADR 0062; ticket 10): Claude Code
// being prepared on it, ready (with its agent image's digest on `docker` and `kubernetes`), or
// failed with its reason. They come in a `runner-event` frame, outside any task. The domain keeps
// each on the runner's row before anything acts on it, audits a ready and a failed one, and wakes
// the tasks that wait for the runner (`recordAgentEventInTx`).

export type RunnerAgentsDeps = {
  readonly db: Db;
  readonly jobs: JobQueue;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly logger: Logger;
};

/** Applies an agent's preparation; answers `false` for any other runner event, which another reader takes. */
export const applyAgentRunnerEvent = async (deps: RunnerAgentsDeps, runner: RunnerRef, frame: RunnerEventFrame): Promise<boolean> => {
  const { event } = frame;
  if (event.kind !== "agent.preparing" && event.kind !== "agent.ready" && event.kind !== "agent.failed") {
    return false;
  }
  const recorded = await deps.db.$transaction((tx) =>
    recordAgentEventInTx(
      { jobs: deps.jobs, notices: deps.notices, audit: deps.audit, clock: deps.clock, logger: deps.logger },
      tx,
      { organizationId: runner.organizationId, runnerId: runner.runnerId, event },
    ),
  );
  if (!recorded) {
    deps.logger.warn("runner.agent-ignored", { runnerId: runner.runnerId, kind: event.kind });
  }
  return true;
};
