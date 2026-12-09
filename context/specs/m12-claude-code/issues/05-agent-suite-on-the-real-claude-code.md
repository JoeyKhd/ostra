# 05: The agent suite on the real Claude Code

Status: ready-for-agent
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

- [ ] `F-018/c2`: the suite passes on the real Claude Code with the stub model here, recorded under `## Comments` with the capabilities it set; its Linux and kind halves wait for the launch-gate Proof run.
- [ ] `F-018/c3`: the binary's checksum, installed here, matches the pin from the manifest.
- [ ] ADR 0062's capability table and `VERIFIED_CASES` agree.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✅ run the agent suite on Claude Code`.

## Comments
