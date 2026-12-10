import type { Db, Tx } from "@ostra/db";
import { claudeSubscriptionIdSchema, memberIdSchema, notificationDeliveryIdSchema, organizationIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId, MemberId, OrganizationId } from "@ostra/protocol";

import { SUBSCRIPTION_ENDING_NOTICE_MS } from "../lifecycles/m12-claude.ts";
import { mailDate, renderClaudeTokenEndingMail } from "../mail/account-mails.ts";
import { EMAIL_DELAY_SECONDS_DEFAULT, emailDueAt } from "../notifications/choices.ts";
import type { NotificationChannel } from "../notifications/choices.ts";
import { subscriptionGoneInTx } from "./moves.ts";
import type { MovesDeps } from "./moves.ts";

// A Claude token's end (milestone 12, F-018/c16, Q374's default (a); ticket 09). Each of a member's
// subscriptions has its own token, which lasts a year. A daily pass on the `Clock` tells the member
// once, 14 days before its end, that it's ending (a `claude_token_expiring` notification, in the
// panel and by mail as their settings say; the member's needs-you row is derived from the
// subscription itself), and at its end marks it `ended: expired` and calls `subscriptionGone`. The
// notice names the subscription to its member only, and nothing of a token.

/** The notification kind of a token's coming end (Q374). */
export const CLAUDE_TOKEN_EXPIRING_KIND = "claude_token_expiring";

/** Whether a stored notification's kind is a token's coming end, which `notify.deliver` renders from its subscription. */
export const isClaudeTokenNoticeKind = (kind: string): kind is typeof CLAUDE_TOKEN_EXPIRING_KIND => kind === CLAUDE_TOKEN_EXPIRING_KIND;

/** The most subscriptions one pass touches of each kind; the next day's pass takes the rest. */
const PASS_LIMIT = 500;

/**
 * A notice's delivery key: the subscription, the end it warns of, the member and the channel. A
 * renewed token that ends again a year later is a new end, so a new notice.
 */
export const claudeTokenDeliveryKey = (input: { readonly subscriptionId: ClaudeSubscriptionId; readonly expiresAt: number; readonly memberId: MemberId; readonly channel: NotificationChannel }): string =>
  `claude:${input.subscriptionId}:${String(input.expiresAt)}:ending:${input.memberId}:${input.channel}`;

/** The subscription and the end a delivery key names, or `null` for any other key. */
export const claudeTokenOfKey = (key: string): { readonly subscriptionId: ClaudeSubscriptionId; readonly expiresAt: number } | null => {
  const [prefix, id, at] = key.split(":");
  const subscriptionId = claudeSubscriptionIdSchema.safeParse(id);
  const expiresAt = Number(at);
  return prefix === "claude" && subscriptionId.success && Number.isSafeInteger(expiresAt) ? { subscriptionId: subscriptionId.data, expiresAt } : null;
};

/** Account › Claude, where a member renews a subscription. */
export const accountClaudeUrlOf = (publicUrl: string): string => `${publicUrl.replace(/\/+$/, "")}/account/claude`;

// ---------- the words ----------

/** What a token's notice says, read from its subscription when it's due: its member's own name for it, and its end. */
export type ClaudeTokenNoticeView = {
  readonly organizationName: string;
  /** The member's name for the subscription. Data, shown to its member only, never logged. */
  readonly subscriptionName: string;
  readonly expiresAt: number;
};

/** "23 Dec": the end as the needs-you row and the notice write it, in UTC. */
export const claudeTokenEndDay = (ms: number): string => {
  const date = new Date(ms);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
  return `${String(date.getUTCDate())} ${months[date.getUTCMonth()] ?? ""}`;
};

/** The panel's title and line of the notice: the needs-you row's words (ticket 20). */
export const claudeTokenNoticePanelWords = (view: ClaudeTokenNoticeView): { readonly title: string; readonly line: string } => ({
  title: "Renew your Claude token",
  line: `${view.subscriptionName} · Account › Claude · ends ${claudeTokenEndDay(view.expiresAt)}`,
});

/** The notice's mail. */
export const renderClaudeTokenNoticeMail = (view: ClaudeTokenNoticeView, publicUrl: string) =>
  renderClaudeTokenEndingMail({ organizationName: view.organizationName, subscriptionName: view.subscriptionName, ends: mailDate(view.expiresAt), link: accountClaudeUrlOf(publicUrl), publicUrl });

/**
 * The notice of a delivery, when it still has something to say: its subscription is its member's,
 * not ended, and still ends when the notice said (a Renew moved the end, so the notice is moot).
 */
export const loadClaudeTokenNoticeView = async (
  db: Db | Tx,
  input: { readonly organizationId: OrganizationId; readonly memberId: MemberId; readonly key: string },
): Promise<ClaudeTokenNoticeView | null> => {
  const named = claudeTokenOfKey(input.key);
  if (named === null) {
    return null;
  }
  const row = await db.claudeSubscription.findFirst({
    where: { id: named.subscriptionId, organizationId: input.organizationId, memberId: input.memberId, endedAt: null, expiresAt: new Date(named.expiresAt) },
    select: { name: true, expiresAt: true, organization: { select: { name: true } } },
  });
  return row === null ? null : { organizationName: row.organization.name, subscriptionName: row.name, expiresAt: row.expiresAt.getTime() };
};

// ---------- the daily pass ----------

export type ClaudeTokenExpiryDeps = MovesDeps & {
  readonly db: Db;
  /** `OSTRA_EMAIL_DELAY_SECONDS`, which the instance's saved delay overrides. */
  readonly emailDelaySeconds?: number;
};

export type ClaudeTokenExpiryPass = { readonly ending: number; readonly ended: number };

/** Ends one subscription whose end passed: `ended: expired`, audited, and `subscriptionGone`. Once. */
const endExpiredInTx = async (deps: ClaudeTokenExpiryDeps, tx: Tx, row: { readonly id: string; readonly organizationId: string; readonly memberId: string }, now: number): Promise<boolean> => {
  const organizationId = organizationIdSchema.parse(row.organizationId);
  const subscriptionId = claudeSubscriptionIdSchema.parse(row.id);
  const ended = await tx.claudeSubscription.updateMany({
    where: { id: subscriptionId, organizationId, endedAt: null, expiresAt: { lte: new Date(now) } },
    data: { endedAt: new Date(now), endedReason: "expired" },
  });
  if (ended.count === 0) {
    return false;
  }
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId: null,
    actor: { kind: "system", id: null },
    action: "claude.token_ended",
    entity: "claude-subscription",
    entityId: subscriptionId,
    data: { reason: "expired" },
  });
  await subscriptionGoneInTx(deps, tx, { organizationId, subscriptionId, reason: "ended" });
  await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "member", entityId: memberIdSchema.parse(row.memberId) });
  return true;
};

/**
 * Tells a subscription's member, once, that its token ends within 14 days: the notification and its
 * deliveries (the panel, and mail unless they turned this kind's mail off), in one transaction with
 * the subscription's `expiryNoticeAt`. A member no longer active gets nothing.
 */
const noticeEndingInTx = async (
  deps: ClaudeTokenExpiryDeps,
  tx: Tx,
  row: { readonly id: string; readonly organizationId: string; readonly memberId: string; readonly expiresAt: Date },
  now: number,
): Promise<boolean> => {
  const organizationId = organizationIdSchema.parse(row.organizationId);
  const subscriptionId = claudeSubscriptionIdSchema.parse(row.id);
  const memberId = memberIdSchema.parse(row.memberId);
  const marked = await tx.claudeSubscription.updateMany({
    where: { id: subscriptionId, organizationId, endedAt: null, expiryNoticeAt: null, expiresAt: row.expiresAt },
    data: { expiryNoticeAt: new Date(now) },
  });
  if (marked.count === 0) {
    return false;
  }
  const member = await tx.member.findFirst({ where: { id: memberId, organizationId, state: "active" }, select: { id: true } });
  if (member === null) {
    return true;
  }
  const [preference, saved, email] = await Promise.all([
    tx.notificationPreference.findFirst({ where: { memberId, kind: CLAUDE_TOKEN_EXPIRING_KIND, channel: "email" }, select: { enabled: true } }),
    tx.instanceSetting.findUnique({ where: { id: "instance" }, select: { emailDelaySeconds: true } }),
    tx.emailSettings.findUnique({ where: { id: "instance" }, select: { provider: true } }),
  ]);
  const emailProvider = email?.provider ?? "off";
  const delaySeconds = saved?.emailDelaySeconds ?? deps.emailDelaySeconds ?? EMAIL_DELAY_SECONDS_DEFAULT;
  const notification = await tx.notification.create({
    data: { organizationId, memberId, projectId: null, kind: CLAUDE_TOKEN_EXPIRING_KIND, state: "open" },
    select: { id: true },
  });
  // Mail is on by default, as the budget notices' is: a member who turned it off gets the panel only.
  const channels: readonly NotificationChannel[] = (preference?.enabled ?? true) ? ["panel", "email"] : ["panel"];
  for (const channel of channels) {
    const dueAt = channel === "email" ? emailDueAt(now, delaySeconds) : now;
    const delivery = await tx.notificationDelivery.create({
      data: {
        organizationId,
        notificationId: notification.id,
        channel,
        adapter: channel === "panel" ? "panel" : emailProvider === "off" ? "email" : emailProvider,
        idempotencyKey: claudeTokenDeliveryKey({ subscriptionId, expiresAt: row.expiresAt.getTime(), memberId, channel }),
        dueAt: new Date(dueAt),
      },
      select: { id: true },
    });
    const wait = Math.max(0, dueAt - now);
    await deps.jobs.enqueueInTx(tx, "notify.deliver", { organizationId, deliveryId: notificationDeliveryIdSchema.parse(delivery.id) }, wait === 0 ? undefined : { startAfterMs: wait });
  }
  await deps.notices.emitInTx(tx, { organizationId, projectId: null, entity: "member", entityId: memberId });
  return true;
};

/**
 * `claude.token-expiry`, daily: every subscription whose end passed is `ended: expired`; every one
 * ending within 14 days whose member wasn't told is told, once. Each subscription in its own
 * transaction, so one failure leaves the others done; a second pass the same day finds nothing.
 */
export const claudeTokenExpiryPass = async (deps: ClaudeTokenExpiryDeps): Promise<ClaudeTokenExpiryPass> => {
  const now = deps.clock.now();
  const select = { id: true, organizationId: true, memberId: true, expiresAt: true } as const;
  const due = await deps.db.claudeSubscription.findMany({ where: { endedAt: null, expiresAt: { lte: new Date(now) } }, select, orderBy: { expiresAt: "asc" }, take: PASS_LIMIT });
  let ended = 0;
  for (const row of due) {
    if (await deps.db.$transaction((tx) => endExpiredInTx(deps, tx, row, now))) {
      ended += 1;
    }
  }
  const ending = await deps.db.claudeSubscription.findMany({
    where: { endedAt: null, expiryNoticeAt: null, expiresAt: { gt: new Date(now), lte: new Date(now + SUBSCRIPTION_ENDING_NOTICE_MS) } },
    select,
    orderBy: { expiresAt: "asc" },
    take: PASS_LIMIT,
  });
  let told = 0;
  for (const row of ending) {
    if (await deps.db.$transaction((tx) => noticeEndingInTx(deps, tx, row, now))) {
      told += 1;
    }
  }
  return { ending: told, ended };
};
