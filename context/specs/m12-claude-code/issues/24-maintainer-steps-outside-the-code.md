# 24: The maintainer's steps outside the code

Status: ready-for-human
Builder: maintainer
Blocked by: none (its live check runs after 23, in the launch gate's live demo)
Features: F-018 (c20)
Spec: `../spec.md`, section 3 ("The live check is one task"); milestone 7's ticket 32

## What only the maintainer does

One thing, in the launch gate's one live demo (milestone 7's ticket 32), when the maintainer gives the word for it:

- **Connect your own Claude subscription** in Account › Claude by Sign in with Claude, on the demo's install, and start one prompt task on the built-in "Claude Code" profile (paid by members' subscriptions) on the `docker` executor, to a PR. The lead drives the rest of the demo; this needs you only for the sign-in at claude.ai, which takes your own account.

Nothing else: the fakes and the stub model prove everything else in CI, no new credential is stored anywhere in the repo or its folder, and Disconnect afterwards deletes the token from the demo's install (revoking it at claude.ai is yours to choose).

## What the lead records from it

Under milestone 7's ticket 32, with no token, code or figure of yours in the text: that the task reached a PR (`F-018/c20`); what Anthropic's profile read answered the token (Q376's live answer); whether a real reply carried the `anthropic-ratelimit-unified-*` headers the spike saw; and, if the run met one, a real 429's headers' names.

## Done when

- [ ] The live task on your subscription reached a PR in the launch gate's live demo, recorded under milestone 7's ticket 32.

## Comments
