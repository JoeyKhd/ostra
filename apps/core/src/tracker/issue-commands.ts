import type { Logger, TrackerBoardVisibility } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import {
  appendMemberMessageInTx,
  attachedBoardWhere,
  boardRefOf,
  decideIssueCommand,
  githubNoReplyAddress,
  hasRepoAccessAssociation,
  isLiveTaskState,
  issueCommandLinkReply,
  parseIssueCommand,
  sendMemberMessageInTx,
  startTicketTask,
} from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock, CommandOutbox, JobQueue, MemberScope, ProjectRole, SessionTimers, SpendCapSettings } from "@ostra/domain";
import {
  clientMessageIdSchema,
  externalTicketIdSchema,
  memberIdSchema,
  projectIdSchema,
  taskIdSchema,
  ticketIdSchema,
  ticketKeySchema,
} from "@ostra/protocol";
import type { ConnectionId, OrganizationId, ProjectId, TaskId } from "@ostra/protocol";
import { z } from "zod";

import { prefetchLinkedDocsForTask } from "../connectors/linked-docs.ts";
import type { LinkedDocsPrefetchDeps } from "../connectors/linked-docs.ts";
import type { ConnectionTrackers } from "./connections.ts";

// Issue commands (milestone 14, F-162, ADR 0077 section 6; Q391, Q392, Q393): `/ostra` and `@ostra`
// on a GitHub issue (`issue_comment.created`, non-PR). Parsed with `parseIssueCommand`, matched by
// `User.githubUserId`, decided by `decideIssueCommand`:
// - `start` (`code` or `refine`), `message` (steer), `reopen`: react 👀 (`react`), then act through
//   the existing domain use cases (`startTicketTask`, `sendMemberMessageInTx`);
// - `reply-link-your-account`: post the one-time link reply (`commandReplyAt`) for unlinked
//   collaborators/members/owners;
// - `ignore`: ZERO GitHub writes (not even a reaction), especially for outside authors on public
//   repos or accounts linked in another organization.
// Audit `tracker.issue-command` and log IDs + outcome only: never comment text, logins or names.

export type IssueCommandDeps = {
  readonly db: Db;
  readonly trackers: ConnectionTrackers;
  readonly jobs: JobQueue;
  readonly outbox: CommandOutbox;
  readonly notices: ChangeNotices;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly publicUrl: string;
  readonly logger: Logger;
  readonly spendCap?: SpendCapSettings;
  readonly timers?: SessionTimers;
  /** Milestone 16 (F-178/c1, F-178/c2): linked-doc pre-fetch for trusted issue commands. */
  readonly linkedDocs?: LinkedDocsPrefetchDeps;
};

export type IssueCommandResult =
  | { readonly outcome: "no-command" }
  | { readonly outcome: "skipped"; readonly reason: string }
  | { readonly outcome: "ignored"; readonly reason: string }
  | { readonly outcome: "replied" }
  | { readonly outcome: "started"; readonly taskId: TaskId; readonly taskKind: "code" | "refine" }
  | { readonly outcome: "messaged"; readonly taskId: TaskId; readonly delivery: "steer" | "reopen" };

/** Loose schema for GitHub's `issue_comment` payload (vendor-owned format). */
const issueCommentPayloadSchema = z.looseObject({
  action: z.string(),
  repository: z.looseObject({
    id: z.number().int(),
    full_name: z.string(),
    private: z.boolean().optional(),
  }),
  issue: z.looseObject({
    id: z.number().int(),
    number: z.number().int().positive(),
    pull_request: z.unknown().optional(),
  }),
  comment: z.looseObject({
    id: z.number().int(),
    body: z.string().nullish(),
    author_association: z.string().nullish(),
    user: z
      .looseObject({
        id: z.number().int(),
        login: z.string(),
        type: z.string().optional(),
      })
      .nullish(),
  }),
});

/** Resolves a GitHub user ID to an active member scope in `organizationId`, or detects a link in another organization. */
const resolveGitHubMember = async (
  db: Db,
  organizationId: OrganizationId,
  githubUserId: string,
): Promise<{ readonly scope: MemberScope | null; readonly linkedInOtherOrg: boolean }> => {
  const user = await db.user.findFirst({ where: { githubUserId }, select: { id: true } });
  if (user === null) {
    return { scope: null, linkedInOtherOrg: false };
  }
  const member = await db.member.findUnique({
    where: { organizationId_userId: { organizationId, userId: user.id } },
    select: { id: true, role: true, state: true },
  });
  if (member?.state === "active") {
    const memberId = memberIdSchema.parse(member.id);
    const listed = await db.projectMember.findMany({
      where: { organizationId, memberId },
      select: { projectId: true, role: true },
    });
    const projectRoles = new Map<ProjectId, ProjectRole>(
      listed.map((row) => [projectIdSchema.parse(row.projectId), row.role] as const),
    );
    return {
      scope: { organizationId, memberId, role: member.role === "admin" ? "admin" : "member", projectRoles },
      linkedInOtherOrg: false,
    };
  }
  const other = await db.member.findFirst({
    where: { userId: user.id, state: "active", organizationId: { not: organizationId } },
    select: { id: true },
  });
  return { scope: null, linkedInOtherOrg: other !== null };
};

/**
 * Handles a GitHub `issue_comment.created` webhook on an issue (non-PR) after tracker ingest.
 * Exported for tests and wired from `github-issues-events.ts`.
 */
export const handleIssueCommand = async (
  deps: IssueCommandDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly connectionId: ConnectionId;
    readonly payload: unknown;
    readonly logger?: Logger;
  },
): Promise<IssueCommandResult> => {
  const logger = input.logger ?? deps.logger;
  const parsed = issueCommentPayloadSchema.safeParse(input.payload);
  if (!parsed.success) {
    return { outcome: "no-command" };
  }
  const { action, repository, issue, comment } = parsed.data;
  if (action !== "created") {
    return { outcome: "no-command" };
  }
  if (issue.pull_request !== undefined && issue.pull_request !== null) {
    return { outcome: "no-command" };
  }
  const command = parseIssueCommand(comment.body ?? "");
  if (command === null) {
    return { outcome: "no-command" };
  }
  if (comment.user === null || comment.user === undefined) {
    return { outcome: "ignored", reason: "no-author" };
  }

  const lookup = await deps.trackers.forConnection(input.organizationId, input.connectionId);
  if (!lookup.ok) {
    return { outcome: "skipped", reason: lookup.reason };
  }
  const { tracker, ownUserId } = lookup.value;
  if (!tracker.capabilities.commentCommands) {
    return { outcome: "skipped", reason: "unsupported" };
  }

  const commentId = String(comment.id);
  const ticketExternalId = externalTicketIdSchema.parse(String(issue.id));
  const githubUserId = String(comment.user.id);
  const isOwnUser = ownUserId !== null && githubUserId === ownUserId;
  const isBot = comment.user.type === "Bot";
  const association = comment.author_association ?? null;
  const repoVisibility: TrackerBoardVisibility = repository.private === true ? "private" : "public";
  const outside = repoVisibility === "public" ? !hasRepoAccessAssociation(association) : false;

  const tickets = await deps.db.ticket.findMany({
    where: {
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      externalId: ticketExternalId,
      removedAt: null,
      board: attachedBoardWhere,
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      key: true,
      projectId: true,
      commandReplyAt: true,
      project: { select: { id: true, access: true } },
      board: { select: { id: true, externalId: true, statusMap: true } },
    },
  });
  if (tickets.length === 0) {
    return { outcome: "skipped", reason: "not-on-a-board" };
  }

  const { scope: memberScope, linkedInOtherOrg } = await resolveGitHubMember(deps.db, input.organizationId, githubUserId);
  const accountUrl = deps.publicUrl.trim() === "" ? null : `${deps.publicUrl.replace(/\/+$/, "")}/account`;
  let lastResult: IssueCommandResult = { outcome: "skipped", reason: "not-on-a-board" };

  for (const ticket of tickets) {
    const projectId = projectIdSchema.parse(ticket.projectId);
    const ticketId = ticketIdSchema.parse(ticket.id);
    const boardRef = boardRefOf(ticket.board);

    // Replay guard: skip if this comment was already acted on for this ticket.
    const clientMessageId = clientMessageIdSchema.parse(`issue-comment:${commentId}`);
    const alreadyAudited = await deps.db.auditEntry.findFirst({
      where: {
        organizationId: input.organizationId,
        action: "tracker.issue-command",
        entityId: ticket.id,
        data: { path: ["commentId"], equals: commentId },
      },
      select: { id: true },
    });
    if (alreadyAudited !== null) {
      return { outcome: "skipped", reason: "duplicate" };
    }

    const tasks = await deps.db.task.findMany({
      where: { organizationId: input.organizationId, projectId, ticketId: ticket.id },
      orderBy: { createdAt: "desc" },
      select: { id: true, kind: true, state: true, driverMemberId: true },
    });
    const live = tasks.find((task) => isLiveTaskState(task.state)) ?? null;
    const finished =
      live === null
        ? (tasks.find((task) => !isLiveTaskState(task.state) && task.kind === command.verb) ??
            tasks.find((task) => !isLiveTaskState(task.state)) ??
            null)
        : null;

    const decision = decideIssueCommand({
      command,
      commenter: {
        githubUserId,
        isOwnUser,
        isBot,
        association,
        outside,
        linkedInOtherOrg,
      },
      member: memberScope,
      project: { id: projectId, organizationId: input.organizationId, access: ticket.project.access },
      ticket: { commandReplyAt: ticket.commandReplyAt },
      liveTask:
        live === null
          ? null
          : {
              id: taskIdSchema.parse(live.id),
              kind: live.kind,
              state: live.state,
              driverMemberId: live.driverMemberId === null ? null : memberIdSchema.parse(live.driverMemberId),
            },
      finishedTask:
        finished === null
          ? null
          : {
              id: taskIdSchema.parse(finished.id),
              kind: finished.kind,
              state: finished.state,
              driverMemberId: finished.driverMemberId === null ? null : memberIdSchema.parse(finished.driverMemberId),
            },
      repoVisibility,
    });

    const recordAudit = async (data: Record<string, string | number | boolean | null>, actorMemberId: string | null): Promise<void> => {
      await deps.db.$transaction((tx) =>
        deps.audit.recordInTx(tx, {
          organizationId: input.organizationId,
          projectId,
          actor: actorMemberId === null ? { kind: "system", id: null } : { kind: "member", id: actorMemberId },
          action: "tracker.issue-command",
          entity: "ticket",
          entityId: ticketId,
          data: { commentId, ticketId: ticket.id, trigger: command.trigger, verb: command.verb, ...data },
        }),
      );
    };

    switch (decision.kind) {
      case "ignore": {
        // CRITICAL (F-162/c4): zero GitHub API writes (not even a reaction).
        await recordAudit({ outcome: "ignored", reason: decision.reason }, memberScope?.memberId ?? null);
        logger.info("tracker.issue-command", {
          organizationId: input.organizationId,
          ticketId: ticket.id,
          commentId,
          outcome: "ignored",
          reason: decision.reason,
        });
        lastResult = { outcome: "ignored", reason: decision.reason };
        break;
      }

      case "reply-link-your-account": {
        const claimed = await deps.db.ticket.updateMany({
          where: { id: ticket.id, commandReplyAt: null },
          data: { commandReplyAt: new Date(deps.clock.now()) },
        });
        if (claimed.count === 0) {
          await recordAudit({ outcome: "ignored", reason: "already-replied-unlinked" }, null);
          lastResult = { outcome: "ignored", reason: "already-replied-unlinked" };
          break;
        }
        const replied = await tracker.comment(boardRef, ticketKeySchema.parse(ticket.key), issueCommandLinkReply(accountUrl));
        if (!replied.ok) {
          logger.warn("tracker.issue-command.reply-failed", {
            organizationId: input.organizationId,
            ticketId: ticket.id,
            commentId,
            code: replied.error.code,
          });
        }
        await recordAudit({ outcome: "replied-link-your-account", reason: decision.reason }, null);
        logger.info("tracker.issue-command", {
          organizationId: input.organizationId,
          ticketId: ticket.id,
          commentId,
          outcome: "replied-link-your-account",
        });
        return { outcome: "replied" };
      }

      case "start": {
        if (memberScope === null) {
          return { outcome: "ignored", reason: "not-a-member" };
        }
        // React 👀 first, then start through the existing use case (`startTicketTask`).
        const reacted = await tracker.react(boardRef, { ticket: { externalId: ticketExternalId }, commentId }, "eyes");
        if (!reacted.ok) {
          logger.warn("tracker.issue-command.react-failed", {
            organizationId: input.organizationId,
            ticketId: ticket.id,
            commentId,
            code: reacted.error.code,
          });
        }
        const started = await deps.db.$transaction(async (tx) => {
          const result = await startTicketTask(
            {
              tx,
              scope: memberScope,
              jobs: deps.jobs,
              notices: deps.notices,
              audit: deps.audit,
              clock: deps.clock,
              publicUrl: deps.publicUrl,
            },
            { projectId, ticketId, kind: decision.taskKind },
          );
          if (!result.ok) {
            await deps.audit.recordInTx(tx, {
              organizationId: input.organizationId,
              projectId,
              actor: { kind: "member", id: memberScope.memberId },
              action: "tracker.issue-command",
              entity: "ticket",
              entityId: ticketId,
              data: {
                commentId,
                ticketId: ticket.id,
                trigger: command.trigger,
                verb: command.verb,
                outcome: "start-refused",
                reason: result.error,
              },
            });
            return result;
          }
          if (decision.text !== "") {
            await appendMemberMessageInTx(
              tx,
              {
                organizationId: input.organizationId,
                projectId,
                taskId: result.taskId,
                sessionId: result.sessionId,
                at: deps.clock.now(),
              },
              {
                kind: "user.message",
                memberId: memberScope.memberId,
                clientMessageId,
                text: decision.text,
                delivery: "immediate",
                intent: "message",
              },
              null,
            );
          }
          await deps.audit.recordInTx(tx, {
            organizationId: input.organizationId,
            projectId,
            actor: { kind: "member", id: memberScope.memberId },
            action: "tracker.issue-command",
            entity: "ticket",
            entityId: ticketId,
            data: {
              commentId,
              ticketId: ticket.id,
              trigger: command.trigger,
              verb: command.verb,
              outcome: "started",
              taskKind: decision.taskKind,
              taskId: result.taskId,
            },
          });
          return result;
        });
        if (!started.ok) {
          logger.info("tracker.issue-command", {
            organizationId: input.organizationId,
            ticketId: ticket.id,
            commentId,
            outcome: "start-refused",
            reason: started.error,
          });
          return { outcome: "ignored", reason: started.error };
        }
        logger.info("tracker.issue-command", {
          organizationId: input.organizationId,
          ticketId: ticket.id,
          commentId,
          outcome: "started",
          taskKind: decision.taskKind,
          taskId: started.taskId,
        });
        return { outcome: "started", taskId: started.taskId, taskKind: decision.taskKind };
      }

      case "message":
      case "reopen": {
        if (memberScope === null) {
          return { outcome: "ignored", reason: "not-a-member" };
        }
        const reacted = await tracker.react(boardRef, { ticket: { externalId: ticketExternalId }, commentId }, "eyes");
        if (!reacted.ok) {
          logger.warn("tracker.issue-command.react-failed", {
            organizationId: input.organizationId,
            ticketId: ticket.id,
            commentId,
            code: reacted.error.code,
          });
        }
        const messageText =
          decision.text !== ""
            ? decision.text
            : decision.kind === "reopen"
              ? "Carry on where you stopped."
              : "Carry on.";
        const sent = await deps.db.$transaction(async (tx) => {
          const result = await sendMemberMessageInTx(
            {
              jobs: deps.jobs,
              outbox: deps.outbox,
              notices: deps.notices,
              audit: deps.audit,
              clock: deps.clock,
              spendCap: deps.spendCap,
              timers: deps.timers,
            },
            tx,
            memberScope,
            {
              taskId: decision.taskId,
              clientMessageId,
              text: messageText,
              intent: "message",
              // `decideIssueCommand` already enforced the driver check; `anyone` lets a member steer an unowned (automation) live task too.
              sender: live?.driverMemberId === null ? "anyone" : "driver",
              credit: { email: githubNoReplyAddress(githubUserId, comment.user?.login ?? githubUserId) },
            },
          );
          await deps.audit.recordInTx(tx, {
            organizationId: input.organizationId,
            projectId,
            actor: { kind: "member", id: memberScope.memberId },
            action: "tracker.issue-command",
            entity: "ticket",
            entityId: ticketId,
            data: {
              commentId,
              ticketId: ticket.id,
              trigger: command.trigger,
              verb: command.verb,
              outcome: result.ok ? result.delivery : "message-refused",
              taskId: decision.taskId,
              ...(result.ok ? {} : { reason: result.error }),
            },
          });
          return result;
        });
        if (!sent.ok) {
          logger.info("tracker.issue-command", {
            organizationId: input.organizationId,
            ticketId: ticket.id,
            commentId,
            outcome: "message-refused",
            taskId: decision.taskId,
            reason: sent.error,
          });
          return { outcome: "ignored", reason: sent.error };
        }
        if (deps.linkedDocs !== undefined && decision.text !== "") {
          await prefetchLinkedDocsForTask(deps.linkedDocs, {
            organizationId: input.organizationId,
            projectId,
            taskId: decision.taskId,
            sources: [
              {
                kind: "issue_command",
                text: decision.text,
                author: {
                  id: githubUserId,
                  outside,
                  authorAssociation: association,
                  publicRepo: repoVisibility === "public",
                },
              },
            ],
            linkedMembers: new Set([githubUserId]),
          });
        }
        logger.info("tracker.issue-command", {
          organizationId: input.organizationId,
          ticketId: ticket.id,
          commentId,
          outcome: sent.delivery,
          taskId: decision.taskId,
        });
        return { outcome: "messaged", taskId: decision.taskId, delivery: sent.delivery };
      }

      default:
        return decision satisfies never;
    }
  }

  return lastResult;
};
