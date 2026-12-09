# 03: adapter-github: the shared App client

Status: done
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

- [x] The code host's tests and its contract suite pass unchanged against the fake GitHub.
- [x] A test named for `F-154/c1`: two clients on one installation record one budget key, and a token minted for a repo and permissions is never handed out for another repo or wider permissions.
- [x] A test named for `F-154/c9`: `adapter-github`'s `package.json` gains no dependency.
- [x] The whole-repo checks pass.
- [x] Committed as `♻️ share the GitHub App client`.

## Comments

- 2026-12-09, adapters: built as `♻️ share the GitHub App client`. `src/github-client.ts` is a factory (`createGitHubAppClient`), not a class: ADR 0025 keeps classes for adapters, and the client is composed. It holds the token cache, the Octokit construction with the rate hook, `asApp`, `asInstallation`, `asRepo`, `mint` and `guarded`, and takes the composing adapter's plumbing as a getter (a base class builds it once the adapter's name is known), so the logs keep each adapter's fields while the budget store, keyed `inst:<appId>:<installationId>`, is the one both write to. `errors.ts` (`readHttpFailure`, `retryDecision`, `toAdapterError`) stays its own module, which the client uses. Tests in `src/github-client.test.ts`: `F-154/c1` twice (the code host and a tracker-side client on one context record one key, and a spent budget holds both back; a token per repo and permissions, refreshed near expiry) and `F-154/c9`. The code host's 152 tests and its contract suite pass unchanged.
