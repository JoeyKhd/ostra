import { secretRefSchema } from "@ostra/adapter-sdk";
import { apiFormatFromDb, authSchemeFromDb } from "@ostra/db";
import type { Tx } from "@ostra/db";
import {
  agentProfileIdSchema,
  HTTP_HEADER_VALUE,
  organizationIdSchema,
  projectIdSchema,
  repoFullNameSchema,
  repoIdSchema,
  runnerIdSchema,
  runnerPaths,
  taskCredentialsRequestSchema,
  taskCredentialsSchema,
} from "@ostra/protocol";
import type {
  ClaudeSubscriptionId,
  LeaseEpoch,
  LibraryItemId,
  MemberId,
  ModelEndpointCredentials,
  OrganizationId,
  ProjectId,
  RepoSecret,
  RunnerId,
  ServiceSecrets,
  TaskCredentials,
  TaskId,
} from "@ostra/protocol";
import type { z } from "zod";

import { connectorAuditActions } from "../audit/actions.ts";
import { isLoopbackOrigin } from "../connectors/mcp-oauth.ts";
import { connectorAllowedInProject } from "../connectors/scoping.ts";
import { subscriptionModelInTx } from "../claude/credentials.ts";
import { serviceVariablesFromDb } from "../environment/services.ts";
import type { Ports } from "../ports.ts";
import { providerAuditActions } from "../providers/provider-lists.ts";
import { sessionRowAllowedInTx } from "../providers/session-model.ts";
import { profileLibraryOf } from "../library/profile-library.ts";
import { serverRequestOf } from "../library/server-request.ts";
import { storedMcpServersSchema } from "./task-profile.ts";
import { INSTALLATION_NOT_LINKED, installationStateSelect, installationUsable } from "../code-host/installations.ts";

// ADR 0030, ADR 0034: `POST /runner/v1/tasks/:taskId/credentials`. Only for the runner that holds the
// task's active lease, at its current epoch, before the grace ends: then the model endpoint and its
// token from the secret store, a one-repo git token per repo from the code host, the environment's
// secrets per repo, and the task's MCP token. Each issue is an audit entry. Never logged. Written by
// ticket 26. Milestone 3 (ticket 16): each HTTP MCP server of the session's profile, its URL and its
// headers read from the secret store, for the sidecar's MCP proxy only (ADR 0030, ADR 0049): the
// spec names a proxy path, and the agent never holds a header.

export const issueTaskCredentialsInputSchema = taskCredentialsRequestSchema.extend({ runnerId: runnerIdSchema });
export type IssueTaskCredentialsInput = z.infer<typeof issueTaskCredentialsInputSchema>;

/** Not a `UseCaseResult`: the stale-lease failure carries the task's current epoch. */
export type IssueTaskCredentialsResult =
  | { readonly ok: true; readonly credentials: TaskCredentials }
  | { readonly ok: false; readonly error: "not-found"; readonly message: string }
  | { readonly ok: false; readonly error: "stale-lease"; readonly message: string; readonly currentEpoch: LeaseEpoch }
  | { readonly ok: false; readonly error: "provider-not-allowed-on-personal-runners" | "token-mint-failed"; readonly message: string }
  /** Milestone 4 (F-135): the session's provider is no longer on its project's list; an audit entry records the refusal. */
  | { readonly ok: false; readonly error: "provider-not-allowed"; readonly message: string }
  /** Milestone 4 (F-136): a repo's GitHub installation was unlinked or removed; nothing was minted. */
  | { readonly ok: false; readonly error: "installation-not-linked"; readonly message: string }
  /** Milestone 12 (F-018): none of the payer's Claude subscriptions can pay this session now; the runner ends the start. */
  | { readonly ok: false; readonly error: "subscription-unavailable"; readonly message: string };

/** Built-in core MCP sentinel URLs (`google-docs`, `notion-rest`, ADR 0079). */
const BUILTIN_MCP_SENTINEL_URLS = new Set([
  "https://builtin.ostra.internal/google-docs",
  "https://builtin.ostra.internal/notion-rest",
]);

/** Milestone 16 (F-174, F-175, F-176, F-177, ADR 0079): connector credential hooks provided by core. */
export type TaskConnectorCredentialsPort = {
  /** Base URL where the sidecar reaches core's built-in MCP endpoints (e.g. `http://127.0.0.1:8787`). */
  readonly builtinBaseUrl: string;
  /** Proactively reads or refreshes an OAuth access token under core's distributed lock. */
  readonly getValidAccessToken: (
    organizationId: OrganizationId,
    itemId: LibraryItemId,
  ) => Promise<
    | { readonly ok: true; readonly accessToken: string; readonly expiresAtMs: number | null }
    | { readonly ok: false; readonly error: "not-found" | "needs-reauth" | "secret-unreadable" | "unavailable" }
  >;
};

export type IssueTaskCredentialsDeps = Pick<Ports, "audit" | "clock" | "adapters"> & {
  readonly tx: Tx;
  /** The token the runner sends with this task's MCP calls: core signs it, for this task and epoch. */
  readonly mcpToken: (taskId: TaskId, leaseEpoch: LeaseEpoch) => string;
  /** Milestone 16: resolves OAuth access tokens and core built-in MCP endpoint URLs. */
  readonly connectors?: TaskConnectorCredentialsPort;
};

export type IssueTaskCredentials = (
  deps: IssueTaskCredentialsDeps,
  input: IssueTaskCredentialsInput,
) => Promise<IssueTaskCredentialsResult>;

/** The model endpoint a session gets, with the subscription it names when one pays. */
type ModelIssue =
  | { readonly ok: true; readonly model: ModelEndpointCredentials; readonly subscriptionId?: ClaudeSubscriptionId; readonly payer?: MemberId }
  | Extract<IssueTaskCredentialsResult, { readonly ok: false }>;

/**
 * A key-paid session's model endpoint (milestone 4, F-135, ADR 0065): the provider is the
 * session's recorded row, never the profile's, and it must be on the project's list now, checked
 * before the token is read; a personal runner gets it only where an admin allowed it.
 */
const providerModelInTx = async (
  deps: IssueTaskCredentialsDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly session: { readonly id: string; readonly providerId: string | null; readonly modelId: string | null };
    readonly runnerId: RunnerId;
    readonly leaseRunnerId: string;
    readonly leaseEpoch: LeaseEpoch;
    readonly taskId: TaskId;
  },
): Promise<ModelIssue> => {
  const { tx } = deps;
  const { organizationId, projectId, session } = input;
  const failed = (message: string) => ({ ok: false, error: "token-mint-failed", message }) as const;
  const sessionProviderId = session.providerId;
  const sessionModelId = session.modelId;
  if (sessionProviderId === null || sessionModelId === null) {
    return failed("the session has no model provider");
  }
  if (!(await sessionRowAllowedInTx(tx, { organizationId, projectId, providerId: sessionProviderId, modelId: sessionModelId }))) {
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId,
      actor: { kind: "runner", id: input.runnerId },
      action: providerAuditActions.credentialsRefused,
      entity: "task",
      entityId: input.taskId,
      data: { leaseEpoch: input.leaseEpoch, sessionId: session.id, providerId: sessionProviderId, reason: "provider-not-allowed" },
    });
    return { ok: false, error: "provider-not-allowed", message: "the session's model provider isn't on its project's list" };
  }
  const provider = await tx.modelProvider.findFirst({ where: { id: sessionProviderId, organizationId } });
  if (provider === null) {
    return failed("the session has no model provider");
  }
  const runner = await tx.runner.findUniqueOrThrow({ where: { id: input.leaseRunnerId }, select: { kind: true } });
  if (runner.kind === "personal" && !provider.allowOnPersonalRunners) {
    return {
      ok: false,
      error: "provider-not-allowed-on-personal-runners",
      message: "this model provider's token never goes to a personal runner unless an admin allows it",
    };
  }
  const token = await deps.adapters.secretStore.get(organizationId, secretRefSchema.parse(provider.tokenSecretRef));
  if (!token.ok) {
    return failed("the provider's token couldn't be read from the secret store");
  }
  return { ok: true, model: { baseUrl: provider.baseUrl, apiFormat: apiFormatFromDb[provider.apiFormat], authScheme: authSchemeFromDb[provider.authScheme], token: token.value } };
};

/** The git token's permissions: push the task's branch and its hidden ref, read the repo (ADR 0030). */
const GIT_PERMISSIONS = { contents: "write", metadata: "read" } as const;
/**
 * A refine or review task only fetches (ADR 0031, F-099, F-100): its token can't write either, so
 * a push fails at the code host too, not only at the git proxy, and on `host`, where the agent runs
 * as the runner's account, it holds nothing that writes.
 */
const READ_ONLY_GIT_PERMISSIONS = { contents: "read", metadata: "read" } as const;

export const issueTaskCredentials: IssueTaskCredentials = async (deps, input) => {
  const { tx } = deps;
  const notFound = { ok: false, error: "not-found", message: "no such task for this runner" } as const;
  // Only the runner that held a lease of the task hears anything about it.
  const held = await tx.lease.findFirst({ where: { taskId: input.taskId, runnerId: input.runnerId }, orderBy: { epoch: "desc" } });
  if (held === null) {
    return notFound;
  }
  const task = await tx.task.findFirst({ where: { id: input.taskId, organizationId: held.organizationId } });
  if (task === null) {
    return notFound;
  }
  const lease = await tx.lease.findFirst({
    where: { taskId: task.id, runnerId: input.runnerId, epoch: input.leaseEpoch, state: "active" },
  });
  if (lease === null || task.leaseEpoch !== input.leaseEpoch) {
    return { ok: false, error: "stale-lease", message: "the lease has moved on", currentEpoch: task.leaseEpoch };
  }
  const organizationId: OrganizationId = organizationIdSchema.parse(task.organizationId);
  const { secretStore, codeHost } = deps.adapters;
  const failed = (message: string) => ({ ok: false, error: "token-mint-failed", message }) as const;

  const session = await tx.session.findFirst({ where: { taskId: task.id, boxId: lease.boxId }, orderBy: { startedAt: "desc" } });
  const profile =
    session?.agentProfileId === null || session === null
      ? null
      : await tx.agentProfile.findFirst({ where: { id: session.agentProfileId, organizationId } });
  if (session === null) {
    return failed("the session has no model provider");
  }
  const projectId = projectIdSchema.parse(task.projectId);
  // Milestone 12 (F-018/c8, ADR 0062): a session its member's Claude subscriptions pay for gets the
  // token of the one in use, and only it; a provider's rules (its list, the personal-runner switch)
  // are a key's.
  const issued =
    session.paidByMemberId === null
      ? await providerModelInTx(deps, { organizationId, projectId, session, runnerId: input.runnerId, leaseRunnerId: lease.runnerId, leaseEpoch: input.leaseEpoch, taskId: input.taskId })
      : await subscriptionModelInTx(tx, secretStore, {
          organizationId,
          projectId,
          creatorMemberId: task.creatorMemberId,
          session: { paidByMemberId: session.paidByMemberId, claudeSubscriptionId: session.claudeSubscriptionId },
          now: deps.clock.now(),
        });
  if (!issued.ok) {
    return issued;
  }

  const taskRepos = await tx.taskRepo.findMany({
    where: { taskId: task.id },
    include: { repo: { include: { connection: true, ...installationStateSelect } } },
    orderBy: { createdAt: "asc" },
  });
  // Milestone 4 (F-136, ADR 0065): no token through an installation that isn't linked, for any repo.
  if (taskRepos.some(({ repo }) => !installationUsable(repo.installation))) {
    return { ok: false, error: "installation-not-linked", message: INSTALLATION_NOT_LINKED };
  }
  const repos: { repoId: ReturnType<typeof repoIdSchema.parse>; gitToken: string; expiresAt: number }[] = [];
  for (const taskRepo of taskRepos) {
    const { repo } = taskRepo;
    if (repo.connection.privateKeySecretRef === null) {
      return failed("the repo's App has no private key");
    }
    const privateKey = await secretStore.get(organizationId, secretRefSchema.parse(repo.connection.privateKeySecretRef));
    if (!privateKey.ok) {
      return failed("the App's private key couldn't be read from the secret store");
    }
    // Narrowed to this one repo and these permissions: a token can't reach another repo (ADR 0030).
    const minted = await codeHost.mintRepoToken(
      { app: { appId: repo.connection.appId, privateKey: privateKey.value }, installationId: repo.installationId, repo: repoFullNameSchema.parse(repo.fullName) },
      task.kind === "code" ? GIT_PERMISSIONS : READ_ONLY_GIT_PERMISSIONS,
    );
    if (!minted.ok) {
      return failed(`the code host refused a token for a repo (${minted.error.code})`);
    }
    repos.push({ repoId: repoIdSchema.parse(repo.id), gitToken: minted.value.token, expiresAt: minted.value.expiresAt });
  }

  const entries = await tx.environmentEntry.findMany({ where: { projectId: task.projectId, kind: "secret", repoId: { in: taskRepos.map((row) => row.repoId) } } });
  const secrets: { repoId: ReturnType<typeof repoIdSchema.parse>; entries: RepoSecret[] }[] = taskRepos.map((row) => ({ repoId: repoIdSchema.parse(row.repoId), entries: [] }));
  for (const entry of entries) {
    if (entry.secretRef === null) {
      continue;
    }
    const value = await secretStore.get(organizationId, secretRefSchema.parse(entry.secretRef));
    if (!value.ok) {
      return failed("an environment secret couldn't be read from the secret store");
    }
    const target = secrets.find((group) => group.repoId === entry.repoId);
    if (entry.path !== null) {
      target?.entries.push({ kind: "file", path: entry.path, content: value.value, availableDuringSetup: entry.availableDuringSetup });
    } else if (entry.name !== null) {
      target?.entries.push({ kind: "variable", name: entry.name, value: value.value, availableDuringSetup: entry.availableDuringSetup });
    }
  }

  // Milestone 3 (F-094, ticket 27): each service's secret variables, for its container only. Only
  // a lease on a runner that can start services ever has any (the dispatch's rule), and the spec
  // never holds them.
  const services: ServiceSecrets[] = [];
  const serviceRows = await tx.service.findMany({ where: { projectId: task.projectId, organizationId }, orderBy: { name: "asc" } });
  for (const service of serviceRows) {
    const variables: { name: string; value: string }[] = [];
    for (const variable of serviceVariablesFromDb(service.variables)) {
      if (variable.kind !== "secret") {
        continue;
      }
      const value = await secretStore.get(organizationId, secretRefSchema.parse(variable.secretRef));
      if (!value.ok) {
        return failed("a service's secret couldn't be read from the secret store");
      }
      variables.push({ name: variable.name, value: value.value });
    }
    if (variables.length > 0) {
      services.push({ name: service.name, variables });
    }
  }

  const mcpTokenValue = deps.mcpToken(input.taskId, input.leaseEpoch);
  // The profile's HTTP MCP servers, for the sidecar alone. A column that doesn't parse gives none:
  // the spec's builder refuses such a profile, so the agent never sees a server without its headers.
  const stored = storedMcpServersSchema.safeParse(profile?.mcpServers ?? []);
  const mcpServers: {
    name: string;
    url: string;
    headers: Record<string, string>;
    plainHeaders?: string[];
    refreshable?: boolean;
    expiresAt?: number;
  }[] = [];
  for (const server of stored.success ? stored.data : []) {
    if (server.transport !== "http") {
      continue;
    }
    const headers: Record<string, string> = {};
    for (const [header, ref] of Object.entries(server.headerSecretRefs)) {
      const secretRef = secretRefSchema.safeParse(ref);
      const value = secretRef.success ? await secretStore.get(organizationId, secretRef.data) : null;
      if (value?.ok !== true) {
        return failed("an MCP server's header couldn't be read from the secret store");
      }
      // A value saved before the editor refused control characters may end in a newline: trimmed here,
      // and one that still can't be sent fails the credentials, not the runner.
      const trimmed = value.value.trim();
      if (!HTTP_HEADER_VALUE.test(trimmed)) {
        return failed("an MCP server's header holds a character a header can't");
      }
      headers[header] = trimmed;
    }
    mcpServers.push({ name: server.name, url: server.url, headers });
  }
  // Milestone 8 (F-145, ADR 0069, ticket 28) & Milestone 16 (F-174, F-175, F-176, F-177, F-179, ADR 0065 & 0079):
  // the profile's library servers filtered for this task's project (`connectorAllowedInProject`) and
  // connector health (`needs_reauth` / `disconnected` / `listed`-held `tools_changed` omitted non-blockingly).
  if (profile !== null) {
    const library = await profileLibraryOf(tx, {
      organizationId,
      profileId: agentProfileIdSchema.parse(profile.id),
      projectId,
      mode: task.kind === "refine" ? "refine" : task.kind === "review" ? "review" : "work",
    });
    for (const server of library.servers) {
      // Defense-in-depth ADR 0065 re-verification before issuing any connector credentials.
      if (!connectorAllowedInProject(server, projectId)) {
        await deps.audit.recordInTx(tx, {
          organizationId,
          projectId,
          actor: { kind: "runner", id: input.runnerId },
          action: connectorAuditActions.credentialsRefused,
          entity: "library-item",
          entityId: server.itemId,
          data: { taskId: input.taskId, projectId, leaseEpoch: input.leaseEpoch, reason: "connector-not-allowed" },
        });
        continue;
      }

      // Case A: Built-in core Streamable HTTP MCP endpoint (`google-docs`, `notion-rest`).
      // Google and Notion secrets stay strictly inside core; the sidecar authenticates with `mcpToken`.
      if (BUILTIN_MCP_SENTINEL_URLS.has(server.entry.remoteUrl)) {
        if (deps.connectors === undefined) {
          continue;
        }
        const builtinBase = deps.connectors.builtinBaseUrl.replace(/\/+$/, "");
        mcpServers.push({
          name: server.name,
          url: `${builtinBase}${runnerPaths.taskBuiltinMcp(input.taskId, server.name)}`,
          headers: { Authorization: `Bearer ${mcpTokenValue}` },
        });
        continue;
      }

      // Case B: OAuth-backed remote MCP server (`OAuthGrant` exists).
      // Proactively refresh access token under core's lock; refresh tokens NEVER leave core.
      if (server.hasOAuthGrant) {
        if (deps.connectors === undefined) {
          continue;
        }
        const tokenResult = await deps.connectors.getValidAccessToken(organizationId, server.itemId);
        if (!tokenResult.ok) {
          // F-179/c2: `needs_reauth` or transient OAuth failure omits the connector non-blockingly.
          continue;
        }
        const fixedHeaders: Record<string, string> = {};
        const plainHeaders: string[] = [];
        for (const [headerName, headerValue] of Object.entries(server.entry.fixedHeaders)) {
          const trimmed = headerValue.trim();
          if (trimmed !== "" && HTTP_HEADER_VALUE.test(trimmed)) {
            fixedHeaders[headerName] = trimmed;
            if (headerName.toLowerCase() !== "authorization") {
              plainHeaders.push(headerName);
            }
          }
        }
        mcpServers.push({
          name: server.name,
          url: server.entry.remoteUrl,
          headers: { ...fixedHeaders, Authorization: `Bearer ${tokenResult.accessToken}` },
          ...(plainHeaders.length === 0 ? {} : { plainHeaders }),
          refreshable: true,
          ...(tokenResult.expiresAtMs === null ? {} : { expiresAt: tokenResult.expiresAtMs }),
        });
        continue;
      }

      // Case C: Static Bearer / custom HTTP library MCP server.
      const request = await serverRequestOf(secretStore, organizationId, server.entry, server.inputs);
      if (!request.ok) {
        // Test-only loopback override for gallery static-bearer connectors (e.g. `OSTRA_NOTION_API_URL`).
        if (request.error === "bad-address" && server.gallerySlug !== null && isLoopbackOrigin(server.entry.remoteUrl)) {
          const headers: Record<string, string> = {};
          const plainHeaders: string[] = [];
          for (const [headerName, headerValue] of Object.entries(server.entry.fixedHeaders)) {
            const trimmed = headerValue.trim();
            if (trimmed !== "" && HTTP_HEADER_VALUE.test(trimmed)) {
              headers[headerName] = trimmed;
              plainHeaders.push(headerName);
            }
          }
          let secretMissing = false;
          for (const [headerName, storedInput] of Object.entries(server.inputs.headers)) {
            if (storedInput.kind === "plain") {
              headers[headerName] = storedInput.value.trim();
              if (!plainHeaders.includes(headerName)) plainHeaders.push(headerName);
            } else {
              const ref = secretRefSchema.safeParse(storedInput.ref);
              const val = ref.success ? await secretStore.get(organizationId, ref.data) : null;
              if (val?.ok !== true) {
                secretMissing = true;
                break;
              }
              headers[headerName] = val.value.trim();
            }
          }
          if (secretMissing) {
            return failed("a library MCP server's input couldn't be read from the secret store");
          }
          mcpServers.push({
            name: server.name,
            url: server.entry.remoteUrl,
            headers,
            ...(plainHeaders.length === 0 ? {} : { plainHeaders }),
          });
          continue;
        }
        return failed(request.error === "secret-unreadable" ? "a library MCP server's input couldn't be read from the secret store" : "a library MCP server's address or header can't be sent");
      }
      mcpServers.push({
        name: server.name,
        url: request.url,
        headers: { ...request.headers },
        ...(request.plainHeaders.length === 0 ? {} : { plainHeaders: [...request.plainHeaders] }),
      });
    }
  }

  const credentials = taskCredentialsSchema.parse({
    taskId: input.taskId,
    leaseEpoch: input.leaseEpoch,
    model: issued.model,
    repos,
    secrets,
    mcpToken: mcpTokenValue,
    ...(services.length === 0 ? {} : { services }),
    ...(mcpServers.length === 0 ? {} : { mcpServers }),
  });
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId,
    actor: { kind: "runner", id: input.runnerId },
    action: "task.credentials-issued",
    entity: "task",
    entityId: input.taskId,
    data: {
      leaseEpoch: input.leaseEpoch,
      repos: repos.length,
      secrets: entries.length,
      serviceSecrets: services.reduce((sum, service) => sum + service.variables.length, 0),
      mcpServers: mcpServers.length,
    },
  });
  if (issued.subscriptionId !== undefined && issued.payer !== undefined) {
    // F-018/c8: which subscription's token went to which runner, for whose task: IDs only.
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId,
      actor: { kind: "runner", id: input.runnerId },
      action: "claude.token_issued",
      entity: "task",
      entityId: input.taskId,
      data: { leaseEpoch: input.leaseEpoch, runnerId: input.runnerId, memberId: issued.payer, subscriptionId: issued.subscriptionId },
    });
  }
  return { ok: true, credentials };
};
