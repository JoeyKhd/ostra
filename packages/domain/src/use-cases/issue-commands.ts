import type { TrackerBoardVisibility } from "@ostra/adapter-sdk";
import type { MemberId, TaskId } from "@ostra/protocol";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope, ProjectAccessInfo } from "../access.ts";
import type { TaskStateName } from "../lifecycles/task.ts";

// Issue commands (milestone 14, F-162, ADR 0077 section 6; Q391, Q392, Q393): `/ostra` and `@ostra`
// in a comment on a GitHub issue (and shared with F-053's PR comments). All comment text is
// untrusted data: parsed in linear time with no code execution, code fences ignored, mid-sentence
// mentions ignored, and never logged.

/** The two prefixes that invoke ostra in a comment: `/` is taught (Q393); `@` stays supported. */
export type IssueCommandTrigger = "/" | "@";

/** What kind of command was written: `code` (default), `refine`, or `review` (refused on an issue per Q392). */
export type IssueCommandVerb = "code" | "refine" | "review";

export type ParsedIssueCommand = {
  readonly trigger: IssueCommandTrigger;
  readonly verb: IssueCommandVerb;
  /** The prompt text after the trigger and any leading `refine`/`review` verb, trimmed. Untrusted: never logged. */
  readonly text: string;
  /** The full text after the trigger (before stripping a leading verb), trimmed. Shared with PR comments (`ostraMentionText`). */
  readonly rawText: string;
};

/** A command at the start of a line: `/ostra` or `@ostra`, not followed by word chars or `-`. */
const COMMAND_LINE = /^[ \t]*([/@])ostra(?![\w-])[ \t:,]*(.*)$/i;

/** Opening or closing Markdown code fence: up to 3 leading spaces, 3+ backticks or tildes. */
const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})/;

/** Leading `refine` or `review` verb (Q392), separated from any following text. */
const LEADING_VERB = /^(refine|review)(?![\w-])[ \t:,]*(.*)$/is;

/**
 * Parses `/ostra` or `@ostra` from a comment body (F-162/c1, F-053). The trigger must appear at
 * the start of the comment (after whitespace) or on a line of its own, never inside a Markdown
 * code fence (```` ``` ```` or `~~~`) and never mid-sentence. Recognizes `refine` and `review` as
 * the first word (Q392). Linear time on any input, including 64 KiB bodies. Pure.
 */
export const parseIssueCommand = (body: string): ParsedIssueCommand | null => {
  const lines = body.split(/\r?\n/);
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (fenceChar !== null) {
      // A closing fence uses the same character, at least as many repetitions, and only trailing spaces.
      const trimmed = line.replace(/^[ ]{0,3}/, "");
      if (trimmed.startsWith(fenceChar.repeat(fenceLen))) {
        let count = 0;
        while (count < trimmed.length && trimmed[count] === fenceChar) {
          count += 1;
        }
        if (trimmed.slice(count).trim() === "") {
          fenceChar = null;
          fenceLen = 0;
        }
      }
      continue;
    }

    const open = FENCE_OPEN.exec(line);
    if (open?.[1] !== undefined) {
      const marker = open[1];
      const ch = marker.startsWith("~") ? "~" : "`";
      // CommonMark: backtick info strings cannot contain backticks (avoids treating inline ```` ```foo``` ```` as a fence).
      const info = line.slice(open[0].length);
      if (ch === "~" || !info.includes("`")) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
    }

    const match = COMMAND_LINE.exec(line);
    if (match === null) {
      continue;
    }
    const trigger: IssueCommandTrigger = match[1] === "/" ? "/" : "@";
    const rest = match[2] ?? "";
    const after = [rest, ...lines.slice(i + 1)].join("\n").trim();
    const rawText = after === "" ? lines.slice(0, i).join("\n").trim() : after;
    const verbMatch = LEADING_VERB.exec(rawText);
    if (verbMatch?.[1] !== undefined) {
      const verbLower = verbMatch[1].toLowerCase();
      const verb: IssueCommandVerb = verbLower === "refine" ? "refine" : "review";
      return { trigger, verb, text: (verbMatch[2] ?? "").trim(), rawText };
    }
    return { trigger, verb: "code", text: rawText, rawText };
  }

  return null;
};

// ---------- deciding what to do with a parsed command (ADR 0077 section 6, Q391, Q392) ----------

/** GitHub `author_association` values that represent access to the repository (Q391). */
export const REPO_ACCESS_ASSOCIATIONS = ["OWNER", "MEMBER", "COLLABORATOR"] as const;

const REPO_ACCESS_SET: ReadonlySet<string> = new Set(REPO_ACCESS_ASSOCIATIONS);

/** Whether a GitHub `author_association` holds repo access (OWNER, MEMBER, or COLLABORATOR). */
export const hasRepoAccessAssociation = (association: string | null): boolean =>
  association !== null && REPO_ACCESS_SET.has(association.trim().toUpperCase());

export type IssueCommenter = {
  readonly githubUserId: string;
  /** True when the comment was authored by ostra's own App/bot user (echo). */
  readonly isOwnUser?: boolean;
  /** True when the commenter is a GitHub bot account. */
  readonly isBot?: boolean;
  /** GitHub's `author_association` (`OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `NONE`, ...). */
  readonly association: string | null;
  /** Whether the adapter reported the commenter as outside the repo (`TicketAuthor.outside`). */
  readonly outside: boolean | null;
  /** True when the GitHub account is already linked to a user in *another* organization (not this one). */
  readonly linkedInOtherOrg?: boolean;
};

/** A task on the ticket in the board's project, as `decideIssueCommand` reads it. */
export type IssueCommandTask = {
  readonly id: TaskId;
  readonly kind: "code" | "refine" | "review";
  readonly state: TaskStateName;
  readonly driverMemberId: MemberId | null;
};

export type DecideIssueCommandInput = {
  readonly command: ParsedIssueCommand;
  readonly commenter: IssueCommenter;
  /** The active member in the board's organization whose verified GitHub link matches, or `null`. */
  readonly member: MemberScope | null;
  readonly project: ProjectAccessInfo;
  readonly ticket: {
    /** When ostra last replied "link your account" on this issue (Q391: once per issue). */
    readonly commandReplyAt: Date | number | null;
  };
  /** The ticket's active (non-finished) task in this project, if any. */
  readonly liveTask: IssueCommandTask | null;
  /** The ticket's most recent finished task (`stopped`, `merged`, `done`) in this project, when there is no live task. */
  readonly finishedTask?: IssueCommandTask | null;
  readonly repoVisibility: TrackerBoardVisibility | null;
};

export type IssueCommandIgnoreReason =
  | "own-comment"
  | "bot"
  | "outside-author"
  | "not-a-member"
  | "no-project-access"
  | "already-replied-unlinked"
  | "review-not-supported"
  | "not-driver";

export type IssueCommandDecision =
  | { readonly kind: "start"; readonly taskKind: "code" | "refine"; readonly memberId: MemberId; readonly text: string }
  | { readonly kind: "message"; readonly taskId: TaskId; readonly memberId: MemberId; readonly text: string }
  | { readonly kind: "reopen"; readonly taskId: TaskId; readonly memberId: MemberId; readonly text: string }
  | { readonly kind: "reply-link-your-account"; readonly reason: "unlinked-with-access" }
  | { readonly kind: "ignore"; readonly reason: IssueCommandIgnoreReason };

const FINISHED_TASK_STATES: ReadonlySet<TaskStateName> = new Set(["stopped", "merged", "done"]);

/** Whether a task state is live (neither stopped, merged, nor done). */
export const isLiveTaskState = (state: TaskStateName): boolean => !FINISHED_TASK_STATES.has(state);

/**
 * Decides what ostra does for a parsed issue command (F-162/c1, c4; ADR 0077 section 6; Q391, Q392).
 * Pure: core reacts 👀 on `start`, `message`, or `reopen`, posts the one-time link reply on
 * `reply-link-your-account`, and writes nothing to GitHub on `ignore` (audit entry only).
 */
export const decideIssueCommand = (input: DecideIssueCommandInput): IssueCommandDecision => {
  const { command, commenter, member, project, ticket, liveTask, finishedTask } = input;

  if (commenter.isOwnUser === true) {
    return { kind: "ignore", reason: "own-comment" };
  }
  if (commenter.isBot === true) {
    return { kind: "ignore", reason: "bot" };
  }

  // Unlinked or non-member commenter (Q391).
  if (member === null) {
    if (commenter.linkedInOtherOrg === true) {
      return { kind: "ignore", reason: "not-a-member" };
    }
    if (commenter.outside !== true && hasRepoAccessAssociation(commenter.association)) {
      return ticket.commandReplyAt === null
        ? { kind: "reply-link-your-account", reason: "unlinked-with-access" }
        : { kind: "ignore", reason: "already-replied-unlinked" };
    }
    return { kind: "ignore", reason: commenter.outside === true ? "outside-author" : "not-a-member" };
  }

  // Linked member: must belong to the board's organization and be able to open the project.
  const access = requireProjectAccess(member, project, "read");
  if (!access.ok) {
    return { kind: "ignore", reason: member.organizationId !== project.organizationId ? "not-a-member" : "no-project-access" };
  }

  // Q392: `/ostra review` is refused on an issue, since review is for pull requests.
  if (command.verb === "review") {
    return { kind: "ignore", reason: "review-not-supported" };
  }

  // Live task: steer when the member may steer it (F-024: its driver, or anyone when there is no driver).
  if (liveTask !== null && isLiveTaskState(liveTask.state)) {
    if (liveTask.driverMemberId !== null && liveTask.driverMemberId !== member.memberId) {
      return { kind: "ignore", reason: "not-driver" };
    }
    return { kind: "message", taskId: liveTask.id, memberId: member.memberId, text: command.rawText };
  }

  // Finished task of the same kind: reopen with the comment's text. A finished refine task followed
  // by `/ostra ...` (code) starts a new code task; a finished code task followed by `/ostra refine`
  // starts a new refine task.
  if (
    finishedTask !== undefined &&
    finishedTask !== null &&
    !isLiveTaskState(finishedTask.state) &&
    finishedTask.kind === command.verb
  ) {
    return { kind: "reopen", taskId: finishedTask.id, memberId: member.memberId, text: command.text };
  }

  // No matching live or finished task: start a code task by default, or refine for `/ostra refine`.
  return { kind: "start", taskKind: command.verb, memberId: member.memberId, text: command.text };
};
