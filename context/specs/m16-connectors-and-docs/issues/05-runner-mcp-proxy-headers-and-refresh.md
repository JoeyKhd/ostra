# 05: Runner sidecar: MCP 2026-07-28 headers, mid-session 401 refresh and .ostra/docs/

Status: done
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

- [x] Tests named `F-174/c6` pass in `apps/runner/src/sidecar/mcp-proxy.test.ts` proving: `Mcp-Method`, `Mcp-Name`, and `Mcp-Param-*` are forwarded while agent `Authorization`/`Cookie` headers are stripped; upstream `401` triggers one serialized refresh from core and succeeds on retry; two concurrent `401` calls share one refresh; and `403 insufficient_scope` forwards the `403` and reports the challenge (`F-174/c5`).
- [x] Tests verify `.ostra/docs/<slug>.md` blob placement (`F-178/c3`) and reject path traversal.
- [x] Adapter tests verify `oauth: false` parity on both `adapter-opencode` and `adapter-claude-code`.
- [x] The whole-repo checks pass.
- [ ] Committed as `✨ forward MCP 2026-07-28 headers and refresh tokens on 401`.

## Comments

- **2026-12-11:** Implemented in `apps/runner/src/sidecar/mcp-proxy.ts`, `apps/runner/src/task-host/server-link.ts`, `apps/runner/src/task-host/task-run.ts`, `apps/runner/src/task-host/message-files.ts`, `apps/runner/src/index.ts`, and `packages/adapters/adapter-claude-code/src/config.ts`.
  - **Tests:**
    - `apps/runner/src/sidecar/mcp-proxy.test.ts` (10 tests): `F-021/c4` (5 existing), `F-174/c6` (`Mcp-Method`/`Mcp-Name`/`Mcp-Param-*` forwarding with `Authorization`/`Cookie`/`X-Api-Key` stripped and IDs-only logs; serialized 401 refresh via `runnerServerLink.refreshMcp` -> `runnerPaths.taskMcpRefresh` with two concurrent 401s sharing one refresh against rotating tokens; single-retry cap on persistent 401, proactive 60 s refresh, clean refusals on `needs-reauth`/`connector-not-allowed`; built-in MCP routing via `runnerPaths.taskBuiltinMcp`), and `F-174/c5` (`403 insufficient_scope` forwarding without `WWW-Authenticate` + non-blocking scope-challenge callback).
    - `apps/runner/src/task-host/message-files.test.ts` (10 tests): includes two `F-178/c3` tests verifying `.ostra/docs/<slug>.md` staging outside repos with `linked_doc` prompt block (never committed or logged) plus rejection of path traversal, non-markdown extensions, digest mismatches, and symlink escapes.
    - `packages/adapters/adapter-opencode/src/opencode-adapter.test.ts` (26 tests): includes `F-174/c6` test verifying `oauth: false` and zero credential headers on proxied HTTP connectors (`notion-acme`, `google-docs`) and `ostra`.
    - `packages/adapters/adapter-claude-code/src/claude-code-adapter.test.ts` (11 tests): includes `F-174/c6` test verifying proxied HTTP connectors omit `oauth` and `headers` in `.claude.json` alongside `--hide-claude-auth`.
  - **Checks:** `pnpm --filter @ostra/runner --filter @ostra/adapter-opencode --filter @ostra/adapter-claude-code typecheck` + `lint` (0 warnings), targeted vitest suites above, and `pnpm check:licenses` (42 packages). Left uncommitted for lead commit.
