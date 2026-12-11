import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import {
  createSlackUpdateRateBudget,
  isSlackAgentSessionUnsupportedError,
  renderStatusCard,
  SLACK_MIN_TASK_UPDATE_INTERVAL_MS,
  SLACK_TIER3_UPDATES_PER_MINUTE,
  slackBudgetKey,
  slackPostMessage,
  slackRenameAgentSession,
  slackSetAgentSessionStatus,
  slackUpdateMessage,
} from "@ostra/adapter-slack";
import type {
  SlackAgentSessionStatus,
  SlackTaskMilestone,
  SlackUpdateRateBudget,
  StatusCardPullRequest,
} from "@ostra/adapter-slack";
import type { Db, DbEnum } from "@ostra/db";
import { disableSlackAgentSessions, refreshSlackTokens } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock } from "@ostra/domain";
import { organizationIdSchema, slackInstallationIdSchema, taskIdSchema } from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId, TaskId } from "@ostra/protocol";

import { taskUrlOf } from "../tracker/writer.ts";
import { createSlackConnectKit, readSlackSecret } from "./token-refresh.ts";

// Milestone status updater & Slack agent sessions (F-170/c1..c6; ADR 0078 §4, §9):
// - Posts one status card per `SlackTaskThread` with title, link, driver, milestone, concise
//   outcome, checks, PR links, and plain-text mobile fallback (`F-170/c1`).
// - Coalesces milestone edits to >=3 seconds per task and paces `chat.update` through
//   `adapter-slack`'s per-workspace Tier 3 rate budget (50/min, honouring 429 `Retry-After`), so
//   20 concurrent active tasks stay within workspace quota (`F-170/c2`, `c3`).
// - Calls `agents.sessions.setStatus` (with 45-minute heartbeat while `processing` to beat Slack's
//   1-hour timeout) and `agents.sessions.rename`; automatically disables `agentSessionsEnabled` on
//   `missing_scope` / `feature_disabled` / `not_allowed_token_type` (`F-170/c4`, `c6`).
// Never logs tokens or raw Slack message content.

/** Refresh `processing` agent session status every 45 minutes (before Slack's 1-hour expiry). */
export const SLACK_AGENT_SESSION_HEARTBEAT_MS = 45 * 60_000;

export type SlackStatusUpdaterDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly publicUrl: string;
  readonly apiUrl?: string;
  /** Injectable rate budget (default: Tier 3 50/min + 3s per-task cooldown). */
  readonly rateBudget?: SlackUpdateRateBudget;
  /** Minimum interval between edits of one task's status card in ms (default `3_000`). */
  readonly minTaskIntervalMs?: number;
  /** Maximum workspace `chat.update` calls per minute (default `50`). */
  readonly workspaceLimitPerMinute?: number;
  /** Injectable timer scheduler for deterministic tests. */
  readonly schedule?: (fn: () => void, delayMs: number) => () => void;
};

export type FlushStatusOutcome =
  | { readonly kind: "posted"; readonly ts: string }
  | { readonly kind: "updated"; readonly ts: string }
  | { readonly kind: "deferred"; readonly waitMs: number; readonly reason: "retry-after" | "workspace-budget" | "task-cooldown" }
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "failed"; readonly code: string };

export type SlackStatusUpdater = {
  readonly postInitialStatusCard: (input: {
    readonly organizationId: OrganizationId;
    readonly taskId: TaskId;
  }) => Promise<FlushStatusOutcome>;
  readonly scheduleUpdate: (organizationId: OrganizationId, taskId: TaskId) => void;
  readonly flushTask: (organizationId: OrganizationId, taskId: TaskId) => Promise<FlushStatusOutcome>;
  readonly refreshAgentSessionHeartbeats: () => Promise<{ readonly refreshed: number; readonly disabled: number }>;
  readonly stop: () => void;
  readonly pendingCount: () => number;
};

const defaultSchedule = (fn: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(fn, delayMs);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
};

/** Maps a task's live DB fields to its calm Slack milestone badge. */
export const milestoneOfTask = (task: {
  readonly state: DbEnum.TaskState;
  readonly subState: DbEnum.TaskSubState | null;
  readonly needsYouReason: DbEnum.NeedsYouReason | null;
  readonly openPrCount: number;
}): SlackTaskMilestone => {
  switch (task.state) {
    case "awaiting_approval":
      return "needs_you";
    case "queued":
    case "preparing":
      return "queued";
    case "running":
      return task.subState === "ci_running" ? "checks" : "working";
    case "needs_you":
      if (task.needsYouReason === "crashed" || task.needsYouReason === "setup_failed") {
        return "failed";
      }
      if (task.needsYouReason === "draft_ready" && task.openPrCount > 0) {
        return "pr_opened";
      }
      return "needs_you";
    case "in_review":
      return task.subState === "ci_running" ? "checks" : "pr_opened";
    case "merged":
    case "done":
      return "merged";
    case "stopped":
      return "stopped";
    default:
      return task.state satisfies never;
  }
};

/** Maps a task's Slack milestone to Slack's `agents.sessions.setStatus` value. */
export const agentSessionStatusOf = (milestone: SlackTaskMilestone): SlackAgentSessionStatus => {
  switch (milestone) {
    case "queued":
    case "working":
    case "checks":
      return "processing";
    case "needs_you":
      return "suspended";
    case "pr_opened":
    case "failed":
      return "active";
    case "merged":
    case "stopped":
      return "closed";
    default:
      return milestone satisfies never;
  }
};

const toDisableReason = (slackError: string | null): "feature_disabled" | "missing_scope" | "not_allowed_token_type" | null => {
  if (slackError === "feature_disabled" || slackError === "missing_scope" || slackError === "not_allowed_token_type") {
    return slackError;
  }
  return null;
};

export const createSlackStatusUpdater = (deps: SlackStatusUpdaterDeps): SlackStatusUpdater => {
  const schedule = deps.schedule ?? defaultSchedule;
  const budget =
    deps.rateBudget ??
    createSlackUpdateRateBudget({
      clock: { now: () => deps.clock.now() },
      limitPerWindow: deps.workspaceLimitPerMinute ?? SLACK_TIER3_UPDATES_PER_MINUTE,
      minTaskIntervalMs: deps.minTaskIntervalMs ?? SLACK_MIN_TASK_UPDATE_INTERVAL_MS,
    });
  const slackKit = createSlackConnectKit({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    clock: deps.clock,
  });

  const pendingTimers = new Map<string, { readonly organizationId: OrganizationId; readonly taskId: TaskId; readonly cancel: () => void }>();
  const inFlight = new Set<string>();
  const dirtyDuringFlight = new Map<string, { readonly organizationId: OrganizationId; readonly taskId: TaskId }>();
  let stopped = false;

  const loadBotToken = async (
    organizationId: OrganizationId,
    installationId: SlackInstallationId,
    secretRef: string | null,
  ): Promise<string | null> => readSlackSecret(deps.secretStore, organizationId, secretRef);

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
    return loadBotToken(organizationId, installationId, row?.botTokenSecretRef ?? null);
  };

  const handleAgentSessionError = async (
    organizationId: OrganizationId,
    installationId: SlackInstallationId,
    slackError: string | null,
  ): Promise<void> => {
    const reason = toDisableReason(slackError);
    if (reason === null || !isSlackAgentSessionUnsupportedError(slackError)) {
      return;
    }
    const disabled = await disableSlackAgentSessions(
      { db: deps.db, notices: deps.notices },
      { organizationId, installationId, reason },
    );
    if (disabled.ok && disabled.changed) {
      deps.logger.info("slack.agent-sessions.disabled", { organizationId, installationId, reason });
    }
  };

  const syncAgentSession = async (input: {
    readonly organizationId: OrganizationId;
    readonly installationId: SlackInstallationId;
    readonly threadId: string;
    readonly channelId: string;
    readonly threadTs: string;
    readonly botToken: string;
    readonly agentSessionsEnabled: boolean;
    readonly previousStatus: string | null;
    readonly previousHeartbeatAt: Date | null;
    readonly milestone: SlackTaskMilestone;
    readonly renameTitle?: string;
  }): Promise<void> => {
    if (!input.agentSessionsEnabled) {
      return;
    }
    const apiOpts = {
      ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
      token: input.botToken,
    };

    if (input.renameTitle !== undefined && input.renameTitle.trim() !== "") {
      const renamed = await slackRenameAgentSession(apiOpts, {
        channelId: input.channelId,
        threadTs: input.threadTs,
        title: input.renameTitle.trim().slice(0, 120),
      });
      if (!renamed.ok) {
        if (isSlackAgentSessionUnsupportedError(renamed.slackError)) {
          await handleAgentSessionError(input.organizationId, input.installationId, renamed.slackError);
          return;
        }
        deps.logger.warn("slack.agent-sessions.rename-failed", {
          organizationId: input.organizationId,
          installationId: input.installationId,
          code: renamed.slackError ?? renamed.error.code,
        });
      }
    }

    const nextStatus = agentSessionStatusOf(input.milestone);
    const now = deps.clock.now();
    const heartbeatDue =
      nextStatus === "processing" &&
      (input.previousHeartbeatAt === null || now - input.previousHeartbeatAt.getTime() >= SLACK_AGENT_SESSION_HEARTBEAT_MS);

    if (input.previousStatus === nextStatus && !heartbeatDue) {
      return;
    }

    const setRes = await slackSetAgentSessionStatus(apiOpts, {
      channelId: input.channelId,
      threadTs: input.threadTs,
      status: nextStatus,
    });
    if (!setRes.ok) {
      if (isSlackAgentSessionUnsupportedError(setRes.slackError)) {
        await handleAgentSessionError(input.organizationId, input.installationId, setRes.slackError);
        return;
      }
      deps.logger.warn("slack.agent-sessions.status-failed", {
        organizationId: input.organizationId,
        installationId: input.installationId,
        code: setRes.slackError ?? setRes.error.code,
      });
      return;
    }

    await deps.db.slackTaskThread.update({
      where: { id: input.threadId },
      data: {
        agentSessionStatus: nextStatus,
        agentSessionHeartbeatAt: nextStatus === "processing" ? new Date(now) : null,
      },
    });
  };

  const buildCardPayload = async (organizationId: OrganizationId, taskId: TaskId) => {
    const thread = await deps.db.slackTaskThread.findFirst({
      where: { organizationId, taskId },
      include: {
        installation: {
          select: {
            id: true,
            state: true,
            botTokenSecretRef: true,
            refreshTokenSecretRef: true,
            agentSessionsEnabled: true,
          },
        },
        task: {
          select: {
            id: true,
            title: true,
            ticketKey: true,
            branchName: true,
            state: true,
            subState: true,
            needsYouReason: true,
            driverMemberId: true,
            project: { select: { name: true } },
            repos: {
              select: {
                repo: { select: { fullName: true } },
                pullRequests: {
                  orderBy: { createdAt: "asc" },
                  select: { number: true, url: true, state: true },
                },
              },
            },
          },
        },
      },
    });
    if (thread?.installation.state !== "active") {
      return null;
    }

    const driverRow =
      thread.task.driverMemberId === null
        ? null
        : await deps.db.member.findUnique({
            where: { id: thread.task.driverMemberId },
            select: { user: { select: { name: true } } },
          });

    const pullRequests: StatusCardPullRequest[] = [];
    for (const taskRepo of thread.task.repos) {
      for (const pr of taskRepo.pullRequests) {
        pullRequests.push({
          label: `${taskRepo.repo.fullName}#${String(pr.number)}`,
          url: pr.url,
        });
      }
    }

    const milestone = milestoneOfTask({
      state: thread.task.state,
      subState: thread.task.subState,
      needsYouReason: thread.task.needsYouReason,
      openPrCount: pullRequests.length,
    });

    const rendered = renderStatusCard({
      milestone,
      taskTitle: thread.task.title,
      taskKey: thread.task.ticketKey,
      taskUrl: taskUrlOf(deps.publicUrl, thread.task.id),
      projectName: thread.task.project.name,
      driverName: driverRow?.user.name ?? "Unassigned",
      branch: thread.task.branchName,
      pullRequests,
    });

    return { thread, milestone, rendered };
  };

  const scheduleAfter = (organizationId: OrganizationId, taskId: TaskId, delayMs: number): void => {
    if (stopped) {
      return;
    }
    const key = `${organizationId}:${taskId}`;
    const existing = pendingTimers.get(key);
    if (existing !== undefined) {
      return;
    }
    const cancel = schedule(() => {
      pendingTimers.delete(key);
      void flushTask(organizationId, taskId);
    }, Math.max(0, delayMs));
    pendingTimers.set(key, { organizationId, taskId, cancel });
  };

  const flushTask = async (organizationId: OrganizationId, taskId: TaskId): Promise<FlushStatusOutcome> => {
    const key = `${organizationId}:${taskId}`;
    if (inFlight.has(key)) {
      dirtyDuringFlight.set(key, { organizationId, taskId });
      return { kind: "deferred", waitMs: 50, reason: "task-cooldown" };
    }
    inFlight.add(key);

    try {
      const built = await buildCardPayload(organizationId, taskId);
      if (built === null) {
        return { kind: "skipped", reason: "no-active-thread" };
      }
      const { thread, milestone, rendered } = built;
      const installationId = slackInstallationIdSchema.parse(thread.installation.id);
      let botToken = await loadBotToken(organizationId, installationId, thread.installation.botTokenSecretRef);
      if (botToken === null) {
        return { kind: "failed", code: "missing_bot_token" };
      }

      // First post if no status message exists yet (initial status card doesn't consume `chat.update` budget).
      if (thread.statusMessageTs === null) {
        let posted = await slackPostMessage(
          { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
          {
            channel: thread.slackChannelId,
            threadTs: thread.threadTs,
            text: rendered.text,
            blocks: rendered.blocks,
            mrkdwn: true,
            unfurlLinks: false,
            unfurlMedia: false,
          },
        );
        if (!posted.ok && posted.slackError === "token_expired" && thread.installation.refreshTokenSecretRef !== null) {
          const rotated = await refreshBotTokenOnce(organizationId, installationId);
          if (rotated !== null) {
            botToken = rotated;
            posted = await slackPostMessage(
              { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
              {
                channel: thread.slackChannelId,
                threadTs: thread.threadTs,
                text: rendered.text,
                blocks: rendered.blocks,
                mrkdwn: true,
                unfurlLinks: false,
                unfurlMedia: false,
              },
            );
          }
        }
        if (!posted.ok) {
          deps.logger.warn("slack.status.post-failed", {
            organizationId,
            installationId,
            taskId,
            code: posted.slackError ?? posted.error.code,
          });
          return { kind: "failed", code: posted.slackError ?? posted.error.code };
        }
        const now = deps.clock.now();
        await deps.db.slackTaskThread.update({
          where: { id: thread.id },
          data: { statusMessageTs: posted.value.ts, lastStatusUpdatedAt: new Date(now) },
        });
        // Seed the per-task 3s cooldown from the initial post so immediate transitions coalesce cleanly.
        budget.consume(slackBudgetKey(botToken), taskId);
        await syncAgentSession({
          organizationId,
          installationId,
          threadId: thread.id,
          channelId: thread.slackChannelId,
          threadTs: thread.threadTs,
          botToken,
          agentSessionsEnabled: thread.installation.agentSessionsEnabled,
          previousStatus: thread.agentSessionStatus,
          previousHeartbeatAt: thread.agentSessionHeartbeatAt,
          milestone,
          renameTitle: thread.task.title,
        });
        return { kind: "posted", ts: posted.value.ts };
      }

      // Subsequent milestone edits go through per-task >=3s coalescing + per-workspace Tier 3 budget.
      const workspaceKey = slackBudgetKey(botToken);
      const decision = budget.consume(workspaceKey, taskId);
      if (!decision.go) {
        scheduleAfter(organizationId, taskId, decision.waitMs);
        return { kind: "deferred", waitMs: decision.waitMs, reason: decision.reason };
      }

      let updated = await slackUpdateMessage(
        { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
        {
          channel: thread.slackChannelId,
          ts: thread.statusMessageTs,
          text: rendered.text,
          blocks: rendered.blocks,
          unfurlLinks: false,
          unfurlMedia: false,
        },
      );
      if (!updated.ok && updated.slackError === "token_expired" && thread.installation.refreshTokenSecretRef !== null) {
        const rotated = await refreshBotTokenOnce(organizationId, installationId);
        if (rotated !== null) {
          botToken = rotated;
          updated = await slackUpdateMessage(
            { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
            {
              channel: thread.slackChannelId,
              ts: thread.statusMessageTs,
              text: rendered.text,
              blocks: rendered.blocks,
              unfurlLinks: false,
              unfurlMedia: false,
            },
          );
        }
      }

      if (!updated.ok) {
        if (updated.error.code === "rate-limited") {
          const retryMs = updated.error.retryAfterMs ?? 1_000;
          budget.recordRateLimit(workspaceKey, retryMs);
          scheduleAfter(organizationId, taskId, retryMs);
          deps.logger.warn("slack.status.rate-limited", {
            organizationId,
            installationId,
            taskId,
            retryAfterMs: retryMs,
          });
          return { kind: "deferred", waitMs: retryMs, reason: "retry-after" };
        }
        deps.logger.warn("slack.status.update-failed", {
          organizationId,
          installationId,
          taskId,
          code: updated.slackError ?? updated.error.code,
        });
        return { kind: "failed", code: updated.slackError ?? updated.error.code };
      }

      await deps.db.slackTaskThread.update({
        where: { id: thread.id },
        data: { lastStatusUpdatedAt: new Date(deps.clock.now()) },
      });

      await syncAgentSession({
        organizationId,
        installationId,
        threadId: thread.id,
        channelId: thread.slackChannelId,
        threadTs: thread.threadTs,
        botToken,
        agentSessionsEnabled: thread.installation.agentSessionsEnabled,
        previousStatus: thread.agentSessionStatus,
        previousHeartbeatAt: thread.agentSessionHeartbeatAt,
        milestone,
      });

      return { kind: "updated", ts: updated.value.ts };
    } finally {
      inFlight.delete(key);
      const dirty = dirtyDuringFlight.get(key);
      if (dirty !== undefined) {
        dirtyDuringFlight.delete(key);
        scheduleAfter(dirty.organizationId, dirty.taskId, 50);
      }
    }
  };

  const scheduleUpdate = (organizationId: OrganizationId, taskId: TaskId): void => {
    scheduleAfter(organizationId, taskId, 0);
  };

  const postInitialStatusCard = (input: {
    readonly organizationId: OrganizationId;
    readonly taskId: TaskId;
  }): Promise<FlushStatusOutcome> => flushTask(input.organizationId, input.taskId);

  const refreshAgentSessionHeartbeats = async (): Promise<{ readonly refreshed: number; readonly disabled: number }> => {
    const cutoff = new Date(deps.clock.now() - SLACK_AGENT_SESSION_HEARTBEAT_MS);
    const due = await deps.db.slackTaskThread.findMany({
      where: {
        agentSessionStatus: "processing",
        OR: [{ agentSessionHeartbeatAt: null }, { agentSessionHeartbeatAt: { lte: cutoff } }],
        installation: { state: "active", agentSessionsEnabled: true },
        task: { state: { in: ["queued", "preparing", "running"] } },
      },
      include: {
        installation: { select: { id: true, botTokenSecretRef: true, agentSessionsEnabled: true } },
      },
    });

    let refreshed = 0;
    let disabled = 0;

    for (const thread of due) {
      const organizationId = organizationIdSchema.parse(thread.organizationId);
      const installationId = slackInstallationIdSchema.parse(thread.installation.id);
      const botToken = await loadBotToken(organizationId, installationId, thread.installation.botTokenSecretRef);
      if (botToken === null) {
        continue;
      }
      const res = await slackSetAgentSessionStatus(
        { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
        { channelId: thread.slackChannelId, threadTs: thread.threadTs, status: "processing" },
      );
      if (res.ok) {
        await deps.db.slackTaskThread.update({
          where: { id: thread.id },
          data: { agentSessionHeartbeatAt: new Date(deps.clock.now()) },
        });
        refreshed += 1;
      } else if (isSlackAgentSessionUnsupportedError(res.slackError)) {
        await handleAgentSessionError(organizationId, installationId, res.slackError);
        disabled += 1;
      }
    }

    return { refreshed, disabled };
  };

  return {
    postInitialStatusCard,
    scheduleUpdate,
    flushTask,
    refreshAgentSessionHeartbeats,
    stop: () => {
      stopped = true;
      for (const entry of pendingTimers.values()) {
        entry.cancel();
      }
      pendingTimers.clear();
      dirtyDuringFlight.clear();
    },
    pendingCount: () => pendingTimers.size,
  };
};

export { taskIdSchema };
