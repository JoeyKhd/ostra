# 01: DB: the ticket cache's type, assignees, fields and Project fields

Status: done
Builder: core
Blocked by: none
Features: F-160 (c1), F-164 (c1), F-159 (c1), F-165 (c1), F-162 (c4)
Packages: `packages/db`
Spec: `../spec.md`, section 5.1; ADR 0077

## What to build

One migration after the latest on `main`, `<timestamp>_github_issues_complete`, adding nullable columns to the ticket cache (`Ticket`): `typeId`, `typeName` (String), `assignees` (Json, at most 10 `{ id, name }`), `fields` (Json), `projectFields` (Json) and `commandReplyAt` (DateTime). `assigneeId` stays the first assignee. No row is rewritten, no column is dropped or renamed. The generated client is committed as milestone 13's was.

## Done when

- [x] The migration's test runs it over a milestone 13 database with Linear, Jira and GitHub Issues tickets: every row reads back unchanged, the new columns start null, and new values insert.
- [x] The isolation test's second organization holds a ticket with a type, assignees and fields, invisible to the first.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ cache a ticket's type, assignees and fields`.

## Comments

- **2026-12-11:** Migration `20261211100000_github_issues_complete` adds `typeId`, `typeName`, `assignees`, `fields`, `projectFields`, and `commandReplyAt` to `ticket`. Verified `packages/db/src/schema-m14.test.ts` (`F-160/c1`, `F-164/c1`, `F-159/c1`, `F-165/c1`, `F-162/c4`), `packages/api/src/isolation/every-record.test.ts`, and whole-repo `pnpm typecheck`, `pnpm lint`, `pnpm check:licenses`, and `pnpm test`.
