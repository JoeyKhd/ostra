# 06: Runner: Claude Code at its pin, agent images, the agents report

Status: ready-for-agent
Builder: runner
Blocked by: 02, 03
Features: F-018 (c3, c4)
Packages: `apps/runner`, `packages/domain` (the four runner settings' schema, with ticket 08 if it lands first), `docs/configuration.md`
Spec: `../spec.md`, sections 4 ("Preparing Claude Code on a runner"), 5.5 and 5.9; ADR 0062 ("Where the binary comes from"), ADR 0046; milestone 7's tickets 08 and 35 (`wontfix`, their text the start)

## What to build

- **On `host`:** `prepareAgent(adapter)`: `npm install --ignore-scripts --no-audit --no-fund --prefix <OSTRA_AGENTS_DIR>/claude-code/0.116.0` with the three pinned packages at their exact versions and `--registry <OSTRA_NPM_REGISTRY>`, through the async child-process API, as an argument array, with the `npm` beside the runner's own Node (else the one on `PATH`, else `failed: unsupported`, "npm not found"); then `verifyAgentBinary`; then the adapter's `health()` (a managed policy: `failed: unsupported`). A half-done install is removed; two tasks share one install; the checksum is checked again before every launch.
- **On `docker`:** the agent image through milestone 3's snapshot builder, from `imageInstall(baseDigest)`, tagged `ostra-agent-claude-code:0.116.0-<base short>`, once per base digest and version, with `sha256sum -c` against the pin. **On `kubernetes`:** milestone 5's BuildKit pod and the organization's registry, by digest. **`OSTRA_AGENT_IMAGE_CLAUDE_CODE`:** that image, its binary checked before `ready`. A Claude Code box uses the agent image (or a project snapshot on it); nothing is downloaded when a box starts.
- **Saying what it downloads:** the first preparation prints one line in the terminal and the log: the package, its version, its size on disk.
- **`OSTRA_AGENT_PREPARE`** (`auto`, `manual`, `off`), **`OSTRA_AGENTS_DIR`**, **`OSTRA_NPM_REGISTRY`**, **`OSTRA_AGENT_IMAGE_CLAUDE_CODE`**, with defaults and their lines in `docs/configuration.md`.
- **Reporting:** `agents` on `hello` and `status` (with a preparing agent's `progress`), the three `agent.*` events, `agent.prepare` handled, an offer for an agent it can't run or prepare declined `agent-missing`.
- **`ostra agents list`** and **`ostra agents install <agent>`**.
- **The launch record,** in development and test only: the command, arguments and environment's variable names, never a value.

## Done when

- [ ] `F-018/c3`: an install against the fake registry is reported `ready`; a checksum mismatch, a missing platform package, a registry that's down and no `npm` each report `failed` with their reason and leave nothing half-installed; two tasks share one install; the agent image's Dockerfile holds only constants and the base digest, builds against the fake engine and the fake BuildKit, and is reused for a second task; `OSTRA_AGENT_IMAGE_CLAUDE_CODE` with a wrong binary is refused; `pnpm check:images` still finds no Anthropic file in a published image. The real builds wait for the launch-gate Proof run's Linux and kind jobs.
- [ ] `F-018/c4`: a planted managed-policy file reports `failed: unsupported` and the offer is declined `agent-missing`; with `OSTRA_AGENT_PREPARE=off` an offer for a missing agent is declined `agent-missing`.
- [ ] `packages/domain`'s settings test passes with the four settings in `docs/configuration.md`.
- [ ] `ostra agents install claude-code` installs the real pins on this machine and its checksum matches (for ticket 05).
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ install Claude Code at its pin on runners`.

## Comments
