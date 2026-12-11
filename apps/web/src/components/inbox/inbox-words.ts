import { trackerName } from "@/components/trackers/tracker-mark";
import { plural, t } from "@/lib/messages";
import type { RouterInputs, RouterOutputs } from "@/lib/trpc";

// The Inbox's pure parts (inbox.md, F-010): the filters as they live in the URL, the lede, and the
// short ages of the rows.

export type InboxPage = RouterOutputs["inbox"]["list"];
export type InboxTicket = InboxPage["tickets"][number];
export type InboxSource = InboxPage["source"];
export type InboxDetail = RouterOutputs["inbox"]["get"];
type ListInput = RouterInputs["inbox"]["list"];

/** The filters, as the URL holds them: `?status=open,started&label=bug&priority=1&assignee=…&me=1&q=…`. */
export type InboxFilters = {
  readonly status: readonly string[];
  readonly labels: readonly string[];
  readonly priorities: readonly number[];
  readonly assignees: readonly string[];
  readonly text: string;
  /** Milestone 14 (F-164/c2): `?me=1` filters to tickets assigned to the signed-in member's linked accounts. */
  readonly assignedToMe?: boolean;
};

export const DEFAULT_STATUS = ["open"] as const;

const list = (value: string | null): readonly string[] => (value === null || value === "" ? [] : value.split(",").filter((item) => item !== ""));

export const filtersFrom = (params: { readonly get: (name: string) => string | null }): InboxFilters => {
  const status = list(params.get("status"));
  const me = params.get("me") === "1";
  return {
    status: status.length === 0 ? DEFAULT_STATUS : status,
    labels: list(params.get("label")),
    priorities: list(params.get("priority"))
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 4),
    assignees: list(params.get("assignee")),
    text: params.get("q") ?? "",
    ...(me ? { assignedToMe: true } : {}),
  };
};

/** The filters as a query string (the default status left out), keeping other parameters. */
export const filtersToSearch = (filters: InboxFilters, keep: URLSearchParams): string => {
  const next = new URLSearchParams(keep);
  const set = (name: string, values: readonly (string | number)[]) => {
    if (values.length === 0) next.delete(name);
    else next.set(name, values.join(","));
  };
  set("status", filters.status.length === 1 && filters.status[0] === "open" ? [] : filters.status);
  set("label", filters.labels);
  set("priority", filters.priorities);
  set("assignee", filters.assignees);
  if (filters.assignedToMe === true) next.set("me", "1");
  else next.delete("me");
  if (filters.text.trim() === "") next.delete("q");
  else next.set("q", filters.text);
  const text = next.toString();
  return text === "" ? "" : `?${text}`;
};

export const filtered = (filters: InboxFilters): boolean =>
  !(filters.status.length === 1 && filters.status[0] === "open") ||
  filters.labels.length > 0 ||
  filters.priorities.length > 0 ||
  filters.assignees.length > 0 ||
  filters.assignedToMe === true ||
  filters.text.trim() !== "";

/** `inbox.list`'s input for these filters, without the cursor. */
export const listInputOf = (projectId: ListInput["projectId"], filters: InboxFilters): ListInput => ({
  projectId,
  status: [...filters.status],
  limit: 50,
  ...(filters.labels.length > 0 ? { labels: [...filters.labels] } : {}),
  ...(filters.priorities.length > 0 ? { priorities: [...filters.priorities] } : {}),
  ...(filters.assignees.length > 0 ? { assignees: [...filters.assignees] } : {}),
  ...(filters.assignedToMe === true ? { assignedToMe: true } : {}),
  ...(filters.text.trim() !== "" ? { text: filters.text.trim() } : {}),
});

/** `3m`, `2h`, `1d`: the age of a row's last change. */
export const rowAge = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return t("units.now");
  if (minutes < 60) return t("units.minutesShort", { n: minutes });
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? t("units.hoursShort", { n: hours }) : t("units.daysShort", { n: Math.floor(hours / 24) });
};

/** `8s ago`, `4 min ago`, `2 h ago`: the cache's age in the lede. */
export const cacheAge = (at: number, now: number): string => {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `${String(seconds)}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${String(hours)} h ago` : `${String(Math.floor(hours / 24))} d ago`;
};

/** The lede's first half: one board by name, or several by count. */
export const ledeSource = (source: InboxSource): { readonly board: string | null; readonly text: string } => {
  // `on Linear`, `on Jira`: the boards' trackers by name, or "your trackers" for both (ticket-chips.md).
  const kinds = [...new Set(source.boards.flatMap((board) => (board.connection === null ? [] : [board.connection.kind])))];
  const [kind] = kinds;
  const tracker = kinds.length === 1 && kind !== undefined ? trackerName[kind] : t("inbox.ledeTrackers");
  // `{board}` stays for the caller, which draws the name in `--text` (the lede's one filled word).
  const [only] = source.boards;
  if (source.boards.length === 1 && only !== undefined) return { board: only.name, text: t("inbox.ledeOne", { tracker }) };
  return { board: null, text: t("inbox.ledeMany", { n: source.boards.length, tracker }) };
};

const priorityKeys = ["inbox.priority.0", "inbox.priority.1", "inbox.priority.2", "inbox.priority.3", "inbox.priority.4"] as const;

/** Linear's scale in words: 1 urgent to 4 low; anything else is no priority. */
export const priorityText = (priority: number | null): string => t(priorityKeys[priority ?? 0] ?? "inbox.priority.0");

/** What the agent gets, from what the cached ticket holds. */
/** Milestone 13 (F-154/c8): whether a ticket's author is outside its repo (a GitHub issue on a public repo). */
export const isOutside = (ticket: Pick<InboxTicket, "author">): boolean => ticket.author?.outside === true;

/** How many of the tickets were opened by people outside their repo: bulk start's line. */
export const outsideCount = (tickets: readonly Pick<InboxTicket, "author">[]): number => tickets.filter(isOutside).length;

/** Formats one cached ticket field's value for Inbox Details or What the agent got (F-159/c1, c5). */
export const formatFieldValue = (field: InboxTicket["fields"][number]): { readonly text: string; readonly hidden: boolean } => {
  if (field.visible === false) {
    return { text: t("inbox.panel.hiddenOnPublic"), hidden: true };
  }
  if (field.value === null) {
    return { text: "–", hidden: false };
  }
  switch (field.type) {
    case "text":
    case "date":
    case "single_select":
      return { text: field.value.trim() === "" ? "–" : field.value, hidden: false };
    case "number":
      return { text: String(field.value), hidden: false };
    case "multi_select":
      return { text: field.value.length === 0 ? "–" : field.value.join(", "), hidden: false };
    default:
      return field satisfies never;
  }
};

/** Short summary shown beside the folded Details toggle in the Inbox panel (e.g. `Effort, Target date and 2 more`). */
export const detailsSummaryHint = (fields: readonly InboxTicket["fields"][number][], projectFields: readonly InboxTicket["projectFields"][number][]): string => {
  const names = [...fields.map((f) => f.name), ...projectFields.map((pf) => pf.field)];
  if (names.length <= 2) return names.join(", ");
  return t("inbox.panel.detailsMore", { names: names.slice(0, 2).join(", "), n: names.length - 2 });
};

export const contextLine = (
  detail: Pick<InboxDetail, "imageCount" | "parentKey"> & Partial<Pick<InboxDetail, "type" | "fields" | "allFields" | "projectFields">>,
): string => {
  const images = detail.imageCount > 0 ? plural(detail.imageCount, "inbox.panel.contextImages.one", "inbox.panel.contextImages.other") : "";
  const parent = detail.parentKey === null ? "" : t("inbox.panel.contextParent");
  const hasRichGitHub =
    (detail.type ?? null) !== null ||
    (detail.fields?.length ?? 0) > 0 ||
    (detail.allFields?.length ?? 0) > 0 ||
    (detail.projectFields?.length ?? 0) > 0;
  return t(hasRichGitHub ? "inbox.panel.contextGitHub" : "inbox.panel.context", { extra: `${images}${parent}` });
};
