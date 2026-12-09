# 03: adapter-github: the shared App client

Status: ready-for-agent
Builder: adapters
Blocked by: none
Features: F-154 (c1, c9)
Packages: `packages/adapters/adapter-github`
Spec: `../spec.md`, section 5.3; ADR 0076, section 7

## What to build

Move the App's plumbing out of `GitHubAdapter` into `src/github-client.ts`, composed by `GitHubAdapter` now and by `GitHubIssuesAdapter` in ticket 04, with no behaviour change:

- the App's JWT client and the installation client;
- minting narrowed installation tokens and caching them in memory, keyed by App, key hash, installation, repo and permissions, refreshed near expiry;
- the Octokit construction, with GitHub's rate headers recorded under `inst:<appId>:<installationId>` (one budget per installation, which both adapters share);
- the retry decision, `readHttpFailure`, `toAdapterError` and the quiet log.

Nothing is inherited: `GitHubAdapter` still extends `CodeHostAdapter` alone (ADR 0025). Nothing outside the package changes, and nothing in its public exports is removed.

## Done when

- [ ] The code host's tests and its contract suite pass unchanged against the fake GitHub.
- [ ] A test named for `F-154/c1`: two clients on one installation record one budget key, and a token minted for a repo and permissions is never handed out for another repo or wider permissions.
- [ ] A test named for `F-154/c9`: `adapter-github`'s `package.json` gains no dependency.
- [ ] The whole-repo checks pass.
- [ ] Committed as `♻️ share the GitHub App client`.

## Comments
