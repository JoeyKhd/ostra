import { applyInstallationEvent, installationEventActions } from "@ostra/domain";
import type { AuditLog, GitHubIssuesAccessKit, InstallationEventAction } from "@ostra/domain";
import { connectionIdSchema } from "@ostra/protocol";
import { z } from "zod";

import type { WebhookHandler } from "../webhooks/process.ts";
import { GITHUB_ISSUES_EVENTS, trackerWebhookHandler } from "./ingest.ts";
import type { TrackerIngestDeps } from "./ingest.ts";
import { handleIssueCommand } from "./issue-commands.ts";
import type { IssueCommandDeps } from "./issue-commands.ts";

// GitHub Issues' events through its App's webhook (milestone 13, F-154/c2, c3, ADR 0076 sections 1
// and 4). The App's delivery is verified and claimed once by the inbox, on the App's (`github`)
// connection, and its `webhook.process` job lands here:
// - `issues`, `sub_issues` and an `issue_comment` on an issue go to the tracker: the GitHub Issues
//   connection reading through the delivery's `installation.id`, then the tracker's ingest with that
//   connection (`trackerWebhookHandler`), which reads the issue from GitHub before it upserts it on
//   each of the connection's attached boards of `repository.id`, and marks ostra's own echo;
// - an `issue_comment` on a pull request, and every other event, is the code host's alone;
// - `installation` is the code host's first, then the domain's (`applyInstallationEvent`): a grant
//   activates a pending connection, a removal or suspension fails it and its boards pause.
// A delivery for an installation no GitHub Issues connection reads is recorded and dropped by the
// tracker side. The payload is untrusted and never logged: IDs, events and counts only.

export type GitHubAppEventsDeps = {
  readonly ingest: TrackerIngestDeps;
  readonly githubIssues: GitHubIssuesAccessKit;
  readonly audit: AuditLog;
  /** Milestone 14 (F-162): `/ostra` and `@ostra` commands on GitHub issues (`issue_comment.created`). */
  readonly issueCommands?: IssueCommandDeps;
};

/** The events the tracker reads, beside the code host. */
const TRACKER_EVENTS: ReadonlySet<string> = new Set(GITHUB_ISSUES_EVENTS);

/** What routing reads of a delivery before an adapter does: its installation, its action, and whether an issue is a PR. Loose: GitHub owns the format. */
const deliverySchema = z.looseObject({
  action: z.string().optional(),
  installation: z.looseObject({ id: z.number().int().positive() }).nullish(),
  issue: z.looseObject({ pull_request: z.unknown().optional() }).nullish(),
});

const installationActionOf = (action: string | undefined): InstallationEventAction | null => installationEventActions.find((known) => known === action) ?? null;

/** The App's webhook handler: the code host's (`githubWebhookHandler`), with GitHub Issues' events routed to the tracker. */
export const githubAppWebhookHandler = (deps: GitHubAppEventsDeps, codeHost: WebhookHandler): WebhookHandler => {
  const tracker = trackerWebhookHandler(deps.ingest);
  const { db } = deps.ingest;
  return async (context) => {
    const read = deliverySchema.safeParse(context.payload);
    const delivery = read.success ? read.data : null;
    const installationId = delivery?.installation === undefined || delivery.installation === null ? null : String(delivery.installation.id);

    if (context.event === "installation") {
      const hosted = await codeHost(context);
      const action = installationActionOf(delivery?.action);
      if (installationId === null || action === null) {
        return hosted;
      }
      const applied = await applyInstallationEvent(
        { db, githubIssues: deps.githubIssues, audit: deps.audit, notices: deps.ingest.notices, clock: deps.ingest.clock },
        { organizationId: context.organizationId, appConnectionId: context.connectionId, installationId, action },
      );
      for (const connection of applied.connections) {
        // A state, a bot or a probe may have changed: the next call builds the adapter again.
        deps.ingest.trackers.forget(connection.connectionId);
      }
      const changed = applied.connections.filter((connection) => connection.applied !== "unchanged").length;
      context.logger.info("github-issues.installation", { action, connections: applied.connections.length, changed });
      return changed > 0 ? { outcome: "processed" } : hosted;
    }

    // A comment on a pull request's conversation is the code host's, and nothing else's.
    const pullRequest = delivery?.issue?.pull_request;
    const onPullRequest = pullRequest !== undefined && pullRequest !== null;
    if (!TRACKER_EVENTS.has(context.event) || (context.event === "issue_comment" && onPullRequest)) {
      return codeHost(context);
    }
    if (installationId === null) {
      return { outcome: "ignored", reason: "the delivery names no installation" };
    }
    const connection = await db.connection.findFirst({
      where: {
        organizationId: context.organizationId,
        kind: "github_issues",
        state: { not: "revoked" },
        codeHostInstallation: { organizationId: context.organizationId, connectionId: context.connectionId, installationId },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, state: true },
    });
    if (connection === null) {
      return { outcome: "ignored", reason: "no GitHub Issues connection reads this installation" };
    }
    if (connection.state !== "active") {
      return { outcome: "ignored", reason: `the GitHub Issues connection is ${connection.state}` };
    }
    // The GitHub Issues connection's "last event received", never moved backwards, and its webhooks aren't silent.
    const receivedAt = new Date(context.receivedAt);
    await db.connection.updateMany({
      where: { id: connection.id, organizationId: context.organizationId, OR: [{ lastEventAt: null }, { lastEventAt: { lt: receivedAt } }] },
      data: { lastEventAt: receivedAt },
    });
    await db.connection.updateMany({ where: { id: connection.id, organizationId: context.organizationId, webhooksSilentSince: { not: null } }, data: { webhooksSilentSince: null } });
    const issuesConnectionId = connectionIdSchema.parse(connection.id);
    const ingested = await tracker({ ...context, connectionId: issuesConnectionId });
    // Milestone 14 (F-162): after ingesting a non-PR `issue_comment.created`, route `/ostra` and
    // `@ostra` commands to `issue-commands.ts`.
    if (context.event === "issue_comment" && delivery?.action === "created" && deps.issueCommands !== undefined) {
      const acted = await handleIssueCommand(deps.issueCommands, {
        organizationId: context.organizationId,
        connectionId: issuesConnectionId,
        payload: context.payload,
        logger: context.logger,
      });
      if (acted.outcome === "started" || acted.outcome === "messaged" || acted.outcome === "replied") {
        const ticketKey = ingested.outcome === "failed" ? undefined : ingested.ticketKey;
        return { outcome: "processed", ...(ticketKey === undefined ? {} : { ticketKey }) };
      }
    }
    return ingested;
  };
};
