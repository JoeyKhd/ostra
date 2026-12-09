# 07: Runner: the key proxy for a subscription, and the turn at the limit

Status: ready-for-agent
Builder: runner
Blocked by: 02, 03, 04
Features: F-018 (c8, c11, c12), F-089
Packages: `apps/runner` (`src/sidecar/key-proxy.ts`, `src/task-host/task-run.ts`, `src/testing/fake-anthropic.ts` new)
Spec: `../spec.md`, sections 4 ("The launch", "Usage", "The limit"), 5.5; `research/spike-claude-code-subscription.md` ("What it means for the key proxy"); milestone 7's ticket 10 (`wontfix`, its text the start)

## What to build

- **Claude Code's paths** at the key proxy, on any payer: `/v1/messages?beta=true` streamed and counted to the token; `/v1/messages/count_tokens` and `GET /v1/models` recorded as calls with no tokens and no estimate; `HEAD /api/hello` answered and never counted; `anthropic-version` and `anthropic-beta` kept as the agent sent them.
- **A subscription session** (the spec's `paidBy: member-subscription`): the credentials' `bearer` scheme puts the token in use in `Authorization`; nothing else is added, dropped or rewritten but the credential and `accept-encoding`, as today. The key proxy holds one model token at a time, with the `subscriptionId` its credentials named, and each request remembers which it was sent with.
- **`credentials.changed`:** the task host fetches the task's credentials again (the same lease-checked call), before the task's next command, and the key proxy swaps the token from its next request; a request in flight finishes on the old one; the old token is dropped from memory.
- **Replies:** on every reply, `adapter.readSubscriptionReply(status, headers)`; `subscription.usage` with the request's `subscriptionId` sent when a figure changes (and at most once a second per subscription); a reading with a limit (a 429 whose headers name a claim or a reset) kept as the turn's limit for that subscription, with no `provider.rate_limited` and no provider hold; a 401 or 403 sent as `subscription.refused` with its `subscriptionId`, the turn ended without a crash.
- **The task host:** a prompt that comes back `limited`, or fails after the proxy kept a subscription limit in that turn, ends the turn with `turn.limited { subscriptionId, window, resetAt }`; the session goes idle and its box follows the idle rule, unless core's next turn (on another subscription) comes first. A key session's 429 is milestone 1's, unchanged.
- **The spend cap** on a subscription session counts tokens, as an unpriced model's (Q377).
- **`fake-anthropic.ts`** (spec section 8): records header names and which header held which credential, never a value but `anthropic-beta`, and tells two subscriptions' test tokens apart by a marker the test compares; scripted rate-limit headers, a 429 with and without a reset, a 401.

## Done when

- [ ] `F-018/c8`: on a subscription session the fake API sees the token in use as `Authorization: Bearer`, and after `credentials.changed` the next request carries the other subscription's token and the old one is in no later request, the agent's placeholder nowhere, `anthropic-beta` (with `oauth-2025-04-20`) and the body byte for byte as the agent sent them; the placeholder is refused for another task; the token's value is in no log line, event or file (searched by value).
- [ ] `F-018/c11`: scripted headers become `subscription.usage` with the request's `subscriptionId`, the 5-hour and weekly figures, the status and overage, once per change.
- [ ] `F-018/c12`: a 429 at the 5-hour limit ends the turn with `turn.limited` carrying the `subscriptionId`, the window and the reset from `-reset`, never `turn.failed` or a crash, and sends no `provider.rate_limited`; a 429 without a reset sends `resetAt: null`; a key session's 429 still holds its provider.
- [ ] `F-089`: each Claude Code path reaches the fake with the real key and the agent's headers; `count_tokens` and `models` carry no tokens; `HEAD /api/hello` isn't recorded; a streamed beta reply's usage is counted to the token.
- [ ] A 401 on a subscription ends the session as `subscription.refused`, not crashed.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ swap a member's Claude token at the key proxy`.

## Comments
