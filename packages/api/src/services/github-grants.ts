import { grantsProjectsRead, projectsReadGrantOf } from "@ostra/domain";
import type { BoardMapping } from "@ostra/domain";
import { z } from "zod";

// Milestone 14 (F-159/c3, F-165/c3; ADR 0077 sections 2, 8 and 10): optional organization grants
// surfaced on a GitHub Issues connection's walk when a board's settings need them. Neither grant
// blocks the connection from being ready, and neither applies to a personal account's installation.

export const ISSUE_FIELDS_PERMISSION = "issue_fields";

const readsIssueFields = z.looseObject({ [ISSUE_FIELDS_PERMISSION]: z.enum(["read", "write"]) });

/** Whether a GitHub Issues connection's last-read permissions hold "Issue Fields: read" (or write). */
export const grantsIssueFieldsRead = (permissions: unknown): boolean => readsIssueFields.safeParse(permissions).success;

/** Whether a board's saved mapping uses issue fields (priority field, Inbox fields, or field filters). */
export const boardNeedsIssueFields = (mapping: BoardMapping | null): boolean =>
  mapping !== null &&
  (mapping.priorityField !== undefined ||
    (mapping.inboxFields !== undefined && mapping.inboxFields.length > 0) ||
    (mapping.filter?.fields !== undefined && mapping.filter.fields.length > 0));

/** What a board's issue-field settings optionally offer in the walk: `"issue-fields-read"`, or `null`. */
export const issueFieldsGrantOf = (
  mapping: BoardMapping | null,
  permissions: unknown,
  accountKind: "organization" | "user" | null = "organization",
): "issue-fields-read" | null =>
  accountKind !== "user" && boardNeedsIssueFields(mapping) && !grantsIssueFieldsRead(permissions) ? "issue-fields-read" : null;

/** What a board's Projects-to-read setting waits for on an organization installation: `"organization-projects-read"`, or `null`. */
export const boardProjectsReadGrantOf = (
  mapping: BoardMapping | null,
  permissions: unknown,
  accountKind: "organization" | "user" | null = "organization",
): "organization-projects-read" | null =>
  accountKind === "user" ? null : projectsReadGrantOf(mapping, permissions);

export { grantsProjectsRead };
