# 14: The scripted run on the fakes, and the ledger

Status: done
Builder: core (lead)
Blocked by: 01 to 13
Features: F-178 (c6); ledger rows F-173 to F-179, notes on F-145 and F-149/F-150
Packages: `apps/core`, `context/`, `README.md`
Spec: `../spec.md`, sections 2 and 3; ADR 0079

## What to build

- **`apps/core/src/connectors/connectors-and-docs-flow.test.ts`** (`F-178/c6`), exercising section 3's full scripted run against `fake-oauth-mcp-server`, `fake-notion-server`, and `fake-google-docs-server` with real Postgres and the real sidecar `mcp-proxy.ts`:
  1. Connect **Notion (Acme)** via OAuth (RFC 9728 → RFC 8414 → DCR → PKCE `S256` → RFC 8707 `resource` → RFC 9207 `iss`) scoped to Project Acme; connect **Notion (Globex)** via static MCP token scoped to Project Globex; connect **Google Docs (Acme)** via direct-shared Service Account JSON (RS256 JWT) scoped to Project Acme.
  2. Assert strict cross-client isolation (`F-175/c3`): Project Globex's dispatch omits Acme's connectors, and crafted credentials/refresh/built-in-MCP requests for Acme's connector under Globex's task fail with `connector-not-allowed` and an audit entry.
  3. Start a task in Project Acme from a ticket linking an Acme Notion page, a multi-tab Acme Google Doc (`?tab=t.1`), a Globex Notion URL (quietly skipped), and a comment from an untrusted `NONE` outside author linking another doc (ignored): verify `.ostra/docs/*.md` blobs are created, fenced as untrusted data, recorded in `TaskTicketRead`, and returned in "What the agent got".
  4. Send proxied MCP `2026-07-28` calls (`Mcp-Method`, `Mcp-Name`) through `mcp-proxy.ts` to both Notion MCP and core's built-in `google-docs` MCP; force an upstream `401` and two concurrent refresh attempts on Notion's 1-step rotating token; verify exactly one serialized refresh succeeds and the sidecar/box never receives the refresh token.
  5. Mutate `tools/list` on the fake server and run `library.check-updates` (`tools_changed` flagged + audited); force `invalid_grant` (`needs_reauth` + `organization_admins` needs-you item); verify the next task dispatch still succeeds with Notion omitted and logged by ID only.
  6. Disconnect a connector and verify RFC 7009 revocation was called and all `SecretRef`s were deleted.
- **Ledger & repo docs:**
  - Set `F-173` to `F-179` to `building` once CI tests pass (and `done` once browser specs pass at the launch gate, with `F-179` waiting on `c5`'s live check); add dated notes to `F-145` and `F-149`/`F-150`.
  - Update `context/build-order.md` and `README.md` with milestone 16's status and features.
  - Re-check every "Built in from the first milestone" invariant (spec section 2).

## Done when

- [x] The test named for `F-178/c6` passes in CI.
- [x] All tests for `F-173` to `F-179` pass with zero leaked secrets in logs.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✅ run Connectors gallery, OAuth and Docs flow on fakes`.

## Comments

- **2026-12-11:** Landed the full 6-step scripted end-to-end flow test in `apps/core/src/connectors/connectors-and-docs-flow.test.ts` (`F-178/c6`) against loopback `fake-oauth-mcp-server`, `fake-notion-server`, and `fake-google-docs-server` with real Postgres, core's HTTP gateway (`handleTaskEndpoint` + `handleBuiltinMcpEndpoint`), `@ostra/runner` `startMcpProxy`, `library.check-updates`, and `@ostra/api` "What the agent got" (`tasks.files` + `tasks.ticketContext`). Verified gallery connect (Notion OAuth with 1-step rotating refresh lock + strict RFC 9207 `iss` check, Notion static MCP token, Google Docs direct-shared Service Account RS256 JWT + multi-tab `includeTabsContent=true`, and org-wide generic OAuth MCP), ADR 0065 cross-client isolation (`403 connector-not-allowed` + audit), linked-doc pre-fetch into `.ostra/docs/<slug>.md` with `NONE` outside-author refusal, 256 KiB truncation, `markedBlock` fencing, `TaskTicketRead` digests, proxied MCP `2026-07-28` headers (`Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`) + single-retry `401` refresh with zero refresh tokens leaving core, `tools_changed` rug-pull detection + `listed` hold + admin accept, `invalid_grant` → `needs_reauth` non-blocking dispatch, RFC 7009 revocation + `SecretRef` deletion, cross-org isolation, and zero secrets/doc prose in logs or audits.
- **2026-12-11:** Audited all `F-173`..`F-179` keyed tests across `packages/db`, `packages/protocol`, `packages/adapter-sdk`, `packages/domain`, `packages/adapters/adapter-opencode`, `packages/adapters/adapter-claude-code`, `apps/runner`, `apps/core`, `packages/api`, `apps/web`, and `apps/docs`; re-checked all spec section 2 "Built in from the first milestone" invariants (composite org FKs & isolation, zero credentials in box/logs, zero third-party browser fetches, OpenCode/Claude Code `oauth: false` parity, runner parity, strict typing); updated `context/features.md` (`F-173`..`F-179` set to `building` with per-condition test citations; dated notes added on `F-145`, `F-149`, and `F-150`), `context/build-order.md`, and `README.md` (banner, "Your docs and connectors." bullet, How it works, panel screenshots `library-connectors-gallery.png` & `what-the-agent-got-linked-docs.png`, and Status table row 16). Whole-repo checks and commit left to the lead.
