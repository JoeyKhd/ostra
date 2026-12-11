# 06: adapter-jira and adapter-linear: types, assignees and assigning

Status: done
Builder: adapters
Blocked by: 02
Features: F-160 (c1), F-163 (c1), F-164 (c1, c3)
Packages: `packages/adapters/adapter-jira`, `packages/adapters/adapter-linear`, their fakes
Spec: `../spec.md`, sections 5.4 and 7; ADR 0077 sections 3 and 5

## What to build

- **Jira:** `ticketTypes: true`; `Ticket.type` from `issuetype` (already fetched); `listTicketTypes` from the project's issue types; `assign: true` and `assignTicket` setting `assignee` to the account the address matches; `assignees` as `[assignee]`. A tracker with one assignee keeps an existing one and answers `kept`, unless the call says to replace.
- **Linear:** `ticketTypes: false`; `assign: true` and `assignTicket` by the user the address matches, with the same one-assignee rule; `assignees` as `[assignee]`.
- Both: `mentionFor` uses the base (`findUsersByEmail`), unchanged.
- **The fakes:** issue types on the Jira fake; assigning on both.

## Done when

- [x] Tests named for `F-160/c1` (Jira's type, Linear's none), `F-164/c1` (one assignee in the list), `F-164/c3` (assigning, and `kept` on an assigned ticket) and `F-163/c1` (the address match, unchanged).
- [x] Both contract suites pass with the new cases.
- [ ] Committed as `✨ add types and assigning to Jira and Linear`.

## Comments

- 2026-12-11 (adapters): Implemented `Ticket.type`, `listTicketTypes`, `Ticket.assignees`, and `assignTicket` on `JiraAdapter` and `JiraFakeAdapter`, plus `Ticket.assignees` and `assignTicket` on `LinearAdapter`; extended `fake-jira` (`PUT /rest/api/3/issue/:id/assignee`, `assigneeId`, `suite-fixture` `types` and `people` hooks) and `fake-linear` (`issueUpdate(assigneeId)`, `assigneeId`, `fakeLinearSuiteFixture` `people` hooks). Both `mentionFor` implementations remain on the base class (`findUsersByEmail`). Ready for lead verification and commit.
