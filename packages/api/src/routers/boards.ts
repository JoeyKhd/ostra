import { reachability } from "@ostra/adapter-sdk";
import type { AdapterError, TicketField, TrackerBoard, TrackerStatus, TrackerWorkflow } from "@ostra/adapter-sdk";
import { Prisma } from "@ostra/db";
import type { DbEnum } from "@ostra/db";
import {
  attachBoard,
  attachBoardInputSchema,
  boardMappingSchema,
  boardPauseReasons,
  boardRefOf,
  boardStateOf,
  boardVisibilities,
  boardVisibilityOf,
  createStepLabels,
  createStepLabelsInputSchema,
  detachBoard,
  listBoardProjects,
  listBoardProjectsInputSchema,
  mappingReachability,
  mappingSteps,
  parseBoardMapping,
  parseCachedFields,
  parseGitHubSearch,
  projectGrantOf,
  projectUnavailableReasons,
  refusedGitHubSearchLine,
  saveBoardMapping,
  ticketConditionsSchema,
  trackerKindNames,
  trackerKinds,
  unknownMappedStatuses,
  visibleProjects,
} from "@ostra/domain";
import type { BoardMapping, BoardState, ConnectionTracker, MemberScope, ProjectUnavailable, TrackerConnection } from "@ostra/domain";
import { boardIdSchema, connectionIdSchema, organizationIdSchema, projectIdSchema } from "@ostra/protocol";
import type { BoardId, ConnectionId, OrganizationId } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { boardProjectsReadGrantOf, issueFieldsGrantOf } from "../services/github-grants.ts";
import { capabilitiesSchema, ticketConnectionOf } from "../services/ticket-trackers.ts";
import type { TrackerLookup } from "../services/trackers.ts";
import type { ApiDeps } from "../trpc/context.ts";
import { adminProcedure, boardProcedure, projectProcedure, router, unwrap } from "../trpc/init.ts";

// F-007, F-031, ticket 28: a project's boards. A board is a tracker's team or project attached to a
// project, with the status mapping that says what the Inbox shows and how ticket sync moves a
// ticket. A project admin attaches, edits and detaches; every member who can open the project
// reads. A team may be a board in several projects, each a board of its own (`domain-model.md`).
//
// Milestone 11 (F-152, F-008, ADR 0071; boards-mixed.md, "Data"): a board belongs to one of the
// organization's tracker connections, of any kind, and every procedure goes through the board's
// own connection, never "the organization's" tracker. Attaching names the connection; the attach
// picker lists every connection's teams or projects, grouped. A board whose connection isn't
// active is paused (`boardStateOf`): it still shows, its mapping reads only, and the tracker isn't
// asked. A board on a tracker whose statuses form a graph (Jira) answers its workflow, with each
// step's transition lines and the statuses no route leaves.
//
// The panel is enqueue-only (ADR 0037): it cannot create a pg-boss schedule. A board's polling
// schedule is core's to make from the `Board` rows, which it does for every attached board of
// every kind; attaching enqueues the first full poll, so the Inbox fills at once.

const categoryOrder = ["open", "started", "done", "cancelled"] as const;
const connectionStates = ["pending", "active", "failed", "revoked"] as const;

const statusViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(categoryOrder),
  /** The tracker's own type, such as Linear's `unstarted`: the pickers group and icon by it. */
  vendorType: z.string(),
  position: z.number(),
});

const integrationSchema = z.enum(["installed", "not_installed", "unknown"]);

/** The board's connection, as a project's members may see it (ADR 0071): its kind, name, state and mode. */
const boardConnectionSchema = z.object({
  id: connectionIdSchema,
  kind: z.enum(trackerKinds),
  name: z.string(),
  state: z.enum(connectionStates),
  mode: z.enum(["webhooks", "polling"]),
  /** Milestone 6 (F-012): agent mode is on (Linear's), so the board's "Start from Linear" can be switched. */
  agentMode: z.boolean(),
});

/** `boardStateOf` as the page draws it: attached, or paused with why and since when (epoch ms). */
const boardStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("attached") }),
  z.object({ state: z.literal("paused"), pausedBy: z.enum(boardPauseReasons), since: z.number().int() }),
]);

const boardViewSchema = z.object({
  id: boardIdSchema,
  name: z.string(),
  /** The team's or project's key as of the last read, such as `OST`. */
  key: z.string().nullable(),
  externalId: z.string(),
  /** Milestone 11: the connection the board is on (`Globex Jira · project`). */
  connection: boardConnectionSchema,
  /** Milestone 11 (F-152/c5): a paused board reads only, and nothing moves on its tracker. */
  state: boardStateSchema,
  /** What the board's tracker declares: the page draws Jira's transition lines, Linear's magic word. */
  capabilities: capabilitiesSchema,
  /** Epoch ms. */
  attachedAt: z.number().int(),
  openTickets: z.number().int(),
  /** Epoch ms of the last poll, or `null`. */
  lastPolledAt: z.number().int().nullable(),
  /** The newest delivery the connection received about one of this board's tickets, or `null` (`lastEventOf`). */
  lastEvent: z.object({ at: z.number().int(), type: z.string(), ticketKey: z.string().nullable() }).nullable(),
  integration: integrationSchema,
  /** `null` while the board has none (a milestone 1 row): it needs a mapping before it can be used. */
  mapping: boardMappingSchema.nullable(),
  /** Every status of the board, grouped by category, or `null` when the tracker couldn't be asked (or the board is paused). */
  statusGroups: z.array(z.object({ category: z.enum(categoryOrder), statuses: z.array(statusViewSchema) })).nullable(),
  statusesError: z.string().nullable(),
  /** Mapped statuses the board no longer has: the page asks for another. */
  missingStatuses: z.array(z.string()),
  /** Milestone 6 (F-012): "Start from Linear": a delegation in this board's team starts a task here. */
  startFromLinear: z.boolean(),
  /**
   * F-097 (Q31): the project's "Make a ticket for every prompt task" names this board. Read from the
   * row, so it stays `true` while the board is paused (prompt-tickets.md's paused state), when
   * `projects.get`'s `promptTicketBoardId` is `null`.
   */
  ticketsForPromptTasks: z.boolean(),
  /**
   * Milestone 13 (F-154): a repo board's visibility on GitHub, as its connection last listed it:
   * the public-repo line and Comments from anyone. `null` on a tracker that doesn't say.
   */
  visibility: z.enum(boardVisibilities).nullable(),
  /**
   * Milestone 13 (F-154/c11): what the board's GitHub Project waits for: `organization-projects`
   * while the installation doesn't grant it (moves go on, without the Status); `null` otherwise.
   */
  projectGrant: z.enum(["organization-projects"]).nullable(),
  /** Milestone 14 (F-165/c3): `organization-projects-read` when `projectsRead` waits for Projects read; `null` otherwise. */
  projectsReadGrant: z.enum(["organization-projects-read"]).nullable(),
  /** Milestone 14 (F-159/c3): `issue-fields-read` when field settings can optionally use org definitions; `null` otherwise. */
  issueFieldsGrant: z.enum(["issue-fields-read"]).nullable(),
});

/** A repo board's GitHub Project choice (F-154/c11): the organization's projects and a project's fields, or why there are none. */
const boardProjectsSchema = z.union([
  z.object({
    availability: z.literal("available"),
    projects: z.array(z.object({ number: z.number().int(), nodeId: z.string(), title: z.string(), closed: z.boolean() })).readonly(),
    fields: z
      .array(z.object({ id: z.string(), name: z.string(), options: z.array(z.object({ id: z.string(), name: z.string() })).readonly() }))
      .readonly()
      .nullable(),
  }),
  z.object({ availability: z.enum(projectUnavailableReasons), message: z.string() }),
]);

/** Milestone 14 (F-165/c3): a repo board's GitHub Projects and all fields (every dataType), or why none are available. */
const boardProjectFieldsSchema = z.union([
  z.object({
    availability: z.literal("available"),
    projects: z.array(z.object({ number: z.number().int(), nodeId: z.string(), title: z.string(), closed: z.boolean() })).readonly(),
    fields: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          dataType: z.string(),
          options: z.array(z.object({ id: z.string(), name: z.string() })).readonly(),
        }),
      )
      .readonly()
      .nullable(),
  }),
  z.object({ availability: z.enum(projectUnavailableReasons), message: z.string() }),
]);

/** Milestone 14 (F-161/c3): "Paste a GitHub search" parsed into ticket conditions, or the refused qualifier message. */
const parsedGitHubSearchSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), conditions: ticketConditionsSchema }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["too-long", "unclosed-quote", "refused"]),
    refused: z.array(z.string()),
    message: z.string(),
  }),
]);

/** Milestone 14 (F-159/c3): a board's issue fields (names, types and options only, never internal definitions or tokens). */
const boardFieldsSchema = z.object({
  source: z.enum(["defined", "seen"]),
  fields: z.array(
    z.object({
      name: z.string(),
      type: z.enum(["text", "date", "single_select", "multi_select", "number"]),
      options: z.array(z.string()),
    }),
  ),
});

/** Milestone 14 (F-160/c1): a board's ticket types (IDs and names only). */
const boardTypesSchema = z.object({
  types: z.array(z.object({ id: z.string(), name: z.string() })),
});

const boardsViewSchema = z.object({
  /**
   * The organization's tracker connections that aren't revoked, oldest first: none, and the page
   * asks to connect one; none active, and there's nothing to attach yet.
   */
  connections: z.array(z.object({ id: connectionIdSchema, kind: z.enum(trackerKinds), name: z.string(), state: z.enum(["pending", "active", "failed"]) })),
  /** Polling mode's interval, in seconds. */
  pollSeconds: z.number().int(),
  /** The caller may attach, edit and detach: a project admin. */
  canEdit: z.boolean(),
  boards: z.array(boardViewSchema),
});

/** A connection's head in the attach picker and Create a project: its mark, name and state. */
const groupHeadFields = {
  id: connectionIdSchema,
  kind: z.enum(trackerKinds),
  name: z.string(),
  /** `pending` and `failed` list nothing: the picker says to finish or fix it on Trackers first. */
  state: z.enum(["pending", "active", "failed"]),
  /** Why an active connection lists nothing: its tracker couldn't be asked. `null` otherwise. */
  error: z.string().nullable(),
};

const attachableSchema = z.object({
  connections: z.array(
    z.object({
      ...groupHeadFields,
      items: z.array(
        z.object({
          externalId: z.string(),
          key: z.string(),
          name: z.string(),
          /** Already a board of this project: shown faint, not pickable. */
          attachedHere: z.boolean(),
          /** The other projects (that the caller can open) which have it as a board: it can feed several. */
          alsoOn: z.array(z.object({ projectId: projectIdSchema, name: z.string() })),
          /** Milestone 13 (F-154): a GitHub repo's visibility; `null` for a Linear team or a Jira project. */
          visibility: z.enum(boardVisibilities).nullable(),
          /** Milestone 14 (F-158/c1): whether GitHub's issue statuses are available on this repo (`false` for other trackers). */
          statuses: z.boolean(),
        }),
      ),
    }),
  ),
});

const teamsSchema = z.object({
  connections: z.array(z.object({ ...groupHeadFields, items: z.array(z.object({ externalId: z.string(), key: z.string(), name: z.string() })) })),
});

const workflowStatusSchema = z.object({ id: z.string(), name: z.string(), category: z.enum(categoryOrder) });
const fromSchema = z.union([z.array(z.string()), z.literal("any")]);

const workflowSchema = z.discriminatedUnion("readable", [
  /** The credential can't read the graph (Jira without `read:workflow:jira`): the statuses alone, no lines or warnings. */
  z.object({ readable: z.literal(false), statuses: z.array(workflowStatusSchema) }),
  z.object({
    readable: z.literal(true),
    statuses: z.array(workflowStatusSchema),
    /** Each transition by name, from its statuses (or `any`, a global one) to one. */
    transitions: z.array(z.object({ id: z.string(), name: z.string(), from: fromSchema, to: z.string() })),
    /** `mappingReachability`: per step of the mapping, its `by …` lines and the statuses no route leaves toward its target. */
    steps: z.array(
      z.object({
        step: z.enum(mappingSteps),
        target: z.string(),
        by: z.array(z.object({ transition: z.object({ id: z.string(), name: z.string() }), from: fromSchema })),
        unreachable: z.array(z.string()),
      }),
    ),
    /** The target-status picker's right column: per status, the statuses a route reaches it from, and those none does. */
    reach: z.array(z.object({ statusId: z.string(), reachedFrom: z.array(z.string()), unreachable: z.array(z.string()), global: z.boolean() })),
  }),
]);

const groupStatuses = (statuses: readonly TrackerStatus[]) =>
  categoryOrder
    .map((category) => ({
      category,
      statuses: statuses
        .filter((status) => status.category === category)
        .sort((a, b) => a.position - b.position)
        .map((status) => ({ id: status.id, name: status.name, category: status.category, vendorType: status.vendorType, position: status.position })),
    }))
    .filter((group) => group.statuses.length > 0);

/** One of the organization's connections' adapter, by its ID, or the tRPC error that says why not. */
const trackerOf = async (deps: ApiDeps, organizationId: OrganizationId, connectionId: ConnectionId): Promise<ConnectionTracker> => {
  const found = await deps.trackers.forConnection(organizationId, connectionId);
  if (!found.ok) {
    throw new TRPCError({ code: found.error === "no-connection" ? "NOT_FOUND" : "PRECONDITION_FAILED", message: found.message });
  }
  return found.tracker;
};

/** The words of a failed listing: Linear lists teams, Jira projects, GitHub Issues repos. */
const boardsWord = (connection: Pick<TrackerConnection, "kind" | "name">): string =>
  `${connection.name} did not list its ${connection.kind === "jira" ? "projects" : connection.kind === "github_issues" ? "repos" : "teams"}`;

type ListedBoards = {
  readonly connection: TrackerConnection;
  readonly boards: readonly TrackerBoard[];
  readonly error: string | null;
  readonly tracker: ConnectionTracker | null;
};

/** Every connection that isn't revoked, oldest first, with the teams or projects an active one lists. */
const listedBoardsOf = async (deps: ApiDeps, organizationId: OrganizationId): Promise<readonly ListedBoards[]> => {
  const connections = await deps.trackers.connectionsOf(organizationId);
  return Promise.all(
    connections.map(async (connection): Promise<ListedBoards> => {
      if (connection.state !== "active") {
        return { connection, boards: [], error: null, tracker: null };
      }
      const found = await deps.trackers.forConnection(organizationId, connection.id);
      if (!found.ok) {
        return { connection, boards: [], error: found.message, tracker: null };
      }
      const listed = await found.tracker.tracker.listBoards();
      return listed.ok
        ? { connection, boards: listed.value, error: null, tracker: found.tracker }
        : { connection, boards: [], error: `${boardsWord(connection)}: ${listed.error.message}`, tracker: found.tracker };
    }),
  );
};

const groupHeadOf = (connection: TrackerConnection, error: string | null) => ({ id: connection.id, kind: connection.kind, name: connection.name, state: connection.state, error });

/** When each paused board's connection stopped: its newest disconnect or failure, else its row's last change. */
const pausedSinceOf = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  connections: readonly { readonly id: string; readonly updatedAt: Date }[],
): Promise<ReadonlyMap<string, number>> => {
  if (connections.length === 0) return new Map();
  const entries = await deps.db.auditEntry.findMany({
    where: { organizationId, entity: "connection", entityId: { in: connections.map((connection) => connection.id) }, action: { in: ["tracker.disconnected", "tracker.failed", "linear.disconnected"] } },
    orderBy: { createdAt: "desc" },
    select: { entityId: true, createdAt: true },
  });
  return new Map(connections.map((connection) => [connection.id, (entries.find((entry) => entry.entityId === connection.id)?.createdAt ?? connection.updatedAt).getTime()] as const));
};

const lastEventRowsSchema = z.array(z.object({ receivedAt: z.date(), event: z.string(), ticketKey: z.string() }));

/**
 * A board's last event: the newest delivery its connection received about one of the board's own
 * tickets, or `null`. Matched by the ticket, never by the board's key: a board with no key would
 * show the connection's newest delivery, and two boards on one connection can hold the same key,
 * so another project's ticket and event would show on it (the security review, beside L-8). A
 * delivery that names no ticket, or a ticket that has left the board, is no board's.
 */
const lastEventOf = async (db: ApiDeps["db"], board: { readonly id: string; readonly organizationId: string; readonly connectionId: string }): Promise<z.infer<typeof boardViewSchema>["lastEvent"]> => {
  const rows: unknown = await db.$queryRaw`
    SELECT d."receivedAt", d."event", d."ticketKey" FROM "webhook_delivery" d
    WHERE d."organizationId" = ${board.organizationId} AND d."connectionId" = ${board.connectionId} AND d."ticketKey" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "ticket" t
        WHERE t."organizationId" = d."organizationId" AND t."boardId" = ${board.id} AND t."key" = d."ticketKey" AND t."removedAt" IS NULL
      )
    ORDER BY d."receivedAt" DESC, d."id" DESC
    LIMIT 1`;
  const [delivery] = lastEventRowsSchema.parse(rows);
  return delivery === undefined ? null : { at: delivery.receivedAt.getTime(), type: delivery.event, ticketKey: delivery.ticketKey };
};

const boardStateViewOf = (state: BoardState, since: number): z.infer<typeof boardStateSchema> => {
  switch (state.state) {
    case "attached":
      return { state: "attached" };
    case "paused":
      return { state: "paused", pausedBy: state.pausedBy, since };
    case "detached":
      // A detached board is never listed (the query leaves it out); it reads as paused should it race.
      return { state: "paused", pausedBy: "disconnected", since };
    default:
      return state satisfies never;
  }
};

/** A paused board's refusal: its mapping reads only, and its tracker isn't asked (F-152/c5). */
const refusePaused = (connection: { readonly name: string | null; readonly kind: DbEnum.ConnectionKind }): never => {
  const kind = connection.kind === "github" ? "GitHub" : connection.kind === "github_issues" ? "GitHub Issues" : trackerKindNames[connection.kind];
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: `This board is paused: ${connection.name ?? kind} isn't connected, so its mapping reads only until it is` });
};

/** The board and its connection, inside the caller's organization (the procedure already checked it). */
const boardWithConnection = (deps: ApiDeps, organizationId: OrganizationId, boardId: BoardId) =>
  deps.db.board.findFirstOrThrow({
    where: { id: boardId, organizationId },
    select: {
      id: true,
      externalId: true,
      statusMap: true,
      detachedAt: true,
      connectionId: true,
      connection: {
        select: {
          state: true,
          name: true,
          kind: true,
          codeHostInstallation: { select: { accountKind: true } },
        },
      },
    },
  });

const foldName = (value: string): string => value.trim().toLowerCase();

/** Fields seen on the board's cached tickets, passed to `TrackerAdapter.listFields` as fallback when the org lacks Issue Fields read. */
const seenFieldsOf = async (deps: ApiDeps, organizationId: OrganizationId, boardId: BoardId): Promise<readonly TicketField[]> => {
  const rows = await deps.db.ticket.findMany({
    where: { organizationId, boardId, removedAt: null, fields: { not: Prisma.JsonNull } },
    select: { fields: true },
    take: 500,
  });
  return rows.flatMap((row) => parseCachedFields(row.fields));
};

const projectsReadUnavailableWords = (reason: ProjectUnavailable): string => {
  switch (reason) {
    case "not-github":
      return "Only a GitHub repo board reads a GitHub Project";
    case "personal-account":
      return "A personal account's GitHub Projects are out of a GitHub App's reach: only an organization's board takes one";
    case "needs-permission":
      return "The GitHub App's installation doesn't grant Projects (organization_projects: read): grant it in the App's settings, then have the organization approve it";
    case "no-projects-api":
      return "This GitHub server has no Projects REST API (GitHub Enterprise Server 3.20 and later have it)";
    default:
      return reason satisfies never;
  }
};

const projectUnavailableOfError = (error: AdapterError): ProjectUnavailable | null => {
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

type ExtraSettingsError = "unknown-priority-field" | "unknown-type" | "unsupported-filter" | "project-unavailable" | "unknown-project-field" | "tracker-failed";
type ExtraSettingsCheck = { readonly ok: true } | { readonly ok: false; readonly error: ExtraSettingsError; readonly message: string };

/**
 * Validates milestone 14's board settings against what the board's tracker lists (spec section 5.6):
 * `filter` (needs `boardFilter`), `priorityField` (`unknown-priority-field`), `childType`
 * (`unknown-type`), and `projectsRead` (`project-unavailable` — refusing personal accounts before
 * GitHub is asked — and `unknown-project-field`).
 */
const checkBoardExtraSettings = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  board: Awaited<ReturnType<typeof boardWithConnection>>,
  tracker: ConnectionTracker,
  mapping: BoardMapping,
): Promise<ExtraSettingsCheck> => {
  const ref = { externalId: board.externalId };
  if (mapping.filter !== undefined && !tracker.tracker.capabilities.boardFilter) {
    return { ok: false, error: "unsupported-filter", message: `${tracker.name} doesn't support board filters.` };
  }
  if (mapping.priorityField !== undefined) {
    const seen = await seenFieldsOf(deps, organizationId, boardIdSchema.parse(board.id));
    const listed = await tracker.tracker.listFields(ref, seen);
    if (!listed.ok) {
      return listed.error.code === "unsupported"
        ? { ok: false, error: "unknown-priority-field", message: "unknown-priority-field: this tracker doesn't support custom issue fields." }
        : { ok: false, error: "tracker-failed", message: `The tracker did not list the board's fields (${listed.error.code}): ${listed.error.message}` };
    }
    const field = listed.value.fields.find((candidate) => candidate.type === "single_select" && foldName(candidate.name) === foldName(mapping.priorityField?.name ?? ""));
    if (field === undefined) {
      return { ok: false, error: "unknown-priority-field", message: "unknown-priority-field: that priority field isn't a single-select field on this board." };
    }
    const knownOptions = new Set(field.options.map(foldName));
    const optionKeys = Object.keys(mapping.priorityField.options);
    if (optionKeys.length === 0 || optionKeys.some((option) => !knownOptions.has(foldName(option)))) {
      return { ok: false, error: "unknown-priority-field", message: "unknown-priority-field: one of the priority field's options isn't listed on this board." };
    }
  }
  if (mapping.childType !== undefined) {
    if (!tracker.tracker.capabilities.ticketTypes) {
      return { ok: false, error: "unknown-type", message: "unknown-type: this tracker doesn't support ticket types." };
    }
    const types = await tracker.tracker.listTicketTypes(ref);
    if (!types.ok) {
      return types.error.code === "unsupported"
        ? { ok: false, error: "unknown-type", message: "unknown-type: this tracker doesn't support ticket types." }
        : { ok: false, error: "tracker-failed", message: `The tracker did not list the board's ticket types (${types.error.code}): ${types.error.message}` };
    }
    if (!types.value.some((type) => foldName(type.name) === foldName(mapping.childType ?? ""))) {
      return { ok: false, error: "unknown-type", message: "unknown-type: that child type isn't listed on this board." };
    }
  }
  if (mapping.projectsRead !== undefined && mapping.projectsRead.length > 0) {
    if (board.connection.kind !== "github_issues") {
      return { ok: false, error: "project-unavailable", message: projectsReadUnavailableWords("not-github") };
    }
    if (board.connection.codeHostInstallation?.accountKind === "user") {
      return { ok: false, error: "project-unavailable", message: projectsReadUnavailableWords("personal-account") };
    }
    const mapProjectError = (error: AdapterError): ExtraSettingsCheck => {
      const reason = projectUnavailableOfError(error);
      return reason === null
        ? { ok: false, error: "tracker-failed", message: `GitHub did not list the project (${error.code}): ${error.message}` }
        : { ok: false, error: "project-unavailable", message: projectsReadUnavailableWords(reason) };
    };
    const projects = await tracker.tracker.listProjects(ref);
    if (!projects.ok) {
      return mapProjectError(projects.error);
    }
    for (const picked of mapping.projectsRead) {
      const listed = projects.value.find((candidate) => candidate.number === picked.projectNumber && candidate.nodeId === picked.projectNodeId);
      if (listed === undefined) {
        return { ok: false, error: "unknown-project-field", message: "That project is gone from the organization. Pick another." };
      }
      const fields = await tracker.tracker.listProjectFields(ref, picked.projectNumber);
      if (!fields.ok) {
        return mapProjectError(fields.error);
      }
      const knownIds = new Set(fields.value.map((field) => field.id));
      if (picked.fieldIds.some((fieldId) => !knownIds.has(fieldId))) {
        return { ok: false, error: "unknown-project-field", message: "One of the picked project fields is gone from the organization. Pick them again." };
      }
    }
  }
  return { ok: true };
};

/** Saves a mapping through the board's own connection (the domain checks each status against its tracker). A paused board's is refused. */
const saveThroughBoard = async (deps: ApiDeps, scope: MemberScope, boardId: BoardId, mapping: BoardMapping) => {
  const board = await boardWithConnection(deps, scope.organizationId, boardId);
  if (boardStateOf(board, board.connection).state === "paused") {
    return refusePaused(board.connection);
  }
  const tracker = await trackerOf(deps, scope.organizationId, connectionIdSchema.parse(board.connectionId));
  unwrap(await checkBoardExtraSettings(deps, scope.organizationId, board, tracker, mapping), {
    "unknown-priority-field": "BAD_REQUEST",
    "unknown-type": "BAD_REQUEST",
    "unsupported-filter": "BAD_REQUEST",
    "project-unavailable": "PRECONDITION_FAILED",
    "unknown-project-field": "BAD_REQUEST",
    "tracker-failed": "BAD_GATEWAY",
  });
  const result = await deps.db.$transaction((tx) => saveBoardMapping({ tx, scope, tracker, ...deps.ports }, { boardId, mapping }), { timeout: 30_000, maxWait: 10_000 });
  return unwrap(result, {
    "not-found": "NOT_FOUND",
    forbidden: "FORBIDDEN",
    "unknown-status": "BAD_REQUEST",
    "tracker-failed": "BAD_GATEWAY",
    "board-paused": "PRECONDITION_FAILED",
    "project-unavailable": "PRECONDITION_FAILED",
    "unknown-project-field": "BAD_REQUEST",
  });
};

const PROBE_STATUSES_CONCURRENCY = 8;

/** Runs `fn` over `items` with at most `concurrency` calls in flight at once. */
const mapWithConcurrency = async <T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const entries = items.entries();
  const results: R[] = [];
  const worker = async (): Promise<void> => {
    for (const [index, item] of entries) {
      results[index] = await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()));
  return results;
};

/** Per status of a workflow, as a target: the statuses a route reaches it from, those none does, and whether a global transition goes there. */
const statusReachOf = (workflow: TrackerWorkflow) =>
  workflow.statuses.map((target) => {
    const reached = reachability(workflow, target.id);
    return {
      statusId: target.id,
      reachedFrom: reached.flatMap(({ status, reach }) => (reach.kind === "route" ? [status.id] : [])),
      unreachable: reached.flatMap(({ status, reach }) => (reach.kind === "unreachable" ? [status.id] : [])),
      global: workflow.transitions.some((transition) => transition.from === "any" && transition.to === target.id),
    };
  });

export const boardsRouter = router({
  /**
   * The teams and projects of every connection before a project exists (project-new.md, "Tracker";
   * grouped as the attach picker groups them): Create a project picks one and attaches it once the
   * project is made. Organization admins only; no connection answers no groups.
   */
  teams: adminProcedure.output(teamsSchema).query(async ({ ctx }) => {
    const organizationId = organizationIdSchema.parse(ctx.scope.organizationId);
    const listed = await listedBoardsOf(ctx.deps, organizationId);
    return {
      connections: listed.map(({ connection, boards, error }) => ({ ...groupHeadOf(connection, error), items: boards.map((board) => ({ externalId: board.externalId, key: board.key, name: board.name })) })),
    };
  }),

  /**
   * The attach picker (boards-attach): per connection that isn't revoked, its teams or projects,
   * marking those already attached to this project and naming the other projects that have them
   * (a board can feed several projects). A pending or failed connection lists nothing, with its
   * state. Project admins only.
   */
  attachable: projectProcedure("admin", z.strictObject({ projectId: projectIdSchema }))
    .output(attachableSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const listed = await listedBoardsOf(ctx.deps, organizationId);
      const attached = await ctx.deps.db.board.findMany({
        where: { organizationId, connectionId: { in: listed.map(({ connection }) => connection.id) }, detachedAt: null },
        select: { id: true, externalId: true, projectId: true, connectionId: true, visibility: true, project: { select: { id: true, name: true, access: true } } },
      });
      // A repo whose visibility changed on GitHub since its boards were attached: they read the new one.
      for (const { connection, boards } of listed) {
        for (const board of boards) {
          const changed = attached.filter((row) => row.connectionId === connection.id && row.externalId === board.externalId && board.visibility !== undefined && row.visibility !== board.visibility);
          if (changed.length > 0) {
            await ctx.deps.db.board.updateMany({ where: { organizationId, id: { in: changed.map((row) => row.id) } }, data: { visibility: board.visibility ?? null } });
          }
        }
      }
      const projects = visibleProjects(
        ctx.scope,
        attached.map((board) => ({ id: projectIdSchema.parse(board.project.id), organizationId, access: board.project.access, name: board.project.name })),
      );
      const connections = await Promise.all(
        listed.map(async ({ connection, boards, error, tracker }) => {
          const ours = attached.filter((board) => board.connectionId === connection.id);
          // Milestone 14 (F-158/c1): probe each GitHub repo's issue statuses availability.
          const statusesAvailable = new Map<string, boolean>(
            connection.kind === "github_issues" && tracker !== null
              ? await mapWithConcurrency(boards, PROBE_STATUSES_CONCURRENCY, async (board): Promise<readonly [string, boolean]> => {
                  const probed = await tracker.tracker.probeStatuses({ externalId: board.externalId });
                  return [board.externalId, probed.ok && probed.value.available];
                })
              : [],
          );
          return {
            ...groupHeadOf(connection, error),
            items: boards.map((board) => ({
              externalId: board.externalId,
              key: board.key,
              name: board.name,
              attachedHere: ours.some((row) => row.externalId === board.externalId && row.projectId === input.projectId),
              alsoOn: ours
                .filter((row) => row.externalId === board.externalId && row.projectId !== input.projectId)
                .flatMap((row) => projects.filter((project) => project.id === row.projectId).map((project) => ({ projectId: project.id, name: project.name }))),
              visibility: board.visibility ?? null,
              statuses: statusesAvailable.get(board.externalId) ?? false,
            })),
          };
        }),
      );
      return { connections };
    }),

  /**
   * The project's boards with what the boards page shows a member: each board's connection (kind,
   * name, state, mode), whether it's paused, its tracker's capabilities, the key, the open tickets,
   * the last poll and event, the integration check, the mapping, and every status of the board. The
   * statuses are asked of the board's own connection, so the page also sees a status that was
   * deleted since the mapping was saved; a paused board's tracker isn't asked.
   */
  get: projectProcedure("read", z.strictObject({ projectId: projectIdSchema }))
    .output(boardsViewSchema)
    .query(async ({ ctx, input }) => {
      const { db, settings } = ctx.deps;
      const organizationId = ctx.scope.organizationId;
      const canEdit = ctx.project.role === "admin";
      const [rows, connections, openCounts] = await Promise.all([
        db.board.findMany({
          where: { organizationId, projectId: input.projectId, detachedAt: null },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          include: {
            connection: {
              select: {
                id: true,
                kind: true,
                name: true,
                externalWorkspaceName: true,
                state: true,
                webhookMode: true,
                agentModeAt: true,
                updatedAt: true,
                permissions: true,
                codeHostInstallation: { select: { accountKind: true } },
              },
            },
          },
        }),
        ctx.deps.trackers.connectionsOf(organizationId),
        db.ticket.groupBy({ by: ["boardId"], where: { organizationId, projectId: input.projectId, open: true, removedAt: null }, _count: { _all: true } }),
      ]);
      const since = await pausedSinceOf(
        ctx.deps,
        organizationId,
        rows.filter((row) => boardStateOf(row, row.connection).state === "paused").map((row) => row.connection),
      );
      // Each connection's adapter is built once, for its attached boards only.
      const lookups = new Map<string, Promise<TrackerLookup>>();
      const lookupOf = (connectionId: ConnectionId): Promise<TrackerLookup> => {
        const held = lookups.get(connectionId);
        if (held !== undefined) return held;
        const made = ctx.deps.trackers.forConnection(organizationId, connectionId);
        lookups.set(connectionId, made);
        return made;
      };

      const boards = await Promise.all(
        rows.map(async (row) => {
          const named = ticketConnectionOf(row.connection);
          if (named === null) return [];
          const state = boardStateOf(row, row.connection);
          const found = state.state === "attached" ? await lookupOf(named.id) : null;
          const tracker = found?.ok === true ? found.tracker.tracker : null;
          const mapping = parseBoardMapping(row.statusMap);
          const ref = boardRefOf(row);
          const [statuses, integration, lastEvent] = await Promise.all([
            tracker === null ? Promise.resolve(null) : tracker.listStatuses(ref),
            tracker === null ? Promise.resolve(null) : tracker.detectCodeHostIntegration({ externalId: row.externalId }),
            lastEventOf(db, row),
          ]);
          // The check is refreshed as the page loads; a tracker that can't say leaves the last answer.
          let detected = row.integrationDetected;
          if (integration?.ok === true && integration.value.installed !== row.integrationDetected) {
            detected = integration.value.installed;
            await db.board.update({ where: { id: row.id }, data: { integrationDetected: detected } });
          }
          const statusList = statuses?.ok === true ? statuses.value : null;
          const statusesError = found === null ? null : !found.ok ? found.message : statuses?.ok === false ? `The tracker did not list the board's statuses: ${statuses.error.message}` : null;
          const accountKind = row.connection.codeHostInstallation?.accountKind ?? null;
          return [
            {
              id: boardIdSchema.parse(row.id),
              name: row.name,
              key: row.key,
              externalId: row.externalId,
              connection: { ...named, state: row.connection.state, mode: row.connection.webhookMode, agentMode: row.connection.agentModeAt !== null },
              state: boardStateViewOf(state, since.get(row.connectionId) ?? row.connection.updatedAt.getTime()),
              capabilities: ctx.deps.trackers.capabilities[named.kind],
              attachedAt: row.createdAt.getTime(),
              openTickets: openCounts.find((count) => count.boardId === row.id)?._count._all ?? 0,
              lastPolledAt: row.lastPolledAt?.getTime() ?? null,
              lastEvent,
              integration: detected === null ? ("unknown" as const) : detected ? ("installed" as const) : ("not_installed" as const),
              mapping,
              statusGroups: statusList === null ? null : groupStatuses(statusList),
              statusesError,
              missingStatuses: statusList === null || mapping === null ? [] : [...unknownMappedStatuses(mapping, statusList)],
              startFromLinear: row.agentMode,
              ticketsForPromptTasks: row.ticketsForPromptTasks,
              visibility: boardVisibilityOf(row.visibility),
              projectGrant: projectGrantOf(mapping, row.connection.permissions),
              projectsReadGrant: boardProjectsReadGrantOf(mapping, row.connection.permissions, accountKind),
              issueFieldsGrant: issueFieldsGrantOf(mapping, row.connection.permissions, accountKind),
            },
          ];
        }),
      );
      return {
        connections: connections.map((connection) => ({ id: connection.id, kind: connection.kind, name: connection.name, state: connection.state })),
        pollSeconds: settings.trackerPollSeconds,
        canEdit,
        boards: boards.flat(),
      };
    }),

  /**
   * Attaches a team or project of one of the organization's active connections as a board: drafts
   * its mapping from its statuses and the integration check (spec section 3, step 2), and enqueues
   * the first full poll, in the same transaction. The same external ID under two connections is two
   * boards (ADR 0071).
   */
  attach: projectProcedure("admin", attachBoardInputSchema)
    .output(z.object({ boardId: boardIdSchema, mapping: boardMappingSchema, integrationInstalled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const { db, ports } = ctx.deps;
      const organizationId = ctx.scope.organizationId;
      const tracker = await trackerOf(ctx.deps, organizationId, input.connectionId);
      const result = await db.$transaction(
        async (tx) => {
          const attached = await attachBoard({ tx, scope: ctx.scope, tracker, ...ports }, input);
          if (attached.ok) {
            await ports.jobs.enqueueInTx(tx, "tracker.poll-board", { organizationId, boardId: attached.boardId }, { group: { id: tracker.connectionId } });
          }
          return attached;
        },
        { timeout: 30_000, maxWait: 10_000 },
      );
      const attached = unwrap(result, {
        "not-found": "NOT_FOUND",
        forbidden: "FORBIDDEN",
        "no-connection": "PRECONDITION_FAILED",
        "already-attached": "CONFLICT",
        "no-started-status": "PRECONDITION_FAILED",
        "no-done-status": "PRECONDITION_FAILED",
        "tracker-failed": "BAD_GATEWAY",
      });
      return { boardId: attached.boardId, mapping: attached.mapping, integrationInstalled: attached.integrationInstalled };
    }),

  /**
   * A board's workflow (boards-mixed.md, Jira's mapping), from its own connection: the statuses with
   * their categories, the transitions, and for the mapping (the one being edited, or the saved one)
   * each step's `by …` lines and the statuses no route leaves toward its target. Without workflow
   * access, `readable: false` and the statuses alone. Only a tracker whose statuses form a graph
   * has one; a paused board's tracker isn't asked. Every member who can open the project reads it.
   */
  workflow: boardProcedure("read", z.strictObject({ boardId: boardIdSchema, mapping: boardMappingSchema.optional() }))
    .output(workflowSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      if (boardStateOf(board, board.connection).state !== "attached") {
        return refusePaused(board.connection);
      }
      const tracker = await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId));
      if (!tracker.tracker.capabilities.statusGraph) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${tracker.name} moves a ticket by writing its status: it has no workflow to read` });
      }
      const read = await tracker.tracker.readWorkflow({ externalId: board.externalId });
      if (!read.ok) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: `The tracker did not answer the board's workflow (${read.error.code}): ${read.error.message}` });
      }
      const workflow = read.value;
      const statuses = [...workflow.statuses].sort((a, b) => a.position - b.position).map((status) => ({ id: status.id, name: status.name, category: status.category }));
      if (!workflow.readable) {
        return { readable: false as const, statuses };
      }
      const mapping = input.mapping ?? parseBoardMapping(board.statusMap);
      const reach = mapping === null ? null : mappingReachability(workflow, mapping);
      return {
        readable: true as const,
        statuses,
        transitions: workflow.transitions.map((transition) => ({ id: transition.id, name: transition.name, from: transition.from === "any" ? ("any" as const) : [...transition.from], to: transition.to })),
        steps:
          reach?.readable === true
            ? reach.steps.map((step) => ({
                step: step.step,
                target: step.target,
                by: step.by.map((line) => ({ transition: { id: line.transition.id, name: line.transition.name }, from: line.from === "any" ? ("any" as const) : [...line.from] })),
                unreachable: [...step.unreachable],
              }))
            : [],
        reach: statusReachOf(workflow),
      };
    }),

  /** Saves the mapping after checking each status still exists on the board's own tracker. A paused board's is refused. */
  saveMapping: boardProcedure("admin", z.strictObject({ boardId: boardIdSchema, mapping: boardMappingSchema }))
    .output(z.object({ mapping: boardMappingSchema }))
    .mutation(async ({ ctx, input }) => {
      const saved = await saveThroughBoard(ctx.deps, ctx.scope, input.boardId, input.mapping);
      return { mapping: saved.mapping };
    }),

  /**
   * "Done is moved by" (boards-mixed.md): the tracker (its own GitHub integration, or a Jira
   * automation rule) or ostra. Named for both kinds; stored as the mapping's `doneBy`
   * (`integration` or `ostra`), checked and audited as a saved mapping. A board without a mapping,
   * or a paused one, is refused.
   */
  setDoneBy: boardProcedure("admin", z.strictObject({ boardId: boardIdSchema, by: z.enum(["tracker", "ostra"]) }))
    .output(z.object({ mapping: boardMappingSchema }))
    .mutation(async ({ ctx, input }) => {
      const board = await boardWithConnection(ctx.deps, ctx.scope.organizationId, input.boardId);
      const mapping = parseBoardMapping(board.statusMap);
      if (mapping === null) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This board has no mapping yet: save one first" });
      }
      const saved = await saveThroughBoard(ctx.deps, ctx.scope, input.boardId, { ...mapping, doneBy: input.by === "tracker" ? "integration" : "ostra" });
      return { mapping: saved.mapping };
    }),

  /**
   * "Create step labels" on a GitHub repo board (F-154, boards-github-mapping): asks the board's own
   * connection to make `ostra: in progress` and `ostra: in review` on the repo (one it has already is
   * kept) and answers their statuses for the mapping, which isn't changed here: the admin picks them
   * and saves. Another tracker's board is `PRECONDITION_FAILED`; a paused one's too. Project admins.
   */
  createStepLabels: boardProcedure("admin", createStepLabelsInputSchema)
    .output(z.object({ started: statusViewSchema, inReview: statusViewSchema }))
    .mutation(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      if (board.connection.kind !== "github_issues") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a GitHub repo board has step labels" });
      }
      if (boardStateOf(board, board.connection).state !== "attached") {
        return refusePaused(board.connection);
      }
      const tracker = await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId));
      const result = await ctx.deps.db.$transaction((tx) => createStepLabels({ tx, scope: ctx.scope, tracker, ...ctx.deps.ports }, input), { timeout: 30_000, maxWait: 10_000 });
      const made = unwrap(result, { "not-found": "NOT_FOUND", forbidden: "FORBIDDEN", "board-paused": "PRECONDITION_FAILED", unsupported: "PRECONDITION_FAILED", "tracker-failed": "BAD_GATEWAY" });
      const view = (status: TrackerStatus) => ({ id: status.id, name: status.name, category: status.category, vendorType: status.vendorType, position: status.position });
      return { started: view(made.started), inReview: view(made.inReview) };
    }),

  /**
   * A repo board's GitHub Project choice (F-154/c11, boards-github-project): the organization's
   * projects and, with `projectNumber`, that project's single-select fields and their options,
   * through the board's own connection. A board that can't take one says why (`availability`):
   * another tracker's, a personal account's (before GitHub is asked), an installation without
   * `organization_projects` (what to grant), or a server without the Projects REST API. Project admins.
   */
  projects: boardProcedure("admin", listBoardProjectsInputSchema)
    .output(boardProjectsSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      const reads = board.connection.kind === "github_issues" && boardStateOf(board, board.connection).state === "attached";
      const tracker = reads ? await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId)) : null;
      const result = await ctx.deps.db.$transaction((tx) => listBoardProjects({ tx, scope: ctx.scope, tracker }, input), { timeout: 30_000, maxWait: 10_000 });
      const projects = unwrap(result, { "not-found": "NOT_FOUND", forbidden: "FORBIDDEN", "board-paused": "PRECONDITION_FAILED", "tracker-failed": "BAD_GATEWAY" }).projects;
      if (projects.availability !== "available" || projects.fields === null) {
        return projects;
      }
      // Milestone 13's Status picker takes single-select fields only; `boards.projectFields` returns every dataType.
      return {
        ...projects,
        fields: projects.fields
          .filter((field) => field.dataType === undefined || field.dataType === "single_select")
          .map((field) => ({ id: field.id, name: field.name, options: field.options.map((option) => ({ id: option.id, name: option.name })) })),
      };
    }),

  /**
   * Milestone 14 (F-161/c3, ADR 0077 section 4): parses a pasted GitHub issue search into ostra's
   * structured ticket conditions, or returns the refused qualifier message. Pure; never calls GitHub.
   * Project admins only.
   */
  parseGitHubSearch: projectProcedure("admin", z.strictObject({ projectId: projectIdSchema, text: z.string().max(4096) }))
    .output(parsedGitHubSearchSchema)
    .query(({ input }) => {
      const parsed = parseGitHubSearch(input.text);
      if (parsed.ok) {
        return { ok: true as const, conditions: parsed.conditions };
      }
      return {
        ok: false as const,
        reason: parsed.reason,
        refused: [...parsed.refused],
        message: refusedGitHubSearchLine(parsed),
      };
    }),

  /**
   * Milestone 14 (F-159/c3, ADR 0077 section 2): the board's issue fields (names, types and options
   * only). Answers `source: "defined"` when the organization holds "Issue Fields: read", else
   * `source: "seen"` from the board's cached tickets. Every member who can open the project reads it.
   */
  fields: boardProcedure("read", z.strictObject({ boardId: boardIdSchema }))
    .output(boardFieldsSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      if (boardStateOf(board, board.connection).state !== "attached") {
        return refusePaused(board.connection);
      }
      const tracker = await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId));
      const seen = await seenFieldsOf(ctx.deps, organizationId, input.boardId);
      const listed = await tracker.tracker.listFields({ externalId: board.externalId }, seen);
      if (!listed.ok) {
        if (listed.error.code === "unsupported") {
          return { source: "seen" as const, fields: [] };
        }
        throw new TRPCError({ code: "BAD_GATEWAY", message: `The tracker did not list the board's fields (${listed.error.code}): ${listed.error.message}` });
      }
      return {
        source: listed.value.source,
        fields: listed.value.fields.map((field) => ({
          name: field.name,
          type: field.type,
          options: [...field.options],
        })),
      };
    }),

  /**
   * Milestone 14 (F-160/c1, ADR 0077 section 3): the board's ticket types (IDs and names only).
   * Trackers without `ticketTypes` answer an empty list. Every member who can open the project reads it.
   */
  types: boardProcedure("read", z.strictObject({ boardId: boardIdSchema }))
    .output(boardTypesSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      if (boardStateOf(board, board.connection).state !== "attached") {
        return refusePaused(board.connection);
      }
      const tracker = await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId));
      if (!tracker.tracker.capabilities.ticketTypes) {
        return { types: [] };
      }
      const listed = await tracker.tracker.listTicketTypes({ externalId: board.externalId });
      if (!listed.ok) {
        if (listed.error.code === "unsupported") {
          return { types: [] };
        }
        throw new TRPCError({ code: "BAD_GATEWAY", message: `The tracker did not list the board's ticket types (${listed.error.code}): ${listed.error.message}` });
      }
      return { types: listed.value.map((type) => ({ id: type.id, name: type.name })) };
    }),

  /**
   * Milestone 14 (F-165/c3, ADR 0077 section 8): the organization's Projects and, with `projectNumber`,
   * every field of that Project with its `dataType` and options (names and options only). Personal
   * account boards are refused (`personal-account`) before GitHub is asked. Every member who can open
   * the project reads it.
   */
  projectFields: boardProcedure("read", z.strictObject({ boardId: boardIdSchema, projectNumber: z.number().int().positive().optional() }))
    .output(boardProjectFieldsSchema)
    .query(async ({ ctx, input }) => {
      const organizationId = ctx.scope.organizationId;
      const board = await boardWithConnection(ctx.deps, organizationId, input.boardId);
      if (board.connection.kind !== "github_issues") {
        return { availability: "not-github" as const, message: projectsReadUnavailableWords("not-github") };
      }
      if (board.connection.codeHostInstallation?.accountKind === "user") {
        return { availability: "personal-account" as const, message: projectsReadUnavailableWords("personal-account") };
      }
      if (boardStateOf(board, board.connection).state !== "attached") {
        return refusePaused(board.connection);
      }
      const tracker = await trackerOf(ctx.deps, organizationId, connectionIdSchema.parse(board.connectionId));
      const ref = { externalId: board.externalId };
      const mapFailure = (error: AdapterError) => {
        const reason = projectUnavailableOfError(error);
        if (reason !== null) {
          return { availability: reason, message: projectsReadUnavailableWords(reason) };
        }
        throw new TRPCError({ code: "BAD_GATEWAY", message: `GitHub did not list the projects (${error.code}): ${error.message}` });
      };
      const projects = await tracker.tracker.listProjects(ref);
      if (!projects.ok) {
        return mapFailure(projects.error);
      }
      const projectList = projects.value.map((project) => ({ number: project.number, nodeId: project.nodeId, title: project.title, closed: project.closed }));
      if (input.projectNumber === undefined) {
        return { availability: "available" as const, projects: projectList, fields: null };
      }
      const fields = await tracker.tracker.listProjectFields(ref, input.projectNumber);
      if (!fields.ok) {
        return mapFailure(fields.error);
      }
      return {
        availability: "available" as const,
        projects: projectList,
        fields: fields.value.map((field) => ({
          id: field.id,
          name: field.name,
          dataType: field.dataType ?? "single_select",
          options: field.options.map((option) => ({ id: option.id, name: option.name })),
        })),
      };
    }),

  /**
   * Detaches the board: no more polling, no new task from it. Its tickets stay cached and its
   * tasks keep their links.
   */
  detach: boardProcedure("admin", z.strictObject({ boardId: boardIdSchema }))
    .output(z.object({ boardId: boardIdSchema }))
    .mutation(async ({ ctx, input }) => {
      const { db, ports } = ctx.deps;
      const result = await db.$transaction((tx) => detachBoard({ tx, scope: ctx.scope, ...ports }, input));
      const detached = unwrap(result, { "not-found": "NOT_FOUND", forbidden: "FORBIDDEN", "already-detached": "CONFLICT" });
      return { boardId: detached.boardId };
    }),
});
