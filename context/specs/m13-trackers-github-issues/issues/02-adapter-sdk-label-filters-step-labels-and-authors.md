# 02: Adapter SDK: label filters, step labels, an author's access

Status: done
Builder: adapters
Blocked by: none
Features: F-154, F-007
Packages: `packages/adapter-sdk` (and every tracker subject of the contract suite: Linear, Jira, the in-memory Jira fake, the tiny tracker)
Spec: `../spec.md`, section 5.2; ADR 0076, section 8

## What to build

- `BoardRef.labelFilter?: string` and `BoardRef.stepLabels?: readonly string[]`, documented as in section 5.2; every other adapter ignores them.
- `TrackerBoard.visibility?: "public" | "private" | "internal"`.
- `TicketAuthor = { id, name, outside?: boolean | null }`; `Ticket.author?: TicketAuthor | null`; `TicketComment.author: TicketAuthor | null` (the existing `{ id, name }` fits it). The doc says the adapter reports and the domain decides with members' links.
- The tracker contract suite's cases `F-154/c4` (label filter and step labels), `F-154/c8` (authors' access reported or absent) and the capability rows for a subject that declares `subIssues` with no `transitions`, `mentions`, `attachments` or `agentSessions` (`F-154/c9`); the fixture may carry a public board with an outside author and outside comments.
- Linear and Jira declare nothing new and pass the new cases as subjects that don't report access.

## Done when

- [x] Tests named for `F-154/c4`: the suite's label-filter and step-label cases, skipped by a subject whose fixture has no labels, run against the in-memory fake with labels.
- [x] Tests named for `F-154/c8`: a subject's tickets and comments carry `outside` exactly as its fixture says, or none.
- [x] Every existing subject passes the suite unchanged.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `adapter-sdk` and its tracker adapters pass.
- [x] Committed as `✨ add label filters and authors to trackers`.

## Comments

- 2026-12-09, adapters: built as `✨ add label filters and authors to trackers`. `BoardRef.labelFilter` and `stepLabels`, `TrackerBoard.visibility` (`TrackerBoardVisibility`), `TicketAuthor`, `Ticket.author` and `TicketComment.author` in `tracker/base.ts`. The cases are in `testing/tracker-label-cases.ts`: three `F-154/c4` cases run by a subject whose fixture has `labels` (the GitHub Issues subject, ticket 04) and skipped by the others, and a fourth that every subject without labels runs (a ref carrying a label filter and step labels reads the same); `F-154/c8` (`authors` hooks, else `outside` absent); `F-154/c9` (every capability not declared answers `unsupported`, a parent taken exactly with `subIssues`). The Jira fake, Linear's and Jira's subjects pass unchanged. Readings:
  - **The in-memory fake with labels:** no in-memory subject gains label filters, as every adapter but GitHub Issues ignores them (spec section 7); the full `F-154/c4` cases run against the fake GitHub in ticket 04, and the Jira fake runs the "ignores both" case.
  - **The suite's GitHub-shaped fixture options**, added here so ticket 04's subject runs every existing case: `webhookVerification: "route"` (GitHub Issues' deliveries are verified by the App's route, so `verifyWebhook` must refuse each and the body goes to `parseWebhook` as the route hands it on: `deliveryBody`), `ticketKeyPrefix` (`owner/repo#`), `links: "comment"` (ostra's one comment names the task and each PR once), and the context case's images, empty under `ticketFiles: "none"`.
