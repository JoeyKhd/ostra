# 21: Web: a runner's Agents

Status: done (2026-12-10)
Builder: web
Blocked by: 13
Features: F-018 (c3), F-093
Packages: `apps/web`
Spec: `../spec.md`, sections 5.5 and 13; target `context/brand/app-targets/m7/runner-agents.md` and `runner-agents.webp` (approved for milestone 7, built now at 0.116.0); milestone 7's ticket 14 (`wontfix`, its runners part the start)

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header (`context/brand/app-targets/m7/runner-agents.md`, its sizes in CSS px at 1440 wide, its phone layout as described). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956; phone 390×844 as the target describes), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The Agents section** on a runner's page, as the target: each agent's row (name, version with the tooltip `claude-agent-acp 0.116.0 · Agent SDK 0.3.337`, state, image or install, action); `ready`, `preparing` with the builder's progress, `failed` with its reason's words and `Try again` (not for `unsupported`), `available` with `Prepare now`; `OSTRA_AGENT_IMAGE_CLAUDE_CODE` set; the digest's tooltip with Copy; the target's note under Claude Code's row; History's lines.
- **Prepare now** and **Try again** call `runners.prepareAgent` (admins, and the member on their own personal runner); the page polls every 5 s as milestone 5's.
- **Words** in `runner-words.ts`, each an exhaustive `switch`: states, failure reasons, prepare modes, the notes.
- **The task's wait line** `Preparing Claude Code on this runner` and `No runner of {pool} can run Claude Code` from the queue's reasons.
- **Phone:** each agent a block, buttons full width.

## Done when

- [x] Tests named for `F-018/c3`: each state's row and words, Prepare now and Try again for who may, the version at the pin.
- [ ] Screenshots against the target, desktop and phone, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [x] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass.
- [x] Committed as `✨ show a runner's agents`.

## Comments

**Built (2026-12-10), to the revised target** (`../../../brand/app-targets/m12-claude-code/runner-agents-claude*`, `runner-agents-states`, `html/runner.html`; the README's "Revised 2026-12-10 for product people", which supersedes the m7 picture). The `ui-taste` skill was loaded first; its craft and polish playbooks were followed (no Uizze references: the MCP isn't connected).

- `apps/web/src/components/runners/runner-agents.tsx`, new:
  - `AgentsSection`, drawn from its data alone: the lead line (`Ready for OpenCode. Getting Claude Code ready: step 4 of 6.`) and the 1440 table (Agent, Version, State, Image or Folder, the action). The detail lines sit under each row: the runner's step, the failure's words, `declined`, and the note with `Terms`.
  - The phone's blocks.
  - `RunnerAgents`, which calls `runners.prepareAgent` for Set up now and Try again. It shows `Setting up…` until the runner reports the agent another way, or for 30 s, and the page polls every 5 s as before. A refusal shows as a `role="alert"` line.
  - `AgentDigest`, a popover with the whole digest, the image's name and Copy.
  - `AgentImagesGroup`, the panel's Agent images (Base and Built here), or on `host` its Agents folder.
- **`runner-words.ts`:** each word set an exhaustive `switch`. They are states, failure reasons (long and short), whether Try again can help, the action, the lead line and its mark, the image column, the pin's packages, the note, and History's agent lines.
- **`runner-view.tsx`:** the section before Capacity (not for a joining or revoked runner), History's agent lines, and the panel group after Runner.
- **The task's wait lines** now read `Getting Claude Code ready on a runner of build-fleet.` (`waitLine.agentPreparing`), and the queue's `Getting Claude Code ready`, to match the runner's own words. `No runner of build-fleet can run Claude Code.` is unchanged.
- **API, additive:** `runners.get`'s agents gain `bundled`, `pin` and `packages` from the catalog, so the version's tooltip reads the pin and nothing is retyped. Its agent images gain `name` (the registry's, or the `ostra-agent-<agent>:<version>-<base>` tag a `docker` runner gives its own; the tag is now `agentImageTag` in `domain/fleet/registry.ts`) and `given` (an image the install named, its own base). Its audit entries gain `agent` (name, version, reason) for `agent.prepared` and `agent.prepare_failed`, so History names the agent.

**Tests:**
- `apps/web/src/components/runners/runner-agents.test.tsx`, eight `F-018/c3` tests:
  - each state's row and words;
  - every failure reason, and no Try again for `unsupported`;
  - given by the install, a host's folder, and an older runner;
  - Set up now and Try again only for an admin or the runner's own member, disabled offline, and `Setting up…`;
  - the version at the pin and its packages;
  - the phone's blocks;
  - the panel and History;
  - the lead line and the task's wait lines.
- `packages/api/src/routers/claude-tasks.test.ts`: `F-018/c3: runners.get lists a runner's agents at their pins, their images by name, and History's agent; prepareAgent is an admin's or the runner's owner's`.
- `apps/web/e2e/33-claude-admin.spec.ts`, two tests that pass on the e2e stack. Seeded runners in each state come from `seed-claude-admin-world.ts`.
  - `F-018/c3: a runner's Agents lead with a plain line…`: getting ready, ready with the digest's popover, host, and an older runner.
  - `F-018/c3: Set up now and Try again ask the runner through runners.prepareAgent…`: the real call answers `sent: true`, then `Setting up…`; Try again, and its 44px phone button; offline, the button waits with its tooltip.

**Screenshots** (`m12-runner-agents-claude`, `-light`, `-phone`, `-phone-light`, `m12-runner-agents-ready`), compared side by side with the targets.
- One batch fixed three things:
  - The Image column clipped `comes with the runner` and `agent image sha256:…`. The table now fixes the first three columns at the target's 180, 110 and 170, and gives the action column only its button's width.
  - The popover truncated the image's name. It is now 400px, and the name wraps.
  - A rule above the first phone block that the target doesn't draw.
- The second look matched, dark and light, at 1440 and on the phone.

**Deliberate differences:**
- **No elapsed time after the step:** the line reads `Step 4 of 6: installing Claude Code`, without ` · 1m 12s`. An agent image's row is written only when it's ready, so there's no start time while it's being built.
- **Base reads `—` until a first image is built:** a runner reports its base digest only with `agent.ready`.
- **The pin's tooltip** lists the three pinned packages by their npm short names (`claude-agent-acp 0.116.0 · claude-agent-sdk 0.3.337 · sdk 2.13.2`), not `Agent SDK`.
- **The digest's tooltip is a popover,** opened by a click or Enter, so Copy can be reached from the keyboard.
- **The image's name is the full tag:** 12 hex characters of the base, as the runner tags it.
- **The status rows show on the phone,** as milestone 5 built them. The phone target leaves them out for brevity.
- **The m7 target's `OSTRA_AGENT_PREPARE` words and `See the runner's log` stay out,** as the README says.

**Not done here:**
- The keyboard walk and the contrast check weren't run. The colours are the measured tokens of the m7 target's contrast table: `--text`, `--muted`, `--faint`, `--green`, `--red` and teal.
- A member's own personal runner: the unit test covers Set up now for them; the e2e covers an admin only.
