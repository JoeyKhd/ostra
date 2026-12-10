# 09: Core: a member's Claude subscriptions, their end, and the token in use to the runner

Status: done (2026-12-10)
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

- [x] `F-018/c6`: on the fake sign-in, start → finish adds a subscription with the token, the account's ID and email, and the end; a second sign-in adds a second, last; a sign-in to an account the member already has is refused, naming the first; a reused state, an expired sign-in, another member's or another panel session's state, a used code, and a malformed paste are refused with their words; a pasted token is checked (each of Q376's outcomes) and kept a year; the plan is kept only when named; Renew keeps the row and its place.
- [x] `F-018/c7`: rename, reorder and Use for persist and are audited without the name.
- [x] `F-018/c8`: each token is in the secret store only, readable by no API (tested from an admin's session too); `issueTaskCredentials` gives only the subscription in use to the lease holder of a task its member started, and refuses another runner, another member's task and a key-paid session; a change of subscription sends `credentials.changed` with no secret and the next fetch answers the new token; no value is in a log line, event, row, command or job (searched by value).
- [x] `F-018/c15`: Disconnect, a refusal and the member's removal each delete or end the subscription and call `subscriptionGone`.
- [x] `F-018/c16`: the job moves each subscription to `ending` 14 days before its own end and sends its notice once, then to `ended: expired` at the end.
- [ ] The whole-repo checks pass (run once after ticket 13, the lead's word of 2026-12-10; this ticket's packages pass: domain, core, API, adapter SDK, db).
- [x] Committed as `✨ connect a member's Claude subscriptions`.

## Comments

**Built (2026-12-10).** Tests: `apps/core/src/claude/tokens.test.ts` (`F-018/c6` Renew in place, the sign-in's refusals, the plan only when named, a pasted token's year, and the account kit on the adapter against a fake `fetch`; `F-018/c7` the audit entries without the name; `F-018/c8` the credentials' branch, `credentials.changed` and the next fetch, every token searched for by value; `F-018/c15` a refusal through the real ingest and the member's removal) and `apps/core/src/claude/token-expiry.test.ts` (`F-018/c16`, the daily pass on a moving clock, the notice delivered in the panel and through Resend's fake, once, then `ended: expired`, and a Renew making the notice moot). Ticket 08's `apps/core/src/claude/subscriptions.test.ts` covers the rest of c6, c7 and c15 (Disconnect, ended, descoped, pins).

**Changed from the ticket, and why.**

- The account kit's port lives in core at `apps/core/src/claude/account-kit.ts` (core has no `services/` folder); it maps the adapter's `src/account/` functions to the domain's `ClaudeAccountKit`. The API takes it through its deps in ticket 12. The profile read names no email, so a pasted token's subscription stays "Pasted token" until renamed.
- Q374's default (a) is built: a new `NotificationKind`, `claude_token_expiring` (migration `20261210100000_claude_token_expiring`, add-first), and `ClaudeNotificationKind` in the adapter SDK's moment kinds. Like the budget notices, core makes only panel and email deliveries of it (no tracker one), mail on by default and the member's choice winning. Its words are read from the subscription when a delivery is due, so a Renew, a Disconnect or an end meanwhile skips it. The member's needs-you row is derived from the subscription (tickets 13 and 20), not this notification.
- `issueTaskCredentials` answers a new error, `subscription-unavailable` (the protocol's minor-11 code, 409, `conflict` below minor 11), when the session's payer isn't the task's starter, it has no subscription in use, or that one isn't allowed now (ended, not for the project, the switch off). The provider path moved into its own helper, unchanged.
- `removeMember` now deletes the member's subscriptions in its transaction (`removeMemberSubscriptionsInTx`, which moves their tasks), deletes their secrets after the commit, and counts them in `member.removed`'s audit data. Its deps add the outbox and the adapters (every caller passes the whole port set already).
- Core's ingest now gets the audit log, so `subscription.refused` and a limited turn are audited and move on (ticket 11's wiring of the limit uses the same).
- The whole-repo checks run once after ticket 13 (the lead, 2026-12-10); this ticket's packages' typecheck, lint and tests pass.

**Left for later tickets.** "Readable by no API (tested from an admin's session too)" is ticket 12's: no procedure exists yet that could read one; its tests search the API's answers for the token. A log line's search by value is in ticket 12's API tests too (core's logs carry IDs only, by construction).
