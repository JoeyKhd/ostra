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

/** Whether the text names the URL: as a link line, a Markdown link's target, or a bare URL between spaces. */
const namesUrl = (body: string, url: string): boolean => {
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[\\s(<])${escaped}($|[\\s)>])`, "m").test(body);
};

/** The links comment with this link added, or `null` when it names the URL already. */
export const withLink = (body: string, link: IssueLink): string | null =>
  body.split("\n").some((line) => urlOfLine(line.trimEnd()) === link.url) || namesUrl(body, link.url) ? null : `${body.trimEnd()}\n${lineOf(link)}`;

/** Whether ostra's comment holds only links (`linkTask` made it before any progress was written). */
export const isLinksOnly = (body: string, marker: string): boolean => body.startsWith(marker);

/**
 * ostra's one comment with this progress text (ADR 0076: progress coalesced into one comment edited
 * in place): the text, then each link the comment held that the text doesn't name, then the marker
 * that finds the comment again.
 */
export const progressWithLinks = (markdown: string, held: string, marker: string): string => {
  const kept = held
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => {
      const url = urlOfLine(line);
      return url !== null && !namesUrl(markdown, url);
    });
  return [markdown.trimEnd(), ...(kept.length === 0 ? [] : ["", ...kept]), "", marker].join("\n");
};
