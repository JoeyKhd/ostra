import {
  agentImagePushRefusalSchema,
  agentImagePushResponseSchema,
  draftResponseSchema,
  environmentProposalResponseSchema,
  meetingNotesReadResponseSchema,
  meetingNotesSearchResponseSchema,
  memoryNoteResponseSchema,
  memoryProposalResponseSchema,
  memorySearchResponseSchema,
  PROTOCOL_MINOR,
  repoMemoryMapReadResponseSchema,
  repoMemoryMapSaveResponseSchema,
  runnerHeaders,
  runnerPaths,
  snapshotCredentialsResponseSchema,
  taskCredentialsResponseSchema,
  taskMcpRefreshRefusalSchema,
  taskMcpRefreshResponseSchema,
  taskSpecResponseSchema,
  taskTokenResponseSchema,
  pullCredentialResponseSchema,
  pushCredentialResponseSchema,
  registryCredentialRefusalSchema,
  reviewResponseSchema,
} from "@ostra/protocol";
import type {
  AgentImagePushRequest,
  AgentImagePushResponse,
  BlobRef,
  DraftRequestBody,
  DraftResponse,
  EnvironmentProposal,
  EnvironmentProposalResponse,
  MeetingNotesReadInput,
  MeetingNotesReadResponse,
  MeetingNotesSearchInput,
  MeetingNotesSearchResponse,
  ReviewRequestBody,
  ReviewResponse,
  LeaseEpoch,
  MemoryNoteResponse,
  MemoryProposalRequest,
  MemoryProposalResponse,
  MemorySearchRequest,
  MemorySearchResponse,
  NoteId,
  RepoMemoryMapReadResponse,
  RepoMemoryMapSaveRequest,
  RepoMemoryMapSaveResponse,
  ServiceSecrets,
  SnapshotCredentials,
  SnapshotId,
  RegistryCredential,
  TaskCredentials,
  TaskId,
  TaskMcpRefreshRefusalCode,
  TaskMcpRefreshRequest,
  TaskMcpRefreshResponse,
  TaskSpec,
  PreviewMode,
  PreviewViewId,
} from "@ostra/protocol";
import { makeAgents } from "../connection/http-carrier.ts";
import type { Agents, Carrier } from "../connection/http-carrier.ts";
import type { RunnerConnection, SessionChannel, SessionRef } from "../connection/peer.ts";
import { openPreviewConnection } from "../connection/preview-connection.ts";
import type { PreviewConnectionResult } from "../connection/preview-connection.ts";
import { postPreviewFrames } from "../connection/preview-frames.ts";
import type { PreviewFrame, PreviewFramesPost } from "../connection/preview-frames.ts";
import { createBulkClient } from "../server/bulk.ts";
import type { BulkResult, DownloadInput, Downloaded, UploadInput } from "../server/bulk.ts";
import { callJson, describeFailure, joinUrl } from "../server/http.ts";
import type { TokenSource } from "../connection/peer.ts";
import type { z } from "zod";

// How the task host talks to the server (ADR 0029, ticket 21): the same code runs a task on every
// executor, and only this link differs. On `host` it's the runner's own connection plus its HTTP
// calls with the runner's access token; in a `docker` box's sidecar it's the sidecar's own
// connection, with a token for its one task (ticket 22).

export type LinkFailure =
  /** The lease epoch is behind the task's: the task moved on (ADR 0034). */
  | { readonly kind: "stale-lease"; readonly message: string }
  | { readonly kind: "unavailable"; readonly message: string };

export type LinkResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: LinkFailure };

/**
 * Milestone 4 (ticket 20, ADR 0044): a memory call's failure. `refused` is core's answer, in its own
 * words, which the tool hands the agent; `unavailable` is a network failure, a timeout or a server
 * error. Neither carries a query or a note's text.
 */
export type MemoryCallFailure = { readonly kind: "refused"; readonly status: number; readonly message: string } | { readonly kind: "unavailable" };

export type MemoryCallResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: MemoryCallFailure };

/**
 * Milestone 4 (ticket 20): the sidecar's memory endpoints on core (`/runner/v1/tasks/:taskId/memory/*`),
 * with the link's own token: the runner's on `host`, the box's task token in a sidecar. The token
 * stays in the runner's memory; the agent's MCP bearer never reaches core.
 */
export type MemoryLink = {
  readonly search: (taskId: TaskId, request: MemorySearchRequest) => Promise<MemoryCallResult<MemorySearchResponse>>;
  readonly read: (taskId: TaskId, noteId: NoteId) => Promise<MemoryCallResult<MemoryNoteResponse>>;
  readonly propose: (taskId: TaskId, request: MemoryProposalRequest) => Promise<MemoryCallResult<MemoryProposalResponse>>;
};

/** ADR 0082 (F-186): shared living repository architecture map endpoints on core. */
export type RepoMapsLink = {
  readonly readRepoMap: (taskId: TaskId, repo: string) => Promise<MemoryCallResult<RepoMemoryMapReadResponse>>;
  readonly saveRepoMap: (taskId: TaskId, request: RepoMemoryMapSaveRequest) => Promise<MemoryCallResult<RepoMemoryMapSaveResponse>>;
};

/**
 * Milestone 6 (tickets 22 and 23, protocol minor 5): the sidecar's draft, review and environment
 * proposal endpoints on core (`/runner/v1/tasks/:taskId/{draft,review,environment-proposal}`), with
 * the link's own token, as memory's are. Core answers a refusal as a `200` with its `code`, which the
 * tool hands the agent in the protocol's words; a failure is a network failure, a timeout or another
 * status. Nothing of a body is ever logged.
 */
export type TeamLink = {
  readonly draft: (taskId: TaskId, body: DraftRequestBody) => Promise<MemoryCallResult<DraftResponse>>;
  readonly review: (taskId: TaskId, body: ReviewRequestBody) => Promise<MemoryCallResult<ReviewResponse>>;
  readonly environmentProposal: (taskId: TaskId, body: EnvironmentProposal) => Promise<MemoryCallResult<EnvironmentProposalResponse>>;
};

/**
 * Milestone 17 (F-182/c4, protocol minor 13, ADR 0080): the sidecar's project-scoped meeting notes
 * endpoints on core (`/runner/v1/tasks/:taskId/meetings/{search,read}`), authenticated with the
 * link's own token. No Google credentials ever leave core; queries and note text are never logged.
 */
export type MeetingsLink = {
  readonly search: (taskId: TaskId, request: MeetingNotesSearchInput) => Promise<MemoryCallResult<MeetingNotesSearchResponse>>;
  readonly read: (taskId: TaskId, request: MeetingNotesReadInput) => Promise<MemoryCallResult<MeetingNotesReadResponse>>;
};

/**
 * Minor 12 (milestone 16, F-174, ADR 0079): core's answer to `POST /runner/v1/tasks/:taskId/mcp/:name/refresh`.
 * Never logged; never carries a refresh token or client secret.
 */
export type McpRefreshResult =
  | { readonly ok: true; readonly value: TaskMcpRefreshResponse }
  | { readonly ok: false; readonly code: TaskMcpRefreshRefusalCode | "unavailable" };

export type ServerLink = {
  readonly fetchSpec: (taskId: TaskId, leaseEpoch: LeaseEpoch) => Promise<LinkResult<TaskSpec>>;
  /** The task's credentials, after the server checks the lease. Held in memory only. */
  readonly fetchCredentials: (taskId: TaskId, leaseEpoch: LeaseEpoch) => Promise<LinkResult<TaskCredentials>>;
  readonly openSession: (ref: SessionRef) => Promise<SessionChannel>;
  readonly statusChanged: () => void;
  /** Minor 1, the bulk path (ADR 0043): a blob of the task up, in resumable chunks with its digest. */
  readonly uploadBlob: (input: UploadInput) => Promise<BulkResult<BlobRef>>;
  /** Minor 1, the bulk path: a blob of the task down. The caller checks its digest. */
  readonly downloadBlob: (input: DownloadInput) => Promise<BulkResult<Downloaded>>;
  /** Minor 3 (milestone 4): the memory tools' calls, on behalf of the task. */
  readonly memory: MemoryLink;
  /** ADR 0082 (F-186): living shared repository architecture map endpoints, on behalf of the task. */
  readonly memoryRepoMaps?: RepoMapsLink;
  /** Minor 5 (milestone 6): `submit_draft`, `submit_review` and `propose_environment`'s calls, on behalf of the task. */
  readonly team: TeamLink;
  /** Minor 13 (milestone 17): `meeting_notes_search` and `meeting_notes_read`'s calls, on behalf of the task. */
  readonly meetings?: MeetingsLink;
  /**
   * Minor 12 (milestone 16, F-174, ADR 0079): asks core for fresh access-token headers for one
   * proxied MCP server (`POST /runner/v1/tasks/:taskId/mcp/:name/refresh`), or reports an upstream
   * `403 insufficient_scope` challenge via `requiredScopes`. Refresh tokens never leave core.
   */
  readonly refreshMcp: (taskId: TaskId, name: string, request: TaskMcpRefreshRequest) => Promise<McpRefreshResult>;
  /**
   * Minor 7 (tickets 22 and 18, ADR 0068): a view's preview connection to core in its mode, with
   * the link's own token (the runner's on `host`, the box's task token in a sidecar) and the lease epoch.
   */
  readonly openPreview: (viewId: PreviewViewId, leaseEpoch: LeaseEpoch, mode: PreviewMode) => Promise<PreviewConnectionResult>;
  /** Minor 7 (ticket 18, Q306): a browser view's frames over the HTTP carrier, with the link's token and the lease epoch. */
  readonly postPreviewFrames: (viewId: PreviewViewId, leaseEpoch: LeaseEpoch, frames: readonly PreviewFrame[]) => Promise<PreviewFramesPost>;
  /** The carrier the link's connection reaches core on now: a browser view's frames are posted on HTTP. */
  readonly previewCarrier: () => Carrier;
  /**
   * The link's own token (the runner's on `host`, the box's task token in a sidecar), for the
   * environment check alone: the agent's launch must not hold it (security review 2026-12-09, F7).
   * Never logged and never sent anywhere. `null` when there's none to hand.
   */
  readonly ownToken?: () => Promise<string | null>;
};

/** How long a memory call may take before the tool says memory is unavailable. */
const MEMORY_TIMEOUT_MS = 15_000;

const memoryFailureOf = (failure: Parameters<typeof describeFailure>[0]): MemoryCallFailure => {
  if (failure.kind === "refused" && failure.status >= 400 && failure.status < 500) {
    const message =
      failure.error?.message ??
      (failure.status === 404 ? "There's no approved memory note with that ID." : `Memory refused the call (status ${String(failure.status)}).`);
    return { kind: "refused", status: failure.status, message: message.slice(0, 500) };
  }
  return { kind: "unavailable" };
};

const failureOf = (failure: Parameters<typeof describeFailure>[0]): LinkFailure =>
  failure.kind === "refused" && failure.status === 409
    ? { kind: "stale-lease", message: "the server says the lease epoch is stale" }
    : { kind: "unavailable", message: describeFailure(failure) };

/**
 * The task token a `docker` or `kubernetes` box's sidecar connects with (ADR 0034, Q129), asked with
 * the runner's own access token. Never logged.
 */
export const fetchTaskToken =
  (input: { readonly serverUrl: string; readonly tokens: TokenSource }) =>
  async (taskId: TaskId, leaseEpoch: LeaseEpoch): Promise<LinkResult<string>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable", message: token.message } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.taskToken(taskId)),
      method: "POST",
      schema: taskTokenResponseSchema,
      body: { leaseEpoch },
      bearer: token.token,
      timeoutMs: 30_000,
    });
    return result.ok ? { ok: true, value: result.value.taskToken } : { ok: false, failure: failureOf(result.failure) };
  };

/** Core's `409` code on a registry credential request, when its body says one. */
const registryRefusalOf = (failure: Parameters<typeof describeFailure>[0]): string | null => {
  if (failure.kind !== "refused" || failure.status !== 409) {
    return null;
  }
  const parsed = registryCredentialRefusalSchema.safeParse(failure.body);
  return parsed.success ? parsed.data.error.code : null;
};

/**
 * Milestone 5 (F-120, ADR 0060): the pull credential for the lease's registry image, asked with the
 * runner's own access token. `null` when core has none to give (`no-image`: the registry is pulled
 * with the cluster's own identity, `node` auth). The runner hands it to its engine's pull or the
 * box's pull secret, and keeps it nowhere. Never logged.
 */
export const fetchPullCredential =
  (input: { readonly serverUrl: string; readonly tokens: TokenSource }) =>
  async (taskId: TaskId, leaseEpoch: LeaseEpoch): Promise<LinkResult<RegistryCredential | null>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable", message: token.message } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.taskPullCredential(taskId)),
      method: "POST",
      schema: pullCredentialResponseSchema,
      body: { leaseEpoch },
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: 30_000,
    });
    if (result.ok) {
      return { ok: true, value: result.value };
    }
    return registryRefusalOf(result.failure) === "no-image" ? { ok: true, value: null } : { ok: false, failure: failureOf(result.failure) };
  };

/**
 * Milestone 5 (F-120): the push credential for a snapshot build this runner was given, while it's
 * building. A `409` (`not-the-builder`) means core took the build back. Never logged.
 */
export const fetchPushCredential =
  (input: { readonly serverUrl: string; readonly tokens: TokenSource }) =>
  async (snapshotId: SnapshotId): Promise<LinkResult<RegistryCredential>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable", message: token.message } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.snapshotPushCredential(snapshotId)),
      method: "POST",
      schema: pushCredentialResponseSchema,
      body: {},
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: 30_000,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: failureOf(result.failure) };
  };

/** Milestone 12 (F-018): core's answer on a `kubernetes` runner's agent image, or why it gave none. */
export type AgentImageTarget =
  | { readonly ok: true; readonly value: AgentImagePushResponse }
  | { readonly ok: false; readonly refusal: "no-registry" | "not-a-builder" | "unavailable"; readonly message: string };

/**
 * Milestone 12 (F-018, ADR 0062): where a `kubernetes` runner's agent image goes in the
 * organization's registry, and either its digest there already or a push credential for this one
 * build. A `409` says why core gave none (`no-registry`, `not-a-builder`). Never logged.
 */
export const fetchAgentImagePush =
  (input: { readonly serverUrl: string; readonly tokens: TokenSource }) =>
  async (request: AgentImagePushRequest): Promise<AgentImageTarget> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, refusal: "unavailable", message: token.message };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.agentImagePush),
      method: "POST",
      schema: agentImagePushResponseSchema,
      body: request,
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: 30_000,
    });
    if (result.ok) {
      return { ok: true, value: result.value };
    }
    const refused = result.failure.kind === "refused" && result.failure.status === 409 ? agentImagePushRefusalSchema.safeParse(result.failure.body) : null;
    return refused?.success === true
      ? { ok: false, refusal: refused.data.error.code, message: refused.data.error.message }
      : { ok: false, refusal: "unavailable", message: describeFailure(result.failure) };
  };

/**
 * Milestone 3 (F-094): a `docker` box's services' secret variables, which the pool runner sets on
 * each service's container. A boxed lease's credentials go to its task token only (Q129), so the
 * pool runner asks with the task token it fetched for the box's sidecar, before the sidecar starts,
 * and keeps the services' part alone: the rest of the answer is dropped at once. Never logged.
 */
export const fetchServiceSecrets =
  (input: { readonly serverUrl: string }) =>
  async (taskId: TaskId, leaseEpoch: LeaseEpoch, taskToken: string): Promise<LinkResult<readonly ServiceSecrets[]>> => {
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.taskCredentials(taskId)),
      method: "POST",
      schema: taskCredentialsResponseSchema,
      body: { taskId, leaseEpoch },
      bearer: taskToken,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: 30_000,
    });
    return result.ok ? { ok: true, value: result.value.services ?? [] } : { ok: false, failure: failureOf(result.failure) };
  };

/**
 * Milestone 3 (F-051): a snapshot build's credentials, a git token per repo and the setup secrets,
 * answered only to the runner the build went to while it builds. Held in memory for the build only.
 */
export const fetchSnapshotCredentials =
  (input: { readonly serverUrl: string; readonly tokens: TokenSource }) =>
  async (snapshotId: SnapshotId): Promise<LinkResult<SnapshotCredentials>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable", message: token.message } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, runnerPaths.snapshotCredentials(snapshotId)),
      method: "POST",
      schema: snapshotCredentialsResponseSchema,
      body: { snapshotId },
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: 30_000,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: failureOf(result.failure) };
  };

/** The runner's own link: its connection for events, and HTTP with its access token for the rest. */
export const runnerServerLink = (input: {
  readonly serverUrl: string;
  readonly tokens: TokenSource;
  readonly connection: Pick<RunnerConnection, "openSession" | "statusChanged"> & {
    /** The connection's carrier now (`report().carrier`); the WebSocket while it says none. */
    readonly carrier?: () => Carrier | null;
  };
}): ServerLink => {
  const bearer = async (): Promise<{ readonly ok: true; readonly token: string } | { readonly ok: false; readonly failure: LinkFailure }> => {
    const token = await input.tokens.get();
    return token.ok ? { ok: true, token: token.token } : { ok: false, failure: { kind: "unavailable", message: token.message } };
  };
  /** The preview connections' agent, through the environment's proxy as the session's WebSocket: made at the first view. */
  let previewAgents: Agents | undefined;
  const bulk = createBulkClient({
    serverUrl: input.serverUrl,
    bearer: async () => {
      const token = await input.tokens.get();
      return token.ok ? { ok: true, token: token.token } : { ok: false, message: token.message };
    },
  });
  return {
    fetchSpec: async (taskId, leaseEpoch) => {
      const token = await bearer();
      if (!token.ok) {
        return token;
      }
      const result = await callJson({
        url: `${joinUrl(input.serverUrl, runnerPaths.taskSpec(taskId))}?leaseEpoch=${String(leaseEpoch)}`,
        method: "GET",
        schema: taskSpecResponseSchema,
        bearer: token.token,
        // The spec in this build's shape. A minor-0 server ignores the header and sends minor 0's,
        // which this minor's schema reads, since every minor-1 field is optional.
        headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
        timeoutMs: 30_000,
      });
      return result.ok ? { ok: true, value: result.value } : { ok: false, failure: failureOf(result.failure) };
    },
    fetchCredentials: async (taskId, leaseEpoch) => {
      const token = await bearer();
      if (!token.ok) {
        return token;
      }
      const result = await callJson({
        url: joinUrl(input.serverUrl, runnerPaths.taskCredentials(taskId)),
        method: "POST",
        schema: taskCredentialsResponseSchema,
        body: { taskId, leaseEpoch },
        bearer: token.token,
        // Minor 2: the credentials in this build's shape, with the MCP servers' headers. A server
        // below minor 2 ignores the header and answers minor 1's, which this schema reads.
        headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
        timeoutMs: 30_000,
      });
      return result.ok ? { ok: true, value: result.value } : { ok: false, failure: failureOf(result.failure) };
    },
    openSession: (ref) => input.connection.openSession(ref),
    memory: memoryLink({ serverUrl: input.serverUrl, tokens: input.tokens }),
    memoryRepoMaps: repoMapsLink({ serverUrl: input.serverUrl, tokens: input.tokens }),
    team: teamLink({ serverUrl: input.serverUrl, tokens: input.tokens }),
    meetings: meetingsLink({ serverUrl: input.serverUrl, tokens: input.tokens }),
    refreshMcp: async (taskId, name, request) => {
      const token = await bearer();
      if (!token.ok) {
        return { ok: false, code: "unavailable" };
      }
      const result = await callJson({
        url: joinUrl(input.serverUrl, runnerPaths.taskMcpRefresh(taskId, name)),
        method: "POST",
        schema: taskMcpRefreshResponseSchema,
        body: request,
        bearer: token.token,
        headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
        timeoutMs: 30_000,
      });
      if (result.ok) {
        return { ok: true, value: result.value };
      }
      if (result.failure.kind === "refused") {
        const parsed = taskMcpRefreshRefusalSchema.safeParse(result.failure.body);
        if (parsed.success) {
          return { ok: false, code: parsed.data.error.code };
        }
      }
      return { ok: false, code: "unavailable" };
    },
    uploadBlob: (upload) => bulk.upload(upload),
    downloadBlob: (download) => bulk.download(download),
    ownToken: async () => {
      const token = await input.tokens.get();
      return token.ok ? token.token : null;
    },
    statusChanged: () => {
      input.connection.statusChanged();
    },
    openPreview: async (viewId, leaseEpoch, mode) => {
      const token = await input.tokens.get();
      if (!token.ok) {
        return { ok: false, failure: { kind: "unreachable", detail: `no token (${token.reason})` } };
      }
      previewAgents ??= makeAgents(input.serverUrl);
      return openPreviewConnection({ serverUrl: input.serverUrl, token: token.token, viewId, leaseEpoch, mode, agent: previewAgents.websocket });
    },
    postPreviewFrames: async (viewId, leaseEpoch, frames) => {
      const token = await input.tokens.get();
      if (!token.ok) {
        return { kind: "unreachable", detail: `no token (${token.reason})` };
      }
      previewAgents ??= makeAgents(input.serverUrl);
      return postPreviewFrames({ serverUrl: input.serverUrl, token: token.token, viewId, leaseEpoch, frames, agent: previewAgents.http });
    },
    previewCarrier: () => input.connection.carrier?.() ?? "websocket",
  };
};

/** The memory endpoints with the link's token (minor 3). Never logs: a query and a note's text stay out. */
export const memoryLink = (input: { readonly serverUrl: string; readonly tokens: TokenSource }): MemoryLink => {
  const call = async <Schema extends z.ZodType>(
    url: string,
    schema: Schema,
    body?: unknown,
  ): Promise<MemoryCallResult<z.infer<Schema>>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable" } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, url),
      method: body === undefined ? "GET" : "POST",
      schema,
      ...(body === undefined ? {} : { body }),
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: MEMORY_TIMEOUT_MS,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: memoryFailureOf(result.failure) };
  };
  return {
    search: (taskId, request) => call(runnerPaths.taskMemorySearch(taskId), memorySearchResponseSchema, request),
    read: (taskId, noteId) => call(runnerPaths.taskMemoryNote(taskId, noteId), memoryNoteResponseSchema),
    propose: (taskId, request) => call(runnerPaths.taskMemoryProposals(taskId), memoryProposalResponseSchema, request),
  };
};

/** Shared living repository architecture map endpoints with the link's token (ADR 0082, F-186). */
export const repoMapsLink = (input: { readonly serverUrl: string; readonly tokens: TokenSource }): RepoMapsLink => {
  const call = async <Schema extends z.ZodType>(
    url: string,
    schema: Schema,
    body?: unknown,
  ): Promise<MemoryCallResult<z.infer<Schema>>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable" } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, url),
      method: body === undefined ? "GET" : "POST",
      schema,
      ...(body === undefined ? {} : { body }),
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: MEMORY_TIMEOUT_MS,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: memoryFailureOf(result.failure) };
  };
  return {
    readRepoMap: (taskId, repo) =>
      call(`${runnerPaths.taskMemoryRepoMaps(taskId)}?repo=${encodeURIComponent(repo)}`, repoMemoryMapReadResponseSchema),
    saveRepoMap: (taskId, request) =>
      call(runnerPaths.taskMemoryRepoMaps(taskId), repoMemoryMapSaveResponseSchema, request),
  };
};

/** How long a draft, review or proposal call may take before the tool says core is unreachable. */
const TEAM_TIMEOUT_MS = 30_000;

/** A team tool's failure: core's own words for a 4xx, else unavailable. */
const teamFailureOf = (failure: Parameters<typeof describeFailure>[0]): MemoryCallFailure =>
  failure.kind === "refused" && failure.status >= 400 && failure.status < 500
    ? { kind: "refused", status: failure.status, message: (failure.error?.message ?? `ostra refused the call (status ${String(failure.status)}).`).slice(0, 500) }
    : { kind: "unavailable" };

/** The milestone 6 tools' endpoints with the link's token (minor 5). Never logs: a draft's, a finding's and a proposal's text stay out. */
export const teamLink = (input: { readonly serverUrl: string; readonly tokens: TokenSource }): TeamLink => {
  const post = async <Schema extends z.ZodType>(url: string, schema: Schema, body: unknown): Promise<MemoryCallResult<z.infer<Schema>>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable" } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, url),
      method: "POST",
      schema,
      body,
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: TEAM_TIMEOUT_MS,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: teamFailureOf(result.failure) };
  };
  return {
    draft: (taskId, body) => post(runnerPaths.taskDraft(taskId), draftResponseSchema, body),
    review: (taskId, body) => post(runnerPaths.taskReview(taskId), reviewResponseSchema, body),
    environmentProposal: (taskId, body) => post(runnerPaths.taskEnvironmentProposal(taskId), environmentProposalResponseSchema, body),
  };
};

/** The milestone 17 meeting notes endpoints with the link's token (minor 13). Never logs queries or note text. */
export const meetingsLink = (input: { readonly serverUrl: string; readonly tokens: TokenSource }): MeetingsLink => {
  const post = async <Schema extends z.ZodType>(url: string, schema: Schema, body: unknown): Promise<MemoryCallResult<z.infer<Schema>>> => {
    const token = await input.tokens.get();
    if (!token.ok) {
      return { ok: false, failure: { kind: "unavailable" } };
    }
    const result = await callJson({
      url: joinUrl(input.serverUrl, url),
      method: "POST",
      schema,
      body,
      bearer: token.token,
      headers: { [runnerHeaders.minor]: String(PROTOCOL_MINOR) },
      timeoutMs: MEMORY_TIMEOUT_MS,
    });
    return result.ok ? { ok: true, value: result.value } : { ok: false, failure: teamFailureOf(result.failure) };
  };
  return {
    search: (taskId, request) => post(runnerPaths.taskMeetingsSearch(taskId), meetingNotesSearchResponseSchema, request),
    read: (taskId, request) => post(runnerPaths.taskMeetingsRead(taskId), meetingNotesReadResponseSchema, request),
  };
};
