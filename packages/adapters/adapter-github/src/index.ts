export { GITHUB_COM_LFS_ACTION_HOSTS, GitHubAdapter, webUrlOf } from "./github-adapter.ts";
export type { GitHubAdapterOptions } from "./github-adapter.ts";
export { appEvents, appPermissions, buildAppManifest, GITHUB_LINK_CALLBACK_PATH, isPublicWebhookUrl, missingIssuesAccess } from "./manifest.ts";
export type { GitHubInstallationAccess, IssuesAccessGap } from "./manifest.ts";
// Milestone 13 (F-154, ADR 0076) and Milestone 14 (F-158..F-166, ADR 0077): GitHub Issues, the tracker on the same App.
export {
  GITHUB_ISSUES_CAPABILITIES,
  GitHubIssuesAdapter,
  ISSUES_PERMISSION_MISSING,
  isIssuesAccessLost,
  isProjectsAccessLost,
  isStatusesUnavailable,
  PROJECTS_PERMISSION_MISSING,
  STATUSES_UNAVAILABLE,
} from "./issues/github-issues-adapter.ts";
export type { GitHubIssuesAdapterOptions } from "./issues/github-issues-adapter.ts";
export { GITHUB_COM_IMAGE_HOSTS } from "./issues/issue-images.ts";
export type { IssueImageHosts } from "./issues/issue-images.ts";
export { readIssuesAccess } from "./issues/access.ts";
export type { IssuesAccessRead } from "./issues/access.ts";
