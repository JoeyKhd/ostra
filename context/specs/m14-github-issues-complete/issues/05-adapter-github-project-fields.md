# 05: adapter-github: reading Projects' fields

Status: done
Builder: adapters
Blocked by: 02
Features: F-165 (c1, c2)
Packages: `packages/adapters/adapter-github`
Spec: `../spec.md`, section 5.3; ADR 0077 section 8; `research/github-issues-complete.md` §8

## What to build

- `listProjectItems(board, project, fieldIds, etag)` = `GET /orgs/{org}/projectsV2/{number}/items?fields=<ids>&q=repo:<owner/repo>&per_page=100`, paged by GitHub's cursor, with `If-None-Match`; a 304 answers "unchanged". Each item: the issue's ID, and each field's value parsed loosely (single-select by option name, iteration by title, number, date and text as given, any other shape as its text).
- `listProjectFields` (milestone 13) answers every field with its type, not only single-selects.
- Tokens: `organization_projects: read` alone, no repo. A personal account's board answers `unsupported` before any request, as milestone 13's Status write does.
- **The fake GitHub:** item field values of every type, an unknown shape, ETags and 304s, the `q` filter by repo.

## Done when

- [x] Tests named for `F-165/c1` (fields read for a board's issues) and `F-165/c2` (paging, a 304, an unknown shape shown as text, no failure).
- [x] The token for these calls holds `organization_projects: read` and nothing else.
- [x] Committed as `✨ read a GitHub Project's fields`.

## Comments

- **2026-12-11:** Implemented `listProjectItems(board, projectNumber, fieldIds, validator)` with cursor paging, `q=repo:<owner/repo>`, `If-None-Match` / `304` unchanged handling, loose value parsing (single-select, iteration, number, date, text, and unknown shapes as text), and read-only `organization_projects: read` tokens (personal accounts return `unsupported` before any request). Widened `listProjectFields` to return every field with its `dataType`. Extended `FakeProjects`/`FakeGitHub` with arbitrary field types, unknown value shapes, ETags/304s, `q` repo filter, and `requestProjectsRead`. Verified `typecheck`, `lint`, and `src/issues/github-issues-adapter.test.ts` (131 passed).
