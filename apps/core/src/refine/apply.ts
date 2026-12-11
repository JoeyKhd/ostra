import type { Logger, Ticket, TicketFieldWrite, TrackerAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { notifyChannels } from "@ostra/db";
import {
  boardRefOf,
  appendServerEvent,
  defaultChildType,
  draftOfRow,
  draftTicketText,
  parseBoardMapping,
  parseCachedFields,
  seedBuiltInProfiles,
  taskPageUrl,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, JobQueue } from "@ostra/domain";
import type { JobHandler } from "@ostra/jobs";
import {
  connectionIdSchema,
  externalTicketIdSchema,
  organizationIdSchema,
  projectIdSchema,
  sessionIdSchema,
  taskIdSchema,
  taskSeqSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type { OrganizationId, TicketKey } from "@ostra/protocol";

import type { ConnectionTrackers } from "../tracker/connections.ts";

// "Update ticket" (F-099, ADR 0028 amended; milestone 6's ticket 15): `draft.apply`, one job per
// draft version (its key), writes the version to the ticket through the connection's adapter:
//   1. the description, rendered by the domain (a section for each field the tracker can't hold;
//      the criteria in their own field where it has one, `ticketFields.acceptanceCriteria`);
//   2. each image, attached where the tracker takes files (`attachments`), else named in the
//      description;
//   3. each sub-ticket, a sub-issue under the ticket where the tracker has them (`subIssues`), else
//      a ticket of its own linked from it.
// The job runs once per version: its `draft.applied` event is the mark a replay finds. A retry
// after a part of it went out looks each sub-ticket up by its marker before making it, so none is
// made twice; an image already attached has `attachedAt`, and one the tracker took before a crash
// kept `attachedAt` from being written carries its own marker (`listAttachments`), so it isn't
// attached twice either. A draft's text never reaches a log line.

export type DraftApplyDeps = {
  readonly db: Db;
  readonly trackers: ConnectionTrackers;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  /** The panel's address, for the sub-tickets' marker. */
  readonly publicUrl: string;
  readonly logger: Logger;
  /** A stored blob's bytes (milestone 2's blobs), for an image to attach; `null` when it's gone. */
  readonly readBlob: (organizationId: OrganizationId, blobId: string) => Promise<Uint8Array | null>;
  /** Milestone 14 (F-159/c4): audit log for `tracker.fields-written` (names + counts only, never values). */
  readonly audit?: AuditLog;
};

/** How far back a retry looks for the sub-tickets it made: an hour is far more than a job's retries. */
const LOOKBACK_MS = 60 * 60_000;

/** The line each sub-ticket carries, so a retry finds the one it made. */
const markerOf = (taskUrl: string, version: number, index: number): string =>
  `Made by ostra from the draft for ${taskUrl} (version ${String(version)}, part ${String(index + 1)})`;

const findMade = async (
  tracker: TrackerAdapter,
  board: { readonly externalId: string },
  marker: string,
  since: number,
): Promise<Ticket | null> => {
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const listed = await tracker.listTickets({
      board,
      updatedSince: since,
      order: "updatedAt",
      pageSize: 50,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!listed.ok) throw new Error(`the tracker couldn't list tickets (${listed.error.code})`);
    const found = listed.value.tickets.find(
      (ticket) => ticket.description?.includes(marker) === true,
    );
    if (found !== undefined) return found;
    if (listed.value.nextCursor === null) return null;
    cursor = listed.value.nextCursor;
  }
  return null;
};

/**
 * The words every attachment a draft's "Update ticket" made carries in its subtitle: milestone 9
 * (ticket 12) tells ostra's own attachments by them, and leaves them out of a ticket's files.
 */
export const DRAFT_ATTACHMENT_MARKER = "Attached by ostra from a draft";

/** The subtitle each attached image carries, so a retry finds the one it attached: ostra's words and the image's ID. */
const imageMarkerOf = (imageId: string): string =>
  `${DRAFT_ATTACHMENT_MARKER} (image ${imageId})`;

const fail = (what: string, code: string): never => {
  throw new Error(`${what} failed (${code})`);
};

export const draftApplyHandler =
  (deps: DraftApplyDeps): JobHandler<"draft.apply"> =>
  async (context) => {
    const organizationId = organizationIdSchema.parse(context.payload.organizationId);
    const logger = context.logger.child({
      organizationId,
      draftId: context.payload.draftId,
      version: context.payload.version,
    });
    const draftRow = await deps.db.refineDraft.findFirst({
      where: { id: context.payload.draftId, organizationId, version: context.payload.version },
      include: {
        images: { orderBy: { createdAt: "asc" } },
        task: { select: { id: true, projectId: true, ticketId: true, boardId: true } },
      },
    });
    if (draftRow?.appliedAt === null || draftRow === null) {
      // Nothing goes to the tracker that a member didn't send.
      logger.info("draft.apply-skipped", {
        reason: draftRow === null ? "no-draft" : "not-applied",
      });
      return;
    }
    const taskId = taskIdSchema.parse(draftRow.task.id);
    const applied = await deps.db.event.findFirst({
      where: { taskId, kind: "draft.applied", payload: { path: ["draftId"], equals: draftRow.id } },
      select: { seq: true },
    });
    if (applied !== null) {
      logger.info("draft.apply-skipped", { reason: "already-applied" });
      return;
    }
    const draft = draftOfRow(draftRow);
    const ticketRow =
      draftRow.task.ticketId === null
        ? null
        : await deps.db.ticket.findFirst({ where: { id: draftRow.task.ticketId, organizationId } });
    const board =
      draftRow.task.boardId === null
        ? null
        : await deps.db.board.findFirst({ where: { id: draftRow.task.boardId, organizationId } });
    if (draft === null || ticketRow === null || board === null) {
      logger.warn("draft.apply-skipped", { reason: draft === null ? "unreadable" : "no-ticket" });
      return;
    }
    const lookup = await deps.trackers.forConnection(
      organizationId,
      connectionIdSchema.parse(board.connectionId),
    );
    if (!lookup.ok) {
      throw new Error(`the tracker isn't usable: ${lookup.reason}`);
    }
    const tracker = lookup.value.tracker;
    const caps = tracker.capabilities;
    const boardRef = boardRefOf(board);
    const mapping = parseBoardMapping(board.statusMap);
    const ref = { externalId: externalTicketIdSchema.parse(ticketRow.externalId) };
    const taskUrl = taskPageUrl(deps.publicUrl, taskId);
    // Milestone 14 (F-160/c3): sub-tickets take the board's child type (default `"Task"` on a
    // GitHub repo that has it); Jira keeps its own sub-task rule.
    let childType: string | null = null;
    if (caps.ticketTypes && lookup.value.kind !== "jira") {
      if (mapping?.childType !== undefined) {
        childType = mapping.childType;
      } else if (lookup.value.kind === "github_issues") {
        const types = await tracker.listTicketTypes(boardRef);
        if (types.ok) {
          childType = defaultChildType(types.value);
        }
      }
    }
    // Milestone 14 (F-159/c4): resolve the board's Priority field write for parent & sub-tickets.
    let priorityWrite: TicketFieldWrite | null = null;
    if (mapping?.priorityField !== undefined) {
      const priorityField = mapping.priorityField;
      const wantedName = priorityField.name.trim().toLowerCase();
      const cachedField = parseCachedFields(ticketRow.fields).find(
        (field) => field.name.trim().toLowerCase() === wantedName && field.type === "single_select" && field.visible !== false && field.value !== null,
      );
      const fromField = cachedField?.type === "single_select" ? cachedField.value : null;
      const fromPriority =
        ticketRow.priority === null
          ? null
          : (Object.entries(priorityField.options).find(([, level]) => level === ticketRow.priority)?.[0] ?? null);
      const option = fromField ?? fromPriority;
      if (option !== null) {
        priorityWrite = { name: priorityField.name, type: "single_select", value: option };
      }
    }
    const droppedFields: { readonly ticketKey: string; readonly fieldName: string }[] = [];
    let fieldWritesAttempted = 0;
    // Ticket 41: a write that fails records the part it stopped at, for the panel's "partly applied"
    // and "Retry sync"; a retry a member asked for looks its sub-tickets up as a queue retry does.
    let part: "images" | "description" | "sub_tickets" = "images";
    const retried = context.retryCount > 0 || draftRow.applyFailedAt !== null;
    try {
      // 2 first: what can't be attached is named in the description.
      const unattached: string[] = [];
      // The markers already on the ticket, read once: an earlier try's attach whose `attachedAt` a
      // crash kept from being written.
      let onTicket: ReadonlySet<string> | null = null;
      const markersOnTicket = async (): Promise<ReadonlySet<string>> => {
        if (onTicket !== null) return onTicket;
        const listed = await tracker.listAttachments(boardRef, ref);
        if (!listed.ok) return fail("reading the ticket's attachments", listed.error.code);
        onTicket = new Set(
          listed.value.flatMap((one) => (one.subtitle === null ? [] : [one.subtitle])),
        );
        return onTicket;
      };
      for (const image of draftRow.images) {
        if (image.attachedAt !== null) continue;
        if (!caps.attachments) {
          unattached.push(image.name);
          continue;
        }
        const marker = imageMarkerOf(image.id);
        if (!(await markersOnTicket()).has(marker)) {
          const bytes = await deps.readBlob(organizationId, image.blobId);
          if (bytes === null) {
            unattached.push(image.name);
            continue;
          }
          const attached = await tracker.attachFile(boardRef, ref, {
            name: image.name,
            contentType: image.contentType,
            bytes,
            marker,
          });
          if (!attached.ok) fail("attaching an image", attached.error.code);
        }
        await deps.db.refineDraftImage.update({
          where: { id: image.id },
          data: { attachedAt: new Date(deps.clock.now()) },
        });
      }

      part = "description";
      // 1. The description, with the criteria in their own field where the tracker has one: the
      // domain's `draftTicketText`, the same text the panel's preview shows (ticket 27).
      const text = draftTicketText(draft, {
        acceptanceCriteriaField: caps.ticketFields.acceptanceCriteria,
        unattachedImages: unattached,
        taskUrl,
      });
      const updated = await tracker.updateTicket(boardRef, ref, {
        description: text.description,
        ...(text.acceptanceCriteria === null
          ? {}
          : { acceptanceCriteria: text.acceptanceCriteria }),
      });
      if (!updated.ok) fail("writing the description", updated.error.code);

      // Milestone 14 (F-159/c4): write the parent's Priority field and read back; a dropped value
      // is reported without failing the draft.
      if (priorityWrite !== null) {
        fieldWritesAttempted += 1;
        const written = await tracker.setTicketFields(boardRef, ref, [priorityWrite]);
        if (written.ok) {
          for (const dropped of written.value.dropped) {
            droppedFields.push({ ticketKey: ticketRow.key, fieldName: dropped });
          }
        } else if (written.error.code === "unsupported") {
          droppedFields.push({ ticketKey: ticketRow.key, fieldName: priorityWrite.name });
        } else {
          fail("writing ticket fields", written.error.code);
        }
      }

      part = "sub_tickets";
      // 3. The sub-tickets, once each.
      const subTicketKeys: TicketKey[] = [];
      const since = (draftRow.appliedAt.getTime() || deps.clock.now()) - LOOKBACK_MS;
      for (const [index, sub] of draft.subTickets.entries()) {
        const marker = markerOf(taskUrl, draftRow.version, index);
        const found = retried ? await findMade(tracker, boardRef, marker, since) : null;
        const made =
          found ??
          (await (async () => {
            const created = await tracker.createTicket(boardRef, {
              title: sub.title,
              description: `${sub.description}\n\n${marker}`,
              ...(caps.subIssues ? { parent: ref } : {}),
              ...(childType === null ? {} : { type: childType }),
              ...(priorityWrite === null ? {} : { fields: [priorityWrite] }),
            });
            if (!created.ok) return fail("creating a sub-ticket", created.error.code);
            return created.value;
          })());
        if (priorityWrite !== null && found === null) {
          fieldWritesAttempted += 1;
          const wantedName = priorityWrite.name.trim().toLowerCase();
          const kept = (made.fields ?? []).find(
            (field) =>
              field.name.trim().toLowerCase() === wantedName &&
              field.type === "single_select" &&
              field.value !== null &&
              typeof priorityWrite.value === "string" &&
              field.value.trim().toLowerCase() === priorityWrite.value.trim().toLowerCase(),
          );
          if (kept === undefined) {
            droppedFields.push({ ticketKey: made.key, fieldName: priorityWrite.name });
          }
        }
        if (!caps.subIssues) {
          // No sub-issues: the parent links to it instead, also for one an earlier try made but
          // couldn't link (`linkTask` is once per URL, so a link already there stays one).
          const linked = await tracker.linkTask(boardRef, ref, {
            url: made.url,
            title: made.title.slice(0, 256),
            subtitle: made.key,
          });
          if (!linked.ok) fail("linking a sub-ticket", linked.error.code);
        }
        subTicketKeys.push(ticketKeySchema.parse(made.key));
      }

      await deps.db.$transaction(async (tx) => {
        // Written whole: a failure an earlier try recorded is over.
        await tx.refineDraft.update({
          where: { id: draftRow.id },
          data: { applyFailedAt: null, applyFailedPart: null },
        });
        const session = await tx.session.findFirst({
          where: { taskId },
          orderBy: { startedAt: "desc" },
          select: { id: true },
        });
        const projectId = projectIdSchema.parse(draftRow.task.projectId);
        if (session !== null) {
          await appendServerEvent(tx, {
            organizationId,
            projectId,
            taskId,
            sessionId: sessionIdSchema.parse(session.id),
            at: deps.clock.now(),
            event: {
              kind: "draft.applied",
              draftId: context.payload.draftId,
              ticketKey: ticketKeySchema.parse(ticketRow.key),
              subTickets: subTicketKeys,
            },
          });
          if (droppedFields.length > 0) {
            const counter = await tx.task.update({
              where: { id: taskId },
              data: { eventSeq: { increment: 1 } },
              select: { eventSeq: true },
            });
            const seq = taskSeqSchema.parse(counter.eventSeq);
            const names = [...new Set(droppedFields.map((entry) => entry.fieldName))];
            await tx.event.create({
              data: {
                organizationId,
                projectId,
                taskId,
                seq,
                sessionId: sessionIdSchema.parse(session.id),
                sessionSeq: null,
                leaseEpoch: null,
                kind: "tracker.fields_notice",
                payload: {
                  kind: "tracker.fields_notice",
                  draftId: context.payload.draftId,
                  droppedFields,
                  line: `GitHub didn't keep ${names.join(", ")} on ${String(droppedFields.length)} ${droppedFields.length === 1 ? "issue" : "issues"}.`,
                },
                occurredAt: new Date(deps.clock.now()),
              },
            });
            const notifyPayload = JSON.stringify({ taskId, seq });
            await tx.$executeRaw`SELECT pg_notify(${notifyChannels.taskEvents}, ${notifyPayload})`;
          }
        }
        if (fieldWritesAttempted > 0 && priorityWrite !== null && deps.audit !== undefined) {
          await deps.audit.recordInTx(tx, {
            organizationId,
            projectId,
            actor: { kind: "system", id: null },
            action: "tracker.fields-written",
            entity: "task",
            entityId: taskId,
            data: {
              draftId: context.payload.draftId,
              fieldName: priorityWrite.name,
              attempted: fieldWritesAttempted,
              dropped: droppedFields.length,
            },
          });
        }
        await deps.notices.emitInTx(tx, {
          organizationId,
          projectId,
          entity: "task",
          entityId: taskId,
        });
      });
      logger.info("draft.applied", {
        subTickets: subTicketKeys.length,
        attached: draftRow.images.length - unattached.length,
        ...(fieldWritesAttempted > 0 ? { fieldWritesAttempted, fieldsDropped: droppedFields.length } : {}),
      });
    } catch (error) {
      // The part it stopped at, for the panel; the queue retries the job, and a member's
      // "Retry sync" can run it again once the queue gives up.
      await deps.db.refineDraft.update({
        where: { id: draftRow.id },
        data: { applyFailedAt: new Date(deps.clock.now()), applyFailedPart: part },
      });
      logger.warn("draft.apply-failed", { part });
      throw error;
    }
  };

// ---------- the built-in profiles ----------

export type SeedProfilesDeps = {
  readonly db: Db;
  readonly jobs: JobQueue;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
};

/** `profiles.seed-built-in`: the organization's Refine and Review profiles. */
export const seedProfilesHandler =
  (deps: SeedProfilesDeps): JobHandler<"profiles.seed-built-in"> =>
  async (context) => {
    const organizationId = organizationIdSchema.parse(context.payload.organizationId);
    const seeded = await deps.db.$transaction((tx) =>
      seedBuiltInProfiles(
        { tx, jobs: deps.jobs, notices: deps.notices, audit: deps.audit, clock: deps.clock },
        { organizationId },
      ),
    );
    if (seeded.created > 0) {
      context.logger.info("profiles.seeded", { organizationId, created: seeded.created });
    }
  };

/** Once at start: every organization without its Refine profile gets the job (one per organization, by its key). */
export const enqueueBuiltInProfileSeeds = async (deps: {
  readonly db: Db;
  readonly jobs: JobQueue;
}): Promise<number> => {
  const missing = await deps.db.organization.findMany({
    where: { agentProfiles: { none: { builtInKind: "refine" } } },
    select: { id: true },
    take: 1000,
  });
  for (const { id } of missing) {
    await deps.db.$transaction((tx) =>
      deps.jobs.enqueueInTx(tx, "profiles.seed-built-in", {
        organizationId: organizationIdSchema.parse(id),
      }),
    );
  }
  return missing.length;
};
