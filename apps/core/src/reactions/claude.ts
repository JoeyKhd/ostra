import type { Db } from "@ostra/db";
import { CLAUDE_TOKEN_EXPIRY_CRON, claudeTokenExpiryPass } from "@ostra/domain";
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

/** The daily pass's schedule: one tick a day however many replicas run. */
export const ensureClaudeTokenExpirySchedule = async (jobs: Pick<Jobs, "schedule">): Promise<void> => {
  await jobs.schedule("claude.token-expiry", "daily", CLAUDE_TOKEN_EXPIRY_CRON, {}, { singletonSeconds: 86_400 });
};
