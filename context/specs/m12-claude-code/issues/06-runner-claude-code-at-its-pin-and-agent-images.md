# 06: Runner: Claude Code at its pin, agent images, the agents report

Status: done
Builder: runner
Blocked by: 02, 03
Features: F-018 (c3, c4)
Packages: `apps/runner`, `packages/domain` (the four runner settings' schema, with ticket 08 if it lands first), `docs/configuration.md`
Spec: `../spec.md`, sections 4 ("Preparing Claude Code on a runner"), 5.5 and 5.9; ADR 0062 ("Where the binary comes from"), ADR 0046; milestone 7's tickets 08 and 35 (`wontfix`, their text the start)

## What to build

- **On `host`:** `prepareAgent(adapter)`: `npm install --ignore-scripts --no-audit --no-fund --prefix <OSTRA_AGENTS_DIR>/claude-code/0.116.0` with the three pinned packages at their exact versions and `--registry <OSTRA_RUNNER_NPM_REGISTRY>`, through the async child-process API, as an argument array, with the `npm` beside the runner's own Node (else the one on `PATH`, else `failed: unsupported`, "npm not found"); then `verifyAgentBinary`; then the adapter's `health()` (a managed policy: `failed: unsupported`). A half-done install is removed; two tasks share one install; the checksum is checked again before every launch.
- **On `docker`:** the agent image through milestone 3's snapshot builder, from `imageInstall(baseDigest)`, tagged `ostra-agent-claude-code:0.116.0-<base short>`, once per base digest and version, with `sha256sum -c` against the pin. **On `kubernetes`:** milestone 5's BuildKit pod and the organization's registry, by digest. **`OSTRA_AGENT_IMAGE_CLAUDE_CODE`:** that image, its binary checked before `ready`. A Claude Code box uses the agent image (or a project snapshot on it); nothing is downloaded when a box starts.
- **Saying what it downloads:** the first preparation prints one line in the terminal and the log: the package, its version, its size on disk.
- **`OSTRA_AGENT_PREPARE`** (`auto`, `manual`, `off`), **`OSTRA_AGENTS_DIR`**, **`OSTRA_RUNNER_NPM_REGISTRY`** (the pin's, now also the agents'), **`OSTRA_AGENT_IMAGE_CLAUDE_CODE`**, with defaults and their lines in `docs/configuration.md`.
- **Reporting:** `agents` on `hello` and `status` (with a preparing agent's `progress`), the three `agent.*` events, `agent.prepare` handled, an offer for an agent it can't run or prepare declined `agent-missing`.
- **`ostra agents list`** and **`ostra agents install <agent>`**.
- **The launch record,** in development and test only: the command, arguments and environment's variable names, never a value.

## Done when

- [x] `F-018/c3`: an install against the fake registry is reported `ready`; a checksum mismatch, a missing platform package, a registry that's down and no `npm` each report `failed` with their reason and leave nothing half-installed; two tasks share one install; the agent image's Dockerfile holds only constants and the base digest, builds against the fake engine and the fake BuildKit, and is reused for a second task; `OSTRA_AGENT_IMAGE_CLAUDE_CODE` with a wrong binary is refused; `pnpm check:images` still finds no Anthropic file in a published image. The real builds wait for the launch-gate Proof run's Linux and kind jobs.
- [x] `F-018/c4`: a planted managed-policy file reports `failed: unsupported` and the offer is declined `agent-missing`; with `OSTRA_AGENT_PREPARE=off` an offer for a missing agent is declined `agent-missing`.
- [x] `packages/domain`'s settings test passes with the four settings in `docs/configuration.md`.
- [x] `ostra agents install claude-code` installs the real pins on this machine and its checksum matches (for ticket 05).
- [x] The whole-repo checks pass.
- [x] Committed as `✨ install Claude Code at its pin on runners`.

## Comments

- **Done 2026-12-10.** The tests, by key:
  - `F-018/c3`:
    - `apps/runner/src/agents/host-install.test.ts`: npm's real install from the fake registry, with stand-in packages under the real names. Covers ready, a checksum mismatch, a missing platform package, a registry without the pins, and no npm, none of which leaves a staging folder. Two tasks' preparations are one. The first preparation's line names the package, version and size, never a path. Also `ostra agents install` and `list`.
    - `docker-agent-image.test.ts`: against the fake Engine and a fake BuildKit. The Dockerfile is exactly the base, the adapter's constant lines and the `sha256sum -c` line, with an empty context and the registry as its one build argument. It's found again and not rebuilt. Two Claude Code boxes start from the one agent image, with no pull. `OSTRA_AGENT_IMAGE_CLAUDE_CODE` with a wrong binary is refused, checked in a throwaway container with no network. A missing image is `registry`.
    - `agent-supply.test.ts`: `agents` in `hello` and `status` (a preparing agent's `progress`), and the three `agent.*` events through the real connection, which the fake gateway parses.
    - `deploy-checks`: the `no-anthropic` rule. No Dockerfile instruction installs, copies or downloads Claude Code, and no image's install bundles an `@anthropic-ai/*` package or the ACP adapter.
  - `F-018/c4`: in `agent-supply.test.ts` and `host-install.test.ts`, a planted managed-policy file gives `failed: unsupported`, runs no npm, and the offer is declined `agent-missing`. `OSTRA_AGENT_PREPARE=off` declines it too, and Prepare now is refused `agent-prepare-off`. On `auto`, the decline starts one preparation.
  - The docs site's CLI reference (`apps/docs/content/reference/cli.mdx`) lists `ostra agents install` and `list` and the three new settings, which its test (F-058/c1) holds to `ostra --help`.
  - The launch record: `task-host.test.ts` logs the agent, its command, its arguments and its environment's variable names, never a value. It's on for a runner run from source, and in tests.
- **The registry is `OSTRA_RUNNER_NPM_REGISTRY`, not a new `OSTRA_NPM_REGISTRY`.** The runner already had one npm registry setting (the pin's, ticket 19 of milestone 5), so an agent's install uses it too. A second variable naming the same registry would only drift. Spec section 5.9 says so. The agent image's build argument keeps the name `OSTRA_NPM_REGISTRY`, inside the Dockerfile only.
- **The dispatch names its agent** (`dispatch.agent`, minor 11, the commit before this one). The offer is answered before the spec is fetched, so the runner can't read the agent from the spec. Core sets it (ticket 10); a missing one means OpenCode.
- **An offer is taken only when its agent is `ready`.** Otherwise it's declined `agent-missing`, and on `auto` the decline starts the preparation, so core offers the task again on `agent.ready`.
- **On `docker`, a Claude Code box starts from the agent image, in the base image's place.** A local project snapshot is built on the base image and has no Claude Code, so such a box sets up in full. A registry snapshot (F-120) still wins: core builds it on the agent image (ticket 10). An environment's own base image isn't used for a Claude Code task yet. Its agent image would be built on that base, and that waits for core's snapshot work.
- **`kubernetes` reports Claude Code `failed: unsupported` for now.** An agent image there needs milestone 5's BuildKit pod and a push credential for agent images, which core doesn't issue yet. `docs/configuration.md` says so. A pool on `kubernetes` runs OpenCode, and core offers Claude Code tasks to the other runners.
- **The real builds wait for the launch-gate Proof run:** the agent image on Linux, and its check in a box. So does the `host` pool runner's agent user reading `<data folder>/agents`, which is unverified.
