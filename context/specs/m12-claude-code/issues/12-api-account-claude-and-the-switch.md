# 12: API: Account › Claude's list and the organization's switch

Status: ready-for-agent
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

- [ ] `F-018/c6`: start → finish twice gives two subscriptions; the duplicate account's refusal; the paste; each refusal's words.
- [ ] `F-018/c7`: the list in the caller's order with each row's fields; rename, reorder and Use for round-trip; a reorder missing an ID, a Use for naming a project the caller can't open, and another member's ID are refused.
- [ ] `F-018/c10`: `models.subscriptions.get` reads on for an organization with no row; `.set` is admin-only and audited.
- [ ] `F-018/c11`: an admin's calls (every procedure tickets 12 and 13 add) never return a percentage, a limit, a reset, a subscription's name or email, or how many a member has; the member's own `claude.list` does.
- [ ] No response, error or log line carries a token or a code (searched by value).
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add Account › Claude to the API`.

## Comments
