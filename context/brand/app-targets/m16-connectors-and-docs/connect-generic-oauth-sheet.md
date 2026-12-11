# Target: Connect generic OAuth sheet

- **Pictures:** `connect-generic-oauth-sheet.png` / `.webp` (dark, 1440×956), `connect-generic-oauth-sheet-light.png` / `.webp` (light)
- **HTML source:** `html/connect-sheet.html?kind=generic`, `html/states.html` (Intercom US/EU region preset & pre-fallback OAuth)
- **Route:** Right `Sheet` (560px) over `/organization/skills` (`?connect=<slug>`)
- **Features:** F-173 (c1), F-174 (c3), F-175 (c1)
- **Ticket:** 11

## What it shows

1. **Header:** Bundled local SVG mark (`Neon`) with connection title and one-line summary.
2. **Connection name & endpoint preset:** Editable name (`Neon — Acme Prod`) and an optional vendor URL preset selector (`Read-only queries · mcp.neon.tech/mcp?readonly=true`; on regional connectors such as Intercom, Honeycomb, PagerDuty or Webflow this selector switches US / EU endpoints as shown in `connectors-and-docs-states.png`).
3. **Automatic OAuth sign-in & smooth inline fallback:**
   - Top button tries automatic OAuth (`Sign in with Neon (OAuth)` via CIMD on public HTTPS or DCR on private/localhost installs).
   - When DCR is absent or refused for the instance's callback URL, an inline neutral left-ruled notice explains why in plain words (`Automatic registration wasn't accepted for this callback address. Use your own OAuth client from Neon below, or switch to a Neon API token.`) and reveals a two-tab fallback right inside the same sheet:
     - **Use your own OAuth client** (active): copyable callback URI (`https://ostra.acme.dev/api/oauth/mcp/callback`), `Client ID`, and masked optional `Client secret` (stored in secret store).
     - **Use an API token**: masked Bearer token field when the connector supports static API tokens.
4. **Project access:** `All projects` vs `Selected projects`.
5. **Footer:** Secret-store assurance, preset summary (`Read-only preset active`), `Cancel`, and primary `Continue to Neon ↗`.

## States covered

- Inline DCR-refusal fallback to own OAuth client with copyable callback URI (`connect-generic-oauth-sheet.png`, `-light`).
- Pre-fallback clean one-click OAuth with US/EU regional endpoint selector (`connectors-and-docs-states.png`, Intercom).

## Words

- `Endpoint preset` · `Read-only queries`
- `Sign in with Neon (OAuth)`
- `Automatic registration wasn't accepted for this callback address. Use your own OAuth client from Neon below, or switch to a Neon API token.`
- `Use your own OAuth client` · `Use an API token`
- `Callback URI` · `Copy` · `Client ID` · `Client secret`
- `Continue to Neon`
