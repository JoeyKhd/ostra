import { Prisma, agentProfileRoleToDb, mapTask } from "@ostra/db";
import type { DbEnum, Tx } from "@ostra/db";
import {
  agentProfileIdSchema,
  connectionIdSchema,
  draftIdSchema,
  draftImageIdSchema,
  projectIdSchema,
  refineDraftSchema,
  sessionIdSchema,
  taskIdSchema,
  ticketWriteIdSchema,
} from "@ostra/protocol";
import type {
  AgentProfileId,
  MemberId,
  OrganizationId,
  ProjectId,
  RefineDraft,
  TaskId,
} from "@ostra/protocol";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import { CLAUDE_CODE_PROFILE_ADAPTER } from "../claude/setup.ts";
import { parseBoardMapping } from "../tickets/board-mapping.ts";
import { ticketWriteKey } from "../tickets/contracts.ts";
import { BUILT_IN_PROFILE_ADAPTER, ensureBuiltInAgentProfile } from "./agent-profiles.ts";
import type { UseCaseResult } from "./common.ts";
import type {
  ApplyDraft,
  CreateTicketFromDraft,
  EditDraft,
  M6Deps,
  M6TxDeps,
  MarkTicketReady,
  SaveDraft,
  SeedBuiltInProfiles,
} from "./m6-signatures.ts";
import type { AddAttachmentToDraft } from "./m8-preview-signatures.ts";
import { handInMoveDeps, stallWithoutHandInInTx } from "./hand-in-rests.ts";
import type { HandInSettled, HandInTaskRow, SettleHandInDeps } from "./hand-in-rests.ts";
import { moveTaskInTx } from "./moves.ts";
import { createTicketForTask } from "./tickets.ts";
import { draftAsDescription } from "../prompts/m6.ts";
import { createNeedsYouItemInTx, resolveNeedsYouItemsInTx } from "./needs-you-items.ts";
import { appendServerEvent } from "./server-events.ts";

// Refine drafts (F-099, F-036, ADR 0028 amended; milestone 6's ticket 15). A refine task's agent
// hands in its draft of the ticket through the sidecar's `submit_draft` (`saveDraft`, one version
// each call); at the turn's end, a draft from that turn puts the task in front of its owner
// (`draft_ready`: the driver, else the project's members). A member edits it (`editDraft`, a new
// version), then "Update ticket" (`applyDraft`: the tracker writes go out through `draft.apply`,
// once per version) or "Mark ready" (`markTicketReady`: the board's `ready` status, through
// milestone 2's ticket outbox). Either moves the task to done. Nothing of a draft reaches the
// tracker before a member acts, and a draft's text never reaches a log line.

/** How many versions one refine task's drafts may have: the agent's and the members' (a working value). */
export const DRAFT_VERSIONS_MAX = 50;

/** An image of a draft, at most: milestone 2's ticket-image cap (spec section 5.4, `OSTRA_DRAFT_IMAGES_MAX`). */
export const DRAFT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** The built-in profiles' names, as the panel shows them. */
export const BUILT_IN_REFINE_NAME = "Refine";
export const BUILT_IN_REVIEW_NAME = "Review";

const BUILT_IN_INSTRUCTIONS = {
  refine: "Read the ticket and the code, then hand in a draft of the ticket. Change no file.",
  review: "Read the pull requests against the ticket, then hand in your findings. Change no file.",
} as const;

// ---------- the built-in Refine and Review profiles ----------

/**
 * `profiles.seed-built-in`: the organization's built-in Refine and Review profiles, on the model of
 * its built-in OpenCode profile (the organization's default), and each project's default for those
 * kinds where it has none of its own (none set, or the generic built-in). Idempotent.
 */
export const seedBuiltInProfiles: SeedBuiltInProfiles = (deps, input) =>
  ensureBuiltInKindProfilesInTx(deps.tx, input.organizationId);

/** `seedBuiltInProfiles`'s body, for the first admin's seeding and a new organization's, in their transaction. */
export const ensureBuiltInKindProfilesInTx = async (
  tx: Tx,
  organizationId: OrganizationId,
): Promise<{
  readonly refine: AgentProfileId;
  readonly review: AgentProfileId;
  readonly created: number;
}> => {
  const openCodeId = await ensureBuiltInAgentProfile(tx, organizationId);
  const base = await tx.agentProfile.findUniqueOrThrow({
    where: { id: openCodeId },
    select: {
      modelId: true,
      modelCatalogId: true,
      modelCustomName: true,
      providerId: true,
      effort: true,
    },
  });
  const baseHasModel = base.modelId !== null || base.modelCatalogId !== null || base.modelCustomName !== null;
  const claudeSubBase = baseHasModel
    ? null
    : await tx.agentProfile.findFirst({
        where: {
          organizationId,
          builtIn: true,
          adapter: CLAUDE_CODE_PROFILE_ADAPTER,
          paidBy: "member_subscription",
          archivedAt: null,
        },
        select: {
          adapter: true,
          paidBy: true,
          modelId: true,
          modelCatalogId: true,
          modelCustomName: true,
          providerId: true,
          effort: true,
        },
      });
  const seedSource =
    claudeSubBase !== null && (claudeSubBase.modelCatalogId !== null || claudeSubBase.modelCustomName !== null)
      ? claudeSubBase
      : { adapter: BUILT_IN_PROFILE_ADAPTER, paidBy: "key" as const, ...base };
  let created = 0;
  const ensure = async (kind: "refine" | "review"): Promise<AgentProfileId> => {
    const dbRole = agentProfileRoleToDb[kind];
    const targetName = kind === "refine" ? BUILT_IN_REFINE_NAME : BUILT_IN_REVIEW_NAME;
    const backfillModel = async (id: string): Promise<void> => {
      await tx.agentProfile.updateMany({
        where: { id, modelId: null, modelCatalogId: null, modelCustomName: null },
        data: {
          adapter: seedSource.adapter,
          paidBy: seedSource.paidBy,
          modelId: seedSource.modelId,
          modelCatalogId: seedSource.modelCatalogId,
          modelCustomName: seedSource.modelCustomName,
          providerId: seedSource.providerId,
        },
      });
    };
    const existing = await tx.agentProfile.findFirst({
      where: { organizationId, builtInKind: kind },
      orderBy: { createdAt: "asc" },
      select: { id: true, role: true },
    });
    if (existing !== null) {
      if (existing.role !== dbRole) {
        await tx.agentProfile.update({ where: { id: existing.id }, data: { role: dbRole } });
      }
      // Seeded before the admin picked the default model: it takes the model now.
      await backfillModel(existing.id);
      return agentProfileIdSchema.parse(existing.id);
    }
    const byName = await tx.agentProfile.findFirst({
      where: { organizationId, name: targetName },
      select: { id: true, builtIn: true, builtInKind: true },
    });
    if (byName !== null && byName.builtIn && byName.builtInKind === null) {
      await tx.agentProfile.update({
        where: { id: byName.id },
        data: { builtInKind: kind, role: dbRole },
      });
      await backfillModel(byName.id);
      return agentProfileIdSchema.parse(byName.id);
    }
    let uniqueName = targetName;
    if (byName !== null) {
      const candidates = [`${targetName} (built-in)`, `${targetName} (${kind})`];
      let chosen: string | null = null;
      for (const candidate of candidates) {
        const clash = await tx.agentProfile.findFirst({ where: { organizationId, name: candidate }, select: { id: true } });
        if (clash === null) {
          chosen = candidate;
          break;
        }
      }
      let suffix = 2;
      while (chosen === null) {
        const candidate = `${targetName} (built-in ${String(suffix)})`;
        const clash = await tx.agentProfile.findFirst({ where: { organizationId, name: candidate }, select: { id: true } });
        if (clash === null) {
          chosen = candidate;
        }
        suffix += 1;
      }
      uniqueName = chosen;
    }
    const row = await tx.agentProfile.create({
      data: {
        organizationId,
        name: uniqueName,
        adapter: seedSource.adapter,
        paidBy: seedSource.paidBy,
        builtInKind: kind,
        role: dbRole,
        instructions: BUILT_IN_INSTRUCTIONS[kind],
        modelId: seedSource.modelId,
        modelCatalogId: seedSource.modelCatalogId,
        modelCustomName: seedSource.modelCustomName,
        providerId: seedSource.providerId,
        effort: seedSource.effort,
      },
      select: { id: true },
    });
    created += 1;
    return agentProfileIdSchema.parse(row.id);
  };
  const refine = await ensure("refine");
  const review = await ensure("review");
  await tx.project.updateMany({
    where: {
      organizationId,
      OR: [{ defaultRefineProfileId: null }, { defaultRefineProfileId: openCodeId }],
    },
    data: { defaultRefineProfileId: refine },
  });
  await tx.project.updateMany({
    where: {
      organizationId,
      OR: [{ defaultReviewProfileId: null }, { defaultReviewProfileId: openCodeId }],
    },
    data: { defaultReviewProfileId: review },
  });
  return { refine, review, created };
};

/** The built-in profile of a kind, if the organization has it yet. */
export const builtInProfileOfKindInTx = async (
  tx: Tx,
  organizationId: OrganizationId,
  kind: "refine" | "review",
): Promise<AgentProfileId | null> => {
  const row = await tx.agentProfile.findFirst({
    where: { organizationId, builtInKind: kind, role: agentProfileRoleToDb[kind], archivedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return row === null ? null : agentProfileIdSchema.parse(row.id);
};

// ---------- the agent's draft ----------

/** A draft's typed fields as the row stores them. */
const draftColumns = (draft: RefineDraft) => ({
  description: draft.description,
  acceptanceCriteria: [...draft.acceptanceCriteria],
  edgeCases: [...draft.edgeCases],
  openQuestions: [...draft.openQuestions],
  subTickets: draft.subTickets.map((sub) => ({ title: sub.title, description: sub.description })),
  ...(draft.proposedTickets === undefined
    ? { proposedTickets: Prisma.DbNull }
    : {
        proposedTickets: draft.proposedTickets.map((item) => ({
          draftItemKey: item.draftItemKey,
          title: item.title,
          description: item.description,
          acceptanceCriteria: [...item.acceptanceCriteria],
          edgeCases: [...item.edgeCases],
          openQuestions: [...item.openQuestions],
          sourceActionItem: item.sourceActionItem,
          ...(item.suggestedAssigneeEmail === undefined ? {} : { suggestedAssigneeEmail: item.suggestedAssigneeEmail }),
          ...(item.priority === undefined ? {} : { priority: item.priority }),
          ...(item.type === undefined ? {} : { type: item.type }),
        })),
      }),
});

/** A stored version, read back through the protocol's schema. */
export const draftOfRow = (row: {
  readonly description: string;
  readonly acceptanceCriteria: unknown;
  readonly edgeCases: unknown;
  readonly openQuestions: unknown;
  readonly subTickets: unknown;
  readonly proposedTickets?: unknown;
}): RefineDraft | null => {
  const parsed = refineDraftSchema.safeParse({
    description: row.description,
    acceptanceCriteria: row.acceptanceCriteria,
    edgeCases: row.edgeCases,
    openQuestions: row.openQuestions,
    subTickets: row.subTickets,
    ...(row.proposedTickets === null || row.proposedTickets === undefined ? {} : { proposedTickets: row.proposedTickets }),
  });
  return parsed.success ? parsed.data : null;
};

const nextVersionInTx = async (tx: Tx, taskId: string): Promise<number> => {
  const latest = await tx.refineDraft.findFirst({
    where: { taskId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  return (latest?.version ?? 0) + 1;
};

/** `POST /runner/v1/tasks/:taskId/draft`'s use case: a refine task's next version, from its agent. */
export const saveDraft: SaveDraft = async (deps, input) => {
  const { tx } = deps;
  const locked = await tx.$queryRaw<
    readonly unknown[]
  >`SELECT 1 FROM "task" WHERE "id" = ${input.taskId} AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  if (locked.length === 0) {
    return { ok: false, error: "wrong-kind", message: "No such task" };
  }
  const task = await tx.task.findUniqueOrThrow({
    where: { id: input.taskId },
    select: { id: true, kind: true, source: true, projectId: true },
  });
  if (task.kind !== "refine") {
    return { ok: false, error: "wrong-kind", message: "Only a refine task hands in a draft" };
  }
  const draft = refineDraftSchema.safeParse(input.draft);
  if (!draft.success) {
    return { ok: false, error: "invalid", message: "The draft doesn't fit the draft's shape" };
  }
  if (task.source === "meeting_note" && (draft.data.proposedTickets === undefined || draft.data.proposedTickets.length === 0)) {
    return { ok: false, error: "invalid", message: "A meeting refine draft must include proposedTickets" };
  }
  const version = await nextVersionInTx(tx, task.id);
  if (version > DRAFT_VERSIONS_MAX) {
    return {
      ok: false,
      error: "limit-reached",
      message: `The task has ${String(DRAFT_VERSIONS_MAX)} drafts already`,
    };
  }
  const projectId = projectIdSchema.parse(task.projectId);
  const row = await tx.refineDraft.create({
    data: {
      organizationId: input.organizationId,
      projectId,
      taskId: task.id,
      version,
      source: "agent",
      ...draftColumns(draft.data),
    },
    select: { id: true },
  });
  const draftId = draftIdSchema.parse(row.id);
  const session = await tx.session.findFirst({
    where: { taskId: task.id },
    orderBy: { startedAt: "desc" },
    select: { id: true },
  });
  if (session !== null) {
    await appendServerEvent(tx, {
      organizationId: input.organizationId,
      projectId,
      taskId: input.taskId,
      sessionId: sessionIdSchema.parse(session.id),
      at: deps.clock.now(),
      // Milestone 10 (F-151): the draft's counts, for the refine task's result line. Counts only.
      event: {
        kind: "draft.submitted",
        draftId,
        version,
        acceptanceCriteria: draft.data.acceptanceCriteria.length,
        subTickets: draft.data.subTickets.length,
      },
    });
  }
  await deps.notices.emitInTx(tx, {
    organizationId: input.organizationId,
    projectId,
    entity: "task",
    entityId: input.taskId,
  });
  return { ok: true, draftId, version };
};

/** The words of the item a draft that never came raises. Never the agent's own words. */
export const DRAFT_NOT_HANDED_IN = "The session ended before it handed in its draft. Carry on to finish it.";

/** What ended for a refine task: a turn, by its `session.saved` (its seq), or its session. */
export type RefineTaskEnd = { readonly ended: "turn"; readonly savedSeq: number } | { readonly ended: "session" };

/** Whether the turn that `savedSeq` saved handed in a draft: a `draft.submitted` since the save before it. */
const draftOfTurnInTx = async (tx: Tx, taskId: TaskId, savedSeq: number): Promise<boolean> => {
  const before = await tx.event.findFirst({
    where: { taskId, kind: "session.saved", seq: { lt: savedSeq } },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  const submitted = await tx.event.findFirst({
    where: { taskId, kind: "draft.submitted", seq: { gt: before?.seq ?? 0, lt: savedSeq } },
    select: { seq: true },
  });
  return submitted !== null;
};

/**
 * Settles a running refine task after its turn's save or its session's end, in the caller's
 * transaction and the task's lock (F-099, F-036; the stuck refine, 2026-11-23), by the rule every
 * refine and review task follows (hand-in-rests.ts):
 *
 * - a draft from this turn, or an earlier one no member has taken yet (a member's message to it
 *   answered without a new one): it's in front of its owner (`draft_ready`: the driver, else the
 *   project's members);
 * - its latest draft taken (Update ticket, Mark ready, Create ticket), so a member's message to the
 *   done task was all its turn answered: nothing left to do, it rests as done;
 * - no draft yet: after a turn it runs on, its box warm, so a member's message still reaches its
 *   agent; once its session ends, it needs its driver (`stalled`), one click from carrying on.
 *
 * `null` for any other task, or one not running.
 */
export const settleRefineTaskInTx = async (
  deps: SettleHandInDeps,
  tx: Tx,
  task: HandInTaskRow,
  end: RefineTaskEnd,
): Promise<HandInSettled | null> => {
  if (task.kind !== "refine" || task.state !== "running") {
    return null;
  }
  const thisTurn = end.ended === "turn" && (await draftOfTurnInTx(tx, task.id, end.savedSeq));
  const latest = await latestDraftInTx(tx, task.id);
  const taken = latest !== null && (latest.appliedAt !== null || latest.readyAt !== null);
  if (thisTurn || (latest !== null && !taken)) {
    const moved = await moveTaskInTx(handInMoveDeps(deps, tx), task, { type: "draft_handed_in" });
    if (moved) {
      await createNeedsYouItemInTx(deps, tx, {
        organizationId: task.organizationId,
        projectId: task.projectId,
        taskId: task.id,
        reason: "draft_ready",
        audience: task.driverMemberId === null ? "project_members" : "driver",
      });
    }
    deps.logger?.info("refine.draft-ready", { taskId: task.id, version: latest?.version ?? null, thisTurn, ended: end.ended, moved });
    return "needs-you";
  }
  if (taken) {
    const moved = await moveTaskInTx(handInMoveDeps(deps, tx), task, { type: "nothing_to_hand_in" });
    deps.logger?.info("refine.rests", { taskId: task.id, version: latest.version, ended: end.ended, moved });
    return "done";
  }
  if (end.ended === "turn") {
    return "running";
  }
  const moved = await stallWithoutHandInInTx(deps, tx, task, DRAFT_NOT_HANDED_IN);
  deps.logger?.info("refine.not-handed-in", { taskId: task.id, moved });
  return "needs-you";
};

// ---------- a member's edit and their actions ----------

type DraftTask = {
  readonly id: TaskId;
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly ticketId: string | null;
  readonly boardId: string | null;
  /** The task is done: its draft went to the tracker, and nothing more changes it (ticket 27). */
  readonly done: boolean;
  readonly source: DbEnum.TaskSource;
  readonly title: string;
};

/** What a member's draft action gets once the task is done (ticket 27): reopen it first. */
const DONE_MESSAGE = "This refine task is done: reopen it to change its draft";

/** The refine task, locked, and the scope's right to it: any member who can open its project. */
const lockRefineTaskInTx = async (
  tx: Tx,
  scope: MemberScope,
  taskId: TaskId,
): Promise<
  | { readonly ok: true; readonly task: DraftTask }
  | { readonly ok: false; readonly error: "forbidden" | "not-found"; readonly message: string }
> => {
  const locked = await tx.$queryRaw<
    readonly unknown[]
  >`SELECT 1 FROM "task" WHERE "id" = ${taskId} AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
  const task =
    locked.length === 0
      ? null
      : await tx.task.findUnique({
          where: { id: taskId },
          select: {
            id: true,
            kind: true,
            projectId: true,
            ticketId: true,
            boardId: true,
            state: true,
            source: true,
            title: true,
            project: { select: { access: true } },
          },
        });
  if (task?.kind !== "refine") {
    return { ok: false, error: "not-found", message: "No such refine task" };
  }
  const projectId = projectIdSchema.parse(task.projectId);
  const access = requireProjectAccess(
    scope,
    { id: projectId, organizationId: scope.organizationId, access: task.project.access },
    "read",
  );
  if (!access.ok) {
    return access.code === "not-found"
      ? { ok: false, error: "not-found", message: "No such refine task" }
      : { ok: false, error: "forbidden", message: "You may not change this draft" };
  }
  return {
    ok: true,
    task: {
      id: taskIdSchema.parse(task.id),
      organizationId: scope.organizationId,
      projectId,
      ticketId: task.ticketId,
      boardId: task.boardId,
      done: task.state === "done",
      source: task.source,
      title: task.title,
    },
  };
};

const latestDraftInTx = (tx: Tx, taskId: string) =>
  tx.refineDraft.findFirst({ where: { taskId }, orderBy: { version: "desc" } });

/** A member's version of the draft, on the latest one they read (`baseVersion`). */
export const editDraft: EditDraft = (deps, scope, input) =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    const latest = await latestDraftInTx(tx, found.task.id);
    if (latest?.version !== input.baseVersion) {
      return {
        ok: false,
        error: "conflict",
        message: "The draft changed since you opened it: reload it",
      };
    }
    const draft = refineDraftSchema.safeParse(input.draft);
    if (!draft.success) {
      return {
        ok: false,
        error: "invalid-input",
        message: "The draft doesn't fit the draft's shape",
      };
    }
    // One member version per editing session (ticket 34, open point 1): the panel saves a second after
    // typing stops, so the member's own latest version, unapplied and with nothing written after it,
    // takes the edit in place instead of a new version per pause.
    if (latest.source === "member" && latest.editedByMemberId === scope.memberId && latest.appliedAt === null && latest.readyAt === null) {
      await tx.refineDraft.update({ where: { id: latest.id }, data: draftColumns(draft.data) });
      await deps.notices.emitInTx(tx, {
        organizationId: scope.organizationId,
        projectId: found.task.projectId,
        entity: "task",
        entityId: found.task.id,
      });
      return { ok: true, draftId: draftIdSchema.parse(latest.id), version: latest.version };
    }
    if (latest.version + 1 > DRAFT_VERSIONS_MAX) {
      return {
        ok: false,
        error: "conflict",
        message: `The task has ${String(DRAFT_VERSIONS_MAX)} drafts already`,
      };
    }
    const row = await tx.refineDraft.create({
      data: {
        organizationId: scope.organizationId,
        projectId: found.task.projectId,
        taskId: found.task.id,
        version: latest.version + 1,
        source: "member",
        editedByMemberId: scope.memberId,
        ...draftColumns(draft.data),
      },
      select: { id: true, version: true },
    });
    // The images stay with the draft: the new version carries the ones the old one had.
    const images = await tx.refineDraftImage.findMany({
      where: { draftId: latest.id },
      select: { blobId: true, name: true, contentType: true, size: true },
    });
    if (images.length > 0) {
      await tx.refineDraftImage.createMany({
        data: images.map((image) => ({
          ...image,
          organizationId: scope.organizationId,
          projectId: found.task.projectId,
          draftId: row.id,
        })),
      });
    }
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "draft.edited",
      entity: "task",
      entityId: found.task.id,
      data: { version: row.version },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, draftId: draftIdSchema.parse(row.id), version: row.version };
  });

/** An image a member adds to the latest version: a blob already stored (milestone 2's), at most `max` a draft. */
export const addDraftImage = (
  deps: Pick<M6TxDeps, "notices"> & {
    readonly db: { readonly $transaction: <T>(run: (tx: Tx) => Promise<T>) => Promise<T> };
  },
  scope: MemberScope,
  input: {
    readonly taskId: TaskId;
    readonly blobId: string;
    readonly name: string;
    readonly contentType: string;
    readonly size: number;
  },
  limits: { readonly max: number },
): Promise<
  UseCaseResult<
    { readonly version: number; readonly imageId: string },
    "forbidden" | "not-found" | "limit-reached" | "task-done"
  >
> =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    const latest = await latestDraftInTx(tx, found.task.id);
    const blob = await tx.blob.findFirst({
      where: { id: input.blobId, organizationId: scope.organizationId },
      select: { id: true },
    });
    if (latest === null || blob === null) {
      return { ok: false, error: "not-found", message: "No such draft or file" };
    }
    if ((await tx.refineDraftImage.count({ where: { draftId: latest.id } })) >= limits.max) {
      return {
        ok: false,
        error: "limit-reached",
        message: `A draft holds at most ${String(limits.max)} images`,
      };
    }
    const image = await tx.refineDraftImage.create({
      select: { id: true },
      data: {
        organizationId: scope.organizationId,
        projectId: found.task.projectId,
        draftId: latest.id,
        blobId: blob.id,
        name: input.name.slice(0, 200),
        contentType: input.contentType.slice(0, 100),
        size: input.size,
      },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, version: latest.version, imageId: image.id };
  });

/** A draft's images at most when no setting is given: `OSTRA_DRAFT_IMAGES_MAX`'s default. */
const DRAFT_IMAGES_MAX_DEFAULT = 10;

/**
 * "Add to draft" (F-099, F-121; milestone 8's ticket 15): a screenshot the refine task's own box
 * took, among its latest draft's images, so "Update ticket" attaches it to the tracker as any
 * draft image. The same people as `addDraftImage`; the blob is the attachment's, which the task
 * owns already, so nothing is copied. Adding one twice answers the image it made.
 */
export const addAttachmentToDraft: AddAttachmentToDraft = (deps, scope, input, limits = { max: DRAFT_IMAGES_MAX_DEFAULT }) =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    const latest = await latestDraftInTx(tx, found.task.id);
    if (latest?.id !== input.draftId) {
      return { ok: false, error: "not-found", message: "No such draft: a screenshot goes on the draft's latest version" };
    }
    const attachment = await tx.taskAttachment.findFirst({
      where: { taskId: found.task.id, organizationId: scope.organizationId, attachmentId: input.attachmentId },
      select: { id: true, kind: true, draftImageId: true, blob: { select: { id: true, contentType: true, size: true } } },
    });
    if (attachment === null) {
      return { ok: false, error: "not-found", message: "No such screenshot in this task" };
    }
    if (attachment.kind !== "screenshot") {
      return { ok: false, error: "not-a-screenshot", message: "Only a screenshot goes in a draft: a recording stays in the task" };
    }
    if (attachment.draftImageId !== null) {
      const made = await tx.refineDraftImage.findFirst({ where: { id: attachment.draftImageId, draftId: latest.id }, select: { id: true } });
      if (made !== null) {
        return { ok: true, draftImageId: draftImageIdSchema.parse(made.id) };
      }
    }
    if ((await tx.refineDraftImage.count({ where: { draftId: latest.id } })) >= limits.max) {
      return { ok: false, error: "draft-full", message: `A draft holds at most ${String(limits.max)} images` };
    }
    const image = await tx.refineDraftImage.create({
      select: { id: true },
      data: {
        organizationId: scope.organizationId,
        projectId: found.task.projectId,
        draftId: latest.id,
        blobId: attachment.blob.id,
        name: `screenshot-${input.attachmentId}.png`.slice(0, 200),
        contentType: attachment.blob.contentType.slice(0, 100),
        size: attachment.blob.size,
      },
    });
    await tx.taskAttachment.update({ where: { id: attachment.id }, data: { draftImageId: image.id } });
    await deps.notices.emitInTx(tx, { organizationId: scope.organizationId, projectId: found.task.projectId, entity: "task", entityId: found.task.id });
    return { ok: true, draftImageId: draftImageIdSchema.parse(image.id) };
  });

/** A member takes an image off the latest version (ticket 27): its blob stays, as milestone 2's do. */
export const removeDraftImage = (
  deps: Pick<M6TxDeps, "notices"> & {
    readonly db: { readonly $transaction: <T>(run: (tx: Tx) => Promise<T>) => Promise<T> };
  },
  scope: MemberScope,
  input: { readonly taskId: TaskId; readonly imageId: string },
): Promise<UseCaseResult<{ readonly version: number }, "forbidden" | "not-found" | "task-done">> =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    const latest = await latestDraftInTx(tx, found.task.id);
    const removed =
      latest === null
        ? { count: 0 }
        : await tx.refineDraftImage.deleteMany({
            where: { id: input.imageId, draftId: latest.id, organizationId: scope.organizationId },
          });
    if (latest === null || removed.count === 0) {
      return { ok: false, error: "not-found", message: "No such image on the draft" };
    }
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, version: latest.version };
  });

/** The member's action closes what the task waited on: its item answered, the task done. */
const finishRefineInTx = async (
  deps: Pick<M6TxDeps, "notices" | "jobs" | "clock">,
  tx: Tx,
  taskId: TaskId,
  memberId: MemberId,
): Promise<void> => {
  const at = new Date(deps.clock.now());
  await resolveNeedsYouItemsInTx(
    deps,
    tx,
    { taskId, reason: "draft_ready" },
    { state: "answered", at, byMemberId: memberId },
  );
  const task = mapTask(await tx.task.findUniqueOrThrow({ where: { id: taskId } }));
  await moveTaskInTx({ tx, notices: deps.notices, jobs: deps.jobs }, task, {
    type: "draft_accepted",
  });
  await tx.task.update({ where: { id: taskId }, data: { lastPersonActionAt: at } });
};

/**
 * "Retry sync" (ticket 41, F-099): a version whose "Update ticket" write failed goes to the ticket
 * again through `draft.apply`. Any member who can open the project, as "Update ticket". The job
 * finds what an earlier try wrote (each image by its marker, each sub-ticket by its marker), so a
 * retry writes nothing twice; the failure stays recorded until the version is written whole.
 */
export const retryDraftApply = (
  deps: Pick<M6Deps, "db" | "jobs" | "audit" | "notices">,
  scope: MemberScope,
  input: { readonly taskId: TaskId },
): Promise<UseCaseResult<{ readonly version: number }, "forbidden" | "not-found" | "nothing-failed">> =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    const failed = await tx.refineDraft.findFirst({
      where: { taskId: found.task.id, appliedAt: { not: null }, applyFailedAt: { not: null } },
      orderBy: { version: "desc" },
      select: { id: true, version: true },
    });
    if (failed === null) {
      return { ok: false, error: "nothing-failed", message: "No write of this draft failed" };
    }
    await deps.jobs.enqueueInTx(tx, "draft.apply", {
      organizationId: scope.organizationId,
      draftId: draftIdSchema.parse(failed.id),
      version: failed.version,
    });
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "draft.applied",
      entity: "task",
      entityId: found.task.id,
      data: { version: failed.version, retry: true },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, version: failed.version };
  });

/** "Update ticket": the version goes to the ticket through `draft.apply`, once per version. */
export const applyDraft: ApplyDraft = (deps, scope, input) =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    const latest = await latestDraftInTx(tx, found.task.id);
    if (latest?.version !== input.version) {
      return {
        ok: false,
        error: "stale-version",
        message: "A newer version of the draft exists: review it first",
      };
    }
    if (found.task.ticketId === null || found.task.boardId === null) {
      return {
        ok: false,
        error: "no-ticket",
        message: "This draft has no ticket: create one from it instead",
      };
    }
    const now = deps.clock.now();
    if (latest.appliedAt === null) {
      await tx.refineDraft.update({
        where: { id: latest.id },
        data: { appliedAt: new Date(now), appliedByMemberId: scope.memberId },
      });
    }
    await deps.jobs.enqueueInTx(tx, "draft.apply", {
      organizationId: scope.organizationId,
      draftId: draftIdSchema.parse(latest.id),
      version: latest.version,
    });
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "draft.applied",
      entity: "task",
      entityId: found.task.id,
      data: { version: latest.version },
    });
    await finishRefineInTx(deps, tx, found.task.id, scope.memberId);
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, appliedAt: latest.appliedAt?.getTime() ?? now };
  });

/** "Mark ready": the ticket moves to the board's `ready` status, through milestone 2's ticket outbox. */
export const markTicketReady: MarkTicketReady = (deps, scope, input) =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    const latest = await latestDraftInTx(tx, found.task.id);
    // "Update ticket" then "Mark ready" (ticket 34, the refine draft's target): "Update ticket" leaves
    // the task done, and the ticket it wrote may still move to ready, once. Anything else is refused
    // once the task is done.
    const afterApply = found.task.done && latest !== null && latest.appliedAt !== null && latest.readyAt === null;
    if (found.task.done && !afterApply) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    if (latest === null) {
      return { ok: false, error: "not-applied", message: "There's no draft yet" };
    }
    if (found.task.ticketId === null || found.task.boardId === null) {
      return { ok: false, error: "not-found", message: "This draft has no ticket" };
    }
    const board = await tx.board.findFirst({
      where: { id: found.task.boardId, organizationId: scope.organizationId },
      select: { id: true, connectionId: true, statusMap: true },
    });
    const mapping = board === null ? null : parseBoardMapping(board.statusMap);
    if (board === null || mapping?.ready === undefined) {
      return {
        ok: false,
        error: "no-ready-status",
        message: "The board has no status for a ready ticket: a project admin picks one",
      };
    }
    const now = deps.clock.now();
    const written = await tx.ticketWrite.createManyAndReturn({
      data: [
        {
          organizationId: scope.organizationId,
          projectId: found.task.projectId,
          taskId: found.task.id,
          boardId: board.id,
          ticketId: found.task.ticketId,
          kind: "move",
          payload: { kind: "move", target: "ready" },
          idempotencyKey: ticketWriteKey(found.task.id, { kind: "move", target: "ready" }),
        },
      ],
      skipDuplicates: true,
      select: { id: true },
    });
    for (const row of written) {
      await deps.jobs.enqueueInTx(
        tx,
        "ticket.sync",
        { organizationId: scope.organizationId, ticketWriteId: ticketWriteIdSchema.parse(row.id) },
        { group: { id: connectionIdSchema.parse(board.connectionId) } },
      );
    }
    if (latest.readyAt === null) {
      await tx.refineDraft.update({ where: { id: latest.id }, data: { readyAt: new Date(now) } });
    }
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "draft.marked-ready",
      entity: "task",
      entityId: found.task.id,
      data: { version: latest.version },
    });
    if (!afterApply) await finishRefineInTx(deps, tx, found.task.id, scope.memberId);
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, readyAt: latest.readyAt?.getTime() ?? now };
  });

/**
 * "Create ticket" on a prompt refine task (F-097's path, ticket 27): the version becomes a new
 * ticket on one of the project's boards through milestone 2's `create` ticket write. The version is
 * marked applied, so once `ticket.sync` has made the ticket and linked the task to it, core's
 * `draft.apply` writes the rest (the images, and the sub-tickets under it). The task is done.
 */
export const createTicketFromDraft: CreateTicketFromDraft = (deps, scope, input) =>
  deps.db.$transaction(async (tx) => {
    const found = await lockRefineTaskInTx(tx, scope, input.taskId);
    if (!found.ok) return found;
    if (found.task.done) return { ok: false, error: "task-done", message: DONE_MESSAGE };
    if (found.task.source !== "prompt" || found.task.ticketId !== null) {
      return {
        ok: false,
        error: "has-ticket",
        message: "This draft is of a ticket: update the ticket instead",
      };
    }
    const latest = await latestDraftInTx(tx, found.task.id);
    if (latest?.version !== input.version) {
      return {
        ok: false,
        error: "stale-version",
        message: "A newer version of the draft exists: review it first",
      };
    }
    const draft = draftOfRow(latest);
    if (draft === null) {
      return { ok: false, error: "not-found", message: "The draft can't be read" };
    }
    const made = await createTicketForTask(
      { ...deps, tx, scope },
      {
        taskId: found.task.id,
        boardId: input.boardId,
        title: found.task.title,
        description: draftAsDescription(draft, { acceptanceCriteriaField: false }),
      },
    );
    if (!made.ok) {
      return made.error === "forbidden" || made.error === "not-found"
        ? { ok: false, error: made.error, message: made.message }
        : { ok: false, error: "has-ticket", message: made.message };
    }
    const now = deps.clock.now();
    await tx.refineDraft.update({
      where: { id: latest.id },
      data: { appliedAt: new Date(now), appliedByMemberId: scope.memberId },
    });
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "draft.ticket-created",
      entity: "task",
      entityId: found.task.id,
      data: { version: latest.version, boardId: input.boardId },
    });
    await finishRefineInTx(deps, tx, found.task.id, scope.memberId);
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: found.task.projectId,
      entity: "task",
      entityId: found.task.id,
    });
    return { ok: true, ticketWriteId: made.ticketWriteId };
  });
