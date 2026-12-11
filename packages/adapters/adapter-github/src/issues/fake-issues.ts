import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

// Milestone 13 (F-154, ADR 0076): the fake GitHub's issues, as the REST API serves them to an
// installation token (docs.github.com, "REST API endpoints for issues", "... for issue comments",
// "... for labels", "... for sub-issues", "... for issue dependencies"), and as a person on GitHub
// changes them. The fake GitHub routes a repo's `/issues…` and `/labels…` requests here, and
// answers from one clock with its PRs, so numbers, times and lists read as GitHub's do:
//
// - an issue's number is the repo's (from 100, so the fake's PRs, counted from 1, never meet one),
//   and its `id` is GitHub's database ID, kept across a transfer (a new number in the new repo, and
//   `301 Moved Permanently` at the old address);
// - the issues list holds the repo's PRs, each with `pull_request`, as GitHub's does;
// - `since` is strictly after the time given, and every list pages by `link`;
// - every list answers with an `ETag`, and a request with its `If-None-Match` gets `304` with the
//   rate limit's remaining count unchanged;
// - labels a write names that the repo lacks are made, unless the fake drops labels, as GitHub does
//   for a writer without push access (research/github-issues.md §1);
// - an issue or comment asked for with `application/vnd.github.full+json` carries its rendered
//   body (`body_html`, with `fake-user-images.ts`' signed images) beside its markdown, and with
//   `html+json` the rendered body alone (ticket 13, F-154/c6).

/** A GitHub App, as `performed_via_github_app` names it. */
export type FakeIssueApp = { readonly id: number; readonly slug: string };

/** A person on GitHub, or the App's bot. */
export type FakeIssueUser = { readonly id: number; readonly login: string; readonly type: "User" | "Bot"; readonly name?: string; readonly email?: string | null };

/** How GitHub says an author relates to the repo (docs.github.com, "author_association"). */
export type FakeAssociation = "OWNER" | "MEMBER" | "COLLABORATOR" | "CONTRIBUTOR" | "FIRST_TIME_CONTRIBUTOR" | "FIRST_TIMER" | "NONE" | "MANNEQUIN";

/** Milestone 14 (F-158, research §1): a repo's GitHub planning status (`GET /repos/{o}/{r}/planning-statuses`). */
export type FakePlanningStatus = {
  readonly id: number;
  name: string;
  readonly category: string | null;
};

/** Milestone 14 (F-160, research §3): a GitHub issue type (`GET /repos/{o}/{r}/issue-types`). */
export type FakeIssueType = {
  readonly id: number;
  readonly name: string;
  readonly enabled?: boolean;
};

export type FakeIssueFieldDataType = "text" | "date" | "single_select" | "multi_select" | "number";
export type FakeIssueFieldVisibility = "all" | "organization_members_only" | "restricted";

/** Milestone 14 (F-159, research §2): an organization issue field definition (`GET /orgs/{org}/issue-fields`). */
export type FakeIssueFieldDef = {
  readonly id: number;
  readonly name: string;
  readonly dataType: FakeIssueFieldDataType;
  readonly visibility: FakeIssueFieldVisibility;
  readonly options?: readonly { readonly id: number; readonly name: string }[];
};

/** Milestone 14 (F-159): one field value stored on a fake issue. */
export type FakeIssueFieldEntry = {
  readonly id: number;
  readonly name: string;
  readonly dataType: FakeIssueFieldDataType;
  readonly value: string | number | readonly string[] | null;
  readonly visibility?: FakeIssueFieldVisibility;
};

/** Milestone 14 (F-166): an issue artifact (`GET`/`POST`/`PATCH …/issues/{n}/artifacts`). */
export type FakeIssueArtifact = {
  readonly id: number;
  readonly number: number;
  readonly type: string;
  title: string;
  url: string;
  readonly createdAt: string;
  updatedAt: string;
};

export type FakeIssue = {
  readonly id: number;
  repo: string;
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  stateReason: "completed" | "not_planned" | "duplicate" | "reopened" | null;
  /** Milestone 14 (F-158): GitHub's issue status, `null` for issues made before statuses or on repos without them. */
  status: FakePlanningStatus | null;
  /** Milestone 14 (F-160): GitHub's issue type, `null` when untyped. */
  type: FakeIssueType | null;
  /** Milestone 14 (F-159): field values stored on the issue. */
  fields: FakeIssueFieldEntry[];
  labels: string[];
  assignees: readonly { readonly id: number; readonly login: string }[];
  milestone: { readonly id: number; readonly number: number; readonly title: string } | null;
  readonly author: FakeIssueUser;
  readonly association: FakeAssociation;
  /** The App it was made through (`performed_via_github_app`), or `null` for a person's. */
  readonly app: FakeIssueApp | null;
  readonly createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  parentId: number | null;
  blockedBy: number[];
  /** Milestone 14 (F-166/c2): related issues (`GET …/relates_to`). */
  relatesTo: number[];
  /** Milestone 14 (F-166, research §9): locked issue refuses comments, reactions and artifacts with 403. */
  locked: boolean;
};

export type FakeIssueComment = {
  readonly id: number;
  readonly issueId: number;
  body: string;
  readonly author: FakeIssueUser;
  readonly association: FakeAssociation;
  /** The App it was made through (`performed_via_github_app`), or `null` for a person's. */
  readonly app: FakeIssueApp | null;
  readonly createdAt: string;
  updatedAt: string;
};

export type FakeIssueSeed = {
  readonly repo: string;
  readonly title: string;
  readonly body?: string | null;
  readonly labels?: readonly string[];
  readonly author?: FakeIssueUser;
  readonly association?: FakeAssociation;
  readonly comments?: readonly { readonly body: string; readonly author?: FakeIssueUser; readonly association?: FakeAssociation }[];
  readonly assignees?: readonly { readonly id: number; readonly login: string }[];
  readonly milestone?: { readonly id: number; readonly number: number; readonly title: string };
  readonly state?: "open" | "closed";
  readonly stateReason?: "completed" | "not_planned" | "duplicate";
  /** Milestone 14 (F-158): planning status by name or ID, or `null` for an old issue with no status. */
  readonly status?: string | number | null;
  /** Milestone 14 (F-160): issue type by name or object. */
  readonly type?: string | FakeIssueType | null;
  /** Milestone 14 (F-159): initial field values on the issue. */
  readonly fields?: readonly {
    readonly name: string;
    readonly type: FakeIssueFieldDataType;
    readonly value: string | number | readonly string[] | null;
    readonly visibility?: FakeIssueFieldVisibility;
  }[];
  /** Milestone 14 (F-166): seed as locked. */
  readonly locked?: boolean;
};

/** A delivery as GitHub posts it to the App's webhook: the body, and the headers the App's route checks. */
export type FakeIssuesDelivery = { readonly body: string; readonly headers: Readonly<Record<string, string>> };

/** The fake's issues, as a test drives them the way people do on GitHub. */
export type FakeIssues = {
  /** The fake's clock, in ms since the epoch: every change is stamped with it. */
  readonly now: () => number;
  /** Moves the clock on, so the next change is stamped later. */
  readonly advance: (ms: number) => void;
  /** A person opens an issue, with its comments. */
  readonly seed: (input: FakeIssueSeed) => FakeIssue;
  readonly issue: (id: number) => FakeIssue | undefined;
  /** A person edits an issue. */
  readonly edit: (
    id: number,
    change: {
      readonly title?: string;
      readonly body?: string;
      readonly labels?: readonly string[];
      readonly state?: "open" | "closed";
      readonly stateReason?: FakeIssue["stateReason"];
      readonly status?: string | null;
    },
  ) => FakeIssue;
  /** A person (or, with `byApp`, the fake's App, through its bot) comments on an issue: the comment. */
  readonly comment: (issueId: number, input: { readonly body: string; readonly author?: FakeIssueUser; readonly association?: FakeAssociation; readonly byApp?: boolean }) => FakeIssueComment;
  readonly comments: (issueId: number) => readonly FakeIssueComment[];
  /** A person transfers an issue to another repo of the owner: its new number there, and its key. */
  readonly transfer: (id: number, toRepo: string) => { readonly number: number; readonly key: string };
  /** A person makes one issue a sub-issue of another. */
  readonly addSubIssue: (parentId: number, childId: number) => void;
  /** A person marks an issue blocked by another. */
  readonly addBlockedBy: (issueId: number, blockerId: number) => void;
  /** Milestone 14 (F-166/c2): marks two issues as related (`GET …/relates_to`). */
  readonly addRelatesTo: (issueId: number, otherId: number) => void;
  /** Milestone 14 (F-166): locks or unlocks an issue. */
  readonly lock: (issueId: number, locked: boolean) => void;
  /** Milestone 14 (F-160): sets issue types for a repo (`owner/repo`) or organization (`owner`). */
  readonly setTypes: (repoOrOrg: string, types: readonly FakeIssueType[]) => void;
  /** Milestone 14 (F-160): switches `GET /repos/{o}/{r}/issue-types` on or off (404 on GHES). */
  readonly typesRoutes: (on: boolean) => void;
  /** Milestone 14 (F-160): writes drop `type` (simulating lacking push access). */
  readonly dropType: (drop: boolean) => void;
  /** Milestone 14 (F-159): sets an organization's issue field definitions (`GET /orgs/{org}/issue-fields`). */
  readonly setOrgFields: (org: string, fields: readonly FakeIssueFieldDef[]) => void;
  /** Milestone 14 (F-159): switches `PUT …/issue-field-values` on or off (404 on GHES). */
  readonly fieldWriteRoutes: (on: boolean) => void;
  /** Milestone 14 (F-159): writes silently drop field values (simulating lacking push access). */
  readonly dropFields: (drop: boolean) => void;
  /** Milestone 14 (F-164): limits assignable logins on a repo (`null`: anyone); others are silently dropped. */
  readonly assignableUsers: (repo: string, logins: readonly string[] | null) => void;
  /** Milestone 14 (F-164): writes silently drop assignees (simulating lacking push access). */
  readonly dropAssignees: (drop: boolean) => void;
  /** Milestone 14 (F-162/c3): reactions recorded on an issue comment, by content (`eyes`, …). */
  readonly commentReactions: (commentId: number) => readonly string[];
  /** Milestone 14 (F-166/c1): artifacts attached to an issue. */
  readonly artifactsOf: (issueId: number) => readonly FakeIssueArtifact[];
  /** Milestone 14 (F-166/c1): switches issue artifacts routes on or off (404 on GHES before 3.25). */
  readonly artifactsRoutes: (on: boolean) => void;
  /** A person on GitHub, readable by `GET /user/{id}`. */
  readonly addUser: (input: { readonly login: string; readonly name?: string; readonly email?: string | null }) => FakeIssueUser;
  /** The repo's labels, in the order they were made. */
  readonly labelsOf: (repo: string) => readonly string[];
  /** Adds labels to a repo, as a person does in its settings. */
  readonly addLabels: (repo: string, names: readonly string[]) => void;
  /** Deletes labels from a repo and from its issues, as a person does in its settings. */
  readonly removeLabels: (repo: string, names: readonly string[]) => void;
  /** Milestone 14 (F-158/c6): archives labels on a repo: they stay on existing issues and can't be newly applied. */
  readonly archiveLabels: (repo: string, names: readonly string[]) => void;
  /** Unarchives labels on a repo. */
  readonly unarchiveLabels: (repo: string, names: readonly string[]) => void;
  /** Milestone 14 (F-158): the repo's planning statuses, or `null` when unavailable (404). */
  readonly planningStatusesOf: (repo: string) => readonly FakePlanningStatus[] | null;
  /** Milestone 14 (F-158): sets a repo's planning statuses, or `null` so `GET /planning-statuses` answers 404. */
  readonly setPlanningStatuses: (repo: string, statuses: readonly FakePlanningStatus[] | null) => void;
  /** Milestone 14 (F-158/c2): renames one of a repo's planning statuses in place, keeping its ID and category. */
  readonly renamePlanningStatus: (repo: string, id: number, name: string) => void;
  /** Milestone 14 (F-158/c3): writes drop `status`, simulating GitHub not keeping a status write. */
  readonly dropStatus: (drop: boolean) => void;
  /** Writes keep their state and body but drop every label, as GitHub does for a writer without push access. */
  readonly dropLabels: (drop: boolean) => void;
  /** A GitHub Enterprise Server without the sub-issues routes: they answer 404. */
  readonly subIssuesRoutes: (on: boolean) => void;
  /** The rate limit's remaining count, as the last answer reported it: a `304` leaves it as it was. */
  readonly remaining: () => number;
  /**
   * A delivery about an issue, signed with the App's webhook secret: `issues` (with `action`),
   * `issue_comment` (on `commentId`) or `sub_issues` (the issue as the sub-issue of its parent).
   * `by`: a person (default), the App's bot as the sender only, or the App (`performed_via_github_app`).
   */
  readonly delivery: (input: {
    readonly event: "issues" | "issue_comment" | "sub_issues";
    readonly action: string;
    readonly issueId: number;
    readonly commentId?: number;
    readonly by?: "person" | "bot" | "app";
    /** A PR's number, for an `issue_comment` on a PR, which the tracker never reads. */
    readonly pullRequestNumber?: number;
    /** Milestone 14 (F-158): previous status for `status_changed` deliveries. */
    readonly previousStatus?: FakePlanningStatus | null;
  }) => FakeIssuesDelivery;
  /**
   * Milestone 14 (F-158): pair of deliveries GitHub sends when a status change also opens, closes,
   * reopens or assigns an issue, in either order (`status-first` or `action-first`).
   */
  readonly statusChangeDeliveries: (input: {
    readonly issueId: number;
    readonly withAction: "opened" | "closed" | "reopened" | "assigned";
    readonly order: "status-first" | "action-first";
    readonly previousStatus?: FakePlanningStatus | null;
    readonly by?: "person" | "bot" | "app";
  }) => readonly [FakeIssuesDelivery, FakeIssuesDelivery];
};

/** What the fake GitHub gives the issues: its clock, its repos and PRs, its bot and its secret. */
export type FakeIssuesDeps = {
  readonly apiBase: () => string;
  readonly webBase: string;
  readonly now: () => number;
  readonly tick: () => string;
  readonly advance: (ms: number) => void;
  /** The repo's full name to whether it exists and is public, private or internal. */
  readonly repoExists: (fullName: string) => boolean;
  readonly repoVisibility: (fullName: string) => "public" | "private" | "internal";
  readonly sameOwner: (a: string, b: string) => boolean;
  readonly repoIdOf: (fullName: string) => number;
  /** The repo's PRs, which the issues list holds too. */
  readonly pullsOf: (fullName: string) => readonly { readonly number: number; readonly title: string; readonly state: string; readonly updatedAt: string; readonly body: string }[];
  /** The fake's own App and its bot, which deliveries name. */
  readonly bot: FakeIssueUser;
  readonly app: FakeIssueApp;
  readonly installationId: number;
  /** The App an installation belongs to, and its bot: who an installation token's writes are by. */
  readonly actorOf: (installationId: number) => { readonly bot: FakeIssueUser; readonly app: FakeIssueApp };
  readonly signWebhook: (body: string) => string;
  readonly send: (response: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readonly readBody: (request: IncomingMessage) => Promise<unknown>;
  /** Ticket 13: a body's markdown rendered as `body_html`, its uploads freshly signed. */
  readonly renderHtml: (markdown: string | null) => string | null;
};

/** What a request's `Accept` asks of an issue's or comment's body: its markdown, with its rendered body too, or that alone. */
type BodyMedia = "json" | "full" | "html";

const bodyMediaOf = (request: IncomingMessage): BodyMedia => {
  const accept = request.headers.accept ?? "";
  return accept.includes("full+json") ? "full" : accept.includes("html+json") ? "html" : "json";
};

/** A repo request routed to the issues: what the fake GitHub read of it. */
export type FakeIssuesRequest = {
  readonly method: string;
  /** The path after `/repos/{owner}/{repo}`. */
  readonly rest: string;
  readonly url: URL;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly fullName: string;
  /** The installation whose token made the request. */
  readonly installationId: number;
  /** Milestone 14 (F-166/c3): repos the token was narrowed to (`null`: every repo of the installation). */
  readonly tokenRepos: readonly string[] | null;
  readonly needs: (permission: string, level: "read" | "write") => boolean;
  readonly forbid: () => void;
};

/** An organization-level issue request (`GET /orgs/{org}/issue-fields`). */
export type FakeOrgIssuesRequest = {
  readonly method: string;
  readonly path: string;
  readonly response: ServerResponse;
  readonly account: { readonly login: string; readonly type: "Organization" | "User" } | undefined;
  readonly permissions: Readonly<Record<string, string>>;
};

const writeSchema = z.looseObject({
  title: z.string().optional(),
  body: z.string().nullish(),
  state: z.enum(["open", "closed"]).optional(),
  state_reason: z.enum(["completed", "not_planned", "duplicate", "reopened"]).nullish(),
  status: z.string().optional(),
  type: z.string().nullish(),
  labels: z.array(z.union([z.string(), z.looseObject({ name: z.string() })])).optional(),
});
const commentSchema = z.looseObject({ body: z.string() });
const labelSchema = z.looseObject({ name: z.string().min(1), color: z.string().optional() });
const subIssueSchema = z.looseObject({ sub_issue_id: z.number().int() });
const assigneesSchema = z.looseObject({ assignees: z.array(z.string()) });
const reactionSchema = z.looseObject({ content: z.enum(["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"]) });
const artifactWriteSchema = z.looseObject({
  type: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
});
const fieldValuesPutSchema = z.looseObject({
  issue_field_values: z.array(
    z.looseObject({
      field_id: z.number().int().optional(),
      issue_field_id: z.number().int().optional(),
      issue_field_name: z.string().optional(),
      value: z.union([z.string(), z.number(), z.array(z.string()), z.null()]).optional(),
    }),
  ),
});

const DEFAULT_ISSUE_TYPES: readonly FakeIssueType[] = [
  { id: 3001, name: "Task", enabled: true },
  { id: 3002, name: "Bug", enabled: true },
  { id: 3003, name: "Feature", enabled: true },
];

const MAX_SUB_ISSUES = 100;
const FIRST_ISSUE_NUMBER = 100;

/** GitHub's planning statuses in deterministic display order (research/github-issues-complete.md §1). */
const DEFAULT_PLANNING_STATUSES: readonly { readonly id: number; readonly name: string; readonly category: string | null }[] = [
  { id: 1001, name: "Draft", category: null },
  { id: 1002, name: "Backlog", category: "backlog" },
  { id: 1003, name: "Todo", category: "planned" },
  { id: 1004, name: "In progress", category: "started" },
  { id: 1005, name: "In review", category: "started" },
  { id: 1006, name: "Done", category: "completed" },
  { id: 1007, name: "Not planned", category: "not_planned" },
  { id: 1008, name: "Duplicate", category: "duplicate" },
];

const person = (id: number, login: string): FakeIssueUser => ({ id, login, type: "User" });

export const createFakeIssues = (
  deps: FakeIssuesDeps,
): {
  readonly issues: FakeIssues;
  readonly route: (input: FakeIssuesRequest) => Promise<boolean>;
  readonly routeOrg: (input: FakeOrgIssuesRequest) => boolean;
  readonly user: (id: number) => FakeIssueUser | undefined;
} => {
  const issues: FakeIssue[] = [];
  const comments: FakeIssueComment[] = [];
  const labels = new Map<string, string[]>();
  const archivedLabels = new Map<string, Set<string>>();
  const planningStatuses = new Map<string, FakePlanningStatus[] | null>();
  const issueTypes = new Map<string, FakeIssueType[]>();
  const orgFields = new Map<string, FakeIssueFieldDef[]>();
  const assignableByRepo = new Map<string, Set<string> | null>();
  const commentReactionsMap = new Map<number, { readonly id: number; readonly content: string; readonly userId: number }[]>();
  const artifactsMap = new Map<number, FakeIssueArtifact[]>();
  const users = new Map<number, FakeIssueUser>();
  /** `owner/repo#N` an issue left by a transfer, to where it went. */
  const moved = new Map<string, { readonly repo: string; readonly number: number }>();
  let nextIssueId = 50_000_001;
  let nextCommentId = 60_000_001;
  let nextUserId = 70_001;
  let nextFieldId = 80_001;
  let nextReactionId = 90_001;
  let nextArtifactId = 95_001;
  let deliveryCounter = 0;
  let dropping = false;
  let droppingStatus = false;
  let droppingType = false;
  let droppingFields = false;
  let droppingAssignees = false;
  let subIssuesOn = true;
  let typesOn = true;
  let fieldWritesOn = true;
  let artifactsOn = true;
  let remaining = 4990;

  const ownerOfRepo = (repo: string): string => repo.slice(0, repo.indexOf("/"));
  const nameOfRepo = (repo: string): string => repo.slice(repo.indexOf("/") + 1);
  const tokenSeesRepo = (otherRepo: string, tokenRepos: readonly string[] | null): boolean =>
    tokenRepos === null || tokenRepos.includes(nameOfRepo(otherRepo));
  const repoTypesOf = (repo: string): readonly FakeIssueType[] =>
    issueTypes.get(repo) ?? issueTypes.get(ownerOfRepo(repo)) ?? DEFAULT_ISSUE_TYPES;
  const resolveType = (repo: string, input: string | FakeIssueType | null | undefined): FakeIssueType | null => {
    if (input === null || input === undefined) return null;
    if (typeof input !== "string") return input;
    return repoTypesOf(repo).find((type) => type.enabled !== false && type.name.toLowerCase() === input.toLowerCase()) ?? null;
  };
  const fieldDefOf = (repo: string, name: string): FakeIssueFieldDef | undefined =>
    (orgFields.get(ownerOfRepo(repo)) ?? []).find((def) => def.name.toLowerCase() === name.toLowerCase());
  const fieldJson = (repo: string, entry: FakeIssueFieldEntry) => {
    const def = fieldDefOf(repo, entry.name);
    const id = def?.id ?? entry.id;
    const base = {
      issue_field_id: id,
      issue_field_name: entry.name,
      data_type: entry.dataType,
    };
    if (entry.dataType === "single_select") {
      const optName = typeof entry.value === "string" ? entry.value : null;
      const optDef = optName === null ? undefined : def?.options?.find((option) => option.name.toLowerCase() === optName.toLowerCase());
      return {
        ...base,
        value: optName,
        single_select_option: optName === null ? null : { id: optDef?.id ?? id * 100, name: optDef?.name ?? optName },
      };
    }
    if (entry.dataType === "multi_select") {
      const names: readonly string[] = typeof entry.value === "object" && entry.value !== null ? entry.value : [];
      return {
        ...base,
        value: null,
        multi_select_options: names.map((name, index) => {
          const optDef = def?.options?.find((option) => option.name.toLowerCase() === name.toLowerCase());
          return { id: optDef?.id ?? id * 100 + index, name: optDef?.name ?? name };
        }),
      };
    }
    return { ...base, value: entry.value };
  };
  const isFieldHiddenOnRepo = (repo: string, entry: FakeIssueFieldEntry): boolean => {
    if (deps.repoVisibility(repo) !== "public") return false;
    const visibility = entry.visibility ?? fieldDefOf(repo, entry.name)?.visibility ?? "all";
    return visibility === "restricted";
  };
  const lockedError = (input: FakeIssuesRequest): true => {
    sendOne(input, 403, { message: "Lock conversation: Issue is locked" });
    return true;
  };

  const someone = person(583_231, "octocat");
  users.set(someone.id, someone);

  const repoPlanningStatuses = (repo: string): FakePlanningStatus[] | null => {
    if (planningStatuses.has(repo)) {
      return planningStatuses.get(repo) ?? null;
    }
    const seeded = DEFAULT_PLANNING_STATUSES.map((status) => ({ ...status }));
    planningStatuses.set(repo, seeded);
    return seeded;
  };
  const statusJson = (status: FakePlanningStatus) => ({
    id: status.id,
    name: status.name,
    ...(status.category === null ? {} : { category: status.category }),
  });
  const archivedSet = (repo: string): Set<string> => {
    const held = archivedLabels.get(repo);
    if (held !== undefined) return held;
    const made = new Set<string>();
    archivedLabels.set(repo, made);
    return made;
  };
  const isLabelArchived = (repo: string, name: string): boolean => archivedLabels.get(repo)?.has(name.toLowerCase()) === true;
  const defaultStatusFor = (repo: string, state: "open" | "closed", reason: string | null): FakePlanningStatus | null => {
    const list = repoPlanningStatuses(repo);
    if (list === null) return null;
    if (state === "closed") {
      const cat = reason === "not_planned" ? "not_planned" : reason === "duplicate" ? "duplicate" : "completed";
      return list.find((s) => s.category === cat) ?? null;
    }
    return list.find((s) => s.category === "backlog") ?? list[0] ?? null;
  };
  const resolveSeedStatus = (repo: string, input: string | number | null | undefined, state: "open" | "closed", reason: string | null): FakePlanningStatus | null => {
    if (input === null) return null;
    if (input === undefined) return defaultStatusFor(repo, state, reason);
    const list = repoPlanningStatuses(repo);
    if (list === null) return null;
    if (typeof input === "number") return list.find((s) => s.id === input) ?? null;
    return list.find((s) => s.name.toLowerCase() === input.toLowerCase()) ?? null;
  };

  const repoLabels = (repo: string): string[] => {
    const held = labels.get(repo);
    if (held !== undefined) return held;
    const made: string[] = [];
    labels.set(repo, made);
    return made;
  };
  const ensureLabels = (repo: string, names: readonly string[]): void => {
    const held = repoLabels(repo);
    for (const name of names) {
      if (!held.some((label) => label.toLowerCase() === name.toLowerCase())) held.push(name);
    }
  };
  const numberFor = (repo: string): number => {
    const used = [...issues.filter((issue) => issue.repo === repo).map((issue) => issue.number), ...[...moved.keys()].filter((key) => key.startsWith(`${repo}#`)).map((key) => Number(key.slice(repo.length + 1)))];
    return Math.max(FIRST_ISSUE_NUMBER - 1, ...used) + 1;
  };
  const byId = (id: number): FakeIssue | undefined => issues.find((issue) => issue.id === id);
  const mustIssue = (id: number): FakeIssue => {
    const issue = byId(id);
    if (issue === undefined) throw new Error(`the fake has no issue ${String(id)}`);
    return issue;
  };
  const labelJson = (repo: string, name: string) => ({
    id: Number.parseInt(createHash("sha256").update(`${repo}:${name}`).digest("hex").slice(0, 8), 16),
    name,
    color: "ededed",
    default: false,
    archived: isLabelArchived(repo, name),
  });
  const userJson = (user: FakeIssueUser) => ({ id: user.id, login: user.login, type: user.type });
  /** A JSON body as the request's media asks: its markdown, plus `body_text` and `body_html` (`full`), or `body_html` alone (`html`). */
  const withMedia = <T extends { readonly body: string | null }>(json: T, media: BodyMedia): Omit<T, "body"> & { readonly body?: string | null; readonly body_text?: string | null; readonly body_html?: string | null } => {
    if (media === "json") {
      return json;
    }
    const { body, ...rest } = json;
    return media === "full" ? { ...rest, body, body_text: body, body_html: deps.renderHtml(body) } : { ...rest, body_html: deps.renderHtml(body) };
  };
  const appJson = (app: FakeIssueApp) => ({ id: app.id, slug: app.slug, name: app.slug });
  const issueUrl = (issue: { readonly repo: string; readonly number: number }): string => `${deps.apiBase()}/repos/${issue.repo}/issues/${String(issue.number)}`;
  const issueJson = (issue: FakeIssue) => {
    const children = issues.filter((child) => child.parentId === issue.id);
    const parent = issue.parentId === null ? undefined : byId(issue.parentId);
    return {
      id: issue.id,
      node_id: `I_fake_${String(issue.id)}`,
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.state,
      state_reason: issue.stateReason,
      status: issue.status === null ? null : statusJson(issue.status),
      type: issue.type === null ? null : { id: issue.type.id, name: issue.type.name, is_enabled: issue.type.enabled ?? true },
      issue_field_values: issue.fields.filter((entry) => !isFieldHiddenOnRepo(issue.repo, entry)).map((entry) => fieldJson(issue.repo, entry)),
      locked: issue.locked,
      labels: issue.labels.map((name) => labelJson(issue.repo, name)),
      assignee: issue.assignees[0] === undefined ? null : { ...issue.assignees[0], type: "User" },
      assignees: issue.assignees.map((assignee) => ({ ...assignee, type: "User" })),
      milestone: issue.milestone,
      user: userJson(issue.author),
      author_association: issue.association,
      performed_via_github_app: issue.app === null ? null : appJson(issue.app),
      url: issueUrl(issue),
      repository_url: `${deps.apiBase()}/repos/${issue.repo}`,
      html_url: `${deps.webBase}/${issue.repo}/issues/${String(issue.number)}`,
      comments: comments.filter((comment) => comment.issueId === issue.id).length,
      created_at: issue.createdAt,
      updated_at: issue.updatedAt,
      closed_at: issue.closedAt,
      ...(parent === undefined ? {} : { parent_issue_url: issueUrl(parent) }),
      sub_issues_summary: { total: children.length, completed: children.filter((child) => child.state === "closed").length, percent_completed: 0 },
    };
  };
  const pullAsIssue = (repo: string, pr: { readonly number: number; readonly title: string; readonly state: string; readonly updatedAt: string; readonly body: string }) => ({
    id: 90_000_000 + pr.number,
    node_id: `PR_fake_issue_${String(pr.number)}`,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    state: pr.state === "open" ? "open" : "closed",
    state_reason: null,
    labels: [],
    assignee: null,
    assignees: [],
    milestone: null,
    user: userJson(deps.bot),
    author_association: "NONE",
    url: `${deps.apiBase()}/repos/${repo}/issues/${String(pr.number)}`,
    repository_url: `${deps.apiBase()}/repos/${repo}`,
    html_url: `${deps.webBase}/${repo}/pull/${String(pr.number)}`,
    created_at: pr.updatedAt,
    updated_at: pr.updatedAt,
    closed_at: null,
    pull_request: { url: `${deps.apiBase()}/repos/${repo}/pulls/${String(pr.number)}`, html_url: `${deps.webBase}/${repo}/pull/${String(pr.number)}` },
  });
  const commentJson = (comment: FakeIssueComment) => {
    const issue = mustIssue(comment.issueId);
    return {
      id: comment.id,
      node_id: `IC_fake_${String(comment.id)}`,
      body: comment.body,
      user: userJson(comment.author),
      author_association: comment.association,
      performed_via_github_app: comment.app === null ? null : appJson(comment.app),
      issue_url: issueUrl(issue),
      html_url: `${deps.webBase}/${issue.repo}/issues/${String(issue.number)}#issuecomment-${String(comment.id)}`,
      created_at: comment.createdAt,
      updated_at: comment.updatedAt,
    };
  };

  /** Answers a list: one page by `per_page` and `page`, with `link`, an `ETag`, and `304` for a matching `If-None-Match`. */
  const sendList = (input: FakeIssuesRequest, all: readonly unknown[]): void => {
    const perPage = Math.min(Math.max(Number(input.url.searchParams.get("per_page") ?? "30"), 1), 100);
    const page = Math.max(Number(input.url.searchParams.get("page") ?? "1"), 1);
    const items = all.slice((page - 1) * perPage, page * perPage);
    const body = JSON.stringify(items);
    const etag = `W/"${createHash("sha256").update(`${input.url.pathname}?${input.url.search}:${body}`).digest("hex").slice(0, 32)}"`;
    const last = Math.max(1, Math.ceil(all.length / perPage));
    const pageUrl = (to: number): string => {
      const next = new URL(`${deps.apiBase()}${input.url.pathname}${input.url.search}`);
      next.searchParams.set("page", String(to));
      return next.toString();
    };
    const link = [...(page < last ? [`<${pageUrl(page + 1)}>; rel="next"`, `<${pageUrl(last)}>; rel="last"`] : []), ...(page > 1 ? [`<${pageUrl(1)}>; rel="first"`, `<${pageUrl(page - 1)}>; rel="prev"`] : [])].join(", ");
    if (input.request.headers["if-none-match"] === etag) {
      // "Making a conditional request and receiving a 304 response does not count against your primary rate limit."
      deps.send(input.response, 304, undefined, { etag, "x-ratelimit-remaining": String(remaining) });
      return;
    }
    remaining -= 1;
    deps.send(input.response, 200, items, { etag, "x-ratelimit-remaining": String(remaining), ...(link === "" ? {} : { link }) });
  };
  const sendOne = (input: FakeIssuesRequest, status: number, body: unknown): void => {
    remaining -= 1;
    deps.send(input.response, status, body, { "x-ratelimit-remaining": String(remaining) });
  };
  const notFound = (input: FakeIssuesRequest): true => {
    sendOne(input, 404, { message: "Not Found" });
    return true;
  };
  /** The `since` filter: strictly after the time, as GitHub's issues list reads it (research/github-issues.md §4). */
  const after = (input: FakeIssuesRequest): ((time: string) => boolean) | null => {
    const since = input.url.searchParams.get("since");
    if (since === null) return () => true;
    const at = Date.parse(since);
    return Number.isNaN(at) ? null : (time) => Date.parse(time) > at;
  };
  const sorted = <T extends { readonly created_at: string; readonly updated_at: string; readonly number?: number; readonly id: number }>(input: FakeIssuesRequest, items: T[]): T[] => {
    const sort = input.url.searchParams.get("sort") ?? "created";
    const direction = input.url.searchParams.get("direction") ?? "desc";
    const key = (item: T): number => (sort === "updated" ? Date.parse(item.updated_at) : Date.parse(item.created_at));
    return items.sort((a, b) => (key(a) - key(b) || a.id - b.id) * (direction === "asc" ? 1 : -1));
  };

  const write = (
    issue: FakeIssue,
    change: z.infer<typeof writeSchema> & { readonly clearStatus?: boolean },
    byApp: boolean,
  ): { readonly status: number; readonly body: unknown } | null => {
    if (change.labels !== undefined && !(dropping && byApp)) {
      const names = change.labels.map((label) => (typeof label === "string" ? label : label.name));
      const newlyArchived = names.find((name) => isLabelArchived(issue.repo, name) && !issue.labels.some((held) => held.toLowerCase() === name.toLowerCase()));
      if (newlyArchived !== undefined) {
        return {
          status: 422,
          body: { message: "Validation Failed", errors: [{ resource: "Label", field: "labels", code: "archived", message: `Label "${newlyArchived}" is archived and cannot be applied` }] },
        };
      }
      ensureLabels(issue.repo, names);
      issue.labels = [...new Set(names)];
    }
    if (change.clearStatus === true) {
      issue.status = null;
    } else if (change.status !== undefined && !(droppingStatus && byApp)) {
      const list = repoPlanningStatuses(issue.repo);
      const next = list?.find((s) => s.name.toLowerCase() === change.status?.toLowerCase());
      if (next === undefined) {
        return {
          status: 422,
          body: { message: "Validation Failed", errors: [{ resource: "Issue", field: "status", code: "invalid", message: "status is not valid for this repository" }] },
        };
      }
      issue.status = next;
      const atStatus = deps.tick();
      if (next.category === "completed" || next.category === "not_planned" || next.category === "duplicate") {
        issue.state = "closed";
        issue.stateReason = next.category;
        issue.closedAt = atStatus;
      } else if (issue.state === "closed") {
        issue.state = "open";
        issue.stateReason = "reopened";
        issue.closedAt = null;
      }
      issue.updatedAt = atStatus;
    }
    if (change.title !== undefined) issue.title = change.title;
    if (change.body !== undefined) issue.body = change.body;
    if (change.type !== undefined && !(droppingType && byApp)) {
      issue.type = resolveType(issue.repo, change.type);
    }
    const at = deps.tick();
    if (change.state === "closed" && issue.state === "open") {
      issue.state = "closed";
      issue.closedAt = at;
      issue.stateReason = change.state_reason === undefined || change.state_reason === null || change.state_reason === "reopened" ? "completed" : change.state_reason;
    } else if (change.state === "closed" && change.state_reason !== undefined && change.state_reason !== null && change.state_reason !== "reopened") {
      issue.stateReason = change.state_reason;
    } else if (change.state === "open" && issue.state === "closed") {
      issue.state = "open";
      issue.closedAt = null;
      issue.stateReason = "reopened";
    }
    issue.updatedAt = at;
    return null;
  };

  const route = async (input: FakeIssuesRequest): Promise<boolean> => {
    const { method, rest, fullName } = input;
    const actor = deps.actorOf(input.installationId);
    const read = (): boolean => input.needs("issues", "read");
    const writes = (): boolean => input.needs("issues", "write");

    // ---- issue types (milestone 14, F-160: Metadata read alone)
    if (rest === "/issue-types" && method === "GET") {
      if (!input.needs("metadata", "read")) {
        input.forbid();
        return true;
      }
      if (!typesOn) {
        return notFound(input);
      }
      sendOne(
        input,
        200,
        repoTypesOf(fullName).map((type) => ({ id: type.id, name: type.name, is_enabled: type.enabled ?? true })),
      );
      return true;
    }

    // ---- planning statuses (milestone 14, F-158)
    if (rest === "/planning-statuses" && method === "GET") {
      if (!read()) {
        input.forbid();
        return true;
      }
      const list = repoPlanningStatuses(fullName);
      if (list === null) {
        return notFound(input);
      }
      sendOne(input, 200, list.map(statusJson));
      return true;
    }

    // ---- labels
    const oneLabel = /^\/labels\/([^/]+)$/.exec(rest);
    if (oneLabel !== null && method === "GET") {
      if (!read() && !input.needs("metadata", "read")) {
        input.forbid();
        return true;
      }
      const wantedName = decodeURIComponent(oneLabel[1] ?? "");
      const found = repoLabels(fullName).find((name) => name.toLowerCase() === wantedName.toLowerCase());
      if (found === undefined) return notFound(input);
      sendOne(input, 200, labelJson(fullName, found));
      return true;
    }
    if (rest === "/labels") {
      if (method === "GET") {
        if (!read() && !input.needs("metadata", "read")) {
          input.forbid();
          return true;
        }
        sendList(input, repoLabels(fullName).map((name) => labelJson(fullName, name)));
        return true;
      }
      if (method === "POST") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        const body = labelSchema.safeParse(await deps.readBody(input.request));
        if (!body.success) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        if (repoLabels(fullName).some((name) => name.toLowerCase() === body.data.name.toLowerCase())) {
          sendOne(input, 422, { message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] });
          return true;
        }
        ensureLabels(fullName, [body.data.name]);
        sendOne(input, 201, labelJson(fullName, body.data.name));
        return true;
      }
      return false;
    }

    // ---- the repo's comments, for the poll
    if (method === "GET" && rest === "/issues/comments") {
      if (!read()) {
        input.forbid();
        return true;
      }
      const since = after(input);
      if (since === null) {
        sendOne(input, 422, { message: "Validation Failed" });
        return true;
      }
      const held = comments.filter((comment) => byId(comment.issueId)?.repo === fullName && since(comment.updatedAt)).map(commentJson);
      sendList(input, sorted(input, held));
      return true;
    }
    const commentReactionRoute = /^\/issues\/comments\/(\d+)\/reactions$/.exec(rest);
    if (commentReactionRoute !== null && method === "POST") {
      // Only claim reactions on comments owned by `fakeIssues`; PR conversation comments live under
      // the same REST path in GitHub and fall through to `fake-github.ts`'s `reactionRoute`.
      const comment = comments.find((candidate) => candidate.id === Number(commentReactionRoute[1]) && byId(candidate.issueId)?.repo === fullName);
      if (comment === undefined) {
        return false;
      }
      if (!writes()) {
        input.forbid();
        return true;
      }
      const parentIssue = byId(comment.issueId);
      if (parentIssue?.locked === true) return lockedError(input);
      const body = reactionSchema.safeParse(await deps.readBody(input.request));
      if (!body.success) {
        sendOne(input, 422, { message: "Validation Failed" });
        return true;
      }
      const held = commentReactionsMap.get(comment.id) ?? [];
      const existing = held.find((entry) => entry.content === body.data.content && entry.userId === actor.bot.id);
      if (existing !== undefined) {
        sendOne(input, 200, { id: existing.id, content: existing.content, user: userJson(actor.bot) });
        return true;
      }
      const added = { id: nextReactionId++, content: body.data.content, userId: actor.bot.id };
      commentReactionsMap.set(comment.id, [...held, added]);
      sendOne(input, 201, { id: added.id, content: added.content, user: userJson(actor.bot) });
      return true;
    }
    const oneComment = /^\/issues\/comments\/(\d+)$/.exec(rest);
    if (oneComment !== null) {
      const comment = comments.find((candidate) => candidate.id === Number(oneComment[1]) && byId(candidate.issueId)?.repo === fullName);
      if (method === "GET") {
        if (!read()) {
          input.forbid();
          return true;
        }
        if (comment === undefined) return notFound(input);
        sendOne(input, 200, withMedia(commentJson(comment), bodyMediaOf(input.request)));
        return true;
      }
      if (method === "PATCH") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        if (comment === undefined) return notFound(input);
        if (byId(comment.issueId)?.locked === true) return lockedError(input);
        const body = commentSchema.safeParse(await deps.readBody(input.request));
        if (!body.success) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        comment.body = body.data.body;
        comment.updatedAt = deps.tick();
        sendOne(input, 200, commentJson(comment));
        return true;
      }
      return false;
    }

    // ---- the issues list, and a new issue
    if (rest === "/issues") {
      if (method === "GET") {
        if (!read()) {
          input.forbid();
          return true;
        }
        const since = after(input);
        if (since === null) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        const state = input.url.searchParams.get("state") ?? "open";
        const wanted = (input.url.searchParams.get("labels") ?? "").split(",").map((label) => label.trim().toLowerCase()).filter((label) => label !== "");
        const own = issues
          .filter((issue) => issue.repo === fullName && (state === "all" || issue.state === state) && since(issue.updatedAt))
          .filter((issue) => wanted.every((label) => issue.labels.some((name) => name.toLowerCase() === label)))
          .map((issue) => withMedia(issueJson(issue), bodyMediaOf(input.request)));
        // GitHub's issues list holds the repo's PRs too, each with `pull_request`; a label filter leaves them out here, as they carry none.
        const prs = wanted.length > 0 ? [] : deps.pullsOf(fullName).filter((pr) => (state === "all" || (pr.state === "open") === (state === "open")) && since(pr.updatedAt)).map((pr) => pullAsIssue(fullName, pr));
        sendList(input, sorted(input, [...own, ...prs]));
        return true;
      }
      if (method === "POST") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        const body = writeSchema.safeParse(await deps.readBody(input.request));
        if (!body.success || body.data.title === undefined || body.data.title === "") {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        const names = (body.data.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
        if (!dropping) {
          const newlyArchived = names.find((name) => isLabelArchived(fullName, name));
          if (newlyArchived !== undefined) {
            sendOne(input, 422, { message: "Validation Failed", errors: [{ resource: "Label", field: "labels", code: "archived", message: `Label "${newlyArchived}" is archived and cannot be applied` }] });
            return true;
          }
          ensureLabels(fullName, names);
        }
        const at = deps.tick();
        const issue: FakeIssue = {
          id: nextIssueId++,
          repo: fullName,
          number: numberFor(fullName),
          title: body.data.title,
          body: body.data.body ?? null,
          state: "open",
          stateReason: null,
          status: resolveSeedStatus(fullName, body.data.status, "open", null),
          type: droppingType ? null : resolveType(fullName, body.data.type),
          fields: [],
          labels: dropping ? [] : [...new Set(names)],
          assignees: [],
          milestone: null,
          author: actor.bot,
          association: "NONE",
          app: actor.app,
          createdAt: at,
          updatedAt: at,
          closedAt: null,
          parentId: null,
          blockedBy: [],
          relatesTo: [],
          locked: false,
        };
        issues.push(issue);
        sendOne(input, 201, issueJson(issue));
        return true;
      }
      return false;
    }

    const issueRoute = /^\/issues\/(\d+)(\/.*)?$/.exec(rest);
    if (issueRoute === null) return false;
    const number = Number(issueRoute[1]);
    const tail = issueRoute[2] ?? "";
    const issue = issues.find((candidate) => candidate.repo === fullName && candidate.number === number);
    if (issue === undefined) {
      const gone = moved.get(`${fullName}#${String(number)}`);
      if (gone !== undefined && method === "GET" && tail === "") {
        // A transferred issue: "301 Moved permanently", to where it is now.
        remaining -= 1;
        deps.send(input.response, 301, { message: "Moved Permanently", url: `${deps.apiBase()}/repositories/${String(deps.repoIdOf(gone.repo))}/issues/${String(gone.number)}` }, {
          location: `${deps.apiBase()}/repositories/${String(deps.repoIdOf(gone.repo))}/issues/${String(gone.number)}`,
          "x-ratelimit-remaining": String(remaining),
        });
        return true;
      }
      const pr = deps.pullsOf(fullName).find((candidate) => candidate.number === number);
      if (pr !== undefined && method === "GET" && tail === "") {
        if (!read()) {
          input.forbid();
          return true;
        }
        sendOne(input, 200, pullAsIssue(fullName, pr));
        return true;
      }
      // A PR's conversation comments and anything else on a PR are the fake GitHub's own.
      if (pr !== undefined) return false;
      // No issue or PR by that number: a token that reads either is told so.
      if (!read() && !input.needs("pull_requests", "read")) {
        input.forbid();
        return true;
      }
      return notFound(input);
    }

    if (tail === "") {
      if (method === "GET") {
        if (!read()) {
          input.forbid();
          return true;
        }
        sendOne(input, 200, withMedia(issueJson(issue), bodyMediaOf(input.request)));
        return true;
      }
      if (method === "PATCH") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        const body = writeSchema.safeParse(await deps.readBody(input.request));
        if (!body.success) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        const failed = write(issue, body.data, true);
        if (failed !== null) {
          sendOne(input, failed.status, failed.body);
          return true;
        }
        sendOne(input, 200, issueJson(issue));
        return true;
      }
      return false;
    }
    if (tail === "/comments") {
      if (method === "GET") {
        if (!read()) {
          input.forbid();
          return true;
        }
        const since = after(input);
        if (since === null) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        // Ascending by ID.
        sendList(input, comments.filter((comment) => comment.issueId === issue.id && since(comment.updatedAt)).map((comment) => withMedia(commentJson(comment), bodyMediaOf(input.request))));
        return true;
      }
      if (method === "POST") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        if (issue.locked) return lockedError(input);
        const body = commentSchema.safeParse(await deps.readBody(input.request));
        if (!body.success || body.data.body === "") {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        const at = deps.tick();
        const comment: FakeIssueComment = { id: nextCommentId++, issueId: issue.id, body: body.data.body, author: actor.bot, association: "NONE", app: actor.app, createdAt: at, updatedAt: at };
        comments.push(comment);
        sendOne(input, 201, commentJson(comment));
        return true;
      }
      return false;
    }
    if (tail === "/sub_issues" || tail === "/parent") {
      if (!subIssuesOn) return notFound(input);
      if (method === "GET") {
        if (!read()) {
          input.forbid();
          return true;
        }
        if (tail === "/parent") {
          const parent = issue.parentId === null ? undefined : byId(issue.parentId);
          if (parent === undefined || !tokenSeesRepo(parent.repo, input.tokenRepos)) return notFound(input);
          sendOne(input, 200, issueJson(parent));
          return true;
        }
        sendList(
          input,
          issues.filter((child) => child.parentId === issue.id && tokenSeesRepo(child.repo, input.tokenRepos)).map(issueJson),
        );
        return true;
      }
      if (method === "POST" && tail === "/sub_issues") {
        if (!writes()) {
          input.forbid();
          return true;
        }
        const body = subIssueSchema.safeParse(await deps.readBody(input.request));
        const child = body.success ? byId(body.data.sub_issue_id) : undefined;
        // A sub-issue is of the parent's owner, and a parent holds at most 100.
        if (child === undefined || !deps.sameOwner(child.repo, issue.repo) || child.id === issue.id) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        if (child.parentId !== null || issues.filter((one) => one.parentId === issue.id).length >= MAX_SUB_ISSUES) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        child.parentId = issue.id;
        child.updatedAt = deps.tick();
        issue.updatedAt = child.updatedAt;
        sendOne(input, 201, issueJson(issue));
        return true;
      }
      return false;
    }
    const dependencies = /^\/dependencies\/(blocked_by|blocking)$/.exec(tail);
    if (dependencies !== null && method === "GET") {
      if (!read()) {
        input.forbid();
        return true;
      }
      const listed = dependencies[1] === "blocked_by" ? issue.blockedBy.map((id) => byId(id)) : issues.filter((other) => other.blockedBy.includes(issue.id));
      sendList(
        input,
        listed.filter((one): one is FakeIssue => one !== undefined && tokenSeesRepo(one.repo, input.tokenRepos)).map(issueJson),
      );
      return true;
    }
    if (tail === "/relates_to" && method === "GET") {
      if (!read()) {
        input.forbid();
        return true;
      }
      const listed = issue.relatesTo
        .map((id) => byId(id))
        .filter((one): one is FakeIssue => one !== undefined && tokenSeesRepo(one.repo, input.tokenRepos));
      sendList(input, listed.map(issueJson));
      return true;
    }
    if (tail === "/assignees" && method === "POST") {
      if (!writes()) {
        input.forbid();
        return true;
      }
      const body = assigneesSchema.safeParse(await deps.readBody(input.request));
      if (!body.success) {
        sendOne(input, 422, { message: "Validation Failed" });
        return true;
      }
      if (!droppingAssignees) {
        const allowed = assignableByRepo.get(fullName) ?? null;
        const current = [...issue.assignees];
        for (const login of body.data.assignees) {
          if (current.length >= 10) break;
          if (current.some((assignee) => assignee.login.toLowerCase() === login.toLowerCase())) continue;
          if (allowed !== null && !allowed.has(login.toLowerCase())) continue;
          const known = [...users.values()].find((user) => user.login.toLowerCase() === login.toLowerCase());
          const added = known ?? issuesApi.addUser({ login });
          current.push({ id: added.id, login: added.login });
        }
        issue.assignees = current;
        issue.updatedAt = deps.tick();
      }
      sendOne(input, 201, issueJson(issue));
      return true;
    }
    if (tail === "/issue-field-values" && method === "PUT") {
      if (!writes()) {
        input.forbid();
        return true;
      }
      if (!fieldWritesOn) {
        return notFound(input);
      }
      if (issue.locked) return lockedError(input);
      const body = fieldValuesPutSchema.safeParse(await deps.readBody(input.request));
      if (!body.success) {
        sendOne(input, 422, { message: "Validation Failed" });
        return true;
      }
      if (!droppingFields) {
        const nextFields: FakeIssueFieldEntry[] = [];
        for (const entry of body.data.issue_field_values) {
          const idHint = entry.field_id ?? entry.issue_field_id;
          const def =
            (idHint !== undefined ? (orgFields.get(ownerOfRepo(fullName)) ?? []).find((d) => d.id === idHint) : undefined) ??
            (entry.issue_field_name !== undefined ? fieldDefOf(fullName, entry.issue_field_name) : undefined);
          const prev =
            (idHint !== undefined ? issue.fields.find((existing) => existing.id === idHint) : undefined) ??
            (entry.issue_field_name !== undefined ? issue.fields.find((existing) => existing.name.toLowerCase() === entry.issue_field_name?.toLowerCase()) : undefined);
          const name = def?.name ?? prev?.name ?? entry.issue_field_name;
          if (name === undefined || name === "") continue;
          const dataType: FakeIssueFieldDataType =
            def?.dataType ??
            prev?.dataType ??
            (Array.isArray(entry.value) ? "multi_select" : typeof entry.value === "number" ? "number" : "single_select");
          if (dataType === "single_select" && def?.options !== undefined && typeof entry.value === "string") {
            const validOption = def.options.find((option) => option.name.toLowerCase() === entry.value?.toString().toLowerCase());
            if (validOption === undefined) continue;
          }
          nextFields.push({
            id: def?.id ?? prev?.id ?? idHint ?? nextFieldId++,
            name,
            dataType,
            value: entry.value ?? null,
            ...(def !== undefined ? { visibility: def.visibility } : prev?.visibility !== undefined ? { visibility: prev.visibility } : {}),
          });
        }
        issue.fields = nextFields;
        issue.updatedAt = deps.tick();
      }
      sendOne(input, 200, issue.fields.filter((entry) => !isFieldHiddenOnRepo(issue.repo, entry)).map((entry) => fieldJson(issue.repo, entry)));
      return true;
    }
    const artifactRoute = /^\/artifacts(?:\/(\d+))?$/.exec(tail);
    if (artifactRoute !== null) {
      if (!artifactsOn) return notFound(input);
      const artifactNumber = artifactRoute[1] === undefined ? null : Number(artifactRoute[1]);
      if (method === "GET" && artifactNumber === null) {
        if (!read()) {
          input.forbid();
          return true;
        }
        sendList(input, artifactsMap.get(issue.id) ?? []);
        return true;
      }
      if (method === "POST" && artifactNumber === null) {
        if (!writes()) {
          input.forbid();
          return true;
        }
        if (issue.locked) return lockedError(input);
        const body = artifactWriteSchema.safeParse(await deps.readBody(input.request));
        if (!body.success || body.data.type === undefined || body.data.url === undefined) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        const held = artifactsMap.get(issue.id) ?? [];
        const at = deps.tick();
        const created: FakeIssueArtifact = {
          id: nextArtifactId++,
          number: held.length + 1,
          type: body.data.type,
          title: body.data.title ?? "",
          url: body.data.url,
          createdAt: at,
          updatedAt: at,
        };
        artifactsMap.set(issue.id, [...held, created]);
        sendOne(input, 201, created);
        return true;
      }
      if (method === "PATCH" && artifactNumber !== null) {
        if (!writes()) {
          input.forbid();
          return true;
        }
        if (issue.locked) return lockedError(input);
        const held = artifactsMap.get(issue.id) ?? [];
        const targetArtifact = held.find((artifact) => artifact.number === artifactNumber);
        if (targetArtifact === undefined) return notFound(input);
        const body = artifactWriteSchema.safeParse(await deps.readBody(input.request));
        if (!body.success) {
          sendOne(input, 422, { message: "Validation Failed" });
          return true;
        }
        if (body.data.title !== undefined) targetArtifact.title = body.data.title;
        if (body.data.url !== undefined) targetArtifact.url = body.data.url;
        targetArtifact.updatedAt = deps.tick();
        sendOne(input, 200, targetArtifact);
        return true;
      }
    }
    return false;
  };

  const routeOrg = (input: FakeOrgIssuesRequest): boolean => {
    const match = /^\/orgs\/([^/]+)\/issue-fields$/.exec(input.path);
    if (match === null || input.method !== "GET") {
      return false;
    }
    const org = match[1] ?? "";
    if (input.account?.login !== org || input.account.type !== "Organization") {
      deps.send(input.response, 404, { message: "Not Found" });
      return true;
    }
    const granted = input.permissions["issue_fields"];
    if (granted !== "read" && granted !== "write") {
      deps.send(input.response, 403, { message: "Resource not accessible by integration" });
      return true;
    }
    const defs = orgFields.get(org) ?? [];
    deps.send(
      input.response,
      200,
      defs.map((def) => ({
        id: def.id,
        name: def.name,
        data_type: def.dataType,
        visibility: def.visibility,
        ...(def.options === undefined ? {} : { options: def.options.map((option, index) => ({ id: option.id, name: option.name, priority: index + 1 })) }),
      })),
    );
    return true;
  };

  const seed: FakeIssues["seed"] = (input) => {
    if (!deps.repoExists(input.repo)) throw new Error(`the fake has no repo ${input.repo}`);
    const at = deps.tick();
    ensureLabels(input.repo, input.labels ?? []);
    const author = input.author ?? someone;
    users.set(author.id, author);
    const state = input.state ?? "open";
    const stateReason = state === "closed" ? (input.stateReason ?? "completed") : null;
    const seededFields: FakeIssueFieldEntry[] = (input.fields ?? []).map((entry) => {
      const def = fieldDefOf(input.repo, entry.name);
      return {
        id: def?.id ?? nextFieldId++,
        name: def?.name ?? entry.name,
        dataType: entry.type,
        value: entry.value,
        ...(entry.visibility !== undefined ? { visibility: entry.visibility } : def !== undefined ? { visibility: def.visibility } : {}),
      };
    });
    const issue: FakeIssue = {
      id: nextIssueId++,
      repo: input.repo,
      number: numberFor(input.repo),
      title: input.title,
      body: input.body ?? null,
      state,
      stateReason,
      status: resolveSeedStatus(input.repo, input.status, state, stateReason),
      type: resolveType(input.repo, input.type),
      fields: seededFields,
      labels: [...(input.labels ?? [])],
      assignees: input.assignees ?? [],
      milestone: input.milestone ?? null,
      author,
      association: input.association ?? "MEMBER",
      app: null,
      createdAt: at,
      updatedAt: at,
      closedAt: state === "closed" ? at : null,
      parentId: null,
      blockedBy: [],
      relatesTo: [],
      locked: input.locked ?? false,
    };
    issues.push(issue);
    for (const comment of input.comments ?? []) {
      const commentAt = deps.tick();
      const commenter = comment.author ?? someone;
      users.set(commenter.id, commenter);
      comments.push({ id: nextCommentId++, issueId: issue.id, body: comment.body, author: commenter, association: comment.association ?? "MEMBER", app: null, createdAt: commentAt, updatedAt: commentAt });
    }
    return issue;
  };

  const issuesApi: FakeIssues = {
    now: deps.now,
    advance: deps.advance,
    seed,
    issue: byId,
    edit: (id, change) => {
      const issue = mustIssue(id);
      const failed = write(
        issue,
        {
          ...(change.title === undefined ? {} : { title: change.title }),
          ...(change.body === undefined ? {} : { body: change.body }),
          ...(change.labels === undefined ? {} : { labels: [...change.labels] }),
          ...(change.state === undefined ? {} : { state: change.state }),
          ...(change.stateReason === undefined ? {} : { state_reason: change.stateReason }),
          ...(change.status === null ? { clearStatus: true } : change.status === undefined ? {} : { status: change.status }),
        },
        false,
      );
      if (failed !== null) {
        throw new Error(`fake issue edit failed (${String(failed.status)})`);
      }
      return issue;
    },
    comment: (issueId, input) => {
      const issue = mustIssue(issueId);
      const at = deps.tick();
      const author = input.byApp === true ? deps.bot : (input.author ?? someone);
      const comment: FakeIssueComment = { id: nextCommentId++, issueId: issue.id, body: input.body, author, association: input.association ?? "MEMBER", app: input.byApp === true ? deps.app : null, createdAt: at, updatedAt: at };
      comments.push(comment);
      return comment;
    },
    comments: (issueId) => comments.filter((comment) => comment.issueId === issueId),
    transfer: (id, toRepo) => {
      const issue = mustIssue(id);
      if (!deps.repoExists(toRepo) || !deps.sameOwner(issue.repo, toRepo)) throw new Error("a transfer goes to another repo of the same owner");
      const number = numberFor(toRepo);
      moved.set(`${issue.repo}#${String(issue.number)}`, { repo: toRepo, number });
      ensureLabels(toRepo, issue.labels);
      issue.repo = toRepo;
      issue.number = number;
      issue.updatedAt = deps.tick();
      return { number, key: `${toRepo}#${String(number)}` };
    },
    addSubIssue: (parentId, childId) => {
      const child = mustIssue(childId);
      mustIssue(parentId);
      child.parentId = parentId;
      child.updatedAt = deps.tick();
    },
    addBlockedBy: (issueId, blockerId) => {
      const issue = mustIssue(issueId);
      mustIssue(blockerId);
      issue.blockedBy.push(blockerId);
      issue.updatedAt = deps.tick();
    },
    addRelatesTo: (issueId, otherId) => {
      const issue = mustIssue(issueId);
      const other = mustIssue(otherId);
      if (!issue.relatesTo.includes(otherId)) issue.relatesTo.push(otherId);
      if (!other.relatesTo.includes(issueId)) other.relatesTo.push(issueId);
      issue.updatedAt = deps.tick();
    },
    lock: (issueId, locked) => {
      const issue = mustIssue(issueId);
      issue.locked = locked;
      issue.updatedAt = deps.tick();
    },
    setTypes: (repoOrOrg, types) => {
      issueTypes.set(repoOrOrg, types.map((type) => ({ ...type })));
    },
    typesRoutes: (on) => {
      typesOn = on;
    },
    dropType: (drop) => {
      droppingType = drop;
    },
    setOrgFields: (org, fields) => {
      orgFields.set(org, fields.map((field) => ({ ...field })));
    },
    fieldWriteRoutes: (on) => {
      fieldWritesOn = on;
    },
    dropFields: (drop) => {
      droppingFields = drop;
    },
    assignableUsers: (repo, logins) => {
      assignableByRepo.set(repo, logins === null ? null : new Set(logins.map((login) => login.toLowerCase())));
    },
    dropAssignees: (drop) => {
      droppingAssignees = drop;
    },
    commentReactions: (commentId) => (commentReactionsMap.get(commentId) ?? []).map((entry) => entry.content),
    artifactsOf: (issueId) => (artifactsMap.get(issueId) ?? []).map((artifact) => ({ ...artifact })),
    artifactsRoutes: (on) => {
      artifactsOn = on;
    },
    addUser: (input) => {
      const user: FakeIssueUser = { id: nextUserId++, login: input.login, type: "User", ...(input.name === undefined ? {} : { name: input.name }), email: input.email ?? null };
      users.set(user.id, user);
      return user;
    },
    labelsOf: (repo) => [...repoLabels(repo)],
    addLabels: (repo, names) => {
      ensureLabels(repo, names);
    },
    removeLabels: (repo, names) => {
      const gone = (label: string): boolean => names.some((name) => name.toLowerCase() === label.toLowerCase());
      labels.set(repo, repoLabels(repo).filter((label) => !gone(label)));
      for (const name of names) {
        archivedLabels.get(repo)?.delete(name.toLowerCase());
      }
      for (const issue of issues) {
        if (issue.repo === repo && issue.labels.some(gone)) issue.labels = issue.labels.filter((label) => !gone(label));
      }
    },
    archiveLabels: (repo, names) => {
      ensureLabels(repo, names);
      const set = archivedSet(repo);
      for (const name of names) {
        set.add(name.toLowerCase());
      }
    },
    unarchiveLabels: (repo, names) => {
      const set = archivedLabels.get(repo);
      if (set === undefined) return;
      for (const name of names) {
        set.delete(name.toLowerCase());
      }
    },
    planningStatusesOf: (repo) => {
      const list = repoPlanningStatuses(repo);
      return list === null ? null : list.map((status) => ({ ...status }));
    },
    setPlanningStatuses: (repo, list) => {
      planningStatuses.set(repo, list === null ? null : list.map((status) => ({ ...status })));
    },
    renamePlanningStatus: (repo, id, name) => {
      const list = repoPlanningStatuses(repo);
      const found = list?.find((status) => status.id === id);
      if (found === undefined) throw new Error(`the fake repo ${repo} has no planning status ${String(id)}`);
      found.name = name;
    },
    dropStatus: (drop) => {
      droppingStatus = drop;
    },
    dropLabels: (drop) => {
      dropping = drop;
    },
    subIssuesRoutes: (on) => {
      subIssuesOn = on;
    },
    remaining: () => remaining,
    delivery: (input) => {
      const issue = mustIssue(input.issueId);
      const sender = input.by === "bot" || input.by === "app" ? deps.bot : someone;
      const viaApp = input.by === "app" ? appJson(deps.app) : null;
      const repository = { id: deps.repoIdOf(issue.repo), full_name: issue.repo, name: issue.repo.slice(issue.repo.indexOf("/") + 1), owner: { login: issue.repo.slice(0, issue.repo.indexOf("/")) } };
      const issueBody = input.pullRequestNumber === undefined
        ? { ...issueJson(issue), performed_via_github_app: viaApp }
        : { ...issueJson(issue), number: input.pullRequestNumber, pull_request: { url: `${deps.apiBase()}/repos/${issue.repo}/pulls/${String(input.pullRequestNumber)}` } };
      const comment = input.commentId === undefined ? undefined : comments.find((candidate) => candidate.id === input.commentId);
      const parent = issue.parentId === null ? undefined : byId(issue.parentId);
      const payload =
        input.event === "issues"
          ? {
              action: input.action,
              issue: issueBody,
              ...(input.action === "status_changed"
                ? {
                    status: issue.status === null ? null : statusJson(issue.status),
                    ...(input.previousStatus === undefined ? {} : { changes: { status: { from: input.previousStatus === null ? null : statusJson(input.previousStatus) } } }),
                  }
                : {}),
              repository,
              installation: { id: deps.installationId },
              sender: userJson(sender),
            }
          : input.event === "issue_comment"
            ? { action: input.action, issue: issueBody, comment: comment === undefined ? undefined : { ...commentJson(comment), performed_via_github_app: viaApp }, repository, installation: { id: deps.installationId }, sender: userJson(sender) }
            : {
                action: input.action,
                sub_issue_id: issue.id,
                sub_issue: issueBody,
                sub_issue_repo: repository,
                parent_issue_id: parent?.id ?? null,
                parent_issue: parent === undefined ? null : issueJson(parent),
                repository,
                installation: { id: deps.installationId },
                sender: userJson(sender),
              };
      const body = JSON.stringify(payload);
      deliveryCounter += 1;
      return {
        body,
        headers: {
          "x-github-event": input.event,
          "x-github-delivery": `delivery-${input.event}-${String(issue.id)}-${String(deps.now())}-${String(deliveryCounter)}`,
          "x-hub-signature-256": deps.signWebhook(body),
        },
      };
    },
    statusChangeDeliveries: (input) => {
      const statusChanged = issuesApi.delivery({
        event: "issues",
        action: "status_changed",
        issueId: input.issueId,
        ...(input.previousStatus === undefined ? {} : { previousStatus: input.previousStatus }),
        ...(input.by === undefined ? {} : { by: input.by }),
      });
      const companion = issuesApi.delivery({
        event: "issues",
        action: input.withAction,
        issueId: input.issueId,
        ...(input.by === undefined ? {} : { by: input.by }),
      });
      return input.order === "status-first" ? [statusChanged, companion] : [companion, statusChanged];
    },
  };

  return { issues: issuesApi, route, routeOrg, user: (id) => users.get(id) ?? (id === deps.bot.id ? deps.bot : undefined) };
};
