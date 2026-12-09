// ostra's one comment on an issue (F-154/c7, ADR 0076): GitHub has no link attachments an App can
// make, so `linkTask` and `linkPullRequest` keep one comment of ostra's that names the task and each
// PR once, found again by its marker. The marker is an HTML comment, which GitHub doesn't render;
// it names the ticket's stable ID, since `linkPullRequest` isn't told the task. A person can copy
// the marker, so a comment is ostra's only when the App wrote it (the adapter checks the author);
// the marker only tells ostra's links comment from its other comments.
//
// A task's title is ostra's but can come from a ticket's title: it's written as link text, its
// brackets escaped and its line breaks flattened, so it can't break out of its line.

export const linksMarker = (ticketExternalId: string): string => `<!-- ostra:ticket ${ticketExternalId} -->`;

export type IssueLink =
  | { readonly kind: "task"; readonly url: string; readonly title: string }
  | { readonly kind: "pull-request"; readonly url: string };

/** An http(s) URL as GitHub will link it, or `null` for anything else. */
export const linkableUrl = (url: string): string | null => {
  if (!URL.canParse(url)) {
    return null;
  }
  const parsed = new URL(url);
  return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
};

const linkText = (title: string): string => {
  const flat = title.replace(/[\r\n]+/g, " ").trim();
  return (flat === "" ? "ostra task" : flat).replace(/[\\[\]]/g, "\\$&");
};

const lineOf = (link: IssueLink): string => {
  switch (link.kind) {
    case "task":
      return `- Task: [${linkText(link.title)}](${link.url})`;
    case "pull-request":
      return `- Pull request: ${link.url}`;
    default:
      return link satisfies never;
  }
};

/** The URL a line of ostra's comment names, or `null` for a line that names none. */
const urlOfLine = (line: string): string | null => {
  const task = /^- Task: \[.*\]\((\S+)\)$/.exec(line);
  if (task?.[1] !== undefined) {
    return task[1];
  }
  const pullRequest = /^- Pull request: (\S+)$/.exec(line);
  return pullRequest?.[1] ?? null;
};

/** A new links comment, naming one link. */
export const newLinksComment = (marker: string, link: IssueLink): string => `${marker}\nostra's work on this issue:\n\n${lineOf(link)}`;

/** The links comment with this link added, or `null` when it names the URL already. */
export const withLink = (body: string, link: IssueLink): string | null =>
  body.split("\n").some((line) => urlOfLine(line.trimEnd()) === link.url) ? null : `${body.trimEnd()}\n${lineOf(link)}`;
