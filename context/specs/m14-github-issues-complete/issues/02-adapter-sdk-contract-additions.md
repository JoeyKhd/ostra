# 02: Adapter SDK: the contract additions and the suite's cases

Status: done
Builder: adapters
Blocked by: none
Features: F-158 (c2), F-160 (c1), F-161 (c5), F-162 (c6), F-163 (c1), F-164 (c1, c3)
Packages: `packages/adapter-sdk`, every tracker adapter and fake (declarations only)
Spec: `../spec.md`, sections 5.2 and 6; ADR 0077 section 10

## What to build

- **Capabilities:** `ticketTypes`, `boardFilter`, `assign`, `commentCommands`, declared by Linear, Jira, GitHub Issues, the Jira fake and the tiny tracker in the same commit, with section 6's values (GitHub's `mentions` turns `true` in ticket 04, not here).
- **`Ticket`:** optional `type`, `assignees`, `fields` (`TicketField`, with `visible`) and `projectFields`. **`BoardRef`:** optional `statusSource`, `filter` (typed as the domain's `TicketConditions` through a structural type in the SDK, so the SDK doesn't import the domain) and `priorityField`.
- **Methods** answering `unsupported` in `TrackerAdapter`: `probeStatuses`, `listTicketTypes`, `listFields`, `setTicketFields`, `assignTicket`, `react`, `listProjectItems`; and `mentionFor(identities)`, whose base answers through `findUsersByEmail`.
- **The tracker suite** (`testing/tracker-suite.ts`) gains the cases section 5.2 names, each skipped where the subject doesn't declare the capability, and the capability cases for the four new flags.

## Done when

- [x] Tests named for `F-160/c1`, `F-164/c1`, `F-164/c3`, `F-163/c1`, `F-158/c2` (as a case a statuses subject runs), `F-161/c5` and `F-162/c6` exist in the suite and pass for every current subject.
- [x] Every adapter compiles and passes its suite with the new declarations.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ grow the tracker contract for GitHub Issues`.

## Comments

- **2026-12-11:** Added `ticketTypes`, `boardFilter`, `assign`, `commentCommands` capabilities, `Ticket`/`BoardRef` optional fields, `TrackerAdapter` base methods (`probeStatuses`, `listTicketTypes`, `listFields`, `setTicketFields`, `assignTicket`, `react`, `listProjectItems`, `mentionFor`), and `tracker-milestone-14-cases.ts` wired into `defineTrackerContractSuite` (`F-158/c2`, `F-160/c1`, `F-161/c5`, `F-162/c6`, `F-163/c1`, `F-164/c1`, `F-164/c3`). Verified with whole-repo `pnpm typecheck`, `pnpm lint`, `pnpm check:licenses`, and `pnpm test`.
