import type { Tx } from "@ostra/db";
import { claudeSubscriptionIdSchema, memberIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, MemberId, OrganizationId, ProjectId, TaskId } from "@ostra/protocol";

import { catalogEntry, offeredSubscriptionModel } from "../agents/catalog.ts";
import { modelNameOfColumns } from "../providers/model-name.ts";
import { allowedSubscriptionsInTx, chooseForTaskInTx, subscriptionUnavailableWords } from "./choice.ts";

/** The endpoint ID of a subscription profile's model, as its agent offers it; `null` when it offers none by that name. */
const subscriptionModelIdOf = (profile: { readonly adapter: string; readonly modelCatalogId: string | null; readonly modelCustomName: string | null }): string | null => {
  const entry = catalogEntry(profile.adapter);
  return entry === null ? null : (offeredSubscriptionModel(entry, modelNameOfColumns(profile))?.endpointModelId ?? null);
};

// A start on a profile paid by members' Claude subscriptions (milestone 12, F-018, spec section
// 5.6; ticket 08): the starting member pays; a start no member made (an automation's) is refused
// (Q366); a payer with none allowed for the project is refused with why; a pin must be one of the
// allowed ones. All at their limits still starts: the task waits queued for the earliest reset.

export type SubscriptionStart =
  | { readonly ok: true; readonly paid: null }
  | {
      readonly ok: true;
      readonly paid: {
        readonly payer: MemberId;
        /** The subscription its first turn uses (or waits for). */
        readonly subscriptionId: ClaudeSubscriptionId;
        readonly pinId: ClaudeSubscriptionId | null;
        /** The ID Claude Code asks Anthropic for (`claude-opus-5-5`): the profile's model, as its agent offers it on a subscription. */
        readonly model: string | null;
      };
    }
  | { readonly ok: false; readonly error: "subscription-profile" | "subscription-unavailable" | "subscription-not-allowed"; readonly message: string };

/** The refusal of a subscription profile for a start no member made, in the automations' pickers' words too. */
export const SUBSCRIPTION_PROFILE_WORDS = subscriptionUnavailableWords("no-payer");

/** Whether a profile is paid by members' subscriptions. */
export const profilePaidBySubscriptionInTx = async (tx: Pick<Tx, "agentProfile">, organizationId: OrganizationId, profileId: string): Promise<boolean> =>
  (await tx.agentProfile.findFirst({ where: { id: profileId, organizationId }, select: { paidBy: true } }))?.paidBy === "member_subscription";

/** A session's payer columns on a profile paid by members' subscriptions. */
export type SubscriptionSessionColumns = { readonly paidByMemberId: MemberId; readonly claudeSubscriptionId: ClaudeSubscriptionId | null; readonly subscriptionModel: string | null };

/**
 * The new session's payer at a reopen (ticket 11, F-018/c9): on a profile paid by members'
 * subscriptions the task's starter pays, whoever reopens it, on the subscription the choice gives
 * or waits for. None that can pay leaves the subscription unset: the gate holds the turn, and the
 * dispatch takes the choice's once one can. `null` on a key's profile, and for a task no member
 * started (an automation's, which never runs on a subscription: Q366).
 */
export const reopenSubscriptionColumnsInTx = async (
  tx: Tx,
  input: { readonly organizationId: OrganizationId; readonly taskId: TaskId; readonly profileId: string | null; readonly now: number },
): Promise<SubscriptionSessionColumns | null> => {
  if (input.profileId === null) {
    return null;
  }
  const profile = await tx.agentProfile.findFirst({
    where: { id: input.profileId, organizationId: input.organizationId },
    select: { paidBy: true, adapter: true, modelCatalogId: true, modelCustomName: true },
  });
  const task = await tx.task.findFirst({
    where: { id: input.taskId, organizationId: input.organizationId },
    select: { projectId: true, creatorMemberId: true, origin: true, claudeSubscriptionPinId: true },
  });
  if (profile?.paidBy !== "member_subscription" || task === null || task.origin === "automation" || task.creatorMemberId === null) {
    return null;
  }
  const payer = memberIdSchema.parse(task.creatorMemberId);
  const choice = await chooseForTaskInTx(
    tx,
    input.organizationId,
    { payer, pinId: task.claudeSubscriptionPinId === null ? null : claudeSubscriptionIdSchema.parse(task.claudeSubscriptionPinId), projectId: projectIdSchema.parse(task.projectId) },
    input.now,
  );
  return { paidByMemberId: payer, claudeSubscriptionId: choice.kind === "unavailable" ? null : choice.subscriptionId, subscriptionModel: subscriptionModelIdOf(profile) };
};

export const subscriptionStartInTx = async (
  tx: Tx,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly profileId: string;
    readonly payer: MemberId | null;
    readonly pinId: ClaudeSubscriptionId | null;
    readonly now: number;
  },
): Promise<SubscriptionStart> => {
  const profile = await tx.agentProfile.findFirst({
    where: { id: input.profileId, organizationId: input.organizationId },
    select: { paidBy: true, adapter: true, modelCatalogId: true, modelCustomName: true },
  });
  if (profile?.paidBy !== "member_subscription") {
    return { ok: true, paid: null };
  }
  if (input.payer === null) {
    return { ok: false, error: "subscription-profile", message: SUBSCRIPTION_PROFILE_WORDS };
  }
  if (input.pinId !== null) {
    const allowed = await allowedSubscriptionsInTx(tx, input.organizationId, input.payer, input.projectId, input.now);
    if (!allowed.some((subscription) => subscription.id === input.pinId)) {
      return { ok: false, error: "subscription-not-allowed", message: "That Claude subscription isn't used for this project, or it ended." };
    }
  }
  const choice = await chooseForTaskInTx(tx, input.organizationId, { payer: input.payer, pinId: input.pinId, projectId: input.projectId }, input.now);
  switch (choice.kind) {
    case "unavailable":
      return { ok: false, error: "subscription-unavailable", message: subscriptionUnavailableWords(choice.reason) };
    case "use":
    case "wait":
      return {
        ok: true,
        paid: { payer: input.payer, subscriptionId: choice.subscriptionId, pinId: input.pinId, model: subscriptionModelIdOf(profile) },
      };
    default:
      return choice satisfies never;
  }
};
