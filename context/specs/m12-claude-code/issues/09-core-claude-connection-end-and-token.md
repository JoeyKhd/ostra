# 09: Core: a member's Claude subscriptions, their end, and the token in use to the runner

Status: ready-for-agent
Builder: core
Blocked by: 04, 08
Features: F-018 (c6, c7, c8, c15, c16)
Packages: `apps/core` (`services/claude-account.ts` new, the credentials' issue, the jobs), the secret store adapters (no change expected)
Spec: `../spec.md`, sections 4 ("Connecting by Sign in with Claude", "Connecting by paste", "The member's list", "The credentials", "A subscription gone"), 5.7; `research/claude-code-acp.md` §8.6 and §8.7

## What to build

- **The account kit port** on the adapter's `src/account/`: start (a `ClaudeSignIn` with a PKCE verifier in the secret store, the state's SHA-256, ten minutes, bound to the panel session that started it and, for Renew, to the subscription it renews), finish (the pasted `code#state` parsed, the state matched and used once, the code exchanged once, the account's UUID checked against the member's other subscriptions, the token put in the secret store under a new subscription or the renewed one, the account's ID and email and `expiresAt` kept, the verifier deleted), paste (the token checked by `readProfile` per Q376, kept a year from the paste, its account known only if the profile read names it), the plan kept only when Claude names it.
- **Several per member:** a new one is added last, named from the email or "Pasted token", for all projects, in one transaction with `claude.connected`; Renew replaces one's token in place (the old secret deleted after the new one is written), audited `claude.renewed`; rename, reorder and Use for through the domain, audited `claude.changed` without the name; Disconnect deletes the row and its secret, audited `claude.disconnected`, and calls `subscriptionGone`; the member's removal deletes them all.
- **The expiry job** (daily, on the `Clock`): per subscription, 14 days before its `expiresAt` it's `ending` and its member's notice names it, once (Q374's default: the derived needs-you row and the `claude_token_expiring` notice kind, panel and email per their settings); at `expiresAt` it's `ended: expired` and `subscriptionGone`.
- **The credentials' subscription branch:** `issueTaskCredentials` for a session paid by a member gives the lease holder the session's subscription in use, and only it: `model: { https://api.anthropic.com, anthropic-messages, bearer, <its token>, subscriptionId }`, read from the secret store at issue time; never to a runner that doesn't hold the lease of a task that member started; audited `claude.token_issued` with IDs only. When the session's subscription in use changes, core sends `credentials.changed { taskId }`.
- **`subscription.refused`** → that subscription `ended: refused`, `subscriptionGone`, audited `claude.token_ended`.
- **No token anywhere else:** not in a row but the secret store's, not in an event, a log line, an error message, a command or a job's payload; no subscription's name or email in a log line.

## Done when

- [ ] `F-018/c6`: on the fake sign-in, start → finish adds a subscription with the token, the account's ID and email, and the end; a second sign-in adds a second, last; a sign-in to an account the member already has is refused, naming the first; a reused state, an expired sign-in, another member's or another panel session's state, a used code, and a malformed paste are refused with their words; a pasted token is checked (each of Q376's outcomes) and kept a year; the plan is kept only when named; Renew keeps the row and its place.
- [ ] `F-018/c7`: rename, reorder and Use for persist and are audited without the name.
- [ ] `F-018/c8`: each token is in the secret store only, readable by no API (tested from an admin's session too); `issueTaskCredentials` gives only the subscription in use to the lease holder of a task its member started, and refuses another runner, another member's task and a key-paid session; a change of subscription sends `credentials.changed` with no secret and the next fetch answers the new token; no value is in a log line, event, row, command or job (searched by value).
- [ ] `F-018/c15`: Disconnect, a refusal and the member's removal each delete or end the subscription and call `subscriptionGone`.
- [ ] `F-018/c16`: the job moves each subscription to `ending` 14 days before its own end and sends its notice once, then to `ended: expired` at the end.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ connect a member's Claude subscriptions`.

## Comments
