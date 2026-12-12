import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { connectorAllowedInProject, connectorAuditActions, isConnectorRunnable, issueTaskCredentials, sourceRuleOf, storedServerEntrySchema } from "@ostra/domain";
import type { AuditInput, AuditLog, Clock, ServerAdapters } from "@ostra/domain";
import {
  agentItemNameSchema,
  boxIdSchema,
  encodeRunnerHttpErrorForMinor,
  encodeTaskCredentialsForMinor,
  encodeTaskSpecForMinor,
  leaseEpochSchema,
  libraryItemIdSchema,
  minorFromHeader,
  organizationIdSchema,
  projectIdSchema,
  RUNNER_PATH_PREFIX,
  runnerHeaders,
  taskCredentialsRequestSchema,
  taskIdSchema,
  taskMcpRefreshRequestSchema,
  taskMcpRefreshResponseSchema,
  taskSpecQuerySchema,
  taskTokenRequestSchema,
} from "@ostra/protocol";
import type { LeaseEpoch, RunnerId, TaskId, TaskTokenResponse } from "@ostra/protocol";
import { z } from "zod";

import { builtinKindOfRemoteUrl } from "../connectors/builtin-tools.ts";
import type { LinkedDocsPrefetchDeps } from "../connectors/linked-docs.ts";
import type { ConnectorOAuthBroker } from "../connectors/oauth-broker.ts";
import { bearerToken, runnerIsLive } from "../gateway/access-token.ts";
import type { AccessTokens } from "../gateway/access-token.ts";
import { checkTaskLease, isTaskToken } from "../gateway/task-token.ts";
import type { TaskTokenClaims, TaskTokens } from "../gateway/task-token.ts";
import { readJsonBody, safeDecodeURIComponent, sendError, sendJson } from "../http.ts";
import type { BlobService } from "../blobs/blob-service.ts";
import { buildTaskSpec } from "./task-spec.ts";
import type { SpecDeps, TaskSpecSettings } from "./task-spec.ts";

// The task endpoints beside the runner's WebSocket (ADR 0034, ticket 26): the spec and the
// credentials, each for the runner holding the task's current lease, authenticated by its access
// token. The credentials' body is never logged: the log line names the task, the runner and the
// epoch only.
//
// The task token (ADR 0034, Q129, ticket 41): `POST .../token` makes one for the runner that holds a
// `docker` or `kubernetes` lease, and the box's sidecar reads that task's spec and credentials with
// it. A boxed lease's credentials go to its task token only: the runner's own token is refused
// there, and still gets everything for a `host` lease, whose runner is its sidecar. The runner's
// token still reads a boxed task's spec, which holds no secret, to make the box.

/** The MCP token for one task and epoch: an HMAC under core's key. The `ostra-` prefix is redacted in logs. */
export const mcpTokenFor =
  (key: Buffer) =>
  (taskId: TaskId, leaseEpoch: LeaseEpoch): string => {
    const body = Buffer.from(JSON.stringify({ v: 1, t: taskId, e: leaseEpoch })).toString("base64url");
    return `ostra-mcp-${body}.${createHmac("sha256", key).update(`mcp\n${body}`).digest("base64url")}`;
  };

const mcpTokenPayloadSchema = z.strictObject({
  v: z.literal(1),
  t: taskIdSchema,
  e: leaseEpochSchema,
});

export type VerifiedMcpToken = {
  readonly taskId: TaskId;
  readonly leaseEpoch: LeaseEpoch;
};

/** Timing-safe HMAC verification of a task's `mcpToken` (`ostra-mcp-<payload>.<sig>`). */
export const verifyMcpToken = (key: Buffer, rawToken: string): VerifiedMcpToken | null => {
  const prefix = "ostra-mcp-";
  if (!rawToken.startsWith(prefix)) {
    return null;
  }
  const rest = rawToken.slice(prefix.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) {
    return null;
  }
  const body = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expectedSig = createHmac("sha256", key).update(`mcp\n${body}`).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsedJson: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    const parsed = mcpTokenPayloadSchema.safeParse(parsedJson);
    return parsed.success ? { taskId: parsed.data.t, leaseEpoch: parsed.data.e } : null;
  } catch {
    return null;
  }
};

const taskPath = new RegExp(`^${RUNNER_PATH_PREFIX}/tasks/([^/]+)/(spec|credentials|token)$`);
const mcpRefreshPath = new RegExp(`^${RUNNER_PATH_PREFIX}/tasks/([^/]+)/mcp/([^/]+)/refresh$`);

/** Who calls a task endpoint: a runner, by its access token, or a box's sidecar, by its task token. */
type Caller =
  | { readonly kind: "runner"; readonly runnerId: RunnerId }
  | { readonly kind: "sidecar"; readonly runnerId: RunnerId; readonly claims: TaskTokenClaims };

export type TaskEndpointDeps = {
  readonly db: Db;
  readonly tokens: AccessTokens;
  readonly taskTokens: TaskTokens;
  readonly adapters: Pick<ServerAdapters, "codeHost" | "secretStore" | "modelProvider">;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly signingKey: Buffer;
  readonly logger: Logger;
  /** Milestone 2: what the spec tells a minor-1 runner (the idle timer, the spend cap). */
  readonly specSettings?: TaskSpecSettings;
  /** Milestone 3: copies a profile's skills into the blob store for the spec (ticket 16). */
  readonly blobs?: Pick<BlobService, "put" | "read">;
  /** Milestone 4 (F-110): how each agent adapter takes memory, and the index's limits. */
  readonly memory?: Pick<SpecDeps, "agentMemory" | "memoryLimits">;
  /** Milestone 16 (F-174, F-175, ADR 0079): OAuth broker for mid-session 401 MCP access-token refresh & credentials. */
  readonly oauthBroker?: Pick<ConnectorOAuthBroker, "getValidAccessToken" | "recordInsufficientScope">;
  /** Milestone 16 (F-176, F-177, ADR 0079): base URL where sidecars reach core's built-in MCP endpoints. */
  readonly builtinMcpBaseUrl?: string;
  /** Milestone 16 (F-178): pre-fetches Notion & Google Docs links from prompt tasks and resumed sessions into `.ostra/docs/`. */
  readonly linkedDocs?: LinkedDocsPrefetchDeps;
};

export const handleTaskEndpoint =
  (deps: TaskEndpointDeps) =>
  async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const taskMatch = taskPath.exec(url.pathname);
    const refreshMatch = taskMatch === null ? mcpRefreshPath.exec(url.pathname) : null;
    if (taskMatch === null && refreshMatch === null) {
      return false;
    }
    const rawTaskId = taskMatch !== null ? taskMatch[1] : refreshMatch?.[1];
    const which = taskMatch !== null ? taskMatch[2] : "mcp-refresh";
    const rawConnectorName = refreshMatch !== null ? refreshMatch[2] : undefined;
    const decodedTaskId = safeDecodeURIComponent(rawTaskId ?? "");
    const taskId = decodedTaskId === null ? null : taskIdSchema.safeParse(decodedTaskId);
    if (taskId?.success !== true) {
      sendError(response, 404, "not-found", "no such task");
      return true;
    }
    const token = bearerToken(request.headers.authorization);
    let caller: Caller;
    if (token !== null && isTaskToken(token)) {
      const taskClaims = deps.taskTokens.verify(token);
      if (taskClaims === null) {
        sendError(response, 401, "unauthorized", "the task token is not valid");
        return true;
      }
      if (taskClaims.taskId !== taskId.data || which === "token") {
        sendError(response, 403, "unauthorized", "a task token is for its own task's spec and credentials only");
        return true;
      }
      // Every use reads the lease: a token whose lease ended gets the stale-lease answer.
      const check = await checkTaskLease(deps.db, taskClaims);
      if (!check.ok) {
        if (check.error === "not-found") {
          sendError(response, 404, "not-found", "no such task");
        } else {
          sendError(response, 409, "stale-lease", "this task token's lease has ended", { currentEpoch: check.currentEpoch });
        }
        return true;
      }
      caller = { kind: "sidecar", runnerId: taskClaims.runnerId, claims: taskClaims };
    } else {
      const claims = token === null ? null : deps.tokens.verify(token, deps.clock.now());
      if (claims === null) {
        sendError(response, 401, "unauthorized", "a valid access token is required");
        return true;
      }
      // A revoked runner's token is refused, though its 10 minutes may not be over (Q131). A task
      // token needs no such check: a revoke ends the runner's leases, and the lease check sees it.
      if (!(await runnerIsLive(deps.db, claims))) {
        deps.logger.child({ component: "task-endpoints", taskId: taskId.data, runnerId: claims.runnerId }).info("task.runner-revoked", {});
        sendError(response, 403, "unauthorized", "this runner is revoked; register it again");
        return true;
      }
      caller = { kind: "runner", runnerId: claims.runnerId };
    }
    const logger = deps.logger.child({ component: "task-endpoints", taskId: taskId.data, runnerId: caller.runnerId, peer: caller.kind });

    if (which === "token" && request.method === "POST" && caller.kind === "runner") {
      const body = await readJsonBody(request, 1024);
      const parsed = body.ok ? taskTokenRequestSchema.safeParse(body.value) : undefined;
      if (parsed?.success !== true) {
        sendError(response, 400, "bad-request", "the body is not a task token request");
        return true;
      }
      const leaseEpoch = parsed.data.leaseEpoch;
      const task = await deps.db.task.findFirst({ where: { id: taskId.data }, select: { organizationId: true, leaseEpoch: true } });
      const runner = await deps.db.runner.findFirst({ where: { id: caller.runnerId }, select: { organizationId: true } });
      if (task === null || task.organizationId !== runner?.organizationId) {
        sendError(response, 404, "not-found", "no such task");
        return true;
      }
      const lease = await deps.db.lease.findFirst({
        where: { taskId: taskId.data, organizationId: task.organizationId, epoch: leaseEpoch, runnerId: caller.runnerId, state: "active" },
        select: { boxId: true, box: { select: { executor: true } } },
      });
      if (lease === null || task.leaseEpoch !== leaseEpoch) {
        sendError(response, 409, "stale-lease", "this runner holds no current lease of the task at that epoch", { currentEpoch: task.leaseEpoch });
        return true;
      }
      if (lease.box.executor === "host") {
        sendError(response, 400, "bad-request", "a host lease has no sidecar: its runner uses its own token");
        return true;
      }
      const issued: TaskTokenResponse = {
        taskToken: deps.taskTokens.issue({
          organizationId: organizationIdSchema.parse(task.organizationId),
          taskId: taskId.data,
          leaseEpoch,
          boxId: boxIdSchema.parse(lease.boxId),
          runnerId: caller.runnerId,
        }),
      };
      logger.info("task.token-issued", { leaseEpoch, boxId: lease.boxId });
      sendJson(response, 200, issued);
      return true;
    }

    if (which === "spec" && request.method === "GET") {
      const query = taskSpecQuerySchema.safeParse({ leaseEpoch: url.searchParams.get("leaseEpoch") });
      if (!query.success) {
        sendError(response, 400, "bad-request", "leaseEpoch is required");
        return true;
      }
      if (caller.kind === "sidecar" && query.data.leaseEpoch !== caller.claims.leaseEpoch) {
        sendError(response, 409, "stale-lease", "the task token is for another epoch", { currentEpoch: caller.claims.leaseEpoch });
        return true;
      }
      // A minor-0 runner sends no minor header, and gets minor 0's shape (protocol minor 1).
      const header = request.headers[runnerHeaders.minor];
      const minor = minorFromHeader(typeof header === "string" ? header : undefined);
      const result = await buildTaskSpec(
        {
          ...(deps.memory ?? {}),
          db: deps.db,
          codeHost: deps.adapters.codeHost,
          secretStore: deps.adapters.secretStore,
          ...(deps.specSettings === undefined ? {} : { settings: deps.specSettings }),
          ...(deps.blobs === undefined ? {} : { blobs: deps.blobs }),
          ...(deps.linkedDocs === undefined ? {} : { linkedDocs: deps.linkedDocs }),
          logger,
        },
        { taskId: taskId.data, runnerId: caller.runnerId, leaseEpoch: query.data.leaseEpoch, minor },
      );
      if (result.ok) {
        logger.info("task.spec-sent", { leaseEpoch: query.data.leaseEpoch, minor });
        sendJson(response, 200, encodeTaskSpecForMinor(result.spec, minor));
        return true;
      }
      switch (result.error) {
        case "not-found":
          sendError(response, 404, "not-found", result.message);
          return true;
        case "stale-lease":
          sendError(response, 409, "stale-lease", result.message, { currentEpoch: result.currentEpoch });
          return true;
        case "code-host-failed":
          sendError(response, 502, "internal", result.message);
          return true;
        case "profile-unusable":
          logger.warn("task.spec-refused", { leaseEpoch: query.data.leaseEpoch, error: result.error });
          sendError(response, 500, "internal", result.message);
          return true;
        case "provider-not-allowed":
          logger.warn("task.spec-refused", { leaseEpoch: query.data.leaseEpoch, error: result.error });
          sendError(response, 403, "unauthorized", result.message);
          return true;
        default:
          return result satisfies never;
      }
    }

    if (which === "credentials" && request.method === "POST") {
      const body = await readJsonBody(request, 4 * 1024);
      const parsed = body.ok ? taskCredentialsRequestSchema.safeParse(body.value) : undefined;
      if (parsed?.success !== true || parsed.data.taskId !== taskId.data) {
        sendError(response, 400, "bad-request", "the body is not a credentials request for this task");
        return true;
      }
      if (caller.kind === "sidecar" && parsed.data.leaseEpoch !== caller.claims.leaseEpoch) {
        sendError(response, 409, "stale-lease", "the task token is for another epoch", { currentEpoch: caller.claims.leaseEpoch });
        return true;
      }
      if (caller.kind === "runner") {
        // A boxed lease's credentials reach its sidecar alone, through its task token (Q129).
        const boxed = await deps.db.lease.findFirst({
          where: { taskId: parsed.data.taskId, epoch: parsed.data.leaseEpoch, runnerId: caller.runnerId },
          select: { box: { select: { executor: true } } },
        });
        if (boxed !== null && boxed.box.executor !== "host") {
          logger.info("task.credentials-refused", { leaseEpoch: parsed.data.leaseEpoch, error: "boxed-lease-needs-task-token" });
          sendError(response, 403, "unauthorized", "a docker or kubernetes box's credentials go to its sidecar's task token only");
          return true;
        }
      }
      // Read state and acquire external tokens (`codeHost`, `oauthBroker`, `secretStore`) outside
      // any outer DB transaction so `oauthBroker`'s inner `SELECT ... FOR UPDATE` transactions
      // never deadlock the Prisma connection pool; then commit audit rows in a short transaction
      // after re-verifying the lease still holds.
      const pendingAudits: AuditInput[] = [];
      const bufferedAudit: AuditLog = {
        recordInTx: (_tx, entry) => {
          pendingAudits.push(entry);
          return Promise.resolve();
        },
      };
      const result = await issueTaskCredentials(
        {
          tx: deps.db,
          audit: bufferedAudit,
          clock: deps.clock,
          adapters: deps.adapters,
          mcpToken: mcpTokenFor(deps.signingKey),
          ...(deps.oauthBroker === undefined
            ? {}
            : {
                connectors: {
                  builtinBaseUrl: deps.builtinMcpBaseUrl ?? "http://127.0.0.1:8787",
                  getValidAccessToken: (organizationId, itemId) =>
                    deps.oauthBroker?.getValidAccessToken(organizationId, itemId) ??
                    Promise.resolve({ ok: false as const, error: "not-found" as const }),
                },
              }),
        },
        { taskId: parsed.data.taskId, leaseEpoch: parsed.data.leaseEpoch, runnerId: caller.runnerId },
      );
      if (result.ok) {
        const committed = await deps.db.$transaction(async (tx) => {
          if (caller.kind === "sidecar") {
            const check = await checkTaskLease(tx, caller.claims);
            if (!check.ok) {
              return check;
            }
          } else {
            const currentTask = await tx.task.findFirst({
              where: { id: parsed.data.taskId },
              select: { organizationId: true, leaseEpoch: true },
            });
            if (currentTask === null) {
              return { ok: false as const, error: "not-found" as const };
            }
            const currentLease = await tx.lease.findFirst({
              where: {
                taskId: parsed.data.taskId,
                organizationId: currentTask.organizationId,
                epoch: parsed.data.leaseEpoch,
                runnerId: caller.runnerId,
                state: "active",
              },
              select: { id: true, box: { select: { executor: true } } },
            });
            if (currentLease === null || currentTask.leaseEpoch !== parsed.data.leaseEpoch || currentLease.box.executor !== "host") {
              return { ok: false as const, error: "stale-lease" as const, currentEpoch: currentTask.leaseEpoch };
            }
          }
          for (const entry of pendingAudits) {
            await deps.audit.recordInTx(tx, entry);
          }
          return { ok: true as const };
        });
        if (!committed.ok) {
          logger.info("task.credentials-refused", { leaseEpoch: parsed.data.leaseEpoch, error: committed.error });
          if (committed.error === "not-found") {
            sendError(response, 404, "not-found", "no such task");
          } else {
            sendError(response, 409, "stale-lease", "the lease has moved on", { currentEpoch: committed.currentEpoch });
          }
          return true;
        }
        logger.info("task.credentials-issued", { leaseEpoch: parsed.data.leaseEpoch, repos: result.credentials.repos.length });
        // Minor 2 adds the MCP servers' headers; a runner below it sends no such header and gets minor 1's shape.
        const header = request.headers[runnerHeaders.minor];
        const minor = minorFromHeader(typeof header === "string" ? header : undefined);
        sendJson(response, 200, encodeTaskCredentialsForMinor(result.credentials, minor));
        return true;
      }
      if (pendingAudits.length > 0) {
        await deps.db.$transaction(async (tx) => {
          for (const entry of pendingAudits) {
            await deps.audit.recordInTx(tx, entry);
          }
        });
      }
      logger.info("task.credentials-refused", { leaseEpoch: parsed.data.leaseEpoch, error: result.error });
      switch (result.error) {
        case "not-found":
          sendError(response, 404, "not-found", result.message);
          return true;
        case "stale-lease":
          sendError(response, 409, "stale-lease", result.message, { currentEpoch: result.currentEpoch });
          return true;
        case "provider-not-allowed-on-personal-runners":
        case "provider-not-allowed":
        case "installation-not-linked":
          sendError(response, 403, "unauthorized", result.message);
          return true;
        case "token-mint-failed":
          sendError(response, 502, "internal", result.message);
          return true;
        case "subscription-unavailable": {
          // Minor 11 (F-018): the runner ends the start without a crash. Below it, `conflict`.
          const header = request.headers[runnerHeaders.minor];
          const minor = minorFromHeader(typeof header === "string" ? header : undefined);
          sendJson(response, 409, encodeRunnerHttpErrorForMinor({ error: { code: "subscription-unavailable", message: result.message } }, minor));
          return true;
        }
        default:
          return result satisfies never;
      }
    }
    if (which === "mcp-refresh" && request.method === "POST") {
      if (deps.oauthBroker === undefined) {
        sendError(response, 404, "not-found", "MCP OAuth refresh is not configured on this server");
        return true;
      }
      const decodedConnectorName = safeDecodeURIComponent(rawConnectorName ?? "");
      const connectorName = decodedConnectorName === null ? null : agentItemNameSchema.safeParse(decodedConnectorName);
      if (connectorName?.success !== true) {
        sendError(response, 404, "not-found", "no such connector");
        return true;
      }
      const body = await readJsonBody(request, 4 * 1024);
      const parsed = body.ok ? taskMcpRefreshRequestSchema.safeParse(body.value) : undefined;
      if (parsed?.success !== true) {
        sendError(response, 400, "bad-request", "the body is not an MCP refresh request");
        return true;
      }
      const leaseEpoch = parsed.data.leaseEpoch;
      const minorHeader = request.headers[runnerHeaders.minor];
      const minor = minorFromHeader(typeof minorHeader === "string" ? minorHeader : undefined);

      if (caller.kind === "sidecar" && leaseEpoch !== caller.claims.leaseEpoch) {
        sendError(response, 409, "stale-lease", "the task token is for another epoch", { currentEpoch: caller.claims.leaseEpoch });
        return true;
      }
      const task = await deps.db.task.findFirst({
        where: { id: taskId.data },
        select: { id: true, organizationId: true, projectId: true, leaseEpoch: true },
      });
      const runner = await deps.db.runner.findFirst({
        where: { id: caller.runnerId },
        select: { organizationId: true },
      });
      if (task === null || task.organizationId !== runner?.organizationId) {
        sendError(response, 404, "not-found", "no such task");
        return true;
      }
      const lease = await deps.db.lease.findFirst({
        where: { taskId: task.id, organizationId: task.organizationId, epoch: leaseEpoch, runnerId: caller.runnerId, state: "active" },
        select: { boxId: true, box: { select: { executor: true } } },
      });
      if (lease === null || task.leaseEpoch !== leaseEpoch) {
        sendError(response, 409, "stale-lease", "this runner holds no current lease of the task at that epoch", { currentEpoch: task.leaseEpoch });
        return true;
      }
      if (caller.kind === "runner" && lease.box.executor !== "host") {
        logger.info("task.mcp-refresh-refused", { leaseEpoch, error: "boxed-lease-needs-task-token" });
        sendError(response, 403, "unauthorized", "a docker or kubernetes box's MCP refresh goes to its sidecar's task token only");
        return true;
      }

      const organizationId = organizationIdSchema.parse(task.organizationId);
      const projectId = projectIdSchema.parse(task.projectId);
      const [latestSession, item] = await Promise.all([
        deps.db.session.findFirst({
          where: { taskId: task.id, organizationId: task.organizationId },
          orderBy: { startedAt: "desc" },
          select: { agentProfileId: true },
        }),
        deps.db.libraryItem.findFirst({
          where: { organizationId, kind: "mcp_server", name: connectorName.data, removedAt: null },
          select: {
            id: true,
            projectScope: true,
            healthState: true,
            everyProfile: true,
            projects: { select: { projectId: true } },
            profiles: { select: { profileId: true } },
            currentVersion: { select: { serverEntry: true } },
          },
        }),
      ]);
      if (item === null) {
        sendError(response, 404, "not-found", "no such connector");
        return true;
      }
      const itemId = libraryItemIdSchema.parse(item.id);
      const entry = storedServerEntrySchema.safeParse(item.currentVersion?.serverEntry);
      if (entry.success && builtinKindOfRemoteUrl(entry.data.remoteUrl) !== null) {
        logger.warn("task.mcp-refresh-refused", { itemId, projectId, leaseEpoch, reason: "builtin-connector" });
        sendJson(
          response,
          403,
          encodeRunnerHttpErrorForMinor({ error: { code: "connector-not-allowed", message: "secrets for built-in connectors never leave core" } }, minor),
        );
        return true;
      }
      const allowedProjectIds = item.projects.map((row) => projectIdSchema.parse(row.projectId));

      // ADR 0065 / F-175/c3: enforce project scoping on every refresh request before touching tokens.
      if (!connectorAllowedInProject({ projectScope: item.projectScope, projectIds: allowedProjectIds }, projectId)) {
        await deps.db.$transaction((tx) =>
          deps.audit.recordInTx(tx, {
            organizationId,
            projectId,
            actor: { kind: "runner", id: caller.runnerId },
            action: connectorAuditActions.credentialsRefused,
            entity: "library-item",
            entityId: itemId,
            data: { taskId: taskId.data, projectId, leaseEpoch, reason: "connector-not-allowed" },
          }),
        );
        logger.warn("task.mcp-refresh-refused", { itemId, projectId, leaseEpoch, reason: "connector-not-allowed" });
        sendJson(
          response,
          403,
          encodeRunnerHttpErrorForMinor({ error: { code: "connector-not-allowed", message: "this connector is not allowed on the task's project" } }, minor),
        );
        return true;
      }

      const profileId = latestSession?.agentProfileId ?? null;
      const profileAttached = profileId === null || item.everyProfile || item.profiles.some((row) => row.profileId === profileId);
      if (!profileAttached) {
        await deps.db.$transaction((tx) =>
          deps.audit.recordInTx(tx, {
            organizationId,
            projectId,
            actor: { kind: "runner", id: caller.runnerId },
            action: connectorAuditActions.credentialsRefused,
            entity: "library-item",
            entityId: itemId,
            data: { taskId: taskId.data, projectId, leaseEpoch, reason: "connector-not-attached" },
          }),
        );
        logger.warn("task.mcp-refresh-refused", { itemId, projectId, leaseEpoch, reason: "connector-not-attached" });
        sendJson(
          response,
          403,
          encodeRunnerHttpErrorForMinor(
            { error: { code: "connector-not-allowed", message: "this connector is not attached to the task's agent profile" } },
            minor,
          ),
        );
        return true;
      }

      const sourceRule = await sourceRuleOf(deps.db, organizationId);
      if (!isConnectorRunnable({ healthState: item.healthState }, sourceRule)) {
        logger.warn("task.mcp-refresh-unhealthy", { itemId, leaseEpoch, healthState: item.healthState });
        sendJson(
          response,
          503,
          encodeRunnerHttpErrorForMinor({ error: { code: "needs-reauth", message: "this connector is unavailable or requires admin review" } }, minor),
        );
        return true;
      }

      // Upstream 403 `insufficient_scope`: record union of needed scopes and return 503 `needs-reauth`.
      if (parsed.data.requiredScopes !== undefined && parsed.data.requiredScopes.length > 0) {
        await deps.oauthBroker.recordInsufficientScope({
          organizationId,
          itemId,
          requiredScopes: parsed.data.requiredScopes,
        });
        logger.info("task.mcp-refresh-scope-needed", { itemId, leaseEpoch, scopeCount: parsed.data.requiredScopes.length });
        sendJson(
          response,
          503,
          encodeRunnerHttpErrorForMinor({ error: { code: "needs-reauth", message: "this connector requires additional OAuth scopes" } }, minor),
        );
        return true;
      }

      const refreshed = await deps.oauthBroker.getValidAccessToken(organizationId, itemId, { forceRefresh: true });
      if (!refreshed.ok) {
        logger.info("task.mcp-refresh-failed", { itemId, leaseEpoch, error: refreshed.error });
        switch (refreshed.error) {
          case "needs-reauth":
            sendJson(
              response,
              503,
              encodeRunnerHttpErrorForMinor({ error: { code: "needs-reauth", message: refreshed.message } }, minor),
            );
            return true;
          case "not-found":
            sendError(response, 404, "not-found", refreshed.message);
            return true;
          case "secret-unreadable":
          case "unavailable":
            sendError(response, 502, "internal", refreshed.message);
            return true;
          default:
            return refreshed.error satisfies never;
        }
      }

      const fixedHeaders: Record<string, string> = entry.success ? { ...entry.data.fixedHeaders } : {};
      const plainHeaders = Object.keys(fixedHeaders).filter((name) => name.toLowerCase() !== "authorization");
      const headers: Record<string, string> = { ...fixedHeaders, Authorization: `Bearer ${refreshed.accessToken}` };
      const payload = taskMcpRefreshResponseSchema.parse({
        headers,
        ...(plainHeaders.length === 0 ? {} : { plainHeaders }),
        ...(refreshed.expiresAtMs === null ? {} : { expiresAt: refreshed.expiresAtMs }),
      });
      logger.info("task.mcp-refreshed", { itemId, leaseEpoch, refreshed: refreshed.refreshed });
      sendJson(response, 200, payload);
      return true;
    }

    sendError(response, 404, "not-found", "no such route");
    return true;
  };
