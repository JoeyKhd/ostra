# Open questions

**Who answers:** 👤 = the maintainer's call · 🔬 = research informs it, then we decide together · 🔧 = a build task with a known fix: no decision is needed, and the row leaves when the fix is committed.

A settled question leaves this file. Its answer lives on in the ADR (`decisions/`) or ledger row (`features.md`) that settles it. IDs are permanent. The early questions are written with a dash (Q-01 to Q-28), and the later rounds without one (Q1 to Q354). They are two separate ranges: Q-20 and Q20 are different questions.

## Settled

| Question | Settled in |
|---|---|
| Q-01 name | "ostra" |
| Q-02 | ADR 0009, superseded by ADR 0048 |
| Q-03 | ADR 0010, superseded by ADR 0026 |
| Q-04, Q-18 | ADR 0008 |
| Q-05 | ADR 0012, superseded by ADR 0029 |
| Q-06 | ADR 0014, superseded by ADR 0030 |
| Q-07, Q-08 | ADR 0006 |
| Q-09 | F-007 |
| Q-10 | ADR 0019, superseded by ADR 0040 |
| Q-11, Q-19 | ADR 0013 |
| Q-12 | F-053 and ADR 0013 now; F-034 later |
| Q-13 | F-026 |
| Q-14 | ADR 0020, superseded by ADR 0031 |
| Q-15 | ADR 0017 |
| Q-16 | F-041 in v1; F-029 later. F-041 has since moved to after v1 (Q74) |
| Q-17 | F-054 |
| Q-21 | F-055 in v1; F-056 later |
| Q-22 | ADR 0018 |
| Q-23 | ADR 0016 |
| Q-24 | F-021 |
| Q-25 | ADR 0004: Claude Code only in v1, then the researched tiers. Superseded by ADR 0032: OpenCode first, with Claude Code on keys as the second agent in milestone 7. Amended 2026-11-19: Claude Code (F-018) is after v1, and OpenCode the only agent at launch |
| Q-26 | F-050 to F-052 |
| Q-27 | F-058 in v1 |
| Q-28 | ADR 0018: Claude Code through ACP. Amended by ADR 0032: OpenCode through ACP first |
| Q60–Q63, the panel's look (asked in chat 2026-11-18) | `brand/app-design.md`: neutral graphite chrome with brand accents, denser type, few boxes, concepts in real HTML; direction B picked |
| Q164 agent reach on `host` | `AGENTS.md` Boundaries (2026-11-19): enforced by the box on `docker` and `kubernetes`; `host` is labelled not isolated (ADR 0029, ADR 0031) |
| Q127 dependencies waiting for a yes | ADR 0007 (2026-11-19): `@tanstack/react-virtual`, `dockerode` and `@kubernetes/client-node` confirmed; email through Resend (`resend`) first, with SMTP (`nodemailer`) as the second option; ADR 0043: `@aws-sdk/client-s3`. Q126's Windows helper gets its own yes when it's chosen |

### Delegated on 2026-11-18

The maintainer delegated every remaining question on 2026-11-18. The answers, with each one's reasoning, confidence and revisit condition, are in `context/history/answers-2026-11-18.md`, under the question's number in its section 3. ADRs 0026 to 0047 record the decisions that were hard to reverse.

Two adjustments the maintainer made afterwards apply to every row below:
- Claude Code on keys is v1, in milestone 7, as the second agent (F-018). OpenCode is the default and the only agent from milestone 1. *Reversed 2026-11-19 by the maintainer: Claude Code moves after v1, and OpenCode is the only agent at launch.* *Reversed again 2026-12-09 by the maintainer: Claude Code is back in v1, as milestone 12, so the launch is on two agents (ADR 0062).*
- Signed runner binaries (F-085) come after v1.

"Later" in a row means after v1.

#### Q-20 and round 7: making it a big tool

| Question | Settled in |
|---|---|
| Q-20 Jira's sign-in model | ADR 0047: a service account the organization owns with a scoped API token, plus one admin webhook. ostra never asks a customer to create its own OAuth app. F-008, Jira, is the first tracker after v1 (Q104) |
| Q1 what "huge" means | ADR 0026 and the v1 cut in `build-order.md`: the whole platform shape in v1 (organizations, projects, environments, pools, any model, three task kinds, budgets, the audit log), with the least depth that works in each part |
| Q2 environments at scale | F-112 in v1: detection per project, with ADR 0038. F-126 later: organization templates and bulk onboarding |
| Q3 setup step 5 | Superseded by projects. F-076's checklist: admin account, model provider, GitHub App, first project, runner check, first task from a prompt, then Linear |
| Q4 starting many tickets at once | F-107, through the same gates as a single start. F-010 |
| Q5 runners page | F-092, the fleet view |
| Q6 insights | F-108, in v1, computed by a scheduled job |
| Q7 tickets spanning several repos | Superseded by Q29: ADR 0027, F-098 |
| Q8 elastic runners | Superseded by round 14: elasticity is the `kubernetes` executor, on the cluster's own autoscaler (ADR 0029, F-093). Hosted sandboxes may become community executors later (F-127) |
| Q9 runner pools | ADR 0029, F-091 |
| Q10 schedules on intake rules | F-106 |
| Q11 spike 1 | ADR 0032: spike 1 tests only ostra's own ACP driver. Rivet Sandbox Agent is out |
| Q12 CI failures and review comments | ADR 0041: failing CI (F-035, at most 2 rounds) and "changes requested" reviews (F-105) reopen a code task in v1. Other comments still need `@ostra` (F-053). The rest of F-034 stays later |
| Q13 reviewer agent as a profile option | Superseded by Q64 and Q71: review is a task kind (ADR 0028, F-100) |
| Q14 variants ×2/×3 | F-124, soon after v1 |
| Q15 YAML workflows | F-125, later |
| Q16 secrets per repo | F-050: each secret, variable and file in a project's environment belongs to one repo. ADR 0038 |
| Q17 keys the agent can see | ADR 0030: no model key and no GitHub token in the agent's container. F-089, F-090 |
| Q18 scale target | F-117 and ADR 0016: 1,000 tasks at once per install as a tested floor, on any number of stateless replicas. The load test is a launch gate |
| Q19 subscriptions versus scale | Superseded by Q47: keys everywhere (ADR 0030). F-130 later: providers that sign each request |
| Q20 rate limits | ADR 0025: each adapter's base class keeps a rate budget per credential, with its stores injected (ADR 0045). ADR 0037: a call that would overspend becomes a job delayed until the reset. F-089 and ADR 0042 for models: the key proxy reports rate limits, and the scheduler holds dispatches |
| Q21 copying modules | ADR 0015, amended: small ports of logic with attribution, each listed in ADR 0015's Borrowed code section and in `NOTICE`. The product stays ostra's own |
| Q22 run the Tier 1 research | Done: `research/durable-execution.md`, `elastic-sandboxes.md`, `live-sync.md`, `integrations-platform.md`, `credential-proxy.md` and `runner-transport.md`. Their findings are in ADRs 0025, 0029, 0030, 0034, 0035 and 0037 |
| Q23 text deltas and "saved before acted on" | ADR 0035. ADR 0011, amended: partial text is shown, never saved, and nothing acts on it |
| Q24 the durable queue | ADR 0037: pg-boss behind one package, `packages/jobs`, with DBOS as the fallback. ADR 0017, amended. Spike 8 tested it and pg-boss stays (ADR 0037, Q156 to Q158) |
| Q25 integrations | ADR 0025: the official SDKs, each wrapped in an adapter. No integrations platform |
| Q26 keeping keys from the agent | ADR 0030: the sidecar's key proxy and git proxy. F-089, F-090. F-052 later: network allowlists |
| Q27 separate OS user | ADR 0030: the boundary is the sidecar container on `docker` and `kubernetes`. ADR 0029: a separate OS user remains only for `host` pools |

#### Round 8: ostra as a platform with projects

| Question | Settled in |
|---|---|
| Q28 the playback | ADR 0026, F-086: organization, with model providers, runner pools, agent profiles and budgets, above projects |
| Q29 what a project contains | ADR 0027, F-098: several repos, one task, one PR per changed repo |
| Q30 above projects | ADR 0026, F-049: an organization, which replaces "team" |
| Q31 tasks without a ticket | F-097: prompt tasks. ostra creates a ticket only when a project setting or an action asks for it |
| Q32 runners | ADR 0029, F-067, F-069: pools at the organization, each project picks the pools it may use |
| Q33 the environment as the project's computer | ADR 0038, F-050 |
| Q34 models | ADR 0033, F-088: a provider is an API base URL and a token, models are listed from the endpoint itself, and models.dev supplies names, limits, prices and logos. ADR 0021, amended: it names the catalog fetch. F-130 later |
| Q35 enterprise depth in v1 | ADR 0026: two roles at each level, restricted projects, and the audit log (F-003, F-087, F-073). F-004 later: SSO and custom roles |
| Q36 elastic runners | Answered in chat: no hosted sandbox vendor. Runners are self-hosted anywhere and join with a key (ADR 0029, F-093). F-127 later: community executors |
| Q37 tasks that outlive a sandbox | Superseded by Q99: ADR 0039 |

#### Round 9: the runner

| Question | Settled in |
|---|---|
| Q38 one box per task | ADR 0029, F-017: a box is the agent's container, the sidecar and the environment's services |
| Q39 the project's snapshot | ADR 0038, F-051: one snapshot per project, never a secret |
| Q40 services for tests | ADR 0038, F-094. The `host` executor starts no services, a declared difference (ADR 0029) |
| Q41 who commits | ADR 0030 and ADR 0040: the box commits and pushes through the git proxy, and the agent never holds a credential. F-030, F-090 |
| Q42 after a turn | ADR 0039, F-096: 15 minutes warm, then the box stops |
| Q43 box sizes | ADR 0029, F-095 |
| Q44 laptop runners | ADR 0029, F-014: the personal runner, on the `host` executor. A pool may also use `host` when an admin opts in |

#### Round 10: the agent

| Question | Settled in |
|---|---|
| Q45 default agent | ADR 0032, F-019: OpenCode is the default and the only agent from milestone 1. Spike 10 passed (Q159). Claude Code on keys (F-018) is the second agent, in milestone 7 (after v1 since 2026-11-19). Codex stays later (F-038). *Changed 2026-12-09: Claude Code is back in v1, as milestone 12, so the launch is on two agents* |
| Q46 Omnara bake-off | Replaced by an acceptance run of OpenCode alone: spike 10 in `build-order.md` (ADR 0032). It passed (Q159) |
| Q47 keys everywhere | ADR 0030, F-014: no subscription login anywhere, and a provider is usable on personal runners only when an admin allows it. F-128 later: a member's own provider. *Reversed 2026-12-09 for Claude Code, on the maintainer's word ("claude subsciptions should work since they work fine in claude code"): a member's own Claude subscription, connected in the panel, may pay for their Claude Code tasks on any runner, through the key proxy (ADR 0062)* |
| Q48 pool join tokens | ADR 0029, F-091, F-118: a join token per pool, shown once, hashed, expiring |
| Q49 onboarding a new project | F-113, in milestone 6, built on F-112. The onboarding task is a code task from a built-in template. ADR 0038 |
| Q50 the live agent UI | ADR 0036: the AI SDK's message types, rendered with assistant-ui. ADR 0007, amended |
| Q51 keep Rivet Sandbox Agent | ADR 0032: no. The runner drives agents with the official ACP SDK. ADR 0024 is superseded and ADR 0018 amended |
| Q52 steering with OpenCode | ADR 0032, F-024: steering mid-turn is a declared agent capability. Send steers where the agent declares it and queues otherwise, and "Interrupt and send" is a separate action. Spike 1 found that OpenCode declares it (Q114) |
| Q53 reopening on another runner | ADR 0039, F-033: the agent's session archive and the hidden ref, then a fixed rebuild template. ADR 0006, amended. Spike 2 tested it (Q128, Q150) |

#### Asked in chat, Q54 to Q59

| Question | Settled in |
|---|---|
| Q54 the sign-in name | F-002, F-115: a unique username and an email, either one plus a password, invite and reset links. ADR 0003, amended. Spike 9 confirmed the username plugin on better-auth 1.7.25, so the email-only fallback is dropped |
| Q55 who authors PRs | ADR 0040: the GitHub App opens every PR, with co-author trailers and the `ostra/independent-review` check. F-104, F-119, F-030, F-078 |
| Q56 test accounts | The same as Q106 |
| Q57–Q59 the rejected UI direction | Superseded by the graphite direction (Q60–Q63). Nothing to decide |

#### Round 11: the whole team, before and after the code

| Question | Settled in |
|---|---|
| Q64 kinds of task | ADR 0028, F-099: a task is refine, code or review, in the schema from milestone 1 |
| Q65 what to call the work before the code | ADR 0028: refine. "Plan first" (F-063) stays a step inside a code task |
| Q66 what a refine task may do | ADR 0028, F-099: it reads, answers and prototypes in its box, and never pushes or opens a PR |
| Q67 how refine ends | ADR 0028, F-099: a typed draft, then "Update ticket" and "Mark ready", both by a member |
| Q68 seeing the running app | F-121, after v1 and first in line. *Changed 2026-11-21:* moved into v1, in milestone 8 (Q308) |
| Q69 mockups | F-122, later. Members upload their own images in v1 |
| Q70 who uses ostra | ADR 0026, F-021: non-coders are ordinary members, and a profile can be limited to some members |
| Q71 AI review | ADR 0028, F-100: a review task with its own profile, posting a comment-type review |
| Q72 fixing what the AI review finds | ADR 0041, F-101: at most 2 rounds, then a person decides |
| Q73 human review in ostra | F-102, F-072, F-119: the review screen and the reviewer role. Approving and merging stay on GitHub |
| Q74 changing the code by hand | F-103: `ostra checkout`. F-041, `attach`, moves to later. F-028 |
| Q75 reviewing PRs that people wrote | F-123, after v1 |
| Q76 where screenshots and files live | ADR 0043, F-114: a blob store adapter, with Postgres as its default (ADR 0025, ADR 0017). Whether GitHub can take uploaded images in PR comments is still to verify, and ostra links to files without uploading them |
| Q77 what ships in v1 | The v1 cut in `build-order.md`. In v1: F-099 to F-103, F-105 and F-113. After v1: F-121 to F-123 |

#### Round 12: the repo's layout

| Question | Settled in |
|---|---|
| Q78 the layout | ADR 0045: `packages/jobs` and `packages/task-view` are added, and the adapter SDK takes its stores as interfaces |
| Q79 enforcing the license line | ADR 0045, ADR 0048: every package declares its license, and CI fails on an Apache-2.0 package that depends on one under the Sustainable Use License |
| Q80 one CLI | ADR 0046: one Apache-2.0 `ostra` CLI. A free npm name is a maintainer check, in the "Outside the code" table of `build-order.md` |
| Q81 publishing to npm | ADR 0045: Changesets and one version line, publishing from the v1 launch |
| Q82 the server image | ADR 0046, F-039: one server image with `web`, `core` and `all`, beside the runner image and the base image |

#### Round 13: project memory

Answered "yes" on 2026-11-18. Q91, the prior-art research, was settled on 2026-11-19 from `research/project-memory.md`, on the maintainer's delegation.

| Question | Settled in |
|---|---|
| Q83 scopes | ADR 0044, F-109: organization and project notes in v1. F-129 later: repo and path scopes |
| Q84 what a note is | ADR 0044, F-109: one fact per note, versioned in Postgres |
| Q85 how agents receive it | ADR 0044, F-110: an index at session start, and search through ostra's MCP server in the sidecar |
| Q86 who writes | ADR 0044, F-111: members write, and agents only propose. A member approves a proposal before any agent sees it |
| Q87 where proposals come from | ADR 0044, F-111: agents propose while they work, and "Remember this" on review comments and findings. The closing question is a profile option, off by default |
| Q88 keeping it true | ADR 0044, F-109: the secret scan is v1. F-129 later: staleness checks |
| Q89 memory, repo files and the environment | ADR 0044: `AGENTS.md` stays the repo's own. F-129 later: "Promote to repo" |
| Q90 where it shows | ADR 0044, F-109, F-073: a Memory page per project and per organization, and the audit log |
| Q91 prior art | ADR 0044 ("Q91: what the prior art changed"), F-109, F-110, F-129, from `research/project-memory.md`: the design confirmed. Only a read counts as a note's use, so the index is ordered by last read; the secret scan refuses model-control tokens; edits and merges check the version; each agent's own memory stays off; the block names its notes as approved. F-129 later: unread notes flagged, citations, consolidation as a task that proposes |
| Q92 what ships in v1 | ADR 0044: F-109 to F-111 in v1. F-129 later: staleness checks, "Promote to repo", vector search, personal notes |

#### Round 14: runners without a sandbox vendor

Answered "yes" on 2026-11-18.

| Question | Settled in |
|---|---|
| Q93 executors | ADR 0029: `docker` first (F-017), then `host` (F-014, F-015), then `kubernetes` (F-093), all in v1 |
| Q94 how a runner joins | ADR 0029, F-091, F-013, F-014: a device code for a personal runner, a join token for a pool runner |
| Q95 the snapshot as an image | ADR 0038, F-051, F-120: a registry is required for a `kubernetes` pool and optional otherwise |
| Q96 services without a sandbox vendor | ADR 0038, F-094: sidecar containers on `docker` and in the pod on `kubernetes` |
| Q97 the Docker socket | ADR 0029, ADR 0031: the `docker` executor runs on dedicated hosts, and the docs recommend rootless Docker or gVisor |
| Q98 hosted sandboxes later | ADR 0025, amended: `ExecutorAdapter` replaces `RunnerProviderAdapter`. F-127 later: community executors |
| Q99 Q37, revisited | ADR 0039, F-096: after every turn the unfinished work goes to a hidden ref and the session archive is uploaded. After 15 idle minutes the box stops: kept on `docker` until its host needs the space, deleted on `kubernetes` |

#### Round 15: what needed the maintainer

| Question | Settled in |
|---|---|
| Q100 defaults for the rest | Replaced by `context/history/answers-2026-11-18.md`: every question there has its own answer |
| Q101 the first users | The maintainer's own team uses ostra first, and v1 is done when that team runs its daily work through ostra. From milestone 3, ostra's own tickets run through ostra (`build-order.md`) |
| Q102 organizations per install | ADR 0026, F-049: many organizations in the data model from the first migration. Amended 2026-11-19 on the maintainer's word: v1 ships one organization per install, and several are F-134, after v1 |
| Q103 Rivet | ADR 0032: dropped |
| Q104 Jira | F-008, ADR 0047: the first tracker after v1. From milestone 2, the tracker contract suite also runs against a Jira fake |
| Q105 spend limits | ADR 0042, F-037, F-068: a monthly budget per organization and per project, counted at the key proxy, and a spend cap per task |
| Q106 test accounts for the spikes | `docs/development.md`: the maintainer sets up a Linear workspace. The spikes read one neutral file, `~/.config/ostra-dev/model.env` (a base URL, a token and a model ID), and a GitHub org is a sandbox for test repos and the test GitHub App. The three things only the maintainer can provide are tracked under "Outside the code" in `build-order.md` |

#### Settled from the spikes' findings (2026-11-18)

The maintainer delegated these calls. Each spike's finding (`research/spike-*.md`, section 4, "What this changes in the plan") proposed a decision or asked a question. Where it recommended one, the recommendation was applied, and the row says what was decided. The numbers are new. Spikes 6 and 7 each proposed their own "Q111", and spike 6's kept the number.

| Question | Settled in |
|---|---|
| Q111 Events produced under a valid lease but delivered after the grace (spike 6): refused, or kept in a quarantine table? | ADR 0034, F-045: refused. Every event received before the grace is stored exactly once, and later ones are refused. A quarantine would keep a transcript nothing reads. The work is on the branch and the hidden ref. The build-order wording of spike 6 is changed to match |
| Q112 On which device, and for which view, must 5,000 events render in 1.5 s? (spike 7) | ADR 0036, `build-order.md` spike 7: the default view on a mid laptop, measured unthrottled in a production build, with list virtualization for long tasks. The library for virtualization needs a yes (Q127) |
| Q113 What to do about the partial-text cost, and its fallback (spike 7) | ADR 0035: first a cheaper table (upsert at most once a second, deltas, nothing written for a task nobody watches). The fallback of riding the notification is a redesign, because a notification must be under 8,000 bytes: bounded pieces of at most 6,000 bytes, with each replica holding open segments in memory. Untested. Measured on Linux |
| Q114 OpenCode's gaps (spike 1): steering, plans, deny, and whether the default agent is reopened | ADR 0032, ADR 0018, F-019, F-024, F-026, F-063: OpenCode declares `steerMidTurn` over ACP and Send steers; the plan is mapped from `todowrite`; a deny ends the turn and the runner re-prompts; the default agent is not reopened, because every other check passed, the HTTP API rescued the reject, and the plan has an answer on ostra's side |
| Q115 A personal runner's credential (spike 9) | ADR 0029, ADR 0034, F-013, F-103: the runner trades the device session for its own runner key at once, and the server revokes the session. `ostra login` is a separate member session |
| Q116 Who may create a reset link (spike 9) | F-002: the instance admin only, because an account belongs to every organization its owner joined |
| Q117 A fresh install belongs to whoever reaches it first (spike 9) | F-001, ADR 0026: a setup token printed in the server log at first start was needed to create the first account. **Superseded 2026-11-19** (ADR 0026, "The first admin"): the server seeds the first account itself, `demo@demo.com` / `demo` unless `OSTRA_ADMIN_*` says otherwise, and the default password must be changed at the first sign-in. There is no setup token |
| Q118 An invite link is a bearer secret, and a mailbox is never verified (spike 9) | F-002: the invitation is bound to an address and the link's ID is the secret, used once, valid 7 days. With a mail server, the address must match and be verified. The docs say to send the link privately |
| Q119 Does the default LFS host list keep `*.githubusercontent.com`? (spike 4) | ADR 0030, F-090: no. Exactly the three names the run saw. A GitHub Enterprise Server install lists its own |
| Q120 How ostra treats the LFS storage a cleaned-up task leaves behind (spike 4) | ADR 0039, F-079: cleanup deletes refs, never LFS objects, and the docs say that the code host's storage keeps them and counts them against its quota |
| Q121 Who counts as the driver when several members prompted a task (spike 4) | ADR 0040, F-104: every member credited with a trailer on the task |
| Q122 Does v1 ask for `workflows: write`? (spike 4) | ADR 0040, F-006: no. A push that touches `.github/workflows/` fails on GitHub and the task says why. A later release can ask |
| Q123 Is a refused push answered before its body is read, and what is the cap on the drained body? (spike 4) | ADR 0030, F-090: answered after the body is read, so git reads the answer. The cap is 1 GiB *(working value)*. Answering early was not tried |
| Q124 May the mapper hide usage, mode and tool-progress updates? (spike 7) | ADR 0036: no. Mode and config become `session.config_changed`, in-progress tool updates with content become `tool.progress`, and `usage_update` gets a `session.usage` kind that feeds only the context meter. Spend comes from the key proxy |
| Q125 Linear: who sends a stop, and the heartbeat's values (spike 5) | ADR 0013, F-012: a stop always comes from a signed-in user, never from an API key. The heartbeat is every 20 minutes of silence, reset by any post, with retries for at most 5 minutes, ephemeral by default and a plain thought if Linear doesn't count it |

#### Settled from the second batch of findings (2026-11-19)

The maintainer delegated these calls too, and each recommendation of the findings of spikes 2, 3, 8 and 10 was applied. Spikes 2 and 10 each proposed a "Q128", and spike 2's keeps the number. Spike 8 left its questions unnumbered. The others start at Q150, because Q129 to Q136 were taken in parallel by questions that milestone 1 raised.

| Question | Settled in |
|---|---|
| Q128 What does the rebuild template carry: the last finished reply, or every agent message? (spike 2) | ADR 0039, ADR 0006, F-033: every agent message, oldest first, plus a section for an interrupted turn, with a cap on its size *(working value)*. It scored 5 of 5 in all four runs, against 4 of 5 for the last finished reply and 3 of 5 for the last turn with any text. It holds no tool output, and the one question it misses is about a tool's output |
| Q150 A moved branch, a lost box, ignored files and a forced ref (spike 2) | ADR 0039, F-033, F-047, F-096: the saved work is restored onto the commit it was saved on and the branch's new commits are merged, and a conflict leaves the ref alone and raises a "needs you" item. A lost box leaves the last finished turn's ref and archive, and the runner replays the member's unanswered message from the event log. Ignored files stay behind. The hidden ref is a forced push, the git proxy accepts a non-delete, non-fast-forward update of it, and F-096's test checks it on GitHub |
| Q151 Kubernetes egress is per pod, so the agent container has direct internet access (spike 3) | ADR 0029, ADR 0031, F-116: accepted for v1 and recorded as the fourth allowed difference between executors, said plainly in the panel. F-052 stays later and can come forward for `kubernetes`. A pod whose agent has its own network namespace has not been found |
| Q152 The git proxy's URL: a per-box secret, or none? (spike 3) | ADR 0030: no credential in the URL, and a random path segment per box as a second wall, with the network as the first |
| Q153 Where a snapshot's checkouts live, and when the scan runs (spike 3) | ADR 0038, F-051: no mount hides the checkouts, the scan runs on the built image before it is pushed, and the build namespace gets its own egress policy. A box started from a snapshot seeing its repos is part of F-051's "done when" |
| Q154 The `docker` executor and Docker's default address pools, which hold about 31 networks (spike 3) | ADR 0029, F-017: ostra owns the subnets of its boxes. The runner carves each box's networks out of a pool it manages |
| Q155 The minimum Kubernetes version (spike 3) | ADR 0029, ADR 0038, F-093, F-094: 1.29, for native sidecar containers. The bridge also gets deadlines (ADR 0029, F-017) |
| Q156 What an automation does for an occurrence that came due while the install was down, and how schedules tick (spike 8) | ADR 0037, F-106: schedules that start work are rows in ostra's tables, ticked by one job a minute, with a unique row and a fixed job key per occurrence. A missed occurrence fires once, for the latest, when it is under 6 hours late *(working value)*, and older ones are skipped. pg-boss's own cron stays only for idempotent passes, behind the heartbeat on its forwarding queue and a singleton slot |
| Q157 Does the `web` role wait for the core's migration, or retry its start? (spike 8) | ADR 0037: it retries with backoff and reports itself as starting |
| Q158 Does the server check the database's time zone, or set it on every connection? (spike 8) | ADR 0037: both. It sets `TimeZone=UTC` on every connection and checks `SHOW timezone` at boot, and the configuration reference says the database runs in UTC |
| Q159 Is spike 10's bar reworded, is a realistic gate added, and does a person rate a sample? (spike 10) | `build-order.md` spike 10, ADR 0032: the bar is reworded to what was measured (the ten spike tickets, on a toy repo, rated blind by two AI reviewers), and "realistic tickets" becomes a gate after milestone 1's end-to-end demo: one ticket of each kind through the real flow on a repo in `ostra-test`, rated blind by two AI reviewers and at least one person. A person rating a sample of the 30 is optional and nothing waits on it. OpenCode stays the default agent |
| Q160 What answers an agent's question in an automatic round? (spike 10) | ADR 0041, F-101: a fixed neutral reply, recorded in the activity. Never a decline, which ends the turn |
| Q161 What the event log records, and what contains the agent (spike 10) | ADR 0035, ADR 0031, F-073: every tool call's input is saved in full, a refusal keeps its error text, an approval keeps its command, and the "never content" rule is for log lines, not the log. Only a box contains the agent, and a record is not a box. The contract suites carry a canary file outside the workspace |
| Q162 Spike-only dependencies: `yaml` (spike 3) and `@dbos-inc/dbos-sdk` (spike 8) | ADR 0007: approved for the spikes, and never for the product |
| Q163 Which token kinds does the proxy count and price? (spike 10) | ADR 0042, ADR 0033, F-084, F-089: four, fresh input, output, cache reads and cache writes, each priced on its own. Whether models.dev and endpoints carry cache prices is unchecked, and the admin's price form has the two fields if they don't |

#### Settled from the questions milestone 1 raised (2026-11-19)

Settled under the maintainer's delegation of 2026-11-18. Each answer's reasoning, the alternative it was weighed against, its confidence and what would reopen it are in `context/history/answers-2026-11-19.md`. A row that says **changed** departs from the recommendation this file gave. Q109 and Q110 were left open here, with sharper recommendations, and were settled later the same day ("Settled on the maintainer's word", below). The code each answer needs is in the tickets the row names.

| Question | Settled in |
|---|---|
| Q107 A code task whose PRs end mixed | ADR 0027, `domain-model.md` ("How it ends"), F-098, F-066; milestone 2's tickets 06 and 16. The task follows the set of its PRs, whatever the order of their events: merged when none is open and at least one merged, stopped when none is open and none merged. The repo whose PR closed shows "closed unmerged", and after a reopen the task's next push to it opens a new PR. A PR reopened on GitHub puts the task back in review. This is the recommendation, made independent of order |
| Q108 Can a drained runner come back? | ADR 0029 ("Drain, resume and revoke"), ADR 0034, `domain-model.md`, F-092. **Changed.** Yes, by an admin's Resume, and not by reconnecting: a drain is a hold that a disconnect or a restart doesn't lift, where the recommended draining → offline would let a dropped connection cancel it. A runner that shuts down by itself for an upgrade isn't draining. Only revoke is final. Drain and Resume are built with the fleet view, and milestone 2's ticket 41 makes the lifecycle match |
| Q126 Containing a task's processes on the `host` executor | ADR 0029 ("Process containment on `host`"), ADR 0007, F-014, `research/host-process-containment.md`; milestone 2's ticket 42. **Changed.** Windows: a job object per task that the runner makes and holds through `koffi`, a new dependency, and not a helper program. In a run on Windows 11 it ended a detached helper that the tree kill missed. macOS: the process group, the tree and a sweep for a marker in the environment, unverified until it runs on a Mac. Linux: its cgroup, and the same sweep when it has none. The third allowed difference is reworded: weaker containment wherever the machine gives no kernel unit, which the runner reports and the panel shows |
| Q129 A token scoped to its task for the box's sidecar | ADR 0034 ("The task token"), ADR 0030, `domain-model.md`, `GLOSSARY.md`, F-015, F-017, F-089; milestone 1's ticket 41. The recommendation, with its open ends decided. The task token lasts exactly as long as its lease, with no clock and no renewal. The runner asks for it when it makes the box and hands it over in a file only the sidecar mounts. On `docker` and `kubernetes` a task's credentials go to that token only, and `host` is unchanged. The ticket also makes core accept a sidecar's connection, which it refuses today |
| Q130 Join tokens made in the panel are refused by core | ADR 0029, `domain-model.md`, F-091; milestone 1's ticket 42. The recommendation, with approval **brought forward.** Core accepts any token of the pool that hasn't expired or been revoked, and the join's audit entry names it. The pool's "require approval" switch is enforced in the same change: such a runner stays `joining`, with no task, until an admin approves or rejects it. Accepting tokens without that check would have made the switch do nothing |
| Q131 No way to revoke a runner in the panel | ADR 0029 ("Drain, resume and revoke"), ADR 0034, `domain-model.md`, F-013, F-045, F-091; milestone 2's ticket 41. The recommendation, with two **changes.** A revoke is possible from any state but `revoked`, by an admin, or by a member for their own personal runner. It disconnects the runner at once, and its leases end in the same transaction, with no grace: the recommended lost-runner path would have kept them open for ten minutes for a runner that can't come back |
| Q132 A queued task while its offer is out | ADR 0034, `domain-model.md` (queued), F-014; milestone 1's ticket 26, reworded, and milestone 2's ticket 43. Kept as built: queued until the runner accepts. **Changed** in how it shows: the task page says why a queued task waits from data, the open lease for an offer and a reason code when no runner fits, worded in the panel's message files, and not from core's sentence in the dispatch note (F-083) |
| Q133 Where the agent starts, and a file written outside every repo | `domain-model.md` (Workspace, "When a task needs you"), F-016, F-065; milestone 2's ticket 44. The recommendation, with the task's state made precise. The start rule stays. After every turn the runner lists what sits outside every repo, and a needs-you item for the driver names the files. A repo that changed still gets its PR, and a turn that changed none needs you for this reason. ostra never moves the files |
| Q136 Spec section 11's ten choices | `specs/m1-first-pr/spec.md`, section 11 (each item's status); F-001, F-006, F-016, F-050, F-118, F-119. Items 1 to 4, 6 to 8 and 10 are confirmed, and item 5 is Q126. **Item 9 changed:** on Windows, `bash` means Git for Windows' own bash, because `bash` isn't on `PATH` in PowerShell on the machine milestone 1 was built on (milestone 1's ticket 43). Two guards are added: the server checks at start that its secrets key can read the database, and the key that signs runners' tokens gets a setting (item 1, milestone 2's ticket 45); and a unique index on a project's branch names (item 10, milestone 2's ticket 46) |

#### Chat answers with no question number

| Answer | Settled in |
|---|---|
| Models are listed from the provider's own endpoint, then matched against models.dev. Unmatched IDs are custom models | ADR 0033, F-088 |
| Local secrets live outside the repo, in `~/.config/ostra-dev/` | `docs/development.md` |

#### Settled for milestone 3's spec (2026-11-19)

Writing `specs/m3-step-in/spec.md` met these questions. The maintainer delegated every decision that night ("continue working on everything throughout the night, would be nice to wake up to the finished product"), so each was settled by its recommendation, and the spec's section 11 restates them. Ticket 51 of that spec asks the maintainer to review them; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q165 How do milestone 3's demo and tests get a second member before invites (F-002, milestone 4)? | `specs/m3-step-in/spec.md`, section 11, item 1: `pnpm dev:seed-member`, a development-only seed through the first admin's account code, refused outside `development` and `test` and left out of production builds. A test tool, like milestone 2's ticket-creating script |
| Q166 What is an approval rule, and how is it enforced? | ADR 0049, F-026: a tool (`edit`, `execute`, `fetch`, `mcp`) and a match (path glob, command prefixes, outside an allowlist, anything), always "ask". Four editable presets. Mapped to the agent's own "ask" settings and checked by the runner too. A guard with a person in it, not a wall: the box contains the agent (ADR 0031) |
| Q167 What does "Approve for this task" approve? | ADR 0049: a task rule of the request's tool and its subject narrowed to a pattern (the exact path, a command's program and first argument, a URL's host, an MCP tool's name), shown on the card before it's pressed |
| Q168 Who answers an agent's question? | ADR 0049: the driver, as with a message; a watcher takes over to answer. Approvals stay any project member's (F-026) |
| Q169 How does plan first work with an agent that has no plan mode? | ADR 0049, F-063: the first turn only, in a read-only mode the adapter makes (an ACP session mode, or a relaunch with read-only permissions and `session/load`); the plan is the agent's plan entries and last message; "Approve plan", "Edit and approve", "Ask for changes", the driver's |
| Q170 How do a profile's MCP servers get their secrets without one entering the box? | ADR 0049, ADR 0030: HTTP servers through the sidecar's MCP proxy, which adds the headers; stdio servers only as commands in the image, with no secret. Skills are a `SKILL.md` and up to 20 files, written in the task's config folder |
| Q171 What if a repo's own agent config loosens the profile? | ADR 0049, F-021: the profile's permissions and MCP list win, proven by a contract case; an agent that can't guarantee it gets the repo's agent config hidden for the task |
| Q172 Which channels and audiences does milestone 3 notify, before reviewers exist? | ADR 0050, F-036: the panel, the ticket (a comment with mentions, coalesced in a 10-minute window) and email; "a PR ready for review" goes to the driver until F-102 |
| Q173 How is email set up, when is a mail sent, and what may it carry? | ADR 0050, F-115: per install by the instance admin, Resend first or SMTP; after a 2-minute delay unless read or closed; the task's title and key, the moment, one line and a link, never task content; no answer buttons |
| Q174 Email templates: a library, or ostra's own? | ADR 0050: ostra's own pure renderers, HTML with inline styles and a text part. No new dependency |
| Q175 Where does the diff come from, and is it highlighted? | ADR 0051, F-027: the code host's compare of the pushed branch, cached by head, "as of the last turn"; ostra's own unified view, with no syntax highlighting until a highlighter is approved |
| Q176 How are diff comments anchored, and who sends them? | ADR 0051, F-072: drafts per member, anchored by repo, path, side, line and head, outdated rather than moved; sending follows the composer's rule |
| Q177 What credential does `ostra login` make, and how does `ostra checkout` fetch? | ADR 0051, F-103: a CLI session of its own by device code, 30 days, listed and revocable, able only to read a task's branches; `ostra checkout` uses the member's own git access and no token from ostra |
| Q178 When do checks run now that a session spans turns, and what does a failure do? | ADR 0052, F-054: after every turn with changes, before the push; a failure makes the PR a draft and offers "Ask the agent to fix"; passing again marks ostra's draft ready |
| Q179 Update branch: merge or rebase? | ADR 0052, F-070: merge, so nothing is forced |
| Q180 After a merge, what is the fresh branch called, and what happens to the old PR? | ADR 0052, F-066: the old name with `-2`, `-3`; every PR is kept on the task repo |
| Q181 What does "the task pauses" mean when its ticket closes while it runs? | ADR 0052, F-066: the turn is interrupted (the work is saved), and the driver chooses "Stop the task" or "Keep working" |
| Q182 `@ostra` while a session runs, and from someone not linked | ADR 0052, F-053: it waits for the turn's end; anyone not linked or without access is dropped with no reply |
| Q183 Where does the verified GitHub link live, and how is co-author credit given? | ADR 0052, F-119: on the account, unique per install; the token revoked before the callback returns; trailers use the no-reply address |
| Q184 Snapshots on `docker` before the registry, and the `host` stand-in | ADR 0038 (amended), F-051: the building runner keeps the image; other runners fall back to the full setup; on `host`, repo mirrors and a dependency cache per project |
| Q185 A task with services when only `host` runners are online | ADR 0038 (amended), F-094: offered only to runners whose executor declares `services`; it waits with the reason |

#### Settled while preparing milestone 3's build (2026-11-19)

Met while reading the approved milestone 3 targets' open points and the spec against the code, on the same delegation. Each is in the spec's section 11 (items 21 to 25) and in the `## Decided 2026-11-19` section of the tickets that build it. Ticket 51 asks the maintainer to review them with Q165 to Q185.

| Question | Settled in |
|---|---|
| Q186 How are F-115's mails proved with no Resend key yet? | Spec section 11, item 21; tickets 12, 13, 21, 50: Resend on a fake of its API; SMTP with the real adapter against an in-process `node:net` SMTP server with `STARTTLS` and `AUTH`, no new dependency; the live Resend send and the SMTP relay case wait for the key (ticket 51) |
| Q187 Does `@ostra` work on an App without a webhook? | Spec section 11, item 22; ticket 25: no, nothing polls PR comments, and the docs say so |
| Q188 Where and when does a check run in a task with several repos? | Spec section 11, item 23; tickets 23, 32, 47: a repo's check on turns that changed that repo, in its folder; a check with no repo once, at the workspace root; a PR reads every check that applies to it |
| Q189 What happens to a project's default when its profile is archived? | Spec section 11, item 24; tickets 07, 34, 42: the default moves to the built-in profile, which is always open to everyone; tasks keep the profile they started with; no restore in milestone 3 |
| Q190 Where do the approval-rule matcher and the prompts the runner sends live? | Spec sections 5.1, 5.4 and 11, item 25; tickets 01, 02, 07, 30, 31: in `@ostra/protocol`, since the runner and the adapters are Apache-2.0 and can't import `packages/domain` (ADR 0045, ADR 0048) |

#### Settled for milestone 4's spec (2026-11-19)

Writing `specs/m4-the-organization/spec.md` met these questions. The maintainer delegated the night's decisions, so each was settled by its recommendation, and the spec's section 11 restates them. Ticket 42 of that spec asks the maintainer to review them; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q191 What does removing a member do? | ADR 0053, F-002: ostra's own use case marks the membership removed and keeps it for history; project roles, personal runners, CLI sessions, driving, draft comments and pending invitations go in the same transaction; the account stays |
| Q192 Who may invite, and to what? | ADR 0053, F-002, F-087: organization admins, with a role and optional restricted projects; project admins add existing members only; an address with an account joins by signing in |
| Q193 How is an invitee's address verified, and can members reset their own password? | ADR 0053, F-002: with email set up, the address is locked to the invitation and verified by a mailed link before the membership is active, and "Forgot your password?" mails a verified address; without email, the link alone, and only the instance admin's reset links |
| Q194 Can an organization or an install lose its last admin? | ADR 0053, F-003: no; the last admin and the last instance admin are kept under a lock. The instance admin role grants nothing inside an organization the account isn't in |
| Q195 How does a member move between organizations, and what do links do? | ADR 0053, F-134 (F-049 until 2026-11-19, after v1 since then): the active organization in the session, the last one remembered; a link into another of the member's organizations switches with a notice; new organizations get a pool and the built-in profile |
| Q196 How is "a test for every kind of record" kept true as tables are added? | ADR 0053, F-049, F-087: a test generated from the schema's model list, with a fixture per model and a reviewed allowlist, that fails on a model on neither list |
| Q197 What does the audit log record, and who reads it? | ADR 0054, F-073: people's and the system's actions in `AuditEntry`, the agent's in the event log, linked; a credential's use is one entry per issuance; append-only, kept while the organization exists; organization admins read all and export CSV, project admins their project's |
| Q198 How does search work, and over what? | ADR 0054, F-080: Postgres full-text (`simple`), a search table written at ingest over titles, prompts, tickets, messages and tool inputs, never thoughts or output; filters as columns, access in the query; a palette and a page |
| Q199 What exactly does a budget stop, and when? | ADR 0055, F-037: calendar months in UTC; notices at 80% and 100% once per budget and month; at 100% no new task or turn starts, held in order and released on a raise; running turns finish; one gate for every origin; unpriced models wait where a budget applies |
| Q200 What do the Insights figures mean? | ADR 0055, F-108: six fixed definitions, computed every 5 minutes into daily rows and per-task metrics; a hidden project's share shows as "Other projects" |
| Q201 What does memory's secret scan look for, and who may write and approve notes? | ADR 0044 (amended), F-109, F-111: the organization's own secret values and a fixed list of credential shapes, plus model-control tokens since Q91; members write and approve in what they can open, and archiving another's note needs an admin of its scope |
| Q202 How large are the index and the "always" notes, and in what order? | ADR 0044 (amended), F-110: 100 notes and 8 KiB, plus 8 KiB of "always" notes, project before organization, then by last read (Q91: a note's place in the index isn't a use), then by last edit, with the rest left to search |
| Q203 What are the memory tools, and how do they reach ostra without a credential in the box? | ADR 0044 (amended), F-110, F-111: `memory_search`, `memory_read` and `memory_propose` on the sidecar's ostra MCP server, forwarded to core with the task's token; 20 proposals a task |
| Q204 How is a contradicting proposal found without a model call? | ADR 0044 (amended), F-111: the agent declares a relation, and ostra shows the three highest-ranking notes beside every proposal; the member decides |
| Q205 Where is "Remember this" before the AI review exists? | ADR 0044 (amended), F-111: on diff comments and accepted `@ostra` comments; AI findings in milestone 6, so F-111 stays `building` |
| Q206 How many repos may a project have, and what changes when one is added or removed? | ADR 0027 (amended), F-098: up to 10; all checked out side by side, the agent at the root with the repos listed; "Related" sections in every PR; a repo added joins the next session; a repo in use can't be removed |
| Q207 Whose approval counts for the independent-review check, and when is it evaluated? | ADR 0040 (amended), F-104: GitHub users linked to an active non-driver member; on reviews, new heads, links, trailers and the reconcile; `in_progress` until the live test shows it doesn't block, then `action_required` |
| Q208 How does the scripted demo link a GitHub user it can't sign in as? | ADR 0053: `pnpm dev:link-github`, refused outside development and test and left out of production builds, like `pnpm dev:seed-member` |
| Q209 What does a runner on protocol minor 2 get in milestone 4? | `specs/m4-the-organization/spec.md`, section 5.1: the memory block appended to its instructions and no tools; everything else works unchanged |

#### Settled for milestone 6's spec (2026-11-19)

Writing `specs/m6-whole-team/spec.md` met these questions. The maintainer delegated the night's decisions, so each was settled by its recommendation, and the spec's section 11 restates them. Ticket 40 of that spec asks the maintainer to review them; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q210 What does an intake rule match, and when does it act? | ADR 0056, F-011: labels, status, assignee, board and the tracker's project; it acts when a ticket starts to match after the rule exists, once per ticket per rule, ever; existing matches start only from the dry run's "Start all"; 20 starts an hour, then the rule pauses itself |
| Q211 How is a schedule written and run? | ADR 0056, F-106: five-field cron in an IANA time zone, evaluated by ostra's own code on `Intl` with no new dependency; occurrences at least an hour apart; a schedule checks a rule's filter or starts one prompt task; "skip while the last one is open" on by default; ADR 0037's tick, occurrence rows and 6-hour rule |
| Q212 How many tickets start at once, and how is a bulk start reported? | ADR 0056, F-107: up to 50; each ticket in its own transaction, idempotent per request and ticket; a result per ticket; a task that can't run yet is queued with its reason, not refused |
| Q213 What starts for a ticket with sub-issues, and what does the parent show? | ADR 0056, F-077: a code start runs the open leaves on the project's boards, three levels deep and 50 at most, all at once; the parent never runs code and lists its children in ostra and in its progress comment; a refine start refines the parent itself |
| Q214 Who is a member when a task starts in Linear? | ADR 0057, F-040, F-012: a Linear user whose address matches an active member's account address, case-folded, who can open the project; anyone else is outside |
| Q215 Which project does a delegation go to, and what kind of task is it? | ADR 0057, F-012: the one board with "Start from Linear" on for the ticket's team, at most one per team per organization; a code task on the project's default code profile |
| Q216 What does ostra post in a Linear agent session? | ADR 0057, F-012: ostra's own words, counts and links (received, waiting, working, a PR, needs you, the end); never agent output, tool input, a plan, a draft or check output |
| Q217 Who may send a follow-up or a stop from Linear? | ADR 0057, F-012: a stop from anyone, always honoured and audited; a follow-up from a matched member becomes their message after the running turn; anyone else's reaches no agent |
| Q218 What does an outside task get, who approves it, and does it expire? | ADR 0057, F-040: the project's default profile for its kind, on a pool only; any project member approves or rejects, first answer wins; on by default, switched off only by an organization admin; no expiry; an automation's task isn't outside |
| Q219 Does agent mode add `@linear/sdk`? | ADR 0057: no; GraphQL over `fetch` with ostra's own schemas, as milestone 2's adapter |
| Q220 How does the demo get a Linear app token? | `specs/m6-whole-team/spec.md`, section 3: the maintainer's Authorize click once, the refresh token kept in `linear.env` and rotated by each scripted run; without it agent mode runs on the fake only and F-012 stays `building` |
| Q221 How does a refine draft reach the tracker, where is "ready", and is a prototype kept? | ADR 0028 (amended), F-099: fields as description sections where the tracker has no field; images as attachments; sub-tickets as sub-issues; "ready" drafted as the first `unstarted` status; refine and review push nothing, not even the hidden ref |
| Q222 When is a PR ready for the AI review, and what is CI? | ADR 0058, F-035, F-100: the head's check runs and statuses with ostra's own left out; nothing within 2 minutes is no CI; 60 minutes pending is timed out; the App gains `check_run`, `check_suite` and `status` |
| Q223 How does one review cover several PRs, and how are findings posted? | ADR 0058, F-100: one review task per code task, reopened per round on every open PR's head; one `COMMENT` review per PR, findings off the diff in its body; 30 findings at most |
| Q224 What counts as an automatic turn, and when do the counts reset? | ADR 0058, F-101: the coding agent's CI and findings turns, counted since a person last acted; the review task's own turns don't count |
| Q225 How do CI logs reach the agent? | ADR 0058, F-035: tails of at most 5 failing checks, 64 KiB each, as files under `ci/` in the task's config folder; Actions logs through `actions: read`, other checks' output text |
| Q226 Who are a task's reviewers? | ADR 0058, F-102: the PR's requested users and the `CODEOWNERS` users for the changed paths, matched by the verified link; teams shown, not expanded; ostra requests nobody; the driver when nobody matches |
| Q227 Does a "changes requested" reviewer become a co-author? | ADR 0040 (amended), ADR 0058, F-105: no, so their approval still counts for the independent-review check |
| Q228 What may the onboarding task push, and how is its proposal accepted? | ADR 0038 (amended), F-113: only `AGENTS.md`, where a repo has none; the proposal holds variable names and never values, is scanned for secrets, and becomes the environment's next version on a project admin's "Accept" |
| Q229 What does a runner one minor older get in milestone 6? | `specs/m6-whole-team/spec.md`, section 5.1: no refine, review or onboarding task and no automatic round; everything else works unchanged |

#### Settled for milestone 5's spec (2026-11-19)

Writing `specs/m5-the-fleet/spec.md` met these questions. The maintainer delegated the night's decisions, so each was settled by its recommendation, and the spec's section 11 restates them. Ticket 38 of that spec asks the maintainer to review them; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q230 Where do the proofs that need Linux, Docker, Kubernetes or macOS run? | ADR 0061: jobs of the manual `proof.yml` workflow on GitHub's hosted runners (`ubuntu-24.04`, `macos-15`), never in `ci.yml`, with no secret and their logs kept in the repo as live evidence; a real autoscaler and the full-scale load test on the maintainer's machines |
| Q231 What does a runner offer, and what does a box take? | ADR 0059, ADR 0029 (amended), F-067: slots everywhere, CPU and memory on `docker` and `kubernetes`, reported in every `status`; a box takes a slot and its whole footprint; a personal runner offers 2 |
| Q232 What is a pool's queue, and in what order do its tasks start? | ADR 0059, F-067: a query over the tasks the pool could run, by ticket priority (prompts and unprioritized tickets as Medium), then queued time; a job per pool and a 5 s sweep admit; admins cancel from it |
| Q233 What does a project's share of a pool count? | ADR 0059, F-067, F-095: boxes, per project and pool, none by default, counted from rows in the admitting transaction under the pool's lock; a project at its share is passed over |
| Q234 How do labels match? | ADR 0059, F-069: a runner's own labels plus `executor:`, `os:` and `arch:`, which only ostra sets; a profile's labels must all be present, compared exactly |
| Q235 Which runner does a task go to? | ADR 0059, F-069: the project's pools in its order; the fitting runner with the most room, then the snapshot's holder, then the least recently offered; personal runners only for their member's own picked tasks; tasks no member started to pools |
| Q236 What does a box size limit? | ADR 0059, F-095: three names per organization with editable values; the size limits the agent's container, the sidecar and services have their own limits, capacity counts all; requests equal limits on `kubernetes` |
| Q237 What does a box's pod look like, and how does the task token reach it? | ADR 0060, F-093: the agent as the container, the sidecar and services as native sidecars; the token in a per-box secret mounted only into the sidecar; no service account token; deleted with the pod |
| Q238 What does "waiting for a node" do, and for how long? | ADR 0060, F-093: the dispatch accepted at once, `box.waiting` on a scale-up, a requeue after 15 minutes without a node, not counted as a crash |
| Q239 How does a box reach the server under the egress baseline? | ADR 0060, ADR 0029 (amended), F-116: the server's address and DNS are the baseline's one exception, plus `OSTRA_EGRESS_ALLOW`; the chart writes the policy and the executor checks it |
| Q240 How do the registry's credentials, names and builds work? | ADR 0060, F-120: one registry per organization with Basic push and pull credentials, or the cluster's identity for pulls; per-project names used by digest; push to the builder only, pull to the lease holder only; ECR pushes wait for `@aws-sdk/client-ecr` |
| Q241 How are the Helm charts laid out and checked? | ADR 0060, F-118: two charts in `deploy/helm/`, values schemas in Zod, one shared secret made once; the schema check in CI, `helm template` where Helm is installed, kind in the proof jobs |
| Q242 Where can a `host` pool run its agent as a separate OS user? | ADR 0029 (amended), F-015: Linux and macOS through `sudo -n -u`; a `host` pool runner refuses on Windows in v1; a development-only same-user switch |
| Q243 How is a runner pinned to its server's version? | ADR 0034 (amended), F-061: at every start an npm-installed runner installs and runs the server's version from the registry `info` names, with its integrity checked; an image runner's tag is its pin |
| Q244 How are the three images built before they're published? | ADR 0046 (amended), F-039: `pnpm images:build` on Linux (the proof job and the maintainer's machine), `pnpm check:images` everywhere, each built image started and checked; nothing pushed before milestone 7 |
| Q245 How is the load test run on the plan's machine, and where does it count? | ADR 0061, F-117: product code end to end with simulated runners; a ramp to 1,000 here, recording the largest step that held; the run that counts on Linux with a real Postgres |
| Q246 What does a runner on protocol minor 3 get in milestone 5? | ADR 0034 (amended), `specs/m5-the-fleet/spec.md` section 5.1: no `resume`, no size, no registry image; a `kubernetes` runner needs minor 4 |
| Q247 Who hears about a runner joining? | ADR 0059, F-091: the organization's admins, in the panel and by mail, with a needs-you item when the pool requires approval |
| Q248 What happens to a cancelled queued task? | ADR 0059, F-067: it stops with the new reason `cancelled`, can be reopened, and the audit log has `task.cancelled` |

#### Settled for milestone 7's spec (2026-11-19)

Writing `specs/m7-launch/spec.md` met these questions. The maintainer delegated the night's decisions, so each was settled by its recommendation, and the spec's section 12 restates them. Ticket 34 asks the maintainer to review them. None of them answers Q109 or Q110, which were settled the same day ("Settled on the maintainer's word", below), so the launch no longer waits for them. **Postponed 2026-11-19:** the maintainer moved Claude Code (F-018) after v1, so the questions that existed only for it (Q250 to Q253 and Q264 to Q267) are postponed with it, and asked again when F-018 is built; Q257 and Q258 lose their Claude Code halves. Q266 was open, and joins this table as postponed. **Back 2026-12-09:** Claude Code (F-018) is back in v1, as milestone 12 (ADR 0062, accepted again). Q250 to Q253, Q264, Q265 and Q267 stand as they were settled, by ADR 0062 and the spec's first version, and milestone 12's spec re-checks each against the current Claude Code. Q266 is settled as the lead's call, for the maintainer to review.

| Question | Settled in |
|---|---|
| Q250 How does ostra launch Claude Code, and on which credentials? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: ADR 0062, F-018: `@agentclientprotocol/claude-agent-acp` 0.108.1 through ostra's own driver, `node` with `--hide-claude-auth`, the binary's SHA-256 checked, `CLAUDE_CODE_EXECUTABLE` never set; `ANTHROPIC_BASE_URL` at the key proxy and the placeholder in `ANTHROPIC_API_KEY`; auto memory, telemetry, error reports, updates and nonessential traffic off *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec against `@agentclientprotocol/claude-agent-acp` 0.116.0 and Agent SDK 0.3.337, the current versions. `--hide-claude-auth` stays; a member's own subscription reaches Claude Code through the key proxy (ADR 0062, amended)* |
| Q251 What does Claude Code declare, and what happens to a repo's own Claude config? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: ADR 0062: every capability but `projectConfigOverride`, each as the agent suite proves it; its config in the task's `CLAUDE_CONFIG_DIR`; the repo's `.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json` hidden for the task *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec* |
| Q252 Where does the Claude Code binary come from, while ostra may not redistribute it? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: ADR 0062, ADR 0046 (amended): no published image holds it until the maintainer records that Anthropic's terms allow it; `host` runners install the pinned package on first need; `docker` and `kubernetes` runners build an agent image from the base image's digest. The redistribution question itself is the maintainer's *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec* |
| Q253 Which endpoint does the demo run Claude Code on? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: `specs/m7-launch/spec.md`, section 3: `model.env`'s provider (whose names give no format) tested in Anthropic's format first; else a second endpoint the maintainer adds as `OSTRA_DEV_ANTHROPIC_*`; else the stub model, and F-018 stays `building` *Back 2026-12-09 with F-018 (milestone 12): settled as above for a key, and re-checked by milestone 12's spec, which may also run the demo on a member's own Claude subscription (ADR 0062)* |
| Q254 Which docs generator, and where is the site hosted? | ADR 0063, F-058: Fumadocs on Next.js 16, pending the maintainer's yes, with a plain-Next.js fallback; a static export on GitHub Pages from a manual `docs.yml`; `apps/docs` is Apache-2.0 |
| Q255 What do the docs hold, and how does the configuration reference stay one source? | ADR 0063: eight sections; the reference rendered from the tested `docs/configuration.md`; every `run` command block of the install guide run in the Linux proof job |
| Q256 How is the 30-minute setup measured and recorded? | ADR 0064, F-076: two people new to ostra, on Linux with Docker, the docs only, from the guide's first command to the PR; ostra's audit entries as the timeline (`setup.timeline`, `pnpm measure:setup`); both under 30 minutes. *Reversed 2026-12-09 (the maintainer, on the launch gate: "i think some in number 2 are overengineering"): the measure is cut, and F-076's "under 30 minutes" stays a working value, not measured (ADR 0064, "The gate, shrunk")* |
| Q257 What does F-117's gate need at launch? | ADR 0064, ADR 0061 (amended): the run that counts on the release candidate, on the maintainer's Linux machine, with Claude Code's recorded rates in the mix; launch waits for it. *Changed 2026-11-19: Claude Code's rates wait with F-018, and the mix stays milestone 5's* *Reversed 2026-12-09 (the maintainer: "yes go ahead, but no full load test"): the load test isn't a launch gate; it runs after v1, with no smaller run in its place (ADR 0061, ADR 0064)* |
| Q258 Who reviews the box's security, against what, and what does it leave? | ADR 0064: ten areas, a threat model, a checklist with evidence and an adversarial run on both agents (on OpenCode alone since 2026-11-19, with F-018 after v1); written by a session that built none of it and signed by the maintainer; no open critical or high finding; `security-review.md` and `SECURITY.md`. *Changed 2026-12-09 (the maintainer: "i think some in number 2 are overengineering"): no adversarial run and no signature; the maintainer reads its summary (ADR 0064)* |
| Q259 How is v1 published, and what does publishing wait on? | ADR 0064, ADR 0045 (amended): one manual `release.yml` with a dry run, npm's trusted publishing with provenance, images by digest, `1.0.0`; after the legal items, the names and the maintainer's go |
| Q260 Which actions does the command palette offer, and what are the shortcuts? | F-081, `specs/m7-launch/spec.md` section 12, item 11: one registry for the palette, the shortcuts and the `?` sheet; `g` sequences, single keys in scope, never while typing |
| Q261 How are keyboard use and AA contrast checked? | F-081: ostra's own Playwright walk and contrast computation over every route, both themes, two widths; no new dependency (`@axe-core/playwright` not added) |
| Q262 Where does a member choose the theme? | F-082: Account, "Appearance", dark by default, light or match my system; saved on the account and in a cookie, applied before first paint |
| Q263 How is "every string in message files" checked? | F-083: an AST check over the panel's code in `pnpm test`, every key used, and a pseudo-locale pass over every route; next-intl stays unneeded while one language ships |
| Q264 What does a runner one minor older get in milestone 7? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: milestone 7 has no protocol minor of its own now; `specs/m7-launch/spec.md`, section 5.1, as first written: OpenCode tasks only; it reports no agents *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec* |
| Q265 How does the task page show Claude Code's subagents? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: `specs/m7-launch/spec.md`, section 4, as first written: an optional `parentToolCallId` on `tool.called`, `agent.message`, `agent.thought` and `plan.updated`, nested and collapsed on the task page; a subagent's plan never replaces the task's; flat for an agent that doesn't say (widened by the spec's review) *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec* |
| Q266 May ostra's public images include Claude Code? | **Postponed 2026-11-19 with F-018**, unanswered: it was open for the maintainer, as a legal reading (ADR 0062, ADR 0046), and v1 ships no Claude Code, so no image could include it. It comes back when F-018 is built. The recommendation stands: ask Anthropic, or a lawyer, and keep the agent image until a written yes. The facts: Claude Code and Anthropic's Agent SDK are proprietary, their packages say "SEE LICENSE", and the SDK's license file says use "is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance" (`research/claude-code-acp.md`, P4) *Settled 2026-12-09, the lead's call for the maintainer to review: Claude Code is installed on each runner at the pinned version with its checksum (on `host` into the runner's data folder; on `docker` and `kubernetes` into an agent image the runner builds), never baked into ostra's published images. So ostra publishes no Anthropic file (ADR 0062, "Where the binary comes from")* |
| Q267 What happens on a `host` machine with a managed Claude Code policy? | **Postponed 2026-11-19 with F-018** (the maintainer moved Claude Code after v1), and asked again when F-018 is built. As settled: ADR 0062, `specs/m7-launch/spec.md` section 6: the policy (a system `managed-settings.json`, a macOS profile, a `Policies\ClaudeCode` registry value) outranks every setting ostra writes and can't be hidden, so the runner reports Claude Code `failed: unsupported` there with the reason, and the task goes to another runner. Raised and settled by the spec's review, on the same delegation *Back 2026-12-09 with F-018 (milestone 12): settled as above, and re-checked by milestone 12's spec* |

#### Settled on the maintainer's word: the contributor agreement and the licensor (2026-11-19)

The maintainer read the sharpened recommendations for Q109 and Q110 and said: "this shouldn't be that complex. I don't need legal advice to do any of this stuff". Both were settled the same day, with the simplest arrangement that works and no lawyer's review. The reasoning, and what each answer was weighed against, is in `context/history/answers-2026-11-19.md`, section 5. **Changed** marks a departure from the recommendation this file gave.

| Question | Settled in |
|---|---|
| Q109 Which CLA, and how contributors sign it | ADR 0048 ("The contributor agreement"), `CONTRIBUTING.md`, `.github/pull_request_template.md`, `.github/workflows/contributor-agreement.yml`. A contributor is anyone but the licensor whose work is merged. The agreement is six short points: a license on any terms, not a transfer, to the licensor "and its successors and assigns", for the whole repo. A contributor agrees by ticking a box in their pull request, and ostra's own shell-only workflow fails a pull request without it. **Changed:** a box in each pull request and not a signature kept in a separate repo, one form and not two, no outside tool, and no lawyer's review |
| Q110 Who is the licensor? | ADR 0048 ("The licensor"). **Changed.** The line stays "JoeyKhd (https://github.com/JoeyKhd), the maintainer of ostra", which means the person who holds that account. No legal name enters the repo: one appears only on documents signed outside it. A company formed later takes over with one transfer and one commit, or sells under the licensor's permission with no change |

#### Settled for keys per project and repos from several GitHub organizations (2026-11-19)

The maintainer asked for both on 2026-11-19: "you don't want to be using company B's API key for company A", and, of the setup they mean, "it's just your team that owns the application, but you're able to add several repositories from other GitHub organizations as well … I want this specific project, let's say the calculator app, to use this specific key". They declined a question dialog and delegated the decisions, so the lead settled each by its recommendation. ADR 0065 holds the reasoning, F-135 and F-136 the "done when", and `specs/m4-the-organization/spec.md` section 11 (items 20 to 24) restates them. Ticket 55 of that spec asks the maintainer to review them; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q270 How does one organization keep each client's model key to that client's projects? | ADR 0065, F-135: each project follows the organization's default list of providers or has its own, and only an organization admin edits either. The server enforces it at the dispatch, at the credentials endpoint that hands the key proxy its key, and at every turn start, with no fallback to a key the project doesn't allow. The default list may be empty; the organization's first provider joins it, and later ones join no list until an admin ticks one. v1 has one organization per install (several move after v1 with F-134, the maintainer's call of 2026-11-19), so clients are projects in it |
| Q271 How does an agent profile name its model when several providers serve it? | ADR 0065, F-021, F-135: by name, its models.dev catalog ID or a custom model's endpoint ID, so one profile works in every client's project, each on its own key. `modelId` stays beside it until a later release |
| Q272 Does a profile keep an option to pin a provider? | ADR 0065 (amended 2026-11-20), F-135, F-021. **Changed by the maintainer, 2026-11-20:** yes. "You should first select the provider and then you get to see which models are available under that provider"; offered a profile that locks its provider, its key and base URL, or a provider that only filters the list, they answered "sure" to the lock. The profile names its provider (`AgentProfile.providerId`), its tasks use that key and base URL alone, and a project's list decides which profiles run there. A profile saved before keeps resolving by name until an admin picks its provider; the upgrade picks it where exactly one provider serves the model today |
| Q273 Which provider serves a model in a project, and what can move it? | ADR 0065, F-135: exactly one, the one an organization admin chose there or else the only one on the list that lists it. Only an admin's save moves it: when a list change or a model refresh would give a model a second provider, ostra records the current one as the choice, and a save first shows what changes |
| Q274 What happens when no key in a project serves the profile's model? | ADR 0065, F-135: the task can't start, and says so in words; New task shows it before Start and refuses Start; a task from a ticket, an automation or a reopen waits queued with the reason, and Home's needs-you shows it to the organization's admins, a new audience. A chosen model its provider stopped listing is the same case |
| Q275 What happens to a running or idle session when its project's keys change? | ADR 0065, F-135: the running turn finishes; idle boxes holding a key the project no longer allows are released; the next turn re-resolves, and starts in a fresh box when the model's provider changed. No turn starts on a key the project doesn't allow |
| Q276 How do spend, caps, rate limits and personal runners work with keys per project? | ADR 0065, F-135, F-037, F-088, F-089: spend per key, per project and per organization, priced from the serving provider's own prices; budgets stay per organization and per project, and none per key in v1; the cap of sessions at once and the rate-limit hold stay per provider, across projects, and never move a task to another key; `allowOnPersonalRunners` stays per provider, checked against the provider the project resolves |
| Q277 Who sees and edits a project's keys? | ADR 0065, F-135, F-087, F-003: organization admins edit the lists and choices; project admins and members see the providers by name and the model each serves, never a token; a task's page names its provider; every change is an audit entry |
| Q278 How does an upgrade keep working? | ADR 0065, F-135: additive. Every existing provider goes on the organization's default list and every project follows it; each profile's model name comes from its model row; each model's default choice is the oldest profile's, and a model that existing profiles named on different providers is marked for an admin to confirm. `modelId` is still written for a rollback, and dropped in a later release |
| Q279 How does a client's GitHub organization give ostra access to its repos? | ADR 0065, F-136: both ways. Usually the client's owner installs the organization's App, made installable by other accounts; a client whose rules need its own App has it connected beside the organization's. ostra works only through installations an organization admin linked |
| Q280 What does ostra do with an installation nobody linked? | ADR 0065, F-136: nothing. It mints no token, offers no repo and stores no webhook delivery, dropped after the signature check. The App owner's own account is linked when seen; any other waits on the GitHub page until an admin links it or removes it, and removing uninstalls the App there |
| Q281 Is the App created public? | ADR 0065, F-006, F-136: only when the manifest form says repos outside the App owner's account will use it. Private is the default, because GitHub doesn't let a public App become private once another account installed it. For an existing App the panel links to GitHub's setting. A public App's homepage is ostra's own site, not the install's address |
| Q282 How is a client's own App connected? | ADR 0065, F-136: by its ID, its private key and a webhook secret ostra generates and shows once, beside the organization's own App, with a webhook address per connection. When several organizations per install come after v1, an App connects to one of them |
| Q283 Whose bot authors a repo's commits when a project's repos belong to two Apps? | ADR 0065, F-136, F-078: each repo's own App. The task spec gains a git identity per repo at protocol minor 3, and such a task goes only to a minor-3 runner |
| Q284 How are F-135 and F-136 run live with one test GitHub organization and one model key? | ADR 0065, `specs/m4-the-organization/issues/55-maintainer-keys-and-github-organizations.md`: the maintainer adds a second test GitHub organization with the test App installed on it, made public once for that, optionally an App the second organization owns, and a second model key. Until then the scripted run uses the fake GitHub's two accounts and two stub model endpoints and says so, and tests prove every condition |

#### Settled for reasoning effort (2026-11-19)

The maintainer asked on 2026-11-19: "it doesn't seem that our models have support for the reasoning effort towards opencode?" Two answers are the maintainer's own, given the same day: a change on a running task is in v1 ("i would say so yes"), and a level a model lacks is hidden or clamped, never an error at run time. The lead settled the rest by the recommendation of `research/opencode-reasoning-effort.md`. ADR 0066 holds the reasoning, F-137 the "done when", and `specs/m4-the-organization/spec.md` section 11 (items 25 to 32) restates them. The maintainer reviews them when ticket 62's design targets are approved; any the maintainer disagrees with moves back to the open list.

| Question | Settled in |
|---|---|
| Q285 Which models show an effort control, and which levels does it offer? | ADR 0066, F-137: the levels the model's catalog entry lists, as far as its agent can send them. They are models.dev's effort values for the model, `none` and `on` for a toggle on Anthropic Messages, `high` and `max` for a thinking budget, and always `default`, which sends nothing. A model that doesn't reason, or reasons with no control, shows none. One closed vocabulary, models.dev's own plus `default` and `on`, labelled Default, Off, Minimal, Low, Medium, High, Extra high, Max and On. Not a fixed set mapped per format: the levels differ per model |
| Q286 What about a custom model, or an endpoint whose controls differ from its catalog entry? | ADR 0066, F-137: an organization admin says whether a custom model reasons and which levels its endpoint takes; until then it doesn't. The same form overrides a catalog model's controls on one provider's listing, for a relay that differs from the entry ostra matched, and a catalog refresh keeps the override |
| Q287 How does the level reach the agent? | ADR 0066, F-137: over ACP. The runner calls `session/set_config_option` on the option of category `thought_level` after every `session/new` and `session/load`, checked against the advertised values. The per-task config carries the model's own controls as `capabilities.reasoning`, or `{supported: false}`. Not a `#variant` in the config, which ACP then misreports as `default` |
| Q288 Can a member change it on a running task, and when does it apply? | ADR 0066, F-137, the maintainer: yes. The task's driver picks it on the task page; it applies from the next turn, and the running turn finishes at its own level, so each turn runs at one level and records it. The thread says who changed it. The task's level starts as the profile's, copied when the task is created. An agent that reads effort only at launch would relaunch with `session/load` between turns (`relaunch`), and one that can't take it shows no control (`none`) |
| Q289 What happens to a level the model doesn't have? | ADR 0066, F-137, the maintainer: never an error. The panel offers only the model's levels. A stored level that no longer fits is clamped before the turn to the nearest level the model has, the higher of two equally near, with the rules for `default`, `on` and a toggle in ADR 0066. The runner clamps again to what the agent advertised, and the task page shows the level used and why |
| Q290 Which limits does the agent get? | ADR 0066, F-137: the model row's own context window and output limit, from the catalog or an admin. Only a model with neither keeps 128,000 and 16,000 tokens |
| Q291 Do reasoning tokens change the count or the price? | ADR 0066, F-137: the count is already right, since both formats bill reasoning as output and report it inside it. The key proxy also records the reasoning subset, Anthropic's `thinking_tokens` included, on `usage.recorded` and the turn. v1 prices it as output; models.dev's separate `cost.reasoning` (99 models list one that differs) is marked on the Models page and isn't applied |
| Q292 Where is it built? | ADR 0066: milestone 4, tickets 56 to 63. It needs protocol minor 3, which milestone 4's ticket 01 makes, and it sits on milestone 4's model by name (ADR 0065), so the control is designed once beside the model control that milestone 4 redesigns. Not a release between milestones 3 and 4, which would take minor 3 itself and build on `modelId` only to move it |

#### Settled for milestone 8's spec (2026-11-21)

The maintainer approved milestone 8's three features on 2026-11-21: screenshots and recordings, live previews, and a skills and MCP library. Writing `specs/m8-previews-and-library/spec.md` met these questions, from `research/live-previews.md` and `research/skills-and-mcp-marketplaces.md`. They were settled three ways:
- **Q296 to Q298** are the maintainer's own answers, given on 2026-11-20 and 2026-11-21.
- **Q299 to Q303** are the lead's recommendations, which the maintainer said "yes" to as a group on 2026-11-21.
- **Q304 to Q324** are the lead's call on the research's recommendations, recorded on the maintainer's behalf.

Ticket 34 of that spec asks the maintainer to review the lead's calls; any the maintainer disagrees with moves back to the open list. The spec's section 12 restates them all. Two of the library research's questions (repo skills loading by default, and which skill wins a name clash with a repo's) aren't here: the `repo-skills` work settles them.

| Question | Settled in |
|---|---|
| Q296 Is a preview domain required for a live preview? | ADR 0068, F-144, the maintainer: no. "A preview domain (wildcard) is welcome but must stay OPTIONAL." Unset, the browser view, `ostra preview` and screenshots carry everything |
| Q297 Who can open a preview? | ADR 0068, F-142, the maintainer: it's configurable per preview: the project's members by default, named people, an expiring link, or public where an admin allows it. It fails closed, and sharing is audited |
| Q298 How does a frontend that relies on an API work? | ADR 0068, F-140, the maintainer: app processes declared in the environment, with the dev-server proxy pattern, so the browser talks to one origin |
| Q299 Does watching a preview keep a box warm? | ADR 0068, F-141, ADR 0039 amended, the lead's recommendation, "yes": while a pane is open and visible, for up to 60 minutes after the last turn or app start (`OSTRA_PREVIEW_WARM_MINUTES`). The panel's heartbeat counts; the app's own HMR socket never does. Budgets don't count the compute |
| Q300 May "Start the app" start a box with no agent turn? | ADR 0068, F-141, the lead's recommendation, "yes": a lease with the purpose `app`, from the task's branches and hidden ref, starting the app processes and no agent, with no model call. A member's message then starts a turn in that box |
| Q301 May a link for someone outside the project click and type in the box's browser? | ADR 0068, F-142, the lead's recommendation, "yes": only when the link allows input; otherwise it's watch-only |
| Q302 How do webhooks reach the app in a box? | ADR 0068, the lead's recommendation, "yes": forwarders that dial out (Stripe CLI, `gh webhook forward`, smee), run in the box. No ostra entry point. On `docker` they wait for network allowlists (F-052) |
| Q303 Is a third-party tunnel built in? | ADR 0068, the lead's recommendation, "yes": no. Not as the default, and not built in |
| Q304 Does the native preview rewrite `Host` and `Origin` to `localhost`? | ADR 0068, F-144, the lead's call: yes, by default, and `Location` back. Each app process can turn it off and get the real host in `Host` and `X-Forwarded-Host`. On a link for people outside the project, the browser's `Origin` is kept on WebSocket upgrades, so a dev server's own check still guards a channel that writes files |
| Q305 How do preview streams work with several core replicas? | ADR 0068, F-141, ADR 0034 amended, the lead's call: a presence row per view names the replica holding the box's preview connection (`OSTRA_CORE_REPLICA_URL`), and any other replica forwards to it, signed under the secrets key. A one-machine install never forwards |
| Q306 What does a runner on the HTTP fallback carrier get? | ADR 0068, F-141, F-143, F-144, the lead's call: the browser view at 2 frames a second, and no tunnel, so no `ostra preview` and no native preview. A limit by network, not one of ADR 0029's executor differences |
| Q307 A registrable domain of its own for previews, or a subdomain of the panel's? | ADR 0068, F-144, the lead's call: both are allowed. The docs recommend a domain of its own, as v0, Cloudflare and Google advise, and warn on a subdomain of the panel's |
| Q308 Where does F-121 go? | F-121, the build order, the lead's call on the maintainer's agreement to move it earlier: into v1, in milestone 8, before the launch gate |
| Q309 App processes as a second list, or services grown to cover them? | ADR 0068, F-140, ADR 0038 amended, the lead's call: a second list beside the services, and a service with a web UI can be marked a preview |
| Q310 Should ostra tell agents to keep the browser on one origin, and should the native preview offer CORS between a task's hosts? | ADR 0068, F-140, the lead's call: yes to one origin, in the agent's instructions and onboarding's proposal; no cross-host CORS in this milestone |
| Q311 Which browser is the box's, and where does it come from? | ADR 0068, F-121, the lead's call: Chromium. Debian's `chromium` in the base image; on `host`, `OSTRA_RUNNER_BROWSER`, else the machine's Chrome, Chromium or Edge, else Chrome for Testing's headless shell downloaded at a pinned version with its SHA-256 checked, which `OSTRA_RUNNER_BROWSER_DOWNLOAD=false` turns off. No new allowed difference: each attachment names its browser |
| Q312 What is a recording? | ADR 0068, F-121, the lead's call: a frame reel (JPEG frames, their times and the steps) the panel plays, at most 30 s. No video encoder in the box |
| Q313 Are listening ports detected? | ADR 0068, F-140, the lead's call: later. Previews reach declared and announced ports only, the same on every executor, since a macOS `host` runner can't scan per task |
| Q314 Does each viewer get their own page in the browser view, and who may give input? | ADR 0068, F-141, the lead's call: one page per preview, shared by everyone watching it; any member who can open the project may give input |
| Q315 What's the library's scope? | ADR 0069, F-145, the lead's call: an organization library attached to profiles, with "every profile". Projects pick profiles, as now, and nothing attaches to a single task |
| Q316 May the server call git hosts, registries and skills.sh? | ADR 0069, ADR 0021 amended, F-145, F-146, the lead's call: installs, update checks and the test call are calls the organization sets up. The marketplace search is off by default, an organization admin's switch, and `OSTRA_MARKETPLACE_SEARCH=false` disables it on the install |
| Q317 What does the marketplace search skills with? | ADR 0069, F-146, the lead's call: skills.sh's CLI search endpoint (`OSTRA_SKILLS_SEARCH_URL`), through core, documented as undocumented. Installing by reference never depends on it. Not the OIDC API, which needs Vercel |
| Q318 The `skills` CLI, or ostra's own code? | ADR 0069, F-145, the lead's call: ostra's own code for the fetch, the discovery and the CLI's documented hash. No CLI, no telemetry, no skills.sh download path |
| Q319 Does the library show third-party audits? | ADR 0069, F-146, the lead's call: not in this milestone. It shows the source, the commit, the hash, the files and who installed it |
| Q320 stdio MCP servers that need a secret? | ADR 0069, F-145, the lead's call: later, in a container of their own, with their own ADR. The library installs remote servers only; a packages-only registry entry is listed as not installable yet |
| Q321 OAuth MCP servers? | ADR 0069, F-145, the lead's call: later, with their own ADR (a broker in core, and whose grant). A server that asks for sign-in is marked and can't be attached, and proxied servers get `oauth: false` |
| Q322 Who installs, and what may an allowlist name? | ADR 0069, F-145, the lead's call: organization admins install, members suggest. The allowlist names GitHub owners and repos, well-known hosts, and registries with an optional namespace, matched by source and never by name |
| Q323 How do updates work? | ADR 0069, F-145, the lead's call: a daily check and an on-demand one; an update shows its diff and waits for an admin's accept or dismiss; a running task gets the accepted pin at its next session |
| Q324 Which MCP registries? | ADR 0069, F-145, the lead's call: GitHub's curated registry on every organization's list, plus any registry URL an admin names. The official registry, which asks hosts not to call it, isn't listed by default |

#### Settled while building milestone 8 (2026-11-21)

| Question | Settled in |
|---|---|
| Q325 How does ostra tell the panel's site from the preview domain's, without the public suffix list? | ADR 0068 ("Decided by the lead"), F-144, the lead on the builder's recommendation: by the browser's own `Sec-Fetch-Site` and `Sec-Fetch-Dest` at each handshake. `None; Partitioned` for a frame on another site, `Lax` in a tab or on the panel's site, and a browser's `cross-site` is never read as the panel's site. Ticket 25's rule (`previewSiteLayout`) is the fallback for a browser that sends neither. No dependency |
| Q326 How tall is the browser view's tablet preset? | ADR 0068 ("Decided by the lead"), F-141, the lead's call: as tall as the preset, 834×1112. A browser view's page is capped by its pixels, at most 1440×900's in all and 1920 a side, so every preset fits, and the screencast sends each page at its own size |

#### Settled for milestone 9's spec (2026-11-21)

The maintainer called attachments a top priority on 2026-11-21 ("LOL no attachements?!?!?!?!"; "the full ticket shouldd be used as context"). Writing `specs/m9-attachments/spec.md` met these questions, from `research/attachments-for-agents.md`. They were settled two ways:
- **Q327 to Q331** are the lead's proposal, which the maintainer accepted on 2026-11-21.
- **Q332 to Q341** are the lead's call on the research, recorded on the maintainer's behalf.

Ticket 19 of that spec asks the maintainer to look at the lead's calls; any the maintainer disagrees with moves back to the open list. The spec's section 12 restates them all.

| Question | Settled in |
|---|---|
| Q327 Where can a member attach files, and how? | ADR 0070, F-148, the lead's proposal, accepted: in the new-task box and in every message after it (a message, a reply, an interrupt, a reopen), by paste, drag and drop or a paperclip, any file type, each shown as a thumbnail or a chip and removable before sending; files with no words make a message |
| Q328 What does the agent get of a file? | ADR 0070, F-148, F-150, the lead's proposal, accepted: every file in the task's workspace, outside the repos, with its path in the prompt; an image also as an image when the agent and the model take images, with a warning in the box when they don't; a document ostra can read with its text beside it |
| Q329 What does a task started from a ticket get? | ADR 0070, F-149, the lead's proposal, accepted: the full ticket (description, comments, every file inline or attached), fetched through the tracker adapter as a declared capability, Linear now and Jira later, extending F-064 |
| Q330 Where are files kept, and who sees them? | ADR 0070, F-148, the lead's proposal, accepted: ostra's blobs, kept with the task, shown in the thread, downloadable by anyone who can see the task, with fixed content types, `nosniff` and a sandbox, as milestone 8's attachments; untrusted data, never run, never put into a command |
| Q331 What are the limits? | ADR 0070, F-148, F-149, the lead's proposal, accepted: 10 files a message, 10 MiB each and 25 MiB in all; a ticket's 20 files, 10 MiB each and 50 MiB in all; settings with those defaults; too big or too many left out with a note in the thread, never a failure |
| Q332 How do images reach OpenCode? | ADR 0070, F-148, the lead's call: ACP `image` blocks with base64 data in `session/prompt` and `_session/steering`, behind the agent capability `promptImages` and the agent's own `promptCapabilities.image`, with the model's input modalities written into OpenCode's catalog file and config (without them OpenCode turns every image into an error line). No `resource_link`: OpenCode reads a linked file itself past its permission check and drops types it can't name. The fallback is the file and the agent's read tool |
| Q333 Where do files go in the box? | ADR 0070, F-148, F-149, the lead's call: under the workspace's root, outside every repo: `.ostra/attachments/<n>/` for a message's (`<n>` the message's number in the task's log), `.ostra/ticket/` for the ticket's, a document's text beside it as `.md`; written again on every fresh box; the runner names the absolute paths in the protocol's fixed words. F-064's folder in the session's folder stays only for tasks started before |
| Q334 Where, and with what, is a document's text read? | ADR 0070, F-150, the lead's call: in core, when the file comes in (before an upload answers; in the job that fetches a ticket's file), in a worker pool with time, memory and size limits; `.docx`, `.xlsx` and `.pptx` by ostra's own reader on `fflate` 0.8.3 and `@xmldom/xmldom` 0.9.12, `.pdf` by `unpdf` 2.2.1, all MIT with no dependencies; no OCR; `OSTRA_FILE_TEXT_EXTRACTION` turns it off. `mammoth` was set aside: its `jszip` fails the images' notices check |
| Q335 How does ostra know a model sees images? | ADR 0070, ADR 0033 amended, F-148, the lead's call: models.dev's `modalities.input`, kept on each model by the catalog sync, and an organization admin's "Reads images" per model, which wins; unknown counts as no |
| Q336 Does a running task get a ticket's new comments and files? | ADR 0070, F-149, the lead's call: not by themselves (only a project's members steer, ADR 0057); a reopen of a ticket task reads the ticket again and passes on what changed; "Send ticket updates" does so on a member's press; a failed file has Retry; a Linear follow-up brings its own files |
| Q337 Are a ticket's links fetched? | ADR 0070, F-149, the lead's call: no; a link attachment (a pull request, Figma, Sentry) goes to the agent as its title and URL |
| Q338 How do uploads work? | ADR 0070, ADR 0043 amended, F-148, the lead's call: one file a request, as `FormData`, through the web app to core with a one-minute token for that organization, project, member, size and digest; bound to a message at send; deleted after 24 hours unsent |
| Q339 Which images go to a model as images? | ADR 0070, F-148, the lead's call: PNG, JPEG, GIF and WebP, told by their bytes, at most 10 of 10 MiB in one prompt; HEIC, AVIF, BMP and SVG are files, and an SVG is never drawn as an image |
| Q340 Which protocol minor carries files? | ADR 0070, F-148, the lead's call: minor 8; a task or a message with files goes only to a minor-8 runner, and the box says when the task's runner needs upgrading |
| Q341 What of video and audio? | ADR 0070, F-148, the lead's call: files only, within the limits; no frames and no transcripts |

#### Settled on the v1 audit's questions (2026-11-22)

| Question | Settled in |
|---|---|
| Q343 Does a stopped `docker` box stay on its host, and resume in place? | ADR 0039 (amended, "Removed at its stop, not kept"), F-096/c9, F-079/c2, the maintainer's word: "Remove at idle". A `docker` box is removed at its idle stop, as a `kubernetes` pod is, and core records either released (`session_ended`) as its session ends; a reopen restores from the hidden ref and the session archive on a fresh box, and never plans `resumed` on one. Stopped `docker` boxes are no longer kept until the host needs the disk. The kept `host` worktree is Q346 |
| Q344 With webhooks off, which GitHub changes must the reconcile bring? | F-044, ADR 0011 amended, the maintainer's answer ("Add them to reconcile"): all of them. `github.reconcile-prs` also reads each open task PR's comments, reviews and line comments since a cursor kept on its task repo (the code host capability `reconcileReads`), and each repo's open PRs for a task PR closed in the last 30 days that was reopened. What it finds lands as its webhook's would, once, keyed by GitHub's comment or review ID (F-046) |
| Q345 What does adding a repo do to a saved environment? | F-112/c1, `brand/app-targets/m10-gaps/` (choice 15, `environment-repo-draft.md`), the maintainer's word ("yes to all", 2026-11-22): option (b). The saved environment keeps running as it is, and the new repo's draft is held for review on the Environment page's Setup tab: what detection found in the repo, the diff Apply makes, and Apply, Edit first and Dismiss. A setup an admin reviewed never changes without review. Built 2026-11-23: the `EnvironmentRepoDraft` row and `environments.repoDrafts`, `applyRepoDraft`, `dismissRepoDraft` (F-112 is done) |
| Q346 Is a `host` worktree kept between sessions an allowed difference? | ADR 0029 (amended, the fifth allowed difference), ADR 0039, F-096/c9, the maintainer's word ("yes to all", 2026-11-22): option (a). A `host` worktree stays, stopped, at its idle stop until its release, and a reopen on the runner that kept it resumes the agent's session in place, with its ignored files and no setup run again, for fast reopens on personal runners. `docker` and `kubernetes` restore from the archive on a fresh box since Q343, as `host` does for a reopen anywhere else. The docs' Executors page lists it |
| Q348 How does connecting a site again resume its paused boards? | ADR 0071, F-152/c5, the lead's call (milestone 11's spec, section 12): the paused boards of a revoked connection of the same kind and site, with their tickets, move to the new connection in the transaction that makes it active; the old row keeps its history with `resumedIntoId`. Reviving the old row can't work for Linear, whose new app's webhook URL names the new row |
| Q349 Where does "one connection per site" hold? | ADR 0071, F-152/c2, the lead's call: per organization, among connections not revoked, enforced in Postgres by a partial unique index on the workspace or cloud ID; not install-wide, since organizations are kept apart (ADR 0053) |
| Q350 May milestone 11's migration drop the one-Linear index and the old board key? | ADR 0071, F-152/c6, the lead's call: yes, in the same migration that adds their replacements. They're constraints, not data, and an older replica still reads every row, so "add first; drop later" (`AGENTS.md`) is kept; `linearSkippedAt` stays one more release |
| Q351 What does a delivery to a disconnected connection get? | ADR 0071, the lead's call: `410 Gone`, stored nowhere, so Jira stops retrying it; the disconnect dialog tells the admin to delete the webhook in Jira, which ostra can't |
| Q352 How does a Jira move find its way when no one transition reaches the target? | F-008/c5, milestone 11's spec (section 5.2), the lead's call: the shortest route of at most three transitions *(working value)*, a global transition counting as one; more, or none, leaves the ticket where it is and ostra's comment says so |

#### Settled while building milestone 11 (2026-11-23)

| Question | Settled in |
|---|---|
| Q353 May the Jira adapter use a markdown parser for ADF? | Option (a), as shipped: `packages/adapters/adapter-jira/src/adf.ts` converts both ways by hand, ADF to markdown and markdown to ADF, with no dependency, and its round-trip test covers the subset ostra and agents write (F-008/c6, `adf.test.ts`); milestone 11's spec, section 11, says why (Atlassian ships no converter, and ostra adds no library for it), and ticket 03 records it. Option (b), the three `mdast`/`micromark` packages already in the lockfile through `apps/docs`, stays a later change only if real tickets show the hand-written parse misreading agents' markdown, and that needs the maintainer's yes (ticket 03). Nothing waits on it |

## Open

### Raised by milestone 13, GitHub Issues (2026-12-09)

GitHub Issues (F-154) joined v1 on 2026-12-09 as milestone 13, through the organization's own GitHub App (ADR 0076, `specs/m13-trackers-github-issues/`, `research/github-issues.md`). Each has the lead's default, which the spec builds; none blocks a v1 row.

**Q367 👤 Should the App's manifest ask for organization Projects write on every fresh install?** (F-154/c11; ADR 0076, section 3; research §11). Moving a GitHub Project's Status needs the App's organization permission `organization_projects: write`, which reaches every project of the organization, not only the boards' repos. *Options:* (a) leave it out of the manifest, and ask for it by the same walk as Issues access when a project admin first picks a Project for a board; (b) put it in the manifest, so every fresh install grants it; (c) ask only for read, and show the Project's Status without moving it. *Recommendation:* (a): a fresh install grants only what every GitHub board uses, and the wider organization permission is granted when someone opts in.

**Q368 👤 When should GitHub's issue statuses replace step labels?** (F-154; ADR 0076, section 3; research §6). Issue statuses (Backlog, Todo, In progress, In review, Done, Not planned, Duplicate) and repository boards are a public preview since 2026-11-23, "subject to change". *Options:* (a) step labels now, and issue statuses as a board's choice once they're generally available on github.com; (b) issue statuses now, behind a board setting; (c) step labels only. *Recommendation:* (a). Until then ostra neither reads nor writes them: a status set on GitHub reaches ostra through the open or closed state it changes.

**Q369 👤 What does a GitHub board pass on of a private repo's files if the spike finds no supported fetch?** (F-149, F-154; ADR 0070, ADR 0076, section 6; research §12; milestone 13's tickets 06 and 13). GitHub documents no API to download `github.com/user-attachments` files, and a private repo's need a signed-in session; `body_html` carries signed image URLs valid for minutes. *Options:* (a) `ticketFiles: "none"`, with each file named in the prompt as a link the agent can't open; (b) the images of `body_html`, fetched at once while their links are valid, as `"images"`; (c) ask the member who starts the task to attach the files. *Recommendation:* (a) until ticket 06's spike answers on the test organization, then (b) if the spike shows it works on github.com and GHES, with its limits recorded.

**Q370 👤 Should ostra mention members on GitHub by their linked login?** (F-154, F-031; ADR 0076, section 6; research §10). The tracker contract mentions a person by looking them up by email, which GitHub can't answer, so the adapter declares `mentions: false`. *Options:* (a) no mentions on GitHub boards in v1; (b) a contract change: a capability that mentions a member by the GitHub login their verified link (F-119) holds. *Recommendation:* (a), with (b) after v1 if members ask for it.

**Q371 👤 Should `@ostra` in an issue's comment start or steer a task?** (F-154, F-053, F-012; ADR 0076, section 5). `@ostra` on a PR is the code host's (F-053); nothing in an issue starts a task in this milestone. *Options:* (a) not in this milestone; (b) a linked member's `@ostra` in an issue starts a task, as Linear's agent mode does, and an outside author's starts an outside task; (c) `@ostra` in an issue sends the comment to the issue's running task. *Recommendation:* (a): a third trigger on public repos needs its own rules for outside authors, and the Inbox, bulk start and automations cover the milestone. After v1, (b) as F-053's twin on issues.

**Q372 👤 Should a GitHub Issues connection work read-only, with Issues read alone?** (F-154/c2; ADR 0076, section 1). Every existing install already grants `issues: read`. *Options:* (a) no: the connection waits as "Needs Issues access" until the installation grants write; (b) a read-only mode: the Inbox and starting tasks work, nothing is written back, and Done is left to the PR's closing keyword. *Recommendation:* (a): a half-working connection surprises people, ticket sync and refine need write, and granting it is one walk.

**Q373 👤 Should ostra ask GitHub whether an author belongs to the organization, instead of trusting `author_association`?** (F-154/c8; ADR 0076, section 5; research §10). An organization member whose membership is private may show as `NONE`, so on a public repo they count as an outside author unless their GitHub account is linked to a member (F-119). *Options:* (a) linked members and `OWNER`, `MEMBER` or `COLLABORATOR`, and nobody outside on private or internal repos; (b) also check membership through the API, which needs the App's organization Members permission and a call per unknown author. *Recommendation:* (a): it errs toward outside, which only means an automation leaves the issue for a member to start, and linking a GitHub account fixes it for that member.

### Raised by bringing Claude Code back (2026-12-09)

Claude Code (F-018) came back into v1 on 2026-12-09, with a member's own Claude subscription as a second way to pay for it (ADR 0062, "A member's own Claude subscription"). Milestone 12's spec settles these; each has the lead's default, and none blocks a v1 row.

**Q365 👤 How does spend show for turns a member's Claude subscription pays for?** (F-018, F-037, F-084, F-108; ADR 0062). A subscription turn costs the organization nothing, and a plan has usage windows, not prices. *Options:* show tokens with no cost and keep the turns outside budgets; price them as if a key had paid, at the model's list price; or leave them out of spend altogether. *Recommendation:* tokens shown, no cost, outside budgets. The key proxy still records every turn's tokens, Insights counts ostra's own use of subscriptions as turns and tokens, and only the member sees their plan's windows. ADR 0062 records this default.

**Q366 👤 What pays for a subscription profile's task when no member's subscription can?** (F-018, ADR 0062). A subscription profile's task is paid by the member who started it, for its whole life. A task no member started (an intake rule, a schedule, an outside task) has no such member, and a member may disconnect their subscription, or leave, while their task lives. *Options:* refuse such a task and let automations pick only key-paid profiles; pay it with the subscription of the member who made the automation; or fall back to a key. *Recommendation:* a task no member started can't use a subscription profile, and the automation's profile picker says why; a task whose member's subscription is gone waits with a needs-you item for that member, and can be reopened on a key-paid profile. It never moves to another member's subscription or to a key on its own.

### Post-v1 specs (2026-11-23)

Four post-v1 specs were written on 2026-11-23 and none of their features is built. Each question below is the maintainer's; the spec records a default, so nothing waits on it for a first build unless the question says so.

**Q355 👤 Are Trello's design targets drawn and approved before ticket 07?** (F-153, `specs/post-v1-trello/` section 13, ADR 0072). The spec's screens reuse the m11 targets' shell but need a `brand/app-targets/post-v1-trello/` set: the picker with Trello enabled and only Notion "Coming soon", Trello's two connect steps and consent hand-off, a connection's settings, a board's attach with its prefix and list mapping, and the task's "On Trello" rows and chip. Ticket 07 may not start before they are approved, and the design pass is the orchestrator's, scheduled before it. *Nothing else in the spec waits.*

**Q356 👤 Keep the first card member as the one assignee, or model several?** (F-153, `specs/post-v1-trello/` section 11, open question 2). A Trello card has several members and ostra models one assignee. *Options:* keep the first member as the assignee, as the research recommends; or add an `assignees` list to `Ticket`, the cache and the tracker interface, a new contract and a new column. *Recommendation:* keep the first member.

**Q357 👤 Do a card's description images become ticket files?** (F-153, `specs/post-v1-trello/` section 11, open question 3). Only uploaded attachments are files today, and a Markdown link to another site is never fetched. Once the live run says whether an inline image is an attachment URL: *options:* fetch it too, or keep only uploaded attachments. *Recommendation:* the spec keeps only uploads until the run answers.

**Q358 👤 How is `kubernetes`'s direct public egress closed, if at all?** (F-052, `specs/post-v1-network-rules/` section 8, ADR 0073). The egress proxy filters clients that honour it, but the pod shares one network namespace and keeps direct egress. *Options:* Cilium `toFQDNs`, which makes a CNI a cluster requirement; a per-box NetworkPolicy, which needs a right the chart deliberately withholds from the runner (ADR 0060), can't name a host without resolving it at box start, and must also carry the sidecar's destinations; or leave the difference recorded. *Recommendation:* keep the proxy, and decide the CNI question before any "strict mode" is promised.

**Q359 👤 Is `@anthropic-ai/sandbox-runtime` wanted for `host`, as a new runtime dependency?** (F-052, `specs/post-v1-network-rules/` section 8, ADR 0073). An OS-level jail is the only mechanism that would enclose a `host` process that ignores the proxy; it is Apache-2.0 and TypeScript, and also an 0.0.x research preview with an alpha Windows story, a new install story and per-task `srt` processes. *Recommendation:* not for this feature; ask before adding the dependency, as `AGENTS.md` requires.

**Q360 👤 Does Organization › Slack need a drawn target of its own?** (F-057, `specs/post-v1-slack/` section 9, open question 1; ADR 0074). The page follows `brand/app-targets/m3/email-settings.md` and the notifications grid follows `notification-settings.md`, with Slack's manifest, states and fourth column. Ticket 07 builds it either way; the question is whether the maintainer wants a picture before that.

**Q361 👤 Will ostra ever ship one public Slack app for every install?** (F-057, `specs/post-v1-slack/` section 9, open question 2; ADR 0074). The recorded default is each install makes its own app, from the manifest ostra shows, so its client secret never leaves the install. A public app would be one distributor-held client secret and a hosted-service dependency. *Recommendation:* keep per-install apps.

**Q362 👤 Is the maintainer eligible for Azure Artifact Signing, as an individual or an organization?** (F-085, `specs/post-v1-signed-runner/` section 5, ADR 0075). Public Trust limits individuals to the USA and Canada, and organizations to a named country list; identity validation is a person's step in the portal. *If not eligible:* an OV certificate from a CA such as DigiCert or Sectigo, with its key in the CA's cloud HSM, replaces the signing step and its secrets, and nothing else. Only the first signed release waits.

**Q363 👤 Is a Windows-on-ARM machine available to prove a Windows arm64 binary?** (F-085, `specs/post-v1-signed-runner/` section 1, ADR 0075). Bun builds the target, but no machine in the matrix runs it, and the plan ships `windows-x64` only. *Options:* ship arm64 once a machine runs it, or leave it out until one exists. *Recommendation:* x64 only until then.

**Q364 👤 May an environment ever open a range inside the egress baseline?** (F-052, `specs/post-v1-network-rules/` section 8, open question 3; ADR 0073). Today only the runner administrator's `OSTRA_EGRESS_ALLOW` widens the baseline, and an environment can only narrow it. A team with a private model server per project might want the environment to name it. *Recommendation:* no, permanently; a second widening setting is privilege-laden and is not built.

### Raised by milestone 11 (2026-11-23)

**Q354 👤 How do an organization's admins hear that a tracker connection's token is near its date, or failed?** (F-008/c8, F-152, milestone 11's ticket 07; found building it, 2026-11-23). The spec (section 4, "The token's date") and the approved targets (`brand/app-targets/m11-trackers/trackers.md`) say a Jira token 14 days from its date, and a failed connection, open "a needs-you item for the organization's admins, as Linear's failed token does today". No such item exists: a needs-you item belongs to a task (`NeedsYouItem.taskId` is required), and Linear's refused refresh only fails its connection and audits it. Ticket 07 records the warning once per connection and date (`tracker.token-expiring`, by the system, with the connection's change notice) and fails the connection on the day or on a 401 (`tracker.failed`); the Trackers page and Home (tickets 14 and 16) read the connection's own state. What's missing is the admins' notice, in the panel's list and by mail. *Options:* (a) a tracker notice kind beside the runner notices (F-091): `tracker_token_expiring` and `tracker_failed` in `NotificationKind` (an additive migration), sent to each admin once per connection and date, as `runner_joined` is, from core's expiry job and `failConnection`'s callers; (b) the Trackers page's and Home's rows only, with no notification; (c) a needs-you item without a task, which every reader of needs-you items would have to learn. *Recommendation:* (a): it's the pattern milestone 5 built for this audience, it leaves the per-task item alone, and its once-per-key delivery is exactly "once per connection and date". *2026-11-23, as built (milestone 11's tickets 07, 14 and 16): the audit and the connection's state are in — `tracker.token-expiring` once per connection and date with the connection's change notice, the failure on the day or on a 401 (`tracker.failed`), and the Trackers page and Home reading the connection's state — but no notice kind was added (`notificationKinds` and `teamNotificationKinds` in `packages/adapter-sdk/src/notification/base.ts` have none), so option (a) is not built and this still waits for your word.*

### Raised by milestone 10 (2026-11-23)

**Q347 👤 Does a turn's footer count its subagents' tokens apart?** (F-151/c3, F-138, F-084, milestone 10's tickets 04 and 16; found by ticket 04's review, 2026-11-23). The approved targets draw `subagents 31.4k tokens` as the opened run's fifth footer fact (`brand/app-targets/m10-thread/parts.md` part 6, `states-steps.md` cell 5), and the spec's section 5.4 names its key. Nothing counts that number. No usage per subagent crosses ACP. The key proxy meters every call, but can't tell whose call it is. A turn's tokens already include its subagents' (`research/opencode-subagents.md`, findings 5 and 6, and section 4's item 4). *Options:* (a) leave the fact out: the footer's tokens are the turn's, subagents' included, and the subagents window shows no tokens, as today. (b) The runner tells a subagent's calls apart: every one opens with OpenCode's `You are a subagent spawned by another session.`, so the key proxy could match it in memory, without logging it, and report each subagent's tokens. That needs a protocol minor, an ADR and a contract test against the pinned OpenCode. *Recommendation:* (a) for milestone 10, since (b) rests on an inferred detail of OpenCode's prompt that an upgrade can change, and nothing at launch needs the split. Then (b) after v1, with its ADR. Until this is settled, ticket 16 builds the footer without the fact, and `en.json` has no key for it.

### Raised by milestone 5 (2026-11-20)

**Q293 👤 Is one agent user per `host` pool machine enough?** (F-015, ADR 0029 as amended, milestone 5's ticket 10). A `host` pool runs every task's processes as `OSTRA_HOST_POOL_AGENT_USER`, and hands each task's folder to that user's group, so two tasks running at once on one machine run as the same user, and one's agent can read the other's worktree while both run. The runner's key, its temp folder and anything it never handed over stay out of reach. Ticket 10's live check says "can't read another task's worktree", which holds only for a worktree the runner kept or removed. *Options:* keep one user and say so on the runner page; or a list of agent users, one per slot, so a running task has its own; or one slot per `host` pool runner. *Recommendation:* one user per slot (`OSTRA_HOST_POOL_AGENT_USER` taking a comma-separated list, the slots capped at its length), since a `host` pool is for machines that can't run containers and its tasks are the same organization's; until then the runner page says the pool's tasks share one user.

**Q294 👤 What does the npm CLI carry for the `host` executor?** (F-013, F-014, ADR 0046, milestone 5's tickets 19 and 37; found by the demo, 2026-11-20). The packed CLI (`pnpm --filter @ostra/runner pack:cli`) is one bundled file with no dependencies, so npm installs it from its tarball alone. Two things the `host` executor needs aren't in it: OpenCode, which the runner finds as the `@opencode/cli` package beside its own code, so a task fails to start until a person also installs `@opencode/cli@2.3.2`; and `koffi`'s native module, so on Windows the runner falls back from the job object to the process-tree sweep ("koffi didn't load") and a personal runner from npm says "contained by a process tree" where one run from source says "contained by a job object". Pool runners on `docker` and `kubernetes` are unaffected: the agent and the init are in the base image. The demo installed `@opencode/cli@2.3.2` beside the tarball. *Options:* make both real dependencies of the published package (exact versions, `koffi` left out of the bundle), so `npm i -g` brings them; or keep the tarball dependency-free and have `ostra runner --executor host` install OpenCode into its data folder on first start, checked against `pinnedChecksums`, with `koffi` likewise; or document the extra install. *Recommendation:* dependencies of the published package, since npm already checks their integrity and the pin already installs with `--ignore-scripts`; the pack test then installs from a local mirror instead of from nothing.

### Raised by milestone 1 (2026-11-19)

Found while building and demonstrating milestone 1 (`specs/m1-first-pr/`: the tickets' closing notes, `demo.md`). Each names the ledger row it blocks, and that row's note names the question back. Q129 to Q133 and Q136 were settled on 2026-11-19 (above). Q134 is research and stays.

**Q134 🔬 OpenCode writes tool outputs to the machine's temp folder** (F-019, F-079, ticket 19, `demo.md`). OpenCode keeps large tool outputs in `%TEMP%\opencode\tool-outputs\<taskId>\…`, although the launch sets `TEMP` and `TMP` to the task's folder, so on `host` they outlive the task and sit outside its workspace, where an agent's reach should end (`AGENTS.md`). Find out whether OpenCode has a setting for that folder (its data and state folders, or an environment variable it reads) and test it. *Recommendation:* until then, the runner deletes `…\opencode\tool-outputs\<taskId>` when the task's workspace is released, and records the path in the executor's cleanup list. Whether the same happens on Linux and macOS is part of the finding, for `research/`.

**Q249 👤 Do tasks run an environment's draft before an admin saves it?** (F-112, F-050, F-076, ADR 0038; found by the milestone 1 proof challenge, 2026-11-19). Creating a project drafts its environment from the repo's files (F-112), and dispatch puts that environment's setup script into the task spec whatever its status (`apps/core/src/dispatch/task-spec.ts`), so a task runs the draft before anyone reviews it. The draft can hold lines the repo chose: `devcontainer.json`'s `postCreateCommand` is copied verbatim. F-112 says an admin reviews the draft before it's *saved*, not before it *runs*, and setup's checklist ticks "Create a project" without a save. *Recommendation:* keep running the draft. It adds no reach: the setup script runs in the task's box with the same rights as the agent, which runs the repo's code anyway, and a draft holds no secrets, since secrets come only from rows an admin saves. On `host` the box isn't isolated either way (ADR 0029). Say so in F-112's row and on the Environment page ("Tasks use this draft until you save it"), so the admin knows the setup lines already run.

**Q268 👤 Does a warm idle box keep a personal runner's only slot?** (F-096, F-067, ADR 0039, ADR 0059; found by milestone 1's final demo, 2026-11-19). Since milestone 2 a session stays idle after its turn, and its box keeps the task's lease, for `OSTRA_BOX_IDLE_MINUTES` (15), so the next turn starts at once. A personal runner reports 1 slot by default (`OSTRA_RUNNER_CAPACITY`; ADR 0059's 2 isn't built), so after a PR the member's next task waits 15 minutes as "personal runner unavailable", where milestone 1 started it at once. The demo started its second task at 05:41:31 UTC and the runner took it at 05:56:31, the moment the first box's timer ended it. Milestone 5's spec counts an idle box as holding a slot. *Options:* a dispatch to a full runner stops its oldest idle box first (its work is already saved after the turn, and a reopen restores it), or personal runners get ADR 0059's 2 slots now, or the wait stays and the panel says why. *Recommendation:* the first, for every runner: an idle box gives way to a queued task, since it is only a speed-up for the next turn. Until it's settled, milestone 1's demo starts the stack with `OSTRA_BOX_IDLE_MINUTES=1` and waits for each box to stop.

**Q269 👤 Should ostra correct its GitHub App's clock skew?** (F-078, F-001, the GitHub adapter; found by milestone 1's final demo, 2026-11-19, `specs/m1-first-pr/demo.md`). An App signs in with a JWT that expires 10 minutes after the server's clock says it was made, so a server whose clock is more than about 9 minutes behind GitHub's gets 401 "Bad credentials" on every App call and every installation token: connecting the App, opening PRs, the git proxy's tokens. octokit corrects the skew by itself only when GitHub names the claim (`'Expiration time' claim ('exp')`, `'Issued at' claim ('iat')`), and on 2026-11-19 GitHub answered "Bad credentials" to a JWT an hour stale. Installation tokens' `expires_at` is GitHub's time too, read against the server's clock in the adapter's token cache. *Options:* leave it to NTP and say so in the self-hosting docs; or, on an App call's 401, read the answer's `Date` header and, when it is more than a minute from the server's clock, retry once with octokit's `timeDifference` and use the same offset for token expiry, and log `github.clock-skew` with the offset; and either way name the clock in the panel's error when the skew is over 5 minutes. *Recommendation:* name it in the panel and the logs (an admin seeing "Bad credentials" looks at the key, not the clock), and correct it too, since the `Date` header is in every answer and the retry is one call. *Note 2026-11-19: the runner's half of the clock problem is settled (ADR 0034, "Auth"; F-013). A token core refuses because the clocks disagree now says so, with core's time; core logs `runner.token-refused` with the skew; and the runner names the offset ("this machine's clock is 3600 s behind the server's") and keeps asking with its backoff, where it used to exit as revoked. The runner doesn't correct its clock from core's answer, because the time in a refusal is unauthenticated (the ADR says why). The runner's refusal and this JWT were both an hour out on the same day, which fits a server process still on the time from before the machine's clock was corrected. What stays open here is GitHub's side: whether to correct from the `Date` header, and the panel's words.*
