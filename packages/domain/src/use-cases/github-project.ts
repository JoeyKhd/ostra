import type { AdapterError, TrackerProject, TrackerProjectField } from "@ostra/adapter-sdk";
import type { Tx } from "@ostra/db";
import { boardIdSchema, projectIdSchema } from "@ostra/protocol";
import type { BoardId, ConnectionId, OrganizationId, ProjectId, TicketWriteId } from "@ostra/protocol";
import { z } from "zod";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import { boardStateOf } from "../lifecycles/m11-trackers.ts";
import type { AuditInput, Ports } from "../ports.ts";
import type { BoardProject } from "../tickets/board-mapping.ts";
import { PROJECTS_PERMISSION } from "../tickets/board-project.ts";
import type { UseCaseResult } from "./common.ts";
import { emitConnectionChangedInTx, trackerServesBoard } from "./tracker-connections.ts";
import type { ConnectionTracker } from "./tracker-connections.ts";

// Milestone 13, ticket 11 (F-154/c11, ADR 0076 section 3, research/github-issues.md §11): a repo
// board on an organization's installation may also move one of that organization's GitHub
// Projects. The admin picks the project, its single-select Status field and an option per step
// (`BoardMapping.project`); each move then sets the issue's item there, adding it when it's missing
// (core's `tracker.project-status`, after the move). It needs the installation's
// `organization_projects: write`, which ostra's manifest doesn't ask for (Q367): without it the
// board says what to grant, and moves go on. A personal account's board can't take one: no App
// token reaches a user's projects. ostra writes the Status and never reads it to decide anything.

/**
 * Why a board can't take a Project: it isn't a GitHub repo board; its installation is a personal
 * account's; the installation doesn't grant `organization_projects`; or the server has no Projects
 * REST API (a GitHub Enterprise Server before 3.20).
 */
export const projectUnavailableReasons = ["not-github", "personal-account", "needs-permission", "no-projects-api"] as const;
export type ProjectUnavailable = (typeof projectUnavailableReasons)[number];

const unavailableWords = (reason: ProjectUnavailable): string => {
  switch (reason) {
    case "not-github":
      return "Only a GitHub repo board moves a GitHub Project";
    case "personal-account":
      return "A personal account's GitHub Projects are out of a GitHub App's reach: only an organization's board takes one";
    case "needs-permission":
      return "The GitHub App's installation doesn't grant Projects (organization_projects: write): grant it in the App's settings, then have the organization approve it";
    case "no-projects-api":
      return "This GitHub server has no Projects REST API (GitHub Enterprise Server 3.20 and later have it)";
    default:
      return reason satisfies never;
  }
};

/** The board as a Project check reads it: its repo, its connection's kind and its installation's account. */
type ProjectBoard = {
  readonly externalId: string;
  readonly connectionId: string;
  readonly connection: { readonly kind: string; readonly codeHostInstallation: { readonly accountKind: "organization" | "user" | null } | null };
};

/** Why a board can't take a Project before GitHub is asked, or `null` when it may. */
const unavailableBefore = (board: ProjectBoard): ProjectUnavailable | null => {
  if (board.connection.kind !== "github_issues") {
    return "not-github";
  }
  return board.connection.codeHostInstallation?.accountKind === "user" ? "personal-account" : null;
};

/** A tracker's refusal of a Project call, as a reason the board says; `null` for one that isn't about availability. */
const unavailableOf = (error: AdapterError): ProjectUnavailable | null => {
  switch (error.code) {
    case "forbidden":
      return "needs-permission";
    case "unsupported":
      return "no-projects-api";
    case "not-found":
    case "unauthorized":
    case "rate-limited":
    case "unavailable":
    case "invalid-input":
    case "invalid-response":
    case "conflict":
    case "aborted":
      return null;
    default:
      return error.code satisfies never;
  }
};

export type ProjectCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "project-unavailable" | "unknown-project-field" | "tracker-failed"; readonly message: string };

/**
 * Checks a mapping's Project against what the board's own tracker lists (`saveBoardMapping`): the
 * project by its number and node ID, the field among its single selects, and each step's option
 * among the field's. A board that can't take one is `project-unavailable`, with what's missing.
 */
export const checkBoardProject = async (tracker: ConnectionTracker, board: ProjectBoard, project: BoardProject): Promise<ProjectCheck> => {
  const before = unavailableBefore(board);
  if (before !== null) {
    return { ok: false, error: "project-unavailable", message: unavailableWords(before) };
  }
  const ref = { externalId: board.externalId };
  const failed = (error: AdapterError): ProjectCheck => {
    const reason = unavailableOf(error);
    return reason === null
      ? { ok: false, error: "tracker-failed", message: `GitHub did not list the project (${error.code}): ${error.message}` }
      : { ok: false, error: "project-unavailable", message: unavailableWords(reason) };
  };
  const projects = await tracker.tracker.listProjects(ref);
  if (!projects.ok) {
    return failed(projects.error);
  }
  const listed = projects.value.find((candidate) => candidate.number === project.projectNumber && candidate.nodeId === project.projectNodeId);
  if (listed === undefined) {
    return { ok: false, error: "unknown-project-field", message: "That project is gone from the organization. Pick another." };
  }
  const fields = await tracker.tracker.listProjectFields(ref, project.projectNumber);
  if (!fields.ok) {
    return failed(fields.error);
  }
  const field = fields.value.find((candidate) => candidate.id === project.statusFieldId);
  const options = new Set(field?.options.map((option) => option.id) ?? []);
  if (field === undefined || ![project.options.started, project.options.inReview, project.options.done].every((option) => options.has(option))) {
    return { ok: false, error: "unknown-project-field", message: "The project's Status field or one of its options is gone. Pick them again." };
  }
  return { ok: true };
};

// ---------- the board's choice: the organization's projects and a project's fields ----------

export const listBoardProjectsInputSchema = z.strictObject({
  boardId: boardIdSchema,
  /** A project whose single-select fields to list too. */
  projectNumber: z.number().int().positive().optional(),
});
export type ListBoardProjectsInput = z.infer<typeof listBoardProjectsInputSchema>;

/** What the board's Project section draws: the projects and a project's fields, or why there are none. */
export type BoardProjects =
  | { readonly availability: "available"; readonly projects: readonly TrackerProject[]; readonly fields: readonly TrackerProjectField[] | null }
  | { readonly availability: ProjectUnavailable; readonly message: string };

export type ListBoardProjectsResult = UseCaseResult<{ readonly projects: BoardProjects }, "not-found" | "forbidden" | "board-paused" | "tracker-failed">;

/**
 * The organization's projects for a repo board's Project section (`boards.projects`, project
 * admins), and the single-select fields of `projectNumber` when it's given, through the board's own
 * connection. A board that can't take one answers why: a personal account's before GitHub is asked.
 */
export const listBoardProjects = async (
  /** `tracker`: the board's own connection's, or `null` when the caller didn't build one (another tracker's board). */
  deps: { readonly tx: Tx; readonly scope: MemberScope; readonly tracker: ConnectionTracker | null },
  input: ListBoardProjectsInput,
): Promise<ListBoardProjectsResult> => {
  const { tx, scope, tracker } = deps;
  const organizationId = scope.organizationId;
  const refuse = (error: Exclude<ListBoardProjectsResult, { readonly ok: true }>["error"], message: string): ListBoardProjectsResult => ({ ok: false, error, message });
  const board = await tx.board.findFirst({
    where: { id: input.boardId, organizationId },
    select: {
      externalId: true,
      connectionId: true,
      detachedAt: true,
      project: { select: { id: true, access: true } },
      connection: { select: { state: true, kind: true, codeHostInstallation: { select: { accountKind: true } } } },
    },
  });
  if (board === null) {
    return refuse("not-found", "No such board");
  }
  const access = requireProjectAccess(scope, { id: projectIdSchema.parse(board.project.id), organizationId, access: board.project.access }, "admin");
  if (!access.ok) {
    return access.code === "not-found" ? refuse("not-found", "No such board") : refuse("forbidden", "Only the project's admins choose a board's GitHub Project");
  }
  const before = unavailableBefore(board);
  if (before !== null) {
    return { ok: true, projects: { availability: before, message: unavailableWords(before) } };
  }
  if (boardStateOf(board, board.connection).state !== "attached") {
    return refuse("board-paused", "This board's tracker connection isn't connected: its projects aren't read until it is");
  }
  if (tracker === null || !trackerServesBoard(tracker, board)) {
    return refuse("tracker-failed", "That tracker isn't this board's connection's");
  }
  const ref = { externalId: board.externalId };
  const answer = (error: AdapterError): ListBoardProjectsResult => {
    const reason = unavailableOf(error);
    return reason === null
      ? refuse("tracker-failed", `GitHub did not list the projects (${error.code}): ${error.message}`)
      : { ok: true, projects: { availability: reason, message: unavailableWords(reason) } };
  };
  const projects = await tracker.tracker.listProjects(ref);
  if (!projects.ok) {
    return answer(projects.error);
  }
  if (input.projectNumber === undefined) {
    return { ok: true, projects: { availability: "available", projects: projects.value, fields: null } };
  }
  const fields = await tracker.tracker.listProjectFields(ref, input.projectNumber);
  if (!fields.ok) {
    return answer(fields.error);
  }
  return { ok: true, projects: { availability: "available", projects: projects.value, fields: fields.value } };
};

// ---------- a Status that couldn't be set (core) ----------

/**
 * Core's record of a Project Status it couldn't set after a move (`tracker.project-status`), in the
 * caller's transaction: audited `tracker.project-status-failed` with IDs and the error's code, and
 * the connection's change emitted, so the trackers page and the board read it again. A refusal for
 * the permission (`refused`) also drops `organization_projects` from the connection's last-read
 * permissions: GitHub just said it isn't granted, so the board says what to grant until a read
 * (Check again, or the owner's approval) finds it. The move itself stays done.
 */
export const recordProjectStatusFailedInTx = async (
  deps: { readonly tx: Tx } & Pick<Ports, "audit" | "notices">,
  input: {
    readonly organizationId: OrganizationId;
    readonly connectionId: ConnectionId;
    readonly projectId: ProjectId;
    readonly boardId: BoardId;
    readonly ticketWriteId: TicketWriteId;
    readonly code: AdapterError["code"];
    readonly refused: boolean;
  },
): Promise<void> => {
  const { tx } = deps;
  if (input.refused) {
    const row = await tx.connection.findFirst({ where: { id: input.connectionId, organizationId: input.organizationId }, select: { permissions: true } });
    const held = z.record(z.string(), z.string()).safeParse(row?.permissions);
    if (held.success && held.data[PROJECTS_PERMISSION] !== undefined) {
      const permissions = Object.fromEntries(Object.entries(held.data).filter(([name]) => name !== PROJECTS_PERMISSION));
      await tx.connection.updateMany({ where: { id: input.connectionId, organizationId: input.organizationId }, data: { permissions } });
    }
  }
  const actor: AuditInput["actor"] = { kind: "system", id: null };
  await deps.audit.recordInTx(tx, {
    organizationId: input.organizationId,
    projectId: null,
    actor,
    action: "tracker.project-status-failed",
    entity: "connection",
    entityId: input.connectionId,
    data: { boardId: input.boardId, projectId: input.projectId, ticketWriteId: input.ticketWriteId, code: input.code, refused: input.refused },
  });
  await emitConnectionChangedInTx({ tx, notices: deps.notices }, input.organizationId, input.connectionId);
};
