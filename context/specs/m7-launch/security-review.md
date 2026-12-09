# The launch security review

Milestone 7's ticket 27, a launch gate (ADR 0064, "The gate, shrunk"). Reviewed 2026-12-09; recorded 2026-12-10.

## Summary for the maintainer

- **What was reviewed.** Three read-only agent passes on 2026-12-09: the server and the panel, the credentials and the sidecar, and the box with its network and deploy files. Between them they cover ADR 0064's ten areas, plus sign-in, access between projects, webhooks, previews and SSRF.
- **What they found.** 1 critical, 2 high (each reported by two passes), 10 medium, 22 low and 12 informational.
- **The critical one.** On `docker` and `kubernetes` the sidecar runs as the agent's own user. Its work-in-progress save copied `.git/index` by name. An agent that planted a link there could get its task token copied to a file it reads. With the token, it could ask core for every credential of its task. Fixed in `f4220037`: nothing that holds more than the agent follows a link in the agent's tree (ADR 0029, "The agent's tree").
- **No critical or high finding is open.** Every medium is fixed but one: a `host` pool's slots share one agent user, which is now ADR 0029's allowed difference 6. Every low is fixed; two of them keep a part as an open question (Q380, Q383).
- **What's left open on purpose:** Q380 to Q387 in `context/open-questions.md` (Q385 to Q387 added with this record), and the accepted limits in ADR 0030 and ADR 0031 (section 6).
- **The biggest risk still standing.** The task token is a bearer that fetches every credential of its task, and the sidecar still runs as the agent's user. One wall stands between them: `safe-files` (Q387).
- **What only the Proof run can show:** the fixes to the network and the box on real Linux (section 7). None of the fixes has run live yet.

## 1. Scope and method

| Pass | What it covered | Code read |
|---|---|---|
| Server and panel | Area 8 (the runner protocol and the task token); access between organizations and projects (ADR 0026, ADR 0053); sign-in and the device flow; webhooks; previews (ADR 0068), files (ADR 0070) and rendering; SSRF | `99300148` |
| Credentials | Areas 1 (no credential in the agent's container), 2 (the sidecar's proxies) and 5 (untrusted text); the built-in secret store; tokens in logs; model keys kept per project (ADR 0065) | `99300148` |
| The box | Areas 3 (the egress baseline), 4 (what the agent reaches on the host), 6 (a repo's agent config), 7 (the agent's own network), 9 (the images) and 10 (`host`) | `4c4d93c0` |

- **How.** Each pass read the code itself. No pass changed the repo or sent a request that changes data. The server pass ran six test files (57 tests, all passing). The box pass ran `networkRuleProblem` from a scratch script to confirm its F9. Nothing ran on Linux, Docker or a cluster: the passes ran on Windows, without them.
- **Severity** is each pass's own rating: critical, high, medium, low, informational.
- **The fixes** landed on main on 2026-12-09, from `f4220037` to `bb08c6f2`. The server's came through PR #4 (`502fe538` to `3a15aa9a`) and the board leak's through PR #6 (`5bd91f09`); the rest went straight to main. Each finding below names its commit.
- **Not reviewed:** code that landed after the commits read and isn't a fix below. That is the AI review's changes (`33f9115c` to `dc562541`) and the dependency updates (`71698a50` to `c231f689`, OpenCode 2.4.6 among them). The box pass read OpenCode 2.3.2's binary; its contract tests, F13's and F14's among them, now run on 2.4.6 (`packages/adapters/adapter-opencode/package.json`).
- **Finding IDs** are each pass's own, so "server M-1", "credentials F1" and "box F1" are different findings.

## 2. The threat model

| Attacker | Where they start | What they want |
|---|---|---|
| **The agent's own output, and repo content** | Code running as the agent's user in its box: a prompt-injected agent, or a repo's hooks, `postinstall`, `opencode.json`, `.mcp.json` and links | The task token and the credentials it fetches; the sidecar's or runner's files; the host's services, private ranges and the cloud metadata address; other boxes |
| **Ticket text** | Anyone who can write in a connected tracker | To steer the agent (as above); to reach a shell, a SQL string or a log line through ostra itself |
| **Outside contributors** | PR and review comments, CI logs, issues on public repos | The same as ticket text. Tasks from outside ostra wait for a member's approval (ADR 0031, item 5) |
| **A member of another project** | A signed-in member, a removed member, or a member's own personal runner | A restricted project's tickets, snapshots and events; the organization's secrets; admin powers |
| **The network** | Anyone who reaches core's port 8787 or the panel; a hostile registry or library server; a preview's page in the member's browser | To forge webhooks or runner calls; SSRF into the install's network; the panel's session through a preview |

The boundaries, from the inside out: the agent's container, the sidecar, the runner, the server (core and the panel), and the browser.

## 3. The checklist

ADR 0064's ten areas, then the server pass's own. "Holds" means the code does it and a test proves it. Each test is cited by its file and the start of its name.

| Area | Holds? | Evidence | Findings |
|---|---|---|---|
| 1. No credential in the agent's container | Yes, since `f4220037` and `09266d53` | `apps/core/src/gateway/sidecar.test.ts` "F-015/c4: a runner's token gets no credentials for a boxed lease"; `packages/adapter-sdk/src/testing/executor-suite.ts` "F-015/c4: the hidden ref's save and restore never put the file the agent's `.git/index` links to where the agent reads" (`3f3686cd`); `apps/runner/src/task-host/environment-check.test.ts` "the box's own token" | credentials F1, F2, F3, F7, F11b |
| 2. The sidecar's proxies | Yes | `apps/runner/src/sidecar/key-proxy.test.ts` "refuses a wrong key with 401" and "F-089/c2: passes on only the headers a model call needs"; `git-proxy/git-proxy.test.ts` "F-090/c2: refuses a delete" and "F-090/c1: a fetch sees no other task's hidden ref"; `mcp-proxy.test.ts` "F-021/c4: any other path or method is refused" | credentials F8, F10, F11c |
| 3. The egress baseline | In code and unit tests; live on Linux and kind only in the Proof run | `adapter-executor-docker/src/egress.test.ts`; `adapter-executor-docker/src/egress-check.test.ts` "F-116/c2: probes the host and the metadata address"; `adapter-executor-kubernetes/src/services-egress.test.ts` "F-116/c1,c2: health() refuses a namespace without the egress baseline"; `packages/domain/src/environment/network-rules.test.ts` "F-052/c1: refuses every other spelling"; `apps/runner/src/task-host/canary.docker.test.ts` (F-116/c7, live) | box F3 to F9 |
| 4. What the agent reaches on the host | Yes | `adapter-executor-docker/src/boxes.test.ts` "F-017/c3: gives the sidecar the token file, read-only"; `adapter-executor-kubernetes/src/kubernetes-executor.test.ts` "F-093/c1,c2, F-095/c4: the pod's shape"; `adapter-executor-kubernetes/src/service-capabilities.test.ts` "F-094/c2" | box F10 |
| 5. Untrusted text never reaches a shell, SQL or a log line | Yes, by reading: every child process takes an argument array, raw SQL is tests only | `packages/adapter-sdk/src/executor/work-in-progress.test.ts` "F-033/c5: names a refused save's reason only in git's own words"; per-credential log tests such as `sidecar.test.ts` "F-015/c4: the task token reaches no log line" | credentials F9 |
| 6. A repo's agent config | Yes | `adapter-opencode/src/opencode-adapter.contract.test.ts` "F-021/c5: a repo's own opencode.json that allows everything" and "F-021/c5: a repo's Claude Code files, its .mcp.json server and its .claude/settings.json hooks, never reach OpenCode" (`11854e4d`); `apps/runner/src/task-host/approvals.test.ts` "F-026/c4,c6"; `packages/domain/src/milestone-2.test.ts` "F-064/c1: a ticket title that starts with /"; `executor-suite.ts` "a repo's hooks ... never run on ostra's git" | box F12, F13, F14 |
| 7. The agent's own network | On `docker`, by the network alone; untested | No test records the connections an OpenCode turn opens. On `kubernetes` the agent keeps direct public egress (ADR 0029, difference 4) | none |
| 8. The runner protocol and the task token | Yes | `sidecar.test.ts` "F-015/c4: the same token is refused for another task's spec"; `apps/core/src/gateway/revoke.test.ts` "F-091/c5"; `apps/core/src/gateway/access-token.test.ts` "F-091/c2: is taken for its 10 minutes and refused at their end" (`65272dde`) | server M-1, L-1, L-2, I-1 |
| 9. The images | Yes; a real build only in the Proof run | `packages/deploy-checks/src/image-checks.test.ts` "F-039/c1: every FROM has a digest", "F-039/c1: no secret-shaped ARG", "F-039/c1: leaves out git's history" (`16fe4db1`) | box F11 |
| 10. `host` | Yes | `apps/web/src/components/runners/runner-labels.test.tsx` "F-014/c2" and "F-015/c5, F-116/c3"; `apps/docs/content/security/host-executor.mdx` | credentials F4, F5 |
| Access between organizations and projects | Yes | `packages/api/src/isolation/every-record.test.ts` "F-049/c5" and its key and title markers (`8d6af1fd`); `every-write.test.ts` "F-003/c2" | server L-8, the board leak |
| Sign-in | Yes | `packages/api/src/auth/invitations.test.ts` "F-002/c3"; `client-address.test.ts` "F-002/c2: sign-in takes 3 tries in 10 seconds from one address" (`af8b07ce`); `panel-defences.test.ts` "F-144/c7" | server M-2, M-3, L-3, L-4, L-9 |
| Webhooks | Yes | `apps/core/src/webhooks/inbox.test.ts`; `adapter-github/src/github-adapter.test.ts` "refuses a missing, malformed or wrong signature" | server L-6, I-2 |
| Previews and files | Yes | `apps/core/src/previews/native.test.ts` "F-144/c4" (`95b27f00`); `packages/api/src/files/uploads.test.ts` "F-148/c3" | server L-5, I-5 |
| SSRF | Yes | `adapter-sdk/src/plumbing/guarded-fetch.test.ts`; `apps/core/src/registry/probe.test.ts`; `packages/domain/src/library/outbound.test.ts` | server M-4, L-7 |

## 4. Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| credentials F1 | critical | The sidecar copied `.git/index` by name, so a link the agent planted put its task token in a file it reads | Fixed: `f4220037` (the save builds its index with `git read-tree`; `safe-files`), `3f3686cd` (the contract case) |
| credentials F2 | high | The app log's tail was read through a link, so the token could become an `app-log` blob members can open | Fixed: `f4220037` (the tail comes from memory) |
| box F1 | high | The same as credentials F2, with the racy reads of the session archive and check output, and writes through links | Fixed: `f4220037` |
| credentials F4 | high | On a `host` pool the runner followed the agent user's links, which could reach the runner's key | Fixed: `f4220037` (`safe-files`; ostra's git and removals run as the agent) |
| box F2 | high | The same as credentials F4 | Fixed: `f4220037` |
| credentials F3 | medium | The sidecar wrote through links: an app log could truncate the sidecar's own state | Fixed: `f4220037` (every write through `safe-files`) |
| credentials F5 | medium | A `host` pool runs every slot's agent as one OS user, so tasks on one runner read each other's files | Recorded: ADR 0029, allowed difference 6 (`e3957e3c`); `apps/docs/content/security/host-executor.mdx` |
| box F3 | medium | Nothing checked that the `docker` host rules were applied | Fixed: `49a0281f` (the start check, `OSTRA_EGRESS_CHECK`) |
| box F4 | medium | `docker` snapshot builds ran the setup script outside the baseline, on BuildKit's default bridge | Fixed: `e1809e53` (rules for `docker0`) |
| box F5 | medium | The `docker` host closure was IPv4 only | Fixed: `e1809e53` (ip6tables by interface, `ostrabox` bridges) |
| box F6 | medium | Azure's WireServer (`168.63.129.16`) wasn't blocked | Fixed: `8741c215` |
| server M-1 | medium | A personal runner got the organization's registry pull credential, which reads every project's snapshots | Fixed: `edb300fd`, `7570895c` (off for personal runners unless an admin allows it) |
| server M-2 | medium | Sign-in's rate limit was keyed on a client's own `X-Forwarded-For` | Fixed: `af8b07ce` (the socket's address; `OSTRA_TRUSTED_PROXIES`) |
| server M-3 | medium | A preview on the panel's site could set a session cookie the panel reads | Fixed: `10484312` (`__Host-` cookies over https) |
| server M-4 | medium | The registry check was an SSRF by an organization admin | Fixed: `502fe538`, `e24cfac2` (the guarded fetch) |
| credentials F6 | low | `core.hooksPath` wasn't pinned on ostra's git | Fixed: `f4220037`, `b57d2595` |
| box F12 | low | The same as credentials F6: a repo's hooks ran on ostra's commits | Fixed: `f4220037`, `b57d2595` |
| credentials F7 | low | The launch check didn't search for the task token | Fixed: `09266d53` (and the bulk upload refuses a blob holding it) |
| credentials F8 | low | A fetch could read other tasks' hidden refs in the same repo | Fixed: `ec5163d1`, `bb08c6f2`. Accepted part: a `want` of a bare object ID still passes (ADR 0030) |
| credentials F9 | low | Remote text reached a runner log line | Fixed: `16ece779` (git's own words only; ADR 0030) |
| credentials F10 | low | The key proxy forwarded headers that pick the billed account | Fixed: `0ea0ce0c` (five headers only). Accepted part: `anthropic-beta` passes (ADR 0030) |
| box F7 | low | The `docker` executor took Engines open to CVE-2024-29018 | Fixed: `49a0281f` (25.0.4 or later) |
| box F8 | low | The docs said ostra tells a cluster that enforces NetworkPolicy from one that doesn't | Fixed: `4cc9474d` (the docs). Open part: Q380 (a probe at start) |
| box F9 | low | F-052's rules took other spellings of blocked ranges | Fixed: `8741c215`, `65dfce6b` |
| box F10 | low | `docker` service containers kept Docker's default capabilities, `NET_RAW` among them | Fixed: `c7e99057` |
| box F11 | low | The images' build context wasn't filtered; turbo ran through `pnpm dlx` | Fixed: `16fe4db1` (`.dockerignore`). Open part: Q383 (turbo from the lockfile) |
| box F13 | low | No proof that a repo's `.mcp.json` and `.claude/settings.json` hooks are ignored | Fixed: `11854e4d` (the proof; no code change was needed) |
| box F14 | low | The agent could write OpenCode's config folder between turns | Fixed: `10bc1c32` (emptied at each launch) |
| server L-1 | low | A removed member could still register a personal runner | Fixed: `f49bc68f` |
| server L-2 | low | A runner's device sign-in was a full panel login session | Fixed: `f49bc68f` (a one-time registration grant) |
| server L-3 | low | Open redirect after sign-in (`next=/%09/evil.example`) | Fixed: `3e964ce2` |
| server L-4 | low | Endpoints before sign-in read bodies with no cap | Fixed: `b62f3fd7` |
| server L-5 | low | One preview's page could send credentialed requests to another | Fixed: `95b27f00` |
| server L-6 | low | An unsigned POST marked a Jira connection as badly signed | Fixed: `9a671cc1` |
| server L-7 | low | The library's calls out had no private-network guard | Fixed: `e24cfac2` |
| server L-8 | low | A restricted project's Jira ticket key reached any member | Fixed: `8d6af1fd` |
| server L-9 | low | A fresh install's `demo` / `demo` admin was reachable on every address | Fixed: `fdb65f17` (the panel on `127.0.0.1` by default) |
| server, the board leak | low | `boards.get` on a board with no key showed another project's newest ticket event, a restricted one's too. Found while fixing L-8, and rated here as L-8 is | Fixed: `5bd91f09` (PR #6) |
| server I-1 | info | Runner assertion nonces are kept per process (`apps/core/src/gateway/assertion.ts`), so with several core replicas a captured assertion works once per replica | Open: Q385 |
| server I-2 | info | GitHub deliveries are claimed by their unsigned delivery ID only | Accepted, here: a replay needs a captured delivery, so the delivery's TLS traffic, and GitHub signs no timestamp |
| server I-3 | info | `approvals.answer` says "no such option" before checking access | Accepted, here: the lookup is scoped to the member's organization, and the IDs are UUIDv7, about 74 random bits |
| server I-4 | info | A project's admin sets its own share of a pool, with no cap from the organization | Open: Q386 |
| server I-5 | info | The audit export and a check's output skipped the default-password gate | Fixed: `3a15aa9a` |
| credentials F11a | info | A pool runner fetches a task's full credentials when its spec has services | Recorded: ADR 0030, "Accepted limits"; Q381 |
| credentials F11b | info | An environment's secrets are in the box's `.env`, against ADR 0064 item 1's wording | Accepted: ADR 0030, "Accepted limits"; ADR 0064 item 1 reworded (`d3979060`) |
| credentials F11c | info | The MCP proxy has no bearer, only a random path prefix | Accepted: ADR 0030 (`d3979060`) |
| credentials F11d | info | The onboarding path check doesn't walk a commit's ancestors the code host already has | Recorded: Q382 |
| credentials F11e | info | The snapshot build's repo files followed links committed in the repo | Fixed: `f4220037` (written through `safe-files`) |
| box N-1 | info | `deploy/compose.yaml` mounts the server's `server-data` volume into the runner | Recorded: Q384 |
| box N-2 | info | Postgres uses trust auth in `deploy/compose.yaml` | Accepted: no port is published (the file's own comment), and boxes can't reach it: `deploy/egress-baseline.sh` blocks private ranges, and by default the start check (`49a0281f`) refuses to run without the rules |

## 5. Test gaps the review named, still open

No fix commit closed these. None is a finding: the code holds, but no test proves it.

- `packages/api/src/isolation/every-write.test.ts` builds its guard over `ADMIN_ROUTERS` only. A new member mutation that forgets its access check fails no test.
- No test pins that `AgentMarkdown` (`apps/web/src/task/renderers.tsx`) renders no raw HTML. The Inbox has one.
- The app log's download (`packages/api/src/services/app-log-download.ts`) is scoped by reading only.
- No test asserts that ticket, comment or CI text stays out of every log line. The log tests are per credential.
- No image test asserts that the agent's processes are not root.
- No test records the connections an OpenCode turn opens (area 7).

## 6. Risks that stay

- **The task token is worth every credential** (ADR 0030), and the sidecar shares the agent's uid. `safe-files` (`packages/adapter-sdk/src/executor/safe-files.ts`) is the one wall between them. A new file step in the sidecar or runner that skips it could reopen credentials F1. The passes suggested two more walls: a uid of the sidecar's own, and a token that works only from the sidecar's connection. Neither was built (Q387).
- **`kubernetes` egress.** The runner checks that its NetworkPolicies exist, not that the network plugin enforces them (Q380). The agent also keeps direct public egress there (ADR 0029, difference 4).
- **The `docker` start check** runs at start only, and probes over IPv4 only (ADR 0031, item 4).
- **A `host` pool's slots share one agent user** (ADR 0029, difference 6). An admin who needs tasks apart gives the runner one slot.
- **Sign-in is limited per address, not per account** (`af8b07ce`). Credential stuffing from many addresses isn't slowed. The minimum password is 12 characters (`packages/domain/src/accounts.ts`).
- **Over plain http** the panel's cookies keep better-auth's own names, not `__Host-` (`10484312`). That's development and one-machine installs.
- **The registry's pull credential** reaches personal runners again if an admin turns on "Allow on personal runners" (`7570895c`). A token scoped to one project's images wasn't built.

## 7. Still needs a live run

Only the launch gate's Proof run, on Linux, can show these (ADR 0064, step 1). Until it passes, each holds in code and unit tests only.

- **The link attack across containers on `docker`.** The contract cases plant the links (`f4220037`, `3f3686cd`), but CI runs the `docker` executor's init as a child process, not in a container of its own (`adapter-executor-docker/src/docker-executor.contract.test.ts`). The live suite runs it with the sidecar in its own container.
- **The `docker` start check** (`49a0281f`): its probes from a box network, the egress network and the default bridge, and its Engine version check.
- **BuildKit on `docker0`** (`e1809e53`): a snapshot build's setup script can't reach the host or private ranges.
- **ip6tables and the `ostrabox` bridges** (`e1809e53`): a box can't reach the host over IPv6.
- **`deploy/egress-baseline.sh`** applied as root on a real host.
- **WireServer blocked on AKS** (`8741c215`). The Proof run has kind, not AKS, so this needs an AKS cluster, or stays untested.
- **The git proxy's v2 ref filter against GitHub** (`ec5163d1`): whether GitHub advertises `refs/ostra/*`, and the filter drops them.
- **`.dockerignore` in a real image build** (`16fe4db1`): nothing it leaves out reaches a layer.
- **The F-116/c7 canaries** (`apps/runner/src/task-host/canary.docker.test.ts` and `canary.kubernetes.test.ts`): the baseline from the agent's own shell, with the positive control.

## 8. What wasn't tested, and why

- **macOS.** There's no Mac, and the Proof run has no macOS job (ADR 0064, step 1). The `host` executor's macOS case is untested.
- **AKS.** No AKS cluster; the Proof run uses kind.
- **A real browser** for the cookie and redirect attacks (server M-3, L-3, L-5). Each fix has unit tests; no browser ran the attack.
- **Which registries list other projects' images** (server M-1). The fix keeps the credential off personal runners, so it no longer matters by default.
- **Whether `unpdf` fetches anything a PDF names** (`apps/core/src/files/text/pdf.ts`). The XML reader refuses `DOCTYPE` and `ENTITY` (`apps/core/src/files/text/xml.ts`); PDF wasn't traced.
- **Every log call.** The passes sampled log calls by pattern. They didn't read every one in core, the panel's error handlers and the adapters.
- **What a corrupted sidecar state file or spool does** (credentials F3). The writes that could corrupt it are closed by `f4220037`; the effect wasn't traced.
- **An outside penetration test.** The maintainer's choice, and a paid service (ADR 0064).
