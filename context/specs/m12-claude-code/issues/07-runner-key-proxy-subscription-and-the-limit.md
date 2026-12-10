# 07: Runner: the key proxy for a subscription, and the turn at the limit

Status: done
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

- [x] `F-018/c8`: on a subscription session the fake API sees the token in use as `Authorization: Bearer`, and after `credentials.changed` the next request carries the other subscription's token and the old one is in no later request, the agent's placeholder nowhere, `anthropic-beta` (with `oauth-2025-04-20`) and the body byte for byte as the agent sent them; the placeholder is refused for another task; the token's value is in no log line, event or file (searched by value).
- [x] `F-018/c11`: scripted headers become `subscription.usage` with the request's `subscriptionId`, the 5-hour and weekly figures, the status and overage, once per change.
- [x] `F-018/c12`: a 429 at the 5-hour limit ends the turn with `turn.limited` carrying the `subscriptionId`, the window and the reset from `-reset`, never `turn.failed` or a crash, and sends no `provider.rate_limited`; a 429 without a reset sends `resetAt: null`; a key session's 429 still holds its provider.
- [x] `F-089`: each Claude Code path reaches the fake with the real key and the agent's headers; `count_tokens` and `models` carry no tokens; `HEAD /api/hello` isn't recorded; a streamed beta reply's usage is counted to the token.
- [x] A 401 on a subscription ends the session as `subscription.refused`, not crashed.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ swap a member's Claude token at the key proxy`.

## Comments

- **Done 2026-12-10.** The tests, by key:
  - `F-018/c8`:
    - `apps/runner/src/sidecar/key-proxy.subscription.test.ts`, against the fake Anthropic API (`src/testing/fake-anthropic.ts`), which names each credential by its test token's marker, never its value. The token in use goes as `Authorization: Bearer`. After `swapModel` the next request carries the other subscription's token, and the old one is in no later request. The placeholder reaches the API in none. `anthropic-beta`, `?beta=true` and the body's hash arrive as the agent sent them. A request in flight finishes on its own token, and its 429 names that token's subscription. Another task's placeholder is refused with a 401 before the API sees it. New credentials naming another endpoint are refused, and the token in place stays.
    - `apps/runner/src/task-host/subscription.test.ts`, on the fake Claude Code through the real task host, key proxy and `host` executor. `credentials.changed` acks `done`, and the next turn's calls carry the other subscription's token. The launch holds the placeholder in `CLAUDE_CODE_OAUTH_TOKEN` and no `ANTHROPIC_API_KEY`. Neither token's value is in a log line, an event, a launch or any file under the runner's data folder. A `credentials.changed` for a task with no session here is rejected `unknown-task`.
  - `F-018/c11`: the key proxy turns scripted headers into one reading per change, with the request's `subscriptionId`, both windows, the status and overage. It sends at most one a second per subscription: a change inside the second waits for the second's end, and only the latest is sent. At the task host, two subscriptions' figures reach `subscription.usage` once each.
  - `F-018/c12`:
    - At the task host, a 429 at the 5-hour limit ends the turn with `turn.limited`, naming the subscription, the window and the reset from `-reset`. There's no `turn.failed`, no `turn.ended`, no crash and no `provider.rate_limited`, and the session waits for core.
    - At the key proxy, a 429 without a reset gives `resetAt: null`. A key session's 429 still holds its provider and reads no subscription.
  - `F-089`: one call on each of Claude Code's paths. The messages call is streamed and counted to the token. `count_tokens` and `GET /v1/models` are calls with no tokens and no estimate. `HEAD /api/hello` is answered by the proxy and never reaches the API. Anything else under those paths is refused.
  - A 401 on a subscription: `subscription.refused` with its `subscriptionId`, never `onUpstreamRefused`. At the task host the turn ends with no crash, and the session waits.
  - The spend cap on a subscription session counts its tokens.
- **The fake agent's `model-limit` script** makes one call as Claude Code makes it and does what Claude Code does with the answer: a 429 fails the prompt with `errorKind: "rate_limit"`, a 401 or 403 fails it, and an answer ends the turn.
- **Claude Code's own request headers pass the key proxy:** `x-app`, `x-claude-code-session-id`, `anthropic-dangerous-direct-browser-access` and the SDK's `x-stainless-*`, which the spike recorded on every call. The security review's allowlist (credentials F10) dropped them. On a subscription that would change what Anthropic sees, which this ticket says mustn't happen. None of them names an organization, a project or who pays, and anything else is still dropped. A test checks both.
- **The reply is read when its headers arrive, before the agent sees it.** So a limit is kept before the agent can end its turn on the 429, and the turn's end can name it.
- **Only a live run with a real subscription can show** whether Anthropic accepts a member's token through the proxy, and what a real 429 at a limit carries. The spike's headers were made up. That waits for the launch gate, with the maintainer's own subscription.
