import type { ExternalTicketId, TicketKey, WebhookDeliveryId } from "@ostra/protocol";

import { createPlumbing, defaultAdapterContext } from "../common/context.ts";
import type { AdapterContext, Plumbing } from "../common/context.ts";
import { adapterError, ok } from "../common/result.ts";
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
  /**
   * Milestone 14 (F-158, ADR 0077 section 1): where the board's statuses come from, for a tracker
   * that has both (GitHub Issues): `statuses`, the tracker's own (GitHub's issue statuses, mapped by
   * category), or `labels`, its step labels (`stepLabels`). Absent: `labels`, as a milestone 13
   * board. Every other adapter ignores it.
   */
  readonly statusSource?: TrackerStatusSource;
  /**
   * Milestone 14 (F-161, ADR 0077 section 4): the board's filter, for a tracker that declares
   * `boardFilter`. ostra decides which tickets match it; the adapter may narrow what it lists by a
   * label every match carries. Absent: every ticket of the board. Every other adapter ignores it.
   */
  readonly filter?: BoardFilter;
  /**
   * Milestone 14 (F-159, ADR 0077 section 2): the field a ticket's `priority` comes from, for a
   * tracker whose priority is one of its fields (GitHub's issue fields). Absent: no priority, as a
   * milestone 13 board. Every other adapter ignores it: Linear and Jira have their own.
   */
  readonly priorityField?: PriorityField;
};

/** Milestone 14 (F-158): where a board's statuses come from (`BoardRef.statusSource`). */
export type TrackerStatusSource = "statuses" | "labels";

export const trackerStatusSources: readonly TrackerStatusSource[] = ["statuses", "labels"];

/**
 * Milestone 14 (F-161, ADR 0077 section 4): a board's filter, as a tracker reads it. The domain's
 * ticket conditions (`TicketConditions`, one schema for a board's filter and an intake rule's) fit
 * this shape, as its board mapping fits `StatusMapping`: this package never imports the domain
 * (ADR 0045), so only what an adapter reads is named here. ostra, never the adapter, decides
 * whether a ticket matches every condition.
 */
export type BoardFilter = {
  /**
   * Labels a ticket carries, `any` or `all` of them. With `all`, every match carries each one, so
   * the adapter may list by one of them, and puts them on a ticket it makes on the board.
   */
  readonly labels?: { readonly mode: "any" | "all"; readonly names: readonly string[] } | null;
};

/** Milestone 14 (F-159): ostra's priority scale, Linear's: 1 urgent, 2 high, 3 medium, 4 low. */
export type TicketPriority = 1 | 2 | 3 | 4;

/**
 * Milestone 14 (F-159, ADR 0077 section 2): a single-select field that holds a ticket's priority,
 * by its name, and each of its options' place on ostra's scale, by the option's name. A ticket whose
 * value names no option here has no priority.
 */
export type PriorityField = {
  readonly name: string;
  readonly options: Readonly<Record<string, TicketPriority>>;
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

/** A project's field, with its options for single-select fields: IDs and names only. */
export type TrackerProjectField = {
  readonly id: string;
  readonly name: string;
  /**
   * Milestone 14 (F-165): the field's data type, as the tracker names it (`single_select`,
   * `iteration`, `text`, `number`, `date`, …). Absent on milestone 13 callers that only list
   * single-selects.
   */
  readonly dataType?: string;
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

/**
 * A person on a ticket, as the tracker names them: its ID for the person, and the name it shows.
 * On GitHub the name is the login, by which it assigns and mentions them.
 */
export type TicketPerson = { readonly id: string; readonly name: string };

/** Milestone 14 (F-160): a ticket's type, as the tracker names it: a GitHub issue type, a Jira issue type. */
export type TicketType = { readonly id: string; readonly name: string };

/** Milestone 14 (F-159): the kinds of value a ticket's field holds (GitHub's issue field types). */
export type TicketFieldType = "text" | "date" | "single_select" | "multi_select" | "number";

export const ticketFieldTypes: readonly TicketFieldType[] = ["text", "date", "single_select", "multi_select", "number"];

/**
 * Milestone 14 (F-159): a field's value, as its type holds it: text, a date as `YYYY-MM-DD`, a
 * number, a single-select's option by name, a multi-select's options by name. `null`: unset.
 */
export type TicketFieldValue =
  | { readonly type: "text"; readonly value: string | null }
  | { readonly type: "date"; readonly value: string | null }
  | { readonly type: "number"; readonly value: number | null }
  | { readonly type: "single_select"; readonly value: string | null }
  | { readonly type: "multi_select"; readonly value: readonly string[] | null };

/** Milestone 14 (F-159): a value `setTicketFields` writes to the field of this name. */
export type TicketFieldWrite = TicketFieldValue & { readonly name: string };

/**
 * Milestone 14 (F-159, ADR 0077 section 2): one of a ticket's fields, as the tracker shows it.
 * `visible: false`: the tracker hides the value from ostra (a Restricted field on a public GitHub
 * repo), so it's unknown, never empty, and its `value` is `null`. Absent: the value is seen.
 */
export type TicketField = TicketFieldWrite & { readonly visible?: boolean };

/**
 * Milestone 14 (F-165, ADR 0077 section 8): a Project field's value on a ticket's item, read
 * loosely, as the tracker owns the format: a single-select by its option's name, an iteration by
 * its title, a date as `YYYY-MM-DD`, a number and text as given, any other shape as its text.
 * `null`: unset.
 */
export type ProjectFieldValue = {
  readonly projectNumber: number;
  /** The field's name, as the Project shows it. */
  readonly field: string;
  readonly value: string | number | null;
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
   * adapter doesn't say (an older one), which the cache keeps as no assignee. Milestone 14: the
   * first of `assignees`, for older callers.
   */
  readonly assignee?: TicketPerson | null;
  /**
   * Milestone 14 (F-164, ADR 0077 section 5): every assignee, in the tracker's order (GitHub
   * allows ten; Linear and Jira give one), `assignee` being the first. `[]`: nobody. Missing: the
   * adapter doesn't say, and `assignee` is all there is.
   */
  readonly assignees?: readonly TicketPerson[];
  /**
   * Milestone 14 (F-160, ADR 0077 section 3): the ticket's type, on a tracker that declares
   * `ticketTypes` (GitHub's issue types, Jira's). `null`: none. Missing on any other tracker.
   * Untrusted text.
   */
  readonly type?: TicketType | null;
  /**
   * Milestone 14 (F-159, ADR 0077 section 2): the ticket's fields beside its text (GitHub's issue
   * fields), each with its value, in the tracker's order. A value the tracker hides from ostra is
   * `visible: false`, never empty. Missing: the tracker has no fields (Linear, Jira). Untrusted text.
   */
  readonly fields?: readonly TicketField[];
  /**
   * Milestone 14 (F-165, ADR 0077 section 8): the values of the picked Projects' fields on the
   * ticket, which `listProjectItems` reads and core joins to the ticket. Missing: none read.
   */
  readonly projectFields?: readonly ProjectFieldValue[];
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
  /**
   * Milestone 14 (F-160, ADR 0077 section 3): the new ticket's type by name (a refine draft's child
   * type, such as `"Task"`). Ignored on a tracker without `ticketTypes`.
   */
  readonly type?: string;
  /**
   * Milestone 14 (F-159, ADR 0077 section 2): field values to set on the new ticket (a refine
   * draft's Priority). Ignored on a tracker without fields.
   */
  readonly fields?: readonly TicketFieldWrite[];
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

// ---------- milestone 14: GitHub Issues, complete (ADR 0077 section 10, spec section 5.2) ----------

/**
 * Milestone 14 (F-158, ADR 0077 section 1): what `probeStatuses` found. `available`: the board has
 * the tracker's own statuses (GitHub answered its repo's issue statuses), each mapped by its
 * category as `listStatuses` lists them on a board whose `statusSource` is `statuses`. Not
 * available: the board keeps its step labels.
 */
export type StatusProbe = { readonly available: true; readonly statuses: readonly TrackerStatus[] } | { readonly available: false };

/**
 * Milestone 14 (F-159): where `listFields`' definitions come from: `defined`, the tracker's own
 * (GitHub's, with the organization's "Issue Fields: read"); `seen`, the fields and options seen on
 * the board's tickets, which core passes in (Q389).
 */
export type TrackerFieldSource = "defined" | "seen";

/** Milestone 14 (F-159): a field a board's tickets may carry: its name, its type, and a select's options. */
export type TrackerFieldDefinition = {
  readonly name: string;
  readonly type: TicketFieldType;
  /** A select field's options by name, in the tracker's order (a priority field maps by it); `[]` for any other type. */
  readonly options: readonly string[];
};

/** Milestone 14 (F-159): `listFields`' answer. */
export type TrackerFields = { readonly source: TrackerFieldSource; readonly fields: readonly TrackerFieldDefinition[] };

/**
 * Milestone 14 (F-159): what `setTicketFields` read back: the ticket's fields after the write, and
 * the names of those whose value the tracker didn't keep (GitHub drops a write it won't take).
 */
export type FieldsWritten = { readonly fields: readonly TicketField[]; readonly dropped: readonly string[] };

/**
 * Milestone 14 (F-163, F-164, ADR 0077 sections 5 and 7): what a member is known by, which
 * `mentionFor` matches to the tracker's user. Core fills it from the member's verified addresses and
 * linked accounts (`driverIdentity`). Never logged.
 */
export type MemberIdentities = {
  /** The member's verified addresses: Linear and Jira match a user by one (`findUsersByEmail`). */
  readonly emails: readonly string[];
  /** The member's verified GitHub link (F-119), or `null` without one: GitHub Issues matches by it alone. */
  readonly github: { readonly userId: string; readonly login: string } | null;
};

/** Milestone 14 (F-163, F-164): the tracker's user `mentionFor` matched a member to, which `assignTicket` takes. */
export type TrackerUserMatch = {
  /** The tracker's ID for the user, as a ticket's `assignees` name them. */
  readonly userId: string;
  /**
   * The tracker's name for the user, as a ticket's `assignees` name them, where the match knows it:
   * GitHub's login, by which it assigns. `null` for a match by address.
   */
  readonly name: string | null;
  /** Markdown that mentions the user, which notifies them: `@login`, Linear's profile link, Jira's `[~accountid:…]`. */
  readonly mention: string;
};

/** Milestone 14 (F-164, ADR 0077 section 5): whom `assignTicket` adds to a ticket. */
export type AssignRequest = {
  /** The users to add, as `mentionFor` matched them. */
  readonly add: readonly TrackerUserMatch[];
  /**
   * On a tracker whose tickets take one assignee (Linear, Jira): an add takes the place of the one
   * there only with it (the board's setting, spec section 5.4); without it, the one there stays and
   * the user's outcome is `kept`. A tracker with several assignees never removes anyone, and
   * ignores it.
   */
  readonly replace?: boolean;
};

/**
 * Milestone 14 (F-164): what came of one user `assignTicket` was asked to add. `added`: assigned by
 * this call. `already`: assigned before it, so nothing was written for them. `kept`: the tracker
 * takes one assignee and another holds it, so they stay and this user isn't assigned. `dropped`:
 * written, but the tracker didn't keep it (GitHub drops an assignee it won't take).
 */
export type AssignOutcome = "added" | "already" | "kept" | "dropped";

export const assignOutcomes: readonly AssignOutcome[] = ["added", "already", "kept", "dropped"];

/** Milestone 14 (F-164): `assignTicket`'s answer, read back from the tracker after the write. */
export type AssignResult = {
  /** The ticket's assignees after the call, in the tracker's order. */
  readonly assignees: readonly TicketPerson[];
  /** Each user asked for, in the order asked, with what came of them. */
  readonly outcomes: readonly { readonly userId: string; readonly outcome: AssignOutcome }[];
};

/** Milestone 14 (F-162): a comment on a ticket, as `react` finds it. */
export type TicketCommentRef = { readonly ticket: TicketRef; readonly commentId: string };

/** Milestone 14 (F-162, ADR 0077 section 6): what ostra reacts to a comment with: 👀, it read the command. */
export type TicketReaction = "eyes";

/** Milestone 14 (F-165): one of a Project's items that is an issue of the board, with the fields asked for. */
export type ProjectItem = {
  /** The ticket's stable ID, by which core joins the item to its cached ticket. */
  readonly ticketExternalId: ExternalTicketId;
  readonly fields: readonly ProjectFieldValue[];
};

/**
 * Milestone 14 (F-165, ADR 0077 section 8): `listProjectItems`' answer. `changed: false`: the
 * tracker answered the validator as unchanged (GitHub's `304`), so nothing was read. Otherwise
 * every item for the board, across the tracker's pages, and the validator to send next time.
 */
export type ProjectItems =
  | { readonly changed: false }
  | { readonly changed: true; readonly items: readonly ProjectItem[]; readonly validator: string | null };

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

  // ---------- milestone 14 (ADR 0077 section 10): each `unsupported` until an adapter has it ----------

  /**
   * F-158 (ADR 0077 section 1): whether the board has the tracker's own statuses beside its step
   * labels (GitHub's issue statuses: a `200` lists them, a `404` has none), each mapped by its
   * category as `listStatuses` lists them on a `statuses` board. Run on attaching a board and on
   * each connection check. On an adapter that doesn't override it, `unsupported`: Linear's and
   * Jira's statuses are their own.
   */
  probeStatuses(board: BoardRef): Promise<AdapterResult<StatusProbe>> {
    this.plumbing.logger.debug("probeStatuses is not supported", { board: board.externalId });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no statuses to probe`));
  }

  /** F-160 (ADR 0077 section 3): the board's ticket types, in the tracker's order. Needs `ticketTypes`. */
  listTicketTypes(board: BoardRef): Promise<AdapterResult<readonly TicketType[]>> {
    this.plumbing.logger.debug("listTicketTypes is not supported", { board: board.externalId });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no ticket types`));
  }

  /**
   * F-159 (ADR 0077 section 2): the fields the board's tickets may carry, for a priority field and
   * filters: the tracker's own definitions where the credential reads them (`source: "defined"`),
   * else those in `seen`, the fields on the board's cached tickets that core passes in
   * (`source: "seen"`). On an adapter that doesn't override it, `unsupported`. Never logged.
   */
  listFields(board: BoardRef, seen?: readonly TicketField[]): Promise<AdapterResult<TrackerFields>> {
    this.plumbing.logger.debug("listFields is not supported", { board: board.externalId, seen: seen?.length ?? 0 });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no ticket fields`));
  }

  /**
   * F-159: writes these fields' values to the ticket (a refine draft's Priority), and reads them
   * back: a value the tracker didn't keep is in `dropped`, never retried here. On an adapter that
   * doesn't override it, `unsupported`. The values are never logged.
   */
  setTicketFields(board: BoardRef, ref: TicketRef, values: readonly TicketFieldWrite[]): Promise<AdapterResult<FieldsWritten>> {
    this.plumbing.logger.debug("setTicketFields is not supported", { board: board.externalId, ticket: refId(ref), count: values.length });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't write a ticket's fields`));
  }

  /**
   * F-164 (ADR 0077 section 5): adds these users as the ticket's assignees and reads the ticket
   * back, never removing anyone (but with `replace` on a one-assignee tracker), and answers what
   * came of each. Needs `assign`; without it, `unsupported`.
   */
  assignTicket(board: BoardRef, ref: TicketRef, request: AssignRequest): Promise<AdapterResult<AssignResult>> {
    this.plumbing.logger.debug("assignTicket is not supported", { board: board.externalId, ticket: refId(ref), count: request.add.length });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't assign a ticket`));
  }

  /**
   * F-162 (ADR 0077 section 6): reacts to a person's comment, once however often it's asked: 👀
   * says ostra read the command in it. Needs `commentCommands`; without it, `unsupported`.
   */
  react(board: BoardRef, comment: TicketCommentRef, reaction: TicketReaction): Promise<AdapterResult<void>> {
    this.plumbing.logger.debug("react is not supported", { board: board.externalId, ticket: refId(comment.ticket), commentId: comment.commentId, reaction });
    return Promise.resolve(adapterError("unsupported", `${this.name} can't react to a comment`));
  }

  /**
   * F-165 (ADR 0077 section 8): the board's tickets among a Project's items, with these fields'
   * values (by the IDs `listProjectFields` gave), across the tracker's pages. `validator` is what
   * the last answer gave, so an unchanged Project costs nothing (`changed: false`). On an adapter
   * that doesn't override it, and where the tracker can't reach the Project (a personal account's
   * installation), `unsupported`.
   */
  listProjectItems(board: BoardRef, projectNumber: number, fieldIds: readonly string[], validator: string | null): Promise<AdapterResult<ProjectItems>> {
    this.plumbing.logger.debug("listProjectItems is not supported", { board: board.externalId, projectNumber, fields: fieldIds.length, validator: validator !== null });
    return Promise.resolve(adapterError("unsupported", `${this.name} has no projects`));
  }

  /**
   * F-163 (ADR 0077 section 7): the tracker's user a member is known as, with the markdown that
   * mentions them; `null` when nobody matches, never an error. The base matches by address through
   * `findUsersByEmail`, the member's addresses in order, so it needs `mentions` as that does (Linear,
   * Jira); a tracker that knows people by a linked account (GitHub, by the member's login)
   * overrides it. The identities are never logged.
   */
  async mentionFor(board: BoardRef, identities: MemberIdentities): Promise<AdapterResult<TrackerUserMatch | null>> {
    const found = await this.findUsersByEmail(board, identities.emails);
    if (!found.ok) {
      return found;
    }
    const key = (email: string): string => email.trim().toLowerCase();
    const byEmail = new Map(found.value.map((user) => [key(user.email), user]));
    const user = identities.emails.map((email) => byEmail.get(key(email))).find((match) => match !== undefined) ?? found.value[0];
    return ok(user === undefined ? null : { userId: user.userId, name: null, mention: user.mention });
  }
}
