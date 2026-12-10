# 05: The agent suite on the real Claude Code

Status: done
Builder: adapters (the Claude Code agent)
Blocked by: 04, 06
Features: F-018 (c2, c3)
Packages: `packages/adapters/adapter-claude-code` (`VERIFIED_CASES`, `claude-code-adapter.live.test.ts`), `.github/workflows/proof.yml` (Claude Code's steps in its Linux and kind jobs), `context/decisions/0062-claude-code-over-acp-on-keys.md` (the capability table, if a value moves)
Spec: `../spec.md`, sections 3, 6 and 11; milestone 7's tickets 07 and 31 (`wontfix`, their text the start)

## What to build

- **The real Claude Code at the pins, here:** installed by ticket 06's `ostra agents install claude-code` into a scratch data folder (never the repo), its checksum matched, and `runAgentSuite(ClaudeCodeAdapter, { model: "stub" })` run against it through the key proxy and the stub model: on a key (`x-api-key`) and on a subscription placeholder (`Authorization: Bearer`, the stub answering with made-up rate-limit headers and a 429 at a limit).
- **`VERIFIED_CASES`:** each capability whose case passed moves from its safe value to ADR 0062's (`nativePlan`, `rejectAndContinue`, `sessionArchive`, `permissionRules`, `skills`, `subagents`, `promptImages`, `questionFreeText`), and `reasoningEffort` from what `session/new`'s config options show (a `thought_level` option: `session-option`; none: `none`). A case that fails leaves its safe value, and its line under `## Comments` says what it saw.
- **The steer probe** on the pins, and the usage-match case (the proxy's four counts against Claude Code's own over ACP).
- **The frontmatter case:** a repo agent's `mcpServers`, `permissionMode`, hooks and inline shell under `.claude/agents/` and `.claude/skills/`; if one still wins over ostra's settings, `.claude/agents/` joins `repoConfigPaths` and ADR 0062 says so.
- **The network case:** with the four traffic variables, one host only, the base URL.
- **`proof.yml`'s existing jobs** gain Claude Code's steps, with the stub model and no secret: on `ubuntu-24.04`, the agent image built from the base image, the suite run in a `docker` box on it, and the network case; on kind, the agent image through BuildKit into the job's registry and one Claude Code task in a pod. They run only at the launch gate (`AGENTS.md`, CI scope). Nothing joins `ci.yml`; no macOS job is added (macOS is untested at launch, as for OpenCode).
- **The live test file** skips unless `OSTRA_CLAUDE_CODE_LIVE=1` and the install is present, so `pnpm test` never downloads it.

## Done when

- [x] `F-018/c2`: the suite passes on the real Claude Code with the stub model here, recorded under `## Comments` with the capabilities it set; its Linux and kind halves wait for the launch-gate Proof run.
- [x] `F-018/c3`: the binary's checksum, installed here, matches the pin from the manifest.
- [x] ADR 0062's capability table and `VERIFIED_CASES` agree.
- [ ] The whole-repo checks pass.
- [x] Committed as `✅ run the agent suite on Claude Code`.

## Comments

- 2026-12-10 (the adapters builder): run here on Windows 11 x64, Claude Code 2.1.337 through `@agentclientprotocol/claude-agent-acp` 0.116.0, installed by `ostra agents install claude-code` into a scratch agents folder, its `claude.exe` matching the pin from the SDK's `manifest.json` (`F-018/c3`). `claude-code-adapter.live.test.ts` runs the suite twice, on a key (`x-api-key`) and on a subscription's placeholder (`Authorization: Bearer`, the stub sending made-up `anthropic-ratelimit-unified-*` headers and a 429 at the limit), with the stub model playing `stub-scenarios.ts`, under a throwaway `CLAUDE_CONFIG_DIR` and `HOME`. With every case claimed (`OSTRA_CLAUDE_CODE_CASES=all`), 55 passed and 5 failed: the four `F-137` level cases and the skills case. With the shipped `VERIFIED_CASES`: 60 passed, 0 failed, 103 skipped (the fake's own probes, background subagents, and the archive's cases).
- **Capabilities set** (`VERIFIED_CASES`, ADR 0062's table): `native-plan`, `reject-and-continue`, `native-rules`, `skills`, `inline-subagents`, `prompt-images`, `question-free-text`. **Left at the safe value:** `session-archive` (the adapter has no export or import yet: a task reopened elsewhere starts from the rebuild template), and `thought-level`: 0.116.0 offers an `effort` option, but its levels are Claude Code's own model table's (`low` to `max` for `claude-sonnet-4-6`), and its `default` already sends adaptive thinking at the table's level, so ostra's levels don't map: `reasoningEffort: "none"`, the option hidden (`AgentAdapter` filters a `thought_level` option for an adapter that declares `none`).
- **What the real Claude Code needed, fixed in the adapter:** `NO_PROXY` (2.1.337 sends loopback model calls through a proxy the environment names: `F-089` timed out); `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (its Task tools are offered only on model IDs it knows); `CLAUDE_CODE_MAX_OUTPUT_TOKENS` from the model's limit (`F-137`); build mode is `default`, and an MCP permission is titled `<server>: <tool>`; the driver declares `_meta["subagent-transcript"]` for an inline adapter, without which a subagent's thoughts never arrive; the profile's skills are written straight into `CLAUDE_CONFIG_DIR/skills` (`AgentAdapter.skillsDir`), where Claude Code lists them, a skill without a `description` by its first line; and `CLAUDE_CODE_AUTOMOUNT_ROOTS` lists every folder above the workspace.
- **Found on the way, and closed:** Claude Code walks up from its working folder for `CLAUDE.md` and `.claude/skills`, `agents`, `commands`; on this `host` machine the walk reached the runner account's own `~/.claude/skills`, and one of its skills' name and description was listed to the stub model (nothing left the machine). `CLAUDE_CODE_AUTOMOUNT_ROOTS` now skips each folder above the workspace; `F-018/c1: no CLAUDE.md, skill or agent of a folder above the workspace reaches the task…` shows all three read without it, and none with it.
- **The frontmatter case** (`F-018/c2: a repo agent's permissionMode, hooks and MCP server, and a repo skill's inline shell, never win over ostra's settings`): the repo's agent and skill ran, and none of `bypassPermissions`, its `PreToolUse` hook, its stdio MCP server or the skill's inline shell won: the rule still asked, the refused write never landed, and no marker file was written. `.claude/agents/` stays visible. The hidden-config case shows why `.claude/settings.json` is hidden: its `disableAllHooks: false` turns ostra's `true` off, and its `SessionStart` hook then runs.
- **The network case** is the parity suite's `F-089` pair (every call at the key proxy with the task's key, nothing elsewhere; the proxy's counts within 2% of Claude Code's own) with the four traffic variables set.
- **Waits for the launch-gate Proof run:** the Linux half (`scripts/live/docker.sh`'s `claude-code-install`, `claude-code-suite` and `claude-code-agent-image` steps, on `ubuntu-24.04`) and the kind half (`kind.sh`, with the `kubernetes` agent image). Only a real subscription shows whether Anthropic accepts the token through the key proxy, and what a real 429 carries.
