import type { Db } from "@ostra/db";
import { CLAUDE_TOKEN_EXPIRY_CRON, claudeTokenExpiryPass, continueAfterLimitInTx } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, CommandOutbox, JobQueue } from "@ostra/domain";
import type { JobHandler, Jobs } from "@ostra/jobs";

// Members' Claude subscriptions (milestone 12, F-018; ticket 09): the worker of the daily
// `claude.token-expiry` pass and its schedule. The rules are the domain's (`claude/expiry.ts`);
// the worker is one call and a log line of counts, never a subscription's name or anything of a
// token.

export type ClaudeJobDeps = {
  readonly db: Db;
  readonly jobs: JobQueue;
  readonly outbox: CommandOutbox;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  /** `OSTRA_EMAIL_DELAY_SECONDS`, which the instance's saved delay overrides. */
  readonly emailDelaySeconds: number;
};

export const claudeTokenExpiryHandler =
  (deps: ClaudeJobDeps): JobHandler<"claude.token-expiry"> =>
  async (context) => {
    const pass = await claudeTokenExpiryPass(deps);
    context.logger.info("claude.token-expiry", { ending: pass.ending, ended: pass.ended });
  };

/**
 * `claude.continue` (ticket 11, F-018/c12): a task's wait at its subscriptions' limits reached its
 * reset, or a payer's subscription became usable. The choice runs again in the task's lock: the
 * next turn on the warm session or in a fresh box from the saved work, a queued task offered again,
 * a new wait, or none left. The log line carries the task's ID and the outcome only.
 */
export const claudeContinueHandler =
  (deps: Omit<ClaudeJobDeps, "emailDelaySeconds">): JobHandler<"claude.continue"> =>
  async (context) => {
    const { payload } = context;
    const outcome = await deps.db.$transaction((tx) => continueAfterLimitInTx(deps, tx, { organizationId: payload.organizationId, taskId: payload.taskId }));
    context.logger.info("claude.continue", { taskId: payload.taskId, outcome });
  };

/** The daily pass's schedule: one tick a day however many replicas run. */
export const ensureClaudeTokenExpirySchedule = async (jobs: Pick<Jobs, "schedule">): Promise<void> => {
  await jobs.schedule("claude.token-expiry", "daily", CLAUDE_TOKEN_EXPIRY_CRON, {}, { singletonSeconds: 86_400 });
};
