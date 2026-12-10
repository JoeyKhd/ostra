# 07: Domain: ticket conditions, the search parser, a board's settings, commands, assigning

Status: ready-for-agent
Builder: core
Blocked by: 01, 02
Features: F-158 (c1, c2), F-159 (c2), F-160 (c2), F-161 (c1 to c4), F-162 (c1, c4), F-164 (c3)
Packages: `packages/domain`
Spec: `../spec.md`, sections 4 and 5.5; ADR 0077 sections 1 to 6; Q389 to Q393

## What to build

- **`tickets/ticket-conditions.ts`:** the intake filter's conditions moved and grown (types, excluded types, milestones, priorities, fields, Project fields, assignees matched against any assignee), strict; `matchesConditions` pure over the cached ticket. `intakeFilterSchema` spreads them and keeps `boardIds` and `trackerProjectIds`; every stored filter parses unchanged (a test reads milestone 6's and 13's fixtures).
- **A board's settings** (`tickets/board-mapping.ts`): `statusSource`, `filter` (a stored `labelFilter` reads as "labels: all of"), `priorityField`, `childType`, `projectsRead`, `assignDriver`; `boardRefOf` passes them; `draftBoardMapping` drafts statuses by category and `assignDriver: true` for a new board.
- **`tickets/github-search.ts`:** `parseGitHubSearch` for ADR 0077 section 4's qualifiers; refuses any other, by name; at most 256 characters.
- **`use-cases/issue-commands.ts`:** `parseIssueCommand` (`/ostra` and `@ostra`, at the start or on a line of their own, not inside a code fence or mid-sentence; `refine` as the first word), used by F-053's PR comments too; `decideIssueCommand` with its outcomes and Q391's once-per-issue reply.
- **Assigning:** `driverIdentity(member)`, `shouldAssignDriver(board, event)` for a start and a takeover.
- **Words and audit actions** of section 5.5; `domain-model.md` gains a ticket's type, assignees and fields, and a board's status source and filter.

## Done when

- [ ] Tests named for `F-158/c1` (the drafted source), `F-158/c2` (the drafted steps), `F-159/c2` (the priority mapping, by default in options' order), `F-160/c2`, `F-161/c1` to `c4` (GitHub's examples, quotes, negation, a refused qualifier, 257 characters), `F-162/c1` (start, refine) and `c4` (outsider, non-member, the one reply), and `F-164/c3` (start and takeover).
- [ ] Text that is data: every command test of section 8.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add board filters and issue commands`.

## Comments
