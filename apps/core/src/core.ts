import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

import { createGuardedFetch, systemClock as adapterClock } from "@ostra/adapter-sdk";
import type { AdapterContext, Logger } from "@ostra/adapter-sdk";
import { S3BlobStore } from "@ostra/adapter-blob-s3";
import { GitHubAdapter } from "@ostra/adapter-github";
import { linearAppEndpoints } from "@ostra/adapter-linear";
import { ModelEndpointAdapter } from "@ostra/adapter-model-endpoint";
import { createDb } from "@ostra/db";
import type { Db } from "@ostra/db";
import {
  closeStaleNeedsYouItems,
  organizationOfGitHubKey,
  postgresAuditLog,
  postgresChangeNotices,
  postgresCommandOutbox,
  postgresIdempotencyStore,
  postgresRateBudgetStore,
  shippedAgentCatalog,
  syncEmailSettingsRow,
  systemClock,
  reReadGitHubIssuesAccess,
  warnIgnoredSettings,
} from "@ostra/domain";
import type { Clock, LibraryDeps, ServerAdapters, ServerSettings } from "@ostra/domain";
import { createJobs } from "@ostra/jobs";
import type { Jobs } from "@ostra/jobs";
import { blobIdSchema, replicaIdSchema } from "@ostra/protocol";

import { startAutomationWorkers } from "./automations/automations.ts";
import { createBlobService } from "./blobs/blob-service.ts";
import type { BlobService } from "./blobs/blob-service.ts";
import { agentEffortLevels } from "./agents/effort-levels.ts";
import { coreMessageFilesDeps } from "./agents/prompt-images.ts";
import { agentImportsArchives } from "./agents/session-archives.ts";
import { handleBlobEndpoint } from "./blobs/endpoints.ts";
import { handlePanelBlobEndpoint } from "./blobs/panel-endpoints.ts";
import { blobGcHandler, ensureBlobGcSchedule } from "./blobs/gc.ts";
import { handlePanelFileEndpoint } from "./blobs/panel-file-endpoint.ts";
import { ensureUnsentSweepSchedule, sweepUnsentHandler } from "./files/sweep-unsent.ts";
import { createDocumentTextReader } from "./files/text/index.ts";

import { catalogRefreshHandler, catalogSource, enqueueStaleProviderRefreshes, ensureSchedules, providerRefreshHandler } from "./catalog/catalog.ts";
import { admitHandler, applyOfferResultsInTx, dispatchHandler, offerTimeoutHandler, requeueQueuedTasks } from "./dispatch/dispatcher.ts";
import type { DispatcherDeps } from "./dispatch/dispatcher.ts";
import { handleTaskEndpoint } from "./dispatch/endpoints.ts";
import { handleBuiltinMcpEndpoint } from "./connectors/builtin-mcp.ts";
import type { ConnectorHealthDeps } from "./connectors/health.ts";
import type { LinkedDocsPrefetchDeps } from "./connectors/linked-docs.ts";
import { createConnectorOAuthBroker, handleCimdEndpoint } from "./connectors/oauth-broker.ts";
import { handleMemoryEndpoint } from "./memory/endpoints.ts";
import { blobCiLogStore, ciEvaluateHandler } from "./review-loop/ci.ts";
import { reviewPostHandler, reviewStartHandler } from "./review-loop/review.ts";
import { roundStartHandler } from "./review-loop/rounds.ts";
import { reviewersRefreshHandler } from "./review-loop/reviewers.ts";
import { changesReopenHandler } from "./review-loop/changes-requested.ts";
import { handleReviewEndpoint } from "./runner-http/review.ts";
import { handleMeetingsEndpoint } from "./runner-http/meetings.ts";
import { handleEnvironmentProposalEndpoint } from "./runner-http/environment-proposal.ts";
import { ensureBootstrapJoinToken } from "./gateway/bootstrap-join-token.ts";
import { postgresDeviceSessions } from "./gateway/device-sessions.ts";
import { createGateway } from "./gateway/gateway.ts";
import type { Gateway } from "./gateway/gateway.ts";
import { loadRunnerTokenKey, RUNNER_TOKEN_KEY_FILE } from "./gateway/keys.ts";
import { cancelGraceInTx, cancelSidecarGraceInTx, graceHandler, startGraceInTx, startSidecarGraceInTx } from "./ingest/grace.ts";
import type { GraceDeps } from "./ingest/grace.ts";
import { applyReleaseResultsInTx, boxReleaseHandler, ensureRetentionSchedule, providerBoxesHandler, releaseAfterIdleHandler, retentionSweepHandler } from "./cleanup/cleanup.ts";
import type { CleanupDeps } from "./cleanup/cleanup.ts";
import { createIngest } from "./ingest/ingest.ts";
import { ensureStallSweepSchedule, maxDurationHandler, stallSweepHandler } from "./limits/limits.ts";
import type { LimitDeps } from "./limits/limits.ts";
import { createLiveTextWriter } from "./ingest/live-text.ts";
import { timedIngest } from "./ingest/timing.ts";
import { createEmailChannel, createNotificationChannels, createSlackChannel, notifyDeliverHandler, notifyFanoutHandler, realEmailFactories } from "./notifications/index.ts";
import type { NotifyDeps } from "./notifications/index.ts";
import { accountMailSendHandler } from "./reactions/account-mail.ts";
import { runnerJoinNoticeHandler } from "./notifications/runner-notices.ts";
import { budgetCheckHandler, budgetNewMonthHandler, budgetReleaseHandler, ensureBudgetNewMonthSchedule } from "./reactions/budgets.ts";
import { claudeContinueHandler, claudeTokenExpiryHandler, ensureClaudeTokenExpirySchedule } from "./reactions/claude.ts";
import { ensureInsightsSchedule, insightsComputeHandler } from "./reactions/insights.ts";
import { enqueueSearchBackfill, searchBackfillHandler } from "./search/backfill.ts";
import { linkRelatedHandler } from "./reactions/related-prs.ts";
import { reviewEvaluateHandler } from "./reactions/review-check.ts";
import { applyStopResultsInTx, openPullRequestsHandler, sessionEndedHandler } from "./reactions/session-end.ts";
import type { ReactionDeps } from "./reactions/session-end.ts";
import { loadSecretsKey, openSecretStore } from "./secrets.ts";
import { createCoreServer } from "./server.ts";
import { cleanupSettingsOf, sessionTimersOf } from "./settings-timers.ts";
import { createReconcileSchedules, ensureBehindSchedule, githubWebhookHandler, reconcileBehindHandler, reconcileHandler } from "./code-host/pull-requests.ts";
import { githubCommentHandler, prCommentHook, reconciledCommentHook } from "./code-host/pr-comments.ts";
import { diffFetchHandler } from "./diff/diff-fetch.ts";
import { createConnectionTrackers, verifyOnlyTrackers } from "./tracker/connections.ts";
import { createPollSchedules, pollBoardHandler, pollProjectItemsHandler, trackerWebhookHandler } from "./tracker/ingest.ts";
import { assignDriverHandler } from "./tracker/assign-driver.ts";
import { githubIssuesAccessKit } from "./tracker/github-issues-access.ts";
import { githubAppWebhookHandler } from "./tracker/github-issues-events.ts";
import { ensureTokenRefreshes, refreshTokenHandler } from "./tracker/refresh-token.ts";
import { ensureTokenExpirySchedule, failRefusedToken, tokenExpiryHandler } from "./tracker/token-expiry.ts";
import { fetchContextHandler } from "./tracker/context.ts";
import { readChangesHandler } from "./tracker/read-changes.ts";
import { fetchFollowUpFiles } from "./tracker/ticket-reads.ts";
import { projectStatusHandler } from "./tracker/project-status.ts";
import { drainTicketWrites, ticketSyncHandler } from "./tracker/writer.ts";
import { agentEventHandler } from "./linear/agent-mode/events.ts";
import { draftApplyHandler, enqueueBuiltInProfileSeeds, seedProfilesHandler } from "./refine/apply.ts";
import { draftApplyMeetingHandler } from "./refine/apply-meeting.ts";
import { ensureLibraryCleanupSchedule, libraryCleanupHandler } from "./library/cleanup.ts";
import { checkUpdatesHandler, enqueueLibrarySourceSeeds, enqueueLibraryUpdateChecks, libraryBlobRead, libraryBlobs, seedSourcesHandler } from "./library/library.ts";
import { handleDraftEndpoint } from "./runner-http/draft.ts";
import { activitySendHandler, ensureHeartbeatSchedule, heartbeatHandler } from "./linear/agent-mode/outbox.ts";
import { applyBoxLostRunnerEvent } from "./dispatch/box-lost.ts";
import { applyBoxUnscheduledRunnerEvent } from "./dispatch/box-unscheduled.ts";
import { applyAgentRunnerEvent } from "./dispatch/runner-agents.ts";
import { applyBoxRunnerEvent } from "./dispatch/box-waits.ts";
import { handleSnapshotEndpoint } from "./snapshots/endpoints.ts";
import { registryCheckHandler } from "./registry/check.ts";
import { handleRegistryEndpoint } from "./registry/endpoints.ts";
import { createRegistryProbe } from "./registry/probe.ts";
import {
  applySnapshotCommandResultsInTx,
  applySnapshotRunnerEvent,
  ensureSnapshotNightlySchedule,
  requeueSnapshots,
  snapshotNightlyHandler,
  snapshotScheduleHandler,
  snapshotsOnPush,
} from "./snapshots/snapshots.ts";
import type { SnapshotDeps } from "./snapshots/snapshots.ts";
import { createAutomationWebhooks } from "./webhooks/automation-webhooks.ts";
import { checkLocalPreviewDomain } from "./previews/local-check.ts";
import type { LocalPreviewCheck } from "./previews/local-check.ts";
import { applyPreviewOpenResultsInTx } from "./previews/open-results.ts";
import { createPreviews } from "./previews/previews.ts";
import { replicaUrlFor } from "./previews/replica-url.ts";
import { handlePanelStartApp } from "./previews/start-app-endpoint.ts";
import { codesSweepHandler, ensurePreviewSweepSchedules, viewsSweepHandler } from "./previews/sweeps.ts";
import { createWebhookInbox, parseBlockedWebhooks } from "./webhooks/inbox.ts";
import { webhookProcessHandler } from "./webhooks/process.ts";
import type { WebhookHandlers } from "./webhooks/process.ts";
import { createSlackWebhookHandler } from "./webhooks/slack.ts";
import { processSlackInbound, slackInboundHandler } from "./slack/conversations.ts";
import { createSlackPromptMemory, syncNeedsYouThreadCard } from "./slack/interactions.ts";
import { createSlackSocketSupervisor } from "./slack/socket-supervisor.ts";
import { createSlackStatusUpdater } from "./slack/status-updater.ts";
import { ensureSlackTokenCheckSchedule, slackTokenCheckHandler } from "./slack/token-refresh.ts";
import { ensureMeetingsPollSchedule, pollConferenceHandler, pollSourcesHandler } from "./meetings/poller.ts";
import type { MeetingPollerDeps } from "./meetings/poller.ts";
import { startMeetingRefineTask } from "./meetings/refine-start.ts";

import { runnerNpm } from "./gateway/runner-npm.ts";
import { CORE_VERSION } from "./version.ts";

// Core (ADR 0016): one process that holds runner connections, runs the queue's workers and serves
// the runner endpoints. `startCore` wires the pieces from the settings; `main.ts` runs it.

export { CORE_VERSION, RUNNER_TOKEN_KEY_FILE };

/** How often board schedules and token refreshes are made from their rows (a board attached in the panel polls within it). */
const TRACKER_TICK_MS = 30_000;

/** How often the tracker writer's outbox is drained into `ticket.sync` jobs. */
const TICKET_DRAIN_MS = 2_000;

/** How often queued tasks with no offer out get a fresh dispatch. */

/** How often queued snapshot builds look for a `docker` runner, and lost ones go back to the queue (ticket 26). */
const SNAPSHOT_SWEEP_MS = 15_000;

/** The adapters core holds (ADR 0025): the code host, the model provider and the secret store. */
export const createServerAdapters = async (db: Db, settings: ServerSettings, logger: Logger): Promise<ServerAdapters> => {
  const context: AdapterContext = { logger, clock: adapterClock };
  // The App's rate budgets and idempotency keys in Postgres, under the organization whose App it is (F-046).
  const githubContext: AdapterContext = {
    ...context,
    rateBudgets: postgresRateBudgetStore(db, organizationOfGitHubKey(db)),
    idempotency: postgresIdempotencyStore(db, organizationOfGitHubKey(db)),
  };
  // Before anything else: a key that can't read the database's secrets stops the start (Q136).
  const secretStore = await openSecretStore(db, settings, context);
  return {
    codeHost: new GitHubAdapter({ userAgent: `ostra-core/${CORE_VERSION}`, apiUrl: settings.githubApiUrl, lfsActionHosts: settings.githubLfsHosts }, githubContext),
    modelProvider: new ModelEndpointAdapter({ allowPrivateNetwork: settings.modelEndpointAllowPrivate }, context),
    secretStore,
  };
};

export type RunningCore = {
  readonly port: number;
  readonly db: Db;
  readonly jobs: Jobs;
  readonly gateway: Gateway;
  /** The blob service (ticket 12): session archives and ticket files. */
  readonly blobs: BlobService;
  /** A one-machine install's preview domain check at start (`checkLocalPreviewDomain`); `null` once it failed to run. */
  readonly previewCheck: Promise<LocalPreviewCheck | null>;
  readonly stop: () => Promise<void>;
};

/** The system clock moved by `offsetMs` (tests only). */
const offsetClock = (offsetMs: number): Clock => ({ now: () => systemClock.now() + offsetMs });

export const startCore = async (
  settings: ServerSettings,
  logger: Logger,
  options: {
    readonly host?: string;
    readonly adapters?: ServerAdapters;
    /** OSTRA_DEV_BLOCK_WEBHOOKS, development only: `linear`, `jira`, `github`, comma separated. */
    readonly devBlockWebhooks?: string;
    /** Tests only (ticket 21's restart harness): a fake Linear's GraphQL endpoint. */
    readonly linearApiUrl?: string;
    /** Tests only: the queue's poll and supervise intervals, so a dead worker's job is freed in seconds. */
    readonly jobIntervals?: { readonly pollingIntervalSeconds: number; readonly superviseIntervalSeconds: number };
    /**
     * Tests only (ticket 38's failure suite): the session's maximum duration and the stall in
     * milliseconds instead of the settings' minutes, so the runaway cases run in seconds.
     */
    readonly limitsMs?: { readonly sessionMaxMs?: number; readonly stallMs?: number };
    /**
     * Tests only (ticket 37's schedule hunt): the scheduler's clock this far ahead of the system
     * clock, as if the install had been down that long.
     */
    readonly schedulerClockOffsetMs?: number;
  } = {},
): Promise<RunningCore> => {
  // An upgraded install may still set a retired setting: core starts, and says it ignores it.
  warnIgnoredSettings(logger, settings);
  const db = createDb(settings.databaseUrl);
  const adapters = options.adapters ?? (await createServerAdapters(db, settings, logger));
  const jobs = createJobs({
    databaseUrl: settings.databaseUrl,
    role: "worker",
    instanceName: `core-${hostname()}-${String(process.pid)}`,
    logger,
    ...(options.jobIntervals ?? {}),
  });
  await jobs.start();
  // A colon, not a dash: the log guard reads a long dashed run as a token.
  const replicaId = replicaIdSchema.parse(`core:${randomUUID()}`);
  const notices = postgresChangeNotices;
  const liveText = createLiveTextWriter({ db, logger });
  // Milestone 2: the session's maximum duration and the idle box's release (tickets 19, 20).
  const timers = sessionTimersOf(settings, jobs, options.limitsMs?.sessionMaxMs);
  const graceDeps: GraceDeps = {
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    logger,
    timers,
  };
  // How each agent takes project memory & MCP tools (F-110, F-182/c5): read from shippedAgentCatalog so OpenCode and Claude Code share parity.
  const memoryAgents = new Map([...shippedAgentCatalog.entries()].map(([name, entry]) => [name, entry.capabilities.memory] as const));
  // What every dispatch reads beyond the rows, a reopen's, a queued task's and "Start the app"'s alike.
  const dispatchSettings = {
    // A reopen restores an archive only for an agent whose adapter can import one (ADR 0039, ticket 18).
    reopen: { agentImportsArchives, archiveMaxBytes: settings.blobStore.maxBytes },
    // Milestone 4 (F-137): a task at a level goes only to a minor-3 runner.
    effortLevels: agentEffortLevels,
    // Milestone 5 (F-067): a personal runner's slots, unless its member set another number.
    personalSlots: settings.personalRunnerCapacity,
  };
  const dispatcherDeps: DispatcherDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    clock: systemClock,
    logger,
    ...dispatchSettings,
  };
  const reactionDeps: ReactionDeps = {
    db,
    jobs,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    adapters,
    publicUrl: settings.publicUrl,
    logger,
    timers,
  };
  // Snapshots (milestone 3, ticket 26): built by a `docker` runner of the project's pools.
  const snapshotDeps: SnapshotDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    clock: systemClock,
    codeHost: adapters.codeHost,
    secretStore: adapters.secretStore,
    logger,
  };
  const signingKey = await loadRunnerTokenKey(settings);
  // Ticket 34: each frame's ingest is timed, and an `ingest.timing` line every 10 s says how long they took.
  const ingest = timedIngest(
    createIngest({ db, jobs, notices, clock: systemClock, liveText, logger, timers, outbox: postgresCommandOutbox, audit: postgresAuditLog, budgetWarnPercent: settings.budgetWarnPercent, reviewLoop: adapters.codeHost.capabilities }),
    logger,
  );
  const gateway = createGateway({
    db,
    databaseUrl: settings.databaseUrl,
    replicaId,
    serverVersion: CORE_VERSION,
    panelUrl: settings.publicUrl,
    // F-061: a release's build pins its npm runners to the CLI it published, development to `pnpm dev:npm-registry`'s.
    runnerNpm: runnerNpm(settings.mode),
    signingKey,
    deviceSessions: postgresDeviceSessions(db),
    ports: { notices, audit: postgresAuditLog, clock: systemClock, jobs },
    hooks: {
      ingest: ingest.ingest,
      liveText: liveText.write,
      onConnectedInTx: (tx, runner) => cancelGraceInTx(graceDeps, tx, runner),
      onDisconnectedInTx: (tx, runner) => startGraceInTx(graceDeps, tx, runner),
      onSidecarConnectedInTx: (tx, lease) => cancelSidecarGraceInTx(graceDeps, tx, lease),
      onSidecarDisconnectedInTx: (tx, lease) => startSidecarGraceInTx(graceDeps, tx, lease),
      onCommandResultsInTx: async (tx, runner, results) => {
        await applyOfferResultsInTx(dispatcherDeps, tx, runner, results);
        await applyStopResultsInTx(reactionDeps, tx, runner, results);
        await applyReleaseResultsInTx({ clock: systemClock, logger }, tx, runner, results);
        await applySnapshotCommandResultsInTx(snapshotDeps, tx, runner, results);
        // A view whose box refused its `preview.open` closes now, with the box's reason (ADR 0068).
        await applyPreviewOpenResultsInTx({ outbox: postgresCommandOutbox, notices, clock: systemClock, logger }, tx, runner, results);
      },
      // A box's wait (milestone 5, ticket 20), a lost box (F-047), a box never placed (ADR 0060),
      // else a snapshot's result.
      runnerEvent: async (runner, frame) => {
        if (await applyBoxRunnerEvent({ db, clock: systemClock, logger }, runner, frame)) {
          return;
        }
        if (await applyBoxLostRunnerEvent({ db, jobs, notices, clock: systemClock, logger, timers }, runner, frame)) {
          return;
        }
        if (await applyBoxUnscheduledRunnerEvent({ db, jobs, notices, clock: systemClock, logger }, runner, frame)) {
          return;
        }
        // Milestone 12 (F-018): an agent prepared on the runner, or not.
        if (await applyAgentRunnerEvent({ db, jobs, notices, audit: postgresAuditLog, clock: systemClock, logger }, runner, frame)) {
          return;
        }
        await applySnapshotRunnerEvent(snapshotDeps, runner, frame);
      },
    },
    logger,
  });
  await jobs.work("task.grace", graceHandler(db, graceDeps));
  await jobs.work("task.dispatch", dispatchHandler(dispatcherDeps));
  await jobs.work("queue.admit", admitHandler(dispatcherDeps));
  await jobs.work("task.offer-timeout", offerTimeoutHandler(dispatcherDeps));
  await jobs.work("task.session-ended", sessionEndedHandler(reactionDeps));
  await jobs.work("task.open-pull-requests", openPullRequestsHandler(reactionDeps));
  await jobs.work("snapshot.schedule", snapshotScheduleHandler(snapshotDeps), { localConcurrency: 2 });
  await jobs.work("snapshot.nightly", snapshotNightlyHandler(snapshotDeps), { localConcurrency: 1 });
  // Milestone 5 (F-120, ticket 17): an admin's registry, checked with core's own calls; nothing is pushed.
  await jobs.work(
    "registry.check",
    registryCheckHandler({ db, notices, clock: systemClock, secretStore: adapters.secretStore, probe: createRegistryProbe({ privateHosts: settings.registryPrivateHosts }) }),
    { localConcurrency: 1 },
  );
  // Runaway protection on the server (ticket 19): the maximum duration and the stall sweep.
  const limitDeps: LimitDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    clock: systemClock,
    logger,
    timers,
    stallMs: options.limitsMs?.stallMs ?? settings.sessionStallMinutes * 60_000,
  };
  await jobs.work("session.max-duration", maxDurationHandler(limitDeps));
  await jobs.work("session.stall-sweep", stallSweepHandler(limitDeps), { localConcurrency: 1 });
  const catalogDeps = { db, dataDir: settings.dataDir, catalogFetch: settings.catalogFetch, logger };
  await jobs.work("catalog.refresh", catalogRefreshHandler(catalogDeps), { localConcurrency: 1 });
  await jobs.work(
    "provider.refresh-models",
    providerRefreshHandler({ db, jobs, notices, clock: systemClock, adapters, catalog: catalogSource(catalogDeps) }),
    { localConcurrency: 2 },
  );
  // 2026-11-22: a provider an upgrade left stale (models without their inputs, or matched to
  // another provider's catalog entry) refreshes now, once across replicas, without an admin's
  // press; in the background, so a large install starts at once.
  void enqueueStaleProviderRefreshes({ db, jobs, adapters, catalog: catalogSource(catalogDeps), logger }).catch((error: unknown) => {
    logger.warn("provider.stale-refresh-failed", { error: error instanceof Error ? error.name : "unknown" });
  });
  liveText.start();
  // The S3-compatible store, when OSTRA_BLOB_STORE=s3 (ticket 11). Blobs written to the built-in store
  // before the switch stay readable there: each `Blob` row names its store.
  const s3 =
    settings.blobStore.kind === "s3"
      ? new S3BlobStore(
          {
            endpoint: settings.blobStore.endpoint,
            bucket: settings.blobStore.bucket,
            region: settings.blobStore.region,
            accessKeyId: settings.blobStore.accessKeyId,
            secretAccessKey: settings.blobStore.secretAccessKey,
            maxBytes: settings.blobStore.maxBytes,
          },
          { logger, clock: adapterClock },
        )
      : undefined;
  const blobs = createBlobService({ db, settings: settings.blobStore, context: { logger, clock: adapterClock }, ...(s3 === undefined ? {} : { s3 }) });
  // Milestone 16 (F-174, F-176, F-177, ADR 0079): OAuth 2.1 broker for remote MCP connectors & Google Docs.
  const connectorFetch = createGuardedFetch({ privateHosts: settings.libraryPrivateHosts, setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" });
  const oauthBroker = createConnectorOAuthBroker({
    db,
    secretStore: adapters.secretStore,
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    fetch: connectorFetch,
    publicUrl: settings.publicUrl,
    serverVersion: CORE_VERSION,
    notionApiUrl: settings.connectors.notionApiUrl,
    googleApiUrl: settings.connectors.googleApiUrl,
  });
  const linkedDocsDeps: LinkedDocsPrefetchDeps = {
    db,
    blobs,
    secretStore: adapters.secretStore,
    oauthBroker,
    fetch: connectorFetch,
    clock: systemClock,
    logger,
    serverVersion: CORE_VERSION,
    limits: {
      maxDocs: settings.connectors.linkedDocsMax,
      maxBytes: settings.connectors.linkedDocsMaxBytes,
    },
    notionApiUrl: settings.connectors.notionApiUrl,
    googleApiUrl: settings.connectors.googleApiUrl,
  };
  const connectorHealthDeps: ConnectorHealthDeps = {
    db,
    secretStore: adapters.secretStore,
    oauthBroker,
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    fetch: connectorFetch,
    serverVersion: CORE_VERSION,
  };
  const cimdEndpoint = handleCimdEndpoint({ publicUrl: settings.publicUrl });
  const builtinMcpEndpoint = handleBuiltinMcpEndpoint({
    db,
    secretStore: adapters.secretStore,
    oauthBroker,
    audit: postgresAuditLog,
    signingKey,
    logger,
    fetch: connectorFetch,
    serverVersion: CORE_VERSION,
    googleApiUrl: settings.connectors.googleApiUrl,
    notionApiUrl: settings.connectors.notionApiUrl,
  });
  const taskEndpoints = handleTaskEndpoint({
    db,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    adapters,
    audit: postgresAuditLog,
    clock: systemClock,
    signingKey,
    logger,
    specSettings: {
      idleMinutes: settings.boxIdleMinutes,
      spendCap: { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap },
    },
    blobs,
    // Milestone 4 (ticket 15): how each agent takes memory, and the index's limits.
    memory: {
      agentMemory: (adapter) => memoryAgents.get(adapter),
      memoryLimits: { indexMaxNotes: settings.memoryIndexMaxNotes, indexMaxBytes: settings.memoryIndexMaxBytes, alwaysMaxBytes: settings.memoryAlwaysMaxBytes },
    },
    oauthBroker,
    builtinMcpBaseUrl: settings.corePublicUrl,
    linkedDocs: linkedDocsDeps,
  });
  // The memory tools' endpoints (ticket 15): the sidecar's `memory_*` calls, by the task's token.
  const memoryEndpoints = handleMemoryEndpoint({
    db,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    secretStore: adapters.secretStore,
    audit: postgresAuditLog,
    clock: systemClock,
    logger,
    proposalsPerTask: settings.memoryProposalsPerTask,
  });
  // Milestone 6 (ticket 17): the sidecar's `submit_review`, by the task's token.
  const reviewEndpoints = handleReviewEndpoint({
    db,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    jobs,
    notices,
    clock: systemClock,
    logger,
    findingsMax: settings.team.reviewFindingsMax,
  });
  // Milestone 6 (F-099, ticket 15): a refine task's sidecar hands in its draft here.
  const draftEndpoints = handleDraftEndpoint({ db, tokens: gateway.context.tokens, taskTokens: gateway.context.taskTokens, jobs, notices, audit: postgresAuditLog, clock: systemClock, logger });
  // Milestone 17 (F-182/c4, ticket 07): project-scoped meeting notes search & read, by the task's token.
  const meetingsEndpoints = handleMeetingsEndpoint({ db, tokens: gateway.context.tokens, taskTokens: gateway.context.taskTokens, blobs, clock: systemClock, logger });
  // Milestone 6 (ticket 21): the sidecar's `propose_environment`, by the task's token.
  const environmentProposalEndpoints = handleEnvironmentProposalEndpoint({
    db,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    jobs,
    notices,
    clock: systemClock,
    secretStore: adapters.secretStore,
    logger,
  });
  const snapshotEndpoints = handleSnapshotEndpoint({ db, tokens: gateway.context.tokens, adapters, audit: postgresAuditLog, clock: systemClock, logger });
  // Milestone 5 (F-120, ticket 17): the registry's push and pull credentials, by the runner's token.
  const registryEndpoints = handleRegistryEndpoint({ db, tokens: gateway.context.tokens, adapters, audit: postgresAuditLog, clock: systemClock, logger });
  const blobEndpoints = handleBlobEndpoint({
    db,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    blobs,
    clock: systemClock,
    logger,
  });
  // The panel's own way in for a member's file (ticket 42): its token is made under the secrets key,
  // which the panel and core both hold.
  const panelBlobEndpoints = handlePanelBlobEndpoint({ blobs, secret: () => loadSecretsKey(settings), clock: systemClock, logger });
  // Milestone 9 (F-150, ticket 07): the one text reader of this process, its workers started by the
  // first document. A member's upload reads through it (ticket 10), and a ticket's files (ticket 12).
  const documentText = createDocumentTextReader({ extraction: settings.files.textExtraction, logger });
  // A ticket's files (F-149, ticket 12): stored as blobs of their task, through the same reader.
  const ticketFileDeps = { db, blobs, text: documentText, files: settings.files, logger };
  // A member's upload (F-148, ticket 10): the panel's file token, made under the secrets key.
  const panelFileEndpoint = handlePanelFileEndpoint({
    db,
    store: { blobs, text: documentText, extraction: settings.files.textExtraction },
    limits: settings.files,
    secret: () => loadSecretsKey(settings),
    clock: systemClock,
    logger,
  });
  await jobs.work("blob.gc", blobGcHandler({ db, clock: systemClock, logger, ...(s3 === undefined ? {} : { s3 }) }), { localConcurrency: 1 });
  await jobs.work("files.sweep-unsent", sweepUnsentHandler({ db, blobs, clock: systemClock, logger }), { localConcurrency: 1 });
  // The webhook inbox (ticket 13): verify, claim, 200; `webhook.process` acts from the queue.
  const inbox = createWebhookInbox({
    db,
    jobs,
    secretStore: adapters.secretStore,
    // Verifying is pure: the adapter needs no token or site for it, only the connection's secret.
    trackerVerifiers: verifyOnlyTrackers({ logger, clock: adapterClock }),
    codeHost: adapters.codeHost,
    // A pending Jira connection's first valid delivery activates it in the claim (ticket 07).
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    insertDeadlineMs: settings.webhookInsertDeadlineMs,
    blocked: parseBlockedWebhooks(options.devBlockWebhooks, settings.mode),
  });
  // Webhook automations (F-139): verify, then decide and start in one transaction, then answer.
  const automationWebhooks = createAutomationWebhooks({
    db,
    jobs,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    secretStore: adapters.secretStore,
    logger,
    publicUrl: settings.publicUrl,
    team: settings.team,
  });
  // Milestone 15 (F-057, F-167..F-172, ADR 0078): Slack status cards, conversations, buttons/modals, HTTP mode & Socket Mode supervisor.
  const slackStatusUpdater = createSlackStatusUpdater({
    db,
    secretStore: adapters.secretStore,
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    publicUrl: settings.publicUrl,
    apiUrl: settings.slackApiUrl,
  });
  const slackPrompts = createSlackPromptMemory({ clock: systemClock });
  const slackConversationsDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    secretStore: adapters.secretStore,
    logger,
    publicUrl: settings.publicUrl,
    apiUrl: settings.slackApiUrl,
    statusUpdater: slackStatusUpdater,
    prompts: slackPrompts,
    spendCap: { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap },
    timers,
    linkedDocs: linkedDocsDeps,
  };
  const onSlackAccepted = (payload: Parameters<typeof processSlackInbound>[1]): void => {
    // Sub-3s interactive fast path (`views.open` / button clicks); `processSlackInbound` claims
    // `SlackInboundEvent.processedAt` atomically so the queued `slack.inbound` worker is a no-op.
    if (payload.event.kind === "block_actions" || payload.event.kind === "view_submission") {
      void processSlackInbound(slackConversationsDeps, payload).catch((error: unknown) => {
        logger.warn("slack.interactive.fast-path-failed", {
          installationId: payload.installationId,
          kind: payload.event.kind,
          error: error instanceof Error ? error.name : "unknown",
        });
      });
    }
  };
  const slackWebhooks = createSlackWebhookHandler({
    db,
    jobs,
    secretStore: adapters.secretStore,
    clock: systemClock,
    logger,
    insertDeadlineMs: settings.webhookInsertDeadlineMs,
    onAccepted: onSlackAccepted,
  });
  const slackSockets = createSlackSocketSupervisor({
    db,
    jobs,
    secretStore: adapters.secretStore,
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    apiUrl: settings.slackApiUrl,
    socketMaxPerReplica: settings.slackSocketMaxPerReplica,
    tokenRefreshMinutes: settings.slackTokenRefreshMinutes,
    insertDeadlineMs: settings.webhookInsertDeadlineMs,
    onAccepted: onSlackAccepted,
  });
  await jobs.work(
    "slack.token-check",
    slackTokenCheckHandler({
      db,
      secretStore: adapters.secretStore,
      audit: postgresAuditLog,
      notices,
      clock: systemClock,
      logger,
      apiUrl: settings.slackApiUrl,
      tokenRefreshMinutes: settings.slackTokenRefreshMinutes,
    }),
    { localConcurrency: 1 },
  );
  await jobs.work("slack.inbound", slackInboundHandler(slackConversationsDeps), { localConcurrency: 4 });
  // Milestone 17 (F-180..F-183, ADR 0080): zero-Pub/Sub Google Meet source polling and conference backoff.
  const googleOverrideHost =
    settings.connectors.googleApiUrl !== null && URL.canParse(settings.connectors.googleApiUrl)
      ? [new URL(settings.connectors.googleApiUrl).hostname]
      : [];
  const meetingsPollerDeps: MeetingPollerDeps = {
    db,
    jobs,
    secretStore: adapters.secretStore,
    oauthBroker,
    blobs,
    audit: postgresAuditLog,
    clock: systemClock,
    logger,
    outbound: {
      fetch: createGuardedFetch({
        privateHosts: [...settings.libraryPrivateHosts, ...googleOverrideHost],
        setting: "OSTRA_LIBRARY_PRIVATE_HOSTS",
      }),
      serverVersion: CORE_VERSION,
    },
    apiBaseUrlOverride: settings.connectors.googleApiUrl,
    onAutoRefine: async (input) => {
      const result = await startMeetingRefineTask(
        { db, jobs, notices, audit: postgresAuditLog, clock: systemClock, blobs, logger },
        { organizationId: input.organizationId, projectId: input.projectId, meetingNoteId: input.meetingNoteId, memberId: null },
      );
      return result.ok;
    },
  };
  await jobs.work("meetings.poll-sources", pollSourcesHandler(meetingsPollerDeps), { localConcurrency: 1 });
  await jobs.work("meetings.poll-conference", pollConferenceHandler(meetingsPollerDeps), { localConcurrency: 2 });
  // OSTRA_LINEAR_API_URL (ticket 34: the panel's e2e stack points it at a fake Linear); the restart harness passes its own.
  const linearApiUrl = options.linearApiUrl ?? settings.linearApiUrl;
  // A connection's tracker, with its token and the organization's Postgres stores (tickets 14, 15).
  // Milestone 11 (ticket 07): Jira's through Atlassian's gateway, or OSTRA_JIRA_API_URL's fake in tests.
  const trackers = createConnectionTrackers({ db, secretStore: adapters.secretStore, clock: systemClock, logger, linearApiUrl, jiraApiUrl: settings.jiraApiUrl, githubApiUrl: settings.githubApiUrl });
  // A token's date and a refused token (F-008/c8): the connection fails, its boards pause.
  const tokenDeps = { db, audit: postgresAuditLog, notices, clock: systemClock, logger, trackers };
  // Milestone 11 (ticket 08): ticket sync and a ticket's reads fail a refused token's connection at once too.
  const tokenRefused = (input: Parameters<typeof failRefusedToken>[1]) => failRefusedToken(tokenDeps, input);
  // Milestone 13 (F-154/c2): GitHub Issues' access, read with its App's key; a 403 re-reads it and
  // fails the connection when the Issues permission is gone.
  const githubIssuesAccess = githubIssuesAccessKit({
    db,
    secretStore: adapters.secretStore,
    clock: systemClock,
    logger,
    githubApiUrl: settings.githubApiUrl,
    audit: postgresAuditLog,
    notices,
  });
  const accessLost = async (input: Parameters<typeof reReadGitHubIssuesAccess>[1]): Promise<boolean> => {
    const applied = await reReadGitHubIssuesAccess({ db, githubIssues: githubIssuesAccess, audit: postgresAuditLog, notices, clock: systemClock }, input);
    trackers.forget(input.connectionId);
    return applied === "failed";
  };
  const ingestDeps = {
    db,
    trackers,
    notices,
    clock: systemClock,
    logger,
    jobs,
    closed: { jobs, outbox: postgresCommandOutbox, audit: postgresAuditLog },
    tokenRefused,
    accessLost,
  };
  // Milestone 3 (ticket 25): what an `@ostra` comment does, from its webhook's job or (F-044) the reconcile.
  const commentDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    adapters,
    timers,
    spendCap: { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap },
  };
  // PR states (ticket 16): the App's webhooks and a reconcile per GitHub connection agree.
  const prDeps = {
    db,
    jobs,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    codeHost: adapters.codeHost,
    secretStore: adapters.secretStore,
    logger,
    onPush: (input: Parameters<typeof snapshotsOnPush>[1]) => snapshotsOnPush(snapshotDeps, input),
    // Milestone 3 (ticket 25): an `@ostra` comment on a task's PR is queued as its `github.comment`.
    onComment: prCommentHook({ db, jobs }),
    // F-044 (Q344): with webhooks off, a comment the reconcile finds is heard as its webhook's would be.
    onReconciledComment: reconciledCommentHook(commentDeps),
  };
  await jobs.work("github.reconcile-prs", reconcileHandler(prDeps), { localConcurrency: 2 });
  // Milestone 4 (F-104, ticket 18): the independent-review check, on each task PR's head.
  await jobs.work("review.evaluate", reviewEvaluateHandler({ db, notices, clock: systemClock, adapters, jobs }), { localConcurrency: 2 });
  // Milestone 4 (F-098, ticket 17): a task's PRs list each other in their "Related" sections.
  await jobs.work("pr.link-related", linkRelatedHandler({ db, notices, clock: systemClock, adapters }), { localConcurrency: 2 });
  await jobs.work("github.comment", githubCommentHandler(commentDeps), { localConcurrency: 2 });
  // Milestone 3 (ticket 24): each live task repo's `behind`, every OSTRA_RECONCILE_MINUTES.
  await jobs.work("task.reconcile-behind", reconcileBehindHandler(prDeps), { localConcurrency: 1 });
  await ensureBehindSchedule({ jobs, reconcileMinutes: settings.reconcileMinutes });
  // Milestone 3's diff (ticket 22): one compare per head, cached, and outdated comments.
  const diffLimits = { maxFiles: settings.diffMaxFiles, maxPatchBytes: settings.diffMaxPatchBytes };
  await jobs.work("diff.fetch", diffFetchHandler({ db, notices, clock: systemClock, adapters, limits: diffLimits, logger }), { localConcurrency: 2 });
  // Milestone 6's review loop (F-035, F-100, F-101; tickets 16 to 18): CI, the AI review and the rounds.
  const loopPorts = { db, jobs, outbox: postgresCommandOutbox, notices, audit: postgresAuditLog, clock: systemClock, timers };
  const ciSettings = { ciWaits: settings.team.ciWaits, ciLogTailBytes: settings.team.ciLogTailBytes, ciLogChecks: settings.team.ciLogChecks };
  await jobs.work("ci.evaluate", ciEvaluateHandler({ db, jobs, notices, clock: systemClock, adapters, settings: ciSettings, logs: blobCiLogStore(blobs) }), { localConcurrency: 2 });
  // ADR 0058 as amended 2026-11-21: a review rerun on a new head counts toward the review rounds' cap.
  await jobs.work("review.start", reviewStartHandler({ ...loopPorts, adapters, limits: settings.team.roundLimits }), { localConcurrency: 2 });
  await jobs.work("review.post", reviewPostHandler({ ...loopPorts, adapters }), { localConcurrency: 2 });
  const roundSpendCap = { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap };
  // Milestone 6 (F-102, ticket 19): a task PR's requested reviewers and code owners.
  await jobs.work("reviewers.refresh", reviewersRefreshHandler({ db, jobs, notices, clock: systemClock, adapters }), { localConcurrency: 2 });
  // Milestone 6 (F-105, ticket 20): a linked member's "changes requested" reopens the task.
  await jobs.work("changes.reopen", changesReopenHandler({ ...loopPorts, adapters, spendCap: roundSpendCap }), { localConcurrency: 2 });
  await jobs.work("round.start", roundStartHandler({ ...loopPorts, limits: settings.team.roundLimits, spendCap: roundSpendCap }), { localConcurrency: 2 });
  const reconcileSchedules = createReconcileSchedules({ db, jobs, reconcileMinutes: settings.reconcileMinutes });
  const webhookHandlers: WebhookHandlers = {
    linear: trackerWebhookHandler(ingestDeps),
    // Milestone 11 (ticket 07): Jira's the same shape as Linear's, through the connection's own adapter.
    jira: trackerWebhookHandler(ingestDeps),
    // Milestone 13 (F-154/c3): GitHub Issues' events come through the App's webhook, routed to the tracker.
    // Milestone 14 (F-162): non-PR `issue_comment.created` also routes `/ostra` and `@ostra` commands.
    github: githubAppWebhookHandler(
      {
        ingest: ingestDeps,
        githubIssues: githubIssuesAccess,
        audit: postgresAuditLog,
        issueCommands: {
          db,
          trackers,
          jobs,
          outbox: postgresCommandOutbox,
          notices,
          audit: postgresAuditLog,
          clock: systemClock,
          publicUrl: settings.publicUrl,
          logger,
          spendCap: roundSpendCap,
          timers,
          linkedDocs: linkedDocsDeps,
        },
      },
      githubWebhookHandler(prDeps),
    ),
  };
  await jobs.work("webhook.process", webhookProcessHandler({ db, clock: systemClock, handlers: webhookHandlers }));
  // Polling (ticket 14): a schedule per attached board, made here from the board rows.
  await jobs.work("tracker.poll-board", pollBoardHandler(ingestDeps), { localConcurrency: 2 });
  // Milestone 14 (F-165): picked GitHub Projects' items poll per board with `projectsRead`.
  await jobs.work("tracker.project-items", pollProjectItemsHandler(ingestDeps), { localConcurrency: 2 });
  // Milestone 14 (F-164): best-effort driver assignment on task start and takeover.
  await jobs.work("tracker.assign-driver", assignDriverHandler({ db, trackers, audit: postgresAuditLog, notices, clock: systemClock, logger }), { localConcurrency: 4 });
  const pollSchedules = createPollSchedules({
    db,
    jobs,
    pollSeconds: settings.trackerPollSeconds,
    reconcileMinutes: settings.reconcileMinutes,
    logger,
  });
  // The token is refreshed where the panel's consent got it: Linear's, or the fake Linear's (`linearAppEndpoints`).
  const refreshDeps = { db, jobs, secretStore: adapters.secretStore, trackers, notices, audit: postgresAuditLog, clock: systemClock, logger, tokenUrl: linearAppEndpoints(linearApiUrl).tokenUrl };
  await jobs.work("linear.refresh-token", refreshTokenHandler(refreshDeps), { localConcurrency: 1 });
  await jobs.work("tracker.token-expiry", tokenExpiryHandler(tokenDeps), { localConcurrency: 1 });
  // Milestone 6 (F-012, ticket 13): Linear agent mode. The inbox claims a session's event before
  // its 200; `linear.agent-event` acts on it; the outbox posts with the app's token; the heartbeat
  // sweeps once a minute.
  const heartbeatMs = settings.team.linearHeartbeatMs;
  await jobs.work(
    "linear.agent-event",
    agentEventHandler({
      db,
      jobs,
      outbox: postgresCommandOutbox,
      notices,
      audit: postgresAuditLog,
      clock: systemClock,
      trackers,
      publicUrl: settings.publicUrl,
      logger,
      heartbeatMs,
      spendCap: { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap },
      timers,
      // Milestone 9 (F-148): a follow-up's files keep to the settings' limits, its images to its agent.
      files: coreMessageFilesDeps(settings.files),
      // Milestone 9 (F-149, ticket 12): the files a member's follow-up names, fetched as a ticket's are.
      fetchFollowUpFiles: (tracker, task, text) => fetchFollowUpFiles(ticketFileDeps, tracker, task, text),
    }),
    { localConcurrency: 4 },
  );
  await jobs.work("linear.activity.send", activitySendHandler({ db, trackers, clock: systemClock, publicUrl: settings.publicUrl, logger, heartbeatMs }), { localConcurrency: 4 });
  await jobs.work("linear.heartbeat", heartbeatHandler({ db, jobs, clock: systemClock, heartbeatMs, heartbeatKind: settings.team.linearHeartbeatKind }), { localConcurrency: 1 });
  await ensureHeartbeatSchedule(jobs);
  // Milestone 6 (F-099, ticket 15): "Update ticket" goes out once per draft version, and every
  // organization gets its built-in Refine and Review profiles.
  await jobs.work(
    "draft.apply",
    draftApplyHandler({
      db,
      trackers,
      notices,
      audit: postgresAuditLog,
      clock: systemClock,
      publicUrl: settings.publicUrl,
      logger,
      readBlob: async (organizationId, blobId) => {
        const read = await blobs.read(organizationId, blobIdSchema.parse(blobId));
        return read.ok ? read.value.bytes : null;
      },
    }),
    { localConcurrency: 2 },
  );
  await jobs.work(
    "draft.apply-meeting",
    draftApplyMeetingHandler({
      db,
      trackers,
      jobs,
      notices,
      audit: postgresAuditLog,
      clock: systemClock,
      publicUrl: settings.publicUrl,
      logger,
    }),
    { localConcurrency: 2 },
  );
  await jobs.work("profiles.seed-built-in", seedProfilesHandler({ db, jobs, notices, audit: postgresAuditLog, clock: systemClock }), { localConcurrency: 1 });
  await enqueueBuiltInProfileSeeds({ db, jobs });
  // Milestone 8 (F-145, ticket 27): the library's use cases, with core's blob service for a skill's
  // files; and GitHub's curated MCP registry on the list of each organization from before it, once.
  const libraryDeps: LibraryDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    adapters,
    // An admin's sources: resolved, refused at a private address unless listed, and called at the address checked.
    fetch: createGuardedFetch({ privateHosts: settings.libraryPrivateHosts, setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
    settings: settings.library,
    blobs: libraryBlobs(blobs),
    serverVersion: CORE_VERSION,
    logger,
  };
  await jobs.work("library.seed-sources", seedSourcesHandler(libraryDeps), { localConcurrency: 1 });
  // Ticket 28 & Milestone 16 (F-179): the update check + connector OAuth health & tool-list hash check.
  await jobs.work("library.check-updates", checkUpdatesHandler({ ...libraryDeps, readBlob: libraryBlobRead(blobs), connectorHealth: connectorHealthDeps }), { localConcurrency: 2 });
  // The daily clean-up: library files no version in use names, and out-of-use secret inputs.
  await jobs.work("library.cleanup", libraryCleanupHandler({ db, clock: systemClock, blobs, secretStore: adapters.secretStore, logger }), { localConcurrency: 1 });
  await enqueueLibrarySourceSeeds({ db, jobs }).catch((error: unknown) => {
    logger.warn("library.seed-enqueue-failed", { error: error instanceof Error ? error.name : "unknown" });
  });
  const trackerTick = async (): Promise<void> => {
    await pollSchedules.ensure().catch((error: unknown) => {
      logger.warn("tracker.schedules-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
    await reconcileSchedules.ensure().catch((error: unknown) => {
      logger.warn("github.reconcile-schedules-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureTokenRefreshes(refreshDeps).catch((error: unknown) => {
      logger.warn("linear.refresh-schedule-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  };
  await trackerTick();
  const trackerTimer = setInterval(() => void trackerTick(), TRACKER_TICK_MS);
  trackerTimer.unref();
  // The tracker writer (ticket 15): `ticket.sync` applies each outbox row; the drain sends the rows
  // written where no queue was at hand (a task's move), every 2 s.
  await jobs.work("ticket.sync", ticketSyncHandler({ db, trackers, clock: systemClock, publicUrl: settings.publicUrl, logger, jobs, tokenRefused, accessLost, audit: postgresAuditLog, notices }), { localConcurrency: 4 });
  // Milestone 13 (F-154/c11): after a move on a board with a GitHub Project, the item's Status.
  await jobs.work("tracker.project-status", projectStatusHandler({ db, trackers, audit: postgresAuditLog, notices }), { localConcurrency: 2 });
  // Notifications (ticket 20): a needs-you moment fans out to its audience, and each channel delivers on its own.
  // Mail goes through the install's own settings when they set it (they lock the panel's choice), else the saved row.
  await syncEmailSettingsRow(db, settings.email);
  const emailChannel = createEmailChannel({
    db,
    secretStore: adapters.secretStore,
    clock: systemClock,
    logger,
    publicUrl: settings.publicUrl,
    stallMinutes: settings.sessionStallMinutes,
    intakeStartsPerHour: settings.team.intakeStartsPerHour,
    fromSettings: settings.email,
    factories: realEmailFactories(settings.resendApiUrl),
  });
  const slackChannel = createSlackChannel({
    db,
    secretStore: adapters.secretStore,
    audit: postgresAuditLog,
    notices,
    clock: systemClock,
    logger,
    publicUrl: settings.publicUrl,
    stallMinutes: settings.sessionStallMinutes,
    intakeStartsPerHour: settings.team.intakeStartsPerHour,
    apiUrl: settings.slackApiUrl,
  });
  const notifyDeps: NotifyDeps = {
    db,
    jobs,
    notices,
    outbox: postgresCommandOutbox,
    audit: postgresAuditLog,
    clock: systemClock,
    adapters,
    logger,
    trackers,
    channels: createNotificationChannels(db, { logger, clock: adapterClock }),
    email: emailChannel,
    slack: slackChannel,
    publicUrl: settings.publicUrl,
    emailDelaySeconds: settings.emailDelaySeconds,
    trackerCoalesceMinutes: settings.trackerNotifyCoalesceMinutes,
    stallMinutes: settings.sessionStallMinutes,
  };
  await jobs.work(
    "notify.fanout",
    notifyFanoutHandler({
      ...notifyDeps,
      onSlackNeedsYouChange: async (change) => {
        await syncNeedsYouThreadCard(slackConversationsDeps, change);
      },
    }),
    { localConcurrency: 4 },
  );
  await jobs.work("notify.deliver", notifyDeliverHandler(notifyDeps), { localConcurrency: 4 });
  // The account mails (milestone 4, ticket 19): an invitation, a verification or a reset, at once.
  await jobs.work(
    "account-mail.send",
    accountMailSendHandler({ db, clock: systemClock, logger, publicUrl: settings.publicUrl, accountSender: emailChannel.accountSender, verificationHours: settings.resetLinkHours }),
    { localConcurrency: 4 },
  );
  // Milestone 4 (ticket 13): budget notices, and the release of held turns on a raise or a new month.
  const budgetDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    clock: systemClock,
    budgetWarnPercent: settings.budgetWarnPercent,
    emailDelaySeconds: settings.emailDelaySeconds,
    spendCap: { capMicroUsd: settings.taskSpendCapMicroUsd, capTokens: settings.taskTokenCap },
  };
  // Milestone 5 (F-091, ticket 12): a pool runner's join tells the admins, and opens its approval.
  await jobs.work(
    "runner.join-notice",
    runnerJoinNoticeHandler({ db, jobs, notices, clock: systemClock, emailDelaySeconds: settings.emailDelaySeconds }),
    { localConcurrency: 2 },
  );
  await jobs.work("budget.check", budgetCheckHandler(budgetDeps), { localConcurrency: 2 });
  await jobs.work("budget.release", budgetReleaseHandler(budgetDeps), { localConcurrency: 1 });
  await jobs.work("budget.new-month", budgetNewMonthHandler(budgetDeps), { localConcurrency: 1 });
  await ensureBudgetNewMonthSchedule(jobs);
  // Milestone 12 (F-018/c16): each Claude subscription's coming end, told once, and its end.
  await jobs.work(
    "claude.token-expiry",
    claudeTokenExpiryHandler({ db, jobs, outbox: postgresCommandOutbox, notices, audit: postgresAuditLog, clock: systemClock, emailDelaySeconds: settings.emailDelaySeconds }),
    { localConcurrency: 1 },
  );
  await ensureClaudeTokenExpirySchedule(jobs);
  // Milestone 12 (F-018/c12): a task's wait at its Claude subscriptions' limits, continued at the reset.
  await jobs.work("claude.continue", claudeContinueHandler({ db, jobs, outbox: postgresCommandOutbox, notices, audit: postgresAuditLog, clock: systemClock }), { localConcurrency: 2 });
  // Milestone 4 (ticket 14): Insights, recomputed from ostra's own tables on a schedule.
  await jobs.work("insights.compute", insightsComputeHandler({ db, clock: systemClock }), { localConcurrency: 1 });
  await ensureInsightsSchedule(jobs, settings.insightsIntervalMinutes);
  // Cleanup and retention (ticket 20): a box's release, its idle days, and the daily retention pass.
  const cleanupDeps: CleanupDeps = {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: systemClock,
    adapters,
    logger,
    deleteBlob: async (organizationId, blobId) => {
      const deleted = await blobs.delete(organizationId, blobId);
      return deleted.ok || deleted.error === "not-found";
    },
    ...cleanupSettingsOf(settings),
  };
  await jobs.work("box.release", boxReleaseHandler(cleanupDeps), { localConcurrency: 4 });
  await jobs.work("box.release-after-idle", releaseAfterIdleHandler(cleanupDeps), { localConcurrency: 4 });
  // Keys per project (F-135): a list change releases the boxes that hold a key it removed.
  await jobs.work("providers.release-boxes", providerBoxesHandler(cleanupDeps), { localConcurrency: 2 });
  await jobs.work("retention.sweep", retentionSweepHandler(cleanupDeps), { localConcurrency: 1 });
  // Milestone 6 (tickets 10 and 11): the scheduler's tick, occurrences, intake rules and bulk starts.
  await startAutomationWorkers(jobs, {
    db,
    jobs,
    outbox: postgresCommandOutbox,
    notices,
    audit: postgresAuditLog,
    clock: options.schedulerClockOffsetMs === undefined ? systemClock : offsetClock(options.schedulerClockOffsetMs),
    publicUrl: settings.publicUrl,
    team: settings.team,
  });
  // A ticket task's context, files, linked docs and first prompt, then its dispatch (ticket 18; milestone 9's ticket 12; milestone 16's ticket 08).
  await jobs.work("ticket.fetch-context", fetchContextHandler({ ...ticketFileDeps, jobs, notices, clock: systemClock, trackers, tokenRefused, linkedDocs: linkedDocsDeps }), { localConcurrency: 4 });
  // Milestone 9 (F-149, ticket 12) & Milestone 16 (F-178/c4): a ticket task's ticket read again, for a reopen, "Send ticket
  // updates" and Retry.
  await jobs.work(
    "ticket.read-changes",
    readChangesHandler({ ...ticketFileDeps, jobs, outbox: postgresCommandOutbox, notices, audit: postgresAuditLog, clock: systemClock, trackers, tokenRefused, linkedDocs: linkedDocsDeps }),
    { localConcurrency: 2 },
  );
  // Search (ticket 11): the entries of tasks from before milestone 4, once per task.
  await jobs.work("search.backfill", searchBackfillHandler({ db }), { localConcurrency: 2 });
  await enqueueSearchBackfill({ db, jobs, logger }).catch((error: unknown) => {
    logger.warn("search.backfill-enqueue-failed", { error: error instanceof Error ? error.name : "unknown" });
  });
  // Needs-you items an older release left open on ended tasks close at start, not at the next daily
  // clean-up; in the background, so a large install starts at once.
  void closeStaleNeedsYouItems({ db, jobs, notices, clock: systemClock })
    .then((closed) => {
      logger.info("needs-you.stale-closed", { closed });
    })
    .catch((error: unknown) => {
      logger.warn("needs-you.stale-close-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  const drain = setInterval(() => {
    drainTicketWrites({ db, jobs, clock: systemClock }).catch((error: unknown) => {
      logger.warn("ticket.drain-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  }, TICKET_DRAIN_MS);
  drain.unref();
  // Milestone 8 (ticket 19, F-141, ADR 0068): the preview connection, the panel's stream and input,
  // forwarding between replicas, and the views' sweeps. This replica's address is known once it listens.
  let replicaUrl = settings.previews.replicaUrl ?? "";
  const previews = createPreviews({
    db,
    outbox: postgresCommandOutbox,
    notices,
    clock: systemClock,
    logger,
    tokens: gateway.context.tokens,
    taskTokens: gateway.context.taskTokens,
    secret: () => loadSecretsKey(settings),
    replicaUrl: () => replicaUrl,
    settings: settings.previews,
    urls: { publicUrl: settings.publicUrl, corePublicUrl: settings.corePublicUrl },
  });
  const previewSweepDeps = { db, outbox: postgresCommandOutbox, notices, clock: systemClock, logger, settings: settings.previews };
  await jobs.work("preview.views-sweep", viewsSweepHandler(previewSweepDeps), { localConcurrency: 1 });
  await jobs.work("preview.codes-sweep", codesSweepHandler(previewSweepDeps), { localConcurrency: 1 });
  // "Start the app" (F-141, Q300): the panel asks, core dispatches it with every dispatch's settings.
  const panelStartApp = handlePanelStartApp({
    start: { db, jobs, outbox: postgresCommandOutbox, notices, audit: postgresAuditLog, clock: systemClock, logger, timers, dispatch: dispatchSettings },
    secret: () => loadSecretsKey(settings),
    logger,
  });
  const server = createCoreServer({
    routes: [cimdEndpoint, builtinMcpEndpoint, previews.handleRequest, panelStartApp, gateway.handleRequest, taskEndpoints, memoryEndpoints, meetingsEndpoints, reviewEndpoints, environmentProposalEndpoints, draftEndpoints, snapshotEndpoints, registryEndpoints, blobEndpoints, panelBlobEndpoints, panelFileEndpoint, inbox.handle, automationWebhooks.handle, slackWebhooks.handle],
    upgrade: (request, socket, head) => {
      if (!previews.handleUpgrade(request, socket, head)) {
        gateway.handleUpgrade(request, socket, head);
      }
    },
    // Ticket 25 (F-144): with a preview domain, its hosts reach the native preview's proxy alone.
    ...(previews.native === null ? {} : { hosts: { takes: previews.native.takes, handle: previews.native.handleRequest, upgrade: previews.native.handleUpgrade } }),
    logger,
  });
  await gateway.start();
  const port = await server.listen(settings.corePort, options.host);
  replicaUrl = replicaUrlFor(settings.previews.replicaUrl, port);
  previews.start();
  // Milestone 15 (F-167): opens Socket Mode connections only for active `socket_mode` installations.
  await slackSockets.start();
  // A one-machine install's `preview.localhost` (ADR 0068, 2026-11-21): checked now that core
  // answers on it, so the pane opens previews in the member's own browser with no admin's check.
  const localPreviewCheck = checkLocalPreviewDomain(
    { db, audit: postgresAuditLog, clock: systemClock, logger, secret: () => loadSecretsKey(settings) },
    { previews: settings.previews, corePublicUrl: settings.corePublicUrl, port },
  ).catch((error: unknown) => {
    logger.warn("preview.domain-check-failed", { error: error instanceof Error ? error.name : "unknown" });
    return null;
  });

  // The bootstrap join token waits for the first organization (a fresh install has none yet).
  let bootstrapTimer: ReturnType<typeof setTimeout> | undefined;
  const bootstrap = async (): Promise<void> => {
    if (!settings.bootstrapJoinToken) {
      return;
    }
    const outcome = await ensureBootstrapJoinToken(db, settings.dataDir, logger).catch((error: unknown) => {
      logger.warn("bootstrap-join-token.failed", { error: error instanceof Error ? error.name : "unknown" });
      return "waiting" as const;
    });
    if (outcome === "waiting") {
      bootstrapTimer = setTimeout(() => void bootstrap(), 30_000);
      bootstrapTimer.unref();
    }
  };
  await bootstrap();

  // The daily catalog and model-list schedules; a provider added in the panel gets its own within 10 minutes.
  const schedules = async (): Promise<void> => {
    await ensureSchedules({ db, jobs, catalogFetch: settings.catalogFetch }).catch((error: unknown) => {
      logger.warn("schedules.failed", { error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureBlobGcSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "blob.gc", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureUnsentSweepSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "files.sweep-unsent", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureTokenExpirySchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "tracker.token-expiry", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureSlackTokenCheckSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "slack.token-check", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureMeetingsPollSchedule(jobs, settings.meetings.pollMinutes).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "meetings.poll-sources", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureRetentionSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "retention.sweep", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureStallSweepSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "session.stall-sweep", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensurePreviewSweepSchedules(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "preview.views-sweep", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureSnapshotNightlySchedule(jobs, settings.snapshotNightlyHour).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "snapshot.nightly", error: error instanceof Error ? error.name : "unknown" });
    });
    await ensureLibraryCleanupSchedule(jobs).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "library.cleanup", error: error instanceof Error ? error.name : "unknown" });
    });
    // Ticket 28: each organization's next library update check, once per `OSTRA_LIBRARY_UPDATE_HOURS`.
    await enqueueLibraryUpdateChecks({ db, jobs, clock: systemClock, updateHours: settings.library.updateHours }).catch((error: unknown) => {
      logger.warn("schedules.failed", { job: "library.check-updates", error: error instanceof Error ? error.name : "unknown" });
    });
  };
  await schedules();
  const scheduleTimer = setInterval(() => void schedules(), 10 * 60_000);
  scheduleTimer.unref();

  // The queue's sweep (F-067): each pool's admission, and queued personal tasks with no offer out
  // try again: a runner came online, a slot freed, a hold ended.
  const requeue = setInterval(() => {
    requeueQueuedTasks(dispatcherDeps).catch((error: unknown) => {
      logger.warn("dispatch.requeue-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  }, settings.queueSweepSeconds * 1_000);
  requeue.unref();
  const snapshotSweep = setInterval(() => {
    requeueSnapshots(snapshotDeps).catch((error: unknown) => {
      logger.warn("snapshot.sweep-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  }, SNAPSHOT_SWEEP_MS);
  snapshotSweep.unref();
  // Milestone 15 (F-170/c4): keeps active Slack agent sessions alive before Slack's 1-hour expiry.
  const slackHeartbeatSweep = setInterval(() => {
    slackStatusUpdater.refreshAgentSessionHeartbeats().catch((error: unknown) => {
      logger.warn("slack.agent-sessions.heartbeat-failed", { error: error instanceof Error ? error.name : "unknown" });
    });
  }, 5 * 60_000);
  slackHeartbeatSweep.unref();

  logger.info("core.listening", { port, replicaId });
  return {
    port,
    db,
    jobs,
    gateway,
    blobs,
    previewCheck: localPreviewCheck,
    stop: async () => {
      clearTimeout(bootstrapTimer);
      // Its writes finish before the database goes.
      await localPreviewCheck;
      clearInterval(requeue);
      clearInterval(snapshotSweep);
      clearInterval(slackHeartbeatSweep);
      clearInterval(drain);
      clearInterval(trackerTimer);
      clearInterval(scheduleTimer);
      slackStatusUpdater.stop();
      await slackSockets.stop();
      await previews.stop();
      await gateway.stop();
      await server.close();
      ingest.stop();
      await liveText.stop();
      await jobs.stop({ graceful: true, timeoutMs: 10_000 });
      await documentText.close();
      s3?.close();
      emailChannel.close();
      await db.$disconnect();
    },
  };
};
