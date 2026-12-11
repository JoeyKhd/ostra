import type { Octokit } from "@octokit/rest";
import { adapterError, isOwnComment, ok, parseVendor, TrackerAdapter } from "@ostra/adapter-sdk";
import type {
  AdapterContext,
  AdapterError,
  AdapterResult,
  AssignOutcome,
  AssignRequest,
  AssignResult,
  BoardRef,
  ChildTicket,
  CodeHostAppCredentials,
  CodeHostIntegration,
  DownloadedFile,
  Err,
  FieldsWritten,
  HealthReport,
  LinkedTicket,
  MemberIdentities,
  MoveResult,
  MoveTarget,
  NewTicket,
  ParseWebhookInput,
  ProjectFieldValue,
  ProjectItem,
  ProjectItems,
  ProjectStatusResult,
  ProjectStatusWrite,
  StatusMapping,
  StatusProbe,
  TaskLink,
  Ticket,
  TicketAuthor,
  TicketComment,
  TicketCommentRef,
  TicketContext,
  TicketContextFile,
  TicketContextOptions,
  TicketField,
  TicketFieldType,
  TicketFieldWrite,
  TicketFileWhere,
  TicketImage,
  TicketPage,
  TicketPerson,
  TicketQuery,
  TicketReaction,
  TicketRef,
  TicketStatus,
  TicketSummary,
  TicketType,
  TicketUpdate,
  TrackerBoard,
  TrackerBoardVisibility,
  TrackerCapabilities,
  TrackerFieldDefinition,
  TrackerFields,
  TrackerPerson,
  TrackerProject,
  TrackerProjectField,
  TrackerStatus,
  TrackerUserMatch,
  TrackerWebhookHint,
  WebhookVerification,
} from "@ostra/adapter-sdk";
import { externalTicketIdSchema, repoFullNameSchema, ticketKeySchema } from "@ostra/protocol";
import type { ExternalTicketId, RepoFullName, TicketKey } from "@ostra/protocol";

import { isArchivedLabelError, isLockedIssueError, isMissingPermission, isStatusFieldValidationError, statusOf } from "../errors.ts";
import { createGitHubAppClient, installationBudgetKey, splitRepo } from "../github-client.ts";
import type { GitHubAppClient, GitHubTokenPermissions } from "../github-client.ts";
import { assetOf, GITHUB_COM_IMAGE_HOSTS, imageFileName, shownImagesIn, stableImageUrl, uploadedImagesIn } from "./issue-images.ts";
import type { IssueImageHosts } from "./issue-images.ts";
import { isLinksOnly, linkableUrl, linksMarker, newLinksComment, progressWithLinks, withLink } from "./links-comment.ts";
import type { IssueLink } from "./links-comment.ts";
import {
  gitHubPersonSchema,
  installationReposSchema,
  issueArtifactListSchema,
  issueCommentListSchema,
  issueCommentSchema,
  issueListSchema,
  issueSchema,
  issueTypeListSchema,
  orgIssueFieldListSchema,
  planningStatusListSchema,
  projectFieldListSchema,
  projectItemListSchema,
  projectItemSchema,
  projectListSchema,
  repoLabelListSchema,
  repoLabelSchema,
} from "./schemas.ts";
import type { GitHubIssue, GitHubIssueComment, GitHubIssueFieldValue, GitHubOrgIssueField, GitHubPlanningStatus } from "./schemas.ts";
import {
  isOutside,
  issueTarget,
  moveWrite,
  parseStatusId,
  repoStatuses,
  sameLabel,
  statusOfTarget,
  stepLabelsOf,
  ticketStatusOfPlanning,
  trackerStatusesOfPlanning,
} from "./statuses.ts";
import type { IssueStatusTarget } from "./statuses.ts";
import { parseIssuesWebhook } from "./webhooks.ts";

// GitHub Issues as ostra's third tracker (F-154, ADR 0076): a board is one repo of an installation
// of the organization's GitHub App, a ticket one of its issues. The adapter composes the App's
// client with the code host (`github-client.ts`): one rate budget per installation, and every call
// with a token minted for the board's repo alone, with `issues` at the level it needs and
// `metadata: read` (ADR 0030). The calls no one repo answers (the installation's repos, a user by
// ID) take a token with `metadata: read` alone.
//
// What's GitHub's (research/github-issues.md):
// - keys are `owner/repo#N`, the stable ID is the issue's `id`, and a pull request is never a
//   ticket (the issues API answers PRs too, with `pull_request`);
// - a status is the state, a closed issue's reason, and the board's step labels (`statuses.ts`);
//   a move is one `PATCH`;
// - `since` is strictly after, so a list asks from a second early, and every list pages by `link`;
// - a transferred issue answers `301` at its old address: it has left the board;
// - ostra's links live in its one comment (`links-comment.ts`); the App's route verifies
//   deliveries, so `verifyWebhook` refuses every one;
// - an issue's images are read from its rendered body, on github.com (`issue-images.ts`, Q369).
//
// An issue's text, a token and the App's key never reach a log line or an error.

/** Spec section 6: what GitHub Issues can do. `subIssues` is probed per connection on GHES. */
export const GITHUB_ISSUES_CAPABILITIES = {
  // An App can't be assigned an issue (research §9).
  agentSessions: false,
  agentScopes: [],
  agentSessionLink: false,
  subIssues: true,
  statusGraph: false,
  // Through the App's webhook, which its route verifies (ADR 0076).
  webhooks: true,
  webhookRegistration: false,
  commentEdit: true,
  // GitHub has no upload an App can call (research §12).
  attachments: false,
  transitions: false,
  // Milestone 14 (F-163, ADR 0077 section 7): mentions by a member's linked GitHub login (`mentionFor`).
  mentions: true,
  ticketFields: { acceptanceCriteria: false },
  // Q369 (ADR 0076 section 6): the images of an issue and its comments, from their rendered body's
  // signed URLs on github.com; a non-media file stays a link. `none` on any other API URL (a GHES).
  ticketFiles: "images",
  magicWords: true,
  richText: "markdown",
  jqlFilter: false,
  // Milestone 14 (spec section 6, ADR 0077 sections 3 to 6; `research/github-issues-complete.md`):
  // an issue's type (§3), a board's filter evaluated by ostra (§4), `POST …/assignees` (§5), and
  // `/ostra` in a comment answered with 👀 (§7), each built in milestone 14's tickets 03 to 05.
  // `mentions` turns true with `mentionFor` by a member's linked login (ticket 04).
  ticketTypes: true,
  boardFilter: true,
  assign: true,
  commentCommands: true,
} as const satisfies TrackerCapabilities;

export type GitHubIssuesAdapterOptions = {
  /** The organization's GitHub App, whose installation the connection names. */
  readonly app: CodeHostAppCredentials;
  readonly installationId: string;
  /** The REST API; GitHub Enterprise Server's is `https://<host>/api/v3`. */
  readonly apiUrl?: string;
  readonly userAgent?: string;
  /** The App's bot user (`<slug>[bot]`), whose writes are ostra's; `null` when it isn't known. */
  readonly appBotUserId: string | null;
  /** The probe's answer (`probeSubIssues`): `false` on a GHES without sub-issues. Default `true`. */
  readonly subIssues?: boolean;
  /**
   * Where an issue's images live (F-154/c6, Q369): github.com's on github.com's API. On any other
   * API URL (a GHES, where no run has shown them) `null`, and `ticketFiles` is `none`. A test
   * names its fake's.
   */
  readonly fileHosts?: IssueImageHosts | null;
};

/** What a 403 names when the App's token lacks the organization's Projects permission (`isProjectsAccessLost`). */
export const PROJECTS_PERMISSION_MISSING = "GitHub refused the App: it lacks the organization's Projects permission";

/** F-154/c11: whether an error says the installation doesn't grant `organization_projects` at the level a Project call needs. */
export const isProjectsAccessLost = (error: AdapterError): boolean => error.code === "forbidden" && error.message.endsWith(PROJECTS_PERMISSION_MISSING);

/** What a 403 names when the App's token lacks the Issues permission (`isIssuesAccessLost`). */
export const ISSUES_PERMISSION_MISSING = "GitHub refused the App: it lacks the Issues permission on the repo";

/** F-154: whether an error says the installation no longer grants the Issues permission ostra needs. */
export const isIssuesAccessLost = (error: AdapterError): boolean => error.code === "forbidden" && error.message.endsWith(ISSUES_PERMISSION_MISSING);

/** What an error names when GitHub's issue statuses aren't available on the repo (F-158/c5, `isStatusesUnavailable`). */
export const STATUSES_UNAVAILABLE = "statuses-unavailable: GitHub issue statuses aren't available on this repo";

/** F-158/c5: whether a status read or move failed because GitHub's issue statuses aren't available on the repo. */
export const isStatusesUnavailable = (error: AdapterError): boolean => error.code === "conflict" && error.message.endsWith(STATUSES_UNAVAILABLE);

const DEFAULT_API_URL = "https://api.github.com";
const DEFAULT_USER_AGENT = "ostra-github-issues/0.0.0";
/** A list is read at most this many pages in one call. */
const MAX_PAGES = 20;
/** A lookup by stable ID that missed the cache reads at most this many pages of the repo's issues. */
const MAX_SEARCH_PAGES = 10;
/** The color of a step label ostra makes: the panel's graphite. */
const STEP_LABEL_COLOR = "4b5563";
const GITHUB_ID = /^[1-9]\d{0,19}$/;
/** An issue or comment with its markdown and its rendered body (`body_html`). */
const FULL_MEDIA = "application/vnd.github.full+json";
/** An issue or comment with its rendered body alone. */
const HTML_MEDIA = "application/vnd.github.html+json";
/** At most this many images' places are kept; the oldest goes first. */
const MAX_IMAGE_PLACES = 2000;
/** How long an image's download may take. */
const IMAGE_TIMEOUT_MS = 30_000;
/** How long a repo's planning statuses stay cached for status moves (one poll period). */
const PLANNING_STATUS_CACHE_MS = 60_000;

/** A repo of the installation: a board. */
type RepoInfo = {
  readonly id: string;
  readonly fullName: RepoFullName;
  readonly visibility: TrackerBoardVisibility;
  readonly hasIssues: boolean;
  /** Milestone 13 (F-154/c11): whose repo it is; `null` when GitHub didn't say. */
  readonly ownerKind: "organization" | "user" | null;
};

/** A Project call's organization, its board's repo, and a client with a token holding `organization_projects` alone. */
type OrgCall = { readonly octokit: Octokit; readonly org: string; readonly repo: RepoInfo };

/** A call's repo, and a client with a token for it alone. */
type RepoCall = { readonly octokit: Octokit; readonly repo: RepoInfo; readonly owner: string; readonly name: string };

/** How an issue or comment is read: as JSON, with its rendered body too, or with that alone. */
type IssueMedia = "json" | "full" | "html";

const mediaHeaders = (media: IssueMedia): { readonly headers?: { readonly accept: string } } =>
  media === "full" ? { headers: { accept: FULL_MEDIA } } : media === "html" ? { headers: { accept: HTML_MEDIA } } : {};

/** Where an image was shown, when the adapter last read it: the issue's description, or a comment of it. */
type ImagePlace = { readonly repoId: string; readonly issueNumber: number; readonly commentId: number | null };

/** An issue read by its number: there, moved away by a transfer, or none (missing, or a pull request). */
type IssueRead = { readonly kind: "issue"; readonly issue: GitHubIssue } | { readonly kind: "moved" } | { readonly kind: "none" };

type ParentRef = { readonly externalId: ExternalTicketId | null; readonly key: TicketKey | null };

const NO_PARENT: ParentRef = { externalId: null, key: null };

/** The page a `link` header's `next` names, or `null` on the last page. */
/** The `after` cursor of a `link` header's next page, as the Projects routes page; `null` on the last. */
const nextCursorOf = (link: unknown): string | null => {
  if (typeof link !== "string") {
    return null;
  }
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] !== undefined && URL.canParse(match[1])) {
      const after = new URL(match[1]).searchParams.get("after");
      return after === null || after === "" ? null : after;
    }
  }
  return null;
};

const nextPageOf = (link: unknown): number | null => {
  if (typeof link !== "string") {
    return null;
  }
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] !== undefined && URL.canParse(match[1])) {
      const page = Number(new URL(match[1]).searchParams.get("page"));
      return Number.isInteger(page) && page > 0 ? page : null;
    }
  }
  return null;
};

const labelNames = (issue: { readonly labels: readonly (string | { readonly name: string })[] }): readonly string[] =>
  issue.labels.map((label) => (typeof label === "string" ? label : label.name));

/** `owner/repo` of an issue's `repository_url`, or the board's. */
const repoOfIssue = (issue: { readonly repository_url?: string | undefined }, fallback: string): string => {
  const match = issue.repository_url === undefined ? null : /\/repos\/([^/]+\/[^/]+)$/.exec(issue.repository_url);
  return match?.[1] ?? fallback;
};

/** `owner/repo` and the number of an issue's API URL (`…/repos/{o}/{r}/issues/{N}`). */
const issueUrlParts = (url: string): { readonly fullName: string; readonly number: number } | null => {
  const match = /\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url);
  return match?.[1] === undefined || match[2] === undefined ? null : { fullName: match[1], number: Number(match[2]) };
};

const keyOf = (fullName: string, number: number): TicketKey => ticketKeySchema.parse(`${fullName}#${String(number)}`);

/** GitHub's `since`, a second before `updatedSince` (strictly after, research §4), in whole seconds. */
const sinceParam = (updatedSince: number | undefined): string | null => {
  if (updatedSince === undefined || updatedSince <= 1000) {
    return null;
  }
  return new Date(Math.floor((updatedSince - 1000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
};

const isPullRequest = (issue: { readonly pull_request?: unknown }): boolean => issue.pull_request !== undefined && issue.pull_request !== null;

const parseFieldType = (raw: string | undefined): TicketFieldType | null => {
  switch (raw ?? "") {
    case "text":
      return "text";
    case "date":
      return "date";
    case "single_select":
      return "single_select";
    case "multi_select":
      return "multi_select";
    case "number":
      return "number";
    default:
      return null;
  }
};

const parseIssueField = (entry: GitHubIssueFieldValue, isPublic: boolean): TicketField | null => {
  const name = entry.issue_field_name;
  const type = parseFieldType(entry.data_type);
  if (name === undefined || name === "" || type === null) {
    return null;
  }
  const hidden =
    isPublic &&
    entry.visibility === "restricted" &&
    (entry.value === undefined || entry.value === null) &&
    (entry.single_select_option === undefined || entry.single_select_option === null) &&
    (entry.multi_select_options === undefined || entry.multi_select_options === null || entry.multi_select_options.length === 0);
  const visibility = hidden ? { visible: false } : {};
  switch (type) {
    case "text":
      return { name, type: "text", value: typeof entry.value === "string" ? entry.value : null, ...visibility };
    case "date":
      return { name, type: "date", value: typeof entry.value === "string" ? entry.value : null, ...visibility };
    case "number": {
      const num =
        typeof entry.value === "number"
          ? entry.value
          : typeof entry.value === "string" && entry.value !== "" && Number.isFinite(Number(entry.value))
            ? Number(entry.value)
            : null;
      return { name, type: "number", value: num, ...visibility };
    }
    case "single_select": {
      const value = entry.single_select_option?.name ?? (typeof entry.value === "string" ? entry.value : null);
      return { name, type: "single_select", value, ...visibility };
    }
    case "multi_select": {
      const value =
        entry.multi_select_options !== undefined && entry.multi_select_options !== null
          ? entry.multi_select_options.map((option) => option.name)
          : Array.isArray(entry.value)
            ? entry.value
            : null;
      return { name, type: "multi_select", value, ...visibility };
    }
    default:
      return type satisfies never;
  }
};

const priorityOf = (fields: readonly TicketField[], priorityField: BoardRef["priorityField"]): number | null => {
  if (priorityField === undefined) {
    return null;
  }
  const field = fields.find((candidate) => candidate.name.toLowerCase() === priorityField.name.toLowerCase());
  if (field?.type !== "single_select" || field.value === null || field.visible === false) {
    return null;
  }
  const exact = priorityField.options[field.value];
  if (exact !== undefined) {
    return exact;
  }
  const lower = field.value.toLowerCase();
  const matched = Object.entries(priorityField.options).find(([option]) => option.toLowerCase() === lower);
  return matched?.[1] ?? null;
};

const assigneesOf = (issue: GitHubIssue): readonly TicketPerson[] => {
  const raw =
    issue.assignees !== undefined && issue.assignees !== null && issue.assignees.length > 0
      ? issue.assignees
      : issue.assignee !== undefined && issue.assignee !== null
        ? [issue.assignee]
        : [];
  return raw.slice(0, 10).map((person) => ({ id: String(person.id), name: person.login }));
};

const definitionsFromSeen = (seen: readonly TicketField[]): readonly TrackerFieldDefinition[] => {
  const byKey = new Map<string, { readonly name: string; readonly type: TicketFieldType; readonly options: string[] }>();
  for (const field of seen) {
    const key = field.name.toLowerCase();
    let held = byKey.get(key);
    if (held === undefined) {
      held = { name: field.name, type: field.type, options: [] };
      byKey.set(key, held);
    }
    if (field.visible === false || field.value === null) {
      continue;
    }
    if (field.type === "single_select") {
      if (!held.options.some((option) => option.toLowerCase() === field.value?.toLowerCase())) {
        held.options.push(field.value);
      }
    } else if (field.type === "multi_select") {
      for (const option of field.value) {
        if (!held.options.some((existing) => existing.toLowerCase() === option.toLowerCase())) {
          held.options.push(option);
        }
      }
    }
  }
  return [...byKey.values()];
};

const rawTextOf = (value: unknown): string | null => {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object" && value !== null && "raw" in value && typeof value.raw === "string") {
    return value.raw;
  }
  return null;
};

/**
 * Milestone 14 (F-165, ADR 0077 section 8): loosely reads a Project item's field value:
 * single-select option name, iteration title, number, date, text, or any unknown shape as text.
 * Never fails the poll on an unexpected vendor shape.
 */
const parseProjectFieldValue = (raw: unknown): string | number | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "string") {
    return raw;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "boolean") {
    return String(raw);
  }
  if (Array.isArray(raw)) {
    const parts = raw.map(parseProjectFieldValue).filter((part): part is string | number => part !== null);
    return parts.length === 0 ? null : parts.map(String).join(", ");
  }
  if (typeof raw === "object") {
    if ("name" in raw) {
      const name = rawTextOf(raw.name);
      if (name !== null) {
        return name;
      }
    }
    if ("title" in raw) {
      const title = rawTextOf(raw.title);
      if (title !== null) {
        return title;
      }
    }
    if ("raw" in raw && typeof raw.raw === "string") {
      return raw.raw;
    }
    if ("text" in raw && typeof raw.text === "string") {
      return raw.text;
    }
    if ("date" in raw && typeof raw.date === "string") {
      return raw.date;
    }
    if ("number" in raw && typeof raw.number === "number" && Number.isFinite(raw.number)) {
      return raw.number;
    }
    try {
      return JSON.stringify(raw);
    } catch {
      return null;
    }
  }
  return null;
};

const fieldValueMatches = (written: TicketFieldWrite, read: TicketField | undefined): boolean => {
  if (written.value === null) {
    return read === undefined || (read.visible !== false && read.value === null);
  }
  if (read?.visible === false || read?.type !== written.type) {
    return false;
  }
  switch (written.type) {
    case "text":
    case "date":
      return read.type === written.type && read.value === written.value;
    case "number":
      return read.type === "number" && read.value === written.value;
    case "single_select":
      return read.type === "single_select" && read.value !== null && read.value.toLowerCase() === written.value.toLowerCase();
    case "multi_select": {
      if (read.type !== "multi_select" || read.value === null) {
        return false;
      }
      const expected = [...written.value].map((item) => item.toLowerCase()).sort();
      const actual = [...read.value].map((item) => item.toLowerCase()).sort();
      return expected.length === actual.length && expected.every((item, index) => item === actual[index]);
    }
    default:
      return written satisfies never;
  }
};

export class GitHubIssuesAdapter extends TrackerAdapter {
  readonly name = "github-issues";
  readonly capabilities: TrackerCapabilities;

  readonly #app: CodeHostAppCredentials;
  readonly #installationId: string;
  readonly #appBotUserId: string | null;
  readonly #userAgent: string;
  readonly #imageHosts: IssueImageHosts | null;
  readonly #client: GitHubAppClient;
  readonly #budgetKey: string;
  /** The installation's repos by ID, as last listed: re-read on a miss and after a not-found. */
  #repos = new Map<string, RepoInfo>();
  /** Where each issue was last seen, by its stable ID. */
  readonly #issuesAt = new Map<string, { readonly repoId: string; readonly number: number }>();
  /** Each issue's stable ID, by its key in lower case. */
  readonly #idsByKey = new Map<string, ExternalTicketId>();
  /** ostra's links comment on each issue, by the issue's stable ID. */
  readonly #linkComments = new Map<string, number>();
  /** Where each image was last shown, by its upload's ID: `downloadFile` reads it again there. */
  readonly #imagesAt = new Map<string, ImagePlace>();
  /** Milestone 14 (F-158): each repo's planning statuses as last read, by repo ID, cached for a poll period. */
  readonly #planningStatuses = new Map<string, { readonly statuses: readonly GitHubPlanningStatus[]; readonly fetchedAt: number }>();
  /** Milestone 14 (F-159): an organization's issue field definitions as last read, by org login (lower case). */
  readonly #orgFields = new Map<string, readonly GitHubOrgIssueField[]>();
  /** Milestone 14 (F-159): known field IDs per owner (lower case), learned from issues and org definitions. */
  readonly #fieldIdsByOwner = new Map<string, Map<string, number>>();
  /** Milestone 14 (F-159/c5): turned off for this connection when `PUT …/issue-field-values` answers 404 (GHES). */
  #fieldWritesSupported = true;

  constructor(options: GitHubIssuesAdapterOptions, context?: AdapterContext) {
    super(context);
    this.#app = options.app;
    this.#installationId = options.installationId;
    this.#appBotUserId = options.appBotUserId;
    const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
    this.#userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.#imageHosts = options.fileHosts === undefined ? (apiUrl === DEFAULT_API_URL ? GITHUB_COM_IMAGE_HOSTS : null) : options.fileHosts;
    this.capabilities = { ...GITHUB_ISSUES_CAPABILITIES, subIssues: options.subIssues ?? true, ticketFiles: this.#imageHosts === null ? "none" : "images" };
    this.#client = createGitHubAppClient({
      apiUrl,
      userAgent: this.#userAgent,
      plumbing: () => this.plumbing,
    });
    this.#budgetKey = installationBudgetKey(options.app.appId, options.installationId);
  }

  // ---------- the plumbing: repos, tokens and errors ----------

  /** A 403 for a locked issue is `invalid-input`; one for a missing permission names the Issues permission. */
  #mapError(operation: string): (error: unknown, mapped: Err<AdapterError>) => Err<AdapterError> {
    return (error, mapped) => {
      if (isLockedIssueError(error)) {
        return adapterError("invalid-input", `${operation} failed: the issue is locked`);
      }
      return isMissingPermission(error) ? adapterError("forbidden", `${operation} failed: ${ISSUES_PERMISSION_MISSING}`) : mapped;
    };
  }

  async #loadRepos(): Promise<AdapterResult<readonly RepoInfo[]>> {
    return this.#client.guarded(
      "listing the installation's repos",
      this.#budgetKey,
      async () => {
        const octokit = await this.#client.asInstallationWith(this.#app, this.#installationId, { metadata: "read" });
        const repos: RepoInfo[] = [];
        for (let page = 1; page <= MAX_PAGES; page += 1) {
          const response = await octokit.request("GET /installation/repositories", { per_page: 100, page });
          const parsed = parseVendor(installationReposSchema, response.data, "GitHub's installation repos");
          if (!parsed.ok) {
            return parsed;
          }
          for (const repo of parsed.value.repositories) {
            const fullName = repoFullNameSchema.safeParse(repo.full_name);
            if (!fullName.success) {
              continue;
            }
            const visibility = repo.visibility === "public" || repo.visibility === "private" || repo.visibility === "internal" ? repo.visibility : repo.private ? "private" : "public";
            const ownerKind = repo.owner?.type === "Organization" ? "organization" : repo.owner?.type === "User" ? "user" : null;
            repos.push({ id: String(repo.id), fullName: fullName.data, visibility, hasIssues: repo.has_issues ?? true, ownerKind });
          }
          if (nextPageOf(response.headers.link) === null) {
            break;
          }
        }
        this.#repos = new Map(repos.map((repo) => [repo.id, repo]));
        return ok(repos);
      },
      { rateLimits: "return", mapError: this.#mapError("listing the installation's repos") },
    );
  }

  /** The board's repo: from the cached list, re-read on a miss. Another installation's is `not-found`. */
  async #repoOf(board: BoardRef): Promise<AdapterResult<RepoInfo>> {
    if (!GITHUB_ID.test(board.externalId)) {
      return adapterError("not-found", "the board isn't a GitHub repo");
    }
    const held = this.#repos.get(board.externalId);
    if (held !== undefined) {
      return ok(held);
    }
    const loaded = await this.#loadRepos();
    if (!loaded.ok) {
      return loaded;
    }
    const found = this.#repos.get(board.externalId);
    return found === undefined ? adapterError("not-found", "the board's repo isn't one the installation reaches") : ok(found);
  }

  /** Runs `call` on the board's repo with a token narrowed to that repo and the requested permissions. */
  async #onRepoWith<T>(
    board: BoardRef,
    operation: string,
    permissions: GitHubTokenPermissions,
    write: boolean,
    call: (on: RepoCall) => Promise<AdapterResult<T>>,
  ): Promise<AdapterResult<T>> {
    const repo = await this.#repoOf(board);
    if (!repo.ok) {
      return repo;
    }
    const result = await this.#client.guarded(
      operation,
      this.#budgetKey,
      async () => {
        const octokit = await this.#client.asRepo(
          { app: this.#app, installationId: this.#installationId, repo: repo.value.fullName },
          permissions,
        );
        return call({ octokit, repo: repo.value, ...splitRepo(repo.value.fullName) });
      },
      { rateLimits: "return", write, mapError: this.#mapError(operation) },
    );
    if (!result.ok && result.error.code === "not-found") {
      this.#repos.delete(repo.value.id);
    }
    return result;
  }

  /**
   * Runs `call` on the board's repo with a token for it alone, `issues` at `level`. Rate limits are
   * answered, never slept through, and a write is never tried twice. A not-found forgets the repo,
   * so a rename or a removal is re-read next time.
   */
  async #onRepo<T>(board: BoardRef, operation: string, level: "read" | "write", call: (on: RepoCall) => Promise<AdapterResult<T>>): Promise<AdapterResult<T>> {
    return this.#onRepoWith(board, operation, { issues: level, metadata: "read" }, level === "write", call);
  }

  /**
   * Milestone 13 (F-154/c11, ADR 0076 section 3): runs `call` on the board's organization with a
   * token holding `organization_projects` at `level` alone: the only calls that ask for it. A
   * personal account's board is `unsupported` before any request (no App token reaches its
   * projects, research §11); a 403 for the permission is forbidden naming it.
   */
  async #onOrg<T>(
    board: BoardRef,
    operation: string,
    level: "read" | "write",
    call: (on: OrgCall) => Promise<AdapterResult<T>>,
    options: { readonly notFound?: "unsupported" } = {},
  ): Promise<AdapterResult<T>> {
    const repo = await this.#repoOf(board);
    if (!repo.ok) {
      return repo;
    }
    if (repo.value.ownerKind === "user") {
      return adapterError("unsupported", "a personal account's projects are out of a GitHub App's reach");
    }
    const { owner } = splitRepo(repo.value.fullName);
    return this.#client.guarded(
      operation,
      this.#budgetKey,
      async () => {
        const octokit = await this.#client.asInstallationWith(this.#app, this.#installationId, { organization_projects: level });
        return call({ octokit, org: owner, repo: repo.value });
      },
      {
        rateLimits: "return",
        write: level === "write",
        mapError: (error, mapped) => {
          if (isMissingPermission(error)) {
            return adapterError("forbidden", `${operation} failed: ${PROJECTS_PERMISSION_MISSING}`);
          }
          // A GHES before 3.20 has no Projects REST API: its routes answer 404.
          return options.notFound === "unsupported" && statusOf(error) === 404 ? adapterError("unsupported", "the server has no Projects REST API") : mapped;
        },
      },
    );
  }

  // ---------- issues ----------

  #rememberFieldId(owner: string, name: string, id: number): void {
    const key = owner.toLowerCase();
    let held = this.#fieldIdsByOwner.get(key);
    if (held === undefined) {
      held = new Map<string, number>();
      this.#fieldIdsByOwner.set(key, held);
    }
    held.set(name.toLowerCase(), id);
  }

  #remember(issue: GitHubIssue, repo: RepoInfo): void {
    const fullName = repoOfIssue(issue, repo.fullName);
    if (fullName.toLowerCase() === repo.fullName.toLowerCase()) {
      this.#issuesAt.set(String(issue.id), { repoId: repo.id, number: issue.number });
    }
    this.#idsByKey.set(`${fullName}#${String(issue.number)}`.toLowerCase(), externalTicketIdSchema.parse(String(issue.id)));
    const owner = splitRepo(fullName).owner;
    for (const entry of issue.issue_field_values ?? []) {
      if (entry.issue_field_id !== undefined && entry.issue_field_name !== undefined && entry.issue_field_name !== "") {
        this.#rememberFieldId(owner, entry.issue_field_name, entry.issue_field_id);
      }
    }
  }

  /** An issue of the call's repo by its number, read without following a transfer's redirect. */
  async #readIssue(on: RepoCall, number: number, media: IssueMedia = "json"): Promise<AdapterResult<IssueRead>> {
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", {
        owner: on.owner,
        repo: on.name,
        issue_number: number,
        request: { redirect: "manual" },
        ...mediaHeaders(media),
      });
      // "301 Moved Permanently if the issue was transferred to another repository": it has left the board.
      const status: number = response.status;
      if (status === 301) {
        return ok({ kind: "moved" });
      }
      const parsed = parseVendor(issueSchema, response.data, "GitHub's issue");
      if (!parsed.ok) {
        return parsed;
      }
      this.#remember(parsed.value, on.repo);
      return ok(isPullRequest(parsed.value) ? { kind: "none" } : { kind: "issue", issue: parsed.value });
    } catch (error) {
      // 410: the repo's issues are turned off.
      if (statusOf(error) === 404 || statusOf(error) === 410) {
        return ok({ kind: "none" });
      }
      throw error;
    }
  }

  /** Whether an issue is the board's: it carries the board's label filter, when it has one. */
  #onBoard(issue: GitHubIssue, board: BoardRef): boolean {
    const filter = board.labelFilter;
    return filter === undefined || labelNames(issue).some((label) => sameLabel(label, filter));
  }

  /**
   * The board's issue a ref names: by key, this repo's `owner/repo#N`; by stable ID, where it was
   * last seen, else found in the repo's list. A key of another repo, a pull request, an issue
   * without the label filter or one transferred away is `not-found`. `media` asks for the
   * rendered body too.
   */
  async #find(on: RepoCall, board: BoardRef, ref: TicketRef, media: IssueMedia = "json"): Promise<AdapterResult<GitHubIssue>> {
    const missing = adapterError("not-found", "the board has no such issue");
    if ("key" in ref) {
      const match = /^([^#\s]+\/[^#\s]+)#([1-9]\d{0,9})$/.exec(ref.key);
      if (match?.[1] === undefined || match[2] === undefined || match[1].toLowerCase() !== on.repo.fullName.toLowerCase()) {
        return missing;
      }
      const read = await this.#readIssue(on, Number(match[2]), media);
      if (!read.ok) {
        return read;
      }
      return read.value.kind === "issue" && this.#onBoard(read.value.issue, board) ? ok(read.value.issue) : missing;
    }
    const id = ref.externalId;
    if (!GITHUB_ID.test(id)) {
      return missing;
    }
    const at = this.#issuesAt.get(id);
    if (at?.repoId === on.repo.id) {
      const read = await this.#readIssue(on, at.number, media);
      if (!read.ok) {
        return read;
      }
      if (read.value.kind === "moved") {
        // A transfer leaves the board (ADR 0076).
        this.#issuesAt.delete(id);
        return missing;
      }
      if (read.value.kind === "issue" && String(read.value.issue.id) === id) {
        return this.#onBoard(read.value.issue, board) ? ok(read.value.issue) : missing;
      }
    }
    // Not where it was, or never seen: the repo's issues, most recently changed first.
    for (let page = 1; page <= MAX_SEARCH_PAGES; page += 1) {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues", {
        owner: on.owner,
        repo: on.name,
        state: "all",
        sort: "updated",
        direction: "desc",
        per_page: 100,
        page,
        ...mediaHeaders(media),
      });
      const parsed = parseVendor(issueListSchema, response.data, "GitHub's issues");
      if (!parsed.ok) {
        return parsed;
      }
      for (const issue of parsed.value) {
        if (isPullRequest(issue)) {
          continue;
        }
        this.#remember(issue, on.repo);
        if (String(issue.id) === id) {
          return this.#onBoard(issue, board) ? ok(issue) : missing;
        }
      }
      if (nextPageOf(response.headers.link) === null) {
        break;
      }
    }
    return missing;
  }

  /** The parent an issue's `parent_issue_url` names, without a call: its key, and its ID when it was seen. */
  #parentFromUrl(issue: GitHubIssue): ParentRef {
    const url = issue.parent_issue_url;
    const parts = url === undefined || url === null ? null : issueUrlParts(url);
    if (parts === null) {
      return NO_PARENT;
    }
    const key = keyOf(parts.fullName, parts.number);
    return { externalId: this.#idsByKey.get(key.toLowerCase()) ?? null, key };
  }

  /** The parent an issue's `parent_issue_url` names: its key from the URL, its ID from the cache or `…/parent`. */
  async #parentOf(on: RepoCall, issue: GitHubIssue): Promise<ParentRef> {
    const known = this.#parentFromUrl(issue);
    if (known.key === null || known.externalId !== null || !this.capabilities.subIssues) {
      return known;
    }
    const key = known.key;
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/parent", { owner: on.owner, repo: on.name, issue_number: issue.number });
      const parsed = parseVendor(issueSchema, response.data, "GitHub's parent issue");
      if (!parsed.ok) {
        return { externalId: null, key };
      }
      this.#remember(parsed.value, on.repo);
      return { externalId: externalTicketIdSchema.parse(String(parsed.value.id)), key: keyOf(repoOfIssue(parsed.value, on.repo.fullName), parsed.value.number) };
    } catch (error) {
      // A parent the repo's token can't read keeps its key alone; a rate limit fails the read.
      if (statusOf(error) === 404 || statusOf(error) === 403) {
        return { externalId: null, key };
      }
      throw error;
    }
  }

  #authorOf(user: { readonly id: number; readonly login: string } | null | undefined, association: string | undefined, repo: RepoInfo): TicketAuthor | null {
    return user === null || user === undefined ? null : { id: String(user.id), name: user.login, outside: isOutside(repo.visibility, association) };
  }

  #statusOfIssue(issue: GitHubIssue, board: BoardRef): TicketStatus {
    if (board.statusSource === "statuses") {
      if (issue.status !== undefined && issue.status !== null) {
        return ticketStatusOfPlanning(issue.status);
      }
      // An issue made before statuses has `status: null`: read by its state and reason alone (ADR 0077 section 1).
      return statusOfTarget(issueTarget({ state: issue.state, stateReason: issue.state_reason ?? null, labels: labelNames(issue) }, []));
    }
    return statusOfTarget(issueTarget({ state: issue.state, stateReason: issue.state_reason ?? null, labels: labelNames(issue) }, board.stepLabels ?? []));
  }

  #fieldsOf(issue: GitHubIssue, repo: RepoInfo): readonly TicketField[] {
    const isPublic = repo.visibility === "public";
    const fields: TicketField[] = [];
    for (const entry of issue.issue_field_values ?? []) {
      const parsed = parseIssueField(entry, isPublic);
      if (parsed !== null) {
        fields.push(parsed);
      }
    }
    if (isPublic) {
      const orgDefs = this.#orgFields.get(splitRepo(repo.fullName).owner.toLowerCase()) ?? [];
      for (const def of orgDefs) {
        if (def.visibility !== "restricted") {
          continue;
        }
        const type = parseFieldType(def.data_type);
        if (type === null || fields.some((field) => field.name.toLowerCase() === def.name.toLowerCase())) {
          continue;
        }
        fields.push({ name: def.name, type, value: null, visible: false });
      }
    }
    return fields;
  }

  #ticketOf(issue: GitHubIssue, repo: RepoInfo, board: BoardRef, parent: ParentRef): Ticket {
    const labels = labelNames(issue);
    const assignees = assigneesOf(issue);
    const fields = this.#fieldsOf(issue, repo);
    return {
      externalId: externalTicketIdSchema.parse(String(issue.id)),
      key: keyOf(repoOfIssue(issue, repo.fullName), issue.number),
      title: issue.title,
      description: issue.body ?? null,
      status: this.#statusOfIssue(issue, board),
      url: issue.html_url,
      priority: priorityOf(fields, board.priorityField),
      parentKey: parent.key,
      parentExternalId: parent.externalId,
      labels,
      assignee: assignees[0] ?? null,
      assignees,
      type: issue.type === undefined || issue.type === null ? null : { id: String(issue.type.id), name: issue.type.name },
      fields,
      trackerProject: issue.milestone === undefined || issue.milestone === null ? null : { id: String(issue.milestone.id), name: issue.milestone.title },
      updatedAt: Date.parse(issue.updated_at),
      author: this.#authorOf(issue.user, issue.author_association, repo),
    };
  }

  #summaryOf(issue: GitHubIssue, repo: RepoInfo, board: BoardRef): TicketSummary {
    return {
      externalId: externalTicketIdSchema.parse(String(issue.id)),
      key: keyOf(repoOfIssue(issue, repo.fullName), issue.number),
      title: issue.title,
      url: issue.html_url,
      status: this.#statusOfIssue(issue, board),
    };
  }

  /** Whether ostra wrote a comment: its author is the App's bot, or it was made through the App. A marker alone never makes it so. */
  #isOstras(comment: GitHubIssueComment): boolean {
    return (this.#appBotUserId !== null && comment.user !== null && comment.user !== undefined && String(comment.user.id) === this.#appBotUserId) || String(comment.performed_via_github_app?.id) === this.#app.appId;
  }

  async #comments(on: RepoCall, number: number, media: IssueMedia = "json"): Promise<AdapterResult<readonly GitHubIssueComment[]>> {
    const comments: GitHubIssueComment[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        owner: on.owner,
        repo: on.name,
        issue_number: number,
        per_page: 100,
        page,
        ...mediaHeaders(media),
      });
      const parsed = parseVendor(issueCommentListSchema, response.data, "GitHub's issue comments");
      if (!parsed.ok) {
        return parsed;
      }
      comments.push(...parsed.value);
      if (nextPageOf(response.headers.link) === null) {
        break;
      }
    }
    return ok(comments);
  }

  /** A list of related issues using `octokit`; a route the server doesn't have (a GHES without sub-issues or dependencies) is none. */
  async #related(on: RepoCall, octokit: Octokit, route: string, number: number): Promise<AdapterResult<readonly GitHubIssue[]>> {
    const issues: GitHubIssue[] = [];
    try {
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const response = await octokit.request(`GET /repos/{owner}/{repo}/issues/{issue_number}/${route}`, { owner: on.owner, repo: on.name, issue_number: number, per_page: 100, page });
        const parsed = parseVendor(issueListSchema, response.data, "GitHub's related issues");
        if (!parsed.ok) {
          return parsed;
        }
        issues.push(...parsed.value.filter((issue) => !isPullRequest(issue)));
        if (nextPageOf(response.headers.link) === null) {
          break;
        }
      }
    } catch (error) {
      if (statusOf(error) === 404) {
        return ok(issues);
      }
      throw error;
    }
    for (const issue of issues) {
      this.#remember(issue, on.repo);
    }
    return ok(issues);
  }

  /**
   * Milestone 14 (F-158): reads `GET /repos/{o}/{r}/planning-statuses` (Issues read). A 200 caches
   * and returns the list; a 404 clears the cache and answers `null` (statuses unavailable).
   */
  async #fetchPlanningStatuses(on: RepoCall): Promise<AdapterResult<readonly GitHubPlanningStatus[] | null>> {
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/planning-statuses", { owner: on.owner, repo: on.name });
      const parsed = parseVendor(planningStatusListSchema, response.data, "GitHub's planning statuses");
      if (!parsed.ok) {
        return parsed;
      }
      this.#planningStatuses.set(on.repo.id, { statuses: parsed.value, fetchedAt: this.plumbing.clock.now() });
      return ok(parsed.value);
    } catch (error) {
      if (statusOf(error) === 404) {
        this.#planningStatuses.delete(on.repo.id);
        return ok(null);
      }
      throw error;
    }
  }

  /** Resolves a planning status's current name by its ID, from the poll-period cache or freshly fetched. */
  async #resolvePlanningStatus(
    on: RepoCall,
    statusId: number,
    forceFresh: boolean,
  ): Promise<AdapterResult<{ readonly status: GitHubPlanningStatus; readonly fromCache: boolean }>> {
    if (!forceFresh) {
      const cached = this.#planningStatuses.get(on.repo.id);
      if (cached !== undefined && this.plumbing.clock.now() - cached.fetchedAt < PLANNING_STATUS_CACHE_MS) {
        const hit = cached.statuses.find((status) => status.id === statusId);
        if (hit !== undefined) {
          return ok({ status: hit, fromCache: true });
        }
      }
    }
    const fetched = await this.#fetchPlanningStatuses(on);
    if (!fetched.ok) {
      return fetched;
    }
    if (fetched.value === null) {
      return adapterError("conflict", `moving an issue failed: ${STATUSES_UNAVAILABLE}`);
    }
    const found = fetched.value.find((status) => status.id === statusId);
    if (found === undefined) {
      return adapterError("conflict", "the repo has no such GitHub issue status");
    }
    return ok({ status: found, fromCache: false });
  }

  /**
   * Milestone 14 (F-158): one `PATCH { status }` by name, read back by `status.id`. A 404 from the
   * probe or a 422 naming `status` answers `statuses-unavailable`; a dropped status is `conflict`.
   */
  async #writePlanningStatus(on: RepoCall, issue: GitHubIssue, statusId: number): Promise<AdapterResult<TicketStatus>> {
    const resolved = await this.#resolvePlanningStatus(on, statusId, false);
    if (!resolved.ok) {
      return resolved;
    }
    const patch = (name: string) =>
      on.octokit.request("PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
        owner: on.owner,
        repo: on.name,
        issue_number: issue.number,
        status: name,
      });
    let response;
    try {
      response = await patch(resolved.value.status.name);
    } catch (error) {
      if (!isStatusFieldValidationError(error)) {
        throw error;
      }
      if (!resolved.value.fromCache) {
        this.#planningStatuses.delete(on.repo.id);
        return adapterError("conflict", `moving an issue failed: ${STATUSES_UNAVAILABLE}`);
      }
      // Cached name may be stale after a rename on GitHub: re-probe once; if unchanged or 404, statuses are unavailable.
      const fresh = await this.#resolvePlanningStatus(on, statusId, true);
      if (!fresh.ok) {
        return fresh;
      }
      if (fresh.value.status.name === resolved.value.status.name) {
        this.#planningStatuses.delete(on.repo.id);
        return adapterError("conflict", `moving an issue failed: ${STATUSES_UNAVAILABLE}`);
      }
      try {
        response = await patch(fresh.value.status.name);
      } catch (retryError) {
        if (isStatusFieldValidationError(retryError)) {
          this.#planningStatuses.delete(on.repo.id);
          return adapterError("conflict", `moving an issue failed: ${STATUSES_UNAVAILABLE}`);
        }
        throw retryError;
      }
    }
    const parsed = parseVendor(issueSchema, response.data, "GitHub's issue");
    if (!parsed.ok) {
      return parsed;
    }
    this.#remember(parsed.value, on.repo);
    const nextStatus = parsed.value.status;
    if (nextStatus?.id !== statusId) {
      return adapterError("conflict", "GitHub didn't keep the issue's status");
    }
    return ok(ticketStatusOfPlanning(nextStatus));
  }

  /** Checks whether a repo label is archived, only on the error path when GitHub didn't apply it. */
  async #isLabelArchived(on: RepoCall, labelName: string): Promise<boolean> {
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/labels/{name}", { owner: on.owner, repo: on.name, name: labelName });
      const parsed = repoLabelSchema.safeParse(response.data);
      return parsed.success && parsed.data.archived === true;
    } catch {
      return false;
    }
  }

  /** The one write that puts an issue at a status, and the status: `conflict` when GitHub didn't keep it (research §1). */
  async #writeStatus(on: RepoCall, issue: GitHubIssue, target: IssueStatusTarget, stepLabels: readonly string[]): Promise<AdapterResult<TicketStatus>> {
    const write = moveWrite({ state: issue.state, labels: labelNames(issue) }, target, stepLabels);
    let response;
    try {
      response = await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
        owner: on.owner,
        repo: on.name,
        issue_number: issue.number,
        state: write.state,
        ...(write.state_reason === undefined ? {} : { state_reason: write.state_reason }),
        labels: [...write.labels],
      });
    } catch (error) {
      if (target.kind === "label" && isArchivedLabelError(error)) {
        return adapterError("conflict", `moving an issue failed: step label "${target.label}" is archived`);
      }
      throw error;
    }
    const parsed = parseVendor(issueSchema, response.data, "GitHub's issue");
    if (!parsed.ok) {
      return parsed;
    }
    this.#remember(parsed.value, on.repo);
    if (parsed.value.state !== write.state) {
      return adapterError("conflict", "GitHub didn't keep the issue's state");
    }
    if (target.kind === "label" && !labelNames(parsed.value).some((label) => sameLabel(label, target.label))) {
      if (await this.#isLabelArchived(on, target.label)) {
        return adapterError("conflict", `moving an issue failed: step label "${target.label}" is archived`);
      }
      // A writer without push access has its labels dropped, silently (research §1).
      return adapterError("conflict", "GitHub didn't keep the label: the App may lack push access to the repo");
    }
    return ok(statusOfTarget(target));
  }

  // ---------- the tracker's operations ----------

  async health(): Promise<HealthReport> {
    const repos = await this.#loadRepos();
    return repos.ok ? { status: "ok" } : { status: "down", reason: repos.error.message };
  }

  /** The installation's repos with issues turned on, each a board keyed by the repo's ID. */
  async listBoards(): Promise<AdapterResult<readonly TrackerBoard[]>> {
    const repos = await this.#loadRepos();
    if (!repos.ok) {
      return repos;
    }
    return ok(repos.value.filter((repo) => repo.hasIssues).map((repo) => ({ externalId: repo.id, key: repo.fullName, name: repo.fullName, visibility: repo.visibility })));
  }

  /**
   * Milestone 14 (F-158/c1, ADR 0077 section 1): probes `GET /repos/{o}/{r}/planning-statuses`
   * (Issues read): 200 answers the repo's issue statuses mapped by category; 404 answers none.
   */
  override async probeStatuses(board: BoardRef): Promise<AdapterResult<StatusProbe>> {
    return this.#onRepo(board, "probing a repo's issue statuses", "read", async (on) => {
      const fetched = await this.#fetchPlanningStatuses(on);
      if (!fetched.ok) {
        return fetched;
      }
      return ok(fetched.value === null ? { available: false } : { available: true, statuses: trackerStatusesOfPlanning(fetched.value) });
    });
  }

  /** On a `statuses` board, GitHub's planning statuses by category; otherwise Open, labels, and closed reasons. */
  async listStatuses(board: BoardRef): Promise<AdapterResult<readonly TrackerStatus[]>> {
    if (board.statusSource === "statuses") {
      return this.#onRepo(board, "reading a repo's issue statuses", "read", async (on) => {
        const fetched = await this.#fetchPlanningStatuses(on);
        if (!fetched.ok) {
          return fetched;
        }
        if (fetched.value === null) {
          return adapterError("conflict", `reading a repo's issue statuses failed: ${STATUSES_UNAVAILABLE}`);
        }
        return ok(trackerStatusesOfPlanning(fetched.value));
      });
    }
    return this.#onRepo(board, "reading a repo's labels", "read", async (on) => {
      const names: string[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const response = await on.octokit.request("GET /repos/{owner}/{repo}/labels", { owner: on.owner, repo: on.name, per_page: 100, page });
        const parsed = parseVendor(repoLabelListSchema, response.data, "GitHub's labels");
        if (!parsed.ok) {
          return parsed;
        }
        names.push(...parsed.value.filter((label) => label.archived !== true).map((label) => label.name));
        if (nextPageOf(response.headers.link) === null) {
          break;
        }
      }
      return ok(repoStatuses(names));
    });
  }

  /**
   * Makes the step labels "Create step labels" asks for (ADR 0076 section 3), each once: a label the
   * repo has already, in any case, is kept as it is. Answers each as its `label:` status.
   */
  override async createLabels(board: BoardRef, names: readonly string[]): Promise<AdapterResult<readonly TrackerStatus[]>> {
    const wanted = [...new Map(names.map((name) => [name.trim().toLowerCase(), name.trim()])).values()].filter((name) => name !== "" && name.length <= 50);
    if (wanted.length === 0 || wanted.length !== names.length) {
      return adapterError("invalid-input", "a label is 1 to 50 characters, each named once");
    }
    const held = await this.listStatuses(board);
    if (!held.ok) {
      return held;
    }
    const missing = wanted.filter((name) => !held.value.some((status) => status.vendorType === "label" && sameLabel(status.name, name)));
    if (missing.length > 0) {
      const written = await this.#onRepo(board, "making a repo's labels", "write", async (on) => {
        for (const name of missing) {
          try {
            await on.octokit.request("POST /repos/{owner}/{repo}/labels", { owner: on.owner, repo: on.name, name, color: STEP_LABEL_COLOR });
          } catch (error) {
            // Another writer made it a moment ago: it's there, which is what was asked.
            if (statusOf(error) !== 422) {
              throw error;
            }
          }
        }
        return ok(null);
      });
      if (!written.ok) {
        return written;
      }
    }
    const statuses = missing.length === 0 ? held : await this.listStatuses(board);
    if (!statuses.ok) {
      return statuses;
    }
    const labels = statuses.value.filter((status) => status.vendorType === "label");
    const answered = wanted.flatMap((name) => labels.filter((status) => sameLabel(status.name, name)).slice(0, 1));
    return answered.length === wanted.length ? ok(answered) : adapterError("conflict", "GitHub didn't keep a label ostra made");
  }

  async getTicket(board: BoardRef, ref: TicketKey | TicketRef): Promise<AdapterResult<Ticket>> {
    const asRef: TicketRef = typeof ref === "string" ? { key: ref } : ref;
    return this.#onRepo(board, "reading an issue", "read", async (on) => {
      const found = await this.#find(on, board, asRef);
      if (!found.ok) {
        return found;
      }
      return ok(this.#ticketOf(found.value, on.repo, board, await this.#parentOf(on, found.value)));
    });
  }

  /**
   * A page of the repo's issues changed since `updatedSince` (asked from a second early, as GitHub's
   * `since` is strictly after), oldest change first, with the board's label filter, pull requests
   * skipped; paged by the `link` header's page. The first page of a poll from a cursor also reads
   * the repo's comments from the same time and lists each commented issue the page doesn't hold
   * (whether a comment moves its issue's `updated_at` is unverified, research §4). Each request
   * carries its last `ETag`, and a `304` is a list with nothing in it.
   */
  async listTickets(query: TicketQuery): Promise<AdapterResult<TicketPage>> {
    const { board } = query;
    const page = query.cursor === undefined ? 1 : Number(query.cursor);
    if (!Number.isInteger(page) || page < 1) {
      return adapterError("invalid-input", "the cursor isn't a page of GitHub's list");
    }
    const perPage = Math.min(Math.max(Math.trunc(query.pageSize ?? 100), 1), 100);
    return this.#onRepo(board, "listing a repo's issues", "read", async (on): Promise<AdapterResult<TicketPage>> => {
      const params = new URLSearchParams({ state: "all", sort: "updated", direction: "asc", per_page: String(perPage), page: String(page) });
      const since = sinceParam(query.updatedSince);
      if (since !== null) {
        params.set("since", since);
      }
      const queryLabel =
        board.labelFilter ?? (board.filter?.labels?.mode === "all" ? board.filter.labels.names[0] : undefined);
      if (queryLabel !== undefined) {
        params.set("labels", queryLabel);
      }
      const path = `/repos/${on.owner}/${on.name}/issues?${params.toString()}`;
      const validator = query.validators?.[path];
      const validators: Record<string, string> = {};
      const issues: GitHubIssue[] = [];
      let next: number | null = null;
      try {
        const response = await on.octokit.request(`GET ${path}`, { headers: validator === undefined ? {} : { "if-none-match": validator } });
        const parsed = parseVendor(issueListSchema, response.data, "GitHub's issues");
        if (!parsed.ok) {
          return parsed;
        }
        issues.push(...parsed.value.filter((issue) => !isPullRequest(issue) && this.#onBoard(issue, board)));
        const etag: unknown = response.headers.etag;
        if (typeof etag === "string") {
          validators[path] = etag;
        }
        next = nextPageOf(response.headers.link);
      } catch (error) {
        if (statusOf(error) !== 304 || validator === undefined) {
          throw error;
        }
        // Unchanged: nothing listed, and the same URL keeps its ETag.
        validators[path] = validator;
      }
      if (page === 1 && since !== null) {
        const commented = await this.#commentedIssues(on, since, query.validators, issues);
        if (!commented.ok) {
          return commented;
        }
        Object.assign(validators, commented.value.validators);
        issues.push(...commented.value.issues.filter((issue) => this.#onBoard(issue, board)));
      }
      for (const issue of issues) {
        this.#remember(issue, on.repo);
      }
      const tickets: Ticket[] = [];
      for (const issue of issues) {
        const ticket = this.#ticketOf(issue, on.repo, board, await this.#parentOf(on, issue));
        if (query.statusIds === undefined || query.statusIds.includes(ticket.status.id)) {
          tickets.push(ticket);
        }
      }
      return ok({ tickets, nextCursor: next === null ? null : String(next), ...(Object.keys(validators).length === 0 ? {} : { validators }) });
    });
  }

  /**
   * The issues the repo's comments changed since `since` were made on, other than those `held`, each
   * read by its number (pull requests and transferred issues left out), with each comments page's
   * ETag; a `304` ends the list.
   */
  async #commentedIssues(
    on: RepoCall,
    since: string,
    validators: Readonly<Record<string, string>> | undefined,
    held: readonly GitHubIssue[],
  ): Promise<AdapterResult<{ readonly issues: readonly GitHubIssue[]; readonly validators: Readonly<Record<string, string>> }>> {
    const kept: Record<string, string> = {};
    const numbers = new Set<number>();
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const params = new URLSearchParams({ sort: "updated", direction: "asc", since, per_page: "100", page: String(page) });
      const path = `/repos/${on.owner}/${on.name}/issues/comments?${params.toString()}`;
      const validator = validators?.[path];
      let response;
      try {
        response = await on.octokit.request(`GET ${path}`, { headers: validator === undefined ? {} : { "if-none-match": validator } });
      } catch (error) {
        if (statusOf(error) !== 304 || validator === undefined) {
          throw error;
        }
        kept[path] = validator;
        break;
      }
      const parsed = parseVendor(issueCommentListSchema, response.data, "GitHub's comments");
      if (!parsed.ok) {
        return parsed;
      }
      for (const comment of parsed.value) {
        const parts = issueUrlParts(comment.issue_url ?? "");
        if (parts !== null && parts.fullName.toLowerCase() === on.repo.fullName.toLowerCase()) {
          numbers.add(parts.number);
        }
      }
      const etag: unknown = response.headers.etag;
      if (typeof etag === "string") {
        kept[path] = etag;
      }
      if (nextPageOf(response.headers.link) === null) {
        break;
      }
    }
    const issues: GitHubIssue[] = [];
    for (const number of numbers) {
      if (held.some((issue) => issue.number === number)) {
        continue;
      }
      // A comment on a pull request reads as `none`: the code host's.
      const read = await this.#readIssue(on, number);
      if (!read.ok) {
        return read;
      }
      if (read.value.kind === "issue") {
        issues.push(read.value.issue);
      }
    }
    return ok({ issues, validators: kept });
  }

  async updateStatus(board: BoardRef, key: TicketKey, statusId: string): Promise<AdapterResult<void>> {
    const target = parseStatusId(statusId);
    if (target === null) {
      return adapterError("invalid-input", "the status isn't a GitHub issue's");
    }
    return this.#onRepo(board, "setting an issue's status", "write", async (on) => {
      const found = await this.#find(on, board, { key });
      if (!found.ok) {
        return found;
      }
      if (target.kind === "status") {
        if (found.value.status?.id === target.statusId) {
          return ok(undefined);
        }
        const written = await this.#writePlanningStatus(on, found.value, target.statusId);
        return written.ok ? ok(undefined) : written;
      }
      const stepLabels = stepLabelsOf(board);
      const labels = labelNames(found.value);
      if (statusOfTarget(issueTarget({ state: found.value.state, stateReason: found.value.state_reason ?? null, labels }, stepLabels)).id === statusOfTarget(target).id) {
        return ok(undefined);
      }
      const written = await this.#writeStatus(on, found.value, target, stepLabels);
      return written.ok ? ok(undefined) : written;
    });
  }

  /** One `PATCH` with the status or with state, reason and labels; nothing when the issue is there already. */
  async moveTicket(board: BoardRef, ref: TicketRef, target: MoveTarget, mapping: StatusMapping): Promise<AdapterResult<MoveResult>> {
    const statusId = target === "started" ? mapping.started : target === "in-review" ? mapping.inReview : mapping.done;
    const to = parseStatusId(statusId);
    if (to === null) {
      return adapterError("invalid-input", "the mapping's status isn't a GitHub issue's");
    }
    return this.#onRepo(board, "moving an issue", "write", async (on): Promise<AdapterResult<MoveResult>> => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      if (to.kind === "status") {
        const currentStatus = found.value.status;
        if (currentStatus?.id === to.statusId) {
          return ok({ moved: false, status: ticketStatusOfPlanning(currentStatus), via: [] });
        }
        const written = await this.#writePlanningStatus(on, found.value, to.statusId);
        return written.ok ? ok({ moved: true, status: written.value, via: [] }) : written;
      }
      const stepLabels = stepLabelsOf(board, mapping);
      const now = statusOfTarget(issueTarget({ state: found.value.state, stateReason: found.value.state_reason ?? null, labels: labelNames(found.value) }, stepLabels));
      if (now.id === statusOfTarget(to).id) {
        return ok({ moved: false, status: now, via: [] });
      }
      const written = await this.#writeStatus(on, found.value, to, stepLabels);
      return written.ok ? ok({ moved: true, status: written.value, via: [] }) : written;
    });
  }

  /**
   * ostra's progress comment as its one comment on the issue (ADR 0076: progress coalesced into one
   * comment edited in place): the first is posted with the marker, or takes over the links comment
   * `linkTask` made before it, keeping its links. A later one (a parent's progress on an issue that
   * has its own) is a comment of its own.
   */
  async comment(board: BoardRef, key: TicketKey, markdown: string): Promise<AdapterResult<{ readonly commentId: string }>> {
    return this.#onRepo(board, "commenting on an issue", "write", async (on) => {
      const found = await this.#find(on, board, { key });
      if (!found.ok) {
        return found;
      }
      const issue = found.value;
      const marker = linksMarker(String(issue.id));
      const held = await this.#markerComment(on, issue, marker);
      if (!held.ok) {
        return held;
      }
      const heldBody = held.value?.body ?? "";
      if (held.value !== null && isLinksOnly(heldBody, marker)) {
        await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}", { owner: on.owner, repo: on.name, comment_id: held.value.id, body: progressWithLinks(markdown, heldBody, marker) });
        return ok({ commentId: String(held.value.id) });
      }
      const body = held.value === null ? progressWithLinks(markdown, "", marker) : markdown;
      const response = await on.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", { owner: on.owner, repo: on.name, issue_number: issue.number, body });
      const parsed = parseVendor(issueCommentSchema, response.data, "GitHub's comment");
      if (!parsed.ok) {
        return parsed;
      }
      if (held.value === null) {
        this.#linkComments.set(String(issue.id), parsed.value.id);
      }
      return ok({ commentId: String(parsed.value.id) });
    });
  }

  /**
   * Edits ostra's own comment on the issue, keeping ostra's one comment's links and marker; anyone
   * else's, or one on another issue, is `not-found`.
   */
  async updateComment(board: BoardRef, ref: TicketRef, commentId: string, markdown: string): Promise<AdapterResult<void>> {
    if (!GITHUB_ID.test(commentId)) {
      return adapterError("not-found", "the issue has no such comment of ostra's");
    }
    return this.#onRepo(board, "editing ostra's comment", "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      const own = await this.#ownComment(on, found.value, Number(commentId));
      if (!own.ok) {
        return own;
      }
      const marker = linksMarker(String(found.value.id));
      const held = own.value.body ?? "";
      const body = held.includes(marker) ? progressWithLinks(markdown, held, marker) : markdown;
      await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}", { owner: on.owner, repo: on.name, comment_id: Number(commentId), body });
      return ok(undefined);
    });
  }

  /** ostra's one comment on the issue: the App's comment with the issue's marker, or `null` for none yet. */
  async #markerComment(on: RepoCall, issue: GitHubIssue, marker: string): Promise<AdapterResult<GitHubIssueComment | null>> {
    const cached = this.#linkComments.get(String(issue.id));
    if (cached !== undefined) {
      const own = await this.#ownComment(on, issue, cached);
      if (own.ok && (own.value.body ?? "").includes(marker)) {
        return ok(own.value);
      }
    }
    const comments = await this.#comments(on, issue.number);
    if (!comments.ok) {
      return comments;
    }
    const held = comments.value.find((comment) => this.#isOstras(comment) && (comment.body ?? "").includes(marker)) ?? null;
    if (held !== null) {
      this.#linkComments.set(String(issue.id), held.id);
    }
    return ok(held);
  }

  /** A comment of ostra's on this issue, by its ID. */
  async #ownComment(on: RepoCall, issue: GitHubIssue, commentId: number): Promise<AdapterResult<GitHubIssueComment>> {
    const missing = adapterError("not-found", "the issue has no such comment of ostra's");
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues/comments/{comment_id}", { owner: on.owner, repo: on.name, comment_id: commentId });
      const parsed = parseVendor(issueCommentSchema, response.data, "GitHub's comment");
      if (!parsed.ok) {
        return parsed;
      }
      const onIssue = parsed.value.issue_url === undefined || issueUrlParts(parsed.value.issue_url)?.number === issue.number;
      return onIssue && this.#isOstras(parsed.value) ? ok(parsed.value) : missing;
    } catch (error) {
      if (statusOf(error) === 404) {
        return missing;
      }
      throw error;
    }
  }

  /** ostra's links comment names the link, made once and edited after; its ID. */
  async #ensureLinkOn(on: RepoCall, issue: GitHubIssue, link: IssueLink): Promise<AdapterResult<{ readonly attachmentId: string }>> {
    const marker = linksMarker(String(issue.id));
    const markerComment = await this.#markerComment(on, issue, marker);
    if (!markerComment.ok) {
      return markerComment;
    }
    const held = markerComment.value;
    if (held === null) {
      const response = await on.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        owner: on.owner,
        repo: on.name,
        issue_number: issue.number,
        body: newLinksComment(marker, link),
      });
      const parsed = parseVendor(issueCommentSchema, response.data, "GitHub's comment");
      if (!parsed.ok) {
        return parsed;
      }
      this.#linkComments.set(String(issue.id), parsed.value.id);
      return ok({ attachmentId: String(parsed.value.id) });
    }
    this.#linkComments.set(String(issue.id), held.id);
    const next = withLink(held.body ?? marker, link);
    if (next !== null) {
      await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/comments/{comment_id}", { owner: on.owner, repo: on.name, comment_id: held.id, body: next });
    }
    return ok({ attachmentId: String(held.id) });
  }

  /**
   * Milestone 14 (F-166/c1, ADR 0077 section 9): adds or updates one `link` artifact on the issue
   * naming the task, matched by its URL. A 404 for the route (GHES before 3.25) keeps the comment alone.
   */
  async #ensureTaskArtifact(on: RepoCall, issue: GitHubIssue, url: string, title: string): Promise<AdapterResult<void>> {
    let listResponse;
    try {
      listResponse = await on.octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/artifacts", {
        owner: on.owner,
        repo: on.name,
        issue_number: issue.number,
        per_page: 100,
      });
    } catch (error) {
      if (statusOf(error) === 404) {
        return ok(undefined);
      }
      throw error;
    }
    const parsed = parseVendor(issueArtifactListSchema, listResponse.data, "GitHub's issue artifacts");
    if (!parsed.ok) {
      return parsed;
    }
    const existing = parsed.value.find((artifact) => artifact.type === "link" && (artifact.url ?? artifact.link_url) === url);
    if (existing !== undefined) {
      if ((existing.title ?? "") === title) {
        return ok(undefined);
      }
      const artifactNumber = existing.number ?? existing.id;
      if (artifactNumber !== undefined) {
        try {
          await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/{issue_number}/artifacts/{artifact_number}", {
            owner: on.owner,
            repo: on.name,
            issue_number: issue.number,
            artifact_number: artifactNumber,
            data: { title, url },
          });
        } catch (error) {
          if (statusOf(error) === 404) {
            return ok(undefined);
          }
          throw error;
        }
      }
      return ok(undefined);
    }
    try {
      await on.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/artifacts", {
        owner: on.owner,
        repo: on.name,
        issue_number: issue.number,
        data: { type: "link", title, url },
      });
    } catch (error) {
      if (statusOf(error) === 404) {
        return ok(undefined);
      }
      throw error;
    }
    return ok(undefined);
  }

  /** ostra's links comment names the link, made once and edited after; its ID. */
  async #ensureLink(board: BoardRef, ref: TicketRef, link: IssueLink, operation: string): Promise<AdapterResult<{ readonly attachmentId: string }>> {
    return this.#onRepo(board, operation, "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      return this.#ensureLinkOn(on, found.value, link);
    });
  }

  /** Names the task in ostra's one comment and in one `link` artifact on the issue (F-154/c7, F-166/c1). */
  async linkTask(board: BoardRef, ref: TicketRef, link: TaskLink): Promise<AdapterResult<{ readonly attachmentId: string }>> {
    const url = linkableUrl(link.url);
    if (url === null) {
      return adapterError("invalid-input", "the task's link isn't an http(s) URL");
    }
    return this.#onRepo(board, "linking the task on an issue", "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      const linked = await this.#ensureLinkOn(on, found.value, { kind: "task", url, title: link.title });
      if (!linked.ok) {
        return linked;
      }
      const artifact = await this.#ensureTaskArtifact(on, found.value, url, link.title);
      return artifact.ok ? linked : artifact;
    });
  }

  /**
   * Names the PR in ostra's one comment on the issue. `kind` is ignored: the PR body's line
   * (`Closes owner/repo#N`) is the PR composer's, and GitHub cross-links the PR from it.
   */
  async linkPullRequest(board: BoardRef, key: TicketKey, pullRequestUrl: string): Promise<AdapterResult<void>> {
    const url = linkableUrl(pullRequestUrl);
    if (url === null) {
      return adapterError("invalid-input", "the PR's link isn't an http(s) URL");
    }
    const linked = await this.#ensureLink(board, { key }, { kind: "pull-request", url }, "linking a PR on an issue");
    return linked.ok ? ok(undefined) : linked;
  }

  /**
   * The issue with its comments (oldest first, unthreaded, each author's access), its parent and
   * sub-issues, and the issues it's blocked by, blocks and relates to. Parent, sub-issues and
   * relationship lists are read with a wider `{ issues: "read" }` token (no repo narrowing) so
   * links into the installation's other repos show (F-166/c3, ADR 0077 section 9); the issue and
   * comments keep the one-repo token.
   */
  async getTicketContext(board: BoardRef, ref: TicketRef, options?: TicketContextOptions): Promise<AdapterResult<TicketContext>> {
    const media: IssueMedia = this.#imageHosts === null ? "json" : "full";
    return this.#onRepo(board, "reading an issue's context", "read", async (on) => {
      const found = await this.#find(on, board, ref, media);
      if (!found.ok) {
        return found;
      }
      const issue = found.value;
      // F-166/c3 (ADR 0077 section 9): installation-wide Issues read token for relationship reads alone.
      const linksOctokit = await this.#client.asInstallationWith(this.#app, this.#installationId, { issues: "read" });
      const parent =
        this.capabilities.subIssues && issue.parent_issue_url !== undefined && issue.parent_issue_url !== null
          ? await this.#parentSummary(on, linksOctokit, issue, board)
          : null;
      const parentRef = parent === null ? this.#parentFromUrl(issue) : { externalId: parent.externalId, key: parent.key };
      const children: ChildTicket[] = [];
      if (this.capabilities.subIssues) {
        const subIssues = await this.#related(on, linksOctokit, "sub_issues", issue.number);
        if (!subIssues.ok) {
          return subIssues;
        }
        children.push(...subIssues.value.map((child) => ({ ...this.#summaryOf(child, on.repo, board), open: child.state === "open" })));
      }
      const linked: LinkedTicket[] = [];
      for (const [route, kind] of [
        ["dependencies/blocked_by", "blocked-by"],
        ["dependencies/blocking", "blocks"],
        ["relates_to", "related"],
      ] as const) {
        const related = await this.#related(on, linksOctokit, route, issue.number);
        if (!related.ok) {
          return related;
        }
        linked.push(...related.value.map((other) => ({ kind, ticket: this.#summaryOf(other, on.repo, board) })));
      }
      const comments = await this.#comments(on, issue.number, media);
      if (!comments.ok) {
        return comments;
      }
      const shown = this.#imagesOf(on, issue, comments.value, options);
      // ostra's one comment reads as the text it wrote: the marker that finds it again isn't the text.
      const marker = linksMarker(String(issue.id));
      const textOf = (comment: GitHubIssueComment): string => {
        const body = comment.body ?? "";
        return this.#isOstras(comment) && body.endsWith(marker) ? body.slice(0, -marker.length).trimEnd() : body;
      };
      return ok({
        ticket: this.#ticketOf(issue, on.repo, board, parentRef),
        comments: comments.value.map(
          (comment): TicketComment => ({
            id: String(comment.id),
            body: textOf(comment),
            author: this.#authorOf(comment.user, comment.author_association, on.repo),
            parentId: null,
            createdAt: Date.parse(comment.created_at),
            updatedAt: Date.parse(comment.updated_at),
          }),
        ),
        attachments: [],
        images: shown.images,
        files: shown.files,
        parent,
        children,
        linked,
      });
    });
  }

  /**
   * Milestone 13 (F-154/c6, Q369): the images the issue's rendered body shows on the signed host,
   * then each comment's (oldest first), each upload once, the first place it's shown winning; each
   * a file under its stable URL, its place kept for `downloadFile`. An image in a comment ostra
   * wrote (`OwnWrites`) is `byOstra`. Nothing else is a file: a non-media upload, and an image
   * anywhere else, stays a link in the text.
   */
  #imagesOf(
    on: RepoCall,
    issue: GitHubIssue,
    comments: readonly GitHubIssueComment[],
    options: TicketContextOptions | undefined,
  ): { readonly files: readonly TicketContextFile[]; readonly images: readonly TicketImage[] } {
    const hosts = this.#imageHosts;
    if (hosts === null) {
      return { files: [], images: [] };
    }
    const files: TicketContextFile[] = [];
    const seen = new Set<string>();
    const add = (html: string | null | undefined, where: TicketFileWhere, comment: GitHubIssueComment | null, byOstra: boolean): void => {
      for (const image of shownImagesIn(html ?? "", hosts)) {
        if (seen.has(image.asset)) {
          continue;
        }
        seen.add(image.asset);
        this.#placeImage(image.asset, { repoId: on.repo.id, issueNumber: issue.number, commentId: comment === null ? null : comment.id });
        files.push({
          url: stableImageUrl(hosts, image.asset),
          name: imageFileName(image.alt, image.asset, image.extension),
          contentType: null,
          size: null,
          where,
          commentId: comment === null ? null : String(comment.id),
          byOstra,
        });
      }
    };
    add(issue.body_html, "description", null, false);
    for (const comment of comments) {
      const author = comment.user === null || comment.user === undefined ? null : { id: String(comment.user.id) };
      add(comment.body_html, "comment", comment, isOwnComment(options?.own, { body: comment.body ?? "", author }));
    }
    return { files, images: files.map((file) => ({ url: file.url, name: file.name, contentType: file.contentType })) };
  }

  /** Keeps where an image was shown, the latest place winning; past the cap the oldest is forgotten. */
  #placeImage(asset: string, place: ImagePlace): void {
    this.#imagesAt.delete(asset);
    this.#imagesAt.set(asset, place);
    if (this.#imagesAt.size > MAX_IMAGE_PLACES) {
      const oldest = this.#imagesAt.keys().next();
      if (oldest.done !== true) {
        this.#imagesAt.delete(oldest.value);
      }
    }
  }

  /** The parent's summary through `…/parent`, or `null` when the token can't read it. */
  async #parentSummary(on: RepoCall, octokit: Octokit, issue: GitHubIssue, board: BoardRef): Promise<TicketSummary | null> {
    try {
      const response = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/parent", { owner: on.owner, repo: on.name, issue_number: issue.number });
      const parsed = parseVendor(issueSchema, response.data, "GitHub's parent issue");
      if (!parsed.ok) {
        return null;
      }
      this.#remember(parsed.value, on.repo);
      return this.#summaryOf(parsed.value, on.repo, board);
    } catch (error) {
      if (statusOf(error) === 404 || statusOf(error) === 403) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Milestone 14 (F-159): writes `values` to the issue via `PUT …/issue-field-values` (merging any
   * existing field values not in `values`), reads the issue back, and reports dropped field names.
   * A 404 turns field writes off for this connection (GHES).
   */
  async #writeIssueFields(
    on: RepoCall,
    issue: GitHubIssue,
    values: readonly TicketFieldWrite[],
  ): Promise<AdapterResult<{ readonly issue: GitHubIssue; readonly fields: readonly TicketField[]; readonly dropped: readonly string[] }>> {
    if (!this.#fieldWritesSupported) {
      return adapterError("unsupported", "this GitHub server doesn't support writing issue field values");
    }
    const ownerKey = on.owner.toLowerCase();
    const fieldIdOf = (name: string): number | undefined => {
      const lower = name.toLowerCase();
      return (
        issue.issue_field_values?.find((entry) => entry.issue_field_name?.toLowerCase() === lower)?.issue_field_id ??
        this.#orgFields.get(ownerKey)?.find((def) => def.name.toLowerCase() === lower)?.id ??
        this.#fieldIdsByOwner.get(ownerKey)?.get(lower)
      );
    };
    // If any target field's ID isn't cached yet on an org repo, try reading org definitions once (ignoring 403/404).
    if (on.repo.ownerKind !== "user" && values.some((write) => write.value !== null && fieldIdOf(write.name) === undefined)) {
      try {
        const orgOctokit = this.#client.asInstallation(this.#app, this.#installationId);
        const defRes = await orgOctokit.request("GET /orgs/{org}/issue-fields", { org: on.owner, per_page: 100 });
        const parsedDefs = parseVendor(orgIssueFieldListSchema, defRes.data, "GitHub's issue fields");
        if (parsedDefs.ok) {
          this.#orgFields.set(ownerKey, parsedDefs.value);
          for (const def of parsedDefs.value) {
            this.#rememberFieldId(on.owner, def.name, def.id);
          }
        }
      } catch {
        // Optional org grant: missing permission or GHES falls back to already-seen IDs.
      }
    }
    const merged = new Map<string, { readonly field_id: number; readonly value: string | number | readonly string[] }>();
    for (const existing of this.#fieldsOf(issue, on.repo)) {
      if (existing.visible === false || existing.value === null) {
        continue;
      }
      const id = fieldIdOf(existing.name);
      if (id !== undefined) {
        merged.set(existing.name.toLowerCase(), { field_id: id, value: existing.value });
      }
    }
    for (const write of values) {
      const key = write.name.toLowerCase();
      if (write.value === null) {
        merged.delete(key);
      } else {
        const id = fieldIdOf(write.name);
        if (id !== undefined) {
          merged.set(key, { field_id: id, value: write.value });
        }
      }
    }
    const entries = [...merged.values()];
    try {
      const path = `/repos/${on.owner}/${on.name}/issues/${String(issue.number)}/issue-field-values`;
      await on.octokit.request(`PUT ${path}`, {
        issue_field_values: entries,
      });
    } catch (error) {
      if (statusOf(error) === 404) {
        this.#fieldWritesSupported = false;
        return adapterError("unsupported", "this GitHub server doesn't support writing issue field values");
      }
      throw error;
    }
    const readBack = await this.#readIssue(on, issue.number);
    if (!readBack.ok) {
      return readBack;
    }
    const updated = readBack.value.kind === "issue" ? readBack.value.issue : issue;
    const fields = this.#fieldsOf(updated, on.repo);
    const dropped = values
      .filter((write) => !fieldValueMatches(write, fields.find((field) => field.name.toLowerCase() === write.name.toLowerCase())))
      .map((write) => write.name);
    return ok({ issue: updated, fields, dropped });
  }

  /**
   * Opens an issue with the title, the body, the board's required labels, optional `type` and
   * optional `fields` (read back). With a parent, the parent is found first (a parent that isn't
   * the board's refuses the ticket, and nothing is made), and the new issue is added as its sub-issue.
   */
  async createTicket(board: BoardRef, ticket: NewTicket): Promise<AdapterResult<Ticket>> {
    const parentRef = ticket.parent;
    if (parentRef !== undefined && !this.capabilities.subIssues) {
      return adapterError("unsupported", "this GitHub has no sub-issues");
    }
    return this.#onRepo(board, "opening an issue", "write", async (on) => {
      let parent: GitHubIssue | null = null;
      if (parentRef !== undefined) {
        const found = await this.#find(on, board, parentRef);
        if (!found.ok) {
          return found;
        }
        parent = found.value;
      }
      const requiredLabels =
        board.labelFilter !== undefined
          ? [board.labelFilter]
          : board.filter?.labels?.mode === "all"
            ? [...board.filter.labels.names]
            : [];
      const response = await on.octokit.request("POST /repos/{owner}/{repo}/issues", {
        owner: on.owner,
        repo: on.name,
        title: ticket.title,
        ...(ticket.description === null ? {} : { body: ticket.description }),
        labels: requiredLabels,
        ...(ticket.type === undefined ? {} : { type: ticket.type }),
      });
      const parsed = parseVendor(issueSchema, response.data, "GitHub's new issue");
      if (!parsed.ok) {
        return parsed;
      }
      let created = parsed.value;
      this.#remember(created, on.repo);
      if (ticket.fields !== undefined && ticket.fields.length > 0 && this.#fieldWritesSupported) {
        const written = await this.#writeIssueFields(on, created, ticket.fields);
        if (written.ok) {
          created = written.value.issue;
        } else if (written.error.code !== "unsupported") {
          return written;
        }
      }
      if (parent === null) {
        return ok(this.#ticketOf(created, on.repo, board, NO_PARENT));
      }
      await on.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", { owner: on.owner, repo: on.name, issue_number: parent.number, sub_issue_id: created.id });
      return ok(
        this.#ticketOf(created, on.repo, board, {
          externalId: externalTicketIdSchema.parse(String(parent.id)),
          key: keyOf(repoOfIssue(parent, on.repo.fullName), parent.number),
        }),
      );
    });
  }

  // ---------- milestone 14: types, fields, people and reactions (ADR 0077) ----------

  /**
   * Milestone 14 (F-160/c1, c5, ADR 0077 section 3): `GET /repos/{o}/{r}/issue-types`, using
   * Metadata read alone (no Issues permission required). Disabled types are omitted; 404 on a GHES
   * without the route answers none.
   */
  override async listTicketTypes(board: BoardRef): Promise<AdapterResult<readonly TicketType[]>> {
    return this.#onRepoWith(board, "reading a repo's issue types", { metadata: "read" }, false, async (on) => {
      try {
        const response = await on.octokit.request("GET /repos/{owner}/{repo}/issue-types", { owner: on.owner, repo: on.name });
        const parsed = parseVendor(issueTypeListSchema, response.data, "GitHub's issue types");
        if (!parsed.ok) {
          return parsed;
        }
        return ok(parsed.value.filter((type) => type.is_enabled !== false).map((type) => ({ id: String(type.id), name: type.name })));
      } catch (error) {
        if (statusOf(error) === 404) {
          return ok([]);
        }
        throw error;
      }
    });
  }

  /**
   * Milestone 14 (F-159/c3, ADR 0077 section 2, Q389): reads `GET /orgs/{org}/issue-fields` when
   * the installation holds "Issue Fields: read" (`source: "defined"`), else falls back to the
   * fields and options seen on the board's cached tickets (`source: "seen"`).
   */
  override async listFields(board: BoardRef, seen?: readonly TicketField[]): Promise<AdapterResult<TrackerFields>> {
    const repo = await this.#repoOf(board);
    if (!repo.ok) {
      return repo;
    }
    if (repo.value.ownerKind === "user") {
      return ok({ source: "seen", fields: definitionsFromSeen(seen ?? []) });
    }
    const { owner } = splitRepo(repo.value.fullName);
    return this.#client.guarded(
      "reading the organization's issue fields",
      this.#budgetKey,
      async (): Promise<AdapterResult<TrackerFields>> => {
        const octokit = this.#client.asInstallation(this.#app, this.#installationId);
        try {
          const response = await octokit.request("GET /orgs/{org}/issue-fields", { org: owner, per_page: 100 });
          const parsed = parseVendor(orgIssueFieldListSchema, response.data, "GitHub's issue fields");
          if (!parsed.ok) {
            return parsed;
          }
          this.#orgFields.set(owner.toLowerCase(), parsed.value);
          for (const def of parsed.value) {
            this.#rememberFieldId(owner, def.name, def.id);
          }
          const fields: TrackerFieldDefinition[] = [];
          for (const def of parsed.value) {
            const type = parseFieldType(def.data_type);
            if (type === null) {
              continue;
            }
            const options =
              type === "single_select" || type === "multi_select"
                ? (def.options ?? []).map((option) => option.name)
                : [];
            fields.push({ name: def.name, type, options });
          }
          return ok({ source: "defined", fields });
        } catch (error) {
          const code = statusOf(error);
          if (code === 403 || code === 404) {
            return ok({ source: "seen", fields: definitionsFromSeen(seen ?? []) });
          }
          throw error;
        }
      },
      { rateLimits: "return", mapError: this.#mapError("reading the organization's issue fields") },
    );
  }

  /**
   * Milestone 14 (F-159/c4, c5): writes field values via `PUT …/issue-field-values` and reads the
   * issue back, reporting dropped names; a 404 turns field writes off for this connection (GHES).
   */
  override async setTicketFields(board: BoardRef, ref: TicketRef, values: readonly TicketFieldWrite[]): Promise<AdapterResult<FieldsWritten>> {
    if (!this.#fieldWritesSupported) {
      return adapterError("unsupported", "this GitHub server doesn't support writing issue field values");
    }
    return this.#onRepo(board, "writing an issue's fields", "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      if (values.length === 0) {
        return ok({ fields: this.#fieldsOf(found.value, on.repo), dropped: [] });
      }
      const written = await this.#writeIssueFields(on, found.value, values);
      return written.ok ? ok({ fields: written.value.fields, dropped: written.value.dropped }) : written;
    });
  }

  /**
   * Milestone 14 (F-164/c3, ADR 0077 section 5): adds assignees via `POST …/assignees` without
   * removing anyone, reads back, and reports `already`, `added` or `dropped` per requested user.
   */
  override async assignTicket(board: BoardRef, ref: TicketRef, request: AssignRequest): Promise<AdapterResult<AssignResult>> {
    return this.#onRepo(board, "assigning an issue", "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      const before = assigneesOf(found.value);
      const isPresent = (list: readonly TicketPerson[], user: TrackerUserMatch): boolean =>
        list.some((person) => person.id === user.userId || (user.name !== null && person.name.toLowerCase() === user.name.toLowerCase()));
      const alreadyIds = new Set<string>();
      const loginsToAdd: string[] = [];
      for (const user of request.add) {
        if (isPresent(before, user)) {
          alreadyIds.add(user.userId);
        } else if (user.name !== null && user.name !== "" && !loginsToAdd.some((login) => login.toLowerCase() === user.name?.toLowerCase())) {
          loginsToAdd.push(user.name);
        }
      }
      let after = before;
      if (loginsToAdd.length > 0) {
        const response = await on.octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/assignees", {
          owner: on.owner,
          repo: on.name,
          issue_number: found.value.number,
          assignees: loginsToAdd,
        });
        const parsed = parseVendor(issueSchema, response.data, "GitHub's issue");
        if (!parsed.ok) {
          return parsed;
        }
        this.#remember(parsed.value, on.repo);
        after = assigneesOf(parsed.value);
      }
      const outcomes: readonly { readonly userId: string; readonly outcome: AssignOutcome }[] = request.add.map((user) => ({
        userId: user.userId,
        outcome: alreadyIds.has(user.userId) ? "already" : isPresent(after, user) ? "added" : "dropped",
      }));
      return ok({ assignees: after, outcomes });
    });
  }

  /** Milestone 14 (F-163/c1, ADR 0077 section 7): mentions a member by their linked GitHub login, else `null`. */
  override mentionFor(_board: BoardRef, identities: MemberIdentities): Promise<AdapterResult<TrackerUserMatch | null>> {
    if (identities.github === null) {
      return Promise.resolve(ok(null));
    }
    return Promise.resolve(
      ok({
        userId: identities.github.userId,
        name: identities.github.login,
        mention: `@${identities.github.login}`,
      }),
    );
  }

  /** Milestone 14 (F-162/c3, ADR 0077 section 6): reacts to a comment with `eyes` (`POST …/comments/{id}/reactions`). */
  override async react(board: BoardRef, comment: TicketCommentRef, reaction: TicketReaction): Promise<AdapterResult<void>> {
    if (!GITHUB_ID.test(comment.commentId)) {
      return adapterError("not-found", "the issue has no such comment");
    }
    return this.#onRepo(board, "reacting to an issue comment", "write", async (on) => {
      const found = await this.#find(on, board, comment.ticket);
      if (!found.ok) {
        return found;
      }
      await on.octokit.request("POST /repos/{owner}/{repo}/issues/comments/{comment_id}/reactions", {
        owner: on.owner,
        repo: on.name,
        comment_id: Number(comment.commentId),
        content: reaction,
      });
      return ok(undefined);
    });
  }

  /** Writes the issue's body. GitHub has no criteria field: they're `invalid-input`, and core writes them into the body. */
  override async updateTicket(board: BoardRef, ref: TicketRef, update: TicketUpdate): Promise<AdapterResult<void>> {
    if (update.acceptanceCriteria !== undefined) {
      return adapterError("invalid-input", "a GitHub issue has no acceptance criteria field");
    }
    return this.#onRepo(board, "writing an issue's body", "write", async (on) => {
      const found = await this.#find(on, board, ref);
      if (!found.ok) {
        return found;
      }
      await on.octokit.request("PATCH /repos/{owner}/{repo}/issues/{issue_number}", { owner: on.owner, repo: on.name, issue_number: found.value.number, body: update.description });
      return ok(undefined);
    });
  }

  /** A GitHub user by their ID ("Get a user using their ID"); their name, else their login. */
  override async getUser(userId: string): Promise<AdapterResult<TrackerPerson>> {
    if (!GITHUB_ID.test(userId)) {
      return adapterError("not-found", "a GitHub user's ID is a number");
    }
    return this.#client.guarded(
      "reading a GitHub user",
      this.#budgetKey,
      async () => {
        const octokit = await this.#client.asInstallationWith(this.#app, this.#installationId, { metadata: "read" });
        const response = await octokit.request("GET /user/{account_id}", { account_id: Number(userId) });
        const parsed = parseVendor(gitHubPersonSchema, response.data, "GitHub's user");
        if (!parsed.ok) {
          return parsed;
        }
        const name = parsed.value.name ?? "";
        return ok({ userId: String(parsed.value.id), name: name === "" ? parsed.value.login : name, email: parsed.value.email ?? null, active: true });
      },
      { rateLimits: "return", mapError: this.#mapError("reading a GitHub user") },
    );
  }

  // ---------- an organization's Project (F-154/c11, ADR 0076 section 3) ----------

  /** The board's organization's projects, open and closed (`GET /orgs/{org}/projectsV2`). */
  override async listProjects(board: BoardRef): Promise<AdapterResult<readonly TrackerProject[]>> {
    return this.#onOrg(
      board,
      "listing the organization's projects",
      "read",
      async (on) => {
        const projects: TrackerProject[] = [];
        let after: string | null = null;
        for (let page = 1; page <= MAX_PAGES; page += 1) {
          const response = await on.octokit.request("GET /orgs/{org}/projectsV2", { org: on.org, per_page: 100, ...(after === null ? {} : { after }) });
          const parsed = parseVendor(projectListSchema, response.data, "GitHub's projects");
          if (!parsed.ok) {
            return parsed;
          }
          for (const project of parsed.value) {
            projects.push({ number: project.number, nodeId: project.node_id, title: project.title, closed: project.state === "closed" || (project.closed_at ?? null) !== null });
          }
          after = nextCursorOf(response.headers.link);
          if (after === null) {
            break;
          }
        }
        return ok(projects);
      },
      { notFound: "unsupported" },
    );
  }

  /** Every field of a project with its data type and (for single-selects) its options (`GET …/fields`). */
  override async listProjectFields(board: BoardRef, projectNumber: number): Promise<AdapterResult<readonly TrackerProjectField[]>> {
    return this.#onOrg(board, "reading a project's fields", "read", async (on) => {
      const response = await on.octokit.request("GET /orgs/{org}/projectsV2/{project_number}/fields", { org: on.org, project_number: projectNumber, per_page: 100 });
      const parsed = parseVendor(projectFieldListSchema, response.data, "GitHub's project fields");
      if (!parsed.ok) {
        return parsed;
      }
      return ok(
        parsed.value.map((field) => ({
          id: String(field.id),
          name: field.name,
          dataType: field.data_type,
          options: (field.options ?? []).map((option) => ({ id: String(option.id), name: typeof option.name === "string" ? option.name : option.name.raw })),
        })),
      );
    });
  }

  /**
   * Milestone 14 (F-165, ADR 0077 section 8): reads a Project's items for the board's repo with
   * `GET /orgs/{org}/projectsV2/{number}/items?fields=<ids>&q=repo:<owner/repo>&per_page=100`,
   * cursor-paged, with `If-None-Match` (304 → unchanged), parsing field values loosely.
   * Token holds `organization_projects: read` alone; personal accounts answer `unsupported` before any call.
   */
  override async listProjectItems(
    board: BoardRef,
    projectNumber: number,
    fieldIds: readonly string[],
    validator: string | null,
  ): Promise<AdapterResult<ProjectItems>> {
    return this.#onOrg(board, "reading a project's items", "read", async (on): Promise<AdapterResult<ProjectItems>> => {
      const items: ProjectItem[] = [];
      let after: string | null = null;
      let firstEtag: string | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const params = new URLSearchParams({ q: `repo:${on.repo.fullName}`, per_page: "100" });
        if (fieldIds.length > 0) {
          params.set("fields", fieldIds.join(","));
        }
        if (after !== null) {
          params.set("after", after);
        }
        const path = `/orgs/${on.org}/projectsV2/${String(projectNumber)}/items?${params.toString()}`;
        let response;
        try {
          response = await on.octokit.request(`GET ${path}`, {
            headers: page === 1 && validator !== null ? { "if-none-match": validator } : {},
          });
        } catch (error) {
          if (page === 1 && statusOf(error) === 304 && validator !== null) {
            return ok({ changed: false });
          }
          throw error;
        }
        if (page === 1) {
          const etag: unknown = response.headers.etag;
          firstEtag = typeof etag === "string" ? etag : null;
        }
        const parsed = parseVendor(projectItemListSchema, response.data, "GitHub's project items");
        if (!parsed.ok) {
          return parsed;
        }
        for (const item of parsed.value) {
          if (item.content_type === "PullRequest" || item.content_type === "DraftIssue") {
            continue;
          }
          const issueId = item.content?.id;
          if (issueId === undefined || !Number.isSafeInteger(issueId) || issueId <= 0) {
            continue;
          }
          const fields: ProjectFieldValue[] = (item.fields ?? []).map((field) => ({
            projectNumber,
            field: field.name,
            value: parseProjectFieldValue(field.value),
          }));
          items.push({ ticketExternalId: externalTicketIdSchema.parse(String(issueId)), fields });
        }
        after = nextCursorOf(response.headers.link);
        if (after === null) {
          break;
        }
      }
      return ok({ changed: true, items, validator: firstEtag });
    });
  }

  /**
   * Sets the issue's item in the project to the option: finds the item (`GET …/items`, paged by
   * cursor), adds the issue when it's missing (`POST …/items`), then `PATCH …/items/{item_id}`.
   * ostra writes the Status and never reads it to decide anything (ADR 0076 section 3).
   */
  override async setProjectStatus(board: BoardRef, ref: TicketRef, write: ProjectStatusWrite): Promise<AdapterResult<ProjectStatusResult>> {
    if (!GITHUB_ID.test(write.statusFieldId) || write.optionId.length === 0) {
      return adapterError("invalid-input", "the Status field isn't a GitHub project field");
    }
    let issueId: number;
    if ("externalId" in ref) {
      issueId = Number(ref.externalId);
    } else {
      const ticket = await this.getTicket(board, ref.key);
      if (!ticket.ok) {
        return ticket;
      }
      issueId = Number(ticket.value.externalId);
    }
    if (!Number.isSafeInteger(issueId) || issueId <= 0) {
      return adapterError("not-found", "the ticket isn't a GitHub issue");
    }
    const fieldId = Number(write.statusFieldId);
    return this.#onOrg(board, "setting the issue's Project status", "write", async (on): Promise<AdapterResult<ProjectStatusResult>> => {
      const path = { org: on.org, project_number: write.projectNumber };
      let itemId: number | null = null;
      let after: string | null = null;
      for (let page = 1; page <= MAX_SEARCH_PAGES && itemId === null; page += 1) {
        const response = await on.octokit.request("GET /orgs/{org}/projectsV2/{project_number}/items", { ...path, per_page: 100, ...(after === null ? {} : { after }) });
        const parsed = parseVendor(projectItemListSchema, response.data, "GitHub's project items");
        if (!parsed.ok) {
          return parsed;
        }
        itemId = parsed.value.find((item) => item.content_type !== "PullRequest" && item.content?.id === issueId)?.id ?? null;
        after = nextCursorOf(response.headers.link);
        if (after === null) {
          break;
        }
      }
      const added = itemId === null;
      if (itemId === null) {
        const response = await on.octokit.request("POST /orgs/{org}/projectsV2/{project_number}/items", { ...path, type: "Issue", id: issueId });
        const parsed = parseVendor(projectItemSchema, response.data, "GitHub's project item");
        if (!parsed.ok) {
          return parsed;
        }
        itemId = parsed.value.id;
      }
      await on.octokit.request("PATCH /orgs/{org}/projectsV2/{project_number}/items/{item_id}", { ...path, item_id: itemId, fields: [{ id: fieldId, value: write.optionId }] });
      return ok({ itemId: String(itemId), added });
    });
  }

  /**
   * GitHub's keyword close (`Closes owner/repo#N`) is real, but only for a PR into the repo's
   * default branch (research §8), so ostra closes the issue itself: the draft's `doneBy` is
   * ostra's, and the integration reads as not installed.
   */
  detectCodeHostIntegration(): Promise<AdapterResult<CodeHostIntegration>> {
    return Promise.resolve(ok({ installed: false, name: null }));
  }

  /**
   * Milestone 13 (F-154/c6, Q369): one of the images `getTicketContext` listed, by its stable URL.
   * GitHub has no API that fetches an upload, and its URL answers no installation token (research
   * §12), so the issue or comment that showed it is read again, with the token, from the API alone,
   * for its fresh signed URL (5 minutes); that is fetched with no credential and no redirect
   * followed, reading at most `maxBytes`. A URL the adapter didn't list (another host, a link in
   * the text, an image it hasn't read yet) is `not-found`, and nothing is fetched.
   */
  async downloadFile(url: string, maxBytes: number): Promise<AdapterResult<DownloadedFile>> {
    const hosts = this.#imageHosts;
    if (hosts === null) {
      return adapterError("unsupported", "this GitHub's issue files aren't read");
    }
    const asset = assetOf(url, hosts);
    const place = asset === null ? undefined : this.#imagesAt.get(asset);
    if (asset === null || place === undefined) {
      return adapterError("not-found", "downloading an issue's image failed: it isn't an image this connection listed");
    }
    const signed = await this.#onRepo({ externalId: place.repoId }, "reading an issue's image", "read", async (on): Promise<AdapterResult<URL | null>> => {
      const html = await this.#renderedBody(on, place);
      if (!html.ok) {
        return html;
      }
      return ok(shownImagesIn(html.value ?? "", hosts).find((image) => image.asset === asset)?.fetchUrl ?? null);
    });
    if (!signed.ok) {
      return signed;
    }
    if (signed.value === null) {
      this.#imagesAt.delete(asset);
      return adapterError("not-found", "downloading an issue's image failed: the issue no longer shows it");
    }
    return this.#fetchImage(signed.value, maxBytes);
  }

  /** The rendered body of the issue or comment an image was shown in, or `null` when it's gone (deleted, transferred). */
  async #renderedBody(on: RepoCall, place: ImagePlace): Promise<AdapterResult<string | null>> {
    if (place.commentId === null) {
      const read = await this.#readIssue(on, place.issueNumber, "html");
      if (!read.ok) {
        return read;
      }
      return ok(read.value.kind === "issue" ? (read.value.issue.body_html ?? null) : null);
    }
    try {
      const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues/comments/{comment_id}", { owner: on.owner, repo: on.name, comment_id: place.commentId, ...mediaHeaders("html") });
      const parsed = parseVendor(issueCommentSchema, response.data, "GitHub's comment");
      if (!parsed.ok) {
        return parsed;
      }
      const onIssue = parsed.value.issue_url === undefined || issueUrlParts(parsed.value.issue_url)?.number === place.issueNumber;
      return ok(onIssue ? (parsed.value.body_html ?? null) : null);
    } catch (error) {
      if (statusOf(error) === 404) {
        return ok(null);
      }
      throw error;
    }
  }

  /** A signed image, fetched with no credential and no redirect followed, at most `maxBytes` read. */
  async #fetchImage(url: URL, maxBytes: number): Promise<AdapterResult<DownloadedFile>> {
    let response: Response;
    try {
      response = await fetch(url, {
        // No `authorization`, no cookie: the signed URL is the only grant, and the token stays on the API.
        headers: { "user-agent": this.#userAgent, accept: "*/*" },
        redirect: "manual",
        signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      });
    } catch {
      return adapterError("unavailable", "downloading an issue's image failed: GitHub could not be reached");
    }
    const where = `downloading an issue's image failed (HTTP ${String(response.status)})`;
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 300 && response.status < 400) return adapterError("invalid-response", `${where}: a redirect isn't followed`);
      if (response.status === 403 || response.status === 404) return adapterError("not-found", `${where}: its signed link expired or the image is gone`);
      return response.status >= 500 || response.status === 429 ? adapterError("unavailable", `${where}: GitHub is failing`) : adapterError("invalid-response", where);
    }
    const tooBig = adapterError("invalid-input", `downloading an issue's image failed: it's larger than ${String(maxBytes)} bytes`);
    const declared = Number(response.headers.get("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      return tooBig;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (response.body !== null) {
      const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
      for (;;) {
        let read: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;
        try {
          read = await reader.read();
        } catch {
          return adapterError("unavailable", "downloading an issue's image failed: the download broke off");
        }
        if (read.done) break;
        size += read.value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return tooBig;
        }
        chunks.push(read.value);
      }
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return ok({ bytes, contentType: response.headers.get("content-type") });
  }

  /**
   * Milestone 13 (F-154/c6): the images a piece of markdown shows by their stable URL, as a
   * comment's are listed: its markdown carries no signed URL, so these are named, and fetched only
   * once a context read has shown where they are. GitHub Issues has no follow-ups (no agent
   * sessions), so nothing reads these today.
   */
  override filesInText(markdown: string): readonly TicketContextFile[] {
    const hosts = this.#imageHosts;
    if (hosts === null) {
      return [];
    }
    return uploadedImagesIn(markdown, hosts).map(({ asset, alt }) => ({
      url: stableImageUrl(hosts, asset),
      name: imageFileName(alt, asset, null),
      contentType: null,
      size: null,
      where: "comment",
      commentId: null,
      byOstra: false,
    }));
  }

  /**
   * Never the adapter's: GitHub Issues' deliveries come through the App's webhook, which the code
   * host's route verifies with the App's secret before it hands the body to `parseWebhook`. Every
   * delivery that reaches this is refused.
   */
  verifyWebhook(): WebhookVerification {
    return { ok: false, reason: "bad-signature" };
  }

  parseWebhook(input: ParseWebhookInput): AdapterResult<TrackerWebhookHint> {
    return parseIssuesWebhook({ body: input.body, ownUserId: input.ownUserId, appId: this.#app.appId });
  }

  /**
   * Whether the server has GitHub's sub-issues: `…/sub_issues` of an issue of a granted repo. A 404
   * on the route, for an issue that exists, is a GHES without them (`subIssues: false`); with no
   * issue anywhere to ask about, GitHub's own answer is assumed (`true`).
   */
  async probeSubIssues(): Promise<AdapterResult<boolean>> {
    const repos = await this.#loadRepos();
    if (!repos.ok) {
      return repos;
    }
    for (const repo of repos.value.filter((one) => one.hasIssues)) {
      const answer = await this.#onRepo({ externalId: repo.id }, "probing for sub-issues", "read", async (on): Promise<AdapterResult<boolean | null>> => {
        const response = await on.octokit.request("GET /repos/{owner}/{repo}/issues", { owner: on.owner, repo: on.name, state: "all", per_page: 30 });
        const parsed = parseVendor(issueListSchema, response.data, "GitHub's issues");
        if (!parsed.ok) {
          return parsed;
        }
        const issue = parsed.value.find((one) => !isPullRequest(one));
        if (issue === undefined) {
          return ok(null);
        }
        try {
          await on.octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", { owner: on.owner, repo: on.name, issue_number: issue.number, per_page: 1 });
          return ok(true);
        } catch (error) {
          if (statusOf(error) === 404) {
            return ok(false);
          }
          throw error;
        }
      });
      if (!answer.ok) {
        return answer;
      }
      if (answer.value !== null) {
        return ok(answer.value);
      }
    }
    return ok(true);
  }
}
