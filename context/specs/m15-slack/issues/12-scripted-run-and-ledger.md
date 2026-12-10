# 12: The scripted run on the fakes, and the ledger

Status: ready-for-agent
Builder: core (lead)
Blocked by: 01 to 11
Features: F-169 (c7); ledger rows F-057 and F-167 to F-172
Packages: `apps/core`, `context/`, `README.md`
Spec: `../spec.md`, sections 2, 3 and 9.1; ADR 0078

## What to build

- Write `apps/core/src/slack/slack-two-way-flow.test.ts` (keyed `F-169/c7`) exercising section 3's full 8-step scripted run end to end against `fake-slack` (HTTP + loopback Socket Mode WS server), real Postgres and core jobs:
  1. Socket Mode connect (`hello`), multi-workspace install in one organization;
  2. Standardized app auth link (`user_connection` → `requestAuth` → confirm), private-channel open-project refusal & restricted-project confirmation, public channel bind;
  3. `@ostra` mention starts a task, posts one status card, sets agent session status & title, coalesces rapid updates to ≥3s;
  4. Needs-you posts a thread card + metadata-only F-057 DMs (linked + confirmed-email fallback + `no-slack-account` skip), button click verifies `SlackLink` + `authorized_users` and edits both thread card and DMs;
  5. Question "Answer…" opens `views.open` modal and `view_submission` resolves it;
  6. Unmentioned thread reply steers (unrelated channel message dropped before DB write), PR opens on status card, post-merge reply reopens, native Stop (`agent_session_stopped`) stops a second task, `feature_disabled` falls back cleanly;
  7. DM starter with two projects shows project picker (last project first) and click starts task;
  8. Bot/outsider/unlinked refusals (one Connect prompt), `disconnect(refresh_requested)` reconnect catch-up via `conversations.replies`, disconnect secret cleanup, and second-organization isolation.
- Verify every condition key in spec section 9.1 has a passing test in CI; set `F-057` and `F-167` to `F-172` to `building` in `context/features.md` (with `F-168`, `F-169`, `F-170`, `F-171` eligible for `done` once browser specs pass at the launch gate, and `F-057/c9`, `F-167/c7`, `F-172/c6` waiting on ticket 13's live run).
- Update `context/build-order.md` and `README.md` to reflect Milestone 15's state, and re-verify "Built in from the first milestone" (spec section 2).

## Done when

- [ ] `apps/core/src/slack/slack-two-way-flow.test.ts` (`F-169/c7`) passes in CI.
- [ ] Every non-live condition key of `F-057` and `F-167..F-172` has a passing keyed test in CI.
- [ ] Whole-repo checks (`typecheck`, `lint`, `test`, `check:licenses`) pass.
- [ ] Committed as `✅ run two-way Slack flow on fakes and update ledger`.

## Comments
