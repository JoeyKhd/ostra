import { randomUUID } from "node:crypto";

import {
  renderConnectPrompt,
  renderProjectPicker,
  slackPostEphemeral,
  slackPostMessage,
  slackRequestUserAuth,
} from "@ostra/adapter-slack";
import {
  answerQuestion,
  appendServerEvent,
  createPromptTask,
  createSlackLinkState,
  decideSlackMessage,
  resolveSlackActor,
  sendMemberMessageInTx,
  stopTask,
} from "@ostra/domain";
import type { JobPayload } from "@ostra/domain";
import type { JobHandler } from "@ostra/jobs";
import {
  clientMessageIdSchema,
  memberIdSchema,
  needsYouItemIdSchema,
  organizationIdSchema,
  projectIdSchema,
  questionIdSchema,
  runnerIdSchema,
  runnerLimits,
  sessionIdSchema,
  taskEventSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { OrganizationId, ProjectId, SlackInstallationId, TaskId } from "@ostra/protocol";

import { prefetchLinkedDocsForPromptMessage } from "../connectors/linked-docs.ts";
import type { LinkedDocsPrefetchDeps } from "../connectors/linked-docs.ts";
import {
  handleSlackBlockAction,
  handleSlackViewSubmission,
  inspectSlackUser,
  syncNeedsYouThreadCard,
} from "./interactions.ts";
import type { SlackInteractionsDeps } from "./interactions.ts";
import { readSlackSecret } from "./token-refresh.ts";

// Slack conversations worker (F-168/c1, c2, c4, c5; F-169/c2, c4, c5, c6; F-170/c5; F-171/c1..c3, c5;
// F-172/c5; ADR 0078):
// Processes `slack.inbound` jobs for `app_mention`, `message.im`, matching `message.channels`/
// `message.groups` & `catch_up`, `user_connection`, `agent_session_stopped`, `block_actions`, and
// `view_submission`. Marks `SlackInboundEvent.processedAt` idempotently so sub-3s interactive fast
// path and queued workers never double-execute.
// Never logs tokens, signing secrets, link state nonces, emails, or Slack message/prompt text.

export type SlackConversationsDeps = SlackInteractionsDeps;

export type SlackInboundOutcome =
  | { readonly outcome: "duplicate" }
  | { readonly outcome: "started"; readonly taskId: TaskId; readonly taskKind: "code" | "refine" }
  | { readonly outcome: "picker-posted" }
  | { readonly outcome: "steered"; readonly taskId: TaskId; readonly mode: "default" | "interrupt" }
  | { readonly outcome: "reopened"; readonly taskId: TaskId }
  | { readonly outcome: "stopped"; readonly taskId: TaskId }
  | { readonly outcome: "answered"; readonly itemId?: string }
  | { readonly outcome: "modal-opened"; readonly viewId: string }
  | { readonly outcome: "auth-requested" }
  | { readonly outcome: "prompted-connect" }
  | { readonly outcome: "prompted-bind" }
  | { readonly outcome: "ignored"; readonly reason: string }
  | { readonly outcome: "refused"; readonly reason: string };

const auditIgnoredExternal = async (
  deps: Pick<SlackConversationsDeps, "db" | "audit">,
  input: {
    readonly organizationId: OrganizationId;
    readonly installationId: SlackInstallationId;
    readonly reason: string;
    readonly surface: string;
  },
): Promise<void> => {
  await deps.db.$transaction((tx) =>
    deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor: { kind: "system", id: null },
      action: "slack.ignored-external",
      entity: "connection",
      entityId: input.installationId,
      data: { reason: input.reason, surface: input.surface },
    }),
  );
};

const prefetchSlackLinkedDocs = async (
  linkedDocs: LinkedDocsPrefetchDeps,
  logger: SlackConversationsDeps["logger"],
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly taskId: TaskId;
    readonly text: string;
  },
): Promise<void> => {
  try {
    await prefetchLinkedDocsForPromptMessage(linkedDocs, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: input.taskId,
      origin: "slack_prompt",
      text: input.text,
    });
  } catch (error: unknown) {
    logger.warn("slack.linked-docs.prefetch-failed", {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: input.taskId,
      error: error instanceof Error ? error.name : "unknown",
    });
  }
};

/**
 * Claims an inbound event row by setting `processedAt` atomically (compare-and-set on
 * `processedAt: null`). Returns the claim timestamp for the single winner, `null` if already processed.
 */
const claimInboundProcessing = async (
  deps: Pick<SlackConversationsDeps, "db" | "clock">,
  installationId: SlackInstallationId,
  deliveryKey: string,
): Promise<Date | null> => {
  const claimedAt = new Date(deps.clock.now());
  const claimed = await deps.db.slackInboundEvent.updateMany({
    where: { installationId, deliveryKey, processedAt: null },
    data: { processedAt: claimedAt },
  });
  return claimed.count === 1 ? claimedAt : null;
};

/** Releases an inbound claim if execution threw so retries or fallback workers can reprocess it. */
const releaseInboundClaim = async (
  deps: Pick<SlackConversationsDeps, "db" | "logger">,
  organizationId: OrganizationId,
  installationId: SlackInstallationId,
  deliveryKey: string,
  claimedAt: Date,
): Promise<void> => {
  try {
    await deps.db.slackInboundEvent.updateMany({
      where: { installationId, deliveryKey, processedAt: claimedAt },
      data: { processedAt: null },
    });
  } catch (releaseError: unknown) {
    deps.logger.warn("slack.inbound.release-claim-failed", {
      organizationId,
      installationId,
      error: releaseError instanceof Error ? releaseError.name : "unknown",
    });
  }
};

/**
 * Processes one `slack.inbound` payload idempotently. Exported for direct tests, the sub-3s
 * interactive fast path, and `slackInboundHandler`.
 */
export const processSlackInbound = async (
  deps: SlackConversationsDeps,
  payload: JobPayload<"slack.inbound">,
  options: { readonly skipClaim?: boolean } = {},
): Promise<SlackInboundOutcome> => {
  let claimedAt: Date | null = null;
  if (options.skipClaim !== true) {
    claimedAt = await claimInboundProcessing(deps, payload.installationId, payload.deliveryKey);
    if (claimedAt === null) {
      return { outcome: "duplicate" };
    }
  }

  try {
    return await executeSlackInbound(deps, payload);
  } catch (error: unknown) {
    if (claimedAt !== null) {
      await releaseInboundClaim(deps, payload.organizationId, payload.installationId, payload.deliveryKey, claimedAt);
    }
    throw error;
  }
};

const executeSlackInbound = async (
  deps: SlackConversationsDeps,
  payload: JobPayload<"slack.inbound">,
): Promise<SlackInboundOutcome> => {
  const { organizationId, installationId, event } = payload;

  switch (event.kind) {
    case "block_actions": {
      const res = await handleSlackBlockAction(deps, { organizationId, installationId, event });
      switch (res.outcome) {
        case "answered":
          return { outcome: "answered", itemId: res.itemId };
        case "modal-opened":
          return { outcome: "modal-opened", viewId: res.viewId };
        case "started":
          return { outcome: "started", taskId: res.taskId, taskKind: res.taskKind };
        case "auth-requested":
          return { outcome: "auth-requested" };
        case "prompted-connect":
          return { outcome: "prompted-connect" };
        case "ignored":
          return { outcome: "ignored", reason: res.reason };
        case "refused":
          return { outcome: "refused", reason: res.reason };
        default:
          return res satisfies never;
      }
    }

    case "view_submission": {
      const res = await handleSlackViewSubmission(deps, { organizationId, installationId, event });
      switch (res.outcome) {
        case "answered":
          return { outcome: "answered", itemId: res.itemId };
        case "modal-opened":
          return { outcome: "modal-opened", viewId: res.viewId };
        case "started":
          return { outcome: "started", taskId: res.taskId, taskKind: res.taskKind };
        case "auth-requested":
          return { outcome: "auth-requested" };
        case "prompted-connect":
          return { outcome: "prompted-connect" };
        case "ignored":
          return { outcome: "ignored", reason: res.reason };
        case "refused":
          return { outcome: "refused", reason: res.reason };
        default:
          return res satisfies never;
      }
    }

    case "app_home_opened":
      return { outcome: "ignored", reason: "app-home-opened" };

    case "user_connection": {
      const installation = await deps.db.slackInstallation.findFirst({
        where: { id: installationId, organizationId, state: "active" },
        select: { id: true, teamId: true, botTokenSecretRef: true },
      });
      if (installation?.teamId === null || installation === null) {
        return { outcome: "ignored", reason: "installation-not-active" };
      }
      const botToken = await readSlackSecret(deps.secretStore, organizationId, installation.botTokenSecretRef);
      if (botToken === null) {
        return { outcome: "ignored", reason: "missing-bot-token" };
      }
      const profile = await inspectSlackUser({
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
        botToken,
        slackUserId: event.slackUserId,
        fallbackTeamId: event.userTeamId,
      });
      if (!profile.verified) {
        if (profile.retryable) {
          throw new Error(`slack users.info transient failure (${profile.errorCode})`);
        }
        deps.logger.warn("slack.user-info.unverified", {
          organizationId,
          installationId,
          surface: "user_connection",
          errorCode: profile.errorCode,
        });
        return { outcome: "refused", reason: "user-unverified" };
      }
      if (
        profile.isBot ||
        profile.deleted ||
        profile.isStranger ||
        profile.userTeamId !== installation.teamId
      ) {
        const reason = profile.isBot ? "bot" : profile.deleted ? "deleted" : "outsider";
        await auditIgnoredExternal(deps, {
          organizationId,
          installationId,
          reason,
          surface: "user_connection",
        });
        return { outcome: "ignored", reason };
      }
      const created = await createSlackLinkState(
        { db: deps.db, clock: deps.clock },
        { kind: "slack", organizationId, installationId, slackUserId: event.slackUserId },
      );
      if (!created.ok) {
        return { outcome: "refused", reason: created.error };
      }
      const authUrl = `${deps.publicUrl.replace(/\/+$/, "")}/account/slack/link?state=${encodeURIComponent(created.state)}`;
      const requested = await slackRequestUserAuth(
        { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
        {
          userId: event.slackUserId,
          authUrl,
          ...(event.triggerId === null ? {} : { triggerId: event.triggerId }),
        },
      );
      if (!requested.ok) {
        deps.logger.warn("slack.user-connection.request-auth-failed", {
          organizationId,
          installationId,
          code: requested.slackError ?? requested.error.code,
        });
        return { outcome: "refused", reason: requested.slackError ?? requested.error.code };
      }
      return { outcome: "auth-requested" };
    }

    case "agent_session_stopped": {
      const installation = await deps.db.slackInstallation.findFirst({
        where: { id: installationId, organizationId, state: "active" },
        select: { id: true, teamId: true, teamName: true, botTokenSecretRef: true },
      });
      if (installation?.teamId === null || installation === null) {
        return { outcome: "ignored", reason: "installation-not-active" };
      }
      const botToken = await readSlackSecret(deps.secretStore, organizationId, installation.botTokenSecretRef);
      if (botToken === null) {
        return { outcome: "ignored", reason: "missing-bot-token" };
      }
      const profile = await inspectSlackUser({
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
        botToken,
        slackUserId: event.slackUserId,
        fallbackTeamId: event.userTeamId,
      });
      if (!profile.verified) {
        if (profile.retryable) {
          throw new Error(`slack users.info transient failure (${profile.errorCode})`);
        }
        deps.logger.warn("slack.user-info.unverified", {
          organizationId,
          installationId,
          surface: "agent_session_stopped",
          errorCode: profile.errorCode,
        });
        return { outcome: "refused", reason: "user-unverified" };
      }
      const actor = await resolveSlackActor(deps.db, {
        organizationId,
        installationId,
        installationTeamId: installation.teamId,
        slackUserId: event.slackUserId,
        userTeamId: profile.userTeamId,
        isBot: profile.isBot,
        isStranger: profile.isStranger,
        deleted: profile.deleted,
      });
      if (actor.kind === "ignored") {
        await auditIgnoredExternal(deps, {
          organizationId,
          installationId,
          reason: actor.reason,
          surface: "agent_session_stopped",
        });
        return { outcome: "ignored", reason: actor.reason };
      }
      if (actor.kind === "unlinked") {
        return { outcome: "refused", reason: "unlinked" };
      }

      const thread = await deps.db.slackTaskThread.findUnique({
        where: {
          installationId_slackChannelId_threadTs: {
            installationId,
            slackChannelId: event.channelId,
            threadTs: event.threadTs,
          },
        },
        select: { taskId: true },
      });
      if (thread === null) {
        return { outcome: "ignored", reason: "no-task-thread" };
      }
      const taskId = taskIdSchema.parse(thread.taskId);
      const stopped = await deps.db.$transaction((tx) =>
        stopTask(
          { tx, scope: actor.scope, outbox: deps.outbox, notices: deps.notices, audit: deps.audit, clock: deps.clock, jobs: deps.jobs },
          { taskId },
        ),
      );
      if (!stopped.ok) {
        return { outcome: "refused", reason: stopped.error };
      }
      await deps.statusUpdater.flushTask(organizationId, taskId);
      return { outcome: "stopped", taskId };
    }

    case "message": {
      const installation = await deps.db.slackInstallation.findFirst({
        where: { id: installationId, organizationId, state: "active" },
        select: { id: true, state: true, teamId: true, teamName: true, botUserId: true, botTokenSecretRef: true },
      });
      if (installation?.teamId === null || installation === null) {
        return { outcome: "ignored", reason: "installation-not-active" };
      }
      const botToken = await readSlackSecret(deps.secretStore, organizationId, installation.botTokenSecretRef);
      if (botToken === null) {
        return { outcome: "ignored", reason: "missing-bot-token" };
      }

      // Never act on our own bot's messages.
      if (installation.botUserId !== null && event.slackUserId === installation.botUserId) {
        return { outcome: "ignored", reason: "self-bot" };
      }

      const profile = await inspectSlackUser({
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
        botToken,
        slackUserId: event.slackUserId,
        fallbackTeamId: event.userTeamId,
        fallbackIsBot: event.isBot,
      });
      if (!profile.verified) {
        if (profile.retryable) {
          throw new Error(`slack users.info transient failure (${profile.errorCode})`);
        }
        deps.logger.warn("slack.user-info.unverified", {
          organizationId,
          installationId,
          surface: event.source,
          errorCode: profile.errorCode,
        });
        return { outcome: "refused", reason: "user-unverified" };
      }

      const actor = await resolveSlackActor(deps.db, {
        organizationId,
        installationId,
        installationTeamId: installation.teamId,
        slackUserId: event.slackUserId,
        userTeamId: profile.userTeamId,
        isBot: profile.isBot,
        isStranger: profile.isStranger,
        deleted: profile.deleted,
      });

      if (actor.kind === "ignored") {
        await auditIgnoredExternal(deps, {
          organizationId,
          installationId,
          reason: actor.reason,
          surface: event.source,
        });
        return { outcome: "ignored", reason: actor.reason };
      }

      const effectiveThreadTs = event.threadTs ?? null;
      const threadRow =
        effectiveThreadTs === null
          ? null
          : await deps.db.slackTaskThread.findUnique({
              where: {
                installationId_slackChannelId_threadTs: {
                  installationId,
                  slackChannelId: event.channelId,
                  threadTs: effectiveThreadTs,
                },
              },
              include: {
                project: { select: { id: true, organizationId: true, access: true } },
                task: { select: { id: true, state: true, driverMemberId: true } },
              },
            });

      const channelBinding =
        threadRow === null && event.channelKind === "channel"
          ? await deps.db.slackProjectChannel.findUnique({
              where: {
                installationId_slackChannelId: {
                  installationId,
                  slackChannelId: event.channelId,
                },
              },
              include: {
                project: { select: { id: true, organizationId: true, access: true } },
              },
            })
          : null;

      const project =
        threadRow !== null
          ? {
              id: projectIdSchema.parse(threadRow.project.id),
              organizationId: organizationIdSchema.parse(threadRow.project.organizationId),
              access: threadRow.project.access,
            }
          : channelBinding !== null
            ? {
                id: projectIdSchema.parse(channelBinding.project.id),
                organizationId: organizationIdSchema.parse(channelBinding.project.organizationId),
                access: channelBinding.project.access,
              }
            : null;

      const openQuestionItem =
        threadRow === null
          ? null
          : await deps.db.needsYouItem.findFirst({
              where: {
                organizationId,
                taskId: threadRow.task.id,
                reason: "question",
                state: "open",
                questionId: { not: null },
              },
              orderBy: { createdAt: "desc" },
              select: { id: true, questionId: true },
            });

      // For DM starts outside an existing task thread, load accessible projects & member's last-used project (Q400).
      let accessibleProjects: readonly { readonly id: ProjectId; readonly organizationId: OrganizationId; readonly access: "open" | "restricted"; readonly name: string; readonly slug: string }[] = [];
      let lastProjectId: ProjectId | null = null;
      if (event.channelKind === "dm" && threadRow === null && actor.kind === "linked") {
        const [projects, latestTask] = await Promise.all([
          deps.db.project.findMany({
            where: { organizationId },
            orderBy: { name: "asc" },
            select: { id: true, organizationId: true, access: true, name: true, slug: true },
          }),
          deps.db.task.findFirst({
            where: { organizationId, OR: [{ driverMemberId: actor.memberId }, { creatorMemberId: actor.memberId }] },
            orderBy: { createdAt: "desc" },
            select: { projectId: true },
          }),
        ]);
        accessibleProjects = projects.map((row) => ({
          id: projectIdSchema.parse(row.id),
          organizationId: organizationIdSchema.parse(row.organizationId),
          access: row.access,
          name: row.name,
          slug: row.slug,
        }));
        lastProjectId = latestTask === null ? null : projectIdSchema.parse(latestTask.projectId);
      }

      const connectKey = `${installationId}:${event.channelId}:${effectiveThreadTs ?? "root"}:${event.slackUserId}`;
      const bindKey = `${installationId}:${event.channelId}`;

      const decision = decideSlackMessage({
        installation: { state: installation.state, botUserId: installation.botUserId },
        actor,
        slackUserId: event.slackUserId,
        channel: { id: event.channelId, kind: event.channelKind },
        thread: threadRow === null ? null : { threadTs: threadRow.threadTs },
        project,
        liveTask:
          threadRow === null
            ? null
            : {
                id: taskIdSchema.parse(threadRow.task.id),
                state: threadRow.task.state,
                driverMemberId:
                  threadRow.task.driverMemberId === null ? null : memberIdSchema.parse(threadRow.task.driverMemberId),
              },
        openQuestion:
          openQuestionItem?.questionId === null || openQuestionItem === null
            ? null
            : { questionId: questionIdSchema.parse(openQuestionItem.questionId) },
        accessibleProjects,
        lastProjectId,
        rawText: event.text,
        isAppMention: event.source === "app_mention",
      });

      const apiOpts = { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken };
      const replyThreadTs = effectiveThreadTs ?? event.messageTs;

      switch (decision.kind) {
        case "ignore":
          return { outcome: "ignored", reason: decision.reason };

        case "prompt-connect": {
          if (!deps.prompts.markConnectPrompted(connectKey)) {
            return { outcome: "ignored", reason: "already-prompted-connect" };
          }
          const rendered = renderConnectPrompt({
            workspaceName: installation.teamName,
            connectUrl: `${deps.publicUrl.replace(/\/+$/, "")}/account`,
          });
          if (event.channelKind === "channel") {
            await slackPostEphemeral(apiOpts, {
              channel: event.channelId,
              user: event.slackUserId,
              threadTs: replyThreadTs,
              text: rendered.text,
              blocks: rendered.blocks,
            });
          } else {
            await slackPostMessage(apiOpts, {
              channel: event.channelId,
              threadTs: replyThreadTs,
              text: rendered.text,
              blocks: rendered.blocks,
              mrkdwn: true,
              unfurlLinks: false,
              unfurlMedia: false,
            });
          }
          return { outcome: "prompted-connect" };
        }

        case "prompt-bind": {
          if (!deps.prompts.markBindPrompted(bindKey)) {
            return { outcome: "ignored", reason: "already-prompted-bind" };
          }
          await slackPostMessage(apiOpts, {
            channel: event.channelId,
            threadTs: replyThreadTs,
            text: `This channel is not bound to an ostra project yet. A project admin can bind it under Project › Settings › Slack channels (${deps.publicUrl.replace(/\/+$/, "")}).`,
            mrkdwn: false,
            unfurlLinks: false,
            unfurlMedia: false,
          });
          return { outcome: "prompted-bind" };
        }

        case "start-code":
        case "start-refine": {
          if (actor.kind !== "linked") {
            return { outcome: "refused", reason: "unlinked" };
          }
          const taskKind = decision.kind === "start-refine" ? "refine" : "code";
          const started = await deps.db.$transaction(async (tx) => {
            const res = await createPromptTask(
              { tx, scope: actor.scope, jobs: deps.jobs, notices: deps.notices, audit: deps.audit, clock: deps.clock },
              { projectId: decision.projectId, prompt: decision.prompt, kind: taskKind },
            );
            if (!res.ok) {
              return res;
            }
            await tx.slackTaskThread.create({
              data: {
                organizationId,
                projectId: decision.projectId,
                taskId: res.taskId,
                installationId,
                slackChannelId: event.channelId,
                threadTs: replyThreadTs,
                originKind: event.channelKind,
                lastCaughtUpTs: event.messageTs,
              },
            });
            await deps.audit.recordInTx(tx, {
              organizationId,
              projectId: decision.projectId,
              actor: { kind: "member", id: actor.memberId },
              action: "slack.command",
              entity: "task",
              entityId: res.taskId,
              data: { kind: taskKind, origin: event.channelKind, installationId },
            });
            return res;
          });
          if (!started.ok) {
            deps.logger.info("slack.command.start-refused", {
              organizationId,
              installationId,
              projectId: decision.projectId,
              reason: started.error,
            });
            return { outcome: "refused", reason: started.error };
          }
          if (deps.linkedDocs !== undefined && decision.prompt.trim() !== "") {
            await prefetchSlackLinkedDocs(deps.linkedDocs, deps.logger, {
              organizationId,
              projectId: decision.projectId,
              taskId: started.taskId,
              text: decision.prompt,
            });
          }
          await deps.statusUpdater.postInitialStatusCard({ organizationId, taskId: started.taskId });
          return { outcome: "started", taskId: started.taskId, taskKind };
        }

        case "pick-project": {
          if (actor.kind !== "linked") {
            return { outcome: "refused", reason: "unlinked" };
          }
          const promptId = randomUUID();
          const picker = renderProjectPicker({
            projects: decision.candidates.map((candidate) => ({
              id: candidate.projectId,
              name: candidate.name,
              slug: candidate.slug,
              lastUsed: candidate.lastUsed,
            })),
            pendingPromptId: promptId,
          });
          const posted = await slackPostMessage(apiOpts, {
            channel: event.channelId,
            threadTs: replyThreadTs,
            text: picker.text,
            blocks: picker.blocks,
            mrkdwn: true,
            unfurlLinks: false,
            unfurlMedia: false,
          });
          deps.prompts.putPendingDm(promptId, {
            organizationId,
            installationId,
            memberId: actor.memberId,
            slackUserId: event.slackUserId,
            channelId: event.channelId,
            threadTs: replyThreadTs,
            pickerMessageTs: posted.ok ? posted.value.ts : null,
            taskKind: decision.taskKind,
            prompt: decision.prompt,
            createdAt: deps.clock.now(),
          });
          return { outcome: "picker-posted" };
        }

        case "steer": {
          if (actor.kind !== "linked") {
            return { outcome: "refused", reason: "unlinked" };
          }
          const clientMessageId = clientMessageIdSchema.parse(`slack:${event.channelId}:${event.messageTs}`);
          const steered = await deps.db.$transaction(async (tx) => {
            if (decision.needsTakeover) {
              await tx.task.update({
                where: { id: decision.taskId },
                data: { driverMemberId: actor.memberId },
              });
            }
            if (decision.mode === "interrupt") {
              const [lease, session] = await Promise.all([
                tx.lease.findFirst({ where: { taskId: decision.taskId, state: "active" }, select: { runnerId: true } }),
                tx.session.findFirst({
                  where: { taskId: decision.taskId, state: { in: ["starting", "running", "waiting"] } },
                  orderBy: { startedAt: "desc" },
                  select: { id: true, projectId: true },
                }),
              ]);
              if (lease !== null && session !== null) {
                const now = deps.clock.now();
                const sessionId = sessionIdSchema.parse(session.id);
                const projectId = projectIdSchema.parse(session.projectId);
                await appendServerEvent(tx, {
                  organizationId,
                  projectId,
                  taskId: decision.taskId,
                  sessionId,
                  at: now,
                  event: { kind: "turn.cancel_requested", memberId: actor.memberId },
                });
                await deps.outbox.enqueueInTx(tx, organizationId, runnerIdSchema.parse(lease.runnerId), {
                  kind: "interrupt",
                  body: { sessionId },
                  notAfter: now + runnerLimits.offerTimeoutMs,
                  task: { taskId: decision.taskId, projectId },
                });
              }
            }
            const res = await sendMemberMessageInTx(
              {
                jobs: deps.jobs,
                outbox: deps.outbox,
                notices: deps.notices,
                audit: deps.audit,
                clock: deps.clock,
                spendCap: deps.spendCap,
                timers: deps.timers,
              },
              tx,
              actor.scope,
              {
                taskId: decision.taskId,
                clientMessageId,
                text: decision.prompt,
                intent: "message",
                sender: "anyone",
              },
            );
            if (res.ok && project !== null) {
              await deps.audit.recordInTx(tx, {
                organizationId,
                projectId: project.id,
                actor: { kind: "member", id: actor.memberId },
                action: "slack.command",
                entity: "task",
                entityId: decision.taskId,
                data: { kind: "steer", mode: decision.mode, takeover: decision.needsTakeover, installationId },
              });
            }
            return res;
          });
          if (!steered.ok) {
            return { outcome: "refused", reason: steered.error };
          }
          if (deps.linkedDocs !== undefined && project !== null && decision.prompt.trim() !== "") {
            await prefetchSlackLinkedDocs(deps.linkedDocs, deps.logger, {
              organizationId,
              projectId: project.id,
              taskId: decision.taskId,
              text: decision.prompt,
            });
          }
          deps.statusUpdater.scheduleUpdate(organizationId, decision.taskId);
          return { outcome: "steered", taskId: decision.taskId, mode: decision.mode };
        }

        case "reopen": {
          if (actor.kind !== "linked") {
            return { outcome: "refused", reason: "unlinked" };
          }
          const clientMessageId = clientMessageIdSchema.parse(`slack:${event.channelId}:${event.messageTs}`);
          const reopened = await deps.db.$transaction(async (tx) => {
            const res = await sendMemberMessageInTx(
              {
                jobs: deps.jobs,
                outbox: deps.outbox,
                notices: deps.notices,
                audit: deps.audit,
                clock: deps.clock,
                spendCap: deps.spendCap,
                timers: deps.timers,
              },
              tx,
              actor.scope,
              {
                taskId: decision.taskId,
                clientMessageId,
                text: decision.prompt,
                intent: "message",
                sender: "anyone",
              },
            );
            if (res.ok && project !== null) {
              await deps.audit.recordInTx(tx, {
                organizationId,
                projectId: project.id,
                actor: { kind: "member", id: actor.memberId },
                action: "slack.command",
                entity: "task",
                entityId: decision.taskId,
                data: { kind: "reopen", installationId },
              });
            }
            return res;
          });
          if (!reopened.ok) {
            return { outcome: "refused", reason: reopened.error };
          }
          if (deps.linkedDocs !== undefined && project !== null && decision.prompt.trim() !== "") {
            await prefetchSlackLinkedDocs(deps.linkedDocs, deps.logger, {
              organizationId,
              projectId: project.id,
              taskId: decision.taskId,
              text: decision.prompt,
            });
          }
          deps.statusUpdater.scheduleUpdate(organizationId, decision.taskId);
          return { outcome: "reopened", taskId: decision.taskId };
        }

        case "answer-question": {
          if (actor.kind !== "linked") {
            return { outcome: "refused", reason: "unlinked" };
          }
          const askedRow = await deps.db.event.findFirst({
            where: {
              taskId: decision.taskId,
              kind: "question.asked",
              payload: { path: ["questionId"], equals: decision.questionId },
            },
            orderBy: { seq: "desc" },
            select: { payload: true },
          });
          const asked = taskEventSchema.safeParse(askedRow?.payload);
          if (!asked.success || asked.data.kind !== "question.asked") {
            return { outcome: "refused", reason: "question-not-found" };
          }
          const answers: Record<string, string> = {};
          const other: string[] = [];
          for (const field of asked.data.fields) {
            answers[field.id] = decision.answer;
            if (field.type === "select" && !(field.options ?? []).includes(decision.answer)) {
              other.push(field.id);
            }
          }
          const answered = await answerQuestion(
            {
              db: deps.db,
              jobs: deps.jobs,
              outbox: deps.outbox,
              notices: deps.notices,
              audit: deps.audit,
              clock: deps.clock,
              ...(deps.spendCap === undefined ? {} : { spendCap: deps.spendCap }),
              ...(deps.timers === undefined ? {} : { timers: deps.timers }),
            },
            actor.scope,
            {
              taskId: decision.taskId,
              questionId: decision.questionId,
              answers,
              ...(other.length === 0 ? {} : { other }),
            },
          );
          if (!answered.ok) {
            return { outcome: "refused", reason: answered.error };
          }
          if (openQuestionItem !== null) {
            const itemId = needsYouItemIdSchema.parse(openQuestionItem.id);
            await syncNeedsYouThreadCard(deps, {
              organizationId,
              itemId,
              change: "answered",
              outcomeLabel: "Answered",
            });
            return { outcome: "answered", itemId };
          }
          return { outcome: "answered" };
        }

        default:
          return decision satisfies never;
      }
    }

    default:
      return event satisfies never;
  }
};

/** `slack.inbound` job worker: runs `processSlackInbound` with safe ID-only logging. */
export const slackInboundHandler =
  (deps: SlackConversationsDeps): JobHandler<"slack.inbound"> =>
  async (context) => {
    const result = await processSlackInbound(deps, context.payload);
    context.logger.info("slack.inbound.processed", {
      organizationId: context.payload.organizationId,
      installationId: context.payload.installationId,
      kind: context.payload.event.kind,
      outcome: result.outcome,
    });
  };
