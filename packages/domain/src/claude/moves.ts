import { randomUUID } from "node:crypto";

import type { DbEnum, Tx } from "@ostra/db";
import { claudeLimitWindowFromDb } from "@ostra/db";
import {
  claudeSubscriptionIdSchema,
  clientMessageIdSchema,
  leaseEpochSchema,
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  runnerIdSchema,
  runnerLimits,
  sessionIdSchema,
  taskEventSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { ClaudeSubscriptionId, ClientMessageId, LeaseEpoch, MemberId, MessageIntent, OrganizationId, ProjectId, SessionId, SubscriptionWindow, TaskEventOf, TaskId } from "@ostra/protocol";

import type { Ports } from "../ports.ts";
import { loadMemberScopeInTx } from "../starts/bulk.ts";
import { createNeedsYouItemInTx, resolveNeedsYouItemsInTx } from "../use-cases/needs-you-items.ts";
import { reopenTask } from "../use-cases/reopen.ts";
import { appendServerEvent } from "../use-cases/server-events.ts";
import { chooseForTaskInTx, chooseSubscription, choiceSubscriptionOf, memberSubscriptionsOnInTx, organizationSubscriptionRowsInTx } from "./choice.ts";
import type { SubscriptionChoice, SubscriptionUnavailableReason } from "./choice.ts";

// Moving a task between its payer's subscriptions (milestone 12, F-018, spec section 5.6; tickets
// 08 and 11): at a limit (`turn.limited`), when one is gone (disconnected, ended, refused, the
// project taken out of its Use for, the member removed), when none is left, and when one is
// connected again. The choice (`choice.ts`) decides; this module writes what it decided: the
// session's subscription in use, `credentials.changed` to the lease's runner (a reference only),
// the thread's line (`subscription.moved`, IDs only), the task's wait at a limit and its
// continuation (`claude.continue`), and the needs-you item when none is left. Never another member's
// subscription, nor a key.

export type MovesDeps = Pick<Ports, "outbox" | "jobs" | "audit" | "notices" | "clock">;

const LIVE_SESSION_STATES = ["starting", "running", "waiting", "idle"] as const;

/** When a limit names no reset: one hour, then the choice checks it again (spec section 5.6). */
export const LIMIT_FALLBACK_MS = 60 * 60 * 1000;

/** ostra's own line when the task carries on after a move or a reset (spec section 4). */
export const CONTINUE_LINE = "Carry on from where you stopped.";
export const CONTINUE_AFTER_RESET_LINE = "Your Claude usage limit has reset. Carry on from where you stopped.";

type TaskFacts = {
  readonly id: TaskId;
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly payer: MemberId | null;
  readonly pinId: ClaudeSubscriptionId | null;
};

const taskFactsSelect = { id: true, organizationId: true, projectId: true, creatorMemberId: true, origin: true, claudeSubscriptionPinId: true } as const;

const taskFactsOf = (row: {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly creatorMemberId: string | null;
  readonly origin: DbEnum.TaskOrigin;
  readonly claudeSubscriptionPinId: string | null;
}): TaskFacts => ({
  id: taskIdSchema.parse(row.id),
  organizationId: organizationIdSchema.parse(row.organizationId),
  projectId: projectIdSchema.parse(row.projectId),
  payer: row.creatorMemberId === null ? null : memberIdSchema.parse(row.creatorMemberId),
  pinId: row.claudeSubscriptionPinId === null ? null : claudeSubscriptionIdSchema.parse(row.claudeSubscriptionPinId),
});

/** The task's live subscription session, if it has one. */
const liveSubscriptionSessionInTx = (tx: Tx, taskId: TaskId) =>
  tx.session.findFirst({
    where: { taskId, state: { in: [...LIVE_SESSION_STATES] }, paidByMemberId: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { id: true, state: true, claudeSubscriptionId: true, paidByMemberId: true },
  });

/** The thread's line (`subscription.moved`), on the task's latest session. */
type MovedLine = {
  readonly change: "moved-on" | "waiting" | "continued" | "pin-cleared" | "unavailable";
  readonly from: ClaudeSubscriptionId | null;
  readonly to: ClaudeSubscriptionId | null;
  readonly window: SubscriptionWindow | null;
  readonly resetAt: number | null;
  readonly unavailable: SubscriptionUnavailableReason | null;
};

const lineInTx = async (tx: Tx, task: TaskFacts, now: number, line: MovedLine): Promise<void> => {
  const session = await tx.session.findFirst({ where: { taskId: task.id }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], select: { id: true } });
  if (session === null) {
    return;
  }
  await appendServerEvent(tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    sessionId: sessionIdSchema.parse(session.id),
    at: now,
    event: {
      kind: "subscription.moved",
      change: line.change,
      fromSubscriptionId: line.from,
      toSubscriptionId: line.to,
      window: line.window,
      resetAt: line.resetAt,
      unavailable: line.unavailable,
    },
  });
};

/** `credentials.changed { taskId }` to the runner holding the task's lease: a reference, never a token. */
export const sendCredentialsChangedInTx = async (deps: Pick<MovesDeps, "outbox" | "clock">, tx: Tx, task: Pick<TaskFacts, "id" | "organizationId" | "projectId">): Promise<boolean> => {
  const lease = await tx.lease.findFirst({ where: { taskId: task.id, state: "active" }, select: { runnerId: true } });
  if (lease === null) {
    return false;
  }
  await deps.outbox.enqueueInTx(tx, task.organizationId, runnerIdSchema.parse(lease.runnerId), {
    kind: "credentials.changed",
    body: { taskId: task.id },
    notAfter: deps.clock.now() + runnerLimits.offerTimeoutMs,
    task: { taskId: task.id, projectId: task.projectId },
  });
  return true;
};

const noticeInTx = (deps: Pick<MovesDeps, "notices">, tx: Tx, task: TaskFacts): Promise<void> =>
  deps.notices.emitInTx(tx, { organizationId: task.organizationId, projectId: task.projectId, entity: "task", entityId: task.id });

/** Points the live session at `to`, and tells the runner when it changed. */
const useSubscriptionInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, sessionId: string, from: string | null, to: ClaudeSubscriptionId): Promise<boolean> => {
  if (from === to) {
    return false;
  }
  await tx.session.update({ where: { id: sessionId }, data: { claudeSubscriptionId: to } });
  await sendCredentialsChangedInTx(deps, tx, task);
  return true;
};

/** ostra's own message starting the next turn in the live session. */
const startNextTurnInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, sessionId: SessionId, text: string, fallbackMemberId?: string | null): Promise<boolean> => {
  const lease = await tx.lease.findFirst({ where: { taskId: task.id, state: "active" }, select: { runnerId: true } });
  const actorId = task.payer ?? (fallbackMemberId === undefined || fallbackMemberId === null ? null : memberIdSchema.parse(fallbackMemberId));
  if (lease === null || actorId === null) {
    return false;
  }
  const now = deps.clock.now();
  const clientMessageId = clientMessageIdSchema.parse(randomUUID());
  await appendServerEvent(tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    sessionId,
    at: now,
    event: { kind: "user.message", memberId: actorId, clientMessageId, text, delivery: "queued", intent: "message" },
  });
  await deps.outbox.enqueueInTx(tx, task.organizationId, runnerIdSchema.parse(lease.runnerId), {
    kind: "steer",
    body: { sessionId, clientMessageId, text, delivery: "queue", intent: "message" },
    notAfter: now + runnerLimits.offerTimeoutMs,
    task: { taskId: task.id, projectId: task.projectId },
  });
  return true;
};

// ---------- the wait ----------

/** Sets the task's wait at a limit, and its continuation at the reset. */
const waitInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, choice: Extract<SubscriptionChoice, { readonly kind: "wait" }>, from: ClaudeSubscriptionId | null): Promise<void> => {
  const now = deps.clock.now();
  const current = await tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { limitResetAt: true } });
  await tx.task.update({ where: { id: task.id }, data: { limitResetAt: new Date(choice.resetAt), limitWindow: claudeLimitWindowFromDb[choice.window] } });
  if (current.limitResetAt?.getTime() !== choice.resetAt) {
    await lineInTx(tx, task, now, { change: "waiting", from, to: choice.subscriptionId, window: choice.window, resetAt: choice.resetAt, unavailable: null });
  }
  await deps.jobs.enqueueInTx(tx, "claude.continue", { organizationId: task.organizationId, taskId: task.id, at: choice.resetAt }, { startAfterMs: Math.max(0, choice.resetAt - now) });
  await noticeInTx(deps, tx, task);
};

/** Clears the task's wait (Stop, or the continuation). */
export const clearLimitWaitInTx = async (tx: Tx, taskId: TaskId): Promise<void> => {
  await tx.task.updateMany({ where: { id: taskId, limitResetAt: { not: null } }, data: { limitResetAt: null, limitWindow: null } });
  await tx.usageLimitHeldTurn.updateMany({ where: { taskId, releasedAt: null }, data: { releasedAt: new Date() } });
};

// ---------- none left ----------

/**
 * `noSubscriptionLeft` (spec section 5.6): the task waits after its turn with a
 * `subscription_unavailable` needs-you item for the payer (the driver's audience), or for the
 * project's members when the payer left (Q375). Nothing moves it to another member or a key.
 */
export const noSubscriptionLeftInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, reason: SubscriptionUnavailableReason): Promise<void> => {
  const now = deps.clock.now();
  const payerActive = task.payer !== null && (await tx.member.count({ where: { id: task.payer, organizationId: task.organizationId, state: "active" } })) > 0;
  await createNeedsYouItemInTx(deps, tx, {
    organizationId: task.organizationId,
    projectId: task.projectId,
    taskId: task.id,
    reason: "subscription_unavailable",
    audience: payerActive ? "driver" : "project_members",
  });
  await lineInTx(tx, task, now, { change: "unavailable", from: null, to: null, window: null, resetAt: null, unavailable: reason });
  await noticeInTx(deps, tx, task);
};

// ---------- a subscription gone ----------

export type GoneReason = "disconnected" | "ended" | "refused" | "descoped" | "member-removed";

/** A task using a subscription, and where it goes next: for the disconnect's dialog. */
export type SubscriptionUser = {
  readonly taskId: TaskId;
  readonly projectId: ProjectId;
  readonly next: { readonly kind: "subscription"; readonly subscriptionId: ClaudeSubscriptionId } | { readonly kind: "wait"; readonly resetAt: number } | { readonly kind: "none-left"; readonly reason: SubscriptionUnavailableReason };
};

/** The choice for a task with one subscription taken away. */
const choiceWithoutInTx = async (tx: Tx, task: TaskFacts, without: ClaudeSubscriptionId, now: number): Promise<SubscriptionChoice> => {
  const switchOn = await memberSubscriptionsOnInTx(tx, task.organizationId);
  const rows = await organizationSubscriptionRowsInTx(tx, task.organizationId);
  return chooseSubscription({
    switchOn,
    payer: task.payer,
    subscriptions: rows.filter((row) => row.id !== without).map((row) => choiceSubscriptionOf(row, task.projectId, now)),
    pinId: task.pinId === without ? null : task.pinId,
    now,
  });
};

const nextOf = (choice: SubscriptionChoice): SubscriptionUser["next"] => {
  switch (choice.kind) {
    case "use":
      return { kind: "subscription", subscriptionId: choice.subscriptionId };
    case "wait":
      return { kind: "wait", resetAt: choice.resetAt };
    case "unavailable":
      return { kind: "none-left", reason: choice.reason };
    default:
      return choice satisfies never;
  }
};

/** The tasks whose live session uses a subscription, or which pin it, with where each goes without it. */
export const subscriptionsUsingInTx = async (tx: Tx, organizationId: OrganizationId, subscriptionId: ClaudeSubscriptionId, now: number): Promise<readonly SubscriptionUser[]> => {
  const tasks = await tx.task.findMany({
    where: {
      organizationId,
      OR: [{ claudeSubscriptionPinId: subscriptionId }, { sessions: { some: { claudeSubscriptionId: subscriptionId, state: { in: [...LIVE_SESSION_STATES] } } } }],
    },
    select: taskFactsSelect,
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  const users: SubscriptionUser[] = [];
  for (const row of tasks) {
    const task = taskFactsOf(row);
    users.push({ taskId: task.id, projectId: task.projectId, next: nextOf(await choiceWithoutInTx(tx, task, subscriptionId, now)) });
  }
  return users;
};

/**
 * `subscriptionGone(subscription, reason)` (spec section 5.6), called before the row is deleted or
 * after it's ended: a pin on it is cleared and the task goes Automatic, the thread saying so (Q379).
 * A disconnect, or the member's removal, moves each live session using it at once (the next
 * subscription, the wait, or none left after its turn); ended, refused and descoped reach the
 * session at its next turn, through the choice.
 */
export const subscriptionGoneInTx = async (
  deps: MovesDeps,
  tx: Tx,
  input: {
    readonly organizationId: OrganizationId;
    readonly subscriptionId: ClaudeSubscriptionId;
    readonly reason: GoneReason;
    /** `descoped`: the projects its Use for still takes, whose tasks keep their pin. */
    readonly keptProjects?: readonly ProjectId[];
  },
): Promise<void> => {
  const now = deps.clock.now();
  const pinned = await tx.task.findMany({
    where: {
      organizationId: input.organizationId,
      claudeSubscriptionPinId: input.subscriptionId,
      ...(input.keptProjects === undefined ? {} : { projectId: { notIn: [...input.keptProjects] } }),
    },
    select: taskFactsSelect,
  });
  for (const row of pinned) {
    const task = taskFactsOf(row);
    await tx.task.update({ where: { id: task.id }, data: { claudeSubscriptionPinId: null } });
    await deps.audit.recordInTx(tx, {
      organizationId: task.organizationId,
      projectId: task.projectId,
      actor: { kind: "system", id: null },
      action: "claude.pin_changed",
      entity: "task",
      entityId: task.id,
      data: { from: input.subscriptionId, to: null, reason: input.reason },
    });
    await lineInTx(tx, task, now, { change: "pin-cleared", from: input.subscriptionId, to: null, window: null, resetAt: null, unavailable: null });
  }
  if (input.reason !== "disconnected" && input.reason !== "member-removed") {
    return;
  }
  const using = await tx.session.findMany({
    where: { organizationId: input.organizationId, claudeSubscriptionId: input.subscriptionId, state: { in: [...LIVE_SESSION_STATES] } },
    select: { id: true, task: { select: taskFactsSelect } },
  });
  for (const session of using) {
    const task = { ...taskFactsOf(session.task), pinId: null };
    const choice = await choiceWithoutInTx(tx, task, input.subscriptionId, now);
    switch (choice.kind) {
      case "use":
        await useSubscriptionInTx(deps, tx, task, session.id, input.subscriptionId, choice.subscriptionId);
        await lineInTx(tx, task, now, { change: "moved-on", from: input.subscriptionId, to: choice.subscriptionId, window: null, resetAt: null, unavailable: null });
        await deps.audit.recordInTx(tx, {
          organizationId: task.organizationId,
          projectId: task.projectId,
          actor: { kind: "system", id: null },
          action: "claude.moved_on",
          entity: "task",
          entityId: task.id,
          data: { from: input.subscriptionId, to: choice.subscriptionId, reason: input.reason },
        });
        break;
      case "wait":
        await tx.session.update({ where: { id: session.id }, data: { claudeSubscriptionId: choice.subscriptionId } });
        await sendCredentialsChangedInTx(deps, tx, task);
        await waitInTx(deps, tx, task, choice, input.subscriptionId);
        break;
      case "unavailable":
        // The turn finishes; the next one isn't started (the gate holds it), and the item says why.
        await noSubscriptionLeftInTx(deps, tx, task, choice.reason);
        break;
      default:
        choice satisfies never;
    }
    await noticeInTx(deps, tx, task);
  }
};

/**
 * An organization subscription became usable (connected, renewed, its Use for widened): every task
 * in the organization that has none left, or waits at a limit, is looked at again by the continuation now.
 */
export const subscriptionConnectedInTx = async (deps: Pick<MovesDeps, "jobs" | "clock">, tx: Tx, organizationId: OrganizationId): Promise<void> => {
  const now = deps.clock.now();
  const waiting = await tx.task.findMany({
    where: {
      organizationId,
      OR: [{ limitResetAt: { not: null } }, { needsYouItems: { some: { reason: "subscription_unavailable", state: "open" } } }, { state: "queued", dispatchWait: { path: ["code"], equals: "subscription-unavailable" } }],
    },
    select: { id: true },
    take: 500,
  });
  for (const task of waiting) {
    await deps.jobs.enqueueInTx(tx, "claude.continue", { organizationId, taskId: taskIdSchema.parse(task.id), at: now });
  }
};

/** The tasks whose session a member's subscription pays and which is live: the switch's dialog counts them. */
export const liveSubscriptionSessionsInTx = (tx: Pick<Tx, "session">, organizationId: OrganizationId) =>
  tx.session.findMany({
    where: { organizationId, paidByMemberId: { not: null }, state: { in: [...LIVE_SESSION_STATES] } },
    select: { state: true, task: { select: taskFactsSelect } },
    take: 1000,
  });

/**
 * The organization's switch turned (spec section 5.6, F-018/c10). Off: a session between turns
 * waits now with the needs-you (`noSubscriptionLeft`, switch-off); a turn going finishes, and waits
 * after it (ingest's `afterSubscriptionTurnInTx`); a queued one is held by the gate. Nobody's tokens
 * are touched. On: every task that waits for a subscription is looked at again by the continuation.
 */
export const subscriptionsSwitchedInTx = async (deps: MovesDeps, tx: Tx, organizationId: OrganizationId, on: boolean): Promise<void> => {
  const now = deps.clock.now();
  if (!on) {
    for (const session of await liveSubscriptionSessionsInTx(tx, organizationId)) {
      const task = taskFactsOf(session.task);
      if (session.state === "idle" && (await tx.needsYouItem.count({ where: { taskId: task.id, reason: "subscription_unavailable", state: "open" } })) === 0) {
        await noSubscriptionLeftInTx(deps, tx, task, "switch-off");
      }
    }
    return;
  }
  const waiting = await tx.task.findMany({
    where: {
      organizationId,
      OR: [{ needsYouItems: { some: { reason: "subscription_unavailable", state: "open" } } }, { state: "queued", dispatchWait: { path: ["code"], equals: "subscription-unavailable" } }],
    },
    select: { id: true },
    take: 1000,
  });
  for (const task of waiting) {
    await deps.jobs.enqueueInTx(tx, "claude.continue", { organizationId, taskId: taskIdSchema.parse(task.id), at: now });
  }
};

// ---------- at a limit ----------

/** The reset a limit binds until: the reply's, else the subscription's latest for that window, else an hour (spec section 5.6). */
export const limitResetOf = (
  input: { readonly resetAt: number | null; readonly window: SubscriptionWindow },
  figures: { readonly fiveHourResetAt: Date | null; readonly sevenDayResetAt: Date | null },
  now: number,
): number => {
  if (input.resetAt !== null && input.resetAt > now) {
    return input.resetAt;
  }
  const known = input.window === "five_hour" ? figures.fiveHourResetAt : input.window === "other" ? null : figures.sevenDayResetAt;
  return known !== null && known.getTime() > now ? known.getTime() : now + LIMIT_FALLBACK_MS;
};

export type TurnLimitedOutcome = "moved-on" | "waiting" | "none-left" | "ignored";

/**
 * `turn.limited { subscriptionId, window, resetAt }` (core's, ticket 11): that subscription's limit
 * (audited `claude.limit_reached` once per subscription and reset), then the choice: another allowed
 * one (Automatic) → the session moves (`credentials.changed`), the thread's line, and the next turn
 * at once with ostra's line, audited `claude.moved_on`; none, or pinned → the task waits until the
 * earliest reset, continued then by `claude.continue`.
 */
export const recordTurnLimitedInTx = async (
  deps: MovesDeps,
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly taskId: TaskId; readonly subscriptionId: ClaudeSubscriptionId; readonly window: SubscriptionWindow; readonly resetAt: number | null },
): Promise<TurnLimitedOutcome> => {
  const now = deps.clock.now();
  const subscription = await tx.claudeSubscription.findFirst({
    where: { id: input.subscriptionId, organizationId: input.organizationId },
    select: { id: true, limitedUntil: true, fiveHourResetAt: true, sevenDayResetAt: true },
  });
  const row = await tx.task.findFirst({ where: { id: input.taskId, organizationId: input.organizationId }, select: taskFactsSelect });
  if (row === null) {
    return "ignored";
  }
  const task = taskFactsOf(row);
  if (subscription !== null) {
    const resetAt = limitResetOf(input, subscription, now);
    const already = subscription.limitedUntil !== null && subscription.limitedUntil.getTime() === resetAt;
    await tx.claudeSubscription.update({ where: { id: subscription.id }, data: { limitedUntil: new Date(resetAt), limitWindow: claudeLimitWindowFromDb[input.window] } });
    if (!already) {
      await deps.audit.recordInTx(tx, {
        organizationId: input.organizationId,
        projectId: null,
        actor: { kind: "system", id: null },
        action: "claude.limit_reached",
        entity: "claude-subscription",
        entityId: input.subscriptionId,
        data: { window: input.window, resetAt },
      });
    }
  }
  const session = await liveSubscriptionSessionInTx(tx, task.id);
  if (session === null) {
    return "ignored";
  }
  const choice = await chooseForTaskInTx(tx, task.organizationId, task, now);
  switch (choice.kind) {
    case "use": {
      await useSubscriptionInTx(deps, tx, task, session.id, session.claudeSubscriptionId, choice.subscriptionId);
      await lineInTx(tx, task, now, { change: "moved-on", from: input.subscriptionId, to: choice.subscriptionId, window: input.window, resetAt: null, unavailable: null });
      await deps.audit.recordInTx(tx, {
        organizationId: task.organizationId,
        projectId: task.projectId,
        actor: { kind: "system", id: null },
        action: "claude.moved_on",
        entity: "task",
        entityId: task.id,
        data: { from: input.subscriptionId, to: choice.subscriptionId, window: input.window },
      });
      // Held messages first, else ostra's own line.
      if (!(await releaseUsageHeldTurnsInTx(deps, tx, task, sessionIdSchema.parse(session.id)))) {
        await startNextTurnInTx(deps, tx, task, sessionIdSchema.parse(session.id), CONTINUE_LINE, session.paidByMemberId);
      }
      await noticeInTx(deps, tx, task);
      return "moved-on";
    }
    case "wait":
      if (session.claudeSubscriptionId !== choice.subscriptionId) {
        await useSubscriptionInTx(deps, tx, task, session.id, session.claudeSubscriptionId, choice.subscriptionId);
      }
      await waitInTx(deps, tx, task, choice, input.subscriptionId);
      return "waiting";
    case "unavailable":
      await noSubscriptionLeftInTx(deps, tx, task, choice.reason);
      return "none-left";
    default:
      return choice satisfies never;
  }
};

// ---------- held turns and the continuation ----------

/** Holds a turn while the task waits at a limit, or has no subscription (`heldForUsageLimit`). */
export const holdForUsageLimitInTx = async (
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly projectId: ProjectId; readonly taskId: TaskId; readonly origin: DbEnum.HeldTurnOrigin; readonly pendingMessageSeq: number | null; readonly now: number },
): Promise<void> => {
  await tx.usageLimitHeldTurn.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: input.taskId,
      origin: input.origin,
      pendingMessageSeq: input.pendingMessageSeq,
      heldAt: new Date(input.now),
    },
  });
};

/**
 * The task's held turns, oldest first, sent into the live session: each held message steered as it
 * would have been. `true` when one went.
 */
const releaseUsageHeldTurnsInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, sessionId: SessionId): Promise<boolean> => {
  const held = await tx.usageLimitHeldTurn.findMany({ where: { taskId: task.id, releasedAt: null }, orderBy: [{ heldAt: "asc" }, { id: "asc" }] });
  if (held.length === 0) {
    return false;
  }
  const now = deps.clock.now();
  const lease = await tx.lease.findFirst({ where: { taskId: task.id, state: "active" }, select: { runnerId: true } });
  let sent = false;
  for (const turn of held) {
    await tx.usageLimitHeldTurn.update({ where: { id: turn.id }, data: { releasedAt: new Date(now) } });
    if (turn.pendingMessageSeq === null || lease === null) {
      continue;
    }
    const event = await tx.event.findFirst({ where: { taskId: task.id, seq: turn.pendingMessageSeq }, select: { payload: true } });
    const message = heldMessageOf(event?.payload);
    if (message === null) {
      continue;
    }
    await deps.outbox.enqueueInTx(tx, task.organizationId, runnerIdSchema.parse(lease.runnerId), {
      kind: "steer",
      body: { sessionId, clientMessageId: message.clientMessageId, text: message.text.slice(0, runnerLimits.steerTextMaxChars), delivery: "queue", intent: message.intent },
      notAfter: now + runnerLimits.offerTimeoutMs,
      task: { taskId: task.id, projectId: task.projectId },
    });
    sent = true;
  }
  return sent;
};

/** A held member message's text, ID and intent (a PR comment, keep working, ...), from its stored event. */
const heldMessageOf = (payload: unknown): { readonly clientMessageId: ClientMessageId; readonly text: string; readonly intent: MessageIntent } | null => {
  const parsed = taskEventSchema.safeParse(payload);
  if (!parsed.success || parsed.data.kind !== "user.message") {
    return null;
  }
  return { clientMessageId: parsed.data.clientMessageId, text: parsed.data.text, intent: parsed.data.intent ?? "message" };
};

export type ContinueOutcome = "continued" | "reopened" | "reopen-refused" | "still-waiting" | "none-left" | "queued" | "nothing-to-do";

/**
 * The continuation when the warm box stopped meanwhile (its idle rule, spec section 4): the task
 * reopens as its payer from the session's saved work, in a fresh box, with the held turns' messages
 * replayed, else ostra's continue line. A task that only had none left, with nothing held, had
 * nothing cut short: it waits for a member as before.
 */
const reopenFromSavedWorkInTx = async (deps: MovesDeps, tx: Tx, task: TaskFacts, waited: boolean): Promise<ContinueOutcome> => {
  const now = deps.clock.now();
  const held = await tx.usageLimitHeldTurn.count({ where: { taskId: task.id, releasedAt: null } });
  await tx.usageLimitHeldTurn.updateMany({ where: { taskId: task.id, releasedAt: null }, data: { releasedAt: new Date(now) } });
  const latestPaid =
    task.payer ??
    (await tx.session
      .findFirst({ where: { taskId: task.id, paidByMemberId: { not: null } }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], select: { paidByMemberId: true } })
      .then((s) => (s?.paidByMemberId === undefined || s.paidByMemberId === null ? null : memberIdSchema.parse(s.paidByMemberId))));
  const scope = latestPaid === null ? null : await loadMemberScopeInTx(tx, task.organizationId, latestPaid);
  if ((!waited && held === 0) || scope === null) {
    await noticeInTx(deps, tx, task);
    return "continued";
  }
  const reopened = await reopenTask(
    {
      tx,
      scope,
      jobs: deps.jobs,
      notices: deps.notices,
      audit: deps.audit,
      clock: deps.clock,
      carryOn: { text: CONTINUE_AFTER_RESET_LINE },
      keepDriver: true,
      credit: false,
      readTicketChanges: false,
    },
    { taskId: task.id, clientMessageId: clientMessageIdSchema.parse(randomUUID()) },
  );
  await noticeInTx(deps, tx, task);
  return reopened.ok ? "reopened" : "reopen-refused";
};

/**
 * `claude.continue` (spec section 5.6): at the reset, or when a payer's subscription became usable,
 * the choice runs again. `use` → the wait cleared, the needs-you resolved, the session on the chosen
 * one (back on Work once Work has reset), and the next turn: the held turns, else ostra's line after
 * a limit, in the live session, or in a fresh box from the saved work when the box stopped; a queued
 * task is offered again. `wait` → a new wait (never a loop faster than a reset). `unavailable` →
 * none left.
 */
export const continueAfterLimitInTx = async (deps: MovesDeps, tx: Tx, input: { readonly organizationId: OrganizationId; readonly taskId: TaskId }): Promise<ContinueOutcome> => {
  const now = deps.clock.now();
  await tx.$queryRaw`SELECT 1 FROM "task" WHERE "id" = ${input.taskId} FOR UPDATE`;
  const row = await tx.task.findFirst({
    where: { id: input.taskId, organizationId: input.organizationId },
    select: { ...taskFactsSelect, state: true, limitResetAt: true, leaseEpoch: true, dispatchWait: true },
  });
  if (row === null) {
    return "nothing-to-do";
  }
  const task = taskFactsOf(row);
  const queued = row.state === "queued" ? await tx.session.findFirst({ where: { taskId: task.id, state: "starting" }, select: { id: true } }) : null;
  const session = await liveSubscriptionSessionInTx(tx, task.id);
  const openItem = await tx.needsYouItem.count({ where: { taskId: task.id, reason: "subscription_unavailable", state: "open" } });
  if (row.limitResetAt === null && openItem === 0 && queued === null) {
    return "nothing-to-do";
  }
  const choice = await chooseForTaskInTx(tx, task.organizationId, task, now);
  switch (choice.kind) {
    case "wait":
      await waitInTx(deps, tx, task, choice, session?.claudeSubscriptionId === null || session === null ? null : claudeSubscriptionIdSchema.parse(session.claudeSubscriptionId));
      return "still-waiting";
    case "unavailable":
      if (openItem === 0) {
        await noSubscriptionLeftInTx(deps, tx, task, choice.reason);
      }
      return "none-left";
    case "use":
      break;
    default:
      return choice satisfies never;
  }
  const waited = row.limitResetAt !== null;
  await tx.task.update({ where: { id: task.id }, data: { limitResetAt: null, limitWindow: null } });
  await resolveNeedsYouItemsInTx(deps, tx, { taskId: task.id, reason: "subscription_unavailable" }, { state: "dismissed", at: new Date(now), byMemberId: null });
  if (queued !== null) {
    await tx.usageLimitHeldTurn.updateMany({ where: { taskId: task.id, releasedAt: null }, data: { releasedAt: new Date(now) } });
    await deps.jobs.enqueueInTx(tx, "task.dispatch", {
      organizationId: task.organizationId,
      taskId: task.id,
      sessionId: sessionIdSchema.parse(queued.id),
      leaseEpoch: leaseEpochOf(row.leaseEpoch + 1),
    });
    await noticeInTx(deps, tx, task);
    return "queued";
  }
  if (session === null) {
    return reopenFromSavedWorkInTx(deps, tx, task, waited);
  }
  const from = session.claudeSubscriptionId === null ? null : claudeSubscriptionIdSchema.parse(session.claudeSubscriptionId);
  await useSubscriptionInTx(deps, tx, task, session.id, session.claudeSubscriptionId, choice.subscriptionId);
  await lineInTx(tx, task, now, { change: "continued", from, to: choice.subscriptionId, window: null, resetAt: null, unavailable: null });
  // The held turns go first, whichever wait held them; after a limit cut a turn short, ostra's line.
  if (!(await releaseUsageHeldTurnsInTx(deps, tx, task, sessionIdSchema.parse(session.id))) && waited) {
    await startNextTurnInTx(deps, tx, task, sessionIdSchema.parse(session.id), CONTINUE_AFTER_RESET_LINE, session.paidByMemberId);
  }
  await noticeInTx(deps, tx, task);
  return "continued";
};

const leaseEpochOf = (value: number): LeaseEpoch => leaseEpochSchema.parse(value);

// ---------- after a turn, and the runner's reports ----------

/**
 * The choice after each turn of a subscription session (ticket 11): the subscription the next turn
 * uses (a pin changed meanwhile, the order or Use for changed, one ended or refused, Work reset),
 * moved now so `credentials.changed` reaches the runner before the next turn; a wait; or none left
 * (the switch turned off, every one gone), after which the gate holds the next turn.
 */
export const afterSubscriptionTurnInTx = async (deps: MovesDeps, tx: Tx, input: { readonly organizationId: OrganizationId; readonly taskId: TaskId }): Promise<void> => {
  const row = await tx.task.findFirst({ where: { id: input.taskId, organizationId: input.organizationId }, select: { ...taskFactsSelect, limitResetAt: true } });
  const session = row === null ? null : await liveSubscriptionSessionInTx(tx, taskIdSchema.parse(row.id));
  if (row === null || session === null) {
    return;
  }
  const task = taskFactsOf(row);
  const now = deps.clock.now();
  const choice = await chooseForTaskInTx(tx, task.organizationId, task, now);
  switch (choice.kind) {
    case "use":
      if (await useSubscriptionInTx(deps, tx, task, session.id, session.claudeSubscriptionId, choice.subscriptionId)) {
        const from = session.claudeSubscriptionId === null ? null : claudeSubscriptionIdSchema.parse(session.claudeSubscriptionId);
        await lineInTx(tx, task, now, { change: "moved-on", from, to: choice.subscriptionId, window: null, resetAt: null, unavailable: null });
      }
      return;
    case "wait":
      if (row.limitResetAt?.getTime() !== choice.resetAt) {
        await useSubscriptionInTx(deps, tx, task, session.id, session.claudeSubscriptionId, choice.subscriptionId);
        await waitInTx(deps, tx, task, choice, null);
      }
      return;
    case "unavailable":
      if ((await tx.needsYouItem.count({ where: { taskId: task.id, reason: "subscription_unavailable", state: "open" } })) === 0) {
        await noSubscriptionLeftInTx(deps, tx, task, choice.reason);
      }
      return;
    default:
      choice satisfies never;
  }
};

/** The organization's subscription named by a runner's report, or `null`. */
const reportedSubscriptionInTx = (tx: Tx, organizationId: OrganizationId, subscriptionId: ClaudeSubscriptionId) =>
  tx.claudeSubscription.findFirst({ where: { id: subscriptionId, organizationId }, select: { id: true, usageAt: true, endedAt: true } });

/**
 * `subscription.usage` (ticket 11, F-018/c11): the subscription's figures, the latest by the reply's
 * time; an older report never overwrites a newer one. Never in a log line.
 */
export const recordSubscriptionUsageInTx = async (
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly payer: string | null; readonly event: TaskEventOf<"subscription.usage">; readonly at: number },
): Promise<boolean> => {
  const row = await reportedSubscriptionInTx(tx, input.organizationId, input.event.subscriptionId);
  if (row === null || (row.usageAt !== null && row.usageAt.getTime() > input.at)) {
    return false;
  }
  const { fiveHour, sevenDay } = input.event;
  await tx.claudeSubscription.update({
    where: { id: row.id },
    data: {
      fiveHourUsed: fiveHour?.used ?? null,
      fiveHourResetAt: fiveHour?.resetAt === null || fiveHour === null ? null : new Date(fiveHour.resetAt),
      sevenDayUsed: sevenDay?.used ?? null,
      sevenDayResetAt: sevenDay?.resetAt === null || sevenDay === null ? null : new Date(sevenDay.resetAt),
      usageStatus: input.event.status,
      overageInUse: input.event.overageInUse,
      usageAt: new Date(input.at),
    },
  });
  return true;
};

/**
 * `subscription.refused` (ticket 09): Claude refused the token (401 or 403): the subscription is
 * `ended: refused`, audited `claude.token_ended`, and `subscriptionGone` (refused) clears its pins;
 * its tasks move at their next turn.
 */
export const recordSubscriptionRefusedInTx = async (
  deps: MovesDeps,
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly payer: string | null; readonly subscriptionId: ClaudeSubscriptionId; readonly status: number },
): Promise<boolean> => {
  const row = await reportedSubscriptionInTx(tx, input.organizationId, input.subscriptionId);
  if (row?.endedAt !== null) {
    return false;
  }
  const now = deps.clock.now();
  await tx.claudeSubscription.update({ where: { id: row.id }, data: { endedAt: new Date(now), endedReason: "refused" } });
  await deps.audit.recordInTx(tx, {
    organizationId: input.organizationId,
    projectId: null,
    actor: { kind: "system", id: null },
    action: "claude.token_ended",
    entity: "claude-subscription",
    entityId: input.subscriptionId,
    data: { reason: "refused", status: input.status },
  });
  await subscriptionGoneInTx(deps, tx, { organizationId: input.organizationId, subscriptionId: input.subscriptionId, reason: "refused" });
  await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "organization", entityId: input.organizationId });
  if (input.payer !== null) {
    await deps.notices.emitInTx(tx, { organizationId: input.organizationId, projectId: null, entity: "member", entityId: memberIdSchema.parse(input.payer) });
  }
  return true;
};
