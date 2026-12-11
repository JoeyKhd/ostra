import type { BoardRef, StatusMapping, TicketStatus, TicketStatusCategory, TrackerBoardVisibility, TrackerStatus } from "@ostra/adapter-sdk";

// A GitHub issue's statuses (spec section 5.3, ADR 0076 section 3, ADR 0077 section 1):
// - On a `labels` board: GitHub has two states and a closed issue's reason; ostra adds the board's
//   step labels (`open`, `label:<name>`, `closed:<reason>`).
// - On a `statuses` board (milestone 14, F-158): GitHub's own planning statuses (`status:<id>`),
//   mapped strictly by category, never by name, with an issue carrying no status falling back to
//   its state and reason. Pure: every function here reads what it's given.

export const OPEN_STATUS_ID = "open";
const LABEL_PREFIX = "label:";
const CLOSED_PREFIX = "closed:";
export const PLANNING_STATUS_PREFIX = "status:";
const POSITIVE_INT = /^[1-9]\d{0,19}$/;

export const closedReasons = ["completed", "not_planned", "duplicate"] as const;
export type ClosedReason = (typeof closedReasons)[number];

/** Where a label/state status puts an issue. */
export type IssueStatusTarget =
  | { readonly kind: "open" }
  | { readonly kind: "label"; readonly label: string }
  | { readonly kind: "closed"; readonly reason: ClosedReason };

/** Any GitHub status ID: either a state/step-label target or a GitHub planning status (`status:<id>`). */
export type ParsedStatusId = IssueStatusTarget | { readonly kind: "status"; readonly statusId: number };

const closedNames: Readonly<Record<ClosedReason, string>> = {
  completed: "Closed as completed",
  not_planned: "Closed as not planned",
  duplicate: "Closed as duplicate",
};

const isClosedReason = (value: string): value is ClosedReason => closedReasons.some((reason) => reason === value);

/** GitHub's label names are unique regardless of case. */
export const sameLabel = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export const labelStatusId = (label: string): string => `${LABEL_PREFIX}${label}`;

export const planningStatusId = (id: number): string => `${PLANNING_STATUS_PREFIX}${String(id)}`;

/**
 * Milestone 14 (F-158, ADR 0077 section 1): maps a GitHub planning status's category to ostra's
 * four categories, never by name. Unknown or absent categories (such as `Draft`) map to `open`.
 */
export const planningCategory = (category: string | null | undefined): TicketStatusCategory => {
  switch (category ?? "") {
    case "backlog":
    case "planned":
      return "open";
    case "started":
      return "started";
    case "completed":
      return "done";
    case "not_planned":
    case "duplicate":
      return "cancelled";
    default:
      return "open";
  }
};

export const ticketStatusOfPlanning = (status: { readonly id: number; readonly name: string; readonly category?: string | null | undefined }): TicketStatus => ({
  id: planningStatusId(status.id),
  name: status.name,
  category: planningCategory(status.category),
});

export const trackerStatusesOfPlanning = (
  statuses: readonly { readonly id: number; readonly name: string; readonly category?: string | null | undefined }[],
): readonly TrackerStatus[] =>
  statuses.map((status, index) => ({
    ...ticketStatusOfPlanning(status),
    vendorType: status.category ?? "",
    position: index,
  }));

/** What a status ID says, or `null` for one that isn't a GitHub issue's. */
export const parseStatusId = (id: string): ParsedStatusId | null => {
  if (id === OPEN_STATUS_ID) {
    return { kind: "open" };
  }
  if (id.startsWith(LABEL_PREFIX) && id.length > LABEL_PREFIX.length) {
    return { kind: "label", label: id.slice(LABEL_PREFIX.length) };
  }
  if (id.startsWith(CLOSED_PREFIX)) {
    const reason = id.slice(CLOSED_PREFIX.length);
    return isClosedReason(reason) ? { kind: "closed", reason } : null;
  }
  if (id.startsWith(PLANNING_STATUS_PREFIX)) {
    const raw = id.slice(PLANNING_STATUS_PREFIX.length);
    if (POSITIVE_INT.test(raw)) {
      const statusId = Number(raw);
      return Number.isSafeInteger(statusId) ? { kind: "status", statusId } : null;
    }
    return null;
  }
  return null;
};

export const statusOfTarget = (target: IssueStatusTarget): TicketStatus => {
  switch (target.kind) {
    case "open":
      return { id: OPEN_STATUS_ID, name: "Open", category: "open" };
    case "label":
      return { id: labelStatusId(target.label), name: target.label, category: "started" };
    case "closed":
      return { id: `${CLOSED_PREFIX}${target.reason}`, name: closedNames[target.reason], category: target.reason === "completed" ? "done" : "cancelled" };
    default:
      return target satisfies never;
  }
};

/** An issue's status: a closed one by its reason; an open one by the last of the board's step labels it carries, else open. */
export const issueTarget = (
  issue: { readonly state: string; readonly stateReason: string | null; readonly labels: readonly string[] },
  stepLabels: readonly string[],
): IssueStatusTarget => {
  if (issue.state === "closed") {
    const reason = issue.stateReason !== null && isClosedReason(issue.stateReason) ? issue.stateReason : "completed";
    return { kind: "closed", reason };
  }
  for (const step of [...stepLabels].reverse()) {
    if (issue.labels.some((label) => sameLabel(label, step))) {
      return { kind: "label", label: step };
    }
  }
  return { kind: "open" };
};

/** A repo's statuses, in order: open, each of its labels, then the three closed ones. */
export const repoStatuses = (labels: readonly string[]): readonly TrackerStatus[] => [
  { ...statusOfTarget({ kind: "open" }), vendorType: "state", position: 0 },
  ...labels.map((label, index) => ({ ...statusOfTarget({ kind: "label", label }), vendorType: "label", position: 10 + index })),
  ...closedReasons.map((reason, index) => ({ ...statusOfTarget({ kind: "closed", reason }), vendorType: "state_reason", position: 900 + index })),
];

/**
 * The board's step labels a move clears: its own, then the mapping's label statuses, each once.
 * Core's board ref carries the mapping's (`boardRefOf`); the mapping's are added for a ref without.
 */
export const stepLabelsOf = (board: BoardRef, mapping?: StatusMapping): readonly string[] => {
  const fromMapping = mapping === undefined ? [] : [mapping.started, mapping.inReview, mapping.done];
  const labels: string[] = [];
  for (const label of [
    ...(board.stepLabels ?? []),
    ...fromMapping.flatMap((id) => {
      const target = parseStatusId(id);
      return target?.kind === "label" ? [target.label] : [];
    }),
  ]) {
    if (!labels.some((held) => sameLabel(held, label))) {
      labels.push(label);
    }
  }
  return labels;
};

/** The one write that moves an issue (ADR 0076): its state, the reason, and its labels. */
export type IssueWrite = {
  readonly state: "open" | "closed";
  readonly state_reason?: ClosedReason | "reopened";
  readonly labels: readonly string[];
};

/**
 * The write that puts an issue at a status: to a step label, open with that label and none of the
 * other step labels; to a closed status, closed with its reason and none of them; to open, open
 * with none of them. Its other labels stay.
 */
export const moveWrite = (
  issue: { readonly state: string; readonly labels: readonly string[] },
  target: IssueStatusTarget,
  stepLabels: readonly string[],
): IssueWrite => {
  const kept = issue.labels.filter((label) => !stepLabels.some((step) => sameLabel(step, label)));
  const reopen = issue.state === "closed" ? { state_reason: "reopened" as const } : {};
  switch (target.kind) {
    case "open":
      return { state: "open", ...reopen, labels: kept };
    case "label":
      return { state: "open", ...reopen, labels: kept.some((label) => sameLabel(label, target.label)) ? kept : [...kept, target.label] };
    case "closed":
      return { state: "closed", state_reason: target.reason, labels: kept };
    default:
      return target satisfies never;
  }
};

/** The associations of someone with access to a repo (docs.github.com, "author_association"). */
const withAccess: ReadonlySet<string> = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * F-154/c8: whether an author is outside the repo, as GitHub says: never on a private or internal
 * repo (only people with access can write there); on a public one, unless the association is
 * `OWNER`, `MEMBER` or `COLLABORATOR`. The adapter only reports; the domain decides with members'
 * links (`isOutsideAuthor`).
 */
export const isOutside = (visibility: TrackerBoardVisibility, association: string | undefined): boolean =>
  visibility === "public" && !withAccess.has(association ?? "NONE");
