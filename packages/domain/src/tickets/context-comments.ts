import { isOutsideAuthor } from "./authors.ts";
import type { AuthorAccess } from "./authors.ts";

// The comments a ticket's context gives the agent (milestone 13, F-154, ADR 0076 section 5): on a
// public repo, a comment by an outside author stays out of the prompt, "What the agent got" and a
// reopen, unless the board's "Comments from anyone" is on, and the prompt says how many were left
// out. A ticket's new comments reach a running agent only when a member sends them (ADR 0070), so an
// outsider's comment never steers a task. Pure: the caller passes the organization's links.

export type ContextComments<C> = {
  /** The comments the agent gets, in their order. */
  readonly comments: readonly C[];
  /** How many were left out as outside authors'. */
  readonly leftOut: number;
};

/**
 * Leaves out the comments by outside authors (`isOutsideAuthor`, with the members linked to their
 * tracker users), unless `commentsFromAnyone`. A comment with no author, or whose adapter doesn't
 * judge access, is kept.
 */
export const contextCommentsOf = <C extends { readonly author: AuthorAccess | null }>(
  comments: readonly C[],
  input: { readonly commentsFromAnyone: boolean; readonly linked: ReadonlyMap<string, string> },
): ContextComments<C> => {
  if (input.commentsFromAnyone) {
    return { comments, leftOut: 0 };
  }
  const kept = comments.filter((comment) => {
    const id = comment.author?.id ?? null;
    return !isOutsideAuthor(comment.author, id === null ? null : (input.linked.get(id) ?? null));
  });
  return { comments: kept, leftOut: comments.length - kept.length };
};

/**
 * Milestone 13 (F-154/c6, c8): the files a context keeps once its comments are left out: a left-out
 * comment's files go with it, so an outside author's image never reaches the agent either. Every
 * other file (the description's, an attachment, a kept comment's) stays, in its order.
 */
export const filesOfKeptComments = <F extends { readonly where: string; readonly commentId: string | null }>(
  files: readonly F[],
  comments: { readonly all: readonly { readonly id: string }[]; readonly kept: readonly { readonly id: string }[] },
): readonly F[] => {
  const kept = new Set(comments.kept.map((comment) => comment.id));
  const leftOut = new Set(comments.all.filter((comment) => !kept.has(comment.id)).map((comment) => comment.id));
  return leftOut.size === 0 ? files : files.filter((file) => file.where !== "comment" || file.commentId === null || !leftOut.has(file.commentId));
};

/** The prompt's line for comments left out: "2 comments by people outside the repository were left out." `null` for none. */
export const commentsLeftOutLine = (leftOut: number): string | null =>
  leftOut <= 0 ? null : `${String(leftOut)} ${leftOut === 1 ? "comment" : "comments"} by people outside the repository ${leftOut === 1 ? "was" : "were"} left out.`;
