import type { DbEnum, Tx } from "@ostra/db";
import { claudeLimitWindowFromDb } from "@ostra/db";
import { claudeSubscriptionIdSchema, memberIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, MemberId, OrganizationId, ProjectId, SubscriptionWindow } from "@ostra/protocol";

import { claudeSubscriptionStateOf } from "../lifecycles/m12-claude.ts";
import type { ClaudeSubscriptionLifecycle } from "../lifecycles/m12-claude.ts";

// Which of a member's Claude subscriptions pays a turn (milestone 12, F-018, spec sections 4 and
// 5.6; ticket 08). The payer is the task's starting member (`Task.creatorMemberId`), for the task's
// whole life, whoever steers or reopens it; a task an automation started has none, and can't use a
// subscription profile (Q366). Before every turn core chooses: a pinned subscription, if it's
// allowed, else Automatic: the payer's first, in their order, that the task's project may use, not
// ended and not at a limit. All allowed at their limits, or the pinned one at its own: the task
// waits until the earliest reset. None allowed: it can't run (the switch off, none connected, none
// for the project, all ended).

/** The organization's switch, read as on when its settings row isn't there (spec section 15). */
export const memberSubscriptionsOnInTx = async (tx: Pick<Tx, "organizationSetting">, organizationId: OrganizationId): Promise<boolean> => {
  const row = await tx.organizationSetting.findUnique({ where: { organizationId }, select: { memberClaudeSubscriptions: true } });
  return row?.memberClaudeSubscriptions ?? true;
};

/** A subscription as the choice reads it. */
export type ChoiceSubscription = {
  readonly id: ClaudeSubscriptionId;
  readonly state: ClaudeSubscriptionLifecycle;
  /** Whether its Use for takes the task's project. */
  readonly forProject: boolean;
  /** Its last limit's reset, ms; `null` with none. A property, not a state: past it, it's usable again. */
  readonly limitedUntil: number | null;
  readonly limitWindow: SubscriptionWindow | null;
};

/** Why no subscription can pay. */
export type SubscriptionUnavailableReason =
  /** An admin turned members' subscriptions off. */
  | "switch-off"
  /** The task has no payer: an automation started it (Q366). */
  | "no-payer"
  /** The payer connected none. */
  | "none-connected"
  /** Every one of the payer's is ended. */
  | "all-ended"
  /** None of the payer's usable ones is used for the task's project. */
  | "none-for-project";

export type SubscriptionChoice =
  /** This one pays the next turn. */
  | { readonly kind: "use"; readonly subscriptionId: ClaudeSubscriptionId }
  /**
   * Every allowed one is at a limit (Automatic), or the pinned one is: the task waits until
   * `resetAt`, the earliest reset among them, and continues on `subscriptionId` then.
   */
  | { readonly kind: "wait"; readonly resetAt: number; readonly window: SubscriptionWindow; readonly subscriptionId: ClaudeSubscriptionId }
  | { readonly kind: "unavailable"; readonly reason: SubscriptionUnavailableReason };

export type ChoiceInput = {
  /** The organization's switch. */
  readonly switchOn: boolean;
  /** The payer, or `null` for a task no member started. */
  readonly payer: MemberId | null;
  /** The payer's subscriptions in their order (`position`, then `createdAt`). */
  readonly subscriptions: readonly ChoiceSubscription[];
  /** The task's pin, or `null` for Automatic. */
  readonly pinId: ClaudeSubscriptionId | null;
  readonly now: number;
};

/** Whether a subscription is at its limit now. */
export const atLimit = (subscription: ChoiceSubscription, now: number): boolean => subscription.limitedUntil !== null && subscription.limitedUntil > now;

/** The subscriptions a task may use, in the payer's order: not ended, and used for its project. */
export const allowedOf = (subscriptions: readonly ChoiceSubscription[]): readonly ChoiceSubscription[] =>
  subscriptions.filter((subscription) => subscription.state.state !== "ended" && subscription.forProject);

/** Why none is allowed, given the payer's whole list. */
const unavailableReason = (subscriptions: readonly ChoiceSubscription[]): SubscriptionUnavailableReason => {
  if (subscriptions.length === 0) {
    return "none-connected";
  }
  return subscriptions.every((subscription) => subscription.state.state === "ended") ? "all-ended" : "none-for-project";
};

/** The wait at one subscription's limit. */
const waitOn = (subscription: ChoiceSubscription): SubscriptionChoice => ({
  kind: "wait",
  resetAt: subscription.limitedUntil ?? 0,
  window: subscription.limitWindow ?? "other",
  subscriptionId: subscription.id,
});

/** The choice before a turn (spec section 5.6). Pure: the caller reads the rows. */
export const chooseSubscription = (input: ChoiceInput): SubscriptionChoice => {
  if (!input.switchOn) {
    return { kind: "unavailable", reason: "switch-off" };
  }
  if (input.payer === null) {
    return { kind: "unavailable", reason: "no-payer" };
  }
  const allowed = allowedOf(input.subscriptions);
  if (allowed.length === 0) {
    return { kind: "unavailable", reason: unavailableReason(input.subscriptions) };
  }
  // A pin that's still allowed is the only one used; one that isn't any more is Automatic (Q379).
  const pinned = input.pinId === null ? undefined : allowed.find((subscription) => subscription.id === input.pinId);
  if (pinned !== undefined) {
    return atLimit(pinned, input.now) ? waitOn(pinned) : { kind: "use", subscriptionId: pinned.id };
  }
  const free = allowed.find((subscription) => !atLimit(subscription, input.now));
  if (free !== undefined) {
    return { kind: "use", subscriptionId: free.id };
  }
  // All at their limits: the earliest reset, the first in the order on a tie.
  const earliest = allowed.reduce((best, subscription) => ((subscription.limitedUntil ?? 0) < (best.limitedUntil ?? 0) ? subscription : best));
  return waitOn(earliest);
};

// ---------- the rows ----------

/** The columns the choice reads of a subscription. */
export const choiceSubscriptionSelect = {
  id: true,
  memberId: true,
  position: true,
  createdAt: true,
  name: true,
  useFor: true,
  expiresAt: true,
  endedAt: true,
  endedReason: true,
  limitedUntil: true,
  limitWindow: true,
  projects: { select: { projectId: true } },
} as const;

type ChoiceRow = {
  readonly id: string;
  readonly useFor: DbEnum.ClaudeSubscriptionScope;
  readonly expiresAt: Date;
  readonly endedAt: Date | null;
  readonly endedReason: DbEnum.ClaudeTokenEnd | null;
  readonly limitedUntil: Date | null;
  readonly limitWindow: DbEnum.ClaudeLimitWindow | null;
  readonly projects: readonly { readonly projectId: string }[];
};

/** A row as the choice reads it, for `projectId`. */
export const choiceSubscriptionOf = (row: ChoiceRow, projectId: ProjectId | null, now: number): ChoiceSubscription => ({
  id: claudeSubscriptionIdSchema.parse(row.id),
  state: claudeSubscriptionStateOf(row, now),
  forProject: row.useFor === "all_projects" || (projectId !== null && row.projects.some((project) => project.projectId === projectId)),
  limitedUntil: row.limitedUntil?.getTime() ?? null,
  limitWindow: row.limitWindow === null ? null : claudeLimitWindowFromDb[row.limitWindow],
});

/** A member's subscriptions in their order: `position`, then `createdAt`, then the ID. */
export const memberSubscriptionRowsInTx = (tx: Pick<Tx, "claudeSubscription">, organizationId: OrganizationId, memberId: MemberId) =>
  tx.claudeSubscription.findMany({
    where: { organizationId, memberId },
    select: choiceSubscriptionSelect,
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

/** What the choice needs for a task, read in the caller's transaction. */
export type TaskChoiceFacts = {
  readonly payer: MemberId | null;
  readonly pinId: ClaudeSubscriptionId | null;
  readonly projectId: ProjectId;
};

/** The choice for a task now, from its rows. */
export const chooseForTaskInTx = async (
  tx: Pick<Tx, "claudeSubscription" | "organizationSetting">,
  organizationId: OrganizationId,
  task: TaskChoiceFacts,
  now: number,
): Promise<SubscriptionChoice> => {
  const switchOn = await memberSubscriptionsOnInTx(tx, organizationId);
  const rows = task.payer === null ? [] : await memberSubscriptionRowsInTx(tx, organizationId, task.payer);
  return chooseSubscription({
    switchOn,
    payer: task.payer,
    subscriptions: rows.map((row) => choiceSubscriptionOf(row, task.projectId, now)),
    pinId: task.pinId,
    now,
  });
};

/** The subscriptions a payer may use for a project now, in their order (`allowedSubscriptions`, spec section 5.6). Empty with the switch off. */
export const allowedSubscriptionsInTx = async (
  tx: Pick<Tx, "claudeSubscription" | "organizationSetting">,
  organizationId: OrganizationId,
  payer: MemberId,
  projectId: ProjectId,
  now: number,
): Promise<readonly ChoiceSubscription[]> => {
  if (!(await memberSubscriptionsOnInTx(tx, organizationId))) {
    return [];
  }
  const rows = await memberSubscriptionRowsInTx(tx, organizationId, payer);
  return allowedOf(rows.map((row) => choiceSubscriptionOf(row, projectId, now)));
};

// ---------- the payer ----------

/** Why a task has no payer for a subscription profile. */
export type NoPayer = { readonly kind: "no-payer" };

/**
 * The payer of a task on a profile (`payerOf`, spec section 5.6): on a profile paid by members'
 * subscriptions, the task's starting member, for its whole life (a follow-up review task inherits
 * its code task's, as its `creatorMemberId` already does); a task an automation started, or none
 * did, has none. `null` on a profile paid by a key: no member pays.
 */
export const payerOf = (
  task: { readonly creatorMemberId: string | null; readonly origin: DbEnum.TaskOrigin },
  profile: { readonly paidBy: DbEnum.AgentPaidBy },
): MemberId | NoPayer | null => {
  if (profile.paidBy === "key") {
    return null;
  }
  if (task.origin === "automation" || task.creatorMemberId === null) {
    return { kind: "no-payer" };
  }
  return memberIdSchema.parse(task.creatorMemberId);
};

/** The words a choice's unavailability is told in (the needs-you's and New task's lines are the panel's; these are the API's and logs' codes' meaning). */
export const subscriptionUnavailableWords = (reason: SubscriptionUnavailableReason): string => {
  switch (reason) {
    case "switch-off":
      return "Members' Claude subscriptions are turned off for this organization: pick a profile paid by a key.";
    case "no-payer":
      return "A task no member started can't use a profile paid by members' Claude subscriptions.";
    case "none-connected":
      return "Connect your Claude subscription in Account › Claude to use this profile.";
    case "all-ended":
      return "Your Claude token ended: sign in with Claude again to use this profile.";
    case "none-for-project":
      return "None of your Claude subscriptions is used for this project: choose one in Account › Claude.";
    default:
      return reason satisfies never;
  }
};
