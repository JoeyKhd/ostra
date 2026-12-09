# Security policy

ostra is a control panel you host yourself, which runs coding agents on your own runners. This file says how to report a security flaw in it, what happens next, and what's in scope.

## Supported versions

ostra is before 1.0. Only the latest release gets security fixes. Until the first release, fixes land on `main`.

| Version | Supported |
|---|---|
| The latest release | Yes |
| Any earlier release | No |

## Reporting a vulnerability

Report it privately, through GitHub's private vulnerability reporting on this repository: open the **Security** tab, then **Report a vulnerability**.

Never open a public issue, discussion or pull request for a vulnerability.

Please include:

- what you found, and where: the file, the endpoint or the screen;
- how to reproduce it, on a fresh install with test values;
- the version or commit you ran, the executor (`docker`, `kubernetes` or `host`) and how you installed (compose or Helm).

Never include a real key, token or someone else's data.

## What to expect

These are aims, not promises:

- an answer within a week, saying whether the report is confirmed;
- a fix and its timeline worked out with you in the private advisory: for a critical or high flaw, a fix within 30 days; for others, the next release;
- the fix ships in a release, then the advisory is published, crediting you unless you'd rather it didn't.

There's no bug bounty.

## Scope

In scope is ostra as you host it, from this repository or its releases: the server (the panel and core), the runner and its sidecar, the adapters, the images, the compose file, the Helm charts and the CLI. For example:

- a credential that reaches the agent's container on `docker` or `kubernetes`;
- a push the git proxy should refuse, or a fetch of another task's work;
- a box that reaches what the egress baseline blocks: private ranges, the cloud metadata address, the host or another box;
- one task reaching another task's tools, files or credentials;
- ticket text, comments, CI logs or agent output reaching a shell, a SQL string or a log line;
- the panel's sign-in and sessions, and access between organizations and projects.

Not a vulnerability, because ostra states these as limits:

- **The `host` executor isn't isolated, by design** ([ADR 0029](context/decisions/0029-runner-pools-executors-and-boxes.md), [ADR 0031](context/decisions/0031-safety-minimum-revised.md)). Its agent can reach whatever the runner's account can, or on a pool whatever the agent's OS user can, and the tasks on one `host` pool runner share that user. The panel labels it "not isolated".
- The agent's direct public egress on `kubernetes` ([ADR 0029](context/decisions/0029-runner-pools-executors-and-boxes.md)).
- An environment's own secrets being readable by the code under test ([ADR 0030](context/decisions/0030-no-credential-enters-the-agents-container.md)).
- An item the security record already lists as open, unless you can take it further than the record says.
- An install that turned a safeguard off, such as a panel served on every address before its first admin's password was changed, or `OSTRA_EGRESS_CHECK=warn` on a machine without the host rules.
- A flaw in GitHub, Linear, Jira, a model provider or another service ostra connects to: report it to that vendor.

## The security record

The launch's security review lists every finding, its fix or why it stays open, and what wasn't tested: [`context/specs/m7-launch/security-review.md`](context/specs/m7-launch/security-review.md). The docs' security pages (`apps/docs/content/security/`) say what a box contains and what stays open.
