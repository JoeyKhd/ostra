// Browser-pure GitHub board filter helpers for Client Components in `apps/web`.
// Must never import `@ostra/db`, `@ostra/adapter-*`, or `node:*` at runtime.

export { boardFilterOf, defaultPriorityOptions } from "./ticket-conditions.ts";
export { GITHUB_SEARCH_MAX_CHARS, parseGitHubSearch } from "./github-search.ts";
export type { GitHubSearchFailureReason, GitHubSearchResult } from "./github-search.ts";
