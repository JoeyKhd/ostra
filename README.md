<p align="center">
  <img src="context/brand/files/readme/banner.png" alt="ostra: self-hosted cloud agents for your team" width="100%">
</p>

<p align="center">
  <a href="#what-ostra-is">What it is</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#a-look-at-the-panel">The panel</a> ·
  <a href="#status">Status</a> ·
  <a href="#the-plan-lives-here">The plan</a>
</p>

> **ostra is being built in the open.** The plan was signed off on 2026-11-17 and reworked on 2026-11-18. The ten short experiments that tested its riskiest assumptions are done, and milestones 1 to 11 plus milestones 13, 14 (GitHub Issues, complete), 15 (talking to ostra in Slack), 16 (team-shared MCP connectors gallery with OAuth, Notion and Google Docs) and 17 (Google Meet meeting notes) are built: a prompt, a ticket or a Slack mention already becomes a pull request through a runner, from a compact thread, on Linear, Jira Cloud or GitHub Issues (with GitHub issue statuses, priority and issue fields, ticket types, board filters, `/ostra` commands, assignees and GitHub Project fields), right inside your team's Slack over Socket Mode, with team- or client-scoped MCP connectors, linked Notion & Google Docs staged in `.ostra/docs/`, and project-scoped Google Meet notes & transcripts staged in `.ostra/meetings/` and drafted into reviewable tickets. Before launch come one more milestone — Claude Code as a second agent (the twelfth) — and the launch gate, now under way: its security review is done, and one run of the full proof workflow, one live end-to-end demo, the package name and the maintainer's go remain. There's nothing to install yet. Star or watch the repo to follow along.

## What ostra is

ostra is a source-available, self-hosted control panel that turns the coding agents your team already uses into **cloud agents**. The code is public, and you can self-host it for your own team ([License](#license)).

A ticket from your tracker, or a plain prompt, becomes a **task**. An agent works on it on its own branch, in an isolated box prepared from your project's environment. Your team can watch it live, steer it, approve risky steps, and reopen it months later. It ships a GitHub pull request for each repo it changes.

- **Your agents.** Any coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com): OpenCode today, and Claude Code before v1, paid by a model provider's key or by each member's own Claude subscription. More agents come later through the same interface.
- **Your machines.** Run runners wherever you like: your servers, your Kubernetes cluster, a laptop. They connect out to your ostra, and on Docker and Kubernetes each task gets its own isolated box.
- **Your models.** Any provider with an API base URL and a bearer token. Names, prices and logos come from [models.dev](https://models.dev).
- **Your tracker.** Linear, Jira Cloud and GitHub Issues, with one connection for each client's workspace, site or GitHub account, all on one Trackers page — including GitHub issue statuses, priority and issue fields, ticket types, assignees, board filters filled from GitHub search syntax, organization Project fields, and `/ostra` in issue and PR comments. The tracker stays the source of truth.
- **Your Slack.** Connect your team's own Slack workspace over Socket Mode with no public URL: mention `@ostra` in a bound project channel or DM ostra to start tasks, watch one live milestone-edited status card per task, reply in the thread to steer or reopen, answer needs-you approvals and questions with buttons or a modal, and opt into per-moment notification DMs.
- **Your docs, search and connectors.** Pick from a curated 26-connector MCP gallery with bundled local SVG logos (Notion, Google Docs, Exa and Tavily included), connect with one-click OAuth 2.1 or scoped API keys run by core so tokens never enter agent boxes, share every connection across all projects or one client's projects, and have linked Notion pages and multi-tab Google Docs automatically staged as untrusted data in `.ostra/docs/`.
- **Your shared memory.** Three-tier memory (`organization`, `project`, and `repo` with file paths) stored centrally in Postgres and shared across every session and runner, with a deterministic Scope Router that places facts where they belong, living repository architecture maps (`memory_read_repo_map` / `memory_save_repo_map`) saved once when an agent analyzes a repo so every later session starts oriented, stakeholder provenance and bi-temporal decision superseding, and task-aware hybrid retrieval at session start (`ADR 0082`).
- **Your meeting notes.** Link project-scoped Google Drive folders (resolving shortcuts), recurring Google Meet codes, or paste/pick notes with zero Pub/Sub: core reads Gemini two-tab notes (`Quick notes` + `Full notes`, `Decisions`, `Next steps` with `@Person` email chips) and snapshots Meet transcripts & participants before Google's 30-day API expiry, stages linked notes as untrusted data in `.ostra/meetings/` beside project-scoped MCP search tools, flags `Outside attendees` calls so unattended auto-drafting never runs on them, and lets a `refine` task turn action items into reviewable multi-tracker ticket drafts across Linear, Jira and GitHub Issues.

## How it works

```mermaid
flowchart LR
    T["Ticket<br/>or prompt"] --> K["Task"]
    K --> B["A box on a runner<br/>repos, deps, services,<br/>and a sidecar that holds the keys"]
    B --> A["Agent session"]
    A <-->|"steer · approve · answer"| P["Your team<br/>in the panel"]
    A --> C["Checks"]
    C --> R["Pull requests<br/>on GitHub"]
    R -->|"reopen any time"| K
```

1. **Organize by project.** An install runs one organization, your team, which holds its members, its model providers and its runner pools. Each project in it, a product or a client such as `calculator`, holds its repos, its tracker boards if it has any, and its **environment**: the computer every task starts from, with a setup script, services, and variables and secrets that each belong to one repo.
2. **Start tasks.** Start them by hand, from a prompt, from `@ostra` in a bound Slack channel or DM, from a synced Google Meet note (**Draft tickets**), or automatically from tickets that match an intake rule or a schedule. A task belongs to one project and can change several of its repos, with one pull request for each. Linked Notion pages and Google Docs are staged automatically in `.ostra/docs/`, and linked meeting notes land in `.ostra/meetings/` alongside project-scoped MCP search. It is a refine, code or review task — including meeting-sourced refine tasks that propose reviewable tickets across boards.
3. **Run anywhere.** A runner dials out to the server, so it works behind NAT. Servers and clusters join a runner pool with a join token, and a pool serves every project that's allowed to use it. A laptop joins as a personal runner that runs only its owner's tasks, and their AI reviews when no pool runner is free.
4. **Keep the keys out of reach.** On Docker and Kubernetes, each task gets its own **box**: the agent's container, a **sidecar** and the environment's services. The sidecar holds the task's credentials and proxies the agent's model calls, its git and your team's MCP connectors (refreshing OAuth tokens through core). The agent only ever sees a fake key, so no model key, GitHub token or connector refresh token enters its container. A runner on the `host` executor, such as a laptop, has no box. It runs the task in a worktree and is labelled "not isolated".
5. **Step in.** Anything that waits on a person shows as **needs you**: an approval, a question, a plan, a PR to review. Steer, approve or answer from the panel or right inside the task's Slack thread. One person drives a task at a time, and anyone can take over.
6. **Ship and come back.** Checks run before a PR opens. A task is long-lived: it can be reopened months later, with or without a ticket. A box stops when it's idle, so reopening a task starts a fresh box from its saved session and branches, and continues where it stopped.

The whole system on one page: [`context/architecture/system-overview.png`](context/architecture/system-overview.png).

### Run from a clone (Docker Compose / Dokploy)

The root [`docker-compose.yml`](docker-compose.yml) (with [`.env.example`](.env.example)) builds and starts the full stack in one command (`docker compose up -d --build`): Postgres, a loopback OCI snapshot registry, the box base image, the server (migrations + core on `:8787` + panel on `:3000`), and four `docker` pool runners (16 concurrent isolated boxes by default). Both `3000` and `8787` are exposed for direct Dokploy domain hookup (`server:3000` for your panel domain, `server:8787` for your core/webhooks domain and optional wildcard previews). Set `OSTRA_ADMIN_PASSWORD`, `OSTRA_PUBLIC_URL` and `OSTRA_CORE_PUBLIC_URL` in Dokploy's Environment tab (or `.env`) before your first public deploy.

## A look at the panel

These are rendered HTML design targets on the panel's own CSS, not screenshots of a shipped install.

<table>
  <tr>
    <td width="50%"><img src="context/brand/app-concepts/html/home-graphite.png" alt="Home: what needs you, projects, runner pools"><br><sub><b>Home.</b> What needs you, every project, and how busy the runners are.</sub></td>
    <td width="50%"><img src="context/brand/app-concepts/html/project-tasks-graphite.png" alt="A project's tasks grouped by state"><br><sub><b>A project's tasks,</b> grouped by state, with what each agent is doing now.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="context/brand/app-concepts/html/environment-graphite.png" alt="A project's environment"><br><sub><b>The environment:</b> repos, services, setup script, secrets per repo.</sub></td>
    <td width="50%"><img src="context/brand/app-concepts/html/runner-pools-graphite.png" alt="Runner pools"><br><sub><b>Runner pools:</b> your servers, your Kubernetes cluster and members' laptops.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="context/brand/app-targets/m14-github-issues-complete/inbox-github-complete.png" alt="Inbox with GitHub issues, types, priority, statuses, assignees and Project fields"><br><sub><b>The Inbox:</b> GitHub issues beside Linear tickets with types, priority, GitHub statuses, assignees and Project fields.</sub></td>
    <td width="50%"><img src="context/brand/app-targets/m14-github-issues-complete/board-github-statuses.png" alt="GitHub Issues board settings with statuses, filter, fields, Projects and people tabs"><br><sub><b>GitHub board settings:</b> GitHub issue statuses with step-label fallback, board filters, priority fields, Projects and `/ostra`.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="context/brand/app-targets/m15-slack/organization-slack.png" alt="Organization Slack settings with Socket Mode workspaces, health and test DM"><br><sub><b>Organization › Slack:</b> connect one or more Slack workspaces over Socket Mode with no public URL, verified read-back and test DMs.</sub></td>
    <td width="50%"><img src="context/brand/app-targets/m15-slack/task-from-slack.png" alt="A task started from a Slack channel thread with live steering and resolved needs-you cue"><br><sub><b>A task from Slack:</b> started from `#backend`, steered in-thread, with needs-you answered from Slack and a link back to the thread.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="context/brand/app-targets/m16-connectors-and-docs/library-connectors-gallery.png" alt="Organization Library Connectors gallery with 24 curated remote MCP servers and bundled local SVG marks"><br><sub><b>Organization › Library › Connectors:</b> 24 curated remote MCP servers with bundled local logos, one-click OAuth and team or client project scoping.</sub></td>
    <td width="50%"><img src="context/brand/app-targets/m16-connectors-and-docs/what-the-agent-got-linked-docs.png" alt="Task What the agent got showing pre-fetched Notion and multi-tab Google Docs staged in .ostra/docs/"><br><sub><b>Linked documents in a task:</b> Notion pages and multi-tab Google Docs staged in `.ostra/docs/` as untrusted data beside live project-scoped MCP tools.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="context/brand/app-targets/m17-google-meet-notes/project-meetings-list.png" alt="Project Meetings list showing synced Gemini notes, 30-day transcript snapshots, Outside attendees badges and linked ticket chips"><br><sub><b>Project › Meetings:</b> project-scoped Gemini meeting notes and 30-day transcript snapshots, kept separate from Memory, with `Outside attendees` badges and auto-linked tickets.</sub></td>
    <td width="50%"><img src="context/brand/app-targets/m17-google-meet-notes/meeting-refine-draft-review.png" alt="Meeting refine multi-ticket draft review with editable tickets across Linear, Jira and GitHub Issues"><br><sub><b>Meeting refine draft review:</b> review and edit multi-tracker tickets drafted from meeting action items, with pre-matched assignees and idempotent creation.</sub></td>
  </tr>
</table>

## Status

| Milestone | What it delivers | |
|---|---|---|
| 0 · Spikes | Ten short experiments that test the plan's riskiest assumptions | **done**: all ten have a finding, and the checks that need a Linux machine with Docker or a Mac are tracked in the build order |
| 1 · First PR, from a prompt | Install ostra, add a model provider and the GitHub App, create a project and type a prompt. OpenCode works in a box and opens a pull request | **in progress**: a prompt becomes a pull request through a runner on a developer's machine, and the Docker box still needs a Linux machine to test |
| 2 · Tickets in, nothing lost | A Linear ticket becomes a PR linked back on the ticket. Restarts, dropped runners and duplicate events lose nothing, and a task reopens on a fresh box a day later | **built**, and its demo passed live three times in a row against Linear and GitHub ([`demo.md`](context/specs/m2-tickets-in/demo.md)); part of its failure suite is still open ([ticket 38](context/specs/m2-tickets-in/issues/38-failure-suite.md)) |
| 3 · Step in and come back | Agent profiles, steering, approvals, plan first, comments on the diff, and boxes that start from a snapshot with their services | **in progress**: built, and its demo ran live on a developer's machine, the second time from a fresh clone, with 59 of its 60 checks passing; the one that failed found a bug, since fixed ([`demo.md`](context/specs/m3-step-in/demo.md)). The panel's browser tests, `@ostra` on a PR, mail through Resend, and snapshots and services on Docker are still to come |
| 4 · The organization | Several projects with their own access, two roles at each level, spend and budgets, and project memory. One organization serves several clients: each project uses only its client's model keys, and holds repos from its client's GitHub organization. Each agent profile sets how much its model reasons, from that model's own levels, and a task's driver can change it for the next turn | **in progress**: built, and its scripted demo ran live on a developer's machine against Linear and GitHub, the last time from a fresh clone with all 161 of its checks passing ([`demo.md`](context/specs/m4-the-organization/demo.md)). Accounts and invitations, roles, project access, organization isolation, the audit log, search, costs and budgets, Insights, memory notes and memory for agents, email notifications, tasks across several repos and reasoning effort are done. The manual run with real mail, branch protection on the review check, and a second client's own key and GitHub organization wait on the maintainer's tickets 42 and 55; "Remember this" on an AI finding and Spend by key are still open |
| 5 · The fleet | Runner pools on Docker hosts and Kubernetes, plus laptops, joined with a token, and a load test built for 1,000 tasks at once | **in progress**: built, and its demo passed all 69 checks on a developer's Windows machine (a re-run from a fresh clone passed 67, its two misses in the demo's own checks, since fixed), with pool runners joining by token and approval, the queue, drain and resume, the HTTP fallback, and Kubernetes against a fake cluster ([`demo.md`](context/specs/m5-the-fleet/demo.md)). Docker boxes, a real cluster and a registry wait for the Linux proof jobs, which run once, at the launch gate. There's no Mac, so macOS is untested at launch, and the full 1,000-task load test comes after v1; this machine held 250 tasks |
| 6 · The whole team, and autonomy | Refine, code and review tasks, intake rules, schedules and webhooks, and review loops for CI and the AI review | **in progress**: built and reviewed; its own end-to-end demo is folded into the launch gate's one live demo. Intake rules, webhook automations, starting many tickets at once, sub-issues, approval for outside tasks, the AI review (a member asks for one on a task, and a project admin can turn on automatic review, off by default), review rounds, the review screen and reviewers, fixing failing CI and "changes requested" are done. Refine tasks and the onboarding task wait on Docker boxes on Linux; schedules on how late a start comes; and starting from Linear on the maintainer's Authorize click ([spec](context/specs/m6-whole-team/spec.md)) |
| 7 · Launch | Docs, accessibility and a security review, then the public release on OpenCode and Claude Code. A new install goes from `docker compose up` to its first agent-made PR following only the docs, aiming for under 30 minutes | **launch gate under way** (2026-12-09): the security review by agents is done, with no critical or high finding open ([record](context/specs/m7-launch/security-review.md), [`SECURITY.md`](SECURITY.md)); one run of the full proof workflow, one live end-to-end demo on Docker with a real model, the CLI's package name and the maintainer's go remain. The release's dry run passed. The 1,000-task load test comes after v1 ([`context/specs/m7-launch/`](context/specs/m7-launch/spec.md)) |
| 8 · Previews and the library | Lands before milestone 7's launch gate. Screenshots and recordings of the app a task builds, in its thread; the app live beside the thread, from the box's own browser, on a member's own `localhost`, or, with an optional preview domain (`preview.localhost` by itself on one machine), in the member's browser; sharing a preview with named people or a link. Skills and MCP servers installed by reference into an organization library, pinned and hashed, and attached to agent profiles, with a marketplace browser. A rail and a second sidebar for the panel's navigation | **built**: app processes, screenshots and recordings, preview views and sharing in core and the API, the box's browser streamed live, the preview domain, `ostra preview` on a member's own `localhost`, the library and its marketplace search in core, the API and the panel (its pages, the install sheet, suggestions and a profile's library items), the double-sidebar shell, the app processes' and attachments' screens, the task page's live preview pane with sharing and a link's viewer page, the native preview in the pane with the instance's preview settings, and their docs have landed; its browser tests run at the launch gate, and its own demo is folded into the gate's one live demo ([`context/specs/m8-previews-and-library/`](context/specs/m8-previews-and-library/spec.md)) |
| 9 · Attachments | Lands before milestone 7's launch gate. Any file in the new-task box and in every message after it, by paste, drag and drop or a paperclip: the agent finds each in its workspace, outside the repos, sees screenshots and mocks when its model can see images, and reads Word, PDF, Excel and PowerPoint files through their text. A task started from a Linear ticket gets the whole ticket, every screenshot and document in it included | **built**: files in the runner protocol and the adapter SDK, the migration and the domain, the text out of documents in core, every file of a Linear ticket, OpenCode seeing a model's images, uploads and their sweep, the files in a task's spec and in its box, the API (uploads, sending with files, downloads and the ticket's context), the panel's screens (files in every message box, under each message and in the viewer, the ticket's "What the agent got", and a model's "Reads images"), and their docs have landed; its browser tests run at the launch gate, and its own demo is folded into the gate's one live demo ([`context/specs/m9-attachments/`](context/specs/m9-attachments/spec.md)) |
| 10 · The compact thread | Lands before milestone 7's launch gate. A task's thread as calm as a chat: your messages as bubbles, the agent's prose as the page, its steps folded into one line per run that opens in place, the step it's on as one live line, what each turn made as one line, and what waits on you unmissable. A turn's tokens and spend are in the opened run's footer, a tooltip and the task's panel, not under every turn; ostra's checks and the code host's CI keep their own words | **built**: its design targets were approved on 2026-11-22, and its tickets 01 to 18 landed; its browser tests run at the launch gate, and F-151's row stays `building` until they pass ([`context/specs/m10-compact-thread/`](context/specs/m10-compact-thread/spec.md)) |
| 11 · Trackers and Jira | Lands before milestone 7's launch gate. Each client's tracker, Linear or Jira Cloud, connected on one Trackers page, and a project's boards from any of them. Jira connects through a service account's scoped token, read back before it's saved, and an admin webhook or polling; its tickets move through their workflow's transitions and show everywhere a Linear ticket does, each with its tracker's logo | **built**: its design targets were approved on 2026-11-23, and its tickets 01 to 17 landed; its browser tests run at the launch gate, which sets F-152's row. The live run on a real Jira Cloud site comes after v1, so Jira ships tested against a fake Jira, and F-008's row stays `building` until then ([`spec.md`](context/specs/m11-trackers-jira/spec.md)) |
| 12 · Claude Code | Lands before milestone 7's launch gate. Claude Code as a second agent, through the same interface as OpenCode, paid by a model provider's key or by a member's own Claude subscription, connected in the panel | **planned**: back in v1 since 2026-12-09, specced the same day, a member able to connect several subscriptions ([spec](context/specs/m12-claude-code/spec.md), [`ADR 0062`](context/decisions/0062-claude-code-over-acp-on-keys.md)) |
| 13 · GitHub Issues | Lands before milestone 7's launch gate. GitHub Issues as a third tracker, through the organization's own GitHub App with no new credential: a repository's issues as a board, moved by open, closed and labels, closed by the PR when it merges, with outside authors on public repositories kept out of automations and the agent's context | **built**: its design targets were approved on 2026-12-09, and its tickets 01 to 15 landed (including the scripted run on the fake GitHub in CI); its browser tests (`apps/web/e2e/33-github-issues.spec.ts`) run in the launch gate's Proof run, and its one live check (c13, ticket 16) waits for the launch gate's live demo, which sets F-154's row `done` ([spec](context/specs/m13-trackers-github-issues/spec.md), [`ADR 0076`](context/decisions/0076-github-issues-through-the-organizations-github-app.md)) |
| 14 · GitHub Issues, complete | Lands before milestone 7's launch gate. GitHub Issues as a team really uses it: GitHub's issue statuses where a repo has them, priority and issue fields, issue types, boards filtered the way GitHub's search filters, `/ostra` in an issue's comment to start or steer its task, mentions and assignees by each member's linked GitHub account, and an organization's Project fields | **built**: its design targets were approved and tickets 01 to 14 landed (including the scripted run on the fake GitHub in CI, `apps/core/src/tracker/github-issues-complete-flow.test.ts`); its browser pass runs in the launch gate's Proof run, and its live checks (ticket 15, including F-163/c3) wait for the launch gate's live demo in milestone 7's ticket 32, which sets F-158 to F-166 `done` ([spec](context/specs/m14-github-issues-complete/spec.md), [`ADR 0077`](context/decisions/0077-github-issues-complete.md)) |
| 15 · Talking to ostra in Slack | Lands before milestone 7's launch gate. Talk to ostra in your own Slack over Socket Mode with no public URL: `@ostra` in a project channel or a DM starts a task, one milestone-edited status message tracks it, thread replies steer or reopen it, buttons answer needs-you items, and members opt into per-moment DMs | **built**: its design targets (`context/brand/app-targets/m15-slack/`) were approved and tickets 01 to 12 landed (including the 8-step scripted run on loopback `fake-slack` and Postgres in CI, `apps/core/src/slack/slack-two-way-flow.test.ts`); moves F-057 into v1 alongside F-167 to F-172; its browser pass runs in the launch gate's Proof run, and its live checks on the maintainer's workspace (ticket 13: F-057/c9, F-167/c7, F-172/c6) wait for milestone 7's ticket 32 ([spec](context/specs/m15-slack/spec.md), [`ADR 0078`](context/decisions/0078-talking-to-ostra-in-slack.md)) |
| 16 · Connectors gallery, MCP OAuth, Notion and Google Docs | Lands before milestone 7's launch gate. A curated gallery of remote MCP servers with bundled logos and one-click OAuth run by core, shared across the organization or one client's projects (never per member), starting with Notion and Google Docs so specs linked in tickets or prompts reach the agent | **built**: its design targets (`context/brand/app-targets/m16-connectors-and-docs/`) were approved and tickets 01 to 14 landed (including the scripted run on loopback fakes, real Postgres and `mcp-proxy.ts` in CI, `apps/core/src/connectors/connectors-and-docs-flow.test.ts`); its browser pass runs in the launch gate's Proof run, and its live checks on real Notion and Google Docs workspaces (ticket 15: F-179/c5) wait for milestone 7's ticket 32 ([spec](context/specs/m16-connectors-and-docs/spec.md), [`ADR 0079`](context/decisions/0079-connectors-gallery-mcp-oauth-and-docs.md)) |
| 17 · Google Meet meeting notes | Lands before milestone 7's launch gate. Gemini meeting notes and Meet transcripts linked per project with no Pub/Sub, delivered as task context and via project-scoped MCP search, and turned into reviewable ticket drafts by a refine task | **built**: its design targets (`context/brand/app-targets/m17-google-meet-notes/`) were approved and tickets 01 to 14 landed (including the scripted run on loopback Google Meet/Docs/Drive and Linear/Jira/GitHub Issues fakes with real Postgres and `pg-boss` in CI, `apps/core/src/meetings/google-meet-notes-flow.test.ts`); its browser pass runs in the launch gate's Proof run, and its live check on the maintainer's test Google Workspace (ticket 15: F-183/c7) waits for milestone 7's ticket 32 ([spec](context/specs/m17-google-meet-notes/spec.md), [`ADR 0080`](context/decisions/0080-google-meet-meeting-notes.md)) |

Signed runner binaries come after v1. The details, and which feature lands where, are in [`context/build-order.md`](context/build-order.md) and the feature ledger [`context/features.md`](context/features.md).

## The plan lives here

ostra is planned in this repo, in plain Markdown.

| Read | For |
|---|---|
| [`context/project.md`](context/project.md) | The brief: the problem, the core loop, the principles |
| [`context/features.md`](context/features.md) | Every feature, with its "done when" and its milestone |
| [`context/decisions/`](context/decisions/) | Architecture decisions (ADRs) and why we made them |
| [`context/domain-model.md`](context/domain-model.md) | Organizations, projects, tasks, boxes, runners and their lifecycles |
| [`context/open-questions.md`](context/open-questions.md) | What's still undecided |
| [`context/history/`](context/history/) | The reasoning behind settled questions, such as the answers of 2026-11-18 |
| [`context/research/`](context/research/) | Research on agents, trackers, sandboxes and similar tools, with sources |
| [`context/brand/`](context/brand/) | The brand and the panel's design |

## Built with

TypeScript end to end, strictly typed:
- **The panel:** Next.js, React, shadcn/ui and tRPC
- **Data:** Prisma on Postgres, the only database
- **Sign-in:** better-auth
- **Agents:** the Agent Client Protocol

Every integration is an adapter with a shared contract: trackers, code hosts, agents, executors, model providers, notifications, secret stores and blob stores.

## Contributing

Ideas and questions are welcome in [issues](https://github.com/JoeyKhd/ostra/issues), and code in pull requests. ostra is still on its way to v1, so open an issue before a big change. How to build and test, and the proof rule every feature meets, are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

A pull request needs one tick: its author agrees to the short contributor agreement in [`CONTRIBUTING.md`](CONTRIBUTING.md). You keep your copyright, and you let the licensor license your contribution on any terms. That lets commercial licenses include contributed code.

Coding agents working in this repo follow [`AGENTS.md`](AGENTS.md).

## License

ostra is source-available, not open source. The code is public, and anyone can self-host it for their own team. Two licenses apply ([ADR 0048](context/decisions/0048-license-sustainable-use-and-apache.md)):
- **The Sustainable Use License, version 1.0**, for the server, the web app and every package that isn't Apache-2.0: [`LICENSE`](LICENSE)
- **Apache-2.0** for the runner, the protocol, the adapter SDK, the adapters and the docs site (`apps/docs`), so companies can run runners, write adapters and copy the guides freely. Each of those packages carries its own `LICENSE`.

In short, you may self-host ostra for your own team, or use it for personal and non-commercial purposes, for free. Nobody else may sell the server or the panel, or offer them as a paid service; sharing is allowed only free of charge, for non-commercial purposes. The Apache-2.0 packages carry no such limit. ostra is an app you host yourself: there is no hosted version, and none is planned. Read the license itself for the exact terms.

A check in CI keeps an Apache-2.0 package from depending on one that isn't. The copyright holder, and the notices that go with the code, are in [`NOTICE`](NOTICE).

The copies published under AGPL-3.0 on 2026-11-18, before this change, stay AGPL-3.0 for anyone who already has them. Every version from this change on is under the terms above.
