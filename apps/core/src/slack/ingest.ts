import type { Logger } from "@ostra/adapter-sdk";
import { SLACK_MODAL_INPUT_IDS } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import type { JobPayload } from "@ostra/domain";
import type { Jobs } from "@ostra/jobs";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";
import { z } from "zod";

// Shared durable inbox & fast-drop for inbound Slack events (F-167/c5, F-171/c3..c4; ADR 0011,
// ADR 0078, Q397). Both Socket Mode (`socket-supervisor.ts`) and HTTP mode (`webhooks/slack.ts`)
// call `ingestSlackEnvelope`:
// 1. For `message.channels` / `message.groups`, checks `SlackTaskThread` BEFORE touching
//    `SlackInboundEvent`; any non-task message is dropped immediately with zero DB writes and zero
//    stored text (`F-171/c4`).
// 2. For all relevant events, inserts `SlackInboundEvent (installationId, deliveryKey)` and
//    enqueues `slack.inbound` in ONE Postgres transaction BEFORE returning `{ ack: true }`
//    (ADR 0011). Duplicate `deliveryKey` returns `{ outcome: "duplicate", ack: true }` as a no-op.
// 3. Never logs Slack message text, answer text, tokens, signing secrets or ticket URLs.

type SlackInboundPayload = JobPayload<"slack.inbound">;
export type SlackInboundEventPayload = SlackInboundPayload["event"];

const DEFAULT_INSERT_DEADLINE_MS = 2_000;

/** Compares two Slack `ts` strings (`<seconds>.<micros>`) numerically. */
export const compareSlackTs = (a: string, b: string): number => {
  const [aSecStr, aSeqStr] = a.split(".");
  const [bSecStr, bSeqStr] = b.split(".");
  const aSec = Number.parseInt(aSecStr ?? "0", 10);
  const bSec = Number.parseInt(bSecStr ?? "0", 10);
  if (aSec !== bSec) {
    return aSec - bSec;
  }
  const aSeq = Number.parseInt((aSeqStr ?? "0").padEnd(6, "0").slice(0, 6), 10);
  const bSeq = Number.parseInt((bSeqStr ?? "0").padEnd(6, "0").slice(0, 6), 10);
  return aSeq - bSeq;
};

// ---------- Vendor payload schemas (`z.looseObject` tolerates unknown Slack fields) ----------

const eventCallbackSchema = z.looseObject({
  type: z.literal("event_callback"),
  event_id: z.string().min(1).optional(),
  event_time: z.number().optional(),
  team_id: z.string().min(1).optional(),
  event: z.looseObject({
    type: z.string().min(1),
  }),
});

const messageEventSchema = z.looseObject({
  type: z.enum(["app_mention", "message"]),
  channel: z.string().min(1),
  channel_type: z.string().optional(),
  user: z.string().min(1).optional(),
  team: z.string().min(1).optional(),
  bot_id: z.string().min(1).optional(),
  subtype: z.string().optional(),
  text: z.string().optional(),
  ts: z.string().min(1),
  thread_ts: z.string().min(1).optional(),
});

const userConnectionEventSchema = z.looseObject({
  type: z.literal("user_connection"),
  user_id: z.string().min(1).optional(),
  user: z.union([z.string().min(1), z.looseObject({ id: z.string().min(1), team_id: z.string().optional() })]).optional(),
  team_id: z.string().min(1).optional(),
  trigger_id: z.string().min(1).optional(),
});

const agentSessionStoppedEventSchema = z.looseObject({
  type: z.literal("agent_session_stopped"),
  channel_id: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  thread_ts: z.string().min(1),
  user_id: z.string().min(1).optional(),
  user: z.union([z.string().min(1), z.looseObject({ id: z.string().min(1), team_id: z.string().optional() })]).optional(),
  team_id: z.string().min(1).optional(),
});

const appHomeOpenedEventSchema = z.looseObject({
  type: z.literal("app_home_opened"),
  user: z.string().min(1),
  tab: z.string().optional(),
});

const blockActionsPayloadSchema = z.looseObject({
  type: z.literal("block_actions"),
  trigger_id: z.string().min(1).optional(),
  user: z.looseObject({
    id: z.string().min(1),
    team_id: z.string().min(1).optional(),
  }),
  team: z.looseObject({ id: z.string().min(1).optional() }).optional(),
  channel: z.looseObject({ id: z.string().min(1) }).optional(),
  container: z
    .looseObject({
      channel_id: z.string().min(1).optional(),
      message_ts: z.string().min(1).optional(),
      thread_ts: z.string().min(1).optional(),
    })
    .optional(),
  message: z
    .looseObject({
      ts: z.string().min(1).optional(),
      thread_ts: z.string().min(1).optional(),
    })
    .optional(),
  actions: z
    .array(
      z.looseObject({
        action_id: z.string().min(1),
        action_ts: z.string().min(1).optional(),
        value: z.string().optional(),
      }),
    )
    .min(1),
});

const viewSubmissionPayloadSchema = z.looseObject({
  type: z.literal("view_submission"),
  trigger_id: z.string().min(1).optional(),
  user: z.looseObject({
    id: z.string().min(1),
    team_id: z.string().min(1).optional(),
  }),
  team: z.looseObject({ id: z.string().min(1).optional() }).optional(),
  view: z.looseObject({
    id: z.string().min(1).optional(),
    callback_id: z.string().min(1),
    private_metadata: z.string().optional(),
    state: z
      .looseObject({
        values: z.record(z.string(), z.record(z.string(), z.looseObject({ value: z.string().nullish() }))).optional(),
      })
      .optional(),
  }),
});

/** Message subtypes that never represent a member's command, steer, or reopen reply. */
const IGNORED_MESSAGE_SUBTYPES: ReadonlySet<string> = new Set([
  "message_changed",
  "message_deleted",
  "channel_join",
  "channel_leave",
  "channel_topic",
  "channel_purpose",
  "channel_name",
  "channel_archive",
  "channel_unarchive",
  "group_join",
  "group_leave",
  "group_topic",
  "group_purpose",
  "group_name",
  "group_archive",
  "group_unarchive",
  "pinned_item",
  "unpinned_item",
]);

type ParsedEnvelope =
  | {
      readonly kind: "drop";
      readonly reason: string;
    }
  | {
      readonly kind: "channel-history-candidate";
      readonly deliveryKey: string;
      readonly eventType: string;
      readonly channelId: string;
      readonly threadTs: string;
      readonly messageTs: string;
      readonly event: Extract<SlackInboundEventPayload, { readonly kind: "message" }>;
    }
  | {
      readonly kind: "ready";
      readonly deliveryKey: string;
      readonly eventType: string;
      readonly threadContext?: { readonly channelId: string; readonly threadTs: string; readonly messageTs: string };
      readonly event: SlackInboundEventPayload;
    };

const extractModalAnswerText = (
  values: Readonly<Record<string, Readonly<Record<string, { readonly value?: string | null | undefined }>>>> | undefined,
): string => {
  if (values === undefined) {
    return "";
  }
  const preferred = values[SLACK_MODAL_INPUT_IDS.answerBlock]?.[SLACK_MODAL_INPUT_IDS.answerAction]?.value;
  if (typeof preferred === "string") {
    return preferred;
  }
  for (const block of Object.values(values)) {
    for (const input of Object.values(block)) {
      if (typeof input.value === "string") {
        return input.value;
      }
    }
  }
  return "";
};

const parseEventsApiEnvelope = (payload: unknown): ParsedEnvelope => {
  const cb = eventCallbackSchema.safeParse(payload);
  if (!cb.success) {
    return { kind: "drop", reason: "unrecognized-events-api" };
  }
  const rawEvent = cb.data.event;
  const eventType = rawEvent.type;
  const envelopeEventId = cb.data.event_id ?? null;

  if (eventType === "app_mention" || eventType === "message") {
    const parsed = messageEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      return { kind: "drop", reason: "malformed-message" };
    }
    const msg = parsed.data;
    if (msg.subtype !== undefined && IGNORED_MESSAGE_SUBTYPES.has(msg.subtype)) {
      return { kind: "drop", reason: "ignored-subtype" };
    }
    const isBot = msg.bot_id !== undefined || msg.subtype === "bot_message";
    const slackUserId = msg.user ?? msg.bot_id ?? "";
    if (slackUserId === "") {
      return { kind: "drop", reason: "missing-user" };
    }
    const channelType = msg.channel_type ?? (msg.channel.startsWith("D") ? "im" : msg.channel.startsWith("G") ? "group" : "channel");
    const channelKind: "channel" | "dm" = channelType === "im" ? "dm" : "channel";
    // Deterministic message delivery key deduplicates Socket Mode redeliveries, dual
    // `app_mention` + `message.channels` events for the same message, and reconnect catch-up.
    const deliveryKey = `event:${msg.channel}:${msg.ts}`;
    const threadTs = msg.thread_ts ?? null;
    const text = (msg.text ?? "").slice(0, 262_144);
    const userTeamId = msg.team ?? null;

    if (eventType === "message" && channelKind === "channel") {
      // Optional `channels:history` / `groups:history` (F-171/c3..c4, Q397):
      // only messages inside an existing `SlackTaskThread` may ever touch Postgres.
      if (threadTs === null) {
        return { kind: "drop", reason: "non-thread-channel-message" };
      }
      const source = channelType === "group" ? "message.groups" : "message.channels";
      return {
        kind: "channel-history-candidate",
        deliveryKey,
        eventType: source,
        channelId: msg.channel,
        threadTs,
        messageTs: msg.ts,
        event: {
          kind: "message",
          source,
          channelId: msg.channel,
          channelKind: "channel",
          messageTs: msg.ts,
          threadTs,
          slackUserId,
          userTeamId,
          isBot,
          text,
        },
      };
    }

    const source = eventType === "app_mention" ? "app_mention" : "message.im";
    return {
      kind: "ready",
      deliveryKey,
      eventType: source,
      ...(threadTs === null ? {} : { threadContext: { channelId: msg.channel, threadTs, messageTs: msg.ts } }),
      event: {
        kind: "message",
        source,
        channelId: msg.channel,
        channelKind,
        messageTs: msg.ts,
        threadTs,
        slackUserId,
        userTeamId,
        isBot,
        text,
      },
    };
  }

  if (eventType === "user_connection") {
    const parsed = userConnectionEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      return { kind: "drop", reason: "malformed-user-connection" };
    }
    const slackUserId =
      parsed.data.user_id ??
      (typeof parsed.data.user === "string" ? parsed.data.user : parsed.data.user?.id) ??
      "";
    if (slackUserId === "") {
      return { kind: "drop", reason: "missing-user" };
    }
    const userTeamId =
      (typeof parsed.data.user === "object" ? parsed.data.user.team_id : undefined) ??
      parsed.data.team_id ??
      null;
    const deliveryKey =
      envelopeEventId ??
      `user_connection:${slackUserId}:${parsed.data.trigger_id ?? String(cb.data.event_time ?? 0)}`;
    return {
      kind: "ready",
      deliveryKey,
      eventType: "user_connection",
      event: {
        kind: "user_connection",
        slackUserId,
        userTeamId,
        triggerId: parsed.data.trigger_id ?? null,
      },
    };
  }

  if (eventType === "agent_session_stopped") {
    const parsed = agentSessionStoppedEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      return { kind: "drop", reason: "malformed-agent-session-stopped" };
    }
    const channelId = parsed.data.channel_id ?? parsed.data.channel ?? "";
    const slackUserId =
      parsed.data.user_id ??
      (typeof parsed.data.user === "string" ? parsed.data.user : parsed.data.user?.id) ??
      "";
    if (channelId === "" || slackUserId === "") {
      return { kind: "drop", reason: "missing-session-fields" };
    }
    const userTeamId =
      (typeof parsed.data.user === "object" ? parsed.data.user.team_id : undefined) ??
      parsed.data.team_id ??
      null;
    const deliveryKey = envelopeEventId ?? `agent_session_stopped:${channelId}:${parsed.data.thread_ts}:${slackUserId}`;
    return {
      kind: "ready",
      deliveryKey,
      eventType: "agent_session_stopped",
      event: {
        kind: "agent_session_stopped",
        channelId,
        threadTs: parsed.data.thread_ts,
        slackUserId,
        userTeamId,
      },
    };
  }

  if (eventType === "app_home_opened") {
    const parsed = appHomeOpenedEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      return { kind: "drop", reason: "malformed-app-home-opened" };
    }
    const deliveryKey = envelopeEventId ?? `app_home_opened:${parsed.data.user}:${String(cb.data.event_time ?? 0)}`;
    return {
      kind: "ready",
      deliveryKey,
      eventType: "app_home_opened",
      event: {
        kind: "app_home_opened",
        slackUserId: parsed.data.user,
        tab: parsed.data.tab ?? null,
      },
    };
  }

  return { kind: "drop", reason: "unsupported-event-type" };
};

const parseInteractiveEnvelope = (payload: unknown, envelopeId: string | null): ParsedEnvelope => {
  const blockActions = blockActionsPayloadSchema.safeParse(payload);
  if (blockActions.success) {
    const action = blockActions.data.actions[0];
    if (action === undefined) {
      return { kind: "drop", reason: "empty-actions" };
    }
    const channelId = blockActions.data.channel?.id ?? blockActions.data.container?.channel_id ?? null;
    const messageTs = blockActions.data.message?.ts ?? blockActions.data.container?.message_ts ?? null;
    const threadTs = blockActions.data.message?.thread_ts ?? blockActions.data.container?.thread_ts ?? null;
    const keyPart =
      blockActions.data.trigger_id ??
      action.action_ts ??
      envelopeId ??
      `${blockActions.data.user.id}:${action.action_id}:${messageTs ?? "none"}`;
    return {
      kind: "ready",
      deliveryKey: `interactive:${keyPart}`,
      eventType: "block_actions",
      event: {
        kind: "block_actions",
        slackUserId: blockActions.data.user.id,
        userTeamId: blockActions.data.user.team_id ?? blockActions.data.team?.id ?? null,
        channelId,
        messageTs,
        threadTs,
        triggerId: blockActions.data.trigger_id ?? null,
        actionId: action.action_id,
        actionValue: action.value ?? null,
      },
    };
  }

  const viewSubmission = viewSubmissionPayloadSchema.safeParse(payload);
  if (viewSubmission.success) {
    const keyPart =
      viewSubmission.data.trigger_id ??
      viewSubmission.data.view.id ??
      envelopeId ??
      `${viewSubmission.data.user.id}:${viewSubmission.data.view.callback_id}`;
    return {
      kind: "ready",
      deliveryKey: `interactive:view:${keyPart}`,
      eventType: "view_submission",
      event: {
        kind: "view_submission",
        slackUserId: viewSubmission.data.user.id,
        userTeamId: viewSubmission.data.user.team_id ?? viewSubmission.data.team?.id ?? null,
        callbackId: viewSubmission.data.view.callback_id,
        privateMetadata: (viewSubmission.data.view.private_metadata ?? "").slice(0, 2000),
        answerText: extractModalAnswerText(viewSubmission.data.view.state?.values).slice(0, 65_536),
      },
    };
  }

  return { kind: "drop", reason: "unsupported-interactive-type" };
};

export type IngestSlackEnvelopeDeps = {
  readonly db: Db;
  readonly jobs: Pick<Jobs, "sendInTx">;
  readonly logger: Logger;
  /** Statement & transaction deadline in ms (default 2,000 ms to stay under Slack's 3s ack budget). */
  readonly insertDeadlineMs?: number;
  /**
   * Optional post-commit hook invoked immediately after an event is durably saved and enqueued
   * (used by Ticket 06 so interactive `views.open` / button clicks finish well within Slack's 3s
   * `trigger_id` TTL while remaining idempotent against the queued `slack.inbound` worker).
   */
  readonly onAccepted?: (payload: SlackInboundPayload) => Promise<void> | void;
};

export type IngestSlackEnvelopeInput = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  readonly kind: "events_api" | "interactive";
  readonly payload: unknown;
  readonly envelopeId?: string | null;
};

export type IngestSlackEnvelopeResult =
  | { readonly outcome: "accepted"; readonly ack: true; readonly deliveryKey: string; readonly eventType: string; readonly payload: SlackInboundPayload }
  | { readonly outcome: "duplicate"; readonly ack: true; readonly deliveryKey: string; readonly eventType: string }
  | { readonly outcome: "dropped"; readonly ack: true; readonly reason: string };

/**
 * Shared durable inbox & fast-drop for Slack Socket Mode and HTTP mode (F-167/c5, F-171/c4).
 * Saves `SlackInboundEvent` and enqueues `slack.inbound` in one transaction BEFORE returning
 * `{ ack: true }`. Throws on database error so callers withhold the ack / answer 503.
 */
export const ingestSlackEnvelope = async (
  deps: IngestSlackEnvelopeDeps,
  input: IngestSlackEnvelopeInput,
): Promise<IngestSlackEnvelopeResult> => {
  const parsed =
    input.kind === "events_api"
      ? parseEventsApiEnvelope(input.payload)
      : parseInteractiveEnvelope(input.payload, input.envelopeId ?? null);

  if (parsed.kind === "drop") {
    return { outcome: "dropped", ack: true, reason: parsed.reason };
  }

  let matchedThreadId: string | null = null;
  let matchedThreadLastTs: string | null = null;
  let candidateMessageTs: string | null = null;

  if (parsed.kind === "channel-history-candidate") {
    // Fast-drop check BEFORE any write to `SlackInboundEvent` (F-171/c4, Q397):
    const thread = await deps.db.slackTaskThread.findUnique({
      where: {
        installationId_slackChannelId_threadTs: {
          installationId: input.installationId,
          slackChannelId: parsed.channelId,
          threadTs: parsed.threadTs,
        },
      },
      select: { id: true, lastCaughtUpTs: true },
    });
    if (thread === null) {
      return { outcome: "dropped", ack: true, reason: "non-task-channel-message" };
    }
    matchedThreadId = thread.id;
    matchedThreadLastTs = thread.lastCaughtUpTs;
    candidateMessageTs = parsed.messageTs;
  } else if (parsed.threadContext !== undefined) {
    const thread = await deps.db.slackTaskThread.findUnique({
      where: {
        installationId_slackChannelId_threadTs: {
          installationId: input.installationId,
          slackChannelId: parsed.threadContext.channelId,
          threadTs: parsed.threadContext.threadTs,
        },
      },
      select: { id: true, lastCaughtUpTs: true },
    });
    if (thread !== null) {
      matchedThreadId = thread.id;
      matchedThreadLastTs = thread.lastCaughtUpTs;
      candidateMessageTs = parsed.threadContext.messageTs;
    }
  }

  return persistSlackInbound(deps, {
    organizationId: input.organizationId,
    installationId: input.installationId,
    deliveryKey: parsed.deliveryKey,
    eventType: parsed.eventType,
    event: parsed.event,
    threadProgress:
      matchedThreadId !== null && candidateMessageTs !== null
        ? { threadId: matchedThreadId, previousLastTs: matchedThreadLastTs, messageTs: candidateMessageTs }
        : null,
  });
};

export type PersistSlackInboundInput = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  readonly deliveryKey: string;
  readonly eventType: string;
  readonly event: SlackInboundEventPayload;
  readonly threadProgress?: {
    readonly threadId: string;
    readonly previousLastTs: string | null;
    readonly messageTs: string;
  } | null;
};

/**
 * Inserts `SlackInboundEvent` and enqueues `slack.inbound` in ONE Postgres transaction (ADR 0011).
 * Shared by live ingestion (`ingestSlackEnvelope`) and reconnect catch-up (`catch-up.ts`).
 */
export const persistSlackInbound = async (
  deps: IngestSlackEnvelopeDeps,
  input: PersistSlackInboundInput,
): Promise<
  | { readonly outcome: "accepted"; readonly ack: true; readonly deliveryKey: string; readonly eventType: string; readonly payload: SlackInboundPayload }
  | { readonly outcome: "duplicate"; readonly ack: true; readonly deliveryKey: string; readonly eventType: string }
> => {
  const deadlineMs = deps.insertDeadlineMs ?? DEFAULT_INSERT_DEADLINE_MS;
  const jobPayload: SlackInboundPayload = {
    organizationId: input.organizationId,
    installationId: input.installationId,
    deliveryKey: input.deliveryKey,
    event: input.event,
  };

  const accepted = await deps.db.$transaction(
    async (tx): Promise<boolean> => {
      await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(deadlineMs)}, true)`;
      const inserted = await tx.slackInboundEvent.createMany({
        data: [
          {
            organizationId: input.organizationId,
            installationId: input.installationId,
            deliveryKey: input.deliveryKey,
            eventType: input.eventType,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        return false;
      }
      await deps.jobs.sendInTx(tx, "slack.inbound", jobPayload);
      if (
        input.threadProgress !== undefined &&
        input.threadProgress !== null &&
        (input.threadProgress.previousLastTs === null ||
          compareSlackTs(input.threadProgress.messageTs, input.threadProgress.previousLastTs) > 0)
      ) {
        await tx.slackTaskThread.update({
          where: { id: input.threadProgress.threadId },
          data: { lastCaughtUpTs: input.threadProgress.messageTs },
        });
      }
      return true;
    },
    { maxWait: deadlineMs, timeout: deadlineMs },
  );

  if (!accepted) {
    deps.logger.info("slack.inbound.duplicate", {
      organizationId: input.organizationId,
      installationId: input.installationId,
      eventType: input.eventType,
    });
    return { outcome: "duplicate", ack: true, deliveryKey: input.deliveryKey, eventType: input.eventType };
  }

  deps.logger.info("slack.inbound.accepted", {
    organizationId: input.organizationId,
    installationId: input.installationId,
    eventType: input.eventType,
  });

  if (deps.onAccepted !== undefined) {
    try {
      await deps.onAccepted(jobPayload);
    } catch (error: unknown) {
      // Already durably persisted and enqueued on `slack.inbound`; worker will retry safely.
      deps.logger.warn("slack.inbound.fast-path-failed", {
        organizationId: input.organizationId,
        installationId: input.installationId,
        eventType: input.eventType,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  return { outcome: "accepted", ack: true, deliveryKey: input.deliveryKey, eventType: input.eventType, payload: jobPayload };
};
