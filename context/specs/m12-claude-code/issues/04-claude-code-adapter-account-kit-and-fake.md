# 04: The Claude Code adapter, its account kit and its fake

Status: ready-for-agent
Builder: adapters (the Claude Code agent)
Blocked by: 03
Features: F-018 (c1, c2, c5, c6, c8)
Packages: `packages/adapters/adapter-claude-code` (new, Apache-2.0), `scripts/pin-checksums.ts` (or the adapter's own script)
Spec: `../spec.md`, sections 5.4 and 6; ADR 0062 (as amended 2026-12-09); `research/claude-code-acp.md` §7 and §8; `research/spike-claude-code-subscription.md`; milestone 7's tickets 06 and 38 (`wontfix`, their text the start)

## What to build

- **The package:** `ClaudeCodeAdapter extends AgentAdapter`, `name = "claude-code"`, one level deep, with `LICENSE`, `package.json` (`license: Apache-2.0`, no `@anthropic-ai` or `@agentclientprotocol/claude-agent-acp` dependency), its vitest config, and its registration beside OpenCode's.
- **The pins:** `@agentclientprotocol/claude-agent-acp` 0.116.0, `@anthropic-ai/claude-agent-sdk` 0.3.337 (Claude Code 2.1.337), `@agentclientprotocol/sdk` 2.13.2, as `install: { kind: "npm", packages: [all three], … }`; the binary's SHA-256 per platform copied from the SDK 0.3.337 tarball's `manifest.json` by the pin script, which fetches the tarball into a scratch folder, reads the manifest, writes the constants and prints the diff. `imageInstall(baseDigest)`.
- **`requires: ["anthropic-messages"]`; `optionsSchema`: `{ stripExperimentalBetas: boolean }`** (default false; ignored on a subscription).
- **`prepareLaunch`:** the argument array and ADR 0062's environment (spec section 5.4), on a key and on a subscription; the files in `<agentDir>/claude/` (`CLAUDE.md`, `settings.json` with the `ask` rules, the deny list, the MCP servers, the three hardening keys and no `apiKeyHelper`, the task kinds' `deny` rules, `skills/`); `repoConfigPaths`. Every value from the input or a constant; nothing from the runner's own environment.
- **`health()`:** the pinned install, the checksum, and on `host` no managed policy (`managed-settings.json`, `managed-settings.d/`, `managed-mcp.json`, the `Policies\ClaudeCode` registry value read with `reg query` as an argument array, the `com.anthropic.claudecode` domain on macOS), reported `unsupported` with "this machine's managed Claude Code policy would apply to its tasks", never its content. Paths injectable.
- **The subscription:** `memberSubscription: true`; `readSubscriptionReply` (section 5.4); `subscriptionModels`.
- **Subagents:** `subagents: "inline"`, `subagentOf` from the stamp or the plan ID's suffix.
- **The account kit** (`src/account/`): `authorizeUrl`, `parsePastedCode`, `exchangeCode` (the token, `account.uuid` and `account.email_address`, the expiry), `readProfile` (the plan, and the account's UUID when it answers), and the constants (the authorize page, the token endpoint, the manual redirect, Claude Code's public client ID, `user:inference`, `expires_in: 31536000`), with `research/claude-code-acp.md` §8.6 as their source in a comment. `fetch` injected; a JSON answer parsed by a loose Zod schema; no token in an error or a log line.
- **`FakeClaudeCode`** (`src/testing/fake-claude-code.ts`) and **the fake sign-in** (`src/testing/fake-claude-account.ts`), spec section 8.
- **Capabilities:** section 6, each `true` behind `VERIFIED_CASES`, safe values until ticket 05 fills it.
- **The contract test** (`claude-code-adapter.contract.test.ts`): `runAgentSuite` on `ClaudeCodeAdapter` with `FakeClaudeCode` in place of the binary, in CI.

## Done when

- [ ] `F-018/c1`: the launch's arguments and environment against the allowlist, on a key and on a subscription, with a polluted runner environment (a real-looking OAuth token, `CLAUDE_CODE_EXECUTABLE`, `CLAUDE_CODE_USE_BEDROCK`, an AWS key, `ANTHROPIC_API_KEY`) that reaches nothing; `<node>` is `process.execPath`, never a `node` on a planted `PATH`; `--hide-claude-auth` on every launch; on Windows `CLAUDE_CODE_GIT_BASH_PATH` from a fake Git install, and absent without one.
- [ ] `F-018/c2`: the agent suite passes on the fake in CI, every capability at its safe value or proved.
- [ ] `F-018/c5`: `requires` and `subscriptionModels` read by the catalog's test.
- [ ] `F-018/c6`: the authorize URL carries the PKCE challenge, `S256`, the state, `code=true`, the manual redirect and the single scope; a pasted `code#state` splits, and a URL, a localhost address or a short code is refused; the exchange sends the verifier once and reads the token, the account's UUID and email, and the expiry; the profile read's three outcomes, with the account's UUID when it answers.
- [ ] `F-018/c8`: on a subscription the fake key is in `CLAUDE_CODE_OAUTH_TOKEN` only, `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are unset, and `settings.json` has no `apiKeyHelper`; `FakeClaudeCode` sends it as `Authorization: Bearer`.
- [ ] `health()` refuses a changed binary and a planted managed-policy file; the pin script's constants match the manifest it read.
- [ ] `pnpm check:licenses` passes, and the package lists no Anthropic package.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ add the Claude Code adapter`.

## Comments
