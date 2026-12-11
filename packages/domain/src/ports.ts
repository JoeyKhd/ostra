import type { CodeHostAdapter, ModelProviderAdapter, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import type {
  AgentProfileId,
  ApprovalId,
  AutomationId,
  BoardId,
  BulkStartId,
  ClaudeSubscriptionId,
  ChangeEntity,
  CommandBody,
  CommandId,
  CommandKind,
  CommandSeq,
  ConnectionId,
  EnvironmentId,
  InvitationId,
  JoinTokenId,
  LibraryItemId,
  LibrarySourceId,
  LibrarySuggestionId,
  MeetingNoteId,
  MeetingSourceId,
  MemberId,
  ModelId,
  NoteId,
  OAuthGrantId,
  OrganizationId,
  PoolId,
  ProjectId,
  ProposalId,
  ProviderId,
  RegistryId,
  RepoId,
  ResetLinkGrantId,
  RunnerId,
  SlackInstallationId,
  SlackLinkId,
  SlackProjectChannelId,
  SlackTaskThreadId,
  TaskId,
  TaskRepoId,
  TicketId,
  UserId,
} from "@ostra/protocol";

import type { AuditAction } from "./audit/actions.ts";
import type { JobName, JobPayload } from "./jobs.ts";

// The ports the use cases take (ticket 08). Each is written once on the server side (`packages/jobs`
// implements `JobQueue`, core implements the outbox) and in memory in tests. Every `…InTx` writes
// in the caller's transaction, so nothing is acted on before it's saved (ADR 0011).

export type EnqueueOptions = {
  /** Run no sooner than this many ms from now (a timer: the offer timeout, the task grace). */
  readonly startAfterMs?: number;
  /**
   * The group a throttled job counts against (`jobSending`'s `throttle`), such as its connection's
   * ID: the queue's `groupConcurrency` limits running jobs per group. A throttle, never a budget
   * (ADR 0037): two extra claims can briefly pass it.
   */
  readonly group?: { readonly id: string; readonly tier?: string };
};

/** The durable queue (ADR 0037). Sending a job with a key that exists returns the existing one. */
export type JobQueue = {
  readonly enqueueInTx: <N extends JobName>(tx: Tx, job: N, payload: JobPayload<N>, options?: EnqueueOptions) => Promise<void>;
};

/** A command for the outbox: references only, never a secret (ADR 0034). */
export type OutboxCommand<K extends CommandKind> = {
  readonly kind: K;
  readonly body: CommandBody<K>;
  /** Server time past which the peer must reject it. */
  readonly notAfter: number;
  /** The task it's about, for the panel and for cleanup. */
  readonly task: { readonly taskId: TaskId; readonly projectId: ProjectId } | null;
};

/**
 * The command outbox (ADR 0034). `enqueueInTx` takes the runner's counter under the runner row's
 * lock, so numbers are gap-free and in commit order, and sends the `NOTIFY` that commits with it.
 */
export type CommandOutbox = {
  readonly enqueueInTx: <K extends CommandKind>(
    tx: Tx,
    organizationId: OrganizationId,
    runnerId: RunnerId,
    command: OutboxCommand<K>,
  ) => Promise<{ readonly commandId: CommandId; readonly seq: CommandSeq }>;
};

/**
 * The ID of any record a change notice or an audit entry can name. A bare string is not one: the
 * caller holds the record's branded ID, or parses it with the ID's schema.
 */
export type EntityId =
  | AgentProfileId
  | ApprovalId
  | ConnectionId
  | EnvironmentId
  | InvitationId
  | JoinTokenId
  | MemberId
  | ModelId
  | OrganizationId
  | PoolId
  | ProjectId
  | ProviderId
  | ResetLinkGrantId
  | RunnerId
  | TaskId
  // Milestone 4 (tickets 15 to 18): memory, a project's repos and a task's repo.
  | NoteId
  | ProposalId
  | RepoId
  | TaskRepoId
  // An account, for what happens to it at the install's level (a reset link, the instance admin role).
  | UserId
  // Milestone 5 (F-120): the organization's snapshot registry, in its audit entries.
  | RegistryId
  // Milestone 6 (F-011, F-106, F-107): an automation and a bulk start, in their audit entries.
  | AutomationId
  | BulkStartId
  // Milestone 8 (F-145, ADR 0069): the library's items, sources and suggestions, in their audit entries.
  | LibraryItemId
  | LibrarySourceId
  | LibrarySuggestionId
  // Milestone 12 (F-018): a member's Claude subscription, in its audit entries (IDs only, never its name).
  | ClaudeSubscriptionId
  // Milestone 14 (F-158, F-162): boards and tickets in tracker audit entries.
  | BoardId
  | TicketId
  // Milestone 15 (F-057, F-167..F-172, ADR 0078): Slack installations, links, channels and task threads.
  | SlackInstallationId
  | SlackLinkId
  | SlackProjectChannelId
  | SlackTaskThreadId
  // Milestone 16 (F-173..F-179, ADR 0079): team-shared OAuth grants for remote MCP connectors.
  | OAuthGrantId
  // Milestone 17 (F-180..F-183, ADR 0080): Google Meet sources and meeting notes.
  | MeetingNoteId
  | MeetingSourceId;

/** A change to tell the panel's live views about: IDs only (ADR 0035). */
export type ChangeNoticeInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId | null;
  /** The kind of record: `task`, `runner`, `project`, `model-provider`, … (the closed `ChangeEntity` union). */
  readonly entity: ChangeEntity;
  readonly entityId: EntityId;
};

export type ChangeNotices = {
  readonly emitInTx: (tx: Tx, notice: ChangeNoticeInput) => Promise<void>;
};

/** Who did what (F-073): IDs and settings only, never content or secrets. */
export type AuditInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId | null;
  readonly actor: { readonly kind: "member" | "runner" | "system"; readonly id: string | null };
  /** One of the closed list's actions (`audit/actions.ts`, ticket 10). */
  readonly action: AuditAction;
  readonly entity: string | null;
  readonly entityId: EntityId | null;
  readonly data?: Readonly<Record<string, string | number | boolean | null>>;
};

export type AuditLog = {
  readonly recordInTx: (tx: Tx, entry: AuditInput) => Promise<void>;
};

export type Clock = { readonly now: () => number };

/** The adapter instances the server holds (ADR 0025). */
export type ServerAdapters = {
  readonly codeHost: CodeHostAdapter;
  readonly modelProvider: ModelProviderAdapter;
  readonly secretStore: SecretStoreAdapter;
};

/** Everything a use case may need beyond its transaction. */
export type Ports = {
  readonly jobs: JobQueue;
  readonly outbox: CommandOutbox;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly adapters: ServerAdapters;
};
