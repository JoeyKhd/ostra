# Target: Connector health & tools-changed diff

- **Pictures:** `connector-health-and-tools-diff.png` / `.webp` (dark, 1440×956), `connector-health-and-tools-diff-light.png` / `.webp` (light)
- **HTML source:** `html/connector-detail.html?view=attention`, `html/states.html` (`Any source` warn-only diff, Home › Needs you item, IDs-only audit log)
- **Route:** `/organization/skills/[item-id]?tab=attention` (opens on `Attention` when `needs_reauth` or `tools_changed` is active)
- **Features:** F-174 (c5), F-179 (c1, c2, c3, c4)
- **Ticket:** 12

## What it shows

1. **Header badges:** `Needs reconnect` (Buoy Amber) and `Tools changed · 3` (teal), with `Attention 2` tab active first.
2. **`Needs reconnect` amber left-ruled block (`Needs you · Org admins`):**
   - Plain explanation of `invalid_grant` (saved tokens cleared, no retry loop) plus step-up permission demand.
   - Combined step-up scope union line showing existing scopes (`read:content`, `read:users`) alongside newly required scopes (`+ read:comments` highlighted in teal) so previously granted permissions are never dropped.
   - Primary amber `Reconnect Notion ↗` button, ghost `Check again`, and calm non-blocking note (`Tasks keep running with Notion skipped until an admin reconnects.`).
3. **`Tools changed` review section & diff frame:**
   - Neutral `--line-3` left-ruled heading (`Tools changed on Notion — Acme · detected 11 Dec at 13:40`) with `Dismiss` (outline) and primary `Accept new tools` (`check`).
   - Pause notice for organizations using `Install from: Only your list` (`librarySourceRule: listed`): explains the connector is paused on new tasks until an admin accepts while tasks keep starting non-blockingly. (The warn-only `Any source` variant is shown on `connectors-and-docs-states.png`.)
   - Structured tool diff frame showing hash transition (`sha256 8a4f…c21e → 3d91…b04a`), summary counts (`+1 ~1 −1`), added tool row (`--diff-add` / green `+`), input-schema changed row (teal `~`), removed tool row (`--diff-del` / red `−`), and folded unchanged tools row.
4. **Right properties panel (320px):** `Health` summary (`Needs reconnect`, `Last error: invalid_grant`, `Dispatch: Omitted, non-blocking`, `Tool check: 3 changes waiting`, `Source rule: Only your list (paused)`), `Project access`, and `Details` (`Registration`, `Issuer`, `Saved hash`, `Pending hash`, `Audit: Logged (IDs only)`).

## States covered

- `Needs reconnect` with step-up scope union + `Tools changed` under `Only your list` pause (`connector-health-and-tools-diff.png`, `-light`).
- `Tools changed` under `Any source` warn-only policy, Home › Needs you item for org admins, and IDs-only audit log rows (`connectors-and-docs-states.png`).

## Words

- `Needs reconnect` · `Needs you · Org admins` · `Reconnect Notion`
- `Reconnecting requests the combined scopes:`
- `Tasks keep running with Notion skipped until an admin reconnects.`
- `Tools changed on Notion — Acme` · `Dismiss` · `Accept new tools`
- `Paused on new tasks because Acme Corp's library policy is Only your list. Tasks keep starting without this connector until an admin accepts these changes.`
- `Tool-list hash` · `Added` · `Schema changed` · `Removed`
