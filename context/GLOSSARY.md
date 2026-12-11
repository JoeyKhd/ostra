# ostra

A self-hostable platform for cloud agents. It turns an organization's tickets and prompts into work for coding agents, on runners that anyone can host, and ships the result as pull requests. These terms are the ones used in code, docs and the interface.

## Language

### Work

**Project**:
A product an organization works on in ostra: its repos, boards, environment, automations, memory and tasks.
_Avoid_: "project" alone when you mean a tracker's own project (write "Linear project" or "Jira project")

**Ticket**:
A unit of work in an organization's tracker (a Linear issue, a Jira issue). ostra reads and updates it but never owns it. A task can start without one.
_Avoid_: issue (when meaning ostra's own work), card, story

**Task**:
ostra's long-lived unit of work in one project. It has a kind, and it starts from a ticket or from a prompt. It can change any of the project's repos, on one branch name (a repo that merged and was reopened moves to its own fresh `-2` branch), and opens one PR for each repo it changes. Each one is a task repo. A task can be reopened any number of times.
_Avoid_: job, run, assignment

**Task repo**:
The record of one repo a task changed: the repo, its branch and its PR. A task has one for each repo it changed, and none for a repo it left alone.
_Avoid_: "repo" alone (that's the project's linked repository), PR record

**Task kind**:
What a task is for, which fixes how it ends: refine (labelled **Ticket drafting** / **Draft ticket** / **Flesh out ticket** in the panel; ends in a ready ticket), code (ends in one or more PRs) or review (labelled **Code review**; ends in a PR review).
_Avoid_: type, mode

**Draft**:
What a ticket-drafting (`refine`) task hands in: the proposed ticket text, acceptance criteria, questions and sub-tickets, waiting for a member. Nothing reaches the tracker until a member sends it.
_Avoid_: proposal (that's memory), plan (that belongs to a code task)

**Session**:
One conversation with an agent within a task. A task can hold several, for example after reopening it or switching agent.
_Avoid_: chat, thread, run

**Turn**:
One prompt and the agent's full response to it within a session. The response includes what the agent's subagents do and what the agent says once their reports wake it: a turn ends only when none of them runs and the agent is idle again (ADR 0067).
_Avoid_: message, step, round

**Subagent**:
An agent the task's agent starts for part of its work, in a child session of its own, such as OpenCode's `general` and its read-only `explore`. It belongs to the turn that started it, and stops when that turn is cancelled (ADR 0067). The task page shows a turn's subagents as a badge on the turn and a tree in their window, each under the agent that started it; their calls and answers are theirs, never the agent's in the thread (F-138).
_Avoid_: child agent, worker, sub-task

**Event**:
One thing the agent or ostra did in a session: a message, a tool call, a file change, a question or a state change. It is saved before ostra acts on it, and it carries two numbers: one per session, which makes saving it idempotent, and one per task, which a browser resumes from. Text the agent is still writing is not an event.
_Avoid_: log entry, activity, message (a message is one kind of event)

**Board**:
The part of a tracker that is attached to a project: a Linear team or Linear project, a Jira project or board, or a GitHub repository's issues, with an optional label filter. Each board belongs to one project. It comes through one tracker connection, and a project may hold boards of several connections and kinds.
_Avoid_: source, workspace

**Tracker connection**:
An organization's link to one tracker account: one Linear workspace through its own Linear app, one Jira Cloud site through its own service account, or one GitHub account's issues through a linked installation of the organization's GitHub App, with its own name, credentials and webhook or polling (a GitHub Issues connection borrows the App's, ADR 0076). An organization holds several, of any kind, one for each workspace or site, usually one for each client (ADR 0071).
_Avoid_: integration, tracker (alone, that's the tool), workspace (that's the tracker's own word)

**Paused board**:
A board whose tracker connection isn't active: disconnected (or not connected yet) or failed. It stays attached to its project with its mapping, tickets and tasks, read-only; nothing moves on the tracker, it isn't polled, and nothing starts from it until its connection is active again, or the same workspace or site is connected again, which takes it.
_Avoid_: detached (that's a board a project admin removed), disabled

**Status mapping**:
A board's choice of which tracker statuses count as open, and which ones ostra moves a ticket to when its task starts, when its first PR opens and when it merges. Drafted from the tracker's own status types, and changed by a project admin.
_Avoid_: workflow, state map

**Target status**:
The status a board's mapping names for one of ostra's steps. On a tracker with workflow transitions (Jira), ostra moves a ticket there by whichever transition reaches it from where the ticket stands, never by writing the status.
_Avoid_: transition (that's the way there, not the place)

**Inbox**:
A project's list of the open tickets on its boards, from ostra's cached copy, where a member turns a ticket into a task.
_Avoid_: backlog, queue (the queue holds tasks waiting for a runner), triage

**Ticket template**:
The text a ticket task's first prompt is rendered from: the ticket's title, description, comments, labels, images, parent and linked tickets, and the agent profile's instructions, each piece of the ticket's own text in a marked block. A project has the built-in one until an admin edits it. It holds placeholders and sections, and no code. From milestone 9 the ticket's files go with the first message as message files, and ostra's own words name them, so the built-in template has no images section.
_Avoid_: prompt template (the rebuild template is another thing), context

**Ticket write**:
One change ostra makes on a ticket (a status move, the progress comment or its edit, a PR or task link, a new ticket), saved in the same transaction as the task change that caused it and applied later with a key fixed by the task and the step, so a replay never makes a second one.
_Avoid_: sync job, update

**Automation**:
A project's rule that starts tasks by itself: an intake rule, which acts on matching tickets, a schedule, which acts at set times, or a webhook automation, which acts on a request to its own URL.
_Avoid_: workflow, trigger

**Webhook automation**:
An automation that a request to its own URL starts, from an alert, a pipeline or any system that can post. A request it takes, signed with its secret or carrying it as a bearer token, starts one prompt task whose prompt quotes the request's body as data.
_Avoid_: hook, autopilot, trigger

**Webhook request**:
One request a webhook automation took, a row of its history as an occurrence is a schedule's: it started a task, or it was skipped with its reason (filtered, a duplicate of its idempotency key, paused, the last task still open, the hourly limit). A refused request (its signature, its size, its rate) is logged and isn't one.
_Avoid_: delivery (one channel's sending of a notification), call

**Occurrence**:
One due time of an automation's schedule. Each occurrence is a row with a unique key on the automation and the time, saved in the same transaction as the job that starts its tasks, so it starts them once. One job a minute, the scheduler tick, finds the occurrences that are due.
_Avoid_: tick (the tick is the job that finds occurrences), run, fire

**Intake rule**:
An automation that turns the tickets matching a condition into tasks, with the agent profile that rule names. It starts one task per ticket, once, when the ticket starts to match after the rule exists.
_Avoid_: trigger, workflow

**Dry run**:
An intake rule's list of the tickets it matches right now, with what starting each would do. Its "Start all" is how a rule's existing matches start.
_Avoid_: preview, test run
_Not_: plan first, which is a code task's first turn

**Parent ticket**:
A ticket with sub-issues. A code start on it starts one task per open sub-issue at the bottom of its tree, and the parent itself never runs code; its page follows its children.
_Avoid_: epic (that's one tracker's word), umbrella

### Acting on a task

**Needs you**:
A task waiting on a person: a question, an approval, a plan to approve, a finished draft, a session that ended without changes, files an agent left outside every repo, or a PR ready for review. Each item is for the driver, a reviewer or the members of the project. Amber in the panel, and the first thing on the home screen.
_Avoid_: blocked, pending, waiting, attention

**Approval**:
The agent's request to do something its profile's rules hold back, such as adding a dependency or running a migration. It waits as a needs-you item, and any member of the project may answer it once, for this task, or deny it.
_Avoid_: permission, confirmation
_Not_: a reviewer's approval of a PR, which is given on the code host

**Approval rule**:
A line in an agent profile that says what needs a person: a tool (edit, run a command, fetch, an MCP tool) and what it matches, such as a path glob or the commands outside an allowlist. Its effect is always to ask. It keeps a person in the loop and doesn't contain the agent: the box does that (ADR 0049).
_Avoid_: policy, permission (the agent's own settings are its permissions, which ostra writes from the rules)

**Task rule**:
What "Approve for this task" adds: an approval rule on one task, with a narrow pattern (the exact path, a command's program and first argument), that answers later matching requests without a person.
_Avoid_: exception, allowlist

**Marked block**:
How a prompt carries text that isn't ostra's (a member's reason or plan, a PR comment, a ticket, the agent's own output): fenced as data between an opening and a closing line whose number the text can't hold, so the text can't end its block early or pose as ostra's instructions (`@ostra/protocol`, `markedBlock`).
_Avoid_: quote, escaping

**Plan first**:
An agent profile's switch: the task's first turn only proposes a plan, reading and never writing, and the driver approves or edits it before the work starts.
_Avoid_: plan mode (that's how the agent is made read-only for that turn), dry run

**Notification**:
A needs-you moment delivered to one member on one channel: the panel's "Needs you" page, a comment on the task's ticket, or an email. Each member chooses which moments reach them on which channel.
_Avoid_: alert, inbox (the Inbox is a project's tickets), message (members send messages to the agent)

**Delivery**:
One channel's sending of one notification: the panel's row, the ticket's comment or the mail, each sent once by its idempotency key, retried on its own, and shown on the notification when it fails.
_Avoid_: send, job

**Check run**:
One check's run after one turn of a session: its status, exit code, time and full output. A PR reads the latest run of each check that applies to its repo.
_Avoid_: CI run, build (those are the code host's)

**Dispatch**:
Choosing where a task runs, on a runner in one of its project's pools or on its member's personal runner, and starting its box and its session. A dispatch reaches the runner as an offer, and the task stays queued until the runner accepts it.
_Avoid_: schedule (a schedule is a kind of automation), assign (assigning is something done in the tracker)

**Driver**:
The one member who steers a task right now. Any member who can open the project can take over as driver, so two people never prompt the same agent at once. The independent-review check (F-104) means something wider by "someone who didn't drive the task": it excludes every member credited with a co-author trailer on the task.
_Avoid_: owner (the project owns every task), assignee (assigning is something done in the tracker)

**Steer**:
Sending a running session a message that changes what the agent does next. Send queues the message until the turn ends, unless the agent can take a message mid-turn. Interrupt and send cancels the turn and sends the message as the next prompt.
_Avoid_: intervene, nudge, interrupt (interrupting is only one way to steer)

**Reopen**:
Continuing a task after it has stopped, with a new turn or session on the same branches and PRs. It usually lands on a fresh box.
_Avoid_: restart, retry, rerun (each suggests starting over)

**Outside task**:
A task started by someone in the tracker whom ostra can't match to a member who can open the project. It waits in "Needs approval" until a member of the project approves it, and runs on the project's default profile, on a pool.
_Avoid_: external task, guest task
_Not_: a task an automation started, which a project admin's rule stands behind, except on a GitHub Issues board, where an automation's task from an outside author's issue is one (ADR 0076)

### Review

**Finding**:
One point an AI review raises about a PR, with a file and a line: blocking, or a nit.
_Avoid_: comment (people write those), issue

**Reviewer**:
A member asked to review a task's PR, taken from the PR's requested reviewers or CODEOWNERS, or asked from the panel with Ask for a review (F-156).
_Avoid_: approver
_Not_: an agent's review, which is a review task

**Pull request bar**:
The one line above a code task's message box, once it has a pull request, that says the step its pull requests are furthest behind on (checks, the AI review, people's reviews, the merge) and gives one button, which names GitHub whenever it goes there (F-155). Its chevron opens the **review summary**: a sentence, the Checks, Approvals and Comments meters, the reviewers with their states, and the rule that the agent never merges.
_Avoid_: PR card (the thread's old card), PR box, status bar
_Not_: the status line, the task's header

**Diff comment**:
A member's comment on a line of a task's diff in the panel. It stays a draft until its member sends their drafts to the agent together, as one prompt, and it shows as outdated when a later turn changes its line.
_Avoid_: review comment (those are written on the code host), finding (an AI review writes those)

**Round**:
One time a code task goes back to its coding agent because of its PRs: a CI round (failing CI jobs and their logs), a findings round (an AI review's blocking findings) or a "changes requested" round (a member's GitHub review). CI and findings rounds are capped at 2 each.
_Avoid_: iteration, retry, loop (the loop is all the rounds together)

**Automatic turn**:
A turn of the coding agent that no person asked for: a CI round's or a findings round's. A task gets at most 4, counted since a person last acted on it, before a person has to act. A question the agent asks in one gets a fixed neutral reply.
_Avoid_: auto-fix, background turn

**Follow-up**:
A task ostra starts from a member's code task, for that member, by itself or when a member asks: today its AI review (a review task), automatic when the project turns it on and asked for otherwise. It runs on the project's pools, or on the personal runner its code task ran on, whichever is free first, and the panel's live lists show it under its code task.
_Avoid_: child task, subtask, side task
_Not_: a round, which reopens the code task itself

**Review pipeline**:
The separated in-ostra code review workflow on a code task (`ReviewPipelineState`: `none`, `ai_reviewing`, `awaiting_human`, `fixing`, `completed`), hosted in the task's dedicated `Review` tab (`?tab=review`). AI-first review runs on the `review` profile for PR-backed or PR-less branches, lands in `awaiting_human` with `ReviewRunState = "ready"` and structured findings (never auto-posting to GitHub), supports human–AI back-and-forth discussion and multi-round fix dispatches, and completes independently of GitHub reviewer approvals (ADR 0081).
_Avoid_: review screen (retired in favor of the `Review` tab), GitHub-only review

**Review conversation**:
The persisted thread of `ReviewMessage`s (`member`, `review_ai`, `system`) between a member and the review AI inside the `Review` tab, kept separate from the coding task's main `Event` stream.
_Avoid_: coding thread, PR comment thread

**Fix round**:
A round of fixes sent to the coding agent (`codeTask` on its `coding` profile) from the `Review` tab (`review.sendFixes`) with selected findings (`disposition = "fix"`), draft diff comments, and optional human instructions (`TaskRound` with `kind: "findings", automatic: false`), resetting automatic round counters without hitting `OSTRA_REVIEW_ROUNDS` (ADR 0081).
_Avoid_: automatic findings round (which runs without a person when triggered automatically)

**Downstream GitHub review**:
Optional GitHub-side review actions (`review.publishToGithub` to post `COMMENT`-type findings to a PR, and `tasks.askForReview` to request GitHub reviewers) executed explicitly after or alongside ostra's review pipeline without blocking ostra's `ReviewPipelineState` (ADR 0081).
_Avoid_: blocking review gate

### Execution

**Runner**:
The ostra program (`ostra runner`) on one machine. It gives each task a place to run through its executor. A pool runner joins a runner pool. A personal runner belongs to one member.
_Avoid_: worker, host, node, local runner, remote runner

**Runner pool**:
A named set of runners in an organization that projects send tasks to.
_Avoid_: cluster, queue

**Personal runner**:
A runner on a member's own machine that runs only that member's tasks, and their tasks' follow-ups.
_Avoid_: local runner

**Runner key**:
The credential a runner holds: an Ed25519 key pair whose private half never leaves its machine. A pool runner gets it by trading its join token, and a personal runner by trading its device-code session, which the server then revokes. It lets a runner connect and receive its dispatches, and does nothing a member can.
_Avoid_: runner token, API key

**Join token**:
The key a runner uses to join a pool. It is shown once, stored hashed and set to expire.
_Avoid_: API key, registration code

**Drain**:
An admin's hold on a runner: it takes no new tasks and finishes the ones it has, until an admin resumes it. A disconnect or a restart doesn't lift it.
_Avoid_: pause, cordon, disable
_Not_: a runner shutting down by itself, which needs no admin and ends when it reconnects

**Revoke**:
Ending a credential for good: a runner's identity, a join token or a CLI session. A revoked runner is disconnected at once, its tasks stop and can be reopened on another runner, and it can't connect again.
_Avoid_: delete, remove, ban

**Executor**:
How a runner gives a task its place to run: `docker` (a box of containers), `kubernetes` (a box as a pod) or `host` (a worktree on the machine, no box, so no services and no box sizes).
_Avoid_: "host" alone (the code host is something else), runner provider

**Box**:
A task's own isolated computer: the agent's container, the sidecar and the environment's services. It serves one task and can be thrown away at any time.
_Avoid_: sandbox, VM, container (a box has several)

**Sidecar**:
The ostra container in a box that holds the task's credentials, proxies its model calls and its git, and drives the agent. On the `host` executor, the runner process does its work.
_Avoid_: proxy (it does more), agent

**Task token**:
The credential a box's sidecar holds: a token for one task, valid exactly as long as that task's lease. The sidecar connects with it and fetches the task's credentials with it, and it does nothing for any other task. The runner hands it over when it makes the box.
_Avoid_: sidecar token, session token, access token (that's the runner's own, good for ten minutes)

**Key proxy**:
The part of the sidecar that swaps the agent's fake key for the real one and counts usage.
_Avoid_: gateway

**Git proxy**:
The part of the sidecar that the agent's own `git` fetches and pushes through. It adds the credential and accepts only the task's refs.
_Avoid_: gateway

**Lease**:
The server's grant that lets one box work on a task. Each dispatch raises its epoch, and writes from an older epoch are refused.
_Avoid_: lock

**Process containment**:
How an executor ends every process of a task together: the box's container, a Windows job object, a Linux cgroup, or, where the machine gives no such unit, the agent's process tree and a sweep for the task's marker. A runner reports which one it has.
_Avoid_: isolation (only a box isolates), sandboxing (containment ends processes, it doesn't limit what they reach)

**Hidden ref**:
The commit at `refs/ostra/wip/<task>` that a box writes to in each repo after every turn, by a forced push. It sits outside the task's branches and holds the working tree as `git add -A` reads it, so unfinished work from a cut-short turn survives without landing on a branch. Ignored files aren't in it. A fresh box restores it.
_Avoid_: backup branch, stash, wip branch

**Session archive**:
The agent's own export of a session, uploaded to the server after every turn and kept in the blob store. A fresh box imports it so the agent can carry on the session. It holds the session's content and never a credential.
_Avoid_: transcript, history (the task's history is ostra's own record), backup

**Rebuild template**:
The fixed text a task's third way of reopening starts a new session from, when the session archive can't be restored or another agent takes the task over: the ticket, the PR's text, every member message, every agent message, an interrupted turn's text in a section of its own, and the branch's log. ostra assembles it as a string and calls no model. It holds no tool output.
_Avoid_: summary (nothing summarizes it), recap

**Restore conflict**:
What happens when a task's saved unfinished work can't be merged with commits pushed to its branch since: nothing is restored, the agent carries on from the branch's head, and the task's driver gets a needs-you item about it. The task doesn't stop for it.
_Avoid_: merge failure, failed restore

**Command**:
A numbered instruction from the server to a runner or a sidecar: dispatch, steer, interrupt, stop, an approval's answer, (from protocol minor 1) release a box, and (from minor 4) resume a drained runner.
_Avoid_: message, job

**Carrier**:
How a runner's session travels: a WebSocket, or HTTP requests when a proxy blocks WebSockets. A runner falls back to HTTP by itself and tries the WebSocket again later; the session is the same on both.
_Avoid_: transport mode, protocol (the protocol is what both carry)

**Box size**:
One of an organization's three named sizes (small, medium, large), each a CPU and memory limit for a box's agent container. A project picks its default. The `host` executor counts slots instead.
_Avoid_: instance type, tier, flavour

**Slot**:
Room for one box on a runner. Every runner reports how many it has free; `docker` and `kubernetes` runners also report CPU and memory, which a box's size must fit.
_Avoid_: seat, worker, concurrency

**Share**:
How many boxes of one pool one project may hold at once, set by an admin. A project at its share waits while others' tasks start.
_Avoid_: quota (Kubernetes uses that word for something else), limit (a box size is a limit)

**Pool queue**:
The queued tasks a pool could run, in the order it starts them: ticket priority, then the time each was queued. A task allowed on several pools is in each of their queues and starts in whichever has room first.
_Avoid_: backlog, the queue (ostra's background jobs are a queue too)

**Runner label**:
A word a runner carries, such as `tier:fast`, that a profile can require of the runners its tasks go to. ostra adds `executor:`, `os:` and `arch:` labels itself.
_Avoid_: tag, selector

**Registry**:
The organization's own container registry, where runners push environment snapshots and boxes pull them. A `kubernetes` pool needs one.
_Avoid_: image store, repository (a registry holds repositories)

### The environment

**Workspace**:
The checkouts of a project's repos inside a task's box, on the task's branches. A file in it outside every checkout belongs to no branch.
_Avoid_: sandbox, checkout, worktree (a worktree is how the `host` executor makes a workspace)
_Not_: a Linear workspace, which is an account in Linear

**Environment**:
A project's recipe for every box: a base image, a setup script, services, checks, and variables, secrets and files such as `.env` that each belong to one repo. The panel may call it "the computer every task starts from".
_Avoid_: machine (that's a runner), sandbox, container (a box has several), image (the image is its snapshot)

**Network rule**:
One destination an environment's boxes may reach: a host (an exact name, or `*.` and a suffix that matches at least one label) or a CIDR, each with one or more TCP ports. A project admin saves the list on the environment's Network tab, and it takes effect at the next dispatch, never on a running box. A rule narrows the egress baseline and never widens it, so a CIDR inside the baseline's ranges is refused.
_Avoid_: allowlist (alone), firewall rule, ACL
_Not_: the egress baseline, which is the install-wide ranges every box is kept out of

**Egress proxy**:
The filtering forward proxy in the sidecar (on `host`, the runner's own process) that checks each `CONNECT` and absolute-form HTTP request against the environment's network rules and refuses the rest with a 403 and one `egress.blocked` event per host and port. It passes TLS through untouched and holds no credential. On `docker` it is the box's only way out; on `kubernetes` a process that ignores it still reaches the pod's direct public egress; on `host` nothing enforces it.
_Avoid_: firewall, gateway, MITM proxy

**Snapshot**:
An environment prepared ahead of time, so a box starts in seconds: an image with the repos checked out and the dependencies installed, never a secret. *Changed 2026-12-10 (F-018): a project has one per agent its tasks use. The base image's is for OpenCode, and Claude Code's is built on its agent image at a version. A box starts only from its task's agent's.*
_Avoid_: cache, template

**Service**:
A program the environment starts beside the agent for its tests, such as a database: a container from an image. The `host` executor can't start one. One with a web UI, such as a mail catcher, can be marked a preview.
_Avoid_: dependency
_Not_: an app process, which is the project's own program, run from its repo

**App process**:
One of the project's own programs that the environment declares for its app, such as a Vite frontend or an API: its repo and folder, its start command, its port, a ready check and a label. ostra starts it in the box, keeps its log, and gives it the other processes' and services' in-box addresses. At most one is the primary preview.
_Avoid_: dev server (one kind of app process), service (a service is a container from an image), port (alone)

**Primary preview**:
The app process the preview pane and the after-turn screenshots open first. A frontend that reaches its API through its own dev-server proxy, on one origin, is the usual primary.
_Avoid_: main app, default port

**Box's browser**:
The headless Chromium that runs beside the app in a task's box (on `host`, the machine's own Chromium-family browser), which takes screenshots and recordings and streams the browser view. It holds no cookie or token of ostra's.
_Avoid_: headless browser (alone), Playwright, the agent's browser (an agent may run its own)

**Check**:
A command the environment names that ostra runs after every turn with changes, before it pushes and opens or updates a PR. A failing one makes the PR a draft. The code host's own pipeline is "CI". The panel counts checks as checks and says where they ran: `3 checks passed in the box`.
_Avoid_: test, CI (for ostra's checks), job (a job is the code host's)

**CI job**:
One result the code host reports on a PR's head: a job or a commit status (GitHub's API calls a job a "check run"), which ostra reads after a push and never runs. The panel counts the code host's CI in jobs, never in checks: `CI on GitHub: running, 2 of 4 jobs done`, `Passed · 3 jobs`. A check is ostra's, in the box, before the push; a CI job is the code host's, on the PR, after it.
_Avoid_: check, check run (each is ostra's), build

**Environment proposal**:
The corrected environment an onboarding task hands in after running the setup, the services, the checks and the app's processes: scripts, checks and variable names per repo, and the processes it saw ready, never a secret's value. "Keep it" on a port an agent announced makes one too, with that one app process alone, whose command a project admin names. A project admin accepts, edits or rejects it.
_Avoid_: suggestion, draft (a refine task hands in drafts), proposal (alone, that's memory)

**Repo draft**:
What detection drafts for a repo added to a project whose environment is saved: its setup lines, and its variables and secrets by name, held beside the saved setup, which keeps running as it is. A project admin applies it (a save, at once), edits it first in the page's editors, or dismisses it.
_Avoid_: proposal (an onboarding task or a kept port hands those in), draft (alone, that's refine)

### Seeing the running app

**Attachment**:
A screenshot or a recording of a task's running app, posted in its thread at its place in the turn and kept as a blob of the task, so it outlives the box. The agent, ostra after a turn, or a member takes it. The PR links to it in ostra.
_Avoid_: artifact, upload (a member's upload to a draft is a draft image), file (alone)

**Recording**:
An attachment of a few seconds of the box's browser running a list of steps: its frames, their times and the steps, which the panel plays. It isn't a video file.
_Avoid_: video, replay, screencast (that's the browser's own word for its frames)

**Preview**:
One port of a task's running app that members can watch live: an app process, a service marked as one, or a port the agent announced. Each has a label, a source and a level of who may open it.
_Avoid_: deployment, preview environment (a hosting platform's word), dry run (that's an intake rule's list)

**Preview pane**:
The pane beside a task's thread that shows its previews live, primary first. Its expanded view is the same pane widened to the page.
_Avoid_: preview tab, iframe, viewer (that's the page a link opens)

**Browser view**:
The live preview that needs no setting: the box's browser streamed to the pane as pictures, with a member's clicks and keys sent back. Everyone watching a preview shares one page. A page at rest is sent once more as a still frame.
_Avoid_: screencast, remote desktop, live stream (that's the panel's event stream, ADR 0035)

**Still frame**:
The browser view's one sharp picture of a page at rest: sent once the page sent nothing for a moment, at a higher quality and at the viewers' device pixel ratio, while a moving page's frames stay light.
_Avoid_: screenshot (that's an attachment of the thread), keyframe

**Native preview**:
The live preview in the member's own browser: the app itself on its preview host, served by core over the box's preview connection, with devtools and real device sizes. Only with a preview domain: one an admin set, or a one-machine install's `preview.localhost`.
_Avoid_: tunnel, iframe preview, port forward (that's `ostra preview`)

**Preview domain**:
The optional wildcard domain under which core serves native previews, as `<port>-<previewId>.<domain>`. It needs one wildcard DNS record and a wildcard certificate, and a domain of its own is recommended. On one machine (the panel and core on loopback) it's `preview.localhost` unless set, which needs neither.
_Avoid_: wildcard URL, app domain

**Preview host**:
One preview's own name under the preview domain, `<port>-<previewId>.<domain>`, where the native preview opens. The preview ID belongs to the task, so the host outlives a box. Core answers every name under the domain with the preview proxy alone, and a host whose preview ID no task has answers nothing of an app.
_Avoid_: subdomain (alone), app URL

**Preview handshake**:
How a browser gets into a preview host: the panel mints a one-time code (single use, 60 seconds, bound to the member and their login session or the link, the task, the port and the box's lease), the browser takes it to the host's `/.ostra/enter`, and core sets the host's own `__Host-ostra-preview` cookie there, for at most 12 hours. Every request on the host needs that cookie.
_Avoid_: login, sign-in (that's the panel's), ticket (that's `ostra preview`'s)

**Preview link**:
A link that lets someone open one preview without being in its project: expiring, or public where an organization admin allows it. It opens a viewer page that shows only that preview, watch-only unless the link allows input. Its token is a bearer secret.
_Avoid_: share URL, public URL, invite (an invitation adds a member)

**Named person**:
A member of the organization whom a preview's level names. They open that one preview, watch-only, even in a restricted project they aren't on, and nothing else of its task.
_Avoid_: guest, collaborator, viewer (that's anyone watching)

**Preview connection**:
A box's second connection to core, opened only while someone watches, that carries a preview's bytes off the session: pictures for the browser view, or an HTTP/2 tunnel for `ostra preview` and the native preview.
_Avoid_: tunnel (alone), session (that's the box's main connection)

**View**:
One opening of a preview by a member or a link: the browser view, a tunnel, the native preview or `ostra preview`. It's open while its heartbeats come, and its presence names the core replica that holds the box's preview connection, which the other replicas forward the viewer's stream and input to.
_Avoid_: session (that's the agent's), watcher (that's the count the pane shows)

**Tunnel ticket**:
The one-time secret `ostra preview` gets from the web app to open one of a task's previews through core: single use, good for 60 seconds, bound to the member, their CLI session, the task, the port and the box's lease. Core takes it once, when the CLI opens its tunnel, and checks the CLI session again while the tunnel lasts.
_Avoid_: ticket (alone: that's a tracker's), token (the CLI session's is the token), code (that's the native preview's handshake)

**App-only start**:
"Start the app" on a stopped task: a box started from the task's branches and hidden ref to run its app processes, with no agent and no model call. A member's message then starts a turn in that box.
_Avoid_: preview box, wake, reopen (a reopen is a turn)

### Files for the agent

**Message file**:
A file that goes with a task's message: one a member adds by the paperclip, a paste or a drop, or one of the task's ticket files, given with its first prompt or a ticket update. It's kept as a blob of the task, shown in the thread under its message, and written into the box under the workspace root's `.ostra/`, outside every repo, before the agent gets the message. An image also reaches the model as an image when the agent and the model take images.
_Avoid_: attachment (that's a screenshot or a recording of the app; the panel's `Attachments` group shows both), upload (alone: an unsent upload is a message file not sent yet)

**Unsent upload**:
A message file a member has handed to ostra in a message box and not sent yet. It belongs to the member and the project until a message takes it, and one no message takes within a day is deleted. A member holds at most twice `OSTRA_MESSAGE_FILES_MAX` of them in a project at once.
_Avoid_: draft image (a refine draft's own images), attachment

**Ticket file**:
A file a ticket holds, which the tracker keeps: an image or a file inline in its description or a comment, or a file attached to it. A link attachment (a pull request, a Figma frame) isn't one: the agent gets its title and URL. A task's ticket files become message files of its first message.
_Avoid_: ticket attachment (a tracker's attachments include links), ticket image (images are one kind of ticket file)

**Extracted text**:
The text core reads out of a `.docx`, `.pdf`, `.xlsx` or `.pptx` message file when it comes in, written beside the file in the box as `<name>.md` for the agent. "text extracted" on a file's chip says it exists.
_Avoid_: OCR (ostra reads only a document's own text), summary, preview

**Image input**:
Whether a model can see images: models.dev's `modalities.input` for it, from its serving provider's own entry (else what the endpoint's own list says, else what most of the catalog's entries for it agree on), or an organization admin's "Reads images" for that model, which wins. Unknown counts as no, and the agent then gets images as files.
_Avoid_: vision (a vendor's word), multimodal

**Ticket update**:
ostra's message to a task's agent with what changed on its ticket since the agent last read it: new and edited comments, an edited description and new files, as the ticket's text in marked blocks. A reopen of a ticket task sends one by itself, and "Send ticket updates" sends one on a member's press.
_Avoid_: ticket sync (that's ostra writing progress to the ticket), refresh

### Agents and models

**Agent**:
A coding harness that ostra drives, such as OpenCode, Claude Code or Codex.
_Avoid_: bot, model, AI, assistant

**Agent profile**:
A named setup of an agent (its role, its model provider, then one of that provider's models by its model name, instructions, tools, how much it may do without asking) that automations and members choose from. It belongs to the organization, and a project picks a default for each task kind. Its tasks use its provider's key and base URL alone, so it runs only in projects whose provider list allows that provider. A profile saved before 2026-11-20 may name no provider yet; then each project's own provider serves its model name, until an admin picks one.
_Avoid_: preset, config, persona

**Agent profile role**:
The explicit role an agent profile serves (`coding`, `review`, or `refine`), enforced across the protocol, schema, adapters (`AgentCapabilities.roles`), runner, API, and panel pickers (ADR 0081). Built-in profiles keep immutable roles; custom profiles select their role and only appear in matching start, project-default, and review pickers.
_Avoid_: `builtInKind` alone, task kind (a profile's `role` governs what kind of work it is configured and permitted to run)

**Library**:
The organization's installed skills and MCP servers, each pinned and attached to agent profiles or marked "every profile". Organization admins install; members see it and suggest.
_Avoid_: marketplace (that's where items are found), catalog (that's models.dev's), registry (an MCP registry is one of its sources), store

**Library item**:
One skill or MCP server in the library, with its source, its current pin, who installed it, and the profiles it's on.
_Avoid_: package, plugin, extension

**Library source**:
Where a library item comes from: a GitHub repo, a well-known URL, or an MCP registry. An organization installs from any source by default; an admin can limit it to the sources on its list (its allowlist), matched by owner, repo, host or registry, never by an item's name (ADR 0069, amended 2026-12-10).
_Avoid_: origin, provider (that's a model provider)

**Pin**:
What a library item's current version is fixed at: the commit a skill was fetched at, with its content hash (the `skills` CLI's), or an MCP server's registry version. Nothing moves a pin but an admin accepting an update.
_Avoid_: lock, version (alone, for a skill)

**Library update**:
A newer pin found for a library item, by the daily check or on demand, waiting with its diff until an organization admin accepts or dismisses it.
_Avoid_: upgrade, sync

**Library suggestion**:
A member's request that an organization admin install a skill or an MCP server: a reference and a note.
_Avoid_: proposal (that's memory's), request

**Marketplace browser**:
The organization admin's search of skills.sh and the organization's MCP registries, through core, off until an admin turns it on. A result installs through the library like any reference.
_Avoid_: store, app store, marketplace (alone, that's skills.sh or a registry)

**Repo skills**:
The skills a repo carries itself, each a folder holding a `SKILL.md` in its `.agents/skills`, `.claude/skills` or `.opencode/skills`. The agent gets them from the task's checkout beside its profile's skills, and a profile's skill wins over a repo's of the same name. A project setting, on by default, that a project admin can turn off.
_Avoid_: project skills (a project isn't a repo), local skills

**Model provider**:
An endpoint an organization adds for models: an API base URL and a token. ostra lists the models from the endpoint itself, except a model's batch listing (`x:batch` beside `x`, the endpoint's asynchronous batch API), which it keeps unlisted. Each one is one key: an organization may hold several that serve the same models, one per client, and a project uses only those on its provider list.
_Avoid_: vendor, LLM, key (alone, when you mean the provider: the key is its token)

**Model name**:
A model as ostra knows it apart from who serves it: its models.dev catalog ID, or, for a model the catalog lacks, the ID its endpoint lists it under. The catalog ID is the serving provider's own entry where it has one (2026-11-22), so two keys of one provider share a name, and an aggregator's listing of a lab's model has a name of its own. An agent profile names its model this way, beside its provider; a profile with no provider is served, in each project, by one provider on that project's list.
_Avoid_: model ID (that's one provider's listing of the model), model (alone, when you mean the name)

**Reasoning effort**:
How much a model reasons before it answers, as one of the levels its model has: models.dev's effort values (`none` to `max`), `on` for a model that can only switch reasoning on, or Default, which sends nothing and leaves the endpoint's own. An agent profile sets it for its model; a task starts with its profile's level, its driver changes it for the next turn, and each turn records the level it ran at. A level the model doesn't have is clamped to its nearest, never refused.
_Avoid_: thinking level, reasoning mode, variant (that's OpenCode's name for how it sends a level)

**Provider list**:
The model providers a project may use: the organization's default list, which a project follows until it has its own, or the project's own. Only an organization admin edits it. It decides which agent profiles run in the project: those whose provider it holds. For a profile with no provider, each model is served by exactly one provider on the list. A task gets credentials for no provider outside it.
_Avoid_: allowlist, key ring, fallback (no task ever moves to another provider on its own)

**Claude subscription**:
One of a member's own Claude plans, connected in the panel (Account › Claude), that pays for that member's tasks on a Claude Code profile instead of a model provider's key. A member may connect several, each with a name, a place in their order and the projects it's used for; the same Claude account can't be connected twice by one member when ostra knows the account. Core keeps each one's long-lived token in the secret store, which nobody can read back, and gives only the one in use to the key proxy of the runner that runs that member's task, never to the box. Only the member sees its usage windows (ADR 0062). *Changed 2026-12-09 (the maintainer: "a member should be able to connect SEVERAL subscriptions"): several per member, not one.*
_Avoid_: login (that's signing in to ostra), key (that's a model provider's), Claude account

**Paid by**:
What pays a Claude Code profile's model use: a model provider's key, in a format the agent takes, or each member's own Claude subscription. On subscriptions, a task is paid by the member who started it, for its whole life, whoever steers or reopens it: each turn by the first of their subscriptions, in their order, that is allowed for the task's project and not at a limit, or by the one they pinned to the task; a task no member started (an intake rule, a schedule, a webhook automation) can't use such a profile. Only a Claude Code profile has the choice; every other profile is paid by a key (milestone 12, 2026-12-09).
_Avoid_: billing, payer (alone, in the panel), account

**Usage limit**:
The point where one of a member's Claude subscriptions refuses more use until its window resets: the 5-hour session or the week. A task that reaches it ends its turn without failing and continues on the member's next allowed subscription; only when all of them are at their limits, or the task is pinned to that one, does it wait, continuing on its own at the earliest reset and holding any message sent meanwhile. It belongs to the member's subscription, not to a model provider, and only that member sees how near it is (milestone 12, 2026-12-09).
_Avoid_: rate limit (that's a provider's 429 on a key), quota, budget (that's ostra's own spend limit)

**Agent image**:
An image a runner builds itself from the base image, adding an agent the published base image doesn't carry (Claude Code, until its terms allow ostra to ship it), pinned and checked. Built once per base image and agent version, kept by the runner or in the organization's registry, never published. Not in v1: v1's one agent, OpenCode, is in the base image, and agent images come with Claude Code (F-018) after v1 (2026-11-19). *Changed 2026-12-09: Claude Code is back in v1 (milestone 12), and ostra's published images never hold it (Q266), so agent images are in v1 too.*
_Avoid_: custom image (that's an environment's own image), snapshot (that's a project's, built on top)

**Launch gate**:
A condition that must hold, with its evidence in the repo, before v1 is published: the ledger, the agent's suite (OpenCode's, since Claude Code moved after v1 on 2026-11-19), the 30-minute measure, the load test, the security review, the maintainer's legal items and names, and the maintainer's go (ADR 0064). *Changed 2026-12-09: five steps, each run once on the release candidate: one Proof run, one live end-to-end demo, the security review by agents, the names and the go (ADR 0064, "The gate, shrunk").*
_Avoid_: release criteria, checklist

### Memory and budgets

**Memory note**:
One fact an organization, project, or repository wants agents to know (ADR 0044, ADR 0082). A note can carry file `paths`, `tags`, who decided it (`stakeholder`), an expiry date, and a `supersedes` link when a newer team decision replaces an older one.
_Avoid_: rule, knowledge

**Repo map**:
A living repository architecture summary (`RepoMemoryMap`, F-186, ADR 0082) stored centrally in Postgres per repository and shared across every session and runner. Agents read and update it through `memory_read_repo_map` and `memory_save_repo_map` when analyzing a codebase, and members inspect, edit, and verify it in **Project › Memory › Repo maps**.
_Avoid_: repo dump, cache file

**Scope router**:
The deterministic classifier (`classifyMemoryScope`, F-185, ADR 0082) that recommends whether a note or proposal belongs in `organization`, `project`, or a specific `repo` based on repo names, file paths, and org-wide vs repo-local wording, with a reason shown in the panel and on proposals.
_Avoid_: auto-tagger

**Supersede (memory)**:
Bi-temporal replacement of an older memory note by a newer decision (`supersedesNoteId` / `supersededByNoteId` / `supersededAt`, F-187, ADR 0082): the old note stays archived in history with a link to its replacement while new tasks only see the current truth.
_Avoid_: delete, overwrite

**Proposal**:
A memory note suggested by an agent or a review, waiting for a member to approve it.
_Avoid_: draft (that's refine)

**Memory index**:
What an agent receives about memory at a session's start: each note's title and one line, within a size limit, beside the notes marked "always" in full. The agent searches and reads the rest through ostra's memory tools. A note's place in the index isn't a use: a note's last use is the last time a session read it, through a read or a search result it then read, and the index lists the most recently read notes first.
_Avoid_: memory dump, context file

**Budget**:
A monthly spend limit for an organization or a project. At 100%, no new task or turn starts until an admin raises it or the month turns; a turn the budget stops waiting is "held".
_Avoid_: quota, credits

**Insights**:
The figures an organization or project sees about its work over a period: PRs opened and merged, the merge rate, the median time to a first PR, the time waiting on people, tokens and spend. Computed every few minutes, not live.
_Avoid_: analytics, metrics, dashboard

### The panel

**Rail**:
The narrow column of icons at the panel's left edge for its top-level places: search, a new task, Home and the personal views with "Needs you", each pinned project, the organization, and the member's menu. It's always there on a desktop.
_Avoid_: sidebar (alone, there are two), dock, nav bar

**Context sidebar**:
The second sidebar, beside the rail, that lists the pages of the place open in the rail: a project's, the organization's or the personal views. It collapses to the rail.
_Avoid_: secondary nav, submenu, drawer (on a phone, the rail and the context sidebar open as one sheet)

**Run** (of steps):
A turn's steps between two pieces of its prose, or between the turn's start and its first prose, or its last prose and its end. The thread draws each one as one line that counts its steps by kind (`Edited 2 files, ran 2 commands`) and opens in place to a row per step (F-151).
_Avoid_: group, fold, block
_Not_: a review run (one AI review of a round's PR heads) or a check run (one check's run after a turn)

**Live step**:
The line that says what the agent does this second while a turn runs, with the turn's finished steps, its failures not yet recovered and its time (`Running pnpm test history · 8 steps done, 1 failed · 3:52`). It stands where its run's line will be, and a step whose approval waits takes its place.
_Avoid_: status line (that's the task's header), spinner, progress bar

**Result line**:
One line, with an icon, for one thing a turn made, after its prose: a push, the PR opened (`Opened pull request #483`, whose state the pull request bar keeps), a posted review, a draft, the preview shown, a memory proposed.
_Avoid_: event row, system row (a result isn't bookkeeping)

**Details** (of the properties panel):
The one disclosure at the foot of a task's properties panel, folded by default and remembered per member, that holds everything beyond its few plain rows: the task's facts, its cost, its code, its runner and box, its tries, and a link to the Event log (F-151).
_Avoid_: advanced, more info, debug panel

**Receipt**:
A settled needs-you item in its block's place, on one line: who answered and with what (`Sam Rivera answered Replace the display`, `Plan approved by Alex Kim, with edits`). An answer is a receipt, never a member's bubble.
_Avoid_: answer row, confirmation

### Who

**Organization**:
The people and settings that share one space in an ostra install: its members, projects, runner pools and model providers. Every record belongs to one. In v1 an install runs one organization, the one it starts with, and a team's clients are projects inside it; the data model holds several, and installs with several come after v1 (F-134).
_Avoid_: team (a Linear team is something else), tenant, workspace

**Member**:
A person who belongs to an organization (to several, after v1: F-134). A restricted project lists the members who can open it.
_Avoid_: user, seat

**Admin**:
A member who manages an organization or a project. An organization admin manages its integrations, runner pools, model providers and which projects may use each, and members. A project admin manages one project's repos, environment and access. The first account of an install is seeded by the server when it starts with no account, and is also its instance admin and the admin of its one organization.
_Avoid_: owner, operator

**Instance admin**:
The account that manages the install itself: its email, its storage, its accounts' reset links and who else is an instance admin (creating more organizations comes after v1, F-134). Separate from any organization's admin: it sees nothing inside an organization it isn't a member of.
_Avoid_: superuser, root, owner

**Invitation**:
An organization admin's offer of membership to one address, with a role and, optionally, restricted projects. Its link is its secret: it works once and expires. With email set up, the invitee's address is also verified.
_Avoid_: invite code, sign-up token

**Reset link**:
A one-time link that lets an account choose a new password. With email set up, a member asks for one by mail; without it, only the instance admin creates one. Using it signs out the account's other sessions.
_Avoid_: recovery code, password token

**Audit log**:
The organization's record of who did what and when: people's and the system's actions, each credential issued, every admin change. What an agent ran and read is in the task's event log, which the audit log links to.
_Avoid_: activity log, history (a task's history is its event log)

**CLI session**:
What `ostra login` makes: a member's own credential for the `ostra` CLI, made by a device code the member approves in the browser, listed and revocable in their Account. It can read a task's branches for `ostra checkout`, open a task's preview on the member's own `localhost` with `ostra preview` (since 2026-11-21), and nothing else.
_Avoid_: CLI token, API key, runner key (a runner's credential is a different one)

### Integrations

**Tracker**:
The tool where an organization keeps its tickets: Linear or Jira Cloud, and Trello after v1. *Changed 2026-11-23: Jira is built in milestone 11 (ADR 0071).* *Changed 2026-12-09: and GitHub Issues, in milestone 13 (ADR 0076).*
_Avoid_: PM tool, project management tool, issue tracker

**Trello bot member**:
A Trello member created for ostra and added to the boards ostra works, whose never-expiring token is a Trello connection's credential. It is never a person's account, and its own writes are how ostra recognises its echoes.
_Avoid_: bot user (that's Slack's), service account (that's Jira's), user token
_Not_: a person's Trello account, whose token would reach their private boards

**Card list**:
One of a Trello board's lists; a card's status. A list carries no category, so an admin maps each list to one of ostra's categories and to the started, in-review and done steps.
_Avoid_: status (alone, when the list is meant), column

**Trello board prefix**:
The short uppercase prefix an admin gives an attached Trello board (`TR`), stored in the board's key, so a card's key is `TR-12` beside its stable card ID. A Trello board has no prefix of its own.
_Avoid_: project key (that's Linear's or Jira's), board key (the field, not the concept)

**GitHub Issues connection**:
A tracker connection to one GitHub account's issues (an organization or a person), made from one of the organization's linked GitHub App installations. It holds no credential and no webhook of its own: it reads and writes with the App's installation tokens and hears the App's webhook, and it needs the installation to grant Issues write. One per GitHub account (ADR 0076).
_Avoid_: GitHub tracker (GitHub is also the code host), GitHub connection (that's the code host's record of the App)

**Step label**:
A label on a GitHub repository that a project admin maps to ostra's started or in-review step, which ostra adds to an issue when its task reaches the step and removes when it leaves it. With the issue's open and closed states, the step labels are a GitHub board's statuses.
_Avoid_: status label, column

**Label filter**:
The labels a GitHub board takes issues by: with one set, only issues carrying all of them show in the Inbox and reach automations; with none, every issue of the repository does. *Since milestone 14, the board filter's labels condition ("all of"); a milestone 13 board's label filter reads as that, unchanged.*
_Avoid_: query, view

**Board's GitHub Project**:
One of an organization's GitHub Projects that a GitHub board also moves: each move sets the issue's item there to the option a project admin picked for the step in the project's single-select Status field, adding the item when it's missing. ostra writes it and never reads it. It needs the App's organization Projects permission, granted by the same walk as Issues access, and a personal account's board can't have one (ADR 0076).
_Avoid_: project (that's ostra's), project board

**Outside author**:
On a public GitHub repository, the author of an issue or comment who isn't a member's linked GitHub account and whose association with the repository isn't owner, member or collaborator. Their issues are marked in the Inbox, automations leave them out unless a project admin widens them, and their comments stay out of the agent's context. A private or internal repository has none.
_Avoid_: external user, stranger, guest
_Not_: an outside task's starter, who is someone in the tracker starting a task (an outside author's issue becomes an outside task only when an automation starts it)

**Key's branch form**:
A ticket key rewritten so it can name a git branch: lowercase, with every run of characters outside letters, digits and hyphens turned into one hyphen and none at either end (`acme/calculator#42` becomes `acme-calculator-42`; `ABC-12` stays `abc-12`).
_Avoid_: slug (that's the title's part of the branch name), branch key

**GitHub issue status**:
One of GitHub's own statuses on an issue (Backlog, Todo, In progress, In review, Done, Not planned, Duplicate, and any GitHub adds), each with a category that ostra maps to its own, never its name. A public preview since 2026-11-23, used where a repository has it (ADR 0077).
_Avoid_: state (that's open or closed), column

**Status source**:
Where a GitHub board's statuses come from: GitHub's issue statuses, when the repository has them, or step labels on an open issue. Chosen per board; a board on statuses falls back to its step labels when GitHub stops offering them.
_Avoid_: status mode, workflow

**Board filter**:
The conditions a GitHub board takes issues by (labels, types, milestones, assignees, field values, Project fields and authors), evaluated by ostra over the issues it reads, never by GitHub's search. An issue is the board's while it matches. Intake rules take the same conditions.
_Avoid_: query, saved search, view

**Ticket type**:
What kind of ticket a tracker says it is: GitHub's issue types (Bug, Feature, Task or an organization's own) or Jira's issue types. Linear has none.
_Avoid_: task kind (refine, code or review is the task's), category

**Ticket field**:
A named value a tracker keeps on a ticket beside its labels, such as GitHub's issue fields (Priority, Effort, Start date, Target date, or an organization's own). The agent reads them, and filters can test them.
_Avoid_: custom field (Jira's word), property

**Priority field**:
The ticket field a GitHub board reads as the ticket's priority, each of its options mapped to ostra's scale of 1 (urgent) to 4 (low).
_Avoid_: priority label

**Issue command**:
A comment on a GitHub issue that asks ostra, starting with `/ostra` (or `@ostra`), from a member whose verified GitHub link matches: it starts the issue's task, steers it, or reopens it.
_Avoid_: mention (a mention names a person), slash command (alone)

**Project field**:
A field of one of an organization's GitHub Projects (Status, Iteration, or one of the Project's own) that a GitHub board reads for its issues, to show them and filter by them. Not the board's GitHub Project, whose Status ostra writes.
_Avoid_: project property

**Code host**:
The service where an organization's repos live and pull requests are reviewed: GitHub, later others.
_Avoid_: VCS, forge, git provider

**Installation**:
A GitHub account's install of an App, which grants the App the repos that account chose. ostra works only through a linked installation: one on the App owner's own account, which is linked when ostra sees it, or one an organization admin linked. A client's GitHub organization installs the organization's App, or has its own App connected beside it.
_Avoid_: integration, connection (that's ostra's record of the App itself)

**Slack installation**:
One organization's install of its own Slack app in one Slack workspace (`(organizationId, teamId)`): the transport (`socket_mode` by default, or `http`), the workspace, the bot user, the granted scopes and any token dates, with every secret (app-level token, bot token, refresh token, client secret, signing secret) held only as a reference in the secret store. Disconnect revokes it, closes its sockets and deletes its secrets.
_Avoid_: Slack connection (trackers have connections), workspace (that's the Slack side)

**Slack identity**:
The workspace user whose confirmed email (`is_email_confirmed: true`, neither restricted nor external) matches a member's ostra address, cached for one-way F-057 notification DMs when the member has no verified Slack link. Never authorizes inbound actions from Slack.
_Avoid_: Slack account (the account is the person's), Slack link (that's the verified link)

**Slack link**:
A member's verified link to a Slack user in one Slack installation, created through Slack's standardized app authentication (`user_connection` → `apps.user.connection.requestAuth`) or Account › Slack. Required for every inbound action from Slack (starting, steering, stopping, reopening or clicking a needs-you button); unlinking revokes it at once.
_Avoid_: email match, Slack identity

**Project channel**:
A Slack channel from one of the organization's Slack installations bound by a project admin to one project so `@ostra` mentions there start tasks in that project. A private Slack channel may be bound only to a restricted project.
_Avoid_: code channel (Slack's own beta feature, excluded from v1)

**Slack task thread**:
The Slack `(installationId, channelId, threadTs)` tied to one ostra task, holding its one milestone-edited status card, optional Slack agent session status, steering and reopen replies, and needs-you Block Kit cards.
_Avoid_: Slack session (a session is the agent's conversation in ostra)

**Connectors gallery**:
The curated tab in Organization › Library listing verified hosted `streamable-http` remote MCP connectors (Notion and Google Docs first) with bundled local SVG logos and guided team-shared setup.
_Avoid_: marketplace (that's the search across external skills.sh and MCP registries)

**Connector connection**:
One named, team-shared instance of a gallery or custom MCP server in an organization's library (such as `notion-acme` and `notion-globex`), with its own credentials, health state, project scope and profile attachments. Never per member.
_Avoid_: user connection, personal connector

**Connector project scope**:
Whether a library MCP connector is usable by **all projects** in the organization (default) or only **selected projects** (one client's projects per ADR 0065), enforced at dispatch, credentials/refresh issuance, and turn start / box release.
_Avoid_: connector ACL

**OAuth broker**:
Core's MCP `2025-11-25`/`2026-07-28` OAuth 2.1 client that handles RFC 9728/8414 discovery, CIMD/DCR/pre-registered registration, PKCE `S256`, RFC 8707/9207/7009, distributed refresh locking and `SecretRef`-only token storage so refresh tokens never enter runners or boxes.
_Avoid_: token proxy (the sidecar's MCP proxy is what injects access tokens in the box)

**Client ID Metadata Document (CIMD)**:
Ostra's public HTTPS JSON metadata document (`/api/oauth/mcp-client.json`) used as an OAuth `client_id` URL when `OSTRA_PUBLIC_URL` is public HTTPS and an authorization server advertises `client_id_metadata_document_supported`.
_Avoid_: DCR (that's RFC 7591 dynamic registration)

**Linked document**:
A Notion page or Google Doc URL referenced in a ticket, trusted comment, issue command, Slack prompt or panel message that core pre-fetches as a bounded, untrusted-fenced Markdown snapshot into `.ostra/docs/<slug>.md` when the task's project allows a matching connector.
_Avoid_: attachment (attachments are uploaded files on a ticket or message)

**Tool-list hash**:
The canonical SHA-256 digest of a connector's sorted `tools/list` definitions recorded at connect and verified on daily and manual checks to detect silent tool changes (rug pulls).
_Avoid_: skill hash (that's the `skills` CLI's `computedHash`)

**Meeting source**:
A project-scoped Google Meet ingestion link — either a linked Google Drive folder (resolving shortcuts) or a recurring Meet code (`abc-defg-hij`) — polled by core with zero GCP Pub/Sub so meetings never cross between clients' projects (ADR 0065, ADR 0080).
_Avoid_: Meet subscription (Google Workspace Events subscriptions require Cloud Pub/Sub)

**Meeting note**:
A project-scoped snapshot of a Google Meet call's Gemini "Take notes for me" two-tab Doc (`Quick notes` and `Full notes`) or standard Meet transcript, stored with snapshotted participants and transcript entries before Google's 30-day API expiry; untrusted data, never an approved `MemoryNote` (ADR 0044, ADR 0080).
_Avoid_: memory note (those are member-approved facts in F-109)

**Outside attendees**:
A trust badge recorded on a `MeetingNote` whenever `conferenceRecords.participants` includes an `anonymousUser`, a `phoneUser` or an attendee outside the organization's Workspace domain; visible in the UI and task context, and blocking unattended auto-refine (ADR 0080).
_Avoid_: outside author (that's for public GitHub repositories in F-154)

**Meeting ticket draft**:
A typed multi-ticket draft handed in by a meeting-sourced `refine` task (`proposedTickets`), carrying each item's `sourceActionItem` quote and `suggestedAssigneeEmail`, waiting as a `needs you` item for a member to review and create idempotently on Linear, Jira or GitHub Issues (ADR 0028, ADR 0080).
_Avoid_: action item (that's the raw line in the meeting note before refining)

**Adapter**:
ostra's connection to one specific tracker, code host, agent, model provider, executor, notification channel, secret store or blob store, behind the interface all of its kind share.
_Avoid_: plugin, connector, driver

**Agent session**:
Linear's own view of a ticket handed to ostra: a live thread on the ticket where ostra posts, in its own words, that it received the task, is working, opened a PR, needs someone, or finished, and where people in Linear send a follow-up or a stop.
_Avoid_: session (alone, that's the agent's conversation in ostra), agent mode (that's the connection's switch)

**Heartbeat**:
A small post to a Linear agent session during a long silent turn, so Linear doesn't mark the session stale. ostra sends one after 20 minutes without a post to that session. It is an ephemeral thought, and a plain thought if Linear doesn't count an ephemeral one as activity.
_Avoid_: ping, keepalive (a keepalive is the browser stream's own message, ADR 0035)

**Capability**:
Something an adapter may or may not support, which it declares, for example Linear's native agent sessions, an agent taking a message mid-turn, a code host's list of LFS hosts, or an executor that starts services.
_Avoid_: feature (that word belongs to the ledger), flag
