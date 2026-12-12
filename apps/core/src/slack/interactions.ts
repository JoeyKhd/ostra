import type { AdapterError, Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import {
  parseAnswerModalMetadata,
  parseNeedsYouButtonValue,
  parseProjectPickerButtonValue,
  renderAnswerModal,
  renderConnectPrompt,
  renderNeedsYouThreadCard,
  SLACK_ACTION_IDS,
  SLACK_MODAL_CALLBACK_IDS,
  slackOpenView,
  slackPostEphemeral,
  slackPostMessage,
  slackRequestUserAuth,
  slackUpdateMessage,
  slackUserInfo,
} from "@ostra/adapter-slack";
import type { NeedsYouCardOption, SlackNeedsYouKind } from "@ostra/adapter-slack";
import type { Db, DbEnum } from "@ostra/db";
import {
  answerApproval,
  answerPlan,
  answerQuestion,
  createPromptTask,
  createSlackLinkState,
  requireProjectAccess,
  resolveSlackActor,
} from "@ostra/domain";
import type {
  AuditLog,
  ChangeNotices,
  Clock,
  CommandOutbox,
  JobPayload,
  JobQueue,
  MemberScope,
  SessionTimers,
  SpendCapSettings,
} from "@ostra/domain";
import {
  approvalIdSchema,
  approvalOptionSchema,
  needsYouItemIdSchema,
  organizationIdSchema,
  projectIdSchema,
  questionIdSchema,
  taskEventSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type { NeedsYouItemId, OrganizationId, QuestionId, SlackInstallationId, TaskId } from "@ostra/protocol";
import { z } from "zod";

import { prefetchLinkedDocsForPromptMessage } from "../connectors/linked-docs.ts";
import type { LinkedDocsPrefetchDeps } from "../connectors/linked-docs.ts";
import { taskUrlOf } from "../tracker/writer.ts";
import type { SlackStatusUpdater } from "./status-updater.ts";
import { readSlackSecret } from "./token-refresh.ts";

// Slack Block Kit needs-you cards, interactive buttons, DM project picker & Answer modal
// (F-168/c1, c2, c4, c5; F-169/c4; F-172/c1..c5; ADR 0078 §6, Q400, Q401).
// Never logs tokens, signing secrets, link state nonces, emails, or Slack message/answer text.

/** One pending DM prompt awaiting a project-picker button click (F-169/c4, Q400). */
export type PendingDmPrompt = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  readonly memberId: string;
  readonly slackUserId: string;
  readonly channelId: string;
  readonly threadTs: string;
  readonly pickerMessageTs: string | null;
  readonly taskKind: "code" | "refine";
  readonly prompt: string;
  readonly createdAt: number;
};

/** In-memory store for pending DM project picker prompts and once-per-thread Connect/Bind prompts. */
export type SlackPromptMemory = {
  readonly putPendingDm: (id: string, prompt: PendingDmPrompt) => void;
  readonly takePendingDm: (id: string) => PendingDmPrompt | null;
  readonly markConnectPrompted: (key: string) => boolean;
  readonly markBindPrompted: (key: string) => boolean;
};

const PENDING_DM_TTL_MS = 30 * 60_000;
const PENDING_DM_MAX_ENTRIES = 2_000;
const PROMPTED_SET_MAX_ENTRIES = 10_000;

type StoredPendingDm = {
  readonly prompt: PendingDmPrompt;
  readonly storedAt: number;
};

const markBoundedPrompted = (set: Set<string>, key: string): boolean => {
  if (set.has(key)) {
    return false;
  }
  while (set.size >= PROMPTED_SET_MAX_ENTRIES) {
    const oldest = set.values().next();
    if (oldest.done) {
      break;
    }
    set.delete(oldest.value);
  }
  set.add(key);
  return true;
};

export const createSlackPromptMemory = (
  options: { readonly clock?: Pick<Clock, "now"> } = {},
): SlackPromptMemory => {
  const nowFn = (): number => (options.clock === undefined ? Date.now() : options.clock.now());
  const pendingDms = new Map<string, StoredPendingDm>();
  const connectPrompted = new Set<string>();
  const bindPrompted = new Set<string>();

  return {
    putPendingDm: (id, prompt) => {
      const now = nowFn();
      for (const [existingId, entry] of pendingDms) {
        if (now - entry.storedAt > PENDING_DM_TTL_MS) {
          pendingDms.delete(existingId);
        }
      }
      pendingDms.delete(id);
      while (pendingDms.size >= PENDING_DM_MAX_ENTRIES) {
        const oldest = pendingDms.keys().next();
        if (oldest.done) {
          break;
        }
        pendingDms.delete(oldest.value);
      }
      pendingDms.set(id, { prompt, storedAt: now });
    },
    takePendingDm: (id) => {
      const entry = pendingDms.get(id);
      if (entry === undefined) {
        return null;
      }
      pendingDms.delete(id);
      if (nowFn() - entry.storedAt > PENDING_DM_TTL_MS) {
        return null;
      }
      return entry.prompt;
    },
    markConnectPrompted: (key) => markBoundedPrompted(connectPrompted, key),
    markBindPrompted: (key) => markBoundedPrompted(bindPrompted, key),
  };
};

export type SlackInteractionsDeps = {
  readonly db: Db;
  readonly jobs: JobQueue;
  readonly outbox: CommandOutbox;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly secretStore: SecretStoreAdapter;
  readonly logger: Logger;
  readonly publicUrl: string;
  readonly apiUrl?: string;
  readonly statusUpdater: SlackStatusUpdater;
  readonly prompts: SlackPromptMemory;
  readonly spendCap?: SpendCapSettings;
  readonly timers?: SessionTimers;
  /** Milestone 16 (F-178/c1): bounded linked-doc pre-fetch for Slack prompt starts, steers, and reopens. */
  readonly linkedDocs?: LinkedDocsPrefetchDeps;
};

export type ThreadCardSyncResult =
  | { readonly kind: "posted"; readonly messageTs: string }
  | { readonly kind: "updated"; readonly messageTs: string }
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "failed"; readonly code: string };

export type SlackInteractionResult =
  | { readonly outcome: "answered"; readonly itemId: NeedsYouItemId }
  | { readonly outcome: "modal-opened"; readonly itemId: NeedsYouItemId; readonly viewId: string }
  | { readonly outcome: "started"; readonly taskId: TaskId; readonly taskKind: "code" | "refine" }
  | { readonly outcome: "auth-requested" }
  | { readonly outcome: "prompted-connect" }
  | { readonly outcome: "ignored"; readonly reason: string }
  | { readonly outcome: "refused"; readonly reason: string };

/** Redacts secret-like assignments/tokens before showing an approval target in a task's Slack thread (F-172/c2). */
const redactApprovalTarget = (raw: string): string =>
  raw
    .replace(/\b(xox[a-z]-[A-Za-z0-9-]+|xapp-[A-Za-z0-9-]+|sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/g, "[redacted]")
    .replace(/([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|KEY)[A-Z0-9_]*)=([^\s'"]+)/gi, "$1=[redacted]")
    .slice(0, 200);

const toolKindLabel = (kind: DbEnum.ApprovalSubjectKind | null): string => {
  switch (kind) {
    case "path":
      return "File edit";
    case "command":
      return "Shell command";
    case "url":
      return "Network request";
    case "tool":
      return "Tool";
    case null:
      return "Approval";
    default:
      return kind satisfies never;
  }
};

const cardKindOf = (reason: DbEnum.NeedsYouReason, taskKind: DbEnum.TaskKind): SlackNeedsYouKind | null => {
  switch (reason) {
    case "approval":
      return "approval";
    case "question":
      return "question";
    case "plan":
      return "plan";
    case "draft_ready":
      return taskKind === "refine" ? "draft" : "pr_ready";
    case "no_changes":
    case "stalled":
    case "spend_cap":
    case "crashed":
    case "setup_failed":
    case "ticket_closed":
    case "round_cap":
    case "waiting_for_reviewer":
    case "environment_proposal":
    case "restore_conflict":
    case "unstorable_event":
    case "files_outside_repos":
    case "no_provider_for_model":
    case "runner_awaiting_approval":
    case "awaiting_approval":
    case "subscription_unavailable":
      return null;
    default:
      return reason satisfies never;
  }
};

type QuestionDetails = {
  readonly questionId: QuestionId;
  readonly message: string;
  readonly fields: readonly {
    readonly id: string;
    readonly label: string;
    readonly type: "text" | "select";
    readonly options?: readonly string[] | undefined;
  }[];
};

const loadQuestionDetails = async (db: Db, taskId: string, questionId: string): Promise<QuestionDetails | null> => {
  const row = await db.event.findFirst({
    where: { taskId, kind: "question.asked", payload: { path: ["questionId"], equals: questionId } },
    orderBy: { seq: "desc" },
    select: { payload: true },
  });
  const parsed = taskEventSchema.safeParse(row?.payload);
  if (!parsed.success || parsed.data.kind !== "question.asked") {
    return null;
  }
  return {
    questionId: questionIdSchema.parse(parsed.data.questionId),
    message: parsed.data.message,
    fields: parsed.data.fields,
  };
};

type CardRenderParts = {
  readonly kind: SlackNeedsYouKind;
  readonly summary: string;
  readonly toolKind: string | null;
  readonly toolTarget: string | null;
  readonly options: readonly NeedsYouCardOption[];
  readonly allowFreeText: boolean;
};

const loadCardParts = async (
  db: Db,
  item: {
    readonly id: string;
    readonly taskId: string;
    readonly reason: DbEnum.NeedsYouReason;
    readonly summary: string | null;
    readonly approvalId: string | null;
    readonly questionId: string | null;
  },
  taskKind: DbEnum.TaskKind,
): Promise<CardRenderParts | null> => {
  const kind = cardKindOf(item.reason, taskKind);
  if (kind === null) {
    return null;
  }

  if (kind === "approval" && item.approvalId !== null) {
    const approval = await db.approval.findUnique({
      where: { id: item.approvalId },
      select: { subjectKind: true, subjectValue: true, options: true },
    });
    const parsedOptions = z.array(approvalOptionSchema).safeParse(approval?.options);
    const options: NeedsYouCardOption[] = [];
    if (parsedOptions.success) {
      for (const option of parsedOptions.data) {
        if (option.decision === "allow_once") {
          options.push({ key: "approve", label: "Approve", style: "primary" });
        } else if (option.decision === "allow_task") {
          options.push({ key: "allow_task", label: "Allow for task" });
        } else {
          options.push({ key: "deny", label: "Deny", style: "danger" });
        }
      }
    }
    return {
      kind,
      summary: item.summary ?? "The agent requested approval to continue.",
      toolKind: toolKindLabel(approval?.subjectKind ?? null),
      toolTarget: approval?.subjectValue === null || approval?.subjectValue === undefined ? null : redactApprovalTarget(approval.subjectValue),
      options,
      allowFreeText: false,
    };
  }

  if (kind === "question" && item.questionId !== null) {
    const details = await loadQuestionDetails(db, item.taskId, item.questionId);
    const options: NeedsYouCardOption[] = [];
    const firstField = details?.fields[0];
    if (details !== null && details.fields.length === 1 && firstField?.type === "select" && firstField.options !== undefined) {
      for (let i = 0; i < firstField.options.length && i < 4; i += 1) {
        const label = firstField.options[i];
        if (label !== undefined) {
          options.push({ key: `opt_${String(i)}`, label, ...(i === 0 ? { style: "primary" as const } : {}) });
        }
      }
    }
    return {
      kind,
      summary: details?.message ?? item.summary ?? "The agent asked a question.",
      toolKind: null,
      toolTarget: null,
      options,
      allowFreeText: true,
    };
  }

  if (kind === "plan") {
    return {
      kind,
      summary: item.summary ?? "The agent proposed a plan and waits for approval.",
      toolKind: null,
      toolTarget: null,
      options: [{ key: "approve_plan", label: "Approve plan", style: "primary" }],
      allowFreeText: false,
    };
  }

  return {
    kind,
    summary:
      item.summary ??
      (kind === "draft" ? "Refine draft is ready to review in ostra." : "Pull request is ready for review in ostra."),
    toolKind: null,
    toolTarget: null,
    options: [],
    allowFreeText: false,
  };
};

/**
 * Posts a new Block Kit needs-you card in a task's Slack thread when a needs-you item opens
 * (F-172/c1, c2). Idempotent per `(taskThreadId, needsYouItemId)`.
 */
export const postNeedsYouThreadCard = async (
  deps: Pick<SlackInteractionsDeps, "db" | "secretStore" | "logger" | "publicUrl" | "apiUrl" | "statusUpdater">,
  input: { readonly organizationId: OrganizationId; readonly itemId: NeedsYouItemId },
): Promise<ThreadCardSyncResult> => {
  const item = await deps.db.needsYouItem.findFirst({
    where: { id: input.itemId, organizationId: input.organizationId },
    include: {
      task: {
        select: {
          id: true,
          title: true,
          kind: true,
          projectId: true,
          slackThread: {
            include: {
              installation: {
                select: { id: true, state: true, botTokenSecretRef: true },
              },
            },
          },
        },
      },
    },
  });
  const thread = item?.task.slackThread ?? null;
  if (item === null || thread?.installation.state !== "active") {
    return { kind: "skipped", reason: "no-active-thread" };
  }
  if (item.state !== "open") {
    return { kind: "skipped", reason: "already-closed" };
  }

  const existing = await deps.db.slackThreadCard.findUnique({
    where: { taskThreadId_needsYouItemId: { taskThreadId: thread.id, needsYouItemId: item.id } },
    select: { messageTs: true },
  });
  if (existing !== null) {
    return { kind: "skipped", reason: "already-posted" };
  }

  const parts = await loadCardParts(deps.db, item, item.task.kind);
  if (parts === null) {
    return { kind: "skipped", reason: "non-card-reason" };
  }

  const botToken = await readSlackSecret(deps.secretStore, input.organizationId, thread.installation.botTokenSecretRef);
  if (botToken === null) {
    return { kind: "failed", code: "missing_bot_token" };
  }

  const rendered = renderNeedsYouThreadCard({
    needsYouItemId: item.id,
    kind: parts.kind,
    taskTitle: item.task.title,
    taskUrl: taskUrlOf(deps.publicUrl, item.task.id),
    summary: parts.summary,
    toolKind: parts.toolKind,
    toolTarget: parts.toolTarget,
    options: parts.options,
    allowFreeText: parts.allowFreeText,
  });

  const posted = await slackPostMessage(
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
  if (!posted.ok) {
    deps.logger.warn("slack.thread-card.post-failed", {
      organizationId: input.organizationId,
      itemId: input.itemId,
      code: posted.slackError ?? posted.error.code,
    });
    return { kind: "failed", code: posted.slackError ?? posted.error.code };
  }

  await deps.db.slackThreadCard.createMany({
    data: [
      {
        organizationId: input.organizationId,
        projectId: item.task.projectId,
        taskThreadId: thread.id,
        needsYouItemId: item.id,
        slackChannelId: thread.slackChannelId,
        messageTs: posted.value.ts,
        state: "open",
      },
    ],
    skipDuplicates: true,
  });

  deps.statusUpdater.scheduleUpdate(input.organizationId, taskIdSchema.parse(item.task.id));
  return { kind: "posted", messageTs: posted.value.ts };
};

/**
 * Edits a posted `SlackThreadCard` in place when its needs-you item is answered or dismissed
 * — whether resolved from Slack or from the panel (F-172/c4).
 */
export const syncNeedsYouThreadCard = async (
  deps: Pick<SlackInteractionsDeps, "db" | "secretStore" | "logger" | "publicUrl" | "apiUrl" | "statusUpdater">,
  input: {
    readonly organizationId: OrganizationId;
    readonly itemId: NeedsYouItemId;
    readonly change: "created" | "answered" | "dismissed";
    readonly outcomeLabel?: string;
  },
): Promise<ThreadCardSyncResult> => {
  if (input.change === "created") {
    return postNeedsYouThreadCard(deps, { organizationId: input.organizationId, itemId: input.itemId });
  }

  const card = await deps.db.slackThreadCard.findFirst({
    where: { organizationId: input.organizationId, needsYouItemId: input.itemId },
    include: {
      needsYouItem: {
        include: {
          task: { select: { id: true, title: true, kind: true } },
        },
      },
      taskThread: {
        include: {
          installation: { select: { id: true, state: true, botTokenSecretRef: true } },
        },
      },
    },
  });
  if (card?.taskThread.installation.state !== "active") {
    return { kind: "skipped", reason: "no-card" };
  }

  const botToken = await readSlackSecret(deps.secretStore, input.organizationId, card.taskThread.installation.botTokenSecretRef);
  if (botToken === null) {
    return { kind: "failed", code: "missing_bot_token" };
  }

  const item = card.needsYouItem;
  const parts = await loadCardParts(deps.db, item, item.task.kind);
  const kind = parts?.kind ?? cardKindOf(item.reason, item.task.kind) ?? "approval";

  let actorName = "ostra";
  if (item.resolvedByMemberId !== null) {
    const member = await deps.db.member.findUnique({
      where: { id: item.resolvedByMemberId },
      select: { user: { select: { name: true } } },
    });
    actorName = member?.user.name ?? "a member";
  }

  const rendered = renderNeedsYouThreadCard({
    needsYouItemId: item.id,
    kind,
    taskTitle: item.task.title,
    taskUrl: taskUrlOf(deps.publicUrl, item.task.id),
    summary: parts?.summary ?? item.summary ?? "",
    toolKind: parts?.toolKind ?? null,
    toolTarget: parts?.toolTarget ?? null,
    resolution: {
      state: input.change,
      actorName,
      ...(input.outcomeLabel === undefined ? {} : { outcomeLabel: input.outcomeLabel }),
    },
  });

  const updated = await slackUpdateMessage(
    { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
    {
      channel: card.slackChannelId,
      ts: card.messageTs,
      text: rendered.text,
      blocks: rendered.blocks,
      unfurlLinks: false,
      unfurlMedia: false,
    },
  );
  if (!updated.ok) {
    deps.logger.warn("slack.thread-card.update-failed", {
      organizationId: input.organizationId,
      itemId: input.itemId,
      code: updated.slackError ?? updated.error.code,
    });
    return { kind: "failed", code: updated.slackError ?? updated.error.code };
  }

  await deps.db.slackThreadCard.update({
    where: { id: card.id },
    data: { state: input.change },
  });

  deps.statusUpdater.scheduleUpdate(input.organizationId, taskIdSchema.parse(item.task.id));
  return { kind: "updated", messageTs: updated.value.ts };
};

// ---------- Shared actor & authorization helpers for interactive payloads ----------

const auditIgnoredExternal = async (
  deps: Pick<SlackInteractionsDeps, "db" | "audit">,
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

export type SlackUserProfile =
  | {
      readonly verified: true;
      readonly userTeamId: string | null;
      readonly isBot: boolean;
      readonly isStranger: boolean;
      readonly deleted: boolean;
    }
  | {
      readonly verified: false;
      readonly retryable: boolean;
      readonly errorCode: string;
    };

const isRetryableSlackLookupError = (code: AdapterError["code"]): boolean => {
  switch (code) {
    case "rate-limited":
    case "unavailable":
    case "aborted":
      return true;
    case "unauthorized":
    case "forbidden":
    case "not-found":
    case "invalid-response":
    case "invalid-input":
    case "conflict":
    case "unsupported":
      return false;
    default:
      return code satisfies never;
  }
};

/** Checks Slack `users.info` to detect bots, deleted accounts, and Slack Connect outsiders (`is_stranger` / foreign `team_id`). */
export const inspectSlackUser = async (options: {
  readonly apiUrl?: string;
  readonly botToken: string;
  readonly slackUserId: string;
  readonly fallbackTeamId: string | null;
  readonly fallbackIsBot?: boolean;
}): Promise<SlackUserProfile> => {
  if (options.fallbackIsBot === true) {
    return { verified: true, userTeamId: options.fallbackTeamId, isBot: true, isStranger: false, deleted: false };
  }
  const info = await slackUserInfo({
    ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    token: options.botToken,
    userId: options.slackUserId,
  });
  if (!info.ok) {
    return {
      verified: false,
      retryable: isRetryableSlackLookupError(info.error.code),
      errorCode: info.slackError ?? info.error.code,
    };
  }
  return {
    verified: true,
    userTeamId: info.value.teamId === "" ? options.fallbackTeamId : info.value.teamId,
    isBot: info.value.isBot,
    isStranger: info.value.isStranger,
    deleted: info.value.deleted,
  };
};

const sendConnectPromptOnce = async (
  deps: Pick<SlackInteractionsDeps, "prompts" | "publicUrl" | "apiUrl">,
  input: {
    readonly installationId: SlackInstallationId;
    readonly workspaceName: string | null;
    readonly botToken: string;
    readonly slackUserId: string;
    readonly channelId: string | null;
    readonly threadTs: string | null;
  },
): Promise<boolean> => {
  const dedupeKey = `${input.installationId}:${input.channelId ?? "dm"}:${input.threadTs ?? "root"}:${input.slackUserId}`;
  if (!deps.prompts.markConnectPrompted(dedupeKey)) {
    return false;
  }
  const rendered = renderConnectPrompt({
    workspaceName: input.workspaceName,
    connectUrl: `${deps.publicUrl.replace(/\/+$/, "")}/account`,
  });
  const apiOpts = { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: input.botToken };
  if (input.channelId !== null && !input.channelId.startsWith("D")) {
    await slackPostEphemeral(apiOpts, {
      channel: input.channelId,
      user: input.slackUserId,
      ...(input.threadTs === null ? {} : { threadTs: input.threadTs }),
      text: rendered.text,
      blocks: rendered.blocks,
    });
  } else {
    await slackPostMessage(apiOpts, {
      channel: input.channelId ?? input.slackUserId,
      ...(input.threadTs === null ? {} : { threadTs: input.threadTs }),
      text: rendered.text,
      blocks: rendered.blocks,
      mrkdwn: true,
      unfurlLinks: false,
      unfurlMedia: false,
    });
  }
  return true;
};

/** Checks project read access + `authorized_users` audience check on a `NeedsYouItem` (F-172/c3). */
const isAuthorizedForItem = (
  scope: MemberScope,
  item: {
    readonly organizationId: string;
    readonly projectId: string;
    readonly audience: DbEnum.NeedsYouAudience;
    readonly task: {
      readonly driverMemberId: string | null;
      readonly project: { readonly id: string; readonly access: DbEnum.ProjectAccess };
    };
  },
): boolean => {
  const organizationId = organizationIdSchema.parse(item.organizationId);
  const projectId = projectIdSchema.parse(item.projectId);
  if (!requireProjectAccess(scope, { id: projectId, organizationId, access: item.task.project.access }, "read").ok) {
    return false;
  }
  if (item.audience === "driver" && item.task.driverMemberId !== null && item.task.driverMemberId !== scope.memberId) {
    return false;
  }
  return true;
};

// ---------- Block Actions handler (F-172/c3, c4, c5; F-169/c4) ----------

type BlockActionsEvent = Extract<JobPayload<"slack.inbound">["event"], { readonly kind: "block_actions" }>;
type ViewSubmissionEvent = Extract<JobPayload<"slack.inbound">["event"], { readonly kind: "view_submission" }>;

export const handleSlackBlockAction = async (
  deps: SlackInteractionsDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly installationId: SlackInstallationId;
    readonly event: BlockActionsEvent;
  },
): Promise<SlackInteractionResult> => {
  const installation = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId: input.organizationId, state: "active" },
    select: { id: true, teamId: true, teamName: true, botTokenSecretRef: true },
  });
  if (installation?.teamId === null || installation === null) {
    return { outcome: "ignored", reason: "installation-not-active" };
  }
  const botToken = await readSlackSecret(deps.secretStore, input.organizationId, installation.botTokenSecretRef);
  if (botToken === null) {
    return { outcome: "ignored", reason: "missing-bot-token" };
  }

  const userProfile = await inspectSlackUser({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    botToken,
    slackUserId: input.event.slackUserId,
    fallbackTeamId: input.event.userTeamId,
  });
  if (!userProfile.verified) {
    if (userProfile.retryable) {
      throw new Error(`slack users.info transient failure (${userProfile.errorCode})`);
    }
    deps.logger.warn("slack.user-info.unverified", {
      organizationId: input.organizationId,
      installationId: input.installationId,
      surface: "block_actions",
      errorCode: userProfile.errorCode,
    });
    return { outcome: "refused", reason: "user-unverified" };
  }

  // Connect button triggers standardized app authentication even before a link exists (`F-168/c2`).
  if (input.event.actionId === SLACK_ACTION_IDS.connectStart) {
    if (
      userProfile.isBot ||
      userProfile.deleted ||
      userProfile.isStranger ||
      userProfile.userTeamId !== installation.teamId
    ) {
      const reason = userProfile.isBot ? "bot" : userProfile.deleted ? "deleted" : "outsider";
      await auditIgnoredExternal(deps, {
        organizationId: input.organizationId,
        installationId: input.installationId,
        reason,
        surface: "block_actions",
      });
      return { outcome: "ignored", reason };
    }
    const created = await createSlackLinkState(
      { db: deps.db, clock: deps.clock },
      {
        kind: "slack",
        organizationId: input.organizationId,
        installationId: input.installationId,
        slackUserId: input.event.slackUserId,
      },
    );
    if (!created.ok) {
      return { outcome: "refused", reason: created.error };
    }
    const authUrl = `${deps.publicUrl.replace(/\/+$/, "")}/account/slack/link?state=${encodeURIComponent(created.state)}`;
    await slackRequestUserAuth(
      { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
      {
        userId: input.event.slackUserId,
        authUrl,
        ...(input.event.triggerId === null ? {} : { triggerId: input.event.triggerId }),
      },
    );
    return { outcome: "auth-requested" };
  }

  const actor = await resolveSlackActor(deps.db, {
    organizationId: input.organizationId,
    installationId: input.installationId,
    installationTeamId: installation.teamId,
    slackUserId: input.event.slackUserId,
    userTeamId: userProfile.userTeamId,
    isBot: userProfile.isBot,
    isStranger: userProfile.isStranger,
    deleted: userProfile.deleted,
  });

  if (actor.kind === "ignored") {
    await auditIgnoredExternal(deps, {
      organizationId: input.organizationId,
      installationId: input.installationId,
      reason: actor.reason,
      surface: "block_actions",
    });
    return { outcome: "ignored", reason: actor.reason };
  }

  if (actor.kind === "unlinked") {
    const prompted = await sendConnectPromptOnce(deps, {
      installationId: input.installationId,
      workspaceName: installation.teamName,
      botToken,
      slackUserId: input.event.slackUserId,
      channelId: input.event.channelId,
      threadTs: input.event.threadTs,
    });
    return prompted ? { outcome: "prompted-connect" } : { outcome: "ignored", reason: "already-prompted-connect" };
  }

  // 1. DM project picker click (F-169/c4, Q400)
  if (input.event.actionId.startsWith(SLACK_ACTION_IDS.projectPickerSelectPrefix)) {
    const parsed = input.event.actionValue === null ? null : parseProjectPickerButtonValue(input.event.actionValue);
    if (parsed?.promptId === undefined) {
      return { outcome: "refused", reason: "invalid-picker-payload" };
    }
    const parsedProjectId = projectIdSchema.safeParse(parsed.projectId);
    if (!parsedProjectId.success) {
      return { outcome: "refused", reason: "invalid-payload" };
    }
    const projectId = parsedProjectId.data;
    const draft = deps.prompts.takePendingDm(parsed.promptId);
    if (draft?.memberId !== actor.memberId || draft.organizationId !== input.organizationId) {
      return { outcome: "refused", reason: "picker-expired" };
    }
    const started = await deps.db.$transaction(async (tx) => {
      const res = await createPromptTask(
        { tx, scope: actor.scope, jobs: deps.jobs, notices: deps.notices, audit: deps.audit, clock: deps.clock },
        { projectId, prompt: draft.prompt, kind: draft.taskKind },
      );
      if (!res.ok) {
        return res;
      }
      await tx.slackTaskThread.create({
        data: {
          organizationId: input.organizationId,
          projectId,
          taskId: res.taskId,
          installationId: input.installationId,
          slackChannelId: draft.channelId,
          threadTs: draft.threadTs,
          originKind: "dm",
          statusMessageTs: draft.pickerMessageTs,
          lastCaughtUpTs: draft.threadTs,
        },
      });
      await deps.audit.recordInTx(tx, {
        organizationId: input.organizationId,
        projectId,
        actor: { kind: "member", id: actor.memberId },
        action: "slack.command",
        entity: "task",
        entityId: res.taskId,
        data: { kind: draft.taskKind, origin: "dm-picker", installationId: input.installationId },
      });
      return res;
    });
    if (!started.ok) {
      return { outcome: "refused", reason: started.error };
    }
    if (deps.linkedDocs !== undefined && draft.prompt.trim() !== "") {
      try {
        await prefetchLinkedDocsForPromptMessage(deps.linkedDocs, {
          organizationId: input.organizationId,
          projectId,
          taskId: started.taskId,
          origin: "slack_prompt",
          text: draft.prompt,
        });
      } catch (error: unknown) {
        deps.logger.warn("slack.linked-docs.prefetch-failed", {
          organizationId: input.organizationId,
          projectId,
          taskId: started.taskId,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    await deps.statusUpdater.flushTask(input.organizationId, started.taskId);
    return { outcome: "started", taskId: started.taskId, taskKind: draft.taskKind };
  }

  // 2. "Answer…" modal button (F-172/c5)
  if (input.event.actionId === SLACK_ACTION_IDS.needsYouAnswerModal) {
    const parsed = input.event.actionValue === null ? null : parseNeedsYouButtonValue(input.event.actionValue);
    if (parsed === null || input.event.triggerId === null) {
      return { outcome: "refused", reason: "missing-trigger-or-item" };
    }
    const parsedItemId = needsYouItemIdSchema.safeParse(parsed.item);
    if (!parsedItemId.success) {
      return { outcome: "refused", reason: "invalid-payload" };
    }
    const itemId = parsedItemId.data;
    const item = await deps.db.needsYouItem.findFirst({
      where: { id: itemId, organizationId: input.organizationId },
      include: {
        task: {
          select: {
            id: true,
            title: true,
            driverMemberId: true,
            project: { select: { id: true, access: true } },
          },
        },
      },
    });
    if (item?.state !== "open" || item.questionId === null) {
      return { outcome: "refused", reason: "item-not-open" };
    }
    if (!isAuthorizedForItem(actor.scope, item)) {
      return { outcome: "refused", reason: "unauthorized" };
    }
    const details = await loadQuestionDetails(deps.db, item.task.id, item.questionId);
    const view = renderAnswerModal({
      needsYouItemId: item.id,
      question: details?.message ?? item.summary ?? "Answer the agent's question:",
      taskTitle: item.task.title,
      ...(input.event.channelId === null ? {} : { channelId: input.event.channelId }),
      ...(input.event.threadTs === null ? {} : { threadTs: input.event.threadTs }),
      ...(input.event.messageTs === null ? {} : { cardMessageTs: input.event.messageTs }),
    });
    const opened = await slackOpenView(
      { ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }), token: botToken },
      { triggerId: input.event.triggerId, view },
    );
    if (!opened.ok) {
      deps.logger.warn("slack.views-open.failed", {
        organizationId: input.organizationId,
        itemId,
        code: opened.slackError ?? opened.error.code,
      });
      return { outcome: "refused", reason: opened.slackError ?? opened.error.code };
    }
    return { outcome: "modal-opened", itemId, viewId: opened.value.viewId };
  }

  // 3. Direct needs-you answer button (approval / question select option / plan) (F-172/c3, c4)
  if (input.event.actionId.startsWith(SLACK_ACTION_IDS.needsYouRespondPrefix)) {
    const parsed = input.event.actionValue === null ? null : parseNeedsYouButtonValue(input.event.actionValue);
    if (parsed === null) {
      return { outcome: "refused", reason: "invalid-button-value" };
    }
    const parsedItemId = needsYouItemIdSchema.safeParse(parsed.item);
    if (!parsedItemId.success) {
      return { outcome: "refused", reason: "invalid-payload" };
    }
    const itemId = parsedItemId.data;
    const item = await deps.db.needsYouItem.findFirst({
      where: { id: itemId, organizationId: input.organizationId },
      include: {
        task: {
          select: {
            id: true,
            title: true,
            driverMemberId: true,
            project: { select: { id: true, access: true } },
          },
        },
      },
    });
    if (item?.state !== "open") {
      return { outcome: "refused", reason: "item-not-open" };
    }
    if (!isAuthorizedForItem(actor.scope, item)) {
      return { outcome: "refused", reason: "unauthorized" };
    }

    const answerDeps = {
      db: deps.db,
      jobs: deps.jobs,
      outbox: deps.outbox,
      notices: deps.notices,
      audit: deps.audit,
      clock: deps.clock,
      ...(deps.spendCap === undefined ? {} : { spendCap: deps.spendCap }),
      ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    };

    if (item.reason === "approval" && item.approvalId !== null) {
      const approval = await deps.db.approval.findUnique({
        where: { id: item.approvalId },
        select: { options: true },
      });
      const options = z.array(approvalOptionSchema).safeParse(approval?.options);
      const decision: "allow_once" | "allow_task" | "deny" | null =
        parsed.act === "approve"
          ? "allow_once"
          : parsed.act === "allow_task"
            ? "allow_task"
            : parsed.act === "deny"
              ? "deny"
              : null;
      const option = decision === null || !options.success ? undefined : options.data.find((candidate) => candidate.decision === decision);
      if (decision === null || option === undefined) {
        return { outcome: "refused", reason: "unknown-option" };
      }
      const res = await answerApproval(answerDeps, actor.scope, {
        approvalId: approvalIdSchema.parse(item.approvalId),
        decision,
        optionId: option.optionId,
        reason: null,
      });
      if (!res.ok) {
        return { outcome: "refused", reason: res.error };
      }
      const outcomeLabel = decision === "deny" ? "Denied" : decision === "allow_task" ? "Allowed for task" : "Approved";
      await syncNeedsYouThreadCard(deps, {
        organizationId: input.organizationId,
        itemId,
        change: "answered",
        outcomeLabel,
      });
      return { outcome: "answered", itemId };
    }

    if (item.reason === "question" && item.questionId !== null) {
      const details = await loadQuestionDetails(deps.db, item.task.id, item.questionId);
      const firstField = details?.fields[0];
      if (details === null || firstField?.type !== "select" || firstField.options === undefined) {
        return { outcome: "refused", reason: "question-not-selectable" };
      }
      const match = /^opt_(\d+)$/.exec(parsed.act);
      const optionIdx = match?.[1] === undefined ? -1 : Number.parseInt(match[1], 10);
      const picked = optionIdx >= 0 ? firstField.options[optionIdx] : undefined;
      if (picked === undefined) {
        return { outcome: "refused", reason: "unknown-option" };
      }
      const res = await answerQuestion(answerDeps, actor.scope, {
        taskId: taskIdSchema.parse(item.task.id),
        questionId: details.questionId,
        answers: { [firstField.id]: picked },
      });
      if (!res.ok) {
        return { outcome: "refused", reason: res.error };
      }
      await syncNeedsYouThreadCard(deps, {
        organizationId: input.organizationId,
        itemId,
        change: "answered",
        outcomeLabel: "Answered",
      });
      return { outcome: "answered", itemId };
    }

    if (item.reason === "plan" && parsed.act === "approve_plan") {
      const proposedRow = await deps.db.event.findFirst({
        where: { taskId: item.task.id, kind: "plan.proposed" },
        orderBy: { seq: "desc" },
        select: { payload: true },
      });
      const proposed = taskEventSchema.safeParse(proposedRow?.payload);
      if (!proposed.success || proposed.data.kind !== "plan.proposed") {
        return { outcome: "refused", reason: "no-plan" };
      }
      const res = await answerPlan(answerDeps, actor.scope, {
        taskId: taskIdSchema.parse(item.task.id),
        decision: "approve",
        entries: proposed.data.entries,
        message: proposed.data.message,
      });
      if (!res.ok) {
        return { outcome: "refused", reason: res.error };
      }
      await syncNeedsYouThreadCard(deps, {
        organizationId: input.organizationId,
        itemId,
        change: "answered",
        outcomeLabel: "Plan approved",
      });
      return { outcome: "answered", itemId };
    }

    return { outcome: "ignored", reason: "unsupported-action" };
  }

  return { outcome: "ignored", reason: "unknown-action-id" };
};

// ---------- View Submission handler (free-text Answer modal, F-172/c5) ----------

export const handleSlackViewSubmission = async (
  deps: SlackInteractionsDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly installationId: SlackInstallationId;
    readonly event: ViewSubmissionEvent;
  },
): Promise<SlackInteractionResult> => {
  if (input.event.callbackId !== SLACK_MODAL_CALLBACK_IDS.needsYouAnswer) {
    return { outcome: "ignored", reason: "unknown-callback-id" };
  }

  const installation = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId: input.organizationId, state: "active" },
    select: { id: true, teamId: true, botTokenSecretRef: true },
  });
  if (installation?.teamId === null || installation === null) {
    return { outcome: "ignored", reason: "installation-not-active" };
  }
  const botToken = await readSlackSecret(deps.secretStore, input.organizationId, installation.botTokenSecretRef);
  if (botToken === null) {
    return { outcome: "ignored", reason: "missing-bot-token" };
  }

  const userProfile = await inspectSlackUser({
    ...(deps.apiUrl === undefined ? {} : { apiUrl: deps.apiUrl }),
    botToken,
    slackUserId: input.event.slackUserId,
    fallbackTeamId: input.event.userTeamId,
  });
  if (!userProfile.verified) {
    if (userProfile.retryable) {
      throw new Error(`slack users.info transient failure (${userProfile.errorCode})`);
    }
    deps.logger.warn("slack.user-info.unverified", {
      organizationId: input.organizationId,
      installationId: input.installationId,
      surface: "view_submission",
      errorCode: userProfile.errorCode,
    });
    return { outcome: "refused", reason: "user-unverified" };
  }

  const actor = await resolveSlackActor(deps.db, {
    organizationId: input.organizationId,
    installationId: input.installationId,
    installationTeamId: installation.teamId,
    slackUserId: input.event.slackUserId,
    userTeamId: userProfile.userTeamId,
    isBot: userProfile.isBot,
    isStranger: userProfile.isStranger,
    deleted: userProfile.deleted,
  });

  if (actor.kind === "ignored") {
    await auditIgnoredExternal(deps, {
      organizationId: input.organizationId,
      installationId: input.installationId,
      reason: actor.reason,
      surface: "view_submission",
    });
    return { outcome: "ignored", reason: actor.reason };
  }
  if (actor.kind === "unlinked") {
    return { outcome: "refused", reason: "unlinked" };
  }

  const metadata = parseAnswerModalMetadata(input.event.privateMetadata);
  if (metadata === null) {
    return { outcome: "refused", reason: "invalid-metadata" };
  }
  const answerText = input.event.answerText.trim();
  if (answerText === "") {
    return { outcome: "refused", reason: "empty-answer" };
  }

  const parsedItemId = needsYouItemIdSchema.safeParse(metadata.item);
  if (!parsedItemId.success) {
    return { outcome: "refused", reason: "invalid-payload" };
  }
  const itemId = parsedItemId.data;
  const item = await deps.db.needsYouItem.findFirst({
    where: { id: itemId, organizationId: input.organizationId },
    include: {
      task: {
        select: {
          id: true,
          driverMemberId: true,
          project: { select: { id: true, access: true } },
        },
      },
    },
  });
  if (item?.state !== "open" || item.questionId === null) {
    return { outcome: "refused", reason: "item-not-open" };
  }
  if (!isAuthorizedForItem(actor.scope, item)) {
    return { outcome: "refused", reason: "unauthorized" };
  }

  const details = await loadQuestionDetails(deps.db, item.task.id, item.questionId);
  const firstField = details?.fields[0];
  if (details === null || firstField === undefined) {
    return { outcome: "refused", reason: "question-not-found" };
  }

  const answers: Record<string, string> = {};
  const other: string[] = [];
  for (const field of details.fields) {
    answers[field.id] = answerText;
    if (field.type === "select" && !(field.options ?? []).includes(answerText)) {
      other.push(field.id);
    }
  }

  const res = await answerQuestion(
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
      taskId: taskIdSchema.parse(item.task.id),
      questionId: details.questionId,
      answers,
      ...(other.length === 0 ? {} : { other }),
    },
  );
  if (!res.ok) {
    return { outcome: "refused", reason: res.error };
  }

  await syncNeedsYouThreadCard(deps, {
    organizationId: input.organizationId,
    itemId,
    change: "answered",
    outcomeLabel: "Answered",
  });
  return { outcome: "answered", itemId };
};
