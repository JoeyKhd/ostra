import type { ExternalTicketId, TicketKey, WebhookDeliveryId } from "@ostra/protocol";

import { createPlumbing, defaultAdapterContext } from "../common/context.ts";
import type { AdapterContext, Plumbing } from "../common/context.ts";
import { adapterError } from "../common/result.ts";
import type { AdapterResult, HealthReport } from "../common/result.ts";
import type { TicketFilesCapability, TrackerCapabilities } from "./capabilities.ts";
import type { TrackerWorkflow, TransitionTaken } from "./workflow.ts";

// The tracker kind (ADR 0013, ADR 0025, ADR 0047): Linear first, then Jira, GitHub Issues, GitLab.
// ostra keeps references and a cached copy of tickets, never the source of truth. Milestone 2 adds
// the operations a board, the Inbox, ticket context and ticket sync need (spec section 5.2), shaped
// so Jira fits too: boards are Jira projects, statuses have one of four categories, moves go
// through a mapping (Jira through transitions), and a ticket has a stable ID beside its key, which
// changes when the ticket moves.
//
// A ticket's text (title, description, comments, labels) is untrusted: adapters return it as data,
// and nothing here, or in a caller, puts it in a command or a log line.

/**
 * The board a ticket lives on, as the tracker names it: a Linear team, a Jira project. `keyPrefix`
 * and `statusCategories` are the settings ostra's admin gives a board whose tracker has none of
 * its own; every adapter ignores what it doesn't use (`BoardRef` of section 5.2).
 */
export type BoardRef = {
  readonly externalId: string;
  /**
   * The prefix the admin gave a board whose tracker numbers tickets per board (Trello's `TR`): the
   * adapter reports a ticket's key as `TR-12`, and a key lookup parses the prefix. Absent: the
   * tracker's own key.
   */
  readonly keyPrefix?: string;
  /**
   * The admin's category per status, for a tracker whose statuses carry none (Trello's lists).
   * Absent: the adapter's own guess. An adapter applies it wherever it reports a status
   * (`listStatuses`, `getTicket`, `listTickets`, `moveTicket` and `getTicketContext`), so every
   * caller and the ticket cache see the admin's category, and no caller overrides it.
   */
  readonly statusCategories?: Readonly<Record<string, TicketStatusCategory>>;
  /**
   * Milestone 13 (F-154, ADR 0076): for a tracker whose boards may be narrowed by a label, the
   * label a ticket must carry to be the board's (GitHub Issues' label filter). Only tickets carrying
   * it are listed, read and made on the board; one without it is `not-found`. Absent: every ticket
   * of the board. Every other adapter ignores it.
   */
  readonly labelFilter?: string;
  /**
   * Milestone 13 (F-154, ADR 0076): for a tracker whose step statuses are labels on an open ticket,
   * the board's step labels in step order, earliest first (GitHub Issues' started and in-review
   * labels). An open ticket's status is the last of them it carries; a move to one writes it and
   * removes the others. Absent: no step labels. Every other adapter ignores it.
   */
  readonly stepLabels?: readonly string[];
};

/** Milestone 13 (F-154): who may see a board, where the tracker says (a GitHub repo's visibility). */
export type TrackerBoardVisibility = "public" | "private" | "internal";

/** A board the credential can see (`listBoards`). */
export type TrackerBoard = {
  readonly externalId: string;
  /** The key tickets on it start with, such as `OST`. */
  readonly key: string;
  readonly name: string;
  /**
   * Milestone 13 (F-154): who may see the board, for the Boards page's public-repo line. Absent on
   * a tracker that doesn't say (Linear, Jira).
   */
  readonly visibility?: TrackerBoardVisibility;
};

/**
 * Milestone 13 (F-154/c11, ADR 0076 section 3): a project a board may also move, such as one of a
 * GitHub organization's Projects: its number (the address the tracker reads it by), its node ID and
 * its title. Closed projects are listed too, marked.
 */
export type TrackerProject = {
  readonly number: number;
  readonly nodeId: string;
  readonly title: string;
  readonly closed: boolean;
};

/** A project's single-select field (its Status), with its options: IDs and names only. */
export type TrackerProjectField = {
  readonly id: string;
  readonly name: string;
  readonly options: readonly { readonly id: string; readonly name: string }[];
};

/** Which option of which field `setProjectStatus` sets on a ticket's item in a project. */
export type ProjectStatusWrite = {
  readonly projectNumber: number;
  readonly statusFieldId: string;
  readonly optionId: string;
};

/** What `setProjectStatus` did: the item's ID, and whether it added the ticket to the project first. */
export type ProjectStatusResult = { readonly itemId: string; readonly added: boolean };

/**
 * Milestone 13 (F-154, ADR 0076): who wrote a ticket or a comment. `outside` is what the tracker
 * says of the author's access to the board: `true` without it (an outsider on a public GitHub
 * repo), `false` with it, `null` or absent when it doesn't say (Linear, Jira). The adapter only
 * reports: the domain decides who is an outside author, with members' linked accounts.
 */
export type TicketAuthor = {
  readonly id: string;
  readonly name: string;
  readonly outside?: boolean | null;
};

/** The four categories every tracker's statuses map to (Linear's types, Jira's categories). */
export type TicketStatusCategory = "open" | "started" | "done" | "cancelled";

export const ticketStatusCategories: readonly TicketStatusCategory[] = ["open", "started", "done", "cancelled"];

/** A ticket's status, as a ticket carries it. */
export type TicketStatus = {
  readonly id: string;
  readonly name: string;
  readonly category: TicketStatusCategory;
};

/** One of a board's statuses (`listStatuses`). */
export type TrackerStatus = TicketStatus & {
  /**
   * The tracker's own type or category name, such as Linear's `triage`, `backlog`, `unstarted`,
   * `started`, `completed`, `canceled`. The board's default mapping reads it (spec section 3, step 2).
   */
  readonly vendorType: string;
  /** The tracker's order of the statuses on the board, lowest first. */
  readonly position: number;
};

/**
 * How an operation finds a ticket. The stable ID is preferred: a key changes when a ticket moves
 * team (Linear) or project (Jira), and the stable ID never does.
 */
export type TicketRef = { readonly externalId: ExternalTicketId } | { readonly key: TicketKey };

/** A ticket, as every tracker adapter returns it. */
export type Ticket = {
  /** The tracker's stable ID. The ticket cache is keyed by it, never by the key (ticket 14). */
  readonly externalId: ExternalTicketId;
  /** The key as of this read. */
  readonly key: TicketKey;
  readonly title: string;
  /** Markdown. Untrusted text: passed as data, never interpolated into a command. */
  readonly description: string | null;
  readonly status: TicketStatus;
  readonly url: string;
  /** Linear's scale: 1 urgent to 4 low, lower is more urgent; `null` when there's none. */
  readonly priority: number | null;
  readonly parentKey: TicketKey | null;
  readonly parentExternalId: ExternalTicketId | null;
  /** The label names. */
  readonly labels: readonly string[];
  /**
   * Who the ticket is assigned to, for the Inbox's filter and panel. `null`: nobody. Missing: the
   * adapter doesn't say (an older one), which the cache keeps as no assignee.
   */
  readonly assignee?: { readonly id: string; readonly name: string } | null;
  /**
   * Milestone 6 (F-011): the tracker's own project the ticket is in (Linear's project), which an
   * intake rule's filter can name. `null`: none. Missing: the adapter doesn't say, which the cache
   * keeps as none.
   */
  readonly trackerProject?: { readonly id: string; readonly name: string } | null;
  /** In ms since the epoch. */
  readonly updatedAt: number;
  /**
   * Milestone 6 (F-099): the acceptance criteria, as a field of its own, on a tracker whose
   * `ticketFields.acceptanceCriteria` is true. Missing on any other. Untrusted text.
   */
  readonly acceptanceCriteria?: string | null;
  /**
   * Milestone 13 (F-154): who wrote the ticket, with what the tracker says of their access.
   * `null`: the tracker doesn't name one. Missing: the adapter doesn't say (Linear, Jira).
   */
  readonly author?: TicketAuthor | null;
};

/** Another ticket, as the context names it: a parent, a child or a linked one. */
export type TicketSummary = {
  readonly externalId: ExternalTicketId;
  readonly key: TicketKey;
  readonly title: string;
  readonly url: string;
  readonly status: TicketStatus;
};

export type TicketComment = {
  readonly id: string;
  /** Markdown. Untrusted text. */
  readonly body: string;
  /**
   * The person or app that wrote it; `null` when the tracker doesn't say. Milestone 13 (F-154):
   * with `outside` where the tracker reports the author's access.
   */
  readonly author: TicketAuthor | null;
  /** The comment it replies to, in a threaded tracker. */
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
};

/** A link or file attached to a ticket: ostra's own links are found here by their URL (F-046). */
export type TicketAttachment = {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly subtitle: string | null;
};

/** An image the ticket shows, inline in its text or attached: core copies it into the workspace. */
export type TicketImage = {
  /** Fetched with `downloadFile`, which adds the credential: never handed to the runner. */
  readonly url: string;
  /** A name for the file, from the tracker or the URL. Untrusted: core sanitizes it. */
  readonly name: string;
  /** The type the tracker says, when it says. */
  readonly contentType: string | null;
};

/** Milestone 9 (F-149): where a ticket shows a file. */
export type TicketFileWhere = "description" | "comment" | "attachment";

/**
 * Milestone 9 (F-149, ADR 0070): a file the tracker holds, inline in the ticket's description or a
 * comment, or attached to it. A link attachment (a pull request, a Figma frame) is never one: it
 * stays in `attachments`, and nothing behind it is fetched (Q337).
 */
export type TicketContextFile = {
  /** Fetched with `downloadFile`, which adds the credential: never handed to the runner. */
  readonly url: string;
  /** A name for the file, from the tracker, the link's text or the URL. Untrusted: core makes it safe. */
  readonly name: string;
  /** The type the tracker says, when it says. Core tells the kind by the bytes, never by this. */
  readonly contentType: string | null;
  /** The size the tracker says, in bytes, when it says. */
  readonly size: number | null;
  readonly where: TicketFileWhere;
  /** The comment that shows it, for `where: "comment"`; `null` otherwise. */
  readonly commentId: string | null;
  /**
   * The file is in ostra's own comment, or an attachment ostra made (`OwnWrites`): core leaves it
   * out, as it leaves out ostra's own comments.
   */
  readonly byOstra: boolean;
};

/**
 * Milestone 9 (F-149): how `getTicketContext` tells ostra's own writes from people's, so a file in
 * one is `byOstra`. Core knows its own user and the markers its writes carry; an adapter compares.
 * Every string here is ostra's own, never a ticket's.
 */
export type OwnWrites = {
  /** The connection's own user (an app's), whose every comment is ostra's; `null` when it has none (an API key). */
  readonly userId: string | null;
  /** Text only ostra's own comments hold, such as the progress comment's marker line. */
  readonly commentMarkers: readonly string[];
  /** Text only the subtitle of an attachment ostra made holds (`attachFile`'s marker, F-099). */
  readonly attachmentMarkers: readonly string[];
};

/** Milestone 9: what `getTicketContext` is told beside the ticket. */
export type TicketContextOptions = {
  /** Without it, no file is `byOstra`. */
  readonly own?: OwnWrites;
};

/** Whether a comment is ostra's own: by ostra's user, or holding one of its markers. */
export const isOwnComment = (
  own: OwnWrites | undefined,
  comment: { readonly body: string; readonly author: { readonly id: string } | null },
): boolean => {
  if (own === undefined) {
    return false;
  }
  if (own.userId !== null && comment.author?.id === own.userId) {
    return true;
  }
  return own.commentMarkers.some((marker) => marker !== "" && comment.body.includes(marker));
};

/** Whether an attachment is one ostra made: its subtitle holds one of ostra's markers. */
export const isOwnAttachment = (own: OwnWrites | undefined, attachment: { readonly subtitle: string | null }): boolean => {
  const { subtitle } = attachment;
  return own !== undefined && subtitle !== null && own.attachmentMarkers.some((marker) => marker !== "" && subtitle.includes(marker));
};

const IMAGE_FILE_NAME = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i;

/** Whether a ticket's file is an image, by the type the tracker says, else by its name or URL. */
export const isImageFile = (file: { readonly url: string; readonly name: string; readonly contentType: string | null }): boolean => {
  if (file.contentType !== null && file.contentType !== "") {
    return file.contentType.toLowerCase().startsWith("image/");
  }
  if (IMAGE_FILE_NAME.test(file.name)) {
    return true;
  }
  return URL.canParse(file.url) && IMAGE_FILE_NAME.test(new URL(file.url).pathname);
};

/**
 * The files a capability lets through, in their order: every one for `all`, the images for
 * `images`, none for `none`. An adapter reads its tracker once and hands the list here.
 */
export const filesForCapability = (files: readonly TicketContextFile[], capability: TicketFilesCapability): readonly TicketContextFile[] => {
  switch (capability) {
    case "all":
      return files;
    case "images":
      return files.filter(isImageFile);
    case "none":
      return [];
    default:
      return capability satisfies never;
  }
};

/** A list of a ticket's files that takes each URL once, the first place it's shown winning. */
export const ticketFileList = (): { readonly add: (file: TicketContextFile) => void; readonly files: () => readonly TicketContextFile[] } => {
  const files: TicketContextFile[] = [];
  const seen = new Set<string>();
  return {
    add: (file) => {
      if (seen.has(file.url)) {
        return;
      }
      seen.add(file.url);
      files.push(file);
    },
    files: () => [...files],
  };
};

export type TicketLinkKind = "blocks" | "blocked-by" | "related" | "duplicate" | "duplicated-by";

export type LinkedTicket = { readonly kind: TicketLinkKind; readonly ticket: TicketSummary };

/**
 * A sub-issue, as its parent's context lists it (F-077). `open`: it isn't done or cancelled yet,
 * so the parent's page counts it as still to do.
 */
export type ChildTicket = TicketSummary & { readonly open: boolean };

/** Whether a status category is still open: neither done nor cancelled. */
export const isOpenCategory = (category: TicketStatusCategory): boolean => {
  switch (category) {
    case "open":
    case "started":
      return true;
    case "done":
    case "cancelled":
      return false;
    default:
      return category satisfies never;
  }
};

/** Everything the ticket prompt is rendered from (F-064). Every string in it is untrusted. */
export type TicketContext = {
  readonly ticket: Ticket;
  /** Oldest first. */
  readonly comments: readonly TicketComment[];
  readonly attachments: readonly TicketAttachment[];
  /** Inline images in the description and comments, then image attachments, each once. */
  readonly images: readonly TicketImage[];
  /**
   * Milestone 9 (F-149): the files the tracker holds, as the capability `ticketFiles` lets
   * through: the description's, then each comment's (oldest first), then the attachments', each
   * URL once. Empty with `ticketFiles: "none"`. `images` stays beside it, for what reads it.
   */
  readonly files: readonly TicketContextFile[];
  readonly parent: TicketSummary | null;
  readonly children: readonly ChildTicket[];
  readonly linked: readonly LinkedTicket[];
};

export type TicketQuery = {
  readonly board: BoardRef;
  readonly statusIds?: readonly string[];
  /** Inclusive, in ms since the epoch: tickets updated at or after it. Polling asks with an overlap. */
  readonly updatedSince?: number;
  /**
   * `updatedAt`: oldest change first, so a poller can move its cursor forward after each page.
   * Without it, the tracker's own order.
   */
  readonly order?: "updatedAt";
  readonly cursor?: string;
  /** At most this many per page; the adapter may send fewer. */
  readonly pageSize?: number;
  /**
   * Milestone 13 (F-154/c3): what the tracker answered each exact request with last time (GitHub's
   * `ETag`), by the key `TicketPage.validators` gave it, sent back so an unchanged list costs
   * nothing. A tracker without validators ignores it.
   */
  readonly validators?: Readonly<Record<string, string>>;
};

export type TicketPage = {
  readonly tickets: readonly Ticket[];
  readonly nextCursor: string | null;
  /**
   * Milestone 13 (F-154/c3): the validator of each request this page made, by a key the adapter
   * chooses (the request's path and query), to send back in `TicketQuery.validators`. An unchanged
   * answer (`304`) is a page with no tickets, its validator kept. Absent where the tracker has none.
   */
  readonly validators?: Readonly<Record<string, string>>;
};

/** Where `moveTicket` moves a ticket: one of the steps ticket sync maps (F-031). */
export type MoveTarget = "started" | "in-review" | "done";

/**
 * A board's status mapping, as the tracker reads it: the status ID each step moves to. The domain's
 * `boardMappingSchema` output fits this shape (this package never imports the domain, ADR 0045).
 */
export type StatusMapping = {
  readonly started: string;
  readonly inReview: string;
  readonly done: string;
};

/** The status ID a mapping names for a target. */
export const mappedStatusId = (mapping: StatusMapping, target: MoveTarget): string => {
  switch (target) {
    case "started":
      return mapping.started;
    case "in-review":
      return mapping.inReview;
    case "done":
      return mapping.done;
    default:
      return target satisfies never;
  }
};

export type MoveResult = {
  /** `false` when the ticket was already there: nothing was written. */
  readonly moved: boolean;
  readonly status: TicketStatus;
  /**
   * Milestone 11 (F-008): the transitions the move performed, in order, for the task's "On Jira"
   * rows. `[]` when nothing moved, and on a tracker that writes statuses directly (Linear).
   */
  readonly via: readonly TransitionTaken[];
};

/** How a PR's link relates to its ticket: the board's magic word, `Closes` or `Refs` (spec section 11, item 5). */
export type PullRequestLinkKind = "closes" | "references";

export type PullRequestLinkOptions = { readonly kind?: PullRequestLinkKind };

/** ostra's link to the task on the ticket (F-031). Made once per URL. */
export type TaskLink = {
  readonly url: string;
  readonly title: string;
  readonly subtitle: string | null;
};

export type NewTicket = {
  readonly title: string;
  /** Markdown. */
  readonly description: string | null;
  /**
   * Milestone 6 (F-077, F-099): the ticket this one is a sub-issue of, on the same board. Needs
   * `subIssues`; without it, a ticket with a parent is `unsupported`.
   */
  readonly parent?: TicketRef;
};

/**
 * Milestone 6 (F-099): what "Update ticket" writes. `acceptanceCriteria` only where the tracker
 * has the field (`ticketFields.acceptanceCriteria`); anywhere else it's `invalid-input`, and core
 * writes the criteria into the description.
 */
export type TicketUpdate = {
  /** Markdown. */
  readonly description: string;
  readonly acceptanceCriteria?: string;
};

/** Milestone 6 (F-099): a file a member added to a draft, attached to the ticket (`attachFile`). */
export type TicketFile = {
  /** A plain file name. Untrusted: the adapter never builds a path from it. */
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  /**
   * ostra's own line kept with the attachment (its subtitle), so `listAttachments` finds a file a
   * retry already attached. Never a member's text.
   */
  readonly marker?: string;
};

/** The file once attached: where the tracker keeps it. */
export type AttachedFile = { readonly attachmentId: string; readonly url: string };

/** Whether the tracker's own code host integration links PRs and moves statuses (F-031). */
export type CodeHostIntegration = { readonly installed: boolean; readonly name: string | null };

/** A file fetched from the tracker with the adapter's credential. */
export type DownloadedFile = { readonly bytes: Uint8Array; readonly contentType: string | null };

// ---------- webhooks ----------

/** A webhook request as the server received it, before anything trusts it. */
export type TrackerWebhookRequest = {
  /** The raw body, exactly as sent: the signature covers these bytes. */
  readonly rawBody: Uint8Array;
  /** Header names in lower case. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /**
   * The callback URL exactly as registered, which a tracker that signs it needs (Trello signs the
   * body followed by this URL, ADR 0072). The inbox passes the URL it derives from
   * `OSTRA_CORE_PUBLIC_URL` and the connection's kind and ID for every delivery. An adapter that
   * needs it and doesn't get it refuses the delivery as `bad-signature`; the others ignore it.
   * Never logged.
   */
  readonly callbackUrl?: string;
  /** The connection's webhook signing secret. Never logged. */
  readonly secret: string;
  /** The server's clock, in ms since the epoch. */
  readonly now: number;
};

export type WebhookRefusal =
  /** No signature header. */
  | "missing-signature"
  | "bad-signature"
  /** Signed, but outside the freshness window (Linear: 60 s). */
  | "stale"
  /** Not JSON, or no delivery ID. */
  | "malformed";

export type WebhookVerification =
  | {
      readonly ok: true;
      /** The vendor's delivery ID (`Linear-Delivery`, `X-Atlassian-Webhook-Identifier`). */
      readonly deliveryId: WebhookDeliveryId;
      /** SHA-256 of the signature header, hex: Linear's second claim key (spec section 4). */
      readonly signatureHash: string;
      /** When the sender says it sent it, in ms since the epoch, for the transit time; `null` if it doesn't. */
      readonly sentAt: number | null;
      /** The parsed body: still untrusted, for `parseWebhook`. */
      readonly body: unknown;
    }
  | { readonly ok: false; readonly reason: WebhookRefusal };

/** What a delivery is about, loosely: a hint to fetch the ticket by, never the ticket itself. */
export type TrackerWebhookHint = {
  /** The vendor's event name (`Issue`, `Comment`, `jira:issue_updated`). */
  readonly event: string;
  readonly subject: "ticket" | "comment" | "label" | "attachment" | "other";
  readonly action: "create" | "update" | "remove" | "other";
  /** The ticket it touches, when it touches one. */
  readonly ticketExternalId: ExternalTicketId | null;
  readonly ticketKey: TicketKey | null;
  /** The board, when the delivery names it. */
  readonly boardExternalId: string | null;
  /** The connection's own user made the change: recorded, not acted on (no echo). */
  readonly byOwnUser: boolean;
};

export type ParseWebhookInput = {
  /** `body` from a successful `verifyWebhook`. */
  readonly body: unknown;
  /** The connection's own user on the tracker, for the echo check; `null` when it has none. */
  readonly ownUserId: string | null;
};

/** A tracker user matched by email (milestone 3, F-036): the markdown in `mention` notifies them. */
export type TrackerUser = {
  readonly email: string;
  readonly userId: string;
  /** Such as Linear's `@<displayName>` link or Jira's `[~accountid:<id>]`. */
  readonly mention: string;
};

// ---------- milestone 6: agent sessions and people (F-012, ADR 0013) ----------

/**
 * A tracker's agent-session event (Linear's `AgentSessionEvent`): a person delegated or mentioned
 * the app (`created`), or wrote in the session (`prompted`). A stop is a `prompted` event with
 * `signal: "stop"`: ostra receives it, and never asks the tracker to stop anything (ADR 0013).
 */
export type AgentSessionEvent = {
  readonly sessionId: string;
  readonly action: "created" | "prompted";
  readonly ticketExternalId: ExternalTicketId;
  /** The board the ticket is on (a Linear team). */
  readonly teamExternalId: string;
  /** The person who started the session or wrote the follow-up. Matched to a member by `getUser`. */
  readonly creator: { readonly userId: string; readonly name: string; readonly email: string | null };
  /** A follow-up's text, or a mention's. Untrusted, and never logged. `null` for a plain delegation. */
  readonly prompt: string | null;
  readonly signal: "stop" | null;
  /** The comment the session hangs from, when it started from a mention or a thread. */
  readonly commentId: string | null;
};

export type AgentActivityKind = "thought" | "action" | "elicitation" | "response" | "error";

export const agentActivityKinds: readonly AgentActivityKind[] = ["thought", "action", "elicitation", "response", "error"];

/** What ostra posts into a session: its progress, a question, the final answer, or an error. */
export type AgentActivity = {
  readonly kind: AgentActivityKind;
  /** Markdown. Never logged. */
  readonly body: string;
  /** Shown until the next activity replaces it. Only a thought or an action can be ephemeral. */
  readonly ephemeral: boolean;
  /** Posting twice with one key posts once (F-046's rule): a retry finds the first. */
  readonly idempotencyKey: string;
};

/** A tracker user, by ID (`getUser`): for matching a session's creator to a member. */
export type TrackerPerson = {
  readonly userId: string;
  readonly name: string;
  /** `null` when the credential can't read it. Never logged. */
  readonly email: string | null;
  readonly active: boolean;
};

const refId = (ref: TicketRef): string => ("externalId" in ref ? ref.externalId : ref.key);

export abstract class TrackerAdapter {
  readonly kind = "tracker" as const;
  abstract readonly name: string;
  abstract readonly capabilities: TrackerCapabilities;

  readonly #context: AdapterContext;
  #plumbing: Plumbing | undefined;

  constructor(context: AdapterContext = defaultAdapterContext) {
    this.#context = context;
  }

  /** Retries, rate budgets, idempotency and the logger, shared by every adapter (ADR 0025). */
  protected get plumbing(): Plumbing {
    this.#plumbing ??= createPlumbing(this.#context, { kind: this.kind, name: this.name });
    return this.#plumbing;
  }

  /** Whether the tracker answers with the adapter's credentials. */
  abstract health(): Promise<HealthReport>;

  // ---------- milestone 1's operations, which keep their shapes ----------

  /** One ticket, by key or by its stable ID. A ticket on another board or workspace is `not-found`. */
  abstract getTicket(board: BoardRef, ref: TicketKey | TicketRef): Promise<AdapterResult<Ticket>>;

  /** A page of a board's tickets. */
  abstract listTickets(query: TicketQuery): Promise<AdapterResult<TicketPage>>;

  /** Sets a ticket's status directly. Ticket sync moves through `moveTicket`, which a Jira can do. */
  abstract updateStatus(board: BoardRef, key: TicketKey, statusId: string): Promise<AdapterResult<void>>;

  /** Adds a comment, written by ostra. */
  abstract comment(board: BoardRef, key: TicketKey, markdown: string): Promise<AdapterResult<{ readonly commentId: string }>>;

  /**
   * Links a PR to a ticket. Linking the same URL again links it once. `options.kind` (milestone 2)
   * is the board's magic word: `closes` for `Closes`, `references` for `Refs`. A tracker that
   * can't say how a link relates ignores it, as one without `magicWords` does (milestone 11);
   * without it, the tracker's default.
   */
  abstract linkPullRequest(
    board: BoardRef,
    key: TicketKey,
    pullRequestUrl: string,
    options?: PullRequestLinkOptions,
  ): Promise<AdapterResult<void>>;

  // ---------- milestone 2 ----------

  /** The boards the credential can see: Linear teams, Jira projects. */
  abstract listBoards(): Promise<AdapterResult<readonly TrackerBoard[]>>;

  /** A board's statuses, each with its category, in the tracker's order. */
  abstract listStatuses(board: BoardRef): Promise<AdapterResult<readonly TrackerStatus[]>>;

  /**
   * The ticket with its comments, attachments, images, parent, children and linked tickets
   * (F-064), and milestone 9's files (F-149): `options.own` says which writes are ostra's, so a
   * file in one is `byOstra`.
   */
  abstract getTicketContext(board: BoardRef, ref: TicketRef, options?: TicketContextOptions): Promise<AdapterResult<TicketContext>>;

  /**
   * Moves a ticket to the mapping's status for `target`. Linear sets the status; Jira walks its
   * transitions, the shortest route of at most three (`routeTo`), and answers them in `via`.
   * Already there: `moved: false`, and nothing is written. No route reaches it: `conflict`, and
   * nothing is written.
   */
  abstract moveTicket(
    board: BoardRef,
    ref: TicketRef,
    target: MoveTarget,
    mapping: StatusMapping,
  ): Promise<AdapterResult<MoveResult>>;

  /** Edits ostra's own comment in place (ADR 0047). `unsupported` without `commentEdit`. */
  abstract updateComment(board: BoardRef, ref: TicketRef, commentId: string, markdown: string): Promise<AdapterResult<void>>;

  /** Links the task on the ticket, once per URL: linking it again returns the same attachment. */
  abstract linkTask(board: BoardRef, ref: TicketRef, link: TaskLink): Promise<AdapterResult<{ readonly attachmentId: string }>>;

  /** Creates a ticket on the board (F-097, "Create ticket"). */
  abstract createTicket(board: BoardRef, ticket: NewTicket): Promise<AdapterResult<Ticket>>;

  /** Whether the tracker's own GitHub integration is installed for the board's workspace. */
  abstract detectCodeHostIntegration(board: BoardRef): Promise<AdapterResult<CodeHostIntegration>>;

  /**
   * Fetches a ticket's file (one of `getTicketContext`'s `images` or `files`, or of `filesInText`)
   * with the adapter's credential, which never leaves the server: it goes only to the tracker's
   * own API or file host, and at most one hop, to the tracker's own storage, without the
   * credential (milestone 13: GitHub Issues reads the issue again for an image's signed URL, then
   * fetches that with none). No other redirect is followed. Over `maxBytes` is `invalid-input`,
   * and nothing more is read.
   */
  abstract downloadFile(url: string, maxBytes: number): Promise<AdapterResult<DownloadedFile>>;

  /**
   * Milestone 9 (F-149, ADR 0057 amended): the files a piece of the tracker's text names, such as
   * a follow-up's comment, read the way `getTicketContext` reads a comment, in order, each URL
   * once: `where: "comment"`, no comment ID, never `byOstra`. Pure: nothing is fetched. `[]` with
   * `ticketFiles: "none"`, and on an adapter that doesn't override it. The text is never logged.
   */
  filesInText(markdown: string): readonly TicketContextFile[] {
    this.plumbing.logger.debug("filesInText is not supported", { length: markdown.length });
    return [];
  }

  /**
   * Checks a delivery's signature and freshness, and reads its delivery ID. Pure: no call is made,
   * so the server can answer within the sender's deadline (ADR 0013). A tracker without the
   * `webhooks` capability refuses every delivery as `bad-signature`.
   */
  abstract verifyWebhook(request: TrackerWebhookRequest): WebhookVerification;

  /** Reads a verified body loosely into a hint. A delivery it can't read is `invalid-response`. */
  abstract parseWebhook(input: ParseWebhookInput): AdapterResult<TrackerWebhookHint>;

  /**
   * F-153 (spec section 5.2, ADR 0072): makes sure the board has a webhook pointing at
   * `callbackUrl`, and answers it. Idempotent: the credential's webhooks are listed, and the one
   * whose callback URL and model match is returned (`created: false`), or one is made
   * (`created: true`). The tracker's own creation check (Trello's `HEAD`) is the tracker's
   * business. Needs `webhookRegistration`; without it, and on an adapter that doesn't override
   * it, `unsupported`. The URL is never logged.
   */
  ensureBoardWebhook(board: BoardRef, callbackUrl: string): Promise<AdapterResult<{ readonly webhookId: string; readonly created: boolean }>> {
    this.plumbing.logger.debug("ensureBoardWebhook is not supported", { board: board.externalId, present: callbackUrl !== "" });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't register a webhook`));
  }

  /**
   * Deletes the board's webhook that points at `callbackUrl`; none is `not-found`. Needs
   * `webhookRegistration`; without it, and on an adapter that doesn't override it, `unsupported`.
   */
  removeBoardWebhook(board: BoardRef, callbackUrl: string): Promise<AdapterResult<void>> {
    this.plumbing.logger.debug("removeBoardWebhook is not supported", { board: board.externalId, present: callbackUrl !== "" });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't remove a webhook`));
  }

  /**
   * Milestone 3 (F-036): the board's users with these emails, each with the markdown that mentions
   * them. An email with no user is left out, never an error. Needs the capability `mentions`;
   * without it, `unsupported`. The emails are never logged.
   */
  findUsersByEmail(board: BoardRef, emails: readonly string[]): Promise<AdapterResult<readonly TrackerUser[]>> {
    this.plumbing.logger.debug("findUsersByEmail is not supported", { board: board.externalId, count: emails.length });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't find users by email`));
  }

  /**
   * Milestone 11 (F-008, spec section 5.2): the board's workflow, its statuses and the transitions
   * between them (global ones `from: "any"`), for the mapping's `by …` lines and warnings
   * (`reachability`). `readable: false`, with the statuses alone, when the credential can't read
   * the graph. Needs `statusGraph`; without it, and on an adapter that doesn't override it,
   * `unsupported`.
   */
  readWorkflow(board: BoardRef): Promise<AdapterResult<TrackerWorkflow>> {
    this.plumbing.logger.debug("readWorkflow is not supported", { board: board.externalId });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't read a workflow`));
  }

  /**
   * Milestone 13 (F-154, ADR 0076 section 3): makes these labels on the board, for a tracker whose
   * step statuses are labels (GitHub Issues' "Create step labels"), and answers each as the status
   * it is. A label the board has already is answered, not made twice. On an adapter that doesn't
   * override it, `unsupported`. The names are never logged.
   */
  createLabels(board: BoardRef, names: readonly string[]): Promise<AdapterResult<readonly TrackerStatus[]>> {
    this.plumbing.logger.debug("createLabels is not supported", { board: board.externalId, count: names.length });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't create labels`));
  }

  /**
   * Milestone 13 (F-154/c11, ADR 0076 section 3): the projects a board may also move (a GitHub
   * organization's Projects). On an adapter that doesn't override it, and where the tracker can't
   * reach any (a personal account's installation), `unsupported`.
   */
  listProjects(board: BoardRef): Promise<AdapterResult<readonly TrackerProject[]>> {
    this.plumbing.logger.debug("listProjects is not supported", { board: board.externalId });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no projects`));
  }

  /** A project's single-select fields and their options (`listProjects`'s note). */
  listProjectFields(board: BoardRef, projectNumber: number): Promise<AdapterResult<readonly TrackerProjectField[]>> {
    this.plumbing.logger.debug("listProjectFields is not supported", { board: board.externalId, projectNumber });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no projects`));
  }

  /**
   * Sets the ticket's item in a project to an option of its single-select field, adding the ticket
   * to the project first when it isn't there. Idempotent: an item already at the option is set
   * again, which changes nothing. `unsupported` as `listProjects`.
   */
  setProjectStatus(board: BoardRef, ref: TicketRef, write: ProjectStatusWrite): Promise<AdapterResult<ProjectStatusResult>> {
    this.plumbing.logger.debug("setProjectStatus is not supported", { board: board.externalId, ticket: "externalId" in ref ? ref.externalId : ref.key, projectNumber: write.projectNumber });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no projects`));
  }

  // ---------- milestone 6 (spec section 5.2): each `unsupported` until an adapter has it ----------

  /**
   * Reads a verified delivery's body as an agent-session event, loosely: the tracker owns the
   * format, so unknown fields are tolerated. A body that isn't one is `invalid-response`. Pure.
   * Needs `agentSessions`.
   */
  parseAgentSessionEvent(body: unknown): AdapterResult<AgentSessionEvent> {
    this.plumbing.logger.debug("parseAgentSessionEvent is not supported", { present: body !== undefined });
    return adapterError("unsupported", `${this.name} has no agent sessions`);
  }

  /** Posts an activity into a session, once per `idempotencyKey`. Needs `agentSessions`. */
  postAgentActivity(sessionId: string, activity: AgentActivity): Promise<AdapterResult<{ readonly activityId: string }>> {
    this.plumbing.logger.debug("postAgentActivity is not supported", { sessionId, kind: activity.kind });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no agent sessions`));
  }

  /** Sets the session's link to the task in ostra. Needs `agentSessionLink`. */
  setAgentSessionLink(sessionId: string, url: string): Promise<AdapterResult<void>> {
    this.plumbing.logger.debug("setAgentSessionLink is not supported", { sessionId, present: url !== "" });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't link an agent session`));
  }

  /** A tracker user by ID; an unknown one is `not-found`. */
  getUser(userId: string): Promise<AdapterResult<TrackerPerson>> {
    this.plumbing.logger.debug("getUser is not supported", { userId });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't read a user`));
  }

  /** Writes a draft's description (and, where the tracker has the field, its criteria) to the ticket (F-099). */
  updateTicket(board: BoardRef, ref: TicketRef, update: TicketUpdate): Promise<AdapterResult<void>> {
    this.plumbing.logger.debug("updateTicket is not supported", { board: board.externalId, ticket: refId(ref), criteria: update.acceptanceCriteria !== undefined });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't update a ticket`));
  }

  /** Attaches a file to the ticket. Needs `attachments`. The bytes and the name are never logged. */
  attachFile(board: BoardRef, ref: TicketRef, file: TicketFile): Promise<AdapterResult<AttachedFile>> {
    this.plumbing.logger.debug("attachFile is not supported", { board: board.externalId, ticket: refId(ref), bytes: file.bytes.length });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't attach a file`));
  }

  /**
   * The ticket's attachments, each with the subtitle `attachFile`'s marker set (F-099): how a retry
   * finds a file it already attached. Needs `attachments`.
   */
  listAttachments(board: BoardRef, ref: TicketRef): Promise<AdapterResult<readonly TicketAttachment[]>> {
    this.plumbing.logger.debug("listAttachments is not supported", { board: board.externalId, ticket: refId(ref) });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't list a ticket's attachments`));
  }
}
