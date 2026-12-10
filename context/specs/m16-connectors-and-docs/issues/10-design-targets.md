# 10: The design targets

Status: ready-for-agent
Builder: design
Blocked by: none
Features: F-173, F-175, F-176, F-177, F-178, F-179 (their screens)
Packages: `context/brand/app-targets/m16-connectors-and-docs/`
Spec: `../spec.md`, section 13

## What to build

**Load the `ui-taste` skill first, every time, with no exceptions (`AGENTS.md`).** Then read `context/brand/brief.md`, `context/brand/app-design.md`, and milestone 8's library targets (`context/brand/app-targets/`), and draw section 13's seven targets image first in `context/brand/app-targets/m16-connectors-and-docs/`, in the panel's graphite theme, each with its `.md` (what it shows, the states it covers, its exact words) and its prompt:

1. `library-connectors-gallery` (Connectors tab active first ahead of Skills and MCP servers, 24 curated cards with local SVG marks, Notion & Google Docs featured at top, local monograms for custom servers);
2. `connect-notion-sheet` (OAuth with dedicated service-account guidance, Business/Enterprise MCP token, optional `ntn_...` REST token, project scope, read-only default);
3. `connect-google-docs-sheet` (direct-shared Service Account JSON recommended with zero-DWD note vs Google Workspace `Internal` 3LO OAuth with copyable callback URI, project scope, read-only default);
4. `connect-generic-oauth-sheet` (region/read-only URL preset, automatic OAuth button, inline DCR-refusal fallback to own OAuth client or API token);
5. `connector-detail-scoping` (status, workspace/SA identity, who connected & when, `All projects` vs `Selected projects` checklist matching ADR 0065, read-only / write opt-in, Details drawer for scopes/issuer/hash, Disconnect);
6. `connector-health-and-tools-diff` (`Needs reconnect` banner with step-up scope union note and non-blocking note; `Tools changed` diff with Accept/Dismiss and `listed` pause note);
7. `what-the-agent-got-linked-docs` (Linked documents in task context showing Notion & Google Docs titles, `.ostra/docs/<slug>.md`, tab badge, truncation notice, quiet skip note).

Write for a product person first: plain English on the surface, technical OAuth parameters behind Details, zero third-party image references. Show the targets to the maintainer as image links in the repo, never as an artifact page.

## Done when

- [ ] Seven targets and their notes are in `context/brand/app-targets/m16-connectors-and-docs/`.
- [ ] The maintainer approved them; tickets 11 and 12 are released.
- [ ] Committed as `🎨 draw milestone 16's targets`.

## Comments
