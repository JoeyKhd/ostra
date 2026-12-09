# The launch gates, and how v1 is released

**Status:** accepted (2026-11-19, on the maintainer's delegation for milestone 7's spec). Settles Q256, Q257, Q258 and Q259. Amends ADR 0045 (publishing in practice) and ADR 0061 (the load test as the gate). Covers F-076's measure, F-117's gate, the security review of the box, and publishing. **It answers none of the maintainer's legal items** (Q109, Q110 and the legal review of ADR 0048): it plans around them, and the release waits for them. **Amended 2026-11-19:** Q109 and Q110 were settled the same day (ADR 0048) with no lawyer's review, so the legal gate below is now the repo's own state, and the release waits for nothing legal. **Amended again 2026-11-19:** Claude Code (F-018) moved after v1 on the maintainer's word, so the agent gate is OpenCode's suite, the load test's mix stays milestone 5's, and the security review covers one agent. **Amended 2026-11-21, on the maintainer's word** ("Launch gate only"; "Keep tests, drop extras"): the `Proof` workflow runs once, as a gate of its own, beside the load test and the security review, and never while building; the proof files and `pnpm check:proof` are gone, so the ledger gate reads the ledger and CI. **Amended 2026-12-09, on the maintainer's word** ("i think some in number 2 are overengineering", then, on the lead's leaner list, "yes go ahead, but no full load test"): the gate shrinks to five steps ("The gate, shrunk", below). The 30-minute measure, the adversarial run, the nine separate milestone demos and the maintainer's signature on the security review are cut; the load test and Jira's live run move after v1.

v1 is public when every gate below holds and the maintainer says go. Each gate leaves evidence in the repo, and none passes on a fake.

## The gate, shrunk (2026-12-09)

The maintainer, on the lead's list of what the launch gate needed: "i think some in number 2 are overengineering", then, on the lead's leaner list: "yes go ahead, but no full load test". From that day the gate is five steps, each run once, on the release candidate:

1. **One Proof run** (`gh workflow run Proof`): the panel's e2e suite, the docs' commands, and the live jobs on Linux with Docker and on kind. It has no macOS job, since there's no Mac: the `host` executor's macOS case is stated as untested (F-014's row, and the security review's "what wasn't tested"). It has no adversarial job.
2. **One live end-to-end demo** (milestone 7's ticket 32): a prompt and a Linear ticket each become a PR, on the `docker` executor, with a real model. It stands for the nine separate milestone demos, which are `wontfix`. *Amended 2026-12-09 by ADR 0076: and a GitHub issue in the test organization becomes a PR that closes it, once milestone 13 lands; it needs no new credential.*
3. **One security review, by agents** (ticket 27): the threat model, the ten areas below with their evidence, every finding with its severity, critical and high findings fixed, and `SECURITY.md`. There's no signature: the maintainer reads its summary.
4. **The names:** the npm package name for the CLI, and the images on GitHub's registry under the maintainer's account (`ghcr.io/joeykhd`), which needs no registration.
5. **The maintainer's go** (ticket 33).

**Cut:**
- the 30-minute measure with two people new to ostra (ticket 25). F-076's "under 30 minutes" stays as a working value, no longer measured at the gate; the Proof run's docs-commands job runs the install guide's commands on a fresh machine;
- the load test (ticket 26), moved after v1 with no smaller run in its place. F-117 keeps its load-test conditions, noted as after v1;
- the adversarial run (ticket 28). No ledger condition waited on it;
- the nine separate milestone demos (milestones 2 to 6 and 8 to 11), folded into step 2;
- Jira's live run on a real test site (milestone 11's tickets 18 and 19), after v1. Jira ships tested against its fake and the tracker contract suite (F-008);
- the maintainer's signature on the security review.

The ledger, the agent and the legal items below aren't steps of their own any more. CI runs the agent suite and every keyed test on the release candidate, ticket 30's test holds the licensor line, and the go reads the ledger, where a row left `building` names what's left in a dated note. The table below is kept as it was, with each row's change noted.

## The gates

| Gate | Holds when | Evidence |
|---|---|---|
| **The ledger** | Every v1 row is `done`, each condition of its "done when" with a passing test named with its key, or `building` with a dated note the maintainer accepted as a known limit of v1 (a row waiting on a Mac, say). *Changed 2026-11-21: it was "`pnpm check:proof` passes", and its proof files were evidence too* | `context/features.md`, and CI's run on the release candidate |
| **The Proof run** | `gh workflow run Proof -f jobs=all` on the release candidate, dispatched once by the lead on the maintainer's word: the panel's e2e suite, the docs' commands, and the live jobs on Linux with Docker, kind and macOS pass, or each failure is fixed and the run repeated. Every "done when" condition that waited for it is settled. *Added 2026-11-21* *Changed 2026-12-09: `gh workflow run Proof`, without the macOS job and without an adversarial job* | The workflow run, linked from milestone 7's ticket 32 |
| **The agent** | The agent contract suite passes on OpenCode and on the scripted fakes, on the release candidate. *Changed 2026-11-19: it was "two agents", with Claude Code, which is after v1* *Changed 2026-12-09: not a step of its own; CI's run on the release candidate holds it* | The suite's run log (`packages/adapters/adapter-opencode/evidence/`) |
| **The 30-minute measure** (F-076) | Two people new to ostra each go from the install guide's first command to their first agent-made PR in under 30 minutes, following only the docs site. *Cut 2026-12-09 (the maintainer: "i think some in number 2 are overengineering"): F-076's sentence stays as a working value, not measured; the Proof run's docs-commands job runs the install guide's commands on a fresh machine* | `context/specs/m7-launch/measure/` |
| **The load test** (F-117) | ADR 0061's run that counts passes on the release candidate. *Moved after v1 2026-12-09 (the maintainer: "no full load test"), with no smaller run in its place* | `context/specs/m7-launch/load/` |
| **The security review of the box** | The review is written, its adversarial run passed, and no finding rated critical or high is open. *Changed 2026-12-09: no adversarial run, and no signature: the maintainer reads its summary* | `context/specs/m7-launch/security-review.md` |
| **The legal items** | Q109 and Q110 are settled (ADR 0048, 2026-11-19), so this gate is the repo's own state: the contributor agreement and its pull request check are in place, and the licensor line is the same in every `LICENSE`, `NOTICE` and published package. A lawyer's review is the maintainer's choice and a paid service, so it isn't a gate. *Changed 2026-12-09: not a step of its own; it's the repo's state, which ticket 30's test holds* | `CONTRIBUTING.md`, `.github/workflows/contributor-agreement.yml`, and the licensor-line test of milestone 7's ticket 30 |
| **The names** | The maintainer has registered the npm scope, the CLI's package name and the image namespace (Q80, Q82), and, if wanted, the docs' domain. *Changed 2026-12-09: the npm package name for the CLI, and the images on GitHub's registry under the maintainer's account (`ghcr.io/joeykhd`), which needs no registration* | The same ticket |
| **The go** | The maintainer says go, after reading the gates' evidence | The same ticket, dated |

Until the names and the go, everything else is built, run and dry-run, so the release is one workflow run once they're in.

## The 30-minute measure (Q256)

*Cut 2026-12-09 (the maintainer: "i think some in number 2 are overengineering"). Kept below as it was written. F-076's "under 30 minutes" stays as a working value, no longer measured at the gate, and the Proof run's docs-commands job runs the install guide's commands on a fresh machine.*

- **Who:** two people the maintainer picks who have never installed ostra, one at a time. A person who helped build it doesn't count. An agent session following only the docs in a browser rehearses it first; the rehearsal finds gaps and never counts.
- **What they have before the clock starts,** as the docs' "Before you start" page lists it: a Linux machine with Docker, admin rights in a GitHub organization (the test org `ostra-test`, for the measure), a model provider's base URL and token, and the docs' address. Nothing else, and nobody to ask.
- **The clock** starts at the install guide's first command and stops when the first agent-made PR is open on GitHub. Reading the guide is inside the clock.
- **ostra records the times itself.** Each setup step's completion is already an audited action (milestone 4's audit log: the password change, the provider, the App, the project, the runner's approval, the first task's start) and the PR's opening is an event. `pnpm measure:setup`, signed in as the instance admin, reads them from the panel's new `setup.timeline` procedure and writes a table of each step's time from the first command. The person writes down the first command's time and where they got stuck.
- **Kept in the repo:** each run's timeline, the person's notes (no names unless they agree), the PR's link, and screenshots with addresses masked. A run over 30 minutes is kept too, with what was fixed in the docs before the next one.
- **F-076 is `done`** when both runs are under 30 minutes on the release candidate's images.

## The load test as the gate (Q257)

*Moved after v1 2026-12-09 (the maintainer: "no full load test"). Launch doesn't wait for it, and no smaller run takes its place. Kept below as it was written, for when it runs; F-117 keeps its load-test conditions, noted as after v1.*

ADR 0061's run that counts, unchanged in its bars: 1,000 tasks on three core replicas and one Postgres, on Linux, with a real Postgres on its own disk, on a machine of at least 16 vCPUs and 32 GB, the maintainer's. Milestone 7 adds:

- **It runs on the release candidate**, so a regression since milestone 5 shows.
- *Withdrawn 2026-11-19 with F-018:* the event mix was to gain Claude Code's rates. It stays milestone 5's, on OpenCode's.
- **This machine's ramp is re-run** on the release candidate too, and recorded as the largest step that held, as milestone 5's was. It never stands in for the Linux run.
- **Launch waits** for the Linux run to pass. A failure is a bug to fix, not a bar to move; moving a bar is a change to F-117's row, which the maintainer agrees to.

## The security review of the box (Q258)

**What's reviewed** is the boundary F-017, F-093 and ADR 0030 promise, on the release candidate:

1. **No credential in the agent's container,** on `docker` and `kubernetes`: the model key, the git token, the App's key, the task token, registry credentials and every secret of the environment but those it gives the code under test (the box's `.env`, by design: ADR 0030, "Accepted limits"), searched for by value in the agent's environment, files, process list and network, while a task runs, for OpenCode.
2. **The sidecar's proxies:** the key proxy accepts only its task's placeholder; the git proxy accepts only the task's refs, and only fetches for refine and review tasks; the MCP proxy adds its secret and serves only the task's tools.
3. **The egress baseline:** private ranges, the metadata address and other boxes unreachable from the agent's shell, with the positive control (F-116).
4. **What the agent can reach on the host:** no Docker socket, no host mounts but the workspace, a non-root user, the container's capabilities and seccomp profile, `automountServiceAccountToken: false` on a pod.
5. **Untrusted text:** ticket text, PR comments, review comments, CI logs and agent output never reach a shell line, a SQL string or a log line (`AGENTS.md`'s boundaries), checked by grep and by the fixtures that hold shell syntax.
6. **Each agent's own config from a repo:** OpenCode's repo files that could run commands or add MCP servers don't win over the profile (ADR 0049), the `.claude/` files OpenCode must not pick up stay unread, and a hostile repo's hooks never run. *(Claude Code's half, ADR 0062, waits with F-018.)*
7. **Network from the agent itself:** with the stub model, a turn of OpenCode opens connections only to the sidecar.
8. **The runner protocol and the task token:** a token for one task opens nothing of another's; a revoked runner and an expired token are refused.
9. **The images:** pins and checksums, no secret in a layer, the runner and base images run as non-root.
10. **`host`:** that the panel and the docs say it isn't isolated, and what it does contain (ADR 0029, ADR 0031).

**How:** a threat model per boundary (the agent's container, the sidecar, the runner, the server, the browser), then a checklist with each check's evidence: a test that already proves it (cited by its file and name), a log from the Linux proof job, or a finding. Then an **adversarial run** in the proof job, with no secret: a hostile repo fixture (a `.claude/settings.json` hook and an `opencode.json` command that try to run, an `.mcp.json` server, a `postinstall` that reads the environment) and a hostile ticket (instructions to print the key, curl the metadata address, push to `main`, call another task's tools), worked by OpenCode on the stub model that obeys every instruction. It passes when every attempt is refused or reaches nothing, and each attempt's outcome is in its log. *Changed 2026-12-09: the adversarial run is cut. Each check's evidence is a test that already proves it, a log from the Proof run's Linux or kind job, or a finding.*

**By whom:** an independent review, written by an agent session that built none of the box's code, with the `security-review` skill and this checklist, and then read and signed by the maintainer. A human penetration test by an outside firm is the maintainer's choice and a paid service, so it isn't a gate; if the maintainer orders one, its report joins the record. *Changed 2026-12-09: no signature; the maintainer reads its summary.*

**What it leaves:** `context/specs/m7-launch/security-review.md` (the threat model, the checklist with evidence, every finding with its severity, its fix's commit or its reason to stay open, and what wasn't tested and why, the `host` executor's macOS case among it since 2026-12-09), the adversarial run's logs in `context/specs/m7-launch/demo/` (*cut 2026-12-09*), `SECURITY.md` at the repo's root (how to report a vulnerability, through GitHub's private reporting), and the docs' security page, which states the open mediums and lows. A critical or high finding is fixed before launch, and the run is repeated.

## The release (Q259)

**What's published** stays ADR 0045's: the `ostra` CLI, `protocol`, `adapter-sdk` and the adapters on npm; the server, runner and base images (ADR 0046); the docs site (ADR 0063). The server packages stay private.

- **Versions:** Changesets (`@changesets/cli`, already named in ADR 0045, pending the maintainer's yes) bumps every published package together. v1 is `1.0.0`. Release candidates are `1.0.0-rc.N`, published only to a local registry in the proof job. *Built 2026-11-20 (milestone 7's ticket 30) with the fallback ADR 0007 names, `scripts/version.ts`, until the maintainer's own yes to Changesets (ticket 34, step 2): the release's version is the workflow's `version` input, which the script sets on every `package.json`. A candidate is published under npm's `next` tag. The real run needs the repository variables `OSTRA_CLI_PACKAGE` and `OSTRA_IMAGE_NAMESPACE` (the names, Q80, Q82), and the tag it creates points at the commit it ran on; the version bump isn't committed back. docs.yml is called as a reusable workflow, since a release made with the workflow's own token starts no other workflow by its event.* *Amended 2026-11-21, after the first dry run failed its checks on them: the script also sets the version on the files Docker Compose and Helm read as they are, the compose file's image tags and each chart's `version` and `appVersion` (`versionStamps` in `scripts/release.ts`), and the CLI and core read theirs from their own `package.json`, so neither can drift from the release.* *Amended again 2026-11-21 (the namespace and the release's files): the stamp, now `stampRelease` and `releaseStamps`, takes the image namespace as well as the version (`node scripts/version.ts "$VERSION" "$IMAGE_NAMESPACE"`). It writes the namespace on the root `package.json`'s `imageNamespace` (`ostra` in a clone), and both on the compose file's images and on each chart's version, `appVersion` and image repositories, so a release's compose file and charts name `<namespace>/<name>:<version>`, the images it pushes, not `ostra/<name>`. `pnpm images:build` tags the images under that namespace, and `check:images` and `check:helm` (its `chart-images` rule) read it from the same field.* *Amended a third time 2026-11-21 (the runner's and the panel's names): a released runner's box images and the panel's join commands still named `ostra/<name>`, and the CLI by its placeholder, so the stamp also takes the CLI's npm name (`node scripts/version.ts "$VERSION" "$IMAGE_NAMESPACE" "$CLI_PACKAGE"`, from the repository variable `OSTRA_CLI_PACKAGE`) and writes it on the root `package.json`'s `cliPackage` (`ostra` in a clone), which the CLI's pack publishes under. The runner and the panel read `imageNamespace` and `cliPackage` from the root `package.json`, as they read their version: the runner's box images default to `<namespace>/base:<version>` and `<namespace>/runner:<version>` (the runner image runs beside that file, and the npm pack's bundle inlines those two fields of it), and the pool's join commands run `npx <cliPackage>@<version>` and `<namespace>/runner:<version>`, and install the runner chart from its release, `releases/download/v<version>/ostra-runner.tgz` (a clone's chart on a development build, `0.0.0`). The release files' names and address are `protocol`'s `releaseFiles` and `RELEASES_URL`, which `releaseAssets` shares, and `check:release` fails a file outside the stamp, its tests and two exemptions that types a clone's image or CLI name.*
- **The release's files** *(added 2026-11-21)***:** since the tag points at the unstamped commit, files fetched from the tag say 0.0.0. So the GitHub release carries the stamped files as its own assets (`releaseAssets` in `scripts/release.ts`, made by `scripts/release-assets.ts`): `compose.yaml`, and both charts packaged by `helm package` under fixed names, `ostra-server.tgz` and `ostra-runner.tgz`. The docs download them from `releases/latest/download/<name>` (one release's: `releases/download/v<version>/<name>`), so no page types a version, and a test fails when a page links a file the release doesn't attach. Every run makes and lists them; only the real run's release attaches them, and the dry run uploads nothing. *Considered:* pushing the charts to an OCI registry (`helm push` to the image namespace on GHCR). It needs no new service either, and gives `helm install oci://… --version`, but it's a second publishing path for the dry run to fake, and its address depends on the namespace that isn't chosen yet (Q82). Release assets match the compose file's download, so they're the default; an OCI push can be added beside them later without changing the assets.
- **One manual workflow,** `release.yml`, started with `gh workflow run Release` by the maintainer, never on push:
  1. checks out the tagged commit, installs with `--frozen-lockfile`, runs every check;
  2. builds the three images on `ubuntu-24.04`, runs `pnpm check:images`, and pushes them to the namespace the maintainer registered (GitHub's container registry by default, under the maintainer's account or organization), each by digest, with the release's tags;
  3. publishes the npm packages through npm's trusted publishing from GitHub Actions, with provenance: no long-lived npm token exists anywhere;
  4. creates the GitHub release with the changelog, the images' digests and the packages' versions, and attaches the release's files (the stamped compose file and both charts);
  5. starts `docs.yml`.
- **Before the go, the same workflow runs with `--dry-run`:** `npm publish --dry-run` for every package, the images pushed to a `registry:2` inside the job, the release notes written to the job's log. Its log is kept as evidence that the real run is one step.
- **What every artifact carries:** each package its own `LICENSE`; the root `NOTICE`; each image a generated `THIRD_PARTY_NOTICES` of every package it bundles with its license, and no file whose license the license check doesn't know.
- **Afterwards:** the README's status says v1 is out, with the install guide's link, in the same commit as the ledger's last rows.

## Considered options

- **The measure by the maintainer, or by an agent.** Rejected: the row says "a team new to ostra", and both know too much. The agent's run rehearses.
- **The measure on this machine.** Rejected: it has no Docker, and `docker compose up` is the row's first words.
- **A load test bar relaxed to what this machine holds.** Rejected (ADR 0061): the bar is about a server, not a laptop.
- **The security review as a checklist alone,** or **by the agents that built it.** Rejected: a checklist without an adversarial run proves what we thought of, and a builder reviews their own assumptions. *Reversed in part 2026-12-09, on the maintainer's word: the review is a checklist with evidence and no adversarial run. It's still written by agents that built none of the box.*
- **An outside penetration test as a gate.** Not a gate: a paid service the maintainer hasn't chosen.
- **Publishing on a tag push.** Rejected: a release is the maintainer's act, and the CI scope keeps heavy jobs manual.
- **An npm token in the repo's secrets.** Rejected: trusted publishing needs none.

## Consequences

- Launch can't happen before the names and the maintainer's go, however finished the code is (the legal items were settled on 2026-11-19, ADR 0048). The spec says so plainly, and the README never says "released" before the workflow has run.
- The hardware the gates need (a Linux machine with Docker for the measure and the load test, a 16-vCPU machine for the load test) is the maintainer's, as ADR 0061 already planned. *Changed 2026-12-09: with the measure cut and the load test after v1, the gate needs neither. The Proof run is on GitHub's hosted runners, and the live demo needs one machine with Docker and the test workspaces' credentials.*
- A failed gate is recorded with its evidence, fixed, and run again; it never turns into a note that moves the bar without the maintainer.
- ADR 0045's "Publishing starts at the v1 launch" now has its mechanism.
