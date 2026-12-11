# 12: Web: connector scoping, health, tool-change diff and What the agent got

Status: done
Builder: web
Blocked by: 09, 10 approved
Features: F-173 (c4), F-175 (c1, c5), F-176 (c4), F-177 (c4), F-178 (c4), F-179 (c1, c3)
Packages: `apps/web`
Spec: `../spec.md`, section 13; ADR 0079

## What to build

**Load the `ui-taste` skill first (`AGENTS.md`),** then read `context/brand/brief.md`, `context/brand/app-design.md`, and the approved targets in `context/brand/app-targets/m16-connectors-and-docs/` (`connector-detail-scoping`, `connector-health-and-tools-diff`, `what-the-agent-got-linked-docs`).

- **Connector detail & ADR 0065 project scoping (`F-173/c4`, `F-175/c1`, `c5`):**
  - Show connection name, local logo, health state badge (`Connected`, `Needs reconnect`, `Tools changed`), workspace/service-account identity, authorizing admin & timestamp, and multiple named connections clearly separated.
  - **Project access** editor (org admins only; members read-only): toggle between **All projects** and **Selected projects** with a project checklist matching ADR 0065's Models and keys pattern, warning when removing a project releases idle boxes.
  - **Read-only / Write opt-in** toggle (`F-176/c4`, `F-177/c4`) explaining that plan mode stays read-only and write tools obey profile approval rules.
  - **Details** disclosure holding technical OAuth metadata (issuer, registration mode, granted scopes, canonical `toolListHash`) and never any token value; **Check health** and **Disconnect** actions with confirmation.
- **Attention states (`F-179/c1`, `c3`):**
  - `Needs reconnect` banner with one-click **Reconnect** (showing requested step-up scopes when `403 insufficient_scope` occurred) and a calm note that tasks keep running with this connector skipped until reconnected.
  - `Tools changed` card showing added, removed, and changed tool names with **Accept new tools** and **Dismiss**, plus the pause notice when the organization uses `librarySourceRule: listed`.
- **"What the agent got" linked docs (`F-178/c4`):**
  - Update `apps/web/src/components/tasks/attachments/ticket-context-message.tsx` (and prompt context view) to display pre-fetched linked Notion and Google Docs with local mini-logos, doc title, `.ostra/docs/<slug>.md` path badge, optional tab label, truncation badge when capped at 256 KiB, and quiet skip notes when a link was inaccessible or belonged to another client's connector.

## Done when

- [x] Keyed tests prove `F-173/c4`, `F-175/c1`, `F-175/c5`, `F-176/c4`, `F-177/c4`, `F-178/c4`, `F-179/c1`, `F-179/c3` (`apps/web/src/components/library/connector-detail.test.tsx`, `apps/web/src/components/tasks/attachments/linked-docs.test.tsx`).
- [x] Keyboard-accessible controls, semantic tabs/radios/checkboxes/dialogs, and graphite dark/light theme tokens match the approved M16 targets.
- [x] `pnpm --filter @ostra/web typecheck`, `pnpm --filter @ostra/web lint`, and targeted `pnpm --filter @ostra/web test` pass.
- [x] Committed as `✨ add connector scoping, health and task docs`.

## Comments

- 2026-12-11: Built connector detail page with ADR 0065 project access scoping, read-only default / write opt-in toggle, folded technical OAuth Details (`In secret store`), `Needs reconnect` amber Needs-you banner with step-up scope union, `Tools changed` diff review with Accept/Dismiss and `listed` pause notice, and Disconnect confirmation (`connector-detail.tsx`, `item-page.tsx`); added Linked documents section in "What the agent got" and `Connectors active` section in task Properties (`linked-docs-section.tsx`, `ticket-context-message.tsx`, `task-ticket.tsx`, `task-properties.tsx`, `task-view.tsx`). Keyed tests: `F-173/c4`, `F-175/c1`, `F-175/c5`, `F-176/c4`, `F-177/c4`, `F-178/c4`, `F-179/c1`, `F-179/c3`.
