import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import { claudeSubscriptionIdSchema, memberIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, MemberId, ModelEndpointCredentials, OrganizationId, ProjectId } from "@ostra/protocol";

import { allowedSubscriptionsInTx } from "./choice.ts";

// The credentials' subscription branch (milestone 12, F-018/c8, spec section 4; ticket 09). A
// session paid by its member's Claude subscriptions gets the token of the one subscription in use,
// and only it, read from the secret store when it's issued: never a provider's key, and never on a
// task its member didn't start. The provider list and the personal-runner switch are a provider's
// rules, so they don't apply; the subscription in use is checked again instead (its member's, not
// ended, used for the project, the organization's switch on). The caller's lease check comes first.

/** Where a subscription's token is sent: Anthropic's API, as Claude Code sends it. */
export const CLAUDE_SUBSCRIPTION_BASE_URL = "https://api.anthropic.com";

export type SubscriptionCredentialsModel =
  | { readonly ok: true; readonly model: ModelEndpointCredentials; readonly subscriptionId: ClaudeSubscriptionId; readonly payer: MemberId }
  /** No subscription of the payer's can pay this session now: the runner ends the start without a crash. */
  | { readonly ok: false; readonly error: "subscription-unavailable"; readonly message: string }
  | { readonly ok: false; readonly error: "token-mint-failed"; readonly message: string };

const unavailable = (message: string) => ({ ok: false, error: "subscription-unavailable", message }) as const;

/** The model endpoint of a subscription session: the token of its subscription in use, or why there's none. */
export const subscriptionModelInTx = async (
  tx: Tx,
  secretStore: SecretStoreAdapter,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    /** The task's starting member: the only payer a session of it may have. */
    readonly creatorMemberId: string | null;
    readonly session: { readonly paidByMemberId: string; readonly claudeSubscriptionId: string | null };
    readonly now: number;
  },
): Promise<SubscriptionCredentialsModel> => {
  const { session } = input;
  if (input.creatorMemberId !== session.paidByMemberId) {
    return unavailable("a subscription only pays for a task its member started");
  }
  if (session.claudeSubscriptionId === null) {
    return unavailable("the session has no Claude subscription in use");
  }
  const payer = memberIdSchema.parse(session.paidByMemberId);
  const subscriptionId = claudeSubscriptionIdSchema.parse(session.claudeSubscriptionId);
  const allowed = await allowedSubscriptionsInTx(tx, input.organizationId, payer, input.projectId, input.now);
  if (!allowed.some((subscription) => subscription.id === subscriptionId)) {
    return unavailable("the session's Claude subscription can't pay for it now");
  }
  const row = await tx.claudeSubscription.findFirst({ where: { id: subscriptionId, organizationId: input.organizationId, memberId: payer }, select: { tokenSecretRef: true } });
  const ref = row === null ? null : secretRefSchema.safeParse(row.tokenSecretRef);
  if (ref?.success !== true) {
    return unavailable("the session's Claude subscription can't pay for it now");
  }
  const token = await secretStore.get(input.organizationId, ref.data);
  if (!token.ok) {
    return { ok: false, error: "token-mint-failed", message: "the subscription's token couldn't be read from the secret store" };
  }
  return {
    ok: true,
    model: { baseUrl: CLAUDE_SUBSCRIPTION_BASE_URL, apiFormat: "anthropic-messages", authScheme: "bearer", token: token.value, subscriptionId },
    subscriptionId,
    payer,
  };
};
