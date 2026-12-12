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
  const grouped = await db.turn.groupBy({
    by: ["sessionId", "taskId"],
    where: {
      organizationId,
      startedAt: { gte: new Date(period.start), lt: new Date(period.end) },
      session: { paidByMemberId: { not: null } },
      ...(projectId === null ? {} : { task: { projectId } }),
    },
    _count: { _all: true },
    _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true },
  });
  if (grouped.length === 0) {
    return [];
  }
  const sessions = await db.session.findMany({
    where: { id: { in: grouped.map((row) => row.sessionId) }, organizationId, paidByMemberId: { not: null } },
    select: { id: true, paidByMemberId: true },
  });
  const payerBySession = new Map<string, string>();
  for (const session of sessions) {
    if (session.paidByMemberId !== null) {
      payerBySession.set(session.id, session.paidByMemberId);
    }
  }
  const byMember = new Map<string, { tasks: Set<string>; turns: number; tokens: number }>();
  let all = 0;
  for (const row of grouped) {
    const payer = payerBySession.get(row.sessionId);
    if (payer === undefined) {
      continue;
    }
    const sum = byMember.get(payer) ?? { tasks: new Set<string>(), turns: 0, tokens: 0 };
    const tokens = totalTokens({
      inputTokens: row._sum.inputTokens ?? 0,
      outputTokens: row._sum.outputTokens ?? 0,
      cacheReadTokens: row._sum.cacheReadTokens ?? 0,
      cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
    });
    sum.tasks.add(row.taskId);
    sum.turns += row._count._all;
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
 * ostra's turns, tokens and tasks on one organization subscription since its weekly window began.
 */
export const ostraShareOfWindow = async (
  db: DbOrTx,
  input: { readonly organizationId: OrganizationId; readonly memberId?: MemberId; readonly subscriptionId: ClaudeSubscriptionId; readonly now: number },
): Promise<WindowShare | null> => {
  const subscription = await db.claudeSubscription.findFirst({
    where: { id: input.subscriptionId, organizationId: input.organizationId },
    select: { sevenDayResetAt: true },
  });
  if (subscription === null) {
    return null;
  }
  const reset = subscription.sevenDayResetAt?.getTime() ?? null;
  // A reset in the past means a window began since: count from it, at most a week back.
  const since = reset === null ? input.now - WEEK_MS : reset > input.now ? reset - WEEK_MS : Math.max(reset, input.now - WEEK_MS);
  const grouped = await db.turn.groupBy({
    by: ["taskId", "projectId"],
    where: { organizationId: input.organizationId, claudeSubscriptionId: input.subscriptionId, startedAt: { gte: new Date(since) } },
    _count: { _all: true },
    _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true },
  });
  let turns = 0;
  let tokens = 0;
  const tasks = grouped.map((row) => {
    const used = totalTokens({
      inputTokens: row._sum.inputTokens ?? 0,
      outputTokens: row._sum.outputTokens ?? 0,
      cacheReadTokens: row._sum.cacheReadTokens ?? 0,
      cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
    });
    turns += row._count._all;
    tokens += used;
    return {
      taskId: taskIdSchema.parse(row.taskId),
      projectId: projectIdSchema.parse(row.projectId),
      turns: row._count._all,
      tokens: used,
    };
  });
  const top = tasks
    .sort((a, b) => b.tokens - a.tokens || a.taskId.localeCompare(b.taskId))
    .slice(0, 3);
  return { since, turns, tokens, tasks: grouped.length, top };
};
