# 13: Docs: Connectors gallery, self-hosted OAuth, Notion and Google Docs

Status: ready-for-agent
Builder: core
Blocked by: 09
Features: F-173, F-174, F-175, F-176, F-177, F-178, F-179
Packages: `apps/docs`, `docs/`
Spec: `../spec.md`, section 1, section 5.8 and section 6; ADR 0079

## What to build

Write and update user-facing self-hosting documentation in `apps/docs/content/` (and verify `docs/configuration.md` covers all four settings from section 5.8):

- **Connectors gallery & self-hosted OAuth guide:**
  - Plain-English explanation of team-shared connectors (`All projects` vs `Selected projects` per client, never per member) and why dedicated service/bot accounts are recommended.
  - Self-hosted OAuth topology table: public `https://` (`OSTRA_PUBLIC_URL` serves CIMD `/api/oauth/mcp-client.json`), `http://localhost:3000` (DCR `native` or pre-registered OAuth), and private VPN/LAN hostnames (DCR `web` or pre-registered OAuth / Bearer tokens), plus callback URI `<OSTRA_PUBLIC_URL>/api/oauth/mcp/callback`.
  - How ostra keeps tokens out of the box (`mcp-proxy.ts`, mid-session 401 refresh, `oauth: false`), non-blocking `needs-reauth` handling, and tool-list rug-pull checks (`any` vs `listed`).
- **Notion connector guide:**
  - Recommended setup: OAuth on `https://mcp.notion.com/mcp` with a dedicated Notion service-account member;
  - Alternative setups: Business/Enterprise static MCP token (zero browser OAuth) and optional internal REST connection token (`ntn_...`) for page-by-page sharing on Free/Plus;
  - Read-only default vs write opt-in, Notion URLs recognized for `.ostra/docs/` pre-fetch, and Enterprise approved-client allowlists (`Add by redirect URL`).
- **Google Docs connector guide:**
  - Recommended setup: direct-shared GCP Service Account JSON key (enable `docs.googleapis.com` and `drive.googleapis.com`, share specific Docs/folders/Shared Drives with the service account email, zero Domain-Wide Delegation, zero 7-day expiry, ideal for per-client Shared Drives);
  - Workspace 3LO Web OAuth setup (`Internal` audience requiring zero Google verification, `access_type=offline&prompt=consent`, warning about 7-day refresh-token expiry on personal `@gmail.com` Testing apps);
  - Optional advanced setup for Google's hosted `docsmcp.googleapis.com/mcp/v1self` and `drivemcp.googleapis.com/mcp/v1self` (`"Use this client for an AI-powered agent"` checkbox);
  - Multi-tab `?tab=t.<id>` handling and linked-doc pre-fetch limits (`OSTRA_LINKED_DOCS_MAX`, `OSTRA_LINKED_DOCS_MAX_KIB`).

## Done when

- [ ] Docs build and `configuration-reference.test.ts` pass in `apps/docs`.
- [ ] Every URL, endpoint path, scope name, and setting matches ADR 0079 and `docs/configuration.md`.
- [ ] Committed as `📝 document Connectors gallery, MCP OAuth, Notion and Google Docs`.

## Comments
