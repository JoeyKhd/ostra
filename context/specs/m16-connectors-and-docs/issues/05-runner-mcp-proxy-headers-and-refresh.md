# 05: Runner sidecar: MCP 2026-07-28 headers, mid-session 401 refresh and .ostra/docs/

Status: ready-for-agent
Builder: adapters
Blocked by: 02
Features: F-174 (c5, c6), F-178 (c3)
Packages: `apps/runner`, `packages/adapters/adapter-opencode`, `packages/adapters/adapter-claude-code`
Spec: `../spec.md`, section 5.5 and section 7; ADR 0079

## What to build

- **`apps/runner/src/sidecar/mcp-proxy.ts`:**
  - Extend `FORWARDED_REQUEST_HEADERS` to forward MCP `2026-07-28` non-credential headers (`mcp-method`, `mcp-name`, and any header matching `/^mcp-param-[a-z0-9-]+$/i`) while continuing to strip `authorization`, `cookie`, and all agent credentials.
  - Add mutable route-header refresh support (`refreshRoute` callback calling core's `POST /runner/v1/tasks/:taskId/mcp/:name/refresh` with the task's token and `leaseEpoch`, protocol minor 12): buffer JSON-RPC request bodies up to 1 MiB when a route is `refreshable`, trigger a single serialized refresh per route on upstream `401` (or proactively within 60 s of `expiresAt`), and retry the upstream request **once**. Refresh tokens and client secrets never enter the runner or box.
  - On upstream `403` carrying `WWW-Authenticate` with `error="insufficient_scope"`, pass the `403` through to the agent and fire a best-effort non-blocking scope-challenge callback so core records the required scope union for admin re-authorization.
  - Keep structured logging strictly IDs/status/bytes only (never headers, tokens, or JSON-RPC payloads).
- **`.ostra/docs/` writer:** Wire runner's task-file writer to place `linked_doc` blobs under `.ostra/docs/<slug>.md` with the same path-traversal checks and digest verification used for `.ostra/ticket/` (milestone 9).
- **Adapter parity:** Verify and test that both `adapter-opencode` and `adapter-claude-code` configure every proxied HTTP MCP connector with `oauth: false` (or equivalent OAuth-disabled flag) so no agent ever opens an interactive sign-in inside the box.

## Done when

- [ ] Tests named `F-174/c6` pass in `apps/runner/src/sidecar/mcp-proxy.test.ts` proving: `Mcp-Method`, `Mcp-Name`, and `Mcp-Param-*` are forwarded while agent `Authorization`/`Cookie` headers are stripped; upstream `401` triggers one serialized refresh from core and succeeds on retry; two concurrent `401` calls share one refresh; and `403 insufficient_scope` forwards the `403` and reports the challenge (`F-174/c5`).
- [ ] Tests verify `.ostra/docs/<slug>.md` blob placement (`F-178/c3`) and reject path traversal.
- [ ] Adapter tests verify `oauth: false` parity on both `adapter-opencode` and `adapter-claude-code`.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ forward MCP 2026-07-28 headers and refresh tokens on 401`.

## Comments
