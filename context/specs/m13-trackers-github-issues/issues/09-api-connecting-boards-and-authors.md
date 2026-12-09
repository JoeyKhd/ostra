# 09: API: connecting GitHub Issues, repos as boards, the ticket's author

Status: done
Builder: api
Blocked by: 05, 07
Features: F-154, F-152, F-007
Packages: `packages/api`
Spec: `../spec.md`, section 5.5

## What to build

Everything in section 5.5, in short: `trackers.create` with `github_issues`, `trackers.githubIssues.installations` and `.recheck`; the arm in `trackers.list`/`get`, with `missing` and the two GitHub links for admins only; `boards.attachable` with repos and their visibility, `boards.attach` with a label filter, `boards.mapping` with step labels and `commentsFromAnyone`, `boards.createStepLabels`; the tracker kind, the author and `commentsLeftOut` in every ticket payload; the automations' `authors`; `services/github-issues-access.ts` wired in `runtime.ts`.

## Done when

- [x] Tests named for `F-154/c1`: no output to anyone carries a token, key or secret; a member reads the connection's name, account, state and boards; an admin of another organization can't list this one's installations.
- [x] Tests named for `F-154/c2`: a pending connection's `missing` and links reach admins only; `recheck` activates it once the fake grants Issues write.
- [x] Tests named for `F-154/c7`: the Inbox lists a repo board's issues with GitHub's kind; bulk start, Create ticket and the automations' procedures take a repo board.
- [x] Tests named for `F-154/c8`: the Inbox's and a ticket's payload say an author is outside; "What the agent got" carries `commentsLeftOut`.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ add GitHub Issues to the trackers API`.

## Comments

- 2026-12-10, api: built as `✨ add GitHub Issues to the trackers API`. Tests in `src/routers/github-issues.test.ts` (c2, c1, c4, c7, c8), on the HTTP fake GitHub through the API's own kit (`src/services/github-issues-access.ts`) and `GitHubIssuesAdapter`; `packages/db`'s `schema-m13.test.ts` checks the new migration.
  - **A board keeps its repo's visibility** (`Board.visibility`, migration `20261210000000_board_visibility`, one nullable column): written at attach from `listBoards` and refreshed by each attach picker, so the Inbox, a ticket and the Boards page say it without asking GitHub. `boardVisibilityOf` reads it; Linear and Jira boards read `null`.
  - **`commentsLeftOut` is on the start's `ticket.context_read`** (an optional field, present only when a comment was left out, as `filesNotFetched` is): core writes the count its filter left out, and `tasks.ticketContext`'s rounds answer it (`0` for none). Later rounds list only new comments and carry no count.
  - **`trackers.create` takes `{ kind: "github_issues", installationId, name? }`**, `installationId` being ostra's ID of the linked installation (`trackers.githubIssues.installations`' `id`). A second connection to the same account is `CONFLICT`, its message naming the first; each installation's `heldBy` names it before the admin picks.
  - **The walk's links** (`trackers.get`'s `githubIssues.links`, admins only) are on `OSTRA_GITHUB_API_URL`'s website: the App's `…/settings/apps/<slug>/permissions` under its owner (an organization's or a person's, from the App's `ownerLogin` and that account's installation), and the installation's `…/settings/installations/<id>` on its account. An owner whose kind isn't known gives `null`. `ApiSettings` gains `githubApiUrl`.
  - **The Inbox's rows and one ticket** gain `author: { name, outside }` (`isTicketAuthorOutside`, with the members linked to the authors GitHub reported without access) and `board.visibility`.
  - **`boards.createStepLabels`** answers the two labels' statuses and leaves the mapping as it is: the admin picks them and saves (`boards.saveMapping` takes `labelFilter`, step labels and `commentsFromAnyone` as the mapping's own fields). `boards.attach` takes `labelFilter` as the domain's input does.
  - **Automations already took `authors`** through `intakeFilterSchema`; the test proves an intake rule on a repo board keeps it and the dry run reads the board.
  - **The panel's fixtures** gained `visibility: null`, `author: null` and `commentsLeftOut: 0`: no screen changed (ticket 10's).
