import { secretRefSchema } from "@ostra/adapter-sdk";
import type { CodeHostAdapter, CodeHostAppCredentials, Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { apiFormatFromDb, effortLevelFromDb, mapModel } from "@ostra/db";
import type { Db } from "@ostra/db";
import {
  buildMemoryBlock,
  catalogEntry,
  detectReferencedGalleryConnectors,
  INSTALLATION_NOT_LINKED,
  installationStateSelect,
  installationUsable,
  modelEffort,
  modelNameOfColumns,
  modelTokenPrices,
  offeredSubscriptionModel,
  sessionRowAllowedInTx,
  spendCapFor,
  taskCoAuthorsInTx,
  taskTokensInTx,
} from "@ostra/domain";
import type { AgentEffortLevels, EffortModel, MemoryLimits, SpendCapSettings, TaskSpecFilesCaps } from "@ostra/domain";
import { agentOptionsSchema, gitPersonSchema, meetingNoteIdSchema, organizationIdSchema, PROTOCOL_MINOR, projectIdSchema, repoFullNameSchema, repoIdSchema, runnerLimits, sessionIdSchema, taskEventSchema, taskIdSchema, taskSpecSchema, ticketIdSchema } from "@ostra/protocol";
import type { AgentOptions, ApiFormat, GitPerson, InputModality, LeaseEpoch, OrganizationId, ProjectId, RunnerId, TaskId, TaskSpec, TokenPrices } from "@ostra/protocol";
import { agentEffortLevels } from "../agents/effort-levels.ts";
import type { BlobService } from "../blobs/blob-service.ts";
import { prefetchLinkedDocsForTask } from "../connectors/linked-docs.ts";
import type { LinkedDocsPrefetchDeps } from "../connectors/linked-docs.ts";
import { copyTicketMeetingLinksToTask, materializeTaskMeetingFiles, projectHasMeetingsContext } from "../meetings/task-context.ts";
import { agentInstructions } from "./agent-instructions.ts";
import { specAppParts, specToolSets } from "./app-spec.ts";
import type { AppSpecRepo } from "./app-spec.ts";
import { specChecks, specServices, specSnapshot } from "./environment-spec.ts";
import { profileSpecParts } from "./profile-spec.ts";
import { specFileParts, specInputModalities } from "./files-spec.ts";
import { specMilestone2Parts } from "./restore-spec.ts";
import { specReviewLoopParts } from "./review-loop-spec.ts";
import { onboardingPromptOf, specOnboardingParts } from "./onboarding-spec.ts";

// `GET /runner/v1/tasks/:taskId/spec` (ticket 26, ADR 0034): what a dispatch hands the runner once it
// accepted the offer, for the lease holder only. References and the task's text, never a secret:
// those are the credentials, fetched after the lease check. It names the App's bot (who authors
// every commit), the prompting member as co-author (spec section 11, item 4), each repo's PR
// template and the code host's LFS hosts, and the branch the task's rule made (item 10).

/** The longest a turn may run in milestone 1 before the runner cancels it. */
export const TURN_MAX_MINUTES = 120;

export type SpecFailure =
  | { readonly ok: false; readonly error: "not-found"; readonly message: string }
  | { readonly ok: false; readonly error: "stale-lease"; readonly message: string; readonly currentEpoch: number }
  | { readonly ok: false; readonly error: "code-host-failed"; readonly message: string }
  /** Milestone 3: the profile's rules or servers don't parse, or its skills couldn't be copied. */
  | { readonly ok: false; readonly error: "profile-unusable"; readonly message: string }
  /** Milestone 4 (F-135): the session's provider is no longer on its project's list. */
  | { readonly ok: false; readonly error: "provider-not-allowed"; readonly message: string };

export type SpecResult = { readonly ok: true; readonly spec: TaskSpec } | SpecFailure;

/**
 * The settings the spec carries to a minor-1 runner (milestone 2): the idle timer (F-096) and the
 * spend cap (F-068). Without them the spec has milestone 1's limits only.
 */
export type TaskSpecSettings = {
  /** `OSTRA_BOX_IDLE_MINUTES`. */
  readonly idleMinutes: number;
  readonly spendCap: SpendCapSettings;
};

export type SpecDeps = {
  readonly db: Db;
  readonly codeHost: CodeHostAdapter;
  readonly secretStore: SecretStoreAdapter;
  readonly settings?: TaskSpecSettings;
  /** Milestone 3: copies a profile's skills into the blob store, as blobs of the task. Without it a profile with skills is refused. */
  readonly blobs?: Pick<BlobService, "put" | "read">;
  /**
   * Milestone 4 (F-110): how each agent adapter takes memory, by its name. An agent that declares
   * `mcp` gets the memory tools on a minor-3 runner; any other gets the block only.
   */
  readonly agentMemory?: (adapter: string) => "mcp" | "index-only" | undefined;
  /** Milestone 4: the index's limits (`OSTRA_MEMORY_*`); the protocol's working values without it. */
  readonly memoryLimits?: MemoryLimits;
  /** Milestone 4 (F-137): the levels each agent can send for a model. Core's agent registry when unset. */
  readonly effortLevels?: AgentEffortLevels;
  /** Milestone 8 (F-145): where a library item the profile can't hand its task is named, by its ID. */
  readonly logger?: Logger;
  /** Milestone 9 (F-148): how many files, and bytes, the spec's `files` holds; the protocol's working values without it. */
  readonly taskFilesCaps?: TaskSpecFilesCaps;
  /** Milestone 16 (F-178): pre-fetches Notion & Google Docs links from prompt tasks and resumed sessions into `.ostra/docs/`. */
  readonly linkedDocs?: LinkedDocsPrefetchDeps;
};

/**
 * The spec's `limits`: the turn's longest run, and for milestone 2 the idle timer and the spend
 * cap with what the task already spent in every session, so the cap holds across a reopen. The
 * maximum duration and the stall are core's own timers, so the runner isn't told them.
 */
export const specLimits = async (
  deps: Pick<SpecDeps, "db" | "settings">,
  task: { readonly id: string; readonly spentMicroUsd: number },
  /** The model's prices; `null` (no prices, or a member's subscription) caps the task in tokens. */
  prices: TokenPrices | null,
): Promise<Record<string, unknown>> => {
  if (deps.settings === undefined) {
    return { turnMaxMinutes: TURN_MAX_MINUTES };
  }
  const tokens = await taskTokensInTx(deps.db, taskIdSchema.parse(task.id));
  return {
    turnMaxMinutes: TURN_MAX_MINUTES,
    idleMinutes: deps.settings.idleMinutes,
    spendCap: spendCapFor(deps.settings.spendCap, prices, { microUsd: task.spentMicroUsd, tokens }),
  };
};

/** The session's model as the spec carries it. */
type SpecModel = {
  /** A member's Claude subscription pays (`paidBy: member-subscription`): no provider, no model row. */
  readonly bySubscription: boolean;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly endpointModelId: string;
  readonly apiFormat: ApiFormat;
  readonly effort: EffortModel;
  readonly inputModalities: readonly InputModality[];
  readonly prices: TokenPrices | null;
};

/**
 * What a subscription session's model reads (F-018): Claude's own ID, the format Claude Code speaks
 * at Anthropic's endpoint, no reasoning controls or limits of a row, and text and images, which
 * every model a Claude subscription offers takes.
 */
const SUBSCRIPTION_INPUTS: readonly InputModality[] = ["text", "image"];

/** The session's model: its subscription's (F-018), or its own row, while its provider is on the project's list (F-135). */
const specModelOf = async (
  db: Db,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly session: { readonly providerId: string | null; readonly modelId: string | null; readonly paidByMemberId: string | null; readonly subscriptionModel: string | null };
    readonly profile: { readonly adapter: string; readonly modelCatalogId: string | null; readonly modelCustomName: string | null };
  },
): Promise<{ readonly ok: true; readonly model: SpecModel } | SpecFailure> => {
  const { session } = input;
  if (session.paidByMemberId !== null) {
    const entry = catalogEntry(input.profile.adapter);
    const offered =
      entry === null
        ? null
        : session.subscriptionModel !== null
          ? (entry.subscriptionModels.find((model) => model.endpointModelId === session.subscriptionModel) ?? null)
          : offeredSubscriptionModel(entry, modelNameOfColumns(input.profile));
    const endpointModelId = session.subscriptionModel ?? offered?.endpointModelId ?? null;
    if (endpointModelId === null) {
      return { ok: false, error: "not-found", message: "the task's session has no model its subscription offers" };
    }
    return {
      ok: true,
      model: {
        bySubscription: true,
        providerId: null,
        modelId: null,
        endpointModelId,
        apiFormat: "anthropic-messages",
        effort: { catalogReasoning: offered?.reasoning ?? null, adminReasoning: null, endpointModelId, contextWindow: null, maxOutputTokens: null },
        inputModalities: SUBSCRIPTION_INPUTS,
        prices: null,
      },
    };
  }
  const row = session.modelId === null ? null : await db.model.findFirst({ where: { id: session.modelId, organizationId: input.organizationId }, include: { provider: true } });
  if (row === null || session.providerId === null) {
    return { ok: false, error: "not-found", message: "the task's session has no agent profile with a model" };
  }
  if (!(await sessionRowAllowedInTx(db, { organizationId: input.organizationId, projectId: input.projectId, providerId: session.providerId, modelId: row.id }))) {
    return { ok: false, error: "provider-not-allowed", message: "the session's model provider isn't on its project's list" };
  }
  return {
    ok: true,
    model: {
      bySubscription: false,
      providerId: row.providerId,
      modelId: row.id,
      endpointModelId: row.endpointModelId,
      apiFormat: apiFormatFromDb[row.provider.apiFormat],
      effort: mapModel(row),
      inputModalities: specInputModalities(row),
      prices: modelTokenPrices(row),
    },
  };
};

/**
 * The profile's options for its agent (minor 11), as its adapter's schema reads them; `null` for an
 * agent the runner bundles (OpenCode), or none.
 */
const specAgentOptions = (profile: { readonly adapter: string; readonly agentOptions: unknown }): AgentOptions | null => {
  const entry = catalogEntry(profile.adapter);
  if (entry === null || entry.install.kind === "bundled") {
    return null;
  }
  const parsed = agentOptionsSchema.safeParse(profile.agentOptions);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return null;
  }
  return entry.optionsSchema.safeParse(parsed.data).success ? parsed.data : null;
};

const appCredentials = async (
  secretStore: SecretStoreAdapter,
  organizationId: OrganizationId,
  connection: { readonly appId: string; readonly privateKeySecretRef: string | null },
): Promise<CodeHostAppCredentials | null> => {
  if (connection.privateKeySecretRef === null) {
    return null;
  }
  const key = await secretStore.get(organizationId, secretRefSchema.parse(connection.privateKeySecretRef));
  return key.ok ? { appId: connection.appId, privateKey: key.value } : null;
};

export const buildTaskSpec = async (
  deps: SpecDeps,
  input: {
    readonly taskId: TaskId;
    readonly runnerId: RunnerId;
    readonly leaseEpoch: LeaseEpoch;
    /** The minor the runner reads the spec at; the current one without it. Below 3, memory is folded into the instructions. */
    readonly minor?: number;
  },
): Promise<SpecResult> => {
  const { db } = deps;
  const held = await db.lease.findFirst({ where: { taskId: input.taskId, runnerId: input.runnerId }, orderBy: { epoch: "desc" } });
  if (held === null) {
    return { ok: false, error: "not-found", message: "no such task for this runner" };
  }
  const task = await db.task.findFirst({ where: { id: input.taskId, organizationId: held.organizationId } });
  if (task === null) {
    return { ok: false, error: "not-found", message: "no such task for this runner" };
  }
  const lease = await db.lease.findFirst({ where: { taskId: task.id, runnerId: input.runnerId, epoch: input.leaseEpoch, state: "active" } });
  if (lease === null || task.leaseEpoch !== input.leaseEpoch) {
    return { ok: false, error: "stale-lease", message: "the lease has moved on", currentEpoch: task.leaseEpoch };
  }
  const organizationId = organizationIdSchema.parse(task.organizationId);
  const session = await db.session.findFirst({ where: { taskId: task.id, boxId: lease.boxId }, orderBy: { startedAt: "desc" } });
  const profileId = session?.agentProfileId ?? null;
  const profile = profileId === null ? null : await db.agentProfile.findFirst({ where: { id: profileId, organizationId } });
  if (session === null || profile === null) {
    return { ok: false, error: "not-found", message: "the task's session has no agent profile with a model" };
  }
  // Milestone 12 (F-018, ADR 0062): a session its payer's Claude subscription pays has no provider
  // and no model row: its model is the vendor's own ID, and its spend cap counts tokens (Q377).
  // Milestone 4 (F-135, ADR 0065): any other session's own model row, which its start resolved
  // through the project's list; the profile names the model only by name. The spend cap's prices
  // are this row's.
  const specModel = await specModelOf(db, { organizationId, projectId: projectIdSchema.parse(task.projectId), session, profile });
  if (!specModel.ok) {
    return specModel;
  }
  const model = specModel.model;

  const taskRepos = await db.taskRepo.findMany({
    where: { taskId: task.id },
    include: { repo: { include: { connection: true, ...installationStateSelect } } },
    // F-098: the project's order, then the order the task got them.
    orderBy: [{ repo: { position: "asc" } }, { createdAt: "asc" }],
  });
  const environment = await db.environment.findUnique({ where: { projectId: task.projectId } });
  const entries =
    environment === null
      ? []
      : await db.environmentEntry.findMany({ where: { environmentId: environment.id, kind: { in: ["variable", "file"] } }, orderBy: { createdAt: "asc" } });

  // Milestone 4 (F-136, ADR 0065): each repo's commits are its own App's bot's, read once per App.
  const appsByConnection = new Map<string, CodeHostAppCredentials>();
  const listedByInstallation = new Map<string, Awaited<ReturnType<CodeHostAdapter["listRepos"]>>>();
  const bots = new Map<string, GitPerson>();
  const readsRepoBots = (input.minor ?? PROTOCOL_MINOR) >= 3;
  // Milestone 8 (F-140): each repo's access, for an onboarding task's detected app processes.
  const appRepos: AppSpecRepo[] = [];
  type ResolvedRepo = {
    readonly repo: (typeof taskRepos)[number]["repo"];
    readonly repoBranch: string;
    readonly access: {
      readonly app: CodeHostAppCredentials;
      readonly installationId: string;
      readonly repo: ReturnType<typeof repoFullNameSchema.parse>;
    };
    readonly cloneUrl: string;
    readonly repoBot: GitPerson;
  };
  const resolvedRepos: ResolvedRepo[] = [];
  for (const { repo, branchName: repoBranch } of taskRepos) {
    // Milestone 4 (F-136): nothing is minted through an installation that isn't linked.
    if (!installationUsable(repo.installation)) {
      return { ok: false, error: "code-host-failed", message: INSTALLATION_NOT_LINKED };
    }
    let app = appsByConnection.get(repo.connectionId);
    if (app === undefined) {
      const loaded = await appCredentials(deps.secretStore, organizationId, repo.connection);
      if (loaded === null) {
        return { ok: false, error: "code-host-failed", message: "the repo's App credentials couldn't be read" };
      }
      app = loaded;
      appsByConnection.set(repo.connectionId, app);
    }
    const access = { app, installationId: repo.installationId, repo: repoFullNameSchema.parse(repo.fullName) };
    appRepos.push({ repoId: repoIdSchema.parse(repo.id), access, defaultBranch: repo.defaultBranch });
    // The clone URL is the code host's own, from its listing: core never builds a host's URL.
    const installationKey = `${repo.connectionId}:${repo.installationId}`;
    let listed = listedByInstallation.get(installationKey);
    if (listed === undefined) {
      listed = await deps.codeHost.listRepos(app, repo.installationId);
      listedByInstallation.set(installationKey, listed);
    }
    const hostRepo = listed.ok ? listed.value.find((candidate) => candidate.hostRepoId === repo.hostRepoId) : undefined;
    if (hostRepo === undefined) {
      return { ok: false, error: "code-host-failed", message: "the code host doesn't list the repo for this installation" };
    }
    let repoBot = bots.get(repo.connectionId);
    if (repoBot === undefined) {
      const stored = gitPersonSchema.safeParse({ name: repo.connection.botName, email: repo.connection.botEmail });
      if (stored.success) {
        repoBot = stored.data;
      } else {
        const bot = await deps.codeHost.getBotIdentity(app);
        if (!bot.ok) {
          return { ok: false, error: "code-host-failed", message: "the App's bot identity couldn't be read" };
        }
        repoBot = bot.value;
      }
      bots.set(repo.connectionId, repoBot);
    }
    resolvedRepos.push({ repo, repoBranch, access, cloneUrl: hostRepo.cloneUrl, repoBot });
  }
  const gitIdentity = resolvedRepos[0]?.repoBot ?? null;
  if (gitIdentity === null) {
    return { ok: false, error: "not-found", message: "the task has no repo" };
  }
  const templates = deps.codeHost.capabilities.prTemplates
    ? await Promise.all(resolvedRepos.map(({ access, repo }) => deps.codeHost.getPullRequestTemplate(access, repo.defaultBranch)))
    : resolvedRepos.map(() => null);
  // Plain data until `taskSpecSchema` parses the whole spec below, which checks every field.
  const repos: Record<string, unknown>[] = resolvedRepos.map(({ repo, repoBranch, cloneUrl, repoBot }, index) => {
    const template = templates[index] ?? null;
    return {
      // A minor-3 runner reads each repo's own; the dispatch sends a task with two bots only to one.
      ...(readsRepoBots ? { gitIdentity: repoBot } : {}),
      repoId: repo.id,
      fullName: repo.fullName,
      cloneUrl,
      defaultBranch: repo.defaultBranch,
      checkoutDir: repo.checkoutDir,
      lfsActionHosts: [...deps.codeHost.capabilities.lfsActionHosts],
      prTemplate: template?.ok === true ? template.value : null,
      // F-066: a repo whose branch isn't the task's (a reopen after a partial merge) carries its own.
      ...(repoBranch === task.branchName ? {} : { branchName: repoBranch }),
    };
  });

  const projectId = projectIdSchema.parse(task.projectId);
  const parsedTaskId = taskIdSchema.parse(task.id);
  const parsedSessionId = sessionIdSchema.parse(session.id);

  // Stage 1: parallel reads for co-authors, profile/library parts, project flags, milestone-2 extras, and member messages.
  const [coAuthors, profileParts, project, extras, memberMessages] = await Promise.all([
    // F-078, F-119: one trailer per member, by the link's no-reply address once linked, read now.
    taskCoAuthorsInTx(db, { organizationId, taskId: parsedTaskId }),
    // Milestone 3 (ticket 16): the profile's skills, MCP servers and rules, the task's rules, plan first.
    profileSpecParts(
      { db, ...(deps.blobs === undefined ? {} : { blobs: deps.blobs }), ...(deps.logger === undefined ? {} : { logger: deps.logger }) },
      task,
      session,
      profile,
    ),
    // 2026-11-21 (F-021, ADR 0049 amended): whether the repos' own skills reach the agent.
    db.project.findFirst({ where: { id: task.projectId, organizationId }, select: { repoSkills: true } }),
    // Milestone 2 (ticket 18): the ticket, its images, and a reopen's restore section and template.
    specMilestone2Parts(db, task, session),
    db.event.findMany({
      where: { taskId: task.id, kind: "user.message" },
      orderBy: { seq: "asc" },
      take: 20,
      select: { payload: true },
    }),
  ]);
  if (!profileParts.ok) {
    return { ok: false, error: "profile-unusable", message: profileParts.message };
  }
  const parts = profileParts.parts;
  const repoSkillsOff = project?.repoSkills === false;

  const memberMessageTexts: string[] = [];
  for (const row of memberMessages) {
    const parsedEvent = taskEventSchema.safeParse(row.payload);
    if (parsedEvent.success && parsedEvent.data.kind === "user.message" && parsedEvent.data.text.trim() !== "") {
      memberMessageTexts.push(parsedEvent.data.text);
    }
  }
  const trustedTexts = [extras.prompt ?? task.prompt ?? "", ...memberMessageTexts].filter((text) => text.trim() !== "");
  const referencedConnectors = detectReferencedGalleryConnectors(trustedTexts, {
    ...(extras.ticket?.url === undefined ? {} : { ignoreUrls: [extras.ticket.url] }),
  });
  const connectedGallerySlugs = new Set<string>(parts.connectedGallerySlugs);
  const unconnectedConnectors = referencedConnectors
    .filter((connector) => !connectedGallerySlugs.has(connector.slug))
    .map((connector) => ({ slug: connector.slug, title: connector.title, summary: connector.summary }));

  // Milestone 4 (ticket 15, F-110): the project's and the organization's approved notes. A minor-3
  // runner gets the section, with the tools for an MCP agent; a minor-2 one gets the block, rendered
  // without the tools, at the end of its instructions.
  const minor = input.minor ?? PROTOCOL_MINOR;
  const agentMemoryKind = deps.agentMemory !== undefined ? deps.agentMemory(profile.adapter) : catalogEntry(profile.adapter)?.capabilities.memory;
  const tools = minor >= 3 && agentMemoryKind === "mcp";
  const taskReposForMemory = taskRepos.map(({ repo, headSha }) => ({
    repoId: repoIdSchema.parse(repo.id),
    fullName: repoFullNameSchema.parse(repo.fullName),
    headSha,
  }));
  const taskQuery = [task.title, extras.ticket?.title ?? "", extras.prompt ?? task.prompt ?? ""]
    .join(" ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, runnerLimits.memoryQueryMaxChars);

  // Stage 2: materialize meeting notes & linked docs strictly before `specFileParts` (which reads
  // the materialized task files), in parallel with all remaining independent read-only spec sections.
  const materializeAndReadFiles = async () => {
    // Milestone 17 (F-182/c2, F-182/c3, ADR 0080): ensure linked and manually attached meeting notes
    // are copied onto the task and materialized as task-owned `.ostra/meetings/<slug>.md` blobs
    // before building `spec.files` (covers manual attach, ticket-linked notes, and fresh-box reopens).
    if (task.ticketId !== null) {
      await copyTicketMeetingLinksToTask(db, {
        organizationId,
        projectId,
        ticketId: ticketIdSchema.parse(task.ticketId),
        taskId: parsedTaskId,
      });
    }
    if (deps.blobs !== undefined) {
      await materializeTaskMeetingFiles(
        { db, blobs: deps.blobs, ...(deps.logger === undefined ? {} : { logger: deps.logger }) },
        { organizationId, projectId, taskId: parsedTaskId, sessionId: parsedSessionId },
      );
    }
    if (deps.linkedDocs !== undefined && trustedTexts.length > 0) {
      await prefetchLinkedDocsForTask(deps.linkedDocs, {
        organizationId,
        projectId,
        taskId: parsedTaskId,
        sessionId: parsedSessionId,
        sources: trustedTexts.map((text) => ({ kind: "panel_message" as const, text })),
      });
    }
    // Milestone 9 (ticket 11, F-148, ADR 0070): every file of the task, the first prompt's, and each
    // pending message's, kept to the files the spec carries.
    return specFileParts(db, task, session, extras.restore, deps.taskFilesCaps);
  };

  const [fileParts, services, checks, snapshot, onboarding, team, memory, app, hasMeetingsContext, limits] = await Promise.all([
    materializeAndReadFiles(),
    // Milestone 3 (ticket 27) & Milestone 8 (F-140): the environment's services.
    specServices(db, task, minor),
    // Milestone 3 (ticket 23): the environment's checks, run after every turn with changes.
    specChecks(db, task, taskRepos.map(({ repo }) => repo.id)),
    // Milestone 3 (ticket 26), Milestone 6 (F-113), Milestone 12 (ticket 10): snapshot or dep cache.
    task.onboarding ? Promise.resolve(undefined) : specSnapshot(db, task, lease, profile),
    task.onboarding ? specOnboardingParts(db, task, lease) : Promise.resolve(null),
    // Milestone 6 (tickets 17, 18): a review task's checkout and tools; an automatic round's flag and CI logs.
    specReviewLoopParts(db, task, session),
    buildMemoryBlock(
      db,
      {
        organizationId,
        projectId,
        tools,
        now: Date.now(),
        taskRepos: taskReposForMemory,
        ...(taskQuery === "" ? {} : { taskQuery }),
      },
      deps.memoryLimits,
    ),
    // Milestone 8 (F-121, F-140, ticket 15): app processes, after-turn screenshots, and `app` tools.
    specAppParts({ db, codeHost: deps.codeHost }, task, { minor, agentHasMcp: tools, repos: appRepos }),
    // Milestone 17 (F-182/c4, F-182/c5, ADR 0080): project-scoped `meetings` MCP tools for minor-13+.
    minor >= 13 && tools ? projectHasMeetingsContext(db, { organizationId, projectId }) : Promise.resolve(false),
    specLimits(deps, task, model.prices),
  ]);
  const folded = minor < 3 ? (memory?.block ?? null) : null;
  const meetingTools = minor >= 13 && tools && hasMeetingsContext;
  const specTools = specToolSets(
    onboarding?.tools ?? team.tools ?? (task.kind === "refine" ? ["draft", "memory"] : undefined),
    app.appTools,
    meetingTools,
  );
  // Milestone 4 (F-137, ADR 0066): the task's level clamped to the model's levels, with the
  // model's controls and real limits. Every session's spec reads the task's level the same way, so
  // a reopen in a fresh box or on the template starts at it too.
  const apiFormat = model.apiFormat;
  const effort = modelEffort(deps.effortLevels ?? agentEffortLevels, { adapter: profile.adapter, apiFormat, model: model.effort, level: effortLevelFromDb[task.effort] });
  // Milestone 11 (F-018): the profile's options for an agent the runner doesn't bundle, and who pays;
  // an OpenCode task on a key carries neither, so a minor-10 runner can still take it.
  const options = specAgentOptions(profile);
  const spec = taskSpecSchema.parse({
    taskId: task.id,
    sessionId: session.id,
    projectId: task.projectId,
    organizationId,
    kind: task.kind,
    title: task.title,
    prompt: onboardingPromptOf(extras.prompt ?? task.prompt ?? "", onboarding, app.appTools),
    ticket: extras.ticket,
    contextFiles: [...extras.contextFiles, ...team.ciFiles],
    ...(fileParts.restore === undefined ? {} : { restore: fileParts.restore }),
    ...(fileParts.files.length === 0 ? {} : { files: [...fileParts.files] }),
    ...(fileParts.promptFiles === undefined ? {} : { promptFiles: fileParts.promptFiles }),
    branchName: task.branchName,
    leaseEpoch: input.leaseEpoch,
    repos,
    agent: {
      profileId: profile.id,
      ...(minor >= 14 ? { role: parts.role } : {}),
      adapter: profile.adapter,
      providerId: model.providerId,
      modelId: model.modelId,
      endpointModelId: model.endpointModelId,
      apiFormat,
      ...(options === null ? {} : { options }),
      ...(model.bySubscription ? { paidBy: "member-subscription" } : {}),
      instructions: agentInstructions(
        profile.instructions,
        taskRepos.map(({ repo, branchName: repoBranch }) => ({
          fullName: repoFullNameSchema.parse(repo.fullName),
          checkoutDir: repo.checkoutDir,
          defaultBranch: repo.defaultBranch,
          ...(repoBranch === task.branchName ? {} : { branchName: repoBranch }),
        })),
        task.branchName,
        folded,
        // F-078: a code task's agent commits in each repo's own style; a review or refine task commits nothing.
        // Minor >= 3: include connected MCP server, unconnected referenced integrations, and available skill guides (never URLs or secrets).
        {
          commits: task.kind === "code",
          ...(minor >= 3
            ? {
                mcpServers: parts.mcpGuides,
                unconnectedConnectors,
                skills: parts.skillGuides,
                repoSkills: !repoSkillsOff,
                meetingTools,
              }
            : {}),
        },
      ),
      skills: parts.skills,
      mcpServers: parts.mcpServers,
      approvalRules: parts.approvalRules,
      taskRules: parts.taskRules,
      planFirst: parts.planFirst,
      closingTurn: profile.closingTurn,
      effort: effort.effort.level,
      reasoning: effort.reasoning,
      limits: effort.limits,
      ...(repoSkillsOff ? { repoSkills: false } : {}),
      // Milestone 9 (F-148, Q335): the model's inputs, for the agent's config; a minor-7 runner isn't sent them.
      inputModalities: model.inputModalities,
    },
    firstTurnMode: parts.firstTurnMode,
    environment: {
      setupScript: environment?.setupScript ?? null,
      baseImage: environment?.baseImage ?? null,
      repos: taskRepos.map(({ repo }) => ({
        repoId: repo.id,
        variables: entries
          .filter((entry) => entry.repoId === repo.id && entry.kind === "variable" && entry.name !== null)
          .map((entry) => ({ name: entry.name, value: entry.value ?? "", availableDuringSetup: entry.availableDuringSetup })),
        files: entries
          .filter((entry) => entry.repoId === repo.id && entry.kind === "file" && entry.path !== null)
          .map((entry) => ({ path: entry.path, content: entry.value ?? "" })),
        envFile: repo.envFile,
      })),
      ...(app.appProcesses === undefined ? {} : { appProcesses: app.appProcesses }),
      ...(app.screenshots === undefined ? {} : { screenshots: app.screenshots }),
    },
    gitIdentity,
    coAuthors,
    limits,
    ...(checks.length === 0 ? {} : { checks }),
    ...(minor >= 14 && task.kind === "code" && !task.onboarding && checks.length > 0 ? { checksAutoFixAttempts: 2 } : {}),
    ...(services.length === 0 ? {} : { services }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(minor >= 3 ? { memory } : {}),
    ...(team.review === undefined ? {} : { review: team.review }),
    ...(team.automatic === undefined ? {} : { automatic: true }),
    // Milestone 6 (F-099, F-100, F-113, ADR 0028): a refine task's draft tool and memory, a review
    // task's and an onboarding task's own sets (the proposal's tool and the PR text, and only
    // `AGENTS.md` committed); milestone 8's `app` tools beside them.
    ...(specTools === undefined ? {} : { tools: [...specTools] }),
    ...(onboarding === null ? {} : { commitPaths: [...onboarding.commitPaths] }),
    // Milestone 17 (F-183, minor 13): meeting-sourced refine tasks carry their source meeting note ID.
    ...(minor >= 13 && task.meetingNoteId !== null ? { meetingNoteId: meetingNoteIdSchema.parse(task.meetingNoteId) } : {}),
  });
  return { ok: true, spec };
};
