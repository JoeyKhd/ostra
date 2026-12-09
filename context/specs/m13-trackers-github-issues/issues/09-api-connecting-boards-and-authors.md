# 09: API: connecting GitHub Issues, repos as boards, the ticket's author

Status: ready-for-agent
Builder: api
Blocked by: 05, 07
Features: F-154, F-152, F-007
Packages: `packages/api`
Spec: `../spec.md`, section 5.5

## What to build

Everything in section 5.5, in short: `trackers.create` with `github_issues`, `trackers.githubIssues.installations` and `.recheck`; the arm in `trackers.list`/`get`, with `missing` and the two GitHub links for admins only; `boards.attachable` with repos and their visibility, `boards.attach` with a label filter, `boards.mapping` with step labels and `commentsFromAnyone`, `boards.createStepLabels`; the tracker kind, the author and `commentsLeftOut` in every ticket payload; the automations' `authors`; `services/github-issues-access.ts` wired in `runtime.ts`.

## Done when

- [ ] Tests named for `F-154/c1`: no output to anyone carries a token, key or secret; a member reads the connection's name, account, state and boards; an admin of another organization can't list this one's installations.
- [ ] Tests named for `F-154/c2`: a pending connection's `missing` and links reach admins only; `recheck` activates it once the fake grants Issues write.
- [ ] Tests named for `F-154/c7`: the Inbox lists a repo board's issues with GitHub's kind; bulk start, Create ticket and the automations' procedures take a repo board.
- [ ] Tests named for `F-154/c8`: the Inbox's and a ticket's payload say an author is outside; "What the agent got" carries `commentsLeftOut`.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add GitHub Issues to the trackers API`.

## Comments
