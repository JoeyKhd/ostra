import type { Tx } from "@ostra/db";

// Who wrote a ticket or a comment (milestone 13, F-154, ADR 0076 section 5). The tracker adapter
// reports what it knows of an author's access (`TicketAuthor.outside`: GitHub Issues on a public
// repo, by the author's association); the domain decides with the members' links. A member is a
// GitHub user linked to them (F-119, `User.githubUserId`), matched per read, never stored on the
// ticket. This is the one test: the Inbox's mark, the start dialog's line, the automations' filter,
// outside tasks and the context's comment filter all ask it.

/** What a ticket or comment says of its author: the tracker's user ID, and `outside` as the adapter reported it. */
export type AuthorAccess = { readonly id: string | null; readonly outside?: boolean | null };

/**
 * Whether an author is outside: the adapter reported them without access (`outside: true`, only
 * ever on a public repo) and no member is linked to their tracker user. A linked member is never
 * outside, whatever the association says; an author the adapter doesn't judge never is.
 */
export const isOutsideAuthor = (author: AuthorAccess | null, linkedMember: string | null): boolean => author?.outside === true && linkedMember === null;

/**
 * The organization's active members linked to these GitHub users, by GitHub user ID to member ID.
 * Another organization's members are never read; an ID nobody links is left out.
 */
export const linkedMembersByGitHubIdInTx = async (tx: Pick<Tx, "member">, organizationId: string, githubUserIds: readonly (string | null)[]): Promise<ReadonlyMap<string, string>> => {
  const ids = [...new Set(githubUserIds.filter((id): id is string => id !== null && id !== ""))];
  if (ids.length === 0) {
    return new Map();
  }
  const members = await tx.member.findMany({
    where: { organizationId, state: "active", user: { githubUserId: { in: ids } } },
    select: { id: true, user: { select: { githubUserId: true } } },
  });
  const linked = new Map<string, string>();
  for (const member of members) {
    if (member.user.githubUserId !== null) {
      linked.set(member.user.githubUserId, member.id);
    }
  }
  return linked;
};

/** Whether a cached ticket's author is outside, with the organization's links: the filter's and the Inbox's test. */
export const isTicketAuthorOutside = (
  ticket: { readonly authorExternalId: string | null; readonly authorOutside: boolean | null },
  linked: ReadonlyMap<string, string>,
): boolean => isOutsideAuthor({ id: ticket.authorExternalId, outside: ticket.authorOutside }, ticket.authorExternalId === null ? null : (linked.get(ticket.authorExternalId) ?? null));
