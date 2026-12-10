# 15: The maintainer's steps and the live checks

Status: ready-for-human
Builder: maintainer
Blocked by: none
Features: F-179 (c5); live evidence for F-174, F-176, F-177, F-178
Packages: none (design targets, test Notion & Google workspaces)
Spec: `../spec.md`, sections 3 and 11; ADR 0079

## What to build

| What | Needed for | Notes |
|---|---|---|
| Approve the design targets in `context/brand/app-targets/m16-connectors-and-docs/` | Tickets 11 and 12 | Drawn by ticket 10 |
| Answer Q402 to Q408, or let the working defaults stand | The spec builds the defaults | `context/open-questions.md` |
| Prepare a test Notion workspace (ideally with a dedicated bot/service user, plus an optional Business/Enterprise MCP token if available) | Launch-gate live check (`F-179/c5`) | Credentials stay in `~/.config/ostra-dev/` or entered in the local test panel; never committed |
| Prepare a test Google Cloud project with `docs.googleapis.com` and `drive.googleapis.com` enabled, a direct-shared Service Account JSON key (shared on a test folder/Shared Drive with a multi-tab Google Doc), and optionally an `Internal` Workspace Web OAuth client | Launch-gate live check (`F-179/c5`) | No Domain-Wide Delegation; keys live outside the repo |
| Run and review the launch-gate live checks | Milestone 7's ticket 32 | Connect Notion and Google Docs, start a task from a ticket linking both, verify `.ostra/docs/*.md` pre-fetch + live MCP tool calls + token refresh, and verify unverified vendor facts from `gallery §7` and `docs §9` (Notion `?p=` peek links, multi-tab Drive `files.export`, `*mcp.googleapis.com/mcp/v1self` behavior) |

## Done when

- [ ] The targets in `context/brand/app-targets/m16-connectors-and-docs/` are approved, and tickets 11 and 12 are released.
- [ ] The live checks (`F-179/c5`) ran in the launch gate's demo, and any newly confirmed vendor facts are recorded in `research/mcp-connectors-gallery.md`, `research/documents-notion-and-google-docs.md`, and the docs.

## Comments
