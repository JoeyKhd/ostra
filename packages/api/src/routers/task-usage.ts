import { effortLevelFromDb } from "@ostra/db";
import { totalTokens, viewerPays } from "@ostra/domain";
import type { MemberScope, TokenCounts } from "@ostra/domain";
import { claudeSubscriptionIdSchema, sessionIdSchema, turnIdSchema } from "@ostra/protocol";
import type { TaskId } from "@ostra/protocol";

import type { ApiDeps } from "../trpc/context.ts";

// F-084 (ticket 39; ADR 0042, Q163): a task's tokens in four kinds, its spend and its agent time,
// in total and per turn, with the figures the key proxy estimated marked as estimates. Core keeps
// the figures on the turns as usage arrives (ticket 28); this reads them. Spend is `null` for tokens
// whose model has no price: the page then shows tokens and no dollars. Milestone 12 (F-018/c14):
// a turn a member's subscription paid says so, with no cost, and names its subscription to the
// payer alone.

/** A spend of zero on tokens that were used is a model with no price: no spend to show. */
const spendOf = (counts: TokenCounts, spentMicroUsd: number): number | null => (spentMicroUsd === 0 && totalTokens(counts) > 0 ? null : spentMicroUsd);

const counts = (figures: TokenCounts) => ({
  inputTokens: figures.inputTokens,
  outputTokens: figures.outputTokens,
  cacheReadTokens: figures.cacheReadTokens,
  cacheWriteTokens: figures.cacheWriteTokens,
});

export const loadUsageView = async (deps: ApiDeps, scope: MemberScope, task: { readonly id: TaskId; readonly creatorMemberId: string | null }) => {
  const organizationId = scope.organizationId;
  const taskId = task.id;
  const [row, sessions, turns] = await Promise.all([
    deps.db.task.findFirst({ where: { id: taskId, organizationId }, select: { id: true, spentMicroUsd: true } }),
    deps.db.session.findMany({
      where: { organizationId, taskId },
      select: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, reasoningTokens: true },
    }),
    deps.db.turn.findMany({
      where: { organizationId, taskId },
      orderBy: [{ startSeq: "asc" }],
      select: {
        id: true,
        sessionId: true,
        ordinal: true,
        startedAt: true,
        endedAt: true,
        inputTokens: true,
        outputTokens: true,
        cacheReadTokens: true,
        cacheWriteTokens: true,
        spentMicroUsd: true,
        estimated: true,
        agentMs: true,
        // F-137 (ADR 0066): each turn's level, the level it was asked for when the clamp moved it, and
        // the reasoning tokens the endpoint reported, a part of the output tokens.
        effort: true,
        effortAdjustedFrom: true,
        reasoningTokens: true,
        claudeSubscriptionId: true,
        claudeSubscriptionName: true,
        session: { select: { paidByMemberId: true } },
      },
    }),
  ]);
  if (row === null) {
    return null;
  }
  const tokens: TokenCounts = sessions.reduce<TokenCounts>(
    (sum, session) => ({
      inputTokens: sum.inputTokens + session.inputTokens,
      outputTokens: sum.outputTokens + session.outputTokens,
      cacheReadTokens: sum.cacheReadTokens + session.cacheReadTokens,
      cacheWriteTokens: sum.cacheWriteTokens + session.cacheWriteTokens,
    }),
    { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  );
  const pays = viewerPays(task, scope.memberId);
  return {
    totals: {
      ...counts(tokens),
      spentMicroUsd: spendOf(tokens, row.spentMicroUsd),
      agentMs: turns.reduce((sum, turn) => sum + (turn.agentMs ?? 0), 0),
      /** F-137: the reasoning tokens, a part of `outputTokens`. */
      reasoningTokens: sessions.reduce((sum, session) => sum + session.reasoningTokens, 0),
      /** Some of it was estimated by the key proxy. */
      estimated: turns.some((turn) => turn.estimated),
    },
    turns: turns.map((turn) => ({
      turnId: turnIdSchema.parse(turn.id),
      sessionId: sessionIdSchema.parse(turn.sessionId),
      ordinal: turn.ordinal,
      startedAt: turn.startedAt.getTime(),
      endedAt: turn.endedAt?.getTime() ?? null,
      ...counts(turn),
      spentMicroUsd: spendOf(turn, turn.spentMicroUsd),
      agentMs: turn.agentMs,
      estimated: turn.estimated,
      /** F-137: the level the turn ran at (`null` for a turn before milestone 4), and the one asked for when the clamp moved it. */
      effort: turn.effort === null ? null : effortLevelFromDb[turn.effort],
      adjustedFrom: turn.effortAdjustedFrom === null ? null : effortLevelFromDb[turn.effortAdjustedFrom],
      reasoningTokens: turn.reasoningTokens,
      /** Milestone 12: a member's subscription paid it (`on your Claude subscription`), never a cost. */
      onSubscription: turn.session.paidByMemberId !== null,
      /** Which one, by the name it ran under: to the payer only, `null` to anyone else. */
      subscription:
        pays && turn.claudeSubscriptionId !== null ? { id: claudeSubscriptionIdSchema.parse(turn.claudeSubscriptionId), name: turn.claudeSubscriptionName ?? "" } : null,
    })),
  };
};
