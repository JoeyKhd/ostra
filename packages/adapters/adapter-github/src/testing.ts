// A fake GitHub for tests outside this package: the panel's end-to-end stack points
// OSTRA_GITHUB_API_URL at one. Not part of the adapter's runtime surface.
export { createFakeGitHub, manifestRefusal } from "./fake-github.ts";
export type { FakeAccount, FakeCheckRun, FakeCompare, FakeGitHub, FakeGitHubUser, FakePullRequest, FakeRepo, FakeRequest, FakeReview, FakeTokenScope, InjectedFailure } from "./fake-github.ts";
export type {
  FakeAssociation,
  FakeIssue,
  FakeIssueArtifact,
  FakeIssueComment,
  FakeIssueFieldDataType,
  FakeIssueFieldDef,
  FakeIssueFieldEntry,
  FakeIssueFieldVisibility,
  FakeIssues,
  FakeIssueSeed,
  FakeIssuesDelivery,
  FakeIssueType,
  FakeIssueUser,
  FakePlanningStatus,
} from "./issues/fake-issues.ts";
export type { FakeProject, FakeProjectField, FakeProjectItem, FakeProjectOption, FakeProjects } from "./issues/fake-projects.ts";
export type { FakeUpload, FakeUserContentRequest, FakeUserImages } from "./issues/fake-user-images.ts";
