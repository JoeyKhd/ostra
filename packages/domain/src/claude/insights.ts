import type { DbOrTx } from "@ostra/db";
import { memberIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, MemberId, OrganizationId, ProjectId, TaskId } from "@ostra/protocol";

import type { InsightPeriod } from "../insights/figures.ts";
import { totalTokens } from "../use-cases/spend.ts";

// What members' Claude subscriptions did (milestone 12, F-108, F-018/c14; spec section 15): Insights
// sums the turns of sessions with a payer per member, across all of a member's subscriptions and
// never per subscription, since a subscription's name and number are its member's own. A member's
// own Account › Claude shows ostra's share of one subscription's weekly window, to that member only.

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** One member's use of their subscriptions in a period. */
export type SubscriptionUse = {
  readonly memberId: MemberId;
  readonly tasks: number;
  readonly turns: number;
  /** Input, output, cache read and cache write: everything that passed through. */
  readonly tokens: number;
  /** Their tokens' share of every subscription turn's in the period, 0 to 1. */
  readonly shareOfTokens: number;
};

/** Per member, most tokens first: the turns their subscriptions paid in `period`, in one project's tasks when `projectId` names one. */
export const subscriptionUseByMember = async (db: DbOrTx, organizationId: OrganizationId, period: InsightPeriod, projectId: ProjectId | null = null): Promise<readonly SubscriptionUse[]> => {
  const turns = await db.turn.findMany({
    where: {
      organizationId,
      startedAt: { gte: new Date(period.start), lt: new Date(period.end) },
      session: { paidByMemberId: { not: null } },
      ...(projectId === null ? {} : { task: { projectId } }),
    },
    select: { taskId: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, session: { select: { paidByMemberId: true } } },
  });
  const byMember = new Map<string, { tasks: Set<string>; turns: number; tokens: number }>();
  let all = 0;
  for (const turn of turns) {
    const payer = turn.session.paidByMemberId;
    if (payer === null) {
      continue;
    }
    const sum = byMember.get(payer) ?? { tasks: new Set<string>(), turns: 0, tokens: 0 };
    const tokens = totalTokens(turn);
    sum.tasks.add(turn.taskId);
    sum.turns += 1;
    sum.tokens += tokens;
    all += tokens;
    byMember.set(payer, sum);
  }
  return [...byMember.entries()]
    .map(([memberId, sum]) => ({ memberId: memberIdSchema.parse(memberId), tasks: sum.tasks.size, turns: sum.turns, tokens: sum.tokens, shareOfTokens: all === 0 ? 0 : sum.tokens / all }))
    .sort((a, b) => b.tokens - a.tokens || a.memberId.localeCompare(b.memberId));
};

/** One task's part of a subscription's window. */
export type WindowTask = { readonly taskId: TaskId; readonly projectId: ProjectId; readonly turns: number; readonly tokens: number };

/** ostra's share of one subscription's weekly window, for its member alone. */
export type WindowShare = {
  /** The window's start: its weekly reset less seven days; the last seven days when no reset is known. */
  readonly since: number;
  readonly turns: number;
  readonly tokens: number;
  readonly tasks: number;
  /** The three tasks that used the most tokens. */
  readonly top: readonly WindowTask[];
};

/**
 * ostra's turns, tokens and tasks on one subscription since its weekly window began, the member's
 * own: `null` for a subscription that isn't `memberId`'s (or another organization's).
 */
export const ostraShareOfWindow = async (
  db: DbOrTx,
  input: { readonly organizationId: OrganizationId; readonly memberId: MemberId; readonly subscriptionId: ClaudeSubscriptionId; readonly now: number },
): Promise<WindowShare | null> => {
  const subscription = await db.claudeSubscription.findFirst({
    where: { id: input.subscriptionId, organizationId: input.organizationId, memberId: input.memberId },
    select: { sevenDayResetAt: true },
  });
  if (subscription === null) {
    return null;
  }
  const reset = subscription.sevenDayResetAt?.getTime() ?? null;
  // A reset in the past means a window began since: count from it, at most a week back.
  const since = reset === null ? input.now - WEEK_MS : reset > input.now ? reset - WEEK_MS : Math.max(reset, input.now - WEEK_MS);
  const turns = await db.turn.findMany({
    where: { organizationId: input.organizationId, claudeSubscriptionId: input.subscriptionId, startedAt: { gte: new Date(since) } },
    select: { taskId: true, projectId: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true },
  });
  const byTask = new Map<string, { projectId: string; turns: number; tokens: number }>();
  let tokens = 0;
  for (const turn of turns) {
    const sum = byTask.get(turn.taskId) ?? { projectId: turn.projectId, turns: 0, tokens: 0 };
    const used = totalTokens(turn);
    sum.turns += 1;
    sum.tokens += used;
    tokens += used;
    byTask.set(turn.taskId, sum);
  }
  const top = [...byTask.entries()]
    .map(([taskId, sum]) => ({ taskId: taskIdSchema.parse(taskId), projectId: projectIdSchema.parse(sum.projectId), turns: sum.turns, tokens: sum.tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.taskId.localeCompare(b.taskId))
    .slice(0, 3);
  return { since, turns: turns.length, tokens, tasks: byTask.size, top };
};
