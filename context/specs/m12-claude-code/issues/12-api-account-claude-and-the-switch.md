# 12: API: Account › Claude's list and the organization's switch

Status: done (2026-12-10)
Builder: api
Blocked by: 08, 09
Features: F-018 (c6, c7, c10, c11)
Packages: `packages/api`
Spec: `../spec.md`, section 5.8

## What to build

- **`claude.list`:** the caller's own subscriptions in their order, each with its ID, name, method, email, plan, connected, ends, state (ready, at its limit until a time, ends soon, expired), Use for and its projects, the figures with their time, its limit, and ostra's share of its weekly window (turns, tokens, tasks, the three that used the most); the switch's state and the organization's name; never a token.
- **`claude.signIn.start`** (new, or Renew of one of the caller's), **`claude.signIn.finish`** (the pasted code), **`claude.paste`** (the token), **`claude.rename`**, **`claude.reorder`** (the whole list), **`claude.useFor`** (all projects, or projects the caller can open), **`claude.disconnect`** (with the tasks using it and where each goes next, the next subscription or a wait, for the dialog, and a second call that disconnects): each the caller's own; each text input bounded and refused past 64 KiB, never echoed in an error.
- **`models.subscriptions.get`** (admins: the switch, members with at least one connected of all members, profiles paid by them, this week's turns and tokens) and **`.set`** (admins, audited `claude.subscriptions_switched`, with the running tasks it stops for the dialog).
- **Nobody else's:** no procedure returns a member's names, emails, plans, figures, ends, limits or number of subscriptions to anyone but that member; `claude.*` takes no member ID.
- Rate limits on sign-in start, finish and paste as on other credential inputs.

## Done when

- [x] `F-018/c6`: start → finish twice gives two subscriptions; the duplicate account's refusal; the paste; each refusal's words.
- [x] `F-018/c7`: the list in the caller's order with each row's fields; rename, reorder and Use for round-trip; a reorder missing an ID, a Use for naming a project the caller can't open, and another member's ID are refused.
- [x] `F-018/c10`: `models.subscriptions.get` reads on for an organization with no row; `.set` is admin-only and audited.
- [x] `F-018/c11`: an admin's calls (every procedure tickets 12 and 13 add) never return a percentage, a limit, a reset, a subscription's name or email, or how many a member has; the member's own `claude.list` does.
- [x] No response, error or log line carries a token or a code (searched by value).
- [ ] The whole-repo checks pass. *(Run once after ticket 13, per the maintainer's 2026-12-10 rule; this ticket ran the domain's, core's and the API's.)*
- [x] Committed as `✨ add Account › Claude to the API`.

## Comments

**Built (2026-12-10).** Tests in `packages/api/src/routers/claude.test.ts`, through the panel's API on Postgres with the account kit in memory (`harness.fakes.claude`):

- `F-018/c6`: two sign-ins give two subscriptions, named from their emails; the same account again is refused naming the one it is; a pasted token is kept a year with its plan; Renew to another account; each refusal's code and words (malformed, another session's sign-in, used, expired, Anthropic's refusal, unreachable, not a token, a refused token, past 64 KiB, another member's Renew), none of which keeps anything. The connect limit: 20 starts, finishes and pastes per member in 10 minutes, then `TOO_MANY_REQUESTS`, another member untouched.
- `F-018/c7`: the list in the caller's order with each row's fields (state, figures with their time, the limit, Use for, ostra's share); rename, reorder and Use for read back; a partial or repeated reorder, a project the caller can't open, a blank name and another member's ID are refused and change nothing; Disconnect's dialog names each task using it and the next subscription, then the row, its secret and the pin on it are gone.
- `F-018/c10`: `models.subscriptions.get` reads on for an organization with no setting row; a member is refused both; the admin's off and on are audited with the running tasks, the same value twice is audited once, and the member's tokens stay connected.
- `F-018/c11`: an admin's `models.subscriptions.get` and every `claude.*` call on a member's subscriptions hold none of the member's figures, resets, limit, names, emails or status (searched by value, as numbers and dates); the member's own list holds each.
- Tokens and codes: every answer, refusal, log line, audit entry and row of the file searched for every token and code it made: none; the tokens are in the secret store.
- The isolation suites list the new procedures: `claude.list`, `claude.disconnect.preview` and `models.subscriptions.get` in every query's leak check, and `models.subscriptions.set` in the organization admin's writes.

**Changed from the ticket, and why.**

- **`claude.disconnect`** is two procedures: `claude.disconnect.preview` (a query: each task using it, its title and where it goes next, with the next subscription's name, which is the caller's own) and `claude.disconnect.confirm`.
- **`models.subscriptions.get`** also returns `runningTasks`, so the dialog can name them before the admin turns it off, and the week's start and end. "This week" is Insights' last seven days (to the end of today, UTC), so the panel's link to Insights shows the same figures.
- **Use for's projects and the share's three tasks** show only the projects the caller can open now: one they've lost stays chosen (and counted), unnamed.
- **The account kit** (`createClaudeAccountKit`) moved from core to the domain, so the panel's API builds it (`ApiDeps.claude`; `createRuntime`'s `claudeAccount` overrides it). Core only used it in a test.
- **The duplicate account's words** are the domain's (`This Claude account is already connected as Work.`); the panel adds the target's second sentence.

