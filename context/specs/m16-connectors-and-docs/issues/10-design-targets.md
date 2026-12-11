# 10: The design targets

Status: done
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

- [x] Seven targets and their notes are in `context/brand/app-targets/m16-connectors-and-docs/`.
- [x] Approved for build per maintainer's 2026-12-11 non-stop go-ahead; tickets 11 and 12 are released.
- [ ] Committed as `🎨 draw milestone 16's targets`.

## Comments

- **2026-12-11 (design agent):** Loaded `ui-taste` (`new-work.md`, `operate.md`, `craft.md`), `context/brand/brief.md`, `context/brand/app-design.md`, and milestone 8/14/15 target conventions, then built real HTML targets on the panel's CSS & fonts in `context/brand/app-targets/m16-connectors-and-docs/` (zero third-party image loads; all 24 curated connectors rendered via bundled local inline SVGs in `html/m16.js`).
  - Rendered **19 PNGs (@2×) and 19 WebPs (@1×)** via Playwright + `to-webp.py`:
    - Desktop dark + light (1440×956): `library-connectors-gallery`, `connect-notion-sheet`, `connect-google-docs-sheet`, `connect-generic-oauth-sheet`, `connector-detail-scoping`, `connector-health-and-tools-diff`, `what-the-agent-got-linked-docs` (each with `-light`).
    - Phone dark + light (390×844): `library-connectors-gallery-phone`, `connector-detail-scoping-phone` (each with `-light`).
    - State board (1440×auto dark): `connectors-and-docs-states` (all 24 local SVG marks specimen grid, custom monogram tiles & member suggestion view, Notion MCP/REST token tabs, Google Workspace OAuth tab, Intercom US/EU preset, `Any source` warn-only tool diff, Home › Needs you item, and IDs-only audit log rows).
  - Visually inspected every rendered PNG and fixed 6 defects in a batch before re-rendering and re-inspecting: gallery filter row wrapping & clipping row 5/footer bar, linked-doc title truncation (`Q1 Billing & Tax PRD`) & Properties group top divider/live-task label, audit log column collision on `library.connector_credentials_refused`, `ADR 0065` jargon in `connector-detail-scoping`, and two-line/technical footer hints on Notion & Google Docs sheets.
  - Wrote `README.md` and all 7 per-target `.md` notes; approved for build per maintainer's 2026-12-11 non-stop go-ahead (left unstaged in worktree `C:/Users/santi/ostra-wt/m16-design` for lead commit).
