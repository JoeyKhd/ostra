import type { AdapterError, TrackerBoardVisibility, TrackerStatus } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import { boardIdSchema, connectionIdSchema, projectIdSchema } from "@ostra/protocol";
import type { BoardId } from "@ostra/protocol";
import { z } from "zod";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { Ports } from "../ports.ts";
import { boardMappingSchema, draftBoardMapping, parseBoardMapping, unknownMappedStatuses } from "../tickets/board-mapping.ts";
import type { BoardMapping } from "../tickets/board-mapping.ts";
import { boardStateOf } from "../lifecycles/m11-trackers.ts";
import type { UseCaseResult } from "./common.ts";
import { checkBoardProject } from "./github-project.ts";
import { isTrackerKind, trackerServesBoard } from "./tracker-connections.ts";
import type { ConnectionTracker } from "./tracker-connections.ts";

// F-007, F-031: a project admin attaches a tracker's team to the project as a board, and edits its
// status mapping (spec section 3, step 2). Attaching reads the team's statuses and the GitHub
// integration check through the tracker adapter, drafts the mapping (`draftBoardMapping`) and
// saves the board; the admin can change any of the four targets, `doneBy` and the magic word.
// Written by ticket 28. The tracker is asked inside the caller's transaction, so the board and
// the answer it was drafted from commit together.
// Milestone 11 (F-152, ADR 0071): a board is a team or project of one of the organization's
// active connections, of any kind, named by the connection and its external ID; the same external
// ID under two connections is two boards. A connection's tracker only ever serves its own boards.

/** Who may see a repo board, as `Board.visibility` keeps it (milestone 13, F-154). */
export const boardVisibilities = ["public", "private", "internal"] as const satisfies readonly TrackerBoardVisibility[];

/** Reads `Board.visibility` (storage): `null` for a tracker that doesn't say, or a value this build doesn't know. */
export const boardVisibilityOf = (value: string | null): TrackerBoardVisibility | null => boardVisibilities.find((visibility) => visibility === value) ?? null;

export const attachBoardInputSchema = z.strictObject({
  projectId: projectIdSchema,
  /** The connection the team or project is on: one of the organization's, active. */
  connectionId: connectionIdSchema,
  /** The tracker's ID of the team or project (`listBoards`). */
  externalId: z.string().min(1).max(256),
  /** Milestone 13 (F-154): on a GitHub repo, the label an issue must carry to be the board's. */
  labelFilter: boardMappingSchema.shape.labelFilter,
});
export type AttachBoardInput = z.infer<typeof attachBoardInputSchema>;

export type AttachBoardResult = UseCaseResult<
  { readonly boardId: BoardId; readonly mapping: BoardMapping; readonly integrationInstalled: boolean },
  | "not-found"
  | "forbidden"
  /** The connection isn't the organization's, isn't a tracker's, or isn't active: a paused one's board can't be attached. */
  | "no-connection"
  | "already-attached"
  | "no-started-status"
  | "no-done-status"
  /** The tracker didn't answer, or refused: words, never its body. */
  | "tracker-failed"
>;

export type AttachBoardDeps = Pick<Ports, "notices" | "audit" | "clock"> & {
  readonly tx: Tx;
  readonly scope: MemberScope;
  readonly tracker: ConnectionTracker;
};

export type AttachBoard = (deps: AttachBoardDeps, input: AttachBoardInput) => Promise<AttachBoardResult>;

const refuseAttach = (error: Exclude<AttachBoardResult, { readonly ok: true }>["error"], message: string): AttachBoardResult => ({ ok: false, error, message });

/** An adapter's failure as words for a person: the adapter's own message never holds content. */
const trackerWords = (error: AdapterError): string => `The tracker did not answer (${error.code}): ${error.message}`;

export const attachBoard: AttachBoard = async (deps, input) => {
  const { tx, scope, tracker } = deps;
  const organizationId = scope.organizationId;
  const project = await tx.project.findFirst({ where: { id: input.projectId, organizationId }, select: { id: true, access: true } });
  if (project === null) {
    return refuseAttach("not-found", "No such project");
  }
  const access = requireProjectAccess(scope, { id: projectIdSchema.parse(project.id), organizationId, access: project.access }, "admin");
  if (!access.ok) {
    return access.code === "not-found" ? refuseAttach("not-found", "No such project") : refuseAttach("forbidden", "Only the project's admins attach a board");
  }
  // The board's own connection, by its ID and the organization: never "the organization's" tracker.
  if (!trackerServesBoard(tracker, { connectionId: input.connectionId })) {
    return refuseAttach("no-connection", "That tracker isn't this connection's");
  }
  const connection = await tx.connection.findFirst({ where: { id: input.connectionId, organizationId }, select: { id: true, kind: true, state: true } });
  if (connection === null || !isTrackerKind(connection.kind)) {
    return refuseAttach("no-connection", "No such tracker connection in this organization");
  }
  if (connection.state !== "active") {
    return refuseAttach("no-connection", "That tracker connection isn't connected: finish or fix it on Trackers first");
  }
  const existing = await tx.board.findFirst({ where: { projectId: project.id, organizationId, connectionId: connection.id, externalId: input.externalId } });
  if (existing !== null && existing.detachedAt === null) {
    return refuseAttach("already-attached", "That team is already a board of this project");
  }

  const boards = await tracker.tracker.listBoards();
  if (!boards.ok) {
    return refuseAttach("tracker-failed", trackerWords(boards.error));
  }
  const team = boards.value.find((candidate) => candidate.externalId === input.externalId);
  if (team === undefined) {
    return refuseAttach("not-found", "The connection can't see that team");
  }
  // A tracker that moves by transitions (Jira) has Done moved by ostra by default (choice 8); a
  // GitHub repo probes issue statuses first (F-158, ADR 0077 section 1) and falls back to step
  // labels when statuses aren't available.
  const labelSteps = connection.kind === "github_issues";
  const probed = labelSteps ? await tracker.tracker.probeStatuses({ externalId: team.externalId }) : null;
  const statusProbe = probed === null ? undefined : probed.ok ? probed.value : ({ available: false } as const);
  const statuses =
    statusProbe?.available === true
      ? ({ ok: true as const, value: statusProbe.statuses })
      : await tracker.tracker.listStatuses({ externalId: team.externalId });
  if (!statuses.ok) {
    return refuseAttach("tracker-failed", trackerWords(statuses.error));
  }
  // A tracker that can't say whether its GitHub integration is installed reads as not installed:
  // ostra then moves the ticket to done itself, which an installed integration does no harm to
  // (the move is a no-op when the ticket is already there).
  const integration = await tracker.tracker.detectCodeHostIntegration({ externalId: team.externalId });
  const installed = integration.ok && integration.value.installed;

  const draft = draftBoardMapping(statuses.value, {
    installed,
    transitions: tracker.tracker.capabilities.transitions,
    labelSteps,
    ...(statusProbe === undefined ? {} : { statusProbe }),
  });
  if (!draft.ok) {
    return refuseAttach(draft.reason, draft.reason === "no-started-status" ? "The team has no started status to move tickets to" : "The team has no done status to move tickets to");
  }
  // Attaching a team again keeps the mapping it had, when every status in it still exists.
  const kept = existing === null ? null : parseBoardMapping(existing.statusMap);
  const chosen = kept !== null && unknownMappedStatuses(kept, statuses.value).length === 0 ? kept : draft.mapping;
  // The label filter is a repo board's only (other trackers ignore it); one given now replaces the one kept.
  const mapping: BoardMapping = labelSteps && input.labelFilter !== undefined ? { ...chosen, labelFilter: input.labelFilter } : chosen;

  const data = { name: team.name, key: team.key, statusMap: mapping, integrationDetected: integration.ok ? installed : null, detachedAt: null, visibility: team.visibility ?? null };
  const board =
    existing === null
      ? await tx.board.create({ data: { organizationId, projectId: project.id, connectionId: connection.id, externalId: team.externalId, ...data }, select: { id: true } })
      : await tx.board.update({ where: { id: existing.id }, data: { ...data, pollCursor: null }, select: { id: true } });
  const boardId = boardIdSchema.parse(board.id);
  const projectId = projectIdSchema.parse(project.id);

  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId,
    actor: { kind: "member", id: scope.memberId },
    action: "board.attached",
    entity: "project",
    entityId: projectId,
    data: { boardId, connectionId: input.connectionId, kind: connection.kind, key: team.key, doneBy: mapping.doneBy, integrationInstalled: installed },
  });
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "project", entityId: projectId });
  return { ok: true, boardId, mapping, integrationInstalled: installed };
};

export const saveBoardMappingInputSchema = z.strictObject({
  boardId: boardIdSchema,
  mapping: boardMappingSchema,
});
export type SaveBoardMappingInput = z.infer<typeof saveBoardMappingInputSchema>;

export type SaveBoardMappingResult = UseCaseResult<
  { readonly mapping: BoardMapping },
  | "not-found"
  | "forbidden"
  | "unknown-status"
  | "tracker-failed"
  /** Milestone 11 (F-152/c5): the board's connection isn't active: its mapping reads only until it is. */
  | "board-paused"
  /**
   * Milestone 13 (F-154/c11): the board can't take a GitHub Project (another tracker's, a personal
   * account's, an installation without `organization_projects`, a server without the Projects API).
   */
  | "project-unavailable"
  /** Milestone 13 (F-154/c11): the Project, its Status field or an option isn't what GitHub lists. */
  | "unknown-project-field"
>;

export type SaveBoardMapping = (deps: AttachBoardDeps, input: SaveBoardMappingInput) => Promise<SaveBoardMappingResult>;

const refuseSave = (error: Exclude<SaveBoardMappingResult, { readonly ok: true }>["error"], message: string): SaveBoardMappingResult => ({ ok: false, error, message });

export const saveBoardMapping: SaveBoardMapping = async (deps, input) => {
  const { tx, scope, tracker } = deps;
  const organizationId = scope.organizationId;
  const board = await tx.board.findFirst({
    where: { id: input.boardId, organizationId },
    include: {
      project: { select: { id: true, access: true } },
      connection: { select: { state: true, kind: true, codeHostInstallation: { select: { accountKind: true } } } },
    },
  });
  if (board === null) {
    return refuseSave("not-found", "No such board");
  }
  const access = requireProjectAccess(scope, { id: projectIdSchema.parse(board.project.id), organizationId, access: board.project.access }, "admin");
  if (!access.ok) {
    return access.code === "not-found" ? refuseSave("not-found", "No such board") : refuseSave("forbidden", "Only the project's admins change a board's mapping");
  }
  if (boardStateOf(board, board.connection).state === "paused") {
    return refuseSave("board-paused", "This board's tracker connection isn't connected: its mapping reads only until it is");
  }
  // Only the board's own connection's tracker reads its statuses (ADR 0071).
  if (!trackerServesBoard(tracker, board)) {
    return refuseSave("tracker-failed", "That tracker isn't this board's connection's");
  }
  const statuses = await tracker.tracker.listStatuses({
    externalId: board.externalId,
    ...(input.mapping.statusSource === undefined ? {} : { statusSource: input.mapping.statusSource }),
  });
  if (!statuses.ok) {
    return refuseSave("tracker-failed", trackerWords(statuses.error));
  }
  const gone = unknownMappedStatuses(input.mapping, statuses.value);
  if (gone.length > 0) {
    return refuseSave("unknown-status", "A mapped status is gone from the tracker. Pick another.");
  }
  // Milestone 13 (F-154/c11): a GitHub Project is checked against what the board's own tracker lists.
  if (input.mapping.project !== undefined) {
    const checked = await checkBoardProject(tracker, board, input.mapping.project);
    if (!checked.ok) {
      return refuseSave(checked.error, checked.message);
    }
  }
  await tx.board.update({ where: { id: board.id }, data: { statusMap: input.mapping } });
  const projectId = projectIdSchema.parse(board.project.id);
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId,
    actor: { kind: "member", id: scope.memberId },
    action: "board.mapping-saved",
    entity: "project",
    entityId: projectId,
    data: { boardId: input.boardId, doneBy: input.mapping.doneBy, magicWord: input.mapping.magicWord, openStatuses: input.mapping.open.length, project: input.mapping.project !== undefined },
  });
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "project", entityId: projectId });
  return { ok: true, mapping: input.mapping };
};

// ---------- detach ----------

export const detachBoardInputSchema = z.strictObject({ boardId: boardIdSchema });
export type DetachBoardInput = z.infer<typeof detachBoardInputSchema>;

export type DetachBoardResult = UseCaseResult<{ readonly boardId: BoardId }, "not-found" | "forbidden" | "already-detached">;

export type DetachBoardDeps = Pick<Ports, "notices" | "audit" | "clock"> & { readonly tx: Tx; readonly scope: MemberScope };

/**
 * Marks the board detached. It stops polling (core drops the schedule of a detached board) and
 * starts no new task; its cached tickets stay, and its tasks keep their links. When it was the
 * board the project's prompt tasks get their tickets on (F-097), that setting goes off with it.
 */
export const detachBoard = async (deps: DetachBoardDeps, input: DetachBoardInput): Promise<DetachBoardResult> => {
  const { tx, scope } = deps;
  const organizationId = scope.organizationId;
  const refuse = (error: Exclude<DetachBoardResult, { readonly ok: true }>["error"], message: string): DetachBoardResult => ({ ok: false, error, message });
  const board = await tx.board.findFirst({ where: { id: input.boardId, organizationId }, include: { project: { select: { id: true, access: true } } } });
  if (board === null) {
    return refuse("not-found", "No such board");
  }
  const access = requireProjectAccess(scope, { id: projectIdSchema.parse(board.project.id), organizationId, access: board.project.access }, "admin");
  if (!access.ok) {
    return access.code === "not-found" ? refuse("not-found", "No such board") : refuse("forbidden", "Only the project's admins detach a board");
  }
  if (board.detachedAt !== null) {
    return refuse("already-detached", "That board is already detached");
  }
  await tx.board.update({ where: { id: board.id }, data: { detachedAt: new Date(deps.clock.now()), ticketsForPromptTasks: false } });
  const projectId = projectIdSchema.parse(board.project.id);
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId,
    actor: { kind: "member", id: scope.memberId },
    action: "board.detached",
    entity: "project",
    entityId: projectId,
    data: { boardId: input.boardId },
  });
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "project", entityId: projectId });
  return { ok: true, boardId: input.boardId };
};

// ---------- step labels (milestone 13, F-154, ADR 0076 section 3) ----------

/** The two labels "Create step labels" makes on a GitHub repo, in step order. */
export const ostraStepLabels = ["ostra: in progress", "ostra: in review"] as const;

export const createStepLabelsInputSchema = z.strictObject({ boardId: boardIdSchema });
export type CreateStepLabelsInput = z.infer<typeof createStepLabelsInputSchema>;

export type CreateStepLabelsResult = UseCaseResult<
  { readonly started: TrackerStatus; readonly inReview: TrackerStatus },
  "not-found" | "forbidden" | "board-paused" | "unsupported" | "tracker-failed"
>;

/**
 * "Create step labels" on a GitHub repo board (`boards.createStepLabels`, project admins): asks the
 * board's own tracker to make `ostra: in progress` and `ostra: in review` (a label the repo has
 * already is kept) and answers their statuses, for the admin to map. Nothing is made without the
 * click, and the mapping isn't changed here. Audited `tracker.step-labels-created`.
 */
export const createStepLabels = async (deps: AttachBoardDeps, input: CreateStepLabelsInput): Promise<CreateStepLabelsResult> => {
  const { tx, scope, tracker } = deps;
  const organizationId = scope.organizationId;
  const refuse = (error: Exclude<CreateStepLabelsResult, { readonly ok: true }>["error"], message: string): CreateStepLabelsResult => ({ ok: false, error, message });
  const board = await tx.board.findFirst({
    where: { id: input.boardId, organizationId },
    include: { project: { select: { id: true, access: true } }, connection: { select: { state: true, kind: true } } },
  });
  if (board === null) {
    return refuse("not-found", "No such board");
  }
  const access = requireProjectAccess(scope, { id: projectIdSchema.parse(board.project.id), organizationId, access: board.project.access }, "admin");
  if (!access.ok) {
    return access.code === "not-found" ? refuse("not-found", "No such board") : refuse("forbidden", "Only the project's admins create a board's step labels");
  }
  if (board.connection.kind !== "github_issues") {
    return refuse("unsupported", "Only a GitHub repo board has step labels");
  }
  if (boardStateOf(board, board.connection).state !== "attached") {
    return refuse("board-paused", "This board's tracker connection isn't connected: nothing is made until it is");
  }
  if (!trackerServesBoard(tracker, board)) {
    return refuse("tracker-failed", "That tracker isn't this board's connection's");
  }
  const made = await tracker.tracker.createLabels({ externalId: board.externalId }, ostraStepLabels);
  if (!made.ok) {
    return refuse("tracker-failed", trackerWords(made.error));
  }
  const [started, inReview] = made.value;
  if (started === undefined || inReview === undefined) {
    return refuse("tracker-failed", "The tracker didn't answer both labels");
  }
  const projectId = projectIdSchema.parse(board.project.id);
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId,
    actor: { kind: "member", id: scope.memberId },
    action: "tracker.step-labels-created",
    entity: "project",
    entityId: projectId,
    data: { boardId: input.boardId, labels: made.value.length },
  });
  await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "project", entityId: projectId });
  return { ok: true, started, inReview };
};
