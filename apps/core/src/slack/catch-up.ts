import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { slackThreadReplies } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import { refreshSlackTokens } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock } from "@ostra/domain";
import type { Jobs } from "@ostra/jobs";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";

import { compareSlackTs, persistSlackInbound } from "./ingest.ts";
import { createSlackConnectKit, readSlackSecret } from "./token-refresh.ts";

// Reconnect catch-up (F-167/c6, ADR 0078 §1, spec section 5.5):
// On Socket Mode reconnect after a drop (and on core startup), reads open `SlackTaskThread`s for
// the installation and calls `conversations.replies(channelId, threadTs, oldest: lastCaughtUpTs)`
// to enqueue any missed user replies under deterministic `event:<channel>:<ts>` dedupe keys.
// Messages already ingested live are no-ops via `SlackInboundEvent`'s unique constraint.
// Never logs tokens or Slack message content.

const CATCH_UP_MAX_THREADS = 200;
const CATCH_UP_PAGE_LIMIT = 200;
const CATCH_UP_MAX_PAGES = 10;

export type SlackCatchUpDeps = {
  readonly db: Db;
  readonly jobs: Pick<Jobs, "sendInTx">;
  readonly secretStore: SecretStoreAdapter;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly apiUrl?: string;
};

export type SlackCatchUpResult = {
  readonly threadsChecked: number;
  readonly enqueued: number;
  readonly duplicates: number;
};

/**
 * Catches up missed thread replies for one active Slack installation via `conversations.replies`
 * (F-167/c6). Deduplicates every message by `event:<channelId>:<ts>` against `SlackInboundEvent`.
 */
export const catchUpSlackInstallation = async (
  deps: SlackCatchUpDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly installationId: SlackInstallationId;
  },
): Promise<SlackCatchUpResult> => {
  const installation = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId: input.organizationId, state: "active" },
    select: {
      id: true,
      teamId: true,
      botUserId: true,
      botTokenSecretRef: true,
      refreshTokenSecretRef: true,
    },
  });
  if (installation === null) {
    return { threadsChecked: 0, enqueued: 0, duplicates: 0 };
  }

  let botToken = await readSlackSecret(deps.secretStore, input.organizationId, installation.botTokenSecretRef);
  if (botToken === null) {
    return { threadsChecked: 0, enqueued: 0, duplicates: 0 };
  }

  const threads = await deps.db.slackTaskThread.findMany({
    where: { organizationId: input.organizationId, installationId: input.installationId },
    orderBy: { updatedAt: "desc" },
    take: CATCH_UP_MAX_THREADS,
    select: {
      id: true,
      slackChannelId: true,
      threadTs: true,
      originKind: true,
      lastCaughtUpTs: true,
    },
  });
  if (threads.length === 0) {
    return { threadsChecked: 0, enqueued: 0, duplicates: 0 };
  }

  let refreshedOnce = false;
  const fetchPage = async (channel: string, ts: string, oldest: string, cursor: string | undefined) => {
    const first = await slackThreadReplies({
      ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
      token: botToken ?? "",
      channel,
      ts,
      oldest,
      inclusive: false,
      limit: CATCH_UP_PAGE_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!first.ok && first.slackError === "token_expired" && !refreshedOnce && installation.refreshTokenSecretRef !== null) {
      refreshedOnce = true;
      const slack = createSlackConnectKit({
        ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
        clock: deps.clock,
      });
      const refreshed = await refreshSlackTokens(
        {
          db: deps.db,
          slack,
          adapters: { secretStore: deps.secretStore },
          audit: deps.audit,
          notices: deps.notices,
          clock: deps.clock,
        },
        {
          organizationId: input.organizationId,
          installationId: input.installationId,
          target: "bot",
          force: true,
        },
      );
      if (refreshed.ok && refreshed.botRefreshed) {
        const reloaded = await deps.db.slackInstallation.findFirst({
          where: { id: input.installationId, organizationId: input.organizationId },
          select: { botTokenSecretRef: true },
        });
        const nextToken = await readSlackSecret(deps.secretStore, input.organizationId, reloaded?.botTokenSecretRef ?? null);
        if (nextToken !== null) {
          botToken = nextToken;
          return slackThreadReplies({
            ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
            token: botToken,
            channel,
            ts,
            oldest,
            inclusive: false,
            limit: CATCH_UP_PAGE_LIMIT,
            ...(cursor === undefined ? {} : { cursor }),
          });
        }
      }
    }
    return first;
  };

  let enqueued = 0;
  let duplicates = 0;

  for (const thread of threads) {
    const watermark = thread.lastCaughtUpTs ?? thread.threadTs;
    let highestTs = watermark;
    let cursor: string | undefined;

    for (let pageIndex = 0; pageIndex < CATCH_UP_MAX_PAGES; pageIndex += 1) {
      const page = await fetchPage(thread.slackChannelId, thread.threadTs, watermark, cursor);
      if (!page.ok) {
        deps.logger.warn("slack.catch-up.thread-failed", {
          organizationId: input.organizationId,
          installationId: input.installationId,
          threadId: thread.id,
          code: page.slackError ?? page.error.code,
        });
        break;
      }

      for (const msg of page.value.messages) {
        if (compareSlackTs(msg.ts, highestTs) > 0) {
          highestTs = msg.ts;
        }
        // Skip the thread's parent message, anything at or before the watermark, and bot messages.
        if (msg.ts === thread.threadTs || compareSlackTs(msg.ts, watermark) <= 0) {
          continue;
        }
        const isOwnBot = installation.botUserId !== null && msg.user === installation.botUserId;
        const isBot = isOwnBot || msg.botId !== null || msg.subtype === "bot_message";
        if (isBot || msg.user === null || msg.user === "") {
          continue;
        }

        const deliveryKey = `event:${thread.slackChannelId}:${msg.ts}`;
        const saved = await persistSlackInbound(
          { db: deps.db, jobs: deps.jobs, logger: deps.logger },
          {
            organizationId: input.organizationId,
            installationId: input.installationId,
            deliveryKey,
            eventType: "catch_up",
            event: {
              kind: "message",
              source: "catch_up",
              channelId: thread.slackChannelId,
              channelKind: thread.originKind === "dm" ? "dm" : "channel",
              messageTs: msg.ts,
              threadTs: thread.threadTs,
              slackUserId: msg.user,
              userTeamId: null,
              isBot: false,
              text: msg.text.slice(0, 262_144),
            },
            threadProgress: {
              threadId: thread.id,
              previousLastTs: thread.lastCaughtUpTs,
              messageTs: msg.ts,
            },
          },
        );
        if (saved.outcome === "accepted") {
          enqueued += 1;
        } else {
          duplicates += 1;
        }
      }

      if (!page.value.hasMore || page.value.nextCursor === null) {
        break;
      }
      cursor = page.value.nextCursor;
    }

    if (thread.lastCaughtUpTs === null || compareSlackTs(highestTs, thread.lastCaughtUpTs) > 0) {
      await deps.db.slackTaskThread.update({
        where: { id: thread.id },
        data: { lastCaughtUpTs: highestTs },
      });
    }
  }

  deps.logger.info("slack.catch-up.completed", {
    organizationId: input.organizationId,
    installationId: input.installationId,
    threadsChecked: threads.length,
    enqueued,
    duplicates,
  });

  return { threadsChecked: threads.length, enqueued, duplicates };
};
