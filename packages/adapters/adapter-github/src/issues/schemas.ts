import { z } from "zod";

// GitHub's issues, as its REST API and its webhooks give them (docs.github.com, "REST API endpoints
// for issues", "... for issue comments", "... for labels", "... for sub-issues", "Webhook events and
// payloads"). GitHub owns the format, so every schema tolerates unknown fields (AGENTS.md), and
// reads only what the tracker uses.

/** A label: an object on the API and in webhooks; a name where a list of names is written. */
export const issueLabelSchema = z.union([z.string(), z.looseObject({ name: z.string() })]);

/** A person or a bot. */
export const issueUserSchema = z.looseObject({ id: z.number().int(), login: z.string(), type: z.string().optional() });

/** The App a write was made through, when it was. */
export const viaAppSchema = z.looseObject({ id: z.number().int() }).nullish();

/** Milestone 14 (F-158, research §1): a GitHub planning status (`GET /repos/{o}/{r}/planning-statuses` and `issue.status`). */
export const planningStatusSchema = z.looseObject({
  id: z.number().int().positive(),
  name: z.string(),
  category: z.string().nullish(),
});
export type GitHubPlanningStatus = z.infer<typeof planningStatusSchema>;

export const planningStatusListSchema = z.array(planningStatusSchema);

/** Milestone 14 (F-160, research §3): a GitHub issue type (`GET /repos/{o}/{r}/issue-types` and `issue.type`). */
export const issueTypeSchema = z.looseObject({
  id: z.number().int().positive(),
  name: z.string(),
  is_enabled: z.boolean().optional(),
});
export type GitHubIssueType = z.infer<typeof issueTypeSchema>;

export const issueTypeListSchema = z.array(issueTypeSchema);

const selectOptionRefSchema = z.looseObject({
  id: z.union([z.number().int(), z.string()]).optional(),
  name: z.string(),
});

/** Milestone 14 (F-159, research §2): one field value riding on an issue (`issue.issue_field_values`). */
export const issueFieldValueSchema = z.looseObject({
  issue_field_id: z.number().int().optional(),
  issue_field_name: z.string().optional(),
  data_type: z.string().optional(),
  value: z.union([z.string(), z.number(), z.array(z.string()), z.null()]).optional(),
  single_select_option: selectOptionRefSchema.nullish(),
  multi_select_options: z.array(selectOptionRefSchema).nullish(),
  visibility: z.string().nullish(),
});
export type GitHubIssueFieldValue = z.infer<typeof issueFieldValueSchema>;

/** Milestone 14 (F-159, research §2): an organization issue field definition (`GET /orgs/{org}/issue-fields`). */
export const orgIssueFieldSchema = z.looseObject({
  id: z.number().int().positive(),
  name: z.string(),
  data_type: z.string(),
  visibility: z.string().optional(),
  options: z.array(z.looseObject({ id: z.union([z.number().int(), z.string()]), name: z.string(), priority: z.number().optional() })).nullish(),
});
export type GitHubOrgIssueField = z.infer<typeof orgIssueFieldSchema>;

export const orgIssueFieldListSchema = z.array(orgIssueFieldSchema);

/** Milestone 14 (F-166, research §9): an issue artifact (`GET`/`POST`/`PATCH …/issues/{n}/artifacts`). */
export const issueArtifactSchema = z.looseObject({
  id: z.number().int().positive().optional(),
  number: z.number().int().positive().optional(),
  type: z.string().optional(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  link_url: z.string().nullish(),
});
export type GitHubIssueArtifact = z.infer<typeof issueArtifactSchema>;

export const issueArtifactListSchema = z.array(issueArtifactSchema);

export const issueSchema = z.looseObject({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  state_reason: z.string().nullish(),
  /** Milestone 14 (F-158): GitHub's issue status, `null` for issues made before statuses. */
  status: planningStatusSchema.nullish(),
  /** Milestone 14 (F-160): GitHub's issue type, `null` when untyped. */
  type: issueTypeSchema.nullish(),
  /** Milestone 14 (F-159): GitHub's issue field values riding on the issue. */
  issue_field_values: z.array(issueFieldValueSchema).nullish(),
  labels: z.array(issueLabelSchema).default([]),
  assignee: issueUserSchema.nullish(),
  assignees: z.array(issueUserSchema).nullish(),
  milestone: z.looseObject({ id: z.number().int(), title: z.string() }).nullish(),
  user: issueUserSchema.nullish(),
  author_association: z.string().optional(),
  performed_via_github_app: viaAppSchema,
  html_url: z.string(),
  repository_url: z.string().optional(),
  updated_at: z.string(),
  parent_issue_url: z.string().nullish(),
  /** Present on a pull request: "GitHub's REST API considers every pull request an issue". */
  pull_request: z.looseObject({}).nullish(),
  /** The rendered body, read with `application/vnd.github.full+json` or `html+json` (F-154/c6). */
  body_html: z.string().nullish(),
});
export type GitHubIssue = z.infer<typeof issueSchema>;

export const issueListSchema = z.array(issueSchema);

export const issueCommentSchema = z.looseObject({
  id: z.number().int().positive(),
  body: z.string().nullish(),
  user: issueUserSchema.nullish(),
  author_association: z.string().optional(),
  performed_via_github_app: viaAppSchema,
  issue_url: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  /** The rendered body, read with `application/vnd.github.full+json` or `html+json` (F-154/c6). */
  body_html: z.string().nullish(),
});
export type GitHubIssueComment = z.infer<typeof issueCommentSchema>;

export const issueCommentListSchema = z.array(issueCommentSchema);

export const repoLabelSchema = z.looseObject({ name: z.string(), archived: z.boolean().optional() });
export const repoLabelListSchema = z.array(repoLabelSchema);

/** A repo of the installation, as `GET /installation/repositories` lists it. */
export const installationRepoSchema = z.looseObject({
  id: z.number().int().positive(),
  full_name: z.string().min(1),
  private: z.boolean(),
  visibility: z.string().optional(),
  has_issues: z.boolean().optional(),
  /** Milestone 13 (F-154/c11): whose repo it is; only an organization's has Projects an App reaches. */
  owner: z.looseObject({ login: z.string(), type: z.string().optional() }).optional(),
});

export const installationReposSchema = z.looseObject({ repositories: z.array(installationRepoSchema) });

// ---------- an organization's Projects (F-154/c11, research §11) ----------

/** "List projects for organization": a project, open or closed. */
export const projectSchema = z.looseObject({
  number: z.number().int().positive(),
  node_id: z.string().min(1),
  title: z.string(),
  state: z.string().optional(),
  closed_at: z.string().nullish(),
});
export const projectListSchema = z.array(projectSchema);

/** An option's name: `{ raw, html }` on the REST API. */
const optionNameSchema = z.union([z.string(), z.looseObject({ raw: z.string() })]);

/** "List project fields for organization": a field, with its options when it's a single select. */
export const projectFieldSchema = z.looseObject({
  id: z.number().int().positive(),
  name: z.string(),
  data_type: z.string(),
  options: z.array(z.looseObject({ id: z.union([z.string(), z.number()]), name: optionNameSchema })).nullish(),
});
export const projectFieldListSchema = z.array(projectFieldSchema);

/** Milestone 14 (F-165, research §8): one field's value on a Project item, parsed loosely. */
export const projectItemFieldSchema = z.looseObject({
  id: z.union([z.number().int(), z.string()]).optional(),
  name: z.string(),
  data_type: z.string().optional(),
  value: z.unknown(),
});
export type GitHubProjectItemField = z.infer<typeof projectItemFieldSchema>;

/** An item of a project: its ID, what it holds (an issue's `id` in `content`), and any requested fields. */
export const projectItemSchema = z.looseObject({
  id: z.number().int().positive(),
  content_type: z.string().optional(),
  content: z.looseObject({ id: z.number().int().optional() }).nullish(),
  fields: z.array(projectItemFieldSchema).optional(),
});
export const projectItemListSchema = z.array(projectItemSchema);

/** "Get a user using their ID". */
export const gitHubPersonSchema = z.looseObject({
  id: z.number().int(),
  login: z.string(),
  name: z.string().nullish(),
  email: z.string().nullish(),
});

// ---------- webhooks: `issues`, `issue_comment` and `sub_issues` ----------

const webhookRepositorySchema = z.looseObject({ id: z.number().int(), full_name: z.string().min(1) });
const webhookSenderSchema = z.looseObject({ id: z.number().int() });

/** An issue as a delivery names it: enough to find it again, which ingest does from GitHub. */
const webhookIssueSchema = z.looseObject({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  repository_url: z.string().optional(),
  performed_via_github_app: viaAppSchema,
  pull_request: z.looseObject({}).nullish(),
});

export const issuesWebhookSchema = z.looseObject({
  action: z.string(),
  issue: webhookIssueSchema,
  repository: webhookRepositorySchema,
  sender: webhookSenderSchema.optional(),
});

export const issueCommentWebhookSchema = z.looseObject({
  action: z.string(),
  issue: webhookIssueSchema,
  comment: z.looseObject({ id: z.number().int(), performed_via_github_app: viaAppSchema }),
  repository: webhookRepositorySchema,
  sender: webhookSenderSchema.optional(),
});

export const subIssuesWebhookSchema = z.looseObject({
  action: z.string(),
  sub_issue: webhookIssueSchema,
  sub_issue_repo: webhookRepositorySchema.optional(),
  repository: webhookRepositorySchema.optional(),
  sender: webhookSenderSchema.optional(),
});
