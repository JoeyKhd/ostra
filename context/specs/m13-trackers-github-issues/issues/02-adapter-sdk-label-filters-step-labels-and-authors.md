# 02: Adapter SDK: label filters, step labels, an author's access

Status: ready-for-agent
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

- [ ] Tests named for `F-154/c4`: the suite's label-filter and step-label cases, skipped by a subject whose fixture has no labels, run against the in-memory fake with labels.
- [ ] Tests named for `F-154/c8`: a subject's tickets and comments carry `outside` exactly as its fixture says, or none.
- [ ] Every existing subject passes the suite unchanged.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `adapter-sdk` and its tracker adapters pass.
- [ ] Committed as `✨ add label filters and authors to trackers`.

## Comments
