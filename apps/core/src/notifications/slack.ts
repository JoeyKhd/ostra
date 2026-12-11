import { isPreviewNotice, isRunnerNotice } from "@ostra/adapter-sdk";
import type { AdapterContext, Logger, MomentNotification, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { SlackNotificationAdapter } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import {
  accountClaudeUrlOf,
  anyMomentHeading,
  budgetNoticeIdOfKey,
  budgetNoticePanelWords,
  claudeTokenNoticePanelWords,
  isBudgetNoticeKind,
  isClaudeTokenNoticeKind,
  loadBudgetNoticeView,
  loadClaudeTokenNoticeView,
  matchSlackIdentityForDm,
  momentKindOf,
  refreshSlackTokens,
  renderSlackDm,
  spendUrlOf,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, MomentDetail } from "@ostra/domain";
import {
  approvalSubjectSchema,
  memberIdSchema,
  notificationIdSchema,
  organizationIdSchema,
  slackInstallationIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { ApprovalSubject, MemberId, OrganizationId, SlackInstallationId } from "@ostra/protocol";

import { createSlackConnectKit, readSlackSecret } from "../slack/token-refresh.ts";
import { loadPreviewNotice, loadRunnerNotice, retryable, urlOf, words } from "./deliver.ts";
import type { ChannelOutcome, DeliveryRow, SlackChannel } from "./deliver.ts";

// F-057 Slack notification channel (ADR 0050, ADR 0078, Q398, Q401):
// Sends metadata-only plain-text per-member DMs via `SlackNotificationAdapter` (`mrkdwn: false`,
// `unfurl_links: false`, `unfurl_media: false`), resolving verified `SlackLink` first then
// confirmed-email `SlackIdentity` fallback (`no-slack-account` skip when unmatched), edits sent
// DMs in place on answer/dismissal, refreshes once on `token_expired`, and returns retryable
// failures on 429 `Retry-After` independently of panel/tracker/email.
// Never logs tokens, email addresses or DM text.

export type SlackChannelDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly publicUrl: string;
  readonly stallMinutes: number;
  readonly intakeStartsPerHour?: number;
  readonly apiUrl?: string;
};

const INTAKE_STARTS_PER_HOUR_DEFAULT = 20;

const usd = (microUsd: number): string => `$${(microUsd / 1_000_000).toFixed(2)}`;

const askedAtOf = (at: Date): string => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

type ActiveSlackInstall = {
  readonly id: SlackInstallationId;
  readonly teamId: string;
  readonly botTokenSecretRef: string;
  readonly refreshTokenSecretRef: string | null;
};

export const createSlackChannel = (deps: SlackChannelDeps): SlackChannel => {
  const context: AdapterContext = { logger: deps.logger, clock: { now: () => deps.clock.now() } };
  const slackKit = createSlackConnectKit({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    clock: deps.clock,
  });

  const pickInstallation = async (
    organizationId: OrganizationId,
    memberId: MemberId,
    taskId: string | null,
  ): Promise<ActiveSlackInstall | null> => {
    // 1. Prefer the task's own Slack thread installation when present and active.
    if (taskId !== null) {
      const thread = await deps.db.slackTaskThread.findFirst({
        where: { organizationId, taskId },
        include: {
          installation: {
            select: { id: true, state: true, teamId: true, botTokenSecretRef: true, refreshTokenSecretRef: true },
          },
        },
      });
      if (
        thread !== null &&
        thread.installation.state === "active" &&
        thread.installation.teamId !== null &&
        thread.installation.botTokenSecretRef !== null
      ) {
        return {
          id: slackInstallationIdSchema.parse(thread.installation.id),
          teamId: thread.installation.teamId,
          botTokenSecretRef: thread.installation.botTokenSecretRef,
          refreshTokenSecretRef: thread.installation.refreshTokenSecretRef,
        };
      }
    }

    // 2. Otherwise prefer an active installation where this member has a verified SlackLink.
    const link = await deps.db.slackLink.findFirst({
      where: { organizationId, memberId, installation: { state: "active", teamId: { not: null }, botTokenSecretRef: { not: null } } },
      orderBy: { linkedAt: "asc" },
      include: {
        installation: {
          select: { id: true, teamId: true, botTokenSecretRef: true, refreshTokenSecretRef: true },
        },
      },
    });
    if (link?.installation.teamId !== null && link?.installation.botTokenSecretRef !== null && link !== null) {
      return {
        id: slackInstallationIdSchema.parse(link.installation.id),
        teamId: link.installation.teamId,
        botTokenSecretRef: link.installation.botTokenSecretRef,
        refreshTokenSecretRef: link.installation.refreshTokenSecretRef,
      };
    }

    // 3. Otherwise fall back to the organization's oldest active installation.
    const fallback = await deps.db.slackInstallation.findFirst({
      where: { organizationId, state: "active", teamId: { not: null }, botTokenSecretRef: { not: null } },
      orderBy: { createdAt: "asc" },
      select: { id: true, teamId: true, botTokenSecretRef: true, refreshTokenSecretRef: true },
    });
    if (fallback?.teamId === null || fallback?.botTokenSecretRef === null || fallback === null) {
      return null;
    }
    return {
      id: slackInstallationIdSchema.parse(fallback.id),
      teamId: fallback.teamId,
      botTokenSecretRef: fallback.botTokenSecretRef,
      refreshTokenSecretRef: fallback.refreshTokenSecretRef,
    };
  };

  const refreshBotTokenOnce = async (
    organizationId: OrganizationId,
    installationId: SlackInstallationId,
  ): Promise<string | null> => {
    const refreshed = await refreshSlackTokens(
      {
        db: deps.db,
        slack: slackKit,
        adapters: { secretStore: deps.secretStore },
        audit: deps.audit,
        notices: deps.notices,
        clock: deps.clock,
      },
      { organizationId, installationId, target: "bot", force: true },
    );
    if (!refreshed.ok || !refreshed.botRefreshed) {
      return null;
    }
    const row = await deps.db.slackInstallation.findFirst({
      where: { id: installationId, organizationId },
      select: { botTokenSecretRef: true },
    });
    return readSlackSecret(deps.secretStore, organizationId, row?.botTokenSecretRef ?? null);
  };

  const detailOf = async (row: DeliveryRow): Promise<MomentDetail> => {
    const { task, needsYouItem: item } = row.notification;
    const kind = momentKindOf(row.notification.kind);
    switch (kind) {
      case "approval": {
        const approval =
          item?.approvalId === null || item === null
            ? null
            : await deps.db.approval.findUnique({ where: { id: item.approvalId }, select: { subjectKind: true, subjectValue: true } });
        const subject = approvalSubjectSchema.safeParse({ kind: approval?.subjectKind, value: approval?.subjectValue });
        const fallback: ApprovalSubject = { kind: "tool", value: "a tool" };
        return { kind, subject: subject.success ? subject.data : fallback };
      }
      case "question":
        return { kind, askedAt: askedAtOf(item?.createdAt ?? new Date(deps.clock.now())) };
      case "plan": {
        const turnId = item?.planTurnId ?? null;
        const proposed = await deps.db.event.findFirst({
          where: { taskId: task?.id ?? "", kind: "plan.proposed", ...(turnId === null ? {} : { payload: { path: ["turnId"], equals: turnId } }) },
          orderBy: { seq: "desc" },
          select: { payload: true },
        });
        const payload: unknown = proposed?.payload;
        const entries =
          typeof payload === "object" && payload !== null && "entries" in payload && Array.isArray(payload.entries)
            ? payload.entries.length
            : 0;
        return { kind, steps: entries };
      }
      case "pr_ready":
        return { kind, pullRequests: await deps.db.taskPullRequest.count({ where: { taskRepo: { taskId: task?.id ?? "" } } }) };
      case "no_changes":
      case "crashed":
      case "setup_failed":
      case "test":
        return { kind };
      case "stalled":
        return { kind, minutes: deps.stallMinutes };
      case "spend_cap":
        return { kind, spent: usd(task?.spentMicroUsd ?? 0) };
      case "ticket_closed":
        return { kind, status: task?.ticket?.statusName ?? "closed" };
      case "draft_ready": {
        const draft = await deps.db.refineDraft.findFirst({
          where: { taskId: task?.id ?? "" },
          orderBy: { version: "desc" },
          select: { acceptanceCriteria: true, subTickets: true },
        });
        const count = (value: unknown): number => (Array.isArray(value) ? value.length : 0);
        return { kind, acceptanceCriteria: count(draft?.acceptanceCriteria), subTickets: count(draft?.subTickets) };
      }
      case "review_requested":
        return { kind, pullRequests: await deps.db.taskPullRequest.count({ where: { taskRepo: { taskId: task?.id ?? "" } } }) };
      case "task_approval":
        return { kind, startedBy: task?.trackerActorName ?? "someone outside the project" };
      case "round_cap":
        return { kind, reason: "rounds", turns: task?.automaticTurns ?? 0 };
      case "automation_paused":
        return { kind, starts: deps.intakeStartsPerHour ?? INTAKE_STARTS_PER_HOUR_DEFAULT };
      default:
        return kind satisfies never;
    }
  };

  const buildNotification = async (
    row: DeliveryRow,
    change: "created" | "answered" | "dismissed",
    slackUserId: string | null,
  ): Promise<{ readonly skip: "closed" } | { readonly skip: null; readonly notification: MomentNotification }> => {
    const organizationId = organizationIdSchema.parse(row.organizationId);
    const memberId = memberIdSchema.parse(row.notification.memberId);
    const stored = row.notification;
    const recipient = { memberId, email: null, trackerMention: null, slackUserId };

    if (isBudgetNoticeKind(stored.kind)) {
      const noticeId = budgetNoticeIdOfKey(row.idempotencyKey);
      const view = noticeId === null ? null : await loadBudgetNoticeView(deps.db, organizationId, noticeId);
      if (view === null) {
        return { skip: "closed" };
      }
      const text = budgetNoticePanelWords(view);
      const url = spendUrlOf(deps.publicUrl, view.projectId);
      return {
        skip: null,
        notification: {
          organizationId,
          memberIds: [memberId],
          title: text.title,
          body: `${text.title}\n${text.line}\nOpen in ostra: ${url}`,
          url,
          idempotencyKey: row.idempotencyKey,
          kind: stored.kind,
          recipients: [recipient],
          subject: view.budgetName,
          rendered: null,
          notificationId: notificationIdSchema.parse(stored.id),
          taskId: null,
          ticket: null,
        },
      };
    }

    if (isClaudeTokenNoticeKind(stored.kind)) {
      const view = await loadClaudeTokenNoticeView(deps.db, { organizationId, memberId, key: row.idempotencyKey });
      if (view === null) {
        return { skip: "closed" };
      }
      const text = claudeTokenNoticePanelWords(view);
      const url = accountClaudeUrlOf(deps.publicUrl);
      return {
        skip: null,
        notification: {
          organizationId,
          memberIds: [memberId],
          title: text.title,
          body: `${text.title}\n${text.line}\nOpen in ostra: ${url}`,
          url,
          idempotencyKey: row.idempotencyKey,
          kind: stored.kind,
          recipients: [recipient],
          subject: view.subscriptionName,
          rendered: null,
          notificationId: notificationIdSchema.parse(stored.id),
          taskId: null,
          ticket: null,
        },
      };
    }

    if (isRunnerNotice(stored.kind)) {
      const notice = await loadRunnerNotice(deps, row, stored.kind);
      if (notice === null) {
        return { skip: "closed" };
      }
      return {
        skip: null,
        notification: {
          organizationId,
          memberIds: [memberId],
          title: notice.rendered.panel.title,
          body: `${notice.rendered.panel.title}\n${notice.rendered.panel.line}\nOpen in ostra: ${notice.rendered.panel.url}`,
          url: notice.rendered.panel.url,
          idempotencyKey: row.idempotencyKey,
          kind: stored.kind,
          recipients: [recipient],
          subject: notice.runner.runnerName,
          rendered: null,
          notificationId: notificationIdSchema.parse(stored.id),
          taskId: null,
          ticket: null,
          runner: notice.runner,
        },
      };
    }

    if (isPreviewNotice(stored.kind)) {
      const notice = await loadPreviewNotice(deps, row);
      if (notice === null) {
        return { skip: "closed" };
      }
      return {
        skip: null,
        notification: {
          organizationId,
          memberIds: [memberId],
          title: notice.rendered.panel.title,
          body: `${notice.rendered.panel.title}\n${notice.rendered.panel.line}\nOpen in ostra: ${notice.rendered.panel.url}`,
          url: notice.rendered.panel.url,
          idempotencyKey: row.idempotencyKey,
          kind: stored.kind,
          recipients: [recipient],
          subject: notice.preview.label,
          rendered: null,
          notificationId: notificationIdSchema.parse(stored.id),
          taskId: null,
          ticket: null,
          preview: notice.preview,
        },
      };
    }

    const kind = momentKindOf(stored.kind);
    if (change === "created" && stored.needsYouItem !== null && stored.needsYouItem.state !== "open") {
      return { skip: "closed" };
    }

    const organization = await deps.db.organization.findUnique({ where: { id: row.organizationId }, select: { name: true } });
    let resolvedByName: string | null = null;
    if (change !== "created" && stored.needsYouItem?.resolvedByMemberId !== null && stored.needsYouItem !== null) {
      const resolver = await deps.db.member.findUnique({
        where: { id: stored.needsYouItem.resolvedByMemberId },
        select: { user: { select: { name: true } } },
      });
      resolvedByName = resolver?.user.name ?? "a member";
    }

    const task = stored.task;
    const rendered = renderSlackDm({
      detail: await detailOf(row),
      organizationName: organization?.name ?? "ostra",
      projectName: task?.project.name ?? null,
      task: task === null ? null : { title: task.title, key: task.ticketKey, url: urlOf(deps, row) },
      publicUrl: deps.publicUrl,
      state: change === "created" ? { kind: "open" } : { kind: change, byName: resolvedByName },
    });

    return {
      skip: null,
      notification: {
        organizationId,
        memberIds: [memberId],
        title: anyMomentHeading[kind],
        body: rendered.text,
        url: urlOf(deps, row),
        idempotencyKey: row.idempotencyKey,
        kind,
        recipients: [recipient],
        subject: task?.title ?? "",
        rendered: null,
        notificationId: notificationIdSchema.parse(stored.id),
        taskId: task === null ? null : taskIdSchema.parse(task.id),
        ticket: null,
      },
    };
  };

  const deliver = async (row: DeliveryRow, change: "created" | "answered" | "dismissed"): Promise<ChannelOutcome> => {
    const organizationId = organizationIdSchema.parse(row.organizationId);
    const memberId = memberIdSchema.parse(row.notification.memberId);
    const installation = await pickInstallation(organizationId, memberId, row.notification.task?.id ?? null);
    if (installation === null) {
      return { outcome: "skipped", why: "slack-off" };
    }

    let botToken = await readSlackSecret(deps.secretStore, organizationId, installation.botTokenSecretRef);
    if (botToken === null) {
      return { outcome: "failed", error: "the Slack bot token can't be read from the secret store", retryable: false };
    }

    // ---- Edit path on answer or dismissal (F-057/c6, F-172/c4) ----
    if (change !== "created") {
      if (row.providerMessageId === null) {
        return { outcome: "skipped", why: "nothing-to-edit" };
      }
      const built = await buildNotification(row, change, null);
      if (built.skip !== null) {
        return { outcome: "skipped", why: built.skip };
      }
      let adapter = new SlackNotificationAdapter(
        { token: botToken, ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }) },
        context,
      );
      let edited = await adapter.update(built.notification, row.providerMessageId);
      if (!edited.ok && edited.error.code === "unauthorized" && installation.refreshTokenSecretRef !== null) {
        const rotated = await refreshBotTokenOnce(organizationId, installation.id);
        if (rotated !== null) {
          botToken = rotated;
          adapter = new SlackNotificationAdapter(
            { token: botToken, ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }) },
            context,
          );
          edited = await adapter.update(built.notification, row.providerMessageId);
        }
      }
      if (!edited.ok) {
        if (edited.error.code === "not-found" || edited.error.code === "unsupported") {
          return { outcome: "skipped", why: "nothing-to-edit" };
        }
        return {
          outcome: "failed",
          error: words(edited.error),
          retryable: retryable(edited.error),
          ...(edited.error.retryAfterMs === undefined ? {} : { retryAfterMs: edited.error.retryAfterMs }),
        };
      }
      return { outcome: "sent", providerMessageId: row.providerMessageId };
    }

    // ---- Send path: verified SlackLink first, confirmed-email SlackIdentity fallback (F-057/c5, Q398) ----
    let matched = await matchSlackIdentityForDm(
      { db: deps.db, slack: slackKit, clock: deps.clock },
      {
        organizationId,
        installationId: installation.id,
        installationTeamId: installation.teamId,
        memberId,
        email: row.notification.member.user.email,
        botToken,
      },
    );
    if (!matched.ok && matched.reason === "refused" && matched.code === "token_expired" && installation.refreshTokenSecretRef !== null) {
      const rotated = await refreshBotTokenOnce(organizationId, installation.id);
      if (rotated !== null) {
        botToken = rotated;
        matched = await matchSlackIdentityForDm(
          { db: deps.db, slack: slackKit, clock: deps.clock },
          {
            organizationId,
            installationId: installation.id,
            installationTeamId: installation.teamId,
            memberId,
            email: row.notification.member.user.email,
            botToken,
          },
        );
      }
    }
    if (!matched.ok) {
      if (matched.reason === "no-slack-account") {
        return { outcome: "skipped", why: "no-slack-account" };
      }
      return {
        outcome: "failed",
        error: matched.reason === "unreachable" ? "Slack couldn't be reached" : `Slack refused lookup (${matched.code ?? "error"})`,
        retryable: true,
      };
    }

    const built = await buildNotification(row, "created", matched.slackUserId);
    if (built.skip !== null) {
      return { outcome: "skipped", why: built.skip };
    }

    let adapter = new SlackNotificationAdapter(
      { token: botToken, ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }) },
      context,
    );
    let sent = await adapter.send(built.notification);
    if (!sent.ok && sent.error.code === "unauthorized" && installation.refreshTokenSecretRef !== null) {
      const rotated = await refreshBotTokenOnce(organizationId, installation.id);
      if (rotated !== null) {
        botToken = rotated;
        adapter = new SlackNotificationAdapter(
          { token: botToken, ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }) },
          context,
        );
        sent = await adapter.send(built.notification);
      }
    }

    if (!sent.ok) {
      return {
        outcome: "failed",
        error: words(sent.error),
        retryable: retryable(sent.error),
        ...(sent.error.retryAfterMs === undefined ? {} : { retryAfterMs: sent.error.retryAfterMs }),
      };
    }

    const refused = sent.value.refused.find((entry) => entry.memberId === memberId);
    if (refused !== undefined) {
      return { outcome: "skipped", why: "no-slack-account" };
    }
    return { outcome: "sent", providerMessageId: sent.value.providerMessageId };
  };

  return { deliver };
};
