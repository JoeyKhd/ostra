import { adapterError, ok } from "@ostra/adapter-sdk";
import type { AdapterResult, TrackerWebhookHint } from "@ostra/adapter-sdk";
import { externalTicketIdSchema, ticketKeySchema } from "@ostra/protocol";

import { issueCommentWebhookSchema, issuesWebhookSchema, subIssuesWebhookSchema } from "./schemas.ts";

// The App's deliveries the tracker reads (spec section 4, ADR 0076): `issues`, `issue_comment` on an
// issue (one on a pull request is the code host's) and `sub_issues`. The code host's route verifies
// each with the App's secret before it's handed on, so this only reads the body, loosely, into a
// hint: the job fetches the issue from GitHub, so a label filter, a transfer or a deletion is read
// from GitHub, never from the payload. Pure, and nothing here is logged.

type Action = TrackerWebhookHint["action"];

const issuesAction = (action: string): Action => {
  switch (action) {
    case "opened":
      return "create";
    // A deleted issue is gone, and a transferred one has left the board (ADR 0076).
    case "deleted":
    case "transferred":
      return "remove";
    default:
      return "update";
  }
};

const commentAction = (action: string): Action => {
  switch (action) {
    case "created":
      return "create";
    case "edited":
      return "update";
    case "deleted":
      return "remove";
    default:
      return "other";
  }
};

/** The repo of an issue's API URL (`…/repos/{owner}/{repo}`), or the delivery's own. */
const repoOf = (repositoryUrl: string | undefined, fallback: string): string => {
  const match = repositoryUrl === undefined ? null : /\/repos\/([^/]+\/[^/]+)$/.exec(repositoryUrl);
  return match?.[1] ?? fallback;
};

const ticketOf = (issue: { readonly id: number; readonly number: number; readonly repository_url?: string | undefined }, fullName: string) => ({
  ticketExternalId: externalTicketIdSchema.parse(String(issue.id)),
  ticketKey: ticketKeySchema.parse(`${repoOf(issue.repository_url, fullName)}#${String(issue.number)}`),
});

/**
 * Whether ostra made the change: the sender is the App's bot (an installation token's writes are),
 * or the write was made through the App (`performed_via_github_app`). With no own user, nothing is.
 */
const ownWrite = (input: { readonly ownUserId: string | null; readonly appId: string; readonly senderId: number | undefined; readonly viaAppId: number | undefined }): boolean =>
  input.ownUserId !== null && ((input.senderId !== undefined && String(input.senderId) === input.ownUserId) || (input.viaAppId !== undefined && String(input.viaAppId) === input.appId));

export const parseIssuesWebhook = (input: { readonly body: unknown; readonly ownUserId: string | null; readonly appId: string }): AdapterResult<TrackerWebhookHint> => {
  const { body, ownUserId, appId } = input;
  if (typeof body !== "object" || body === null) {
    return adapterError("invalid-response", "the delivery isn't a GitHub issue's");
  }
  if ("comment" in body) {
    const parsed = issueCommentWebhookSchema.safeParse(body);
    if (!parsed.success) {
      return adapterError("invalid-response", "the delivery isn't a GitHub issue comment's");
    }
    const { issue, comment, repository, sender, action } = parsed.data;
    if (issue.pull_request !== undefined && issue.pull_request !== null) {
      return adapterError("invalid-response", "the comment is on a pull request, which the code host reads");
    }
    return ok({
      event: "issue_comment",
      subject: "comment",
      action: commentAction(action),
      ...ticketOf(issue, repository.full_name),
      boardExternalId: String(repository.id),
      byOwnUser: ownWrite({ ownUserId, appId, senderId: sender?.id, viaAppId: comment.performed_via_github_app?.id }),
    });
  }
  if ("sub_issue" in body) {
    const parsed = subIssuesWebhookSchema.safeParse(body);
    if (!parsed.success) {
      return adapterError("invalid-response", "the delivery isn't a GitHub sub-issue's");
    }
    const { sub_issue: issue, sub_issue_repo: subRepo, repository, sender } = parsed.data;
    const repo = subRepo ?? repository;
    if (repo === undefined) {
      return adapterError("invalid-response", "the sub-issue's delivery names no repo");
    }
    return ok({
      event: "sub_issues",
      subject: "ticket",
      action: "update",
      ...ticketOf(issue, repo.full_name),
      boardExternalId: String(repo.id),
      byOwnUser: ownWrite({ ownUserId, appId, senderId: sender?.id, viaAppId: undefined }),
    });
  }
  const parsed = issuesWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return adapterError("invalid-response", "the delivery isn't a GitHub issue's");
  }
  const { issue, repository, sender, action } = parsed.data;
  if (issue.pull_request !== undefined && issue.pull_request !== null) {
    return adapterError("invalid-response", "the delivery is about a pull request, which the code host reads");
  }
  return ok({
    event: "issues",
    subject: action === "labeled" || action === "unlabeled" ? "label" : "ticket",
    action: issuesAction(action),
    ...ticketOf(issue, repository.full_name),
    boardExternalId: String(repository.id),
    // An issue's `performed_via_github_app` says who made it, so it counts only for its opening.
    byOwnUser: ownWrite({ ownUserId, appId, senderId: sender?.id, viaAppId: action === "opened" ? issue.performed_via_github_app?.id : undefined }),
  });
};
